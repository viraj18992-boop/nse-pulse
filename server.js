// NSE Pulse — local server that polls the NSE MCP servers and streams updates to the browser (SSE).
// For the hosted GitHub Pages version see scripts/build-site.js.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAMES } from './names.js';
import { LIVE, call, fetchSensex, fetchWorld, fetchIndices, fetchWrap, fetchMovers, fetchEquities, mostActive, fetchHistory, fetchStockSpark, avgVolume, addIntradayPoint } from './lib/nse.js';
import { nseDate, marketStatus, rankSearch, wrapNames } from './public/shared.js';
import { fetchFpi, addFpiDay } from './lib/fpi.js';
import { fetchGift, addGiftPoint } from './lib/gift.js';
import { fetchOptionChain } from './lib/optchain.js';
import { fetchNifty50, refreshFund, rankFii, rankGrowth } from './lib/fund.js';
import { refreshPromo, rankPromo } from './lib/promo.js';
import { n500Movers } from './lib/nse.js';
import { fetchNifty500, refreshBase, rollBase, rankRsi, prevTradingDay } from './lib/rsi500.js';
import { refreshCross, rollCross, rankCross } from './lib/cross500.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 4317;

// ---------- state ----------
const state = {
  indices: [], indicesTs: null, wrap: null,
  movers: { nifty: null, all: null }, active: { byValue: [], byVolume: [] },
  history: {}, intraday: { date: null, points: [] },
  fpi: { latest: null, days: [] }, gift: { latest: null, points: [] }, world: [], optchain: null, fiiBuy: null, qGrowth: null, promo: null, rsi500: null, cross500: null,
  errors: {}, updated: {},
};
const equities = new Map(); // symbol -> stock (from the A–Z sweep)
let equitiesAt = 0;
const names = { ...NAMES };
const status = () => marketStatus(state.indicesTs);

// ---------- SSE ----------
const clients = new Set();
function payload(kind) {
  if (kind === 'history') return { history: state.history };
  const { history, ...rest } = state;
  return { ...rest, market: status(), serverTime: Date.now() };
}
function push(kind = 'state') {
  const msg = `event: ${kind}\ndata: ${JSON.stringify(payload(kind))}\n\n`;
  for (const res of clients) res.write(msg);
}

async function job(name, fn) {
  try { await fn(); delete state.errors[name]; state.updated[name] = Date.now(); }
  catch (e) { state.errors[name] = String(e.message || e); console.error(`[${name}]`, state.errors[name]); }
}

// ---------- intraday persistence ----------
const dataDir = path.join(DIR, 'data');
const intradayFile = d => path.join(dataDir, `intraday-${d}.json`);
async function loadIntraday(d) {
  try { state.intraday = { date: d, points: JSON.parse(await fs.readFile(intradayFile(d), 'utf8')) }; }
  catch { state.intraday = { date: d, points: [] }; }
}
async function saveIntraday() {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(intradayFile(state.intraday.date), JSON.stringify(state.intraday.points));
}

