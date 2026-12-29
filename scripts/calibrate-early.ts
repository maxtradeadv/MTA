import universe from '../idx-universe.json' with { type: 'json' };
import { yahooMarketIndex, yahooOhlcv } from '../providers/yahoo.ts';
import { studyEarlySignals } from './early-study.js';

const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
const toDefault = iso(Date.now() + 7 * 3600000 - 86400000);
const fromDefault = `${Number(toDefault.slice(0, 4)) - 3}-01-01`;

export function sampleIssuers(count: number) {
  const symbols = universe.tickers.toSorted();
  if (!Number.isInteger(count) || count < 8 || count > symbols.length) throw Error('Invalid number of symbols');
  return Array.from({ length: count }, (_, index) => symbols[Math.floor((index + .5) * symbols.length / count)]);
}

export async function downloadStudyData(from: string, to: string, sample: string[]) {
  const count = sample.length;
  if (![from, to].every(date => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))) || from >= to) {
    throw Error('Expected a date range in YYYY-MM-DD format');
  }
  const [start, end] = [from, to].map(date => date.replaceAll('-', ''));
  const market = await yahooMarketIndex(start, end);
  if (market.length < 250) throw Error(`Yahoo returned ${market.length} IHSG sessions for ${from} through ${to}`);
  const series: { ticker: string; rows: Awaited<ReturnType<typeof yahooOhlcv>> }[] = [];
  const failures: string[] = [];
  for (let index = 0; index < sample.length; index += 4) {
    const batch = sample.slice(index, index + 4);
    const responses = await Promise.allSettled(batch.map(ticker => yahooOhlcv(ticker, start, end)));
    for (const [offset, response] of responses.entries()) {
      const ticker = batch[offset];
      if (response.status === 'fulfilled' && response.value.some(row => row.close > 0 && row.volume > 0)) {
        series.push({ ticker, rows: response.value });
      } else {
        failures.push(`${ticker} ${response.status === 'rejected' ? String(response.reason) : 'no OHLCV'}`);
      }
    }
  }
  console.error(`Yahoo coverage: ${series.length}/${count} symbols and ${market.length} IHSG sessions`);
  if (failures.length) console.error(failures.slice(0, 12).join('\n'));
  if (series.length < count * .8) throw Error('Insufficient Yahoo symbol coverage for a representative study');
  return { market, series, requested: count };
}

if (import.meta.main) {
  const [first = fromDefault, last = toDefault, count = '180'] = Deno.args;
  const data = first === '--input'
    ? JSON.parse(await Deno.readTextFile(last))
    : await downloadStudyData(first, last, sampleIssuers(Number(count)));
  const { model, study } = studyEarlySignals(data.series, data.market);
  console.log(JSON.stringify({
    model: { ...model, study: { from: study.from, holdoutFrom: study.holdoutFrom, symbols: data.series.length } },
    study: { ...study, analyzed: data.series.length, requested: data.requested ?? data.series.length },
  }, null, 2));
}
