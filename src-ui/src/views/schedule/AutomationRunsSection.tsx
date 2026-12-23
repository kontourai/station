import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { useMemo, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import {
  ArrowRightGlyph,
  CheckGlyph,
  WarningGlyph,
} from '../../components/icons/Glyph';
import { HideableHeldReadNote } from '../../components/notifications/HideableHeldReadNote';
import { PageSection } from '../../components/PageSection';
import { JobDetail } from '../../components/scheduler/JobDetail';
import { useDeepLinkRunFocus } from '../../components/scheduler/useDeepLinkRunFocus';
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
  type AutomationRun,
  automationRuns,
  findRunTarget,
  runDestination,
  runsSummary,
  skippedReason,
} from './automationRuns';
import { OutcomeCells, OutcomeLegend } from './ScheduleAutomationList';
import type { useRunDestinations } from './useAutomationActions';

/** Runs the log shows before "Show more". */
const LOG_PREVIEW_ROWS = 5;
const STRIP_RUNS = 16;

const OUTCOME_WORDS: Record<AutomationRun['outcome'], string> = {
  worked: 'Worked',
  failed: 'Failed',
  skipped: 'Skipped',
  unknown: 'Outcome unknown',
  running: WORK_STATUS_WORDS.working,
};

function RunOutcomeGlyph({ outcome }: { outcome: AutomationRun['outcome'] }) {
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
  return { query, rows };
}

function RunRow({
  row,
  job,
  focused,
  focusRef,
  destinations,
}: {
  row: AutomationRun;
  job: SchedulerJob;
  focused: boolean;
  focusRef: React.RefObject<HTMLLIElement | null>;
  destinations: ReturnType<typeof useRunDestinations>;
}) {
  const destination = runDestination(row, job);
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
        <RunOutcomeGlyph outcome={row.outcome} />
      </span>
      <span className="automation-page__run-when">{when}</span>
      <span className="automation-page__run-what">
        <strong>{OUTCOME_WORDS[row.outcome]}</strong>
        {row.manual && row.outcome !== 'skipped' ? ' · run now' : ''}
        {row.outcome === 'skipped' && (
          <span className="automation-page__muted">{skippedReason()}</span>
        )}
        {row.reason && (
          <span className="automation-page__muted automation-page__run-reason">
            {row.reason}
          </span>
        )}
      </span>
      <span className="automation-page__run-end">
        <span className="automation-page__run-length">
          {row.outcome === 'skipped' ? '—' : durationText(row.durationSecs)}
        </span>
        {destination ? (
          <Button
            variant="ghost"
            tone="link"
            className="page-link-row__target"
            aria-label={`${when}, ${OUTCOME_WORDS[row.outcome].toLowerCase()}, ${destination.label.toLowerCase()}`}
            onClick={() =>
              destination.kind === 'chat'
                ? void destinations.openChat(destination.conversationId)
                : void destinations.openTask(row)
            }
          >
            <span className="page-link-row__label">{destination.label}</span>
            <span className="page-link-row__chevron" aria-hidden="true">
              <ArrowRightGlyph />
            </span>
          </Button>
        ) : null}
      </span>
    </li>
  );
}

/** The Runs card: the strip, its legend and the log. */
export function AutomationRunsSection({
  job,
  rows,
  query,
  runTarget,
  linkArrival,
  destinations,
}: {
  job: SchedulerJob;
  rows: readonly AutomationRun[];
  query: ReturnType<typeof useAutomationRunRows>['query'];
  runTarget: string | null;
  /** The page's `useLinkArrival` for `runTarget`. */
  linkArrival: number;
  destinations: ReturnType<typeof useRunDestinations>;
}) {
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
  // A file-output or monitor automation has no chat to open: its log is the
  // run table, which also shows each run's output.
  const plainLog = !(job.target || job.projectId) || Boolean(job.monitor);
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
        <div className="automation-page__strip">
          <OutcomeCells
            outcomes={outcomes}
            label={summary}
            className="automation-strip--page"
          />
          <span className="automation-page__muted">{summary}</span>
        </div>
        {plainLog ? (
          <JobDetail
            name={job.name}
            displayName={job.displayName}
            providerId={job.provider}
            autoOpenRun={runTarget}
            showHistoryNotice={false}
            linkArrival={linkArrival}
          />
        ) : (
          <>
            <ul className="automation-page__runs" aria-label="Runs">
              {visible.map((row) => (
                <RunRow
                  key={row.id}
                  row={row}
                  job={job}
                  focused={row.id === targetId}
                  focusRef={focusRef}
                  destinations={destinations}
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
        )}
      </>
    );

  return (
    <PageSection
      title="Runs"
      className="automation-page__card"
      actions={
        <OutcomeLegend
          jobs={[{ ...job, recentOutcomes: { outcomes, more: false } }]}
        />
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
    </PageSection>
  );
}
