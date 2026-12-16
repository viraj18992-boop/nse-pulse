// Golden crossovers in NIFTY 500: the 50-day simple moving average crossing above the 200-day.
//
// Needs ~1 year of daily closes per stock. NSE history comes in 3-month chunks, so the first build is about
// 4 calls per stock; after that, each new trading day is appended from the previous close in the all-stocks feed,
// and each stock is re-fetched about weekly. Calls are paced and stop at the first 403 (NSE blocks bursts).
//
// Bhavcopy prices are unadjusted. On a split/bonus ex-date NSE's previous close is the adjusted one, so
// prevClose / prior day's close gives the adjustment factor, which is applied to all earlier closes.
// ADJ_V marks closes built with the current adjustment rule; older entries are re-fetched once.
import { HIST, call } from './nse.js';

const NEED = 235;          // 200-day average plus a 30-session window to look for the cross
export const WINDOW = 30;  // a "recent" golden cross happened within this many sessions
const STALE_MS = 7 * 24 * 3600e3;
const ADJ_V = 2;
const VOLS = 21;           // daily volumes kept per stock: 20 for the average, plus the current day
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Adjusted closes [[date, close], ...] ascending, from bhavcopy rows (with prevClose). */
export function adjustedCloses(rows) {
  const r = [...new Map(rows.filter(d => d.close != null && (!d.series || d.series === 'EQ')).map(d => [d.date, d])).values()]
    .sort((a, b) => a.date < b.date ? -1 : 1);
  const out = new Array(r.length);
  let f = 1;
  for (let i = r.length - 1; i >= 0; i--) {
    out[i] = [r[i].date, +(r[i].close * f).toFixed(2)];
    const pc = r[i].prevClose, prior = r[i - 1]?.close;
    // split/bonus: NSE lowers the previous close sharply (a 1:10 bonus is -9%). Smaller or upward gaps are data quirks, not actions.
    if (i > 0 && pc > 0 && prior > 0 && pc / prior < 0.95) f *= pc / prior;
  }
  return out;
}

async function fetchCloses(symbol, budget) {
  const rows = [];
  let end = 'today', calls = 0;
  while (calls < 5 && budget() > 0) {
    calls++;
    const r = await call(HIST, 'get_stock_history', { symbol, months: 3, endDate: end });
    const d = r.data || [];
    if (!d.length) break;
    rows.push(...d);
    if (rows.length >= NEED + 5) break;
    const first = d.reduce((m, x) => x.date < m ? x.date : m, d[0].date);
    const next = r.next_end_date || r.nextEndDate || new Date(Date.parse(first) - 864e5).toISOString().slice(0, 10);
    if (next >= end && end !== 'today') break;
    end = next;
  }
  const days = [...new Map(rows.filter(d => d.volume != null && (!d.series || d.series === 'EQ')).map(d => [d.date, d.volume])).entries()]
    .sort((a, b) => a[0] < b[0] ? -1 : 1).slice(-VOLS);
  return { closes: adjustedCloses(rows), vols: days, calls };
}

/** Fill in missing stocks and refresh stale ones. Returns { base, calls, blocked, missing }. */
export async function refreshCross(prev, list, { maxCalls = 600, concurrency = 2, gapMs = 400 } = {}) {
  const stocks = {};
  for (const s of list) if (prev?.stocks?.[s.symbol]) stocks[s.symbol] = { ...prev.stocks[s.symbol], n: s.name, i: s.industry };
  const now = Date.now();
  const todo = list.filter(s => !stocks[s.symbol] || stocks[s.symbol].av !== ADJ_V || now - (stocks[s.symbol].t || 0) > STALE_MS)
    .sort((a, b) => (stocks[a.symbol]?.t || 0) - (stocks[b.symbol]?.t || 0));
  let calls = 0, blocked = false;
  const budget = () => blocked ? 0 : maxCalls - calls;
  for (let i = 0; i < todo.length && budget() >= 5; i += concurrency) {
    await Promise.all(todo.slice(i, i + concurrency).map(async s => {
      try {
        const { closes, vols, calls: c } = await fetchCloses(s.symbol, () => budget());
        calls += c;
        if (closes.length) stocks[s.symbol] = { d: closes.at(-1)[0], cl: closes.slice(-NEED).map(x => x[1]), n: s.name, i: s.industry, t: now, av: ADJ_V,
          ...(vols.length ? { vo: vols.map(v => v[1]), vd: vols.at(-1)[0] } : {}) };
      } catch (e) { calls++; if (/HTTP 403|HTTP 429/.test(e.message)) blocked = true; }
    }));
    await sleep(gapMs);
  }
  // stocks saved before volumes were kept: one 3-month call each fills in their 20-day volumes
  const noVol = Object.keys(stocks).filter(sym => !stocks[sym].vo);
  for (let i = 0; i < noVol.length && budget() > 0; i += concurrency) {
    await Promise.all(noVol.slice(i, i + concurrency).map(async sym => {
      try {
        calls++;
        const r = await call(HIST, 'get_stock_history', { symbol: sym, months: 3, endDate: 'today' });
        const v = [...new Map((r.data || []).filter(d => d.volume != null && (!d.series || d.series === 'EQ')).map(d => [d.date, d.volume])).entries()]
          .sort((x, y) => x[0] < y[0] ? -1 : 1).slice(-VOLS);
        if (v.length) Object.assign(stocks[sym], { vo: v.map(x => x[1]), vd: v.at(-1)[0] });
      } catch (e) { if (/HTTP 403|HTTP 429/.test(e.message)) blocked = true; }
    }));
    await sleep(gapMs);
  }
  return { base: { stocks }, calls, blocked, missing: list.length - Object.keys(stocks).length };
}

