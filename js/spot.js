// ============================================================================
// SPOT TRADE (1-minute chart): always gives a trade idea for the next 15 minutes,
// graded by how well that kind of setup did in the backtest.
//
// Rules were tuned on real XAUUSD 1m candles from Aug 3 to Nov 4 2026 and then
// checked, untouched, on Nov 5 to Dec 4 2026 (Dukascopy ticks, real spread + $0.10
// cost per trade). Every rule needs the stop to be at least max(1 ATR, $2.50) so the
// spread is a small share of the risk, and at most 3.5 ATR.
//
//   FVG tap      first tap of an open fair value gap in London/NY, RVOL >= 1.5,
//                rejection wick >= 50% of the candle, room >= 3R  -> target 3R
//   VWAP pullback  price held one side of VWAP for 5 candles, dips to VWAP and closes
//                back, HTF bias agrees, RVOL >= 1.2, wick >= 50%  -> target 1.5R
//   Band fade    candle pokes outside the VWAP 2-sigma band and closes back inside, in
//                London/NY, wick >= 50%, room >= 2R               -> target 2R
//
// Grades
//   A+ an A setup that swept liquidity (recent swing, equal highs/lows, Asia/PD/PW high or low)
//      on this or the previous candle and closed back: the strongest tier
//   A  FVG tap or VWAP pullback fired on the last closed candle (both held up on the test month)
//   B  Band fade fired (good on the tuning months, lost on the test month), or a tested
//      setup is forming within reach and needs its confirmation candle
//   C  fallback so there is always an idea: nearest level in reach, untested
// ============================================================================
import { sessionsAt } from "./time.js";

// Numbers from running this file over real 1m candles (see README section 5b).
export const SPOT_STATS = {
  "A+": "Grade A+ (an A setup that swept liquidity first): 41 trades, 63% wins, +0.55R each on Aug 3 – Nov 4, and 10 trades, 80% wins, +1.09R each on Nov 5 – Dec 4 2026, after spread. About one every two trading days; small sample.",
  A: "Grade A on the test month (Nov 5 – Dec 4 2026): FVG tap 12 trades, 50% wins, +0.82R each; VWAP pullback 13 trades, 69% wins, +0.53R each, after spread.",
  B: "Grade B is about break-even: forming setups taken after a confirmation candle made +0.12R per trade on the test month (46 trades, 39% wins). The band fade lost −0.31R per trade there.",
  C: "Grade C is not a recommendation: these fallbacks lost about −0.29R per trade on the test month (409 trades, 31% wins). Skipping is the better trade.",
  all: "Grade A and B signals together on the test month: 44 trades, 48% wins, +0.25R per trade (about +2.5R per 10) after spread. Past results, small sample, not financial advice.",
};

export const RULES = {
  fvg: { name: "FVG tap", target: 3, grade: "A" },
  vwap: { name: "VWAP pullback", target: 1.5, grade: "A" },
  band: { name: "VWAP 2σ band fade", target: 2, grade: "B" },
};
const PRIORITY = ["band", "fvg", "vwap"];   // order used in the backtest when two fire together

const inLN = (t) => { const s = sessionsAt(t); return s.includes("london") || s.includes("ny"); };

/** Stop rules shared by every setup: widen to max(1 ATR, $2.50); reject if wider than 3.5 ATR. */
function fixStop(d, entry, sl, atr) {
  const minRisk = Math.max(atr, 2.5);
  if (Math.abs(entry - sl) < minRisk) sl = entry - d * minRisk;
  const risk = Math.abs(entry - sl);
  return risk <= 3.5 * atr ? { sl, risk } : null;
}

/** Room to the nearest opposing major level, in R. */
function roomR(E, d, i, entry, risk) {
  const t = E.targets(d, i);
  return Math.min(...t.majors.map((m) => ((m.price - entry) * d) / risk).filter((x) => x > 0.05), 99);
}

function plan(type, d, entry, sl, risk, extra = {}) {
  const T = RULES[type]?.target ?? 1.5;
  return { type, dir: d, entry, sl, risk, tp: entry + d * T * risk, rr: T, ...extra };
}

