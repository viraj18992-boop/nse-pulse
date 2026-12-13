// Shared by the Node server, the GitHub Pages snapshot builder and the browser.

const MON = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
/** "11-Dec-2026 15:40:00" -> "2026-12-11" */
export const nseDate = ts => { const m = /^(\d{2})-(\w{3})-(\d{4})/.exec(ts || ''); return m ? `${m[3]}-${MON[m[2]]}-${m[1]}` : null; };
export const istNow = (now = Date.now()) => new Date(now + 5.5 * 3600e3); // read with getUTC*
export const istDate = d => d.toISOString().slice(0, 10);

/** Market session from the IST clock; a weekday with no fresh NSE data after 09:20 is treated as a holiday. */
export function marketStatus(indicesTs, now = Date.now()) {
  const n = istNow(now), day = n.getUTCDay(), mins = n.getUTCHours() * 60 + n.getUTCMinutes();
  const dataDay = nseDate(indicesTs);
  const weekday = day >= 1 && day <= 5;
  const holiday = weekday && mins >= 9 * 60 + 20 && dataDay && dataDay !== istDate(n);
  if (!weekday || holiday) return { open: false, label: 'Market Closed' };
  if (mins >= 9 * 60 && mins < 9 * 60 + 15) return { open: false, label: 'Pre-open' };
  if (mins >= 9 * 60 + 15 && mins <= 15 * 60 + 30) return { open: true, label: 'Market Open' };
  return { open: false, label: 'Market Closed' };
}

const squash = s => s.toUpperCase().replace(/[^A-Z0-9&]/g, '');
/**
 * Rank symbols for a query that may be a symbol or a company name.
 * symbols: iterable of valid symbols (empty = accept names list), names: {SYMBOL: name}, traded: symbol -> traded value.
 */
export function rankSearch(raw, symbols, names, traded = () => 0, limit = 8) {
  const q = String(raw).toUpperCase().replace(/\s+/g, ' ').trim();
  if (!q || q.length > 40 || !/^[A-Z0-9&.\-' ()]+$/.test(q)) return [];
  const qc = squash(q);
  if (!qc) return [];
  const set = symbols instanceof Set ? symbols : new Set(symbols);
  const known = s => !set.size || set.has(s);
  const ranked = new Map(); // symbol -> rank (lower is better)
  const add = (s, r) => { if (known(s) && !(ranked.get(s) <= r)) ranked.set(s, r); };
  for (const s of set.size ? set : Object.keys(names)) {
    if (s === qc) add(s, 0);
    else if (s.startsWith(qc)) add(s, 2);
    else if (qc.length >= 3 && s.includes(qc)) add(s, 4);
  }
  for (const [s, n] of Object.entries(names)) {
    const nu = n.toUpperCase(), nc = squash(n);
    if (nu.startsWith(q) || nc.startsWith(qc)) add(s, 1);
    else if (nu.includes(' ' + q) || nu.includes('(' + q) || (qc.length >= 4 && nc.includes(qc))) add(s, 3);
  }
  return [...ranked].sort((a, b) => a[1] - b[1] || traded(b[0]) - traded(a[0])).slice(0, limit)
    .map(([symbol]) => ({ symbol, name: names[symbol] || null }));
}

/** Pull symbol -> company name pairs out of a market wrap. */
export function wrapNames(w) {
  const out = {};
  for (const s of [...(w?.niftyMovers?.gainers || []), ...(w?.niftyMovers?.losers || []), ...(w?.mostActive?.byValue || []),
    ...(w?.mostActive?.byVolume || []), ...(w?.fiftyTwoWeek?.highs || []), ...(w?.fiftyTwoWeek?.lows || [])])
    if (s.symbol && s.name) out[s.symbol] = s.name;
  return out;
}
