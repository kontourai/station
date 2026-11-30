import type { RunStatus, RunSummary } from '@kontourai/station-contracts/runs';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigation } from '../../contexts/NavigationContext';
import {
  useFetchRunOutputRef,
  useResolveIndeterminateJobMonitor,
  useRestartJobMonitor,
  useRunsQuery,
  useSchedulerJobs,
} from '../../hooks/useScheduler';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../../lib/startup-presentation';
import { isPlainLeftClick } from '../../utils/attentionOpen';
import { relativeTimeAgo } from '../../utils/relativeTime';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import {
  CheckGlyph,
  CloseGlyph,
  TimeGlyph,
  WarningGlyph,
} from '../icons/Glyph';
import {
  describeReadFailure,
  Empty,
  ErrorState,
  SkeletonBlock,
  useRetainedReadFailure,
} from '../state';
import { jobLabel } from './jobName';
import './JobDetail.css';

/**
 * `RunStatus` is a 7-member tri-state, not a boolean: only `completed` is a
 * genuine success and only `failed`/`cancelled` are genuine failures. Every
 * other value (`queued`, `starting`, `running`, `waiting_for_approval`) is
 * still in flight — none of them are a failure, and rendering them as one
 * (the previous `status === 'completed' ? ok : fail` check did exactly that)
 * shows an in-progress or user-actionable run as already broken.
 *
 * `waiting_for_approval` is singled out as its own "attention" tone rather
 * than folded into "pending": it is the one state where the run is stalled
 * on *this user*, not on the system, so it reads differently from "still
 * running" at a glance.
 */
function runStatusVisual(status: RunStatus): {
  tone: 'ok' | 'fail' | 'pending' | 'attention';
  label: string;
} {
  switch (status) {
    case 'completed':
      return { tone: 'ok', label: 'Completed' };
    case 'failed':
      return { tone: 'fail', label: 'Failed' };
    case 'cancelled':
      return { tone: 'fail', label: 'Cancelled' };
    case 'waiting_for_approval':
      return { tone: 'attention', label: 'Waiting for approval' };
    case 'queued':
      return { tone: 'pending', label: 'Queued' };
    case 'starting':
      return { tone: 'pending', label: 'Starting' };
    case 'running':
      return { tone: 'pending', label: 'Running' };
    default: {
      // Exhaustive by construction: adding a RunStatus without deciding its
      // tone is a COMPILE error here, not a silent default. That matters
      // because the silent default this replaces returned `pending` -- so a
      // new terminal-failure status would have rendered as "still running",
      // which is the same defect this whole change exists to remove, one
      // status later (archive#3238).
      const unhandled: never = status;
      // Runtime belt-and-braces for a value that escaped the type (a payload
      // from a newer server). `attention` rather than `pending`: an
      // unrecognised state is something to look at, never something to
      // report as calmly in-flight.
      return { tone: 'attention', label: String(unhandled) };
    }
  }
}

/** A run's occurrence: its log id without the attempt suffix. */
function occurrenceOf(run: RunSummary): string {
  const logId =
    typeof run.metadata?.legacyLogId === 'string'
      ? run.metadata.legacyLogId
      : run.runId;
  const suffix = `-${run.attempt}`;
  return logId.endsWith(suffix) ? logId.slice(0, -suffix.length) : logId;
}

/** The shared sentence form ("5m ago"); "never" before a first run. */
export function relTime(iso: string | null) {
  if (!iso) return 'never';
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  return relativeTimeAgo(at, Date.now());
}

/**
 * An INSTANT, in the reader's own zone.
 *
 * #1536 R1: one convention for instants across the schedule panel — this and
 * `CronPreview`'s occurrence list both render in the reader's zone with a short
 * zone label, so "Next Fire" here and "Next fires" there cannot be read as
 * disagreeing. The zone label is the part that was missing: an unlabelled local
 * time beside a rule stated in ANOTHER zone (the schedule's) invited exactly
 * that comparison. The RULE stays in the schedule's zone — see `cronToHuman`.
 */
