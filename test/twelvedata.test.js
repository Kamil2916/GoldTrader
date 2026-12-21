import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { TwelveDataProvider } from "../js/data/twelvedata.js";

const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };

function bars1m(endSec, n) {
  const v = [];
  for (let k = n - 1; k >= 0; k--) {
    const t = Math.floor(endSec / 60) * 60 - 60 - k * 60;
    v.push({ datetime: new Date(t * 1000).toISOString().slice(0, 19).replace("T", " "), open: "3800", high: "3801", low: "3799", close: "3800.5" });
  }
  return { values: v, status: "ok" };
}

describe("Twelve Data adapter (free tier)", () => {
  beforeEach(() => { for (const k in store) delete store[k]; vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("plans polls so a full weekday stays under 800 requests", () => {
    // Wednesday 2026-12-16, simulate a whole UTC day of polling decisions without real requests
    let t = Date.UTC(2026, 11, 16, 0, 0, 0);
    vi.setSystemTime(t);
    const p = new TwelveDataProvider("k", 90);
    p.baseTf = "1m";
    let n = 0;
    while (t < Date.UTC(2026, 11, 17, 0, 0, 0)) {
      const d = p.nextDelay();
      t += d * 1000; vi.setSystemTime(t);
      if (t >= Date.UTC(2026, 11, 17, 0, 0, 0)) break;
      n++;
      store["xau-twelvedata-usage"] = JSON.stringify({ day: "2026-12-16", n });
    }
    expect(n).toBeLessThanOrEqual(800 - 40);
    expect(n).toBeGreaterThan(400);            // still dense: most polls in London/NY
  });

  it("builds 15m candles from 1m polls without extra requests, and stops on the daily limit", async () => {
    const now = Date.UTC(2026, 11, 16, 10, 31, 5);
    vi.setSystemTime(now);
    const fetchMock = vi.fn(async () => ({ ok: true, text: async () => JSON.stringify(bars1m(now / 1000, 40)) }));
    vi.stubGlobal("fetch", fetchMock);
    const p = new TwelveDataProvider("k", 90);
    await p.getHistory("1m", 40);
    const m15 = [];
    p.subscribe("15m", (b) => m15.push(b));
    p.subscribe("1m", () => {});
    await p.pollOnce(40);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(m15.length).toBeGreaterThanOrEqual(1);
    expect(m15.every((b) => b.complete && b.time % 900 === 0)).toBe(true);
    // daily limit message from the API: no more requests until 00:00 UTC
    fetchMock.mockImplementationOnce(async () => ({ ok: true, text: async () => JSON.stringify({ status: "error", code: 429, message: "You have run out of API credits for the day" }) }));
    expect(await p.pollOnce(3)).toBe(false);
    expect(await p.pollOnce(3)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(p.status.message).toMatch(/daily limit/i);
    p.destroy();
  });
});
