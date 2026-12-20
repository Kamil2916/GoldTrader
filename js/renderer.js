// ============================================================================
// Renderer: TradingView Lightweight Charts v5 with three panes
//   pane 0  candles, VWAP ±1σ/±2σ, and a custom primitive that draws sessions,
//           order blocks, FVGs, S/R, trendlines, stars, trade plans, volume profile
//   pane 1  volume histogram (spikes brighter) + 20-period volume average
//   pane 2  switchable indicator: cumulative delta, RSI(14) with divergences, or RVOL
// The custom primitive only draws what is inside the visible range, so it stays
// smooth on phones with thousands of candles.
// ============================================================================
import {
  createChart, CandlestickSeries, HistogramSeries, LineSeries, LineStyle, CrosshairMode, createSeriesMarkers,
} from "https://cdn.jsdelivr.net/npm/lightweight-charts@5.3.0/dist/lightweight-charts.standalone.production.mjs";
import { SESSIONS, sessionsAt, isSessionOpen, zoned } from "./time.js";

const C = {
  bg: "#131722", text: "#b2b5be", grid: "#1e222d", up: "#26a69a", down: "#ef5350",
  upSpike: "#4dffd2", downSpike: "#ff8a80", upVol: "rgba(38,166,154,0.5)", downVol: "rgba(239,83,80,0.5)",
  vwap: "#f0b90b", band1: "rgba(240,185,11,0.55)", band2: "rgba(240,185,11,0.3)",
  sup: "#22c55e", res: "#ef4444", gold: "#ffd54a", round: "rgba(255,255,255,0.12)", ref: "#9aa4b5",
};

// ---------------------------------------------------------------------------
// Custom series primitive (one per chart) with three z-layers.
// ---------------------------------------------------------------------------
class OverlayPrimitive {
  constructor(r) {
    this.r = r;
    const view = (z, fn) => ({ zOrder: () => z, renderer: () => ({ draw: (t) => t.useMediaCoordinateSpace((s) => fn(s.context, s.mediaSize)) }) });
    this._views = [
      view("bottom", (ctx, size) => this.drawBack(ctx, size)),
      view("normal", (ctx, size) => this.drawMain(ctx, size)),
      view("top", (ctx, size) => this.drawTop(ctx, size)),
    ];
  }
  attached({ chart, series, requestUpdate }) { this.chart = chart; this.series = series; this.requestUpdate = requestUpdate; }
  detached() { this.chart = null; }
  updateAllViews() {}
  paneViews() { return this._views; }
  priceAxisViews() { return this.r.axisLabels(); }

  // helpers ------------------------------------------------------------------
  x(i) { return this.chart.timeScale().logicalToCoordinate(i); }
  y(p) { return this.series.priceToCoordinate(p); }
  spacing() { const a = this.x(0), b = this.x(1); return a != null && b != null ? b - a : 6; }
  range() {
    const r = this.chart.timeScale().getVisibleLogicalRange();
    return r ? { from: Math.max(0, Math.floor(r.from) - 1), to: Math.ceil(r.to) + 1 } : { from: 0, to: 0 };
  }
  box(ctx, x1, x2, y1, y2, fill, stroke, dash) {
    if ([x1, x2, y1, y2].some((v) => v == null)) return;
    const X = Math.min(x1, x2), Y = Math.min(y1, y2), W = Math.abs(x2 - x1), H = Math.max(Math.abs(y2 - y1), 1);
    ctx.fillStyle = fill; ctx.fillRect(X, Y, W, H);
    if (stroke) { ctx.setLineDash(dash || []); ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.strokeRect(X + 0.5, Y + 0.5, W - 1, H - 1); ctx.setLineDash([]); }
  }
  hline(ctx, x1, x2, y, color, width = 1, dash = []) {
    if (y == null) return;
    ctx.setLineDash(dash); ctx.strokeStyle = color; ctx.lineWidth = width;
    ctx.beginPath(); ctx.moveTo(x1, Math.round(y) + 0.5); ctx.lineTo(x2, Math.round(y) + 0.5); ctx.stroke(); ctx.setLineDash([]);
  }
  label(ctx, text, x, y, color, align = "left", bg) {
    if (x == null || y == null) return;
    ctx.font = "11px Inter, system-ui, sans-serif";
    ctx.textAlign = align; ctx.textBaseline = "middle";
    if (bg) {
      const w = ctx.measureText(text).width + 8;
      const bx = align === "right" ? x - w : align === "center" ? x - w / 2 : x;
      ctx.fillStyle = bg; ctx.fillRect(bx, y - 8, w, 16);
      ctx.fillStyle = color; ctx.fillText(text, align === "right" ? x - 4 : align === "center" ? x : x + 4, y);
    } else { ctx.fillStyle = color; ctx.fillText(text, x, y); }
  }

