import universe from '../idx-universe.json' with { type: 'json' };
import { yahooMarketIndex, yahooOhlcv } from '../providers/yahoo.ts';

type Bars = Awaited<ReturnType<typeof yahooOhlcv>>;
type Quote = [string, number, number, number, number, number];
type CachedSymbol = { ticker: string; quotes: Quote[]; error?: string };

const [folder = '.mta-data/entry-exit-study', from = '2023-01-01', to = '2026-12-29'] = Deno.args;
if (![from, to].every(date => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))) || from >= to) {
  throw Error('Expected two dates in YYYY-MM-DD format');
}
const symbols = universe.tickers.toSorted();
const cache = `${folder}/${from}_${to}`;
const archive = `${cache}/yahoo-ohlcv.json.gz`;
const [first, last] = [from, to].map(date => date.replaceAll('-', ''));

async function readIfPresent(path: string) {
  try { return await Deno.readTextFile(path); }
  catch (error) {
    if (error instanceof Deno.errors.NotFound) return null;
    throw error;
  }
}

async function store(path: string, value: unknown) {
  const temporary = `${path}.${crypto.randomUUID()}.partial`;
  await Deno.writeTextFile(temporary, JSON.stringify(value));
  await Deno.rename(temporary, path);
}

function compact(rows: Bars): Quote[] {
  return rows.filter(row => [row.open, row.high, row.low, row.close].every(value => Number.isFinite(value) && value > 0) &&
    Number.isFinite(row.volume) && row.volume >= 0)
    .map(row => [row.date, row.open, row.high, row.low, row.close, row.volume]);
}

async function cachedIndex() {
  const path = `${cache}/IHSG.json`;
  const saved = await readIfPresent(path);
  if (saved) return JSON.parse(saved) as Quote[];
  const quotes = compact(await yahooMarketIndex(first, last));
  if (quotes.length < 250) throw Error(`Yahoo supplied only ${quotes.length} usable IHSG sessions`);
  await store(path, quotes);
  return quotes;
}

async function cachedSymbol(ticker: string): Promise<CachedSymbol> {
  const path = `${cache}/${ticker}.json`;
  const saved = await readIfPresent(path);
  if (saved) return JSON.parse(saved) as CachedSymbol;

  let record: CachedSymbol;
  try {
    const quotes = compact(await yahooOhlcv(ticker, first, last));
    record = quotes.some(quote => quote[5] > 0) ? { ticker, quotes } : { ticker, quotes: [], error: 'No usable OHLCV' };
  } catch (error) {
    record = { ticker, quotes: [], error: String(error) };
  }
  await store(path, record);
  return record;
}

async function run() {
  await Deno.mkdir(cache, { recursive: true });
  try {
    await Deno.stat(archive);
    console.log(archive);
    return;
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
  const market = await cachedIndex();
  const series: CachedSymbol[] = [];
  for (let index = 0; index < symbols.length; index += 4) {
    series.push(...await Promise.all(symbols.slice(index, index + 4).map(cachedSymbol)));
    if ((index + 4) % 100 === 0) console.error(`${index + 4}/${symbols.length} symbols processed`);
  }
  const valid = series.filter(row => row.quotes.length);
  const missing = series.filter(row => !row.quotes.length).map(({ ticker, error }) => ({ ticker, error }));
  console.error(`${valid.length}/${symbols.length} issuers with usable Yahoo OHLCV`);
  if (valid.length < symbols.length * .8) console.error('Yahoo coverage is below 80% of the selected universe');

  const dataset = { source: 'Yahoo Finance', format: 1, from, to, requested: symbols.length, market, series: valid, missing };
  const temporary = `${archive}.${crypto.randomUUID()}.partial`;
  const file = await Deno.open(temporary, { createNew: true, write: true });
  await new Blob([JSON.stringify(dataset)]).stream().pipeThrough(new CompressionStream('gzip')).pipeTo(file.writable);
  await Deno.rename(temporary, archive);
  console.log(archive);
}

await run();
