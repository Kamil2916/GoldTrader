// ============================================================================
// App wiring: provider -> engine -> renderer / sidebar / notifier.
// ============================================================================
import { loadConfig } from "./config.js";
import { buildSettings, readSettings, persist, defaults } from "./settings.js";
import { createProvider } from "./data/provider.js";
import { Engine } from "./engine.js";
import { Renderer } from "./renderer.js";
import { Notifier, signalMessage, logTime } from "./notifier.js";
import { positionSize } from "./riskManager.js";
import { stats } from "./signalEngine.js";
import { Replay } from "./replay.js";
import { spotMarketClosed, fmtTime } from "./time.js";
import { recommend, urgentMessage, TEST_STATS } from "./urgent.js";
import { spotRecommend, spotMessage, spotSignals, RULES, SPOT_STATS } from "./spot.js";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const f2 = (n) => (n == null || !Number.isFinite(n) ? "—" : n.toFixed(2));

let cfg = loadConfig();
// "#demo" in the address opens the simulated feed without changing saved settings.
if (location.hash.startsWith("#demo")) cfg.provider = "demo";
const S = {
  tf: location.hash === "#demo5m" ? "5m" : "1m", provider: null, engine: null, forming: null, unsubs: [], h15: [], h60: [],
  selected: null, replay: null, loadId: 0, lastStatus: null, urgent: null, spot: null, pendingSpot: false,
};

const renderer = new Renderer($("chart"), cfg);
$("chart").appendChild($("legend"));
const notifier = new Notifier(cfg, { toastEl: $("toasts"), onLog: renderLog });

// ---------------------------------------------------------------- loading ---
async function start() {
  const id = ++S.loadId;
  stopLive();
  S.forming = null;
  clearUrgent();
  clearSpot();
  setStatus({ state: "loading", message: "Loading history…" });
  let provider;
  try { provider = createProvider(cfg); }
  catch (e) { setStatus({ state: "error", message: e.message }); openSettings(); return; }
  S.provider = provider;
  $("src").textContent = provider.label + (provider.id === "demo" ? " · SIMULATED" : "");
  provider.onStatus((st) => { if (provider === S.provider) setStatus(st); });

  try {
    const [ltf, h15, h60] = await Promise.all([
      provider.getHistory(S.tf, cfg.historyBars),
      provider.getHistory("15m", cfg.htfBars),
      provider.getHistory("1h", cfg.htfBars),
    ]);
    if (id !== S.loadId) return;
    S.h15 = h15.filter((b) => b.complete);
    S.h60 = h60.filter((b) => b.complete);
    const closed = ltf.filter((b) => b.complete);
    S.forming = ltf.find((b) => !b.complete) || null;

    S.engine = buildEngine(provider, closed, S.h15, S.h60);
    renderer.setAll(S.engine, S.forming);
    renderer.showRecent(S.tf === "1m" ? 180 : 150);
    showVolumeNote(provider);
    if (provider.volumeError) toastErr("No volume right now", `${provider.volumeError}. Prices still work, but Spot trade A+ and A setups are off. Tap the Binance volume button to try again.`);
    refreshPanels();
    goLive(provider, id);
    if (S.pendingSpot) { S.pendingSpot = false; runSpot(); }
  } catch (e) {
    if (id !== S.loadId) return;
    setStatus({ state: "error", message: e.message });
    toastErr("Could not load data", `${e.message}. Check Settings → Data, or switch provider.`);
  }
}

/** Engine with all closed candles analysed (history: no alerts). */
function buildEngine(provider, closed, h15, h60) {
  const E = new Engine(cfg, { tf: S.tf, hasVolume: provider.hasVolume, volumeSeed: provider.volumeSeed });
  E.setHTF([...h15], [...h60]);
  notifier.muted = true;
  for (const b of closed) E.push(b);
  notifier.muted = false;
  return E;
}

function showVolumeNote(provider) {
  const volNotes = {
    binance: " (traded PAXG token volume, a close proxy for spot gold; delta uses real taker-buy volume)",
    oanda: " (OANDA counts price changes, not contracts; delta is estimated from where each candle closes in its range)",
    twelvedata: " (prices stay Twelve Data spot gold; volume is matched by candle time, and delta uses real taker-buy volume)",
    demo: " (generated together with the simulated prices; for testing only)",
  };
  $("volnote").textContent = `Volume: ${provider.volumeLabel}${provider.hasVolume ? volNotes[provider.id] || " (count of price changes; delta estimated)" : " (this feed has no volume, so volume rules are skipped, grades are capped at A and VWAP is time-weighted)"}`;
  renderVolumeButton();
}

// ----------------------------------------------- Binance volume on / off ---
const volumeOff = () => S.provider?.id === "twelvedata" && !S.provider.hasVolume;

function renderVolumeButton() {
  const b = $("volBtn"), on = !!S.provider?.hasVolume;
  b.hidden = S.provider?.id !== "twelvedata";
  b.disabled = !!S.volBusy || !!S.replay;
  b.setAttribute("aria-pressed", String(on));
  b.textContent = S.volBusy ? "Binance volume: loading…" : `Binance volume: ${on ? "ON" : "OFF"}`;
}

const starCounts = (E) => ["A+", "A", "B"].map((g) => `${g} ${E.setups.filter((s) => s.grade === g).length}`).join(", ");

/** Re-analyse the loaded candles with or without Binance volume and say what changed. */
async function toggleVolume() {
  const provider = S.provider, id = S.loadId;
  if (provider?.id !== "twelvedata" || !S.engine || S.volBusy || S.replay) return;
  const on = !provider.hasVolume, before = starCounts(S.engine);
  S.volBusy = true;
  renderVolumeButton();
  try {
    let sets, E;
    do {                                         // again if a candle closed while volume was loading
      E = S.engine;
      const n = E.bars.length;
      sets = await provider.setVolume(on, { [S.tf]: S.forming ? [...E.bars, S.forming] : [...E.bars], "15m": [...E.htf.h15], "1h": [...E.htf.h60] });
      if (id !== S.loadId || S.replay) return;
      if (E.bars.length === n) break;
    } while (true);
    const bars = sets[S.tf];
    S.forming = S.forming ? bars[bars.length - 1] : null;
    S.h15 = sets["15m"]; S.h60 = sets["1h"];
    S.engine = buildEngine(provider, S.forming ? bars.slice(0, -1) : bars, S.h15, S.h60);
    S.selected = null;
    clearUrgent();
    if (S.spot && S.spot.rec.kind !== "manual") clearSpot();      // its grade came from the other mode
    renderer.setAll(S.engine, S.forming);
    showVolumeNote(provider);
    refreshPanels();
    renderBell();
    if (provider.volumeError) toastErr("Binance volume did not load", `${provider.volumeError}. It stays off; prices still work.`);
    else notifier.toast(`Binance volume ${on ? "on" : "off"}`, `Stars on the loaded candles: ${before} before, ${starCounts(S.engine)} now. ${on ? "Spot trade A+ and A alerts can fire." : "Spot trade A+ and A alerts are off."}`, "info");
    cfg.twelveVolume = provider.hasVolume ? "binance" : "off";
    persist(cfg);
  } finally {
    S.volBusy = false;
    renderVolumeButton();
  }
}
$("volBtn").addEventListener("click", toggleVolume);

