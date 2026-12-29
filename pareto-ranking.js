const fundamentalPriority = new Map([
  ['purple', 5],
  ['green', 4],
  ['yellow', 3],
  ['orange', 2],
  ['red', 1],
]);

export function comparePareto(a, b) {
  const bandOrder = (fundamentalPriority.get(b.band) ?? 0) - (fundamentalPriority.get(a.band) ?? 0);
  return bandOrder ||
    b.timing - a.timing ||
    b.score - a.score ||
    a.ticker.localeCompare(b.ticker);
}

// Older PWA clients still import this name.
export { comparePareto as compareSellPareto };
