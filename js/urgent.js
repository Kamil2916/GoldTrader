// ============================================================================
// URGENT TRADE: the best A+ trade for the next 3, 5 or 15 minutes.
//
// Uses the rules that tested best on 6 months of real 1m XAUUSD data:
// A+ grade only, target 1:2, stop moved to breakeven once price reaches 1R.
//
// Order of preference:
//  1. "now"    an A+ star confirmed on one of the last 2 closed candles and still
//              open: enter at market, keep its stop, target 1:2 from the live price.
//  2. "limit"  no star yet: the nearest FRESH order block that
//              - is on the HTF-bias side (long under price in a bullish bias, short above in a bearish one),
//              - can still reach A+ (its best possible score >= gradeAPlus),
//              - has room for at least 1:minRR before an opposing major level,
//              - is within reach: distance <= ATR x sqrt(candles in the window).
//              Recommend a limit order at its edge. The app still waits for the
//              confirmation candle (rule 3) before calling it a star.
//  3. "none"   explain which condition failed.
// ============================================================================
import { buildPlan } from "./riskManager.js";

export const TEST_STATS = "Backtest, 6 months of real 1m gold: A+ only, 1:2 target + breakeven = 43% wins, about +4.6R per 10 trades after costs. Past results only.";

/** Highest score an OB tap could still reach (perfect volume, confirmation, sweep and RR bonus). */
function bestPossible(ob, E, cfg) {
  return ob.score * 0.4 + (ob.fvgConfluence ? 10 : 0) + 10 /* sweep */ + (E.hasVolume ? 10 : 0) + 10 /* confirmation */ +
    (E.htfBias === ob.dir ? 10 : 0) + 10 /* RR bonus */;
}

/** Plan with the tested exits: 1:2 target, breakeven at 1R. */
function testedPlan(dir, entry, sl, extra = {}) {
  const risk = Math.abs(entry - sl);
  return { dir, entry, sl, risk, tp: entry + dir * 2 * risk, be: entry + dir * risk, rr: 2, ...extra };
}

export function recommend(E, { windowMin, price, cfg, nowSec = Date.now() / 1000 }) {
  const n = E.bars.length, atr = E.atr[n - 1];
  const out = { windowMin, createdAt: nowSec, expiresAt: nowSec + windowMin * 60, price };
  if (!n || !atr || price == null) return { ...out, kind: "none", reasons: ["Not enough data loaded yet."] };

  // 1) a confirmed A+ star on the last 2 candles, not yet stopped / filled out
  const live = E.setups.slice().reverse().find((s) => s.grade === "A+" && !s.outcome && n - 1 - s.index <= 1);
  if (live) {
    const sl = live.plan.sl;
    if ((price - sl) * live.dir > 0) {
      return {
        ...out, kind: "now", dir: live.dir, setupId: live.id,
        plan: testedPlan(live.dir, price, sl, { tp2: live.plan.tp2.price }),
        reasons: ["A+ star confirmed on the last candle", ...live.reasons],
      };
    }
  }

  // 2) nearest fresh OB that can still become an A+ star within the window
  const reasons = [];
  const bias = E.htfBias;
  if (bias === 0) reasons.push("Higher-timeframe bias (15m + 1H) is neutral, so A+ longs and shorts are both blocked.");
  const bars = Math.max(1, (windowMin * 60) / E.tfSec);
  const reach = atr * Math.sqrt(bars);
  const cands = [];
  let tooFar = 0, notAPlus = 0, blocked = 0;
  for (const ob of E.obs.active()) {
    if (ob.touches > 0 || ob.dir !== bias) continue;
    const edge = ob.dir === 1 ? ob.top : ob.bottom;
    const dist = (price - edge) * ob.dir;                      // must be approaching from the right side
    if (dist < 0) continue;
    if (bestPossible(ob, E, cfg) < cfg.gradeAPlus) { notAPlus++; continue; }
    if (dist > reach) { tooFar++; continue; }
    const plan = buildPlan({ dir: ob.dir, ob, bar: { close: edge }, atr, sweep: null, targets: E.targets(ob.dir, n - 1), cfg: { ...cfg, entryMode: "proximal" } });
    if (!plan.ok) { blocked++; reasons.push(`OB at ${edge.toFixed(2)}: ${plan.reason}.`); continue; }
    cands.push({ ob, dist, plan });
  }
  cands.sort((a, b) => a.dist - b.dist);
  const best = cands[0];
  if (best) {
    const { ob, dist, plan } = best;
    return {
      ...out, kind: "limit", dir: ob.dir, obId: ob.id, distance: dist, reach,
      plan: testedPlan(ob.dir, plan.entry, plan.sl, { tp2: plan.tp2.price, room: plan.rr }),
      reasons: [
        `${ob.dir === 1 ? "Bull" : "Bear"} OB ${ob.score}${ob.fvgConfluence ? " + FVG" : ""}, fresh, with the ${ob.dir === 1 ? "bullish" : "bearish"} HTF bias`,
        `Price is ${dist.toFixed(2)} away; a typical ${windowMin}-minute move is about ${reach.toFixed(2)}`,
        `Room to 1:${plan.rr.toFixed(1)} before ${plan.tp2.label}`,
        "Wait for a confirmation candle in the zone (rejection wick, engulfing or CHoCH) before entering",
      ],
    };
  }
  if (bias !== 0) {
    if (tooFar) reasons.push(`${tooFar} A+-capable order block${tooFar > 1 ? "s are" : " is"} too far for ${windowMin} minutes (typical move ${reach.toFixed(2)}).`);
    if (notAPlus) reasons.push(`${notAPlus} nearby order block${notAPlus > 1 ? "s" : ""} can't reach A+ grade.`);
    if (!tooFar && !notAPlus && !blocked) reasons.push(`No fresh ${bias === 1 ? "bullish" : "bearish"} order block on the right side of price.`);
  }
  return { ...out, kind: "none", reasons };
}

/** One-line text for alerts and the card. */
export function urgentMessage(r, tf) {
  if (r.kind === "none") return `No A+ trade expected in the next ${r.windowMin} min.`;
  const p = r.plan, side = r.dir === 1 ? "LONG" : "SHORT";
  const how = r.kind === "now" ? "at market now" : `limit at ${p.entry.toFixed(2)} (wait for confirmation)`;
  return `XAUUSD ${tf} ${side} ${how} | SL ${p.sl.toFixed(2)} | TP ${p.tp.toFixed(2)} (1:2) | breakeven at ${p.be.toFixed(2)}`;
}
