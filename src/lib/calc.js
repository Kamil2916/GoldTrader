import { byId } from "../data/contracts.js";

export const sma = (hist, n) => hist.slice(-n).reduce((a, p) => a + p.c, 0) / n;

/** Annualised volatility (%) of daily log returns over the last n bars. */
export function volatility(hist, n = 21) {
  const rets = hist.slice(-n).map((p, i, a) => (i ? Math.log(p.c / a[i - 1].c) : 0)).slice(1);
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const v = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(v) * Math.sqrt(252) * 100;
}

/** Mark-to-market one position. markOf(contractId) returns the current price. */
export function markPosition(p, markOf) {
  const k = byId[p.c];
  const mark = markOf(p.c);
  const dir = p.side === "Long" ? 1 : -1;
  return {
    ...p,
    k,
    mark,
    pnl: (mark - p.entry) * dir * p.qty * k.mult,
    notional: mark * p.qty * k.mult * dir,
    ounces: dir * p.qty * k.mult,
  };
}

export function totals(rows) {
  return rows.reduce(
    (a, r) => ({ pnl: a.pnl + r.pnl, notional: a.notional + r.notional, ounces: a.ounces + r.ounces }),
    { pnl: 0, notional: 0, ounces: 0 }
  );
}
