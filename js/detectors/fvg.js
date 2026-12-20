// ============================================================================
// FAIR VALUE GAPS (3-candle imbalance)
//
// Bullish FVG: candle1.high < candle3.low  -> zone candle1.high .. candle3.low
// Bearish FVG: candle1.low  > candle3.high -> zone candle3.high .. candle1.low
// Gaps smaller than fvgMinAtr x ATR are ignored.
//
// Fill tracking on each later close:
//   bullish gaps fill from the top down: the box shrinks to the part price has
//   not traded through; fully filled when price reaches the bottom.
//   bearish gaps mirror this.
// Midline = consequent encroachment (50% of the original gap).
// "OB + FVG confluence": the gap overlaps an order block of the same direction
// or sits within fvgConfluenceAtr x ATR of it.
// ============================================================================


export class FVGDetector {
  constructor(cfg) { this.cfg = cfg; this.list = []; this.nextId = 1; }

  onBar(bars, i, ctx) {
    this.updateFill(bars, i);
    if (i < 2 || !ctx.atr) return null;
    const c1 = bars[i - 2], c3 = bars[i];
    let f = null;
    if (c1.high < c3.low) f = { dir: 1, bottom: c1.high, top: c3.low };
    else if (c1.low > c3.high) f = { dir: -1, bottom: c3.high, top: c1.low };
    if (!f || f.top - f.bottom < this.cfg.fvgMinAtr * ctx.atr) return null;
    Object.assign(f, {
      id: this.nextId++, index: i - 1, start: i - 2, time: bars[i - 2].time, createdAt: i,
      mid: (f.top + f.bottom) / 2, curTop: f.top, curBottom: f.bottom,
      filledAt: null, confluence: false,
    });
    this.list.push(f);
    return f;
  }

  updateFill(bars, i) {
    const b = bars[i];
    for (const f of this.list) {
      if (f.filledAt != null || i <= f.createdAt) continue;
      if (f.dir === 1) {
        if (b.low < f.curTop) f.curTop = Math.max(f.curBottom, b.low);
        if (b.low <= f.bottom) f.filledAt = i;
      } else {
        if (b.high > f.curBottom) f.curBottom = Math.min(f.curTop, b.high);
        if (b.high >= f.top) f.filledAt = i;
      }
    }
    this.list = this.list.filter((f) =>
      (f.filledAt == null || i - f.filledAt <= this.cfg.fvgRemoveAfterFillBars) && i - f.createdAt < 400);
  }

  /** Mark confluence between gaps and order blocks of the same direction. */
  linkOrderBlocks(obs, atr) {
    const tol = this.cfg.fvgConfluenceAtr * (atr || 0), changed = [];
    for (const f of this.list) {
      for (const ob of obs) {
        if (ob.dir !== f.dir || ob.state === "invalid") continue;
        const gap = Math.max(f.bottom - ob.top, ob.bottom - f.top, 0);
        if (gap <= tol) { f.confluence = true; ob.fvgConfluence = true; }
        if (!ob.leftFvg && f.index > ob.index && f.index <= ob.formedAt + 1) { ob.leftFvg = true; changed.push(ob); }
      }
    }
    return changed; // OBs whose score must be recalculated
  }

  /** Most recent fvgMaxVisible gaps per side, for drawing. */
  visible() {
    const pick = (d) => this.list.filter((f) => f.dir === d).slice(-this.cfg.fvgMaxVisible);
    return [...pick(1), ...pick(-1)];
  }

  /** Unfilled gaps (used as targets). */
  open() { return this.list.filter((f) => f.filledAt == null); }
}
