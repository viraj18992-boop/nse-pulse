// NSE data collection over the public NSE MCP servers (stateless streamable HTTP).
export const LIVE = 'https://mcp.nseindia.in/cmmkt/mcp';
export const HIST = 'https://mcp.nseindia.in/bhavcopy/cm/mcp';

// Index strip: live name -> historical (bhavcopy) name
export const TICKERS = [
  ['NIFTY 50', 'Nifty 50'], ['NIFTY BANK', 'Nifty Bank'], ['NIFTY NEXT 50', 'Nifty Next 50'],
  ['NIFTY IT', 'Nifty IT'], ['NIFTY MIDCAP 100', 'Nifty Midcap 100'], ['INDIA VIX', 'India VIX'],
];
export const SECTORS = ['NIFTY BANK', 'NIFTY AUTO', 'NIFTY FIN SERVICE', 'NIFTY METAL', 'NIFTY OIL AND GAS', 'NIFTY REALTY',
  'NIFTY PSU BANK', 'NIFTY PVT BANK', 'NIFTY IT', 'NIFTY FMCG', 'NIFTY PHARMA', 'NIFTY MEDIA',
  'NIFTY HEALTHCARE', 'NIFTY CONSR DURBL', 'NIFTY CHEMICALS', 'NIFTY CEMENT'];

let rid = 0;
export async function call(url, name, args = {}) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args } }),
    signal: AbortSignal.timeout(25000),
  });
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  let txt = await r.text();
  if ((r.headers.get('content-type') || '').includes('event-stream'))
    txt = txt.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5)).pop() || '{}';
  const j = JSON.parse(txt);
  if (j.error) throw new Error(`${name}: ${j.error.message}`);
  const t = j.result?.content?.[0]?.text ?? '';
  if (j.result?.isError) throw new Error(`${name}: ${t.slice(0, 200)}`);
  try { return JSON.parse(t); } catch { throw new Error(`${name}: ${t.slice(0, 200)}`); }
}

/** Dashboard indices plus the NIFTY 50 entry and the NSE timestamp. */
export async function fetchIndices() {
  const r = await call(LIVE, 'cm_get_live_indices', { group: '', nameFilter: '' });
  const all = Object.values(r.indices || {}).flat();
  return {
    indices: all.filter(i => TICKERS.some(t => t[0] === i.indexName) || SECTORS.includes(i.indexName)),
    nifty: all.find(i => i.indexName === 'NIFTY 50'),
    ts: r.nseTimestamp,
  };
}

export const fetchWrap = () => call(LIVE, 'cm_get_market_wrap');

export async function fetchMovers() {
  const [nifty, all] = await Promise.all([
    call(LIVE, 'nse_get_market_movers', { indexName: 'NIFTY', limit: 8 }),
    call(LIVE, 'nse_get_market_movers', { indexName: '', limit: 8 }),
  ]);
  return { nifty, all };
}

/**
 * Top gainers / losers among NIFTY 500 members, from the all-stocks sweep, in the same shape as the movers tool
 * ({ gainers: [{ symbol, ltp, perChange, turnover }], losers: [...] }). members: Set of symbols.
 */
export function n500Movers(eq, members, n = 8) {
  const rows = (eq || []).filter(s => members.has(s.symbol) && s.perChange != null && s.lastTradedPrice != null)
    .map(s => ({ symbol: s.symbol, ltp: s.lastTradedPrice, perChange: s.perChange, turnover: s.value != null ? `${Number(s.value).toLocaleString('en-IN', { maximumFractionDigits: 2 })} Cr` : null }));
  if (rows.length < 50) return null; // sweep incomplete
  rows.sort((a, b) => b.perChange - a.perChange);
  return { gainers: rows.slice(0, n), losers: rows.slice(-n).reverse(), count: rows.length };
}

/** Every mainboard (EQ series) stock, swept A–Z because the tool returns at most 500 per call. */
export async function fetchEquities() {
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  const out = [];
  for (let i = 0; i < letters.length; i += 4) {
    const batch = await Promise.all(letters.slice(i, i + 4).map(l =>
      call(LIVE, 'cm_get_equity_stocks', { limit: 500, symbolFilter: l }).catch(() => ({ stocks: [] }))));
    for (const b of batch) out.push(...(b.stocks || []));
  }
  const eq = out.filter(s => s.series === 'EQ');
  if (!eq.length) throw new Error('no equity data returned');
  return eq;
}

export function mostActive(eq) {
  const pick = s => ({ symbol: s.symbol, ltp: s.lastTradedPrice, change: s.perChange, volume: s.volume,
    value: s.value, low: s.lowPrice, high: s.highPrice });
  return {
    byValue: [...eq].sort((a, b) => b.value - a.value).slice(0, 8).map(pick),
    byVolume: [...eq].sort((a, b) => b.volume - a.volume).slice(0, 8).map(pick),
  };
}

