import universe from '../idx-universe.json' with { type: 'json' };
import { downloadStudyData, sampleIssuers } from './calibrate-early.ts';
import { precisionStudy } from './precision-study.js';

const symbols = universe.tickers.toSorted();
const original = new Set(sampleIssuers(180));
const reserved = new Set(symbols.filter(symbol => !original.has(symbol)).filter((_, index) => index % 2 === 0));
const data = await downloadStudyData('2023-01-01', '2026-12-28', symbols);
const report = precisionStudy(data.series, data.market, original, reserved);
console.log(JSON.stringify({
  ...report,
  from: data.market[0].date,
  through: data.market.at(-1)?.date,
  coverage: {
    requested: data.requested,
    downloaded: data.series.length,
    reserved: data.series.filter(({ ticker }) => reserved.has(ticker)).length,
  },
}, null, 2));
