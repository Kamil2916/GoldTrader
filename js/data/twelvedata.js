// Twelve Data REST adapter for XAU/USD (fallback).
// Free tier: 8 requests per minute and 800 per day, so live updates poll slowly
// and the feed is always marked "delayed". XAU/USD usually comes without volume.
import { BaseProvider, fetchJSON } from "./base.js";

const INTERVAL = { "1m": "1min", "5m": "5min", "15m": "15min", "1h": "1h" };
const TF_SEC = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600 };
const PER_MIN = 8, PER_DAY = 800;
const DAY_KEY = "xau-twelvedata-usage";

export class TwelveDataProvider extends BaseProvider {
  constructor(key, pollSec = 75) {
    super();
    this.id = "twelvedata";
    this.label = "Twelve Data XAU/USD";
    this.volumeLabel = "no volume";
    this.hasVolume = false;
    this.key = key;
    this.pollSec = Math.max(pollSec, 15);
    this.stamps = [];
    this.timers = new Set();
  }

  // ---- rate limiting: waits for a free slot in the 8/min window, counts the daily budget
  async slot() {
    for (;;) {
      const now = Date.now();
      this.stamps = this.stamps.filter((t) => now - t < 60000);
      if (this.stamps.length < PER_MIN) break;
      await new Promise((r) => setTimeout(r, 60000 - (now - this.stamps[0]) + 50));
    }
    this.stamps.push(Date.now());
    const today = new Date().toISOString().slice(0, 10);
    let usage = { day: today, n: 0 };
    try { const u = JSON.parse(localStorage.getItem(DAY_KEY)); if (u?.day === today) usage = u; } catch { /* ignore */ }
    usage.n++;
    try { localStorage.setItem(DAY_KEY, JSON.stringify(usage)); } catch { /* ignore */ }
    if (usage.n > PER_DAY) throw Object.assign(new Error("Twelve Data daily limit (800) reached"), { status: 429 });
    this.usedToday = usage.n;
  }

  async series(tf, size) {
    await this.slot();
    const url = `https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=${INTERVAL[tf]}&outputsize=${Math.min(size, 5000)}&timezone=UTC&order=ASC&apikey=${encodeURIComponent(this.key)}`;
    const body = await fetchJSON(url);
    if (body.status === "error") throw Object.assign(new Error(body.message), { status: body.code });
    const now = Date.now() / 1000;
    const bars = body.values.map((v) => {
      const time = Date.parse(v.datetime.replace(" ", "T") + "Z") / 1000;
      const volume = v.volume != null ? +v.volume : 0;
      return { time, open: +v.open, high: +v.high, low: +v.low, close: +v.close, volume, complete: time + TF_SEC[tf] <= now };
    });
    this.hasVolume = bars.some((b) => b.volume > 0);
    this.volumeLabel = this.hasVolume ? "tick volume" : "no volume";
    return bars;
  }

  async getHistory(tf, limit) {
    try {
      const bars = await this.series(tf, limit + 1);
      this.setStatus("delayed", `Polling every ${this.pollSec}s (free tier)`);
      return bars;
    } catch (e) {
      this.setStatus("error", e.message);
      throw e;
    }
  }

  subscribe(tf, onCandle) {
    let stopped = false;
    // Higher timeframes change slowly: poll them at most every 5 minutes to save credits.
    const every = (tf === "15m" || tf === "1h" ? Math.max(this.pollSec, 300) : this.pollSec) * 1000;
    const poll = async () => {
      if (stopped) return;
      try {
        (await this.series(tf, 3)).forEach(onCandle);
        this.setStatus("delayed", `Polling every ${this.pollSec}s · ${this.usedToday}/${PER_DAY} requests today`);
      } catch (e) {
        this.setStatus("error", e.message);
      }
      const t = setTimeout(poll, every);
      this.timers.add(t);
    };
    const t = setTimeout(poll, every);
    this.timers.add(t);
    return () => { stopped = true; };
  }

  destroy() { for (const t of this.timers) clearTimeout(t); }
}
