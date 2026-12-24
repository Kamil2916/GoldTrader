// ============================================================================
// Analysis engine: runs every detector once per CLOSED candle (incremental).
// The forming candle is never analysed, so confirmed signals never repaint.
// Higher-timeframe context (15m, 1H) is sliced to bars that had closed by the
// current candle's close, so replay/backtest has no look-ahead.
// ============================================================================
import { ATR, RSI, SMA, VWAP, CumDelta, RVOL, volumeProfile } from "./indicators.js";
import { SwingTracker, StructureTracker, swingBias, combineBias } from "./structure.js";
import { OrderBlockDetector } from "./detectors/orderBlocks.js";
import { FVGDetector } from "./detectors/fvg.js";
import { computeMajorLevels, computeReferenceLevels, roundNumbers } from "./detectors/levels.js";
import { findTrendlines, checkBreaks, linePrice } from "./detectors/trendlines.js";
import { evaluateSignals, updateSetups } from "./signalEngine.js";
import { pivotsFor } from "./config.js";
import { tradingDay, TF_SEC } from "./time.js";

export class Engine {
  constructor(cfg, { tf, hasVolume, volumeSeed = [] }) {
    this.cfg = cfg;
    this.tf = tf;
    this.tfSec = TF_SEC[tf];
    this.hasVolume = hasVolume;
    this.bars = [];
    // per-bar series
    this.atr = []; this.volMA = []; this.rsi = []; this.vwap = []; this.delta = []; this.rvol = [];
    this._atr = new ATR(cfg.atrLen); this._rsi = new RSI(cfg.rsiLen); this._vma = new SMA(cfg.volMaLen);
    this._vwap = new VWAP(); this._delta = new CumDelta(); this._rvol = new RVOL();
    this._rvol.seed(volumeSeed);
    const [l, r] = pivotsFor(cfg, tf);
    this.swings = new SwingTracker(l, r);
    this.structure = new StructureTracker();
    this.obs = new OrderBlockDetector(cfg);
    this.fvgs = new FVGDetector(cfg);
    this.trendlines = [];
    this.levels = { major: [], all: [], ref: [], round: [] };
    this.htf = { h15: [], h60: [], n15: -1, n60: -1, bias15: 0, bias60: 0 };
    this.htfBias = 0;
    this.setups = [];
    this.rejections = [];
    this.markers = [];      // { index, kind: "absorption" | "weak-breakout" | "divergence", dir, text }
    this.srWatch = [];      // broken levels waiting for a retest
    this.day = null;
  }

  setHTF(h15, h60) { this.htf.h15 = h15 || []; this.htf.h60 = h60 || []; this.htf.n15 = this.htf.n60 = -1; }

  /** Live update of a higher-timeframe bar (closed bars only matter to the engine). */
  updateHTF(tf, bar) {
    const arr = tf === "15m" ? this.htf.h15 : this.htf.h60;
    const last = arr[arr.length - 1];
    if (last && last.time === bar.time) arr[arr.length - 1] = bar;
    else if (!last || bar.time > last.time) arr.push(bar);
  }

  /** Recompute HTF bias and major levels when a new HTF bar has closed. */
  refreshHTF(i) {
    const closeT = this.bars[i].time + this.tfSec;
    const count = (arr, sec) => { let n = arr.length; while (n > 0 && arr[n - 1].time + sec > closeT) n--; return n; };
    const n15 = count(this.htf.h15, 900), n60 = count(this.htf.h60, 3600);
    const newDay = tradingDay(this.bars[i].time) !== this.day;
    if (n15 === this.htf.n15 && n60 === this.htf.n60 && !newDay && i % 15 !== 0) return;
    this.day = tradingDay(this.bars[i].time);
    // same depth as the live app loads (htfBars), so long sessions and backtests stay fast
    const depth = this.cfg.htfBars || 400;
    const h15 = this.htf.h15.slice(Math.max(0, n15 - depth), n15), h60 = this.htf.h60.slice(Math.max(0, n60 - depth), n60);
    if (n15 !== this.htf.n15 || n60 !== this.htf.n60) {
      this.htf.n15 = n15; this.htf.n60 = n60;
      const bias = (bars) => {
        const sw = new SwingTracker(this.cfg.pivotLeftHtf, this.cfg.pivotRightHtf);
        for (let k = 0; k < bars.length; k++) sw.push(bars, k);
        return { bias: bars.length ? swingBias(sw.highs, sw.lows, bars[bars.length - 1].close) : 0, sw };
      };
      const b15 = bias(h15), b60 = bias(h60);
      this.htf.bias15 = b15.bias; this.htf.bias60 = b60.bias;
      this.htf.swings60 = b60.sw;
      this.htfBias = combineBias(b15.bias, b60.bias);
      const price = this.bars[i].close;
      const m = computeMajorLevels({ h15, h60, ltf: this.bars.slice(Math.max(0, i - 1500), i + 1), price, cfg: this.cfg, hasVolume: this.hasVolume });
      this.levels.major = m.levels; this.levels.all = m.all || [];
    } else {
      // keep support/resistance roles current as price moves
      const price = this.bars[i].close;
      for (const l of this.levels.major) l.role = l.price < price ? "support" : "resistance";
    }
    this.levels.ref = computeReferenceLevels({ h60, ltf: this.bars.slice(Math.max(0, i - 1500), i + 1) });
  }

