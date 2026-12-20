// ============================================================================
// TRADE PLAN AND RISK:REWARD
//
// Entry : confirmation candle close (entryMode "close") or the OB's proximal edge.
// Stop  : beyond the OB's distal edge AND beyond any sweep wick, plus slBufferAtr x ATR.
// TP1   : nearest opposing liquidity (swing high/low, equal highs/lows, Asian high/low).
// TP2   : the realistic target: next opposing MAJOR level (HTF S/R, PDH/PDL, PWH/PWL)
//         or, if none, the nearest unfilled opposing FVG.
// TP3   : next higher-timeframe level beyond TP2, else the fixed 1:5 level.
// Also returns fixed 1:3 and 1:5 levels.
// The trade is only valid if RR to TP2 >= minRR. If a major level sits before
// 1:minRR, the setup is rejected with that level as the reason.
// ============================================================================

export function buildPlan({ dir, ob, bar, atr, sweep, targets, cfg }) {
  const entry = cfg.entryMode === "proximal" ? (dir === 1 ? ob.top : ob.bottom) : bar.close;
  const buf = cfg.slBufferAtr * atr;
  const sl = dir === 1
    ? Math.min(ob.bottom, sweep ? sweep.extreme : Infinity) - buf
    : Math.max(ob.top, sweep ? sweep.extreme : -Infinity) + buf;
  const risk = Math.abs(entry - sl);
  if (!(risk > 0)) return { ok: false, reason: "Stop distance is zero" };
  if (dir === 1 ? entry <= sl : entry >= sl) return { ok: false, reason: "Entry is beyond the stop" };

  const rrOf = (p) => ((p - entry) * dir) / risk;
  const ahead = (list) => list.filter((t) => (t.price - entry) * dir > 0).sort((a, b) => (a.price - b.price) * dir);

  const liq = ahead(targets.liquidity);
  const majors = ahead(targets.majors);
  const fvgs = ahead(targets.fvgs);
  const htf = ahead(targets.htf);
  const fixed = (r) => entry + dir * risk * r;

  // Is the path to 1:minRR blocked by a major opposing level?
  const blocker = majors[0];
  if (blocker && rrOf(blocker.price) < cfg.minRR) {
    return { ok: false, entry, sl, risk, reason: `${blocker.label} at ${blocker.price.toFixed(2)} blocks the path (RR 1:${rrOf(blocker.price).toFixed(2)} < 1:${cfg.minRR})` };
  }
  let tp2 = blocker || fvgs.find((f) => rrOf(f.price) >= cfg.minRR) || { label: `1:${cfg.minRR}`, price: fixed(cfg.minRR) };
  const rr = rrOf(tp2.price);
  if (rr < cfg.minRR) return { ok: false, entry, sl, risk, reason: `Best target ${tp2.label} only gives RR 1:${rr.toFixed(1)}` };

  let tp1 = liq.find((t) => rrOf(t.price) >= 0.5 && (t.price - tp2.price) * dir < 0) || { label: "1:2", price: fixed(Math.min(2, rr / 2)) };
  let tp3 = htf.find((t) => (t.price - tp2.price) * dir > 0) || { label: "1:5", price: fixed(Math.max(5, rr + 1)) };

  return {
    ok: true, dir, entry, sl, risk, rr,
    tp1: { ...tp1, rr: rrOf(tp1.price) },
    tp2: { ...tp2, rr },
    tp3: { ...tp3, rr: rrOf(tp3.price) },
    rr3: fixed(3), rr5: fixed(5),
  };
}

/** Lots from balance, risk % and stop distance. 1 lot = contractSize oz. */
export function positionSize({ balance, riskPct, stopDistance, contractSize }) {
  const riskAmount = balance * (riskPct / 100);
  if (!(stopDistance > 0) || !(contractSize > 0)) return { riskAmount, lots: 0, ounces: 0 };
  const ounces = riskAmount / stopDistance;
  return { riskAmount, ounces, lots: ounces / contractSize };
}
