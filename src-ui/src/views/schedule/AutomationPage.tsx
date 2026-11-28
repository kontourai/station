import { StatusBadge } from '@kontourai/ui/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActionOverflowMenu } from '../../components/ActionOverflowMenu';
import {
  agentFixLabel,
  agentFixRoute,
} from '../../components/AgentReadinessCell';
import { agentRunnability } from '../../components/agent-runnability';
import { Button } from '../../components/Button';
import {
  CheckGlyph,
  CloseGlyph,
  TimeGlyph,
  WarningGlyph,
} from '../../components/icons/Glyph';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageSection } from '../../components/PageSection';
import { PageFrameActions, usePageHeader } from '../../components/page-frame';
import { PageEyebrowTrail } from '../../components/page-frame/PageEyebrowTrail';
import { JobDetail, relTime } from '../../components/scheduler/JobDetail';
import { jobLabel } from '../../components/scheduler/jobName';
import { scheduleForJob } from '../../components/scheduler/scheduleValue';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useAgents } from '../../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { openChatsStore } from '../../contexts/open-chats-store';
import { useProjects } from '../../contexts/ProjectsContext';
import { schedulerJobDialogStore } from '../../contexts/scheduler-job-dialog-store';
import { useToast } from '../../contexts/ToastContext';
import {
  useDeleteJob,
  useFetchRunOutputRef,
  usePreviewSchedule,
  useRunJob,
  useRunsQuery,
  useSchedulerEvents,
  useSchedulerJobs,
  useToggleJob,
} from '../../hooks/useScheduler';
import { errorText } from '../../utils/errorText';
import {
  automationAgentSlug,
  automationStatus,
  duplicateAutomationPrefill,
  hasFinished,
  scheduleSentence,
} from './automationRow';
import {
  type AutomationRun,
  automationLimits,
  automationRuns,
  durationText,
  nextRunTimes,
  runDestination,
  runsSummary,
  skippedReason,
  taskIdFromRunOutput,
} from './automationRuns';
import { DeleteAutomationDialog } from './DeleteAutomationDialog';
import { OutcomeCells, OutcomeLegend } from './ScheduleAutomationList';
import './automations-list.css';
import './automation-page.css';

