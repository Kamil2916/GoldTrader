// ============================================================================
// TRENDLINES
//
// Uptrend line: through swing LOWS, rising. Downtrend line: through swing HIGHS, falling.
// For every pair of the last tlSwingsScanned swings, the line through them is kept if:
//   - at least tlMinTouches swing points sit within tlTouchAtr x ATR of the line,
//   - it spans at least tlMinSpanBars bars from first to last touch,
//   - no candle CLOSES through the line from the first touch up to now.
// The best lines (most touches, then longest, then most recent) are drawn, at most tlMax.
// Recalculated only when a new swing is confirmed. A later close through the line is
// reported by checkBreaks() as a trendline break.
// ============================================================================

export function findTrendlines(bars, highs, lows, atr, cfg, lastIndex) {
  if (!atr) return [];
  const tol = cfg.tlTouchAtr * atr;
  const found = [];
  for (const [dir, swings] of [[1, lows], [-1, highs]]) {
    const pts = swings.slice(-cfg.tlSwingsScanned);
    let best = null;
    for (let a = 0; a < pts.length; a++) {
      for (let b = a + 1; b < pts.length; b++) {
        const A = pts[a], B = pts[b];
        const slope = (B.price - A.price) / (B.index - A.index);
        if (dir === 1 ? slope <= 0 : slope >= 0) continue;
        const at = (i) => A.price + slope * (i - A.index);
        const touches = pts.filter((p) => p.index >= A.index && Math.abs(p.price - at(p.index)) <= tol);
        if (touches.length < cfg.tlMinTouches) continue;
        const lastTouch = touches[touches.length - 1].index;
        if (lastTouch - A.index < cfg.tlMinSpanBars) continue;
        let clean = true;
        for (let i = A.index; i <= lastIndex; i++) {
          if (dir === 1 ? bars[i].close < at(i) - tol : bars[i].close > at(i) + tol) { clean = false; break; }
        }
        if (!clean) continue;
        const cand = { dir, i1: A.index, p1: A.price, slope, touches: touches.length, lastTouch, span: lastTouch - A.index };
        if (!best || cand.touches > best.touches || (cand.touches === best.touches && (cand.span > best.span || cand.lastTouch > best.lastTouch))) best = cand;
      }
    }
    if (best) found.push(best);
  }
  return found.sort((x, y) => y.touches - x.touches).slice(0, cfg.tlMax);
}

export const linePrice = (l, i) => l.p1 + l.slope * (i - l.i1);

/** Close beyond an active line on bar i. Returns break events. */
export function checkBreaks(lines, bars, i, volMA, cfg, hasVolume) {
  const out = [];
  const b = bars[i];
  for (const l of lines) {
    if (l.brokenAt != null) continue;
    const p = linePrice(l, i);
    if (l.dir === 1 ? b.close < p : b.close > p) {
      l.brokenAt = i;
      const strong = !hasVolume || (volMA && b.volume >= cfg.weakBreakoutVolMult * volMA);
      out.push({ line: l, index: i, price: p, strong, volRatio: hasVolume && volMA ? b.volume / volMA : null });
    }
  }
  return out;
}
