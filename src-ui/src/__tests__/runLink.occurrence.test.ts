import type { RunSummary } from '@kontourai/station-contracts/runs';
import { describe, expect, it } from 'vitest';
import { occurrenceOf } from '../components/scheduler/runLink';

const run = (runId: string, attempt: number, legacyLogId?: string) =>
  ({
    runId,
    attempt,
    ...(legacyLogId ? { metadata: { legacyLogId } } : {}),
  }) as RunSummary;

describe("occurrenceOf: the one rule that groups a retried run's attempts", () => {
  it('strips the attempt suffix from the log id an old run carries', () => {
    expect(occurrenceOf(run('run-a', 2, 'log-77-2'))).toBe('log-77');
    expect(occurrenceOf(run('run-b', 1, 'log-77-1'))).toBe('log-77');
  });

  it('falls back to the run id when there is no log id', () => {
    expect(occurrenceOf(run('run-9-3', 3))).toBe('run-9');
  });

  it('leaves an id that does not end in its attempt untouched', () => {
    expect(occurrenceOf(run('run-9', 2))).toBe('run-9');
  });
});
