// Incremental indicators. Each class takes one closed bar at a time via push()
// so the engine never recalculates the whole history on a new candle.

/** Wilder ATR. */
export class ATR {
  constructor(len = 14) { this.len = len; this.n = 0; this.value = null; this.prevClose = null; this.sum = 0; }
  push(b) {
    const tr = this.prevClose == null ? b.high - b.low
      : Math.max(b.high - b.low, Math.abs(b.high - this.prevClose), Math.abs(b.low - this.prevClose));
    this.prevClose = b.close;
    this.n++;
    if (this.n <= this.len) { this.sum += tr; this.value = this.sum / this.n; }
    else this.value = (this.value * (this.len - 1) + tr) / this.len;
    return this.value;
  }
}

/** Wilder RSI. */
export class RSI {
  constructor(len = 14) { this.len = len; this.n = 0; this.ag = 0; this.al = 0; this.prev = null; this.value = null; }
  push(b) {
    if (this.prev == null) { this.prev = b.close; return null; }
    const ch = b.close - this.prev; this.prev = b.close;
    const g = Math.max(ch, 0), l = Math.max(-ch, 0);
    this.n++;
    if (this.n <= this.len) { this.ag += g / this.len; this.al += l / this.len; if (this.n < this.len) return null; }
    else { this.ag = (this.ag * (this.len - 1) + g) / this.len; this.al = (this.al * (this.len - 1) + l) / this.len; }
    this.value = this.al === 0 ? 100 : 100 - 100 / (1 + this.ag / this.al);
    return this.value;
  }
}

/** Rolling simple moving average. */
export class SMA {
  constructor(len) { this.len = len; this.buf = []; this.sum = 0; this.value = null; }
  push(x) {
    this.buf.push(x); this.sum += x;
    if (this.buf.length > this.len) this.sum -= this.buf.shift();
    this.value = this.sum / this.buf.length;
    return this.value;
  }
}

/**
 * Session VWAP with ±1σ and ±2σ bands, reset when `sessionKey` changes.
 * Without volume it falls back to equal weights (TWAP) and says so.
 */
export class VWAP {
  constructor() { this.key = null; }
  push(b, sessionKey, hasVolume) {
    if (sessionKey !== this.key) { this.key = sessionKey; this.w = 0; this.pv = 0; this.pv2 = 0; }
    const tp = (b.high + b.low + b.close) / 3;
    const w = hasVolume ? Math.max(b.volume, 0) : 1;
    this.w += w; this.pv += tp * w; this.pv2 += tp * tp * w;
    if (!this.w) return null;
    const vwap = this.pv / this.w;
    const sd = Math.sqrt(Math.max(this.pv2 / this.w - vwap * vwap, 0));
    return { vwap, u1: vwap + sd, l1: vwap - sd, u2: vwap + 2 * sd, l2: vwap - 2 * sd };
  }
}

/**
 * Buy/sell split of a candle. Uses real taker-buy volume when the feed has it
 * (Binance), otherwise estimates from where the close sits in the range:
 * close at the high = all buying, close at the low = all selling.
 */
export function barDelta(b) {
  if (b.buyVolume != null && b.volume > 0) return 2 * b.buyVolume - b.volume;
  const range = b.high - b.low;
  if (!range) return 0;
  return b.volume * ((b.close - b.low) - (b.high - b.close)) / range;
}

/** Cumulative delta, reset each trading day. */
export class CumDelta {
  constructor() { this.key = null; this.value = 0; }
  push(b, dayKey) {
    if (dayKey !== this.key) { this.key = dayKey; this.value = 0; }
    this.value += barDelta(b);
    return this.value;
  }
}

/**
 * Relative volume against the same time of day on previous days.
 * Falls back to the rolling average until a previous day exists (flagged `sameTime:false`).
 */
export class RVOL {
  constructor(maxDays = 10) { this.byTime = new Map(); this.maxDays = maxDays; }
  /** Load earlier candles' volume ({ time, volume }, oldest first) before the first push. */
  seed(list) {
    for (const b of list) this.record(b.time % 86400, b.volume);
  }
  record(k, volume) {
    const hist = this.byTime.get(k) || [];
    hist.push(volume); if (hist.length > this.maxDays) hist.shift();
    this.byTime.set(k, hist);
  }
  push(b, avgVol) {
    if (b.volMissing) return { value: null, sameTime: false };
    const k = b.time % 86400;
    const hist = this.byTime.get(k) || [];
    let value, sameTime = false;
    if (hist.length) { value = b.volume / (hist.reduce((a, x) => a + x, 0) / hist.length || 1); sameTime = true; }
    else value = avgVol ? b.volume / avgVol : null;
    this.record(k, b.volume);
    return { value, sameTime };
  }
}

/**
 * Volume profile of a set of bars: each bar's volume is spread evenly over the
 * price rows its range covers. Returns rows, POC and the value area (default 70%).
 */
export function volumeProfile(bars, bins = 40, vaShare = 0.7, hasVolume = true) {
  if (!bars.length) return null;
  let lo = Infinity, hi = -Infinity;
  for (const b of bars) { lo = Math.min(lo, b.low); hi = Math.max(hi, b.high); }
  if (hi <= lo) return null;
  const step = (hi - lo) / bins;
  const rows = new Array(bins).fill(0);
  for (const b of bars) {
    const a = Math.min(bins - 1, Math.floor((b.low - lo) / step));
    const z = Math.min(bins - 1, Math.floor((b.high - lo) / step));
    const v = (hasVolume ? b.volume : 1) / (z - a + 1);
    for (let i = a; i <= z; i++) rows[i] += v;
  }
  let poc = 0;
  rows.forEach((v, i) => { if (v > rows[poc]) poc = i; });
  const total = rows.reduce((a, b) => a + b, 0);
  let inVA = rows[poc], up = poc, dn = poc;
  while (inVA < total * vaShare && (up < bins - 1 || dn > 0)) {
    const nu = up < bins - 1 ? rows[up + 1] : -1, nd = dn > 0 ? rows[dn - 1] : -1;
    if (nu >= nd) inVA += rows[++up]; else inVA += rows[--dn];
  }
  return {
    lo, hi, step, rows,
    poc: lo + (poc + 0.5) * step,
    vah: lo + (up + 1) * step,
    val: lo + dn * step,
  };
}
