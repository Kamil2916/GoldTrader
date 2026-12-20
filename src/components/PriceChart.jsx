import { useEffect, useRef, useState } from "react";
import { fmt } from "../lib/format.js";

const INK = "#1d1704";
const LABEL = "#3b300c";

export default function PriceChart({ data, range }) {
  const ref = useRef(null);
  const [w, setW] = useState(800);
  const [hov, setHov] = useState(null);

  useEffect(() => {
    const ro = new ResizeObserver((e) => setW(e[0].contentRect.width));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);

  const pts = data.slice(-range);
  const H = Math.max(220, Math.min(380, w * 0.42));
  const padL = 8, padR = 64, padT = 16, padB = 28;
  const lo = Math.min(...pts.map((p) => p.l));
  const hi = Math.max(...pts.map((p) => p.h));
  const x = (i) => padL + (i / (pts.length - 1)) * (w - padL - padR);
  const y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
  const line = pts.map((p, i) => (i ? "L" : "M") + x(i).toFixed(1) + "," + y(p.c).toFixed(1)).join("");
  const area = `${line}L${x(pts.length - 1)},${H - padB}L${x(0)},${H - padB}Z`;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => lo + (hi - lo) * f);
  const step = Math.ceil(pts.length / 5);
  const hp = hov != null ? pts[hov] : null;

  const move = (e) => {
    const b = ref.current.getBoundingClientRect();
    const i = Math.round(((e.clientX - b.left - padL) / (w - padL - padR)) * (pts.length - 1));
    setHov(Math.max(0, Math.min(pts.length - 1, i)));
  };

  return (
    <div ref={ref} className="chartbox">
      <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`} onPointerMove={move} onPointerLeave={() => setHov(null)} role="img" aria-label="Gold futures closing price chart">
        <defs>
          <linearGradient id="fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={INK} stopOpacity=".28" />
            <stop offset="1" stopColor={INK} stopOpacity="0" />
          </linearGradient>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={w - padR} y1={y(t)} y2={y(t)} stroke={INK} strokeOpacity=".12" />
            <text x={w - padR + 8} y={y(t) + 4} fontSize="12" fill={LABEL}>{fmt(t, 0)}</text>
          </g>
        ))}
        {pts.map((p, i) =>
          i % step === 0 ? (
            <text key={i} x={x(i)} y={H - 8} fontSize="12" fill={LABEL} textAnchor={i === 0 ? "start" : "middle"}>
              {p.t.toLocaleDateString("en-US", { month: "short", day: "numeric" })}
            </text>
          ) : null
        )}
        <path d={area} fill="url(#fill)" />
        <path d={line} fill="none" stroke={INK} strokeWidth="2.2" strokeLinejoin="round" />
        <circle cx={x(pts.length - 1)} cy={y(pts[pts.length - 1].c)} r="5" fill={INK} />
        {hp && (
          <g>
            <line x1={x(hov)} x2={x(hov)} y1={padT} y2={H - padB} stroke={INK} strokeDasharray="3 3" />
            <circle cx={x(hov)} cy={y(hp.c)} r="5" fill="#fff" stroke={INK} strokeWidth="2" />
          </g>
        )}
      </svg>
      {hp && (
        <div className="tip" style={{ left: Math.min(Math.max(x(hov) - 90, 0), w - 200) }}>
          {hp.t.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })} · O {fmt(hp.o)} H {fmt(hp.h)} L {fmt(hp.l)} <b>C {fmt(hp.c)}</b>
        </div>
      )}
    </div>
  );
}
