import { calibrationEvidence, EARLY_HORIZON, EARLY_TARGET_ATR } from '../early-probability.js';
import { confirmsSwing, signalTiming } from '../scan-engine.js';

const day = 86400000;
const lookbacks = [5, 30];
const sides = ['BUY', 'SELL'];
const methods = ['baseline', 'timing', 'phase', 'ohlcv'];
const minTraining = 60;
const minValidation = 30;

function orderedBars(rows) {
  const valid = rows.filter(row => /^\d{4}-\d{2}-\d{2}$/.test(row.date) &&
    [row.open, row.high, row.low, row.close].every(value => Number.isFinite(value) && value > 0) &&
    Number.isFinite(row.volume) && row.volume >= 0);
  return [...new Map(valid.map(row => [row.date, row])).values()]
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function collectEarlyObservations(series, marketRows, describe) {
  const market = orderedBars(marketRows);
  const sessions = market.map((bar, index) => {
    const previous = market[index - 20]?.close;
    const move = previous ? bar.close / previous - 1 : 0;
    return { date: bar.date, regime: move > .02 ? 'up' : move < -.02 ? 'down' : 'sideways' };
  });
  const sessionIndex = new Map(sessions.map(({ date }, index) => [date, index]));
  const observations = [];
  for (const { ticker, rows } of series) {
    const bars = orderedBars(rows);
    const byDate = new Map(bars.map(bar => [bar.date, bar]));
    for (const lookback of lookbacks) {
      let windowStart = 0;
      const heldThrough = new Map();
      for (let index = lookback; index < bars.length; index++) {
        const { date } = bars[index];
        const marketIndex = sessionIndex.get(date);
        if (marketIndex === undefined) continue;
        const entryDate = sessions[marketIndex + 1]?.date;
        const exitDate = sessions[marketIndex + EARLY_HORIZON]?.date;
        const entry = byDate.get(entryDate);
        const exit = byDate.get(exitDate);
        if (!entry?.volume || !exit?.volume) continue;

        const cutoff = Date.parse(date) - 59 * day;
        while (Date.parse(bars[windowStart].date) < cutoff) windowStart++;
        const history = bars.slice(windowStart, index + 1);
        if (history.length <= lookback) continue;
        const analysis = globalThis.StockFlow.analyze(history, lookback);
        if (!analysis || date < (heldThrough.get(analysis.signal) ?? '') || !confirmsSwing(analysis, history)) continue;

        // The shortest existing Pareto horizon is sufficient to test sample eligibility.
        const previous = globalThis.StockFlowCalibration.walkForward([{ ticker, rows: history }], {
          lookback, horizon: 1, buyCostPct: 0, sellCostPct: 0, confirmSignal: confirmsSwing,
        });
        const side = analysis.signal;
        if (!previous[side.toLowerCase()].count) continue;
        const signal = { ...analysis, ...signalTiming(history, analysis, lookback) };
        const evidence = calibrationEvidence(history, signal);
        const direction = side === 'BUY' ? 1 : -1;
        const moveAtr = (exit.close - entry.open) * direction / analysis.atr;
        observations.push({
          ticker, date, exitDate, lookback, side, moveAtr,
          hit: moveAtr >= EARLY_TARGET_ATR, regime: sessions[marketIndex].regime, ...evidence,
          ...describe?.(history, signal, market, marketIndex),
        });
        // A new same-side observation starts after the prior holding window.
        heldThrough.set(side, exitDate);
      }
    }
  }
  return observations;
}

function groupBy(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const value = row[key];
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(row);
  }
  return groups;
}

function summarize(rows) {
  const samples = rows.length;
  const hits = rows.filter(row => row.hit).length;
  const meanAtr = samples ? rows.reduce((sum, row) => sum + row.moveAtr, 0) / samples : null;
  return { samples, hits, rate: samples ? hits / samples : null, meanAtr };
}

function sufficient(rows, minimum) {
  return rows.length >= minimum && new Set(rows.map(row => row.date)).size >= 12 &&
    new Set(rows.map(row => row.ticker)).size >= 8;
}

