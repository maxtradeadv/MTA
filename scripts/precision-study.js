import { collectEarlyObservations } from './early-study.js';

const selectionFrom = '2025-06-04';
const holdoutFrom = '2026-03-13';
const targetPrecision = .70;
const reasonedThresholds = [.05, .10, .20, .35];

function describeBuy(history, signal, market, index) {
  if (signal.signal !== 'BUY') return {};
  const last = history.at(-1);
  const candleRange = last.high - last.low;
  const prior = market[index - 5];
  const stockPrior = prior && history.find(row => row.date === prior.date);
  const relative = stockPrior ? last.close / stockPrior.close - market[index].close / prior.close : null;
  const turnover = history.slice(-21, -1).map(row => row.close * row.volume).sort((a, b) => a - b);
  const middle = Math.floor(turnover.length / 2);
  const medianTurnover = (turnover[middle] + turnover[Math.floor((turnover.length - 1) / 2)]) / 2;
  return {
    timingScore: signal.timing,
    acc: signal.acc,
    relative,
    medianTurnover,
    volRatio: signal.volRatio,
    closeLocation: candleRange > 0 ? (last.close - last.low) / candleRange : .5,
    distanceAtr: (last.close - signal.resistance) / signal.atr,
    sessionMoveAtr: (last.close - history.at(-2).close) / signal.atr,
  };
}

function summarize(rows, total = rows.length) {
  const samples = rows.length;
  const hits = rows.filter(row => row.hit).length;
  const result = {
    samples, hits, rate: samples ? hits / samples : null, coverage: total ? samples / total : null,
    issuers: new Set(rows.map(row => row.ticker)).size, dates: new Set(rows.map(row => row.date)).size,
  };
  if (!samples) return { ...result, wilson95: null, meanAtr: null };
  const z = 1.96;
  const p = result.rate;
  const center = (p + z * z / (2 * samples)) / (1 + z * z / samples);
  const radius = z * Math.sqrt(p * (1 - p) / samples + z * z / (4 * samples * samples)) / (1 + z * z / samples);
  const meanAtr = rows.reduce((sum, row) => sum + row.moveAtr, 0) / samples;
  return { ...result, wilson95: [Math.max(0, center - radius), Math.min(1, center + radius)], meanAtr };
}

function sufficient(stats, minimum) {
  return stats.samples >= minimum && stats.issuers >= 8 && stats.dates >= 12;
}

const priorRule = row => row.ohlcv === 'confirmed';
const leading = row => row.relative !== null && row.relative > 0;
const liquid = row => row.medianTurnover >= 5e9;
const bullish = row => row.regime === 'up';
const nearby = row => Math.abs(row.distanceAtr) <= 1;
const supportedBreakout = row => row.distanceAtr >= 0 && row.distanceAtr <= .75 &&
  row.closeLocation >= .75 && row.volRatio >= 1.25 && row.sessionMoveAtr <= 1.5;

const rulebook = [
  ['Pareto BUY', () => true],
  ['Fase early', row => row.early],
  ['Konfirmasi OHLCV saat ini', priorRule],
  ['IHSG menguat', bullish],
  ['Kekuatan relatif positif', leading],
  ['Nilai transaksi median ≥ Rp5 miliar', liquid],
  ['Dekat resistance dan kuat relatif', row => nearby(row) && leading(row)],
  ['Breakout dengan volume dan penutupan kuat', supportedBreakout],
  ['Fase early dan IHSG menguat', row => row.early && bullish(row)],
  ['Konfirmasi OHLCV dan IHSG menguat', row => priorRule(row) && bullish(row)],
  ['Konfirmasi OHLCV dan saham likuid', row => priorRule(row) && liquid(row)],
  ['Konfirmasi OHLCV dan kuat relatif', row => priorRule(row) && leading(row)],
  ['Konfirmasi OHLCV, kuat relatif, dan likuid', row => priorRule(row) && leading(row) && liquid(row)],
  ['IHSG menguat dan saham kuat relatif', row => bullish(row) && leading(row)],
  ['Breakout didukung IHSG menguat', row => supportedBreakout(row) && bullish(row)],
];

const limit = (value, lower, upper) => Math.min(upper, Math.max(lower, value));
const sigmoid = value => 1 / (1 + Math.exp(-value));
const dot = (vector, weights) => vector.reduce((sum, value, index) => sum + value * weights[index], 0);

