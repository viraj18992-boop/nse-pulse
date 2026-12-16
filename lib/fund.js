// Quarterly fundamentals for every NSE stock, from Screener.in's public company pages (no login):
//  - FII holding % by quarter (shareholding table)   → "FII buying": biggest rise vs the previous quarter
//  - Sales (or Revenue) and Net Profit by quarter     → "quarterly growth": sales and profit up year-on-year for 3 quarters
// One page per stock. ~3,000 stocks are built up over several runs and each is re-fetched about weekly; calls are
// paced one at a time and stop at the first block (429/403). Screener.in pages are not an API: layout can change.
import { readFile } from 'node:fs/promises';

const BASE = 'https://www.screener.in';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const STALE_MS = 7 * 24 * 3600e3;      // re-fetch each stock about weekly (results season updates)
const MISSING_RETRY_MS = 30 * 24 * 3600e3; // symbols Screener doesn't know: try again monthly
const sleep = ms => new Promise(r => setTimeout(r, ms));
const MON = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
/** "Sep 2026" → months since year 0 (for checking that quarters are consecutive) */
export const qIndex = label => { const m = /^(\w{3}) (\d{4})$/.exec(label || ''); return m && m[1] in MON ? +m[2] * 12 + MON[m[1]] : null; };

/** NIFTY 50 constituents (symbol list), with the copy saved in the repo as fallback. */
export async function fetchNifty50() {
  for (const u of ['https://niftyindices.com/IndexConstituent/ind_nifty50list.csv', 'https://nsearchives.nseindia.com/content/indices/ind_nifty50list.csv']) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) continue;
      const lines = (await r.text()).trim().split(/\r?\n/), head = lines.shift().split(',').map(s => s.trim()), iS = head.indexOf('Symbol');
      const out = lines.map(l => l.split(',')[iS]?.trim()).filter(Boolean);
      if (out.length >= 45) return out;
    } catch {}
  }
  return JSON.parse(await readFile(new URL('./nifty50.json', import.meta.url), 'utf8')).stocks.map(s => s[0]);
}

