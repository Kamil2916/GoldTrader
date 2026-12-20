# GoldTrader

A React app for following gold futures (COMEX GC): a price chart, key contract stats, a watchlist of contract months and a position tracker with live P&L.

> **Prices are simulated sample data** for now (`src/data/market.js`). Nothing here is a live feed or trading advice.

## Run it

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # P&L and stats tests
npm run build    # static site in dist/
```

## Layout

| Path | What it holds |
| --- | --- |
| `src/App.jsx` | Page layout, price state, range and tick controls |
| `src/components/PriceChart.jsx` | SVG price chart with hover readout |
| `src/components/KeyStats.jsx` | Day range, 52-week range, averages, volatility |
| `src/components/Watchlist.jsx` | Contract months and spreads |
| `src/components/Positions.jsx` | Add/remove positions, P&L, exposure (saved in localStorage) |
| `src/data/contracts.js` | Contract list: multipliers, ticks, sample spreads |
| `src/data/market.js` | Simulated price history; swap for a real data source |
| `src/lib/calc.js` | P&L, averages, volatility |
