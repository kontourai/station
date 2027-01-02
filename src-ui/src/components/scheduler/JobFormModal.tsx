import type {
  AgentJobProposal,
  ConversationScheduledJob,
} from '@kontourai/station-contracts/agent-schedule';
import {
  isSchedulerJobDisplayName,
  SCHEDULER_JOB_DISPLAY_NAME_MAX_CHARS,
  SCHEDULER_JOB_NAME_TAKEN,
  type SchedulerAutomationTarget,
  type SchedulerCreateResponse,
  type SchedulerJob,
  type SchedulerSchedule,
} from '@kontourai/station-contracts/scheduler';
import {
  StationHttpError,
  useScheduledConversationTargetCapability,
  useSchedulerJobDisplayNameCapability,
} from '@kontourai/station-sdk';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useEffect, useMemo, useRef, useState } from 'react';
import '../Segmented.css';
import '../../views/ScheduleView.css';
import { useAgentCatalogRead, useAgents } from '../../contexts/AgentsContext';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';
import type { SchedulerProviderInfo } from '../../hooks/useScheduler';
import {
  useAddJob,
  useEditJob,
  useSchedulerJobs,
} from '../../hooks/useScheduler';
import { agentRunsOn } from '../../lib/agentRunsOn';
import { userFacingErrorMessage } from '../../utils/errorText';
import { somebodyElsesPart } from '../../utils/stationFailure';
import { AwaitedText } from '../../views/schedule/AwaitedText';
import { automationDestination } from '../../views/schedule/automationRow';
import { ScheduleReadBack } from '../../views/schedule/ScheduleReadBack';
import { agentFixRoute } from '../AgentReadinessCell';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { InlineLink } from '../InlineLink';
import { SkeletonList } from '../state';
import { WriteOutcome } from '../WriteOutcome';
import { AgentPicker } from './AgentPicker';
import { ChatName } from './ChatName';
import {
  freeAutomationName,
  jobLabel,
  slugForJobName,
  suggestAutomationName,
} from './jobName';
import { noteJustCreated } from './justCreated';
import { SchedulePresets } from './SchedulePresets';
import {
  SCHEDULER_ENGINE_AGENT_NOTE,
  schedulerAgentOptions,
  schedulerAgentRunnability,
} from './schedulerAgentOptions';
import {
  scheduleEquals,
  scheduleForJob,
  weekdayMorningSchedule,
} from './scheduleValue';

/**
 * The one catalog-failure message both Agent fields describe themselves by
 * (#1536 S1). Named here so the element and every reference to it move
 * together — a hardcoded id in the picker is how the monitor branch ended up
 * pointing at something that was not rendered.
 */
const SUBMIT_BLOCKER_ID = 'schedule-submit-blocker';
const OWN_CHAT_HINT =
  'Each run is a message in a chat of its own, with its approvals.';
const AGENT_CATALOG_ERROR_ID = 'schedule-agent-catalog-error';

export type JobFormPrefill = Partial<{
  /** The name a person reads; the form derives the hidden slug from it. */
  name: string;
  cron: string;
  schedule?: SchedulerSchedule;
  prompt: string;
  agent: string;
  /** Opened from a chat: offer "This chat" and choose it. */
  conversationId: string;
  chatAgent: { name: string; engine?: string };
  proposal: {
    record: AgentJobProposal;
    scope: NonNullable<Parameters<typeof ScheduleReadBack>[0]['scope']>;
    isCurrent: () => boolean;
    create: (
      body: Parameters<ReturnType<typeof useAddJob>['mutate']>[0],
    ) => Promise<SchedulerCreateResponse>;
    readReceipt: () => Promise<ConversationScheduledJob | undefined>;
    onCreated: (
      result: SchedulerCreateResponse | ConversationScheduledJob,
      edited: boolean,
    ) => void;
  };
}>;

/**
 * Where each run lands. `chat` and `dedicated` are turns in a conversation
 * (any engine, results in the chat); `file` is the legacy Station-engine run
 * whose output is a file, kept for jobs created before targets and for hosts
 * without `scheduledConversationTarget`.
 */
type RunIn = 'dedicated' | 'chat' | 'file' | 'project';

function runInForJob(job: SchedulerJob | undefined): RunIn | undefined {
  if (!job) return undefined;
  if (job.projectId) return 'project';
  if (job.target?.kind === 'dedicated') return 'dedicated';
  if (job.target?.kind === 'conversation') return 'chat';
  return 'file';
}

