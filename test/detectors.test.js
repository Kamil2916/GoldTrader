import { describe, it, expect } from "vitest";
import { DEFAULTS } from "../js/config.js";
import { FVGDetector } from "../js/detectors/fvg.js";
import { OrderBlockDetector } from "../js/detectors/orderBlocks.js";
import { SwingTracker, StructureTracker, swingBias, combineBias } from "../js/structure.js";
import { findTrendlines } from "../js/detectors/trendlines.js";
import { buildPlan, positionSize } from "../js/riskManager.js";
import { rejectionWick, engulfing } from "../js/signalEngine.js";
import { volumeProfile, ATR, barDelta } from "../js/indicators.js";

const cfg = { ...DEFAULTS };
const bar = (o, h, l, c, v = 100, t = 0) => ({ time: t, open: o, high: h, low: l, close: c, volume: v, complete: true });

describe("FVG", () => {
  it("finds a bullish gap when candle1.high < candle3.low and tracks the fill", () => {
    const d = new FVGDetector(cfg);
    const bars = [bar(100, 101, 99, 100.5), bar(100.5, 104, 100.4, 103.8), bar(103.8, 105, 102, 104.5)];
    for (let i = 0; i < 2; i++) d.onBar(bars, i, { atr: 2 });
    const f = d.onBar(bars, 2, { atr: 2 });
    expect(f).toMatchObject({ dir: 1, bottom: 101, top: 102 });
    expect(f.mid).toBe(101.5);
    bars.push(bar(104.5, 104.6, 101.6, 102)); d.onBar(bars, 3, { atr: 2 });
    expect(f.curTop).toBeCloseTo(101.6);           // partially filled: box shrinks
    expect(f.filledAt).toBeNull();
    bars.push(bar(102, 102.2, 100.8, 101)); d.onBar(bars, 4, { atr: 2 });
    expect(f.filledAt).toBe(4);
  });
  it("ignores gaps below fvgMinAtr x ATR", () => {
    const d = new FVGDetector(cfg);
    const bars = [bar(100, 101, 99, 100.5), bar(100.5, 101.3, 100.4, 101.2), bar(101.2, 101.6, 101.1, 101.5)];
    expect(d.onBar(bars, 2, { atr: 2 })).toBeNull();   // gap 0.1 < 0.2 * 2
  });
});

describe("structure", () => {
  it("confirms a swing high only after `right` bars and flags BOS then CHoCH", () => {
    const sw = new SwingTracker(2, 2), st = new StructureTracker();
    const closes = [100, 101, 103, 102, 101, 104, 103, 101, 99, 98];
    const bars = closes.map((c, i) => bar(c, c + 0.5, c - 0.5, c, 100, i));
    const ev = [];
    bars.forEach((_, i) => { for (const s of sw.push(bars, i)) st.onSwing(s); ev.push(...st.push(bars, i)); });
    expect(sw.highs[0]).toMatchObject({ index: 2, confirmedAt: 4 });
    expect(ev.map((e) => e.kind + e.dir)).toEqual(["BOS1", "CHoCH-1"]);
  });
  it("bias: HH+HL = 1, LH+LL = -1, conflict = 0", () => {
    const h = (p) => ({ price: p });
    expect(swingBias([h(1), h(2)], [h(0.5), h(1)], 1.5)).toBe(1);
    expect(swingBias([h(2), h(1)], [h(1), h(0.5)], 0.7)).toBe(-1);
    expect(combineBias(1, -1)).toBe(0);
    expect(combineBias(0, -1)).toBe(-1);
  });
});

