import { yahooOhlcv } from './providers/yahoo.ts';
import { buildScan } from './scan-engine.js';
import catalog from './issuers.json' with { type: 'json' };

const DAY = 86400000;
const MAX_DATA_REQUESTS = 46;
const iso = (date: number) => new Date(date).toISOString().slice(0, 10);

export async function calculateSnapshot(lookback: number, now = Date.now()) {
  const today = Date.parse(iso(now + 7 * 3600000));
  const from = iso(today - 59 * DAY);
  const to = iso(today);
  const start = from.replaceAll('-', '');
  const end = to.replaceAll('-', '');

  // Yahoo can retry once on its alternate host. Reserve requests for checkout.
  const tickers = Object.keys(catalog).slice(0, Math.floor(MAX_DATA_REQUESTS / 2));
  if (!tickers.length) return null;
  const rows = [];
  for (let i = 0; i < tickers.length; i += 5) {
    const results = await Promise.allSettled(tickers.slice(i, i + 5).map(ticker =>
      yahooOhlcv(ticker, start, end)));
    for (const result of results) if (result.status === 'fulfilled') rows.push(...result.value);
  }
  const report = buildScan(rows, lookback, catalog, 'Yahoo Finance · cakupan katalog MTA', from, to);
  return report && report.results.length >= Math.ceil(tickers.length * .8) ? report : null;
}
