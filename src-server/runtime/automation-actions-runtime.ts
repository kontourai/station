import type { SessionStartResult } from '@kontourai/monument';
import {
  AUTOMATION_EXECUTION_LIMITS,
  type AutomationActionIntent,
  type AutomationActionsUnavailable,
  type AutomationConfiguration,
  type AutomationRevocationCause,
  type AutomationRule,
  type AutomationRuleChatRefusal,
  type AutomationRuleList,
  type AutomationRunFacts,
  type AutomationStepEngine,
  admitsOutsideGitHubAuthors,
  isGitHubNewItemEventType,
  isSanitizedTelemetryEventType,
  sourceGrantsRuleAction,
} from '@kontourai/station-contracts/automation';
import { UNKNOWN_CLIENT_ORIGIN } from '@kontourai/station-contracts/client-origin';
import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import {
  type EngineId,
  PROVIDER_SESSION_START_FAILED_CODE,
} from '@kontourai/station-contracts/provider';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type { TaskRecordAutomationMark } from '@kontourai/station-contracts/task-memory';
import { deriveThreadView } from '@kontourai/station-contracts/task-review';
import { SessionStartRefusedError } from '../providers/adapter-shape.js';
import {
  STEP_ENGINE_UNSUPPORTED_CODE,
  SteppedEngineRefusedError,
  type SteppedModelProvider,
} from '../providers/stepped-automation.js';
import {
  automationAmendmentMessage,
  automationIntentMessage,
  automationMandate,
  automationRevocationMessage,
  automationRunIsStepped,
  automationStepChoice,
  automationStepMessage,
  automationSteps,
  automationStepsIntact,
  classifyAutomationPolicy,
} from '../services/automation/automation-intent.js';
import {
  type AutomationLedger,
  type AutomationStepAnswerOutcome,
  amendedDeadline,
} from '../services/automation/automation-ledger.js';
import { boundedText } from '../services/automation/automation-operator.js';
import type { AutomationStore } from '../services/automation/automation-store.js';
import { githubNewItemsPreviewEnabled } from '../services/automation/github-poll.js';
import { ruleChatRefusal } from '../services/automation/owners-chat.js';
import {
  type SteppedEngine,
  sameStepEngine,
} from '../services/automation/stepped-engine.js';
import {
  AgentCatalogRefreshingError,
  UnsupportedModelOptionsError,
} from '../services/execution-target/execution-target-resolver.js';
import type {
  FeaturePreviewRegistry,
  FeaturePreviewSelector,
} from '../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../services/identity/principal-resolver.js';
import { canonicalTerminalOutcome } from '../services/orchestration/canonical-terminal-outcome.js';
import { isConversationSameSessionRequired } from '../services/orchestration/conversation-same-session.js';
import type { EventBus } from '../services/orchestration/event-bus.js';
import type { EventStore } from '../services/orchestration/event-store.js';
import type { OrchestrationService } from '../services/orchestration/orchestration-service.js';
import { UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION } from '../services/orchestration/session-owner-attribution.js';
import type {
  AutomationInboxPlacement,
  ThreadInboxDelivery,
  ThreadInboxPayload,
} from '../services/orchestration/thread-inbox.js';
import type { UntrustedConversationMarks } from '../services/plugins/untrusted-conversation-marks.js';
import {
  localProjectIdFor,
  type ProjectIdentityLookup,
} from '../services/projects/project-local-id.js';
import type { ProjectMembershipService } from '../services/projects/project-membership-service.js';
import { automationAuthor } from '../services/projects/task-change-author.js';
import type { AuthoredTaskDispatcher } from '../services/projects/task-dispatcher.js';
import type { AuthoredTaskGraph } from '../services/projects/task-graph-service.js';
import { MonitorTaskTurnSupervisor } from '../services/scheduling/monitor-task-supervisor.js';
import { AUTOMATION_PERSON_WAIT_CEILING_MS } from '../services/scheduling/person-wait.js';
import { errorMessage } from '../utils/error-message.js';
import type { Logger } from '../utils/logger.js';
import {
  currentUnattendedRunId,
  runWithUnattendedPrincipal,
} from './agents/unattended-principal-context.js';

interface AutomationActionsOptions {
  hosted: boolean;
  featurePreviews: FeaturePreviewRegistry;
  /** Optional pre-bound `github-automation-actions` preview selector. */
  actionsPreview?: FeaturePreviewSelector | undefined;
  newItemsPreview?: FeaturePreviewSelector | undefined;
  untrustedMarks?: () => Pick<UntrustedConversationMarks, 'mark'> | undefined;
  store: Pick<AutomationStore, 'read'>;
  /**
   * The current Projects. An intent's Project must be the exact id of one
   * of them (a same-named replacement never inherits a grant; the store has
   * already resolved a rule's slug to its id). Throws when they cannot be
   * listed, which stops the tick without refusing anything.
   */
  projects: ProjectIdentityLookup;
  projectMembership?:
    | Pick<ProjectMembershipService, 'assignedReviewTeam'>
    | undefined;
  /**
   * The dispatch's own Agent start resolution for these settings: throws
   * `UnsupportedModelOptionsError` when the Agent cannot take them and
   * `AgentCatalogRefreshingError` while Agents are being reloaded.
   */
  checkAgentStart(input: {
    agentId: string;
    projectSlug: string;
    modelOptions: { approvalMode: 'ask' | 'auto' };
  }): Promise<unknown>;
  /**
   * #5869: whether the engine a rule's Agent runs on here may run the rule
   * in steps, from the adapters' own declarations. Asked before a stepped
   * run starts; the rule routes and the proposal routes ask the same.
   */
  steppedEngine: SteppedEngine;
  ledger: () => AutomationLedger;
  existingLedger: () => AutomationLedger | undefined;
  taskGraph: Pick<AuthoredTaskGraph, 'by' | 'readTaskView'>;
  taskDispatcher: AuthoredTaskDispatcher;
  orchestration: Pick<
    OrchestrationService,
    | 'registerTurnAdmission'
    | 'interruptTurn'
    | 'recordSessionBlocked'
    | 'recordAskWhereUndecided'
    | 'recordPersonTakeover'
    | 'hasActiveTurn'
    | 'currentConversationSessionId'
    | 'sessionRecordedOwnerId'
    | 'sessionSteppedAutomationGround'
    | 'sessionEngineProvider'
    | 'configureSteppedModelProviders'
    | 'conversationArchiveBlocked'
  >;
  eventStore: Pick<
    EventStore,
    | 'listEvents'
    | 'conversationForSession'
    | 'conversationSessions'
    | 'readProjectTaskRoomExecutionBinding'
    | 'taskMemoryStore'
    | 'readTurnDigestFacts'
    | 'taskReviewStore'
    | 'recordAutomationRuleSessionStart'
    | 'clearAutomationRuleSessionStart'
    | 'promoteAutomationRuleSession'
  >;
  eventBus: EventBus;
  inbox: () => Pick<ThreadInboxDelivery, 'submit' | 'entry'> | undefined;
  logger: Logger;
}

type AutomationQuestionFilter = (
  task: TaskRecord,
  mark: TaskRecordAutomationMark,
) => boolean;

export interface AutomationActions extends AutomationInboxPlacement {
  tick(): Promise<void>;
  inboxQuestions(input: {
    operator: boolean;
    reviewerId?: string;
  }): AutomationQuestionFilter;
  teamRuns(rules: readonly AutomationRule[]): AutomationRuleList['teamRuns'];
  teamRun(
    rule: Pick<AutomationRule, 'action' | 'rateLimit'>,
  ): AutomationRunFacts | undefined;
  /**
   * #5869: records a person's choice at a stepped run's open question and
   * applies it: the Task question is answered with the choice's label, then
   * the run continues with its next step or ends. `waitId` names the
   * question being answered; an answer for any other is `stale-wait`. The
   * caller proves operator and signed-in reviewer identities separately.
   */
  answerStep(input: {
    intentId: string;
    waitId: string;
    choiceId: string;
    principalId?: string;
    reviewerId?: string;
  }): Promise<AutomationStepAnswerOutcome>;
  /**
   * Why no automation action can start right now, while that lasts (the
   * last tick failed); undefined once a tick completes.
   */
  unavailable(): AutomationActionsUnavailable | undefined;
  close(): void;
}

/**
 * What the action's current authority allows (#4511). `revoked` names a
 * policy change; `stopped` is any other reason the action may no longer act
 * (a closed Task, a stale event, a superseded episode), which is not the
 * operator's policy and so posts no revocation notice.
 */
type ActionAuthority =
  | Readonly<{ kind: 'current'; rule: AutomationRule }>
  | Readonly<{ kind: 'revoked'; cause: AutomationRevocationCause }>
  | Readonly<{ kind: 'stopped'; reason: 'stale_event' | 'policy_changed' }>;

/**
 * What failed, for the log and Settings: the error's own message (the
 * Project store names the record it could not read), bounded and
 * sanitised by `boundedText`.
 */
function boundedDetail(error: unknown): string | undefined {
  if (!(error instanceof Error) || !error.message) return undefined;
  return boundedText(error.message);
}

/**
 * The inbox key of an action's first turn, of each later step's turn and of
 * its amendment notices. A step's key names its step, so a step is sent
 * once however often it is submitted, and never under another step's key.
 */
function startTurnKey(intentId: string): string {
  return `automation:${intentId}`;
}
function stepTurnKey(intentId: string, stepIndex: number): string {
  return stepIndex === 0
    ? startTurnKey(intentId)
    : `automation:${intentId}:step:${stepIndex + 1}`;
}
function amendmentTurnKey(intentId: string, index: number): string {
  return `automation:${intentId}:amendment:${index}`;
}

export const GITHUB_AUTOMATION_ACTIONS_PREVIEW_REFUSAL = {
  success: false,
  error:
    'Enable GitHub automation Tasks in Settings → Advanced → Feature previews.',
  code: 'feature_preview_disabled',
  previewId: 'github-automation-actions',
  settingsPath: '/settings?view=feature-previews&highlight=feature-previews',
} as const;

export function githubAutomationActionsPreviewEnabled(
  preview: FeaturePreviewSelector | undefined,
): boolean {
  return (
    preview?.select({ enabled: () => true, disabled: () => false }) === true
  );
}

/**
 * The one definition of the `github-automation-actions` preview, bound once at
 * runtime composition and shared across automation actions, reactive watches,
 * and `post-to-thread` proposals.
 */
export function bindGitHubAutomationActionsPreview(
  featurePreviews: FeaturePreviewRegistry,
  hosted: boolean,
): FeaturePreviewSelector | undefined {
  if (hosted) return undefined;
  return featurePreviews.bind({
    id: 'github-automation-actions',
    label: 'GitHub automation Tasks',
    description:
      'Start bounded agent Tasks for configured GitHub rules. Can spend provider credits. Publication remains unavailable without credential-isolated execution.',
  });
}

/** Automation actions have a separate operator opt-in from observe-only intake. */
export function createAutomationActionsRuntime(
  options: AutomationActionsOptions,
): AutomationActions {
  const preview = options.hosted
    ? undefined
    : (options.actionsPreview ??
      bindGitHubAutomationActionsPreview(
        options.featurePreviews,
        options.hosted,
      ));
  const stepsPreview = options.hosted
    ? undefined
    : bindAutomationStepsPreview(options.featurePreviews);
  return new AutomationActionsRuntime(options, preview, stepsPreview);
}

/**
 * #5869: the one definition of the `automation-steps` preview. The action
 * runtime, the rule routes and the proposal routes each select it at their
 * own branch.
 */
export function bindAutomationStepsPreview(
  featurePreviews: FeaturePreviewRegistry,
): FeaturePreviewSelector {
  return featurePreviews.bind({
    id: 'automation-steps',
    label: 'Automation steps',
    description:
      'Let a GitHub automation rule run in steps and wait for your answer between them. Its Agent answers in text and cannot use tools. Each step can spend provider credits.',
  });
}

/** Why a stepped run ended at a wait or before its next step (#5869). */
const STEP_WAIT_CEILING_REASON = 'step_wait_ceiling';
const STEP_WAIT_CEILING_MESSAGE = `Stopped: no one answered this automation’s question within ${AUTOMATION_EXECUTION_LIMITS.stepWaitCeilingMs / 86_400_000} days.`;
const STEP_STOP_REASON = 'step_stop_chosen';
const STEP_STOP_MESSAGE = 'A person chose to stop here.';
const STEP_TAKEOVER_REASON = 'person_takeover';
const STEP_TAKEOVER_MESSAGE =
  'A person took over this chat, so the automation stopped.';
const STEP_WAIT_HELD_MESSAGE = `Stopped: this automation’s next step could not start within ${AUTOMATION_EXECUTION_LIMITS.stepWaitCeilingMs / 86_400_000} days of its question.`;
const STEP_SESSION_ENDED_REASON = 'step_session_ended';
const STEP_SESSION_ENDED_MESSAGE =
  'Stopped: this automation’s Session ended or was replaced, so its next step was not sent.';
const STEP_ENGINE_REASON = STEP_ENGINE_UNSUPPORTED_CODE;
const STEP_ENGINE_MESSAGE =
  'Stopped: the engine this automation runs on may not run a rule in steps, so its next turn was not sent.';
const STEP_MANDATE_REASON = 'step_mandate_damaged';
const STEP_MANDATE_MESSAGE =
  'Stopped: the steps stored with this run are not the steps its rule states.';
const STEP_APPROVAL_STATED_REASON = 'step_approval_mode_stated';
const STEP_BUDGET_REASON = 'step_budget_exhausted';
const STEP_BUDGET_MESSAGE =
  'Stopped: this automation’s budget was used up before its next step.';
const STEP_AUTHORITY_MESSAGE = 'Stopped: this automation may no longer act.';
const STEP_ENDED_MESSAGE = 'This automation run ended.';
/** What a question left open by a settled run is retired with. */
const STEP_END_MESSAGES: Readonly<Record<string, string | undefined>> = {
  [STEP_WAIT_CEILING_REASON]: STEP_WAIT_CEILING_MESSAGE,
  [STEP_STOP_REASON]: STEP_STOP_MESSAGE,
  [STEP_TAKEOVER_REASON]: STEP_TAKEOVER_MESSAGE,
  [STEP_SESSION_ENDED_REASON]: STEP_SESSION_ENDED_MESSAGE,
  [STEP_ENGINE_REASON]: STEP_ENGINE_MESSAGE,
  [STEP_MANDATE_REASON]: STEP_MANDATE_MESSAGE,
  [STEP_BUDGET_REASON]: STEP_BUDGET_MESSAGE,
  policy_changed: STEP_AUTHORITY_MESSAGE,
  stale_event: STEP_AUTHORITY_MESSAGE,
};
/**
 * How long a run with an unknown outcome must have been untouched before a
 * quiet Session lets it give up its slot: longer than an engine takes to
 * report a turn it did accept.
 */
const INDETERMINATE_QUIET_MS = 60_000;

/** The intent reason when the chat a rule names may not be written into. */
const CHAT_REFUSAL_REASONS: Readonly<
  Record<AutomationRuleChatRefusal, string>
> = {
  'chat-missing': 'target_thread_unavailable',
  'chat-not-owners': 'target_thread_not_owners',
  // Known: this run is over then, only the rule stays; what set it off does
  // not come again.
  'chat-unknown': 'target_thread_unknown',
};

/** The intent reason when the end of a chat run's turn was never found. */
const TURN_LOST_REASON = 'turn_end_not_found';

/** The intent reason when no one answered within the waiting ceiling. */
const PERSON_WAIT_REASON = 'person_wait_ceiling';
const PERSON_WAIT_MESSAGE = `Stopped: no one answered this automation’s request within ${AUTOMATION_PERSON_WAIT_CEILING_MS / 3_600_000} hours.`;

