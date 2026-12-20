// Simulated XAUUSD feed: for trying the app offline, testing and replay.
// Clearly labelled SIMULATED in the UI. It produces gold-like 1m candles
// (session-dependent volatility, volatility clustering, occasional impulse legs
// and volume that rises with range) and builds 5m/15m/1H from the same 1m data.
import { BaseProvider, aggregate } from "./base.js";

const TF_SEC = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600 };

function rng(seed) {
  return () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
}

export class DemoProvider extends BaseProvider {
  constructor({ days = 14, seed = 7, start = 3790 } = {}) {
    super();
    this.id = "demo";
    this.label = "Simulated XAUUSD";
    this.volumeLabel = "simulated volume";
    this.hasVolume = true;
    this.spread = 0.3;
    this.r = rng(seed);
    this.timers = new Set();
    this.listeners = new Map(); // tf -> Set(cb)
    const now = Math.floor(Date.now() / 60000) * 60;
    this.base = [];
    this.vol = 0.00025;
    this.trend = 0;
    let p = start;
    for (let t = now - days * 86400; t < now; t += 60) {
      p = this.step(t, p).close;
    }
    this.forming = this.newBar(now, this.base[this.base.length - 1].close);
  }

  normal() { const r = this.r; return (r() + r() + r() + r() - 2) * 1.73; }

  /** Append one closed 1m bar starting at t from price p. */
  step(t, p) {
    const h = new Date(t * 1000).getUTCHours();
    const sess = h >= 12 && h < 17 ? 1.8 : h >= 7 && h < 12 ? 1.4 : 0.7;   // NY > London > Asia
    this.vol = Math.min(0.0009, Math.max(0.00012, this.vol * (0.97 + this.r() * 0.06)));
    if (this.r() < 0.004) this.trend = (this.r() < 0.5 ? -1 : 1) * this.vol * (1.5 + this.r() * 2); // impulse leg
    this.trend *= 0.93;
    const ret = this.trend + this.normal() * this.vol * sess - (p - 3790) * 0.000002;
    const o = p, c = p * (1 + ret);
    const wick = () => Math.abs(this.normal()) * this.vol * sess * p * 0.6;
    const bar = {
      time: t, open: o, close: c,
      high: Math.max(o, c) + wick(), low: Math.min(o, c) - wick(),
      complete: true,
    };
    const range = bar.high - bar.low;
    // volume grows with range; long-wick (rejection) and impulse candles get climactic volume
    const wickShare = range ? 1 - Math.abs(c - o) / range : 0;
    const climax = (wickShare > 0.6 && this.r() < 0.5 ? 1.8 + this.r() * 1.5 : 1) * (Math.abs(this.trend) > this.vol ? 1.4 : 1);
    bar.volume = Math.round((40 + range * 60) * sess * (0.6 + this.r() * 0.8) * climax);
    bar.buyVolume = bar.volume * (range ? (c - bar.low) / range : 0.5);
    this.base.push(bar);
    return bar;
  }

  newBar(t, p) { return { time: t, open: p, high: p, low: p, close: p, volume: 0, buyVolume: 0, complete: false }; }

  async getHistory(tf, limit) {
    this.setStatus("connected", "Simulated data");
    const bars = aggregate([...this.base, this.forming], TF_SEC[tf]);
    return bars.slice(-(limit + 1)).map((b) => ({ ...b }));
  }

  subscribe(tf, onCandle) {
    if (!this.listeners.has(tf)) this.listeners.set(tf, new Set());
    this.listeners.get(tf).add(onCandle);
    if (!this.timer) this.timer = setInterval(() => this.tick(), 1000);
    return () => this.listeners.get(tf)?.delete(onCandle);
  }

  /** One simulated second: move the forming 1m bar, close it on the minute. */
  tick() {
    const nowMin = Math.floor(Date.now() / 60000) * 60;
    const f = this.forming;
    if (nowMin > f.time) {
      // close the forming bar using the generator so it has realistic shape
      this.base.push({ ...f, complete: true });
      this.emit(f.time, true);
      this.forming = this.newBar(nowMin, f.close);
    } else {
      const c = f.close * (1 + this.normal() * this.vol * 0.25);
      f.close = c; f.high = Math.max(f.high, c); f.low = Math.min(f.low, c);
      const v = Math.round(2 + this.r() * 8);
      f.volume += v; f.buyVolume += c >= f.open ? v * 0.6 : v * 0.4;
      this.emit(f.time, false);
    }
  }

  emit(t1m, closed) {
    for (const [tf, cbs] of this.listeners) {
      const sec = TF_SEC[tf];
      const bucket = Math.floor(t1m / sec) * sec;
      const src = [];
      for (let i = this.base.length - 1; i >= 0 && this.base[i].time >= bucket; i--) src.unshift(this.base[i]);
      if (!closed) src.push(this.forming);
      const [bar] = aggregate(src.filter((b) => b.time < bucket + sec), sec);
      if (!bar) continue;
      bar.complete = closed && t1m + 60 >= bucket + sec;
      for (const cb of cbs) cb({ ...bar });
    }
  }

  destroy() { clearInterval(this.timer); }
}
