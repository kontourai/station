import {
  isSchedulerJobDisplayName,
  SCHEDULER_JOB_DISPLAY_NAME_MAX_CHARS,
  SCHEDULER_JOB_NAME_TAKEN,
  type SchedulerAutomationTarget,
  type SchedulerJob,
  type SchedulerSchedule,
} from '@kontourai/station-contracts/scheduler';
import {
  StationHttpError,
  useScheduledConversationTargetCapability,
  useSchedulerJobDisplayNameCapability,
} from '@kontourai/station-sdk';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Select } from '@kontourai/ui/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import '../Segmented.css';
import { useAgentCatalogRead, useAgents } from '../../contexts/AgentsContext';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';
import type { SchedulerProviderInfo } from '../../hooks/useScheduler';
import {
  useAddJob,
  useEditJob,
  useSchedulerJobs,
} from '../../hooks/useScheduler';
import { userFacingErrorMessage } from '../../utils/errorText';
import { agentFixRoute } from '../AgentReadinessCell';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { SkeletonList } from '../state';
import { Toggle } from '../Toggle';
import { WriteOutcome } from '../WriteOutcome';
import { AgentPicker } from './AgentPicker';
import { CronPreview } from './CronEditor';
import { freeAutomationName, jobLabel, slugForJobName } from './jobName';
import { noteJustCreated } from './justCreated';
import {
  parseFriendlySchedule,
  ScheduleModeEditor,
} from './ScheduleModeEditor';
import {
  SCHEDULER_ENGINE_AGENT_NOTE,
  schedulerAgentOptions,
  schedulerAgentRunnability,
} from './schedulerAgentOptions';
import {
  browserTimeZone,
  datetimeLocalValue,
  type ExactIntervalUnit,
  intervalToMs,
  scheduleEquals,
  scheduleForJob,
  splitEveryMs,
  tomorrowMorning,
  WEEKDAY_MORNING_CRON,
  weekdayMorningSchedule,
} from './scheduleValue';

/**
 * The one catalog-failure message both Agent fields describe themselves by
 * (#1536 S1). Named here so the element and every reference to it move
 * together — a hardcoded id in the picker is how the monitor branch ended up
 * pointing at something that was not rendered.
 */
