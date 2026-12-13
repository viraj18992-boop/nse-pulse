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
      .then(r => [live, (r.data || []).map(d => [d.date, d.close, d.open, d.high, d.low])])
      .catch(e => { console.error('[history]', hist, e.message); return [live, prev[live] || []]; })));
  return Object.fromEntries(res);
}

export async function fetchStockSpark(sym) {
  const r = await call(HIST, 'get_stock_history', { symbol: sym, months: 1, endDate: 'today' });
  return (r.data || []).map(d => d.close).filter(x => x != null);
}

/** Append a NIFTY 50 reading to the intraday points (adds the 09:15 open first). */
export function addIntradayPoint(points, n50, ts) {
  const t = n50?.timeVal || ts;
  if (!n50 || !t || (points.length && points[points.length - 1][0] === t)) return false;
  if (!points.length && n50.open) points.push([t.replace(/\d{2}:\d{2}(:\d{2})?$/, '09:15'), n50.open]);
  points.push([t, n50.last]);
  return true;
}