/** 12 months of daily [date, close, open, high, low] per ticker; keeps `prev` for any index that fails. */
export async function fetchHistory(prev = {}) {
  const res = await Promise.all(TICKERS.map(([live, hist]) =>
    call(HIST, 'get_index_history', { indexName: hist, months: 12, endDate: 'today' })
      .then(r => [live, (r.data || []).map(d => [d.date, d.close, d.open, d.high, d.low, d.volume ?? null, d.turnoverCr ?? null])])
      .catch(e => { console.error('[history]', hist, e.message); return [live, prev[live] || []]; })));
  return Object.fromEntries(res);
}

export async function fetchStockSpark(sym) {
  const r = await call(HIST, 'get_stock_history', { symbol: sym, months: 2, endDate: 'today' });
  const rows = (r.data || []).filter(d => !d.series || d.series === 'EQ').sort((a, b) => a.date < b.date ? -1 : 1);
  return {
    closes: rows.slice(-22).map(d => d.close).filter(x => x != null),
    vols: rows.filter(d => d.volume != null).map(d => [d.date, d.volume]).slice(-21),
  };
}

/** 20-session average daily volume from [[date, volume], ...], not counting dataDate itself. */
export function avgVolume(vols, dataDate) {
  const v = vols.filter(x => x[0] !== dataDate).slice(-20).map(x => x[1]);
  return v.length >= 10 ? Math.round(v.reduce((a, x) => a + x, 0) / v.length) : null;
}

/**
 * SENSEX (a BSE index, not on the NSE servers) from Yahoo Finance's unofficial chart API.
 * One call gives the live quote and a year of daily bars. Unofficial: it can change or block without notice.
 * Returns { index: {indexName:'SENSEX', ...same fields as NSE live indices}, history: [[date, close, open, high, low], ...] }.
 */
export const fetchSensex = () => fetchYahooIndex('^BSESN', 'SENSEX');

/** Dow Jones, Nasdaq Composite, Brent crude (US$/barrel) and gold and silver (US$/troy oz), copper (US$/lb) front-month futures, rupees per US dollar, and Bitcoin in US$; same source and shape as SENSEX. */
export async function fetchWorld() {
  const out = await Promise.allSettled([fetchYahooIndex('^DJI', 'DOW JONES'), fetchYahooIndex('^IXIC', 'NASDAQ'),
    fetchYahooIndex('BZ=F', 'BRENT CRUDE'), fetchYahooIndex('GC=F', 'GOLD'),
    fetchYahooIndex('SI=F', 'SILVER'), fetchYahooIndex('HG=F', 'COPPER'),
    fetchYahooIndex('USDINR=X', 'USD/INR'), fetchYahooIndex('BTC-USD', 'BITCOIN')]);
  const ok = out.filter(o => o.status === 'fulfilled').map(o => o.value);
  if (!ok.length) throw out[0].reason;
  return ok;
}

export async function fetchYahooIndex(symbol, name) {
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1y&interval=1d`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' },
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`${name} (Yahoo): HTTP ${r.status}`);
  const res = (await r.json())?.chart?.result?.[0];
  const m = res?.meta, q = res?.indicators?.quote?.[0], ts = res?.timestamp || [];
  if (!m?.regularMarketPrice || !q) throw new Error(`${name} (Yahoo): unexpected response`);
  const off = m.gmtoffset ?? 19800; // the exchange's own timezone, so a US session keeps its US date
  const day = t => new Date((t + off) * 1000).toISOString().slice(0, 10);
  const r2 = v => v == null ? v : Math.round(v * 100) / 100;
  // Yahoo's own change fields use a different reference; change is computed from the daily bars instead
  const history = ts.map((t, i) => [day(t), r2(q.close[i]), r2(q.open[i]), r2(q.high[i]), r2(q.low[i])]).filter(b => b[1] != null);
  const today = day(m.regularMarketTime), lastBar = history[history.length - 1];
  const barIsToday = lastBar?.[0] === today;
  const prevBar = history[history.length - (barIsToday ? 2 : 1)];
  const last = m.regularMarketPrice, previousClose = prevBar?.[1] ?? m.chartPreviousClose;
  const change = last - previousClose;
  const t = new Date((m.regularMarketTime + 5.5 * 3600) * 1000); // shown in IST
  const timeVal = `${String(t.getUTCDate()).padStart(2, '0')}-${t.toUTCString().slice(8, 11)}-${t.getUTCFullYear()} ${t.toISOString().slice(11, 16)}`;
  return {
    index: {
      indexName: name, last, previousClose, change: +change.toFixed(2), percChange: +(change / previousClose * 100).toFixed(2),
      open: barIsToday ? lastBar[2] : undefined, high: m.regularMarketDayHigh ?? (barIsToday ? lastBar[3] : undefined),
      low: m.regularMarketDayLow ?? (barIsToday ? lastBar[4] : undefined), timeVal, session: today, source: 'Yahoo Finance',
    },
    history,
  };
}

/** Append a NIFTY 50 reading to the intraday points (adds the 09:15 open first). */
export function addIntradayPoint(points, n50, ts) {
  const t = n50?.timeVal || ts;
  if (!n50 || !t || (points.length && points[points.length - 1][0] === t)) return false;
  if (!points.length && n50.open) points.push([t.replace(/\d{2}:\d{2}(:\d{2})?$/, '09:15'), n50.open]);
  points.push([t, n50.last]);
  return true;
}
