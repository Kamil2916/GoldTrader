# GoldTrader: XAUUSD intraday smart-money analyzer

A single-page web app that analyses gold (XAUUSD) on 1-minute and 5-minute candles. It draws order blocks, fair value gaps, major support/resistance and trendlines, uses volume with price, marks high-probability entry candles with a ★, and alerts only when a setup offers a risk:reward of 1:3 or better.

> **This is an analysis tool, not financial advice.** Signals can and do fail. Always use a stop-loss.

Built with plain HTML, CSS and JavaScript ES modules (no build step) and TradingView's open-source [Lightweight Charts](https://github.com/tradingview/lightweight-charts) v5.3.0, loaded from jsDelivr.

---

## 1. Run it

ES modules don't load from `file://`, so serve the folder with any static server:

```bash
cd goldtrader
python3 -m http.server 8080        # or: npx serve -l 8080 .
# open http://localhost:8080
```

Add `#demo` to the address (`http://localhost:8080/#demo`) to try it with the simulated feed. `#demo5m` opens the simulated feed on 5m.

Tests (detectors, risk manager, no-repaint check):

```bash
npm install
npm test
```

## 1b. Use it live on a phone

The page is static, so any HTTPS host works. With GitHub Pages: make the repository public (Settings → General → Change visibility), then Settings → Pages → Source "Deploy from a branch", branch `main`, folder `/ (root)`. After a minute it is at `https://<user>.github.io/<repo>/`. Open that on the phone, tap **Enable alerts**, and add it to the home screen from the browser menu.

Which feed:
- **OANDA (recommended for real XAUUSD).** Open a free fxTrade Practice account, create an API token (Manage API Access), then Settings → Data → OANDA, account "practice", paste the token. Its tick volume is closest to the data the spot rules were tested on.
- **Binance PAXGUSDT (default, no key).** Works at once, 24/7. PAXG tracks gold closely but trades a few dollars apart and its volume is crypto volume, so volume rules behave a little differently.
- **Twelve Data (default).** The owner's free key is built in (a key saved in Settings overrides it). Free tier: 8 requests a minute, 800 a day, shared by every device using that key. The app polls only the chart's timeframe and builds 15m/1H from it, lands each poll just after a candle closes (about every 90 s in London/NY, 4 min in Asia, 10 min otherwise, paused at weekends), stretches the pace so the day stays under about 760 requests, waits a minute on a per-minute limit and stops until 00:00 UTC on the daily limit. XAU/USD from Twelve Data has no volume, so the app can mix in Binance volume (section 2, off at first); without it A+/A setups can't fire.

The app reconnects by itself: when you come back to the tab it reloads the candles it missed, and if no price arrives for 2 minutes while the market is open it reconnects.

## 2. Data providers and keys

Open **Settings → Data**, pick the provider and paste your key. Keys are stored only in your browser (localStorage) and are never in the code.

| Provider | Key | Volume | Notes |
| --- | --- | --- | --- |
| **OANDA v20** (preferred) | Practice account token | Tick volume | XAU_USD M1/M5/M15/H1, mid prices, spread from bid/ask. Polls every 2 s. |
| **Binance PAXGUSDT** (default) | None | Real PAXG traded volume, with taker-buy volume | Websocket `kline_1m` / `kline_5m`. PAXG is a gold-backed token (1 PAXG = 1 oz), a close proxy for spot. Trades 24/7. |
| **Twelve Data** (fallback) | API key | Mixed in from Binance | Free tier: 8 requests/min, 800/day. Polls every 75 s by default, always shown as "Delayed". |
| **Simulated** | None | Simulated | For trying the app, testing and replay. Labelled SIMULATED. |

**Binance volume for Twelve Data** (`js/data/binanceVolume.js`, no key). Prices stay Twelve Data spot gold; each candle gets the Binance volume and taker-buy volume of the same minute. The source is the XAUUSDT futures contract, or PAXGUSDT if the futures API can't be reached; one source is kept until the next reload. If neither answers, the app runs on prices only and says so. A candle with no Binance data is marked as missing and can't confirm a setup. The previous 10 trading days of volume are loaded too, so relative volume compares with the same time of day. It starts **off**; the **Binance volume** button above the chart turns it on and off without new Twelve Data requests, re-analyses the loaded candles and shows how many stars changed (also in Settings → Data → **Volume for Twelve Data**). The rules in section 5b were tested on Dukascopy tick volume, **not** on this mix.

**OANDA practice token:** create a free demo account at oanda.com → log in to the demo hub → *Manage API Access* (under My Account / Tools) → *Generate* a personal access token → paste it into **OANDA token**, with **OANDA account = practice**.

**Twelve Data key:** sign up at twelvedata.com → Dashboard → *API Keys* → copy the key into **Twelve Data API key**.

