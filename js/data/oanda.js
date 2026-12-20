// OANDA v20 REST adapter for XAU_USD (preferred source).
// Volume is OANDA tick volume (number of price changes), not traded contracts.
// Live updates poll the candles endpoint every 2 s (well inside OANDA's limits).
import { BaseProvider, fetchJSON } from "./base.js";

const GRAN = { "1m": "M1", "5m": "M5", "15m": "M15", "1h": "H1" };
const MAX_COUNT = 5000;

export class OandaProvider extends BaseProvider {
  constructor(token, env = "practice") {
    super();
    this.id = "oanda";
    this.label = "OANDA XAU_USD";
    this.volumeLabel = "tick volume";
    this.hasVolume = true;
    this.token = token;
    this.base = env === "live" ? "https://api-fxtrade.oanda.com" : "https://api-fxpractice.oanda.com";
    this.timers = new Set();
  }

  async candles(tf, count) {
    const url = `${this.base}/v3/instruments/XAU_USD/candles?granularity=${GRAN[tf]}&count=${Math.min(count, MAX_COUNT)}&price=MBA`;
    const body = await fetchJSON(url, {
      headers: { Authorization: `Bearer ${this.token}`, "Accept-Datetime-Format": "UNIX" },
    });
    const bars = body.candles.map((c) => ({
      time: Math.round(parseFloat(c.time)),
      open: +c.mid.o, high: +c.mid.h, low: +c.mid.l, close: +c.mid.c,
      volume: c.volume,
      complete: c.complete,
    }));
    const last = body.candles[body.candles.length - 1];
    if (last?.ask && last?.bid) this.spread = +last.ask.c - +last.bid.c;
    return bars;
  }

  async getHistory(tf, limit) {
    try {
      const bars = await this.candles(tf, limit + 1);
      this.setStatus("connected");
      return bars;
    } catch (e) {
      this.setStatus("error", e.status === 401 ? "OANDA rejected the token (401)" : e.message);
      throw e;
    }
  }

  subscribe(tf, onCandle) {
    let stopped = false, fails = 0;
    const poll = async () => {
      if (stopped) return;
      try {
        const bars = await this.candles(tf, 3);
        bars.forEach(onCandle);
        fails = 0;
        this.setStatus("connected");
      } catch (e) {
        fails++;
        this.setStatus(e.status === 429 ? "delayed" : "error", e.status === 429 ? "Rate limited, slowing down" : e.message);
      }
      const delay = Math.min(2000 * 2 ** Math.min(fails, 4), 30000);
      const t = setTimeout(poll, delay);
      this.timers.add(t);
    };
    poll();
    return () => { stopped = true; };
  }

  destroy() { for (const t of this.timers) clearTimeout(t); }
}
