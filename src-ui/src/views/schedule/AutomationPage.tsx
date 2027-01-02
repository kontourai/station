import { useCallback, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { PageCallout } from '../../components/PageCallout';
import { PageSection } from '../../components/PageSection';
import { usePageHeader } from '../../components/page-frame';
import { PageEyebrowTrail } from '../../components/page-frame/PageEyebrowTrail';
import { jobLabel } from '../../components/scheduler/jobName';
import { useLinkArrival } from '../../components/scheduler/useDeepLinkRunFocus';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useAgents } from '../../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { schedulerJobDialogStore } from '../../contexts/scheduler-job-dialog-store';
import {
  automationChatId,
  useAutomationChat,
} from '../../hooks/useAutomationChat';
import {
  useScheduledConversationTargetCapability,
  useSchedulerEvents,
  useSchedulerJobs,
  useSchedulerStatus,
} from '../../hooks/useScheduler';
import { useWaitingChats } from '../../hooks/useWaitingChats';
import { AutomationActionBar, AutomationDialogs } from './AutomationActions';
import {
  AutomationWhen,
  MovedToOwnChatNotice,
  PausedNotice,
  ToolNotAllowedNotice,
  WhoRunsIt,
} from './AutomationFacts';
import {
  AutomationRunsSection,
  useAutomationRunRows,
} from './AutomationRunsSection';
import { AutomationStatusPill } from './AutomationStatusPill';
import { engineCondition, useEngineSignedOut } from './automationEngine';
import {
  automationAgentSlug,
  automationCreatedLabel,
  automationStatus,
  hasFinished,
} from './automationRow';
import { isWaiting } from './automationRuns';
import {
  useAutomationActions,
  useRunDestinations,
} from './useAutomationActions';
import { OwnerSince, WontRunNotice } from './WontRunNotice';
import './automations-list.css';
import './automation-page.css';

/** One automation's own page: composition of the parts above. */
export function AutomationPage({ name }: { name: string }) {
  const { navigate } = useNavigation();
  const {
    data: jobs,
    isLoading,
    isError,
    refetch: refetchJobs,
    isFetching,
  } = useSchedulerJobs();
  const url = new URLSearchParams(window.location.search);
  const jobId = url.get('jobId');
  const job = jobs?.find(
    (candidate) =>
      candidate.name === name &&
      (jobId === null || candidate.unattendedPrincipal?.jobId === jobId),
  );
  const backToList = useCallback(() => navigate('/automations'), [navigate]);
  // Taken as the page arrives, before the automation or its runs have been
  // read, so a person using the page meanwhile is known to the run's focus.
  const linkArrival = useLinkArrival(url.get('run'));

  if (isLoading) return <SkeletonBlock count={4} label="Loading automation" />;
  // A read that fails while the automation is already held keeps showing it:
  // a check after a delete or a run reads the list again, and that failing
  // must not take the page, and the answer on it, away.
  if (isError && !job)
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
  if (!job)
    return (
      <ErrorState
        title="That automation isn't here"
        description="It may have been deleted."
        action={<Button onClick={backToList}>Back to Automations</Button>}
      />
    );
  return (
    <AutomationDetail job={job} onBack={backToList} linkArrival={linkArrival} />
  );
}