**Telegram alerts (optional):** message `@BotFather` → `/newbot` → copy the bot token. Send any message to your new bot, then open `https://api.telegram.org/bot<TOKEN>/getUpdates` and copy `chat.id`. Paste both into **Settings → Alerts**.

## 3. What's on screen

- **Top bar:** symbol, timeframe (1m, 5m primary; 15m, 1H), live price, feed status (connected / delayed / error / market closed), spread, HTF bias, time zone (default IST), alerts, replay, settings.
- **Price pane:** candles, session VWAP with ±1σ/±2σ bands, Asian / London / New York session shading with London-open and NY-open markers, order blocks, FVGs, S/R, reference levels, round numbers, trendlines, stars, trade plans, session volume profile (POC, VAH, VAL) on the right edge, absorption (◆) and weak-breakout (⚠) flags.
- **Volume pane:** green/red bars, brighter when volume > 2× the 20-bar average, plus the 20-bar average.
- **Indicator pane:** cumulative delta, RSI(14) with divergence arrows, or relative volume.
- **Sidebar:** active setups, key levels with distance from price, position size calculator, star history, rejected setups (with the reason), notification log, backtest stats and a rule funnel.
- **TradingView Reference tab:** the official TradingView chart for OANDA:XAUUSD, for cross-checking price.

Every threshold lives in one `CONFIG` object (`js/config.js`) and is editable in **Settings**.

## 4. Detection rules and tuning

All detections run once per **closed** candle (`js/engine.js`). The forming candle only updates price and volume, so a confirmed star never repaints. 15m and 1H context is sliced to bars that had closed by then, so replay has no look-ahead. `test/engine.test.js` checks this.

**Swings, BOS, CHoCH** (`js/structure.js`). Pivot highs/lows confirmed *right* bars later (1m 3/3, 5m 2/2, HTF 3/3). A close above the last swing high is a BOS when the trend was up and a CHoCH when it was down (mirrored for lows). HTF bias: higher highs + higher lows on 15m and 1H = long only, lower highs + lower lows = short only, disagreement = neutral.

**Order blocks** (`js/detectors/orderBlocks.js`). The last opposite-colour candle before an impulse that breaks structure or displaces (body ≥ 1.5× ATR, or 2+ strong candles ≥ 0.8× ATR). Zone = high–low (or body only). Score 0–100: displacement 25, BOS/CHoCH 20, left an FVG 15, impulse volume 15, HTF alignment 15, fresh 10. States: fresh → mitigated (traded into) → invalid (closed beyond). Drawn as a narrow 15-bar box; at most 3 per side.

**Fair value gaps** (`js/detectors/fvg.js`). 3-candle imbalance, at least 0.2× ATR. The box shrinks as it fills and fades when filled. The dotted midline is the 50% level (consequent encroachment). "FVG + OB" marks confluence with an order block.

**Support/resistance** (`js/detectors/levels.js`). 15m and 1H swing points are clustered within 0.25× ATR. A level is major with 3+ touches or a high-volume rejection wick. Strength = touches, volume, recency and timeframe. The strongest 4 on each side are drawn, with line thickness by strength and "flip" after a break and retest. Also drawn: PDH/PDL, day open, Asian high/low, PWH/PWL (the trading day rolls at 17:00 New York) and $10 round numbers.

**Trendlines** (`js/detectors/trendlines.js`). Need 3+ swing touches within 0.15× ATR, a span of 30+ bars and no close through the line. At most 2 are shown. A close through the line raises an alert when it comes on volume.

**Volume price analysis** (`js/indicators.js`, `js/engine.js`). Volume spikes, RVOL against the same time of day (the 20-bar average until a previous day exists, marked `*`), VWAP bands, cumulative delta (real taker-buy volume on Binance, otherwise estimated from where the close sits in the range), session volume profile, RSI divergence, absorption (spike + body < 30% of range at a level) and weak breakouts (volume < 0.8× average).

**Stars** (`js/signalEngine.js`). All of these must hold:
1. The first tap of a fresh order block, within the last 3 bars.
2. HTF bias agrees, or there's a CHoCH at a major HTF level.
3. A confirmation candle: rejection wick ≥ 50%, engulfing, or CHoCH.
4. Volume confirms. The impulse came on above-average volume, and the reaction shows either a spike with a rejection wick or absorption, or declining volume on the pullback.
5. A liquidity sweep before entry. This one is a bonus, not a requirement.
6. RR ≥ 1:3 to a realistic target.

Grades: A+ ≥ 80, A ≥ 65, otherwise B (drawn faintly, no alert).

