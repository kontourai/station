import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { ConfirmModal } from '../components/modals/ConfirmModal';
import { HideableHeldReadNote } from '../components/notifications/HideableHeldReadNote';
import { PageSection } from '../components/PageSection';
import { PageFrameActions } from '../components/page-frame';
import { JobDetail, relTime } from '../components/scheduler';
import { jobLabel } from '../components/scheduler/jobName';
import { useJustCreatedPage } from '../components/scheduler/justCreated';
import {
  parseQualifiedScheduleRun,
  runMatchesLink,
} from '../components/scheduler/runLink';
import {
  ErrorState,
  FilteredEmpty,
  ReadFailure,
  readFailureRetryable,
  SkeletonBlock,
  useRetainedReadFailure,
} from '../components/state';
import { useAgents } from '../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { useNavigation } from '../contexts/NavigationContext';
import { useProjects } from '../contexts/ProjectsContext';
import { schedulerJobDialogStore } from '../contexts/scheduler-job-dialog-store';
import { useToast } from '../contexts/ToastContext';
import { useOnline } from '../hooks/useOnline';
import {
  useDeleteJob,
  useRunsQuery,
  useSchedulerEvents,
  useSchedulerJobs,
  useSchedulerStatus,
  useToggleJob,
} from '../hooks/useScheduler';
import { useWaitingChats } from '../hooks/useWaitingChats';
import { errorText } from '../utils/errorText';
import { describeStationFailure } from '../utils/stationFailure';
import { TableFilter } from './SortableTable';
import {
  duplicateAutomationPrefill,
  hasFinished,
  pauseMessage,
  ruleInAnotherZone,
  statusRank,
} from './schedule/automationRow';
import { chatOfRunUnderWay } from './schedule/automationRuns';
import { DeleteAutomationFlow } from './schedule/DeleteAutomationFlow';
import {
  automationRowId,
  OutcomeLegend,
  type PendingRowAction,
  ScheduleAutomationList,
} from './schedule/ScheduleAutomationList';
import {
  OwnerSetsThemUp,
  ScheduleEmptyState,
} from './schedule/ScheduleEmptyState';
import { NextDaysTitle, ScheduleNextDays } from './schedule/ScheduleNextDays';
import { selectSchedulerFailure } from './schedule/utils';
import './ScheduleView.css';
import './page-layout.css';

/** Above this many automations the list offers a filter. */
const FILTER_ABOVE = 15;

