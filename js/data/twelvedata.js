// Twelve Data REST adapter for XAU/USD.
//
// Free tier: 8 requests a minute and 800 a day (the day resets at 00:00 UTC). To stay
// inside that on the 1-minute chart:
//  - only the chart's own timeframe is polled; 15m and 1H are built from those candles,
//    so they cost nothing after the first load;
//  - polls land just after each candle closes, every 90 s in London/New York hours and
//    every 4 min in Tokyo hours, every 10 min otherwise, and pause while the market is shut;
//  - a planner stretches the interval if the rest of the day's budget would run out;
//  - a "minute" limit waits for the next minute; a "daily" limit stops until 00:00 UTC.
// XAU/USD comes without volume, so volume is mixed in from Binance (binanceVolume.js),
// matched by candle time. Those requests don't count against the Twelve Data budget.
import { BaseProvider, fetchJSON } from "./base.js";
import { BinanceVolume } from "./binanceVolume.js";
import { sessionsAt, spotMarketClosed } from "../time.js";

const INTERVAL = { "1m": "1min", "5m": "5min", "15m": "15min", "1h": "1h" };
const TF_SEC = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600 };
const PER_MIN = 8, PER_DAY = 800, RESERVE = 40;      // keep a few for reloads
const DAY_KEY = "xau-twelvedata-usage";

const utcDay = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);
const secsToUtcMidnight = (ms = Date.now()) => 86400 - Math.floor(ms / 1000) % 86400;

export class TwelveDataProvider extends BaseProvider {
  /** `volume`: a BinanceVolume to mix in, or null for prices only. */
  constructor(key, pollSec = 90, volume = null) {
    super();
    this.id = "twelvedata";
    this.label = "Twelve Data XAU/USD";
    this.volumeLabel = "no volume";
    this.hasVolume = false;
    this.key = key;
    this.mixer = volume;
    this.volumeSeed = [];           // earlier days' volume, for time-of-day relative volume
    this.sessionPoll = Math.max(+pollSec || 90, 60);
    this.asiaPoll = 240;
    this.offPoll = 600;
    this.stamps = [];
    this.timers = new Set();
    this.subs = new Map();          // tf -> Set(cb)
    this.cache = [];                // recent bars of the polled timeframe
    this.baseTf = null;
    this.stopped = false;
    this.blockedUntil = 0;
  }

  // ---------------------------------------------------------------- budget ---
  usage() {
    let u = { day: utcDay(), n: 0 };
    try { const s = JSON.parse(localStorage.getItem(DAY_KEY)); if (s?.day === u.day) u = s; } catch { /* ignore */ }
    return u;
  }
  get usedToday() { return this.usage().n; }

  async slot() {
    if (Date.now() < this.blockedUntil) throw Object.assign(new Error(this.blockedMsg || "Twelve Data limit reached"), { status: 429 });
    for (;;) {
      const now = Date.now();
      this.stamps = this.stamps.filter((t) => now - t < 60000);
      if (this.stamps.length < PER_MIN) break;
      await new Promise((r) => setTimeout(r, 60000 - (now - this.stamps[0]) + 50));
    }
    const u = this.usage();
    if (u.n >= PER_DAY) this.dailyBlock();
    this.stamps.push(Date.now());
    u.n++;
    try { localStorage.setItem(DAY_KEY, JSON.stringify(u)); } catch { /* ignore */ }
  }

  dailyBlock() {
    this.blockedUntil = Date.now() + secsToUtcMidnight() * 1000 + 5000;
    this.blockedMsg = `Twelve Data daily limit (${PER_DAY}) used up. Live updates resume at 00:00 UTC; switch to Binance or OANDA in Settings to keep going.`;
    throw Object.assign(new Error(this.blockedMsg), { status: 429 });
  }

  /** Seconds until the next poll: session pace, stretched so the day's budget lasts. */
  nextDelay() {
    const nowS = Date.now() / 1000;
    if (spotMarketClosed(nowS)) return 600;                 // weekend: check again later, no request
    const s = sessionsAt(nowS);
    let every = s.includes("london") || s.includes("ny") ? this.sessionPoll : s.includes("asia") ? this.asiaPoll : this.offPoll;
    const left = PER_DAY - RESERVE - this.usedToday;
    if (left <= 0) return Math.max(every, secsToUtcMidnight());
    every = Math.max(every, Math.ceil(secsToUtcMidnight() / left));
    // land 4 s after a candle closes so each poll brings a finished candle; the leftover
    // (e.g. 90 s on 1m candles) is carried so gaps alternate 60/120 and average out right
    const step = TF_SEC[this.baseTf] || 60;
    const target = nowS + every + (this.lag || 0);
    let next = Math.round((target - 4) / step) * step + 4;
    if (next < nowS + 15) next += step;
    this.lag = Math.max(-step, Math.min(step, target - next));
    return next - nowS;
  }

