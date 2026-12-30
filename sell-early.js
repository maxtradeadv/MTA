import model from './sell-early-v1.json' with { type: 'json' };

const mean = values => values.reduce((total, value) => total + value, 0) / values.length;

export function createEarlySellFilter(indexRows) {
  const market = indexRows.filter(row => row.close > 0).sort((a, b) => a.date.localeCompare(b.date));
  const index = new Map(market.map((row, i) => [row.date, i]));

  return history => {
    const session = index.get(history.at(-1)?.date);
    if (session === undefined || session < 30) return false;
    const byDate = new Map(history.map(row => [row.date, row]));
    const bars = market.slice(session - 30, session + 1).map(row => byDate.get(row.date));
    const current = bars[30];
    if (!current || current.close < 100 || current.volume <= 0) return false;
    const ranges = bars.slice(1).map((row, i) => {
      if (!row) return NaN;
      const previous = bars[i]?.close;
      if (previous === undefined) return row.high - row.low;
      return Math.max(row.high - row.low, Math.abs(row.high - previous), Math.abs(row.low - previous));
    });
    const atr = mean(ranges);
    if (!(atr > 0)) return false;
    const prior = bars.slice(-21, -1);
    const turnover = prior.map(bar => bar.close * bar.volume).sort((a, b) => a - b);
    const medianTurnover = (turnover[9] + turnover[10]) / 2;
    if (medianTurnover < 5e8) return false;
    const { close, high, low, volume } = current;
    const move = n => (close - bars[30 - n].close) / atr;
    const marketReturn = n => market[session].close / market[session - n].close - 1;
    const relative = n => close / bars[30 - n].close - 1 - marketReturn(n);
    const resistance = Math.max(...prior.map(bar => bar.high));
    const support = Math.min(...prior.map(bar => bar.low));
    const top = (close - resistance) / atr;
    const floor = (close - support) / atr;
    const location = high === low ? NaN : (close - low) / (high - low);
    const trend = (close - mean(bars.slice(-20).map(bar => bar.close))) / atr;
    const volumeRatio = volume / mean(prior.map(bar => bar.volume));
    const rejection = resistance - high <= .5 * atr && top <= 0 && move(1) <= -.15 && location <= .35;
    const supportTest = floor >= -.8 && floor <= 1.25 && move(1) <= -.15 && volumeRatio >= .75;
    const reversal = trend < 0 && bars[29].close > bars[26].close && move(1) <= -.2 && floor >= -.8;
    if (!rejection && !supportTest && !reversal) return false;
    const features = {
      atr_pct: atr / close, range_atr: (high - low) / atr, move1: move(1), move3: move(3),
      move5: move(5), move20: move(20), trend, volume_ratio: volumeRatio,
      log_turnover: Math.log10(medianTurnover), top_distance: top, support_distance: floor,
      close_location: Number.isFinite(location) ? location : .5,
      range_compression: mean(ranges.slice(-5)) / atr, ihsg5: marketReturn(5), ihsg20: marketReturn(20),
      relative5: relative(5), relative20: relative(20), breakout: Number(rejection),
      support: Number(supportTest), reversal: Number(reversal),
    };
    const logit = model.features.reduce((sum, key, i) => {
      const value = Number.isFinite(features[key]) ? features[key] : model.median[i];
      return sum + (value - model.mean[i]) / model.scale[i] * model.coefficients[i];
    }, model.intercept);
    return 1 / (1 + Math.exp(-logit)) >= model.threshold;
  };
}
