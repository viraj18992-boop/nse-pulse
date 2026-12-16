// NIFTY option chain (nearest weekly expiry) from NSE's website JSON (nseindia.in; nseindia.com redirects there).
// Not a documented API: it needs the session cookies the option-chain page sets, and can change or block without notice.
const BASE = 'https://www.nseindia.in';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const H = { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' };

async function get(path, cookie, accept) {
  const r = await fetch(BASE + path, {
    headers: { ...H, Accept: accept, Referer: BASE + '/option-chain', ...(cookie ? { Cookie: cookie } : {}) },
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`NSE option chain ${path.split('?')[0]}: HTTP ${r.status}`);
  return r;
}

/** Fetch the nearest-expiry NIFTY chain and summarise it. */
export async function fetchOptionChain(symbol = 'NIFTY') {
  const page = await get('/option-chain', '', 'text/html');
  await page.arrayBuffer();
  const cookie = (page.headers.getSetCookie?.() || []).map(c => c.split(';')[0]).join('; ');
  const info = await (await get(`/api/option-chain-contract-info?symbol=${symbol}`, cookie, 'application/json')).json();
  const expiry = info.expiryDates?.[0];
  if (!expiry) throw new Error('NSE option chain: no expiry dates');
  const j = await (await get(`/api/option-chain-v3?type=Indices&symbol=${symbol}&expiry=${encodeURIComponent(expiry)}`, cookie, 'application/json')).json();
  return summarise(j.records, expiry);
}

/** PCR, highest-OI strikes, max pain and ATM implied volatility from NSE chain records. */
export function summarise(rec, expiry) {
  const rows = (rec?.data || []).map(d => ({
    k: d.strikePrice ?? d.CE?.strikePrice ?? d.PE?.strikePrice,
    ce: d.CE?.openInterest || 0, pe: d.PE?.openInterest || 0,
    ceChg: d.CE?.changeinOpenInterest || 0, peChg: d.PE?.changeinOpenInterest || 0,
    ceIv: d.CE?.impliedVolatility || 0, peIv: d.PE?.impliedVolatility || 0,
  })).filter(r => r.k != null).sort((a, b) => a.k - b.k);
  if (rows.length < 10) throw new Error('NSE option chain: too few strikes');
  const spot = rec.underlyingValue;
  const sum = f => rows.reduce((a, r) => a + f(r), 0);
  const ceOI = sum(r => r.ce), peOI = sum(r => r.pe);
  const top = key => rows.reduce((m, r) => r[key] > m[key] ? r : m, rows[0]);
  const res = top('ce'), sup = top('pe');
  // max pain: the expiry price at which option writers pay out the least (buyers lose the most)
  let pain = null, best = Infinity;
  for (const { k } of rows) {
    const pay = sum(r => r.ce * Math.max(0, k - r.k) + r.pe * Math.max(0, r.k - k));
    if (pay < best) { best = pay; pain = k; }
  }
  const atm = rows.reduce((m, r) => Math.abs(r.k - spot) < Math.abs(m.k - spot) ? r : m, rows[0]);
  const ivs = [atm.ceIv, atm.peIv].filter(v => v > 0);
  return {
    symbol: 'NIFTY', expiry, spot, timestamp: rec.timestamp,
    pcr: ceOI ? +(peOI / ceOI).toFixed(2) : null,
    pcrChg: sum(r => r.ceChg) ? +(sum(r => r.peChg) / sum(r => r.ceChg)).toFixed(2) : null, // PCR of today's change in OI
    ceOI, peOI,
    resistance: { strike: res.k, oi: res.ce }, support: { strike: sup.k, oi: sup.pe },
    maxPain: pain,
    atm: { strike: atm.k, iv: ivs.length ? +(ivs.reduce((a, v) => a + v, 0) / ivs.length).toFixed(2) : null, ceIv: atm.ceIv || null, peIv: atm.peIv || null },
    strikes: rows.length, fetchedAt: Date.now(), source: 'NSE option chain',
  };
}