export function localTime(iso: string | null) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
}

export function JobDetail({
  name,
  autoOpenRun,
  providerId,
}: {
  name: string;
  autoOpenRun?: string | null;
  providerId?: string;
}) {
  const { navigate } = useNavigation();
  const runsQuery = useRunsQuery();
  const { data: runs = [] } = runsQuery;
  const retainedFailure = useRetainedReadFailure(runsQuery);
  const { data: jobs = [] } = useSchedulerJobs();
  const restartMonitor = useRestartJobMonitor();
  const resolveMonitor = useResolveIndeterminateJobMonitor();
  const fetchOutput = useFetchRunOutputRef();
  const [viewIdx, setViewIdx] = useState<number | null>(null);
  const [outputContent, setOutputContent] = useState<string | null>(null);
  const autoFocused = useRef<{
    link: string;
    runId: string;
    row: HTMLTableRowElement;
  } | null>(null);
  const focusedRunRef = useRef<HTMLTableRowElement>(null);

  const scheduleRuns = useMemo(
    () =>
      runs.filter(
        (run: RunSummary) =>
          run.source === 'schedule' &&
          run.sourceId === name &&
          (!providerId || run.providerId === providerId),
      ),
    [name, providerId, runs],
  );
  const reversedRuns = useMemo(
    () => [...scheduleRuns].reverse(),
    [scheduleRuns],
  );
  const thisJob = jobs.find((job) => job.name === name);
  const monitor = thisJob?.monitor;
  const monitorState = thisJob?.monitorState;
  const taskHref = monitorState?.triggeredTaskId
    ? `/tasks/${encodeURIComponent(monitorState.triggeredTaskId)}`
    : null;

  const handleViewOutput = useCallback(
    async (i: number) => {
      setViewIdx(i);
      setOutputContent(null);
      try {
        const run = reversedRuns[i];
        const outputRef = run.outputRef;
        if (!outputRef) {
          setOutputContent(run.failureMessage || 'No output available');
          return;
        }
        const data = await fetchOutput.mutateAsync(outputRef);
        setOutputContent(data.content);
      } catch {
        setOutputContent('Failed to load output');
      }
    },
    [fetchOutput, reversedRuns],
  );

  // The run a link names, by its run id, the log id a notification carries,
  // or its output's id: the one row that takes focus.
  const targetRunId = useMemo(() => {
    if (!autoOpenRun) return undefined;
    const qualifiedLogId = autoOpenRun.startsWith('schedule:')
      ? autoOpenRun.split(':').at(-1)
      : autoOpenRun;
    let logId = qualifiedLogId;
    try {
      logId = qualifiedLogId ? decodeURIComponent(qualifiedLogId) : undefined;
    } catch {
      // An undecodable link names no run.
    }
    const named = reversedRuns.find(
      (run) =>
        run.runId === autoOpenRun ||
        run.metadata?.legacyLogId === logId ||
        run.outputRef?.artifactId === logId,
    );
    if (!named) return undefined;
    // A retry's attempts share one occurrence, and the link lands on the
    // newest of them: the scheduler gives them the same start time, so the
    // attempt number decides.
    const occurrence = occurrenceOf(named);
    return reversedRuns
      .filter((run) => occurrenceOf(run) === occurrence)
      .reduce((best, run) => (run.attempt > best.attempt ? run : best), named)
      .runId;
  }, [autoOpenRun, reversedRuns]);

  // Focus lands on the named run once. The read that brings the newest
  // attempt can arrive after the first render (a cached older attempt is
  // shown first), so when the target moves to another attempt of the same
  // link, focus follows it, unless the person has already moved on to
  // another control. A control inside the old row (its Output button) is
  // another control: only focus on the row itself is handed over.
  useEffect(() => {
    if (!autoOpenRun || !targetRunId) return;
    const apply = () => {
      const row = focusedRunRef.current;
      if (!row) return;
      const done = autoFocused.current;
      if (done?.link === autoOpenRun) {
        if (done.runId === targetRunId) return;
        const active = document.activeElement;
        const lostItself =
          (!active || active === document.body) &&
          (!done.row.isConnected || !done.row.hasAttribute('tabindex'));
        if (!lostItself && active !== done.row) {
          autoFocused.current = { link: autoOpenRun, runId: targetRunId, row };
          return;
        }
      }
      autoFocused.current = { link: autoOpenRun, runId: targetRunId, row };
      row.focus();
    };
    // The launch intro makes the app inert, and focus on an inert row is
    // lost: a deep link waits for the intro to finish, as the other
    // first-focus sites do.
    if (initialStartupIsActive()) return afterInitialStartup(apply);
    apply();
  }, [autoOpenRun, targetRunId]);

  const handleDownload = () => {
    if (!outputContent || viewIdx === null) return;
    const blob = new Blob([outputContent], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${reversedRuns[viewIdx].sourceId || 'run'}-${reversedRuns[viewIdx].attempt}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const monitorDetail = monitor ? (
    <section className="schedule__detail-monitor" aria-label="Monitor">
      <h3>Monitor</h3>
      <p>
        {monitor.kind} · {monitor.objective}
      </p>
      <p>Target: {monitor.target}</p>
      <p>
        Last probe: {monitorState?.lastOutcome ?? 'unavailable'} at{' '}
        {monitorState?.lastObservedAt ?? 'not observed'}
      </p>
      <p>
        Fingerprint:{' '}
        {monitorState?.lastTriggeredFingerprint ??
          monitorState?.lastSuccessfulFingerprint ??
          'unknown'}
      </p>
      <p>
        Task:{' '}
        {taskHref ? (
          <a
            href={taskHref}
            onClick={(event) => {
              if (!isPlainLeftClick(event)) return;
              event.preventDefault();
              navigate(taskHref);
            }}
          >
            {monitorState?.triggeredTaskId}
          </a>
        ) : (
          'unavailable'
        )}{' '}
        · Usage: {monitorState?.usageKnown === true ? 'observed' : 'unknown'}
      </p>
      <p>
        Used: {monitorState?.completedTurns ?? 0} turns ·{' '}
        {monitorState?.consumedTokens ?? 0} tokens ·{' '}
        {monitorState?.consumedRuntimeMs ?? 0}ms
      </p>
      <p>
        Budget: {monitor.budget?.maxTurns ?? '—'} turns ·{' '}
        {monitor.budget?.maxTokens ?? '—'} tokens ·{' '}
        {monitor.budget?.maxRuntimeMs ?? '—'}ms
      </p>
      <p>
        Next action:{' '}
        {monitorState?.nextAction ?? 'Observe the next scheduled probe.'}
      </p>
      {monitorState?.usageKnown === false ? (
        <>
          <p className="schedule__monitor-resolution" role="status">
            This run’s usage wasn’t reported, so the monitor is paused. Resolve
            it from Task evidence to continue.
          </p>
          {monitorState.triggerId ? (
            <Button
              onClick={() => {
                const triggerId = monitorState.triggerId;
                if (triggerId)
                  resolveMonitor.mutate({ target: name, triggerId });
              }}
              disabled={resolveMonitor.isPending}
            >
              Resolve from Task evidence
            </Button>
          ) : null}
        </>
      ) : null}
      {monitorState?.lastOutcome === 'terminal' &&
      monitorState.usageKnown !== false ? (
        <Button
          onClick={() => restartMonitor.mutate(name)}
          disabled={restartMonitor.isPending}
        >
          Restart monitor
        </Button>
      ) : null}
    </section>
  ) : null;

  const historyFailure =
    retainedFailure ??
    (runsQuery.error
      ? {
          error: runsQuery.error,
          retrying: runsQuery.fetchStatus !== 'idle',
        }
      : null);
  const historyNotice = historyFailure ? (
    <ErrorState
      variant="compact"
      title="Run history unavailable"
      description={describeReadFailure(historyFailure.error)}
      action={
        <Button
          size="sm"
          pending={historyFailure.retrying}
          onClick={() => void runsQuery.refetch()}
        >
          Retry
        </Button>
      }
    />
  ) : runsQuery.isPending ? (
    <SkeletonBlock count={3} label="Loading run history" />
  ) : null;

  if (!reversedRuns.length)
    return (
      <>
        {monitorDetail}
        {historyNotice ?? <Empty variant="compact" label="No run history" />}
      </>
    );

  return (
    <div className="schedule__detail-logs-wrap">
      {monitorDetail}
      {historyNotice}
      <table className="schedule__logs">
        <thead>
          <tr>
            <th>Started at</th>
            <th>Status</th>
            <th>Duration</th>
            <th>Missed</th>
            <th>Type</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {reversedRuns.map((r, i: number) => {
            const visual =
              r.metadata?.schedulerState === 'indeterminate'
                ? ({ tone: 'attention', label: 'Indeterminate' } as const)
                : runStatusVisual(r.status);
            const focused = r.runId === targetRunId;
            const StatusGlyph =
              visual.tone === 'ok'
                ? CheckGlyph
                : visual.tone === 'fail'
                  ? CloseGlyph
                  : visual.tone === 'attention'
                    ? WarningGlyph
                    : TimeGlyph;
            return (
              <tr
                key={r.runId}
                ref={focused ? focusedRunRef : undefined}
                className={focused ? 'schedule__log--focused' : undefined}
                data-run-id={r.runId}
                tabIndex={focused ? -1 : undefined}
              >
                <td>
                  {new Date(r.startedAt).toLocaleString(undefined, {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </td>
                {/* No aria-label/title here: the status word is now visible
                    text inside the cell, and an element name overrides its
                    contents — labelling this "Failed" would have hidden the
                    failure reason beside it from assistive technology. */}
                <td
                  className={`schedule__log-status schedule__log-status--${visual.tone}`}
                >
                  <span className="schedule__status-pill">
                    <StatusGlyph />
                    <span>{visual.label}</span>
                  </span>
                  {r.failureMessage && (
                    <span className="schedule__failure-reason">
                      {r.failureMessage}
                    </span>
                  )}
                </td>
                <td>
                  {typeof r.metadata?.durationSecs === 'number'
                    ? `${r.metadata.durationSecs.toFixed(1)}s`
                    : '-'}
                </td>
                <td>
                  {(r.metadata?.missedCount as number | undefined) || '-'}
                </td>
                <td>
                  {r.metadata?.manual ? 'manual' : 'cron'}
                  {r.attempt > 1
                    ? ` (retry ${r.attempt - 1}/${(r.maxAttempts ?? 1) - 1})`
                    : ''}
                </td>
                <td>
                  <Button
                    size="sm"
                    onClick={() => handleViewOutput(i)}
                    disabled={
                      (!r.outputRef && !r.failureMessage) ||
                      (fetchOutput.isPending && viewIdx === i)
                    }
                  >
                    Output
                  </Button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {viewIdx !== null && (
        // Was a hand-rolled overlay: no focus trap, no Escape, no focus
        // restoration — a dialog in appearance only. On the shared `Dialog` it
        // gets all three, plus the one dialog chrome (SHELL-02).
        <Dialog
          eyebrow="Automations"
          title={`${thisJob ? jobLabel(thisJob) : name} — Run Output`}
          closeLabel="Close run output"
          onClose={() => setViewIdx(null)}
          size="lg"
          footer={
            <Button
              variant="primary"
              onClick={handleDownload}
              disabled={!outputContent}
            >
              Download
            </Button>
          }
        >
          {outputContent === null ? (
            <SkeletonBlock count={3} label="Loading run output" />
          ) : (
            <pre className="schedule__output-modal-body">{outputContent}</pre>
          )}
        </Dialog>
      )}
    </div>
  );
}