**Trade plan** (`js/riskManager.js`). Entry is the confirmation close or the OB edge. The stop goes beyond the OB and any sweep wick, plus 0.15× ATR. TP1 is the nearest liquidity. TP2 is the next major opposing level, or failing that an unfilled opposing FVG. TP3 is an HTF level. Fixed 1:3 and 1:5 levels are also drawn. If a major level blocks the path before 1:3, the setup is rejected and logged under **Rejected setups**.

**Tuning 1m vs 5m.** 1m is noisy: keep pivots at 3/3, consider a larger `fvgMinAtr` (0.3) and `obDisplacementAtr` (1.8), and a larger `slBufferAtr` (0.2), because spread is a big share of a 1m stop. On 5m, pivots of 2/2 and the defaults work. If you see no stars, open **Backtest stats → Rule funnel** to see which rule filters most setups, then loosen that one.

## 5. Urgent trade

Pick a window (3, 5 or 15 min) and press **Urgent trade**. The app looks for the best A+ trade using the rules that tested best on 6 months of real 1m gold data: **A+ only, target 1:2, stop to breakeven once price reaches 1R**. That came to 43% wins and about +4.6R per 10 trades after costs. That's a past result only.

- **At market now:** an A+ star confirmed on the last candle. Entry is the live price, with the star's stop.
- **Limit order:** no star yet, but a fresh A+-capable order block on the HTF-bias side is within a typical move for the window (ATR × √candles), and has room to 1:3 before an opposing major level. Wait for the confirmation candle before entering.
- **No A+ trade:** the card says why, for example a neutral HTF bias or setups that are too far away.

**+** draws entry, stop-loss, take-profit and the breakeven level on the chart. **−** removes them and returns the chart to normal. The app alerts when price reaches the entry, when 1R is reached (move the stop to breakeven), when TP or SL is hit, and when the window runs out.

## 5b. Spot trade (1-minute)

**Spot trade 1m** switches to the 1-minute chart and always gives one trade idea for the next 15 minutes, with a grade. The card and the chart show it as a position box: green take-profit zone, red stop-loss zone, the entry line, RR, distance in $ and R, and lot size from the Position size panel. **+** draws the box, **−** removes it, **×** closes the card. For 15 minutes the card keeps watching and upgrades itself (with an alert) if a better graded setup fires.

**Position tool.** The box works like TradingView's long/short tool: drag the squares to move the stop and target, the left circle or the box itself to move it, and the right circle to change its width (mouse or touch). Labels show distance, %, ticks (0.01) and $ amount for target and stop, and P&L, lots and risk/reward in the middle. Lot size follows the Position size panel, so dragging the stop keeps your risk in $ fixed. **Long** and **Short** next to the layer switches place your own box at the current price (stop max(1 ATR, $2.50), target 2R). The trade cards sit under the chart so they never cover it.

