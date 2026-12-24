// ============================================================================
// CONFIG: every threshold, multiplier, width, colour and cut-off lives here.
// The settings panel is generated from SCHEMA below, so anything you add to
// SCHEMA becomes editable in the app. Values are saved in localStorage.
// ============================================================================

export const DEFAULTS = {
  // ---- Data ----------------------------------------------------------------
  provider: "twelvedata",       // "oanda" | "twelvedata" | "binance" | "demo"
  oandaToken: "",
  oandaEnv: "practice",         // "practice" | "live"
  twelveKey: "7e6f2e76635e478cbd8fd917fb1b8c26",   // owner's free key (public on purpose); a key saved in Settings overrides it
  twelvePollSec: 90,            // poll in London/NY hours; free tier is 8 req/min, 800 req/day
  twelveVolume: "off",          // "binance" = mix Binance gold volume into Twelve Data candles | "off"; button on the chart
  historyBars: 1000,            // candles loaded on start (min 1000)
  htfBars: 400,                 // candles loaded for 15m and 1H context
  timezone: "Asia/Kolkata",

  // ---- Structure -----------------------------------------------------------
  pivotLeft1m: 3, pivotRight1m: 3,     // swing pivot length on 1m
  pivotLeft5m: 2, pivotRight5m: 2,     // swing pivot length on 5m
  pivotLeftHtf: 3, pivotRightHtf: 3,   // swing pivot length on 15m / 1H
  atrLen: 14,

  // ---- Order blocks --------------------------------------------------------
  obDisplacementAtr: 1.5,       // impulse body >= x * ATR counts as displacement
  obStrongBodyAtr: 0.8,         // "strong candle" body for the 2+ consecutive rule
  obBodyOnly: false,            // zone = body instead of full high-low range
  obWidthBars: 15,              // drawn box width (short, narrow)
  obInvalidRemoveBars: 20,      // invalid OBs fade, then vanish after N bars
  obMaxPerSide: 3,              // visible bull / bear OBs
  obLookback: 30,               // max bars back from the impulse to find the OB candle
  obBullFill: "rgba(0, 200, 150, 0.25)", obBullBorder: "rgb(0, 200, 150)",
  obBearFill: "rgba(240, 60, 80, 0.25)", obBearBorder: "rgb(240, 60, 80)",

  // ---- Fair value gaps -----------------------------------------------------
  fvgMinAtr: 0.2,               // ignore gaps smaller than x * ATR
  fvgWidthBars: 40,             // drawn width if not filled sooner
  fvgRemoveAfterFillBars: 5,    // filled FVGs fade, then vanish
  fvgMaxVisible: 6,             // most recent gaps drawn per side (all are still tracked)
  fvgConfluenceAtr: 0.1,        // FVG within x * ATR of an OB = confluence
  fvgBullFill: "rgba(60, 130, 255, 0.15)", fvgBullBorder: "rgb(60, 130, 255)",
  fvgBearFill: "rgba(255, 160, 40, 0.15)", fvgBearBorder: "rgb(255, 160, 40)",

  // ---- Support / resistance ------------------------------------------------
  srClusterAtr: 0.25,           // swing points within x * ATR form one level
  srMinTouches: 3,              // "major" = 3+ touches...
  srRejectionVolMult: 1.5,      // ...or a rejection wick with volume >= x * avg
  srMaxPerSide: 4,
  roundStep: 10,                // round-number lines every $10
  showRoundNumbers: true,

  // ---- Trendlines ----------------------------------------------------------
  tlTouchAtr: 0.15,             // touch tolerance
  tlMinTouches: 3,
  tlMinSpanBars: 30,
  tlMax: 2,
  tlSwingsScanned: 20,          // last N swing points tried as anchors

  // ---- Volume / indicators -------------------------------------------------
  volMaLen: 20,
  volSpikeMult: 2,              // spike = volume > x * average
  absorptionBodyPct: 0.3,       // high volume + body < 30% of range = absorption
  weakBreakoutVolMult: 0.8,     // breakout volume < x * average = "weak / possible fake-out"
  rsiLen: 14,
  rsiDivLookback: 40,           // bars between swing points compared for divergence
  vpBins: 40,                   // volume profile rows
  vpValueArea: 0.7,
  vpWidthPct: 0.18,             // profile width as share of chart width

  // ---- Signals -------------------------------------------------------------
  confirmWindow: 3,             // bars after the OB tap in which a confirmation may close
  rejectionWickPct: 0.5,        // rejection wick >= 50% of candle range
  sweepLookback: 10,            // bars before entry searched for a liquidity sweep
  equalLevelAtr: 0.1,           // equal highs/lows tolerance
  chochWindow: 10,              // CHoCH must be this recent for the counter-HTF exception
  htfLevelProximityAtr: 0.5,    // "at a major HTF level" tolerance
  gradeAPlus: 80,
  gradeA: 65,
  requireVolumeConfirm: true,   // if the feed has no volume this rule is skipped and grade is capped at A

  // ---- Risk / trade plan ---------------------------------------------------
  entryMode: "close",           // "close" (confirmation close) | "proximal" (OB edge)
  slBufferAtr: 0.15,            // 0.1-0.2 x ATR beyond the distal line
  minRR: 3,
  setupExpiryBars: 120,
  proximalFillBars: 10,         // proximal-entry limit order expires after N bars
  accountBalance: 10000,
  riskPct: 1,
  contractSize: 100,            // oz per standard lot

  // ---- Alerts --------------------------------------------------------------
  approachAtr: 0.3,             // "approaching OB" distance
  alertCooldownSec: 300,
  soundOn: true,
  browserNotify: true,
  telegramToken: "",
  telegramChatId: "",
};