type NativeAutomationIntent = AutomationActionIntent & {
  action: Extract<
    AutomationActionIntent['action'],
    { kind: 'dispatch-task' | 'post-to-thread' }
  >;
};
/**
 * A rule that writes in a chat of somebody's, before the chat gave it a turn.
 * Until then nothing in that chat is the rule's: it has no time limit, nothing
 * is counted or stopped for it, and the chat goes on as it was.
 */
function waitsForItsTurn(intent: AutomationActionIntent): boolean {
  return (
    intent.action.kind === 'post-to-thread' &&
    intent.firstTurnId === undefined &&
    intent.turnId === undefined
  );
}

function nativeIntent(
  intent: AutomationActionIntent | undefined,
): intent is NativeAutomationIntent {
  return (
    intent?.action.kind === 'dispatch-task' ||
    intent?.action.kind === 'post-to-thread'
  );
}

class AutomationActionsRuntime implements AutomationActions {
  private readonly supervisor: MonitorTaskTurnSupervisor;
  private readonly active = new Map<string, AbortController>();
  private readonly sessionIntents = new Map<string, string>();
  /** Runs waiting for a person: held so ticks reach them, never armed. */
  private readonly waiting = new Set<string>();
  /** Open questions a sweep could not close, so each is logged once. */
  private readonly questionsNotClosed = new Set<string>();
  /**
   * A question may still be open for a run that is over: nothing has looked
   * since this process started, or closing one failed. While set, a tick
   * looks even when nothing else gives it work.
   */
  private questionsOwed = true;
  private busy = false;
  private closed = false;
  private journalObserved = false;
  private projectsUnreadable = false;
  private stalled: AutomationActionsUnavailable | undefined;
  private recoveryUnavailable = false;

  constructor(
    private readonly options: AutomationActionsOptions,
    private readonly preview: FeaturePreviewSelector | undefined,
    private readonly stepsPreview: FeaturePreviewSelector | undefined,
  ) {
    this.supervisor = new MonitorTaskTurnSupervisor({
      eventBus: options.eventBus,
      registerTurnAdmission: (admission) =>
        options.orchestration.registerTurnAdmission((input) => {
          let id = this.sessionIntentId(input.threadId);
          let stepped = false;
          // In somebody's own chat, only what the rule sends is the rule's.
          if (id && this.postEnded(id)) id = undefined;
          // #4511: a person's own turn (the server classifies it from the
          // authenticated client origin, never from the request body) is
          // admitted under that person's authority, even after a revocation.
          // It never runs under the rule's budget or approval posture: the
          // Session is handed over to the person.
          if (input.dispatchOrigin === 'interactive') {
            this.takeOver(input.threadId, id);
            return { allowed: true };
          }
          if (!id && (!this.journalObserved || this.recoveryUnavailable)) {
            const binding =
              options.eventStore.readProjectTaskRoomExecutionBinding(
                input.threadId,
              );
            const task = binding
              ? options.taskGraph.readTaskView(binding.taskId)
              : undefined;
            if (binding && (!task || task.createdBy === 'automation-rule'))
              return {
                allowed: false,
                reason: 'Automation recovery authority is unavailable.',
              };
          }
          if (id) {
            try {
              const intent = options.ledger().readIntent(id);
              if (intent?.personTakeoverAt)
                return {
                  allowed: false,
                  reason:
                    'A person took over this automation Session; automation turns are no longer admitted.',
                };
              if (intent?.state === 'waiting')
                return {
                  allowed: false,
                  reason:
                    'This automation is waiting for a person’s answer; no automation turn is admitted until one is recorded.',
                };
              if (
                !intent ||
                (intent.state !== 'queued' && intent.state !== 'running') ||
                !this.currentRule(intent)
              )
                return {
                  allowed: false,
                  reason: intent?.revocation
                    ? `${intent.revocation.message} Automation turns are no longer admitted.`
                    : 'Automation authority changed before turn dispatch.',
                };
              // #5869: asked when the turn is accepted and again as it is
              // handed to the provider. A stepped run's turn goes only to
              // the run's own Session while it is the conversation's
              // current one, on an engine that may run a rule in steps.
              const refusal = this.stepTurnRefusal(intent);
              if (refusal) return { allowed: false, reason: refusal };
              stepped = automationRunIsStepped(intent);
            } catch {
              return {
                allowed: false,
                reason: 'Automation authority is unavailable.',
              };
            }
          }
          const admitted = admission(input);
          // #5869: the service then sends this turn under the ground the
          // receiving adapter declares, and to no adapter that declares none.
          return admitted.allowed && stepped
            ? { ...admitted, steppedAutomation: true as const }
            : admitted;
        }),
      interruptTurn: (sessionId, cause) =>
        cause === 'person-wait-ceiling'
          ? this.stopForPersonWait(sessionId)
          : options.orchestration.interruptTurn(sessionId),
      listEvents: (sessionId) =>
        options.eventStore.listEvents(sessionId).map((event) => event.payload),
      // Time spent waiting for a person's answer is not working time; the
      // waits together are bounded by the ceiling instead.
      personWait: { ceilingMs: AUTOMATION_PERSON_WAIT_CEILING_MS },
    });
    // #5869: the adapters that answer from a saved model provider learn
    // from this runtime, and from nothing else, which provider a Session's
    // stepped run is bound to.
    options.orchestration.configureSteppedModelProviders(
      (sessionId) => this.steppedModelProvider(sessionId),
      (sessionId) => this.steppedRun(sessionId)?.stepEngine?.modelProviderId,
    );
    if (!options.hosted) {
      try {
        const existing = options.existingLedger();
        if (existing) {
          this.journalObserved = true;
          for (const intent of existing.listActionIntents({
            actionKinds: ['dispatch-task', 'post-to-thread'],
          })) {
            if (intent.state === 'waiting') {
              // Nothing is armed or sent for a run that waits for a person.
              this.holdWaiting(intent);
              continue;
            }
            if (
              !intent.sessionId ||
              !['queued', 'running', 'indeterminate'].includes(intent.state)
            )
              continue;
            this.arm(intent);
            void this.reconcile(intent, false).catch(() => {
              this.recoveryUnavailable = true;
            });
          }
        }
      } catch {
        this.recoveryUnavailable = true;
        options.logger.warn('Automation journal recovery is unavailable');
      }
    }
  }

  /**
   * Whether the chat a rule wrote in is about to go on with something else:
   * the rule's own turns are over then, and its limits with them. What it
   * ended as is still settled from that turn.
   */
  private postEnded(intentId: string): boolean {
    if (currentUnattendedRunId() === intentId) return false;
    const intent = this.options.existingLedger()?.readIntent(intentId);
    if (
      intent?.action.kind !== 'post-to-thread' ||
      !intent.sessionId ||
      this.options.orchestration.hasActiveTurn(intent.sessionId)
    )
      return false;
    this.supervisor.abandon(intent.sessionId);
    this.sessionIntents.delete(intent.sessionId);
    return true;
  }

  private sessionIntentId(sessionId: string): string | undefined {
    const known = this.sessionIntents.get(sessionId);
    if (known) return known;
    // Settled intents leave the active map, but their Sessions retain their
    // authority boundary across settlement and runtime restart.
    const binding =
      this.options.eventStore.readProjectTaskRoomExecutionBinding(sessionId);
    if (!binding) return undefined;
    const task = this.options.taskGraph.readTaskView(binding.taskId);
    if (task?.createdBy !== 'automation-rule') return undefined;
    const intent = this.options
      .existingLedger()
      ?.intentForTask(binding.taskId, sessionId);
    if (
      !intent ||
      intent.sessionId !== sessionId ||
      intent.taskCreatedAt !== task.createdAt
    )
      throw new Error('Automation recovery authority is unavailable.');
    return intent.intentId;
  }

  private enabled(): boolean {
    return (
      !this.closed &&
      this.preview?.select({ enabled: () => true, disabled: () => false }) ===
        true
    );
  }

  private newItemStartEnabled(intent: AutomationActionIntent): boolean {
    return (
      !isGitHubNewItemEventType(intent.event.type) ||
      githubNewItemsPreviewEnabled(this.options.newItemsPreview)
    );
  }

  /** #5869: whether stepped actions may start, wait and continue. */
  private stepsEnabled(): boolean {
    return (
      this.stepsPreview?.select({
        enabled: () => true,
        disabled: () => false,
      }) === true
    );
  }

  /**
   * The action's current authority (#4511). Only authority-bearing fields
   * count (see `automationPolicyFingerprint`), so renaming a rule or changing
   * its rate limit leaves a running action `current`. An amendment (the
   * action's instructions or budget only) is adopted here, durably, before
   * `current` is returned, so every caller acts under the newest version;
   * a running Session is told at its next turn boundary.
   */
  /**
   * The current Projects. A failure is an availability problem, not a
   * missing Project: it is logged once until a read succeeds, and rethrown
   * so the caller stops (fails closed) without refusing anything.
   */
  private listProjects(): ReadonlyArray<{
    readonly id: string;
    readonly slug: string;
  }> {
    try {
      const listed = this.options.projects.listProjects();
      this.projectsUnreadable = false;
      return listed;
    } catch (error) {
      if (!this.projectsUnreadable)
        this.options.logger.warn(
          'Automation could not read the Project list; no automation action starts until it can',
          { error: error instanceof Error ? error.message : 'unknown' },
        );
      this.projectsUnreadable = true;
      throw error;
    }
  }

  /** The current Project whose exact id the intent names. */
  private intentProject(
    intent: NativeAutomationIntent,
  ): Readonly<{ id: string; slug: string }> | undefined {
    return this.listProjects().find(
      (project) => project.id === intent.action.projectId,
    );
  }

  private canReopen(intent: AutomationActionIntent): boolean {
    return (
      intent.state === 'pending' &&
      !intent.turnId &&
      this.options.store
        .read()
        .rules.some(
          (rule) =>
            rule.id === intent.ruleId &&
            rule.episode?.recurringTaskId === intent.taskId,
        )
    );
  }

  private reviewTeam(
    action: Extract<
      NativeAutomationIntent['action'],
      { kind: 'dispatch-task' }
    >,
    project: { id: string; slug: string },
  ) {
    if (!action.responsibility) return undefined;
    try {
      return this.options.projectMembership?.assignedReviewTeam(
        project,
        action.responsibility,
      );
    } catch {
      // A missing or unreadable roster must also stop an already running turn.
      return undefined;
    }
  }

  teamRuns(rules: readonly AutomationRule[]): AutomationRuleList['teamRuns'] {
    if (!this.stepsEnabled()) return undefined;
    const assigned = rules.filter(
      ({ action }) => action.kind === 'dispatch-task' && action.responsibility,
    );
    if (!assigned.length) return undefined;
    const projects = new Map(
      this.listProjects().map((project) => [project.id, project]),
    );
    const teams = assigned.flatMap((rule) => {
      const project = projects.get(rule.action.projectId);
      const team = project && this.teamRun(rule, project);
      return team ? [[rule.id, team] as const] : [];
    });
    return teams.length ? Object.fromEntries(teams) : undefined;
  }

  teamRun(
    rule: Pick<AutomationRule, 'action' | 'rateLimit'>,
    project?: { id: string; slug: string },
  ): AutomationRunFacts | undefined {
    const { action, rateLimit } = rule;
    if (
      action.kind !== 'dispatch-task' ||
      !action.responsibility ||
      !this.stepsEnabled()
    )
      return undefined;
    const target =
      project ?? this.listProjects().find(({ id }) => id === action.projectId);
    const team = target && this.reviewTeam(action, target);
    if (!team) return undefined;
    return {
      ownerName: boundedText(team.owner.display),
      reviewerName: boundedText(team.reviewer.display),
      maxStartsPerHour: rateLimit.maxStartsPerHour,
      maxActivePerRule: AUTOMATION_EXECUTION_LIMITS.maxActivePerRule,
      maxConcurrentActions: AUTOMATION_EXECUTION_LIMITS.maxConcurrentActions,
    };
  }

  /** Only read the ledger if the Task list actually contains a marked question.
   * The mutation's authority() can apply amendments and must never run here. */
  inboxQuestions(input: {
    operator: boolean;
    reviewerId?: string;
  }): AutomationQuestionFilter {
    let waiting: Map<string, AutomationActionIntent> | undefined;
    let projects: ReturnType<typeof this.listProjects> | undefined;
    let config: AutomationConfiguration | undefined;
    return (task, mark) => {
      if (!waiting) {
        if (!this.enabled() || !this.stepsEnabled()) return false;
        const ledger = this.options.existingLedger();
        if (!ledger) throw new Error('Automation wait ledger unavailable');
        waiting = new Map(
          ledger.waitingIntents().map((intent) => [intent.intentId, intent]),
        );
      }
      const intent = waiting.get(mark.runId);
      if (
        !nativeIntent(intent) ||
        intent.taskId !== task.id ||
        intent.taskCreatedAt !== task.createdAt ||
        task.status === 'canceled' ||
        task.status === 'done' ||
        intent.wait?.id !== mark.waitId ||
        intent.wait.answer ||
        intent.revocation ||
        intent.personTakeoverAt ||
        !automationStepsIntact(intent) ||
        Date.now() - Date.parse(intent.wait.openedAt) >=
          AUTOMATION_EXECUTION_LIMITS.stepWaitCeilingMs
      )
        return false;
      const team =
        intent.action.kind === 'dispatch-task'
          ? intent.action.responsibility
          : undefined;
      if (
        team ? team.reviewer.principalId !== input.reviewerId : !input.operator
      )
        return false;
      projects ??= this.listProjects();
      const listed = projects;
      const project = listed.find(({ id }) => id === intent.action.projectId);
      if (
        !project ||
        localProjectIdFor({ listProjects: () => listed }, task.projectId) !==
          project.id ||
        (intent.action.kind === 'dispatch-task' &&
          team &&
          !this.reviewTeam(intent.action, project))
      )
        return false;
      config ??= this.options.store.read();
      const source = config.sources.find(({ id }) => id === intent.sourceId);
      const rule = config.rules.find(({ id }) => id === intent.ruleId);
      const policy = classifyAutomationPolicy(intent, source, rule);
      if (policy.kind === 'revoked') return false;
      return !this.waitingBudgetSpent(
        policy.kind === 'amended'
          ? {
              ...intent,
              action: policy.action,
              deadlineAt: amendedDeadline(intent, policy.action),
            }
          : intent,
      );
    };
  }