/** The form's single repeat choice; see `selectRepeat`. */
type Repeat = 'weekly' | 'every' | 'at' | 'cron';
const SUBMIT_BLOCKER_ID = 'schedule-submit-blocker';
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
}: {
  job?: SchedulerJob;
  prefill?: JobFormPrefill;
  /**
   * Opened from a Project: the new job belongs to it, and each run starts a
   * Task there. An existing Project job keeps its Project either way.
   */
  project?: Readonly<{ id: string; name: string }>;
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
  const [selectedProvider, setSelectedProvider] = useState(
    job?.provider || providers[0]?.id || 'built-in',
  );
  const replays = Boolean(
    providers
      .find((provider) => provider.id === selectedProvider)
      ?.capabilities?.includes('request-key-replay'),
  );
  const create = useConfirmedWrite<Record<string, unknown>>({
    write: (body) =>
      new Promise<unknown>((resolve, reject) =>
        addJob.mutate(body as Parameters<typeof addJob.mutate>[0], {
          onSuccess: resolve,
          onError: reject,
        }),
      ),
    // A Station that replays answers the same request again with the first
    // result, so Check may send it. Any other Station is only read again; the
    // list below it refreshes, and nothing is sent that could make a second.
    replayable: replays,
    readBack: async () => {
      await existingJobs.refetch();
      return 'unknown';
    },
    // A refusal the Station made before storing anything, named by its own
    // structured answer: a taken name (fixed by choosing another) or the
    // shared validation answer (fixed by editing the field it names). A bare
    // status is not one: a proxy answers 409 and 404 too.
    refusal: (error) => {
      if (!(error instanceof StationHttpError)) return undefined;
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
    onSaved: (result, input) => {
      // The list this dialog leaves behind says which row is new: the one job
      // of this provider and this name, as the Station confirmed it.
      const confirmed = result as
        | { name?: string; provider?: string }
        | undefined;
      const name =
        confirmed?.name ??
        (typeof input.name === 'string' ? input.name : undefined);
      const provider =
        confirmed?.provider ??
        (typeof input.provider === 'string' ? input.provider : undefined) ??
        selectedProvider;
      if (name) noteJustCreated({ provider, name });
      onClose();
    },
  });
  const [nameTouched, setNameTouched] = useState(false);
  const activeProvider = providers.find((p) => p.id === selectedProvider);
  const extraFields: SchedulerProviderInfo['formFields'] =
    activeProvider?.formFields || [];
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
  // hosted, or a handshake that has not answered) keeps the file run.
  const targetsSupported = conversationTargets.data === true;
  const chatConversationId =
    job?.target?.kind === 'conversation'
      ? job.target.conversationId
      : init.conversationId;
  const [runInChoice, setRunInChoice] = useState<RunIn | undefined>(
    () =>
      runInForJob(job) ??
      (project ? 'project' : init.conversationId ? 'chat' : undefined),
  );
  const runIn: RunIn = runInChoice ?? (targetsSupported ? 'dedicated' : 'file');
  const targeted = runIn !== 'file';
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
  const initialSchedule: SchedulerSchedule = job
    ? scheduleForJob(job)
    : (init.schedule ??
      (init.cron
        ? { kind: 'cron', expr: init.cron }
        : weekdayMorningSchedule()));
  const initialInterval = splitEveryMs(
    // A new interval starts at hourly: every minute is rarely what anyone
    // means, and it is the costliest default to leave unnoticed.
    initialSchedule.kind === 'every' ? initialSchedule.everyMs : 3_600_000,
  );

  const [form, setForm] = useState<{
    name: string;
    scheduleKind: SchedulerSchedule['kind'];
    cron: string;
    everyValue: number;
    everyUnit: ExactIntervalUnit;
    atTime: string;
    deleteAfterRun: boolean;
    prompt: string;
    agent: string;
    retryCount: number;
    retryDelaySecs: number;
    monitorTarget: string;
    monitorProjectId: string;
    monitorAgentId: string;
    monitorCredentialBinding: string;
    monitorType: 'none' | 'github-pull-request';
    monitorMaxTurns: number;
    monitorMaxTokens: number;
    monitorMaxRuntimeMs: number;
    [key: string]: string | number | boolean;
  }>({
    name: job ? jobLabel(job) : init.name || '',
    scheduleKind: initialSchedule.kind,
    cron:
      initialSchedule.kind === 'cron'
        ? initialSchedule.expr
        : WEEKDAY_MORNING_CRON,
    everyValue: initialInterval.value,
    everyUnit: initialInterval.unit,
    atTime:
      initialSchedule.kind === 'at'
        ? datetimeLocalValue(initialSchedule.timeMs)
        : datetimeLocalValue(tomorrowMorning()),
    // Keeping the job is the default: removing it also removes its history
    // from the list, which nobody should get without asking.
    deleteAfterRun:
      initialSchedule.kind === 'at'
        ? (initialSchedule.deleteAfterRun ?? false)
        : false,
    prompt: job?.prompt || init.prompt || '',
    agent:
      (job?.target?.kind === 'dedicated' ? job.target.agent : undefined) ||
      job?.agent ||
      init.agent ||
      agentOptions.defaultSlug ||
      'station',
    retryCount: job?.retryCount ?? 0,
    retryDelaySecs: job?.retryDelaySecs ?? 60,
    monitorTarget:
      job?.monitor?.kind === 'github-pull-request' ? job.monitor.target : '',
    monitorProjectId:
      job?.monitor?.kind === 'github-pull-request'
        ? (job.monitor.projectId ?? '')
        : '',
    monitorAgentId:
      job?.monitor?.kind === 'github-pull-request'
        ? job.monitor.agentId
        : job?.agent || '',
    monitorCredentialBinding:
      job?.monitor?.kind === 'github-pull-request'
        ? (job.monitor.credentialSecretBinding ?? '')
        : '',
    monitorType:
      job?.monitor?.kind === 'github-pull-request'
        ? 'github-pull-request'
        : 'none',
    monitorMaxTurns: job?.monitor?.budget?.maxTurns ?? 1,
    monitorMaxTokens: job?.monitor?.budget?.maxTokens ?? 100_000,
    monitorMaxRuntimeMs: job?.monitor?.budget?.maxRuntimeMs ?? 600_000,
    ...Object.fromEntries(extraFields.map((f) => [f.key, job?.[f.key] || ''])),
  });
  const [cronInput, setCronInput] = useState(form.cron);
  // One "Repeats" choice. "On days" and "Custom" are both calendar schedules;
  // which one shows is the form's, decided once from the expression it opened
  // with so an existing cron is never rewritten by being looked at.
  const [repeat, setRepeat] = useState<Repeat>(() =>
    form.scheduleKind !== 'cron'
      ? form.scheduleKind
      : parseFriendlySchedule(form.cron).mode === 'weekly'
        ? 'weekly'
        : 'cron',
  );
  const selectRepeat = (next: Repeat) => {
    setRepeat(next);
    setForm((current) => ({
      ...current,
      scheduleKind: next === 'weekly' || next === 'cron' ? 'cron' : next,
      // "On days" edits a weekday rule; any other expression starts from the
      // default weekday morning rather than being misread as one.
      ...(next === 'weekly' &&
      parseFriendlySchedule(current.cron).mode !== 'weekly'
        ? { cron: WEEKDAY_MORNING_CRON }
        : {}),
    }));
  };
  // #1536 D1/D8: the zone the form's expression is written in — an edited job's
  // own, or (for a new one) the default schedule's, which is the reader's. The
  // preview and the field label both read it, so what the form SAYS and what it
  // will SUBMIT cannot disagree.
  //
  // #1536 R4/S2, stated as the three cases it actually decides — it is keyed on
  // what the form OPENED with, not on the tab currently selected:
  //   - opened on a zoned cron        → that cron keeps its own zone;
  //   - opened on a legacy UNZONED cron → stays UTC, because changing an
  //     existing job's meaning is not this field's business;
  //   - opened on anything else (`every`/`at`, or a new job) → the reader's
  //     zone, so a cron the Calendar tab mints is not silently zoneless. That
  //     last case is the fix: reading `initialSchedule.timezone` alone left such
  //     an expression with no zone, so an hour the reader typed as local was
  //     saved, previewed and labelled as UTC.
  const cronTimezone =
    initialSchedule.kind === 'cron'
      ? initialSchedule.timezone
      : browserTimeZone();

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

  const jobAgentRunnability = schedulerAgentRunnability(agents, form.agent, {
    anyEngine,
  });
  const monitorAgentRunnability = schedulerAgentRunnability(
    agents,
    form.monitorAgentId,
  );
  // A run in an existing chat uses that chat's own Agent and engine; the form
  // names none, so nothing here can refuse it.
  const namedAgentRunnability =
    runIn === 'chat'
      ? { runnable: true as const }
      : form.monitorType === 'none'
        ? jobAgentRunnability
        : monitorAgentRunnability;
  // #1536 H1-2: `useAgents()` is `[]` while the catalog is arriving AND when it
  // failed, so every runnability answer above is "no Agent named that" until it
  // has actually answered. Reporting that as the Agent's own fault — and
  // refusing to submit on it — blamed a missing Agent for a read that had not
  // happened, permanently once the read had failed. Nothing derived from an
  // unanswered catalog may reach the reader.
  const agentRunnabilityKnown = agentsLoaded;
  const needsAgentSetup =
    !isEdit &&
    !init.agent &&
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
          (form.monitorType === 'none' &&
            canChooseDefaultAgent &&
            Boolean(agentOptions.defaultSlug))),
    );
  }, [
    agentRunnabilityKnown,
    checkingSetup,
    namedAgentRunnability.runnable,
    canChooseDefaultAgent,
    agentOptions.defaultSlug,
    form.monitorType,
    onReadinessChange,
  ]);

  const scheduleFromForm = (): SchedulerSchedule => {
    if (form.scheduleKind === 'every') {
      return {
        kind: 'every',
        everyMs: intervalToMs(form.everyValue, form.everyUnit),
      };
    }
    if (form.scheduleKind === 'at') {
      const timeMs =
        initialSchedule.kind === 'at' &&
        form.atTime === datetimeLocalValue(initialSchedule.timeMs)
          ? initialSchedule.timeMs
          : new Date(form.atTime).getTime();
      return {
        kind: 'at',
        timeMs,
        deleteAfterRun: form.deleteAfterRun,
      };
    }
    // The zone travels with the expression: a local weekday rule has no
    // correct fixed-UTC spelling (#1536 L1). An edited job keeps whatever zone
    // it was created with; a new one inherits the default schedule's, which is
    // the reader's own.
    return {
      kind: 'cron',
      expr: form.cron,
      ...(cronTimezone ? { timezone: cronTimezone } : {}),
    };
  };

  useEffect(() => {
    const t = setTimeout(() => setCronInput(form.cron), 400);
    return () => clearTimeout(t);
  }, [form.cron]);

  const set =
    (field: string) =>
    (
      e: React.ChangeEvent<
        HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
      >,
    ) =>
      setForm((f) => ({
        ...f,
        [field]: e.target.value,
      }));

  const targetFromForm = (): SchedulerAutomationTarget | undefined => {
    if (runIn === 'dedicated') return { kind: 'dedicated', agent: form.agent };
    if (runIn === 'chat' && chatConversationId)
      return { kind: 'conversation', conversationId: chatConversationId };
    return undefined;
  };

  const handleSubmit = () => {
    if (interactionDisabled) return;
    const nextSchedule = scheduleFromForm();
    const target = targetFromForm();
    const monitor =
      !target && form.monitorType === 'github-pull-request'
        ? {
            kind: 'github-pull-request' as const,
            objective: 'review-ready' as const,
            target: form.monitorTarget.trim(),
            projectId: form.monitorProjectId.trim(),
            agentId: form.monitorAgentId.trim(),
            ...(form.monitorCredentialBinding.trim()
              ? {
                  credentialSecretBinding: form.monitorCredentialBinding.trim(),
                }
              : {}),
            budget: {
              maxTurns: form.monitorMaxTurns,
              maxTokens: form.monitorMaxTokens,
              maxRuntimeMs: form.monitorMaxRuntimeMs,
            },
          }
        : undefined;
    const displayName = form.name.trim();
    if (isEdit) {
      const opts: Record<string, unknown> = {};
      // A rename changes only what people read; the slug stays the identity.
      if (displayNames && displayName !== jobLabel(job))
        opts.displayName = displayName === job.name ? null : displayName;
      if (!scheduleEquals(nextSchedule, initialSchedule)) {
        opts.schedule = nextSchedule;
      }
      if (form.prompt !== (job.prompt || '')) opts.prompt = form.prompt;
      if (
        !target &&
        form.monitorType === 'none' &&
        form.agent !== (job.agent || '')
      )
        opts.agent = form.agent;
      if (JSON.stringify(target ?? null) !== JSON.stringify(targetOf(job)))
        opts.target = target ?? null;
      if (form.retryCount !== (job.retryCount ?? 0))
        opts.retryCount = form.retryCount;
      if (form.retryDelaySecs !== (job.retryDelaySecs ?? 60))
        opts.retryDelaySecs = form.retryDelaySecs;
      const previous = job.monitor;
      const monitorChanged =
        (previous?.kind === 'github-pull-request') !==
          (form.monitorType === 'github-pull-request') ||
        (form.monitorType === 'github-pull-request' &&
          (form.monitorTarget.trim() !== previous?.target ||
            form.monitorProjectId.trim() !== (previous?.projectId ?? '') ||
            form.monitorAgentId.trim() !== (previous?.agentId ?? '') ||
            form.monitorCredentialBinding.trim() !==
              (previous?.credentialSecretBinding ?? '') ||
            form.monitorMaxTurns !== (previous?.budget?.maxTurns ?? 1) ||
            form.monitorMaxTokens !==
              (previous?.budget?.maxTokens ?? 100_000) ||
            form.monitorMaxRuntimeMs !==
              (previous?.budget?.maxRuntimeMs ?? 600_000)));
      if (monitorChanged) opts.monitor = monitor ?? null;
      for (const f of extraFields) {
        if (form[f.key] !== (job[f.key] || ''))
          opts[f.key] = form[f.key] as string | number;
      }
      editJob.mutate({ target: job.name, ...opts }, { onSuccess: onClose });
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
      const body = {
        ...(name === undefined ? {} : { name }),
        ...(displayName === name ? {} : { displayName }),
        provider: selectedProvider,
        // #1536 L1: a bare `cron` string cannot carry a timezone, so sending
        // one silently dropped the zone the expression depends on. The
        // `schedule` shape carries both and the server accepts either.
        ...(nextSchedule.kind === 'cron' && !nextSchedule.timezone
          ? { cron: nextSchedule.expr }
          : { schedule: nextSchedule }),
        prompt: form.prompt,
        ...(runIn === 'project' && projectId
          ? { projectId, agent: form.agent || undefined }
          : target
            ? { target }
            : {
                ...(form.monitorType === 'none'
                  ? { agent: form.agent || undefined }
                  : {}),
                retryCount: form.retryCount || undefined,
                retryDelaySecs: form.retryCount
                  ? form.retryDelaySecs
                  : undefined,
                monitor,
              }),
        ...Object.fromEntries(
          extraFields
            .map((f) => [f.key, form[f.key] || undefined])
            .filter(([, v]) => v),
        ),
      };
      const fingerprint = JSON.stringify(body);
      if (requestKey.current?.fingerprint !== fingerprint)
        requestKey.current = { fingerprint, key: randomCorrelationId() };
      void create.run({ ...body, requestKey: requestKey.current.key });
    }
  };

  typedName.current = form.name.trim();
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
    const suggestion = freeAutomationName(form.name.trim(), existingJobs.data);
    create.reset();
    if (suggestion) setForm((current) => ({ ...current, name: suggestion }));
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
  const nameValid = isSchedulerJobDisplayName(form.name.trim());
  // Said once the person has typed in the field, and always on Edit, where an
  // empty name was a choice.
  const nameError =
    !nameValid && (isEdit || nameTouched)
      ? form.name.trim()
        ? 'Use letters, numbers or symbols, on one line.'
        : 'Give the automation a name.'
      : undefined;
  const renameLocked = isEdit && !displayNames;
  // Only a host that answered without the flag is known to be older. While
  // its answer is arriving, or when its handshake could not be read, the
  // field waits without claiming why.
  const renameUnsupported = renameLocked && displayNameSupport === false;
  const scheduleValid =
    form.scheduleKind === 'cron'
      ? form.cron.trim().length > 0
      : form.scheduleKind === 'every'
        ? Number.isFinite(form.everyValue) && form.everyValue > 0
        : Number.isFinite(new Date(form.atTime).getTime());
  const monitorValid =
    targeted ||
    form.monitorType === 'none' ||
    (form.monitorTarget.trim().length > 0 &&
      form.monitorProjectId.trim().length > 0 &&
      form.monitorAgentId.trim().length > 0 &&
      form.monitorMaxTurns >= 1 &&
      form.monitorMaxTokens >= 1 &&
      form.monitorMaxRuntimeMs >= 1);

  const newJobPromptMissing = !isEdit && !form.prompt.trim();
  const newJobAgentUnrunnable =
    !isEdit && agentRunnabilityKnown && !namedAgentRunnability.runnable;
  // A new job is refused while it names an Agent that cannot run it, or has
  // no instructions: both produce a job whose first run fails. An EDIT is
  // deliberately still saveable — an existing job whose Agent went
  // unrunnable must stay reschedulable and repointable. The runnability half
  // waits for the catalog to answer: an unanswered catalog cannot refuse
  // anything (#1536 H1-2).
  const submitDisabled =
    interactionDisabled ||
    checkingSetup ||
    !nameValid ||
    !scheduleValid ||
    !monitorValid ||
    newJobPromptMissing ||
    newJobAgentUnrunnable;
  // What the person can do about a disabled Create, beside it, in the
  // form's own order. Only reasons they can act on here; a pending check or
  // save says nothing.
  const submitBlocker =
    !submitDisabled || interactionDisabled || checkingSetup
      ? null
      : newJobPromptMissing
        ? 'Add instructions'
        : newJobAgentUnrunnable
          ? 'Choose an agent that can run'
          : !scheduleValid
            ? 'Finish the schedule'
            : !nameValid
              ? 'Add a name'
              : !monitorValid
                ? 'Finish the monitor'
                : null;

  if (hidden) return null;
  return (
    <Dialog
      title={isEdit ? `Edit ${jobLabel(job)}` : 'New automation'}
      closeLabel="Close automation editor"
      onClose={onClose}
      size="lg"
      panelClassName="schedule__modal"
      footer={
        <>
          <WriteOutcome
            lead
            id="schedule-create-outcome"
            state={create.state}
            onCheck={() => void create.check()}
            onRetry={() => void create.retry()}
            onFix={fillSuggestedName}
          />
          {submitBlocker && (
            <span id={SUBMIT_BLOCKER_ID} className="schedule__submit-hint">
              {submitBlocker}
            </span>
          )}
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
            disabled={create.pending || unsettled || submitDisabled}
            aria-describedby={submitBlocker ? SUBMIT_BLOCKER_ID : undefined}
          >
            {isEdit ? 'Save Changes' : 'Create automation'}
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
        {!isEdit && providers.length > 1 && (
          <label className="schedule__field" htmlFor="schedule-run-with">
            <span className="schedule__field-label">Run with</span>
            <Select
              id="schedule-run-with"
              value={selectedProvider}
              onChange={(e) => setSelectedProvider(e.target.value)}
            >
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName}
                </option>
              ))}
            </Select>
          </label>
        )}
        <label className="schedule__field">
          <span className="schedule__field-label">Instructions</span>
          <textarea
            value={form.prompt}
            onChange={set('prompt')}
            rows={3}
            placeholder="What should the agent do?"
          />
        </label>
        {/* #1536 S1: the catalog READ's state is one fact about one catalog, so
            it is stated once — above whichever Agent field this form is
            showing. It used to live inside the non-monitor branch only, which
            left a monitor job with no account of a failed read at all AND a
            trigger describing itself by an id that was not on the page.
            The loading vocabulary names the wait in the skeleton's `label`; a
            new sentence is the eleven-treatments problem SHELL-13 removed, and
            `check-prepush-static-gates` refuses it. */}
        {setupError ? (
          <span role="alert" className="schedule__field-error">
            {userFacingErrorMessage(setupError)}
          </span>
        ) : null}
        {!agentsSettled && <SkeletonList count={1} label="Loading agents" />}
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
        {form.monitorType === 'none' && runIn !== 'chat' && (
          <div className="schedule__field">
            <span className="schedule__field-label">Agent</span>
            <AgentPicker
              anyEngine={anyEngine}
              value={form.agent}
              catalogErrorId={agentsFailed ? AGENT_CATALOG_ERROR_ID : undefined}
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
        {runIn === 'project' && (
          <div className="schedule__field">
            <span className="schedule__field-label">Run in</span>
            <span className="schedule__field-hint">
              Each run starts a Task in {project?.name ?? 'its Project'}.
            </span>
          </div>
        )}
        {runIn !== 'project' && (targetsSupported || (isEdit && targeted)) && (
          <label className="schedule__field" htmlFor="schedule-run-in">
            <span className="schedule__field-label">Run in</span>
            <Select
              id="schedule-run-in"
              aria-label="Run in"
              value={runIn}
              onChange={(event) => {
                const next = event.target.value as RunIn;
                setRunInChoice(next);
                if (next !== 'file')
                  setForm((current) => ({
                    ...current,
                    monitorType: 'none',
                    retryCount: 0,
                  }));
              }}
            >
              <option value="dedicated">Its own chat</option>
              {chatConversationId && <option value="chat">This chat</option>}
              {(runInForJob(job) === 'file' || !isEdit) && (
                <option value="file">Station engine, output file</option>
              )}
            </Select>
            <span className="schedule__field-hint">
              {runIn === 'file'
                ? 'Runs on Station’s engine and saves the output to a file.'
                : 'Each run is a message in the chat, with its approvals.'}
            </span>
          </label>
        )}
        {!targeted && form.monitorType === 'github-pull-request' && (
          <>
            <div className="schedule__field">
              <span className="schedule__field-label">Monitor agent</span>
              <AgentPicker
                value={form.monitorAgentId}
                catalogErrorId={
                  agentsFailed ? AGENT_CATALOG_ERROR_ID : undefined
                }
                onChange={(value) =>
                  setForm((current) => ({ ...current, monitorAgentId: value }))
                }
              />
              {agentRunnabilityKnown &&
                form.monitorAgentId.trim().length > 0 &&
                !monitorAgentRunnability.runnable && (
                  <span className="schedule__field-error">
                    {monitorAgentRunnability.reason}
                  </span>
                )}
            </div>
            <label className="schedule__field">
              <span className="schedule__field-label">
                Credential binding (optional)
              </span>
              <input
                value={form.monitorCredentialBinding}
                onChange={set('monitorCredentialBinding')}
                placeholder="github-token-binding"
              />
              <span className="schedule__field-hint">
                Leave blank for GitHub public data.
              </span>
            </label>
            {(
              [
                ['monitorMaxTurns', 'Maximum turns', 20],
                ['monitorMaxTokens', 'Maximum tokens', 1_000_000],
                ['monitorMaxRuntimeMs', 'Maximum runtime (ms)', 7_200_000],
              ] as const
            ).map(([field, label, max]) => (
              <label key={field} className="schedule__field">
                <span className="schedule__field-label">{label}</span>
                <input
                  type="number"
                  min={1}
                  max={max}
                  value={form[field]}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      [field]: Number(event.target.value),
                    }))
                  }
                />
              </label>
            ))}
          </>
        )}
        {!targeted && (
          <label className="schedule__field" htmlFor="schedule-monitor-type">
            <span className="schedule__field-label">Monitor type</span>
            <Select
              id="schedule-monitor-type"
              value={form.monitorType}
              onChange={(event) =>
                setForm((current) => {
                  const monitorType = event.target.value as
                    | 'none'
                    | 'github-pull-request';
                  // A disabled panel is not a secret-value cache. Clearing
                  // all hidden fields makes a later enable an intentional
                  // reconfiguration, never a revival of stale authority.
                  return monitorType === 'none'
                    ? {
                        ...current,
                        monitorType,
                        monitorTarget: '',
                        monitorProjectId: '',
                        monitorAgentId: '',
                        monitorCredentialBinding: '',
                      }
                    : { ...current, monitorType };
                })
              }
            >
              <option value="none">None</option>
              <option value="github-pull-request">GitHub pull request</option>
            </Select>
          </label>
        )}
        {!targeted && form.monitorType === 'github-pull-request' && (
          <label className="schedule__field">
            <span className="schedule__field-label">
              Project for actionable revisions
            </span>
            <input
              value={form.monitorProjectId}
              onChange={set('monitorProjectId')}
              placeholder="project-id"
            />
            <span className="schedule__field-hint">
              A pull request that needs changes opens or continues one Task in
              this Project.
            </span>
          </label>
        )}
        {!targeted && form.monitorType === 'github-pull-request' && (
          <label className="schedule__field">
            <span className="schedule__field-label">
              GitHub pull request monitor
            </span>
            <input
              value={form.monitorTarget}
              onChange={set('monitorTarget')}
              placeholder="https://github.com/owner/repository/pull/123"
            />
            <span className="schedule__field-hint">
              A bounded probe runs first; unchanged or pending pull requests do
              not start an agent turn.
            </span>
          </label>
        )}
        <div className="schedule__form-divider" />
        <div className="schedule__field schedule__field--schedule">
          <span className="schedule__field-label" id="schedule-repeats-label">
            Repeats
          </span>
          {/* One choice for how the job repeats. The zone is stated once, in
              the summary under the editor (#1536 D8/R6), which names the
              zone the job is evaluated in. */}
          <fieldset
            className="segmented schedule-mode-editor__tabs"
            aria-labelledby="schedule-repeats-label"
          >
            {(
              [
                ['weekly', 'On days'],
                ['every', 'Every'],
                ['at', 'Once'],
                ['cron', 'Custom'],
              ] as const
            ).map(([kind, label]) => (
              <button
                key={kind}
                type="button"
                className="segmented__option schedule-mode-editor__tab"
                aria-pressed={repeat === kind}
                onClick={() => selectRepeat(kind)}
              >
                {label}
              </button>
            ))}
          </fieldset>
          {form.scheduleKind === 'cron' && (
            <>
              <ScheduleModeEditor
                key={repeat}
                mode={repeat === 'weekly' ? 'weekly' : 'cron'}
                value={form.cron}
                onChange={(v) => setForm((f) => ({ ...f, cron: v }))}
                timezone={cronTimezone ?? 'UTC'}
              />
              <CronPreview
                schedule={{
                  kind: 'cron',
                  expr: cronInput,
                  ...(cronTimezone ? { timezone: cronTimezone } : {}),
                }}
              />
            </>
          )}
          {form.scheduleKind === 'every' && (
            <label className="schedule-mode-editor__time-row">
              <span>Run every</span>
              <input
                aria-label="Interval value"
                type="number"
                min={1}
                value={form.everyValue}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    everyValue: Number(event.target.value),
                  }))
                }
              />
              <Select
                aria-label="Interval unit"
                value={form.everyUnit}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    everyUnit: event.target.value as ExactIntervalUnit,
                  }))
                }
              >
                <option value="seconds">seconds</option>
                <option value="minutes">minutes</option>
                <option value="hours">hours</option>
                <option value="days">days</option>
              </Select>
            </label>
          )}
          {form.scheduleKind === 'at' && (
            <>
              <label className="schedule-mode-editor__time-row">
                <span>Run once at</span>
                <input
                  aria-label="Run once at"
                  type="datetime-local"
                  value={form.atTime}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      atTime: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="schedule-mode-editor__time-row">
                <input
                  type="checkbox"
                  checked={form.deleteAfterRun}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      deleteAfterRun: event.target.checked,
                    }))
                  }
                />
                <span>Remove it after it runs</span>
              </label>
            </>
          )}
        </div>
        {/* A container, not a wrapping label: the error and hint below are
            the field's description, not part of its name. */}
        <div className="schedule__field">
          <label htmlFor="schedule-name" className="schedule__field-label">
            Name
          </label>
          <input
            id="schedule-name"
            value={form.name}
            onChange={(event) => {
              setNameTouched(true);
              if (nameTaken) create.reset();
              set('name')(event);
            }}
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
                    : undefined
            }
          />
          {nameError && (
            <span id="schedule-name-error" className="schedule__field-error">
              {nameError}
            </span>
          )}
          {renameUnsupported && (
            <span id="schedule-name-locked" className="schedule__field-hint">
              Renaming needs a newer version of this Station.
            </span>
          )}
        </div>
        {!targeted && (
          <label className="schedule__field">
            <span className="schedule__field-label">Retries</span>
            <input
              type="number"
              min={0}
              max={10}
              value={form.retryCount}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  retryCount: Number(e.target.value) || 0,
                }))
              }
            />
          </label>
        )}
        {!targeted && form.retryCount > 0 && (
          <label className="schedule__field">
            <span className="schedule__field-label">Retry delay (s)</span>
            <input
              type="number"
              min={0}
              max={3600}
              value={form.retryDelaySecs}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  retryDelaySecs: Number(e.target.value) || 0,
                }))
              }
            />
          </label>
        )}
        {extraFields.length > 0 && <div className="schedule__form-divider" />}
        {/* A Toggle renders a role="switch" button, which a <label> cannot
            label; that branch is a plain container and names the switch
            directly. The input/textarea branches keep the real
            label-wraps-control association. */}
        {extraFields.map((f) =>
          f.type === 'boolean' ? (
            <div key={f.key} className="schedule__field">
              <span className="schedule__field-label">
                {f.label}{' '}
                {f.hint && (
                  <span className="schedule__field-hint">({f.hint})</span>
                )}
              </span>
              <Toggle
                checked={!!form[f.key]}
                onChange={(v) =>
                  setForm((prev) => ({
                    ...prev,
                    [f.key]: v,
                  }))
                }
                label={f.label}
                size="sm"
              />
            </div>
          ) : (
            <label
              key={f.key}
              htmlFor={`job-field-${f.key}`}
              className="schedule__field"
            >
              <span className="schedule__field-label">
                {f.label}{' '}
                {f.hint && (
                  <span className="schedule__field-hint">({f.hint})</span>
                )}
              </span>
              {f.type === 'textarea' ? (
                <textarea
                  id={`job-field-${f.key}`}
                  value={(form[f.key] as string) || ''}
                  onChange={set(f.key)}
                  rows={3}
                  placeholder={f.placeholder}
                />
              ) : (
                <input
                  id={`job-field-${f.key}`}
                  value={(form[f.key] as string) || ''}
                  onChange={set(f.key)}
                  placeholder={f.placeholder}
                />
              )}
            </label>
          ),
        )}
      </div>
    </Dialog>
  );
}
