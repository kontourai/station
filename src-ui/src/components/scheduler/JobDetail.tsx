import type { RunStatus, RunSummary } from '@kontourai/station-contracts/runs';
import { Fragment, useMemo, useRef } from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useRunsQuery } from '../../hooks/useScheduler';
import { relativeTimeAgo } from '../../utils/relativeTime';
import { durationText, runInstant } from '../../utils/runTime';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { HideableHeldReadNote } from '../notifications/HideableHeldReadNote';
import { StatusChip } from '../StatusChip';
import {
  Empty,
  ErrorState,
  ReadFailure,
  SkeletonBlock,
  useRetainedReadFailure,
} from '../state';
import { lateRunDue, occurrenceOf, runMatchesLink } from './runLink';
import { useDeepLinkRunFocus } from './useDeepLinkRunFocus';
import { useRunOutput } from './useRunOutput';
import './JobDetail.css';

const RUN_TONE = {
  idle: 'neutral',
  fail: 'negative',
  attention: 'caution',
  pending: 'active',
} as const;

/** A completed or canceled run is at rest. Only a failure uses the error tone. */
function runStatusVisual(status: RunStatus): {
  tone: 'idle' | 'fail' | 'pending' | 'attention';
  label: string;
} {
  switch (status) {
    case 'outcome_unknown':
      return { tone: 'attention', label: 'Outcome unknown' };
    case 'completed':
      return { tone: 'idle', label: WORK_STATUS_WORDS.idle };
    case 'failed':
      return { tone: 'fail', label: WORK_STATUS_WORDS.failed };
    case 'cancelled':
      return { tone: 'idle', label: WORK_STATUS_WORDS.canceled };
    case 'request_unavailable':
      return { tone: 'attention', label: 'Request unavailable' };
    case 'waiting_for_approval':
      return { tone: 'attention', label: WORK_STATUS_WORDS.needsYou };
    case 'queued':
      return { tone: 'pending', label: 'Queued' };
    case 'starting':
      return { tone: 'pending', label: 'Starting' };
    case 'running':
      return { tone: 'pending', label: WORK_STATUS_WORDS.working };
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
 * the occurrence list both render their timestamps with a short
 * zone label, so "Next Fire" here and "Next fires" there cannot be read as
 * disagreeing. The zone label is the part that was missing: an unlabelled local
 * time beside a rule stated in ANOTHER zone (the schedule's) invited exactly
 * that comparison. The RULE stays in the schedule's zone — see `cronToHuman`.
 */
export function localTime(iso: string | null) {
  if (!iso) return '-';
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  return runInstant(at, { date: true, zone: true });
}

export function JobDetail({
  name,
  displayName = name,
  autoOpenRun,
  providerId,
  showHistoryNotice = true,
  linkArrival,
}: {
  name: string;
  displayName?: string;
  autoOpenRun?: string | null;
  providerId?: string;
  /**
   * Draw the history's loading and failure notice beside the table. A caller
   * that already says it above the table (the Automation page's Runs card)
   * passes false, so the notice is drawn once.
   */
  showHistoryNotice?: boolean;
  /** The page's `useLinkArrival` for `autoOpenRun`, when the page owns it. */
  linkArrival?: number;
}) {
  const mobile = useIsMobile();
  const runsQuery = useRunsQuery();
  const { data: runs = [] } = runsQuery;
  const historyFailure = useRetainedReadFailure(runsQuery, { held: true });
  const output = useRunOutput();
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

  // The run a link names, by its run id, the log id a notification carries,
  // or its output's id: the one row that takes focus.
  const targetRunId = useMemo(() => {
    if (!autoOpenRun) return undefined;
    const named = reversedRuns.find((run) => runMatchesLink(run, autoOpenRun));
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

  // Focus lands on the named run once, and only while it is still unclaimed.
  useDeepLinkRunFocus(autoOpenRun, targetRunId, focusedRunRef, linkArrival);

  // Only output Station fetched is downloadable: a recorded failure message
  // and a failed read are not the run's output.
  const handleDownload = () => {
    const { selected } = output;
    if (selected?.view.kind !== 'text') return;
    const blob = new Blob([selected.view.content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${selected.run.sourceId || 'run'}-${selected.run.attempt}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Runs held from an earlier answer keep their place under the one held note
  // ("From 4:52 PM · Refresh", or "Offline · from 4:52 PM"); the failure row is
  // only for a read with nothing to show.
  const historyNotice =
    reversedRuns.length > 0 ? (
      <HideableHeldReadNote
        since={runsQuery.dataUpdatedAt}
        failed={Boolean(historyFailure)}
        warning={{
          id: `automation-run-history:${providerId ?? ''}:${name}`,
          label: `Run history for ${displayName} could not be refreshed`,
          facts: [historyFailure?.detail],
        }}
        retrying={historyFailure?.retrying ?? false}
        onRefresh={
          historyFailure?.retryable ? () => void runsQuery.refetch() : undefined
        }
      />
    ) : historyFailure ? (
      <ReadFailure
        thing="run history"
        failure={historyFailure}
        onRetry={() => void runsQuery.refetch()}
      />
    ) : runsQuery.isPending ? (
      <SkeletonBlock count={3} label="Loading run history" />
    ) : null;

  const notice = showHistoryNotice ? historyNotice : null;
  if (!reversedRuns.length)
    return notice ?? <Empty variant="compact" label="No run history" />;

  return (
    <div className="schedule__detail-logs-wrap">
      {notice}
      <table className="schedule__logs" data-mobile={mobile || undefined}>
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
          {reversedRuns.map((r) => {
            const visual =
              r.metadata?.schedulerState === 'indeterminate'
                ? ({ tone: 'attention', label: 'Indeterminate' } as const)
                : runStatusVisual(r.status);
            const focused = r.runId === targetRunId;
            const due = lateRunDue(r);
            return (
              <Fragment key={r.runId}>
                <tr
                  ref={focused ? focusedRunRef : undefined}
                  className={
                    [
                      focused ? 'schedule__log--focused' : undefined,
                      r.failureMessage
                        ? 'schedule__log--has-reason'
                        : undefined,
                    ]
                      .filter(Boolean)
                      .join(' ') || undefined
                  }
                  data-run-id={r.runId}
                  tabIndex={focused ? -1 : undefined}
                >
                  <td>
                    {runInstant(Date.parse(r.startedAt), { date: true })}
                    {due &&
                      ` (was due ${runInstant(Date.parse(due), { date: true })})`}
                  </td>
                  {/* No aria-label/title here: the status word is now visible
                    text inside the cell, and an element name overrides its
                    contents — labelling this "Failed" would have hidden the
                    failure reason beside it from assistive technology. */}
                  <td
                    className={`schedule__log-status schedule__log-status--${visual.tone}`}
                  >
                    {/* The shared chip, as Imported and Not finished are drawn:
                      a soft fill in the tone, not an outlined capsule. */}
                    <StatusChip
                      tone={RUN_TONE[visual.tone]}
                      workStatus={visual.label}
                      running={visual.tone === 'pending'}
                    >
                      {visual.label}
                    </StatusChip>
                  </td>
                  <td>
                    <span className="schedule__log-label" aria-hidden="true">
                      Duration
                    </span>
                    {durationText(
                      typeof r.metadata?.durationSecs === 'number'
                        ? r.metadata.durationSecs
                        : undefined,
                    )}
                  </td>
                  <td>
                    <span className="schedule__log-label" aria-hidden="true">
                      Missed
                    </span>
                    {(r.metadata?.missedCount as number | undefined) || '-'}
                  </td>
                  <td>
                    <span className="schedule__log-label" aria-hidden="true">
                      Type
                    </span>
                    {r.metadata?.manual ? 'manual' : 'cron'}
                    {r.attempt > 1
                      ? ` (retry ${r.attempt - 1}/${(r.maxAttempts ?? 1) - 1})`
                      : ''}
                  </td>
                  <td>
                    <Button
                      size="sm"
                      onClick={() => void output.open(r)}
                      disabled={
                        (!r.outputRef && !r.failureMessage) ||
                        (output.selected?.run.runId === r.runId &&
                          output.selected.view.kind === 'loading')
                      }
                    >
                      Output
                    </Button>
                  </td>
                </tr>
                {/* The reason sits under its run at the table's full width, so a
                  narrow screen never wraps it a word to a line. */}
                {r.failureMessage && (
                  <tr className="schedule__failure-row">
                    <td colSpan={6}>
                      <span className="schedule__failure-reason">
                        {r.failureMessage}
                      </span>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {output.selected && (
        // Was a hand-rolled overlay: no focus trap, no Escape, no focus
        // restoration — a dialog in appearance only. On the shared `Dialog` it
        // gets all three, plus the one dialog chrome (SHELL-02).
        <Dialog
          title="Run output"
          subtitle={displayName}
          closeLabel="Close run output"
          onClose={output.close}
          size="lg"
          footer={
            <Button
              variant="primary"
              onClick={handleDownload}
              disabled={output.selected.view.kind !== 'text'}
            >
              Download
            </Button>
          }
        >
          {output.selected.view.kind === 'loading' ? (
            <SkeletonBlock count={3} label="Loading run output" />
          ) : output.selected.view.kind === 'error' ? (
            <ErrorState
              variant="compact"
              title="Couldn't load output"
              onRetry={() => {
                if (output.selected) void output.open(output.selected.run);
              }}
            />
          ) : (
            <pre className="schedule__output-modal-body">
              {output.selected.view.kind === 'text'
                ? output.selected.view.content
                : output.selected.view.text}
            </pre>
          )}
        </Dialog>
      )}
    </div>
  );
}
