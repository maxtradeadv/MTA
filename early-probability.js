export const EARLY_HORIZON = 5;
export const EARLY_TARGET_ATR = 1;

function earlyPhase(signal, phase) {
  return signal === 'BUY'
    ? ['EARLY BREAKOUT', 'PRE-ACCUMULATION'].includes(phase)
    : phase === 'BREAKDOWN';
}

export function calibrationEvidence(history, signal) {
  const early = earlyPhase(signal.signal, signal.phase);
  const direction = signal.signal === 'BUY' ? 1 : -1;
  // Measure persistence in the sessions before T, which already has its own confirmation rule.
  const prior = history.slice(-5, -1);
  let directionalVolume = 0;
  let totalVolume = 0;
  for (let index = 1; index < prior.length; index++) {
    const { close, volume } = prior[index];
    const move = (close - prior[index - 1].close) * direction;
    directionalVolume += volume * (move > 0 ? 1 : move === 0 ? .5 : 0);
    totalVolume += volume;
  }
  const reference = direction === 1 ? signal.resistance : signal.support;
  const nearLevel = Math.abs(signal.price - reference) <= 1.5 * signal.atr;
  const persistent = prior.length === 4 && totalVolume > 0 && directionalVolume / totalVolume >= .6;
  return {
    early,
    phase: early ? 'early' : 'other',
    timing: signal.timing >= 70 ? '70+' : signal.timing >= 60 ? '60-69' : '<60',
    ohlcv: nearLevel && persistent ? 'confirmed' : 'other',
  };
}

export function calibratedProbability(table, stock, history, lookback) {
  const model = table.models[`${lookback}:${stock.signal}`];
  const date = history.at(-1)?.date;
  if (!model || !table.asOf || !date || date <= table.asOf) return null;
  const evidence = calibrationEvidence(history, stock);
  const group = model.groups[evidence[model.method]];
  const reference = group ?? model.groups.all;
  if (!reference) return null;
  return {
    probability: reference.probability, samples: reference.samples,
    horizon: EARLY_HORIZON, targetAtr: EARLY_TARGET_ATR,
    basis: group ? model.method : 'baseline', asOf: table.asOf,
  };
}
