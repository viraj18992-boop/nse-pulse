// Promoters buying their own company's shares, from insider-trading disclosures on NSE's website (SEBI PIT Reg. 7(2)).
// The list JSON gives one row per filing; the trades themselves are in a small XBRL file per filing, fetched once and kept.
// Not a documented API: needs the cookies the page sets, and can change or block without notice.
import { readFile } from 'node:fs/promises';

const BASE = 'https://www.nseindia.in';
const PAGE = '/companies-listing/corporate-filings-insider-trading';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
export const PROMO_DAYS = 90;
const DAY = 864e5;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(url, extra = {}) {
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', Referer: BASE + PAGE, ...extra },
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) { const e = new Error(`NSE insider trading: HTTP ${r.status}`); e.status = r.status; throw e; }
  return r;
}
const istISO = t => new Date(t + 5.5 * 3600e3).toISOString().slice(0, 10);
const dmy = t => istISO(t).split('-').reverse().join('-');

/** Filings of the last PROMO_DAYS days: [{id, symbol, at (ms), xml}] newest first. */
export async function fetchFilings(now = Date.now()) {
  const page = await get(BASE + PAGE);
  await page.arrayBuffer();
  const cookie = (page.headers.getSetCookie?.() || []).map(c => c.split(';')[0]).join('; ');
  const j = await (await get(`${BASE}/api/corporates-pit-gg?index=equities&from_date=${dmy(now - PROMO_DAYS * DAY)}&to_date=${dmy(now)}`,
    { Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}) })).json();
  if (!Array.isArray(j.data) || !j.data.length) throw new Error('NSE insider trading: no filings returned');
  return j.data.filter(x => x.symbol && /^https:\/\/nsearchives\.nseindia\.(in|com)\//.test(x.xmlFileName || '')).map(x => ({
    id: String(x.appId), symbol: x.symbol, at: Date.parse(x.broadcastDateTime.replace(/-/g, ' ') + ' +0530'), xml: x.xmlFileName,
  })).sort((a, b) => b.at - a.at);
}

const unesc = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
/** Promoters' open-market equity trades in one filing: [{who, side, qty, val, from, to, pre, prePct, postPct}] (pct in %). */
export function parseFiling(xml) {
  const by = {};
  for (const m of xml.matchAll(/<[\w-]+:(\w+)\s[^>]*contextRef="([^"]+)"[^>]*>([^<]*)</g)) (by[m[2]] ||= {})[m[1]] = unesc(m[3]);
  const out = [];
  for (const d of Object.values(by)) {
    if (d.TypeOfInstrument !== 'Equity' || !/^promoter/i.test(d.CategoryOfPerson || '')) continue;
    const side = d.SecuritiesAcquiredOrDisposedTransactionType, mode = d.ModeOfAcquisitionOrDisposal;
    if (!(side === 'Buy' && mode === 'Market Purchase') && !(side === 'Sell' && mode === 'Market Sale')) continue;
    const n = k => { const v = parseFloat(d[k]); return Number.isFinite(v) ? v : null; };
    const pct = k => { const v = n(k); return v == null ? null : +(v * 100).toFixed(4); };
    const qty = n('SecuritiesAcquiredOrDisposedNumberOfSecurity');
    if (!(qty > 0)) continue;
    out.push({
      who: d.NameOfThePerson || '', side: side === 'Buy' ? 'B' : 'S', qty, val: n('SecuritiesAcquiredOrDisposedValueOfSecurity'),
      from: d.DateOfAllotmentAdviceOrAcquisitionOfSharesOrSaleOfSharesSpecifyFromDate || null,
      to: d.DateOfAllotmentAdviceOrAcquisitionOfSharesOrSaleOfSharesSpecifyToDate || null,
      pre: n('SecuritiesHeldPriorToAcquisitionOrDisposalNumberOfSecurity'),
      prePct: pct('SecuritiesHeldPriorToAcquisitionOrDisposalPercentageOfShareholding'), postPct: pct('SecuritiesHeldPostAcquistionOrDisposalPercentageOfShareholding'),
    });
  }
  return out;
}

