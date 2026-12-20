// Market structure: swing points, break of structure (BOS), change of character
// (CHoCH) and higher-timeframe bias.

/**
 * Swing pivots, confirmed `right` bars after the pivot candle (so they never repaint).
 * A swing high is a high strictly above the `left` highs before it and not
 * exceeded by the `right` highs after it. Swing lows mirror this.
 */
export class SwingTracker {
  constructor(left = 3, right = 3) { this.left = left; this.right = right; this.highs = []; this.lows = []; }
  /** Call after bars[i] closes. Returns newly confirmed swings. */
  push(bars, i) {
    const p = i - this.right, out = [];
    if (p - this.left < 0) return out;
    const b = bars[p];
    let isH = true, isL = true;
    for (let k = p - this.left; k <= i; k++) {
      if (k === p) continue;
      const strict = k < p;
      if (strict ? bars[k].high >= b.high : bars[k].high > b.high) isH = false;
      if (strict ? bars[k].low <= b.low : bars[k].low < b.low) isL = false;
    }
    if (isH) { const s = { type: "high", index: p, time: b.time, price: b.high, confirmedAt: i }; this.highs.push(s); out.push(s); }
    if (isL) { const s = { type: "low", index: p, time: b.time, price: b.low, confirmedAt: i }; this.lows.push(s); out.push(s); }
    return out;
  }
}

/**
 * BOS / CHoCH on candle close.
 * - Close above the last unbroken swing high: bullish BOS if the trend was already
 *   up (or unknown), bullish CHoCH if the trend was down. Mirror for lows.
 */
export class StructureTracker {
  constructor() { this.trend = 0; this.lastHigh = null; this.lastLow = null; this.events = []; }
  onSwing(s) {
    if (s.type === "high") this.lastHigh = { ...s, broken: false };
    else this.lastLow = { ...s, broken: false };
  }
  push(bars, i) {
    const b = bars[i], out = [];
    if (this.lastHigh && !this.lastHigh.broken && b.close > this.lastHigh.price) {
      this.lastHigh.broken = true;
      const kind = this.trend === -1 ? "CHoCH" : "BOS";
      this.trend = 1;
      out.push({ kind, dir: 1, index: i, level: this.lastHigh.price, swing: this.lastHigh });
    }
    if (this.lastLow && !this.lastLow.broken && b.close < this.lastLow.price) {
      this.lastLow.broken = true;
      const kind = this.trend === 1 ? "CHoCH" : "BOS";
      this.trend = -1;
      out.push({ kind, dir: -1, index: i, level: this.lastLow.price, swing: this.lastLow });
    }
    this.events.push(...out);
    return out;
  }
}

/**
 * Bias from the last two swing highs and lows:
 * higher highs and higher lows = 1 (long only), lower highs and lower lows = -1
 * (short only), anything else = 0. A close beyond the latest swing in the
 * opposite direction overrides it (structure has shifted).
 */
export function swingBias(highs, lows, lastClose) {
  if (highs.length < 2 || lows.length < 2) return 0;
  const [h1, h2] = highs.slice(-2), [l1, l2] = lows.slice(-2);
  let bias = 0;
  if (h2.price > h1.price && l2.price > l1.price) bias = 1;
  else if (h2.price < h1.price && l2.price < l1.price) bias = -1;
  if (bias === 1 && lastClose < l2.price) bias = 0;
  if (bias === -1 && lastClose > h2.price) bias = 0;
  return bias;
}

/** Combine 15m and 1H bias: agreement wins, a neutral one defers to the other, conflict = 0. */
export function combineBias(b15, b60) {
  if (b15 === b60) return b15;
  if (b15 === 0) return b60;
  if (b60 === 0) return b15;
  return 0;
}

/** Full (non-incremental) structure pass, used for the small HTF series. */
export function analyzeSeries(bars, left, right) {
  const sw = new SwingTracker(left, right);
  for (let i = 0; i < bars.length; i++) sw.push(bars, i);
  const last = bars[bars.length - 1];
  return { highs: sw.highs, lows: sw.lows, bias: last ? swingBias(sw.highs, sw.lows, last.close) : 0 };
}
