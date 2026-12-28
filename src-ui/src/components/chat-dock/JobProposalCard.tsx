import type {
  AgentJobProposal,
  ConversationScheduledJob,
} from '@kontourai/station-contracts/agent-schedule';
import type {
  AddJobOpts,
  SchedulerCreateResponse,
} from '@kontourai/station-contracts/scheduler';
import {
  listSchedulerProviders,
  previewSchedule,
} from '@kontourai/station-sdk/client';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useAgents } from '../../contexts/AgentsContext';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useProjects } from '../../contexts/ProjectsContext';
import { schedulerJobDialogStore } from '../../contexts/scheduler-job-dialog-store';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { scheduleSentence } from '../../lib/scheduleSentence';
import { scheduleMoment } from '../../views/schedule/ScheduleReadBack';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { ProposalCard } from '../chat/ProposalCard';
import { browserTimeZone } from '../scheduler/scheduleValue';
import { AttachedNotice } from '../state/AttachedNotice';
import { WriteOutcome } from '../WriteOutcome';

type Receipt = SchedulerCreateResponse | ConversationScheduledJob;
type ApprovalScope = NonNullable<
  ReturnType<typeof useHostRequestAuthorityScope>
>;
type ReadReceipt = () => Promise<ConversationScheduledJob | undefined>;

export function OpenApprovedAutomation({
  jobId,
  scope,
  readReceipt,
}: {
  jobId: string;
  scope: ApprovalScope;
  readReceipt: ReadReceipt;
}) {
  const { navigate } = useNavigation();
  const [unavailable, setUnavailable] = useState(false);
  const [tries, setTries] = useState(0);
  const open = async () => {
    if (!scope.isCurrent()) return;
    setUnavailable(false);
    setTries((count) => count + 1);
    try {
      const receipt = await readReceipt();
      if (scope.isCurrent() && receipt?.jobId === jobId) {
        navigate(
          `/automations/${encodeURIComponent(receipt.name)}?jobId=${encodeURIComponent(jobId)}`,
        );
        return;
      }
    } catch {
      // The receipt is unavailable until this Station can confirm it again.
    }
    setUnavailable(true);
  };
  return (
    <div className="job-proposal-card__footer">
      <ActionRow
        overflowLabel="More automation actions"
        primary={
          <Button variant="secondary" onClick={() => void open()}>
            Open automation
          </Button>
        }
      />
      <AttachedNotice
        notice={
          unavailable
            ? {
                tone: 'warning',
                text: "Couldn't load this automation",
                attempt: tries,
              }
            : null
        }
      />
    </div>
  );
}
export type JobProposalOutcome =
  | { kind: 'created'; receipt: Receipt }
  | { kind: 'declined' }
  | { kind: 'edited-copy' };

function ProjectDestination({ id, agent }: { id: string; agent?: string }) {
  const { projects } = useProjects();
  const name =
    projects.find((project) => project.id === id)?.name ?? 'a project';
  return (
    <>
      A new task in {name}
      {agent ? ` · ${agent}` : ''}
    </>
  );
}

