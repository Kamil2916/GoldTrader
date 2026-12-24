import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { BinanceVolume } from "../js/data/binanceVolume.js";
import { TwelveDataProvider } from "../js/data/twelvedata.js";
import { RVOL } from "../js/indicators.js";
import { Engine } from "../js/engine.js";
import { DEFAULTS, loadConfig, saveConfig } from "../js/config.js";

const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };

const NOW = Date.UTC(2026, 11, 16, 10, 31, 5);             // Wednesday, London hours
const SEC = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600 };
const MIN = { "1min": 60, "5min": 300, "15min": 900, "1h": 3600 };
const json = (b, ok = true) => ({ ok, status: ok ? 200 : 451, text: async () => JSON.stringify(b) });

/** Fake Twelve Data (prices, no volume) and Binance klines; `down` lists hosts that refuse. */
function network({ down = [], price = 3800, holes = [] } = {}) {
  const calls = [];
  const fn = vi.fn(async (url) => {
    const u = new URL(url), q = u.searchParams;
    calls.push(u);
    if (down.includes(u.host)) throw new TypeError("Failed to fetch");
    if (u.host === "api.twelvedata.com") {
      const sec = MIN[q.get("interval")], n = +q.get("outputsize"), end = Math.floor(Date.now() / 1000 / sec) * sec, values = [];
      for (let k = n - 1; k >= 0; k--) values.push({ datetime: new Date((end - k * sec) * 1000).toISOString().slice(0, 19).replace("T", " "), open: String(price), high: String(price + 1), low: String(price - 1), close: String(price + 0.5) });
      return json({ status: "ok", values });
    }
    const sec = SEC[q.get("interval")], limit = +q.get("limit"), rows = [];
    const from = +(q.get("startTime") ?? NOW - limit * sec * 1000) / 1000, to = +(q.get("endTime") ?? NOW) / 1000;
    for (let t = Math.ceil(from / sec) * sec; t <= to && rows.length < limit; t += sec) {
      if (!holes.includes(t)) rows.push([t * 1000, "1", "1", "1", "1", String(t / 60 % 1000 + 1), 0, "0", 0, "0.5"]);
    }
    return json(rows);
  });
  vi.stubGlobal("fetch", fn);
  return calls;
}
const volAt = (t) => t / 60 % 1000 + 1;

