import type { FlowConsoleGateProjection } from '@kontourai/flow';
import type { EngineId } from '@kontourai/station-contracts/agent-identity';
import {
  type AccessTokensWaitingAttentionItem,
  type AttentionItem,
  type AttentionProjection,
  type AttentionSourceUnavailable,
  AUTOMATIONS_NOT_RUNNING,
  type AutomationStoppedAttentionItem,
  type AutomationsHeldAttentionItem,
  canMarkAttentionItemDone,
  type DeviceOwnerAttentionItem,
  type DevicePairingAttentionItem,
  type FollowUpDueAttentionItem,
  type GateExceptionAttentionItem,
  type GateReviewAttentionItem,
  isAcknowledgeableAttentionKind,
  isEngineRequest,
  isPendingAttentionItem,
  isStandingAttentionKind,
  type LoginOwnerAttentionItem,
  type MessageDeliveryAttentionItem,
  type NoticeAttentionItem,
  needsYou,
  type PluginLifecycleProposalAttentionItem,
  type ProposedChangeAttentionItem,
  type PullRequestFeedbackAttentionItem,
  parseAttentionSnoozeUntil,
  type SessionFailedAttentionItem,
  type SetupIncompleteAttentionItem,
  type TaskQuestionAttentionItem,
  taskWorkKey,
  type WaitingTokenToKeep,
} from '@kontourai/station-contracts/attention';
import {
  eventRequestInstance,
  gateExceptionInstance,
  gateReviewInstance,
  noticeRequestInstance,
  pairingRequestInstance,
  peerRequestInstance,
  pluginProposalInstance,
  proposedChangeInstance,
  registryRequestInstance,
  toolRequestInstance,
} from '@kontourai/station-contracts/attention-request-instance';
import { UNTITLED_CHAT_TITLE } from '@kontourai/station-contracts/conversation-title';
import {
  type DevicePairingRequest,
  unchosenApprovalScope,
} from '@kontourai/station-contracts/environment-security';
import { projectReviewLayoutHref } from '@kontourai/station-contracts/layout';
import {
  type Notification,
  notificationSessionHref,
  publishedNotificationApprovalDecisions,
} from '@kontourai/station-contracts/notification';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import type { PersonalAccessToken } from '@kontourai/station-contracts/personal-tokens';
import { pluginProposalHref } from '@kontourai/station-contracts/plugin';
import { ENGINE_SIGN_IN_REQUIRED_CODE } from '@kontourai/station-contracts/provider';
import type { RequestOpenedEvent } from '@kontourai/station-contracts/runtime-events';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import {
  INTERRUPTION_SENTENCES,
  type InterruptedWork,
  isRecordedInterruption,
  SESSION_STATUS_WORDS,
  type SessionAwaitingVia,
  sessionAttentionDisposition,
} from '@kontourai/station-contracts/session-attention';
import {
  foldedSessionLifecycleState,
  isSessionLifecycleStateAtRest,
} from '@kontourai/station-contracts/session-lifecycle';
import {
  activityDeepLink,
  INBOX_PATH,
} from '@kontourai/station-contracts/surface-deep-link';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import {
  type TaskMemoryRecord,
  taskQuestionTarget,
} from '@kontourai/station-contracts/task-memory';
import {
  isHostedSessionReadAuthority,
  type SessionReadAuthority,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import {
  attentionGateScanDuration,
  attentionProjectionLoads,
  attentionProjectionResults,
  attentionRequestEvidenceScanDuration,
} from '../../telemetry/metrics.js';
import { createLogger } from '../../utils/logger.js';
import type { ApprovalRegistry } from '../approvals/approval-registry.js';
import { FeaturePreviewDisabledError } from '../feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../feature-previews/feature-preview-registry.js';
import type {
  FlowRunService,
  FlowRunStatus,
} from '../flow/flow-run-service.js';
import {
  type StoppedFlowRun,
  stoppedFlowRunAttention,
} from '../flow/stopped-flow-runs.js';
import { isOperatorOwner } from '../identity/operator-owner.js';
import { resolveNotificationOpenHref } from '../notifications/notification-deep-link.js';
import type { NotificationService } from '../notifications/notification-service.js';
import { CHAT_COMMANDS_PATH } from '../orchestration/chat-command-access.js';
import {
  type ConversationAcknowledgementStore,
  conversationAcknowledgementKey,
} from '../orchestration/conversation-acknowledgement-store.js';
import {
  collectOpenRequests,
  OPEN_REQUEST_EVENT_METHODS,
} from '../orchestration/open-requests.js';
import type { OrchestrationService } from '../orchestration/orchestration-service.js';
import {
  attentionRequestReference,
  inputRequestReference,
} from '../orchestration/request-inspection.js';
import {
  displayRequestMultilineText,
  displayRequestText,
  MAX_DESCRIPTION_LENGTH,
  presentOpenRequest,
  presentQuestion,
  truncateRequestText as truncate,
} from '../orchestration/request-presentation.js';
import type { NotSentMessages } from '../orchestration/thread-inbox.js';
import {
  type PluginLifecycleProposalService,
  resolvePluginProposalSource,
} from '../plugins/plugin-lifecycle-proposals.js';
import { ToolLibraryService } from '../plugins/tool-library-service.js';
import {
  PULL_REQUEST_FEEDBACK_NOTIFICATION_SOURCE,
  type PullRequestFeedbackAttentionSource,
  pullRequestFeedbackAttentionCopy,
  pullRequestFeedbackAttentionId,
  pullRequestFeedbackNoticeTag,
} from '../pull-requests/pull-request-feedback-attention.js';
import { DEVICE_PAIRING_NOTIFICATION_SOURCE } from '../ssh/device-pairing-notifications.js';
import {
  entrySnoozeKey,
  type PersonalSnoozes,
  type SnoozeSubject,
} from './personal-snoozes.js';
import type { ProposedChangeService } from './proposed-change-service.js';
import type { DueFollowUp } from './work-follow-up.js';

/** The Station page's People section, where tokens are kept or revoked. */
const PEOPLE_PATH = '/station/people';
const DEVICES_PATH = '/station/devices';
const logger = createLogger({ name: 'attention-projection' });

const ACTIVE_NOTIFICATION_STATUSES = ['delivered', 'pending'];

/** Bound the cost of readSessionFlowRun (it reads session events) across reads. */
const FLOW_RUN_CACHE_TTL_MS = 5_000;

const OPEN_REQUEST_EVENTS = {
  eventMethods: OPEN_REQUEST_EVENT_METHODS,
} as const;

/** See `AttentionProjectionService.gateReviewCache` (#2064 review LOW-4). */
const GATE_REVIEW_CACHE_TTL_MS = 5_000;
/** See `AttentionProjectionService.stoppedFlowRunCache`. */
const STOPPED_FLOW_RUN_CACHE_TTL_MS = 10_000;

type FlowRunBinding = {
  runId: string;
  definitionId: string;
  cwd: string;
  run: FlowRunStatus;
} | null;

/**
 * #2064 (D4): the subset of `SurveyFlowReviewService`'s queue item this
 * projection reads. Structural rather than an import of the service's own
 * type so the projection depends on the SHAPE it consumes, not on Survey's
 * review-workbench types transitively — and so a fixture cannot be a
 * different thing that happens to typecheck.
 */
export interface PausedGateReviewSource {
  readonly reviewSessionRef: string;
  readonly projectSlug: string;
  readonly workflowSubjectRef: string;
  readonly sessionName: string;
  readonly updatedAt: string;
  /**
   * #2064 review MED-2: items with no recorded decision — the continuation
   * precondition itself, counted at the source by
   * `SurveyFlowReviewService`'s `pendingDecisionCount`. Deliberately NOT
   * `summary.unresolved`, which buckets an undecided `escalated` item under
   * `escalated` and an undecided `resolved` item under `accepted`; a gate
   * whose remaining items are all escalated blocked the run while reporting
   * `unresolved: 0`, and projected nothing.
   */
  readonly pendingDecisions: number;
}

/**
 * #2064 review (c): a project whose review sessions could not be read
 * contributes no gate items, and "no gate items" must never be silently
 * "could not read" — the same partial-source honesty the Review page already
 * renders. Carried on the projection so the inbox says so from the SAME read
 * its counts came from, rather than a second fetch that could disagree about
 * which projects were covered.
 */
export interface PausedGateReviewAggregate {
  readonly items: readonly PausedGateReviewSource[];
  readonly unavailableProjects: readonly {
    readonly projectSlug: string;
    readonly reason: string;
  }[];
}

/**
 * Read-only projection over the existing notification, orchestration, and
 * Flow run/console stores. A concrete request takes precedence over its
 * coarser lifecycle state; mutation remains with the source service —
 * gate items resolve through Flow's own `/api/projects/:slug/flow/runs`
 * evaluate/exception routes, never through this projection.
 */
/** An automation that stops at a tool nobody is there to allow. */
export interface StoppedAutomation {
  jobName: string;
  jobId?: string;
  /** What people call it. */
  label: string;
  at: string;
  reason: string;
  runId: string;
}

/**
 * None while the scheduler can't be read: an approval somebody is waiting on
 * must not disappear with it, and the Automations page says what is wrong.
 */
async function readableStoppedAutomations(
  read: (() => Promise<readonly StoppedAutomation[]>) | undefined,
): Promise<readonly StoppedAutomation[]> {
  if (!read) return [];
  try {
    return await read();
  } catch (error) {
    logger.warn('Stopped automations could not be read for Needs you', {
      error,
    });
    return [];
  }
}

/** None while Task memory can't be read, for the same reason. */
async function readableTaskQuestions(
  read: (() => Promise<readonly OpenTaskQuestion[]>) | undefined,
): Promise<readonly OpenTaskQuestion[]> {
  if (!read) return [];
  try {
    return await read();
  } catch (error) {
    logger.warn('Task questions could not be read for Needs you', { error });
    return [];
  }
}

/** None while the messages can't be read, for the same reason. */
function readableNotSentMessages(
  read: (() => readonly NotSentMessages[]) | undefined,
): readonly NotSentMessages[] {
  if (!read) return [];
  try {
    return read();
  } catch (error) {
    logger.warn('Unsent messages could not be read for Needs you', { error });
    return [];
  }
}

function stoppedAutomationItem(
  stopped: StoppedAutomation,
): AutomationStoppedAttentionItem {
  return {
    id: `automation-stopped:${stopped.jobId ?? stopped.jobName}`,
    kind: 'automation-stopped',
    title: stopped.label,
    body: stopped.reason,
    createdAt: stopped.at,
    updatedAt: stopped.at,
    source: {
      jobName: stopped.jobName,
      ...(stopped.jobId ? { jobId: stopped.jobId } : {}),
    },
    openHref: `/automations?job=${encodeURIComponent(stopped.jobName)}&run=${encodeURIComponent(stopped.runId)}`,
  };
}

/** Listed only while it is true, so it leaves by itself once they run again. */
function automationsStandStillItem(since: string): NoticeAttentionItem {
  return {
    id: 'automations-not-running',
    kind: 'notice',
    title: "Automations aren't running",
    body: 'Nothing scheduled starts until they run again.',
    createdAt: since,
    updatedAt: since,
    source: { kind: AUTOMATIONS_NOT_RUNNING },
    openHref: '/automations',
  };
}

/** A question an agent left open on a Task, for a person who may answer it. */
export interface OpenTaskQuestion {
  task: Pick<TaskRecord, 'id' | 'title' | 'createdAt' | 'sessionId'>;
  projectSlug?: string;
  record: Pick<TaskMemoryRecord, 'key' | 'version' | 'text' | 'createdAt'>;
}

function taskQuestionItem({
  task,
  projectSlug,
  record,
}: OpenTaskQuestion): TaskQuestionAttentionItem {
  const target = taskQuestionTarget(task.createdAt, record);
  return {
    id: `task-question:${task.id}:${target}`,
    kind: 'task-question',
    title: task.title,
    body: record.text,
    createdAt: record.createdAt,
    updatedAt: record.createdAt,
    ...(projectSlug ? { projectSlug } : {}),
    ...(task.sessionId ? { sessionId: task.sessionId } : {}),
    source: { taskId: task.id, key: record.key, version: record.version },
    openHref: `/tasks/${encodeURIComponent(task.id)}?taskView=plan&taskQuestion=${encodeURIComponent(target)}`,
  };
}
type PairingDecisionFor = (request: {
  kind: 'device' | 'delegation';
  scope: string;
  requireAccountBinding?: boolean;
  pairingRequest?: DevicePairingRequest;
}) => {
  approve: boolean;
  deny: boolean;
  numberEntry?: 'here' | 'passkey-page';
  mayShareLoad?: true;
  deviceOwner?: DevicePairingRequest['deviceOwner'];
  ownDeviceActsAsOwner?: true;
  ownerHostLogin?: true;
};

/** Null where this reader has no Session of that conversation to open. */
function messageDeliveryItem(
  messages: NotSentMessages,
  sessions: readonly OrchestrationSessionSummary[],
): MessageDeliveryAttentionItem | null {
  const ofChat = sessions.filter(
    (session) =>
      (session.conversationId ?? session.threadId) === messages.conversationId,
  );
  const session =
    ofChat.find(({ threadId, currentSessionId }) =>
      currentSessionId ? threadId === currentSessionId : true,
    ) ?? ofChat[0];
  if (!session) return null;
  const projectSlug = sessionProjectSlug(session);
  const title = session.displayTitle?.trim();
  return {
    id: `message-delivery:${messages.conversationId}`,
    kind: 'message-delivery',
    title: title
      ? truncate(title, MAX_SESSION_TITLE_LENGTH)
      : UNTITLED_CHAT_TITLE,
    createdAt: messages.firstAt,
    updatedAt: messages.lastAt,
    sessionId: session.threadId,
    conversationId: messages.conversationId,
    ...(projectSlug ? { projectSlug } : {}),
    count: messages.clientTurnIds.length,
    notSent: messages.clientTurnIds.length,
    source: {
      threadId: session.threadId,
      clientTurnIds: messages.clientTurnIds,
    },
    openHref: sessionOpenHref(session),
  };
}

export class AttentionProjectionService {
  private readonly flowRunCache = new Map<
    string,
    { binding: FlowRunBinding; expiresAt: number }
  >();

  /**
   * Bound the cost of resolving the thread's currently-open `request.opened`
   * events (archive#1185) — `readSession` reads session events, same
   * rationale as `flowRunCache` above. Caches every still-open request on
   * the thread (keyed by `requestId`), not just the latest one, because both
   * `projectLifecycle` (wants the latest) and `projectApproval` (wants one
   * specific request, matched by id — archive#1185 fix round, Ask #4
   * convergence) read from the same underlying event replay.
   */
  private readonly openRequestsCache = new Map<
    string,
    {
      requests: Map<string, RequestOpenedEvent>;
      expiresAt: number;
    }
  >();

  /**
   * #2064 review LOW-4: bound the cost of the Survey aggregate across reads.
   *
   * `/api/attention` polls every 10s per connected client, and the aggregate
   * walks every project's workspace and replays every review session — plus
   * it warns once per unreadable project, so a single broken workspace
   * produced a log line every 10s per client forever. Same mechanism and the
   * same 5s TTL as `flowRunCache` above, and the same accepted cost: a
   * decision recorded in the workbench can take up to one TTL to leave the
   * inbox.
   */
  private gateReviewCache?: {
    aggregate: PausedGateReviewAggregate;
    expiresAt: number;
  };

  /**
   * Reading a Project's runs opens each run's files, and every client polls
   * this list, so all readers share one read. A decision made in this Station
   * ends it at once; one made by another tool shows after at most one TTL.
   */
  private stoppedFlowRunCache?: {
    runs: Promise<StoppedFlowRun[]>;
    decisionCount: number | undefined;
    expiresAt: number;
  };

  /**
   * Once the sign-in works again, a chat it had stopped needs nobody: the
   * person writes on. One that stopped in the middle of a job does, or that
   * job is lost quietly.
   */
  private afterSignIn(
    item: AttentionItem | null,
    sessionsById: ReadonlyMap<string, OrchestrationSessionSummary>,
  ): AttentionItem | null {
    if (
      item?.kind !== 'session-failed' ||
      item.failureCode !== ENGINE_SIGN_IN_REQUIRED_CODE
    )
      return item;
    const session = sessionsById.get(item.source.threadId);
    const since = session && this.sources.signInWorkingSince?.(session);
    if (!since || since < item.updatedAt) return item;
    if (!this.sources.errorCutOffWork?.(session.threadId)) return null;
    const { failureCode: _signIn, ...rest } = item;
    return {
      ...rest,
      body: 'It stopped halfway when the sign-in expired. Open the chat to go on.',
    };
  }

  /** Engines the person connected share one provider: name the one refused. */
  private onItsEngine(item: AttentionItem | null): AttentionItem | null {
    if (
      item?.kind !== 'session-failed' ||
      item.engine !== 'acp' ||
      item.failureCode !== ENGINE_SIGN_IN_REQUIRED_CODE
    )
      return item;
    const engine = this.sources.connectedEngine?.(item.source.threadId);
    return engine
      ? { ...item, engine: engine.id, engineName: engine.name }
      : item;
  }

  /** No agent can work on this engine until the person signs it in again. */
  private withSignInNeeded(item: AttentionItem): AttentionItem {
    if (
      item.kind !== 'session-failed' ||
      item.engine === undefined ||
      item.failureCode !== ENGINE_SIGN_IN_REQUIRED_CODE
    )
      return item;
    // Nothing is known about a connected engine's refusal after a restart.
    const refused = item.engineName
      ? this.sources.connectedEngine?.(item.source.threadId)?.signInRefused
      : item.engine !== 'acp';
    return refused ? { ...item, signInNeeded: true } : item;
  }

  /**
   * When the CURRENT setup requirement was first observed (#1536 review M2).
   * Reset when the requirement resolves or changes, so "since when" is a fact
   * about this requirement and not about this process's uptime.
   */
  private setupRequirementFirstObserved?: { identity: string; at: string };
  private heldAutomationsFirstObserved?: { identity: string; at: string };
  private readonly openLoginsFirstObserved = new Map<string, string>();
  private accessTokensFirstObserved?: { identity: string; at: string };

  constructor(
    private readonly notificationService: Pick<NotificationService, 'list'>,
    private readonly orchestrationService: Pick<
      OrchestrationService,
      'listSessionReadModel' | 'readSessionFlowRun' | 'readSession'
    > &
      Partial<
        Pick<
          OrchestrationService,
          'canUserReadSession' | 'sessionHasNamedOwner'
        >
      >,
    private readonly flowRunService: Pick<FlowRunService, 'getRunConsole'> &
      Partial<Pick<FlowRunService, 'decisionCount'>>,
    /**
     * Registry-backed approval liveness oracle. Optional so every existing
     * caller/test that predates orphan expiry keeps compiling; when absent,
     * registry-kind approvals are treated as live (unchanged behavior).
     */
    private readonly approvalRegistry?: Pick<
      ApprovalRegistry,
      'has' | 'canRead'
    >,
    /**
     * archive#1914: durable per-item acknowledgement for a `kind` that is
     * derived on every read and therefore has no stored record a
     * `DELETE /notifications/:id` could ever reach — see
     * `SessionFailedAttentionItem`'s doc for why `session-failed` needs this
     * and `provider_absent`-style terminality suppression cannot fully
     * replace it (a live, unhopeless failure the user has already SEEN still
     * needs a way to stop counting). Reuses
     * `FileConversationAcknowledgementStore` (`conversation-acknowledgements.json`)
     * rather than a new store — the shape (user id -> item id -> the
     * version acknowledged) is exactly what that store already persists for
     * the conversation inventory. Optional so every existing caller/test
     * that predates this field keeps compiling with acknowledgement simply
     * unavailable (every item counts, same as today).
     */
    private readonly acknowledgementStore?: Pick<
      ConversationAcknowledgementStore,
      'getMany' | 'acknowledge' | 'isOwnerDevice'
    >,
    /**
     * The user id of the personal read authority used when a caller passes
     * none. Acknowledgements are not keyed by it: every read and write goes
     * through `conversationAcknowledgementKey`, the inventory's key.
     */
    private readonly getUserId: () => string = () => 'default',
    /**
     * #765 D5: pending inbound device-pairing requests, resolved per read
     * for the same reason `DevicePairingNotificationProvider` resolves its
     * source per poll — the pairing service is created when the environment
     * initialises, and its accessor throws before then. Optional so every
     * existing caller/test keeps compiling with pairing attention simply
     * unavailable.
     */
    private readonly resolvePairingRequests?: () => {
      listRequests(): DevicePairingRequest[];
    } | null,
    /**
     * #1536 D8: whether Station's own Agent can run right now, and why not.
     *
     * Deliberately injected rather than derived here: the answer comes from
     * `createStationEngineAvailabilityReader`, the one reader the New Chat
     * picker's Station row, `/api/boot`'s catalog and `/chat`'s 409 all go
     * through, on live app config and live provider connections. A projection
     * that re-derived it from its own read of the connections would be a
     * second rule with a delay on it. The caller hands back `null` when the
     * Agent resolves, or the requirement's own sentence when it does not.
     * Optional so every existing caller/test keeps compiling with setup
     * attention simply unavailable.
     */
    private readonly readStationSetupRequirement?: () => Promise<{
      agentSlug: string;
      /** The Agent's own display name, so the row is not a slug (#3139). */
      agentName: string;
      reason: string;
    } | null>,
    /**
     * #2064 (D4): pending proposed changes, read through the SAME
     * `ProposedChangeService.list` call `/review-queue` makes — never a
     * second store or a cached count. A decision taken on either surface
     * (or by the CLI) stops projecting on the next read because the source
     * is the source, not a mirror.
     *
     * Optional so every existing caller/test keeps compiling with
     * proposed-change attention simply unavailable.
     */
    private readonly proposedChanges?: Pick<
      ProposedChangeService,
      'list'
    > | null,
    /**
     * #2064 (D4): paused Survey/Flow gate review sessions, from the same
     * `SurveyFlowReviewService` aggregate `/review-queue` reads. A thunk
     * rather than the service itself because the aggregate needs the live
     * project inventory, which the composition root owns; this projection
     * has no project service of its own and must not grow one.
     *
     * Optional for the same reason as above.
     */
    private readonly listGateReviews?: () => Promise<PausedGateReviewAggregate>,
    /**
     * #2323 S5: open plugin lifecycle proposals, read through the store's own
     * `listOpen` on every projection — completing or dismissing one stops it
     * projecting on the next read. Optional so every existing caller/test
     * keeps compiling with proposal attention simply unavailable.
     */
    private readonly pluginProposals?: Pick<
      PluginLifecycleProposalService,
      'listOpen'
    > | null,
    private readonly toolLibrary?: Pick<ToolLibraryService, 'requests'>,
    private readonly snoozing?: {
      store: PersonalSnoozes;
      preview: FeaturePreviewSelector;
      now?: () => number;
    },
    private readonly sources: {
      /**
       * Pull request agent feedback that needs a person: paused, or waiting
       * on a stopped agent. Absent (hosted, or not composed) projects none.
       */
      pullRequestFeedback?: {
        attentionSources(): readonly PullRequestFeedbackAttentionSource[];
      };
      /** Every automation, as its list reads it. Absent (hosted): none. */
      automations?: () => Promise<readonly SchedulerJob[]>;
      /** Access tokens that wait for the owner. Absent (hosted): none. */
      accessTokensWaiting?: () => readonly PersonalAccessToken[];
      /**
       * Whether nobody has said yet whose a recorded id is (Station's own
       * rule, `isOpenPrincipalId`): an open sign-in, a device under one, also
       * deleted, or a phone that waits for "This is my device".
       */
      openPrincipal?: (principalId: string) => boolean;
      /** The sign-in a device came under, also once it is deleted. */
      loginOfDevice?: (deviceId: string) => string | undefined;
      /** The name of the device that made a token, while it is known. */
      tokenMaker?: (tokenId: string) => string | undefined;
      /** Tailscale logins nobody has answered for. Absent (hosted): none. */
      openLogins?: () => readonly string[];
      /**
       * The owner's devices that wait for "This is my device"
       * (`ownerConfirmation`, not revoked). Absent (hosted): none.
       */
      waitingDevices?: () => readonly {
        /** It was last used over Tailscale, though no sign-in is on record. */
        lastUsedOverTailscale?: true;
        approvedBy?: string;
        scope: string;
        id: string;
        name: string;
        /** When it was paired: the entry's time, the same after a restart. */
        since: number;
      }[];
      ownLogin?: () => string | undefined;
      /**
       * Flow runs that are out of attempts, over the live project inventory
       * the composition root owns. Every Project's: {@link
       * AttentionProjectionService.projectStoppedFlowRuns} filters by reader.
       */
      stoppedFlowRuns?: () => Promise<StoppedFlowRun[]>;
      /** Since when the sign-in a chat runs on works again after a refusal. */
      signInWorkingSince?: (chat: {
        provider: EngineId;
        threadId: string;
      }) => string | undefined;
      /** The connected engine a chat runs on, and whether it refuses now. */
      connectedEngine?: (
        threadId: string,
      ) => { id: string; name: string; signInRefused: boolean } | undefined;
      /** Whether the turn a chat's latest error ended had used a tool. */
      errorCutOffWork?: (threadId: string) => boolean;
      /** When this Station began to count failures; absent counts them all. */
      failuresSince?: () => string;
    } = {},
  ) {}

  private projectDueFollowUps(
    read: (() => readonly DueFollowUp[]) | undefined,
  ): FollowUpDueAttentionItem[] {
    let due: readonly DueFollowUp[];
    try {
      due = read?.() ?? [];
    } catch {
      // Follow-ups are read from a file of their own; the rest still lists.
      return [];
    }
    return due.map((followUp) => ({
      id: `follow-up-due:${followUp.id}`,
      kind: 'follow-up-due',
      title: truncate(followUp.next, MAX_DESCRIPTION_LENGTH),
      ...(followUp.about
        ? { body: truncate(followUp.about, MAX_DESCRIPTION_LENGTH) }
        : {}),
      createdAt: followUp.createdAt,
      // When it became due, so moving it to a later date is a new entry.
      updatedAt: followUp.due,
      ...(followUp.project ? { projectSlug: followUp.project } : {}),
      source: { followUpId: followUp.id },
      due: followUp.due,
      owner: followUp.owner,
      openHref: followUp.taskId
        ? `/tasks/${encodeURIComponent(followUp.taskId)}`
        : notificationSessionHref({ sessionId: followUp.sessionId ?? '' }),
    }));
  }

  /** An unreadable record must not take the whole list down with it. */
  private failuresSince(): string | undefined {
    try {
      return this.sources.failuresSince?.();
    } catch {
      return undefined;
    }
  }

  /**
   * Compatibility only for internal/non-HTTP consumers. Public routes pass
   * request authority explicitly; a hosted orchestration service rejects this
   * personal fallback, rather than treating an omitted request context as a
   * tenant grant.
   */
  private defaultReadAuthority(): SessionReadAuthority {
    return sessionReadAuthorityFromRequest(
      this.getUserId(),
      undefined,
      undefined,
    );
  }

  async list(
    authority?: SessionReadAuthority,
    viewer?: {
      /**
       * #765 D5: whether the caller this read is answering could act on the
       * pairing approve/deny routes — computed at the HTTP seam (the only
       * layer that can see the request principal) from the boundary's own
       * predicate, `EnvironmentSecurityService.credentialMayDecidePairingRequests`.
       * Absent means unknown caller, which fails closed: a projection built
       * with no caller identity must not claim decidability for whoever
       * eventually reads it.
       */
      mayDecidePairingRequests?: boolean;
      /**
       * Which of Approve and Deny the caller could do for ONE pending request,
       * with the approve and deny routes' own caller and kind rules (a
       * delegation is not a host-issued browser's to decide). Absent reads as
       * the coarse answer above for both.
       */
      pairingDecisionFor?: PairingDecisionFor;
      /**
       * The slugs of the Projects the caller may read, asked at the HTTP seam
       * and only when an item needs it. Absent means unknown, which projects
       * no item that was found by its Project alone.
       */
      readableProjectSlugs?: () => Promise<ReadonlySet<string>>;
      /**
       * Whether the caller is a person whom this run's exception route admits,
       * evaluated at the HTTP seam. Absent means unknown: no item claims the
       * caller can accept it.
       */
      mayAcceptFlowException?: (
        projectSlug: string,
        runId: string,
      ) => Promise<boolean>;
      /**
       * #2323 S5 review M6: whether the caller is the Station operator.
       * Plugin lifecycle proposals are addressed to the operator alone;
       * absent means unknown, which projects none.
       */
      isOperator?: boolean;
      /** The follow-ups that are due and this person may see. */
      dueFollowUps?: () => readonly DueFollowUp[];
      /**
       * Whether the Devices page lets this caller answer "This is my device"
       * (its `viewerCanAnswerOwner`, from the same owner-answer rule as the
       * answer route). Absent: no waiting device is projected, by name or
       * otherwise.
       */
      mayAnswerOwner?: boolean;
      /**
       * Whether Station accepts "Keep" for waiting tokens from this caller
       * (`mayAnswerForTokens`). Absent: the entry offers no Keep.
       */
      mayKeepWaitingTokens?: boolean;
      /**
       * Whether the caller passes this Station's HTTP boundary and
       * station-control dispatch scope for `POST /delegations/:taskId/respond`
       * on this paired-Station task, evaluated at the HTTP seam. The handler
       * can still refuse. Absent means unknown: no item claims the caller
       * can respond.
       */
      mayRespondToPeerTask?: (
        taskId: string,
        requestType: string | undefined,
      ) => boolean;
      /**
       * Whether the caller could Send again or turn feedback off for this
       * chat's pull request feedback, evaluated at the HTTP seam with the
       * feedback routes' own writer rule. Absent means unknown: no item
       * claims the caller can change it.
       */
      mayChangePullRequestFeedback?: (conversationId: string) => boolean;
      /**
       * The automations stopped at a tool that this caller may open, read
       * under the automations' own rules at the HTTP seam. Absent projects
       * none.
       */
      stoppedAutomations?: () => Promise<readonly StoppedAutomation[]>;
      taskQuestions?: () => Promise<readonly OpenTaskQuestion[]>;
      /** When automations last ran, while they don't and the caller can help. */
      automationsStandStillSince?: () => string | undefined;
      /**
       * Whether the caller may answer, allow or continue in this chat: the
       * chat routes' own rule. Absent means nobody asked, and claims nothing.
       */
      mayCommandChat?: (threadId: string) => boolean;
      /** Whether the caller's request may POST to this path at all. */
      mayPost?: (path: string) => boolean;
      /** What this person wrote that Station could not send. */
      notSentMessages?: () => readonly NotSentMessages[];
    },
  ): Promise<AttentionProjection> {
    const readAuthority = authority ?? this.defaultReadAuthority();
    attentionProjectionLoads.add(1);
    // Fetched once up front (archive#1284) so the past-resuming filter below
    // can check an orchestration-kind approval notification's backing
    // session without a second listSessionReadModel() round-trip.
    const sessions = await this.orchestrationService.listSessionReadModel(
      readAuthority,
      { purpose: 'attention' },
    );
    const sessionsById = new Map(
      sessions.map((session) => [session.threadId, session]),
    );

    const activeNotifications = (
      await this.notificationService.list({
        status: ACTIVE_NOTIFICATION_STATUSES,
      })
    ).filter((notification) =>
      ACTIVE_NOTIFICATION_STATUSES.includes(notification.status),
    );
    const approvalNotifications = activeNotifications
      .filter(isApprovalNotification)
      // A notification with a session reference is session-derived content,
      // not a tenant-neutral inbox item. In hosted mode a missing row after
      // the central read predicate is deliberately treated as unavailable;
      // otherwise a bravo notification would survive simply because its
      // session was filtered before this projection built its lookup map.
      .filter((notification) => {
        const metadata = notification.metadata ?? {};
        const sessionId =
          stringValue(metadata.sessionId) ??
          stringValue(metadata.conversationId) ??
          stringValue(metadata.threadId);
        if (readAuthority.mode !== 'hosted') {
          // RD-7, personal: a row about a chat is for whoever may read that
          // chat (the reader's listed Sessions, else the Session read rule);
          // a row whose chat Station knows no owner of is the owner's alone.
          if (sessionId && sessionsById.has(sessionId)) return true;
          try {
            const known =
              sessionId !== undefined &&
              this.orchestrationService.sessionHasNamedOwner?.(sessionId) ===
                true;
            if (!sessionId || !known)
              return isOperatorOwner(readAuthority.userId);
            return (
              this.orchestrationService.canUserReadSession?.(
                sessionId,
                readAuthority,
              ) === true
            );
          } catch {
            return false;
          }
        }
        // Approval and notification rows without a session are never generic
        // inbox data in hosted mode. Registry approvals additionally require
        // their private registry binding to authorize this exact request.
        if (!sessionId || !sessionsById.has(sessionId)) return false;
        if (stringValue(metadata.requestKind) !== 'registry') return true;
        const approvalId = stringValue(metadata.approvalId);
        return (
          !!approvalId &&
          this.approvalRegistry?.canRead(approvalId, readAuthority) === true
        );
      })
      .filter((notification) => this.isApprovalLive(notification))
      .filter(
        (notification) =>
          !this.isNotificationSessionUnanswerable(notification, sessionsById),
      );
    const approvals = await Promise.all(
      approvalNotifications.map((notification) =>
        this.projectApproval(notification, readAuthority, sessionsById),
      ),
    );
    const approvalSessions = new Set(
      approvals.flatMap((item) => (item.sessionId ? [item.sessionId] : [])),
    );

    const gateItems = await this.projectGateItems(sessions, readAuthority);
    // A pending exception decision is a stronger, more specific signal than
    // the coarser review_pending/needs_input lifecycle shadow the same
    // session can also carry (a gated session pending an exception often
    // reads as review_pending at the lifecycle layer) — suppress the
    // lifecycle duplicate the same way an open approval already does.
    // gate-route-back and gate-blocked never shadow anything else; they
    // always surface independently.
    const exceptionSessions = new Set(
      gateItems
        .filter((item) => item.kind === 'gate-exception')
        .flatMap((item) => (item.sessionId ? [item.sessionId] : [])),
    );
    const suppressedSessions = new Set([
      ...approvalSessions,
      ...exceptionSessions,
    ]);

    const lifecycleCandidates = sessions.filter(
      (session) => !suppressedSessions.has(session.threadId),
    );
    const lifecycle = await Promise.all(
      lifecycleCandidates.map((session) =>
        this.projectLifecycle(session, readAuthority, viewer),
      ),
    );

    const pairingItems = this.projectDevicePairingItems(
      readAuthority,
      activeNotifications,
      viewer?.mayDecidePairingRequests ?? false,
      viewer?.pairingDecisionFor,
    );

    const setupItems = await this.projectSetupRequirement(readAuthority);
    const pullRequestFeedbackItems = this.projectPullRequestFeedback(
      readAuthority,
      sessionsById,
      activeNotifications,
      viewer?.mayChangePullRequestFeedback,
    );

    const proposedChangeItems = this.projectProposedChanges(readAuthority);
    const pluginProposalItems = viewer?.isOperator
      ? this.projectPluginProposals(readAuthority)
      : [];
    const gateReviews = await this.projectGateReviews(readAuthority);
    const stoppedFlowRuns = await this.projectStoppedFlowRuns(
      readAuthority,
      viewer?.readableProjectSlugs,
      gateItems,
    );

    const standStillSince = viewer?.automationsStandStillSince?.();
    const undecorated = [
      ...approvals,
      ...foldSupersededFailures(
        lifecycle.map((item) =>
          this.onItsEngine(this.afterSignIn(item, sessionsById)),
        ),
        sessionsById,
      ).map((item) =>
        viewer?.isOperator ? this.withSignInNeeded(item) : item,
      ),
      ...(await this.forWhoMayAccept(
        [...gateItems, ...stoppedFlowRuns],
        viewer?.mayAcceptFlowException,
      )),
      ...proposedChangeItems,
      ...pluginProposalItems,
      ...(viewer?.isOperator
        ? [
            ...(await this.projectHeldAutomations(
              readAuthority,
              viewer?.mayAnswerOwner === true,
            )),
            ...this.projectAccessTokensWaiting(
              readAuthority,
              viewer?.mayKeepWaitingTokens === true,
            ),
            ...this.projectOpenLogins(readAuthority),
            ...(viewer?.mayAnswerOwner === true
              ? this.projectWaitingDevices(readAuthority)
              : []),
          ]
        : []),
      ...(viewer?.isOperator &&
      !isHostedSessionReadAuthority(readAuthority) &&
      this.toolLibrary
        ? this.toolLibrary
            .requests()
            .filter((request) =>
              ['pending', 'setting-up', 'failed'].includes(request.status),
            )
            .map((request) => ({
              id: `tool-request:${request.id}`,
              kind: 'tool-request' as const,
              requestInstanceId: toolRequestInstance(request.id),
              title: `${request.sourceName} for ${request.projectName}`,
              body: `${request.requesterName} requested this tool.`,
              createdAt: request.createdAt,
              updatedAt: request.updatedAt,
              projectSlug: request.projectSlug,
              source: { requestId: request.id },
              openHref: `${INBOX_PATH}?toolRequest=${encodeURIComponent(request.id)}`,
            }))
        : []),
      ...gateReviews.items,
      ...pairingItems,
      ...pullRequestFeedbackItems,
      ...(await readableStoppedAutomations(viewer?.stoppedAutomations)).map(
        stoppedAutomationItem,
      ),
      ...(await readableTaskQuestions(viewer?.taskQuestions)).map(
        taskQuestionItem,
      ),
      ...(standStillSince ? [automationsStandStillItem(standStillSince)] : []),
      ...readableNotSentMessages(viewer?.notSentMessages).flatMap(
        (messages) => messageDeliveryItem(messages, sessions) ?? [],
      ),
      ...setupItems,
      ...this.projectDueFollowUps(viewer?.dueFollowUps),
    ];
    // The inventory's key (`conversationAcknowledgementKey`), so a person's
    // acknowledgement on one device holds on every device they use.
    const acknowledgementKey = conversationAcknowledgementKey(
      readAuthority,
      this.acknowledgementStore?.isOwnerDevice,
    );
    const now = this.snoozing?.now?.() ?? Date.now();
    const snoozes = this.snoozeEnabled()
      ? this.snoozing?.store.read(
          readAuthority,
          undecorated.map((item) => snoozeSubject(item, sessionsById)),
          now,
        )
      : undefined;
    // A failure is dealt with once the person opens the chat: the view the chat
    // records is read here, on whichever device it was. Work that was cut off
    // is not. Only its own Mark done counts, until a turn is cut off again.
    const viewedSessions = new Map(
      undecorated.flatMap((item) => {
        const session =
          (item.kind === 'session-failed' &&
            // Only signing in ends this one, however often it is opened.
            item.failureCode !== ENGINE_SIGN_IN_REQUIRED_CODE) ||
          (item.kind === 'needs_input' && item.interrupted)
            ? sessionsById.get(item.source.threadId)
            : undefined;
        return session ? [[item.id, session] as const] : [];
      }),
    );
    const failuresSince = this.failuresSince();
    // One read for both: what was marked done, and which chats were opened.
    const acknowledgements = acknowledgementKey
      ? this.acknowledgementStore?.getMany(acknowledgementKey, [
          ...undecorated.map((item) => item.id),
          ...[...viewedSessions.values()].map(sessionConversationId),
        ])
      : undefined;
    const decorated = undecorated.map((item) => {
      const session = viewedSessions.get(item.id);
      const view =
        session &&
        acknowledgements?.get(
          item.kind === 'needs_input'
            ? item.id
            : sessionConversationId(session),
        );
      // When it failed or was cut off, not when the chat last changed.
      const since = session?.lifecycleChangedAt ?? item.updatedAt;
      const version =
        view && Date.parse(view) >= Date.parse(since)
          ? item.updatedAt
          : acknowledgements?.get(item.id);
      const snoozedUntil = snoozes?.get(item.id);
      const conversationId = this.otherConversationId(item, sessionsById);
      const ownSession =
        'sessionId' in item && item.sessionId
          ? sessionsById.get(item.sessionId)
          : undefined;
      const engineName =
        ownSession?.provider === 'acp'
          ? this.sources.connectedEngine?.(ownSession.threadId)?.name
          : undefined;
      return {
        ...(engineName ? { engineName } : {}),
        ...item,
        ...(conversationId ? { conversationId } : {}),
        ...(failuresSince &&
        canMarkAttentionItemDone(item) &&
        Date.parse(since) < Date.parse(failuresSince)
          ? { earlier: true as const }
          : {}),
        ...(version && version >= item.updatedAt
          ? { acknowledgedAt: version }
          : {}),
        ...(snoozedUntil ? { snoozedUntil } : {}),
        ...(viewer && viewerMayAct(item, viewer) === false
          ? { viewerCanAct: false as const }
          : {}),
      };
    });
    const items = ownerAnswersInOrder(
      markRestarts(decorated).sort(compareAttentionItems),
    );
    // Acked items stay IN `items` (history, never deleted) but drop out of
    // the actionable count — the whole point of archive#1914's
    // acknowledge-not-dismiss design for a kind with nothing to delete.
    const pendingCount = items.filter(isPendingAttentionItem).length;
    attentionProjectionResults.record(items.length);
    const needs = needsYou({ items });
    return {
      items,
      pendingCount,
      needsYouCount: needs.requests,
      needsYouCountByProject: Object.fromEntries(needs.requestsByProject),
      // #2064 review (c): absent when the read covered everything, so a
      // consumer cannot mistake an empty array for "not reported".
      ...(gateReviews.unavailable.length > 0
        ? { unavailableSources: gateReviews.unavailable }
        : {}),
    };
  }

  /**
   * The conversation behind an item's Session when its id is a different one.
   * A task on a paired Station carries that Station's conversation id, which
   * names nothing here.
   */
  private otherConversationId(
    item: AttentionItem,
    sessionsById: ReadonlyMap<string, OrchestrationSessionSummary>,
  ): string | undefined {
    const session = item.sessionId && sessionsById.get(item.sessionId);
    return session &&
      session.delegation?.environmentKind !== 'peer' &&
      session.conversationId !== item.sessionId
      ? session.conversationId
      : undefined;
  }

  private snoozeEnabled(): boolean {
    return (
      this.snoozing?.preview.select({
        enabled: () => true,
        disabled: () => false,
      }) ?? false
    );
  }

  private requireSnoozing() {
    if (!this.snoozing || !this.snoozeEnabled()) {
      throw new FeaturePreviewDisabledError(
        'attention-snooze',
        'Attention snooze',
      );
    }
    return this.snoozing;
  }

  async snooze(
    itemId: string,
    until: unknown,
    authority?: SessionReadAuthority,
    viewer?: Parameters<AttentionProjectionService['list']>[1],
  ): Promise<string | undefined> {
    const snoozing = this.requireSnoozing();
    const now = snoozing.now?.() ?? Date.now();
    const snoozedUntil = parseAttentionSnoozeUntil(until, now);
    const readAuthority = authority ?? this.defaultReadAuthority();
    const subject = await this.snoozeSubjectOf(itemId, readAuthority, viewer);
    return subject &&
      this.requireSnoozing().store.change(
        readAuthority,
        subject.key,
        Date.parse(snoozedUntil),
        now,
      )
      ? snoozedUntil
      : undefined;
  }

  async unsnooze(
    itemId: string,
    authority?: SessionReadAuthority,
    viewer?: Parameters<AttentionProjectionService['list']>[1],
  ): Promise<void> {
    const snoozing = this.requireSnoozing();
    const readAuthority = authority ?? this.defaultReadAuthority();
    const subject = await this.snoozeSubjectOf(itemId, readAuthority, viewer);
    // An entry that is gone has nothing left to wake.
    if (subject)
      snoozing.store.change(
        readAuthority,
        subject.key,
        null,
        snoozing.now?.() ?? Date.now(),
      );
  }

  /** What the listed entry `itemId` is snoozed under, for this reader. */
  private async snoozeSubjectOf(
    itemId: string,
    authority: SessionReadAuthority,
    viewer: Parameters<AttentionProjectionService['list']>[1],
  ): Promise<SnoozeSubject | undefined> {
    const { items } = await this.list(authority, viewer);
    const item = items.find((candidate) => candidate.id === itemId);
    if (!item) return undefined;
    const sessions = await this.orchestrationService.listSessionReadModel(
      authority,
      { purpose: 'attention' },
    );
    return snoozeSubject(
      item,
      new Map(sessions.map((session) => [session.threadId, session])),
    );
  }

  /**
   * Persist an acknowledgement of the CURRENT version of attention item
   * `itemId` (archive#1914) — re-derives `list()` to find the item's own
   * `updatedAt` rather than trusting a client-supplied timestamp, so an ack
   * can never be minted for a version that was never actually projected.
   * Returns `false` when acknowledgement is unavailable (no store injected)
   * or the item does not currently exist (nothing to acknowledge — already
   * resolved, or never was `session-failed` in the first place).
   */
  async acknowledge(
    itemId: string,
    authority?: SessionReadAuthority,
    expectedUpdate?: string,
    viewer?: Parameters<AttentionProjectionService['list']>[1],
  ): Promise<boolean> {
    if (!this.acknowledgementStore) return false;
    const readAuthority = authority ?? this.defaultReadAuthority();
    const acknowledgementKey = conversationAcknowledgementKey(
      readAuthority,
      this.acknowledgementStore.isOwnerDevice,
    );
    if (!acknowledgementKey) return false;
    const { items } = await this.list(readAuthority, viewer);
    const item = items.find((candidate) => candidate.id === itemId);
    if (!item) return false;
    if (
      expectedUpdate !== undefined &&
      (item.updatedAt !== expectedUpdate || !canMarkAttentionItemDone(item))
    )
      return false;
    // Two disjoint refusals, one declaration each, both in the contract: a
    // standing notice is still true after the dismissal, and a
    // decision-resolved item (#2064 (a)) has exactly one way to stop being
    // true — someone decides it. See `isAcknowledgeableAttentionKind`.
    if (!isAcknowledgeableAttentionKind(item.kind)) return false;
    this.acknowledgementStore.acknowledge({
      userId: acknowledgementKey,
      conversationId: item.id,
      updatedAt: item.updatedAt,
    });
    if (item.kind === 'needs_input' && item.interrupted)
      this.acknowledgementStore.acknowledge({
        userId: acknowledgementKey,
        conversationId: item.interrupted.conversationId,
        updatedAt: item.updatedAt,
      });
    return true;
  }

  /**
   * Marks these chats' cut-off work done for this reader, as "Mark done" on
   * its entry does. A question or an approval that is open there stays, and so
   * does whatever is cut off later.
   */
  async acknowledgeCutOffChats(
    conversationIds: readonly string[],
    authority?: SessionReadAuthority,
    viewer?: Parameters<AttentionProjectionService['list']>[1],
  ): Promise<void> {
    if (conversationIds.length === 0) return;
    const { items } = await this.list(
      authority ?? this.defaultReadAuthority(),
      viewer,
    );
    for (const item of items)
      if (
        item.kind === 'needs_input' &&
        item.interrupted &&
        conversationIds.includes(item.interrupted.conversationId)
      )
        await this.acknowledge(item.id, authority, item.updatedAt, viewer);
  }

  /**
   * Flow gate outcomes, scanned only for Flow-bound sessions that have not
   * stopped (readSessionFlowRun reads session events, so the scan is
   * bounded and its bindings are cached for FLOW_RUN_CACHE_TTL_MS across
   * reads). "Stopped" is the contract-derived
   * `isSessionLifecycleStateStopped` — completed/failed/canceled, the states
   * whose only way out is a restart. archive#1548: this used to be a third
   * hand-written `TERMINAL_LIFECYCLE_STATES` copy in this file, with the
   * same membership but no relationship to the contract that defines it.
   */
  private async projectGateItems(
    sessions: OrchestrationSessionSummary[],
    authority: SessionReadAuthority,
  ): Promise<AttentionItem[]> {
    const scanStart = Date.now();
    try {
      const scannable = sessions.filter(
        (session) =>
          !isSessionLifecycleStateAtRest(
            foldedSessionLifecycleState(session.lifecycleState),
          ),
      );
      const items: AttentionItem[] = [];
      for (const session of scannable) {
        const binding = await this.getCachedFlowRun(
          session.threadId,
          authority,
        );
        if (!binding || binding.run.openGates.length === 0) continue;
        const projectSlug =
          session.projectSlug ?? session.delegation?.projectSlug;
        // Flow only binds inside a project workspace; without a project
        // route there is nowhere for the flow-console deep link to land.
        if (!projectSlug) continue;

        let gates: FlowConsoleGateProjection[];
        try {
          gates = (
            await this.flowRunService.getRunConsole(binding.cwd, binding.runId)
          ).gates;
        } catch {
          continue;
        }

        const openGateIds = new Set(
          binding.run.openGates.map((gate) => gate.id),
        );
        for (const gate of gates) {
          if (!openGateIds.has(gate.id)) continue;
          if (gate.accepted_exception_id) continue;
          const item = projectGateOutcome(
            gate,
            session,
            binding.runId,
            projectSlug,
          );
          if (item) items.push(item);
        }
      }
      return items;
    } finally {
      attentionGateScanDuration.record(Date.now() - scanStart);
    }
  }

  private async getCachedFlowRun(
    threadId: string,
    authority: SessionReadAuthority,
  ): Promise<FlowRunBinding> {
    const cached = this.flowRunCache.get(threadId);
    const now = Date.now();
    if (cached && cached.expiresAt > now) return cached.binding;
    const binding = await this.orchestrationService.readSessionFlowRun(
      threadId,
      authority,
    );
    this.flowRunCache.set(threadId, {
      binding,
      expiresAt: now + FLOW_RUN_CACHE_TTL_MS,
    });
    return binding;
  }

  /**
   * Every still-open `request.opened` event on the thread (no matching
   * `request.resolved`), keyed by `requestId`. Isolates the `readSession`
   * I/O behind a try/catch so one session's failure degrades to "no
   * resolvable open request" (the same honest-fallback shape a genuine
   * request-less session already gets) instead of rejecting the whole
   * batched `Promise.all` in `list()` and blanking every other item —
   * approvals and gate items included, not just this session's own item
   * (archive#1185 fix round, review finding).
   */
  private async getCachedOpenRequests(
    threadId: string,
    authority: SessionReadAuthority,
  ): Promise<Map<string, RequestOpenedEvent>> {
    const cached = this.openRequestsCache.get(threadId);
    const now = Date.now();
    if (cached && cached.expiresAt > now) return cached.requests;
    const requests = await this.readOpenRequests(threadId, authority);
    this.openRequestsCache.set(threadId, {
      requests,
      expiresAt: now + FLOW_RUN_CACHE_TTL_MS,
    });
    return requests;
  }

  private async readOpenRequests(
    threadId: string,
    authority: SessionReadAuthority,
  ): Promise<Map<string, RequestOpenedEvent>> {
    try {
      // #5739: only the methods `collectOpenRequests` folds. A full read
      // replays the whole Session for every listed Session on every poll.
      const detail = await this.orchestrationService.readSession(
        threadId,
        authority,
        OPEN_REQUEST_EVENTS,
      );
      // Every open request regardless of `requestType`: this projection
      // presents both `needs_input` and `review_pending` items, so it wants
      // the unfiltered set. The shared derivation buries no filter — see
      // `open-requests.ts`.
      return collectOpenRequests(detail?.events ?? []);
    } catch {
      return new Map();
    }
  }

  /**
   * The thread's latest still-open `request.opened` event, if any — the
   * evidence a needs_input/review_pending item should be projected from
   * instead of the coarser lifecycle flag (archive#1185). `null` when the
   * session has no resolvable open request (a genuine `needs_input`/
   * `review_pending` state can arise from other transitions, e.g.
   * `session.state-changed`, with no backing request at all — see
   * `fallbackLifecyclePresentation`).
   */
  private async getCachedOpenRequest(
    threadId: string,
    authority: SessionReadAuthority,
  ): Promise<RequestOpenedEvent | null> {
    const requests = await this.getCachedOpenRequests(threadId, authority);
    return latestOpenRequestFromMap(requests);
  }

  /**
   * A `needs_input`/`review_pending` lifecycle item, projected from the
   * session's open `request.opened` event when one is resolvable
   * (archive#1185) rather than the bare lifecycle flag — see module doc.
   * archive#3227 B1: a `blocked` session projects the same waiting-on-you
   * `needs_input` kind (with its `blockedReason` as the fallback body), and
   * a session the board closed (`status: 'closed'`) projects nothing —
   * both adjudications now come from the shared
   * `sessionAttentionDisposition` fold the client's canonical label uses.
   *
   * archive#1548: a `failed` session with no more specific request behind it
   * now projects a `session-failed` item. archive#1296's own test asserted in a
   * comment that this surfacing already existed ("the UI still shows
   * attention via `lifecycleState === 'failed'` itself"); it did not, and
   * that unchecked premise is what made zeroing `pendingReview` on a failed
   * session look safe. It is derived from the lifecycle state alone, never
   * from `pendingReview`, so it stays true if the flag is zeroed again.
   */
  private async projectLifecycle(
    session: OrchestrationSessionSummary,
    authority: SessionReadAuthority,
    viewer?: {
      mayRespondToPeerTask?: (
        taskId: string,
        requestType: string | undefined,
      ) => boolean;
    },
  ): Promise<AttentionItem | null> {
    // archive#1284 originally added a second terminal guard here, and after
    // the archive#1548 merge it was deliberately not re-applied: a HAND-WRITTEN
    // consumer-side terminality copy is the drift archive#1548's AC2 exists to
    // prevent (its copy had counted `failed` as terminal and zeroed a
    // genuinely outstanding approval). The `finished` short-circuit below is
    // NOT that copy's return (archive#3227 B1): it is the SHARED
    // `sessionAttentionDisposition` fold — the same derivation the client's
    // canonical fold already applied — whose ordering puts `failed` FIRST,
    // so the exact state archive#1548's hand copy got wrong cannot reach the
    // finished arm. What it adds over the producer-side zeroing is the
    // `status: 'closed'` case the producer cannot express: `status` is
    // transport state, independent of the event-fold, so a closed session
    // with a stale `needs_input`/`pendingReview` shadow used to keep
    // projecting an item here while every client surface filed it under
    // Recently finished.
    //
    // archive#1745/#1779, THE `provider_absent` ARM, and it is not a second
    // terminality decision: `needs_input` and `review_pending` are the two
    // kinds derived FROM AN OPEN REQUEST, and this READS the decoration the
    // summary already carries rather than asking a private service channel
    // for it. That is the whole point of ADR 0012 — the same fact reaches
    // every consumer on the wire, so this surface cannot be the only one
    // that knows. `session-failed` is deliberately NOT suppressed on account
    // of answerability — a failed session's failure is a recorded fact about
    // the SESSION, not a claim about an outstanding request, and the old
    // pass preserved it too (the resting-state guard existed for that case).
    //
    // A `dead` binding (the engine no longer knows its own session) is listed
    // like any other failure: the chat list calls it failed, and the person
    // can go on, because the next message opens a new engine session with the
    // transcript (`conversation-lineage.ts`).
    //
    // NOT EXACTLY THE OLD PASS'S POPULATION, and the difference is stated
    // rather than glossed (delta review, M2). The boot pass short-circuited
    // on `openRequests.size === 0`, so a session with NO open request was
    // never touched. This suppresses a `needs_input`/`review_pending` item on
    // any unanswerable session, including one whose state came from a bare
    // `session.state-changed` with no backing request at all — the case
    // `getCachedOpenRequest`'s doc above names explicitly.
    //
    // The broader population is the right answer, not an accident: the item
    // this method builds offers "go answer this", and on a session past
    // resuming (or whose provider is absent) there is nothing to answer
    // whether the prompt came from a request event or a state change. It is
    // pinned by its own test rather than left to inference.
    //
    // THE ORIGINAL DELIBERATE `answerable`-KEYED SUPPRESSION IN THE SYSTEM:
    // every other
    // consumer annotates; the bell badge is a count of ACTIONABLE items, and
    // it subtracts INTO the notification popover (which renders
    // notifications minus attention-projected), where the row is annotated
    // rather than lost. Making that popover render the reason is
    // archive#1780.
    //
    // archive#3227 B1: WHETHER this session needs the user is no longer
    // decided by a ternary private to this method. The ordered
    // failed → finished → awaiting → active adjudication is
    // `sessionAttentionDisposition` (`@kontourai/station-contracts/
    // session-attention`), the SAME fold the client's canonical
    // `orchestrationLifecycleLabel` renders lanes and badges from — before
    // the extraction the two had drifted three probe-confirmed ways (no
    // `blocked` arm here, so "Needs you" showed a session the bell did not
    // count; no `closed` short-circuit here, so the bell counted sessions
    // every client surface filed under Recently finished). What stays local
    // is exactly what the two consumers deliberately do differently — the
    // `answerable` suppression above and the
    // request-outranks-failure exception below — each pinned by its own
    // test.
    const disposition = sessionAttentionDisposition(session);
    if (disposition.state === 'finished' || disposition.state === 'active') {
      return null;
    }
    const answerable = session.answerability.answerable;

    let via: SessionAwaitingVia;
    if (disposition.state === 'failed') {
      // archive#1548's request-outranks-failure exception, preserved: a
      // retryable failure with a still-open approval projects the more
      // specific `review_pending` item — the request is still genuinely
      // outstanding, and the item says what to DO where the client's label
      // says what HAPPENED (its fold reads the same shape 'Failed'; both are
      // documented in the shared fold's docblock).
      if (!(answerable && session.pendingReview))
        return buildSessionFailedItem(session);
      via = 'review_pending';
    } else {
      // Continuing does not need the engine that was interrupted, so a chat
      // whose engine is out of reach after the restart is listed too.
      if (!answerable && !isRecordedInterruption(session)) return null;
      via = disposition.via;
    }

    // A `blocked` session projects the waiting-on-you kind (archive#3227
    // B1). `needs_input` rather than a new parallel kind: the vocabulary's
    // waiting kinds are derived from what the user must DO (answer a
    // request, decide a review), and a blocked session asks for exactly the
    // dock-composer intervention `needs_input` already routes to — while
    // `gate-blocked` is a Flow-gate verdict with a run/gate source shape
    // that does not exist here. See `NeedsInputAttentionItem`'s doc.
    const interrupted =
      via === 'needs_input' && isRecordedInterruption(session);
    const kind: 'needs_input' | 'review_pending' =
      via === 'blocked' ? 'needs_input' : via;

    const scanStart = Date.now();
    let openRequest: RequestOpenedEvent | null;
    try {
      openRequest = await this.getCachedOpenRequest(
        session.threadId,
        authority,
      );
    } finally {
      attentionRequestEvidenceScanDuration.record(Date.now() - scanStart);
    }
    // A peer record has no local request events; its paired Station's
    // reported request (type + title, nothing more) is presented through the
    // same `presentOpenRequest` wording a local request gets.
    const peerOpenRequest = peerOpenRequestForPresentation(session);
    const peerBody = session.delegation?.peerPendingRequest?.body;
    const question = openRequest && presentQuestion(openRequest);
    const presentation = openRequest
      ? (question ?? presentOpenRequest(openRequest))
      : peerOpenRequest
        ? {
            ...presentOpenRequest(peerOpenRequest),
            // The paired Station's own presented question, when it sent one.
            ...(peerBody ? { body: peerBody } : {}),
          }
        : fallbackLifecyclePresentation(
            via,
            session.blockedReason,
            interrupted,
            session.interruptedWork,
          );

    const requestReference =
      kind === 'review_pending' && openRequest
        ? attentionRequestReference(openRequest, session.threadId)
        : undefined;
    const projectSlug = sessionProjectSlug(session);
    // A delegated task running on a PAIRED Station: this thread is only the
    // local lifecycle record, so the item says so and links to the Activity
    // detail (which renders the peer note) instead of rehydrating a chat
    // whose conversation id is the peer's.
    const peer = session.delegation?.environmentKind === 'peer';
    // The paired Station's own open request, as its status read reported
    // it. It never feeds `requestReference`/`inputReference`, which address
    // THIS Station's request routes.
    const peerRequest = peer
      ? session.delegation?.peerPendingRequest
      : undefined;
    const peerRequestReference =
      peerRequest && session.delegation?.environmentId
        ? {
            environmentId: session.delegation.environmentId,
            taskId: session.delegation.taskId,
            requestId: peerRequest.id,
            instanceId:
              peerRequest.instanceId ??
              peerRequestInstance(
                session.delegation.environmentId,
                session.delegation.taskId,
                peerRequest.id,
              ),
            ...(peerRequest.type ? { requestType: peerRequest.type } : {}),
            ...(peerRequest.eventId && peerRequest.threadId
              ? {
                  threadId: peerRequest.threadId,
                  requestEventId: peerRequest.eventId,
                }
              : {}),
            ...(typeof peerRequest.callerCanRespond === 'boolean'
              ? { callerCanRespond: peerRequest.callerCanRespond }
              : {}),
            ...(peerRequest.allowedDecisions
              ? { allowedDecisions: peerRequest.allowedDecisions }
              : {}),
            ...(peerRequest.approvalOnceUnavailable === true
              ? { approvalOnceUnavailable: true as const }
              : {}),
          }
        : undefined;
    const viewerCanRespond =
      peerRequestReference && viewer?.mayRespondToPeerTask
        ? viewer.mayRespondToPeerTask(
            peerRequestReference.taskId,
            peerRequestReference.requestType,
          )
        : undefined;
    const requestInstanceId = peer
      ? peerRequestReference?.instanceId
      : openRequest && eventRequestInstance(openRequest.eventId);
    return {
      id: `${kind}:${session.threadId}`,
      kind,
      ...(requestInstanceId ? { requestInstanceId } : {}),
      title:
        interrupted && !openRequest && session.displayTitle?.trim()
          ? truncate(session.displayTitle.trim(), MAX_SESSION_TITLE_LENGTH)
          : presentation.title,
      ...(presentation.body ? { body: presentation.body } : {}),
      ...(question ? { asksQuestion: true as const } : {}),
      ...(openRequest ? { requestType: openRequest.requestType } : {}),
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      sessionId: session.threadId,
      // #2064 (D4): the project row's count reads this. Omitted, never
      // guessed, for a project-less session.
      ...(projectSlug ? { projectSlug } : {}),
      ...sessionDestination(session),
      source: { threadId: session.threadId },
      ...(kind === 'needs_input' && interrupted && !openRequest
        ? { interrupted: { conversationId: sessionConversationId(session) } }
        : {}),
      ...(peerRequestReference ? { peerRequestReference } : {}),
      ...(viewerCanRespond !== undefined ? { viewerCanRespond } : {}),
      ...(kind === 'needs_input' &&
      openRequest &&
      inputRequestReference(openRequest, session.threadId)
        ? {
            inputReference: inputRequestReference(
              openRequest,
              session.threadId,
            ),
          }
        : {}),
      ...(requestReference ? { requestReference } : {}),
    };
  }

  /**
   * The live approval-request notification's own backing `request.opened`
   * event, when resolvable — converges the live-approval card's
   * presentation onto the same evidenced `presentOpenRequest` logic the
   * needs_input/review_pending lifecycle path uses, per issue archive#1185 Ask #4
   * ("the two paths should converge on one presentation") — archive#1185
   * fix round.
   *
   * Only `requestKind: 'orchestration'` notifications (built in
   * `approval-inbox.ts` from a live `request.opened` runtime event) have a
   * session/event stream behind them to resolve this from; registry-kind
   * approvals (`ApprovalRegistry`-backed, no orchestration session) have no
   * `request.opened` event to converge onto and keep the notification's own
   * title/body untouched.
   */
  private async resolveApprovalOpenRequest(
    notification: Notification,
    authority: SessionReadAuthority,
  ): Promise<RequestOpenedEvent | null> {
    const metadata = notification.metadata ?? {};
    if (stringValue(metadata.requestKind) !== 'orchestration') return null;
    const threadId = stringValue(metadata.threadId);
    const requestId = stringValue(metadata.requestId);
    if (!threadId || !requestId) return null;
    const requests = await this.getCachedOpenRequests(threadId, authority);
    return requests.get(requestId) ?? null;
  }

  /**
   * An `approval` item, projected from a plain `Notification` — the only
   * kind that predates a backing `request.opened` event and can still be
   * created through the generic `/notifications` API with no session
   * metadata attached at all. When a live orchestration request is
   * resolvable behind it, its title/body converge onto the same detailed,
   * evidence-based `presentOpenRequest` copy the lifecycle path uses
   * (archive#1185 fix round); otherwise this falls back to the
   * notification's own title/body exactly as before.
   */
  private async projectApproval(
    notification: Notification,
    authority: SessionReadAuthority,
    sessionsById: ReadonlyMap<string, OrchestrationSessionSummary>,
  ): Promise<AttentionItem> {
    const metadata = notification.metadata ?? {};
    const sessionId =
      stringValue(metadata.sessionId) ?? stringValue(metadata.conversationId);
    const sessionKind = stringValue(metadata.sessionKind);
    const openHref = resolveNotificationOpenHref(
      metadata,
      sessionId,
      sessionKind,
    );

    const openRequest = await this.resolveApprovalOpenRequest(
      notification,
      authority,
    );
    const question = openRequest && presentQuestion(openRequest);
    const presentation = openRequest
      ? (question ?? presentOpenRequest(openRequest))
      : storedApprovalPresentation(notification);

    const guardianReason =
      notification.source === 'approval-inbox' &&
      metadata.requestKind === 'registry'
        ? stringValue(metadata.guardianReason)
        : undefined;

    // Bind the count to the Session the caller may read and its live request.
    const session = openRequest
      ? sessionsById.get(openRequest.threadId)
      : undefined;
    const projectSlug = session && sessionProjectSlug(session);
    const requestReference = openRequest
      ? attentionRequestReference(openRequest, stringValue(metadata.threadId))
      : undefined;
    const eventId =
      openRequest?.eventId ??
      (metadata.requestKind === 'orchestration'
        ? stringValue(metadata.requestEventId)
        : undefined);
    const registryId =
      metadata.requestKind === 'registry'
        ? stringValue(metadata.approvalId)
        : undefined;
    return {
      id: `approval:${notification.id}`,
      kind: 'approval',
      requestInstanceId: eventId
        ? eventRequestInstance(eventId)
        : registryId
          ? registryRequestInstance(registryId)
          : noticeRequestInstance(notification.id),
      ...(guardianReason ? { guardianReason } : {}),
      title: presentation.title,
      ...(presentation.body ? { body: presentation.body } : {}),
      ...(question ? { asksQuestion: true as const } : {}),
      createdAt: notification.createdAt,
      updatedAt: notification.updatedAt,
      ...(sessionId ? { sessionId } : {}),
      ...(projectSlug ? { projectSlug } : {}),
      ...(openHref ? { openHref } : {}),
      source: {
        notificationId: notification.id,
        notificationSource: notification.source,
      },
      actions: notification.actions ?? [],
      allowedDecisions: publishedNotificationApprovalDecisions(notification),
      ...(requestReference ? { requestReference } : {}),
    };
  }

  /**
   * #765 D5: a pending inbound pairing request "needs you" until it is
   * approved, denied, or expired — before this it surfaced only as a passive
   * activity notification with a Dismiss button while "Needs attention" read
   * "Nothing needs you right now".
   *
   * Derived from the pairing service's own request list, never the mirror
   * notification, so a resolution (CLI approve/deny included) is visible on
   * the very next read instead of waiting out the notification provider's
   * status-sync poll. The active notification, when present, is joined in as
   * `source.notificationId` so inbox surfaces can suppress the duplicate
   * activity row — the same dedupe `approval` items get via their
   * notification-backed source.
   *
   * Hosted mode projects nothing: device pairing is host-local surface, and
   * a tenant-scoped read has no standing to see (or decide) who may pair
   * with the host — the same posture the session-less-notification filter in
   * `list()` takes for hosted reads.
   */
  /**
   * #1536 D8: a Station-engine Agent the person authored cannot run — no
   * model connection resolves for it, so every chat that would use it
   * refuses. The optional built-in Station Agent is excluded upstream
   * (#4388, `readStationSetupRequirement`). The
   * inbox used to read "Nothing needs you right now" in exactly that state.
   *
   * The fact is the injected resolver's, not this projection's; all that
   * happens here is turning it into an item. Hosted reads project nothing,
   * the same posture device pairing takes: host model configuration is not a
   * tenant-scoped fact, and a tenant read has no standing to be told to go
   * fix it.
   */
  private async projectSetupRequirement(
    authority: SessionReadAuthority,
  ): Promise<SetupIncompleteAttentionItem[]> {
    if (!this.readStationSetupRequirement) return [];
    if (isHostedSessionReadAuthority(authority)) return [];
    const requirement = await this.readStationSetupRequirement();
    if (!requirement) {
      this.setupRequirementFirstObserved = undefined;
      return [];
    }
    // Review M2: SINCE WHEN this requirement has been true, not when the
    // projection last looked. A read-time stamp moved on every poll, which
    // both defeated acknowledgement versioning and — before the ordering band
    // above — floated the row over every live approval forever.
    const identity = `${requirement.agentSlug}:${requirement.reason}`;
    if (this.setupRequirementFirstObserved?.identity !== identity) {
      this.setupRequirementFirstObserved = {
        identity,
        at: new Date().toISOString(),
      };
    }
    const observedAt = this.setupRequirementFirstObserved.at;
    return [
      {
        id: `setup-incomplete:model-connection:${requirement.agentSlug}`,
        kind: 'setup-incomplete',
        title: `Agent “${requirement.agentName}” needs setup`,
        body: requirement.reason,
        createdAt: observedAt,
        updatedAt: observedAt,
        source: {
          requirement: 'model-connection',
          agentSlug: requirement.agentSlug,
        },
        openHref: '/connections/models',
      },
    ];
  }

  /**
   * The automations that are on but won't run. One that is paused waits for
   * nobody. A scheduler that can't be read says so on its own page; the rest of
   * the inbox stays.
   */
  private async projectHeldAutomations(
    authority: SessionReadAuthority,
    seesWaitingDevices: boolean,
  ): Promise<AutomationsHeldAttentionItem[]> {
    const { automations } = this.sources;
    if (!automations || isHostedSessionReadAuthority(authority)) return [];
    const held = (await automations().catch(() => [])).filter(
      (job) => job.wontRun && job.enabled,
    );
    if (held.length === 0) {
      this.heldAutomationsFirstObserved = undefined;
      return [];
    }
    const jobIds = held.map(
      (job) => job.unattendedPrincipal?.jobId ?? job.name,
    );
    const identity = [...jobIds].sort().join(' ');
    if (this.heldAutomationsFirstObserved?.identity !== identity)
      this.heldAutomationsFirstObserved = {
        identity,
        at: new Date().toISOString(),
      };
    const { at } = this.heldAutomationsFirstObserved;
    const names = held.slice(0, 3).map((job) => job.displayName ?? job.name);
    const more = held.length - names.length;
    // While a question about its sign-in or phone is open, the answer may
    // bring an automation back by itself: say that first, and keep Take over
    // for the others (a deleted device's has nothing to answer).
    const open = this.answerMayBringBack(seesWaitingDevices);
    // Whose answer each waits for: a phone's, or a sign-in's (also a device
    // under one, deleted or not), each counted once.
    const phones = new Set<string>();
    const signIns = new Set<string>();
    let answerFirst = 0;
    for (const job of held) {
      const creator = job.createdBy?.userId;
      const question = creator === undefined ? undefined : open(creator);
      if (!question) continue;
      answerFirst += 1;
      (question.kind === 'phone' ? phones : signIns).add(question.key);
    }
    const whose =
      signIns.size === 0
        ? phones.size === 1
          ? 'whose this phone is'
          : 'whose these phones are'
        : phones.size === 0
          ? signIns.size === 1
            ? 'whose this sign-in is'
            : 'whose these sign-ins are'
          : 'whose these phones and sign-ins are';
    const answerLine = `First answer ${whose}; ${
      phones.size + signIns.size === 1 ? 'its' : 'their'
    } automations may come back by themselves.`;
    const advice =
      answerFirst === 0
        ? 'Take over what you want to keep.'
        : answerFirst === held.length
          ? answerLine
          : `${answerLine} Take over the others you want to keep.`;
    return [
      {
        id: 'automations-held',
        kind: 'automations-held',
        title:
          held.length === 1
            ? "An automation won't run"
            : `${held.length} automations won't run`,
        body: `${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}. ${advice}`,
        createdAt: at,
        updatedAt: at,
        source: { jobIds },
        openHref:
          held.length === 1
            ? `/automations/${encodeURIComponent(held[0]!.name)}`
            : '/automations',
      },
    ];
  }

  /**
   * Whether an answer still open may bring back what a recorded id set up: a
   * Tailscale sign-in nobody has answered, a device under one (also once it is
   * deleted), or a phone that waits for "This is my device", the last only for
   * a viewer who is shown its question. A deleted device without a sign-in
   * has nothing to answer, so Take over stays its advice.
   */
  private answerMayBringBack(
    withDevices: boolean,
  ): (id: string) => { kind: 'phone' | 'sign-in'; key: string } | undefined {
    const logins = new Set<string>();
    const phones = new Set<string>();
    try {
      for (const login of this.sources.openLogins?.() ?? [])
        logins.add(`human:tailscale-serve:${login.toLowerCase()}`);
      for (const device of this.sources.waitingDevices?.() ?? [])
        phones.add(`human:device:${device.id}`.toLowerCase());
    } catch {
      // Unknown: Take over stays the advice.
      return () => undefined;
    }
    return (id) => {
      const key = id.toLowerCase();
      if (phones.has(key))
        return withDevices ? { kind: 'phone', key } : undefined;
      if (logins.has(key)) return { kind: 'sign-in', key };
      try {
        // Anything else still open is a sign-in's question: a device under an
        // open sign-in, also once it is deleted. Counted as that sign-in, so
        // one question is one, whoever set the automations up under it.
        if (this.sources.openPrincipal?.(id) !== true) return undefined;
        const deviceId = key.startsWith('human:device:')
          ? id.slice('human:device:'.length)
          : undefined;
        const login = deviceId && this.sources.loginOfDevice?.(deviceId);
        return {
          kind: 'sign-in',
          key: login ? `human:tailscale-serve:${login.toLowerCase()}` : key,
        };
      } catch {
        return undefined;
      }
    };
  }

  /** One question per Tailscale login that nobody has answered for. */
  private projectOpenLogins(
    authority: SessionReadAuthority,
  ): LoginOwnerAttentionItem[] {
    const read = this.sources.openLogins;
    if (!read || isHostedSessionReadAuthority(authority)) return [];
    const logins = read();
    for (const login of this.openLoginsFirstObserved.keys())
      if (!logins.includes(login)) this.openLoginsFirstObserved.delete(login);
    return logins.map((login) => {
      const at =
        this.openLoginsFirstObserved.get(login) ?? new Date().toISOString();
      this.openLoginsFirstObserved.set(login, at);
      return {
        id: `login-owner:${login}`,
        kind: 'login-owner' as const,
        title: `Is ${login} you?`,
        body: 'Devices, chats or automations on this Station came under this Tailscale sign-in. If it is yours, so are they, and they work as before.',
        createdAt: at,
        updatedAt: at,
        source: {
          login,
          ...(login === this.sources.ownLogin?.()
            ? { ownLogin: true as const }
            : {}),
        },
        openHref: PEOPLE_PATH,
      };
    });
  }

  /**
   * One question per device of the owner's that waits for "This is my
   * device". A removed one is never asked here: it can't act any more, and
   * Devices with access keeps it with its own question. Only called for a viewer the Devices page lets answer, so nobody
   * else learns a waiting device's name here. Its time is when it was paired,
   * so a restart neither moves nor counts it again.
   */
  private projectWaitingDevices(
    authority: SessionReadAuthority,
  ): DeviceOwnerAttentionItem[] {
    const read = this.sources.waitingDevices;
    if (!read || isHostedSessionReadAuthority(authority)) return [];
    let devices: ReturnType<typeof read>;
    try {
      devices = read();
    } catch {
      // Devices with access says so when devices can't be read.
      return [];
    }
    return devices.map((device) => {
      const at = new Date(device.since).toISOString();
      return {
        id: `device-owner:${device.id}`,
        kind: 'device-owner' as const,
        title: `Is “${device.name}” your device?`,
        body: 'Until you confirm it, it can open none of your Projects or chats.',
        createdAt: at,
        updatedAt: at,
        source: {
          deviceId: device.id,
          deviceName: device.name,
          addedAt: device.since,
          ...(device.approvedBy ? { approvedBy: device.approvedBy } : {}),
          ...(device.lastUsedOverTailscale
            ? { lastUsedOverTailscale: true as const }
            : {}),
          scope: device.scope,
        },
        openHref: DEVICES_PATH,
      };
    });
  }

  /**
   * A script whose token stopped working fails without its owner seeing it, so
   * this says so. Never for somebody alone on their Station: their tokens go
   * on.
   */
  private projectAccessTokensWaiting(
    authority: SessionReadAuthority,
    mayKeep: boolean,
  ): AccessTokensWaitingAttentionItem[] {
    const read = this.sources.accessTokensWaiting;
    if (!read || isHostedSessionReadAuthority(authority)) return [];
    let tokens: readonly PersonalAccessToken[];
    try {
      tokens = read();
    } catch {
      // The People page says so when tokens can't be read.
      return [];
    }
    if (tokens.length === 0) {
      this.accessTokensFirstObserved = undefined;
      return [];
    }
    const tokenIds = tokens.map((token) => token.id);
    const identity = [...tokenIds].sort().join(' ');
    if (this.accessTokensFirstObserved?.identity !== identity)
      this.accessTokensFirstObserved = {
        identity,
        at: new Date().toISOString(),
      };
    const { at } = this.accessTokensFirstObserved;
    const subject = tokens.length === 1 ? 'it' : 'them';
    return [
      {
        id: 'access-tokens-waiting',
        kind: 'access-tokens-waiting',
        title:
          tokens.length === 1
            ? 'An access token stopped working: Station can’t tell which device made it'
            : `${tokens.length} access tokens stopped working: Station can’t tell which device made them`,
        body: `Keep or revoke ${subject} on Station’s computer: in the app, or with “station environment people”. Or replace your own in Settings on your phone.`,
        tokenNames: tokens.map((token) => token.name),
        ...(mayKeep ? { nextToKeep: this.toKeep(tokens[0]!) } : {}),
        createdAt: at,
        updatedAt: at,
        source: { tokenIds },
        openHref: PEOPLE_PATH,
      },
    ];
  }

  private toKeep(token: PersonalAccessToken): WaitingTokenToKeep {
    let madeBy: string | undefined;
    try {
      madeBy = this.sources.tokenMaker?.(token.id);
    } catch {
      // Not known, then.
    }
    return {
      id: token.id,
      name: token.name,
      ownerPrincipalId: token.ownerPrincipalId,
      scope: token.scope,
      ...(madeBy ? { madeBy } : {}),
      createdAt: token.createdAt,
      lastUsedAt: token.lastUsedAt,
      expiresAt: token.expiresAt,
    };
  }

  /**
   * #2064 (D4): every proposed change still awaiting a decision.
   *
   * The filter is `status: 'pending'` and nothing else — the same read
   * `/review-queue` performs. There is no stored "needs attention" flag to
   * consult and deliberately none introduced: the item exists exactly while
   * the change is undecided, so approving it anywhere (this inbox, the Review
   * page, the CLI) removes it from the very next projection, and the count
   * that includes it moves with it.
   *
   * Hosted reads project nothing, the same posture device pairing and the
   * setup requirement take. `ProposedChangeService.list` has no tenancy
   * predicate at all, so a tenant-scoped read has no standing to see another
   * tenant's proposed work; surfacing it here would be the first place in
   * this projection where a hosted read saw unfiltered host data. Making
   * proposed changes tenant-readable is its own change, with its own
   * authorization, not a side effect of widening the inbox.
   */
  private projectProposedChanges(
    authority: SessionReadAuthority,
  ): ProposedChangeAttentionItem[] {
    if (!this.proposedChanges) return [];
    if (isHostedSessionReadAuthority(authority)) return [];
    return this.proposedChanges.list({ status: ['pending'] }).map((change) => ({
      id: `proposed-change:${change.id}`,
      kind: 'proposed-change' as const,
      requestInstanceId: proposedChangeInstance(change.id),
      title: change.path,
      body: `${change.changeType} from ${change.sourceRuntime}`,
      createdAt: change.createdAt,
      updatedAt: change.updatedAt,
      projectSlug: change.projectId,
      path: change.path,
      contentKind: change.contentKind,
      sourceRuntime: change.sourceRuntime,
      // The row's own Approve/Reject are the decision; this link is where
      // the diff is readable. #2065 retired the global `/review-queue`, so
      // it points at the owning Project's Review layout — the change's own
      // project, never a queue spanning all of them.
      openHref: projectReviewLayoutHref(change.projectId, {
        change: change.id,
      }),
      source: { proposedChangeId: change.id, projectSlug: change.projectId },
    }));
  }

  /**
   * #2323 S5: open plugin lifecycle proposals — an agent asked a person to
   * install, update or remove a plugin, because it cannot do so itself.
   *
   * Hosted reads project nothing, for the same reason proposed changes do
   * not: the store is this host's, with no tenancy predicate. `openHref`
   * opens Plugins on the proposal, where the ordinary flow takes the
   * decision; nothing on this row decides anything.
   */
  private projectPluginProposals(
    authority: SessionReadAuthority,
  ): PluginLifecycleProposalAttentionItem[] {
    if (!this.pluginProposals) return [];
    if (isHostedSessionReadAuthority(authority)) return [];
    return this.pluginProposals.listOpen().map((proposal) => {
      const subject =
        proposal.kind === 'install'
          ? installSubject(proposal.source ?? '')
          : (proposal.pluginName ?? '');
      const verb =
        proposal.kind === 'install'
          ? 'Install plugin'
          : proposal.kind === 'update'
            ? 'Update plugin'
            : 'Remove plugin';
      return {
        id: `plugin-lifecycle-proposal:${proposal.id}`,
        kind: 'plugin-lifecycle-proposal' as const,
        requestInstanceId: pluginProposalInstance(proposal.id),
        // The title names the verb and where the code would come from; the
        // full source (host and path apart) and the agent's quoted rationale
        // render in the row itself, never as Station's own `body` sentence.
        title:
          proposal.kind === 'install'
            ? `${verb} ${subject}`
            : `${verb}: ${subject}`,
        rationale: proposal.rationale,
        createdAt: proposal.createdAt,
        updatedAt: proposal.updatedAt,
        // No `sessionId`: the conversation is the tool call's report, and a
        // session-derived item is filtered and suppressed as one elsewhere.
        proposalKind: proposal.kind,
        ...(proposal.kind === 'install'
          ? { pluginSource: proposal.source }
          : { pluginName: proposal.pluginName }),
        author: {
          principal: proposal.author.principal,
          ...(proposal.author.agentSlug
            ? { agentSlug: proposal.author.agentSlug }
            : {}),
          ...(proposal.author.conversationId
            ? { conversationId: proposal.author.conversationId }
            : {}),
          ...(proposal.author.reportedBy
            ? { reportedBy: proposal.author.reportedBy }
            : {}),
        },
        openHref: pluginProposalHref(proposal.id),
        source: { proposalId: proposal.id },
      };
    });
  }

  /**
   * Gate attention follows missing decisions, not summary status: escalated
   * or resolved items can still need a decision (#2064, MED-2). Unreadable
   * sources are reported separately from an empty queue. Hosted reads omit
   * this aggregate because it spans the host's whole project inventory.
   */
  private async projectGateReviews(authority: SessionReadAuthority): Promise<{
    items: GateReviewAttentionItem[];
    unavailable: AttentionSourceUnavailable[];
  }> {
    const empty = { items: [], unavailable: [] };
    if (!this.listGateReviews) return empty;
    if (isHostedSessionReadAuthority(authority)) return empty;
    let aggregate: PausedGateReviewAggregate;
    try {
      aggregate = await this.readGateReviews();
    } catch {
      // One unreadable source must not blank every other item in this read —
      // the same isolation `readOpenRequests` applies for the same reason.
      // It is reported rather than swallowed: the aggregate failing WHOLE is
      // not "no gate reviews".
      return {
        items: [],
        unavailable: [
          { source: 'gate-reviews', reason: 'review sessions unreadable' },
        ],
      };
    }
    return {
      items: aggregate.items
        // MED-2: items still awaiting a decision, which is what keeps the run
        // paused — see `PausedGateReviewSource.pendingDecisions`.
        .filter((review) => review.pendingDecisions > 0)
        .map((review) => ({
          id: `gate-review:${review.reviewSessionRef}`,
          kind: 'gate-review' as const,
          requestInstanceId: gateReviewInstance(review.reviewSessionRef),
          title: review.sessionName,
          body: `${review.pendingDecisions} awaiting a decision · ${review.workflowSubjectRef}`,
          createdAt: review.updatedAt,
          updatedAt: review.updatedAt,
          projectSlug: review.projectSlug,
          pendingDecisions: review.pendingDecisions,
          openHref: projectReviewLayoutHref(review.projectSlug, {
            review: review.reviewSessionRef,
          }),
          source: {
            reviewSessionRef: review.reviewSessionRef,
            projectSlug: review.projectSlug,
            workflowSubjectRef: review.workflowSubjectRef,
          },
        })),
      unavailable: aggregate.unavailableProjects.map((project) => ({
        source: 'gate-reviews' as const,
        projectSlug: project.projectSlug,
        reason: project.reason,
      })),
    };
  }

  /**
   * Flow runs that wait for a person, found by Project: a run started with
   * `station flow` or by another tool has no chat to be found through.
   *
   * A Project's runs are for the people who may read that Project, in the
   * list and so in every count made from it. The filter is here and nowhere
   * else, and an unknown reader is shown none.
   */
  private async projectStoppedFlowRuns(
    authority: SessionReadAuthority,
    readableProjectSlugs: (() => Promise<ReadonlySet<string>>) | undefined,
    found: readonly AttentionItem[],
  ): Promise<GateExceptionAttentionItem[]> {
    if (!this.sources.stoppedFlowRuns || !readableProjectSlugs) return [];
    if (isHostedSessionReadAuthority(authority)) return [];
    const stopped = await this.readStoppedFlowRuns();
    if (stopped.length === 0) return [];
    const readable = await readableProjectSlugs();
    // A chat's own item says which chat; the same stop is not said twice.
    const throughChat = new Set(
      found.flatMap((item) =>
        item.kind === 'gate-exception'
          ? [
              `${item.source.projectSlug}:${item.source.runId}:${item.source.gateId}`,
            ]
          : [],
      ),
    );
    return stopped
      .filter(
        ({ projectSlug, runId, gateId }) =>
          readable.has(projectSlug) &&
          !throughChat.has(`${projectSlug}:${runId}:${gateId}`),
      )
      .map(stoppedFlowRunAttention);
  }

  /**
   * A pending exception asks for one decision, so it is for whoever may make
   * it. Nobody else is sent it, and so every count made from the list agrees.
   * A run does not record who started it: that person is not told apart here.
   */
  private async forWhoMayAccept<T extends AttentionItem>(
    items: readonly T[],
    mayAccept:
      | ((projectSlug: string, runId: string) => Promise<boolean>)
      | undefined,
  ): Promise<T[]> {
    if (!mayAccept) return [...items];
    const shown = await Promise.all(
      items.map(async (item) => {
        if (item.kind !== 'gate-exception') return [item];
        const { projectSlug, runId } = item.source;
        return (await mayAccept(projectSlug, runId))
          ? [{ ...item, viewerCanAccept: true }]
          : [];
      }),
    );
    return shown.flat();
  }

  /** See `stoppedFlowRunCache`: one read at a time, for every reader. */
  private readStoppedFlowRuns(): Promise<StoppedFlowRun[]> {
    const now = Date.now();
    const { decisionCount } = this.flowRunService;
    if (
      this.stoppedFlowRunCache &&
      this.stoppedFlowRunCache.decisionCount === decisionCount &&
      this.stoppedFlowRunCache.expiresAt > now
    )
      return this.stoppedFlowRunCache.runs;
    const runs = this.sources.stoppedFlowRuns!().catch(() => []);
    this.stoppedFlowRunCache = {
      runs,
      decisionCount,
      expiresAt: now + STOPPED_FLOW_RUN_CACHE_TTL_MS,
    };
    return runs;
  }

  /** See `gateReviewCache`. */
  private async readGateReviews(): Promise<PausedGateReviewAggregate> {
    const now = Date.now();
    if (this.gateReviewCache && this.gateReviewCache.expiresAt > now) {
      return this.gateReviewCache.aggregate;
    }
    const aggregate = await this.listGateReviews!();
    this.gateReviewCache = {
      aggregate,
      expiresAt: now + GATE_REVIEW_CACHE_TTL_MS,
    };
    return aggregate;
  }

  private projectDevicePairingItems(
    authority: SessionReadAuthority,
    activeNotifications: Notification[],
    viewerCanDecide: boolean,
    decisionFor?: PairingDecisionFor,
  ): DevicePairingAttentionItem[] {
    if (isHostedSessionReadAuthority(authority)) return [];
    const pairing = this.resolvePairingRequests?.();
    if (!pairing) return [];
    const now = Date.now();
    return (
      pairing
        .listRequests()
        // A `confirmed` request is already decided (waiting on the device's
        // exchange), and an expired one cannot be approved — neither needs
        // the user. Same filters `DevicePairingNotificationProvider.poll`
        // applies before announcing a request.
        .filter((request) => request.status === 'pending')
        .filter((request) => request.expiresAt > now)
        .map((request) => {
          const timestamp = new Date(request.createdAt).toISOString();
          const notificationId = activeNotifications.find(
            (notification) =>
              notification.source === DEVICE_PAIRING_NOTIFICATION_SOURCE &&
              notification.metadata?.requestId === request.requestId,
          )?.id;
          // What a device calls itself, and what it asks for, is for the
          // people who can decide it. Every other reader of this inbox still
          // learns that a request is waiting (and gets the remedy), but not
          // whose or what: the audience is decided here, not by hiding it in
          // the page.
          // Per request and per action, never one answer for the whole list:
          // the same viewer may decide an ordinary request and neither
          // direction of a delegation.
          const decision = viewerCanDecide
            ? (decisionFor?.({
                pairingRequest: request,
                kind: request.kind ?? 'device',
                scope: request.scope,
                ...(request.requireAccountBinding
                  ? { requireAccountBinding: true }
                  : {}),
              }) ?? { approve: true, deny: true })
            : { approve: false, deny: false };
          // Decidable when either action is open: a viewer who can do neither
          // is told one is waiting, not whose or what.
          const decidable = decision.approve || decision.deny;
          // Only the connect dialog offers the choice of whose device it is.
          const reviewAccount =
            request.requireAccountBinding ||
            request.accountCandidate !== undefined;
          return {
            id: `device-pairing:${request.requestId}`,
            kind: 'device-pairing' as const,
            requestInstanceId: pairingRequestInstance(request.requestId),
            title: 'A device is asking to connect',
            body: reviewAccount
              ? 'A device is waiting for approval on this Station.'
              : decidable
                ? `${request.deviceName} is waiting for approval on this Station.`
                : 'A device is waiting for approval on this Station.',
            createdAt: timestamp,
            updatedAt: timestamp,
            deviceName: decidable ? request.deviceName : 'A device',
            ...(reviewAccount ? { requiresAccountBinding: true as const } : {}),
            // What it asks for, to a viewer who can decide it. Only an
            // ordinary device request may be trimmed, so only it carries
            // `requestedScope` (a client that reads that field offers the
            // approver boxes to untick, and the route refuses a scope override
            // for a delegation). A delegation is approved as asked: it is
            // marked as one and its scope goes in a field no older client
            // edits. An account-bound grant is reviewed in the connect dialog.
            ...(decidable && !reviewAccount
              ? {
                  ...(request.kind === 'delegation'
                    ? {
                        delegationScope: request.scope,
                        ...('mayShareLoad' in decision && decision.mayShareLoad
                          ? { offersLoadSharing: true as const }
                          : {}),
                      }
                    : {
                        requestedScope: request.scope,
                        unchosenScope: unchosenApprovalScope(request),
                      }),
                  requestKind: request.kind ?? 'device',
                }
              : {}),
            // Derived at the HTTP seam from the boundary's own predicate and
            // the approve and deny routes' kind rules — see `list()`'s
            // `viewer` option. The card renders each action only when its own
            // flag is true; a viewer who can do neither gets the remedy
            // instead of dead buttons.
            ...(decidable && decision.deviceOwner
              ? {
                  deviceOwner: decision.deviceOwner,
                  ...(decision.ownDeviceActsAsOwner
                    ? { ownDeviceActsAsOwner: true as const }
                    : {}),
                }
              : {}),
            ...(decidable && decision.deviceOwner && request.requester
              ? {
                  requesterLogin: request.requester.login,
                  ...(decision.ownerHostLogin
                    ? { ownerHostLogin: true as const }
                    : {}),
                }
              : {}),
            viewerCanDecide: decidable,
            viewerCanApprove: decision.approve,
            ...(decision.approve &&
            'numberEntry' in decision &&
            decision.numberEntry
              ? { numberEntry: decision.numberEntry }
              : {}),
            viewerCanDeny: decision.deny,
            openHref: `${INBOX_PATH}?pairing=${encodeURIComponent(request.requestId)}`,
            source: {
              requestId: request.requestId,
              ...(notificationId ? { notificationId } : {}),
            },
          };
        })
    );
  }

  /**
   * Pull request feedback that needs a person, one item per pull request,
   * only for a Session in `sessionsById` (already filtered by the reader's
   * authority), named after that Session's Project. `updatedAt` is the
   * source's own `at`, so acknowledging holds until the next pause.
   */
  private projectPullRequestFeedback(
    authority: SessionReadAuthority,
    sessionsById: ReadonlyMap<string, OrchestrationSessionSummary>,
    activeNotifications: Notification[],
    mayChange: ((conversationId: string) => boolean) | undefined,
  ): PullRequestFeedbackAttentionItem[] {
    if (isHostedSessionReadAuthority(authority)) return [];
    let sources: readonly PullRequestFeedbackAttentionSource[];
    try {
      sources = this.sources.pullRequestFeedback?.attentionSources() ?? [];
    } catch {
      // A store that cannot be read is not a reason to fail the inbox.
      return [];
    }
    return sources.flatMap((source) => {
      const session = sessionsById.get(source.sessionId);
      if (!session) return [];
      const tag = pullRequestFeedbackNoticeTag(
        source.prKey,
        source.reason,
        source.at,
      );
      const notificationId = activeNotifications.find(
        (notification) =>
          notification.source === PULL_REQUEST_FEEDBACK_NOTIFICATION_SOURCE &&
          notification.metadata?.dedupeTag === tag,
      )?.id;
      const projectSlug = sessionProjectSlug(session);
      const waiting = source.waiting?.reduce(
        (total, entry) => total + entry.count,
        0,
      );
      return [
        {
          id: pullRequestFeedbackAttentionId(source.prKey),
          kind: 'pull-request-feedback' as const,
          ...pullRequestFeedbackAttentionCopy(source),
          createdAt: source.at,
          updatedAt: source.at,
          sessionId: source.sessionId,
          ...(projectSlug ? { projectSlug } : {}),
          source: {
            conversationId: source.conversationId,
            identity: source.identity,
            ...(notificationId ? { notificationId } : {}),
          },
          reason: source.reason,
          ...(source.cap ? { cap: source.cap } : {}),
          headSha: source.headSha,
          ...(source.failing?.length ? { failing: source.failing } : {}),
          ...(waiting ? { waiting } : {}),
          ...(source.url ? { pullRequestUrl: source.url } : {}),
          openHref: sessionOpenHref(session),
          viewerMayChange: mayChange?.(source.conversationId) ?? false,
        },
      ];
    });
  }

  /**
   * Liveness oracle for registry-backed approval-request notifications.
   * `ApprovalRegistry` is intentionally in-memory only (never persisted,
   * unlike `NotificationService`'s JsonFileStore) — a process restart while
   * a registry-backed approval notification is still `delivered`/`pending`
   * leaves that notification behind with no backing `ApprovalRegistry`
   * entry, so accept/decline resolve against an `approvalId` the registry no
   * longer has and the item would otherwise sit in "Needs attention"
   * forever. Orchestration-kind (session/request-backed) approvals are
   * deliberately left unfiltered here: session presence in
   * `listSessionReadModel` is not a reliable proxy for one specific
   * request's liveness (a live session can still complete unrelated
   * in-flight requests), and no adapter currently exposes a shared
   * per-request liveness lookup to check against instead.
   */
  private isApprovalLive(notification: Notification): boolean {
    if (!this.approvalRegistry) return true;
    const metadata = notification.metadata ?? {};
    if (stringValue(metadata.requestKind) !== 'registry') return true;
    const approvalId = stringValue(metadata.approvalId);
    if (!approvalId) return true;
    return this.approvalRegistry.has(approvalId);
  }

  /**
   * archive#1284 (AC3) / archive#1745: an orchestration-kind approval
   * notification whose backing session has nothing left that could answer
   * the request. `isApprovalLive` above covers the registry-kind case only —
   * it says so explicitly, because "session presence" is not per-request
   * liveness — which leaves exactly this shape uncovered: a session that
   * ended without a drained `request.resolved` leaves its notification
   * behind with nothing in the normal event path to ever clear it.
   *
   * archive#1745 moved the whole cancellation here. This used to cover only
   * the `past_resume` half; the `provider_absent` half was covered by a
   * boot-time pass that WROTE a synthetic `request.resolved`, with a
   * `providerRegistrationSettled` barrier in front of it because that write
   * was irreversible. The summary's `answerability` decoration answers both
   * arms as a derivation, so the card disappears while nothing can answer it
   * and comes back by itself if a late-registering plugin makes the session
   * answerable again. Nothing is persisted and nothing needs repairing.
   *
   * READ OFF THE SUMMARY, not recomputed: these are the same summaries
   * `listSessionReadModel` already returned, decorated at emission by
   * `projectRequestAnswerability` (`open-requests.ts`), where the predicate's
   * own choice of lifecycle test and why the attachment check comes first are
   * documented. One derivation, so this surface and the inbox cannot drift.
   *
   * Registry-kind notifications have no orchestration session to check and
   * are left alone here, the same scope boundary `isApprovalLive` draws; a
   * notification whose session hasn't loaded into `sessionsById` at all is
   * left unfiltered too (absence here is "unknown", never "ended").
   */
  private isNotificationSessionUnanswerable(
    notification: Notification,
    sessionsById: Map<string, OrchestrationSessionSummary>,
  ): boolean {
    const metadata = notification.metadata ?? {};
    if (stringValue(metadata.requestKind) !== 'orchestration') return false;
    const threadId = stringValue(metadata.threadId);
    if (!threadId) return false;
    const session = sessionsById.get(threadId);
    if (!session) return false;
    return !session.answerability.answerable;
  }
}

/** Where an install proposal's code would come from, for a row title. */
function installSubject(source: string): string {
  try {
    const resolved = resolvePluginProposalSource(source);
    return resolved.kind === 'git'
      ? `from ${resolved.host}`
      : 'from a local folder';
  } catch {
    return 'from an unrecognized source';
  }
}

function isApprovalNotification(notification: Notification): boolean {
  return notification.category === 'approval-request';
}

/** The latest still-open request in a `collectOpenRequests` map, if any. */
function latestOpenRequestFromMap(
  requests: Map<string, RequestOpenedEvent>,
): RequestOpenedEvent | null {
  const values = Array.from(requests.values());
  return values.length ? values[values.length - 1] : null;
}

/**
 * Honest, minimal copy for the genuine fallback case: a session is
 * `needs_input`/`review_pending`/`blocked` (e.g. via a
 * `session.state-changed` transition) but has no resolvable open
 * `request.opened` event behind it. Keeps an item — never regresses to
 * nothing — but the body says plainly that no request detail is available
 * rather than implying it exists.
 *
 * Keyed by the awaiting `via`, not the projected item kind — a blocked
 * session projects kind `needs_input` (archive#3227 B1) but must say it is
 * blocked, with the recorded `blockedReason` as the cause when one exists
 * (the same field `buildSessionFailedItem` reads; absence stays absence,
 * never an invented cause).
 */
/**
 * The paired Station's reported request, shaped only for presentation (never
 * stored or dispatched): its type and title, and nothing it did not send.
 * Undefined unless the peer reported a known type.
 */
function peerOpenRequestForPresentation(
  session: OrchestrationSessionSummary,
): RequestOpenedEvent | undefined {
  if (session.delegation?.environmentKind !== 'peer') return undefined;
  const request = session.delegation.peerPendingRequest;
  if (!request?.type) return undefined;
  return {
    eventId: `peer-request:${request.id}`,
    provider: session.provider,
    threadId: session.threadId,
    createdAt: request.observedAt,
    method: 'request.opened',
    requestId: request.id,
    requestType: request.type,
    title: request.title ?? '',
    ...(request.allowedDecisions
      ? { allowedDecisions: request.allowedDecisions }
      : {}),
  };
}

/**
 * How far apart the chats of one restart can lie: Station settles those it cut
 * off one after another as it starts.
 */
const ONE_RESTART_MS = 2 * 60_000;

/** Gives the chats that one restart cut off the same mark, so a list can show them as one row. */
function markRestarts<Item extends AttentionItem>(
  items: readonly Item[],
): Item[] {
  const marks = new Map<string, string>();
  let together: Item[] = [];
  let last = Number.NEGATIVE_INFINITY;
  const close = () => {
    const [first] = together;
    if (first && together.length > 1)
      for (const { id } of together) marks.set(id, first.updatedAt);
    together = [];
  };
  const cutOff = items
    .filter((item) => item.kind === 'needs_input' && item.interrupted)
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  for (const item of cutOff) {
    const at = Date.parse(item.updatedAt);
    if (at - last > ONE_RESTART_MS) close();
    together.push(item);
    last = at;
  }
  close();
  return items.map((item) => {
    const restart = marks.get(item.id);
    return restart ? { ...item, restart } : item;
  });
}

/** Entries that say what state a chat is in, not what else it holds. */
const CHAT_STATE_KINDS: ReadonlySet<AttentionItem['kind']> = new Set([
  'needs_input',
  'review_pending',
  'session-failed',
]);

/**
 * An entry about a chat, or a Task without one, is put off with it, as Home
 * and the chat list do it. A chat that asks or failed has waited since it came to do so, not since
 * it last changed. Every other entry has a time of its own: a chat that only
 * finished an answer must not end the snooze. An engine that needs a sign-in
 * only names the chat it was found in: the two are put off apart.
 */
function snoozeSubject(
  item: AttentionItem,
  sessionsById: ReadonlyMap<string, OrchestrationSessionSummary>,
): SnoozeSubject {
  const threadId =
    item.sessionId ??
    ('threadId' in item.source ? item.source.threadId : undefined);
  if (!threadId)
    return {
      id: item.id,
      key:
        item.kind === 'task-question'
          ? taskWorkKey(item.source.taskId)
          : entrySnoozeKey(item.id),
      since: item.updatedAt,
    };
  const session = sessionsById.get(threadId);
  return {
    id: item.id,
    key: isEngineRequest(item)
      ? entrySnoozeKey(item.id)
      : (item.conversationId ?? session?.conversationId ?? threadId),
    since:
      (CHAT_STATE_KINDS.has(item.kind) && session?.lifecycleChangedAt) ||
      item.updatedAt,
  };
}

function sessionConversationId(session: OrchestrationSessionSummary): string {
  return session.conversationId ?? session.threadId;
}

function fallbackLifecyclePresentation(
  via: SessionAwaitingVia,
  blockedReason?: string,
  interrupted = false,
  work?: InterruptedWork,
): { title: string; body?: string } {
  switch (via) {
    case 'needs_input':
      // Recovery stamps a cut-off turn `needs_input`: nobody asked anything.
      if (interrupted)
        return {
          title: SESSION_STATUS_WORDS.interrupted,
          ...(work ? { body: INTERRUPTION_SENTENCES[work] } : {}),
        };
      return {
        title: 'Input needed',
        body: 'Waiting on this session — no request details are available.',
      };
    case 'review_pending':
      return {
        title: 'Review pending',
        body: 'This session is pending review — no request details are available.',
      };
    case 'blocked':
      return {
        title: 'Session blocked',
        body: blockedReason
          ? truncate(blockedReason, MAX_DESCRIPTION_LENGTH)
          : 'This session is blocked — no request details are available.',
      };
  }
}

/**
 * Bound on a session's own `displayTitle` when it becomes an attention row's
 * headline (archive#3203). `displayTitle` is already server-normalized and
 * bounded upstream; this is a display bound for a one-line row, not a
 * sanitation claim about the field.
 */
const MAX_SESSION_TITLE_LENGTH = 120;

/**
 * A Flow gate's console-projected outcome, translated into the inbox's
 * verdict vocabulary (never "approval" — a gate evaluates evidence,
 * docs/glossary.md). `route-back` asks for rework at an earlier step
 * (including the recovery-step-escalation case), a `block` without an
 * exhausted retry budget is a routine in-progress block (nothing for a
 * human to decide yet), and a `block` with `limit_exceeded` is the point a
 * human exception decision is genuinely pending — verified against
 * @kontourai/flow's `routeBackDecision` (flow-definition.ts ~425-456).
 */
function projectGateOutcome(
  gate: FlowConsoleGateProjection,
  session: OrchestrationSessionSummary,
  runId: string,
  projectSlug: string,
): AttentionItem | null {
  const openHref = `/projects/${encodeURIComponent(projectSlug)}/flow-console?run=${encodeURIComponent(runId)}`;
  const base = {
    createdAt: session.updatedAt,
    updatedAt: session.updatedAt,
    sessionId: session.threadId,
    // #2064 (D4): a gate always binds inside a project workspace — the caller
    // has already refused to project a gate item without one.
    projectSlug,
    openHref,
    source: {
      threadId: session.threadId,
      runId,
      gateId: gate.id,
      projectSlug,
    },
  };

  if (gate.status === 'route-back') {
    return {
      ...base,
      id: `gate-route-back:${runId}:${gate.id}`,
      kind: 'gate-route-back',
      title: `Route back: ${gate.step_id}`,
      ...(gate.route_back_to ? { routeBackTo: gate.route_back_to } : {}),
      ...(typeof gate.attempt === 'number' ? { attempt: gate.attempt } : {}),
      ...(typeof gate.max_attempts === 'number'
        ? { maxAttempts: gate.max_attempts }
        : {}),
    };
  }

  if (gate.status === 'block') {
    if (gate.limit_exceeded) {
      return {
        ...base,
        id: `gate-exception:${projectSlug}:${runId}:${gate.id}`,
        kind: 'gate-exception',
        requestInstanceId: gateExceptionInstance(
          projectSlug,
          runId,
          gate.id,
          gate.attempt,
        ),
        title: `Exception pending: ${gate.step_id}`,
        limitExceeded: true,
      };
    }
    return {
      ...base,
      id: `gate-blocked:${runId}:${gate.id}`,
      kind: 'gate-blocked',
      title: `Blocked: ${gate.step_id}`,
    };
  }

  return null;
}

/**
 * archive#3203: everything a `session-failed` row needs to say WHAT failed,
 * WHY, and WHICH session it was. Every field is read off the summary this
 * projection already holds, and a field the summary did not record is OMITTED
 * rather than filled with a placeholder. Exported for the orchestration tests
 * that check a failed summary's bell body.
 *
 * `title` is the session's own `displayTitle`. It used to be the literal
 * `'Session failed'`, which `attentionKindLabel` already renders as the row's
 * eyebrow — so the reported tray showed those three words twice per row and
 * three failures from three sessions were indistinguishable. It falls back to
 * `UNTITLED_CHAT_TITLE`, never a thread id (archive#3139).
 *
 * The fallback deliberately does NOT re-derive `sessionTitle`'s engine-named
 * branch ("Claude Code session") from src-ui/src/utils/sessionDisplay.ts: that
 * precedence, and the provider→label table under it, live UI-side, and a
 * server-side copy is the drift archive#3139 was. The engine reaches the row as the
 * raw `engine` id instead and the UI labels it with its own table, so there is
 * one table, not two.
 *
 * `body` stays the recorded `blockedReason` — `session-lifecycle-service`
 * mirrors the last `runtime.error` message into it, the same basis
 * `useMutableSessionDetailState`'s `failureText` falls back to — and is absent
 * when nothing was recorded. Nothing here invents a cause; the UI renders that
 * absence as "no failure detail was recorded".
 */
export function buildSessionFailedItem(
  session: OrchestrationSessionSummary,
): SessionFailedAttentionItem {
  const displayTitle = session.displayTitle?.trim();
  const agent = session.delegation?.targetId ?? session.assignedAgentSlug;
  return {
    id: `session-failed:${session.threadId}`,
    kind: 'session-failed',
    ...(session.terminalAttribution?.code
      ? { code: session.terminalAttribution.code }
      : {}),
    ...(session.terminalAttribution?.turnId
      ? { turnId: session.terminalAttribution.turnId }
      : {}),
    title: displayTitle
      ? truncate(displayTitle, MAX_SESSION_TITLE_LENGTH)
      : UNTITLED_CHAT_TITLE,
    ...(session.blockedReason
      ? { body: truncate(session.blockedReason, MAX_DESCRIPTION_LENGTH) }
      : {}),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    sessionId: session.threadId,
    // #2064 (D4): see `projectLifecycle` — the same derivation, omitted for a
    // project-less session rather than guessed.
    ...(sessionProjectSlug(session)
      ? { projectSlug: sessionProjectSlug(session) }
      : {}),
    ...sessionDestination(session),
    source: { threadId: session.threadId },
    ...(session.delegation?.environmentKind === 'peer'
      ? {}
      : { engine: session.provider }),
    ...(session.failureCode ? { failureCode: session.failureCode } : {}),
    ...(agent ? { agent } : {}),
    ...(session.blockedReason && session.terminalFailure
      ? { failure: session.terminalFailure }
      : {}),
  };
}

/**
 * Whether this reader can do what the item asks for. A kind whose routes have
 * their own rule was judged by it when the item was built; what belongs to a
 * chat goes by the chat's one rule. Undefined claims nothing: the item is sent
 * only to those who can act on it, or nobody asked.
 */
function viewerMayAct(
  item: AttentionItem,
  viewer: {
    mayDecidePairingRequests?: boolean;
    mayChangePullRequestFeedback?: unknown;
    mayCommandChat?: (threadId: string) => boolean;
    mayPost?: (path: string) => boolean;
  },
): boolean | undefined {
  switch (item.kind) {
    case 'device-pairing':
      return viewer.mayDecidePairingRequests === undefined
        ? undefined
        : item.viewerCanDecide;
    case 'pull-request-feedback':
      return viewer.mayChangePullRequestFeedback
        ? item.viewerMayChange
        : undefined;
    case 'proposed-change':
      return viewer.mayPost?.(
        `/api/proposed-changes/${encodeURIComponent(item.source.proposedChangeId)}/approve`,
      );
    case 'gate-review':
      return viewer.mayPost?.(
        `/api/projects/${encodeURIComponent(item.source.projectSlug)}/flow/runs/run/reviews/continue`,
      );
    case 'approval':
    case 'needs_input':
    case 'review_pending':
    case 'session-failed':
    case 'gate-blocked':
      // The engine's sign-in, and sent only to whoever can do that.
      if (item.kind === 'session-failed' && item.signInNeeded) return undefined;
      // Another Station's request has the rule of the route that answers it.
      if ('viewerCanRespond' in item && item.viewerCanRespond !== undefined)
        return item.viewerCanRespond;
      return item.sessionId
        ? viewer.mayCommandChat?.(item.sessionId)
        : viewer.mayPost?.(CHAT_COMMANDS_PATH);
    default:
      return undefined;
  }
}

/**
 * One expired sign-in stops every chat and every automation run on that
 * engine, and one sign-in repairs them all: the newest row stands for them.
 */
function foldSignInRefusals(
  visible: AttentionItem[],
  earlier: Map<string, string[]>,
): void {
  const newest = new Map<string, SessionFailedAttentionItem>();
  const refusals = visible.filter(
    (item): item is SessionFailedAttentionItem =>
      item.kind === 'session-failed' &&
      item.failureCode === ENGINE_SIGN_IN_REQUIRED_CODE &&
      item.engine !== undefined,
  );
  for (const item of refusals) {
    const known = newest.get(item.engine!);
    if (!known || item.updatedAt > known.updatedAt)
      newest.set(item.engine!, item);
  }
  for (const item of refusals) {
    const row = newest.get(item.engine!)!;
    if (row === item) continue;
    const { threadId } = item.source;
    earlier.set(row.source.threadId, [
      ...(earlier.get(row.source.threadId) ?? []),
      threadId,
      ...(earlier.get(threadId) ?? []),
    ]);
    visible.splice(visible.indexOf(item), 1);
  }
}

/**
 * The entry each cut-off chat keeps. A restart in the middle of Continue cuts
 * off the chat's next Session too; that is one chat to continue, not two.
 */
function newestCutOff(
  items: readonly (AttentionItem | null)[],
  sessionsById: ReadonlyMap<string, OrchestrationSessionSummary>,
): ReadonlyMap<string, string> {
  const newest = new Map<string, { id: string; at: string }>();
  for (const item of items) {
    if (item?.kind !== 'needs_input' || !item.interrupted) continue;
    const at =
      sessionsById.get(item.source.threadId)?.lifecycleChangedAt ??
      item.updatedAt;
    const known = newest.get(item.interrupted.conversationId);
    if (!known || at > known.at)
      newest.set(item.interrupted.conversationId, { id: item.id, at });
  }
  return new Map([...newest].map(([chat, { id }]) => [chat, id]));
}

/**
 * Only a readable current Session can supersede a failure. If it recovered,
 * the old failure leaves attention. If it failed too, its row also represents
 * the earlier threads' stored notifications. Keep the current id and version
 * for acknowledgement and snooze.
 */
function foldSupersededFailures(
  items: readonly (AttentionItem | null)[],
  sessionsById: ReadonlyMap<string, OrchestrationSessionSummary>,
): AttentionItem[] {
  const earlier = new Map<string, string[]>();
  const visible: AttentionItem[] = [];
  const cutOff = newestCutOff(items, sessionsById);
  for (const item of items) {
    if (!item) continue;
    const chat = item.kind === 'needs_input' && item.interrupted;
    if (chat && cutOff.get(chat.conversationId) !== item.id) continue;
    if (item.kind === 'session-failed') {
      const { threadId } = item.source;
      const current = sessionsById.get(threadId)?.currentSessionId;
      if (current && current !== threadId && sessionsById.has(current)) {
        const previous = earlier.get(current) ?? [];
        previous.push(threadId);
        earlier.set(current, previous);
        continue;
      }
    }
    visible.push(item);
  }
  foldSignInRefusals(visible, earlier);
  return visible.map((item) => {
    if (item.kind !== 'session-failed') return item;
    const ids = earlier.get(item.source.threadId);
    return ids
      ? {
          ...item,
          earlierFailureCount: ids.length,
          earlierFailureThreadIds: ids,
        }
      : item;
  });
}

/**
 * #2064 (D4): the ONE derivation of which project a session's attention item
 * belongs to — delegation binding first, then the session's own slug, which
 * is the precedence `sessionOpenHref` already used to decide where the item's
 * link lands. The count and the link therefore name the same project by
 * construction; two spellings of this precedence would eventually disagree.
 */
function sessionProjectSlug(
  session: OrchestrationSessionSummary,
): string | undefined {
  return session.delegation?.projectSlug ?? session.projectSlug;
}

function sessionDestination(session: OrchestrationSessionSummary) {
  if (session.delegation?.environmentKind !== 'peer')
    return { openHref: sessionOpenHref(session) };
  const { environmentName } = session.delegation;
  return {
    environmentKind: 'peer' as const,
    ...(environmentName ? { environmentName } : {}),
    openHref: activityDeepLink({ sessionId: session.threadId }),
  };
}

function sessionOpenHref(session: OrchestrationSessionSummary): string {
  const projectSlug = sessionProjectSlug(session);
  // The href the session's notifications open (`notificationSessionHref`): the
  // chat dock on that session, inside its Project when it has one, so a row and
  // its alert land in the same place.
  //
  // A failure takes it too. archive#3203 sent one to the session reader
  // because the dock rendered none; archive#3213 gave the dock its failure
  // banner.
  return notificationSessionHref({
    sessionId: session.threadId,
    ...(projectSlug ? { projectSlug } : {}),
  });
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/**
 * 0 = live, per-event attention; 1 = a standing notice. The membership is the
 * CONTRACT's (`isStandingAttentionKind`), shared with the client's own dismiss
 * predicate — see its docblock for why one declaration governs both the
 * ordering band here and the acknowledgement refusal below.
 */
function attentionOrderBand(item: AttentionItem): number {
  return isStandingAttentionKind(item.kind) ? 1 : 0;
}

/**
 * The owner's answers after an update come in the order they unlock each
 * other: a sign-in, then a phone, then tokens and automations (which may come
 * back by themselves with those answers). Other kinds keep their order.
 */
const OWNER_ANSWER_ORDER: Partial<Record<AttentionItem['kind'], number>> = {
  'login-owner': 0,
  'device-owner': 1,
  'access-tokens-waiting': 2,
  'automations-held': 2,
};

/**
 * Puts the owner's answers in that order in the places they already hold, so
 * every other entry stays where time put it.
 */
function ownerAnswersInOrder(items: AttentionItem[]): AttentionItem[] {
  const places: number[] = [];
  const answers: AttentionItem[] = [];
  items.forEach((item, place) => {
    if (OWNER_ANSWER_ORDER[item.kind] === undefined) return;
    places.push(place);
    answers.push(item);
  });
  // Stable: within one step, newest first as sorted.
  answers.sort(
    (left, right) =>
      OWNER_ANSWER_ORDER[left.kind]! - OWNER_ANSWER_ORDER[right.kind]!,
  );
  places.forEach((place, index) => {
    items[place] = answers[index]!;
  });
  return items;
}

function compareAttentionItems(
  left: AttentionItem,
  right: AttentionItem,
): number {
  return (
    attentionOrderBand(left) - attentionOrderBand(right) ||
    Date.parse(right.updatedAt) - Date.parse(left.updatedAt) ||
    left.id.localeCompare(right.id)
  );
}

/** Bound on a stored approval notification's title when it is shown. */
const MAX_STORED_APPROVAL_TITLE_LENGTH = 200;

/**
 * #3382: a stored approval notification (a registry approval, or an
 * orchestration request that no longer resolves) shown beside its persisted
 * Allow and Deny. Its title and body were written raw by whoever raised it,
 * so they are put in display form here, at read time: rows stored before
 * this change are covered too.
 */
function storedApprovalPresentation(notification: {
  title: string;
  body?: string;
}): { title: string; body?: string } {
  const body = notification.body
    ? displayRequestMultilineText(notification.body, MAX_DESCRIPTION_LENGTH)
    : undefined;
  return {
    title:
      displayRequestText(
        notification.title,
        MAX_STORED_APPROVAL_TITLE_LENGTH,
      ) || 'Approval requested',
    ...(body ? { body } : {}),
  };
}
