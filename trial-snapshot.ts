import { buildScan } from './scan-engine.js';

export function demoSnapshot(lookback: number) {
  const rows = Array.from({ length: 12 }, (_, stock) => {
    const ticker = `DEMO${String(stock + 1).padStart(2, '0')}`;
    return Array.from({ length: 40 }, (_, day) => {
      const down = stock >= 6;
      const close = 500 + stock * 8 + day * (down ? -2 : 2);
      const date = new Date(Date.UTC(2025, 0, 1 + day)).toISOString().slice(0, 10);
      return {
        ticker, name: 'Emiten simulasi ' + (stock + 1), date, close,
        open: close + (down ? 5 : -5), high: close + (down ? 5 : 0),
        low: close - (down ? 0 : 5), volume: 10000 + stock * 200,
      };
    });
  }).flat();
  return buildScan(rows, lookback, {}, 'DEMO · OHLCV sintetis', '2025-01-01', '2025-02-09');
}
