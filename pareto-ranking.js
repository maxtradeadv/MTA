const fundamentalPriority = new Map([
  ['purple', 5],
  ['green', 4],
  ['yellow', 3],
  ['orange', 2],
  ['red', 1],
]);

export function comparePareto(a, b) {
  return (fundamentalPriority.get(b.band) ?? 0) - (fundamentalPriority.get(a.band) ?? 0) ||
    b.timing - a.timing ||
    b.score - a.score ||
    a.ticker.localeCompare(b.ticker);
}
