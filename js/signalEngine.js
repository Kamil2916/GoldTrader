// ============================================================================
// STAR ENTRY SIGNALS
//
// A star is placed on candle i (on its close, never repainted) only when ALL hold:
//  1. Price tapped a fresh or first-time-mitigated order block, and the tap was
//     within the last `confirmWindow` bars (the OB has been touched once).
//  2. Direction agrees with HTF bias (15m + 1H structure). Exception: the OB sits
//     at a major HTF level AND a CHoCH in the trade direction happened on this
//     timeframe within the last `chochWindow` bars.
//  3. Confirmation candle closes: rejection wick >= rejectionWickPct of range
//     (closing in the trade-side half), an engulfing candle, or a CHoCH out of the zone.
//  4. Volume confirms: the OB impulse came on above-average volume AND the reaction
//     shows either a volume spike with a rejection wick / absorption, or declining
//     volume on the pullback into the zone. (Skipped if the feed has no volume;
//     the grade is then capped at A.)
//  5. A liquidity sweep before entry adds bonus score (not required).
//  6. The trade plan gives RR >= minRR to a realistic target (riskManager.js).
//
// Score (0-100): OB score x 0.4, OB+FVG confluence 10, sweep 10, volume quality
// up to 10, confirmation type up to 10, HTF alignment 10, RR above minimum up to 10.
// Grade: >= gradeAPlus = A+, >= gradeA = A, else B (drawn faintly, no alert).
// ============================================================================
import { buildPlan } from "./riskManager.js";

const range = (b) => b.high - b.low;

export function rejectionWick(b, dir, pct) {
  const r = range(b);
  if (!r) return false;
  const wick = dir === 1 ? Math.min(b.open, b.close) - b.low : b.high - Math.max(b.open, b.close);
  const mid = (b.high + b.low) / 2;
  return wick / r >= pct && (dir === 1 ? b.close >= mid : b.close <= mid);
}

export function engulfing(prev, b, dir) {
  if (!prev) return false;
  return dir === 1
    ? prev.close < prev.open && b.close > b.open && b.close >= prev.open && b.open <= prev.close
    : prev.close > prev.open && b.close < b.open && b.close <= prev.open && b.open >= prev.close;
}

/** Most recent sweep of liquidity against `dir` in the last N bars. */
export function findSweep(E, i, dir) {
  const { bars, cfg } = E;
  const refs = E.liquidityRefs(-dir, i); // longs sweep lows, shorts sweep highs
  for (let k = i; k >= Math.max(0, i - cfg.sweepLookback); k--) {
    const b = bars[k];
    for (const r of refs) {
      if (r.since != null && r.since >= k) continue;
      const swept = dir === 1 ? b.low < r.price && b.close > r.price : b.high > r.price && b.close < r.price;
      if (swept) return { index: k, level: r.price, label: r.label, extreme: dir === 1 ? b.low : b.high };
    }
  }
  return null;
}

function volumeCheck(E, ob, i, dir) {
  const { bars, cfg } = E;
  if (!E.hasVolume) return { pass: true, skipped: true, quality: 0, text: "volume unavailable" };
  const impulseOk = ob.impulseVolRatio != null && ob.impulseVolRatio >= 1;
  if (bars.slice(Math.max(0, ob.firstTap - 3), i + 1).some((b) => b.volMissing)) return { pass: false, quality: 0, text: "volume missing" };
  // (a) spike with rejection wick or absorption between tap and now
  for (let k = ob.firstTap; k <= i; k++) {
    const avg = E.volMA[k - 1];
    if (!avg) continue;
    const b = bars[k];
    const spike = b.volume >= cfg.volSpikeMult * avg;
    const absorb = spike && range(b) && Math.abs(b.close - b.open) / range(b) <= cfg.absorptionBodyPct;
    if (spike && (rejectionWick(b, dir, cfg.rejectionWickPct) || absorb)) {
      return { pass: impulseOk, quality: 10, text: absorb ? "absorption at OB" : "volume spike rejection" };
    }
  }
  // (b) declining volume on the pullback into the zone: over the 4 bars up to the
  //     tap, volume trends down (last < first, least-squares slope < 0), stays
  //     below average and has no spike (no aggressive selling/buying into the OB)
  const t = ob.firstTap;
  if (t >= 4) {
    const v = [3, 2, 1, 0].map((k) => bars[t - k].volume);
    const avg = E.volMA[t - 4];
    const slope = (-1.5 * v[0] - 0.5 * v[1] + 0.5 * v[2] + 1.5 * v[3]) / 5;
    const mean = v.reduce((a, x) => a + x, 0) / 4;
    if (avg && v[3] < v[0] && slope < 0 && mean < avg && Math.max(...v) < cfg.volSpikeMult * avg) {
      return { pass: impulseOk, quality: 7, text: "declining volume on pullback" };
    }
  }
  return { pass: false, quality: 0, text: impulseOk ? "no volume reaction" : "weak impulse volume" };
}

