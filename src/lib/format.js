export const fmt = (n, d = 1) => n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
export const usd = (n) => (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US", { maximumFractionDigits: 0 });
export const signed = (n, d = 1) => (n >= 0 ? "+" : "") + fmt(n, d);
export const tone = (n) => (n >= 0 ? "up" : "dn");
