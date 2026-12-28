import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import {
  ArrowRightGlyph,
  CheckGlyph,
  WarningGlyph,
} from '../../components/icons/Glyph';
import { HideableHeldReadNote } from '../../components/notifications/HideableHeldReadNote';
import { PageSection } from '../../components/PageSection';
import { jobLabel } from '../../components/scheduler/jobName';
import { RunOutputDialog } from '../../components/scheduler/RunOutputDialog';
import { occurrenceOf } from '../../components/scheduler/runLink';
import { useDeepLinkRunFocus } from '../../components/scheduler/useDeepLinkRunFocus';
import { useRunOutput } from '../../components/scheduler/useRunOutput';
import {
  Empty,
  ReadFailure,
  SkeletonBlock,
  useRetainedReadFailure,
} from '../../components/state';
import { LiveStatusGlyph } from '../../components/status/LiveStatusGlyph';
import { useRunsQuery } from '../../hooks/useScheduler';
import { durationText } from '../../utils/runTime';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { runMoment } from './AutomationFacts';
import { AutomationMonitor } from './AutomationMonitor';
import {
  ANSWER_IN_CHAT,
  type AutomationRun,
  automationRuns,
  findRunTarget,
  isWaiting,
  runDestination,
  runsSummary,
  skippedReason,
  WAITING_FOR_YOU,
} from './automationRuns';
import { OutcomeCells, OutcomeLegend } from './OutcomeStrip';
import type { useRunDestinations } from './useAutomationActions';

/** Runs the log shows before "Show more". */
const LOG_PREVIEW_ROWS = 5;
const STRIP_RUNS = 16;
const CHAT_ARRIVES_MS = 2_000;

const OUTCOME_WORDS: Record<AutomationRun['outcome'], string> = {
  worked: 'Worked',
  failed: 'Failed',
  skipped: 'Skipped',
  interrupted: WORK_STATUS_WORDS.interrupted,
  unknown: 'Outcome unknown',
  running: WORK_STATUS_WORDS.working,
};

function RunOutcomeGlyph({
  outcome,
  waiting,
}: {
  outcome: AutomationRun['outcome'];
  waiting: boolean;
}) {
  if (waiting) return <LiveStatusGlyph kind="needs-you" />;
  if (outcome === 'worked') return <CheckGlyph />;
  if (outcome === 'failed')
    return <LiveStatusGlyph kind="failed" animate={false} />;
  if (outcome === 'running') return <LiveStatusGlyph kind="working" />;
  // A routine skip is not an alarm: it is the strip's own muted cell.
  if (outcome === 'skipped')
    return (
      <span
        className="automations-strip__cell automations-strip__cell--skipped"
        aria-hidden="true"
      />
    );
  return <WarningGlyph />;
}

/**
 * This automation's runs as the page reads them: the rows, newest first.
 * The run list is read again when the page is entered, and an empty list is
 * not said until that read has answered, so a stale snapshot never says "No
 * runs yet".
 */
export function useAutomationRunRows(job: SchedulerJob) {
  const query = useRunsQuery({ refetchOnMount: 'always' });
  const rows = useMemo(
    () => automationRuns(query.data ?? [], job),
    [job, query.data],
  );
  // The first run in a chat of its own is listed before that chat exists.
  // Until the row names it, nothing leads there and nobody sees it wait.
  const chatToCome =
    Boolean(job.target) &&
    rows.some((row) => row.outcome === 'running' && !row.conversationId);
  const { refetch } = query;
  useEffect(() => {
    if (!chatToCome) return;
    const timer = setInterval(() => void refetch(), CHAT_ARRIVES_MS);
    return () => clearInterval(timer);
  }, [chatToCome, refetch]);
  return { query, rows };
}

