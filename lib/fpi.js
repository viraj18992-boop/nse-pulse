// FPI (foreign portfolio investor) flows from NSDL's "Daily Trends in FPI Investments" report.
// NSDL publishes one reporting date per day; values are ₹ crore unless noted.
export const FPI_URL = 'https://www.fpi.nsdl.co.in/web/Reports/Latest.aspx';

const MON = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
const isoDate = s => { const m = /^(\d{2})-(\w{3})-(\d{4})$/.exec(s || ''); return m && MON[m[2]] ? `${m[3]}-${MON[m[2]]}-${m[1]}` : null; };
const num = s => { const t = String(s).replace(/[,\s]|Rs\.?/g, ''); const neg = /^\(.*\)$/.test(t); const v = parseFloat(t.replace(/[()]/g, '')); return isNaN(v) ? null : neg ? -v : v; };
const clean = s => s.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

/** Parse the report HTML into { date, usdInr, categories: [{name, buy, sell, net, netUsd, routes: [...] }], total } */
export function parseFpi(html) {
  const start = html.indexOf('id="rpt"');
  if (start < 0) throw new Error('FPI report table not found');
  const rows = [...html.slice(start).matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)]
    .map(m => [...m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(c => clean(c[1])));
  let date = null, usdInr = null, cur = null, total = null;
  const categories = [];
  for (const r of rows) {
    if (!r.length) continue;
    let c = r;
    if (isoDate(c[0])) { // first data row: date, category, route, buy, sell, net, net $, conversion
      date = isoDate(c[0]); usdInr = num(c[7]); c = c.slice(1, 7);
    }
    if (c[0] === 'Total' && c.length >= 5) { total = { buy: num(c[1]), sell: num(c[2]), net: num(c[3]), netUsd: num(c[4]) }; break; }
    if (!date) continue;
    if (c.length === 6 && num(c[2]) != null) { cur = { name: c[0], routes: [] }; categories.push(cur); c = c.slice(1); }
    if (!cur || c.length !== 5 || num(c[1]) == null) continue;
    const vals = { buy: num(c[1]), sell: num(c[2]), net: num(c[3]), netUsd: num(c[4]) };
    if (c[0] === 'Sub-total') Object.assign(cur, vals);
    else cur.routes.push({ route: c[0], ...vals });
  }
  if (!date || !total || !categories.length) throw new Error('FPI report layout not recognised');
  return { date, usdInr, categories, total };
}

export async function fetchFpi() {
  const r = await fetch(FPI_URL, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`FPI (NSDL): HTTP ${r.status}`);
  return { ...parseFpi(await r.text()), fetchedAt: Date.now(), source: 'NSDL' };
}

/** Keep one entry per reporting date (newest last), at most `keep` days, for the daily trend bars. */
export function addFpiDay(days = [], fpi, keep = 30) {
  if (!fpi?.date) return days;
  const eq = fpi.categories.find(c => c.name === 'Equity');
  const entry = { date: fpi.date, equity: eq?.net ?? null, total: fpi.total.net };
  return [...days.filter(d => d.date !== fpi.date), entry].sort((a, b) => a.date.localeCompare(b.date)).slice(-keep);
}