/** True if this open FVG is touched for the first time on candle i. */
function firstTap(E, f, d, i, atr) {
  const b = E.bars[i];
  const tapped = d === 1 ? b.low >= f.bottom - 0.05 * atr && b.low <= f.curTop : b.high <= f.top + 0.05 * atr && b.high >= f.curBottom;
  if (!tapped) return false;
  for (let k = f.createdAt + 2; k < i; k++) {
    const p = E.bars[k];
    if (d === 1 ? p.low <= f.top : p.high >= f.bottom) return false;
  }
  return true;
}

/**
 * Tested setups that fire on closed candle i (call after E.push of that candle).
 * Returns plans sorted by backtest priority; empty when nothing fires.
 */
export function spotSignals(E, i = E.bars.length - 1) {
  const out = [];
  const b = E.bars[i], p = E.bars[i - 1], atr = E.atr[i], vw = E.vwap[i];
  if (!b || !p || !atr || !vw || i < 7) return out;
  const range = b.high - b.low || 1e-9;
  const lw = Math.min(b.open, b.close) - b.low, uw = b.high - Math.max(b.open, b.close);
  const ln = inLN(b.time), rv = E.rvol[i]?.value ?? 1;
  for (const d of [1, -1]) {
    const wick = (d === 1 ? lw : uw) / range;
    const closeOk = d === 1 ? b.close > b.open || wick >= 0.4 : b.close < b.open || wick >= 0.4;
    const add = (type, slRaw, extra) => {
      const st = fixStop(d, b.close, slRaw, atr);
      if (!st) return;
      out.push(plan(type, d, b.close, st.sl, st.risk, { index: i, time: b.time, wick, rv, room: roomR(E, d, i, b.close, st.risk), ...extra }));
    };
    // FVG tap: the first open gap of this direction tapped on this candle
    const f = E.fvgs.open().find((g) => g.dir === d && g.createdAt < i - 1 && firstTap(E, g, d, i, atr));
    if (f && closeOk && ln && rv >= 1.5 && wick >= 0.5) {
      const before = out.length;
      add("fvg", d === 1 ? Math.min(f.bottom, b.low) - 0.15 * atr : Math.max(f.top, b.high) + 0.15 * atr, { fvgId: f.id });
      if (out.length > before && out[out.length - 1].room < 3) out.pop();
    }
    // VWAP pullback with the trend
    const touch = d === 1 ? b.low <= vw.vwap + 0.1 * atr && b.close > vw.vwap : b.high >= vw.vwap - 0.1 * atr && b.close < vw.vwap;
    const held = [2, 3, 4, 5, 6].every((k) => E.vwap[i - k] && (E.bars[i - k].close - E.vwap[i - k].vwap) * d > 0);
    if (touch && held && closeOk && E.htfBias === d && rv >= 1.2 && wick >= 0.5) {
      add("vwap", d === 1 ? Math.min(b.low, vw.vwap) - 0.3 * atr : Math.max(b.high, vw.vwap) + 0.3 * atr);
    }
    // VWAP 2-sigma band fade
    const out2 = d === 1 ? b.low < vw.l2 && b.close > vw.l2 : b.high > vw.u2 && b.close < vw.u2;
    if (out2 && closeOk && ln && wick >= 0.5) {
      const before = out.length;
      add("band", d === 1 ? b.low - 0.2 * atr : b.high + 0.2 * atr);
      if (out.length > before && out[out.length - 1].room < 2) out.pop();
    }
  }
  // A+ = an A setup that just swept liquidity (stop-hunt of a recent swing, equal highs/lows,
  // Asia high/low, PDH/PDL or PWH/PWL) on this or the previous candle and closed back.
  for (const s of out) {
    const sw = RULES[s.type].grade === "A" ? (sweepAt(E, s.dir, i) || sweepAt(E, s.dir, i - 1)) : null;
    s.sweep = sw?.label || null;
    s.grade = sw ? "A+" : RULES[s.type].grade;
  }
  return out.sort((a, b2) => GRADE_ORDER[b2.grade] - GRADE_ORDER[a.grade] || PRIORITY.indexOf(a.type) - PRIORITY.indexOf(b2.type));
}