function goLive(provider, id) {
  S.lastTick = Date.now();
  S.unsubs.push(provider.subscribe(S.tf, (bar) => { if (id === S.loadId && !S.replay) onCandle(bar); }));
  for (const tf of ["15m", "1h"]) {
    if (tf === S.tf) continue;
    S.unsubs.push(provider.subscribe(tf, (bar) => { if (id === S.loadId && bar.complete) S.engine?.updateHTF(tf, bar); }));
  }
}

function stopLive() {
  S.unsubs.forEach((u) => u());
  S.unsubs = [];
  S.provider?.destroy();
}

// ------------------------------------------------------------- live candle ---
function onCandle(bar) {
  const E = S.engine;
  if (!E) return;
  S.lastTick = Date.now();
  const last = E.bars[E.bars.length - 1];
  if (last && bar.time <= last.time) return;                    // already closed and analysed
  if (S.tf === "15m" || S.tf === "1h") { if (bar.complete) E.updateHTF(S.tf, bar); }
  // A newer bar arrived while ours never got an explicit close: close it now.
  if (S.forming && bar.time > S.forming.time) closeBar({ ...S.forming, complete: true });
  if (bar.complete) { closeBar(bar); S.forming = null; }
  else { S.forming = bar; renderer.updateForming(E, bar); onTick(bar); }
  trackUrgent(bar);
  trackSpot(bar);
  updatePrice();
}

function closeBar(bar) {
  const E = S.engine;
  const last = E.bars[E.bars.length - 1];
  if (last && bar.time <= last.time) return;
  const events = E.push(bar);       // detections run only here, on close
  renderer.appendClosed(E);
  handleEvents(events, false);
  urgentEvents(events);
  spotOnClose();
  spotAuto();
  refreshPanels();
}

/** Price approaching a strong active OB (within approachAtr x ATR). Uses the live price. */
function onTick(bar) {
  const E = S.engine, atr = E.atr[E.atr.length - 1];
  if (!atr) return;
  for (const ob of E.obs.active()) {
    if (ob.score < 60 || ob.touches > 0) continue;
    const edge = ob.dir === 1 ? ob.top : ob.bottom;
    const dist = ob.dir === 1 ? bar.close - edge : edge - bar.close;
    if (dist > 0 && dist <= cfg.approachAtr * atr) {
      notifier.notify({
        key: `approach-${ob.id}`, kind: "approach",
        title: `XAUUSD ${S.tf} approaching ${ob.dir === 1 ? "Bull" : "Bear"} OB ${ob.score}`,
        body: `Price ${f2(bar.close)} is ${f2(dist)} from the zone ${f2(ob.bottom)}–${f2(ob.top)}. Wait for the confirmation candle.`,
      });
    }
  }
}

// ------------------------------------------------------------------ alerts ---
function handleEvents(events, replay) {
  const tf = S.tf;
  for (const ev of events) {
    if (ev.type === "signal") {
      const s = ev.setup;
      if (s.grade === "B") continue;                              // B is drawn faintly, no alert
      notifier.notify({
        key: `sig-${s.id}`, kind: "signal", force: replay,
        title: `XAUUSD ${tf} ${s.dir === 1 ? "LONG" : "SHORT"} (${s.grade}) · RR 1:${s.plan.rr.toFixed(1)}`,
        body: signalMessage(s, tf),
        entry: { setupId: s.id, dir: s.dir, grade: s.grade, rr: s.plan.rr, outcome: "open" },
      });
    } else if (ev.type === "tp" || ev.type === "sl") {
      const s = ev.setup;
      if (s.grade === "B") continue;
      const what = ev.type === "sl" ? "SL hit" : `${ev.which} hit`;
      notifier.notify({
        key: `${ev.type}-${ev.which || ""}-${s.id}`, kind: ev.type, force: replay,
        title: `XAUUSD ${tf} ${s.dir === 1 ? "LONG" : "SHORT"} ${what}`,
        body: `Entry ${f2(s.plan.entry)} → ${ev.type === "sl" ? `SL ${f2(s.plan.sl)}` : `${ev.which} ${f2(s.plan[ev.which.toLowerCase()].price)}`}`,
      });
      if (ev.type === "sl") notifier.setOutcome(s.id, "loss");
      else if (ev.which === "TP2") notifier.setOutcome(s.id, "win");
    } else if (ev.type === "trendline-break" && ev.strong) {
      notifier.notify({
        key: `tl-${ev.line.i1}-${ev.line.dir}`, kind: "trendline", force: replay,
        title: `XAUUSD ${tf} ${ev.line.dir === 1 ? "uptrend" : "downtrend"} line broken`,
        body: `Close beyond the line at ${f2(ev.price)}${ev.volRatio ? ` with ${ev.volRatio.toFixed(1)}× average volume` : ""}.`,
      });
    } else if (ev.type === "sr-retest") {
      notifier.notify({
        key: `sr-${ev.level.price.toFixed(1)}`, kind: "sr", force: replay,
        title: `XAUUSD ${tf} break and retest of ${f2(ev.level.price)}`,
        body: `Level broken ${ev.dir === 1 ? "upward" : "downward"} and retested; it now acts as ${ev.dir === 1 ? "support" : "resistance"}.`,
      });
    }
  }
}

// ------------------------------------------------------------------- panels ---
function setStatus(st) {
  S.lastStatus = st;
  const closed = spotMarketClosed();
  const node = $("status");
  let state = st.state, text = { connected: "Connected", delayed: "Delayed", error: "Error", loading: "Loading" }[st.state] || st.state;
  if (closed && S.provider && S.provider.id !== "demo" && st.state !== "error") {
    if (S.provider.id === "binance") text += " · spot market closed (PAXG still trades)";
    else { state = "closed"; text = "Market closed"; }
  }
  node.className = `status ${state}`;
  node.querySelector("span").textContent = st.message && st.state !== "connected" ? `${text}: ${st.message}` : text;
  node.title = st.message || "";
}

function updatePrice() {
  const E = S.engine;
  if (!E) return;
  const last = S.forming || E.bars[E.bars.length - 1];
  if (!last) return;
  $("price").textContent = f2(last.close);
  const ref = E.levels.ref.find((r) => r.label === "Day open");
  if (ref) {
    const ch = last.close - ref.price;
    $("chg").textContent = `${ch >= 0 ? "+" : ""}${f2(ch)} today`;
    $("chg").className = ch >= 0 ? "long" : "short";
  }
  const sp = S.provider?.spread;
  $("spread").textContent = sp != null ? `Spread ${f2(sp)}` : "Spread n/a";
  document.title = `${f2(last.close)} XAUUSD analyzer`;
}

function refreshPanels() {
  const E = S.engine;
  if (!E) return;
  updatePrice();
  const b = $("bias"), bias = E.htfBias;
  b.textContent = `HTF ${bias === 1 ? "bullish" : bias === -1 ? "bearish" : "neutral"} (15m ${["↓", "–", "↑"][E.htf.bias15 + 1]} 1H ${["↓", "–", "↑"][E.htf.bias60 + 1]})`;
  b.className = `badge ${bias === 1 ? "bull" : bias === -1 ? "bear" : ""}`;
  renderSetups(); renderLevels(); renderHistory(); renderRejected(); renderPosSize(); renderStats();
}

