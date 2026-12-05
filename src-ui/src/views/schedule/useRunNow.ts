import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import {
  SchedulerResponseError,
  SchedulerRunFailedError,
  SchedulerRunRefusedError,
} from '@kontourai/station-sdk';
import { useRef, useState } from 'react';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';
import { useRunJob, useRunsQuery } from '../../hooks/useScheduler';
import { automationRuns } from './automationRuns';

/** A run that began a moment before the press is still this press's run. */
const CLOCK_SKEW_MS = 2_000;

/**
 * What a failed Run now answer proves. `ran-failed`: the run started and ended
 * in failure, and is the run to open. `refused`: it was refused before it
 * started, so nothing ran. `unknown`: nothing proves it either way, so it is
 * checked, never simply retried.
 */
export function runNowFailure(
  error: unknown,
):
  | { kind: 'ran-failed'; runId?: string }
  | { kind: 'refused' }
  | { kind: 'unknown' } {
  if (error instanceof SchedulerRunFailedError)
    return { kind: 'ran-failed', runId: error.receipt.runId };
  if (error instanceof SchedulerRunRefusedError) return { kind: 'refused' };
  if (
    error instanceof SchedulerResponseError &&
    (error.status === 403 || error.status === 404)
  )
    return { kind: 'refused' };
  return { kind: 'unknown' };
}

/**
 * Run now, told truthfully. The Station answers a run that started and ended
 * in failure with that run (`SchedulerRunFailedError`), so the page reads
 * "Ran · didn't work" with the run to open, and never asks for another try
 * that would start a second paid run. An answer that never came is checked
 * against the run list before anything invites a retry.
 */
export function useRunNow(job: SchedulerJob) {
  const runJob = useRunJob();
  const runs = useRunsQuery();
  const [ranFailed, setRanFailed] = useState<{ runId?: string } | null>(null);
  const pressedAt = useRef(0);
  const write = useConfirmedWrite<void, void>({
    write: () => {
      pressedAt.current = Date.now();
      setRanFailed(null);
      return new Promise<void>((resolve, reject) =>
        runJob.mutate(job.name, {
          onSuccess: () => resolve(),
          onError: (error: Error) => {
            const failure = runNowFailure(error);
            if (failure.kind === 'ran-failed') {
              setRanFailed({ runId: failure.runId });
              resolve();
            } else reject(error);
          },
        }),
      );
    },
    readBack: async () => {
      const answer = await runs.refetch();
      if (answer.isError || !answer.data) return 'unknown';
      return automationRuns(answer.data, job).some(
        (row) =>
          row.manual &&
          Date.parse(row.startedAt) >= pressedAt.current - CLOCK_SKEW_MS,
      )
        ? 'applied'
        : 'not-applied';
    },
    // Refused before it started: nothing ran. A provider's refusal can change
    // on another try; a permission or missing-job answer cannot.
    refusal: (error) =>
      runNowFailure(error).kind === 'refused'
        ? {
            said: error instanceof Error ? error.message : undefined,
            retryable: error instanceof SchedulerRunRefusedError,
          }
        : undefined,
  });
  return {
    state: ranFailed ? ({ kind: 'idle' } as const) : write.state,
    /** The started run ended in failure; open it to see why. */
    ranFailed,
    start: () => void write.run(),
    check: () => void write.check(),
    retry: () => void write.retry(),
    pending: write.pending || runJob.isPending,
  };
}
