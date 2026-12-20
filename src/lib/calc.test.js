import { describe, it, expect } from "vitest";
import { markPosition, totals, sma } from "./calc.js";

const mark = () => 3800;

describe("markPosition", () => {
  it("long GC gains $100 per contract per $1", () => {
    expect(markPosition({ c: "GCG27", side: "Long", qty: 2, entry: 3790 }, mark).pnl).toBeCloseTo(2000);
  });
  it("short micro gold loses when price rises", () => {
    expect(markPosition({ c: "MGCG27", side: "Short", qty: 5, entry: 3790 }, mark).pnl).toBeCloseTo(-500);
  });
  it("totals add up P&L and net ounces", () => {
    const rows = [
      markPosition({ c: "GCG27", side: "Long", qty: 1, entry: 3790 }, mark),
      markPosition({ c: "MGCG27", side: "Short", qty: 5, entry: 3790 }, mark),
    ];
    expect(totals(rows)).toMatchObject({ pnl: 500, ounces: 50 });
  });
});

describe("sma", () => {
  it("averages the last n closes", () => {
    expect(sma([{ c: 1 }, { c: 2 }, { c: 3 }], 2)).toBe(2.5);
  });
});