function features(row) {
  return [
    1, (row.timingScore - 65) / 15, (row.acc - 70) / 15,
    limit(Math.log10(Math.max(1, row.medianTurnover)) - 9, -3, 3),
    limit(Math.log2(Math.max(.25, row.volRatio)), -2, 2),
    limit(row.distanceAtr, -3, 3), Math.min(3, Math.abs(row.distanceAtr)),
    limit(row.sessionMoveAtr, 0, 3), 2 * row.closeLocation - 1,
    limit((row.relative ?? 0) * 20, -2, 2),
    Number(priorRule(row)), Number(row.early), Number(bullish(row)), Number(row.regime === 'down'),
  ];
}

function fitLogistic(training) {
  const data = training.map(row => ({ vector: features(row), hit: Number(row.hit) }));
  const weights = Array(data[0].vector.length).fill(0);
  const frequency = (data.reduce((hits, row) => hits + row.hit, 0) + 1) / (data.length + 2);
  weights[0] = Math.log(frequency / (1 - frequency));
  for (let step = 0; step < 220; step++) {
    const gradient = weights.map(() => 0);
    for (const { vector, hit } of data) {
      const error = sigmoid(dot(vector, weights)) - hit;
      for (let index = 0; index < weights.length; index++) gradient[index] += error * vector[index];
    }
    for (let index = 0; index < weights.length; index++) {
      const ridge = index > 0 ? .03 * weights[index] : 0;
      weights[index] -= .15 * (gradient[index] / data.length + ridge);
    }
  }
  return row => dot(features(row), weights);
}

function selectRule(training, selection) {
  const options = [...rulebook];
  if (training.length >= 60) {
    const score = fitLogistic(training);
    const ranked = training.map(score).sort((a, b) => b - a);
    for (const fraction of reasonedThresholds) {
      const cutoff = ranked[Math.ceil(ranked.length * fraction) - 1];
      options.push([`Model logistik, skor teratas ${Math.round(fraction * 100)}%`, row => score(row) >= cutoff]);
    }
  }
  const compared = options.map(([name, matches]) => ({ name, matches,
    training: summarize(training.filter(matches), training.length),
    selection: summarize(selection.filter(matches), selection.length),
  }));
  const usable = compared.filter(rule => sufficient(rule.training, 50) && sufficient(rule.selection, 30));
  const stability = rule => Math.min(rule.training.wilson95[0], rule.selection.wilson95[0]);
  usable.sort((a, b) => stability(b) - stability(a) || b.selection.samples - a.selection.samples);
  return { chosen: usable[0] ?? compared[0], considered: compared.length, viable: usable.length };
}

export function precisionStudy(series, market, priorUniverse, reserved) {
  const observations = collectEarlyObservations(series, market, describeBuy).filter(row => row.side === 'BUY');
  const original = observations.filter(row => row.lookback === 30 && priorUniverse.has(row.ticker) && priorRule(row));
  const auditFit = original.filter(row => row.exitDate < selectionFrom ||
    row.date >= selectionFrom && row.exitDate < holdoutFrom);
  const auditTest = original.filter(row => row.date >= holdoutFrom);
  const groups = {};
  for (const lookback of [5, 30]) {
    const rows = observations.filter(row => row.lookback === lookback);
    const development = rows.filter(row => !reserved.has(row.ticker));
    const training = development.filter(row => row.exitDate < selectionFrom);
    const selection = development.filter(row => row.date >= selectionFrom && row.exitDate < holdoutFrom);
    // Reserved issuers are absent from development in every period.
    const test = rows.filter(row => reserved.has(row.ticker) && row.date >= holdoutFrom);
    const { chosen, considered, viable } = selectRule(training, selection);
    const tested = summarize(test.filter(chosen.matches), test.length);
    groups[lookback] = {
      considered, viable, rule: chosen.name, training: chosen.training, selection: chosen.selection,
      selectedTest: tested, paretoTest: summarize(test), priceVolumeTest: summarize(test.filter(priorRule), test.length),
      earlyPhaseTest: summarize(test.filter(row => row.early), test.length),
      validatedSample: sufficient(tested, 30), targetMet: sufficient(tested, 30) && tested.rate >= targetPrecision,
    };
  }
  return {
    targetPrecision, selectionFrom, holdoutFrom,
    audit: { fit: summarize(auditFit), holdout: summarize(auditTest) }, groups,
  };
}