export const GRADE_ORDER = { "A+": 4, A: 3, B: 2, C: 1, "-": 0 };

/** The liquidity level candle k swept and closed back through, for a trade in direction d. */
function sweepAt(E, d, k) {
  const b = E.bars[k];
  if (!b || k < 1) return null;
  return E.liquidityRefs(-d, k - 1).find((r) => (d === 1 ? b.low < r.price && b.close > r.price : b.high > r.price && b.close < r.price)) || null;
}

/**
 * Best idea for the next `windowMin` minutes. Never returns "none" once data is loaded.
 *  kind "now"   a tested rule fired on one of the last 2 closed candles and price is still near its entry
 *  kind "limit" a level within reach: wait for price, then a confirmation candle (grade B) or just the level (C)
 *  kind "market" fallback C when no level is within reach
 */
export function spotRecommend(E, { price, nowSec = Date.now() / 1000, windowMin = 15 } = {}) {
  const n = E.bars.length, i = n - 1, atr = E.atr[i], vw = E.vwap[i];
  const base = { windowMin, createdAt: nowSec, expiresAt: nowSec + windowMin * 60, price };
  if (n < 30 || !atr || !vw || price == null) return { ...base, kind: "none", grade: "-", reasons: ["Not enough 1-minute data loaded yet."] };
  const ln = inLN(E.bars[i].time);

  // 1) a tested setup on the last 2 closed candles, still close to its entry
  for (const k of [i, i - 1]) {
    for (const s of spotSignals(E, k)) {
      const moved = ((price - s.entry) * s.dir) / s.risk;          // + toward TP, - toward SL
      if (moved > 0.3 || moved < -0.5) continue;
      const risk = Math.abs(price - s.sl);
      const p = { ...s, entry: price, risk, tp: s.tp, rr: Math.abs(s.tp - price) / risk };
      const rule = RULES[s.type];
      return {
        ...base, kind: "now", grade: s.grade, dir: s.dir, plan: p,
        reasons: [
          `${rule.name} confirmed on the ${k === i ? "last" : "previous"} closed candle (${fmtSide(s.dir)})`,
          ...(s.sweep ? [`Swept liquidity first (${s.sweep}) and closed back: stop-hunt confirmation, grade A+`] : []),
          `Rejection wick ${(s.wick * 100).toFixed(0)}% of the candle, relative volume ${s.rv.toFixed(1)}×`,
          `Room before the next major level: ${s.room >= 99 ? "clear" : s.room.toFixed(1) + "R"}`,
          `Stop ${p.risk.toFixed(2)} away (at least 1 ATR / $2.50, so spread stays small)`,
        ],
      };
    }
  }

  // 2) forming setups within reach (grade B: need the confirmation candle)
  const reach = atr * Math.sqrt(windowMin);
  const ideas = [];
  const bias = E.htfBias;
  const lastSide = (k) => Math.sign(E.bars[i - k].close - E.vwap[i - k]?.vwap);
  const vwSide = [0, 1, 2, 3, 4].every((k) => E.vwap[i - k] && lastSide(k) === lastSide(0)) ? lastSide(0) : 0;
  if (vwSide !== 0) {
    const d = vwSide, entry = vw.vwap + d * 0.05 * atr, dist = (price - entry) * d;
    const st = fixStop(d, entry, vw.vwap - d * 0.3 * atr, atr);
    if (st && dist >= 0) {
      const tested = bias === d;
      ideas.push({ grade: tested ? "B" : "C", dist, p: plan("vwap", d, entry, st.sl, st.risk),
        why: tested ? `VWAP pullback forming: price has held ${d === 1 ? "above" : "below"} VWAP and the HTF bias agrees`
          : `VWAP pullback, but the HTF bias is ${bias === 0 ? "neutral" : "against it"} (outside the tested rule)` });
    }
  }
  for (const f of E.fvgs.open()) {
    if (f.createdAt >= i) continue;
    const d = f.dir, entry = d === 1 ? f.curTop : f.curBottom, dist = (price - entry) * d;
    if (dist < 0) continue;
    let untouched = true;
    for (let k = f.createdAt + 2; k <= i && untouched; k++) if (d === 1 ? E.bars[k].low <= f.top : E.bars[k].high >= f.bottom) untouched = false;
    if (!untouched) continue;
    const st = fixStop(d, entry, d === 1 ? f.bottom - 0.15 * atr : f.top + 0.15 * atr, atr);
    if (!st) continue;
    const room = roomR(E, d, i, entry, st.risk);
    const tested = ln && room >= 3;
    ideas.push({ grade: tested ? "B" : "C", dist, p: plan("fvg", d, entry, st.sl, st.risk, { room }),
      why: tested ? `Untouched ${d === 1 ? "bullish" : "bearish"} FVG, room ${room >= 99 ? "clear" : room.toFixed(1) + "R"} to the next major level`
        : `Untouched FVG but ${!ln ? "outside London/NY hours" : `only ${room.toFixed(1)}R of room`} (outside the tested rule)` });
  }
  for (const d of [1, -1]) {
    const lvl = d === 1 ? vw.l2 : vw.u2, dist = (price - lvl) * d;
    if (!(dist >= 0)) continue;
    const st = fixStop(d, lvl, lvl - d * 0.5 * atr, atr);
    if (!st) continue;
    const room = roomR(E, d, i, lvl, st.risk);
    ideas.push({ grade: ln && room >= 2 ? "B" : "C", dist, p: plan("band", d, lvl, st.sl, st.risk, { room }),
      why: `Fade at the VWAP 2σ band ${d === 1 ? "below" : "above"} price${ln ? "" : " (outside London/NY hours)"}` });
  }
  const order = { B: 0, C: 1 };
  const inReach = ideas.filter((x) => x.dist <= reach).sort((a, b) => order[a.grade] - order[b.grade] || a.dist - b.dist);
  const best = inReach[0];
  if (best) {
    const p = best.p;
    return {
      ...base, kind: "limit", grade: best.grade, dir: p.dir, plan: p, distance: best.dist, reach,
      reasons: [
        best.why,
        `Price is ${best.dist.toFixed(2)} away; a typical 15-minute move is about ${reach.toFixed(2)}`,
        best.grade === "B" ? "Enter only if a 1m candle taps the level and closes back with a wick of 50% or more" : "Outside the tested rules: treat as a low-quality idea",
      ],
    };
  }

  // 3) fallback so there is always an idea: go with VWAP side and HTF bias at market
  const d = bias !== 0 ? bias : (price >= vw.vwap ? 1 : -1);
  const st = fixStop(d, price, price - d * Math.max(atr, 2.5), atr) || { sl: price - d * Math.max(atr, 2.5), risk: Math.max(atr, 2.5) };
  return {
    ...base, kind: "market", grade: "C", dir: d, plan: plan("trend", d, price, st.sl, st.risk),
    reasons: [
      `No tested setup is forming within reach (typical 15-minute move ${reach.toFixed(2)})`,
      `Fallback: ${fmtSide(d)} with the ${bias !== 0 ? "higher-timeframe bias" : "side of VWAP"}, stop 1 ATR, target 1.5R`,
      "Untested and low quality: skipping is usually better",
    ],
  };
}

const fmtSide = (d) => (d === 1 ? "long" : "short");

export function spotMessage(r) {
  if (r.kind === "none") return r.reasons[0];
  const p = r.plan, side = r.dir === 1 ? "BUY" : "SELL";
  const how = r.kind === "limit" ? `limit ${p.entry.toFixed(2)}` : `now ${p.entry.toFixed(2)}`;
  return `Spot ${r.grade} | XAUUSD 1m ${side} ${how} | SL ${p.sl.toFixed(2)} | TP ${p.tp.toFixed(2)} | RR 1:${p.rr.toFixed(1)}`;
}
