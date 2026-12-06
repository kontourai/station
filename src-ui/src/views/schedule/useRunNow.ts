import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import {
  SchedulerRunFailedError,
  SchedulerRunRefusedError,
  StationHttpError,
} from '@kontourai/station-sdk';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useState } from 'react';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';
import {
  useRunJob,
  useRunsQuery,
  useSchedulerProviders,
} from '../../hooks/useScheduler';

/**
 * What a failed Run now answer proves. `ran-failed`: the run started and ended
 * in failure, and is the run to open. `refused`: Station said it refused the
 * run before it started (a provider's refusal, or its own marker), so nothing
 * ran. `unknown`: nothing proves it either way (a plain 403 or 404 may be a
 * proxy's), so it is checked, never simply retried.
 */
export function runNowFailure(
  error: unknown,
):
  | { kind: 'ran-failed'; runId?: string }
  | { kind: 'refused' }
  | { kind: 'unknown' } {
  if (error instanceof SchedulerRunFailedError)
    return { kind: 'ran-failed', runId: error.receipt.runId };
  if (
    error instanceof SchedulerRunRefusedError ||
    (error instanceof StationHttpError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.persisted === false)
  )
    return { kind: 'refused' };
  return { kind: 'unknown' };
}

/**
 * Run now, told truthfully. Each press carries its own request key. The
 * Station answers a run that started and ended in failure with that run
 * (`SchedulerRunFailedError`), so the page reads "Ran · didn't work" with the
 * run to open, and never asks for another try that would start a second paid
 * run.
 *
 * When the answer never came, the run is identified by its key, never by
 * "a manual run near that time": on a Station that replays keys, Check asks
 * for the same run again and is answered with it as it stands (completed,
 * failed with its receipt, or still going). On any other Station Check only
 * reads the run list, nothing is sent, and Run now stays off until a read
 * settles it, so a second paid run cannot follow a first.
 */
export function useRunNow(job: SchedulerJob) {
  const runJob = useRunJob();
  const runs = useRunsQuery();
  const providers = useSchedulerProviders();
  const replays = Boolean(
    providers.data
      ?.find((provider) => provider.id === (job.provider || 'built-in'))
      ?.capabilities?.includes('request-key-replay'),
  );
  const [ranFailed, setRanFailed] = useState<{ runId?: string } | null>(null);
  const write = useConfirmedWrite<{ requestKey: string }, void>({
    write: ({ requestKey }) => {
      setRanFailed(null);
      return new Promise<void>((resolve, reject) =>
        runJob.mutate(
          {
            target: job.name,
            requestKey,
            // The id of the job this press was made for, so a Check cannot
            // run a different job that has since taken its name.
            jobId: job.unattendedPrincipal?.jobId,
          },
          {
            onSuccess: () => resolve(),
            onError: (error: Error) => {
              const failure = runNowFailure(error);
              if (failure.kind === 'ran-failed') {
                setRanFailed({ runId: failure.runId });
                resolve();
              } else reject(error);
            },
          },
        ),
      );
    },
    replayable: replays,
    readBack: async () => {
      // Without keyed replay no row of the list is known to be this press's
      // run, so the list is read for the person and the answer stays open.
      await runs.refetch();
      return 'unknown';
    },
    // A provider's own refusal can change on another try.
    refusal: (error) =>
      error instanceof SchedulerRunRefusedError
        ? { said: error.message, retryable: true }
        : // A replaced automation is refused before anything ran, and asking
          // again would only be refused again.
          error instanceof StationHttpError &&
            error.persisted === false &&
            error.code === 'request_key_job_mismatch'
          ? { said: error.message, retryable: false }
          : undefined,
  });
  const unsettled =
    write.state.kind === 'unconfirmed' || write.state.kind === 'checking';
  return {
    state: ranFailed ? ({ kind: 'idle' } as const) : write.state,
    /** The started run ended in failure; open it to see why. */
    ranFailed,
    start: () => void write.run({ requestKey: randomCorrelationId() }),
    check: () => void write.check(),
    retry: () => void write.retry(),
    /** Off while a press is on its way or its result is unknown. */
    pending: write.pending || runJob.isPending || (unsettled && !ranFailed),
  };
}