function AutomationDetail({
  job,
  onBack,
  linkArrival,
}: {
  job: NonNullable<ReturnType<typeof useSchedulerJobs>['data']>[number];
  onBack: () => void;
  linkArrival: number;
}) {
  const { navigate } = useNavigation();
  const agents = useAgents();
  const { isRunning } = useSchedulerEvents(true);
  const label = jobLabel(job);
  const now = Date.now();
  const { query, rows } = useAutomationRunRows(job);
  // The events tell of runs that started while this page was open; the list
  // also has one that was going before.
  const running =
    isRunning(job.name) || rows.some((row) => row.outcome === 'running');
  const status = automationStatus(job, running, now);
  const finished = hasFinished(job, now);
  const authority = useHostRequestAuthorityScope();
  const chatId = automationChatId(job);
  const chat = useAutomationChat(chatId, authority?.apiBase);
  const agent = useMemo(() => {
    const slug = chatId ? chat.slug : automationAgentSlug(job);
    return slug ? agents.find((entry) => entry.slug === slug) : undefined;
  }, [agents, job, chatId, chat.slug]);
  const actions = useAutomationActions(job, running);
  const schedulerStatus = useSchedulerStatus().data;
  const maySetUp = schedulerStatus?.maySetUp !== false;
  const destinations = useRunDestinations(actions.setNotice);
  const waitingChats = useWaitingChats(
    authority,
    rows.some((row) => row.outcome === 'running' && row.conversationId),
  );
  const waitingChat = rows.find((row) =>
    isWaiting(row, waitingChats),
  )?.conversationId;

  const chats = useScheduledConversationTargetCapability();
  const chatsRun = chats.data === true;
  const stoppedNotice = useRef<HTMLDivElement>(null);
  const [stoppedHeight, setStoppedHeight] = useState<number>();

  // Sign-in is read only when it could explain a stop: Station paused the
  // automation, or its agent cannot run.
  const signedOut = useEngineSignedOut(
    agent,
    Boolean(job.pausedItself) || agent?.available === false,
  );
  const condition = engineCondition(agent, signedOut);

  const eyebrow = useMemo(
    () => (
      <PageEyebrowTrail
        segments={[{ label: 'Automations', onClick: onBack }]}
      />
    ),
    [onBack],
  );
  const title = useMemo(
    () => (
      <>
        {label}
        <AutomationStatusPill
          status={status}
          waiting={waitingChat !== undefined}
        />
      </>
    ),
    [label, status, waitingChat],
  );
  usePageHeader({
    eyebrow,
    title,
    subtitle: automationCreatedLabel(job),
  });

  const runTarget = new URLSearchParams(window.location.search).get('run');
  return (
    <div className="automation-page">
      <AutomationActionBar
        job={job}
        finished={finished}
        running={running}
        actions={actions}
        maySetUp={maySetUp}
        onAnswer={
          waitingChat
            ? () => void destinations.openChat(waitingChat)
            : undefined
        }
        onSeeRun={(runId) =>
          navigate(
            `/automations/${encodeURIComponent(job.name)}?run=${encodeURIComponent(runId)}`,
          )
        }
      />
      {actions.notice && (
        <PageCallout
          calloutId="automation-action-error"
          className="automation-page__callout"
          tone="error"
          role="alert"
          ariaLabel="Action failed"
        >
          {actions.notice}
        </PageCallout>
      )}
      {job.wontRun && !finished && (
        <WontRunNotice
          job={job}
          owner={schedulerStatus?.maySetUp === true}
          mayTakeOver={schedulerStatus?.mayTakeOver === true}
        />
      )}
      {job.stoppedAtTool ? (
        <div ref={stoppedNotice}>
          <ToolNotAllowedNotice
            reason={job.stoppedAtTool.reason}
            paused={job.pausedItself}
            finding={chats.isLoading}
            onUseOwnChat={
              chatsRun
                ? () => {
                    setStoppedHeight(stoppedNotice.current?.offsetHeight);
                    actions.openOwnChat();
                  }
                : undefined
            }
            onEdit={
              authority && job.projectHold !== 'unavailable'
                ? () => schedulerJobDialogStore.open({ authority, job })
                : undefined
            }
          />
        </div>
      ) : actions.movedToOwnChat ? (
        <MovedToOwnChatNotice
          paused={!job.enabled}
          minHeight={stoppedHeight}
          onRunNow={
            job.projectHold || running || actions.runPending
              ? undefined
              : actions.runNow.start
          }
        />
      ) : (
        job.pausedItself &&
        !job.wontRun && (
          <PausedNotice paused={job.pausedItself} condition={condition} />
        )
      )}
      <div className="automation-page__grid">
        <div className="automation-page__main">
          <AutomationWhen
            job={job}
            paused={!job.enabled && !finished}
            finished={finished}
          />
          <PageSection title="What it does" className="automation-page__card">
            <p className="automation-page__prompt">{job.prompt}</p>
          </PageSection>
          <AutomationRunsSection
            job={job}
            rows={rows}
            query={query}
            runTarget={runTarget}
            linkArrival={linkArrival}
            destinations={destinations}
            history={<OwnerSince job={job} mine={maySetUp} />}
            waitingChats={waitingChats}
          />
        </div>
        <WhoRunsIt
          job={job}
          agent={agent}
          chatName={chat.title}
          condition={condition}
          onOpenChat={(id) => void destinations.openChat(id)}
        />
      </div>
      <AutomationDialogs job={job} finished={finished} actions={actions} />
    </div>
  );
}