/** Evaluate candle i for stars. Returns { signals, rejections }. */
export function evaluateSignals(E, i) {
  const { bars, cfg } = E;
  const b = bars[i], prev = bars[i - 1], atr = E.atr[i];
  const signals = [], rejections = [];
  if (!atr) return { signals, rejections };
  // funnel: how many OB taps survive each rule (shown in the stats panel for tuning)
  const F = (E.funnel ||= { tap: 0, htf: 0, confirm: 0, volume: 0, rr: 0 });

  for (const ob of E.obs.active()) {
    if (ob.signalled || ob.firstTap == null || ob.touches > 1) continue;      // rule 1
    if (i - ob.firstTap > cfg.confirmWindow) continue;
    const dir = ob.dir;
    if (!ob.counted) { ob.counted = true; F.tap++; }
    const reasons = [`${dir === 1 ? "Bull" : "Bear"} OB ${ob.score}`];

    // rule 2: HTF bias or CHoCH-at-HTF-level exception
    let htfOk = E.htfBias === dir, htfText = dir === 1 ? "HTF bullish" : "HTF bearish";
    if (!htfOk) {
      const near = E.majorLevels().some((l) =>
        Math.abs(l.price - (dir === 1 ? ob.bottom : ob.top)) <= cfg.htfLevelProximityAtr * atr ||
        (l.price >= ob.bottom && l.price <= ob.top));
      const choch = E.structure.events.some((e) => e.kind === "CHoCH" && e.dir === dir && i - e.index <= cfg.chochWindow);
      htfOk = near && choch;
      htfText = "CHoCH at HTF level (counter-bias)";
    }
    if (!htfOk) continue;
    if (!ob.cHtf) { ob.cHtf = true; F.htf++; }

    // rule 3: confirmation candle
    const events = E.structure.events.filter((e) => e.index === i && e.dir === dir);
    let conf = null, confScore = 0;
    if (engulfing(prev, b, dir)) { conf = "engulfing"; confScore = 10; }
    else if (events.some((e) => e.kind === "CHoCH")) { conf = "CHoCH out of zone"; confScore = 10; }
    else if (rejectionWick(b, dir, cfg.rejectionWickPct)) { conf = "rejection wick"; confScore = 8; }
    if (!conf) continue;
    if (!ob.cConf) { ob.cConf = true; F.confirm++; }

    // rule 4: volume
    const vol = volumeCheck(E, ob, i, dir);
    if (cfg.requireVolumeConfirm && !vol.pass) continue;
    F.volume++;

    // rule 5: sweep (bonus)
    const sweep = findSweep(E, i, dir);

    // rule 6: risk:reward to a realistic target
    const plan = buildPlan({ dir, ob, bar: b, atr, sweep, targets: E.targets(dir, i), cfg });
    ob.signalled = true;
    if (!plan.ok) {
      rejections.push({ index: i, time: b.time, dir, reason: plan.reason, ob: ob.id });
      continue;
    }

    F.rr++;
    if (ob.fvgConfluence) reasons[0] = reasons[0].replace("OB", "OB + FVG");
    if (sweep) reasons.push(`${sweep.label} swept`);
    reasons.push(vol.text, conf, htfText);

    let score = ob.score * 0.4 + (ob.fvgConfluence ? 10 : 0) + (sweep ? 10 : 0) + vol.quality + confScore +
      (E.htfBias === dir ? 10 : 0) + Math.min(10, Math.max(0, (plan.rr - cfg.minRR) * 5));
    score = Math.round(Math.min(100, score));
    let grade = score >= cfg.gradeAPlus ? "A+" : score >= cfg.gradeA ? "A" : "B";
    if (vol.skipped && grade === "A+") grade = "A";

    signals.push({
      id: `${b.time}-${dir}-${ob.id}`, index: i, time: b.time, dir, grade, score, plan, obId: ob.id,
      reasons, status: cfg.entryMode === "proximal" ? "pending" : "active",
      hits: {}, outcome: null, r: null,
    });
  }
  return { signals, rejections };
}

/**
 * Track open setups on each close: fills (proximal entries), SL/TP hits, expiry.
 * The stop is checked first inside a bar (conservative).
 */
export function updateSetups(E, i) {
  const { bars, cfg } = E;
  const b = bars[i], events = [];
  for (const s of E.setups) {
    if (s.outcome || i <= s.index) continue;
    const p = s.plan, d = s.dir;
    if (s.status === "pending") {
      if (d === 1 ? b.low <= p.entry : b.high >= p.entry) { s.status = "active"; s.filledAt = i; }
      else if (i - s.index > cfg.proximalFillBars) { s.outcome = "missed"; s.r = 0; events.push({ type: "missed", setup: s }); }
      continue;
    }
    if (d === 1 ? b.low <= p.sl : b.high >= p.sl) {
      s.outcome = "loss"; s.r = -1; s.closedAt = i;
      events.push({ type: "sl", setup: s });
      continue;
    }
    for (const k of ["tp1", "tp2", "tp3"]) {
      if (!s.hits[k] && (d === 1 ? b.high >= p[k].price : b.low <= p[k].price)) {
        s.hits[k] = i;
        events.push({ type: "tp", which: k.toUpperCase(), setup: s });
      }
    }
    if (s.hits.tp2 && !s.outcome) { s.outcome = "win"; s.r = p.rr; s.closedAt = i; }
    else if (i - s.index >= cfg.setupExpiryBars) {
      s.outcome = "expired"; s.r = ((b.close - p.entry) * d) / p.risk; s.closedAt = i;
      events.push({ type: "expired", setup: s });
    }
  }
  return events;
}

export function stats(setups) {
  const done = setups.filter((s) => s.outcome && s.outcome !== "missed");
  const wins = done.filter((s) => s.outcome === "win").length;
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  return {
    signals: setups.length,
    closed: done.length,
    open: setups.filter((s) => !s.outcome).length,
    wins, losses: done.filter((s) => s.outcome === "loss").length,
    winRate: done.length ? (wins / done.length) * 100 : 0,
    avgPlannedRR: avg(setups.map((s) => s.plan.rr)),
    avgR: avg(done.map((s) => s.r)),
    totalR: done.reduce((a, s) => a + s.r, 0),
    byGrade: ["A+", "A", "B"].map((g) => ({ g, n: setups.filter((s) => s.grade === g).length })),
  };
}
