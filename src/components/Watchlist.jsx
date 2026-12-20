import { CONTRACTS } from "../data/contracts.js";
import { fmt, signed, tone } from "../lib/format.js";

export default function Watchlist({ markOf, chg }) {
  return (
    <div>
      <h2>Watchlist</h2>
      <table className="stack">
        <thead>
          <tr><th>Contract</th><th className="n">Last</th><th className="n">Change</th><th className="n">Spread to front</th></tr>
        </thead>
        <tbody>
          {CONTRACTS.map((k) => (
            <tr key={k.id}>
              <td data-l="Contract"><b>{k.id}</b><br /><span className="note">{k.name}</span></td>
              <td data-l="Last" className="n">{fmt(markOf(k.id))}</td>
              <td data-l="Change" className={"n " + tone(chg)}>{signed(chg)}</td>
              <td data-l="Spread to front" className="n">{k.basis ? "+" + fmt(k.basis) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