  // --------------------------------------------------------------- requests ---
  async series(tf, size) {
    await this.slot();
    const url = `https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=${INTERVAL[tf]}&outputsize=${Math.min(Math.max(size, 2), 5000)}&timezone=UTC&order=ASC&apikey=${encodeURIComponent(this.key)}`;
    let body;
    try { body = await fetchJSON(url); }
    catch (e) { if (e.status === 429) this.handle429(e.message); throw e; }
    if (body.status === "error") {
      if (+body.code === 429) this.handle429(body.message);
      throw Object.assign(new Error(body.message || "Twelve Data error"), { status: body.code });
    }
    const now = Date.now() / 1000;
    const bars = (body.values || []).map((v) => {
      const time = Date.parse(v.datetime.replace(" ", "T") + "Z") / 1000;
      const volume = v.volume != null ? +v.volume : 0;
      return { time, open: +v.open, high: +v.high, low: +v.low, close: +v.close, volume, complete: time + TF_SEC[tf] <= now };
    });
    if (bars.some((b) => b.volume > 0)) { this.hasVolume = true; this.volumeLabel = "tick volume"; }
    return bars;
  }

  handle429(msg = "") {
    if (/day|daily/i.test(msg)) {
      try { localStorage.setItem(DAY_KEY, JSON.stringify({ day: utcDay(), n: PER_DAY })); } catch { /* ignore */ }
      try { this.dailyBlock(); } catch { /* sets blockedUntil */ }
    } else {
      this.blockedUntil = Date.now() + 65000;
      this.blockedMsg = "Twelve Data per-minute limit hit: waiting a minute.";
    }
  }

  async getHistory(tf, limit) {
    try {
      // 15m/1H history is one request each at start; afterwards they are built from the chart's candles
      let bars = await this.series(tf, limit + 1);
      const isBase = !this.baseTf || TF_SEC[tf] < TF_SEC[this.baseTf];
      if (isBase) this.baseTf = tf;
      bars = await this.mixHistory(bars, tf);
      if (this.baseTf === tf) this.cache = bars.slice(-120);
      this.status1();
      return bars;
    } catch (e) {
      this.setStatus("error", e.message);
      throw e;
    }
  }

  /**
   * Turn Binance volume on or off for candles that are already loaded, without new Twelve
   * Data requests. `sets` = { tf: bars }; returns the same sets with volume filled or removed.
   */
  async setVolume(on, sets) {
    this.mixer = on ? this.mixer || new BinanceVolume() : null;
    this.volumeError = null;
    const out = {};
    const strip = ({ volMissing, buyVolume, ...b }) => ({ ...b, volume: 0 });
    if (on) {
      const tfs = Object.keys(sets);
      const mixed = await Promise.all(tfs.map((tf) => this.mixHistory(sets[tf].map(strip), tf)));
      tfs.forEach((tf, k) => { out[tf] = mixed[k]; });
      if (this.volumeError) this.mixer = null;
    }
    if (!this.mixer) {
      this.hasVolume = false; this.volumeLabel = "no volume"; this.volumeSeed = [];
      for (const tf in sets) out[tf] = sets[tf].map(strip);
    }
    this.cache = out[this.baseTf].slice(-240);
    return out;
  }

  /** Fill in Binance volume. If Binance can't be reached the chart still loads, without volume. */
  async mixHistory(bars, tf) {
    if (!this.mixer || !bars.length) return bars;
    try { await this.mixer.pick(); }
    catch (e) { this.volumeError = e.message; return bars; }
    const mixed = await this.mixer.addTo(bars, tf);
    if (tf !== this.baseTf) return mixed;
    if (mixed.filter((b) => b.volMissing).length > mixed.length / 2) {
      this.volumeError = "Binance volume unavailable: most candles came back without volume";
      return bars;
    }
    this.hasVolume = true;
    this.volumeLabel = this.mixer.source.label;
    try { this.volumeSeed = await this.mixer.seed(tf, bars[0].time); } catch { this.volumeSeed = []; }
    return mixed;
  }

