// Simulated market data. Replace buildHistory() with a real data source later.
function rng(seed) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

/** Daily OHLCV bars for the front month, scaled so the last close is `lastClose`. */
export function buildHistory({ days = 260, lastClose = 3790, seed = 20261220, end = new Date(2026, 11, 18) } = {}) {
  const r = rng(seed);
  const out = [];
  let p = 3180;
  const d = new Date(end);
  d.setDate(d.getDate() - Math.round(days * 1.4));
  while (out.length < days) {
    d.setDate(d.getDate() + 1);
    const wd = d.getDay();
    if (wd === 0 || wd === 6) continue;
    const ret = 0.0009 + 0.011 * (r() + r() + r() - 1.5) * 1.4;
    const o = p;
    p = p * (1 + ret);
    out.push({
      t: new Date(d),
      o,
      h: Math.max(o, p) * (1 + r() * 0.006),
      l: Math.min(o, p) * (1 - r() * 0.006),
      c: p,
      v: Math.round(150000 + r() * 120000),
    });
  }
  const k = lastClose / out[out.length - 1].c;
  return out.map((x) => ({ ...x, o: x.o * k, h: x.h * k, l: x.l * k, c: x.c * k }));
}

/** Move the last bar's close by a small random amount, like a live tick. */
export function tick(hist, size = 0.0012) {
  const last = hist[hist.length - 1];
  const c = last.c * (1 + (Math.random() - 0.5) * size);
  return [...hist.slice(0, -1), { ...last, c, h: Math.max(last.h, c), l: Math.min(last.l, c) }];
}