  majorLevels() { return this.levels.all.length ? this.levels.all : this.levels.major; }

  /** Liquidity reference points on one side: dir 1 = highs, -1 = lows. */
  liquidityRefs(dir, i) {
    const out = [];
    const sw = dir === 1 ? this.swings.highs : this.swings.lows;
    const recent = sw.filter((s) => s.confirmedAt <= i).slice(-12);
    for (const s of recent) out.push({ price: s.price, label: dir === 1 ? "Swing high" : "Swing low", since: s.confirmedAt });
    const tol = this.cfg.equalLevelAtr * (this.atr[i] || 0);
    for (let a = 0; a < recent.length; a++) for (let b = a + 1; b < recent.length; b++) {
      if (Math.abs(recent[a].price - recent[b].price) <= tol) {
        out.push({ price: dir === 1 ? Math.max(recent[a].price, recent[b].price) : Math.min(recent[a].price, recent[b].price), label: dir === 1 ? "Equal highs" : "Equal lows", since: recent[b].confirmedAt });
      }
    }
    for (const r of this.levels.ref) {
      if (dir === 1 && ["Asia H", "PDH", "PWH"].includes(r.label)) out.push({ price: r.price, label: r.label });
      if (dir === -1 && ["Asia L", "PDL", "PWL"].includes(r.label)) out.push({ price: r.price, label: r.label });
    }
    return out;
  }

  /** Target candidates for a trade in `dir` (see riskManager.js). */
  targets(dir, i) {
    const liquidity = this.liquidityRefs(dir, i).map((r) => ({ price: r.price, label: r.label }));
    const majors = [
      ...this.majorLevels().map((l) => ({ price: l.price, label: `HTF ${dir === 1 ? "resistance" : "support"}` })),
      ...this.levels.ref.filter((r) => ["PDH", "PDL", "PWH", "PWL"].includes(r.label)).map((r) => ({ price: r.price, label: r.label })),
    ];
    const fvgs = this.fvgs.open().filter((f) => f.dir === -dir)
      .map((f) => ({ price: dir === 1 ? f.curBottom : f.curTop, label: "Opposing FVG" }));
    const sw60 = this.htf.swings60;
    const htf = [
      ...majors,
      ...(sw60 ? (dir === 1 ? sw60.highs : sw60.lows).map((s) => ({ price: s.price, label: dir === 1 ? "1H swing high" : "1H swing low" })) : []),
    ];
    return { liquidity, majors, fvgs, htf };
  }

  /** Add one closed bar and run every detector. Returns alert events. */
  push(bar) {
    const bars = this.bars;
    bars.push(bar);
    const i = bars.length - 1, cfg = this.cfg, events = [];
    const dayKey = tradingDay(bar.time);

    // ---- indicators
    const atr = this._atr.push(bar);
    this.atr.push(atr);
    // a candle whose volume could not be loaded leaves the average unchanged
    this.volMA.push(bar.volMissing ? this.volMA[i - 1] ?? null : this._vma.push(bar.volume));
    this.rsi.push(this._rsi.push(bar));
    this.vwap.push(this._vwap.push(bar, dayKey, this.hasVolume));
    this.delta.push(this._delta.push(bar, dayKey));
    this.rvol.push(this._rvol.push(bar, this.volMA[i - 1]));
    const avgPrev = this.volMA[i - 1];

    this.refreshHTF(i);

    // ---- structure
    const newSwings = this.swings.push(bars, i);
    for (const s of newSwings) { this.structure.onSwing(s); this.divergence(s); }
    const structEvents = this.structure.push(bars, i);

    // ---- FVG and order blocks
    this.fvgs.onBar(bars, i, { atr });
    this.obs.onBar(bars, i, { atr, volMA: avgPrev, events: structEvents, htfBias: this.htfBias, hasVolume: this.hasVolume, fvgs: this.fvgs.list });
    for (const ob of this.fvgs.linkOrderBlocks(this.obs.active(), atr)) this.obs.rescore(ob, ob.htfBiasAtForm);

    // ---- trendlines (recomputed only on a new swing)
    for (const br of checkBreaks(this.trendlines, bars, i, avgPrev, cfg, this.hasVolume)) {
      events.push({ type: "trendline-break", ...br });
      if (!br.strong) this.markers.push({ index: i, kind: "weak-breakout", dir: br.line.dir === 1 ? -1 : 1, text: "TL break, low vol" });
    }
    if (newSwings.length) {
      const fresh = findTrendlines(bars, this.swings.highs, this.swings.lows, atr, cfg, i);
      // keep a line that just broke visible until it is replaced
      this.trendlines = fresh.length ? fresh : this.trendlines.filter((l) => l.brokenAt == null || i - l.brokenAt < 20);
    }

    // ---- S/R breaks, retests, weak breakouts, absorption
    this.levelEvents(i, avgPrev, events);

    // ---- setups and stars
    events.push(...updateSetups(this, i));
    const { signals, rejections } = evaluateSignals(this, i);
    for (const s of signals) { this.setups.push(s); events.push({ type: "signal", setup: s }); }
    for (const r of rejections) { this.rejections.push(r); events.push({ type: "rejected", ...r }); }
    if (this.rejections.length > 200) this.rejections.splice(0, this.rejections.length - 200);
    return events;
  }