// Schema drives the settings form: [key, label, type, extra]
export const SCHEMA = [
  ["Data", [
    ["provider", "Data provider", "select", ["oanda", "binance", "twelvedata", "demo"]],
    ["oandaToken", "OANDA token", "secret"],
    ["oandaEnv", "OANDA account", "select", ["practice", "live"]],
    ["twelveKey", "Twelve Data API key", "secret"],
    ["twelvePollSec", "Twelve Data poll in London/NY (sec, min 60)", "number"],
    ["twelveVolume", "Volume for Twelve Data", "select", ["binance", "off"]],
    ["historyBars", "History candles", "number"],
    ["htfBars", "HTF candles (15m, 1H)", "number"],
  ]],
  ["Structure", [
    ["pivotLeft1m", "Pivot left (1m)", "number"], ["pivotRight1m", "Pivot right (1m)", "number"],
    ["pivotLeft5m", "Pivot left (5m)", "number"], ["pivotRight5m", "Pivot right (5m)", "number"],
    ["pivotLeftHtf", "Pivot left (HTF)", "number"], ["pivotRightHtf", "Pivot right (HTF)", "number"],
    ["atrLen", "ATR length", "number"],
  ]],
  ["Order blocks", [
    ["obDisplacementAtr", "Displacement body × ATR", "number"],
    ["obStrongBodyAtr", "Strong candle body × ATR", "number"],
    ["obBodyOnly", "Zone = body only", "bool"],
    ["obWidthBars", "Box width (bars)", "number"],
    ["obInvalidRemoveBars", "Remove invalid after (bars)", "number"],
    ["obMaxPerSide", "Max visible per side", "number"],
    ["obLookback", "OB search lookback (bars)", "number"],
    ["obBullFill", "Bull fill", "text"], ["obBullBorder", "Bull border", "text"],
    ["obBearFill", "Bear fill", "text"], ["obBearBorder", "Bear border", "text"],
  ]],
  ["Fair value gaps", [
    ["fvgMinAtr", "Min gap × ATR", "number"],
    ["fvgWidthBars", "Box width (bars)", "number"],
    ["fvgRemoveAfterFillBars", "Remove after fill (bars)", "number"],
    ["fvgMaxVisible", "Max visible per side", "number"],
    ["fvgConfluenceAtr", "OB confluence distance × ATR", "number"],
    ["fvgBullFill", "Bull fill", "text"], ["fvgBullBorder", "Bull border", "text"],
    ["fvgBearFill", "Bear fill", "text"], ["fvgBearBorder", "Bear border", "text"],
  ]],
  ["Support / resistance", [
    ["srClusterAtr", "Cluster tolerance × ATR", "number"],
    ["srMinTouches", "Min touches for major", "number"],
    ["srRejectionVolMult", "Rejection volume × avg", "number"],
    ["srMaxPerSide", "Levels per side", "number"],
    ["roundStep", "Round number step ($)", "number"],
    ["showRoundNumbers", "Show round numbers", "bool"],
  ]],
  ["Trendlines", [
    ["tlTouchAtr", "Touch tolerance × ATR", "number"],
    ["tlMinTouches", "Min touches", "number"],
    ["tlMinSpanBars", "Min span (bars)", "number"],
    ["tlMax", "Max visible", "number"],
    ["tlSwingsScanned", "Swings scanned", "number"],
  ]],
  ["Volume and indicators", [
    ["volMaLen", "Volume MA length", "number"],
    ["volSpikeMult", "Spike × average", "number"],
    ["absorptionBodyPct", "Absorption max body (share of range)", "number"],
    ["weakBreakoutVolMult", "Weak breakout volume × avg", "number"],
    ["rsiLen", "RSI length", "number"],
    ["rsiDivLookback", "Divergence lookback (bars)", "number"],
    ["vpBins", "Volume profile rows", "number"],
    ["vpValueArea", "Value area share", "number"],
  ]],
  ["Signals", [
    ["confirmWindow", "Confirmation window (bars)", "number"],
    ["rejectionWickPct", "Rejection wick share of range", "number"],
    ["sweepLookback", "Sweep lookback (bars)", "number"],
    ["equalLevelAtr", "Equal highs/lows × ATR", "number"],
    ["chochWindow", "CHoCH recency (bars)", "number"],
    ["htfLevelProximityAtr", "At HTF level × ATR", "number"],
    ["gradeAPlus", "A+ score cut-off", "number"],
    ["gradeA", "A score cut-off", "number"],
    ["requireVolumeConfirm", "Require volume confirmation", "bool"],
  ]],
  ["Risk", [
    ["entryMode", "Entry", "select", ["close", "proximal"]],
    ["slBufferAtr", "SL buffer × ATR", "number"],
    ["minRR", "Minimum RR", "number"],
    ["setupExpiryBars", "Setup expiry (bars)", "number"],
    ["proximalFillBars", "Proximal fill window (bars)", "number"],
  ]],
  ["Alerts", [
    ["approachAtr", "Approach distance × ATR", "number"],
    ["alertCooldownSec", "Cooldown (sec)", "number"],
    ["soundOn", "Sound", "bool"],
    ["browserNotify", "Browser notifications", "bool"],
    ["telegramToken", "Telegram bot token", "secret"],
    ["telegramChatId", "Telegram chat ID", "text"],
  ]],
];

const KEY = "xau-analyzer-config-v1";
const VOL_OFF_KEY = "xau-volume-off-v1";   // set once the "Binance volume starts off" change was applied

export function loadConfig() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* storage blocked */ }
  // Saving settings stores every value, so an old "binance" would hide the new default: drop it once.
  try {
    if (!localStorage.getItem(VOL_OFF_KEY)) {
      localStorage.setItem(VOL_OFF_KEY, "1");
      if (saved.twelveVolume) { delete saved.twelveVolume; localStorage.setItem(KEY, JSON.stringify(saved)); }
    }
  } catch { /* storage blocked */ }
  if (!saved.twelveKey) delete saved.twelveKey;      // an empty key falls back to the built-in one
  return { ...DEFAULTS, ...saved };
}

export function saveConfig(cfg) {
  try { localStorage.setItem(KEY, JSON.stringify(cfg)); return true; } catch { return false; }
}

/** Pivot length for the chart timeframe. */
export function pivotsFor(cfg, tf) {
  if (tf === "1m") return [cfg.pivotLeft1m, cfg.pivotRight1m];
  if (tf === "5m") return [cfg.pivotLeft5m, cfg.pivotRight5m];
  return [cfg.pivotLeftHtf, cfg.pivotRightHtf];
}
