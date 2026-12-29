const fundamentalPriority = new Map([
  ['purple', 5],
  ['green', 4],
  ['yellow', 3],
  ['orange', 2],
  ['red', 1],
]);

function compareFundamental(a, b) {
  return (fundamentalPriority.get(b.band) ?? 0) - (fundamentalPriority.get(a.band) ?? 0);
}

export function comparePareto(a, b) {
  return b.timing - a.timing ||
    b.score - a.score ||
    compareFundamental(a, b) ||
    a.ticker.localeCompare(b.ticker);
}

export function compareSellPareto(a, b) {
  return compareFundamental(a, b) || comparePareto(a, b);
}
