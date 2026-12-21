/**
 * The journey profiler's layout-shift summary, kept apart from the
 * browser-side profiler so Node tooling (and its DOM-free typecheck) can use
 * it without the profiler's page scripts.
 */
export type LayoutShiftRecord = {
  startTime: number;
  value: number;
  hadRecentInput: boolean;
  sources: { node: string; previous: number[]; current: number[] }[];
};

/**
 * Layout Instability API records for the measured phase. `cumulativeShift`
 * sums every shift, including those within 500 ms of a click or key, because
 * a navigation's own reflow is exactly what this journey measures; the
 * `unexpected*` values exclude them as Web Vitals CLS does. The session
 * window uses CLS's 1 s gap / 5 s cap. These are journey diagnostics, not
 * field CLS.
 */
export function summarizeLayoutShifts(
  supported: boolean,
  shifts: LayoutShiftRecord[],
) {
  const sum = (entries: LayoutShiftRecord[]) =>
    entries.reduce((total, entry) => total + entry.value, 0);
  const unexpected = shifts.filter((entry) => !entry.hadRecentInput);
  let largestWindow = 0;
  let windowValue = 0;
  let windowStart = Number.NEGATIVE_INFINITY;
  let previous = Number.NEGATIVE_INFINITY;
  for (const entry of unexpected) {
    if (
      entry.startTime - previous > 1000 ||
      entry.startTime - windowStart > 5000
    ) {
      windowValue = 0;
      windowStart = entry.startTime;
    }
    windowValue += entry.value;
    previous = entry.startTime;
    largestWindow = Math.max(largestWindow, windowValue);
  }
  const bySource = new Map<string, number>();
  for (const entry of shifts)
    for (const source of entry.sources)
      bySource.set(source.node, (bySource.get(source.node) ?? 0) + entry.value);
  return {
    supported,
    scope: 'final-document' as const,
    shiftCount: shifts.length,
    cumulativeShift: sum(shifts),
    unexpectedShiftCount: unexpected.length,
    unexpectedCumulativeShift: sum(unexpected),
    largestUnexpectedSessionWindow: largestWindow,
    topSources: [...bySource.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([node, value]) => ({ node, value })),
    shifts: shifts.slice(0, 200),
  };
}
