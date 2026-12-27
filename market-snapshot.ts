import { remoteCsvDay } from './providers/remote-csv.ts';
import { yahooOhlcv } from './providers/yahoo.ts';
import { buildScan } from './scan-engine.js';
import catalog from './issuers.json' with { type: 'json' };

const DAY = 86400000;
const MAX_DATA_REQUESTS = 47;
const iso = (date: number) => new Date(date).toISOString().slice(0, 10);
const compact = (date: string) => date.replaceAll('-', '');

async function availableCsvDates(from: string, to: string): Promise<string[]> {
  try {
    const response = await fetch('https://api.github.com/repos/nofendian17/idx_dataset/git/trees/main?recursive=1', {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'MTA-Stock-Flow-Scanner' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return [];
    const manifest = await response.json();
    if (manifest.truncated || !Array.isArray(manifest.tree)) return [];
    return manifest.tree.flatMap((entry: { path: string }) => {
      const date = entry.path.match(/^data\/stock_data_(\d{4}-\d{2}-\d{2})\.csv$/)?.[1];
      return date && date >= from && date <= to ? [date] : [];
    }).sort();
  } catch {
    return [];
  }
}

export async function calculateSnapshot(lookback: number, now = Date.now()) {
  const today = Date.parse(iso(now + 7 * 3600000));
  const first = today - 59 * DAY;
  const from = iso(first);
  const to = iso(today);
  const available = await availableCsvDates(from, to);
  let csvRequests = 0;
  if (available.length >= lookback && available.at(-1)! >= iso(today - 10 * DAY)) {
    const daily = [];
    for (let block = 0; block < 4; block++) {
      const start = first + block * 15 * DAY;
      const dates = available.filter(date => date >= iso(start) && date <= iso(start + 14 * DAY));
      for (let i = 0; i < dates.length && csvRequests < MAX_DATA_REQUESTS - 1; i += 5) {
        const batch = dates.slice(i, i + Math.min(5, MAX_DATA_REQUESTS - 1 - csvRequests));
        csvRequests += batch.length;
        const results = await Promise.allSettled(batch.map(date => remoteCsvDay(compact(date))));
        for (const result of results) if (result.status === 'fulfilled') daily.push(...result.value);
      }
    }
    const report = buildScan(daily, lookback, catalog, 'Daily Remote CSV', from, to);
    if (report) return report;
  }

  // The alternate Yahoo host can consume a second request per ticker.
  const budget = Math.floor((MAX_DATA_REQUESTS - 1 - csvRequests) / 2);
  const tickers = Object.keys(catalog).slice(0, budget);
  if (tickers.length < 5) return null;
  const fallback = [];
  for (let i = 0; i < tickers.length; i += 5) {
    const results = await Promise.allSettled(tickers.slice(i, i + 5).map(ticker =>
      yahooOhlcv(ticker, compact(from), compact(to))));
    for (const result of results) if (result.status === 'fulfilled') fallback.push(...result.value);
    if (i === 0 && !fallback.length) return null;
  }
  const report = buildScan(fallback, lookback, catalog, 'Yahoo Finance · cakupan katalog MTA', from, to);
  return report && report.results.length >= Math.ceil(tickers.length * .8) ? report : null;
}
