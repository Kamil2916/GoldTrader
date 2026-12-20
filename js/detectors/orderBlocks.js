// ============================================================================
// ORDER BLOCKS
//
// Bullish OB = the last down-close candle before a strong bullish impulse that
//   (a) closes above a recent swing high (BOS or CHoCH), or
//   (b) displaces: one body >= obDisplacementAtr x ATR, or 2+ consecutive
//       candles with bodies >= obStrongBodyAtr x ATR.
// Bearish OB mirrors this.
//
// How the candle is found: take the impulse leg's origin (lowest low between the
// broken swing and the breaking candle for a BOS, or the last few bars for a
// displacement), then step back to the last candle that closed against the move.
//
// Score 0-100:
//   displacement size    0-25  (impulse range in ATRs, 3 ATR = full marks)
//   BOS / CHoCH          0-20  (CHoCH 20, BOS 18, displacement only 6)
//   left an FVG behind   0-15
//   impulse volume       0-15  (>= 1.5x average = 15, >= 1x = 8)
//   HTF bias alignment   0-15  (aligned 15, HTF neutral 5)
//   fresh (untouched)    0-10
//
// Lifecycle on each candle close:
//   fresh -> mitigated  when price trades back into the zone
//   any   -> invalid    when a candle closes beyond the far (distal) side
//   invalid OBs fade and are dropped after obInvalidRemoveBars.
// ============================================================================

const body = (b) => Math.abs(b.close - b.open);
const dirOf = (b) => (b.close > b.open ? 1 : b.close < b.open ? -1 : 0);

export class OrderBlockDetector {
  constructor(cfg) { this.cfg = cfg; this.list = []; this.nextId = 1; }

  /** Run after bars[i] closes. ctx: { atr, volMA, events (structure), htfBias, hasVolume, fvgs } */
  onBar(bars, i, ctx) {
    const created = [];
    this.updateLifecycle(bars, i);
    const atr = ctx.atr;
    if (!atr) return created;

    const triggers = [];
    for (const ev of ctx.events) triggers.push({ dir: ev.dir, kind: ev.kind, from: ev.swing.index });
    for (const d of [1, -1]) {
      const b = bars[i], p = bars[i - 1];
      const big = dirOf(b) === d && body(b) >= this.cfg.obDisplacementAtr * atr;
      const two = p && dirOf(b) === d && dirOf(p) === d &&
        body(b) >= this.cfg.obStrongBodyAtr * atr && body(p) >= this.cfg.obStrongBodyAtr * atr;
      if ((big || two) && !triggers.some((t) => t.dir === d)) triggers.push({ dir: d, kind: "Displacement", from: i - 5 });
    }

    for (const t of triggers) {
      const ob = this.locate(bars, i, t, atr, ctx);
      if (!ob) continue;
      const dup = this.list.find((o) => o.index === ob.index && o.dir === ob.dir);
      if (dup) {
        // Same candle found again (e.g. displacement first, then BOS): upgrade it.
        if (t.kind !== "Displacement" && dup.kind === "Displacement") { dup.kind = t.kind; this.rescore(dup, ctx.htfBias); }
        continue;
      }
      this.list.push(ob);
      created.push(ob);
    }
    return created;
  }

  locate(bars, i, t, atr, ctx) {
    const d = t.dir;
    const start = Math.max(0, Math.max(t.from, i - this.cfg.obLookback));
    // origin of the impulse leg = extreme against the move
    let origin = start;
    for (let k = start; k <= i; k++) {
      if (d === 1 ? bars[k].low < bars[origin].low : bars[k].high > bars[origin].high) origin = k;
    }
    // last opposite-colour candle at or before the origin (look back up to 5 bars)
    let j = -1;
    for (let k = origin; k >= Math.max(0, origin - 5); k--) if (dirOf(bars[k]) === -d) { j = k; break; }
    if (j < 0 || j >= i) return null;
    const c = bars[j];
    const top = this.cfg.obBodyOnly ? Math.max(c.open, c.close) : c.high;
    const bottom = this.cfg.obBodyOnly ? Math.min(c.open, c.close) : c.low;

    // impulse stats from the OB candle to the breaking candle
    let ext = d === 1 ? -Infinity : Infinity, vol = 0;
    for (let k = j + 1; k <= i; k++) {
      ext = d === 1 ? Math.max(ext, bars[k].high) : Math.min(ext, bars[k].low);
      vol += bars[k].volume;
    }
    const n = i - j;
    const avg = ctx.volMA || 0;
    const ob = {
      id: this.nextId++, dir: d, index: j, time: c.time, top, bottom, formedAt: i,
      kind: t.kind,
      displacementAtr: Math.abs(ext - (d === 1 ? bottom : top)) / atr,
      impulseVolRatio: ctx.hasVolume && avg ? vol / n / avg : null,
      leftFvg: (ctx.fvgs || []).some((f) => f.dir === d && f.index > j && f.index <= i),
      fvgConfluence: false,
      state: "fresh", touches: 0, inside: false, firstTap: null, invalidAt: null, signalled: false,
    };
    this.rescore(ob, ctx.htfBias);
    return ob;
  }

  rescore(ob, htfBias) {
    const disp = Math.min(25, (ob.displacementAtr / 3) * 25);
    const struct = ob.kind === "CHoCH" ? 20 : ob.kind === "BOS" ? 18 : 6;
    const fvg = ob.leftFvg ? 15 : 0;
    const vol = ob.impulseVolRatio == null ? 0 : ob.impulseVolRatio >= 1.5 ? 15 : ob.impulseVolRatio >= 1 ? 8 : 0;
    const htf = htfBias === ob.dir ? 15 : htfBias === 0 ? 5 : 0;
    const fresh = ob.state === "fresh" ? 10 : 0;
    ob.htfBiasAtForm = htfBias;
    ob.score = Math.round(disp + struct + fvg + vol + htf + fresh);
  }

  /** Mitigation / invalidation on the latest closed bar. */
  updateLifecycle(bars, i) {
    const b = bars[i];
    for (const ob of this.list) {
      if (i <= ob.formedAt || ob.state === "invalid") continue;
      const inZone = ob.dir === 1 ? b.low <= ob.top : b.high >= ob.bottom;
      if (inZone && !ob.inside) {
        ob.touches++;
        if (ob.touches === 1) ob.firstTap = i;
        if (ob.state === "fresh") { ob.state = "mitigated"; this.rescore(ob, ob.htfBiasAtForm); }
      }
      ob.inside = inZone;
      if (ob.dir === 1 ? b.close < ob.bottom : b.close > ob.top) { ob.state = "invalid"; ob.invalidAt = i; }
    }
    this.list = this.list.filter((o) => !(o.state === "invalid" && i - o.invalidAt > this.cfg.obInvalidRemoveBars));
    if (this.list.length > 200) this.list = this.list.slice(-200);
  }

  /** Most recent obMaxPerSide per side (invalid ones still fading included). */
  visible() {
    const pick = (d) => this.list.filter((o) => o.dir === d).sort((a, b) => b.index - a.index).slice(0, this.cfg.obMaxPerSide);
    return [...pick(1), ...pick(-1)];
  }

  active() { return this.list.filter((o) => o.state !== "invalid"); }
}
