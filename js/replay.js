// ============================================================================
// Replay / backtest: feeds the loaded history to a fresh engine one candle at a
// time, exactly as live, so stars appear where they would have appeared live.
// HTF context is sliced by time inside the engine, so there is no look-ahead.
// ============================================================================
import { Engine } from "./engine.js";

export class Replay {
  constructor({ cfg, tf, hasVolume, volumeSeed, bars, h15, h60, warmup = 200 }) {
    this.all = bars;
    this.engine = new Engine(cfg, { tf, hasVolume, volumeSeed });
    this.engine.setHTF(h15, h60);
    this.pos = 0;
    this.timer = null;
    const w = Math.min(warmup, bars.length);
    for (; this.pos < w; this.pos++) this.engine.push(bars[this.pos]);
  }
  get done() { return this.pos >= this.all.length; }
  /** Push the next candle; returns its alert events. */
  step() {
    if (this.done) return null;
    return this.engine.push(this.all[this.pos++]);
  }
  runToEnd() { const ev = []; while (!this.done) ev.push(...this.step()); return ev; }
  play(ms, onStep) {
    this.pause();
    this.timer = setInterval(() => { const ev = this.step(); if (!ev) { this.pause(); onStep(null); } else onStep(ev); }, ms);
  }
  pause() { clearInterval(this.timer); this.timer = null; }
  get playing() { return !!this.timer; }
}