function RunRow({
  row,
  job,
  focused,
  focusRef,
  destinations,
  waiting,
  onOutput,
}: {
  row: AutomationRun;
  job: SchedulerJob;
  focused: boolean;
  focusRef: React.RefObject<HTMLLIElement | null>;
  destinations: ReturnType<typeof useRunDestinations>;
  /** Its chat asks something, and the run goes on once that is answered. */
  waiting: boolean;
  onOutput: (row: AutomationRun) => void;
}) {
  const destination = runDestination(row, job);
  const outcome = waiting ? WAITING_FOR_YOU : OUTCOME_WORDS[row.outcome];
  const step = waiting ? ANSWER_IN_CHAT : destination?.label;
  const when = runMoment(Date.parse(row.startedAt));
  return (
    <li
      ref={focused ? focusRef : undefined}
      tabIndex={focused ? -1 : undefined}
      // A run with somewhere to go is a link row: on a phone the whole row
      // is its link, with a trailing chevron (page-layout.css).
      className={`automation-page__run automation-page__run--${row.outcome}${destination ? ' page-link-row' : ''}`}
      data-run-id={row.id}
    >
      <span className="automation-page__run-glyph">
        <RunOutcomeGlyph outcome={row.outcome} waiting={waiting} />
      </span>
      <span className="automation-page__run-when">{when}</span>
      <span className="automation-page__run-what">
        <span className="automation-page__run-outcome">
          <strong>{outcome}</strong>
          {row.manual && row.outcome !== 'skipped' ? ' · run now' : ''}
          {row.run.attempt > 1 ? ` · on try ${row.run.attempt}` : ''}
        </span>
        {row.dueAt && (
          <span className="automation-page__muted">
            Was due {runMoment(Date.parse(row.dueAt))}.
          </span>
        )}
        {row.outcome === 'skipped' && (
          <span className="automation-page__muted">
            {skippedReason(row.run)}
          </span>
        )}
        {row.reason && (
          <span className="automation-page__muted automation-page__run-reason">
            {row.reason}
          </span>
        )}
      </span>
      <span className="automation-page__run-end">
        {row.outcome !== 'skipped' && row.durationSecs !== undefined && (
          <span className="automation-page__run-length">
            {durationText(row.durationSecs)}
          </span>
        )}
        {destination ? (
          <Button
            variant="ghost"
            tone="link"
            className="page-link-row__target"
            aria-label={`${when}, ${outcome.toLowerCase()}, ${step?.toLowerCase()}`}
            onClick={() =>
              destination.kind === 'chat'
                ? void destinations.openChat(destination.conversationId)
                : destination.kind === 'output'
                  ? onOutput(row)
                  : void destinations.openTask(row)
            }
          >
            <span className="page-link-row__label">{step}</span>
            <span className="page-link-row__chevron" aria-hidden="true">
              <ArrowRightGlyph />
            </span>
          </Button>
        ) : null}
      </span>
    </li>
  );
}

const NO_CHATS: ReadonlySet<string> = new Set();

