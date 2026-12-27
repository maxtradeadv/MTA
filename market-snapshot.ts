import { remoteCsvRange } from './providers/remote-csv.ts';
import { yahooOhlcv } from './providers/yahoo.ts';
import { buildScan } from './scan-engine.js';
import catalog from './issuers.json' with { type: 'json' };

const DAY = 86400000;
const iso = (date: number) => new Date(date).toISOString().slice(0, 10);
const compact = (date: number) => iso(date).replaceAll('-', '');

export async function calculateSnapshot(lookback: number, now = Date.now()) {
  const jakartaToday = Date.parse(iso(now + 7 * 3600000));
  const first = jakartaToday - 59 * DAY;
  const from = iso(first);
  const to = iso(jakartaToday);
  const ranges = await Promise.all(Array.from({ length: 4 }, (_, i) =>
    remoteCsvRange(compact(first + i * 15 * DAY), compact(first + (i * 15 + 14) * DAY))));
  const daily = ranges.flat();
  const report = buildScan(daily, lookback, catalog, 'Daily Remote CSV', from, to);
  if (report) return report;

  const universe = [...new Set([...Object.keys(catalog), ...daily.map(row => row.ticker)])];
  const fallback = [];
  for (let i = 0; i < universe.length; i += 8) {
    const results = await Promise.allSettled(universe.slice(i, i + 8).map(ticker =>
      yahooOhlcv(ticker, compact(first), compact(jakartaToday))));
    for (const result of results) if (result.status === 'fulfilled') fallback.push(...result.value);
    if (i === 0 && !fallback.length) return null;
  }
  if (!universe.length || new Set(fallback.map(row => row.ticker)).size < universe.length * .8) return null;
  return buildScan(fallback, lookback, catalog, 'Yahoo Finance', from, to);
}