  private authority(intent: AutomationActionIntent): ActionAuthority {
    if (!nativeIntent(intent))
      return { kind: 'stopped', reason: 'policy_changed' };
    if (intent.revocation)
      return { kind: 'revoked', cause: intent.revocation.cause };
    if (!this.enabled()) return { kind: 'revoked', cause: 'preview-disabled' };
    // #5869: a stepped run in flight stops when its preview is turned off.
    // One not yet started is held instead (see `tick`), as the actions
    // preview holds a pending intent.
    const stepped = automationRunIsStepped(intent);
    if (stepped && intent.state !== 'pending' && !this.stepsEnabled())
      return { kind: 'revoked', cause: 'steps-preview-disabled' };
    const listed = this.listProjects();
    const project = listed.find(({ id }) => id === intent.action.projectId);
    if (!project)
      // An intent recorded before slugs were resolved names a Project that
      // exists by slug: its rule now binds the id, so that is a rule change,
      // not a missing Project.
      return {
        kind: 'revoked',
        cause:
          localProjectIdFor(
            { listProjects: () => listed },
            intent.action.projectId,
          ) === undefined
            ? 'project-unavailable'
            : 'rule-changed',
      };
    if (
      intent.action.kind === 'dispatch-task' &&
      intent.action.responsibility &&
      !this.reviewTeam(intent.action, project)
    )
      return { kind: 'revoked', cause: 'team-access-changed' };
    const occurredAt = Date.parse(intent.event.occurredAt);
    const now = Date.now();
    // #5869: the event's age bounds when work may START. A stepped run whose
    // first turn ran is bounded by its wall budget and the wait ceiling
    // instead, so it is not stopped as stale while it waits for a person.
    const started = stepped && intent.firstTurnId !== undefined;
    if (
      !Number.isFinite(occurredAt) ||
      occurredAt > now ||
      (!started && occurredAt < now - AUTOMATION_EXECUTION_LIMITS.maxEventAgeMs)
    )
      return { kind: 'stopped', reason: 'stale_event' };
    if (intent.taskId) {
      const task = this.options.taskGraph.readTaskView(intent.taskId);
      if (
        !task ||
        task.createdAt !== intent.taskCreatedAt ||
        // The Task names its Project by slug; compare Project identities.
        localProjectIdFor({ listProjects: () => listed }, task.projectId) !==
          project.id ||
        (task.status === 'done' && !this.canReopen(intent)) ||
        task.status === 'canceled'
      )
        return { kind: 'stopped', reason: 'policy_changed' };
    }
    let config: AutomationConfiguration;
    try {
      config = this.options.store.read();
    } catch (error) {
      // Removing the last matching grant can invalidate the whole policy file.
      if (
        intent.action.kind === 'dispatch-task' &&
        intent.action.responsibility
      )
        return { kind: 'revoked', cause: 'team-policy-unavailable' };
      throw error;
    }
    const source = config.sources.find(
      (source) => source.id === intent.sourceId,
    );
    const rule = config.rules.find((rule) => rule.id === intent.ruleId);
    // Only a `live` rule may act; one switched to `observe` or `off` (or
    // deleted, or moved to another action kind) revokes what it left.
    const classified = classifyAutomationPolicy(intent, source, rule);
    if (classified.kind === 'revoked') return classified;
    if (
      this.options.ledger().episode(intent.episodeKey)?.episodeId !==
      intent.episodeId
    )
      return { kind: 'stopped', reason: 'policy_changed' };
    if (classified.kind === 'amended') {
      const amended = this.options.ledger().amendIntent(
        intent.intentId,
        {
          action: classified.action,
          policyFingerprint: classified.policyFingerprint,
          changed: classified.changed,
        },
        Date.now(),
      );
      this.adoptAmendment(amended);
    }
    return { kind: 'current', rule: classified.rule };
  }

  private currentRule(
    intent: AutomationActionIntent,
  ): AutomationRule | undefined {
    const authority = this.authority(intent);
    return authority.kind === 'current' ? authority.rule : undefined;
  }

  /**
   * #4511: an adopted amendment applies to the running action now. The
   * budget supervisor takes the new limits, and a Session that has started
   * is sent the new text as its next turn (an internal, automation-origin
   * entry the placement check below recognizes), so it continues under the
   * new version rather than being stopped.
   */
  private adoptAmendment(intent: AutomationActionIntent): void {
    if (!nativeIntent(intent) || intent.personTakeoverAt) return;
    if (intent.sessionId && intent.deadlineAt !== undefined)
      this.supervisor.update(intent.sessionId, {
        deadlineAt: intent.deadlineAt,
        limits: intent.action.budget,
      });
    if (
      intent.conversationId &&
      (intent.state === 'queued' || intent.state === 'running')
    )
      this.submitAmendment(intent);
  }

  private submitAmendment(intent: AutomationActionIntent): void {
    const index = intent.amendments?.length ?? 0;
    if (!intent.conversationId || !intent.mandate || index === 0) return;
    if (this.chatRefusal(intent)) return;
    this.options.inbox()?.submit({
      conversationId: intent.conversationId,
      clientTurnId: amendmentTurnKey(intent.intentId, index),
      payload: {
        message: this.amendmentNotice(intent),
        serverAutomationIntentId: intent.intentId,
        ...this.sessionPin(intent),
        actor: {
          userId: LOCAL_OPERATOR_PRINCIPAL_ID,
          ownerAttribution: UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
        },
        clientOrigin: { ...UNKNOWN_CLIENT_ORIGIN, actor: { kind: 'internal' } },
      },
    });
  }

  /**
   * #5869: a stepped run's entries name the run's own Session. The inbox
   * and the continuation both compare it with the conversation's current
   * Session, so an entry is never sent to any other. So does what a rule adds
   * to its run in a chat. A rule that still waits there has no run yet, and
   * goes where the chat goes.
   */
  private sessionPin(intent: AutomationActionIntent): {
    expectedInboxSessionId?: string;
  } {
    return (automationRunIsStepped(intent) ||
      (intent.action.kind === 'post-to-thread' && !waitsForItsTurn(intent))) &&
      intent.sessionId
      ? { expectedInboxSessionId: intent.sessionId }
      : {};
  }

  private amendmentNotice(intent: AutomationActionIntent): string {
    const latest = intent.amendments?.at(-1);
    return automationAmendmentMessage(
      intent.mandate?.ruleName ?? intent.ruleId,
      intent.action,
      latest?.changed ?? [],
    );
  }

  /**
   * #4511: a person sent a turn into this Session. It becomes theirs: the
   * action's budget no longer supervises it, the rule's approval posture is
   * not inherited (Ask is recorded unless someone already chose a mode), and
   * no automation turn is admitted into it again. Recorded durably so a
   * restart keeps the hand-over.
   */
  private takeOver(sessionId: string, intentId: string | undefined): void {
    // Human-promoted hold lift: an authenticated human replying in this
    // Session lifts the chat hold for sanitized-telemetry triggers even after
    // the automation intent completed and was released. Untrusted external-
    // author triggers remain strictly held by `automation-chat-hold.ts`.
    try {
      this.options.eventStore.promoteAutomationRuleSession?.(sessionId);
    } catch {
      // Fail closed: an unreadable promotion write leaves any hold intact.
    }
    if (!intentId) return;
    try {
      const ledger = this.options.existingLedger();
      const intent = ledger?.readIntent(intentId);
      if (!ledger || !nativeIntent(intent))
        throw new Error('Automation hand-over authority is unavailable.');
      if (!intent.personTakeoverAt)
        ledger.updateIntent(
          intent.intentId,
          { personTakeoverAt: new Date().toISOString() },
          Date.now(),
        );
      // #5869: a person taking over the chat while the run waits ends the
      // run: its question is retired and no later step is ever sent.
      if (intent.state === 'waiting') {
        if (!this.retireStepQuestion(intent, STEP_TAKEOVER_MESSAGE))
          this.questionsOwed = true;
        if (
          ledger.endStepWait(
            intent.intentId,
            { state: 'stopped', reason: STEP_TAKEOVER_REASON },
            Date.now(),
          )
        ) {
          this.releaseKnown(intent.intentId);
          void this.awaitReview(ledger.readIntent(intent.intentId) ?? intent);
        }
      }
      this.supervisor.abandon(sessionId);
      // The person's own typed turn may then write this Task (and nothing
      // else) through Station Control.
      if (intent.taskId)
        this.options.orchestration.recordPersonTakeover(
          sessionId,
          intent.taskId,
        );
      if (
        intent.action.approvalMode === 'auto' ||
        intent.action.approvalMode === 'connection-default'
      )
        this.options.orchestration.recordAskWhereUndecided(sessionId);
    } catch (error) {
      this.options.logger.warn('Automation hand-over was not recorded', {
        error: error instanceof Error ? error.message : 'unknown',
      });
      throw new Error('Automation hand-over could not be completed.');
    }
  }

  /**
   * #4511: a revocation stops automatic work and says why, once: the
   * Session is marked blocked with the reason (so it shows in Needs you),
   * the Task moves to `blocked`, and the reason is kept on the intent for
   * the Task's "Started by automation" block.
   */
  private async recordRevocation(
    intent: AutomationActionIntent,
    cause: AutomationRevocationCause,
  ): Promise<void> {
    if (intent.revocation || intent.personTakeoverAt) return;
    const message = automationRevocationMessage(
      cause,
      intent.mandate?.ruleName ?? intent.ruleId,
    );
    this.options.ledger().updateIntent(
      intent.intentId,
      {
        revocation: { at: new Date().toISOString(), cause, message },
        reason: 'policy_changed',
      },
      Date.now(),
    );
    // A chat the rule only wrote in is somebody's own, and goes on.
    if (intent.sessionId && intent.action.kind !== 'post-to-thread')
      try {
        this.options.orchestration.recordSessionBlocked({
          threadId: intent.sessionId,
          message,
        });
      } catch {
        /* The Task and intent still carry the reason. */
      }
    if (intent.taskId)
      try {
        const task = this.options.taskGraph.readTaskView(intent.taskId);
        if (
          task &&
          task.createdAt === intent.taskCreatedAt &&
          task.status !== 'blocked' &&
          task.status !== 'done' &&
          task.status !== 'canceled'
        )
          await this.changes(intent).updateTaskStatus(intent.taskId, 'blocked');
      } catch (error) {
        this.options.logger.warn('Automation Task could not be blocked', {
          intentId: intent.intentId,
          error: error instanceof Error ? error.message : 'unknown',
        });
      }
  }