  // layer: sessions + volume profile ------------------------------------------
  drawBack(ctx, size) {
    const s = this.r.state, L = this.r.layers;
    if (!s || !this.chart) return;
    const { from, to } = this.range(), bars = s.bars, sp = this.spacing();
    if (L.sessions && bars.length) {
      for (let i = from; i <= Math.min(to, bars.length - 1); i++) {
        const x = this.x(i); if (x == null) continue;
        const ids = sessionsAt(bars[i].time);
        for (const ses of SESSIONS) if (ids.includes(ses.id)) { ctx.fillStyle = ses.color; ctx.fillRect(x - sp / 2, 0, sp + 0.5, size.height); }
        for (const ses of SESSIONS) {
          if (ses.openLabel && isSessionOpen(bars[i].time, s.tfSec, ses)) {
            ctx.setLineDash([4, 4]); ctx.strokeStyle = "rgba(255,255,255,0.35)"; ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, 0); ctx.lineTo(Math.round(x) + 0.5, size.height); ctx.stroke(); ctx.setLineDash([]);
            this.label(ctx, ses.openLabel, x + 2, 12, "#d1d4dc", "left", "rgba(30,34,45,0.85)");
          }
        }
      }
    }
    // session volume profile on the right edge
    const vp = s.profile;
    if (L.profile && vp) {
      const w = size.width * this.r.cfg.vpWidthPct, right = size.width - 4, max = Math.max(...vp.rows);
      vp.rows.forEach((v, k) => {
        const y1 = this.y(vp.lo + k * vp.step), y2 = this.y(vp.lo + (k + 1) * vp.step);
        if (y1 == null || y2 == null) return;
        const p = vp.lo + (k + 0.5) * vp.step;
        const inVA = p >= vp.val && p <= vp.vah;
        ctx.fillStyle = Math.abs(p - vp.poc) < vp.step / 2 ? "rgba(255,213,74,0.55)" : inVA ? "rgba(120,140,200,0.28)" : "rgba(120,140,200,0.14)";
        ctx.fillRect(right - (v / max) * w, Math.min(y1, y2) + 0.5, (v / max) * w, Math.max(Math.abs(y2 - y1) - 1, 1));
      });
      this.hline(ctx, right - w, right, this.y(vp.poc), "rgba(255,213,74,0.9)", 1);
      this.hline(ctx, right - w, right, this.y(vp.vah), "rgba(160,170,200,0.7)", 1, [3, 3]);
      this.hline(ctx, right - w, right, this.y(vp.val), "rgba(160,170,200,0.7)", 1, [3, 3]);
      this.label(ctx, "POC", right - w - 2, this.y(vp.poc), "#ffd54a", "right");
      this.label(ctx, "VAH", right - w - 2, this.y(vp.vah), "#a0aac8", "right");
      this.label(ctx, "VAL", right - w - 2, this.y(vp.val), "#a0aac8", "right");
    }
  }

  // layer: zones, levels, lines, plans -----------------------------------------
  drawMain(ctx, size) {
    const s = this.r.state, L = this.r.layers, cfg = this.r.cfg;
    if (!s || !this.chart) return;
    const last = s.bars.length - 1, { from, to } = this.range();
    const inView = (a, b) => b >= from && a <= to;

    // round numbers and reference levels (faint)
    if (L.sr) {
      for (const l of s.round) this.hline(ctx, 0, size.width, this.y(l.price), C.round, 1, [1, 4]);
      for (const l of s.ref) {
        const y = this.y(l.price);
        this.hline(ctx, 0, size.width, y, "rgba(154,164,181,0.45)", 1, [6, 4]);
        this.label(ctx, l.label, 6, y - 8, C.ref);
      }
      // major S/R: solid, thickness by strength, colour by role (flip shown in label)
      const maxS = Math.max(1, ...s.major.map((l) => l.strength));
      for (const l of s.major) {
        const y = this.y(l.price);
        const col = l.role === "support" ? C.sup : C.res;
        this.hline(ctx, 0, size.width, y, col, 1 + Math.round((l.strength / maxS) * 2));
        this.label(ctx, `${l.role === "support" ? "S" : "R"} ${l.touches}t${l.flipped ? " · flip" : ""}`, size.width * 0.5, y - 9, col, "center");
      }
    }

    // FVGs: wider dashed boxes, shrink as they fill, midline = consequent encroachment
    if (L.fvg) {
      for (const f of s.fvgs) {
        const end = f.filledAt != null ? f.filledAt : Math.min(f.start + cfg.fvgWidthBars, last + 1);
        if (!inView(f.start, end)) continue;
        const filled = f.filledAt != null;
        const alpha = filled ? 0.4 : 1;
        ctx.globalAlpha = alpha;
        const fill = f.dir === 1 ? cfg.fvgBullFill : cfg.fvgBearFill, border = f.dir === 1 ? cfg.fvgBullBorder : cfg.fvgBearBorder;
        const x1 = this.x(f.start), x2 = this.x(end);
        this.box(ctx, x1, x2, this.y(f.curTop), this.y(f.curBottom), fill, border, [4, 3]);
        if (x1 != null && x2 != null) {
          this.hline(ctx, x1, x2, this.y(f.mid), border, 1, [1, 3]);
          this.label(ctx, f.confluence ? "FVG + OB" : "FVG", x1 + 2, this.y(f.dir === 1 ? f.curTop : f.curBottom) + (f.dir === 1 ? 7 : -7), border);
        }
        ctx.globalAlpha = 1;
      }
    }

    // Order blocks: small, narrow boxes (obWidthBars wide)
    if (L.ob) {
      for (const ob of s.obs) {
        const end = ob.index + cfg.obWidthBars;
        if (!inView(ob.index, end)) continue;
        let fill = ob.dir === 1 ? cfg.obBullFill : cfg.obBearFill, border = ob.dir === 1 ? cfg.obBullBorder : cfg.obBearBorder;
        ctx.globalAlpha = ob.state === "mitigated" ? 0.55 : 1;
        if (ob.state === "invalid") { fill = "rgba(140,140,140,0.15)"; border = "rgba(140,140,140,0.6)"; ctx.globalAlpha = 0.6; }
        const x1 = this.x(ob.index), x2 = this.x(end);
        this.box(ctx, x1, x2, this.y(ob.top), this.y(ob.bottom), fill, border);
        if (x1 != null) {
          const yt = this.y(ob.top), yb = this.y(ob.bottom);
          if (yt != null && yb != null) this.label(ctx, `${ob.dir === 1 ? "Bull" : "Bear"} OB ${ob.score}`, x1 + 1, (yt + yb) / 2, "#e8eaed");
        }
        ctx.globalAlpha = 1;
      }
    }

    // trendlines, extended to the right
    if (L.trendlines) {
      for (const l of s.trendlines) {
        const xa = this.x(l.i1), endI = l.brokenAt != null ? l.brokenAt : to + 50;
        const xb = this.x(endI);
        const ya = this.y(l.p1), yb = this.y(l.p1 + l.slope * (endI - l.i1));
        if ([xa, xb, ya, yb].some((v) => v == null)) continue;
        ctx.strokeStyle = l.dir === 1 ? "#86efac" : "#fca5a5"; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(xa, ya); ctx.lineTo(xb, yb); ctx.stroke();
        this.label(ctx, `${l.dir === 1 ? "Up" : "Down"} TL ${l.touches}t${l.brokenAt != null ? " · broken" : ""}`, xa + 4, ya + (l.dir === 1 ? 12 : -12), ctx.strokeStyle);
      }
    }

    // trade plans (position-tool style)
    if (L.stars) {
      for (const st of s.plans) {
        const p = st.plan, end = (st.closedAt ?? last) + 25;
        if (!inView(st.index, end)) continue;
        const x1 = this.x(st.index), x2 = this.x(Math.max(end, st.index + 30));
        if (x1 == null || x2 == null) continue;
        const faded = st.grade === "B" ? 0.45 : 1;
        ctx.globalAlpha = faded;
        this.box(ctx, x1, x2, this.y(p.entry), this.y(p.tp2.price), "rgba(38,166,154,0.18)");
        this.box(ctx, x1, x2, this.y(p.entry), this.y(p.sl), "rgba(239,83,80,0.18)");
        this.hline(ctx, x1, x2, this.y(p.entry), "#d1d4dc", 1);
        this.hline(ctx, x1, x2, this.y(p.sl), C.down, 1);
        for (const k of ["tp1", "tp2", "tp3"]) this.hline(ctx, x1, x2, this.y(p[k].price), C.up, k === "tp2" ? 2 : 1, k === "tp2" ? [] : [4, 3]);
        this.hline(ctx, x1, x2, this.y(p.rr3), "rgba(255,255,255,0.35)", 1, [2, 4]);
        this.hline(ctx, x1, x2, this.y(p.rr5), "rgba(255,255,255,0.25)", 1, [2, 4]);
        const lab = (t, price, col) => this.label(ctx, t, x2 + 2, this.y(price), col, "left", "rgba(19,23,34,0.85)");
        lab(`Entry ${p.entry.toFixed(2)}`, p.entry, "#d1d4dc");
        lab(`SL ${p.sl.toFixed(2)}`, p.sl, C.down);
        lab(`TP1 ${p.tp1.price.toFixed(2)} (${p.tp1.rr.toFixed(1)}R)`, p.tp1.price, C.up);
        lab(`TP2 ${p.tp2.price.toFixed(2)} (${p.tp2.rr.toFixed(1)}R)`, p.tp2.price, C.up);
        lab(`TP3 ${p.tp3.price.toFixed(2)} (${p.tp3.rr.toFixed(1)}R)`, p.tp3.price, C.up);
        ctx.globalAlpha = 1;
      }
    }
  }

  // urgent trade plan (shown with "+", removed with "−")
  drawUrgent(ctx, size) {
    const u = this.r.urgent;
    if (!u) return;
    const last = this.r.state?.bars.length ?? 0;
    const x1 = this.x(Math.max(0, last - 8)) ?? 0, x2 = size.width - 80;
    const y = (p) => this.y(p);
    this.box(ctx, x1, x2, y(u.entry), y(u.tp), "rgba(38,166,154,0.22)", "rgba(38,166,154,0.8)");
    this.box(ctx, x1, x2, y(u.entry), y(u.sl), "rgba(239,83,80,0.22)", "rgba(239,83,80,0.8)");
    this.hline(ctx, x1, size.width, y(u.entry), "#f0b90b", 2);
    this.hline(ctx, x1, size.width, y(u.sl), C.down, 2);
    this.hline(ctx, x1, size.width, y(u.tp), C.up, 2);
    this.hline(ctx, x1, x2, y(u.be), "rgba(255,255,255,0.6)", 1, [4, 4]);
    const lab = (t, p, col) => this.label(ctx, t, x1 + 4, y(p), col, "left", "rgba(19,23,34,0.9)");
    lab(`${u.dir === 1 ? "BUY" : "SELL"} ${u.kind === "now" ? "now" : "limit"} ${u.entry.toFixed(2)}`, u.entry, "#f0b90b");
    lab(`SL ${u.sl.toFixed(2)}`, u.sl, C.down);
    lab(`TP 1:2 ${u.tp.toFixed(2)}`, u.tp, C.up);
    lab(`Breakeven at ${u.be.toFixed(2)}`, u.be, "#d1d4dc");
  }

  // spot trade: TradingView-style position box with the numbers written inside it
  drawSpot(ctx, size) {
    const u = this.r.spot;
    if (!u) return;
    const last = this.r.state?.bars.length ?? 0;
    const x1 = this.x(Math.max(0, last - 3)) ?? size.width * 0.6;
    const x2 = Math.max(x1 + 230, size.width - 8);
    const y = (p) => this.y(p), ye = y(u.entry), ys = y(u.sl), yt = y(u.tp);
    if ([ye, ys, yt].some((v) => v == null)) return;
    this.box(ctx, x1, x2, ye, yt, "rgba(38,166,154,0.28)", "rgba(38,166,154,0.95)");
    this.box(ctx, x1, x2, ye, ys, "rgba(239,83,80,0.28)", "rgba(239,83,80,0.95)");
    this.hline(ctx, x1, x2, ye, "#f0b90b", 2);
    const sgn = (v) => (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(2);
    const money = (v) => (u.oz ? ` · ${v >= 0 ? "+" : "−"}$${Math.abs(v * u.oz).toFixed(0)}` : "");
    const cx = (x1 + x2) / 2;
    const text = (t, yy, col, bold) => {
      ctx.font = `${bold ? "700 " : ""}12px Inter, system-ui, sans-serif`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = col; ctx.fillText(t, cx, yy);
    };
    const tpMove = Math.abs(u.tp - u.entry), slMove = Math.abs(u.entry - u.sl);
    // numbers sit inside each box, or just outside it when the box is too thin
    const gIn = Math.abs(yt - ye) > 34, rIn = Math.abs(ys - ye) > 34, up = yt < ye;
    const gy = gIn ? (yt + ye) / 2 : yt + (up ? -10 : 10);
    const ry = rIn ? (ys + ye) / 2 : ys + (up ? 10 : -10);
    text(`TARGET ${u.tp.toFixed(2)}`, gy - (gIn ? 8 : 0), "#b8f5e6", true);
    if (gIn) text(`${sgn(tpMove)} · ${u.rr.toFixed(1)}R${money(tpMove)}`, gy + 8, "#d1f7ee");
    text(`STOP ${u.sl.toFixed(2)}`, ry - (rIn ? 8 : 0), "#ffd0cf", true);
    if (rIn) text(`${sgn(-slMove)} · 1R${money(-slMove)}`, ry + 8, "#ffe1e0");
    const tag = `${u.dir === 1 ? "BUY" : "SELL"} ${u.kind === "limit" ? "LIMIT" : "NOW"} ${u.entry.toFixed(2)} · RR 1:${u.rr.toFixed(1)} · Grade ${u.grade}${u.lots ? ` · ${u.lots.toFixed(2)} lots` : ""}`;
    ctx.font = "700 12px Inter, system-ui, sans-serif";
    const w = ctx.measureText(tag).width + 12;
    ctx.fillStyle = "#f0b90b"; ctx.fillRect(cx - w / 2, ye - 9, w, 18);
    text(tag, ye, "#131722", true);
  }

  // layer: stars and volume/price markers --------------------------------------
  drawTop(ctx, size) {
    const s = this.r.state, L = this.r.layers;
    if (!s || !this.chart) return;
    this.drawUrgent(ctx, size);
    this.drawSpot(ctx, size);
    const { from, to } = this.range();
    if (L.stars) {
      for (const st of s.setups) {
        if (st.index < from || st.index > to) continue;
        const b = s.bars[st.index], x = this.x(st.index);
        if (!b || x == null) continue;
        const long = st.dir === 1;
        const y = long ? this.y(b.low) + 14 : this.y(b.high) - 14;
        ctx.globalAlpha = st.grade === "B" ? 0.4 : 1;
        ctx.font = "bold 18px system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillStyle = long ? C.gold : "#ff4d5e";
        ctx.fillText("★", x, y);
        this.label(ctx, `${long ? "LONG" : "SHORT"} ${st.grade}`, x, long ? y + 16 : y - 16, ctx.fillStyle, "center", "rgba(19,23,34,0.8)");
        ctx.globalAlpha = 1;
      }
    }
    if (L.markers) {
      for (const m of s.markers) {
        if (m.index < from || m.index > to || m.kind === "divergence") continue;
        const b = s.bars[m.index], x = this.x(m.index);
        if (!b || x == null) continue;
        const above = m.kind === "weak-breakout" ? m.dir === 1 : m.dir !== 1;
        const y = above ? this.y(b.high) - 10 : this.y(b.low) + 10;
        const col = m.kind === "absorption" ? "#c084fc" : "#fbbf24";
        ctx.fillStyle = col; ctx.font = "10px Inter, system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(m.kind === "absorption" ? "◆" : "⚠", x, y);
        if (this.spacing() > 7) ctx.fillText(m.kind === "absorption" ? "Abs" : "weak", x, above ? y - 10 : y + 10);
      }
    }
  }
}

