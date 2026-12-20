import { describe, it, expect, afterAll } from "vitest";
import { DEFAULTS } from "../js/config.js";
import { Engine } from "../js/engine.js";
import { DemoProvider } from "../js/data/demo.js";
import { Replay } from "../js/replay.js";

const p = new DemoProvider({ seed: 11 });
afterAll(() => p.destroy());
const load = async (tf) => ({
  bars: (await p.getHistory(tf, 2500)).filter((b) => b.complete),
  h15: (await p.getHistory("15m", 400)).filter((b) => b.complete),
  h60: (await p.getHistory("1h", 400)).filter((b) => b.complete),
});
const snap = (s) => JSON.stringify({ id: s.id, i: s.index, g: s.grade, e: s.plan.entry, sl: s.plan.sl, tp: s.plan.tp2.price });

describe("engine on simulated data", () => {
  it("runs 2,500 candles fast and produces drawings", async () => {
    const { bars, h15, h60 } = await load("5m");
    const E = new Engine(DEFAULTS, { tf: "5m", hasVolume: true });
    E.setHTF(h15, h60);
    const t = performance.now();
    for (const b of bars) E.push(b);
    expect(performance.now() - t).toBeLessThan(3000);
    expect(E.obs.list.length).toBeGreaterThan(0);
    expect(E.levels.major.length).toBeGreaterThan(0);
    expect(E.profile().poc).toBeGreaterThan(0);
  });

  it("never repaints: stars from the first N candles are unchanged after more candles arrive", async () => {
    const { bars, h15, h60 } = await load("5m");
    const run = (n) => { const E = new Engine(DEFAULTS, { tf: "5m", hasVolume: true }); E.setHTF(h15, h60); bars.slice(0, n).forEach((b) => E.push(b)); return E; };
    const a = run(1800), b = run(bars.length);
    const early = b.setups.filter((s) => s.index < 1800).map(snap);
    expect(early).toEqual(a.setups.map(snap));
  });

  it("every star has RR >= minRR and a stop on the correct side", async () => {
    const { bars, h15, h60 } = await load("5m");
    const r = new Replay({ cfg: DEFAULTS, tf: "5m", hasVolume: true, bars, h15, h60 });
    r.runToEnd();
    for (const s of r.engine.setups) {
      expect(s.plan.rr).toBeGreaterThanOrEqual(DEFAULTS.minRR);
      expect((s.plan.entry - s.plan.sl) * s.dir).toBeGreaterThan(0);
      expect((s.plan.tp2.price - s.plan.entry) * s.dir).toBeGreaterThan(0);
    }
  });
});
