import { useState } from "react";
import { CONTRACTS } from "../data/contracts.js";
import { markPosition, totals } from "../lib/calc.js";
import { fmt, usd, tone } from "../lib/format.js";

const plus = (n) => (n >= 0 ? "+" : "") + usd(n);

export default function Positions({ positions, setPositions, markOf }) {
  const [form, setForm] = useState({ c: "GCG27", side: "Long", qty: "1", entry: "" });
  const [undo, setUndo] = useState(null);
  const rows = positions.map((p) => markPosition(p, markOf));
  const t = totals(rows);

  const add = (e) => {
    e.preventDefault();
    const qty = parseInt(form.qty, 10);
    const entry = form.entry ? parseFloat(form.entry) : +markOf(form.c).toFixed(1);
    if (!(qty > 0) || !(entry > 0)) return;
    setUndo(null);
    setPositions((ps) => [...ps, { id: Date.now(), c: form.c, side: form.side, qty, entry }]);
    setForm({ ...form, entry: "" });
  };
  const remove = (p) => {
    setUndo({ p, i: positions.findIndex((x) => x.id === p.id) });
    setPositions((ps) => ps.filter((x) => x.id !== p.id));
  };
  const restore = () => {
    setPositions((ps) => { const a = [...ps]; a.splice(undo.i, 0, undo.p); return a; });
    setUndo(null);
  };
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  return (
    <section className="band card"><div className="wrap">
      <h2>Positions</h2>
      <form onSubmit={add}>
        <label>Contract
          <select id="f-c" value={form.c} onChange={set("c")}>
            {CONTRACTS.map((k) => <option key={k.id} value={k.id}>{k.id}</option>)}
          </select>
        </label>
        <label>Side
          <select id="f-side" value={form.side} onChange={set("side")}><option>Long</option><option>Short</option></select>
        </label>
        <label>Contracts
          <input id="f-qty" type="number" min="1" step="1" inputMode="numeric" value={form.qty} onChange={set("qty")} />
        </label>
        <label>Entry price
          <input id="f-entry" type="number" step="0.1" inputMode="decimal" placeholder={fmt(markOf(form.c))} value={form.entry} onChange={set("entry")} />
        </label>
        <button className="add" type="submit">Add position</button>
      </form>
      <div className="scroll">
        <table className="stack">
          <thead>
            <tr><th>Contract</th><th>Side</th><th className="n">Qty</th><th className="n">Entry</th><th className="n">Mark</th><th className="n">P&amp;L</th><th></th></tr>
          </thead>
          <tbody>
            {rows.length ? rows.map((p) => (
              <tr key={p.id}>
                <td data-l="Contract"><b>{p.c}</b></td>
                <td data-l="Side">{p.side}</td>
                <td data-l="Qty" className="n">{p.qty}</td>
                <td data-l="Entry" className="n">{fmt(p.entry)}</td>
                <td data-l="Mark" className="n">{fmt(p.mark)}</td>
                <td data-l="P&L" className={"n " + tone(p.pnl)}><b>{plus(p.pnl)}</b></td>
                <td className="n"><button className="x" onClick={() => remove(p)} aria-label={"Remove " + p.c}>Remove</button></td>
              </tr>
            )) : (
              <tr><td colSpan="7" className="note">No positions yet. Add one above.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {undo && <p>Removed {undo.p.c}. <button className="x" onClick={restore}>Undo</button></p>}
      <div className="tot">
        <div><span className="note">Open P&amp;L</span><b className={tone(t.pnl)}>{plus(t.pnl)}</b></div>
        <div><span className="note">Net exposure</span><b>{usd(t.notional)}</b></div>
        <div><span className="note">Net ounces</span><b>{t.ounces.toLocaleString("en-US")} oz</b></div>
      </div>
      <p className="note">The first three positions are examples; remove them and add your own. Positions are saved in this browser only. Marks use the simulated prices above.</p>
    </div></section>
  );
}
