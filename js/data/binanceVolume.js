// Binance volume for a feed that has prices but no volume (Twelve Data XAU/USD).
//
// Prices are never touched: only `volume` and `buyVolume` are filled in, matched by the
// candle's open time. Sources, best first:
//   1. XAUUSDT perpetual (USDT-margined futures): by far the busiest gold market on Binance
//   2. PAXGUSDT spot: thin, used only when the futures API can't be reached
// One source is picked when the chart loads and kept, because volume rules compare a
// candle with earlier ones and the two markets differ in size by hundreds of times.
import { fetchJSON } from "./base.js";
import { spotMarketClosed, TF_SEC } from "../time.js";

export const VOLUME_SOURCES = [
  { id: "xauusdt", label: "Binance XAUUSDT futures volume", symbol: "XAUUSDT", max: 1500, base: "https://fapi.binance.com/fapi/v1" },
  { id: "xauusdt", label: "Binance XAUUSDT futures volume", symbol: "XAUUSDT", max: 1500, base: "https://www.binance.com/fapi/v1" },
  { id: "paxg", label: "Binance PAXG volume (thin market)", symbol: "PAXGUSDT", max: 1000, base: "https://data-api.binance.vision/api/v3" },
];

export class BinanceVolume {
  constructor() { this.source = null; this.picking = null; }

  /** First source that answers with candles. Concurrent callers share one attempt. */
  pick() {
    if (this.source) return Promise.resolve(this.source);
    this.picking ||= (async () => {
      let last;
      for (const s of VOLUME_SOURCES) {
        try {
          const rows = await fetchJSON(`${s.base}/klines?symbol=${s.symbol}&interval=1m&limit=2`, {}, 6000);
          if (Array.isArray(rows) && rows.length) return (this.source = s);
          last = new Error("no candles returned");
        } catch (e) { last = e; }
      }
      throw new Error(`Binance volume unavailable: ${last.message}`);
    })().finally(() => { this.picking = null; });
    return this.picking;
  }

  /** Map of open time -> { volume, buyVolume } for candles opening in [fromSec, toSec]. */
  async range(tf, fromSec, toSec) {
    const s = await this.pick(), sec = TF_SEC[tf], pages = [];
    for (let a = fromSec; a <= toSec; a += s.max * sec) {
      const b = Math.min(a + (s.max - 1) * sec, toSec);
      pages.push(fetchJSON(`${s.base}/klines?symbol=${s.symbol}&interval=${tf}&startTime=${a * 1000}&endTime=${b * 1000}&limit=${s.max}`));
    }
    const map = new Map();
    for (const rows of await Promise.all(pages)) for (const k of rows) map.set(Math.floor(k[0] / 1000), { volume: +k[5], buyVolume: +k[9] });
    return map;
  }

  /**
   * Copies of `bars` with Binance volume. A candle Binance has no data for is marked
   * `volMissing`, so the engine doesn't read it as "zero volume".
   */
  async addTo(bars, tf, retries = 1) {
    if (!bars.length) return bars;
    let map = null;
    for (let k = 0; k <= retries && !map; k++) {
      try { map = await this.range(tf, bars[0].time, bars[bars.length - 1].time); }
      catch { if (k < retries) await new Promise((r) => setTimeout(r, 1500)); }
    }
    return bars.map((b) => {
      const v = map?.get(b.time);
      return v ? { ...b, ...v } : { ...b, volume: 0, volMissing: true };
    });
  }

  /**
   * Volume of the `days` before `beforeSec`, for "relative volume at this time of day".
   * Weekend and daily-break candles are left out: Binance trades then, spot gold doesn't.
   */
  async seed(tf, beforeSec, days = 10) {
    const sec = TF_SEC[tf];
    // 10 trading days span 14 calendar days
    const map = await this.range(tf, beforeSec - Math.ceil(days * 1.4) * 86400, beforeSec - sec);
    const closed = new Map();                    // market hours change on whole hours only
    const out = [];
    for (const [time, v] of [...map].sort((a, b) => a[0] - b[0])) {
      const h = Math.floor(time / 3600);
      if (!closed.has(h)) closed.set(h, spotMarketClosed(h * 3600));
      if (!closed.get(h)) out.push({ time, volume: v.volume });
    }
    return out;
  }
}