function setupCard(s) {
  const p = s.plan, d = el("div", "item");
  const h = el("div", "h");
  h.append(el("span", s.dir === 1 ? "long" : "short", `${s.dir === 1 ? "★ LONG" : "★ SHORT"} `), el("span", "grade", s.grade), el("span", "muted", fmtTime(s.time, cfg.timezone, true)));
  d.append(h);
  d.append(el("div", "", `Entry ${f2(p.entry)} · SL ${f2(p.sl)} · RR 1:${p.rr.toFixed(1)}`));
  d.append(el("div", "", `TP1 ${f2(p.tp1.price)} · TP2 ${f2(p.tp2.price)} (${p.tp2.label}) · TP3 ${f2(p.tp3.price)}`));
  d.append(el("div", "muted", s.reasons.join(" · ")));
  const out = s.outcome ? `${s.outcome}${s.r != null ? ` (${s.r >= 0 ? "+" : ""}${s.r.toFixed(1)}R)` : ""}` : s.status === "pending" ? "waiting for fill" : `open${Object.keys(s.hits).length ? ` · ${Object.keys(s.hits).join(", ").toUpperCase()} hit` : ""}`;
  d.append(el("div", s.outcome === "win" ? "long" : s.outcome === "loss" ? "short" : "muted", out));
  d.onclick = () => { S.selected = s; renderer.updateState(S.engine, s); renderer.scrollTo(s.index); renderPosSize(); };
  return d;
}

function renderSetups() {
  const E = S.engine, box = $("setups");
  const open = E.setups.filter((s) => !s.outcome).slice().reverse();
  box.replaceChildren(...(open.length ? open.map(setupCard) : [el("p", "muted small", "No open setups. Stars appear only when every rule passes and RR is at least 1:" + cfg.minRR + ".")]));
}

function renderHistory() {
  const E = S.engine, list = E.setups.slice().reverse();
  $("histCount").textContent = list.length ? `(${list.length})` : "";
  $("history").replaceChildren(...(list.length ? list.slice(0, 60).map(setupCard) : [el("p", "muted small", "No stars yet in the loaded data.")]));
}

function renderRejected() {
  const E = S.engine, list = E.rejections.slice(-30).reverse();
  $("rejected").replaceChildren(...(list.length ? list.map((r) => {
    const d = el("div", "item");
    d.append(el("div", "h", `${r.dir === 1 ? "LONG" : "SHORT"} rejected · ${fmtTime(r.time, cfg.timezone, true)}`), el("div", "muted", r.reason));
    d.onclick = () => renderer.scrollTo(r.index);
    return d;
  }) : [el("p", "muted small", "Setups that passed every rule except risk:reward are listed here with the reason.")]));
}

function renderLevels() {
  const E = S.engine, price = (S.forming || E.bars[E.bars.length - 1])?.close;
  const rows = [
    ...E.levels.major.map((l) => ({ name: `${l.role === "support" ? "Support" : "Resistance"} (${l.touches} touches${l.rejection ? ", rejection" : ""}${l.flipped ? ", flipped" : ""})`, price: l.price, cls: l.role === "support" ? "long" : "short" })),
    ...E.levels.ref.map((l) => ({ name: l.label, price: l.price, cls: "muted" })),
  ];
  const vp = E.profile();
  if (vp) rows.push({ name: "Session POC", price: vp.poc, cls: "grade" }, { name: "Value area high", price: vp.vah, cls: "muted" }, { name: "Value area low", price: vp.val, cls: "muted" });
  const v = E.vwap[E.vwap.length - 1];
  if (v) rows.push({ name: "Session VWAP", price: v.vwap, cls: "grade" });
  rows.sort((a, b) => b.price - a.price);
  const t = el("table", "lv");
  for (const r of rows) {
    const tr = el("tr");
    tr.append(el("td", r.cls, r.name), el("td", "", f2(r.price)), el("td", "muted", price ? `${r.price - price >= 0 ? "+" : ""}${f2(r.price - price)}` : ""));
    t.append(tr);
  }
  $("levels").replaceChildren(rows.length ? t : el("p", "muted small", "Levels appear once enough 15m and 1H data has loaded."));
}

function renderPosSize() {
  const pick = S.selected || S.engine?.setups.filter((s) => !s.outcome).slice(-1)[0];
  const ids = ["ps-balance", "ps-risk", "ps-size"];
  const keys = ["accountBalance", "riskPct", "contractSize"];
  ids.forEach((id, k) => { if (document.activeElement !== $(id) && !$(id).value) $(id).value = cfg[keys[k]]; });
  if (pick && document.activeElement !== $("ps-stop")) $("ps-stop").placeholder = `${f2(pick.plan.risk)} (latest setup)`;
  const stop = parseFloat($("ps-stop").value) || pick?.plan.risk;
  const r = positionSize({ balance: +$("ps-balance").value, riskPct: +$("ps-risk").value, stopDistance: stop, contractSize: +$("ps-size").value });
  const spread = S.provider?.spread;
  $("ps-out").replaceChildren(
    el("div", "", "Lot size"), el("b", "", r.lots ? r.lots.toFixed(2) + " lots" : "—"),
    el("div", "muted", `Risking $${r.riskAmount.toFixed(2)} over a $${f2(stop)} stop = ${r.ounces ? r.ounces.toFixed(1) : "—"} oz`),
    el("div", "muted", spread != null && stop ? `Spread ${f2(spread)} is ${((spread / stop) * 100).toFixed(0)}% of this stop.` : ""),
  );
}
for (const id of ["ps-balance", "ps-risk", "ps-size", "ps-stop"]) $(id).addEventListener("input", renderPosSize);

function renderStats() {
  const E = S.engine, st = stats(E.setups);
  const g = el("div", "statgrid");
  const cell = (k, v) => { const d = el("div"); d.append(el("span", "muted small", k), el("b", "", v)); return d; };
  g.append(
    cell("Signals", String(st.signals)), cell("Win rate", st.closed ? `${st.winRate.toFixed(0)}%` : "—"),
    cell("Avg planned RR", st.signals ? `1:${st.avgPlannedRR.toFixed(1)}` : "—"), cell("Avg result", st.closed ? `${st.avgR >= 0 ? "+" : ""}${st.avgR.toFixed(2)}R` : "—"),
    cell("Wins / losses", `${st.wins} / ${st.losses}`), cell("Total", st.closed ? `${st.totalR >= 0 ? "+" : ""}${st.totalR.toFixed(1)}R` : "—"),
  );
  const note = el("p", "muted small", `${st.byGrade.map((x) => `${x.g}: ${x.n}`).join(" · ")} · ${st.open} still open. A win = TP2 (the realistic target) before SL; stop checked first inside a candle. Covers the loaded ${S.engine.bars.length} candles.`);
  const f = E.funnel || { tap: 0, htf: 0, confirm: 0, volume: 0, rr: 0 };
  const steps = [["OB taps (fresh / first touch)", f.tap], ["…with HTF bias or CHoCH exception", f.htf], ["…and a confirmation candle", f.confirm], ["…and volume confirmation", f.volume], ["…and RR ≥ 1:" + cfg.minRR + " (stars)", f.rr]];
  const fun = el("table", "lv");
  for (const [k, v] of steps) { const tr = el("tr"); tr.append(el("td", "", k), el("td", "", String(v))); fun.append(tr); }
  $("stats").replaceChildren(g, note, el("p", "small", "Rule funnel (use it to see which rule filters most setups):"), fun);
}

