import { describe, it, expect } from "vitest";
import { DEFAULTS } from "../js/config.js";
import { Engine } from "../js/engine.js";
import { DemoProvider } from "../js/data/demo.js";
import { recommend } from "../js/urgent.js";

describe("urgent trade", () => {
  it("returns a 1:2 plan with breakeven at 1R, or explains why not", async () => {
    const p = new DemoProvider({ seed: 5 });
    const g = async (tf, n) => (await p.getHistory(tf, n)).filter((b) => b.complete);
    const E = new Engine(DEFAULTS, { tf: "1m", hasVolume: true });
    E.setHTF(await g("15m", 400), await g("1h", 400));
    const bars = await g("1m", 3000);
    let seen = { none: 0, limit: 0, now: 0 };
    for (let i = 0; i < bars.length; i++) {
      E.push(bars[i]);
      if (i < 500 || i % 20) continue;
      const r = recommend(E, { windowMin: 15, price: bars[i].close, cfg: DEFAULTS, nowSec: bars[i].time + 60 });
      seen[r.kind]++;
      if (r.kind === "none") { expect(r.reasons.length).toBeGreaterThan(0); continue; }
      const { entry, sl, tp, be, risk } = r.plan;
      expect((entry - sl) * r.dir).toBeGreaterThan(0);
      expect(tp - entry).toBeCloseTo(2 * r.dir * risk);
      expect(be - entry).toBeCloseTo(r.dir * risk);
      expect(r.dir).toBe(E.htfBias === 0 && r.kind === "now" ? r.dir : r.kind === "limit" ? E.htfBias : r.dir);
    }
    p.destroy();
    expect(seen.none + seen.limit + seen.now).toBeGreaterThan(0);
  });
});
