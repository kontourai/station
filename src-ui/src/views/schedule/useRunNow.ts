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
function runNowFailure(
  error: unknown,
):
  | { kind: 'ran-failed'; runId?: string; said?: string }
  | { kind: 'refused' }
  | { kind: 'unknown' } {
  if (error instanceof SchedulerRunFailedError)
    return {
      kind: 'ran-failed',
      runId: error.receipt.runId,
      said: error.receipt.message?.trim() || undefined,
    };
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

/** The safety margin kept inside the Station's replay window. */
const REPLAY_MARGIN_MS = 60 * 60 * 1000;

function withinReplayWindow(
  windowMs: number | undefined,
  issuedAt: number,
  now: number,
): boolean {
  return (
    typeof windowMs === 'number' &&
    Number.isFinite(windowMs) &&
    now - issuedAt < windowMs - REPLAY_MARGIN_MS
  );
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
 *
 * A Station remembers a run key only for a window it advertises
 * (`requestKeyReplayMs`). The browser records when each press's key was
 * issued and sends it again only while it is younger than that window, less
 * an hour's margin: past it the Station may have forgotten the key, and a
 * resend would start a second run. With no window advertised nothing is ever
 * sent again.
 */
export function useRunNow(
  job: SchedulerJob,
  hooks: {
    /** The press was answered: a run started. */
    onStarted?: () => void;
    /** The press failed for any reason (a run that ended in failure included). */
    onError?: (error: Error) => void;
  } = {},
) {
  const runJob = useRunJob();
  const runs = useRunsQuery();
  const providers = useSchedulerProviders();
  const provider = providers.data?.find(
    (candidate) => candidate.id === (job.provider || 'built-in'),
  );
  const replays = Boolean(
    provider?.capabilities?.includes('request-key-replay'),
  );
  const replayMs = provider?.requestKeyReplayMs;
  const [ranFailed, setRanFailed] = useState<{
    runId?: string;
    said?: string;
  } | null>(null);
  const write = useConfirmedWrite<
    { requestKey: string; issuedAt: number; target: string; jobId?: string },
    void
  >({
    // Only the press's own input is read here, never the latest render: a Check
    // sends what the press sent, so an automation that has since taken the
    // name cannot receive it (the Station refuses a key sent for another id).
    write: ({ requestKey, target, jobId }) => {
      setRanFailed(null);
      return new Promise<void>((resolve, reject) =>
        runJob.mutate(
          { target, requestKey, jobId },
          {
            onSuccess: () => {
              hooks.onStarted?.();
              resolve();
            },
            onError: (error: Error) => {
              hooks.onError?.(error);
              const failure = runNowFailure(error);
              if (failure.kind === 'ran-failed') {
                setRanFailed({ runId: failure.runId, said: failure.said });
                resolve();
              } else reject(error);
            },
          },
        ),
      );
    },
    replayable: ({ issuedAt }) =>
      replays && withinReplayWindow(replayMs, issuedAt, Date.now()),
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
            [
              'request_key_job_mismatch',
              // Who is asking, or a check script Station holds.
              'command-not-granted',
              'feature_preview_disabled',
              'check_scripts_unsupported',
              'check_script_review_required',
            ].includes(error.code ?? '')
          ? { said: error.message, retryable: false }
          : undefined,
  });
  const unsettled =
    write.state.kind === 'unconfirmed' || write.state.kind === 'checking';
  return {
    state: ranFailed ? ({ kind: 'idle' } as const) : write.state,
    /** The started run ended in failure; open it to see why. */
    ranFailed,
    start: () =>
      void write.run({
        requestKey: randomCorrelationId(),
        issuedAt: Date.now(),
        // The job this press is for: its name and, when it has one, its id.
        target: job.name,
        jobId: job.unattendedPrincipal?.jobId,
      }),
    check: () => void write.check(),
    retry: () => void write.retry(),
    /** Off while a press is on its way or its result is unknown. */
    pending: write.pending || runJob.isPending || (unsettled && !ranFailed),
  };
}