  divergence(s) {
    const { cfg } = this;
    const list = s.type === "low" ? this.swings.lows : this.swings.highs;
    const prev = list[list.length - 2];
    if (!prev || s.index - prev.index > cfg.rsiDivLookback) return;
    const r1 = this.rsi[prev.index], r2 = this.rsi[s.index];
    if (r1 == null || r2 == null) return;
    if (s.type === "low" && s.price < prev.price && r2 > r1) this.markers.push({ index: s.index, kind: "divergence", dir: 1, text: "Bull div", from: prev.index });
    if (s.type === "high" && s.price > prev.price && r2 < r1) this.markers.push({ index: s.index, kind: "divergence", dir: -1, text: "Bear div", from: prev.index });
  }

  levelEvents(i, avgPrev, events) {
    const { bars, cfg } = this;
    const b = bars[i], p = bars[i - 1], atr = this.atr[i];
    if (!p || !atr) return;
    const tol = cfg.srClusterAtr * atr;
    for (const l of this.levels.major) {
      const crossedUp = p.close <= l.price && b.close > l.price, crossedDn = p.close >= l.price && b.close < l.price;
      if (crossedUp || crossedDn) {
        const dir = crossedUp ? 1 : -1;
        // a break must close clearly beyond the level (> tolerance) to count
        if (Math.abs(b.close - l.price) <= tol || (l.lastBreak != null && i - l.lastBreak < 30)) continue;
        l.lastBreak = i;
        const weak = this.hasVolume && avgPrev && b.volume < cfg.weakBreakoutVolMult * avgPrev;
        if (weak) this.markers.push({ index: i, kind: "weak-breakout", dir, text: "Weak / possible fake-out" });
        this.srWatch.push({ level: l, dir, index: i });
      }
    }
    // retest within 20 bars: price comes back to the level and closes on the break side
    this.srWatch = this.srWatch.filter((w) => {
      if (i - w.index > 20) return false;
      if (i - w.index < 2) return true;
      const touched = w.dir === 1 ? b.low <= w.level.price + tol : b.high >= w.level.price - tol;
      const held = w.dir === 1 ? b.close > w.level.price : b.close < w.level.price;
      if (touched && held) {
        w.level.flipped = true;
        events.push({ type: "sr-retest", level: w.level, dir: w.dir, index: i });
        return false;
      }
      return !(w.dir === 1 ? b.close < w.level.price - tol : b.close > w.level.price + tol);
    });
    // absorption: high volume, tiny body, at a level or order block
    if (this.hasVolume && avgPrev && b.volume >= cfg.volSpikeMult * avgPrev) {
      const r = b.high - b.low;
      if (r && Math.abs(b.close - b.open) / r <= cfg.absorptionBodyPct) {
        const near = (x) => x >= b.low - 0.3 * atr && x <= b.high + 0.3 * atr;
        const atLevel = this.levels.major.some((l) => near(l.price)) || this.levels.ref.some((l) => near(l.price)) ||
          this.obs.active().some((o) => near(o.top) || near(o.bottom));
        if (atLevel) this.markers.push({ index: i, kind: "absorption", dir: b.close >= (b.high + b.low) / 2 ? 1 : -1, text: "Absorption" });
      }
    }
    if (this.markers.length > 500) this.markers.splice(0, this.markers.length - 500);
  }

  /** Session volume profile for the current trading day. */
  profile() {
    const n = this.bars.length;
    if (!n) return null;
    const day = tradingDay(this.bars[n - 1].time);
    let k = n - 1;
    while (k > 0 && tradingDay(this.bars[k - 1].time) === day) k--;
    return volumeProfile(this.bars.slice(k), this.cfg.vpBins, this.cfg.vpValueArea, this.hasVolume);
  }

  /** First candle of a new trading day (VWAP and delta reset here). */
  isReset(i) { return i > 0 && i < this.bars.length && tradingDay(this.bars[i].time) !== tradingDay(this.bars[i - 1].time); }

  roundLevels(lo, hi) { return this.cfg.showRoundNumbers ? roundNumbers(lo, hi, this.cfg.roundStep) : []; }

  linePrice(l, i) { return linePrice(l, i); }
}