describe("order blocks", () => {
  it("marks the last down candle before a displacement up and invalidates on a close below", () => {
    const d = new OrderBlockDetector(cfg);
    const bars = [bar(101, 101.5, 100.2, 100.5), bar(100.5, 100.8, 99.8, 100), bar(100, 104, 99.9, 103.8)];
    d.onBar(bars, 0, { atr: 1, events: [] }); d.onBar(bars, 1, { atr: 1, events: [] });
    const [ob] = d.onBar(bars, 2, { atr: 1, events: [], volMA: 100, hasVolume: true, htfBias: 1, fvgs: [] });
    expect(ob).toMatchObject({ dir: 1, index: 1, top: 100.8, bottom: 99.8, state: "fresh", kind: "Displacement" });
    expect(ob.score).toBeGreaterThan(0);
    bars.push(bar(103.8, 104, 100.5, 101)); d.onBar(bars, 3, { atr: 1, events: [] });
    expect(ob.state).toBe("mitigated");
    expect(ob.firstTap).toBe(3);
    bars.push(bar(101, 101.2, 99, 99.5)); d.onBar(bars, 4, { atr: 1, events: [] });
    expect(ob.state).toBe("invalid");
  });
});

describe("trendlines", () => {
  it("needs 3 touches over the minimum span", () => {
    const bars = Array.from({ length: 80 }, (_, i) => bar(100 + i * 0.1 + 1, 100 + i * 0.1 + 2, 100 + i * 0.1, 100 + i * 0.1 + 1.5, 100, i));
    const lows = [5, 30, 60].map((i) => ({ index: i, price: 100 + i * 0.1, type: "low" }));
    const [l] = findTrendlines(bars, [], lows, 1, cfg, 79);
    expect(l).toMatchObject({ dir: 1, touches: 3 });
    expect(findTrendlines(bars, [], lows.slice(0, 2), 1, cfg, 79)).toEqual([]);
  });
});

describe("risk manager", () => {
  const ob = { top: 100, bottom: 99 };
  const base = { dir: 1, ob, bar: bar(99.5, 100.5, 99.2, 100.2), atr: 1, sweep: null, cfg };
  it("rejects when a major level blocks the path before 1:3", () => {
    const p = buildPlan({ ...base, targets: { liquidity: [], majors: [{ price: 101.5, label: "PDH" }], fvgs: [], htf: [] } });
    expect(p.ok).toBe(false);
    expect(p.reason).toMatch(/PDH/);
  });
  it("accepts a clear path and places SL beyond the OB plus buffer", () => {
    const p = buildPlan({ ...base, targets: { liquidity: [{ price: 101.4, label: "Swing high" }], majors: [{ price: 105, label: "HTF resistance" }], fvgs: [], htf: [{ price: 107, label: "1H" }] } });
    expect(p.ok).toBe(true);
    expect(p.sl).toBeCloseTo(99 - 0.15);
    expect(p.tp1.label).toBe("Swing high");
    expect(p.tp2.price).toBe(105);
    expect(p.rr).toBeGreaterThanOrEqual(3);
  });
  it("sizes lots from risk and stop distance", () => {
    expect(positionSize({ balance: 10000, riskPct: 1, stopDistance: 2, contractSize: 100 }).lots).toBeCloseTo(0.5);
  });
});

describe("candles and indicators", () => {
  it("rejection wick and engulfing", () => {
    expect(rejectionWick(bar(100, 100.6, 98, 100.4), 1, 0.5)).toBe(true);
    expect(engulfing(bar(100, 100.2, 99, 99.2), bar(99.1, 100.5, 99, 100.4), 1)).toBe(true);
  });
  it("volume profile POC sits where most volume traded", () => {
    const vp = volumeProfile([bar(100, 101, 100, 101, 10), bar(101, 101.2, 100.9, 101, 500), bar(101, 102, 100.5, 101.5, 10)], 20, 0.7);
    expect(vp.poc).toBeGreaterThan(100.8);
    expect(vp.poc).toBeLessThan(101.3);
    expect(vp.val).toBeLessThanOrEqual(vp.poc);
  });
  it("ATR and delta", () => {
    const a = new ATR(2); a.push(bar(1, 2, 0, 1)); expect(a.push(bar(1, 3, 1, 2))).toBeCloseTo(2);
    expect(barDelta({ ...bar(1, 2, 0, 2, 100), buyVolume: 70 })).toBe(40);
    expect(barDelta(bar(1, 2, 0, 2, 100))).toBe(100);
  });
});