export function JobProposalCard({
  proposal,
  scope,
  chatAgent,
  outcome,
  create,
  readReceipt,
  onOutcome,
  onDecline,
}: {
  proposal: AgentJobProposal;
  scope: ApprovalScope;
  chatAgent?: { name: string; engine?: string };
  outcome?: JobProposalOutcome;
  create: (body: AddJobOpts) => Promise<SchedulerCreateResponse>;
  readReceipt: ReadReceipt;
  onOutcome: (result: JobProposalOutcome) => void;
  onDecline: () => Promise<boolean>;
}) {
  useDecisionSurface('job-proposal');
  const [declining, setDeclining] = useState(false);
  const [declineFailed, setDeclineFailed] = useState(false);
  const [declines, setDeclines] = useState(0);
  const [checking, setChecking] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const key = useRef<string | undefined>(undefined);
  const observed = useRef<ConversationScheduledJob | undefined>(undefined);
  const agents = useAgents();
  const previews = useSurfaceVisibilityFlags();
  const { job } = proposal;
  const title = job.displayName ?? 'New automation';
  const projectAvailable = !job.projectId || previews.has('project-schedules');
  const canCreate = scope.isCurrent() && projectAvailable;
  const options = { requestScope: scope };
  const queryScope = [scope.apiBase, scope.authorityKey];
  const providers = useQuery({
    queryKey: ['job-proposal-providers', ...queryScope],
    enabled: canCreate,
    queryFn: ({ signal }) =>
      listSchedulerProviders(scope.apiBase, { ...options, signal }),
    staleTime: 60_000,
  });
  const replayable =
    providers.data?.some(
      (provider) =>
        provider.id === 'built-in' &&
        provider.capabilities.includes('proposal-approval-replay'),
    ) === true;
  const schedule = job.schedule;
  const cron = schedule.kind === 'cron' ? schedule : undefined;
  const preview = useQuery({
    queryKey: [
      'job-proposal-preview',
      ...queryScope,
      cron?.expr,
      cron?.timezone,
    ],
    enabled: canCreate && Boolean(cron),
    queryFn: ({ signal }) =>
      previewSchedule(scope.apiBase, cron!.expr, 1, {
        timezone: cron!.timezone,
        signal,
        ...options,
      }),
    staleTime: 60_000,
  });
  const write = useConfirmedWrite<AddJobOpts, Receipt>({
    write: create,
    replayable: () => canCreate && scope.isCurrent() && replayable,
    readBack: async () => {
      observed.current = await readReceipt();
      return observed.current ? 'applied' : 'absent';
    },
    onSaved: (receipt) => {
      const result = receipt ?? observed.current;
      if (result) onOutcome({ kind: 'created', receipt: result });
    },
  });
  const decided = outcome?.kind === 'created' || outcome?.kind === 'declined';
  const unavailable =
    write.pending ||
    write.state.kind === 'checking' ||
    write.state.kind === 'unconfirmed' ||
    declining;
  const agent = job.agent
    ? (agents.find(({ slug }) => slug === job.agent)?.name ?? job.agent)
    : undefined;
  const toThisChat = job.target?.conversationId === proposal.conversationId;
  const timezone = cron ? (cron.timezone ?? 'UTC') : undefined;
  const cadence = scheduleSentence(schedule, browserTimeZone());
  const first =
    schedule.kind === 'every'
      ? `about ${cadence.replace(/^Every /, '')} after you create it`
      : schedule.kind === 'at'
        ? scheduleMoment(schedule.timeMs)
        : preview.data?.[0]
          ? scheduleMoment(Date.parse(preview.data[0]), timezone)
          : undefined;
  const timing = cadence + (first ? `. First run ${first}.` : '');
  const checkingPreviousApproval =
    proposal.approvalPending && write.state.kind === 'idle';

  const check = async () => {
    if (!canCreate) return;
    setChecking(true);
    setCheckFailed(false);
    try {
      const receipt = await readReceipt();
      if (receipt && scope.isCurrent()) onOutcome({ kind: 'created', receipt });
      else setCheckFailed(true);
    } catch {
      setCheckFailed(true);
    } finally {
      setChecking(false);
    }
  };

  const edit = () => {
    if (!canCreate || !scope.isCurrent()) return;
    schedulerJobDialogStore.open({
      authority: scope,
      prefill: {
        name: job.displayName ?? job.name ?? title,
        schedule,
        prompt: job.prompt,
        agent: job.agent,
        conversationId: job.target?.conversationId,
        chatAgent: toThisChat ? chatAgent : undefined,
        proposal: {
          record: proposal,
          scope,
          isCurrent: scope.isCurrent,
          create,
          readReceipt,
          onCreated: (receipt, edited) =>
            onOutcome(
              edited ? { kind: 'edited-copy' } : { kind: 'created', receipt },
            ),
        },
      },
    });
  };

  const decline = async () => {
    if (!scope.isCurrent()) return;
    setDeclining(true);
    setDeclineFailed(false);
    setDeclines((count) => count + 1);
    try {
      if (await onDecline()) onOutcome({ kind: 'declined' });
      else setDeclineFailed(true);
    } catch {
      setDeclineFailed(true);
    } finally {
      setDeclining(false);
    }
  };

  if (!projectAvailable) return null;
  return (
    <ProposalCard
      className="agent-schedule-card job-proposal-card"
      title={title}
      badge={
        outcome?.kind === 'created'
          ? { label: 'Created', tone: 'positive' }
          : outcome?.kind === 'declined'
            ? { label: 'Not created', tone: 'neutral' }
            : { label: 'Proposed', tone: 'caution' }
      }
      facts={[
        { label: 'When', value: timing },
        {
          label: 'Runs in',
          value: job.projectId ? (
            <ProjectDestination id={job.projectId} agent={agent} />
          ) : toThisChat ? (
            ['This chat', chatAgent?.name].filter(Boolean).join(' · ')
          ) : job.target ? (
            'Another chat'
          ) : (
            ['An output file', agent].filter(Boolean).join(' · ')
          ),
        },
        {
          label: 'What it does',
          value: (
            <section
              className="agent-schedule-card__prompt"
              aria-label="What it does"
              // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable for keyboard scrolling.
              tabIndex={0}
            >
              {job.prompt}
            </section>
          ),
        },
        ...(proposal.rationale
          ? [
              {
                label: 'Why',
                value: proposal.rationale,
                className: 'agent-schedule-card__why',
              },
            ]
          : []),
      ]}
      actions={
        <>
          {outcome?.kind === 'created' && outcome.receipt.jobId && (
            <OpenApprovedAutomation
              jobId={outcome.receipt.jobId}
              scope={scope}
              readReceipt={readReceipt}
            />
          )}
          {!decided && checkingPreviousApproval && (
            <ActionRow
              overflowLabel="More automation actions"
              status={
                <p role="status">
                  {checkFailed
                    ? 'Station hasn’t confirmed this proposal yet.'
                    : 'An approval is waiting for confirmation.'}
                </p>
              }
              primary={
                <Button
                  variant="secondary"
                  pending={checking}
                  pendingLabel="Checking…"
                  onClick={() => void check()}
                >
                  Check
                </Button>
              }
            />
          )}
          {!decided && !checkingPreviousApproval && (
            <>
              <ActionRow
                className="job-proposal-card__action-row"
                overflowLabel="More automation actions"
                primaryFirst
                status={
                  write.state.kind === 'idle' ? undefined : (
                    <WriteOutcome
                      state={write.state}
                      onCheck={() => void write.check()}
                      words={{
                        pending: 'Creating…',
                        done: 'Created',
                        notDone: 'Not created',
                        whether: 'the automation was created',
                        notFound: 'Station hasn’t confirmed this proposal yet.',
                      }}
                    />
                  )
                }
                primary={
                  <Button
                    variant="primary"
                    disabled={!canCreate || unavailable}
                    onClick={() => {
                      if (!scope.isCurrent()) return;
                      key.current ??= randomCorrelationId();
                      void write.run({
                        ...job,
                        proposalId: proposal.id,
                        requestKey: key.current,
                      });
                    }}
                  >
                    Create automation
                  </Button>
                }
                secondary={
                  <Button
                    variant="secondary"
                    disabled={!canCreate || unavailable}
                    onClick={edit}
                  >
                    Edit first
                  </Button>
                }
              />
              <div className="job-proposal-card__footer">
                <AttachedNotice
                  notice={
                    declineFailed
                      ? {
                          tone: 'warning',
                          text: 'Couldn’t confirm that the proposal was closed.',
                          attempt: declines,
                        }
                      : null
                  }
                >
                  {outcome?.kind === 'edited-copy' ? (
                    <p role="status">
                      You created an edited copy. The proposal is still open.
                    </p>
                  ) : (
                    <p>Nothing runs until you create it.</p>
                  )}
                </AttachedNotice>
                <Button
                  variant="ghost"
                  disabled={unavailable}
                  onClick={() => void decline()}
                >
                  Not now
                </Button>
              </div>
            </>
          )}
        </>
      }
    />
  );
}