  /**
   * The action is over once its first turn ends: nothing else moves its Task,
   * and the automation Session cannot (it acts for no person). A Task still
   * `in_progress` moves to `review` so a person sees the result, as an
   * isolated repair's does. Any other status (blocked by a revocation, or set
   * by a person or the Agent) is left alone. A person's takeover does not
   * matter: the minute tick can notice the end of the dispatched turn after
   * the person continued the Session, and the Task must read `review` either
   * way. A person who continues afterwards works in a Task already awaiting
   * review. The status is read and then updated in a separate call because
   * the Task service has no expected-status transition.
   */
  private async awaitReview(intent: AutomationActionIntent): Promise<void> {
    if (!intent.taskId) return;
    try {
      const task = this.options.taskGraph.readTaskView(intent.taskId);
      if (
        task &&
        task.createdAt === intent.taskCreatedAt &&
        task.sessionId === intent.sessionId &&
        task.status === 'in_progress'
      )
        await this.changes(intent).updateTaskStatus(intent.taskId, 'review');
    } catch (error) {
      this.options.logger.warn('Automation Task could not be moved to review', {
        intentId: intent.intentId,
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
  }

  placementRefusal(input: {
    conversationId: string;
    clientTurnId: string;
    payload: ThreadInboxPayload;
  }) {
    if (!input.payload.serverAutomationIntentId) return undefined;
    try {
      const intent = this.options
        .ledger()
        .readIntent(input.payload.serverAutomationIntentId);
      const amendmentIndex = intent?.amendments?.length ?? 0;
      // #5869: only the current step's own key is admitted. The first step
      // uses the start key; a later step's key is admitted only with its
      // own prompt, which exists only when the ledger holds a person's
      // `continue` for the step before it. An earlier step's key is never
      // admitted again once the run has moved on.
      const stepIndex = intent?.stepIndex ?? 0;
      const expectedMessage = !intent
        ? undefined
        : input.clientTurnId === stepTurnKey(intent.intentId, stepIndex)
          ? stepIndex === 0
            ? automationIntentMessage(intent)
            : automationStepMessage(intent, stepIndex)
          : amendmentIndex > 0 &&
              input.clientTurnId ===
                amendmentTurnKey(intent.intentId, amendmentIndex)
            ? this.amendmentNotice(intent)
            : undefined;
      if (
        intent &&
        !intent.personTakeoverAt &&
        (intent.state === 'queued' || intent.state === 'running') &&
        intent.conversationId === input.conversationId &&
        expectedMessage !== undefined &&
        input.payload.message === expectedMessage &&
        input.payload.actor.userId === LOCAL_OPERATOR_PRINCIPAL_ID &&
        input.payload.actor.ownerAttribution ===
          UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION &&
        input.payload.clientOrigin?.actor.kind === 'internal' &&
        this.currentRule(intent) &&
        !this.chatRefusal(intent) &&
        (waitsForItsTurn(intent) ||
          (intent.deadlineAt !== undefined && !this.deadlinePassed(intent))) &&
        this.options.ledger().episode(intent.episodeKey) !== undefined &&
        // #5869: a stepped run's entry carries the run's own Session and
        // is placed only while that is the conversation's current one.
        (!automationRunIsStepped(intent) ||
          (input.payload.expectedInboxSessionId === intent.sessionId &&
            this.sessionCurrent(intent) &&
            automationStepsIntact(intent)))
      )
        return undefined;
    } catch {
      /* Refuse an unavailable policy or retained intent. */
    }
    return {
      reasonCode: 'automation_policy_unavailable',
      reason:
        'Automation authority changed or is unavailable. Nothing was sent.',
    };
  }

  async runPlacement(
    input: {
      conversationId: string;
      threadId: string;
      clientTurnId: string;
      payload: ThreadInboxPayload;
    },
    start: (options?: {
      readonly sameSessionOnly?: true;
    }) => Promise<SessionStartResult>,
  ): Promise<SessionStartResult> {
    const refusal = this.placementRefusal(input);
    if (refusal) throw new Error(refusal.reason);
    const intentId = input.payload.serverAutomationIntentId;
    if (!intentId) throw new Error('Automation intent is missing.');
    const intent = this.options.ledger().readIntent(intentId);
    // Somebody's chat may have gone on in a new Session while the rule waited
    // there. In the same chat, the rule gets its turn where that is now.
    const chatWentOn =
      nativeIntent(intent) &&
      waitsForItsTurn(intent) &&
      intent.conversationId !== undefined &&
      this.options.eventStore.conversationForSession(input.threadId)
        ?.conversationId === intent.conversationId;
    if (
      !nativeIntent(intent) ||
      (intent.sessionId !== input.threadId && !chatWentOn)
    )
      throw new Error('Automation execution binding changed.');
    const stepped = automationRunIsStepped(intent);
    if (stepped && !this.sessionCurrent(intent)) {
      this.failStep(
        intent,
        STEP_SESSION_ENDED_REASON,
        STEP_SESSION_ENDED_MESSAGE,
      );
      throw new Error(STEP_SESSION_ENDED_MESSAGE);
    }
    // One Session, one engine. The Agent was resolved again, over the
    // network, when the run started and when its wait was resumed; placing
    // the turn reads only what is already known here, so a slow provider can
    // never hold a conversation's inbox.
    if (stepped && !this.stepEngineHolds(intent)) {
      this.failStep(intent, STEP_ENGINE_REASON, STEP_ENGINE_MESSAGE);
      throw new Error(STEP_ENGINE_MESSAGE);
    }
    // The chat gives the rule its turn: its time starts now.
    const posts = waitsForItsTurn(intent);
    if (posts)
      this.options.ledger().updateIntent(
        intent.intentId,
        {
          sessionId: input.threadId,
          deadlineAt: Date.now() + intent.action.budget.maxWallRuntimeMs,
        },
        Date.now(),
      );
    this.arm(
      posts ? (this.options.ledger().readIntent(intentId) ?? intent) : intent,
      posts,
    );
    const placed = intent;
    let result: SessionStartResult;
    try {
      result = await runWithUnattendedPrincipal(
        { kind: 'automation-rule', ruleId: intent.ruleId },
        intent.intentId,
        // A stepped run's turn is a same-Session continuation or nothing:
        // the continuation refuses before it reserves or starts a successor.
        () => start(stepped ? { sameSessionOnly: true } : undefined),
      );
    } catch (error) {
      // It got no turn after all, so nothing of the chat is the rule's.
      if (posts) this.releaseKnown(intentId);
      // The continuation refused to start a Session for this turn, or the
      // lineage moved between the check above and the handoff. Either way
      // the turn reached no other Session. A run already failed for another
      // reason keeps that reason.
      if (stepped && !this.stepEngineHolds(placed))
        this.failStep(placed, STEP_ENGINE_REASON, STEP_ENGINE_MESSAGE);
      else if (
        stepped &&
        (isConversationSameSessionRequired(error) ||
          !this.sessionCurrent(placed))
      )
        this.failStep(
          placed,
          STEP_SESSION_ENDED_REASON,
          STEP_SESSION_ENDED_MESSAGE,
        );
      throw error;
    }
    if (result.outcome === 'started')
      if (
        intent.action.kind === 'post-to-thread' &&
        result.sessionId !== input.threadId
      )
        this.followChat(
          { ...intent, sessionId: input.threadId },
          result.sessionId,
          result.turnId,
        );
      else
        this.options.ledger().updateIntent(
          intent.intentId,
          {
            state: 'running',
            turnId: result.turnId,
            // The action's first turn is its first step's (the start key).
            ...(input.clientTurnId === startTurnKey(intent.intentId)
              ? { firstTurnId: result.turnId }
              : {}),
          },
          Date.now(),
        );
    else
      this.options
        .ledger()
        .updateIntent(
          intent.intentId,
          { state: 'indeterminate', reason: 'turn_start_unconfirmed' },
          Date.now(),
        );
    return result;
  }

  async tick(): Promise<void> {
    if (this.busy || this.closed || this.options.hosted) return;
    if (!this.enabled() && this.active.size === 0 && this.waiting.size === 0) {
      // Nothing to run, but a settled run may have left its question open.
      if (this.questionsOwed) this.sweepStepQuestions();
      return;
    }
    this.busy = true;
    try {
      const ledger = this.options.ledger();
      // #5869: what this runtime would only skip is left out by the query,
      // before its limits apply: another consumer's intents, and pending
      // stepped intents while their preview is off.
      const intents = ledger.listActionIntents({
        actionKinds: ['dispatch-task', 'post-to-thread'],
        steppedPending: this.stepsEnabled(),
        newItemPending: githubNewItemsPreviewEnabled(
          this.options.newItemsPreview,
        ),
      });
      this.journalObserved = true;
      this.recoveryUnavailable = false;
      this.sweepStepQuestions();
      for (const intent of intents) {
        if (!nativeIntent(intent)) continue;
        if (
          intent.state === 'queued' ||
          intent.state === 'running' ||
          (intent.state === 'indeterminate' && intent.sessionId)
        ) {
          this.arm(intent);
          await this.reconcile(intent);
          this.releaseQuietSlot(intent.intentId);
          continue;
        }
        if (intent.state === 'waiting') {
          await this.advanceWaiting(intent);
          continue;
        }
        if (intent.state === 'indeterminate') {
          // No Session was reserved: nothing of it can be running.
          this.releaseQuietSlot(intent.intentId);
          continue;
        }
        if (
          intent.state !== 'pending' ||
          !this.enabled() ||
          !this.newItemStartEnabled(intent)
        )
          continue;
        // #5869: with the steps preview off a stored stepped rule loads but
        // does not start; its intent is held, as the actions preview holds
        // one, and is not refused.
        if (automationRunIsStepped(intent) && !this.stepsEnabled()) continue;
        const authority = this.authority(intent);
        if (authority.kind !== 'current') {
          const projectMissing =
            authority.kind === 'revoked' &&
            authority.cause === 'project-unavailable';
          ledger.updateIntent(
            intent.intentId,
            {
              state: 'refused',
              reason:
                authority.kind === 'stopped'
                  ? authority.reason
                  : projectMissing
                    ? 'project_unavailable'
                    : 'policy_changed',
            },
            Date.now(),
          );
          // Once per refused intent (the refusal is terminal), not per tick.
          if (projectMissing)
            this.options.logger.warn(
              'Automation rule names a Project that was not found; no Task started',
              { ruleId: intent.ruleId, projectId: intent.action.projectId },
            );
          continue;
        }
        const rule = authority.rule;
        // #4513: a held claim records why; only a claim starts work.
        const receipt = ledger.claimIntent(intent, {
          now: Date.now(),
          maxStartsPerHour: rule.rateLimit.maxStartsPerHour,
        });
        if (!receipt) continue;
        await this.dispatch(
          ledger.readIntent(intent.intentId) as NativeAutomationIntent,
          receipt,
        );
      }
      if (this.enabled()) {
        await this.recordTaskObservations(ledger);
        this.deliverThreadCloseNotices(ledger);
      }
      this.stalled = undefined;
    } catch (error) {
      this.recoveryUnavailable = true;
      const reason = this.projectsUnreadable
        ? 'projects-unreadable'
        : 'unavailable';
      const detail = boundedDetail(error);
      // Logged when the stall starts or what failed changes, not every tick.
      if (this.stalled?.reason !== reason || this.stalled.detail !== detail) {
        this.options.logger.warn('Automation actions are unavailable', {
          reason,
          detail,
        });
        this.stalled = {
          reason,
          since: new Date().toISOString(),
          ...(detail ? { detail } : {}),
        };
      }
    } finally {
      this.busy = false;
    }
  }

  private deliverThreadCloseNotices(ledger: AutomationLedger): void {
    const inbox = this.options.inbox();
    if (!inbox) return;
    let config: AutomationConfiguration;
    try {
      config = this.options.store.read();
    } catch {
      return;
    }
    for (const notice of ledger.listThreadCloseNotices()) {
      if (!this.enabled()) return;
      const rule = config.rules.find(
        (candidate) => candidate.id === notice.ruleId,
      );
      const source = rule
        ? config.sources.find((candidate) => candidate.id === rule.sourceId)
        : undefined;
      const authorized =
        rule !== undefined &&
        source !== undefined &&
        rule.mode === 'live' &&
        rule.action.kind === 'post-to-thread' &&
        rule.action.threadId === notice.threadId &&
        sourceGrantsRuleAction(source, rule);
      const refusal = authorized
        ? ruleChatRefusal(this.options, notice.threadId)
        : undefined;
      // Offered again at the next look; anything else settles it below.
      if (refusal === 'chat-unknown') continue;
      const lineage =
        authorized && !refusal
          ? this.options.eventStore.conversationForSession(notice.threadId)
          : undefined;
      if (lineage) {
        const result = inbox.submit({
          conversationId: lineage.conversationId,
          clientTurnId: `automation-close:${notice.ruleId}:${notice.episodeId}`,
          payload: {
            message: notice.message,
            actor: {
              userId: LOCAL_OPERATOR_PRINCIPAL_ID,
              ownerAttribution: UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
            },
            clientOrigin: {
              ...UNKNOWN_CLIENT_ORIGIN,
              actor: { kind: 'internal' },
            },
          },
        });
        if (!result || result.outcome === 'capacity') continue;
      }
      ledger.settleThreadCloseNotice(notice.deliveryKey, notice.ruleId);
    }
  }

  private async recordTaskObservations(
    ledger: AutomationLedger,
  ): Promise<void> {
    for (const observation of ledger.listTaskObservations()) {
      if (!this.enabled()) return;
      const binding = ledger.intentForTask(observation.taskId);
      const task = this.options.taskGraph.readTaskView(observation.taskId);
      const current = task?.sessionId
        ? ledger.intentForTask(task.id, task.sessionId)
        : undefined;
      const recoveryMatches =
        !!observation.closedEpisodeId &&
        current?.episodeId === observation.closedEpisodeId;
      const deferred =
        !!observation.closedEpisodeId &&
        binding?.episodeId === observation.closedEpisodeId &&
        (binding.state === 'pending' ||
          binding.state === 'queued' ||
          binding.state === 'running' ||
          binding.state === 'waiting');
      const previous = current ?? binding;
      const authorize = () => {
        const config = this.options.store.read();
        const rule = config.rules.find(
          (candidate) => candidate.id === observation.ruleId,
        );
        const source = config.sources.find(
          (candidate) => candidate.id === rule?.sourceId,
        );
        return (
          this.enabled() &&
          !!previous &&
          previous.episodeKey === observation.episodeKey &&
          previous.ruleId === observation.ruleId &&
          rule?.episode?.recurringTaskId === observation.taskId &&
          classifyAutomationPolicy(previous, source, rule).kind !== 'revoked'
        );
      };
      if (previous?.taskCreatedAt && authorize()) {
        await this.changes(observation).recordAutomationTaskRun({
          ...observation,
          createdAt: previous.taskCreatedAt,
          priorTasks: ledger.listPriorEpisodeTasks(previous),
          authorize,
          ...(recoveryMatches &&
          !deferred &&
          current?.intentId === binding?.intentId &&
          current?.state === 'completed' &&
          !(
            current.action.kind === 'dispatch-task' &&
            current.action.responsibility
          ) &&
          current.sessionId &&
          current.turnId &&
          current.taskCreatedAt
            ? {
                complete: {
                  sessionId: current.sessionId,
                  authorize: (sessionIds) =>
                    authorize() &&
                    this.options.store
                      .read()
                      .rules.some(
                        (rule) =>
                          rule.id === observation.ruleId &&
                          rule.episode?.completeOnRecovery,
                      ) &&
                    !ledger.episode(observation.episodeKey) &&
                    ledger.intentForTask(observation.taskId)?.intentId ===
                      current.intentId &&
                    this.recoveryHasNoPendingSessions(
                      ledger,
                      current,
                      sessionIds,
                    ) &&
                    !this.recoveryHasPendingReview(
                      observation.taskId,
                      current.taskCreatedAt!,
                    ),
                },
              }
            : {}),
        });
      }
      if (!this.enabled()) return;
      if (!deferred)
        ledger.settleTaskObservation(
          observation.deliveryKey,
          observation.ruleId,
        );
    }
  }

  private recoveryHasPendingReview(
    taskId: string,
    taskCreatedAt: string,
  ): boolean {
    const incarnation = { taskId, taskCreatedAt };
    return (
      this.options.eventStore.taskMemoryStore().listOpenQuestions(incarnation)
        .length > 0 ||
      this.options.eventStore
        .taskReviewStore()
        .listThreadEntries(incarnation)
        .some(
          (entry) =>
            entry.status === 'unavailable' ||
            deriveThreadView(entry.thread, { status: 'unavailable' })
              .baseState !== 'resolved',
        )
    );
  }

  private recoveryHasNoPendingSessions(
    ledger: AutomationLedger,
    current: AutomationActionIntent,
    allSessionIds: string[],
  ): boolean {
    const { taskId, sessionId, turnId } = current;
    if (
      !taskId ||
      !sessionId ||
      !turnId ||
      allSessionIds.some((id) => this.options.orchestration.hasActiveTurn(id))
    )
      return false;
    const dispatchIntents = allSessionIds.map((id) =>
      ledger.intentForTask(taskId, id),
    );
    const first = dispatchIntents.findIndex(
      (intent) => intent?.episodeId === current.episodeId,
    );
    if (first < 0) return false;
    const sessionIds = allSessionIds.slice(first);
    if (
      sessionIds.length > 20 ||
      dispatchIntents
        .slice(first)
        .some(
          (intent) =>
            intent?.episodeId !== current.episodeId || intent.personTakeoverAt,
        )
    )
      return false;
    const facts = this.options.eventStore.readTurnDigestFacts(sessionIds, {
      turnLimit: 20,
    });
    return (
      !facts.hasMore &&
      facts.turns.some(
        (turn) => turn.threadId === sessionId && turn.turnId === turnId,
      ) &&
      facts.turns.every(
        (turn) => turn.terminal && turn.declaredPullRequests.length === 0,
      )
    );
  }

  unavailable(): AutomationActionsUnavailable | undefined {
    return this.stalled;
  }

  private changes(run: { readonly ruleId: string }) {
    return this.options.taskGraph.by(automationAuthor(run));
  }

  /**
   * A failed cancel is kept on the intent (`task_not_canceled`), so the
   * open episode says the Task is still there, as well as being logged.
   */
  private async cancelUnstartedTask(
    taskId: string,
    intent: Pick<AutomationActionIntent, 'intentId' | 'ruleId'>,
  ) {
    try {
      await this.changes(intent).updateTaskStatus(taskId, 'canceled');
    } catch (error) {
      this.options.logger.warn('Automation Task could not be canceled', {
        intentId: intent.intentId,
        taskId,
        error: error instanceof Error ? error.message : 'unknown',
      });
      try {
        this.options
          .ledger()
          .updateIntent(
            intent.intentId,
            { reason: 'task_not_canceled' },
            Date.now(),
          );
      } catch {
        /* The warning above still names it. */
      }
    }
  }

  /**
   * The per-invocation engine settings this Task starts with, decided by
   * what the rule states, never by what the Agent turns out to be. Omitted
   * means `ask`; `connection-default` sends none, so the Agent's own
   * approval settings apply. Before any Task exists the dispatch's own start
   * resolution is asked whether the Agent takes them; the dispatch asks it
   * again, so an Agent rebound in between is refused there, never started
   * without a setting.
   */
  private async startOptions(
    intent: NativeAutomationIntent,
    projectSlug: string,
  ): Promise<
    | {
        kind: 'options';
        modelOptions?: { approvalMode: 'ask' | 'auto' };
        /** #5869: the engine a rule in steps starts on, recorded first. */
        stepEngine?: AutomationStepEngine;
      }
    | { kind: 'refused'; reason: string; message: string }
    | { kind: 'deferred' }
  > {
    const stated = intent.action.approvalMode;
    if (automationRunIsStepped(intent)) {
      // #5869: a rule in steps starts only on an engine whose adapter
      // declares a ground for it, resolved now, on this Station.
      if (stated !== undefined)
        return {
          kind: 'refused',
          reason: STEP_APPROVAL_STATED_REASON,
          message:
            'A rule that runs in steps states no approval mode: its engine never asks for approval.',
        };
      const engine = await this.options.steppedEngine.check({
        agentId: intent.action.agentId,
        projectId: intent.action.projectId,
      });
      if (engine.supported === 'later') return { kind: 'deferred' };
      if (!engine.supported)
        return {
          kind: 'refused',
          reason: STEP_ENGINE_REASON,
          message: engine.message,
        };
      // These engines take no approval mode. The run starts as an unstepped
      // rule that leaves approval to its Agent does: with no model options.
      return { kind: 'options', stepEngine: engine.engine };
    }
    if (stated === 'connection-default') return { kind: 'options' };
    const modelOptions = { approvalMode: stated ?? ('ask' as const) };
    try {
      await this.options.checkAgentStart({
        agentId: intent.action.agentId,
        projectSlug,
        modelOptions,
      });
    } catch (error) {
      if (error instanceof AgentCatalogRefreshingError)
        return { kind: 'deferred' };
      if (error instanceof UnsupportedModelOptionsError)
        return stated
          ? {
              kind: 'refused',
              reason: 'agent_option_unsupported',
              message: error.message,
            }
          : {
              kind: 'refused',
              reason: 'agent_own_approval_required',
              message: `${error.message}. The Agent runs under its own approval settings; the rule must say so (approvalMode connection-default) to use it.`,
            };
      // Any other answer is the dispatch's to give, as before.
    }
    return { kind: 'options', modelOptions };
  }

  private async dispatchPostToThread(
    intent: AutomationActionIntent & {
      action: Extract<
        AutomationActionIntent['action'],
        { kind: 'post-to-thread' }
      >;
    },
    claim: import('../services/automation/automation-ledger.js').AutomationActionReceipt,
  ): Promise<void> {
    const ledger = this.options.ledger();
    const rule = this.currentRule(intent);
    const inbox = this.options.inbox();
    if (!rule || !inbox || !this.newItemStartEnabled(intent)) {
      claim.release();
      return;
    }
    intent = (ledger.readIntent(intent.intentId) ?? intent) as typeof intent;
    const project = this.intentProject(intent);
    if (!project) {
      claim.release();
      return;
    }
    const start = await this.startOptions(intent, project.slug);
    if (start.kind === 'deferred' || !this.newItemStartEnabled(intent)) {
      claim.release();
      return;
    }
    if (start.kind === 'refused') {
      claim.release();
      ledger.updateIntent(
        intent.intentId,
        { state: 'refused', reason: start.reason },
        Date.now(),
      );
      return;
    }
    // Whose chat it is, asked after everything that waits and before anything
    // is written: a refused chat gets no mark, no hold and no Ask.
    const targetThreadId = intent.action.threadId;
    const chatRefusal = this.chatRefusal(intent);
    const lineage = chatRefusal
      ? undefined
      : this.options.eventStore.conversationForSession(targetThreadId);
    if (!lineage || chatRefusal) {
      claim.release();
      ledger.updateIntent(
        intent.intentId,
        {
          state: 'refused',
          reason: CHAT_REFUSAL_REASONS[chatRefusal ?? 'chat-missing'],
        },
        Date.now(),
      );
      return;
    }
    const conversationId = lineage.conversationId;
    const targetSessionId =
      this.options.orchestration.currentConversationSessionId(conversationId) ||
      targetThreadId;
    const outsideAuthors = admitsOutsideGitHubAuthors(
      rule.match.type,
      rule.match.where,
    );
    const sanitizedTelemetry = isSanitizedTelemetryEventType(intent.event.type);
    if (outsideAuthors) {
      try {
        const marks = this.options.untrustedMarks?.();
        if (!marks)
          throw new Error('Untrusted conversation marks are unavailable.');
        marks.mark(conversationId);
      } catch {
        claim.release();
        ledger.updateIntent(
          intent.intentId,
          { state: 'failed', reason: 'untrusted_marks_unavailable' },
          Date.now(),
        );
        return;
      }
    }
    // Untrusted external-author triggers ALWAYS impose the chat hold.
    // Sanitized closed-schema telemetry (`github.workflow_run.completed`,
    // `github.check_suite.completed`) posting into a human-owned thread
    // leaves the thread open for interactive human follow-up.
    if (!sanitizedTelemetry || outsideAuthors) {
      this.options.eventStore.recordAutomationRuleSessionStart({
        sessionId: targetSessionId,
        taskId: '',
        ruleId: intent.ruleId,
        intentId: intent.intentId,
        eventType: intent.event.type,
      });
    }
    if (
      intent.action.approvalMode !== 'auto' &&
      intent.action.approvalMode !== 'connection-default'
    ) {
      this.options.orchestration.recordAskWhereUndecided(targetSessionId);
    }
    if (claim.beginInvocation(Date.now()) !== 'applied') {
      claim.release();
      return;
    }
    ledger.updateIntent(
      intent.intentId,
      {
        state: 'queued',
        sessionId: targetSessionId,
        conversationId,
        ...(intent.mandate
          ? {}
          : { mandate: automationMandate(intent, rule.name) }),
      },
      Date.now(),
    );
    claim.settle({
      state: 'completed',
      now: Date.now(),
      sessionId: targetSessionId,
    });
    const retained = ledger.readIntent(intent.intentId);
    if (retained) this.submit(retained);
  }

  private async dispatch(
    intent: NativeAutomationIntent,
    claim: import('../services/automation/automation-ledger.js').AutomationActionReceipt,
  ): Promise<void> {
    if (intent.action.kind === 'post-to-thread') {
      await this.dispatchPostToThread(
        intent as AutomationActionIntent & {
          action: Extract<
            AutomationActionIntent['action'],
            { kind: 'post-to-thread' }
          >;
        },
        claim,
      );
      return;
    }
    const ledger = this.options.ledger();
    let invoked = false;
    let heldByNewItemsPreview = false;
    let marksUnavailable = false;
    // #5869: the Session this start recorded as the rule's, so a start that
    // never reached the Agent can take the record back.
    let recordedRuleSession: string | undefined;
    try {
      const rule = this.currentRule(intent);
      if (!rule || !this.options.inbox() || !this.newItemStartEnabled(intent)) {
        claim.release();
        return;
      }
      // An amendment adopted just now is the version this Task starts under.
      intent = (ledger.readIntent(intent.intentId) ??
        intent) as NativeAutomationIntent;
      const project = this.intentProject(intent);
      if (!project) {
        claim.release();
        return;
      }
      // Before any Task exists: an Agent that cannot take the rule's
      // approval mode is refused here, with the explicit reason, once.
      const start = await this.startOptions(intent, project.slug);
      if (start.kind === 'deferred' || !this.newItemStartEnabled(intent)) {
        claim.release();
        return;
      }
      if (start.kind === 'refused') {
        claim.release();
        ledger.updateIntent(
          intent.intentId,
          { state: 'refused', reason: start.reason },
          Date.now(),
        );
        this.options.logger.warn(
          start.reason === STEP_ENGINE_REASON
            ? 'Automation rule runs in steps and its Agent’s engine may not run them; no Task started'
            : 'Automation rule asks for an approval setting its Agent cannot take; no Task started',
          {
            ruleId: intent.ruleId,
            // The engine refusal's sentence can quote a saved provider's
            // name or a model resolver's error; the log gets its code.
            reason:
              start.reason === STEP_ENGINE_REASON
                ? start.reason
                : start.message,
          },
        );
        return;
      }
      // Authority holds the id; the Task names its Project by slug, the
      // identity TaskGraph and the Agent start resolve a Project by.
      const configuredTaskId = rule.episode?.recurringTaskId;
      const binding = configuredTaskId
        ? ledger.intentForTask(configuredTaskId)
        : undefined;
      const recurringTaskId =
        binding && binding.episodeKey !== intent.episodeKey
          ? undefined
          : configuredTaskId;
      const standingTask = recurringTaskId
        ? this.options.taskGraph.readTaskView(recurringTaskId)
        : undefined;
      const previous =
        standingTask &&
        ((standingTask.sessionId &&
          ledger.intentForTask(standingTask.id, standingTask.sessionId)) ||
          ledger.intentForTask(standingTask.id, undefined, intent.intentId));
      if (
        recurringTaskId &&
        (standingTask?.createdBy !== 'automation-rule' ||
          standingTask.projectId !== project.slug ||
          standingTask.status === 'canceled' ||
          !previous ||
          previous.taskCreatedAt !== standingTask.createdAt ||
          previous.ruleId !== intent.ruleId ||
          previous.episodeKey !== intent.episodeKey ||
          previous.sourceId !== intent.sourceId)
      ) {
        claim.release();
        ledger.updateIntent(
          intent.intentId,
          { state: 'refused', reason: 'recurring_task_unavailable' },
          Date.now(),
        );
        this.options.logger.warn(
          'Recurring Automation Task binding is unavailable',
          {
            ruleId: rule.id,
            taskId: recurringTaskId,
          },
        );
        return;
      }
      if (
        standingTask &&
        (standingTask.status !== 'done' ||
          !previous ||
          !['completed', 'failed', 'stopped', 'refused'].includes(
            previous.state,
          ) ||
          (binding &&
            binding.intentId !== intent.intentId &&
            !['completed', 'failed', 'stopped', 'refused'].includes(
              binding.state,
            )))
      ) {
        claim.release();
        return;
      }
      const team = this.teamRun(rule, project);
      if (
        intent.action.kind === 'dispatch-task' &&
        intent.action.responsibility &&
        !team
      ) {
        claim.release();
        return;
      }
      const task =
        standingTask ??
        (await this.changes(intent).createTaskIdempotent(
          {
            projectId: project.slug,
            title: `Automation: ${rule.name}`,
            description: automationIntentMessage(intent),
            agentId: intent.action.agentId,
            createdBy: 'automation-rule',
          },
          'automation-rule',
          intent.intentId,
        ));
      ledger.updateIntent(
        intent.intentId,
        {
          taskId: task.id,
          taskCreatedAt: task.createdAt,
          // Captured once: a capacity-deferred retry reuses its Task and
          // keeps the mandate it was first created under.
          ...(intent.mandate
            ? {}
            : { mandate: automationMandate(intent, rule.name, team) }),
        },
        Date.now(),
      );
      intent = (ledger.readIntent(intent.intentId) ??
        intent) as NativeAutomationIntent;
      const bindingCurrent = (candidate: AutomationActionIntent) => {
        const current = this.currentRule(candidate);
        return (
          current &&
          current.episode?.recurringTaskId === configuredTaskId &&
          // #5869: a stepped action starts only while its preview is on,
          // checked again here and at the provider-start boundary.
          (!automationRunIsStepped(candidate) || this.stepsEnabled())
        );
      };
      if (!this.newItemStartEnabled(intent)) {
        claim.release();
        return;
      }
      if (!bindingCurrent(intent)) {
        // Authority changed while the Task was being created: nothing ran,
        // so the Task is canceled rather than left for a person to start.
        claim.release();
        if (standingTask) {
          ledger.updateIntent(
            intent.intentId,
            {
              taskId: undefined,
              taskCreatedAt: undefined,
              state: 'refused',
              reason: 'policy_changed',
            },
            Date.now(),
          );
        } else {
          await this.cancelUnstartedTask(task.id, intent);
        }
        return;
      }
      const deadlineAt = Date.now() + intent.action.budget.maxWallRuntimeMs;
      ledger.updateIntent(
        intent.intentId,
        {
          deadlineAt,
          // #5869: one Session, one engine. Recorded before the Session is
          // reserved; every later step must resolve to it again, and the
          // engine's adapter reads it to know what the Session answers from.
          ...(start.stepEngine ? { stepEngine: start.stepEngine } : {}),
        },
        Date.now(),
      );
      const controller = new AbortController();
      this.active.set(intent.intentId, controller);
      const outcome = await runWithUnattendedPrincipal(
        { kind: 'automation-rule', ruleId: intent.ruleId },
        intent.intentId,
        () =>
          this.options.taskDispatcher.dispatch(task.id, {
            author: automationAuthor(intent),
            agentId: intent.action.agentId,
            fullAccessGrant: null,
            ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
            ownerAttribution: UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
            sourceSurface: 'automation-rule',
            ...(standingTask
              ? {
                  recurringAutomationTask: {
                    createdAt: standingTask.createdAt,
                    sessionId: standingTask.sessionId,
                    authorize: (sessionIds) =>
                      sessionIds.every(
                        (id) => !this.options.orchestration.hasActiveTurn(id),
                      ),
                  },
                }
              : {}),
            signal: controller.signal,
            ...(start.modelOptions
              ? { runtimeConfig: { modelOptions: start.modelOptions } }
              : {}),
            // #5869: an Agent on Station's own engine has its stepped run
            // started on the adapter that answers from its saved model
            // provider. No other dispatch sets this.
            ...(start.stepEngine?.modelProviderId && start.stepEngine.modelId
              ? {
                  steppedAutomationStart: {
                    provider: start.stepEngine.provider as EngineId,
                    modelId: start.stepEngine.modelId,
                  },
                }
              : {}),
            monitor: {
              agentId: intent.action.agentId,
              signal: controller.signal,
              deadlineAt,
              maxCompletedTurns: intent.action.budget.maxTurns,
              maxTokens: intent.action.budget.maxTokens,
              beforeProviderStart: (sessionId) => {
                heldByNewItemsPreview = !this.newItemStartEnabled(intent);
                if (
                  heldByNewItemsPreview ||
                  !bindingCurrent(
                    ledger.readIntent(intent.intentId) ?? intent,
                  ) ||
                  controller.signal.aborted ||
                  ledger.readIntent(intent.intentId)?.sessionId !== sessionId ||
                  invoked ||
                  claim.beginInvocation(Date.now()) !== 'applied'
                )
                  throw new SessionStartRefusedError(
                    'Automation provider admission changed before start.',
                    PROVIDER_SESSION_START_FAILED_CODE,
                  );
                invoked = true;
              },
              onSessionReserved: ({ sessionId }) => {
                // #5869: the chat this Session belongs to is held because the
                // rule started it. Recorded on the Session before the Agent
                // starts; a record that cannot be written starts nothing.
                this.options.eventStore.recordAutomationRuleSessionStart({
                  sessionId,
                  taskId: task.id,
                  ruleId: intent.ruleId,
                  intentId: intent.intentId,
                  eventType: intent.event.type,
                });
                recordedRuleSession = sessionId;
                if (
                  admitsOutsideGitHubAuthors(rule.match.type, rule.match.where)
                ) {
                  // A newly dispatched Task uses its reserved Session as its
                  // conversation root, the id every engine's untrusted-content
                  // check looks up. Unmarked, the Agent is not started.
                  try {
                    const marks = this.options.untrustedMarks?.();
                    if (!marks)
                      throw new Error(
                        'Untrusted conversation marks are unavailable.',
                      );
                    marks.mark(sessionId);
                  } catch (error) {
                    marksUnavailable = true;
                    throw error;
                  }
                }
                ledger.updateIntent(intent.intentId, { sessionId }, Date.now());
                const retained = ledger.readIntent(intent.intentId);
                if (retained) this.arm(retained);
              },
              onSessionAbandoned: (sessionId) => {
                this.supervisor.abandon(sessionId);
                this.sessionIntents.delete(sessionId);
              },
            },
          }),
      );
      if (outcome.kind !== 'dispatched') {
        this.options.logger.warn('Automation Task dispatch did not start', {
          intentId: intent.intentId,
          outcome: outcome.kind,
          reason: outcome.reason,
        });
        const uncertain = outcome.kind === 'indeterminate';
        // A conversation that could not be marked is a failed start the
        // person sees (and may retry), not one held for a later tick.
        const deferred =
          !invoked &&
          !marksUnavailable &&
          (heldByNewItemsPreview ||
            outcome.kind === 'unavailable' ||
            outcome.kind === 'aborted' ||
            outcome.kind === 'contended');
        if (!invoked) claim.release();
        ledger.updateIntent(
          intent.intentId,
          {
            state: uncertain
              ? 'indeterminate'
              : deferred
                ? 'pending'
                : 'failed',
            reason:
              marksUnavailable && !invoked
                ? 'untrusted_marks_unavailable'
                : `dispatch_${outcome.kind}`,
            ...(!invoked && !uncertain
              ? {
                  sessionId: undefined,
                  conversationId: undefined,
                  turnId: undefined,
                }
              : {}),
          },
          Date.now(),
        );
        if (invoked)
          claim.settle({
            state: uncertain ? 'indeterminate' : 'failed',
            now: Date.now(),
            taskId: task.id,
          });
        // #5869: the Agent never started in this Session, so a person who
        // starts the Task again in the same Session id starts an ordinary
        // chat. A start that may have reached the Agent keeps its record.
        if (recordedRuleSession && !invoked && !uncertain) {
          try {
            this.options.eventStore.clearAutomationRuleSessionStart(
              recordedRuleSession,
              intent.intentId,
            );
          } catch (error) {
            this.options.logger.warn(
              'Automation start record could not be cleared',
              { intentId: intent.intentId, error: errorMessage(error) },
            );
          }
        }
        // Nothing ran: cancel the Task so no leftover can be started outside
        // the rule's authority. A retry creates the episode's next Task.
        if (!standingTask && !invoked && !uncertain && !deferred)
          await this.cancelUnstartedTask(task.id, intent);
        if (!uncertain) this.releaseKnown(intent.intentId);
        return;
      }
      if (!invoked) {
        claim.release();
        ledger.updateIntent(
          intent.intentId,
          { state: 'indeterminate', reason: 'provider_start_boundary_missing' },
          Date.now(),
        );
        controller.abort();
        return;
      }
      const sessionId = outcome.result.session.threadId;
      const conversationId =
        this.options.eventStore.conversationForSession(
          sessionId,
        )?.conversationId;
      if (!conversationId)
        throw new Error('Automation conversation lineage is unavailable.');
      ledger.updateIntent(
        intent.intentId,
        { state: 'queued', sessionId, conversationId },
        Date.now(),
      );
      claim.settle({
        state: 'completed',
        now: Date.now(),
        taskId: task.id,
        sessionId,
      });
      const retained = ledger.readIntent(intent.intentId);
      if (retained) this.submit(retained);
    } catch (error) {
      if (!invoked) {
        claim.release();
        this.releaseKnown(intent.intentId);
        throw error;
      }
      ledger.updateIntent(
        intent.intentId,
        { state: 'indeterminate', reason: 'dispatch_response_unknown' },
        Date.now(),
      );
      claim.settle({
        state: 'indeterminate',
        now: Date.now(),
        ...(intent.taskId ? { taskId: intent.taskId } : {}),
      });
      this.active.get(intent.intentId)?.abort();
      this.options.logger.warn(
        'Automation dispatch is indeterminate; it will not be replayed',
        { intentId: intent.intentId },
      );
    }
  }

  private submit(intent: AutomationActionIntent): void {
    if (!intent.conversationId) return;
    const stepIndex = intent.stepIndex ?? 0;
    const message =
      stepIndex === 0
        ? automationIntentMessage(intent)
        : automationStepMessage(intent, stepIndex);
    // A later step with no recorded `continue` before it has no prompt.
    if (message === undefined) return;
    // Also asked for what waited over a restart: the chat may have changed hands.
    const chatRefusal = this.chatRefusal(intent);
    if (chatRefusal) {
      this.options
        .ledger()
        .updateIntent(
          intent.intentId,
          { state: 'refused', reason: CHAT_REFUSAL_REASONS[chatRefusal] },
          Date.now(),
        );
      this.releaseKnown(intent.intentId);
      return;
    }
    const result = this.options.inbox()?.submit({
      conversationId: intent.conversationId,
      clientTurnId: stepTurnKey(intent.intentId, stepIndex),
      payload: {
        message,
        serverAutomationIntentId: intent.intentId,
        ...this.sessionPin(intent),
        actor: {
          userId: LOCAL_OPERATOR_PRINCIPAL_ID,
          ownerAttribution: UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
        },
        clientOrigin: { ...UNKNOWN_CLIENT_ORIGIN, actor: { kind: 'internal' } },
      },
    });
    if (!result || result.outcome === 'capacity') return;
    if (result.outcome !== 'queued') {
      this.options.ledger().updateIntent(
        intent.intentId,
        {
          state: result.outcome === 'conflict' ? 'indeterminate' : 'refused',
          reason: intent.revocation
            ? 'policy_changed'
            : `inbox_${result.outcome}`,
        },
        Date.now(),
      );
      if (result.outcome !== 'conflict') this.releaseKnown(intent.intentId);
    }
  }

  /** Why a rule may not write into the chat it names; undefined otherwise. */
  private chatRefusal(
    intent: AutomationActionIntent,
  ): AutomationRuleChatRefusal | undefined {
    return intent.action.kind === 'post-to-thread'
      ? ruleChatRefusal(this.options, intent.action.threadId)
      : undefined;
  }

  private releaseKnown(intentId: string): void {
    this.supervisor.release(intentId);
    this.active.delete(intentId);
    this.waiting.delete(intentId);
    for (const [sessionId, owner] of this.sessionIntents)
      if (owner === intentId) this.sessionIntents.delete(sessionId);
  }

  /**
   * The chat a rule writes in went on in a new Session for this turn, as it
   * does after a restart. The run goes with it, in one write: its limits, a
   * stop and its end all belong to the Session its turn runs in.
   */
  private followChat(
    intent: AutomationActionIntent,
    sessionId: string,
    turnId: string,
  ): void {
    const ledger = this.options.ledger();
    ledger.updateIntent(
      intent.intentId,
      // Turns are counted from this one: no other of the run is in there.
      { state: 'running', sessionId, turnId, firstTurnId: turnId },
      Date.now(),
    );
    if (
      intent.sessionId &&
      this.sessionIntents.get(intent.sessionId) === intent.intentId
    ) {
      this.supervisor.abandon(intent.sessionId);
      this.sessionIntents.delete(intent.sessionId);
    }
    // Its signal stops the Session it was armed for; the new one gets its own.
    this.active.delete(intent.intentId);
    const moved = ledger.readIntent(intent.intentId);
    if (moved) this.arm(moved);
  }

  /**
   * A run whose turn started in another Session than the one it recorded:
   * Station ended between the two, or an earlier version never wrote it. It
   * is taken only when the queue's own entry names the turn, the Session is
   * the same chat's, and the turn is recorded there.
   */
  private startedElsewhere(
    intent: AutomationActionIntent,
    entry: ConversationInboxEntry | undefined,
  ): { sessionId: string; turnId: string } | undefined {
    const { sessionId, turnId } = entry ?? {};
    if (
      intent.action.kind !== 'post-to-thread' ||
      entry?.state !== 'sent' ||
      !sessionId ||
      !turnId ||
      sessionId === intent.sessionId ||
      this.options.eventStore.conversationForSession(sessionId)
        ?.conversationId !== intent.conversationId ||
      !this.turnRecordedIn(sessionId, turnId)
    )
      return undefined;
    return { sessionId, turnId };
  }

  private turnRecordedIn(sessionId: string, turnId: string): boolean {
    return this.options.eventStore
      .listEvents(sessionId)
      .some(
        ({ payload }) =>
          payload.method === 'turn.started' && payload.turnId === turnId,
      );
  }

  /** Whether what a rule sent into somebody's chat has ended there. */
  private ownTurnIsOver(intent: AutomationActionIntent): boolean {
    return (
      intent.action.kind === 'post-to-thread' &&
      intent.sessionId !== undefined &&
      intent.turnId !== undefined &&
      this.options.eventStore
        .listEvents(intent.sessionId)
        .some(
          ({ payload }) =>
            payload.turnId === intent.turnId &&
            canonicalTerminalOutcome(payload) !== undefined,
        )
    );
  }

  /** `turnBegins`: the chat gives a waiting rule its turn right now. */
  private arm(intent: AutomationActionIntent, turnBegins = false): void {
    if (!nativeIntent(intent)) return;
    if (!turnBegins && (waitsForItsTurn(intent) || this.ownTurnIsOver(intent)))
      return;
    if (!intent.sessionId || intent.deadlineAt === undefined) return;
    if (intent.action.kind !== 'post-to-thread' && !intent.taskId) return;
    let controller = this.active.get(intent.intentId);
    if (!controller) {
      controller = new AbortController();
      this.active.set(intent.intentId, controller);
    }
    this.sessionIntents.set(intent.sessionId, intent.intentId);
    // #4511: a Session a person took over is theirs; no action budget applies.
    if (intent.personTakeoverAt) return;
    const initialTurnId = intent.firstTurnId ?? intent.turnId;
    // For `post-to-thread` into an existing persistent thread, exclude prior
    // historical turns before this intent's turn starts so only this run's
    // turns and tokens count toward its budget.
    let ignoreTurnIds: ReadonlySet<string> | undefined;
    if (intent.action.kind === 'post-to-thread' && !initialTurnId) {
      const prior = new Set<string>();
      for (const { payload } of this.options.eventStore.listEvents(
        intent.sessionId,
      )) {
        if (payload.method === 'turn.started' && payload.turnId) {
          prior.add(payload.turnId);
        }
      }
      if (prior.size > 0) ignoreTurnIds = prior;
    }
    this.supervisor.arm({
      triggerId: intent.intentId,
      taskId: intent.taskId ?? '',
      sessionId: intent.sessionId,
      deadlineAt: intent.deadlineAt,
      limits: {
        maxTurns: intent.action.budget.maxTurns,
        maxTokens: intent.action.budget.maxTokens,
      },
      signal: controller.signal,
      // #5869: the budget counts from the action's first turn, so it spans
      // steps, amendment notices and restarts. An intent from before
      // `firstTurnId` existed has only `turnId`.
      ...(initialTurnId ? { initialTurnId } : {}),
      ...(ignoreTurnIds ? { ignoreTurnIds } : {}),
      ...(intent.action.kind === 'post-to-thread' ? { ownTurnOnly: true } : {}),
      onInitialTurnStarted: ({ turnId }) =>
        this.options
          .ledger()
          .updateIntent(
            intent.intentId,
            { turnId, firstTurnId: turnId },
            Date.now(),
          ),
    });
  }

  private async reconcile(
    intent: AutomationActionIntent,
    allowPlacement = true,
  ): Promise<void> {
    const ledger = this.options.ledger();
    intent = ledger.readIntent(intent.intentId) ?? intent;
    if (!nativeIntent(intent)) return;
    // Settled, or waiting, since the caller listed it: nothing to reconcile,
    // and its recorded reason is not overwritten.
    if (!['queued', 'running', 'indeterminate'].includes(intent.state)) return;
    if (
      (intent.state === 'queued' || intent.state === 'running') &&
      !automationStepsIntact(intent)
    ) {
      this.active.get(intent.intentId)?.abort();
      if (intent.sessionId)
        await this.options.orchestration
          .interruptTurn(intent.sessionId)
          .catch(() => undefined);
      this.failStep(intent, STEP_MANDATE_REASON, STEP_MANDATE_MESSAGE);
      return;
    }
    let sessionId = intent.sessionId;
    if (!sessionId) return;
    const stepIndex = intent.stepIndex ?? 0;
    const entry = intent.conversationId
      ? this.options
          .inbox()
          ?.entry(
            intent.conversationId,
            stepTurnKey(intent.intentId, stepIndex),
          )
      : undefined;
    if (entry?.state === 'refused' || entry?.state === 'cancelled') {
      // #5869: the inbox refused a step's entry because the conversation's
      // current Session is no longer the run's.
      if (
        entry.state === 'refused' &&
        automationRunIsStepped(intent) &&
        (intent.state === 'queued' || intent.state === 'running') &&
        (entry.reasonCode === 'conversation_binding_changed' ||
          !this.sessionCurrent(intent))
      ) {
        this.failStep(
          intent,
          STEP_SESSION_ENDED_REASON,
          STEP_SESSION_ENDED_MESSAGE,
        );
        return;
      }
      ledger.updateIntent(
        intent.intentId,
        {
          state: 'refused',
          reason: intent.revocation ? 'policy_changed' : `inbox_${entry.state}`,
        },
        Date.now(),
      );
      this.releaseKnown(intent.intentId);
      return;
    }
    // #5869: a step's turn was handed to the engine and nothing confirmed
    // it (a crash during the handoff). Its effect is unknown, so the run is
    // indeterminate and the step is never sent again.
    if (
      entry?.state === 'unconfirmed' &&
      automationRunIsStepped(intent) &&
      (intent.state === 'queued' || intent.state === 'running')
    ) {
      ledger.updateIntent(
        intent.intentId,
        { state: 'indeterminate', reason: 'turn_start_unconfirmed' },
        Date.now(),
      );
      this.options.logger.warn(
        'Automation step turn is unconfirmed; it will not be replayed',
        { intentId: intent.intentId },
      );
      return;
    }
    // Its own turn, unless an amendment's turn came after it.
    const elsewhere =
      intent.turnId === undefined || intent.turnId === entry?.turnId
        ? this.startedElsewhere(intent, entry)
        : undefined;
    if (elsewhere) {
      this.followChat(intent, elsewhere.sessionId, elsewhere.turnId);
      intent = ledger.readIntent(intent.intentId) ?? intent;
      sessionId = elsewhere.sessionId;
    }
    const stepTurnSent =
      entry?.state === 'sent' &&
      !!entry.turnId &&
      entry.sessionId === intent.sessionId;
    if (stepTurnSent) {
      ledger.updateIntent(
        intent.intentId,
        {
          state: 'running',
          turnId: entry.turnId,
          ...(stepIndex === 0 ? { firstTurnId: entry.turnId } : {}),
        },
        Date.now(),
      );
      intent = ledger.readIntent(intent.intentId) ?? intent;
    }
    if (waitsForItsTurn(intent) && entry?.state !== 'sending') {
      const authority = this.authority(intent);
      if (authority.kind === 'current') {
        if (allowPlacement) this.submit(intent);
        return;
      }
      // Nothing of the rule ran, so there is nothing to stop in that chat.
      ledger.updateIntent(
        intent.intentId,
        {
          state: 'refused',
          reason:
            authority.kind === 'stopped' && authority.reason === 'stale_event'
              ? 'no_turn'
              : 'policy_changed',
        },
        Date.now(),
      );
      this.releaseKnown(intent.intentId);
      return;
    }
    // A Session a person took over is theirs: nothing here may interrupt
    // their turn, whatever happens to the rule afterwards.
    const authority = intent.personTakeoverAt
      ? undefined
      : this.authority(intent);
    const deadlinePassed = this.deadlinePassed(intent);
    if (
      authority?.kind === 'current' &&
      (this.personWait(intent)?.waitedMs ?? 0) >=
        AUTOMATION_PERSON_WAIT_CEILING_MS
    )
      await this.stopForPersonWait(sessionId);
    else if (authority && (authority.kind !== 'current' || deadlinePassed)) {
      // Its own turn, and no other of the chat's.
      if (!this.ownTurnIsOver(intent)) {
        this.active.get(intent.intentId)?.abort();
        await this.options.orchestration
          .interruptTurn(sessionId)
          .catch(() => undefined);
      }
      if (authority.kind === 'revoked')
        await this.recordRevocation(
          ledger.readIntent(intent.intentId) ?? intent,
          authority.cause,
        );
    }
    intent = ledger.readIntent(intent.intentId) ?? intent;
    // An amendment notice is the action's next turn: once the turn before it
    // ends, follow the notice's turn instead of completing the action.
    const amendments = intent.amendments?.length ?? 0;
    const notice =
      amendments > 0 && intent.conversationId && !intent.personTakeoverAt
        ? this.options
            .inbox()
            ?.entry(
              intent.conversationId,
              amendmentTurnKey(intent.intentId, amendments),
            )
        : undefined;
    const noticeElsewhere = this.startedElsewhere(intent, notice);
    if (noticeElsewhere) {
      this.followChat(
        intent,
        noticeElsewhere.sessionId,
        noticeElsewhere.turnId,
      );
      intent = ledger.readIntent(intent.intentId) ?? intent;
      sessionId = noticeElsewhere.sessionId;
    } else if (
      notice?.state === 'sent' &&
      notice.turnId &&
      notice.sessionId === intent.sessionId &&
      notice.turnId !== intent.turnId &&
      (stepIndex === 0 ||
        this.turnStartedAfter(sessionId, notice.turnId, intent.turnId))
    ) {
      ledger.updateIntent(
        intent.intentId,
        { state: 'running', turnId: notice.turnId },
        Date.now(),
      );
      intent = ledger.readIntent(intent.intentId) ?? intent;
    }
    const noticePending =
      !deadlinePassed &&
      authority?.kind === 'current' &&
      (notice?.state === 'queued' || notice?.state === 'sending');
    const events = this.options.eventStore
      .listEvents(sessionId)
      .map((event) => event.payload);
    // #5869: a later step's turn is known only from its own inbox entry;
    // until then nothing that ended can be that step's end.
    const terminal =
      intent.turnId && (stepIndex === 0 || stepTurnSent)
        ? [...events]
            .reverse()
            .find(
              (event) =>
                event.turnId === intent.turnId &&
                canonicalTerminalOutcome(event) !== undefined,
            )
        : undefined;
    if (terminal && !noticePending) {
      const turnId = terminal.turnId;
      // #5869: the engine's guard for stepped runs refused this turn before
      // any request was made (a tool list reached a text-only model call).
      if (
        terminal.method === 'runtime.error' &&
        terminal.code === STEP_ENGINE_UNSUPPORTED_CODE &&
        automationRunIsStepped(intent)
      ) {
        this.failStep(intent, STEP_ENGINE_REASON, STEP_ENGINE_MESSAGE);
        return;
      }
      // #5869: a step that ended normally and asks a person does not end
      // the action: the run waits. The wait is recorded first; the question
      // is written after it, and again on any later tick that finds it
      // missing, so a crash between the two loses neither.
      if (
        terminal.method === 'turn.completed' &&
        terminal.finishReason !== 'cancelled' &&
        authority?.kind === 'current' &&
        automationSteps(intent)?.[stepIndex]?.ask
      ) {
        // The one budget spans steps: with it spent no later step could
        // run, so nobody is asked.
        if (deadlinePassed || this.supervisor.limitReached(sessionId)) {
          await this.failBeforeNextStep(intent);
          return;
        }
        const waiting = ledger.enterStepWait(
          intent.intentId,
          stepIndex,
          Date.now(),
        );
        if (waiting?.state === 'waiting') {
          this.releaseKnown(waiting.intentId);
          this.holdWaiting(waiting);
          this.openStepQuestion(waiting);
          return;
        }
      }
      ledger.updateIntent(
        intent.intentId,
        {
          state:
            terminal.method === 'turn.completed' &&
            terminal.finishReason !== 'cancelled'
              ? 'completed'
              : // Only a person's Stop records `byPerson`; the budget,
                // a revocation, an engine failure or a restart never do.
                events.some(
                    (event) =>
                      event.method === 'session.stop-settled' &&
                      event.turnId === turnId &&
                      event.byPerson === true,
                  )
                ? 'stopped'
                : 'failed',
        },
        Date.now(),
      );
      this.releaseKnown(intent.intentId);
      await this.awaitReview(ledger.readIntent(intent.intentId) ?? intent);
      return;
    }
    if (this.turnLost(intent)) {
      ledger.updateIntent(
        intent.intentId,
        { state: 'failed', reason: TURN_LOST_REASON },
        Date.now(),
      );
      this.releaseKnown(intent.intentId);
      this.options.logger.warn(
        'Automation run ended without the end of its turn being found',
        { intentId: intent.intentId },
      );
      return;
    }
    if (
      allowPlacement &&
      (intent.state === 'queued' ||
        // A later step whose entry was never stored is submitted again,
        // under its one key, whatever turn the Session ran meanwhile.
        (stepIndex > 0 && intent.state === 'running' && !entry))
    )
      this.submit(intent);
  }

  /**
   * A run in a chat whose time is up, and nothing runs or waits there,
   * though no end of its turn was found. Without this it would keep its rule
   * from starting again for good.
   */
  private turnLost(intent: AutomationActionIntent): boolean {
    return (
      intent.action.kind === 'post-to-thread' &&
      intent.state === 'running' &&
      intent.deadlineAt !== undefined &&
      Date.now() >= intent.deadlineAt + INDETERMINATE_QUIET_MS &&
      this.deadlinePassed(intent) &&
      this.sessionQuiescent(intent) &&
      !this.chatAtWork(intent)
    );
  }

  /**
   * Whether the chat works, or waits for a person, in the Session it is in
   * now: that may be this run's turn, even where it can't be proven.
   */
  private chatAtWork({ conversationId }: AutomationActionIntent): boolean {
    const { orchestration } = this.options;
    const current =
      conversationId &&
      orchestration.currentConversationSessionId(conversationId);
    return !!current && orchestration.hasActiveTurn(current);
  }

  /** Whether `turnId` started after `earlier` did in this Session. */
  private turnStartedAfter(
    sessionId: string,
    turnId: string,
    earlier: string | undefined,
  ): boolean {
    if (!earlier) return false;
    const started = this.options.eventStore
      .listEvents(sessionId)
      .map((event) => event.payload)
      .filter((event) => event.method === 'turn.started')
      .map((event) => event.turnId);
    const first = started.indexOf(earlier);
    const at = started.indexOf(turnId);
    // A turn whose start is not recorded yet is the newer one.
    return first >= 0 && (at < 0 || at > first);
  }

  /**
   * #5869: a waiting run stays known to the runtime (so a tick reaches it
   * while the actions preview is off, and its Session stays bound to it),
   * but it has no turn to supervise: nothing is armed.
   */
  private holdWaiting(intent: AutomationActionIntent): void {
    this.waiting.add(intent.intentId);
    if (intent.sessionId)
      this.sessionIntents.set(intent.sessionId, intent.intentId);
  }

  /** The step's turn ended with the action's budget spent: no later step. */
  private async failBeforeNextStep(
    intent: AutomationActionIntent,
  ): Promise<void> {
    const ledger = this.options.ledger();
    ledger.updateIntent(
      intent.intentId,
      { state: 'failed', reason: STEP_BUDGET_REASON },
      Date.now(),
    );
    this.releaseKnown(intent.intentId);
    if (intent.sessionId)
      try {
        this.options.orchestration.recordSessionBlocked({
          threadId: intent.sessionId,
          message: STEP_BUDGET_MESSAGE,
        });
      } catch {
        /* The intent still carries the reason. */
      }
    await this.awaitReview(ledger.readIntent(intent.intentId) ?? intent);
  }

  /**
   * The open wait's own question on its Task. Its key is the wait's
   * (`automation-step-<n>-<wait id>`), so no other wait, episode or record
   * shares it; what makes it the run's is the mark its write carries
   * (`writeAutomationQuestion`), which only this runtime sets. `record` is
   * undefined until the question was written, or when the key holds a
   * record this run did not write.
   */
  private stepQuestion(intent: AutomationActionIntent) {
    const wait = intent.wait;
    if (!wait || !intent.taskId || !intent.taskCreatedAt || !intent.sessionId)
      return undefined;
    const task = this.options.taskGraph.readTaskView(intent.taskId);
    if (!task || task.createdAt !== intent.taskCreatedAt) return undefined;
    const memory = this.options.eventStore.taskMemoryStore();
    const mark = { runId: intent.intentId, waitId: wait.id };
    const newest = memory
      .listRecordVersions({
        taskId: task.id,
        taskCreatedAt: task.createdAt,
        kind: 'question',
        key: wait.questionKey,
      })
      .at(-1);
    return {
      memory,
      task,
      record:
        newest?.automation?.runId === mark.runId &&
        newest.automation.waitId === mark.waitId
          ? newest
          : undefined,
      write: (
        author:
          | { kind: 'session'; sessionId: string }
          | { kind: 'person'; principalId: string },
        write:
          | { text: string }
          | { action: 'answer'; text: string }
          | { action: 'retire'; reason: string },
      ) =>
        memory.writeAutomationQuestion({
          projectId: task.projectId,
          taskId: task.id,
          taskCreatedAt: task.createdAt,
          author,
          key: wait.questionKey,
          mark,
          write,
        }),
      session: { kind: 'session' as const, sessionId: intent.sessionId },
    };
  }

  /** Whether the run's Session is still its conversation's current one. */
  private sessionCurrent(intent: AutomationActionIntent): boolean {
    return (
      !!intent.conversationId &&
      !!intent.sessionId &&
      this.options.orchestration.currentConversationSessionId(
        intent.conversationId,
      ) === intent.sessionId
    );
  }

  /**
   * #5869: one Session, one engine. Whether the run's Session runs on an
   * engine that still declares a ground for stepped rules, and that engine
   * is the one the run recorded when it started: the same adapter, and the
   * same saved model provider, still saved, turned on and unchanged. Reads
   * no network and touches no provider.
   */
  private stepEngineHolds(intent: AutomationActionIntent): boolean {
    if (
      !intent.sessionId ||
      !this.options.orchestration.sessionSteppedAutomationGround(
        intent.sessionId,
      )
    )
      return false;
    return (
      !!intent.stepEngine &&
      this.options.orchestration.sessionEngineProvider(intent.sessionId) ===
        intent.stepEngine.provider &&
      this.options.steppedEngine.unchanged(intent.stepEngine)
    );
  }

  /**
   * #5869: before a later step is resumed or placed, the rule's Agent is
   * resolved again, as at the start, and must resolve to the engine the run
   * recorded. An Agent given another model provider, a provider edited or
   * removed, or an engine that no longer qualifies ends the run.
   */
  private async stepEngineStill(
    intent: AutomationActionIntent,
  ): Promise<boolean | 'later'> {
    if (!this.stepEngineHolds(intent) || !nativeIntent(intent)) return false;
    const now = await this.options.steppedEngine.check({
      agentId: intent.action.agentId,
      projectId: intent.action.projectId,
    });
    // The Agent could not be resolved just now (Agents reloading, or its
    // provider slow to answer): not a verdict either way.
    if (now.supported === 'later') return 'later';
    return (
      now.supported === true && sameStepEngine(now.engine, intent.stepEngine)
    );
  }

  /** The stepped run that owns `sessionId`, if one does. */
  private steppedRun(sessionId: string): NativeAutomationIntent | undefined {
    const intentId = this.sessionIntentId(sessionId);
    const intent = intentId
      ? this.options.existingLedger()?.readIntent(intentId)
      : undefined;
    return nativeIntent(intent) && automationRunIsStepped(intent)
      ? intent
      : undefined;
  }

  /**
   * #5869: what a Session's engine adapter answers from, for an adapter
   * that answers from a saved model provider. Undefined for a Session that
   * is not a stepped run's. Throws when it is one and its provider is not
   * the one the run started on.
   */
  async steppedModelProvider(
    sessionId: string,
  ): Promise<SteppedModelProvider | undefined> {
    let intent: NativeAutomationIntent | undefined;
    try {
      intent = this.steppedRun(sessionId);
    } catch {
      throw new SteppedEngineRefusedError(
        'the run that owns its Session could not be read',
      );
    }
    if (!intent) return undefined;
    // The same rule final admission applies: a stepped run whose stored
    // steps are not its rule's, a missing list included, is answered by
    // nothing. Saying "not a stepped run" here would hand its turn to the
    // adapter's own default client.
    if (!automationStepsIntact(intent))
      throw new SteppedEngineRefusedError(
        'the steps stored with its run are not the steps its rule states',
      );
    if (!intent.stepEngine)
      throw new SteppedEngineRefusedError(
        'its run recorded no engine to answer from',
      );
    return this.options.steppedEngine.modelProvider(
      intent.stepEngine,
      intent.action.agentId,
    );
  }

  /**
   * #5869: the checks every turn of a stepped run passes, when it is
   * accepted and again as it is handed to the provider: its Session is still
   * the conversation's current one, and the engine that Session runs on
   * still declares a ground for stepped rules. Returns why the turn is
   * refused, having failed the run with that reason; undefined when it may
   * be sent.
   */
  private stepTurnRefusal(intent: AutomationActionIntent): string | undefined {
    // Stepped status is decided before the mandate is trusted: the engine
    // record or the rule's own steps say so even when the mandate does not.
    if (!automationRunIsStepped(intent) || !intent.sessionId) return undefined;
    if (!automationStepsIntact(intent)) {
      this.failStep(intent, STEP_MANDATE_REASON, STEP_MANDATE_MESSAGE);
      return `${STEP_MANDATE_MESSAGE} Nothing was sent.`;
    }
    if (!this.stepEngineHolds(intent)) {
      this.failStep(intent, STEP_ENGINE_REASON, STEP_ENGINE_MESSAGE);
      return `${STEP_ENGINE_MESSAGE} Nothing was sent.`;
    }
    if (!this.sessionCurrent(intent)) {
      this.failStep(
        intent,
        STEP_SESSION_ENDED_REASON,
        STEP_SESSION_ENDED_MESSAGE,
      );
      return `${STEP_SESSION_ENDED_MESSAGE} Nothing was sent.`;
    }
    return undefined;
  }

  /**
   * #5869: whether nothing of the run is running or queued, judged from the
   * Session the run reserved, which is saved before any provider start.
   *
   * - No reserved Session: nothing was ever started.
   * - A reserved Session with a start or a send in flight, an engine still
   *   working, or a turn its event log started and has not ended: not quiet.
   * - Otherwise quiet, provided no inbox entry of the run is still to be
   *   sent. A run whose first start lost its result has no conversation yet,
   *   so no entry of it was ever submitted.
   *
   * The in-memory reads can only say "not quiet".
   */
  private sessionQuiescent(intent: AutomationActionIntent): boolean {
    const { sessionId, conversationId } = intent;
    if (!sessionId) return true;
    if (
      this.options.orchestration.hasActiveTurn(sessionId) ||
      this.options.orchestration.conversationArchiveBlocked(sessionId)
    )
      return false;
    const open = new Set<string>();
    for (const { payload } of this.options.eventStore.listEvents(sessionId)) {
      if (!payload.turnId) continue;
      if (payload.method === 'turn.started') open.add(payload.turnId);
      else if (canonicalTerminalOutcome(payload) !== undefined)
        open.delete(payload.turnId);
    }
    if (open.size > 0) return false;
    if (!conversationId) return true;
    const inbox = this.options.inbox();
    if (!inbox) return false;
    const amendments = intent.amendments?.length ?? 0;
    return [
      stepTurnKey(intent.intentId, intent.stepIndex ?? 0),
      ...(amendments > 0
        ? [amendmentTurnKey(intent.intentId, amendments)]
        : []),
    ].every((key) => {
      const state = inbox.entry(conversationId, key)?.state;
      return state !== 'queued' && state !== 'sending';
    });
  }

  /**
   * #5869: a stepped run whose handoff has an unknown outcome stays
   * `indeterminate`, and is never replayed, but it stops holding an
   * execution slot once its Session is quiet and has been for
   * {@link INDETERMINATE_QUIET_MS}. Nothing can start under the run after
   * that: an `indeterminate` run admits no automation turn.
   */
  private releaseQuietSlot(intentId: string): void {
    const ledger = this.options.ledger();
    const intent = ledger.readIntent(intentId);
    if (
      !nativeIntent(intent) ||
      !automationRunIsStepped(intent) ||
      intent.state !== 'indeterminate' ||
      intent.slotReleasedAt ||
      Date.now() - intent.updatedAt < INDETERMINATE_QUIET_MS ||
      !this.sessionQuiescent(intent)
    )
      return;
    if (!ledger.releaseIndeterminateSlot(intent.intentId, Date.now())) return;
    this.releaseKnown(intent.intentId);
    this.options.logger.warn(
      'Automation run with an unknown outcome no longer holds a slot; it stays unreplayed',
      { intentId: intent.intentId },
    );
  }

  /**
   * #5869: closes every open question an automation run wrote that is not
   * its run's open wait any more: the run settled, moved on, or is gone.
   * Settling a run never waits for this; it is retried here on every tick
   * until Task memory takes it. A question whose wait has a recorded answer
   * is answered with the choice's label, as the person who chose; any other
   * is retired with why the run ended.
   */
  private sweepStepQuestions(): void {
    let owed = false;
    try {
      const memory = this.options.eventStore.taskMemoryStore();
      for (const open of memory.listOpenAutomationQuestions()) {
        const mark = open.record.automation;
        if (!mark) continue;
        try {
          const intent = this.options.ledger().readIntent(mark.runId);
          if (intent?.state === 'waiting' && intent.wait?.id === mark.waitId)
            continue;
          const answer = intent?.stepAnswers?.find(
            (entry) => entry.waitId === mark.waitId,
          );
          const choice =
            intent &&
            answer &&
            automationStepChoice(intent, answer.stepIndex, answer.choiceId);
          const written = memory.writeAutomationQuestion({
            projectId: open.projectId,
            taskId: open.incarnation.taskId,
            taskCreatedAt: open.incarnation.taskCreatedAt,
            author:
              answer && choice
                ? { kind: 'person', principalId: answer.principalId }
                : open.record.author,
            key: open.record.key,
            mark,
            write:
              answer && choice
                ? { action: 'answer', text: choice.label }
                : {
                    action: 'retire',
                    reason:
                      intent?.revocation?.message ??
                      STEP_END_MESSAGES[intent?.reason ?? ''] ??
                      STEP_ENDED_MESSAGE,
                  },
          });
          if (written.kind !== 'recorded')
            throw new Error(`Task memory answered ${written.kind}`);
          this.questionsNotClosed.delete(open.record.key);
        } catch (error) {
          // Once per question, not once per tick.
          if (!this.questionsNotClosed.has(open.record.key))
            this.options.logger.warn(
              'Automation step question is still open; closing it is retried',
              {
                intentId: mark.runId,
                error: error instanceof Error ? error.message : 'unknown',
              },
            );
          this.questionsNotClosed.add(open.record.key);
          owed = true;
        }
      }
    } catch (error) {
      owed = true;
      this.options.logger.warn('Automation step questions could not be read', {
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
    this.questionsOwed = owed;
  }

  /**
   * #5869: ends a stepped run that is not waiting (`queued` or `running`
   * between its answer and its next step's turn) with a named reason, and
   * says so on its Session. Synchronous, so turn admission can call it.
   */
  private failStep(
    intent: AutomationActionIntent,
    reason: string,
    message: string,
  ): void {
    const ledger = this.options.ledger();
    const current = ledger.readIntent(intent.intentId);
    if (current?.state !== 'queued' && current?.state !== 'running') return;
    ledger.updateIntent(
      intent.intentId,
      { state: 'failed', reason },
      Date.now(),
    );
    this.releaseKnown(intent.intentId);
    if (intent.sessionId)
      try {
        this.options.orchestration.recordSessionBlocked({
          threadId: intent.sessionId,
          message,
        });
      } catch {
        /* The intent still carries the reason. */
      }
    void this.awaitReview(ledger.readIntent(intent.intentId) ?? intent);
  }

  /**
   * #5869: the wait's question, from the rule's own text, authored as the
   * run's Session. Idempotent: once written for this wait it is left as it
   * is. Its open state is what puts the Task in Needs you.
   */
  private openStepQuestion(intent: AutomationActionIntent): void {
    const wait = intent.wait;
    const ask = wait && automationSteps(intent)?.[wait.stepIndex]?.ask;
    if (!ask) return;
    try {
      const question = this.stepQuestion(intent);
      if (!question || question.record) return;
      // The run has one question slot. An earlier wait's question that is
      // still open (its answer could not be written then) is closed first.
      this.sweepStepQuestions();
      const written = question.write(question.session, { text: ask.question });
      if (written.kind !== 'recorded')
        this.options.logger.warn('Automation step question was not written', {
          intentId: intent.intentId,
          outcome: written.kind,
        });
    } catch (error) {
      this.options.logger.warn('Automation step question was not written', {
        intentId: intent.intentId,
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
  }

  /**
   * Shows the recorded choice on the Task: the open question is answered
   * with the choice's label, as the person who chose. Display only: the
   * ledger's answer, never this record, admits the next step.
   */
  private answerStepQuestion(intent: AutomationActionIntent): void {
    const wait = intent.wait;
    const choice =
      wait?.answer &&
      automationStepChoice(intent, wait.stepIndex, wait.answer.choiceId);
    if (!wait?.answer || !choice) return;
    try {
      this.openStepQuestion(intent);
      const question = this.stepQuestion(intent);
      if (question?.record?.state !== 'open') return;
      question.write(
        { kind: 'person', principalId: wait.answer.principalId },
        { action: 'answer', text: choice.label },
      );
    } catch (error) {
      this.options.logger.warn('Automation step answer was not shown', {
        intentId: intent.intentId,
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
  }

  /**
   * A wait that ends leaves no open question behind. Returns false only
   * when the question may still be open (Task memory could not be read or
   * written), so the caller can try again.
   */
  private retireStepQuestion(
    intent: AutomationActionIntent,
    reason: string,
  ): boolean {
    try {
      const question = this.stepQuestion(intent);
      if (question?.record?.state !== 'open') return true;
      return (
        question.write(question.session, { action: 'retire', reason }).kind ===
        'recorded'
      );
    } catch (error) {
      this.options.logger.warn('Automation step question was not retired', {
        intentId: intent.intentId,
        error: error instanceof Error ? error.message : 'unknown',
      });
      return false;
    }
  }

  /**
   * Ends a waiting run. The ledger settles it whatever Task memory does:
   * closing the question is tried here, and when that fails the run is
   * settled all the same and `sweepStepQuestions` closes the question on a
   * later tick.
   */
  private async endWaiting(
    intent: AutomationActionIntent,
    end: Readonly<{
      state: 'completed' | 'failed' | 'stopped';
      reason: string;
      message: string;
      /** Also say so on the Session, which shows in Needs you. */
      blocked?: true;
    }>,
  ): Promise<void> {
    const ledger = this.options.ledger();
    if (!this.retireStepQuestion(intent, end.message))
      this.questionsOwed = true;
    if (
      !ledger.endStepWait(
        intent.intentId,
        { state: end.state, reason: end.reason },
        Date.now(),
      )
    )
      return;
    this.releaseKnown(intent.intentId);
    if (end.blocked && intent.sessionId)
      try {
        this.options.orchestration.recordSessionBlocked({
          threadId: intent.sessionId,
          message: end.message,
        });
      } catch {
        /* The intent still carries the reason. */
      }
    await this.awaitReview(ledger.readIntent(intent.intentId) ?? intent);
  }

  private waitingBudgetSpent(intent: AutomationActionIntent): boolean {
    if (
      !nativeIntent(intent) ||
      !intent.wait ||
      !intent.sessionId ||
      intent.deadlineAt === undefined
    )
      return false;
    return this.supervisor.budgetReached(
      {
        sessionId: intent.sessionId,
        initialTurnId: intent.firstTurnId ?? intent.turnId,
        deadlineAt: intent.deadlineAt,
        limits: intent.action.budget,
      },
      Date.parse(intent.wait.openedAt),
    );
  }

  /**
   * #5869: one pass over a waiting run. Nothing is armed and no turn is
   * sent here except, once, the next step's, and only after the ledger
   * holds a person's `continue`. Every write is idempotent, so a restart
   * or a repeated tick at any point resumes exactly where it stopped.
   */
  private async advanceWaiting(intent: AutomationActionIntent): Promise<void> {
    const ledger = this.options.ledger();
    intent = ledger.readIntent(intent.intentId) ?? intent;
    const wait = intent.wait;
    if (!nativeIntent(intent) || intent.state !== 'waiting' || !wait) return;
    this.holdWaiting(intent);
    // #5869: the question and the choices are read from the stored mandate.
    // If its steps are not exactly the rule's, nothing is asked or sent.
    if (!automationStepsIntact(intent)) {
      await this.endWaiting(intent, {
        state: 'failed',
        reason: STEP_MANDATE_REASON,
        message: STEP_MANDATE_MESSAGE,
        blocked: true,
      });
      return;
    }
    if (intent.personTakeoverAt) {
      await this.endWaiting(intent, {
        state: 'stopped',
        reason: STEP_TAKEOVER_REASON,
        message: STEP_TAKEOVER_MESSAGE,
      });
      return;
    }
    const authority = this.authority(intent);
    if (authority.kind !== 'current') {
      // A revocation says why on the Session and blocks the Task, once.
      if (authority.kind === 'revoked')
        await this.recordRevocation(intent, authority.cause);
      await this.endWaiting(intent, {
        state: 'failed',
        reason:
          authority.kind === 'stopped' ? authority.reason : 'policy_changed',
        message:
          ledger.readIntent(intent.intentId)?.revocation?.message ??
          STEP_AUTHORITY_MESSAGE,
      });
      return;
    }
    // An amendment adopted just now changes the action, never the wait.
    intent = ledger.readIntent(intent.intentId) ?? intent;
    // The ceiling counts from when the wait opened, whatever happened since:
    // an answer that could not be acted on (no free slot) does not stop it.
    if (
      Date.now() - Date.parse(wait.openedAt) >=
      AUTOMATION_EXECUTION_LIMITS.stepWaitCeilingMs
    ) {
      await this.endWaiting(intent, {
        state: 'failed',
        reason: STEP_WAIT_CEILING_REASON,
        message: wait.answer
          ? STEP_WAIT_HELD_MESSAGE
          : STEP_WAIT_CEILING_MESSAGE,
        blocked: true,
      });
      return;
    }
    const answer = wait.answer;
    if (answer) {
      this.answerStepQuestion(intent);
      if (
        automationStepChoice(intent, wait.stepIndex, answer.choiceId)?.next !==
        'continue'
      ) {
        await this.endWaiting(intent, {
          state: 'completed',
          reason: STEP_STOP_REASON,
          message: STEP_STOP_MESSAGE,
        });
        return;
      }
    }
    // A budget edit can exhaust a run while its question is open or a
    // recorded Continue is waiting for a slot.
    if (this.waitingBudgetSpent(intent)) {
      await this.endWaiting(intent, {
        state: 'failed',
        reason: STEP_BUDGET_REASON,
        message: STEP_BUDGET_MESSAGE,
        blocked: true,
      });
      return;
    }
    if (!answer) {
      // The crash point between recording the wait and writing its question.
      this.openStepQuestion(intent);
      return;
    }
    // A step never continues in a successor Session. The same is checked
    // again when the step's entry is placed and when its turn is handed to
    // the provider.
    if (!intent.sessionId || !this.sessionCurrent(intent)) {
      await this.endWaiting(intent, {
        state: 'failed',
        reason: STEP_SESSION_ENDED_REASON,
        message: STEP_SESSION_ENDED_MESSAGE,
        blocked: true,
      });
      return;
    }
    // The engine must still qualify and be the one the run started on. It
    // is asked again when the step's turn is placed and accepted, and as it
    // is handed to the provider.
    const engine = await this.stepEngineStill(intent);
    // Not resolvable just now: the answer stays recorded and the next tick
    // asks again. The wait's ceiling still ends it.
    if (engine === 'later') return;
    if (!engine) {
      await this.endWaiting(intent, {
        state: 'failed',
        reason: STEP_ENGINE_REASON,
        message: STEP_ENGINE_MESSAGE,
        blocked: true,
      });
      return;
    }
    if (!this.options.inbox()) return;
    // The checks above took time. The ledger rechecks this wait and its
    // ceiling in the transaction that would queue the step.
    const resumed = ledger.resumeStep(
      intent.intentId,
      () => Date.now(),
      wait.id,
    );
    if (resumed.kind === 'expired') {
      await this.endWaiting(intent, {
        state: 'failed',
        reason: STEP_WAIT_CEILING_REASON,
        message: STEP_WAIT_HELD_MESSAGE,
        blocked: true,
      });
      return;
    }
    if (resumed.kind !== 'resumed') return;
    this.waiting.delete(intent.intentId);
    this.arm(resumed.intent);
    if (this.supervisor.limitReached(intent.sessionId)) {
      await this.failBeforeNextStep(resumed.intent);
      return;
    }
    this.submit(resumed.intent);
  }

  async answerStep(input: {
    intentId: string;
    waitId: string;
    choiceId: string;
    principalId?: string;
    reviewerId?: string;
  }): Promise<AutomationStepAnswerOutcome> {
    if (this.closed || this.options.hosted || !this.stepsEnabled())
      return { kind: 'preview-disabled' };
    const ledger = this.options.ledger();
    const waiting = ledger.readIntent(input.intentId);
    if (!nativeIntent(waiting))
      return { kind: input.principalId ? 'not-found' : 'reviewer-required' };
    const reviewer =
      waiting.action.kind === 'dispatch-task'
        ? waiting.action.responsibility?.reviewer
        : undefined;
    const actor = reviewer ? input.reviewerId : input.principalId;
    if (!actor || (reviewer && actor !== reviewer.principalId))
      return { kind: 'reviewer-required' };
    if (waiting.state !== 'waiting')
      return { kind: waiting.personTakeoverAt ? 'taken-over' : 'not-waiting' };
    // The run's authority as it is now: an answer after a revocation ends
    // the wait and is refused, whatever the wait still looked like.
    let current: boolean;
    try {
      current =
        !waiting.personTakeoverAt &&
        automationStepsIntact(waiting) &&
        this.authority(waiting).kind === 'current' &&
        // The authority check may have just adopted a smaller budget.
        (waiting.wait?.answer !== undefined ||
          !this.waitingBudgetSpent(
            ledger.readIntent(input.intentId) ?? waiting,
          ));
    } catch {
      return { kind: 'unavailable' };
    }
    if (!current) {
      await this.advanceWaiting(waiting);
      return { kind: waiting.personTakeoverAt ? 'taken-over' : 'not-waiting' };
    }
    const outcome = ledger.answerStep(
      input.intentId,
      {
        waitId: input.waitId,
        choiceId: input.choiceId,
        principalId: actor,
      },
      Date.now(),
    );
    if (outcome.kind !== 'answered') return { kind: outcome.kind };
    const stepIndex = outcome.intent.wait?.stepIndex ?? 0;
    // Apply it now. The ledger holds the answer, so a tick finishes
    // whatever this pass could not.
    try {
      await this.advanceWaiting(outcome.intent);
    } catch (error) {
      this.options.logger.warn('Automation step answer is not applied yet', {
        intentId: input.intentId,
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
    return {
      kind: 'answered',
      result: {
        runId: input.intentId,
        waitId: input.waitId,
        stepIndex,
        choiceId: outcome.choice.id,
        next: outcome.choice.next,
      },
    };
  }

  /** The time the action's Session has waited on a person, while supervised. */
  private personWait(intent: AutomationActionIntent) {
    return intent.sessionId
      ? this.supervisor.personWait(intent.sessionId)
      : undefined;
  }

  /**
   * The wall budget measures time the Agent could work: the deadline moves
   * later by the time spent waiting on a person, and does not pass while a
   * request is open.
   */
  private deadlinePassed(intent: AutomationActionIntent): boolean {
    if (intent.deadlineAt === undefined) return false;
    const wait = this.personWait(intent);
    if (wait?.waitingSince !== undefined) return false;
    return Date.now() >= intent.deadlineAt + (wait?.waitedMs ?? 0);
  }

  /**
   * No one answered the action's requests within
   * {@link AUTOMATION_PERSON_WAIT_CEILING_MS} in total: the turn is
   * interrupted with its own reason (not the budget, not a person's Stop),
   * and the Session says why in Needs you.
   */
  private async stopForPersonWait(sessionId: string): Promise<void> {
    const intentId = this.sessionIntents.get(sessionId);
    const ledger = this.options.ledger();
    const intent = intentId ? ledger.readIntent(intentId) : undefined;
    if (
      intent &&
      !intent.personTakeoverAt &&
      intent.reason !== PERSON_WAIT_REASON
    ) {
      ledger.updateIntent(
        intent.intentId,
        { reason: PERSON_WAIT_REASON },
        Date.now(),
      );
      try {
        this.options.orchestration.recordSessionBlocked({
          threadId: sessionId,
          message: PERSON_WAIT_MESSAGE,
        });
      } catch {
        /* The intent still carries the reason. */
      }
    }
    await this.options.orchestration
      .interruptTurn(sessionId)
      .catch(() => undefined);
  }

  close(): void {
    this.closed = true;
    for (const controller of this.active.values()) controller.abort();
    this.active.clear();
    this.sessionIntents.clear();
    this.supervisor.close();
  }
}
