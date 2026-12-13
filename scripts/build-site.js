// Builds the static GitHub Pages site into ./site: the dashboard page plus one data.json snapshot.
// Run by .github/workflows/pages.yml on a schedule. PAGES_URL (the live site) lets the
// intraday NIFTY line carry over from the previous snapshot without committing data to git.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAMES } from '../names.js';
import { fetchSensex, fetchIndices, fetchWrap, fetchMovers, fetchEquities, mostActive, fetchHistory, addIntradayPoint } from '../lib/nse.js';
import { nseDate, marketStatus, wrapNames } from '../public/shared.js';
import { fetchFpi, addFpiDay } from '../lib/fpi.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'site');

async function previous() {
  const base = process.env.PAGES_URL;
  if (!base) return null;
  try {
    const r = await fetch(new URL('data.json', base.endsWith('/') ? base : base + '/'), { signal: AbortSignal.timeout(15000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

const errors = {};
const attempt = async (name, fn, fallback) => {
  try { return await fn(); } catch (e) { errors[name] = String(e.message || e); console.error(`[${name}]`, errors[name]); return fallback; }
};

const prev = await previous();
const ps = prev?.state || {};
const prevSensex = (ps.indices || []).find(i => i.indexName === 'SENSEX');
const [sensex, idx, wrap, movers, eq, history] = await Promise.all([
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

const indicesTs = idx?.ts || ps.indicesTs || null;
const date = nseDate(indicesTs);
const intraday = ps.intraday?.date === date ? ps.intraday : { date, points: [] };
if (idx && marketStatus(indicesTs).open) addIntradayPoint(intraday.points, idx.nifty, idx.ts);

const equities = eq
  ? eq.map(s => [s.symbol, s.lastTradedPrice, s.perChange, s.volume, +Number(s.value).toFixed(2), s.lowPrice, s.highPrice])
  : prev?.equities || [];

const data = {
  generatedAt: Date.now(),
  state: {
    indices: [...(idx?.indices || (ps.indices || []).filter(i => i.indexName !== 'SENSEX')), ...(sensex ? [sensex.index] : [])],
    indicesTs, wrap, movers,
    active: eq ? mostActive(eq) : ps.active || { byValue: [], byVolume: [] },
    intraday, fpi, errors,
  },
  history: { ...history, ...(sensex ? { SENSEX: sensex.history } : {}) },
  equities,
  names: { ...(prev?.names || {}), ...(wrap ? wrapNames(wrap) : {}), ...NAMES },
};

await fs.rm(OUT, { recursive: true, force: true });
await fs.mkdir(OUT, { recursive: true });
const html = await fs.readFile(path.join(ROOT, 'public', 'index.html'), 'utf8');
await fs.writeFile(path.join(OUT, 'index.html'), html.replace('</head>', '<script>window.NSE_STATIC = true</script>\n</head>'));
await fs.copyFile(path.join(ROOT, 'public', 'shared.js'), path.join(OUT, 'shared.js'));
await fs.writeFile(path.join(OUT, 'data.json'), JSON.stringify(data));
await fs.writeFile(path.join(OUT, '.nojekyll'), '');
console.log(`Built site/ — NSE data as of ${indicesTs}, ${equities.length} stocks, ${intraday.points.length} intraday points` +
  (Object.keys(errors).length ? `, errors: ${Object.keys(errors).join(', ')}` : ''));
