import { performance } from 'node:perf_hooks';

const MAX_LABELS = 128;
const indexes = new Map<string, number>();
const totals = new Float64Array(MAX_LABELS + 1);
const childTimes: number[] = [];
let depth = 0;

// Pair these in a finally block and finish before awaiting. Reuse the stack
// slots so recording does not allocate a sample object for each event.
export function beginSyncWork(): number {
  childTimes[depth++] = 0;
  return performance.now();
}

export function endSyncWork(
  label: string | ((operation: string) => string),
  startedAt: number,
  minimumMs = 0,
  operation = '',
): void {
  const elapsed = performance.now() - startedAt;
  const childrenMs = childTimes[--depth];
  const ownMs = elapsed - childrenMs;
  const credit = ownMs > minimumMs;
  if (depth > 0) childTimes[depth - 1] += credit ? elapsed : childrenMs;
  if (!credit) return;
  const name = typeof label === 'string' ? label : label(operation);
  let index = indexes.get(name);
  if (index === undefined) {
    index = indexes.size;
    if (index < MAX_LABELS) indexes.set(name, index);
  }
  totals[index] += ownMs;
}

export function finishSyncWorkWindow(report: boolean) {
  const contributors: Array<{ subsystem: string; totalMs: number }> = [];
  if (report) {
    for (const [subsystem, index] of indexes)
      contributors.push({ subsystem, totalMs: totals[index] });
    if (totals[MAX_LABELS] > 0)
      contributors.push({ subsystem: 'other', totalMs: totals[MAX_LABELS] });
    contributors.sort((a, b) => b.totalMs - a.totalMs);
    contributors.splice(5);
    for (const entry of contributors)
      entry.totalMs = Math.round(entry.totalMs * 10) / 10;
  }
  indexes.clear();
  totals.fill(0);
  return contributors;
}
