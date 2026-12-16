// GIFT Nifty: NIFTY 50 futures traded on NSE International Exchange (NSE IX, GIFT City), ~21 hours a day.
// Source: the public JSON that NSE IX's own website uses (not a documented API — it may change or block).
const BASE = 'https://www.nseix.com';
const H = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  Referer: 'https://www.nseix.com/',
};
const getJson = async p => {
  const r = await fetch(BASE + p, { headers: H, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`NSE IX ${p.split('?')[0]}: HTTP ${r.status}`);
  return r.json();
};
const expiryTime = s => Date.parse(s.replace(/-/g, ' ')) || Infinity;

/** Near-month GIFT Nifty future, shaped like an NSE index quote plus contract details. */
export async function fetchGift() {
  const [watch, status] = await Promise.all([
    getJson('/api/derivatives-watch?inst_type1=IDX&inst_type2=STK&type=live'),
    getJson('/api/market-status').catch(() => null),
  ]);
  const futs = (watch.data || []).filter(d => d.SYMBOL === 'NIFTY' && d.INSTRUMENTTYPE === 'FUTIDX' && d.LASTPRICE > 0)
    .sort((a, b) => expiryTime(a.EXPIRYDATE) - expiryTime(b.EXPIRYDATE));
  const f = futs[0];
  if (!f) throw new Error('NSE IX: no GIFT Nifty future in the feed');
  const n = v => v == null || v === '' ? null : +Number(v).toFixed(2);
  return {
    indexName: 'GIFT NIFTY',
    last: n(f.LASTPRICE), change: n(f.CHANGE), percChange: n(f.PERCHANGE),
    open: n(f.OPEN), high: n(f.HIGH), low: n(f.LOW), previousClose: n(f.CLOSE),
    expiry: f.EXPIRYDATE, contracts: f.CONTRACTSTRADED ?? null, timeVal: f.TIMESTMP,
    status: status?.marketstatus || null, isOpen: /open/i.test(status?.marketstatus || ''),
    fetchedAt: Date.now(), source: 'NSE IX',
  };
}

/** Keep a short intraday trail of GIFT Nifty prices for the tile's sparkline (one point per fetch, last 120). */
export function addGiftPoint(points = [], g) {
  if (!g?.last || !g.timeVal) return points;
  const out = points.filter(p => p[0] !== g.timeVal);
  out.push([g.timeVal, g.last]);
  return out.slice(-120);
}
