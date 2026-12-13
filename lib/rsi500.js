// RSI (14, Wilder) for every NIFTY 500 stock, ranked to the 10 highest and 10 lowest.
//
// NSE's history server rate-limits bursts (HTTP 403), so history is fetched sparingly:
//  * a per-stock "base" (Wilder averages after its last daily close) is built from 3 months of history,
//    throttled, a limited number of stocks per run, outside market hours only, stopping at the first 403;
//  * each new trading day the base is rolled forward from the official previous close (preClosePrice)
//    in the all-stocks sweep the dashboard already downloads, so no extra calls are needed day to day;
//  * each stock's history is re-fetched about weekly, in small batches, to correct drift and corporate actions.
// The live RSI rolls the base forward once more with today's last traded price.
import { readFile } from 'node:fs/promises';
import { HIST, call } from './nse.js';

const LIST_URLS = [
  'https://niftyindices.com/IndexConstituent/ind_nifty500list.csv',
  'https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv',
];
const N = 14;
const STALE_MS = 7 * 24 * 3600e3;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rsiOf = (g, l) => l === 0 ? 100 : 100 - 100 / (1 + g / l);
const roll = (b, close) => {
  const d = close - b.c;
  return { g: (b.g * (N - 1) + Math.max(d, 0)) / N, l: (b.l * (N - 1) + Math.max(-d, 0)) / N };
};

/** Official NIFTY 500 constituents: [{ symbol, name, industry }] */
export async function fetchNifty500() {
  let lastErr;
  for (const u of LIST_URLS) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const lines = (await r.text()).trim().split(/\r?\n/);
      const head = lines.shift().split(',').map(s => s.trim());
      const iN = head.indexOf('Company Name'), iI = head.indexOf('Industry'), iS = head.indexOf('Symbol');
      const out = lines.map(l => l.split(',')).filter(c => c[iS]).map(c => ({ symbol: c[iS].trim(), name: c[iN].trim(), industry: c[iI].trim() }));
      if (out.length < 400) throw new Error(`only ${out.length} constituents`);
      return out;
    } catch (e) { lastErr = e; }
  }
  // NSE's sites refuse some cloud servers (e.g. GitHub Actions): fall back to the copy saved in the repo
  try {
    const saved = JSON.parse(await readFile(new URL('./nifty500.json', import.meta.url), 'utf8'));
    return saved.stocks.map(([symbol, name, industry]) => ({ symbol, name, industry }));
  } catch {}
  throw new Error(`NIFTY 500 list: ${lastErr?.message}`);
}

/** Wilder averages after the last close: { d: lastDate, c: lastClose, g: avgGain, l: avgLoss } or null if < 15 closes. */
export function wilderState(bars) {
  if (bars.length <= N) return null;
  let g = 0, l = 0;
  for (let i = 1; i <= N; i++) { const d = bars[i][1] - bars[i - 1][1]; if (d > 0) g += d; else l -= d; }
  g /= N; l /= N;
  for (let i = N + 1; i < bars.length; i++) ({ g, l } = roll({ g, l, c: bars[i - 1][1] }, bars[i][1]));
  const last = bars[bars.length - 1];
  return { d: last[0], c: last[1], g: +g.toFixed(4), l: +l.toFixed(4) };
}

/**
 * Fill in missing stocks and refresh stale ones from history, politely.
 * Returns { base, calls, blocked } — blocked is true if NSE answered 403 (stop for this run).
 */
export async function refreshBase(prev, list, { maxCalls = 150, concurrency = 2, gapMs = 400 } = {}) {
  const stocks = {};
  for (const s of list) if (prev?.stocks?.[s.symbol]) stocks[s.symbol] = { ...prev.stocks[s.symbol], n: s.name, i: s.industry };
  const now = Date.now();
  const todo = list.filter(s => !stocks[s.symbol] || now - (stocks[s.symbol].t || 0) > STALE_MS)
    .sort((a, b) => (stocks[a.symbol]?.t || 0) - (stocks[b.symbol]?.t || 0)).slice(0, maxCalls);
  let calls = 0, blocked = false;
  for (let i = 0; i < todo.length && !blocked; i += concurrency) {
    await Promise.all(todo.slice(i, i + concurrency).map(async s => {
      calls++;
      try {
        const r = await call(HIST, 'get_stock_history', { symbol: s.symbol, months: 3, endDate: 'today' });
        const bars = (r.data || []).filter(d => d.close != null && (!d.series || d.series === 'EQ')).map(d => [d.date, d.close]);
        const st = wilderState(bars);
        if (st) stocks[s.symbol] = { ...st, n: s.name, i: s.industry, t: now };
      } catch (e) { if (/HTTP 403|HTTP 429/.test(e.message)) blocked = true; }
    }));
    await sleep(gapMs);
  }
  return { base: { listAt: now, stocks }, calls, blocked, missing: list.length - Object.keys(stocks).length };
}

/**
 * Roll each stock forward to `prevTradingDay` using the official previous close from the live all-stocks feed.
 * Only stocks whose base ends before that day are rolled. Mutates and returns base.
 */
export function rollBase(base, prevClose, prevTradingDay) {
  if (!base?.stocks || !prevTradingDay) return base;
  for (const [sym, b] of Object.entries(base.stocks)) {
    const pc = prevClose(sym);
    if (pc == null || b.d >= prevTradingDay) continue;
    const { g, l } = roll(b, pc);
    Object.assign(b, { d: prevTradingDay, c: pc, g: +g.toFixed(4), l: +l.toFixed(4) });
  }
  return base;
}

/**
 * Live RSI for each stock (rolled with today's price when the base ends before `dataDate`), ranked.
 * live: symbol -> { ltp, change } | null. Returns { asOf, count, overbought, oversold, neutral, buckets, top, bottom }.
 */
export function rankRsi(base, live, dataDate, n = 10) {
  const rows = [];
  for (const [sym, b] of Object.entries(base?.stocks || {})) {
    const q = live(sym);
    let r = rsiOf(b.g, b.l), ltp = b.c;
    if (q?.ltp != null && dataDate && b.d < dataDate) { const x = roll(b, q.ltp); r = rsiOf(x.g, x.l); ltp = q.ltp; }
    rows.push({ symbol: sym, name: b.n, industry: b.i, ltp, change: q?.change ?? null, rsi: +r.toFixed(1) });
  }
  rows.sort((a, b) => b.rsi - a.rsi);
  return {
    asOf: dataDate, count: rows.length,
    overbought: rows.filter(r => r.rsi >= 70).length, oversold: rows.filter(r => r.rsi <= 30).length,
    neutral: rows.filter(r => r.rsi > 30 && r.rsi < 70).length,
    buckets: Array.from({ length: 10 }, (_, k) => rows.filter(r => Math.min(9, Math.floor(r.rsi / 10)) === k).length),
    top: rows.slice(0, n), bottom: rows.slice(-n).reverse(),
  };
}

/** The trading day before `date`, from an index's daily history ([[date, ...], ...]). */
export const prevTradingDay = (hist, date) => [...(hist || [])].reverse().find(b => b[0] < date)?.[0] ?? null;