export function ScheduleView() {
  // A row made from this page says "Created" until the person leaves it.
  useJustCreatedPage();
  const authority = useHostRequestAuthorityScope();
  const {
    data: jobs = [],
    isLoading,
    isError: jobsError,
    error: jobsFailure,
    refetch: refetchJobs,
    isFetching: fetchingJobs,
    dataUpdatedAt: jobsUpdatedAt = 0,
  } = useSchedulerJobs();
  const {
    data: status,
    isLoading: loadingStatus,
    isError: statusError,
    error: statusFailure,
    refetch: refetchStatus,
    isFetching: fetchingStatus,
  } = useSchedulerStatus();
  // An older Station doesn't say, and takes one from anybody.
  const maySetUp = status?.maySetUp !== false;
  const online = useOnline();
  const runsQuery = useRunsQuery();
  const { data: runs = [], isPending: runsLoading } = runsQuery;
  const runsFailure = useRetainedReadFailure(runsQuery, { held: true });
  const agents = useAgents();
  const { projects } = useProjects();
  const schedulerAvailable = !jobsError && !statusError;
  // Rows from an earlier answer are held when the list was read once.
  const jobsHeld = jobsUpdatedAt > 0;
  // A refresh that failed over held rows: the rows stay and say so.
  const refreshFailed = jobsHeld && jobsError;
  const { isRunning, markErrorShown, getMissedCount } =
    useSchedulerEvents(schedulerAvailable);
  const toggleJob = useToggleJob();
  const deleteJob = useDeleteJob();
  const { showToast } = useToast();
  const { navigate } = useNavigation();
  const [filterText, setFilterText] = useState('');
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    message: string;
    variant: 'danger' | 'warning';
    confirmLabel: string;
    onConfirm: () => void;
  } | null>(null);
  // Deleting names what happens and offers Pause instead.
  const [deleteTarget, setDeleteTarget] = useState<SchedulerJob | null>(null);
  // The menu item that opened a confirmation is gone once the menu closes,
  // so a cancelled confirmation returns focus to the row's ⋯ itself.
  const [focusMenuOf, setFocusMenuOf] = useState<SchedulerJob | null>(null);
  useEffect(() => {
    if (!focusMenuOf) return;
    document
      .getElementById(automationRowId(focusMenuOf))
      ?.querySelector<HTMLButtonElement>('.action-overflow__trigger')
      ?.focus();
    setFocusMenuOf(null);
  }, [focusMenuOf]);
  const [runError, setRunError] = useState<{
    authority: typeof authority;
    title: string;
    job: SchedulerJob;
  } | null>(null);
  const [retryFailure, setRetryFailure] = useState<ReturnType<
    typeof selectSchedulerFailure
  > | null>(null);
  // The Retry is off while its read is in flight, which drops focus to the
  // page; it takes focus back when the read ends, if it was where focus was.
  const failureRef = useRef<HTMLDivElement>(null);
  const returnRetryFocus = useRef(false);
  useEffect(() => {
    if (retryFailure || !returnRetryFocus.current) return;
    returnRetryFocus.current = false;
    if (document.activeElement === document.body)
      failureRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [retryFailure]);
  const refreshReads = () =>
    Promise.allSettled([refetchJobs(), refetchStatus()]);
  const [runTarget, setRunTarget] = useState(() =>
    new URLSearchParams(window.location.search).get('run'),
  );

  useEffect(() => {
    const sync = () =>
      setRunTarget(new URLSearchParams(window.location.search).get('run'));
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  // The events tell of runs that started while this page was open; the runs
  // also have one that was going before, and the chat it may ask in.
  const chatsUnderWay = useMemo(
    () => new Map(jobs.map((job) => [job, chatOfRunUnderWay(job, runs)])),
    [jobs, runs],
  );
  const waitingChats = useWaitingChats(
    authority,
    [...chatsUnderWay.values()].some(Boolean),
  );
  const isWaiting = useCallback(
    (job: SchedulerJob) => waitingChats.has(chatsUnderWay.get(job) ?? ''),
    [chatsUnderWay, waitingChats],
  );
  // What needs the person first, then active, then paused, then finished
  // one-time automations; each
  // group by the name people read, never the slug.
  const orderedJobs = useMemo(() => {
    const now = Date.now();
    return [...jobs].sort(
      (left, right) =>
        statusRank(left, now, isWaiting(left)) -
          statusRank(right, now, isWaiting(right)) ||
        jobLabel(left).localeCompare(jobLabel(right)),
    );
  }, [jobs, isWaiting]);
  // The week is on the reader's clock; a rule below it may not be.
  const anotherZone = jobs.some((job) => job.enabled && ruleInAnotherZone(job));
  const filtering = jobs.length > FILTER_ABOVE;
  const visibleJobs = useMemo(() => {
    const query = filtering ? filterText.trim().toLowerCase() : '';
    if (!query) return orderedJobs;
    return orderedJobs.filter((job) =>
      [jobLabel(job), job.name].some((text) =>
        text.toLowerCase().includes(query),
      ),
    );
  }, [filterText, filtering, orderedJobs]);
  const projectName = useCallback(
    (id: string) => projects.find((project) => project.id === id)?.name,
    [projects],
  );

  const qualifiedRun = useMemo(
    () => parseQualifiedScheduleRun(runTarget),
    [runTarget],
  );
  // The run a link names, by run id or by the log id a notification carries.
  // A qualified link names its automation, so the log id is looked up among
  // that automation's runs only; a bare link matches by run id alone.
  const exactRun = useMemo(() => {
    if (!runTarget) return undefined;
    return runs.find((run) =>
      qualifiedRun
        ? run.source === 'schedule' &&
          run.sourceId === qualifiedRun.jobName &&
          run.providerId === qualifiedRun.providerId &&
          runMatchesLink(run, runTarget)
        : run.runId === runTarget,
    );
  }, [qualifiedRun, runTarget, runs]);
  const matchedDeepLinkedJob = qualifiedRun
    ? jobs.find(
        (job) =>
          job.name === qualifiedRun.jobName &&
          job.provider === qualifiedRun.providerId,
      )
    : undefined;
  // A link to one run lands on its automation's page, which lists that run.
  // The redirect replaces this entry: the qualified URL is only a way of
  // naming the page, so Back must return to where the link was followed from,
  // not to a URL that redirects forward again.
  useEffect(() => {
    if (!runTarget || !matchedDeepLinkedJob) return;
    navigate(
      `/automations/${encodeURIComponent(matchedDeepLinkedJob.name)}?run=${encodeURIComponent(runTarget)}`,
      undefined,
      { replace: true },
    );
  }, [matchedDeepLinkedJob, navigate, runTarget]);

  // T5 / SHELL-16: a primary action the user pressed always answers. Each
  // row's Run now is the keyed operation of the automation page (`useRunNow`):
  // a started run is a toast here, and every other end (ran and failed, not
  // run, couldn't confirm) is the chip in the row's status slot, with the
  // action that fits it.
  const runStarted = useCallback(
    (job: SchedulerJob) => {
      setRunError(null);
      showToast(`Started a run of '${jobLabel(job)}'.`, { tone: 'success' });
    },
    [showToast],
  );
  const runFailed = useCallback(
    (job: SchedulerJob) => {
      setRunError(null);
      markErrorShown(job.name);
    },
    [markErrorShown],
  );

  // Pause, Resume and Delete answer the same way Run now does: a failure is
  // said on the page and in a toast, never left to a silent refetch.
  const changeJob = useCallback(
    (job: SchedulerJob, action: 'pause' | 'resume') => {
      const label = jobLabel(job);
      setRunError(null);
      const onError = (e: Error) => {
        const title = `Couldn't ${action} '${label}': ${errorText(e)}`;
        setRunError({ authority, title, job });
        showToast(title, { tone: 'error' });
      };
      toggleJob.mutate(
        {
          target: job.name,
          enabled: action === 'resume',
          jobId: job.unattendedPrincipal?.jobId,
        },
        { onError },
      );
    },
    [authority, toggleJob, showToast],
  );
  const pendingAction: PendingRowAction | undefined =
    deleteJob.isPending && deleteJob.variables
      ? {
          name:
            typeof deleteJob.variables === 'string'
              ? deleteJob.variables
              : deleteJob.variables.target,
          action: 'delete',
        }
      : toggleJob.isPending && toggleJob.variables
        ? {
            name: toggleJob.variables.target,
            action: toggleJob.variables.enabled ? 'resume' : 'pause',
          }
        : undefined;
  const openAutomation = useCallback(
    (job: SchedulerJob) =>
      navigate(`/automations/${encodeURIComponent(job.name)}`),
    [navigate],
  );

  // Both scheduler reads failed. What we may say about that is derived from
  // the errors themselves, not assumed — see `selectSchedulerFailure`.
  // With nothing held, that is "Couldn't load automations" and one Retry.
  // Rows from an earlier answer are never dropped for a failed refresh: they
  // stay, under the shared held note (below).
  // It is the family's compact row in the list's place, under the list's own
  // title, with the page's action still in the frame.
  const firstFailure =
    ((jobsError && statusError) || retryFailure) && !jobsHeld
      ? (retryFailure ?? selectSchedulerFailure(jobsFailure, statusFailure))
      : null;

  const providers = Object.values(status?.providers ?? {});
  const rowIssues = status?.providers['built-in']?.rowIssues ?? [];

  // Runs are on this page when a link names a run whose automation is gone:
  // the Scheduled run section lists it from the cached run history.
  const runsOnPage = Boolean(exactRun) && !matchedDeepLinkedJob;
  const runsHeldFailed = runsOnPage && Boolean(runsFailure?.held);
  // One held note for the whole page, whichever of its reads failed or while
  // offline. It sits under the list's title, so a failed jobs read and a failed
  // runs read never say it twice.
  // Offline, every held read is as old as the oldest of them.
  const heldTimes = [
    ...(refreshFailed || !runsHeldFailed ? [jobsUpdatedAt] : []),
    ...(runsHeldFailed || (!online && runsOnPage)
      ? [runsQuery.dataUpdatedAt ?? 0]
      : []),
  ].filter((time) => time > 0);
  const heldNote = (
    <HideableHeldReadNote
      since={heldTimes.length ? Math.min(...heldTimes) : 0}
      failed={Boolean(refreshFailed) || runsHeldFailed}
      warning={{
        id: 'automations',
        label: 'Automations could not be refreshed',
        facts: [
          refreshFailed
            ? [
                jobsUpdatedAt,
                jobsFailure
                  ? describeStationFailure(jobsFailure).title
                  : undefined,
              ]
            : null,
          runsHeldFailed
            ? [runsQuery.dataUpdatedAt, runsFailure?.detail]
            : null,
        ],
      }}
      retrying={
        fetchingJobs ||
        fetchingStatus ||
        (runsHeldFailed && Boolean(runsQuery.isFetching))
      }
      onRefresh={
        (!refreshFailed ||
          readFailureRetryable(jobsFailure ?? statusFailure)) &&
        (!runsHeldFailed || runsFailure?.retryable)
          ? () => {
              if (refreshFailed || !runsHeldFailed) void refreshReads();
              if (runsHeldFailed) void runsQuery.refetch();
            }
          : undefined
      }
    />
  );

  return (
    <div className="schedule">
      {/* The header, its eyebrow and its first-run anchor are the frame's
          (SHELL-11); the action travels to the frame's action cell, as the
          one shared `Button`. */}
      <PageFrameActions>
        {maySetUp && (
          <Button
            variant="primary"
            disabled={!authority}
            onClick={() => {
              if (authority) schedulerJobDialogStore.open({ authority });
            }}
          >
            New automation
          </Button>
        )}
      </PageFrameActions>

      {firstFailure ? (
        <PageSection title="All automations" className="automations-section">
          <div ref={failureRef} className="schedule__failure">
            <ErrorState
              variant="compact"
              title="Couldn't load automations"
              description={firstFailure.description}
              retrying={Boolean(retryFailure) || fetchingJobs || fetchingStatus}
              onRetry={async () => {
                returnRetryFocus.current =
                  failureRef.current?.contains(document.activeElement) ?? false;
                setRetryFailure(firstFailure);
                await refreshReads();
                setRetryFailure(null);
              }}
            />
          </div>
        </PageSection>
      ) : isLoading || loadingStatus ? (
        <SkeletonBlock count={4} label="Loading automations" />
      ) : (
        <>
          {/* The held note (under the list's title, below) is the one answer
              for a refresh that failed, and for being offline; the status
              notice speaks only when the list itself read fine. */}
          <SchedulerNotice
            statusError={statusError && !refreshFailed}
            providers={providers}
            onRetry={() => void refetchStatus()}
          />

          {rowIssues.length > 0 && (
            <section aria-labelledby="schedule-row-issues">
              <h2 id="schedule-row-issues">Schedules that need repair</h2>
              <ul>
                {rowIssues.map((issue) => (
                  <li key={issue.jobId}>
                    <strong>{issue.name}</strong>{' '}
                    {issue.reason === 'invalid-json'
                      ? 'The stored job cannot be decoded.'
                      : 'The stored job has invalid fields.'}{' '}
                    Contact the Station administrator with job ID {issue.jobId}{' '}
                    to recover this job.
                  </li>
                ))}
              </ul>
            </section>
          )}
          {runError && runError.authority === authority && (
            <ErrorState
              variant="compact"
              title={runError.title}
              action={
                <Button size="sm" onClick={() => openAutomation(runError.job)}>
                  Open automation
                </Button>
              }
            />
          )}

          {runTarget && runsFailure && !runsOnPage ? (
            <ReadFailure
              thing="run history"
              failure={runsFailure}
              onRetry={() => void runsQuery.refetch()}
            />
          ) : runTarget && runsLoading && !exactRun ? (
            <SkeletonBlock count={1} label="Loading scheduled run" />
          ) : null}

          {runTarget && !runsLoading && !runsFailure && !exactRun && (
            <p role="status">That run is no longer available.</p>
          )}

          {exactRun && !matchedDeepLinkedJob && (
            <section aria-label="Scheduled run">
              <h2>Scheduled run</h2>
              <p>The job was removed, but this run was kept.</p>
              <JobDetail
                name={exactRun.sourceId ?? qualifiedRun?.jobName ?? ''}
                providerId={exactRun.providerId}
                autoOpenRun={runTarget}
                showHistoryNotice={false}
              />
            </section>
          )}

          {jobs.length === 0 ? (
            <>
              {heldNote}
              {!exactRun && !maySetUp && <OwnerSetsThemUp />}
              {!exactRun && maySetUp && (
                <ScheduleEmptyState
                  onSelectTemplate={(template) => {
                    if (authority)
                      schedulerJobDialogStore.open({
                        authority,
                        prefill: template,
                      });
                  }}
                />
              )}
            </>
          ) : (
            <>
              <PageSection
                title={<NextDaysTitle yourTime={anotherZone} />}
                className="automations-section"
              >
                <ScheduleNextDays onOpen={openAutomation} />
              </PageSection>
              <PageSection
                title="All automations"
                className="automations-section"
                actions={<OutcomeLegend jobs={jobs} />}
              >
                {heldNote}
                {filtering && (
                  <div className="schedule__filter">
                    <TableFilter
                      value={filterText}
                      onChange={setFilterText}
                      placeholder="Filter automations…"
                    />
                  </div>
                )}
                {visibleJobs.length === 0 ? (
                  <FilteredEmpty
                    query={filterText}
                    noun="automations"
                    onClear={() => setFilterText('')}
                  />
                ) : (
                  <ScheduleAutomationList
                    jobs={visibleJobs}
                    agents={agents}
                    projectName={projectName}
                    onOpen={openAutomation}
                    isRunning={(job) =>
                      isRunning(job.name) ||
                      chatsUnderWay.get(job) !== undefined
                    }
                    isWaiting={isWaiting}
                    getMissedCount={getMissedCount}
                    pendingAction={pendingAction}
                    actions={{
                      onRunStarted: runStarted,
                      onRunFailed: runFailed,
                      onPause: (job, running) => {
                        if (!running) {
                          changeJob(job, 'pause');
                          return;
                        }
                        setConfirmAction({
                          title: 'Pause automation',
                          message: pauseMessage(jobLabel(job)),
                          variant: 'warning',
                          confirmLabel: 'Pause',
                          onConfirm: () => {
                            changeJob(job, 'pause');
                            setConfirmAction(null);
                          },
                        });
                      },
                      maySetUp,
                      onResume: (job) => changeJob(job, 'resume'),
                      onEdit: (job) => {
                        if (authority)
                          schedulerJobDialogStore.open({ authority, job });
                      },
                      onDuplicate: (job) => {
                        if (!authority) return;
                        schedulerJobDialogStore.open({
                          authority,
                          prefill: duplicateAutomationPrefill(job),
                        });
                      },
                      onDelete: setDeleteTarget,
                    }}
                  />
                )}
              </PageSection>
            </>
          )}
        </>
      )}
      {deleteTarget && (
        <DeleteAutomationFlow
          job={deleteTarget}
          deleteJob={deleteJob}
          canPause={
            deleteTarget.enabled && !hasFinished(deleteTarget, Date.now())
          }
          onPause={() => {
            changeJob(deleteTarget, 'pause');
            setDeleteTarget(null);
          }}
          onDeleted={() => setDeleteTarget(null)}
          onCancel={() => {
            setFocusMenuOf(deleteTarget);
            setDeleteTarget(null);
          }}
        />
      )}
      {confirmAction && (
        <ConfirmModal
          isOpen
          title={confirmAction.title}
          message={confirmAction.message}
          variant={confirmAction.variant}
          confirmLabel={confirmAction.confirmLabel}
          onConfirm={confirmAction.onConfirm}
          onCancel={() => {
            setConfirmAction(null);
          }}
        />
      )}
    </div>
  );
}

/**
 * Scheduler health, said only when it is broken: stopped, or running but
 * no longer checking for due runs on time (the stale heartbeat). A status
 * read that failed is said as that, with a retry; the list still shows.
 */
function SchedulerNotice({
  statusError,
  providers,
  onRetry,
}: {
  statusError: boolean;
  providers: ReadonlyArray<{
    running?: boolean;
    healthy?: boolean;
    lastTickAt?: string | null;
  }>;
  onRetry: () => void;
}) {
  if (statusError)
    return (
      <ErrorState
        variant="compact"
        title="Station couldn't check whether automations are running"
        action={
          <Button size="sm" onClick={onRetry}>
            Retry
          </Button>
        }
      />
    );
  if (providers.length === 0) return null;
  if (!providers.some((provider) => provider.running))
    return (
      <p className="automations-notice" role="status">
        Automations aren't running: the scheduler is stopped.
      </p>
    );
  const stale = providers.find((provider) => provider.healthy === false);
  if (!stale) return null;
  return (
    <p className="automations-notice" role="status">
      Automations aren't running on time: the scheduler last checked for due
      runs {relTime(stale.lastTickAt ?? null)}.
    </p>
  );
}