/** Saved filings plus the copy kept in the repo (lib/promo-seed.json), which covers runs where NSE refuses the server. */
export async function withSeed(prev) {
  const seed = JSON.parse(await readFile(new URL('./promo-seed.json', import.meta.url), 'utf8').catch(() => 'null'));
  if (!seed) return prev;
  return { ...seed, ...prev, f: { ...seed.f, ...prev?.f } };
}

/** Fetch the files of filings not seen before (3 at a time), drop those out of the window. base: {f: {id: {s, at, t}}} */
export async function refreshPromo(prev, { maxCalls = 900, gapMs = 150, deadline = Infinity } = {}) {
  const list = await fetchFilings();
  const f = {};
  for (const x of list) if (prev?.f?.[x.id]) f[x.id] = prev.f[x.id];
  const todo = list.filter(x => !f[x.id]).slice(0, maxCalls);
  let calls = 0, failed = 0, blocked = null;
  await Promise.all([0, 1, 2].map(async () => {
    while (todo.length && !blocked && Date.now() < deadline) {
      const x = todo.shift();
      calls++;
      try { f[x.id] = { s: x.symbol, at: x.at, t: parseFiling(await (await get(x.xml)).text()) }; }
      catch (e) { failed++; if (e.status === 403 || e.status === 429) blocked = e.message; }
      await sleep(gapMs);
    }
  }));
  return { base: { f, total: list.length }, calls, failed, blocked, missing: list.length - Object.keys(f).length };
}

/** Top n by promoters' net open-market buying (₹ Cr: purchases minus sales) over the window, for each scope. */
export function rankPromo(base, scopes, live, n = 10, now = Date.now()) {
  const since = istISO(now - PROMO_DAYS * DAY), seen = new Map();
  // a corrected or repeated filing describes the same trade again: keep the latest version only
  for (const x of Object.values(base?.f || {}).sort((a, b) => a.at - b.at))
    for (const t of x.t) if ((t.to || t.from || '') >= since) seen.set([x.s, t.who.toLowerCase().replace(/\W+/g, ''), t.side, t.from, t.to, t.pre].join('|'), { ...t, s: x.s });
  const by = {};
  for (const t of seen.values()) (by[t.s] ||= []).push(t);
  const rows = [];
  for (const [symbol, ts] of Object.entries(by)) {
    const q = live(symbol);
    let buy = 0, sell = 0, bq = 0, last = '', est = false;
    const who = new Map();
    for (const t of ts) {
      // the value is typed in by hand: if it implies a price far from the market price, use shares × market price instead
      const px = t.val > 0 ? t.val / t.qty : null;
      let val = t.val;
      if (q?.ltp > 0 && (px == null || px > q.ltp * 3 || px < q.ltp / 3)) { val = t.qty * q.ltp; est = true; }
      if (!(val > 0)) continue;
      if (t.side === 'B') { buy += val; bq += t.qty; who.set(t.who, (who.get(t.who) || 0) + val); if ((t.to || t.from) > last) last = t.to || t.from; }
      else sell += val;
    }
    if (!(buy > 0)) continue;
    const names = [...who].sort((a, b) => b[1] - a[1]).map(x => x[0]);
    rows.push({ symbol, net: +((buy - sell) / 1e7).toFixed(2), buy: +(buy / 1e7).toFixed(2), sell: +(sell / 1e7).toFixed(2), avg: +(buy / bq).toFixed(2), last, who: names[0], buyers: names.length, est, ltp: q?.ltp ?? null, change: q?.change ?? null });
  }
  const out = { days: PROMO_DAYS, since, filings: Object.keys(base?.f || {}).length, total: base?.total ?? null, latest: Math.max(0, ...Object.values(base?.f || {}).map(x => x.at)) || null, scopes: {} };
  for (const [name, set] of Object.entries(scopes)) {
    const r = rows.filter(x => x.net > 0 && (!set || set.has(x.symbol)));
    out.scopes[name] = { count: r.length, top: r.sort((a, b) => b.net - a.net).slice(0, n) };
  }
  return out;
}