function renderLog(log) {
  $("log").replaceChildren(...(log.length ? log.slice(0, 80).map((x) => {
    const d = el("div", "item");
    const h = el("div", "h");
    h.append(el("span", x.dir === 1 ? "long" : x.dir === -1 ? "short" : "", x.title), el("span", "muted", logTime(x.t, cfg.timezone)));
    d.append(h, el("div", "muted", x.body));
    if (x.outcome) d.append(el("div", x.outcome === "win" ? "long" : x.outcome === "loss" ? "short" : "muted", `Outcome: ${x.outcome}`));
    return d;
  }) : [el("p", "muted small", "Alerts will be listed here with time (" + cfg.timezone + "), direction, grade, RR and outcome.")]));
}
renderLog(notifier.log);
document.querySelectorAll("[data-tf]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.tf === S.tf)));

function toastErr(t, b) { notifier.toast(t, b, "sl"); }

// ---------------------------------------------------------------- controls ---
document.querySelectorAll("[data-tf]").forEach((b) => b.addEventListener("click", () => {
  if (S.tf === b.dataset.tf) return;
  exitReplay(false);
  S.tf = b.dataset.tf;
  document.querySelectorAll("[data-tf]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  S.selected = null;
  tvLoaded = false; if (!$("tv").hidden) loadTV();
  start();
}));

for (const k of ["ob", "fvg", "sr", "trendlines", "stars", "sessions", "vwap", "profile", "markers"]) {
  $(`l-${k}`).addEventListener("change", (e) => renderer.setLayers({ [k]: e.target.checked }));
}
$("indicator").addEventListener("change", (e) => renderer.setIndicator(e.target.value));

$("tz").value = cfg.timezone;
$("tz").addEventListener("change", (e) => {
  cfg.timezone = e.target.value; persist(cfg);
  renderer.setTimezone(cfg.timezone);
  renderLog(notifier.log); if (S.engine) refreshPanels();
  tvLoaded = false; if (!$("tv").hidden) loadTV();
});

$("notifyBtn").addEventListener("click", async () => {
  const p = await notifier.requestPermission();
  $("notifyBtn").textContent = p === "granted" ? "Alerts on" : p === "unsupported" ? "Sound alerts on" : "Alerts blocked";
  if (p === "denied") toastErr("Browser notifications blocked", "Allow notifications for this site in your browser settings. Toasts and sound still work.");
});
if (notifier.permission === "granted") $("notifyBtn").textContent = "Alerts on";

$("clearLog").addEventListener("click", () => notifier.clear());
$("testAlert").addEventListener("click", () => notifier.notify({
  key: "test-" + Date.now(), kind: "signal", force: true, title: "Test alert",
  body: "XAUUSD 5m LONG (A+) | Entry 2651.40 | SL 2648.90 | TP1 2656.20 | TP2 2659.80 | RR 1:3.4 | Reason: example only",
}));

// settings drawer
function openSettings() { buildSettings($("settingsForm"), cfg); $("settings").hidden = false; }
$("settingsBtn").addEventListener("click", openSettings);
$("closeSettings").addEventListener("click", () => { $("settings").hidden = true; });
$("saveSettings").addEventListener("click", (e) => {
  e.preventDefault();
  const next = readSettings($("settingsForm"), cfg);
  Object.assign(cfg, next);
  if (!persist(cfg)) toastErr("Settings not saved", "This browser blocks storage; they apply until you reload.");
  $("settings").hidden = true;
  exitReplay(false);
  start();
});
$("resetSettings").addEventListener("click", (e) => { e.preventDefault(); const keep = { oandaToken: cfg.oandaToken, twelveKey: cfg.twelveKey, telegramToken: cfg.telegramToken, telegramChatId: cfg.telegramChatId }; Object.assign(cfg, defaults(), keep); buildSettings($("settingsForm"), cfg); });
$("settingsForm").addEventListener("submit", (e) => e.preventDefault());

// tabs
let tvLoaded = false;
function loadTV() {
  if (tvLoaded) return;
  tvLoaded = true;
  const wrap = $("tvwrap");
  wrap.replaceChildren();
  const box = el("div", "tradingview-widget-container"); box.style.height = "100%";
  const inner = el("div", "tradingview-widget-container__widget"); inner.style.height = "100%";
  const s = document.createElement("script");
  s.src = "https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js";
  s.async = true;
  s.textContent = JSON.stringify({
    autosize: true, symbol: "OANDA:XAUUSD", interval: { "1m": "1", "5m": "5", "15m": "15", "1h": "60" }[S.tf],
    timezone: cfg.timezone, theme: "dark", style: "1", locale: "en", allow_symbol_change: false, support_host: "https://www.tradingview.com",
  });
  box.append(inner, s);
  wrap.append(box);
}
function showTab(tv) {
  $("tab-analyzer").setAttribute("aria-selected", String(!tv));
  $("tab-tv").setAttribute("aria-selected", String(tv));
  $("analyzer").hidden = tv; $("tv").hidden = !tv;
  if (tv) loadTV();
}
$("tab-analyzer").addEventListener("click", () => showTab(false));
$("tab-tv").addEventListener("click", () => showTab(true));

// crosshair legend
renderer.chart.subscribeCrosshairMove((p) => {
  const E = S.engine;
  if (!E || p.logical == null) { $("legend").textContent = ""; return; }
  const i = Math.round(p.logical), b = E.bars[i] || (i === E.bars.length ? S.forming : null);
  if (!b) { $("legend").textContent = ""; return; }
  const rv = E.rvol[i]?.value, rsi = E.rsi[i], atr = E.atr[i];
  $("legend").textContent = `O ${f2(b.open)}  H ${f2(b.high)}  L ${f2(b.low)}  C ${f2(b.close)}  Vol ${Math.round(b.volume)}` +
    (rv != null ? `  RVOL ${rv.toFixed(1)}${E.rvol[i].sameTime ? "" : "*"}` : "") + (rsi != null ? `  RSI ${rsi.toFixed(0)}` : "") + (atr ? `  ATR ${f2(atr)}` : "");
});

// ----------------------------------------------------------- urgent trade ---
function nowSec() {
  const E = S.engine;
  return S.replay && E?.bars.length ? E.bars[E.bars.length - 1].time + E.tfSec : Date.now() / 1000;
}
function livePrice() { const E = S.engine; return (S.forming || E?.bars[E.bars.length - 1])?.close; }

function runUrgent() {
  const E = S.engine;
  if (!E) return;
  const windowMin = +$("urgentWin").value;
  const rec = recommend(E, { windowMin, price: livePrice(), cfg, nowSec: nowSec() });
  clearSpot();
  S.urgent = { rec, shown: false, hits: {} };
  renderer.setUrgent(null);
  renderUrgent();
  showChartOnPhone();
  if (rec.kind !== "none") {
    notifier.notify({ key: `urgent-${rec.createdAt}`, kind: "signal", force: true, title: `Urgent trade (${windowMin} min): ${rec.dir === 1 ? "LONG" : "SHORT"}`, body: urgentMessage(rec, S.tf) });
  }
}

function showUrgent(on) {
  const u = S.urgent;
  if (!u || u.rec.kind === "none") return;
  u.shown = on;
  renderer.setUrgent(on ? { ...u.rec.plan, kind: u.rec.kind, dir: u.rec.dir } : null);
  renderUrgent();
}

function clearUrgent() {
  S.urgent = null;
  renderer.setUrgent(null);
  $("urgentCard").hidden = true;
}

function renderUrgent() {
  const u = S.urgent, card = $("urgentCard");
  if (!u) { card.hidden = true; return; }
  const r = u.rec, body = $("uBody");
  card.hidden = false;
  $("uPlus").disabled = $("uMinus").disabled = r.kind === "none";
  $("uPlus").setAttribute("aria-pressed", String(u.shown));
  const side = r.dir === 1 ? "LONG" : "SHORT";
  $("uTitle").textContent = r.kind === "now" ? `${side} at market now` : r.kind === "limit" ? `${side} limit order` : `No A+ trade in ${r.windowMin} min`;
  $("uTitle").className = r.kind === "none" ? "" : r.dir === 1 ? "long" : "short";
  const parts = [];
  if (r.kind !== "none") {
    const p = r.plan;
    const ps = positionSize({ balance: +$("ps-balance").value || cfg.accountBalance, riskPct: +$("ps-risk").value || cfg.riskPct, stopDistance: p.risk, contractSize: +$("ps-size").value || cfg.contractSize });
    const g = el("div", "ugrid");
    const row = (k, v, cls) => g.append(el("span", "muted", k), el("b", cls || "", v));
    row("Entry", f2(p.entry), "grade"); row("Stop-loss", f2(p.sl), "short"); row("Take profit (1:2)", f2(p.tp), "long");
    row("Move SL to breakeven at", f2(p.be)); row("Risk per oz", f2(p.risk)); row("Size at your risk %", ps.lots ? `${ps.lots.toFixed(2)} lots` : "—");
    if (p.tp2) row("Further target (TP2)", f2(p.tp2));
    parts.push(g);
  }
  const state = urgentState();
  parts.push(el("div", "ustate " + state.cls, state.text));
  // when the plan is on the chart the card shrinks so it doesn't hide the lines
  const details = el("details");
  details.open = !u.shown;
  details.append(el("summary", "muted small", u.shown ? "Why this trade" : "Why"));
  const ul = el("ul");
  for (const t of r.reasons) ul.append(el("li", "", t));
  details.append(ul);
  if (r.kind === "limit") details.append(el("p", "muted", "This is a likely setup, not a confirmed star. Enter only if a confirmation candle closes in the zone."));
  details.append(el("p", "muted small", TEST_STATS + " Not financial advice."));
  parts.push(details);
  if (r.kind !== "none") parts.push(el("p", "muted small", u.shown ? "Shown on the chart. Press − to remove it." : "Press + to draw entry, SL and TP on the chart."));
  body.replaceChildren(...parts);
}

function urgentState() {
  const u = S.urgent, r = u.rec, h = u.hits, t = fmtTime(r.expiresAt, cfg.timezone);
  if (h.sl) return { cls: "short", text: h.be ? "Stopped at breakeven." : "Stop-loss hit." };
  if (h.tp) return { cls: "long", text: "Take profit (1:2) hit." };
  if (h.be) return { cls: "long", text: "1R reached: move the stop to breakeven." };
  if (h.entry || r.kind === "now") return { cls: "grade", text: r.kind === "now" ? `Enter now. Signal from ${fmtTime(r.createdAt, cfg.timezone)}.` : "Price reached the entry: watch for the confirmation candle." };
  if (r.kind === "none") return { cls: "muted", text: `Checked at ${fmtTime(r.createdAt, cfg.timezone)}. Try again later or pick a longer window.` };
  if (nowSec() > r.expiresAt) return { cls: "muted", text: `Expired at ${t}: price didn't reach the entry.` };
  return { cls: "grade", text: `Valid until ${t} (${cfg.timezone}). Waiting for price to reach ${f2(r.plan.entry)}.` };
}

/** Follow the urgent plan on every price update. */
function trackUrgent(bar) {
  const u = S.urgent;
  if (!u || u.rec.kind === "none" || u.hits.sl || u.hits.tp) return;
  const r = u.rec, p = r.plan, d = r.dir, h = u.hits;
  const say = (k, title, body, kind = "info") => { if (h[k]) return; h[k] = true; notifier.notify({ key: `urgent-${k}-${r.createdAt}`, kind, force: true, title, body }); };
  const entered = r.kind === "now" || h.entry;
  if (!entered) {
    if (nowSec() > r.expiresAt) { if (!h.expired) { h.expired = true; renderUrgent(); } return; }
    if (d === 1 ? bar.low <= p.entry : bar.high >= p.entry) say("entry", "Urgent trade: entry reached", `${d === 1 ? "LONG" : "SHORT"} zone at ${f2(p.entry)}. Wait for the confirmation candle.`, "approach");
  } else {
    const sl = h.be ? p.entry : p.sl;
    if (d === 1 ? bar.low <= sl : bar.high >= sl) say("sl", h.be ? "Urgent trade: breakeven stop" : "Urgent trade: SL hit", `Stop at ${f2(sl)}.`, "sl");
    else if (d === 1 ? bar.high >= p.tp : bar.low <= p.tp) say("tp", "Urgent trade: TP hit (1:2)", `Take profit at ${f2(p.tp)}.`, "tp");
    else if (d === 1 ? bar.high >= p.be : bar.low <= p.be) say("be", "Urgent trade: 1R reached", `Move the stop to breakeven at ${f2(p.entry)}.`, "tp");
  }
  renderUrgent();
}

/** A real A+ star on the recommended order block confirms the limit setup. */
function urgentEvents(events) {
  const u = S.urgent;
  if (!u || u.rec.kind !== "limit") return;
  for (const ev of events) {
    if (ev.type === "signal" && ev.setup.obId === u.rec.obId && ev.setup.grade === "A+") {
      notifier.notify({ key: `urgent-confirm-${u.rec.createdAt}`, kind: "signal", force: true, title: "Urgent trade confirmed: A+ star", body: signalMessage(ev.setup, S.tf) });
    }
  }
}

$("urgentBtn").addEventListener("click", runUrgent);
$("uPlus").addEventListener("click", () => showUrgent(true));
$("uMinus").addEventListener("click", () => showUrgent(false));
$("uClose").addEventListener("click", clearUrgent);
setInterval(() => { if (S.urgent) renderUrgent(); }, 15000);

/** On a phone, bring the chart (with the trade box) to the top; the card sits right under it. */
function showChartOnPhone() {
  if (window.innerWidth < 900) $("chart").scrollIntoView({ block: "start", behavior: "smooth" });
}

// -------------------------------------------------------------- spot trade ---
// 1-minute only. Gives the best graded idea for the next 15 minutes and keeps
// watching: if a better graded setup fires inside the window, the card upgrades.
const GRADE_RANK = { "A+": 4, A: 3, B: 2, C: 1, "-": 0 };

function sizeFor(risk) {
  return positionSize({ balance: +$("ps-balance").value || cfg.accountBalance, riskPct: +$("ps-risk").value || cfg.riskPct, stopDistance: risk, contractSize: +$("ps-size").value || cfg.contractSize });
}

function runSpot() {
  if (S.tf !== "1m") {
    // switch to the 1-minute chart, then run once it has loaded
    S.pendingSpot = true;
    document.querySelector('[data-tf="1m"]')?.click();
    return;
  }
  const E = S.engine;
  if (!E) return;
  const rec = spotRecommend(E, { price: livePrice(), nowSec: nowSec() });
  clearUrgent();                 // one trade card at a time
  setSpot(rec, true, false);
  showChartOnPhone();
}

/** alert: true when the card changed on its own (an upgrade), so the user may not be looking. */
function setSpot(rec, shown, alert) {
  S.spot = { rec, shown: shown && rec.kind !== "none", hits: {} };
  drawSpot(true);
  renderSpot();
  if (alert && rec.kind !== "none") {
    notifier.notify({ key: `spot-${rec.createdAt}-${rec.grade}`, kind: rec.grade === "C" ? "info" : "signal", force: true,
      title: `Spot trade ${rec.grade}: ${rec.dir === 1 ? "BUY" : "SELL"}${rec.grade === "C" ? " (low quality)" : ""}`, body: spotMessage(rec) });
  }
}

/** Draw (or remove) the position tool for the current card. fresh: start it at the latest candle. */
function drawSpot(fresh = false) {
  const u = S.spot;
  if (!u || !u.shown || u.rec.kind === "none") { renderer.setSpot(null); return; }
  const p = u.rec.plan, ps = sizeFor(p.risk);
  renderer.setSpot({ dir: p.dir ?? u.rec.dir, entry: p.entry, sl: p.sl, tp: p.tp, kind: u.rec.kind, grade: u.rec.grade === "C" && u.rec.confidence != null ? `C ${Math.round(u.rec.confidence * 100)}%` : u.rec.grade, lots: ps.lots, oz: ps.ounces, keepPlace: !fresh });
}

/** The user dragged the tool on the chart: the card and alerts follow their levels. */
renderer.onPositionChange = (pos, done) => {
  const u = S.spot;
  if (!u || !pos) return;
  const risk = Math.abs(pos.entry - pos.sl), ps = sizeFor(risk);
  pos.oz = ps.ounces; pos.lots = ps.lots;
  u.rec.plan = { ...u.rec.plan, entry: pos.entry, sl: pos.sl, tp: pos.tp, risk, rr: Math.abs(pos.tp - pos.entry) / risk };
  u.edited = true;
  if (done) renderSpot();
};

/** Manual Long / Short tool at the live price: stop max(1 ATR, $2.50), target 2R. Drag to adjust. */
function placeManual(dir) {
  const E = S.engine, price = livePrice();
  if (!E || price == null) return;
  const atr = E.atr[E.atr.length - 1] || 2.5, risk = Math.max(atr, 2.5);
  clearUrgent();
  setSpot({
    kind: "manual", grade: "", dir, createdAt: nowSec(), expiresAt: Infinity, price,
    plan: { dir, entry: price, sl: price - dir * risk, tp: price + dir * 2 * risk, risk, rr: 2 },
    reasons: ["Placed by you. Drag the squares to set stop and target, the left circle (or the box) to move it, the right circle to change its width."],
  }, true, false);
  showChartOnPhone();
}

function showSpot(on) {
  const u = S.spot;
  if (!u || u.rec.kind === "none") return;
  u.shown = on;
  drawSpot();
  renderSpot();
}

function clearSpot() {
  S.spot = null;
  renderer.setSpot(null);
  $("spotCard").hidden = true;
}

function renderSpot() {
  const u = S.spot, card = $("spotCard");
  if (!u) { card.hidden = true; return; }
  const r = u.rec, body = $("sBody");
  card.hidden = false;
  card.dataset.grade = r.grade;
  $("sPlus").disabled = $("sMinus").disabled = r.kind === "none";
  $("sPlus").setAttribute("aria-pressed", String(u.shown));
  const side = r.dir === 1 ? "BUY" : "SELL";
  $("sGrade").textContent = r.grade === "C" && r.confidence != null ? `C ${Math.round(r.confidence * 100)}%` : r.grade;
  $("sGrade").style.display = r.kind === "manual" ? "none" : "";
  $("sTitle").textContent = r.kind === "none" ? "Spot trade" : r.kind === "manual" ? `${r.dir === 1 ? "Long" : "Short"} position ${f2(r.plan.entry)}`
    : r.kind === "limit" ? `${side} limit ${f2(r.plan.entry)}` : `${side} now ${f2(r.plan.entry)}`;
  $("sTitle").className = r.kind === "none" ? "" : r.dir === 1 ? "long" : "short";
  const parts = [];
  if (S.provider && !S.provider.hasVolume && S.provider.id !== "demo") parts.push(el("p", "swarn", (volumeOff() ? "Binance volume is off" : "This feed has no volume") + ", so A+ and A setups (they need above-normal volume) can't fire here. The backtest needed volume: without it those rules lost money. " + (volumeOff() ? "Tap the Binance volume button above the chart to turn it on." : "Use OANDA or Binance for A+/A alerts.")));
  if (S.provider?.id === "twelvedata" && S.provider.hasVolume && (r.grade === "A" || r.grade === "A+")) parts.push(el("p", "swarn", "This setup used Binance volume. The backtest numbers came from a different volume feed, so treat them as a guide and paper-trade first."));
  if (r.grade === "C") {
    const c = r.confidence != null ? Math.round(r.confidence * 100) : null, be = Math.round(100 / (1 + r.plan.rr));
    if (c != null) {
      const m = el("div", "sconf");
      const bar = el("div", "sconfbar"); const fill = el("i"); fill.style.width = `${c}%`; const mark = el("b"); mark.style.left = `${be}%`; bar.append(fill, mark);
      m.append(el("span", "", `Confidence ${c}%`), bar, el("span", "muted small", `chance of reaching 1:${r.plan.rr} before the stop${r.kind === "limit" ? " once filled" : ""} · break-even needs ${be}%`));
      parts.push(m);
    }
    parts.push(el("p", "swarn", "Low quality: no tested setup within 15 minutes. C ideas lost about −0.2R per trade in testing; skipping is the better trade."));
  }
  if (r.kind !== "none") {
    const p = r.plan, ps = sizeFor(p.risk);
    const box = el("div", "spos");
    const tp = el("div", "spos-tp");
    tp.append(el("span", "", "Take profit"), el("b", "", f2(p.tp)), el("span", "", `+${f2(Math.abs(p.tp - p.entry))} · ${p.rr.toFixed(1)}R${ps.ounces ? ` · +$${(Math.abs(p.tp - p.entry) * ps.ounces).toFixed(0)}` : ""}`));
    const en = el("div", "spos-en");
    en.append(el("span", "", r.kind === "limit" ? "Entry (limit)" : "Entry (market)"), el("b", "", f2(p.entry)), el("span", "", `RR 1:${p.rr.toFixed(1)}${ps.lots ? ` · ${ps.lots.toFixed(2)} lots` : ""}`));
    const sl = el("div", "spos-sl");
    sl.append(el("span", "", "Stop-loss"), el("b", "", f2(p.sl)), el("span", "", `−${f2(p.risk)} · 1R${ps.riskAmount ? ` · −$${ps.riskAmount.toFixed(0)}` : ""}`));
    if (r.dir === 1) box.append(tp, en, sl); else box.append(sl, en, tp);
    parts.push(box);
  }
  const state = spotState();
  parts.push(el("div", "ustate " + state.cls, state.text));
  const details = el("details");
  details.open = !u.shown;
  details.append(el("summary", "muted small", "Why this trade"));
  const ul = el("ul");
  for (const t of r.reasons) ul.append(el("li", "", t));
  if (r.kind !== "manual") details.append(ul, el("p", "muted small", (SPOT_STATS[r.grade] || "") + " " + SPOT_STATS.all));
  else details.append(ul);
  parts.push(details);
  if (u.edited && r.kind !== "manual") parts.push(el("p", "muted small", "Levels adjusted by you on the chart; the grade and backtest numbers are for the original levels."));
  if (r.kind !== "none") parts.push(el("p", "muted small", u.shown ? "Drag the squares on the chart to set stop and target, the circles to move or widen the box. Press − to remove it." : "Press + to draw the position box on the chart."));
  body.replaceChildren(...parts);
}

function spotState() {
  const u = S.spot, r = u.rec, h = u.hits;
  if (h.sl) return { cls: "short", text: "Stop-loss hit." };
  if (h.tp) return { cls: "long", text: "Take profit hit." };
  if (r.kind === "none") return { cls: "muted", text: r.reasons[0] };
  if (r.kind === "manual") return { cls: "grade", text: "Your position: you'll get an alert at the stop or the target." };
  const t = fmtTime(r.expiresAt, cfg.timezone);
  if (r.grade === "C" && !h.entry && r.kind !== "limit") return { cls: "muted", text: `Optional, low quality: only if you accept ${Math.round((r.confidence ?? 0) * 100)}% odds. Watching until ${t} for a better setup.` };
  if (h.entry || r.kind !== "limit") return { cls: "grade", text: r.kind === "limit" ? "In the trade: managing to SL or TP." : `Enter now. Watching until ${t} for a better setup.` };
  if (h.tap) return { cls: "grade", text: "Price reached the level: enter only if this 1m candle closes back with a long wick." };
  if (nowSec() > r.expiresAt) return { cls: "muted", text: `Expired at ${t}: price didn't reach the entry. Press Spot trade again.` };
  return { cls: "grade", text: `Valid until ${t} (${cfg.timezone}). Waiting for ${f2(r.plan.entry)}; upgrades automatically if a better setup fires.` };
}

/** On each closed 1m candle inside the window, upgrade to a better graded idea. */
function spotOnClose() {
  const u = S.spot, E = S.engine;
  if (!u || S.tf !== "1m" || !E || u.hits.entry || u.hits.sl || u.hits.tp || u.rec.kind === "manual" || u.edited) return;
  if (u.rec.kind !== "limit" && u.rec.kind !== "none" && GRADE_RANK[u.rec.grade] >= 3) return;
  if (nowSec() > u.rec.expiresAt) { renderSpot(); return; }
  const next = spotRecommend(E, { price: E.bars[E.bars.length - 1].close, nowSec: nowSec() });
  if (next.kind === "now" && GRADE_RANK[next.grade] > GRADE_RANK[u.rec.grade]) {
    next.expiresAt = u.rec.expiresAt;
    setSpot(next, u.shown || u.rec.kind === "none", true);
  } else renderSpot();
}

/** Follow the spot plan on every price update. */
function trackSpot(bar) {
  const u = S.spot;
  if (!u || u.rec.kind === "none" || u.hits.sl || u.hits.tp) return;
  const r = u.rec, p = r.plan, d = r.dir, h = u.hits;
  const say = (k, title, body, kind = "info") => { if (h[k]) return; h[k] = true; notifier.notify({ key: `spot-${k}-${r.createdAt}`, kind, force: true, title, body }); };
  const entered = r.kind !== "limit" || h.entry;
  if (!entered) {
    if (nowSec() > r.expiresAt) return;
    const touched = d === 1 ? bar.low <= p.entry : bar.high >= p.entry;
    if (touched) {
      // grade C limits fill at the level; grade B waits for the confirmation candle
      if (r.grade === "C") say("entry", "Spot trade: limit filled", `${d === 1 ? "BUY" : "SELL"} at ${f2(p.entry)}.`, "approach");
      else say("tap", "Spot trade: level reached", `Watch the 1m candle at ${f2(p.entry)} for a rejection wick before entering.`, "approach");
    }
    if (h.tap && bar.complete) {
      const rg = bar.high - bar.low || 1e-9, w = (d === 1 ? Math.min(bar.open, bar.close) - bar.low : bar.high - Math.max(bar.open, bar.close)) / rg;
      if (w >= 0.5 && (bar.close - p.entry) * d > 0 && (bar.close - p.sl) * d > 0) {
        // confirmed: enter at the candle close, keep the stop, same R multiple
        const risk = Math.abs(bar.close - p.sl);
        r.plan = { ...p, entry: bar.close, risk, tp: bar.close + d * p.rr * risk };
        say("entry", "Spot trade: confirmed", spotMessage(r), "signal");
        drawSpot();
      }
    }
  } else {
    if (d === 1 ? bar.low <= p.sl : bar.high >= p.sl) say("sl", "Spot trade: SL hit", `Stop at ${f2(p.sl)}.`, "sl");
    else if (d === 1 ? bar.high >= p.tp : bar.low <= p.tp) say("tp", "Spot trade: TP hit", `Take profit at ${f2(p.tp)} (${p.rr.toFixed(1)}R).`, "tp");
  }
  renderSpot();
}

$("spotBtn").addEventListener("click", runSpot);

// ------------------------------------------------------- spot trade alerts ---
// Every closed 1m candle is checked for grade A and B spot setups. Each one sends a
// notification and lands in the bell list with a red unread count.
const ALERTS_KEY = "xau-spot-alerts-v1";
const AL = (() => { try { return JSON.parse(localStorage.getItem(ALERTS_KEY)) || { list: [], unread: 0 }; } catch { return { list: [], unread: 0 }; } })();
const saveAlerts = () => { try { localStorage.setItem(ALERTS_KEY, JSON.stringify(AL)); } catch { /* ignore */ } };

function spotAuto() {
  const E = S.engine;
  if (S.tf !== "1m" || !E || E.bars.length < 30) return;
  const s = spotSignals(E)[0];
  if (!s) return;
  const key = `spot-auto-${s.time}-${s.type}-${s.dir}`;
  if (AL.list.some((a) => a.key === key)) return;
  const rule = RULES[s.type], side = s.dir === 1 ? "BUY" : "SELL";
  const a = { key, t: s.time + 60, grade: s.grade, name: rule.name + (s.sweep ? ` after ${s.sweep} sweep` : ""), dir: s.dir, entry: s.entry, sl: s.sl, tp: s.tp, rr: s.rr, risk: s.risk, replay: !!S.replay };
  AL.list.unshift(a);
  AL.list = AL.list.slice(0, 50);
  AL.unread++;
  saveAlerts();
  renderBell(true);
  notifier.notify({
    key, kind: "signal", force: true,
    title: `Spot ${a.grade} ${side} triggered: ${rule.name}`,
    body: `XAUUSD 1m ${side} ${f2(s.entry)} | SL ${f2(s.sl)} | TP ${f2(s.tp)} | RR 1:${s.rr.toFixed(1)}`,
    entry: { dir: s.dir, grade: a.grade, rr: s.rr },
  });
}

function renderBell(ring = false) {
  const dot = $("bellDot");
  dot.hidden = AL.unread === 0;
  dot.textContent = AL.unread > 9 ? "9+" : String(AL.unread);
  $("bellBtn").setAttribute("aria-label", `Spot trade alerts${AL.unread ? `, ${AL.unread} new` : ""}`);
  if (ring) { const b = $("bellBtn"); b.classList.remove("ring"); void b.offsetWidth; b.classList.add("ring"); }
  if (!$("bellPanel").hidden) renderBellList();
}

function renderBellList() {
  const list = $("bellList");
  const nv = S.provider && !S.provider.hasVolume && S.provider.id !== "demo";
  $("bellNoVol").hidden = !nv;
  $("bellNoVol").textContent = volumeOff() ? "Binance volume is off, so only grade B alerts can fire. Tap the Binance volume button above the chart to turn it on." : "Your feed has no volume, so only grade B alerts can fire. Switch to OANDA or Binance in Settings for A+/A alerts.";
  if (!AL.list.length) { list.replaceChildren(el("p", "muted small", "No alerts yet. They appear here when a grade A or B setup fires on the 1-minute chart.")); return; }
  list.replaceChildren(...AL.list.map((a, k) => {
    const b = el("button", "balert" + (a.unread ? " unread" : ""));
    const g = el("span", "sgrade" + (a.grade === "B" ? " bg-B" : ""), a.grade);
    const side = a.dir === 1 ? "BUY" : "SELL";
    const l1 = el("span", a.dir === 1 ? "long" : "short", `${side} · ${a.name} · ${fmtTime(a.t, cfg.timezone)}${a.replay ? " (replay)" : ""}`);
    const l2 = el("span", "bl2", `Entry ${f2(a.entry)} · SL ${f2(a.sl)} · TP ${f2(a.tp)} · 1:${a.rr.toFixed(1)}`);
    b.append(g, l1, l2);
    b.addEventListener("click", () => showAlert(AL.list[k]));
    return b;
  }));
}

function openBell(open) {
  const p = $("bellPanel");
  p.hidden = !open;
  $("bellBtn").setAttribute("aria-expanded", String(open));
  if (open) {
    // what was unread is highlighted this time, then marked read
    AL.list.forEach((a, k) => { a.unread = k < AL.unread; });
    AL.unread = 0;
    renderBell();                       // also redraws the list with the new ones highlighted
    AL.list.forEach((a) => { a.unread = false; });
    saveAlerts();
  }
}

/** Draw an alert's trade on the chart with the position box and card. */
function showAlert(a) {
  openBell(false);
  if (S.tf !== "1m") { document.querySelector('[data-tf="1m"]')?.click(); }
  clearUrgent();
  setSpot({
    kind: "now", grade: a.grade, dir: a.dir, createdAt: a.t, expiresAt: a.t + 15 * 60, price: a.entry,
    plan: { type: "alert", dir: a.dir, entry: a.entry, sl: a.sl, tp: a.tp, risk: a.risk, rr: a.rr },
    reasons: [`${a.name} fired at ${fmtTime(a.t, cfg.timezone)} (${a.dir === 1 ? "long" : "short"})`, "Levels as alerted; check that price is still near the entry before you act."],
  }, true, false);
  showChartOnPhone();
}

$("bellBtn").addEventListener("click", (e) => { e.stopPropagation(); openBell($("bellPanel").hidden); });
$("bellClose").addEventListener("click", () => openBell(false));
$("bellClear").addEventListener("click", () => { AL.list = []; AL.unread = 0; saveAlerts(); renderBell(); });
document.addEventListener("click", (e) => { if (!$("bellPanel").hidden && !e.target.closest(".bellwrap")) openBell(false); });
navigator.serviceWorker?.addEventListener?.("message", (e) => { if (e.data?.type === "open-alerts") openBell(true); });
if (location.hash === "#alerts") setTimeout(() => openBell(true), 500);
renderBell();
// a service worker lets Android show system notifications; harmless where unsupported
if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("sw.js").catch(() => {});
$("toolLong").addEventListener("click", () => placeManual(1));
$("toolShort").addEventListener("click", () => placeManual(-1));
$("sPlus").addEventListener("click", () => showSpot(true));
$("sMinus").addEventListener("click", () => showSpot(false));
$("sClose").addEventListener("click", clearSpot);
setInterval(() => { if (S.spot) renderSpot(); }, 15000);

// ------------------------------------------------------------------ replay ---
function enterReplay() {
  if (!S.engine || S.engine.bars.length < 250) { toastErr("Not enough data", "Replay needs at least 250 loaded candles."); return; }
  stopLive();
  clearUrgent();
  clearSpot();
  setStatus({ state: "delayed", message: "Replay mode (live paused)" });
  S.replay = new Replay({ cfg, tf: S.tf, hasVolume: S.provider.hasVolume, volumeSeed: S.provider.volumeSeed, bars: S.engine.bars.slice(), h15: S.h15, h60: S.h60 });
  S.liveEngine = S.engine;
  S.engine = S.replay.engine;
  S.forming = null;
  $("replaybar").hidden = false;
  $("replayBtn").textContent = "Exit replay";
  renderVolumeButton();
  renderer.setAll(S.engine, null);
  renderer.showRecent(150);
  replayUI();
}
function replayUI() {
  const r = S.replay;
  $("rpPos").textContent = `Candle ${r.pos} of ${r.all.length} · ${fmtTime(r.all[Math.max(0, r.pos - 1)].time, cfg.timezone, true)}`;
  $("rpPlay").textContent = r.playing ? "Pause" : "Play";
  refreshPanels();
}
function replayStep(ev) {
  if (ev) {
    const bar = S.engine.bars[S.engine.bars.length - 1];
    renderer.appendClosed(S.engine); handleEvents(ev, true); urgentEvents(ev); trackUrgent(bar); spotOnClose(); spotAuto(); trackSpot(bar);
  }
  replayUI();
}
function exitReplay(restart = true) {
  if (!S.replay) return;
  S.replay.pause();
  S.replay = null;
  $("replaybar").hidden = true;
  $("replayBtn").textContent = "Replay";
  renderVolumeButton();
  if (restart) start();
}
$("replayBtn").addEventListener("click", () => (S.replay ? exitReplay() : enterReplay()));
$("rpExit").addEventListener("click", () => exitReplay());
$("rpStep").addEventListener("click", () => { if (S.replay) { S.replay.pause(); replayStep(S.replay.step()); } });
$("rpPlay").addEventListener("click", () => {
  const r = S.replay; if (!r) return;
  if (r.playing) r.pause(); else r.play(+$("rpSpeed").value, replayStep);
  replayUI();
});
$("rpSpeed").addEventListener("change", () => { const r = S.replay; if (r?.playing) r.play(+$("rpSpeed").value, replayStep); });
$("rpAll").addEventListener("click", () => {
  const r = S.replay; if (!r) return;
  r.pause();
  r.runToEnd();                    // fast backtest: no per-candle alerts
  renderer.setAll(S.engine, null);
  $("statsBox").open = true;
  replayUI();
});

// ------------------------------------------------------- keep the feed alive ---
// Phones pause background tabs and drop sockets. When the page comes back, or the feed
// has been silent for 2 minutes while the market is open, reload so no candle is missed.
let hiddenAt = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (!S.replay && hiddenAt && Date.now() - hiddenAt > 45000) {
    const away = (Date.now() - hiddenAt) / 1000;
    notifier.toast("Catching up", "Loading candles missed while the app was in the background.", "info");
    // metered feeds (Twelve Data) fetch only the missed candles in one request
    if (S.provider?.catchUp) S.provider.catchUp(away); else start();
  }
  hiddenAt = 0;
});
setInterval(() => {
  const p = S.provider;
  if (!p || S.replay || document.hidden || p.id === "demo" || !S.engine) return;
  const open = p.id === "binance" || !spotMarketClosed();
  const limit = Math.max(120, (p.expectedGapSec || 0) * 1.5) * 1000;
  if (open && S.lastTick && Date.now() - S.lastTick > limit) {
    S.lastTick = Date.now();
    notifier.toast("Feed went quiet", `No price for ${Math.round(limit / 60000)} minutes: reconnecting.`, "info");
    start();
  }
}, 30000);

// market-hours status refresh
setInterval(() => { if (S.lastStatus && !S.replay) setStatus(S.lastStatus); }, 30000);

start();