// axis label helper
const axisView = (r, price, text, bg) => ({
  coordinate: () => r.candles.priceToCoordinate(price) ?? -100,
  text: () => text, textColor: () => "#fff", backColor: () => bg, visible: () => true, tickVisible: () => true,
});

export class Renderer {
  constructor(el, cfg) {
    this.cfg = cfg;
    this.tz = cfg.timezone;
    this.layers = { ob: true, fvg: true, sr: true, trendlines: true, stars: true, sessions: true, vwap: true, profile: true, markers: true };
    this.indicator = "delta";
    this.state = null;
    this.urgent = null;
    this.spot = null;
    const fmt = (t, o) => new Date(t * 1000).toLocaleString("en-GB", { timeZone: this.tz, hourCycle: "h23", ...o });
    this.chart = createChart(el, {
      autoSize: true,
      layout: { background: { color: C.bg }, textColor: C.text, fontFamily: "Inter, system-ui, sans-serif", panes: { separatorColor: "#2a2e39" } },
      grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: "#2a2e39" },
      timeScale: {
        borderColor: "#2a2e39", timeVisible: true, secondsVisible: false, rightOffset: 15,
        tickMarkFormatter: (t, type) => type < 3 ? fmt(t, { day: "numeric", month: "short" }) : fmt(t, { hour: "2-digit", minute: "2-digit" }),
      },
      localization: { timeFormatter: (t) => fmt(t, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }), priceFormatter: (p) => p.toFixed(2) },
    });
    const ch = this.chart;
    this.candles = ch.addSeries(CandlestickSeries, { upColor: C.up, downColor: C.down, borderVisible: false, wickUpColor: C.up, wickDownColor: C.down }, 0);
    const line = (color, width, pane = 0, extra = {}) => ch.addSeries(LineSeries, { color, lineWidth: width, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, ...extra }, pane);
    const noScale = { autoscaleInfoProvider: () => null };
    this.vwap = [line(C.vwap, 2), line(C.band1, 1, 0, { lineStyle: LineStyle.Dashed }), line(C.band1, 1, 0, { lineStyle: LineStyle.Dashed }),
      line(C.band2, 1, 0, { lineStyle: LineStyle.Dotted, ...noScale }), line(C.band2, 1, 0, { lineStyle: LineStyle.Dotted, ...noScale })];
    this.volume = ch.addSeries(HistogramSeries, { priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false }, 1);
    this.volMA = line("#f0b90b", 1, 1);
    this.delta = line("#4fc3f7", 2, 2, { lastValueVisible: true });
    this.rsi = line("#b388ff", 2, 2, { lastValueVisible: true });
    this.rsi.createPriceLine({ price: 70, color: "rgba(255,255,255,0.3)", lineStyle: LineStyle.Dashed, axisLabelVisible: false });
    this.rsi.createPriceLine({ price: 30, color: "rgba(255,255,255,0.3)", lineStyle: LineStyle.Dashed, axisLabelVisible: false });
    this.rsiMarkers = createSeriesMarkers(this.rsi, []);
    this.rvol = ch.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: true }, 2);
    const panes = ch.panes();
    panes[0].setStretchFactor(5); panes[1]?.setStretchFactor(1.3); panes[2]?.setStretchFactor(1.3);
    this.overlay = new OverlayPrimitive(this);
    this.candles.attachPrimitive(this.overlay);
    this.setIndicator("delta");
  }

  setTimezone(tz) {
    this.tz = tz;
    // re-apply the formatters so the axis redraws in the new zone
    const o = this.chart.options();
    this.chart.applyOptions({ timeScale: { tickMarkFormatter: o.timeScale.tickMarkFormatter }, localization: { timeFormatter: o.localization.timeFormatter } });
    this.refresh();
  }

  setLayers(l) {
    Object.assign(this.layers, l);
    for (const s of this.vwap) s.applyOptions({ visible: this.layers.vwap });
    this.refresh();
  }

  setIndicator(kind) {
    this.indicator = kind;
    this.delta.applyOptions({ visible: kind === "delta" });
    this.rsi.applyOptions({ visible: kind === "rsi" });
    this.rvol.applyOptions({ visible: kind === "rvol" });
  }

  volColor(b, avg) {
    const up = b.close >= b.open;
    const spike = avg && b.volume > this.cfg.volSpikeMult * avg;
    return spike ? (up ? C.upSpike : C.downSpike) : up ? C.upVol : C.downVol;
  }

  /** Full redraw from the engine (history load, timeframe or settings change). */
  setAll(E, forming) {
    const bars = E.bars, all = forming ? [...bars, forming] : bars;
    this.candles.setData(all.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close })));
    this.volume.setData(all.map((b, i) => ({ time: b.time, value: b.volume, color: this.volColor(b, E.volMA[i - 1]) })));
    // whitespace at each daily reset so VWAP and cumulative delta don't draw a vertical jump
    const series = (arr, f, resets) => bars.map((b, i) => {
      if (arr[i] == null || f(arr[i]) == null) return { time: b.time };
      // a point's colour paints the segment to the NEXT point, so hide the last point of each day
      return resets && E.isReset(i + 1) ? { time: b.time, value: f(arr[i]), color: "rgba(0,0,0,0)" } : { time: b.time, value: f(arr[i]) };
    });
    this.volMA.setData(series(E.volMA, (v) => v));
    this.sessionLines = () => {
      ["vwap", "u1", "l1", "u2", "l2"].forEach((k, n) => this.vwap[n].setData(series(E.vwap, (v) => v && v[k], true)));
      this.delta.setData(series(E.delta, (v) => v, true));
    };
    this.sessionLines();
    this.rsi.setData(series(E.rsi, (v) => v));
    this.rvol.setData(bars.map((b, i) => ({ time: b.time, value: E.rvol[i]?.value ?? 0, color: (E.rvol[i]?.value ?? 0) >= 2 ? "#ffd54a" : "rgba(120,140,200,0.6)" })));
    this.updateState(E);
  }

  /** Append the newest closed bar's indicator values (incremental). */
  appendClosed(E) {
    const i = E.bars.length - 1, b = E.bars[i];
    const v = (val) => (val == null ? { time: b.time } : { time: b.time, value: val });
    this.candles.update({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close });
    this.volume.update({ time: b.time, value: b.volume, color: this.volColor(b, E.volMA[i - 1]) });
    this.volMA.update(v(E.volMA[i]));
    if (E.isReset(i)) this.sessionLines?.();   // new trading day: redraw once to hide the jump
    else {
      ["vwap", "u1", "l1", "u2", "l2"].forEach((k, n) => this.vwap[n].update(v(E.vwap[i]?.[k])));
      this.delta.update(v(E.delta[i]));
    }
    this.rsi.update(v(E.rsi[i]));
    const rv = E.rvol[i]?.value ?? 0;
    this.rvol.update({ time: b.time, value: rv, color: rv >= 2 ? "#ffd54a" : "rgba(120,140,200,0.6)" });
    this.updateState(E);
  }

  /** Live forming candle: price and volume only (no detections). */
  updateForming(E, f) {
    this.candles.update({ time: f.time, open: f.open, high: f.high, low: f.low, close: f.close });
    this.volume.update({ time: f.time, value: f.volume, color: this.volColor(f, E.volMA[E.volMA.length - 1]) });
  }

  updateState(E, selected = null) {
    const bars = E.bars;
    let lo = Infinity, hi = -Infinity;
    for (let k = Math.max(0, bars.length - 300); k < bars.length; k++) { lo = Math.min(lo, bars[k].low); hi = Math.max(hi, bars[k].high); }
    const open = E.setups.filter((s) => !s.outcome || s.outcome === "win" || s.outcome === "loss");
    const plans = E.setups.filter((s) => s === selected || !s.outcome).slice(-2);
    if (selected && !plans.includes(selected)) plans.push(selected);
    this.state = {
      bars, tfSec: E.tfSec,
      obs: E.obs.visible(), fvgs: E.fvgs.visible(), major: E.levels.major, ref: E.levels.ref,
      round: E.roundLevels(lo, hi), trendlines: E.trendlines,
      setups: E.setups, plans: plans.length ? plans : open.slice(-1), markers: E.markers, profile: E.profile(),
    };
    this.rsiMarkers.setMarkers(E.markers.filter((m) => m.kind === "divergence" && bars[m.index]).map((m) => ({
      time: bars[m.index].time, position: m.dir === 1 ? "belowBar" : "aboveBar", color: m.dir === 1 ? C.up : C.down,
      shape: m.dir === 1 ? "arrowUp" : "arrowDown", text: m.text,
    })));
    this.refresh();
  }

  axisLabels() {
    const s = this.state, out = [];
    if (s && this.layers.sr) out.push(...s.major.map((l) => axisView(this, l.price, l.price.toFixed(2), l.role === "support" ? "#16a34a" : "#dc2626")));
    const u = this.urgent;
    if (u) out.push(axisView(this, u.entry, u.entry.toFixed(2), "#b8860b"), axisView(this, u.sl, u.sl.toFixed(2), "#dc2626"), axisView(this, u.tp, u.tp.toFixed(2), "#16a34a"));
    const sp = this.spot;
    if (sp) out.push(axisView(this, sp.entry, sp.entry.toFixed(2), "#b8860b"), axisView(this, sp.sl, sp.sl.toFixed(2), "#dc2626"), axisView(this, sp.tp, sp.tp.toFixed(2), "#16a34a"));
    return out;
  }

  /** Spot-trade position box: pass a plan to draw, or null to remove it. */
  setSpot(u) {
    const had = !!this.spot;
    this.spot = u;
    // make room on the right for the box and its numbers, like a TradingView position tool
    if (!!u !== had) {
      const ts = this.chart.timeScale();
      ts.applyOptions({ rightOffset: u ? 45 : 15 });
      ts.scrollToRealTime();
    }
    this.refresh();
  }

  /** Urgent-trade lines: pass a plan to draw, or null to go back to normal. */
  setUrgent(u) { this.urgent = u; this.refresh(); }

  refresh() { this.overlay.requestUpdate?.(); }

  scrollTo(index) {
    const r = this.chart.timeScale().getVisibleLogicalRange();
    const w = r ? r.to - r.from : 120;
    this.chart.timeScale().setVisibleLogicalRange({ from: index - w * 0.6, to: index + w * 0.4 });
  }

  showRecent(n = 150) {
    const len = this.state?.bars.length || 0;
    this.chart.timeScale().setVisibleLogicalRange({ from: len - n, to: len + 15 });
  }

  destroy() { this.chart.remove(); }
}

export { zoned };