// ---------- pollers ----------
async function pollIndices() {
  await job('indices', async () => {
    const r = await fetchIndices();
    const sx = state.indices.find(i => i.indexName === 'SENSEX'); // kept from the SENSEX poller
    state.indices = sx ? [...r.indices, sx] : r.indices;
    state.indicesTs = r.ts;
    const d = nseDate(r.ts);
    if (d && state.intraday.date !== d) await loadIntraday(d);
    if (status().open && addIntradayPoint(state.intraday.points, r.nifty, r.ts)) await saveIntraday();
  });
  push();
}
async function pollWorld() {
  await job('world', async () => {
    const w = await fetchWorld();
    state.world = w.map(x => x.index);
    for (const x of w) state.history[x.index.indexName] = x.history;
  });
  push();
}
async function pollSensex() {
  await job('sensex', async () => {
    const s = await fetchSensex();
    state.indices = [...state.indices.filter(i => i.indexName !== 'SENSEX'), s.index];
    state.history.SENSEX = s.history;
  });
  push(); push('history');
}
const fpiFile = path.join(DIR, 'data', 'fpi-days.json');
async function pollOptions() {
  await job('optchain', async () => { state.optchain = await fetchOptionChain(); });
  push();
}
async function pollGift() {
  await job('gift', async () => { const g = await fetchGift(); state.gift = { latest: g, points: addGiftPoint(state.gift.points, g) }; });
  push();
}
async function pollFpi() {
  await job('fpi', async () => {
    if (!state.fpi.days.length) state.fpi.days = JSON.parse(await fs.readFile(fpiFile, 'utf8').catch(() => '[]'));
    const f = await fetchFpi();
    state.fpi = { latest: f, days: addFpiDay(state.fpi.days, f) };
    await fs.mkdir(path.dirname(fpiFile), { recursive: true });
    await fs.writeFile(fpiFile, JSON.stringify(state.fpi.days));
  });
  push();
}
// NIFTY 500 RSI: base saved in data/, history refreshed politely outside market hours, ranked after each equities sweep
const rsiFile = path.join(DIR, 'data', 'rsi-base.json');
let rsiBase = null, crossBase = null, n500Set = null, fundBase = null, n50Set = null;
const fundFile = path.join(DIR, 'data', 'fund-base.json');
let promoBase = null;
const promoFile = path.join(DIR, 'data', 'promo-base.json');
const crossFile = path.join(DIR, 'data', 'cross-base.json');
function rankRsiNow() {
  if (!rsiBase) return;
  const date = nseDate(state.indicesTs);
  if (equities.size) rollBase(rsiBase, s => equities.get(s)?.preClosePrice ?? null, prevTradingDay(state.history['NIFTY 50'], date));
  state.rsi500 = rankRsi(rsiBase, s => { const q = equities.get(s); return q ? { ltp: q.lastTradedPrice, change: q.perChange } : null; }, date);
  if (!crossBase) return;
  const days = (state.history['NIFTY 50'] || []).map(b => b[0]);
  if (equities.size) rollCross(crossBase, s => equities.get(s)?.preClosePrice ?? null, days, prevTradingDay(state.history['NIFTY 50'], date));
  state.cross500 = rankCross(crossBase, s => { const q = equities.get(s); return q ? { ltp: q.lastTradedPrice, change: q.perChange } : null; }, date, days);
  rankFundNow();
}
function rankFundNow() {
  const live = s => { const q = equities.get(s); return q ? { ltp: q.lastTradedPrice, change: q.perChange } : null; };
  const scopes = { nifty: n50Set || new Set(), n500: n500Set || new Set(), all: null };
  if (promoBase) state.promo = rankPromo(promoBase, scopes, live);
  if (!fundBase) return;
  const extra = { stocks: Object.keys(fundBase.stocks || {}).length, universe: equities.size || null };
  state.fiiBuy = { ...rankFii(fundBase, scopes, live), ...extra };
  state.qGrowth = { ...rankGrowth(fundBase, scopes, live), ...extra };
}
// promoters' open-market trades from NSE insider-trading filings (only new filings are fetched)
async function pollPromo() {
  await job('promo', async () => {
    if (!promoBase) promoBase = JSON.parse(await fs.readFile(promoFile, 'utf8').catch(() => 'null'));
    if (!n50Set) n50Set = new Set(await fetchNifty50());
    if (!n500Set) n500Set = new Set((await fetchNifty500()).map(s => s.symbol));
    const pr = await refreshPromo(promoBase);
    promoBase = pr.base;
    console.log(`[promo] ${pr.calls} filings fetched, ${pr.missing} still missing${pr.blocked ? ', stopped: ' + pr.blocked : ''}`);
    await fs.mkdir(path.dirname(promoFile), { recursive: true });
    await fs.writeFile(promoFile, JSON.stringify(promoBase));
    rankFundNow();
  });
  push();
}
// FII holding and quarterly results for every NSE stock (Screener.in), paced; refreshed while the market is closed
async function pollFund() {
  await job('fund', async () => {
    if (!fundBase) fundBase = JSON.parse(await fs.readFile(fundFile, 'utf8').catch(() => 'null'));
    if (!n50Set) n50Set = new Set(await fetchNifty50());
    if (!n500Set) n500Set = new Set((await fetchNifty500()).map(s => s.symbol));
    if (!status().open && equities.size) {
      const fb = await refreshFund(fundBase, [...equities.keys()].map(symbol => ({ symbol })), { maxCalls: 300, gapMs: 1200 });
      fundBase = fb.base;
      console.log(`[fund] ${fb.done} pages, ${fb.have} with data, ${fb.missing} not yet fetched${fb.blocked ? ', stopped: ' + fb.blocked : ''}`);
      await fs.mkdir(path.dirname(fundFile), { recursive: true });
      await fs.writeFile(fundFile, JSON.stringify(fundBase));
    }
    rankFundNow();
  });
  push();
}
async function pollRsi() {
  await job('rsi500', async () => {
    if (!rsiBase) rsiBase = JSON.parse(await fs.readFile(rsiFile, 'utf8').catch(() => 'null'));
    if (!crossBase) crossBase = JSON.parse(await fs.readFile(crossFile, 'utf8').catch(() => 'null'));
    if (!status().open) {
      const list = await fetchNifty500();
      const res = await refreshBase(rsiBase, list);
      rsiBase = res.base;
      console.log(`[rsi500] ${res.calls} history calls, ${res.missing} missing${res.blocked ? ', stopped on 403' : ''}`);
      await fs.mkdir(path.dirname(rsiFile), { recursive: true });
      await fs.writeFile(rsiFile, JSON.stringify(rsiBase));
      if (!res.blocked) {
        const cx = await refreshCross(crossBase, list, { maxCalls: 400, gapMs: 600 });
        crossBase = cx.base;
        console.log(`[cross500] ${cx.calls} history calls, ${cx.missing} missing${cx.blocked ? ', stopped on 403' : ''}`);
        await fs.writeFile(crossFile, JSON.stringify(crossBase));
      }
    }
    rankRsiNow();
  });
  push();
}
async function pollWrap() {
  await job('wrap', async () => { state.wrap = await fetchWrap(); Object.assign(names, wrapNames(state.wrap), NAMES); });
  push();
}
async function pollMovers() {
  await job('movers', async () => { state.movers = { ...await fetchMovers(), n500: state.movers.n500 || null }; });
  push();
}
async function pollEquities() {
  await job('equities', async () => {
    const eq = await fetchEquities();
    equities.clear();
    for (const s of eq) equities.set(s.symbol, s);
    equitiesAt = Date.now();
    state.active = mostActive(eq);
    rankRsiNow();
    if (!n500Set) n500Set = new Set((await fetchNifty500()).map(s => s.symbol));
    state.movers = { ...state.movers, n500: n500Movers(eq, n500Set) };
  });
  push();
}
async function pollHistory() {
  await job('history', async () => { state.history = { ...await fetchHistory(state.history), SENSEX: state.history.SENSEX || [] }; });
  push('history');
}
const every = (fn, ms) => { fn(); setInterval(fn, ms); };