/**
 * Append the previous trading day's close (from the live all-stocks feed) to stocks that are exactly one session behind.
 * Stocks further behind are marked stale so the next refresh re-fetches them. days: ascending trading dates.
 */
export function rollCross(base, prevClose, days, prevDay) {
  if (!base?.stocks || !prevDay) return base;
  const k = days.indexOf(prevDay);
  for (const [sym, b] of Object.entries(base.stocks)) {
    if (b.d >= prevDay) continue;
    const pc = prevClose(sym);
    if (pc != null && k > 0 && b.d === days[k - 1]) {
      b.cl = [...b.cl, pc].slice(-NEED); b.d = prevDay;
      // the day's final volume, noted from a closed-market snapshot of that day (see noteVolumes)
      if (b.vo && b.vq?.[0] === prevDay && b.vd === days[k - 1]) { b.vo = [...b.vo, b.vq[1]].slice(-VOLS); b.vd = prevDay; }
    }
    else b.t = 0;
  }
  return base;
}

/**
 * Stocks whose 50-day SMA crossed above the 200-day within the last WINDOW sessions and is still above,
 * most recent first. The latest price counts as today's close while the market is trading.
 * days: ascending trading dates (for the date of the cross).
 */
export function rankCross(base, live, dataDate, days = [], n = 5) {
  const rows = [], drows = [];
  let count = 0, above = 0;
  const cal = dataDate && days.at(-1) !== dataDate ? [...days.filter(d => d < dataDate), dataDate] : days;
  for (const [sym, b] of Object.entries(base?.stocks || {})) {
    const q = live(sym);
    const cl = q?.ltp != null && dataDate && b.d < dataDate ? [...b.cl, q.ltp] : b.cl;
    const len = cl.length;
    if (len < 200 + WINDOW + 1) continue;
    count++;
    const pre = [0]; for (const c of cl) pre.push(pre.at(-1) + c);
    const sma = (j, p) => (pre[j + 1] - pre[j + 1 - p]) / p;
    const diff = j => sma(j, 50) - sma(j, 200);
    if (diff(len - 1) > 0) above++;
    let up = -1, down = -1;
    for (let j = len - WINDOW; j < len; j++) {
      if (diff(j) > 0 && diff(j - 1) <= 0) up = j;
      if (diff(j) < 0 && diff(j - 1) >= 0) down = j;
    }
    // golden: crossed above within the window and still above; death: crossed below and still below
    const golden = up >= 0 && diff(len - 1) > 0, dead = down >= 0 && diff(len - 1) < 0;
    if (!golden && !dead) continue;
    const s50 = sma(len - 1, 50), s200 = sma(len - 1, 200), ago = len - 1 - (golden ? up : down);
    (golden ? rows : drows).push({
      symbol: sym, name: b.n, industry: b.i, ltp: cl.at(-1), change: q?.change ?? null,
      sma50: +s50.toFixed(2), sma200: +s200.toFixed(2), gap: +((s50 / s200 - 1) * 100).toFixed(2),
      ago, date: cal[cal.length - 1 - ago] || null,
      vs50: +((cl.at(-1) / s50 - 1) * 100).toFixed(2),
    });
  }
  rows.sort((a, b) => a.ago - b.ago || b.gap - a.gap);
  drows.sort((a, b) => a.ago - b.ago || a.gap - b.gap);
  return { asOf: dataDate, window: WINDOW, count, recent: rows.length, death: drows.length, above,
    top: rows.slice(0, n), deathTop: drows.slice(0, n) };
}

/** While the market is closed the all-stocks feed holds final volumes for dataDate: keep them for rollCross to append. */
export function noteVolumes(base, volume, dataDate) {
  if (!base?.stocks || !dataDate) return;
  for (const [sym, b] of Object.entries(base.stocks)) {
    const v = volume(sym);
    if (b.vo && b.vd < dataDate && v > 0) b.vq = [dataDate, v];
  }
}

/** 20-session average daily volume per stock, not counting dataDate itself. { SYMBOL: shares } */
export function avgVolumes(base, dataDate) {
  const out = {};
  for (const [sym, b] of Object.entries(base?.stocks || {})) {
    if (!b.vo) continue;
    const v = (b.vd === dataDate ? b.vo.slice(0, -1) : b.vo).slice(-20);
    if (v.length >= 10) out[sym] = Math.round(v.reduce((a, x) => a + x, 0) / v.length);
  }
  return out;
}
