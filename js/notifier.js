// ============================================================================
// Notifications: browser Notification API + in-page toast + short sound, with
// optional Telegram push. De-duplicated by key, with a cooldown per key.
// Browser notifications only fire while this tab is open; Telegram reaches your
// phone even when the tab is in the background (but the tab must still be open
// somewhere, because the analysis runs in the browser).
// ============================================================================
import { fmtTime } from "./time.js";

const LOG_KEY = "xau-analyzer-log-v1";

export class Notifier {
  constructor(cfg, { toastEl, onLog }) {
    this.cfg = cfg;
    this.toastEl = toastEl;
    this.onLog = onLog;
    this.sent = new Map(); // key -> last sent ms
    this.muted = false;    // true while loading history / fast backtest
    try { this.log = JSON.parse(localStorage.getItem(LOG_KEY)) || []; } catch { this.log = []; }
  }

  get permission() { return typeof Notification === "undefined" ? "unsupported" : Notification.permission; }

  async requestPermission() {
    if (typeof Notification === "undefined") return "unsupported";
    try { return await Notification.requestPermission(); } catch { return "denied"; }
    finally { this.beep(true); } // unlocks audio on the same click
  }

  /**
   * kind: "signal" | "approach" | "trendline" | "sr" | "tp" | "sl" | "info"
   * entry: extra fields for the log (dir, grade, rr, outcome)
   */
  notify({ key, title, body, kind = "info", entry = {}, force = false }) {
    if (this.muted && !force) return false;
    const now = Date.now(), last = this.sent.get(key);
    if (key && last && now - last < this.cfg.alertCooldownSec * 1000) return false;
    if (key) this.sent.set(key, now);

    const item = { t: Math.floor(now / 1000), kind, title, body, ...entry };
    this.log.unshift(item);
    this.log = this.log.slice(0, 200);
    try { localStorage.setItem(LOG_KEY, JSON.stringify(this.log)); } catch { /* ignore */ }
    this.onLog?.(this.log);

    this.toast(title, body, kind);
    if (this.cfg.soundOn) this.beep(false, kind);
    if (this.cfg.browserNotify && this.permission === "granted") {
      this.systemNotify(title, { body, tag: key || undefined, icon: "icons/bell-192.png", badge: "icons/badge-96.png", renotify: true });
    }
    if (this.cfg.telegramToken && this.cfg.telegramChatId) this.telegram(`${title}\n${body}`);
    return true;
  }

  /** System notification: through the service worker when there is one (needed on Android). */
  async systemNotify(title, opts) {
    try {
      const reg = await navigator.serviceWorker?.getRegistration?.();
      if (reg) { await reg.showNotification(title, opts); return; }
    } catch { /* fall through */ }
    try { new Notification(title, opts); } catch { /* not supported here */ }
  }

  /** Update a log entry's outcome (TP/SL hit). */
  setOutcome(setupId, outcome) {
    const it = this.log.find((x) => x.setupId === setupId && x.kind === "signal");
    if (it) { it.outcome = outcome; try { localStorage.setItem(LOG_KEY, JSON.stringify(this.log)); } catch { /* ignore */ } this.onLog?.(this.log); }
  }

  toast(title, body, kind) {
    if (!this.toastEl) return;
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    const h = document.createElement("b"); h.textContent = title;
    const p = document.createElement("div"); p.textContent = body;
    el.append(h, p);
    el.onclick = () => el.remove();
    this.toastEl.prepend(el);
    setTimeout(() => el.remove(), 12000);
    while (this.toastEl.children.length > 4) this.toastEl.lastChild.remove();
  }

  beep(silent = false, kind = "info") {
    try {
      this.ac = this.ac || new (window.AudioContext || window.webkitAudioContext)();
      if (silent) { this.ac.resume(); return; }
      const notes = kind === "signal" ? [880, 1175] : kind === "sl" ? [330, 247] : [660];
      notes.forEach((f, n) => {
        const o = this.ac.createOscillator(), g = this.ac.createGain();
        o.frequency.value = f; o.type = "sine";
        const t = this.ac.currentTime + n * 0.16;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.2, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
        o.connect(g).connect(this.ac.destination); o.start(t); o.stop(t + 0.16);
      });
    } catch { /* audio not available */ }
  }

  async telegram(text) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(this.cfg.telegramToken)}/sendMessage`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: this.cfg.telegramChatId, text, disable_web_page_preview: true }),
      });
      if (!res.ok) this.toast("Telegram failed", `HTTP ${res.status}: check the bot token and chat ID`, "sl");
    } catch (e) {
      this.toast("Telegram failed", e.message, "sl");
    }
  }

  clear() { this.log = []; try { localStorage.removeItem(LOG_KEY); } catch { /* ignore */ } this.onLog?.(this.log); }
}

/** The signal message format from the spec. */
export function signalMessage(s, tf) {
  const p = s.plan;
  return `XAUUSD ${tf} ${s.dir === 1 ? "LONG" : "SHORT"} (${s.grade}) | Entry ${p.entry.toFixed(2)} | SL ${p.sl.toFixed(2)} | TP1 ${p.tp1.price.toFixed(2)} | TP2 ${p.tp2.price.toFixed(2)} | TP3 ${p.tp3.price.toFixed(2)} | RR 1:${p.rr.toFixed(1)} | Reason: ${s.reasons.join(", ")}`;
}

export const logTime = (t, tz) => fmtTime(t, tz, true);
