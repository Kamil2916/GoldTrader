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

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const f2 = (n) => (n == null || !Number.isFinite(n) ? "—" : n.toFixed(2));

let cfg = loadConfig();
// "#demo" in the address opens the simulated feed without changing saved settings.
if (location.hash.startsWith("#demo")) cfg.provider = "demo";
const S = {
  tf: location.hash === "#demo5m" ? "5m" : "1m", provider: null, engine: null, forming: null, unsubs: [], h15: [], h60: [],
  selected: null, replay: null, loadId: 0, lastStatus: null,
};

const renderer = new Renderer($("chart"), cfg);
$("chart").appendChild($("legend"));
const notifier = new Notifier(cfg, { toastEl: $("toasts"), onLog: renderLog });

// ---------------------------------------------------------------- loading ---
async function start() {
  const id = ++S.loadId;
  stopLive();
  S.forming = null;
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

    const E = new Engine(cfg, { tf: S.tf, hasVolume: provider.hasVolume });
    E.setHTF([...S.h15], [...S.h60]);
    notifier.muted = true;
    for (const b of closed) E.push(b);          // history: no alerts
    notifier.muted = false;
    S.engine = E;
    renderer.setAll(E, S.forming);
    renderer.showRecent(S.tf === "1m" ? 180 : 150);
    const volNotes = {
      binance: " (traded PAXG token volume, a close proxy for spot gold; delta uses real taker-buy volume)",
      oanda: " (OANDA counts price changes, not contracts; delta is estimated from where each candle closes in its range)",
      demo: " (generated together with the simulated prices; for testing only)",
    };
    $("volnote").textContent = `Volume: ${provider.volumeLabel}${provider.hasVolume ? volNotes[provider.id] || " (count of price changes; delta estimated)" : " (this feed has no volume, so volume rules are skipped, grades are capped at A and VWAP is time-weighted)"}`;
    refreshPanels();
    goLive(provider, id);
  } catch (e) {
    if (id !== S.loadId) return;
    setStatus({ state: "error", message: e.message });
    toastErr("Could not load data", `${e.message}. Check Settings → Data, or switch provider.`);
  }
}

function goLive(provider, id) {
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
  const last = E.bars[E.bars.length - 1];
  if (last && bar.time <= last.time) return;                    // already closed and analysed
  if (S.tf === "15m" || S.tf === "1h") { if (bar.complete) E.updateHTF(S.tf, bar); }
  // A newer bar arrived while ours never got an explicit close: close it now.
  if (S.forming && bar.time > S.forming.time) closeBar({ ...S.forming, complete: true });
  if (bar.complete) { closeBar(bar); S.forming = null; }
  else { S.forming = bar; renderer.updateForming(E, bar); onTick(bar); }
  updatePrice();
}

function closeBar(bar) {
  const E = S.engine;
  const last = E.bars[E.bars.length - 1];
  if (last && bar.time <= last.time) return;
  const events = E.push(bar);       // detections run only here, on close
  renderer.appendClosed(E);
  handleEvents(events, false);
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

// ------------------------------------------------------------------ replay ---
function enterReplay() {
  if (!S.engine || S.engine.bars.length < 250) { toastErr("Not enough data", "Replay needs at least 250 loaded candles."); return; }
  stopLive();
  setStatus({ state: "delayed", message: "Replay mode (live paused)" });
  S.replay = new Replay({ cfg, tf: S.tf, hasVolume: S.provider.hasVolume, bars: S.engine.bars.slice(), h15: S.h15, h60: S.h60 });
  S.liveEngine = S.engine;
  S.engine = S.replay.engine;
  S.forming = null;
  $("replaybar").hidden = false;
  $("replayBtn").textContent = "Exit replay";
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
  if (ev) { renderer.appendClosed(S.engine); handleEvents(ev, true); }
  replayUI();
}
function exitReplay(restart = true) {
  if (!S.replay) return;
  S.replay.pause();
  S.replay = null;
  $("replaybar").hidden = true;
  $("replayBtn").textContent = "Replay";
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

// market-hours status refresh
setInterval(() => { if (S.lastStatus && !S.replay) setStatus(S.lastStatus); }, 30000);

start();