const num = s => { const v = parseFloat(String(s).replace(/,/g, '').replace('%', '')); return Number.isFinite(v) ? v : null; };
function table(html, id) {
  const i = html.indexOf(`id="${id}"`);
  if (i < 0) return null;
  const t = html.indexOf('<table', i), e = html.indexOf('</table>', t);
  if (t < 0 || e < 0) return null;
  const rows = [...html.slice(t, e).matchAll(/<tr[\s\S]*?<\/tr>/g)].map(m =>
    [...m[0].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map(c => c[1].replace(/<[^>]+>/g, '').replace(/&nbsp;|\s+/g, ' ').trim()));
  return rows.length ? rows : null;
}
const rowOf = (rows, re) => rows.find(r => re.test(r[0] || ''));

/** Parse a Screener company page: quarter labels with sales and net profit (₹ Cr), and quarter labels with FII %. */
export function parseCompany(html) {
  const out = { q: [], s: [], p: [], sq: [], f: [] };
  const qt = table(html, 'quarters');
  if (qt) {
    const head = qt[0].slice(1), sales = rowOf(qt, /^(Sales|Revenue)\b/), np = rowOf(qt, /^Net Profit\b/);
    if (head.length && np) {
      out.q = head; out.p = np.slice(1).map(num); out.s = sales ? sales.slice(1).map(num) : head.map(() => null);
    }
  }
  const sh = table(html, 'quarterly-shp');
  if (sh) {
    const fii = rowOf(sh, /^FIIs\b/);
    if (fii) { out.sq = sh[0].slice(1); out.f = fii.slice(1).map(num); }
  }
  return out;
}

async function page(path) {
  const r = await fetch(BASE + path, { headers: { 'User-Agent': UA, Accept: 'text/html', 'Accept-Language': 'en-IN,en;q=0.9' }, signal: AbortSignal.timeout(30000) });
  if (r.status === 404) return null;
  if (!r.ok) { const e = new Error(`Screener.in ${path}: HTTP ${r.status}`); e.status = r.status; throw e; }
  return r.text();
}

/** One stock: consolidated figures when the company reports them, else standalone. Returns null if Screener has no page. */
export async function fetchCompany(sym) {
  let calls = 1;
  const enc = encodeURIComponent(sym);
  const c = await page(`/company/${enc}/consolidated/`);
  if (c == null) return { data: null, calls };
  let d = parseCompany(c), src = 'c';
  if (d.q.length < 7 || d.p.filter(v => v != null).length < 7) { // no consolidated results: use standalone
    calls++;
    const s = await page(`/company/${enc}/`);
    if (s) { const sd = parseCompany(s); if (sd.q.length >= d.q.length) { d = { ...sd, sq: d.sq.length ? d.sq : sd.sq, f: d.f.length ? d.f : sd.f }; src = 's'; } }
  }
  const keep = (a, n) => a.slice(-n);
  return { data: { q: keep(d.q, 8), s: keep(d.s, 8), p: keep(d.p, 8), sq: keep(d.sq, 3), f: keep(d.f, 3), src }, calls };
}

/** Fill in missing stocks and refresh stale ones, oldest first. symbols: [{symbol, name?}]. */
export async function refreshFund(prev, symbols, { maxCalls = 300, gapMs = 1200, deadline = Infinity } = {}) {
  const stocks = {}, now = Date.now(), want = new Set(symbols.map(s => s.symbol));
  for (const [k, v] of Object.entries(prev?.stocks || {})) if (want.has(k)) stocks[k] = v;
  const due = s => { const b = stocks[s]; return !b || now - (b.t || 0) > (b.none ? MISSING_RETRY_MS : STALE_MS); };
  const todo = symbols.map(s => s.symbol).filter(due).sort((a, b) => (stocks[a]?.t || 0) - (stocks[b]?.t || 0));
  let calls = 0, blocked = null, done = 0;
  for (const sym of todo) {
    if (calls + 2 > maxCalls || Date.now() > deadline) break;
    try {
      const { data, calls: c } = await fetchCompany(sym);
      calls += c; done++;
      stocks[sym] = data ? { ...data, t: now } : { none: true, t: now };
    } catch (e) {
      calls++;
      if (e.status === 429 || e.status === 403) { blocked = e.message; break; } // Screener is throttling: stop for this run
    }
    await sleep(gapMs);
  }
  const have = Object.values(stocks).filter(b => !b.none).length;
  return { base: { stocks }, calls, done, blocked, have, missing: symbols.length - Object.keys(stocks).length };
}

/** Most common latest quarter across stocks (the "current" quarter; stocks still on an older one are left out). */
const latestCommon = (base, key) => {
  const c = {};
  for (const b of Object.values(base?.stocks || {})) { const l = b[key]?.at(-1); if (l) c[l] = (c[l] || 0) + 1; }
  return Object.entries(c).sort((a, b) => b[1] - a[1] || (qIndex(b[0]) - qIndex(a[0])))[0]?.[0] || null;
};

/** Top n by rise in FII holding (percentage points) in the current quarter vs the previous one, for each scope. */
export function rankFii(base, scopes, live, n = 10) {
  const quarter = latestCommon(base, 'sq'), out = { quarter, scopes: {} };
  const rows = [];
  for (const [sym, b] of Object.entries(base?.stocks || {})) {
    const L = b.sq?.length;
    if (!L || L < 2 || b.sq[L - 1] !== quarter) continue;
    if (qIndex(b.sq[L - 1]) - qIndex(b.sq[L - 2]) !== 3) continue;
    const now = b.f[L - 1], was = b.f[L - 2];
    if (now == null || was == null) continue;
    const q = live(sym);
    rows.push({ symbol: sym, fii: now, prev: was, chg: +(now - was).toFixed(2), prevQ: b.sq[L - 2], ltp: q?.ltp ?? null, change: q?.change ?? null });
  }
  for (const [name, set] of Object.entries(scopes)) {
    const r = rows.filter(x => !set || set.has(x.symbol));
    out.scopes[name] = { count: r.length, rising: r.filter(x => x.chg > 0).length, top: r.filter(x => x.chg > 0).sort((a, b) => b.chg - a.chg || b.fii - a.fii).slice(0, n) };
  }
  return out;
}

/** Stocks whose sales and net profit were both higher than a year earlier in each of the last 3 quarters;
 *  top n by latest-quarter net profit growth (year-on-year). Needs 7 consecutive quarters. */
export function rankGrowth(base, scopes, live, n = 10) {
  const quarter = latestCommon(base, 'q'), out = { quarter, scopes: {} };
  const rows = [];
  for (const [sym, b] of Object.entries(base?.stocks || {})) {
    const L = b.q?.length;
    if (!L || L < 7 || b.q[L - 1] !== quarter) continue;
    let ok = true;
    for (let i = L - 7; i < L - 1; i++) if (qIndex(b.q[i + 1]) - qIndex(b.q[i]) !== 3) ok = false;
    if (!ok) continue;
    for (let k = 1; k <= 3 && ok; k++) {
      const i = L - k, j = i - 4, s = b.s[i], s0 = b.s[j], p = b.p[i], p0 = b.p[j];
      if (s == null || s0 == null || p == null || p0 == null || !(s > s0) || !(p > p0) || !(p0 > 0)) ok = false;
    }
    if (!ok) continue;
    const i = L - 1, j = L - 5, q = live(sym);
    rows.push({
      symbol: sym, sales: b.s[i], profit: b.p[i],
      salesG: +((b.s[i] / b.s[j] - 1) * 100).toFixed(1), profitG: +((b.p[i] / b.p[j] - 1) * 100).toFixed(1),
      ltp: q?.ltp ?? null, change: q?.change ?? null,
    });
  }
  for (const [name, set] of Object.entries(scopes)) {
    const r = rows.filter(x => !set || set.has(x.symbol));
    out.scopes[name] = { count: r.length, top: [...r].sort((a, b) => b.profitG - a.profitG).slice(0, n) };
  }
  out.counted = Object.values(base?.stocks || {}).filter(b => b.q?.at(-1) === quarter).length;
  return out;
}
