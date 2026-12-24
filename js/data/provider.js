// ============================================================================
// Pluggable data-provider layer.
//
// Every adapter implements:
//   getHistory(tf, limit) -> Promise<Bar[]>     oldest first; the last bar may be forming
//   subscribe(tf, onCandle) -> unsubscribe()     onCandle(bar) for every update of the
//                                                forming bar and once more with complete=true
// Bar = { time (UNIX sec, bar open), open, high, low, close, volume, buyVolume?, complete }
//
// Adapters also expose: id, label, volumeLabel ("tick volume", "PAXG volume" or "no volume"),
// hasVolume, volumeSeed? (earlier volume for RVOL), volumeError?, onStatus(cb) for "connected" | "delayed" | "error" | "loading", and spread.
// ============================================================================
import { OandaProvider } from "./oanda.js";
import { TwelveDataProvider } from "./twelvedata.js";
import { BinanceProvider } from "./binance.js";
import { BinanceVolume } from "./binanceVolume.js";
import { DemoProvider } from "./demo.js";

export function createProvider(cfg) {
  switch (cfg.provider) {
    case "oanda":
      if (!cfg.oandaToken) throw new Error("Paste your OANDA token in Settings → Data, or pick another provider.");
      return new OandaProvider(cfg.oandaToken, cfg.oandaEnv);
    case "twelvedata":
      if (!cfg.twelveKey) throw new Error("Paste your Twelve Data API key in Settings → Data, or pick another provider.");
      return new TwelveDataProvider(cfg.twelveKey, cfg.twelvePollSec, cfg.twelveVolume === "binance" ? new BinanceVolume() : null);
    case "demo":
      return new DemoProvider();
    default:
      return new BinanceProvider();
  }
}
