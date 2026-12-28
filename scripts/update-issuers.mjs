import { readFile } from 'node:fs/promises';

if (process.argv.length !== 3) {
  console.error('Usage: node scripts/update-issuers.mjs verified-issuers.json');
  process.exit(1);
}
const input = JSON.parse(await readFile(process.argv[2], 'utf8'));
const rows = input?.ok === true ? input.data : input;
if (!Array.isArray(rows) || !rows.length) throw Error('Expected a nonempty array of issuers');

const current = JSON.parse(await readFile(new URL('../issuers.json', import.meta.url), 'utf8'));
const clamp = x => Math.max(0, Math.min(100, x));
function numeric(value) {
  if (value == null || String(value).trim() === '') return null;
  const num = Number(String(value).replace(/[, %]/g, ''));
  return Number.isFinite(num) ? num : null;
}
function fundamentalBand(row) {
  const [roe, roa, der, yoy, cfps, eps, per, pbv] =
    ['roe', 'roa', 'der', 'yoy', 'cfps', 'eps', 'per', 'pbv'].map(key => numeric(row[key]));
  if ([roe, roa, der, yoy, cfps, eps, per, pbv].every(value => value === null)) return null;
  const perScore = per == null || per === 0 ? 50 : per < 0 ? 10 :
    per <= 5 ? 100 : per <= 8 ? 95 : per <= 12 ? 85 : per <= 16 ? 75 : per <= 22 ? 60 : per <= 30 ? 45 : 25;
  const pbvScore = pbv == null || pbv <= 0 ? null :
    pbv <= .5 ? 100 : pbv <= 1 ? 95 : pbv <= 1.5 ? 85 : pbv <= 2 ? 75 : pbv <= 3 ? 60 : pbv <= 5 ? 45 : 25;
  const value = pbvScore === null ? perScore : (perScore + pbvScore) / 2;
  const profit = roe === null ? 50 : clamp(roe < 0 ? 20 + roe : 40 + roe * 3);
  const asset = roa === null ? 50 : clamp(roa < 0 ? 20 + roa * 2 : 35 + roa * 5);
  const debt = der === null ? 50 : clamp(100 - der * 10);
  const growth = yoy === null ? 50 : clamp(yoy < 0 ? 50 + yoy * .7 : 55 + yoy * .9);
  const cash = cfps === null || eps === null ? 50 : cfps > 0 && eps > 0 ? 90 : cfps > 0 ? 65 : 20;
  const score = .24*profit + .14*asset + .27*value + .14*debt + .11*growth + .10*cash;
  const cheap = (per > 0 && per <= 12) || (pbv > 0 && pbv <= 1.2);
  return score >= 80 && cheap ? 'purple' : score >= 70 ? 'green' :
    score >= 45 ? 'yellow' : score >= 30 ? 'orange' : 'red';
}

// Require a single verified row per ticker. Keep earlier names while dropping
// grades that are absent from the current monthly source.
const output = new Map(Object.entries(current).map(([ticker, issuer]) => [ticker, { name: issuer.name }]));
const seen = new Set();
for (const row of rows) {
  const ticker = String(row?.ticker || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{2,6}$/.test(ticker) || seen.has(ticker)) throw Error('Invalid or duplicate ticker: ' + ticker);
  seen.add(ticker);
  const name = String(row.name || output.get(ticker)?.name || '').trim();
  const band = fundamentalBand(row);
  output.set(ticker, { name, ...(band ? { band } : {}) });
}
console.log(JSON.stringify(Object.fromEntries([...output].sort(([a], [b]) => a.localeCompare(b))), null, 2));
