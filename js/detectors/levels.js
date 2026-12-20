// ============================================================================
// MAJOR SUPPORT / RESISTANCE (from 15m and 1H) + fixed reference levels
//
// 1. Swing highs and lows are found on 15m and 1H (pivotLeftHtf / pivotRightHtf).
// 2. Points within srClusterAtr x ATR(15m) of each other are merged into one level.
// 3. A level is MAJOR when it has srMinTouches+ touches, or a strong rejection:
//    a wick >= 50% of the candle range with volume >= srRejectionVolMult x average.
// 4. Strength = touches, volume at touches, recency and timeframe (1H counts more).
// 5. The strongest srMaxPerSide supports (below price) and resistances (above) are kept.
// 6. Role reversal: a level that was closed through and then retested from the
//    other side is flagged `flipped`.
// Fixed levels: previous day high/low, current day open, Asian session high/low,
// previous week high/low (trading day rolls at 17:00 New York) and round numbers.
// ============================================================================
import { ATR, SMA } from "../indicators.js";
import { SwingTracker } from "../structure.js";
import { tradingDay, tradingWeek, sessionsAt } from "../time.js";

function seriesStats(bars, cfg) {
  const atr = new ATR(cfg.atrLen), vma = new SMA(cfg.volMaLen), sw = new SwingTracker(cfg.pivotLeftHtf, cfg.pivotRightHtf);
  const atrs = [], vmas = [];
  for (let i = 0; i < bars.length; i++) { atrs.push(atr.push(bars[i])); vmas.push(vma.push(bars[i].volume)); sw.push(bars, i); }
  return { atrs, vmas, swings: [...sw.highs, ...sw.lows], atr: atrs[atrs.length - 1] };
}

/** Points that feed the clustering, from one HTF series. */
function points(bars, st, tfWeight, cfg, hasVolume) {
  return st.swings.map((s) => {
    const b = bars[s.index], range = b.high - b.low || 1;
    const wick = s.type === "high" ? b.high - Math.max(b.open, b.close) : Math.min(b.open, b.close) - b.low;
    const volRatio = hasVolume && st.vmas[s.index] ? b.volume / st.vmas[s.index] : 1;
    return {
      price: s.price, time: s.time, tfWeight, volRatio,
      rejection: wick / range >= 0.5 && (!hasVolume || volRatio >= cfg.srRejectionVolMult),
    };
  });
}

export function computeMajorLevels({ h15, h60, ltf, price, cfg, hasVolume }) {
  if (!h15?.length) return { levels: [], atr15: null };
  const s15 = seriesStats(h15, cfg), s60 = h60?.length ? seriesStats(h60, cfg) : null;
  const tol = cfg.srClusterAtr * (s15.atr || 1);
  const pts = [...points(h15, s15, 1, cfg, hasVolume), ...(s60 ? points(h60, s60, 1.5, cfg, hasVolume) : [])]
    .sort((a, b) => a.price - b.price);

  // greedy clustering by price
  const clusters = [];
  for (const p of pts) {
    const c = clusters[clusters.length - 1];
    if (c && Math.abs(p.price - c.sum / c.n) <= tol) { c.items.push(p); c.sum += p.price; c.n++; }
    else clusters.push({ items: [p], sum: p.price, n: 1 });
  }
  const now = h15[h15.length - 1].time, span = now - h15[0].time || 1;
  const levels = clusters.map((c) => {
    const lvPrice = c.sum / c.n;
    const touches = c.items.length;
    const vol = c.items.reduce((a, x) => a + x.volRatio, 0) / touches;
    const rejection = c.items.some((x) => x.rejection);
    const last = Math.max(...c.items.map((x) => x.time));
    const tfw = Math.max(...c.items.map((x) => x.tfWeight));
    const strength = touches * 10 + Math.min(vol, 3) * 5 + (rejection ? 10 : 0) + ((last - h15[0].time) / span) * 10 + (tfw - 1) * 10;
    return {
      price: lvPrice, touches, volRatio: vol, rejection, lastTouch: last, strength,
      major: touches >= cfg.srMinTouches || rejection, kind: "sr",
    };
  }).filter((l) => l.major);

  // role reversal: closed through, then retested and held from the other side
  const series = ltf?.length ? ltf : h15;
  for (const l of levels) {
    let side = null, broke = false;
    for (const b of series) {
      if (b.time <= l.lastTouch) continue;
      const s = Math.sign(b.close - l.price);
      if (side == null) { side = s; continue; }
      // a break needs a close clearly beyond the level; the retest must touch it and hold
      if (s && s !== side && Math.abs(b.close - l.price) > tol) { broke = true; side = s; continue; }
      if (broke && Math.abs((side > 0 ? b.low : b.high) - l.price) <= tol && Math.sign(b.close - l.price) === side) l.flipped = true;
    }
  }

  const sup = levels.filter((l) => l.price < price).sort((a, b) => b.strength - a.strength).slice(0, cfg.srMaxPerSide);
  const res = levels.filter((l) => l.price >= price).sort((a, b) => b.strength - a.strength).slice(0, cfg.srMaxPerSide);
  sup.forEach((l) => (l.role = "support"));
  res.forEach((l) => (l.role = "resistance"));
  return { levels: [...sup, ...res], all: levels, atr15: s15.atr, atr60: s60?.atr };
}

