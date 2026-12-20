import { useEffect, useMemo, useState } from "react";
import PriceChart from "./components/PriceChart.jsx";
import KeyStats from "./components/KeyStats.jsx";
import Watchlist from "./components/Watchlist.jsx";
import Positions from "./components/Positions.jsx";
import { byId, FRONT } from "./data/contracts.js";
import { buildHistory, tick } from "./data/market.js";
import { fmt, signed, tone } from "./lib/format.js";

const RANGES = [["1M", 21], ["3M", 63], ["6M", 126], ["1Y", 260]];
const STORE = "goldtrader-v1";
const SAMPLE_POSITIONS = [
  { id: 1, c: "GCG27", side: "Long", qty: 2, entry: 3712.4 },
  { id: 2, c: "MGCG27", side: "Short", qty: 5, entry: 3826.0 },
  { id: 3, c: "GCJ27", side: "Long", qty: 1, entry: 3768.8 },
];

function loadSaved() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; }
}

export default function App() {
  const saved = useMemo(loadSaved, []);
  const [hist, setHist] = useState(() => buildHistory());
  const [range, setRange] = useState(saved.range || 126);
  const [live, setLive] = useState(false);
  const [positions, setPositions] = useState(saved.positions || SAMPLE_POSITIONS);

  useEffect(() => {
    try { localStorage.setItem(STORE, JSON.stringify({ positions, range })); } catch { /* storage unavailable */ }
  }, [positions, range]);

  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setHist((h) => tick(h)), 1500);
    return () => clearInterval(t);
  }, [live]);

  const last = hist[hist.length - 1];
  const prev = hist[hist.length - 2];
  const px = last.c;
  const chg = px - prev.c;
  const pct = (chg / prev.c) * 100;
  const markOf = (id) => px + byId[id].basis;

  return (
    <>
      <header className="band top"><div className="wrap row">
        <div>
          <div className="sym">COMEX gold · {FRONT.id} · Feb '27 front month · USD per troy oz</div>
          <div className="big">{fmt(px)}</div>
          <div className={"chg " + tone(chg)}>{signed(chg)} ({signed(pct, 2)}%) today</div>
        </div>
        <div className="pill">
          {RANGES.map(([l, n]) => (
            <button key={l} aria-pressed={range === n} onClick={() => setRange(n)}>{l}</button>
          ))}
          <button aria-pressed={live} onClick={() => setLive(!live)}>{live ? "Ticking" : "Simulate ticks"}</button>
        </div>
      </div></header>

      <section className="band chart"><div className="wrap">
        <PriceChart data={hist} range={range} />
        <p className="note">Sample data: a simulated price path scaled to about where gold traded in mid-December 2026. Not a live feed and not trading advice.</p>
      </div></section>

      <section className="band"><div className="wrap grid">
        <KeyStats hist={hist} />
        <Watchlist markOf={markOf} chg={chg} />
      </div></section>

      <Positions positions={positions} setPositions={setPositions} markOf={markOf} />
    </>
  );
}
