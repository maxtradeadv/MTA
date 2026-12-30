import { yahooOhlcv, yahooMarketIndex } from './providers/yahoo.ts';
import { createEarlySellFilter } from './sell-early.js';
import { buildScan } from './scan-engine.js';
import catalog from './issuers.json' with { type: 'json' };

const DAY = 86400000;
const paidTickers = [
  'ADRO', 'AMRT', 'ANTM', 'ASII', 'BBCA', 'BBNI', 'BBRI', 'BMRI',
  'BUDI', 'GOTO', 'ICBP', 'INDF', 'JPFA', 'KLBF', 'MDKA', 'MTEL',
  'PGAS', 'PTBA', 'SMGR', 'TLKM', 'TRST', 'UNVR',
];
const iso = (date: number) => new Date(date).toISOString().slice(0, 10);

export async function calculateMarketBatch(tickers: string[], lookback: number, now = Date.now(), both = false) {
  const today = Date.parse(iso(now + 7 * 3600000));
  const from = iso(today - 59 * DAY);
  const to = iso(today);
  const start = from.replaceAll('-', '');
  const end = to.replaceAll('-', '');

  const indexRows = yahooMarketIndex(start, end).catch(() => []);
  const rows = [];
  for (let i = 0; i < tickers.length; i += 5) {
    const results = await Promise.allSettled(tickers.slice(i, i + 5).map(ticker =>
      yahooOhlcv(ticker, start, end)));
    for (const result of results) if (result.status === 'fulfilled') rows.push(...result.value);
  }
  const filter = createEarlySellFilter(await indexRows);
  const report = buildScan(rows, lookback, catalog, 'Yahoo Finance', from, to, filter);
  const alternate = both ? buildScan(rows, lookback === 5 ? 30 : 5, catalog, 'Yahoo Finance', from, to, filter) : null;
  return { report, alternate, received: new Set(rows.map(row => row.ticker)).size };
}

type ScanReport = NonNullable<ReturnType<typeof buildScan>>;

export async function calculateSnapshot(lookback: number): Promise<(ScanReport & { alternate?: ScanReport | null }) | null> {
  // Keep the paid single-request workflow within the Worker subrequest budget.
  const { report, alternate } = await calculateMarketBatch(paidTickers, lookback, Date.now(), true);
  return report && report.results.length >= Math.ceil(paidTickers.length * .8) ? { ...report, alternate } : null;
}