/** A job's target as the form compares it: the server-written id dropped. */
function targetOf(job: SchedulerJob): SchedulerAutomationTarget | null {
  const target = job.target;
  if (!target) return null;
  if (target.kind === 'dedicated') {
    const { conversationId: _recorded, ...chosen } = target;
    return chosen;
  }
  return target;
}

export function JobFormModal({
  job,
  editIdentity,
  prefill,
  onClose,
  onSetupAgent,
  providers = [],
  hidden = false,
  checkingSetup = false,
  interactionDisabled = false,
  setupError,
  onReadinessChange,
  project,
  chatAgentSlug,
  findingChatAgent = false,
  chatName,
}: {
  job?: SchedulerJob;
  editIdentity?: {
    jobId: string;
    scope: NonNullable<Parameters<typeof ScheduleReadBack>[0]['scope']>;
  };
  prefill?: JobFormPrefill;
  /**
   * Opened from a Project: the new job belongs to it, and each run starts a
   * Task there. An existing Project job keeps its Project either way.
   */
  project?: Readonly<{ id: string; name: string }>;
  /** The Agent of the chat it answers in, or was opened from. */
  chatAgentSlug?: string;
  /** That Agent is being looked up. */
  findingChatAgent?: boolean;
  /** What that chat is called, for somebody who isn't looking at it. */
  chatName?: string;
  onClose: () => void;
  onSetupAgent?: (target: string) => void;
  hidden?: boolean;
  checkingSetup?: boolean;
  interactionDisabled?: boolean;
  setupError?: unknown;
  onReadinessChange?: (ready: boolean) => void;
  providers?: SchedulerProviderInfo[];
}) {
  const isEdit = !!job;
  const addJob = useAddJob();
  const proposal = prefill?.proposal;
  const original = proposal?.record.job;
  const readReceipt = useRef<ConversationScheduledJob | undefined>(undefined);
  const editJob = useEditJob();
  // A host that stores display names picks the hidden slug itself, against
  // every job. An older host needs the form to name one, and drops the
  // display name: the slug is then kept clear of the jobs this person sees,
  // and the host still refuses one it already has.
  const displayNameSupport = useSchedulerJobDisplayNameCapability().data;
  const displayNames = displayNameSupport === true;
  const existingJobs = useSchedulerJobs();
  // A create answers on one chip beside Create. Its request key makes a retry
  // after a timeout return the first automation instead of storing a second,
  // but only on a Station that says it replays keys: an older one strips the
  // key, so there a create whose answer never came is never sent again.
  // The key changes whenever the submitted values do, so an edited form is
  // never answered with the earlier one.
  const requestKey = useRef<{ fingerprint: string; key: string } | null>(null);
  const typedName = useRef('');
  const selectedProvider = job?.provider ?? 'built-in';
  const replays = Boolean(
    providers
      .find((provider) => provider.id === selectedProvider)
      ?.capabilities?.includes('request-key-replay'),
  );
  const approvalReplays =
    providers
      .find((provider) => provider.id === 'built-in')
      ?.capabilities?.includes('proposal-approval-replay') === true;
  const create = useConfirmedWrite<
    Record<string, unknown>,
    SchedulerCreateResponse
  >({
    write: (body) => {
      const input = body as Parameters<typeof addJob.mutate>[0];
      if (proposal) {
        if (interactionDisabled || !proposal.isCurrent())
          return Promise.reject(new Error('This proposal is unavailable.'));
        return proposal.create(input);
      }
      return new Promise<SchedulerCreateResponse>((resolve, reject) =>
        addJob.mutate(input, { onSuccess: resolve, onError: reject }),
      );
    },
    // A Station that replays answers the same request again with the first
    // result, so Check may send it. Any other Station is only read again; the
    // list below it refreshes, and nothing is sent that could make a second.
    replayable: (body) =>
      proposal
        ? !interactionDisabled &&
          proposal.isCurrent() &&
          (body.proposalId ? approvalReplays : replays)
        : replays,
    readBack: async (body) => {
      if (proposal) {
        if (interactionDisabled || !proposal.isCurrent() || !body.proposalId)
          return 'unknown';
        readReceipt.current = await proposal.readReceipt();
        return readReceipt.current?.jobId ? 'applied' : 'absent';
      }
      await existingJobs.refetch();
      return 'unknown';
    },
    // A refusal the Station made before storing anything, named by its own
    // structured answer: a taken name (fixed by choosing another) or the
    // shared validation answer (fixed by editing the field it names). A bare
    // status is not one: a proxy answers 409 and 404 too.
    refusal: (error) => {
      if (!(error instanceof StationHttpError)) return undefined;
      const elses = somebodyElsesPart(error);
      if (elses) return { said: elses, retryable: false };
      if (
        error.persisted === false &&
        error.code === SCHEDULER_JOB_NAME_TAKEN
      ) {
        const suggestion = freeAutomationName(
          typedName.current,
          existingJobs.data,
        );
        return {
          said: 'Another automation already uses this name.',
          retryable: false,
          fix: {
            chip: 'Name taken',
            action: suggestion ? `Use ${suggestion}` : 'Rename',
          },
        };
      }
      // The shared validation answer, marked as made before storing. A 400
      // with `details` and no marker may be a proxy's or another service's:
      // it stays an unknown outcome.
      if (
        error.status === 400 &&
        error.details !== undefined &&
        error.persisted === false
      )
        return { said: userFacingErrorMessage(error), retryable: false };
      return undefined;
    },
    onSaved: (result, body) => {
      const receipt = result ?? readReceipt.current;
      if (proposal) {
        if (!proposal.isCurrent()) return;
        if (receipt) proposal.onCreated(receipt, !body.proposalId);
      }
      const name =
        receipt?.name ??
        (typeof body.name === 'string' ? body.name : undefined);
      const provider =
        result && 'provider' in result && typeof result.provider === 'string'
          ? result.provider
          : typeof body.provider === 'string'
            ? body.provider
            : selectedProvider;
      if (name) noteJustCreated({ provider, name });
      onClose();
    },
  });
  const [nameTouched, setNameTouched] = useState(Boolean(prefill?.name));
  const [nameVisited, setNameVisited] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const init = prefill || {};
  const agents = useAgents();
  const {
    loaded: agentsLoaded,
    settled: agentsSettled,
    failed: agentsFailed,
    retrying: agentsRetrying,
    retry: retryAgents,
  } = useAgentCatalogRead();
  const conversationTargets = useScheduledConversationTargetCapability();
  // Only a host that says so runs a turn in a chat; anything else (older,
  // hosted, or a question that failed) keeps the file run. The question is
  // asked again every few seconds, and an answer that gets lost arrives as
  // `null`. So the first settled answer counts for as long as this form is
  // open: what the person saw is what is stored.
  const firstAnswerPending =
    conversationTargets.isLoading && !conversationTargets.errorUpdateCount;
  const [firstAnswer, setFirstAnswer] = useState<boolean>();
  if (firstAnswer === undefined && !firstAnswerPending)
    setFirstAnswer(conversationTargets.data === true);
  const targetsSupported =
    firstAnswer ?? (!firstAnswerPending && conversationTargets.data === true);
  const chatConversationId =
    job?.target?.kind === 'conversation'
      ? job.target.conversationId
      : init.conversationId;
  const [runInChoice, setRunInChoice] = useState<RunIn | undefined>(
    () =>
      runInForJob(job) ??
      (project
        ? 'project'
        : init.conversationId
          ? 'chat'
          : original
            ? 'file'
            : undefined),
  );
  const runIn: RunIn = runInChoice ?? (targetsSupported ? 'dedicated' : 'file');
  // The host has not said yet. The file run is the fallback for a "no" or a
  // failed read, so naming it now would be a guess that may change, and a quick
  // press must not store it.
  const runInPending = runInChoice === undefined && firstAnswerPending;
  // A Project run is a Task started on its Agent's own engine.
  const anyEngine = runIn === 'dedicated' || runIn === 'project';
  const projectId = job ? job.projectId : project?.id;
  const agentOptions = useMemo(
    () => schedulerAgentOptions(agents, { anyEngine }),
    [agents, anyEngine],
  );
  // Weekdays 8:00 AM, not `* * * * *`. A default nobody reads must be the
  // schedule a reasonable person would have chosen, not the one that runs
  // every minute of every day.
  const [initialSchedule] = useState<SchedulerSchedule>(() =>
    job
      ? scheduleForJob(job)
      : (init.schedule ??
        (init.cron
          ? { kind: 'cron', expr: init.cron }
          : weekdayMorningSchedule())),
  );
  const [schedule, setSchedule] = useState(initialSchedule);
  const [previewSchedule, setPreviewSchedule] = useState(initialSchedule);
  useEffect(() => {
    if (schedule.kind !== 'cron') {
      setPreviewSchedule(schedule);
      return;
    }
    const timer = setTimeout(() => setPreviewSchedule(schedule), 400);
    return () => clearTimeout(timer);
  }, [schedule]);
  const [form, setForm] = useState({
    name: job ? jobLabel(job) : (init.name ?? ''),
    prompt: job?.prompt ?? init.prompt ?? '',
    agent:
      (job?.target?.kind === 'dedicated' ? job.target.agent : undefined) ||
      job?.agent ||
      init.agent ||
      agentOptions.defaultSlug ||
      'station',
  });
  const followsInstructions = !isEdit && !nameTouched;
  const nameValue = followsInstructions
    ? suggestAutomationName(form.prompt)
    : form.name;
  const displayName = nameValue.trim();
  const currentAgent = agents.find(
    (agent) => agent.slug === (job?.monitor?.agentId ?? form.agent),
  );
  const chatAgentRow = agents.find((agent) => agent.slug === chatAgentSlug);
  const chatAgent =
    init.chatAgent ??
    (chatAgentRow && {
      name: chatAgentRow.name,
      engine: agentRunsOn(chatAgentRow).text,
    });
  const runsOn = currentAgent ? agentRunsOn(currentAgent).text : '';
  const alsoSet = [
    job?.retryCount &&
      `Retries ${job.retryCount === 1 ? 'once' : `${job.retryCount} times`}${
        job.retryDelaySecs ? `, ${job.retryDelaySecs} s apart` : ''
      }`,
    job?.monitor && 'Watches a pull request',
    job?.provider &&
      job.provider !== 'built-in' &&
      `Runs on ${providers.find((provider) => provider.id === job.provider)?.displayName ?? job.provider}`,
  ].filter(Boolean);

  // The catalog can arrive after this form mounts, so the runnable default
  // cannot be settled at first render alone. Correct it once the catalog has
  // answered, and never after the person has chosen: an auto-correction that
  // overrides a deliberate pick is worse than a bad default.
  const agentPickedRef = useRef(false);
  const canChooseDefaultAgent =
    !isEdit && !init.agent && !agentPickedRef.current;
  useEffect(() => {
    if (!canChooseDefaultAgent || !agentsLoaded) return;
    const runnableDefault = agentOptions.defaultSlug;
    if (!runnableDefault) return;
    setForm((current) =>
      schedulerAgentRunnability(agents, current.agent, { anyEngine }).runnable
        ? current
        : { ...current, agent: runnableDefault },
    );
  }, [
    agents,
    agentOptions.defaultSlug,
    agentsLoaded,
    canChooseDefaultAgent,
    anyEngine,
  ]);

  // A chat of its own goes on with the Agent of the chat it came from, until a
  // person picks another.
  const followsChatAgent =
    !init.agent && !job?.monitor && job?.target?.kind !== 'dedicated';
  useEffect(() => {
    if (!followsChatAgent || !chatAgentSlug || agentPickedRef.current) return;
    setForm((current) =>
      current.agent === chatAgentSlug
        ? current
        : { ...current, agent: chatAgentSlug },
    );
  }, [followsChatAgent, chatAgentSlug]);
  const waitingForChatAgent =
    followsChatAgent &&
    findingChatAgent &&
    !agentPickedRef.current &&
    runIn === 'dedicated';
  const jobAgentRunnability = schedulerAgentRunnability(agents, form.agent, {
    anyEngine,
  });
  const namedAgentRunnability =
    runIn === 'chat' || job?.monitor
      ? { runnable: true as const }
      : jobAgentRunnability;
  // #1536 H1-2: `useAgents()` is `[]` while the catalog is arriving AND when it
  // failed, so every runnability answer above is "no Agent named that" until it
  // has actually answered. Reporting that as the Agent's own fault — and
  // refusing to submit on it — blamed a missing Agent for a read that had not
  // happened, permanently once the read had failed. Nothing derived from an
  // unanswered catalog may reach the reader.
  const agentRunnabilityKnown = agentsLoaded && !runInPending;
  const needsAgentSetup =
    !isEdit &&
    !init.agent &&
    runIn !== 'chat' &&
    agentRunnabilityKnown &&
    !agentOptions.defaultSlug;

  const repairCandidate =
    agentOptions.eligible.find((agent) => agent.slug === form.agent) ??
    (canChooseDefaultAgent ? agentOptions.eligible[0] : undefined);
  const repairRoute = repairCandidate
    ? agentFixRoute(repairCandidate)
    : undefined;
  const repairTarget = repairCandidate
    ? repairRoute === 'models'
      ? '/customize/providers'
      : repairRoute === 'edit'
        ? `/agents/${encodeURIComponent(repairCandidate.slug)}`
        : undefined
    : needsAgentSetup
      ? '/agents/new'
      : undefined;
  useEffect(() => {
    onReadinessChange?.(
      agentRunnabilityKnown &&
        !checkingSetup &&
        (namedAgentRunnability.runnable ||
          (canChooseDefaultAgent && Boolean(agentOptions.defaultSlug))),
    );
  }, [
    agentRunnabilityKnown,
    checkingSetup,
    namedAgentRunnability.runnable,
    canChooseDefaultAgent,
    agentOptions.defaultSlug,
    onReadinessChange,
  ]);

  const targetFromForm = (): SchedulerAutomationTarget | undefined => {
    if (runIn === 'dedicated')
      return {
        // What this form doesn't show, such as its Project, stays as it is.
        ...(job?.target?.kind === 'dedicated' ? targetOf(job) : {}),
        kind: 'dedicated',
        agent: form.agent,
      };
    if (runIn === 'chat' && chatConversationId)
      return { kind: 'conversation', conversationId: chatConversationId };
    return undefined;
  };

  const editedProposal = Boolean(
    original &&
      (displayName !==
        (original.displayName ?? original.name ?? 'New automation') ||
        !scheduleEquals(schedule, initialSchedule) ||
        form.prompt !== original.prompt ||
        runIn !==
          (original.projectId
            ? 'project'
            : original.target
              ? 'chat'
              : 'file') ||
        (runIn !== 'chat' &&
          form.agent !==
            (init.agent ?? agentOptions.defaultSlug ?? 'station'))),
  );
  const handleSubmit = () => {
    if (interactionDisabled || (proposal && !proposal.isCurrent())) return;
    const target = targetFromForm();
    if (isEdit) {
      const opts: Record<string, unknown> = {};
      // A rename changes only what people read; the slug stays the identity.
      if (displayNames && displayName !== jobLabel(job))
        opts.displayName = displayName === job.name ? null : displayName;
      if (!scheduleEquals(schedule, initialSchedule)) {
        opts.schedule = schedule;
      }
      if (form.prompt !== (job.prompt || '')) opts.prompt = form.prompt;
      if (!target && !job.monitor && form.agent !== (job.agent || ''))
        opts.agent = form.agent;
      if (JSON.stringify(target ?? null) !== JSON.stringify(targetOf(job)))
        // Beside the name it would be taken for the name.
        opts.changes = { target: target ?? null };
      if (editIdentity && !editIdentity.scope.isCurrent()) return;
      editJob.mutate(
        {
          target: job.name,
          ...opts,
          ...(editIdentity
            ? { jobId: editIdentity.jobId, requestScope: editIdentity.scope }
            : {}),
        },
        { onSuccess: onClose },
      );
    } else {
      if (!nameValid) return;
      const name =
        displayNames && selectedProvider === 'built-in'
          ? undefined
          : slugForJobName(
              displayName,
              new Set(
                (existingJobs.data ?? []).map((existing) => existing.name),
              ),
            );
      const ordinaryBody = {
        ...(name === undefined ? {} : { name }),
        ...(displayName === name ? {} : { displayName }),
        provider: selectedProvider,
        // #1536 L1: a bare `cron` string cannot carry a timezone, so sending
        // one silently dropped the zone the expression depends on. The
        // `schedule` shape carries both and the server accepts either.
        ...(schedule.kind === 'cron' && !schedule.timezone
          ? { cron: schedule.expr }
          : { schedule: schedule }),
        prompt: form.prompt,
        ...(runIn === 'project' && projectId
          ? { projectId, agent: form.agent || undefined }
          : target
            ? { target }
            : { agent: form.agent || undefined }),
      };
      const body =
        original && proposal && !editedProposal
          ? { ...original, proposalId: proposal.record.id }
          : ordinaryBody;
      const fingerprint = JSON.stringify(body);
      if (requestKey.current?.fingerprint !== fingerprint)
        requestKey.current = { fingerprint, key: randomCorrelationId() };
      void create.run({ ...body, requestKey: requestKey.current.key });
    }
  };

  typedName.current = displayName;
  // A create whose answer never came is not sent again by Create, whatever
  // the Station: only Check settles it (by a keyed replay where Station
  // promises one), so an edited form can never become a second automation.
  const unsettled =
    create.state.kind === 'unconfirmed' || create.state.kind === 'checking';
  const nameTaken =
    create.state.kind === 'refused' && create.state.fix !== undefined;
  // The refusal names the field to fix, so focus goes there: the Create button
  // it came from was off while the write was pending, and focus must not rest
  // on `body`, where Escape would do nothing.
  useEffect(() => {
    if (nameTaken) document.getElementById('schedule-name')?.focus();
  }, [nameTaken]);
  const fillSuggestedName = () => {
    const suggestion = freeAutomationName(displayName, existingJobs.data);
    create.reset();
    if (suggestion) {
      setNameTouched(true);
      setForm((current) => ({ ...current, name: suggestion }));
    }
    const field = document.getElementById('schedule-name');
    field?.focus();
    if (field instanceof HTMLInputElement) field.select();
  };
  const mutationError = editJob.error;
  // A refusal the person fixes by editing a field says which one, in words.
  const refusedWords =
    create.state.kind === 'refused' &&
    !create.state.fix &&
    !create.state.retryable
      ? create.state.said
      : undefined;
  const nameValid = isSchedulerJobDisplayName(displayName);
  // Said once the person has typed in the field, and always on Edit, where an
  // empty name was a choice.
  const nameError =
    !nameValid && (isEdit || nameVisited)
      ? displayName
        ? 'Use letters, numbers or symbols, on one line.'
        : 'Give the automation a name.'
      : undefined;
  const renameLocked = isEdit && !displayNames;
  // Only a host that answered without the flag is known to be older. While
  // its answer is arriving, or when its handshake could not be read, the
  // field waits without claiming why.
  const renameUnsupported = renameLocked && displayNameSupport === false;
  const scheduleValid =
    schedule.kind === 'cron'
      ? Boolean(schedule.expr.trim())
      : schedule.kind === 'every'
        ? Number.isFinite(schedule.everyMs) && schedule.everyMs > 0
        : Number.isFinite(schedule.timeMs);
  const nameHint = followsInstructions && !nameError;
  const isChat = runIn === 'chat';
  const submitBlocker =
    create.pending ||
    interactionDisabled ||
    unsettled ||
    checkingSetup ||
    runInPending ||
    waitingForChatAgent
      ? undefined
      : !isEdit && !form.prompt.trim()
        ? 'Add instructions'
        : !isEdit && agentRunnabilityKnown && !namedAgentRunnability.runnable
          ? 'Choose an agent that can run'
          : !scheduleValid
            ? 'Finish the schedule'
            : !nameValid
              ? 'Add a name'
              : undefined;

  return (
    <Dialog
      open={!hidden}
      title={isEdit ? `Edit ${jobLabel(job)}` : 'New automation'}
      subtitle={
        editedProposal ? 'The original proposal stays open.' : undefined
      }
      closeLabel="Close automation editor"
      onClose={onClose}
      size="lg"
      panelClassName="schedule__modal"
      startFull
      initialFocusRef={!isEdit ? promptRef : undefined}
      initialFocusPolicy={!isEdit ? 'desktop' : 'panel'}
      footer={
        <>
          {/* Always there: on a phone it is a row above the buttons, and they
              must not move when it has something to say. */}
          <span className="schedule__submit-lead">
            <WriteOutcome
              lead
              id="schedule-create-outcome"
              state={create.state}
              onCheck={
                interactionDisabled ? undefined : () => void create.check()
              }
              onRetry={
                interactionDisabled ? undefined : () => void create.retry()
              }
              onFix={fillSuggestedName}
            />
            {submitBlocker && (
              <span id={SUBMIT_BLOCKER_ID} className="schedule__submit-hint">
                {submitBlocker}
              </span>
            )}
          </span>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleSubmit}
            // A create's pending state is said once, by the chip beside it:
            // the button keeps its resting label, off and marked busy. An
            // edit has no chip, so its button says it.
            pending={editJob.isPending}
            pendingLabel="Saving…"
            aria-busy={create.pending || undefined}
            disabled={
              create.pending ||
              interactionDisabled ||
              unsettled ||
              checkingSetup ||
              runInPending ||
              waitingForChatAgent ||
              Boolean(submitBlocker)
            }
            aria-describedby={submitBlocker ? SUBMIT_BLOCKER_ID : undefined}
          >
            {isEdit
              ? 'Save changes'
              : editedProposal
                ? 'Create edited copy'
                : 'Create automation'}
          </Button>
        </>
      }
    >
      <div className="schedule__modal-body">
        {(mutationError || refusedWords) && (
          <div role="alert" className="schedule__field-error">
            {refusedWords ?? userFacingErrorMessage(mutationError)}
          </div>
        )}
        <label className="schedule__field">
          <span className="schedule__field-label">What should it do?</span>
          <textarea
            ref={promptRef}
            value={form.prompt}
            onChange={(event) =>
              setForm({ ...form, prompt: event.target.value })
            }
            rows={3}
            placeholder="For example: Summarize yesterday's merged pull requests and list anything that needs review."
          />
        </label>
        <section className="schedule__field" aria-labelledby="schedule-who">
          <h3 id="schedule-who" className="schedule__field-label">
            Who runs it
          </h3>
          {setupError ? (
            <span role="alert" className="schedule__field-error">
              {userFacingErrorMessage(setupError)}
            </span>
          ) : null}
          {/* Until then the picker isn't here to say it itself. */}
          {runInPending && (
            <SkeletonList count={1} compact label="Loading agents" />
          )}
          {agentsFailed && (
            <span className="schedule__field-error" id={AGENT_CATALOG_ERROR_ID}>
              Couldn't load the Agent catalog.{' '}
              {/* #1536 D7: a retry that looks idle while it is in flight invites a
                second click at the one moment a second request helps least. */}
              <button
                type="button"
                className="schedule__field-retry"
                onClick={retryAgents}
                disabled={agentsRetrying}
              >
                {agentsRetrying ? 'Retrying…' : 'Retry'}
              </button>
            </span>
          )}
          {job?.monitor && (
            <span className="schedule__readonly-value">
              {currentAgent?.name ?? job.monitor.agentId}
            </span>
          )}
          {waitingForChatAgent && (
            <SkeletonList count={1} compact label="Finding this chat’s agent" />
          )}
          {!job?.monitor &&
            !isChat &&
            !runInPending &&
            !waitingForChatAgent && (
              <div className="schedule__field">
                <AgentPicker
                  anyEngine={anyEngine}
                  value={form.agent}
                  catalogErrorId={
                    agentsFailed ? AGENT_CATALOG_ERROR_ID : undefined
                  }
                  onChange={(v) => {
                    agentPickedRef.current = true;
                    setForm((f) => ({ ...f, agent: v }));
                  }}
                />
                {agentRunnabilityKnown && !jobAgentRunnability.runnable && (
                  <span className="schedule__field-error">
                    {needsAgentSetup
                      ? anyEngine
                        ? 'Automations need an agent that is set up and ready.'
                        : "Automations need an agent that runs on Station's engine."
                      : jobAgentRunnability.reason}
                  </span>
                )}
                {agentRunnabilityKnown &&
                  !jobAgentRunnability.runnable &&
                  repairTarget &&
                  onSetupAgent && (
                    <Button
                      type="button"
                      variant="ghost"
                      tone="link"
                      onClick={() => onSetupAgent(repairTarget)}
                    >
                      {repairCandidate
                        ? 'Repair this agent’s setup'
                        : 'Set up a scheduled-job agent'}
                    </Button>
                  )}
                {!anyEngine &&
                  agentOptions.excludedEngineAgents.length > 0 &&
                  !needsAgentSetup && (
                    <span className="schedule__field-hint">
                      {SCHEDULER_ENGINE_AGENT_NOTE}
                    </span>
                  )}
              </div>
            )}
          {!isChat && !runsOn && !agentsSettled && !job?.monitor && (
            <span className="schedule__field-hint">
              <AwaitedText likely="Runs on Station. Change in Customize › Agents" />
            </span>
          )}
          {!isChat && runsOn && !job?.monitor && !waitingForChatAgent && (
            <span className="schedule__field-hint">
              Runs on {runsOn}.{' '}
              <InlineLink
                to="/agents"
                onNavigate={
                  onSetupAgent &&
                  (() => {
                    onSetupAgent('/agents');
                    return false;
                  })
                }
              >
                Change in Customize › Agents
              </InlineLink>
            </span>
          )}
          {isChat && (
            <span className="schedule__field-hint">
              {chatAgent
                ? `Uses this chat’s agent: ${[chatAgent.name, chatAgent.engine === chatAgent.name ? undefined : chatAgent.engine].filter(Boolean).join(' · ')}`
                : 'Uses this chat’s agent.'}
            </span>
          )}
        </section>
        <section className="schedule__field" aria-labelledby="schedule-results">
          <h3 id="schedule-results" className="schedule__field-label">
            Where results go
          </h3>
          {job?.monitor ? (
            <span className="schedule__readonly-value">
              {automationDestination(job)}
            </span>
          ) : runInPending ? (
            // Almost always the answer, but not shown as one before it is.
            <>
              <span className="schedule__readonly-value">
                <AwaitedText
                  label="Loading where results go"
                  likely="Its own chat"
                />
              </span>
              <span className="schedule__field-hint">
                <AwaitedText likely={OWN_CHAT_HINT} />
              </span>
            </>
          ) : runIn === 'project' ? (
            <span className="schedule__readonly-value">
              A new task in {project?.name ?? 'its project'}
            </span>
          ) : runIn === 'file' ? (
            <span className="schedule__readonly-value">An output file</span>
          ) : (
            <>
              {chatConversationId ? (
                <fieldset className="segmented" aria-label="Where results go">
                  <button
                    type="button"
                    className="segmented__option"
                    aria-pressed={!isChat}
                    onClick={() => setRunInChoice('dedicated')}
                  >
                    Its own chat
                  </button>
                  <button
                    type="button"
                    className="segmented__option"
                    aria-pressed={isChat}
                    onClick={() => setRunInChoice('chat')}
                  >
                    {chatName ? <ChatName name={chatName} /> : 'This chat'}
                  </button>
                </fieldset>
              ) : (
                <span className="schedule__readonly-value">Its own chat</span>
              )}
              <span className="schedule__field-hint">
                {isChat ? 'Each run is a message in this chat.' : OWN_CHAT_HINT}
              </span>
            </>
          )}
        </section>
        <section className="schedule__field" aria-labelledby="schedule-when">
          <h3 id="schedule-when" className="schedule__field-label">
            When
          </h3>
          <SchedulePresets initial={initialSchedule} onChange={setSchedule} />
          {scheduleValid && (
            <ScheduleReadBack
              schedule={schedule}
              showScheduleZone
              scope={proposal?.scope}
              previewEnabled={
                !interactionDisabled &&
                scheduleEquals(schedule, previewSchedule)
              }
            />
          )}
        </section>
        {alsoSet.length > 0 && (
          <section
            className="schedule__field"
            aria-labelledby="schedule-also-set"
          >
            <h3 id="schedule-also-set" className="schedule__field-label">
              Also set
            </h3>
            <span className="schedule__readonly-value">
              {alsoSet.join(' · ')}
            </span>
            <span className="schedule__field-hint">Kept as it is.</span>
          </section>
        )}
        <div className="schedule__field">
          <label htmlFor="schedule-name" className="schedule__field-label">
            Name
          </label>
          <input
            id="schedule-name"
            value={nameValue}
            onChange={(event) => {
              setNameVisited(true);
              setNameTouched(isEdit || Boolean(event.target.value));
              if (nameTaken) create.reset();
              setForm({ ...form, name: event.target.value });
            }}
            onBlur={() => setNameVisited(true)}
            maxLength={SCHEDULER_JOB_DISPLAY_NAME_MAX_CHARS}
            placeholder="Daily briefing"
            readOnly={renameLocked}
            aria-invalid={nameError || nameTaken ? true : undefined}
            aria-describedby={
              nameTaken
                ? 'schedule-create-outcome'
                : nameError
                  ? 'schedule-name-error'
                  : renameUnsupported
                    ? 'schedule-name-locked'
                    : nameHint
                      ? 'schedule-name-hint'
                      : undefined
            }
          />
          {nameError && (
            <span id="schedule-name-error" className="schedule__field-error">
              {nameError}
            </span>
          )}
          {nameHint && (
            <span id="schedule-name-hint" className="schedule__field-hint">
              Suggested from what it should do.
            </span>
          )}
          {renameUnsupported && (
            <span id="schedule-name-locked" className="schedule__field-hint">
              Renaming needs a newer version of this Station.
            </span>
          )}
        </div>
      </div>
    </Dialog>
  );
}
