// Builds the static GitHub Pages site into ./site: the dashboard page plus one data.json snapshot.
// Run by .github/workflows/pages.yml on a schedule. PAGES_URL (the live site) lets the
// intraday NIFTY line carry over from the previous snapshot without committing data to git.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAMES } from '../names.js';
import { n500Movers, fetchSensex, fetchWorld, fetchIndices, fetchWrap, fetchMovers, fetchEquities, mostActive, fetchHistory, addIntradayPoint } from '../lib/nse.js';
import { nseDate, marketStatus, wrapNames } from '../public/shared.js';
import { fetchFpi, addFpiDay } from '../lib/fpi.js';
import { fetchGift, addGiftPoint } from '../lib/gift.js';
import { fetchOptionChain } from '../lib/optchain.js';
import { fetchNifty50, refreshFund, rankFii, rankGrowth } from '../lib/fund.js';
import { refreshPromo, rankPromo, withSeed } from '../lib/promo.js';
const T0 = Date.now(); // the build job has a time limit: slow refreshes stop with time to spare
import { fetchNifty500, refreshBase, rollBase, rankRsi, prevTradingDay } from '../lib/rsi500.js';
import { refreshCross, rollCross, rankCross, noteVolumes, avgVolumes } from '../lib/cross500.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'site');

