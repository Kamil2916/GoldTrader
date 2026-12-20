// Binance PAXGUSDT adapter (free, no key).
// PAXG is a gold-backed token (1 PAXG = 1 troy oz), a close proxy for spot gold that
// trades 24/7. Volume is real traded PAXG volume, and taker-buy volume gives a real
// buy/sell split for the delta. Uses Binance's public market-data hosts.
import { BaseProvider, fetchJSON } from "./base.js";

const REST = "https://data-api.binance.vision/api/v3";
const WS = "wss://data-stream.binance.vision/stream?streams=";

const toBar = (k) => ({
  time: Math.floor(k[0] / 1000),
  open: +k[1], high: +k[2], low: +k[3], close: +k[4],
  volume: +k[5], buyVolume: +k[9],
  complete: k[6] < Date.now(),
});

export class BinanceProvider extends BaseProvider {
  constructor() {
    super();
    this.id = "binance";
    this.label = "Binance PAXGUSDT";
    this.volumeLabel = "PAXG volume";
    this.hasVolume = true;
    this.sockets = new Set();
  }

  async getHistory(tf, limit) {
    try {
      // Binance returns at most 1000 klines per call, so page backwards.
      let bars = [], endTime = "";
      while (bars.length < limit + 1) {
        const n = Math.min(1000, limit + 1 - bars.length);
        const page = await fetchJSON(`${REST}/klines?symbol=PAXGUSDT&interval=${tf}&limit=${n}${endTime}`);
        if (!page.length) break;
        bars = page.map(toBar).concat(bars);
        endTime = `&endTime=${page[0][0] - 1}`;
        if (page.length < n) break;
      }
      this.setStatus("connected");
      this.refreshSpread();
      return bars;
    } catch (e) {
      this.setStatus("error", e.message);
      throw e;
    }
  }

  async refreshSpread() {
    try {
      const t = await fetchJSON(`${REST}/ticker/bookTicker?symbol=PAXGUSDT`);
      this.spread = +t.askPrice - +t.bidPrice;
    } catch { /* spread is optional */ }
  }

  subscribe(tf, onCandle) {
    let stopped = false, ws, retry = 0;
    const open = () => {
      if (stopped) return;
      ws = new WebSocket(`${WS}paxgusdt@kline_${tf}/paxgusdt@bookTicker`);
      this.sockets.add(ws);
      ws.onopen = () => { retry = 0; this.setStatus("connected"); };
      ws.onmessage = (ev) => {
        const { data } = JSON.parse(ev.data);
        if (data.e === "kline") {
          const k = data.k;
          onCandle({
            time: Math.floor(k.t / 1000),
            open: +k.o, high: +k.h, low: +k.l, close: +k.c,
            volume: +k.v, buyVolume: +k.V, complete: k.x,
          });
        } else if (data.a) {
          this.spread = +data.a - +data.b;
        }
      };
      ws.onerror = () => this.setStatus("error", "Websocket error");
      ws.onclose = () => {
        this.sockets.delete(ws);
        if (stopped) return;
        this.setStatus("error", "Disconnected, reconnecting…");
        setTimeout(open, Math.min(1000 * 2 ** retry++, 30000));
      };
    };
    open();
    return () => { stopped = true; ws?.close(); };
  }

  destroy() { for (const s of this.sockets) s.close(); }
}