function fit(rows, method) {
  const groups = {};
  if (!sufficient(rows, minTraining)) return groups;
  for (const [key, group] of [['all', rows], ...groupBy(rows, method)]) {
    if (key === undefined || !sufficient(group, minTraining)) continue;
    const { hits, samples } = summarize(group);
    groups[key] = { probability: (hits + 1) / (samples + 2), samples };
  }
  return groups;
}

function brier(rows, method, groups) {
  if (!rows.length || !groups.all) return null;
  return rows.reduce((total, row) => {
    const { probability } = groups[row[method]] ?? groups.all;
    return total + (probability - Number(row.hit)) ** 2;
  }, 0) / rows.length;
}

function validateFit(fitted, holdout) {
  if (!fitted || !sufficient(holdout, minValidation)) return null;
  const { samples, rate } = summarize(holdout);
  return Math.abs(fitted.probability - rate) <= .10 ? { ...fitted, tested: samples } : null;
}

function compareModels(training, selection, holdout) {
  const fitRows = [...training, ...selection];
  const comparisons = methods.map(method => {
    const initial = fit(training, method);
    const groups = fit(fitRows, method);
    return { method, groups, selectionBrier: brier(selection, method, initial), holdoutBrier: brier(holdout, method, groups) };
  });
  const baseline = comparisons[0];
  let chosen = baseline;
  if (sufficient(selection, minValidation)) {
    for (const trial of comparisons.slice(1)) {
      if (chosen.selectionBrier !== null && trial.selectionBrier !== null &&
          trial.selectionBrier < chosen.selectionBrier - .002) chosen = trial;
    }
  }
  if (chosen.holdoutBrier === null || baseline.holdoutBrier === null ||
      chosen.holdoutBrier > baseline.holdoutBrier) chosen = baseline;

  const validated = {};
  const all = validateFit(baseline.groups.all, holdout);
  if (all) validated.all = all;
  for (const [key, rows] of groupBy(holdout, chosen.method)) {
    if (key === undefined) continue;
    const result = validateFit(chosen.groups[key], rows);
    if (result) validated[key] = result;
  }
  return {
    model: Object.keys(validated).length ? { method: chosen.method, groups: validated } : null,
    scores: comparisons.map(({ method, selectionBrier, holdoutBrier }) => ({ method, selectionBrier, holdoutBrier })),
  };
}

export function studyEarlySignals(series, marketRows) {
  const market = orderedBars(marketRows);
  if (market.length < 250) throw Error('At least 250 complete IHSG sessions are needed for chronological validation');
  const selectionFrom = market[Math.floor(market.length * .60)].date;
  const holdoutFrom = market[Math.floor(market.length * .80)].date;
  const model = { asOf: market.at(-1).date, models: {} };
  const study = { from: market[0].date, selectionFrom, holdoutFrom, through: model.asOf, groups: {} };
  const observations = collectEarlyObservations(series, market);
  for (const lookback of lookbacks) {
    for (const side of sides) {
      const key = `${lookback}:${side}`;
      const rows = observations.filter(row => row.lookback === lookback && row.side === side);
      // Purge outcomes that cross a split so selection never sees a holdout result.
      const training = rows.filter(row => row.exitDate < selectionFrom);
      const selection = rows.filter(row => row.date >= selectionFrom && row.exitDate < holdoutFrom);
      const holdout = rows.filter(row => row.date >= holdoutFrom);
      const compared = compareModels(training, selection, holdout);
      if (compared.model) model.models[key] = compared.model;
      const early = summarize(holdout.filter(row => row.early));
      const other = summarize(holdout.filter(row => !row.early));
      const regime = Object.fromEntries([...groupBy(holdout, 'regime')].map(([name, group]) => [name, summarize(group)]));
      study.groups[key] = {
        training: summarize(training), selection: summarize(selection), holdout: summarize(holdout),
        early, other, regime, scores: compared.scores, published: compared.model?.method ?? null,
      };
    }
  }
  return { model, study };
}