/** A JSON file from the currently published site (PAGES_URL), or from ./site when testing locally. */
async function previous(file) {
  const base = process.env.PAGES_URL;
  if (!base) return fs.readFile(path.join(OUT, file), 'utf8').then(JSON.parse).catch(() => null);
  try {
    const r = await fetch(new URL(file, base.endsWith('/') ? base : base + '/'), { signal: AbortSignal.timeout(15000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

const errors = {};
const attempt = async (name, fn, fallback) => {
  try { return await fn(); } catch (e) { errors[name] = String(e.message || e); console.error(`[${name}]`, errors[name]); return fallback; }
};

const prev = await previous('data.json');
const prevRsiBase = await previous('rsi-base.json');
const prevCrossBase = await previous('cross-base.json');
const prevFundBase = await previous('fund-base.json');
const prevPromoBase = await withSeed(await previous('promo-base.json'));
const ps = prev?.state || {};
const prevSensex = (ps.indices || []).find(i => i.indexName === 'SENSEX');
const prevWorld = (ps.world || []).map(i => ({ index: i, history: prev?.history?.[i.indexName] || [] }));
const [world, sensex, idx, wrap, movers, eq, history] = await Promise.all([
  attempt('world', fetchWorld, prevWorld.length ? prevWorld : null),
  attempt('sensex', fetchSensex, prevSensex ? { index: prevSensex, history: prev?.history?.SENSEX || [] } : null),
  attempt('indices', fetchIndices, null),
  attempt('wrap', fetchWrap, ps.wrap || null),
  attempt('movers', fetchMovers, ps.movers || { nifty: null, all: null }),
  attempt('equities', fetchEquities, null),
  attempt('history', () => fetchHistory(prev?.history || {}), prev?.history || {}),
]);
if (!idx && !prev) { console.error('No index data and no previous snapshot — aborting.'); process.exit(1); }

// FPI: NSDL publishes once a day, so refetch at most hourly
const prevFpi = ps.fpi || { latest: null, days: [] };
const fpiFresh = prevFpi.latest && Date.now() - prevFpi.latest.fetchedAt < 60 * 60e3;
const fpiLatest = fpiFresh ? prevFpi.latest : await attempt('fpi', fetchFpi, prevFpi.latest);
const fpi = { latest: fpiLatest, days: addFpiDay(prevFpi.days, fpiLatest) };

// GIFT Nifty from NSE IX (keeps the previous quote if NSE IX is unreachable)
const prevGift = ps.gift || { latest: null, points: [] };
const giftLatest = await attempt('gift', fetchGift, prevGift.latest);
// NIFTY option chain summary from NSE's website (keeps the previous one if NSE blocks the request)
const optchain = await attempt('optchain', fetchOptionChain, ps.optchain || null);
const gift = { latest: giftLatest, points: giftLatest === prevGift.latest ? prevGift.points : addGiftPoint(prevGift.points, giftLatest) };

const indicesTs = idx?.ts || ps.indicesTs || null;
const date = nseDate(indicesTs);
const intraday = ps.intraday?.date === date ? ps.intraday : { date, points: [] };
if (idx && marketStatus(indicesTs).open) addIntradayPoint(intraday.points, idx.nifty, idx.ts);

// NIFTY 500 RSI: history calls only outside market hours, capped per run; otherwise roll the saved base forward
let rsiBase = prevRsiBase, crossBase = prevCrossBase;
const list = await attempt('nifty500', fetchNifty500, null);
if (!marketStatus(indicesTs).open) {
  if (list) {
    const res = await attempt('rsi500', () => refreshBase(prevRsiBase, list, { maxCalls: 500 }), null);
    if (res) { rsiBase = res.base; console.log(`RSI base: ${res.calls} history calls, ${res.missing} stocks still missing${res.blocked ? ', stopped on 403' : ''}`); }
    // golden crossovers need ~1 year per stock (4 calls each): built over a few runs, then kept up to date
    const cx = res?.blocked ? null : await attempt('cross500', () => refreshCross(prevCrossBase, list, { maxCalls: 1000, gapMs: 600 }), null);
    if (cx) { crossBase = cx.base; console.log(`Crossover base: ${cx.calls} history calls, ${cx.missing} stocks still missing${cx.blocked ? ', stopped on 403' : ''}`); }
  }
}
const eqMap = new Map((eq || []).map(s => [s.symbol, s]));
if (rsiBase && eqMap.size) rollBase(rsiBase, s => eqMap.get(s)?.preClosePrice ?? null, prevTradingDay((history || {})['NIFTY 50'], date));
const rsi500 = rsiBase ? rankRsi(rsiBase, s => { const q = eqMap.get(s); return q ? { ltp: q.lastTradedPrice, change: q.perChange } : null; }, date)
  : ps.rsi500 || null;
const tradingDays = ((history || {})['NIFTY 50'] || []).map(b => b[0]);
if (crossBase && eqMap.size && !marketStatus(indicesTs).open) noteVolumes(crossBase, s => eqMap.get(s)?.volume, date);
if (crossBase && eqMap.size) rollCross(crossBase, s => eqMap.get(s)?.preClosePrice ?? null, tradingDays, prevTradingDay((history || {})['NIFTY 50'], date));
// FII holding and quarterly results for every NSE stock (Screener.in): built over several closed-market runs
// promoter open-market trades (NSE insider-trading filings): a file per new filing, so only the first runs are long
let promoBase = prevPromoBase;
if (!marketStatus(indicesTs).open || !prevPromoBase) {
  const pr = await attempt('promo', () => refreshPromo(prevPromoBase, { maxCalls: 900, deadline: Date.now() + 90e3 }), null);
  if (pr) { promoBase = pr.base; console.log(`Promoter filings: ${pr.calls} fetched, ${pr.failed} failed, ${pr.missing} still missing${pr.blocked ? ', stopped: ' + pr.blocked : ''}`); }
}
let fundBase = prevFundBase;
if (!marketStatus(indicesTs).open && eq?.length) {
  const fb = await attempt('fund', () => refreshFund(prevFundBase, eq.map(s => ({ symbol: s.symbol })), { maxCalls: 400, gapMs: 1200, deadline: T0 + 11 * 60e3 }), null);
  if (fb) { fundBase = fb.base; console.log(`Fundamentals: ${fb.done} pages (${fb.calls} calls), ${fb.have} stocks with data, ${fb.missing} not yet fetched${fb.blocked ? ', stopped: ' + fb.blocked : ''}`); }
}
const n50 = await attempt('nifty50', fetchNifty50, null);
const fundScopes = { nifty: n50 ? new Set(n50) : new Set(), n500: list ? new Set(list.map(s => s.symbol)) : new Set(), all: null };
const liveQ = s => { const q = eqMap.get(s); return q ? { ltp: q.lastTradedPrice, change: q.perChange } : null; };
const promo = promoBase ? rankPromo(promoBase, fundScopes, liveQ) : ps.promo || null;
const fiiBuy = fundBase ? { ...rankFii(fundBase, fundScopes, liveQ), stocks: Object.keys(fundBase.stocks || {}).length, universe: eq?.length || null } : ps.fiiBuy || null;
const qGrowth = fundBase ? { ...rankGrowth(fundBase, fundScopes, liveQ), stocks: Object.keys(fundBase.stocks || {}).length, universe: eq?.length || null } : ps.qGrowth || null;

const cross500 = crossBase ? rankCross(crossBase, s => { const q = eqMap.get(s); return q ? { ltp: q.lastTradedPrice, change: q.perChange } : null; }, date, tradingDays)
  : ps.cross500 || null;

const equities = eq
  ?eq.map(s => [s.symbol, s.lastTradedPrice, s.perChange, s.volume, +Number(s.value).toFixed(2), s.lowPrice, s.highPrice])
  : prev?.equities || [];

const data = {
  generatedAt: Date.now(),
  state: {
    world: (world || []).map(w => w.index),
    indices: [...(idx?.indices || (ps.indices || []).filter(i => i.indexName !== 'SENSEX')), ...(sensex ? [sensex.index] : [])],
    indicesTs, wrap,
    movers: { ...movers, n500: eq && list ? n500Movers(eq, new Set(list.map(s => s.symbol))) : ps.movers?.n500 || null },
    active: eq ? mostActive(eq) : ps.active || { byValue: [], byVolume: [] },
    intraday, fpi, gift, optchain, fiiBuy, qGrowth, promo, rsi500, cross500, errors,
  },
  history: { ...history, ...(sensex ? { SENSEX: sensex.history } : {}), ...Object.fromEntries((world || []).map(w => [w.index.indexName, w.history])) },
  equities,
  avgVol: crossBase ? avgVolumes(crossBase, date) : prev?.avgVol || {},
  names: { ...(prev?.names || {}), ...(wrap ? wrapNames(wrap) : {}), ...NAMES },
};

await fs.rm(OUT, { recursive: true, force: true }).catch(() => {});
await fs.mkdir(OUT, { recursive: true });
const html = await fs.readFile(path.join(ROOT, 'public', 'index.html'), 'utf8');
await fs.writeFile(path.join(OUT, 'index.html'), html.replace('</head>', '<script>window.NSE_STATIC = true</script>\n</head>'));
await fs.copyFile(path.join(ROOT, 'public', 'shared.js'), path.join(OUT, 'shared.js'));
await fs.writeFile(path.join(OUT, 'data.json'), JSON.stringify(data));
await fs.writeFile(path.join(OUT, '.nojekyll'), '');
if (rsiBase) await fs.writeFile(path.join(OUT, 'rsi-base.json'), JSON.stringify(rsiBase));
if (crossBase) await fs.writeFile(path.join(OUT, 'cross-base.json'), JSON.stringify(crossBase));
if (promoBase) await fs.writeFile(path.join(OUT, 'promo-base.json'), JSON.stringify(promoBase));
if (fundBase) await fs.writeFile(path.join(OUT, 'fund-base.json'), JSON.stringify(fundBase));
console.log(`Built site/ — NSE data as of ${indicesTs}, ${equities.length} stocks, ${intraday.points.length} intraday points` +
  (Object.keys(errors).length ? `, errors: ${Object.keys(errors).join(', ')}` : ''));