// ---------- watchlist helpers ----------
const quoteCache = new Map(), sparkCache = new Map();
async function quote(sym) {
  const fresh = Date.now() - equitiesAt < 4 * 60e3 && equities.get(sym);
  if (fresh && !status().open) return fresh;
  const c = quoteCache.get(sym);
  if (c && Date.now() - c.at < 45e3) return c.q;
  const r = await call(LIVE, 'cm_get_stock_quote', { symbol: sym });
  if (!r.stock) throw new Error('not found');
  quoteCache.set(sym, { at: Date.now(), q: r.stock });
  return r.stock;
}
async function spark(sym) {
  const c = sparkCache.get(sym);
  if (c && Date.now() - c.at < 6 * 3600e3) return c.v;
  const v = await fetchStockSpark(sym);
  sparkCache.set(sym, { at: Date.now(), v });
  return v;
}
async function search(q) {
  const out = rankSearch(q, new Set(equities.keys()), names, s => equities.get(s)?.value || 0);
  if (out.length || !/^[A-Za-z0-9&-]{1,20}$/.test(q.trim())) return out;
  // equities sweep not loaded yet, or an unusual symbol: ask NSE directly
  const r = await call(LIVE, 'cm_get_equity_stocks', { limit: 8, symbolFilter: q.trim().toUpperCase() }).catch(() => ({}));
  return (r.stocks || []).filter(s => s.series === 'EQ').map(s => ({ symbol: s.symbol, name: names[s.symbol] || null }));
}

// ---------- HTTP ----------
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const SYM = /^[A-Z0-9&\-]{1,20}$/;
const FILES = { '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/shared.js': ['shared.js', 'text/javascript; charset=utf-8'] };

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`event: history\ndata: ${JSON.stringify(payload('history'))}\n\n`);
      res.write(`event: state\ndata: ${JSON.stringify(payload('state'))}\n\n`);
      clients.add(res);
      const ka = setInterval(() => res.write(': ka\n\n'), 25e3);
      req.on('close', () => { clearInterval(ka); clients.delete(res); });
      return;
    }
    if (u.pathname === '/api/quotes') {
      const syms = (u.searchParams.get('s') || '').toUpperCase().split(',').filter(s => SYM.test(s)).slice(0, 30);
      const out = await Promise.all(syms.map(async s => {
        try {
          const [q, sp] = await Promise.all([quote(s), spark(s).catch(() => ({ closes: [], vols: [] }))]);
          return { symbol: s, ltp: q.lastTradedPrice, change: q.perChange, spark: sp.closes,
            volume: q.volume ?? null, value: q.value ?? null, avgVol: avgVolume(sp.vols, nseDate(state.indicesTs)) };
        } catch (e) { return { symbol: s, error: String(e.message) }; }
      }));
      return json(res, 200, out);
    }
    if (u.pathname === '/api/search') return json(res, 200, await search(u.searchParams.get('q') || ''));
    const f = FILES[u.pathname];
    if (f) {
      res.writeHead(200, { 'Content-Type': f[1], 'Cache-Control': 'no-cache' });
      return res.end(await fs.readFile(path.join(DIR, 'public', f[0])));
    }
    res.writeHead(404); res.end('Not found');
  } catch (e) { json(res, 500, { error: String(e.message || e) }); }
}).listen(PORT, () => {
  console.log(`NSE Pulse running at http://localhost:${PORT}`);
  every(pollIndices, 60e3);
  every(pollSensex, 60e3);
  every(pollWorld, 60e3);
  every(pollFpi, 30 * 60e3); // NSDL publishes once a day
  every(pollGift, 60e3);
  every(pollOptions, 3 * 60e3); // NSE's option chain page refreshes about every 3 minutes      // GIFT Nifty trades ~21 h a day on NSE IX
  setTimeout(() => every(pollRsi, 30 * 60e3), 20e3); // after the first equities sweep
  setTimeout(() => every(pollFund, 20 * 60e3), 60e3);
  setTimeout(() => every(pollPromo, 30 * 60e3), 40e3);
  every(pollWrap, 60e3);
  every(pollMovers, 120e3);
  every(pollEquities, 180e3);
  every(pollHistory, 6 * 3600e3);
  setInterval(() => push(), 15e3); // keep market status / clocks fresh
});