/** The Runs card: the strip, its legend and the log. */
export function AutomationRunsSection({
  job,
  rows,
  query,
  runTarget,
  linkArrival,
  destinations,
  history,
  waitingChats = NO_CHATS,
}: {
  job: SchedulerJob;
  rows: readonly AutomationRun[];
  query: ReturnType<typeof useAutomationRunRows>['query'];
  runTarget: string | null;
  /** The page's `useLinkArrival` for `runTarget`. */
  linkArrival: number;
  destinations: ReturnType<typeof useRunDestinations>;
  /** What else happened to it, below its runs. */
  history?: React.ReactNode;
  /** Chats that ask this person something. */
  waitingChats?: ReadonlySet<string>;
}) {
  const output = useRunOutput();
  const [showAll, setShowAll] = useState(false);
  const focusRef = useRef<HTMLLIElement | null>(null);
  const target = findRunTarget(rows, runTarget);
  const targetIndex = target ? rows.indexOf(target) : -1;
  const expanded = showAll || targetIndex >= LOG_PREVIEW_ROWS;
  const visible = expanded ? rows : rows.slice(0, LOG_PREVIEW_ROWS);
  const targetId = target?.id;
  useDeepLinkRunFocus(runTarget, targetId, focusRef, linkArrival);

  const finished = rows
    .filter((row) => row.outcome !== 'running')
    .slice(0, STRIP_RUNS);
  const summary = runsSummary(finished);
  const outcomes = finished
    .map((row) => row.outcome as Exclude<AutomationRun['outcome'], 'running'>)
    .reverse();
  // A read that failed stays a failure while it is retried (the card does not
  // flicker to a skeleton), and neither it nor a read still on the wire is
  // ever said as "hasn't run yet": only a read that answered empty is.
  const failure = useRetainedReadFailure(query, { held: true });
  const waiting =
    rows.length === 0 && (query.isPending || !query.isFetchedAfterMount);
  const runMissing =
    Boolean(runTarget) &&
    !failure &&
    query.data !== undefined &&
    query.isFetchedAfterMount &&
    !target;

  // A read that failed with nothing cached to show is the family's failure row
  // and Retry, alone in the card. Runs held from an earlier answer keep their
  // place, with the one held note above them ("From 4:52 PM · Refresh", or
  // "Offline · from 4:52 PM" with no action).
  const failureNotice = failure ? (
    <ReadFailure
      className="automation-page__notice"
      thing="run history"
      failure={failure}
      onRetry={() => void query.refetch()}
    />
  ) : null;
  const heldNote = (
    <HideableHeldReadNote
      className="automation-page__notice"
      since={query.dataUpdatedAt}
      failed={Boolean(failure)}
      warning={{
        id: 'automation-runs',
        label: 'Runs could not be refreshed',
        facts: [failure?.detail],
      }}
      retrying={failure?.retrying ?? false}
      onRefresh={failure?.retryable ? () => void query.refetch() : undefined}
    />
  );

  let body: React.ReactNode;
  if (failure && rows.length === 0) body = failureNotice;
  else if (waiting)
    body = <SkeletonBlock count={3} label="Loading run history" />;
  else if (rows.length === 0)
    body = <Empty variant="compact" label="Hasn’t run yet" />;
  else
    body = (
      <>
        {heldNote}
        {finished.length > 0 && (
          <div className="automation-page__strip">
            <OutcomeCells
              outcomes={outcomes}
              label={summary}
              className="automation-strip--page"
            />
            <span className="automation-page__muted">{summary}</span>
          </div>
        )}
        <ul className="automation-page__runs" aria-label="Runs">
          {visible.map((row) => (
            <RunRow
              key={occurrenceOf(row.run)}
              row={row}
              job={job}
              focused={row.id === targetId}
              focusRef={focusRef}
              destinations={destinations}
              waiting={isWaiting(row, waitingChats)}
              onOutput={({ run }) => void output.open(run)}
            />
          ))}
        </ul>
        {rows.length > LOG_PREVIEW_ROWS && !expanded && (
          <Button
            variant="ghost"
            tone="link"
            className="automation-page__more"
            onClick={() => setShowAll(true)}
          >
            {`Show ${rows.length - LOG_PREVIEW_ROWS} more`}
          </Button>
        )}
      </>
    );

  return (
    <PageSection
      title="Runs"
      className="automation-page__card"
      actions={
        finished.length > 0 && (
          <OutcomeLegend
            jobs={[{ ...job, recentOutcomes: { outcomes, more: false } }]}
          />
        )
      }
    >
      {runMissing && (
        <p
          role="status"
          className="automation-page__muted automation-page__notice"
        >
          That run is no longer available.
        </p>
      )}
      {job.monitor && (
        <AutomationMonitor
          key={job.unattendedPrincipal?.jobId ?? job.name}
          name={job.name}
          jobId={job.unattendedPrincipal?.jobId}
          monitor={job.monitor}
          state={job.monitorState}
        />
      )}
      {body}
      {history}
      <RunOutputDialog output={output} subtitle={jobLabel(job)} />
    </PageSection>
  );
}