/** PDH/PDL, day open, Asian high/low, PWH/PWL. */
export function computeReferenceLevels({ h60, ltf }) {
  const out = [];
  const src = h60?.length ? h60 : ltf;
  if (!src?.length) return out;
  const lastT = (ltf?.length ? ltf : src)[(ltf?.length ? ltf : src).length - 1].time;
  const today = tradingDay(lastT), week = tradingWeek(lastT);

  const byDay = new Map(), byWeek = new Map();
  for (const b of src) {
    const d = tradingDay(b.time), w = tradingWeek(b.time);
    const add = (m, k) => { const x = m.get(k); if (!x) m.set(k, { high: b.high, low: b.low, open: b.open }); else { x.high = Math.max(x.high, b.high); x.low = Math.min(x.low, b.low); } };
    add(byDay, d); add(byWeek, w);
  }
  const days = [...byDay.keys()].filter((k) => k < today).sort((a, b) => a - b);
  const pd = byDay.get(days[days.length - 1]);
  if (pd) out.push({ label: "PDH", price: pd.high, kind: "ref" }, { label: "PDL", price: pd.low, kind: "ref" });
  // day open from the finest data available
  const dayBars = (ltf || []).filter((b) => tradingDay(b.time) === today);
  const td = byDay.get(today);
  if (dayBars.length) out.push({ label: "Day open", price: dayBars[0].open, kind: "ref" });
  else if (td) out.push({ label: "Day open", price: td.open, kind: "ref" });
  const weeks = [...byWeek.keys()].filter((k) => k < week).sort((a, b) => a - b);
  const pw = byWeek.get(weeks[weeks.length - 1]);
  if (pw) out.push({ label: "PWH", price: pw.high, kind: "ref" }, { label: "PWL", price: pw.low, kind: "ref" });

  // Asian session of the current trading day
  const asia = (ltf?.length ? ltf : src).filter((b) => tradingDay(b.time) === today && sessionsAt(b.time).includes("asia"));
  if (asia.length) {
    out.push({ label: "Asia H", price: Math.max(...asia.map((b) => b.high)), kind: "ref" });
    out.push({ label: "Asia L", price: Math.min(...asia.map((b) => b.low)), kind: "ref" });
  }
  return out;
}

export function roundNumbers(lo, hi, step) {
  const out = [];
  if (!(step > 0) || hi - lo > step * 60) return out;
  for (let p = Math.ceil(lo / step) * step; p <= hi; p += step) out.push({ label: String(p), price: p, kind: "round" });
  return out;
}