  status1(extra = "") {
    const s = sessionsAt(Date.now() / 1000);
    const pace = s.includes("london") || s.includes("ny") ? `every ${this.sessionPoll}s (London/NY)` : s.includes("asia") ? `every ${this.asiaPoll / 60} min (Asia)` : `every ${this.offPoll / 60} min (quiet hours)`;
    this.setStatus("delayed", `${extra}Free tier: ${this.usedToday}/${PER_DAY} requests today · new candles ${pace}`);
  }

  // ------------------------------------------------------------ live polling ---
  subscribe(tf, onCandle) {
    if (!this.subs.has(tf)) this.subs.set(tf, new Set());
    this.subs.get(tf).add(onCandle);
    if (TF_SEC[tf] <= TF_SEC[this.baseTf || tf] && !this.loopStarted) { this.baseTf = tf; this.startLoop(); }
    return () => this.subs.get(tf)?.delete(onCandle);
  }

  startLoop() {
    this.loopStarted = true;
    const tick = async () => {
      if (this.stopped) return;
      if (!spotMarketClosed(Date.now() / 1000)) await this.pollOnce(3);
      this.schedule(tick);
    };
    this.schedule(tick);
  }

  schedule(fn) {
    if (this.stopped) return;
    const d = Date.now() < this.blockedUntil ? (this.blockedUntil - Date.now()) / 1000 : this.nextDelay();
    const t = setTimeout(() => { this.timers.delete(t); fn(); }, d * 1000);
    this.timers.add(t);
  }

  /** Candles needed to cover everything since the last closed one (polls can be 10 min apart). */
  missing() {
    const last = this.cache.filter((b) => b.complete).pop();
    return last ? Math.min(5000, Math.ceil((Date.now() / 1000 - last.time) / TF_SEC[this.baseTf]) + 1) : 0;
  }

  /** One request for at least the latest `n` candles; fans out to 15m/1H built from them. */
  async pollOnce(n) {
    try {
      let bars = await this.series(this.baseTf, Math.max(n, this.missing()));
      if (this.mixer && this.hasVolume) bars = await this.mixer.addTo(bars, this.baseTf);
      if (this.stopped) return false;
      this.ingest(bars);
      this.status1();
      return true;
    } catch (e) {
      this.setStatus(e.status === 429 ? "delayed" : "error", e.message);
      return false;
    }
  }

  ingest(bars) {
    for (const b of bars) {
      const k = this.cache.findIndex((x) => x.time === b.time);
      if (k >= 0) this.cache[k] = b; else this.cache.push(b);
    }
    this.cache.sort((a, b) => a.time - b.time);
    this.cache = this.cache.slice(-240);
    for (const b of bars) for (const cb of this.subs.get(this.baseTf) || []) cb(b);
    // higher timeframes from the cached candles: emit each bucket once it is complete
    for (const tf of ["15m", "1h"]) {
      if (tf === this.baseTf || !this.subs.get(tf)?.size) continue;
      const sec = TF_SEC[tf], now = Date.now() / 1000;
      this.lastHtf = this.lastHtf || {};
      const buckets = new Map();
      for (const b of this.cache) {
        const t = Math.floor(b.time / sec) * sec;
        const x = buckets.get(t);
        if (!x) buckets.set(t, { time: t, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, buyVolume: b.buyVolume, n: 1 });
        else { x.high = Math.max(x.high, b.high); x.low = Math.min(x.low, b.low); x.close = b.close; x.volume += b.volume; if (b.buyVolume != null) x.buyVolume = (x.buyVolume || 0) + b.buyVolume; x.n++; }
      }
      for (const [t, x] of buckets) {
        const full = x.n >= sec / TF_SEC[this.baseTf] * 0.8;   // allow a few missing quiet minutes
        if (t + sec > now || !full || (this.lastHtf[tf] ?? 0) >= t) continue;
        this.lastHtf[tf] = t;
        for (const cb of this.subs.get(tf)) cb({ time: t, open: x.open, high: x.high, low: x.low, close: x.close, volume: x.volume, buyVolume: x.buyVolume, complete: true });
      }
    }
  }

  /** After the app was in the background: one request for the candles missed. */
  async catchUp(seconds) {
    if (!this.baseTf) return false;
    const n = Math.min(5000, Math.ceil(seconds / TF_SEC[this.baseTf]) + 3);
    return this.pollOnce(n);
  }

  /** Expected longest silence between updates, for the app's stalled-feed check. */
  get expectedGapSec() { return this.nextDelay() + 30; }

  destroy() { this.stopped = true; for (const t of this.timers) clearTimeout(t); this.timers.clear(); }
}
