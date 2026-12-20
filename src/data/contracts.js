// Gold futures contracts shown in the app.
// mult = troy ounces per contract (P&L per $1 move). basis = sample spread to the front month.
export const CONTRACTS = [
  { id: "GCG27", name: "Gold Feb '27", mult: 100, tick: 0.1, basis: 0 },
  { id: "GCJ27", name: "Gold Apr '27", mult: 100, tick: 0.1, basis: 24.6 },
  { id: "GCM27", name: "Gold Jun '27", mult: 100, tick: 0.1, basis: 48.9 },
  { id: "GCZ27", name: "Gold Dec '27", mult: 100, tick: 0.1, basis: 121.3 },
  { id: "MGCG27", name: "Micro gold Feb '27", mult: 10, tick: 0.1, basis: 0 },
  { id: "1OZG27", name: "1-ounce gold Feb '27", mult: 1, tick: 0.25, basis: 0 },
];

export const byId = Object.fromEntries(CONTRACTS.map((c) => [c.id, c]));
export const FRONT = CONTRACTS[0];