describe("Binance volume mixed into Twelve Data", () => {
  beforeEach(() => { for (const k in store) delete store[k]; vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("keeps Twelve Data prices and fills volume by candle time, across pages", async () => {
    network();
    const p = new TwelveDataProvider("k", 90, new BinanceVolume());
    const bars = await p.getHistory("1m", 3200);
    expect(bars).toHaveLength(3201);
    expect(bars.every((b) => b.close === 3800.5 && b.volume === volAt(b.time) && b.buyVolume === 0.5)).toBe(true);
    expect(p.hasVolume).toBe(true);
    expect(p.volumeLabel).toMatch(/XAUUSDT/);
    expect(p.usedToday).toBe(1);                             // Binance calls don't use the budget
  });

  it("falls back to PAXG, and to prices only when Binance is unreachable", async () => {
    network({ down: ["fapi.binance.com", "www.binance.com"] });
    const a = new TwelveDataProvider("k", 90, new BinanceVolume());
    await a.getHistory("1m", 50);
    expect(a.volumeLabel).toMatch(/PAXG/);
    network({ down: ["fapi.binance.com", "www.binance.com", "data-api.binance.vision"] });
    const b = new TwelveDataProvider("k", 90, new BinanceVolume());
    const bars = await b.getHistory("1m", 50);
    expect(bars).toHaveLength(51);
    expect(b.hasVolume).toBe(false);
    expect(b.volumeError).toMatch(/unavailable/);
  });

  it("a slow poll delivers every candle since the last one, with its volume", async () => {
    network();
    const p = new TwelveDataProvider("k", 90, new BinanceVolume());
    const hist = await p.getHistory("1m", 60);
    const got = [];
    p.subs.set("1m", new Set([(b) => got.push(b)]));
    vi.setSystemTime(NOW + 10 * 60000);
    await p.pollOnce(3);
    const last = hist.filter((b) => b.complete).pop().time;
    const closed = got.filter((b) => b.complete && b.time > last);
    expect(closed.map((b) => b.time)).toEqual(Array.from({ length: 10 }, (_, k) => last + 60 * (k + 1)));
    expect(closed.every((b) => b.volume === volAt(b.time))).toBe(true);
  });

  it("marks a candle without Binance data as missing, not as zero volume", async () => {
    const hole = Math.floor(NOW / 60000) * 60 - 300;
    network({ holes: [hole] });
    const p = new TwelveDataProvider("k", 90, new BinanceVolume());
    const bars = await p.getHistory("1m", 60);
    expect(bars.filter((b) => b.volMissing).map((b) => b.time)).toEqual([hole]);
    const E = new Engine({ ...DEFAULTS }, { tf: "1m", hasVolume: true, volumeSeed: p.volumeSeed });
    for (const b of bars) E.push(b);
    const i = bars.findIndex((b) => b.time === hole);
    expect(E.volMA[i]).toBe(E.volMA[i - 1]);
    expect(E.rvol[i].value).toBe(null);
  });

  it("seeds same-time-of-day volume from earlier trading days, without weekends", async () => {
    network();
    const p = new TwelveDataProvider("k", 90, new BinanceVolume());
    await p.getHistory("1m", 60);
    const s = p.volumeSeed;
    expect(s.every((x) => { const d = new Date(x.time * 1000).getUTCDay(); return d !== 6; })).toBe(true);
    const r = new RVOL(); r.seed(s);
    const t = Math.floor(NOW / 60000) * 60 - 3600;
    const same = s.filter((x) => x.time % 86400 === t % 86400).slice(-10);
    expect(same).toHaveLength(10);
    const avg = same.reduce((a, x) => a + x.volume, 0) / 10;
    const v = r.push({ time: t, volume: 3 * avg }, 1);
    expect(v.sameTime).toBe(true);
    expect(v.value).toBeCloseTo(3, 6);
  });

  it("turns volume off and on for loaded candles without Twelve Data requests", async () => {
    const calls = network();
    const p = new TwelveDataProvider("k", 90, null);
    const bars = await p.getHistory("1m", 60), n = p.usedToday;
    expect(p.hasVolume).toBe(false);
    const on = await p.setVolume(true, { "1m": bars, "15m": [], "1h": [] });
    expect(p.hasVolume).toBe(true);
    expect(on["1m"].every((b) => b.volume === volAt(b.time) && b.close === 3800.5)).toBe(true);
    const off = await p.setVolume(false, on);
    expect(p.hasVolume).toBe(false);
    expect(off["1m"]).toEqual(bars);
    const before = calls.length;
    await p.pollOnce(3);
    expect(calls.slice(before).every((u) => u.host === "api.twelvedata.com")).toBe(true);
    expect(p.usedToday).toBe(n + 1);
    network({ down: ["fapi.binance.com", "www.binance.com", "data-api.binance.vision"] });
    const fail = await p.setVolume(true, off);
    expect(p.hasVolume).toBe(false);
    expect(p.volumeError).toMatch(/unavailable/);
    expect(fail["1m"]).toEqual(bars);
  });

  it("starts with volume off even where an older version saved it as on, then keeps the choice", () => {
    store["xau-analyzer-config-v1"] = JSON.stringify({ twelveVolume: "binance", minRR: 4 });
    expect(loadConfig()).toMatchObject({ twelveVolume: "off", minRR: 4 });
    saveConfig({ ...loadConfig(), twelveVolume: "binance" });
    expect(loadConfig().twelveVolume).toBe("binance");
  });
});
