import universe from './idx-universe.json' with { type: 'json' };
import { calculateMarketBatch } from './market-snapshot.ts';

const batchSize = 20;
const batches = Math.ceil(universe.tickers.length / batchSize);
const headers = { 'Cache-Control': 'no-store' };

export async function trialMarket(req: Request) {
  const url = new URL(req.url);
  if (req.method !== 'GET') return Response.json({ error: 'Metode tidak didukung.' }, { status: 405, headers });
  if (url.pathname === '/api/trial-market') {
    return Response.json({ batches, total: universe.tickers.length, asOf: universe.asOf }, { headers });
  }
  const index = Number(url.searchParams.get('index') ?? NaN);
  const lookback = Number(url.searchParams.get('lookback'));
  if (!Number.isInteger(index) || index < 0 || index >= batches || ![5, 30].includes(lookback)) {
    return Response.json({ error: 'Batch atau lookback tidak valid.' }, { status: 400, headers });
  }
  const tickers = universe.tickers.slice(index * batchSize, (index + 1) * batchSize);
  const { report, alternate, received } = await calculateMarketBatch(tickers, lookback, Date.now(), true);
  return Response.json({ report, alternate, received, attempted: tickers.length }, { headers });
}
