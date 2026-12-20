import { fmt } from "../lib/format.js";
import { sma, volatility } from "../lib/calc.js";

export default function KeyStats({ hist }) {
  const last = hist[hist.length - 1];
  const prev = hist[hist.length - 2];
  const yr = hist.slice(-260);
  const hi52 = Math.max(...yr.map((p) => p.h));
  const lo52 = Math.min(...yr.map((p) => p.l));
  const stats = [
    ["Open", fmt(last.o)],
    ["Day range", `${fmt(last.l)} – ${fmt(last.h)}`],
    ["Previous close", fmt(prev.c)],
    ["52-week range", `${fmt(lo52, 0)} – ${fmt(hi52, 0)}`],
    ["50-day average", fmt(sma(hist, 50))],
    ["200-day average", fmt(sma(hist, 200))],
    ["30-day volatility", fmt(volatility(hist)) + "%"],
    ["Volume", last.v.toLocaleString("en-US")],
    ["Contract size", "100 troy oz"],
    ["Tick", "$0.10 = $10"],
    ["Settlement", "Physical delivery"],
    ["Hours (ET)", "Sun–Fri 6pm–5pm"],
  ];
  return (
    <div>
      <h2>Key stats</h2>
      <div className="stats">
        {stats.map(([k, v]) => (
          <div key={k}><span>{k}</span><b>{v}</b></div>
        ))}
      </div>
    </div>
  );
}