**Alerts and the bell.** On the 1-minute chart every closed candle is checked for grade A and B setups, without pressing anything. Each one sends an alert (toast, sound, system notification once you tap **Enable alerts**, and Telegram if set up) and goes into the bell list next to the price, with a red unread count. Tap the bell to see them and tap one to draw it on the chart. `sw.js` is a tiny service worker so Android Chrome can show system notifications; the page must stay open for alerts (Telegram reaches you when it isn't).

Rules (`js/spot.js`). Every stop is at least max(1 ATR, $2.50) and at most 3.5 ATR, so the spread stays a small share of the risk.

| Setup | Fires when | Target |
| --- | --- | --- |
| FVG tap | first tap of an open fair value gap, London/NY hours, relative volume >= 1.5, rejection wick >= 50%, room >= 3R | 3R |
| VWAP pullback | price held one side of VWAP for 5 candles, dips to VWAP and closes back, HTF bias agrees, relative volume >= 1.2, wick >= 50% | 1.5R |
| VWAP 2σ band fade | candle pokes outside the 2σ band and closes back in, London/NY hours, wick >= 50%, room >= 2R | 2R |

Grades: **A+** = an A setup whose candle (or the one before) swept liquidity first: it ran a recent swing high/low, equal highs/lows, Asia high/low, PDH/PDL or PWH/PWL and closed back. **A** = FVG tap or VWAP pullback on the last closed candle. **B** = band fade, or a tested setup forming within reach (enter only after a confirmation candle). **C** = nothing tested within 15 minutes; the card says "no trade" is the recommendation and shows the least-bad idea.

Backtest of this exact code on real XAUUSD 1m candles (Dukascopy ticks), cost = real spread + $0.10 per trade. Tuned on Aug 3 – Nov 4 2026, then tested once on Nov 5 – Dec 4 2026:

| | Tuning months | Test month |
| --- | --- | --- |
| All A/B signals, one at a time | 138 trades, 52% wins, +0.33R/trade | 44 trades, 48% wins, +0.25R/trade |
| FVG tap (A) | 42, 43%, +0.38R | 12, 50%, +0.82R |
| VWAP pullback (A) | 39, 59%, +0.22R | 13, 69%, +0.53R |
| Band fade (B) | 57, 54%, +0.37R | 19, 32%, −0.31R |
| Button pressed every 15 min, grade B taken after confirmation | 139, 37%, +0.01R | 46, 39%, +0.12R |
| Button pressed every 15 min, grade C taken | 1537, 35%, −0.21R | 409, 31%, −0.29R |

**A+ tier (added Dec 21 2026).** Order-block rules (score, FVG confluence, volume spike, sweep) were tested too: they looked good on the tuning months but lost on the test month, so they are not used. What did hold up was requiring a liquidity sweep before an A setup: A+ made 41 trades, 63% wins, +0.55R each on Aug 3 – Nov 4, and 10 trades, 80% wins, +1.09R each on Nov 5 – Dec 4 (about one every two trading days). The sweep filter was picked while both periods were visible, so treat the test month as only partly independent.

**Grade C confidence (added Dec 21 2026).** C now looks at VWAP, FVG, 2σ band and order-block levels in reach plus a market idea both ways, each with targets 1R to 3R, and scores them with a logistic model (trend, VWAP side, relative volume, delta, liquidity sweep in the last 10 candles, order block under the level, room, session, distance, stop size). The card and chart show "C xx%": the chance of reaching the target before the stop. Fitted on Aug 3 – Nov 4 (33k filled ideas); on Nov 5 – Dec 4 predictions matched within about a point. The features barely move the odds (sweep +1.3 points, VWAP side +2), so C still loses about −0.2R per trade.

Read this honestly: the test month is small (the ±1 standard-error band on +0.25R is about ±0.24R), and grade C loses money. "Always a trade" and "high win rate" pull against each other; the edge is only in A (and maybe B) signals, which show up a few times a day.

## 6. Replay / backtest

Press **Replay**. The loaded history is fed to a fresh engine candle by candle: Play/Pause, Step, speed, or **Run to end** for a fast backtest. Stats show signals, win rate (a win means TP2 was hit before the stop, with the stop checked first inside a candle), average planned RR, average result in R and the rule funnel.

## 7. Known limitations

- **Volume:** spot gold has no central exchange volume. OANDA's is tick volume (a count of price changes). PAXG volume is real, but it's for a crypto token and not spot or futures. Twelve Data has none; the app fills it with Binance gold futures volume, a different market that also trades when spot is closed.
- **Delays:** Twelve Data's free tier is minutes behind. OANDA polls every 2 s. Binance streams. Your broker's price can differ from all of them, especially PAXG vs spot (a small premium or discount, plus weekend trading).
- **Spread and slippage:** 1m stops are often only $1–3, so a $0.20–0.50 spread is 10–30% of the risk. The calculator shows this.
- **Alerts need the page open:** browser notifications and Telegram are sent from this tab. Some mobile browsers only notify while the tab is visible.
- **History depth:** 1,000 1m candles is about 16 hours, so same-time-of-day RVOL needs more history (raise **History candles**), except on Twelve Data with Binance volume, which loads 10 earlier days of volume. Backtest stats only cover the loaded data, a small sample.
- **CORS:** if a provider blocks browser requests on your network, switch provider.
- **TradingView tab:** the official widget can't show this app's drawings; it's for price cross-checking only.

## Files

```
index.html            layout
css/style.css         dark TradingView-like theme, responsive
js/config.js          CONFIG defaults + settings schema
js/app.js             wiring: provider → engine → chart, sidebar, alerts, replay
js/data/              provider.js (factory), base.js, oanda.js, twelvedata.js, binance.js, binanceVolume.js, demo.js
js/indicators.js      ATR, RSI, SMA, VWAP bands, delta, RVOL, volume profile
js/structure.js       swings, BOS/CHoCH, HTF bias
js/detectors/         orderBlocks.js, fvg.js, levels.js, trendlines.js
js/signalEngine.js    star rules, grading, setup tracking, stats
js/riskManager.js     trade plan, RR filter, position size
js/engine.js          per-candle incremental pipeline
js/renderer.js        Lightweight Charts panes + custom drawing primitive
js/notifier.js        browser notifications, toasts, sound, Telegram, log
js/replay.js          replay/backtest
js/urgent.js          urgent trade recommendation (A+, 1:2, breakeven)
sw.js                 service worker for system notifications on Android
icons/                notification icon and badge
js/spot.js            1-minute spot trade: tested rules, A/B/C grade, always an idea for 15 min
js/settings.js        settings panel
js/time.js            time zones, sessions, trading day
test/                 vitest tests
```
