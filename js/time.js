// Time zone, session and trading-day helpers. All bar times are UNIX seconds (UTC).

const fmtCache = new Map();
function formatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", weekday: "short",
    });
    fmtCache.set(tz, f);
  }
  return f;
}
const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Wall-clock parts of a UTC timestamp in a time zone. */
export function zoned(tsSec, tz) {
  const p = {};
  for (const { type, value } of formatter(tz).formatToParts(new Date(tsSec * 1000))) p[type] = value;
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, wd: WD[p.weekday] };
}

// Intl formatting is slow, so results are cached per hour. The zones used for
// sessions and trading days (Tokyo, London, New York) have whole-hour offsets,
// so the hour bucket is exact for them.
const hourCache = new Map();
function zonedHour(ts, tz) {
  const key = tz + Math.floor(ts / 3600);
  let z = hourCache.get(key);
  if (!z) {
    z = zoned(Math.floor(ts / 3600) * 3600, tz);
    if (hourCache.size > 50000) hourCache.clear();
    hourCache.set(key, z);
  }
  return z;
}

/** Minutes since local midnight in tz (tz must have a whole-hour offset). */
export const minuteOfDay = (ts, tz) => { const z = zonedHour(ts, tz); return z.h * 60 + Math.floor((ts % 3600) / 60); };

// Trading sessions, in each market's own local time (handles daylight saving).
// Gold's trading day rolls at 17:00 New York.
export const SESSIONS = [
  { id: "asia", name: "Asian", tz: "Asia/Tokyo", start: 9 * 60, end: 18 * 60, color: "rgba(120, 120, 255, 0.06)" },
  { id: "london", name: "London", tz: "Europe/London", start: 8 * 60, end: 17 * 60, color: "rgba(80, 200, 255, 0.06)", openLabel: "London open" },
  { id: "ny", name: "New York", tz: "America/New_York", start: 8 * 60, end: 17 * 60, color: "rgba(255, 200, 80, 0.06)", openLabel: "NY open" },
];

/** Which sessions a timestamp falls in (can overlap). */
export function sessionsAt(ts) {
  return SESSIONS.filter((s) => { const m = minuteOfDay(ts, s.tz); return m >= s.start && m < s.end; }).map((s) => s.id);
}

/** True when ts is exactly the first bar of a session open (bar duration tfSec). */
export function isSessionOpen(ts, tfSec, s) {
  const m = minuteOfDay(ts, s.tz);
  return m <= s.start && m + tfSec / 60 > s.start;
}

/** Trading-day key: the day that starts at 17:00 New York. */
export function tradingDay(ts) {
  const z = zonedHour(ts + 7 * 3600, "America/New_York");
  return z.y * 10000 + z.mo * 100 + z.d;
}

/** Trading-week key (weeks start Sunday 17:00 New York). */
export function tradingWeek(ts) {
  const z = zonedHour(ts + 7 * 3600, "America/New_York");
  const day = Date.UTC(z.y, z.mo - 1, z.d) / 86400000;  // days since epoch
  const monday = day - ((z.wd + 6) % 7);
  return monday;
}

/** Spot gold closes Friday 17:00 NY to Sunday 18:00 NY, plus a daily 17:00-18:00 break. */
export function spotMarketClosed(tsSec = Date.now() / 1000) {
  const z = zoned(tsSec, "America/New_York");
  const m = z.h * 60 + z.mi;
  if (z.wd === 6) return true;
  if (z.wd === 5 && m >= 17 * 60) return true;
  if (z.wd === 0 && m < 18 * 60) return true;
  if (m >= 17 * 60 && m < 18 * 60) return true;
  return false;
}

export function fmtTime(tsSec, tz, withDate = false) {
  const opts = { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  if (withDate) Object.assign(opts, { month: "short", day: "numeric" });
  return new Date(tsSec * 1000).toLocaleString("en-GB", opts);
}

export const TF_SEC = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600 };