/** "Fri 20 Nov, 8:00 AM": a moment in the reader's zone. */
function runMoment(time: number): string {
  return new Date(time).toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

const OUTCOME_WORDS: Record<AutomationRun['outcome'], string> = {
  worked: 'Worked',
  failed: 'Failed',
  skipped: 'Skipped',
  unknown: 'Outcome unknown',
  running: 'Running',
};

function RunOutcomeGlyph({ outcome }: { outcome: AutomationRun['outcome'] }) {
  if (outcome === 'worked') return <CheckGlyph />;
  if (outcome === 'failed') return <CloseGlyph />;
  if (outcome === 'running') return <TimeGlyph />;
  return <WarningGlyph />;
}

export function AutomationPage({ name }: { name: string }) {
  const { navigate } = useNavigation();
  const authority = useHostRequestAuthorityScope();
  const { showToast } = useToast();
  const {
    data: jobs,
    isLoading,
    isError,
    refetch: refetchJobs,
    isFetching,
  } = useSchedulerJobs();
  const runsQuery = useRunsQuery();
  const agents = useAgents();
  const { projects } = useProjects();
  const { isRunning } = useSchedulerEvents(!isError);
  const runJob = useRunJob();
  const toggleJob = useToggleJob();
  const deleteJob = useDeleteJob();
  const fetchOutput = useFetchRunOutputRef();
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmPause, setConfirmPause] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const job = jobs?.find((candidate) => candidate.name === name);
  const label = job ? jobLabel(job) : name;
  const now = Date.now();
  const running = job ? isRunning(job.name) : false;
  const status = job ? automationStatus(job, running, now) : undefined;
  const finished = job ? hasFinished(job, now) : false;

  const cron =
    job?.schedule?.kind === 'cron' ? job.schedule.expr : (job?.cron ?? null);
  const timezone =
    job?.schedule?.kind === 'cron' ? job.schedule.timezone : undefined;
  // A paused automation still says when it resumes, so the preview is asked
  // for whether or not it is on.
  const preview = usePreviewSchedule(cron, timezone);
  const upcoming = useMemo(() => {
    if (!job) return [];
    const times = nextRunTimes(
      { ...job, enabled: true },
      preview.data,
      Date.now(),
    );
    return times;
  }, [job, preview.data]);

  const rows = useMemo(
    () => (job ? automationRuns(runsQuery.data ?? [], job) : []),
    [job, runsQuery.data],
  );

  const backToList = useCallback(() => navigate('/automations'), [navigate]);
  const eyebrow = useMemo(
    () => (
      <PageEyebrowTrail
        segments={[{ label: 'Automations', onClick: backToList }]}
      />
    ),
    [backToList],
  );
  const title = useMemo(
    () =>
      job && status ? (
        <span className="automation-page__title">
          {label}
          <StatusBadge
            status={status}
            tone={
              status === 'Active'
                ? 'positive'
                : status === 'Running'
                  ? 'active'
                  : job.pausedItself || status === 'Missed'
                    ? 'caution'
                    : 'neutral'
            }
            className="automation-page__status"
          />
        </span>
      ) : undefined,
    [job, label, status],
  );
  const createdAt = Date.parse(
    typeof job?.createdAt === 'string' ? job.createdAt : '',
  );
  const subtitle = Number.isFinite(createdAt)
    ? `Created ${relTime(new Date(createdAt).toISOString())}`
    : undefined;
  usePageHeader(job ? { eyebrow, title, subtitle } : null);

  const agent = useMemo(() => {
    const slug = job ? automationAgentSlug(job) : undefined;
    return slug ? agents.find((entry) => entry.slug === slug) : undefined;
  }, [agents, job]);

  const focusedRun = useRef<HTMLLIElement>(null);
  const runTarget = new URLSearchParams(window.location.search).get('run');
  useEffect(() => {
    if (runTarget && rows.some((row) => row.id === runTarget))
      focusedRun.current?.focus();
  }, [rows, runTarget]);

  if (isLoading) return <SkeletonBlock count={4} label="Loading automation" />;
  if (isError)
    return (
      <ErrorState
        title="Station couldn't read this automation"
        action={
          <Button disabled={isFetching} onClick={() => void refetchJobs()}>
            Retry
          </Button>
        }
      />
    );
  if (!job || !status)
    return (
      <ErrorState
        title="That automation isn't here"
        description="It may have been deleted."
        action={<Button onClick={backToList}>Back to Automations</Button>}
      />
    );

  const paused = !job.enabled && !finished;
  const startRun = () =>
    runJob.mutate(job.name, {
      onSuccess: () => showToast(`Started a run of '${label}'.`),
      onError: (error: Error) =>
        setNotice(`Failed to run '${label}': ${errorText(error)}`),
    });
  const changeEnabled = (enabled: boolean) =>
    toggleJob.mutate(
      { target: job.name, enabled },
      {
        onError: (error: Error) =>
          setNotice(
            `Couldn't ${enabled ? 'resume' : 'pause'} '${label}': ${errorText(error)}`,
          ),
      },
    );
  const confirmDelete = () => {
    setDeleteError(null);
    deleteJob.mutate(job.name, {
      onSuccess: () => {
        setDeleting(false);
        showToast(`Deleted '${label}'.`);
        navigate('/automations');
      },
      onError: (error: Error) =>
        setDeleteError(`Couldn't delete '${label}': ${errorText(error)}`),
    });
  };

  const openChat = async (conversationId: string) => {
    setNotice(null);
    const opened = await openChatsStore.openConversation(
      conversationId,
      undefined,
      { revealDock: true },
    );
    if (!opened) setNotice('Chat could not be opened.');
  };
  const openTask = async (row: AutomationRun) => {
    setNotice(null);
    try {
      if (!row.run.outputRef) throw new Error('No output');
      const output = await fetchOutput.mutateAsync(row.run.outputRef);
      const taskId = taskIdFromRunOutput(output.content);
      if (!taskId) throw new Error('No Task');
      navigate(`/tasks/${encodeURIComponent(taskId)}`);
    } catch {
      setNotice('That run did not record a Task to open.');
    }
  };

  const projectName = job.projectId
    ? projects.find((project) => project.id === job.projectId)?.name
    : undefined;
  const results = job.projectId
    ? `A new task in ${projectName ?? 'a project'}`
    : job.target?.kind === 'dedicated'
      ? 'Its own chat'
      : job.target
        ? 'A chat'
        : 'An output file';
  const resultsChat =
    job.target?.conversationId && !job.projectId
      ? job.target.conversationId
      : undefined;
  const inChat = Boolean(job.target || job.projectId);
  const runnability = agent ? agentRunnability(agent) : undefined;
  const engine = agent
    ? [agent.engineDisplayName, agent.model].filter(Boolean).join(' · ')
    : '';

  // The one step that fixes why it stopped: the agent's own repair, never a
  // guess. An agent that can run has no step, only Resume.
  const fix = agent && runnability && !runnability.runnable ? agent : undefined;
  const fixRoute = fix ? agentFixRoute(fix) : undefined;
  const fixText = fix ? agentFixLabel(fix) : undefined;
  const fixPath =
    fix && fixRoute
      ? fixRoute === 'models'
        ? '/customize/providers'
        : fixRoute === 'edit'
          ? `/agents/${encodeURIComponent(agent?.slug ?? '')}`
          : fix.unavailableFix?.target
            ? `/customize/engines/${encodeURIComponent(fix.unavailableFix.target)}`
            : '/customize/engines'
      : undefined;
  const sentence = scheduleSentence(scheduleForJob(job), undefined);
  const resumes = upcoming[0];
  const outcomes = rows
    .filter((row) => row.outcome !== 'running')
    .map((row) => row.outcome as Exclude<AutomationRun['outcome'], 'running'>)
    .reverse();
  const plainLog = !inChat || Boolean(job.monitor);

  return (
    <div className="automation-page">
      <PageFrameActions>
        <Button
          size="sm"
          disabled={running || runJob.isPending}
          onClick={startRun}
        >
          Run now
        </Button>
        {!finished && (
          <Button
            size="sm"
            disabled={toggleJob.isPending}
            onClick={() =>
              job.enabled && running
                ? setConfirmPause(true)
                : changeEnabled(!job.enabled)
            }
          >
            {job.enabled ? 'Pause' : 'Resume'}
          </Button>
        )}
        <Button
          size="sm"
          onClick={() => {
            if (authority) schedulerJobDialogStore.open({ authority, job });
          }}
          disabled={!authority}
        >
          Edit
        </Button>
        <ActionOverflowMenu
          label={`More actions for ${label}`}
          actions={[
            {
              key: 'duplicate',
              label: 'Duplicate',
              haspopup: 'dialog' as const,
              onSelect: () => {
                if (authority)
                  schedulerJobDialogStore.open({
                    authority,
                    prefill: duplicateAutomationPrefill(job),
                  });
              },
            },
            {
              key: 'delete',
              label: 'Delete',
              tone: 'danger' as const,
              haspopup: 'dialog' as const,
              onSelect: () => {
                setDeleteError(null);
                setDeleting(true);
              },
            },
          ]}
        />
      </PageFrameActions>

      {notice && <p role="alert">{notice}</p>}

      {job.pausedItself && (
        <section className="automation-page__paused" aria-label="Why it paused">
          <span className="automation-page__paused-glyph" aria-hidden="true">
            <WarningGlyph />
          </span>
          <div className="automation-page__paused-text">
            <strong>
              {`Paused itself after ${job.pausedItself.failures} runs in a row that didn't work`}
            </strong>
            <p>
              {job.pausedItself.reason
                ? `Every one ended the same way: ${job.pausedItself.reason}`
                : 'They ended in different ways. Each run below says why.'}
            </p>
          </div>
          {fixPath && fixText ? (
            <Button variant="primary" onClick={() => navigate(fixPath)}>
              {(fixText === 'Set up' || fixText === 'Enable') &&
              agent?.engineDisplayName
                ? `${fixText} ${agent.engineDisplayName}`
                : fixText}
            </Button>
          ) : null}
        </section>
      )}

      <div className="automation-page__grid">
        <div className="automation-page__main">
          <PageSection title="When" className="automation-page__card">
            <p className="automation-page__when">{sentence}</p>
            {paused ? (
              <p className="automation-page__muted">
                No runs while paused.
                {resumes
                  ? ` Resumes with the next ${new Date(resumes).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}.`
                  : ''}
              </p>
            ) : finished ? null : upcoming.length > 0 ? (
              <ol className="automation-page__next" aria-label="Next runs">
                {upcoming.map((time) => (
                  <li key={time} aria-label={runMoment(time)}>
                    <span className="automation-page__next-day">
                      {new Date(time).toLocaleDateString(undefined, {
                        weekday: 'short',
                        day: 'numeric',
                        month: 'short',
                      })}
                    </span>
                    <span className="automation-page__muted">
                      {new Date(time).toLocaleTimeString(undefined, {
                        hour: 'numeric',
                        minute: '2-digit',
                      })}
                    </span>
                  </li>
                ))}
              </ol>
            ) : null}
          </PageSection>

          <PageSection title="What it does" className="automation-page__card">
            <p className="automation-page__prompt">{job.prompt}</p>
          </PageSection>

          <PageSection
            title="Runs"
            className="automation-page__card"
            actions={
              <OutcomeLegend
                jobs={[{ ...job, recentOutcomes: { outcomes, more: false } }]}
              />
            }
          >
            {runsQuery.isError ? (
              <ErrorState
                variant="compact"
                title="Station couldn't read this automation's runs"
                action={
                  <Button size="sm" onClick={() => void runsQuery.refetch()}>
                    Retry
                  </Button>
                }
              />
            ) : runsQuery.isLoading ? (
              <SkeletonBlock count={3} label="Loading runs" />
            ) : rows.length === 0 ? (
              <p className="automation-page__muted">No runs yet.</p>
            ) : (
              <>
                <div className="automation-page__strip">
                  <OutcomeCells
                    outcomes={outcomes}
                    label={runsSummary(rows)}
                    className="automation-strip--page"
                  />
                  <span className="automation-page__muted">
                    {runsSummary(rows)}
                  </span>
                </div>
                {plainLog ? (
                  <JobDetail name={job.name} providerId={job.provider} />
                ) : (
                  <ul className="automation-page__runs" aria-label="Runs">
                    {rows.map((row) => {
                      const destination = runDestination(row, job);
                      const focused = row.id === runTarget;
                      return (
                        <li
                          key={row.id}
                          ref={focused ? focusedRun : undefined}
                          tabIndex={focused ? -1 : undefined}
                          className={`automation-page__run automation-page__run--${row.outcome}`}
                          data-run-id={row.id}
                        >
                          <span className="automation-page__run-glyph">
                            <RunOutcomeGlyph outcome={row.outcome} />
                          </span>
                          <span className="automation-page__run-when">
                            {runMoment(Date.parse(row.startedAt))}
                          </span>
                          <span className="automation-page__run-what">
                            <strong>{OUTCOME_WORDS[row.outcome]}</strong>
                            {row.manual && row.outcome !== 'skipped'
                              ? ' · run now'
                              : ''}
                            {row.outcome === 'skipped' && (
                              <span className="automation-page__muted">
                                {skippedReason()}
                              </span>
                            )}
                            {row.reason && (
                              <span className="automation-page__muted">
                                {row.reason}
                              </span>
                            )}
                          </span>
                          <span className="automation-page__run-length">
                            {row.outcome === 'skipped'
                              ? '—'
                              : durationText(row.durationSecs)}
                          </span>
                          <span className="automation-page__run-link">
                            {destination ? (
                              <Button
                                variant="link"
                                size="sm"
                                onClick={() =>
                                  destination.kind === 'chat'
                                    ? void openChat(destination.conversationId)
                                    : void openTask(row)
                                }
                              >
                                {destination.label}
                              </Button>
                            ) : null}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </>
            )}
          </PageSection>
        </div>

        <PageSection
          title="Who runs it"
          className="automation-page__card automation-page__who"
        >
          <dl className="automation-page__facts">
            <dt>Agent</dt>
            <dd>
              {agent?.name ?? automationAgentSlug(job) ?? "The chat's agent"}
            </dd>
            {agent && (
              <>
                <dt>Engine</dt>
                <dd>
                  {engine || 'Station'}
                  {runnability && !runnability.runnable && (
                    <span className="automation-page__flag">
                      <WarningGlyph /> {runnability.reason}
                    </span>
                  )}
                </dd>
              </>
            )}
            <dt>Results</dt>
            <dd>
              {results}
              {resultsChat && (
                <>
                  {' '}
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() => void openChat(resultsChat)}
                  >
                    Open
                  </Button>
                </>
              )}
            </dd>
            {inChat && (
              <>
                <dt>Approvals</dt>
                <dd>Asks first, like any chat</dd>
              </>
            )}
          </dl>
          <ul className="automation-page__limits">
            {automationLimits(job).map((limit) => (
              <li key={limit}>{limit}</li>
            ))}
          </ul>
        </PageSection>
      </div>

      {confirmPause && (
        <ConfirmModal
          isOpen
          title="Pause automation"
          message={`Pausing '${label}' stops the run in progress.`}
          variant="warning"
          confirmLabel="Pause"
          onConfirm={() => {
            setConfirmPause(false);
            changeEnabled(false);
          }}
          onCancel={() => setConfirmPause(false)}
        />
      )}
      {deleting && (
        <DeleteAutomationDialog
          label={label}
          canPause={job.enabled && !finished}
          pending={deleteJob.isPending}
          error={deleteError}
          onPause={() => {
            setDeleting(false);
            changeEnabled(false);
          }}
          onDelete={confirmDelete}
          onCancel={() => setDeleting(false)}
        />
      )}
    </div>
  );
}
