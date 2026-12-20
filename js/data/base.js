// Shared base class and helpers for data adapters.

export class BaseProvider {
  constructor() {
    this.statusListeners = new Set();
    this.status = { state: "loading", message: "" };
    this.spread = null;
  }
  onStatus(cb) { this.statusListeners.add(cb); cb(this.status); return () => this.statusListeners.delete(cb); }
  setStatus(state, message = "") {
    this.status = { state, message };
    for (const cb of this.statusListeners) cb(this.status);
  }
  destroy() {}
}

/** Fetch JSON with a timeout and a readable error. */
export async function fetchJSON(url, opts = {}, timeoutMs = 15000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...opts, signal: ctl.signal });
    const text = await res.text();
    let body; try { body = JSON.parse(text); } catch { body = { message: text.slice(0, 200) }; }
    if (!res.ok) {
      const err = new Error(body.errorMessage || body.message || body.msg || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return body;
  } catch (e) {
    if (e.name === "AbortError") throw new Error("Request timed out");
    if (e instanceof TypeError) throw new Error("Network error (offline, blocked or CORS): " + e.message);
    throw e;
  } finally {
    clearTimeout(t);
  }
}

/** Aggregate lower-timeframe bars into tfSec buckets (used by the demo feed). */
export function aggregate(bars, tfSec) {
  const out = [];
  for (const b of bars) {
    const t = Math.floor(b.time / tfSec) * tfSec;
    const last = out[out.length - 1];
    if (last && last.time === t) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
      last.volume += b.volume;
      if (b.buyVolume != null) last.buyVolume = (last.buyVolume || 0) + b.buyVolume;
      last.complete = b.complete;
    } else {
      out.push({ ...b, time: t });
    }
  }
  return out;
}
