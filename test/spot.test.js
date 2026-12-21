import { describe, it, expect } from "vitest";
import { DEFAULTS } from "../js/config.js";
import { Engine } from "../js/engine.js";
import { DemoProvider } from "../js/data/demo.js";
import { spotRecommend, spotSignals, RULES } from "../js/spot.js";

async function setup() {
  const p = new DemoProvider({ seed: 7 });
  const g = async (tf, n) => (await p.getHistory(tf, n)).filter((b) => b.complete);
  const E = new Engine(DEFAULTS, { tf: "1m", hasVolume: true });
  E.setHTF(await g("15m", 400), await g("1h", 400));
  const bars = await g("1m", 3000);
  p.destroy();
  return { E, bars };
}

describe("spot trade", () => {
  it("always returns a graded plan with a valid stop and target once data is loaded", async () => {
    const { E, bars } = await setup();
    const seen = {};
    let fired = 0;
    for (let i = 0; i < bars.length; i++) {
      E.push(bars[i]);
      for (const s of spotSignals(E)) {
        fired++;
        expect(s.tp - s.entry).toBeCloseTo(s.dir * RULES[s.type].target * s.risk);
        expect(s.risk).toBeGreaterThanOrEqual(Math.max(E.atr[i], 2.5) - 1e-9);
      }
      if (i < 300 || i % 15) continue;
      const r = spotRecommend(E, { price: bars[i].close, nowSec: bars[i].time + 60 });
      expect(r.kind).not.toBe("none");
      expect(["A+", "A", "B", "C"]).toContain(r.grade);
      seen[r.kind + r.grade] = (seen[r.kind + r.grade] || 0) + 1;
      const { entry, sl, tp, risk, rr } = r.plan;
      expect((entry - sl) * r.dir).toBeGreaterThan(0);
      expect((tp - entry) * r.dir).toBeGreaterThan(0);
      expect(Math.abs(entry - sl)).toBeCloseTo(risk);
      expect(Math.abs(tp - entry) / risk).toBeCloseTo(rr);
      expect(r.expiresAt - r.createdAt).toBe(15 * 60);
    }
    expect(Object.keys(seen).length).toBeGreaterThan(0);
  });

  it("says why when there is not enough data", () => {
    const E = new Engine(DEFAULTS, { tf: "1m", hasVolume: true });
    const r = spotRecommend(E, { price: 2000, nowSec: 0 });
    expect(r.kind).toBe("none");
    expect(r.reasons.length).toBe(1);
  });
});
