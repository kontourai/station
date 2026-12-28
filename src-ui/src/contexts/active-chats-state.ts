import type { ChatHostImageMap } from '@kontourai/station-contracts/chat-host-images';
import type {
  ChildWorkItem,
  ChildWorkKind,
  ChildWorkModel,
  ChildWorkSummarySource,
  ChildWorkTerminalDisplayStatus,
} from '@kontourai/station-contracts/child-work';
import type { ClientOriginSender } from '@kontourai/station-contracts/client-origin';
import { isLowContentPrompt } from '@kontourai/station-contracts/conversation-title';
import type { ExpectedCredentialSelection } from '@kontourai/station-contracts/execution-target';
import type { InputRequestRecord } from '@kontourai/station-contracts/input-request';
import type {
  ConversationHandoffProjection,
  ConversationOpenResolution,
  ConversationTurnActivity,
} from '@kontourai/station-contracts/orchestration';
import type { ProviderDurabilityProfile } from '@kontourai/station-contracts/provider';
import {
  type ApprovalMode,
  type EngineApprovalReviewer,
  type EngineId,
  isApprovalMode,
} from '@kontourai/station-contracts/provider';
import type { ConversationEngineMcpServer } from '@kontourai/station-contracts/runtime';
import type {
  FlowGateDiagnosticDetails,
  FlowGateVerdict,
  FlowRunFreshness,
} from '@kontourai/station-contracts/runtime-events';
import { type ExecutionMode } from '@kontourai/station-contracts/tool';
import type { TurnChangedFiles } from '@kontourai/station-contracts/turn-changed-files';
import type { UIBlock } from '@kontourai/station-contracts/ui-block';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import type {
  ToolRequestRuleGrant,
  ToolRequestServerGrant,
  ToolRequestSessionGrant,
} from '@kontourai/station-shared/tool-request-preview';
import type { ChatStationBindingV1 } from '../connections/station-connection';
import { readChatStationBinding } from '../connections/station-state';
import type { PeerChatBinding } from '../lib/peer-chat';
import {
  passivePeerChatBackup,
  readPeerChatBinding,
  readPeerChatMessages,
} from '../lib/peer-chat';
import {
  type RetainedChatTranscript,
  readRetainedChatTranscript,
} from '../lib/retained-chat-transcript';
import {
  readSkillExperienceDraft,
  type SkillExperienceDraft,
} from '../lib/skill-experience-draft';
import type {
  ComposerAttachmentStageSnapshot,
  FileAttachment,
  UnacknowledgedDecision,
  UnsentMessageRecord,
} from '../types';
import {
  newerConversationActivity,
  serverTurnLive,
} from '../utils/conversation-activity';
import { displayTitleFromPrompt } from '../utils/display-title';

export type { UnsentMessageRecord } from '../types';

import {
  type FullAccessRefusalNotice,
  migratedApprovalPick,
  withoutLegacyApprovalMode,
} from '../utils/approvalMode';
import type { EffectiveModelSource } from '../utils/execution';
import type { PlanArtifact } from '../utils/planArtifacts';
import {
  isPlainRecord,
  optionalString,
  plainRecordOrUndefined,
  readAttachmentStages,
  readFlowRunBinding,
  readPlanArtifact,
  readQueuedMessageFailure,
  readUnsentMessages,
  stringList,
} from './persisted-chat-shape';

export type ChatRole = 'user' | 'assistant' | 'system';

export type FlowRunBinding = {
  runId: string;
  definitionId: string;
  cwd?: string;
  resumed: boolean;
  /** The run's step at attach time (archive#189). */
  currentStep?: string;
  /**
   * What the run has evaluated, as the SERVER derived it: seeded from
   * `flow.run-attached` and replaced wholesale by each `flow.gate-verdict`
   * for this run. Never computed client-side — see `foldVerdictIntoBinding`.
   * Absent when the server did not report it; present-and-empty is the honest
   * "never evaluated" that the Flow-gated chip and transcript marker must
   * show instead of implying the binding alone means progress. It is
   * PERSISTED, so it must be kept current — a stale attach snapshot would
   * outlive the evaluation it describes and survive a reload.
   */
  freshness?: FlowRunFreshness;
};

export type FlowGateVerdictInfo = {
  runId: string;
  verdict: FlowGateVerdict;
  diagnostics?: FlowGateDiagnosticDetails;
  gateId?: string;
  summary?: string;
  nextAction?: string;
  routeBackTo?: string;
  attempt?: number;
  maxAttempts?: number;
  missing?: string[];
  reportPaths?: { json: string; markdown: string };
  exceptionRequired?: boolean;
};

export type ChatContentPart = {
  type:
    | 'text'
    | 'reasoning'
    | 'image'
    | 'tool-invocation'
    | 'file'
    | 'ui-block'
    | 'flow-run-attached'
    | 'flow-gate-verdict'
    // Persisted SDK refresh parts arrive as `tool-<toolName>`.
    | (string & {});
  content?: string;
  /** The engine item that streamed this text or reasoning part. */
  itemId?: string;
  url?: string;
  /** See `MessagePart.blobRef` — the bytes are fetched, not inline. */
  blobRef?: string;
  image?: string;
  mediaType?: string;
  name?: string;
  uiBlock?: UIBlock;
  toolCallId?: string;
  /** Durable terminal result event; absent on a non-terminal tool part. */
  sourceEventId?: string;
  // Flat `tool-invocation` tool-part fields — the single chat tool vocabulary.
  toolName?: string;
  /** See `MessagePart.toolKind`: the engine's own category, when reported. */
  toolKind?: string;
  /** See `MessagePart.toolTitle` and `toolServerTitle`. */
  toolTitle?: string;
  toolServerTitle?: string;
  purpose?: string;
  server?: string;
  originalName?: string;
  args?: any;
  input?: any;
  result?: any;
  output?: any;
  htmlReply?: import('@kontourai/station-contracts/html-reply').HtmlReplyReference;
  claudeArtifact?: import('@kontourai/station-contracts/claude-artifact').ClaudeArtifactLink;
  stationControlRefusal?: import('@kontourai/station-contracts/station-control-refusal').StationControlRefusalView;
  error?: string;
  errorText?: string;
  state?: string;
  isError?: boolean;
  needsApproval?: boolean;
  approvalId?: string;
  /** #2316: see `MessagePart.approvalThreadId` in `packages/shared/src/conversation-message.ts`. */
  approvalThreadId?: string;
  /** Station's own sentence about a refused sign-in, not the agent's work. */
  failureText?: boolean;
  /** #2316: see `MessagePart.approvalEventId`. */
  approvalEventId?: string;
  /** See `MessagePart.approvalContentEvent`. */
  approvalContentEvent?: import('@kontourai/station-contracts/runtime-events').CanonicalRuntimeEvent;
  /** See `MessagePart.spilledText`. */
  spilledText?: import('@kontourai/station-shared/conversation-message').MessagePart['spilledText'];
  /** See `MessagePart.contentThreadId`. */
  contentThreadId?: string;
  /** See `MessagePart.approvalToolName`. */
  approvalToolName?: string;
  /** #2915: see `MessagePart.approvalSessionGrant`. */
  approvalSessionGrant?: ToolRequestSessionGrant;
  approvalOnceUnavailable?: true;
  allowedDecisions?: import('@kontourai/station-contracts/input-request').AllowedApprovalDecision[];
  /** See `MessagePart.approvalServerGrant`. */
  approvalServerGrant?: ToolRequestServerGrant;
  /** See `MessagePart.approvalRuleGrant`. */
  approvalRuleGrant?: ToolRequestRuleGrant;
  /** See `MessagePart.approvalAllGrant`. */
  approvalAllGrant?: true;
  cancelled?: boolean;
  approvalStatus?:
    | 'auto-approved'
    | 'user-approved'
    | 'user-denied'
    | 'policy-denied';
  activityAt?: string;
  /** See `MessagePart.startedAt`. */
  startedAt?: string;
  completedAt?: string;
  progressMessage?: string;
  /** Station narrowed engine-supplied tool material before this projection. */
  outputTruncated?: true;
  flowRunAttached?: FlowRunBinding;
  flowGateVerdict?: FlowGateVerdictInfo;
  conversationHandoff?: ConversationHandoffProjection;
  /** #3390: an `input-request` part's record; see `MessagePart`. */
  inputRequestRecord?: InputRequestRecord;
};

export type ChatMessage = {
  /** Refused sends remain ordinary user messages, with shared delivery controls. */
  deliveryNotice?: import('../types').ChatMessage['deliveryNotice'];
  action?: import('../types').ChatMessage['action'];
  /** Stable server/event identity when the producer provides one. */
  id?: string;
  role: ChatRole;
  content: string;
  attachments?: any[];
  contentParts?: ChatContentPart[];
  traceId?: string;
  timestamp?: number;
  /** See `ChatMessage.steerInterruptedRun` in types.ts. */
  steerInterruptedRun?: boolean;
  /** See `ChatMessage.fullAccessRefused` in types.ts. */
  fullAccessRefused?: import('@kontourai/station-contracts/runtime-events').FullAccessRefusal;
  steer?: true;
  /** See `ChatMessage.stationCheckBack` in types.ts. */
  stationCheckBack?: boolean;
  /** See `ChatMessage.stationMemoryContinuation` in types.ts. */
  stationMemoryContinuation?: boolean;
  /** See `ChatMessage.stationRestartContinuation` in types.ts. */
  stationRestartContinuation?: boolean;
  /** See `ChatMessage.turnInterruptedContinuation` in types.ts. */
  turnInterruptedContinuation?: boolean;
  /** See `ChatMessage.stationOrigin` in types.ts. */
  stationOrigin?: 'delegation' | 'automation';
  /** See `ChatMessage.rewound` in types.ts. */
  rewound?: boolean;
  /** See `ChatMessage.sender` in types.ts. */
  sender?: ClientOriginSender;
  model?: string;
  modelOptions?: Record<string, string | number | boolean>;
  /**
   * archive#1293: a stable, client-minted id assigned to an optimistically
   * appended user message (`buildOutgoingUserMessage`) so a rejected send's
   * rollback (`rejectedSendRollback`) can remove exactly that entry by id
   * rather than by array-reference identity, which silently no-ops once any
   * intervening `updateChat` (turn finalize, rehydrate, …) has replaced the
   * array. Client-only bookkeeping — never sent to or read from the server.
   */
  clientId?: string;
  /** Durable event identity on a rehydrated authored user row, never optimistic. */
  sourceEventId?: string;
  /** archive#1410: the canonical turn this assistant row projects, when known. */
  turnId?: string;
  /** Execution Session that produced this historical assistant row. */
  sessionId?: string;
  /** True only when Station observed this row settle as a normal completion. */
  answerEligible?: boolean;
  /**
   * archive#1410: the turn's provenance envelope exactly as the server sent
   * it. Untyped on purpose — the render boundary narrows it through
   * `isSupportedTurnProvenanceEnvelope`, so an envelope from a different
   * Station version degrades honestly instead of being partially read.
   */
  provenance?: unknown;
  changedFiles?: TurnChangedFiles;
  /** See `ChatMessage.hostImages` in types.ts. */
  hostImages?: ChatHostImageMap;
};

/**
 * A backgrounded child's settle, as the announcement that reports it. The
 * fields are the child-work registry's own, never derived prose: `title` is
 * the child's title and `summary` its engine-reported result, each absent
 * when the registry has none.
 */
export interface BackgroundTaskNotice {
  child?: ChildWorkItem;
  status: ChildWorkTerminalDisplayStatus;
  title?: string;
  summary?: string;
  summarySource?: ChildWorkSummarySource;
  /** Verified name of the Station whose stream supplied this notice. */
  stationName?: string;
}

/**
 * What ends an ephemeral notice. Every notice names one, so none outlives the
 * condition or moment it describes (`settleEphemeralMessages`):
 *
 * - `next-send`: the result of something the person just did (command output,
 *   a refused attempt, a confirmation). The next send they make replaces it.
 * - `turn-idle`: says something about the running turn ("send it when the
 *   turn finishes"). It goes once no turn is in flight.
 * - `turn-started`: waits for the turn to start. It goes once the open turn
 *   is known, or once no turn is in flight.
 * - `retry-settled`: the queued-retry notice. The outbox projection removes it
 *   once nothing waits to be sent (`outboundQueueProjection.ts`).
 * - `dismissed`: a failure the person must be able to read and act on, or a
 *   fact that stays true. Only dismissal (or opening another conversation)
 *   ends it; a send failure still loses its Retry after a later send.
 *
 * Never pick `dismissed` for a notice about a condition that can change. The
 * table in docs/design/chat-composer.md (Ephemeral notices) lists each kind.
 */
export type EphemeralEnd =
  | 'next-send'
  | 'turn-idle'
  | 'turn-started'
  | 'retry-settled'
  | 'dismissed';

export type EphemeralMessage = ChatMessage & {
  /** What ends this notice; see {@link EphemeralEnd}. */
  endsWhen?: EphemeralEnd;
  action?: {
    label: string;
    handler: () => void;
    /** One short line under the button: what pressing it does. */
    note?: string;
    /** Ask first with the shared unconfirmed-message discard. */
    confirm?: 'unconfirmed-discard';
    /** See `ChatMessage.action` in types.ts. */
    whileInBox?: string;
  };
  /** A lesser way on, drawn after `action`. */
  secondAction?: { label: string; handler: () => void };
  terminalSession?: boolean;
  /** #1796: rendered by `FullAccessRefusalCard`, never as Markdown. */
  fullAccessRefusal?: FullAccessRefusalNotice;
  /**
   * Rendered by `BackgroundTaskNoticeCard`. `content` keeps the plain-text
   * form of the same notice for every reader that takes text.
   */
  backgroundTaskNotice?: BackgroundTaskNotice;
  /**
   * This notice says why a SEND did not go (a refused or failed send, a queued
   * message dropped), as opposed to slash-command output or a status line. The
   * composer repeats only these, and only until a later send is accepted.
   */
  sendFailure?: boolean;
  deliveryNotice?: import('../utils/messageDeliveryState').ConversationDeliveryNotice;
  /**
   * This notice says a send was queued to be retried by itself and carries the
   * one way to discard it. A short dock hides the transcript, so the composer
   * repeats it (with that action) while the chat is still queued.
   */
  queuedRetry?: boolean;
  id?: string;
  timestamp?: number;
  /** archive#1292: the one flag every ephemeral-notice reader checks. Always
   * set by `createEphemeralMessageState` — every producer goes through
   * `addEphemeralMessage` so this (and `id`/`timestamp`) is never missing. */
  ephemeral?: boolean;
  /** Child identity on a local completion notice, for inline-card deduplication. */
  childWorkKey?: string;
  /** A Kiro progress line, replaced in place by the next report of its kind. */
  extensionStatus?: 'compaction' | 'clear';
};

export type ToolCallState = {
  id: string;
  name: string;
  args: any;
  result?: any;
  state?: string;
  error?: string;
};

export type StreamingMessage = {
  role: 'assistant';
  content: string;
  contentParts?: ChatContentPart[];
};

/**
 * Transient "what is the agent doing right now" hint for the streaming
 * indicator, fed by provider extension notifications (e.g. Claude Code's
 * `thinking/tokens` during the redacted-thinking phase, when no content
 * deltas flow at all). Cleared as soon as real content arrives and on turn
 * finalize/abort. Never persisted.
 */
export type ChatActivityHint = {
  kind: 'thinking' | 'compacting' | 'requesting' | 'retrying';
  attempt?: number;
  delayMs?: number;
  detail?: string;
};

/**
 * A provider-reported background task/subagent that outlives the assistant
 * turn (e.g. Claude Code backgrounded Task). Drives the persistent
 * "background agent working" affordance while the session is otherwise
 * idle. Derived from the child-work registry's RUNNING engine subagents
 * (`childWorkHandlers.ts`), which `child-work.updated` feeds live (#2457)
 * and the legacy `claude-code` tuples feed only on replay of older history.
 */
export type ChatBackgroundTask = {
  taskId: string;
  toolCallId?: string;
  description?: string;
  subagentType?: string;
  /** What sort of work it is (`childWorkKindOf`): an agent, a command or a monitor. */
  workKind?: ChildWorkKind;
  /** #3163: the child's own reported model, when its engine reported one. */
  model?: ChildWorkModel;
  backgrounded?: boolean;
  /**
   * Nesting depth reported by the provider: 1 for a top-level spawn, N+1 for
   * one spawned inside a depth-N agent. Absent when the provider reports no
   * depth, which is not the same claim as depth 1.
   */
  spawnDepth?: number;
  /**
   * station#1877: the EXECUTION SESSION thread that reported this subagent,
   * which is what the engine adapter keys its sessions by. The store groups
   * tasks under the owning chat's thread, and the two are not the same id —
   * addressing a task-scoped stop needs this one.
   */
  sessionThreadId?: string;
  /**
   * #2459: the per-task stop seam the CHILD itself carried
   * (`ChildWorkItem.controls.stop`). A session thread says where a stop
   * would go, not that the engine has one: a Claude child carries it; a
   * Codex child carries none.
   */
  stop?: 'provider-task-stop';
  latestTool?: string;
  /** #2457: the child's latest one-line status (`ChildWorkItem.progress`). */
  progress?: string;
};

/**
 * Raw numbers off the most recent `token-usage.updated` event for this
 * thread (archive#1299). Deliberately NOT reconciled into a
 * running session total here — the server-side fold
 * (`@kontourai/station-shared/usage-fold`) already handles the fact that
 * different engines report this event differently (Claude Code: a
 * per-turn delta; Codex: a cumulative running total — see
 * `foldUsageEvents`'s `CUMULATIVE_USAGE_PROVIDERS` docblock), and
 * reproducing that distinction client-side for a live, in-flight glimpse
 * is not worth the duplication. The authoritative post-turn number still
 * comes from the stats route (`ContextPercentage`'s refetch on
 * `messageCount` change) — this is a minimal, best-effort mirror for a
 * future live indicator, not itself wired into one yet.
 */
export type ChatLiveUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  contextTokens?: number;
  contextWindowTokens?: number;
  /** The engine's own context reading, 0-100 (`token-usage.updated.contextPercent`). */
  contextPercent?: number;
  /**
   * The latest cost the engine reported in its own unit, with its scope.
   * Shown as reported (`0.07 credits`), never as USD.
   */
  reportedCost?: { amount: number; unit: string; scope: 'turn' | 'session' };
};

/**
 * The engine's MCP servers as it last reported them (`engine-mcp.status`).
 * Engine-attributed: Station's own MCP view is elsewhere.
 */
export type ChatEngineMcpServer = ConversationEngineMcpServer;

export type ChatUIState = {
  retainedTranscript?: RetainedChatTranscript;
  stationConnectionUnavailable?: boolean;
  stationBinding?: ChatStationBindingV1;
  stationBindingInvalid?: boolean;
  stationBindingLegacy?: unknown;
  peerChat?: PeerChatBinding;
  peerChatLegacy?: unknown;
  peerChatTranscript?: unknown;
  peerChatInvalid?: boolean;
  taskShaping?: boolean;
  startComparison?: true;
  /** #5463: the app this chat was sent from, named in its header. */
  sentFromApp?: string;
  skillExperienceDraft?: SkillExperienceDraft;
  skillExperienceDraftInvalid?: boolean;
  skillExperienceActive?: boolean;
  skillExperienceMode?: 'guided' | 'alongside' | 'chat';
  input: string;
  attachments: FileAttachment[];
  /** Byte-free attachment supervision projection, safe across reload/reconnect. */
  attachmentStages?: ComposerAttachmentStageSnapshot[];
  queuedMessages: string[];
  queuedMessageMetadata?: PendingMessageMetadata[];
  pendingQueueDispatch?: { content: string; metadata: PendingMessageMetadata };
  pendingSendNow?: {
    messageId: string;
    threadId: string;
    turnId: string;
    terminalConfirmed?: true;
  };
  queueSendNowPending?: boolean;
  /** Durable offline turns, projected from IndexedDB after every app launch. */
  outboundQueuedTurns?: Array<{
    clientTurnId: string;
    content: string;
    attachments?: FileAttachment[];
    createdAt: number;
    status: 'pending' | 'invoking' | 'accepted' | 'failed' | 'may-have-started';
    lastError?: string;
    /** Preserved by the durable queue projection for pre-send merge undo. */
    mergedTurns?: Array<{ content: string }>;
    /** Station's newest delivery-lookup answer for this row's key. */
    deliveryCheck?: {
      outcome: import('@kontourai/station-contracts/orchestration').TurnDeliveryOutcome;
      checkedAt: number;
    };
    /** Written for another Station (its API base); waits for it. */
    waitingForStation?: string;
    /** Held by another window or a closed one; sent only by the user. */
    heldElsewhere?: true;
    /** The window holding this copy is proven closed. */
    heldByClosedWindow?: true;
    /**
     * Pending, but an earlier row of the same chat was not sent: the outbox
     * keeps a chat's order, so this one waits until that one is retried or
     * discarded.
     */
    behindUnsent?: true;
    /** No answer came back; Station's delivery lookup decides it. */
    awaitingLookup?: true;
    /** Claimed by a renderer still running: its send is under way there. */
    sendUnderWay?: true;
  }>;
  inputHistory: string[];
  historyIndex?: number;
  savedInput?: string;
  /**
   * archive#1795: epoch ms this chat was created, stamped once by
   * `createDefaultChatState` at `initChat` time and never updated afterward
   * a stable creation floor, not a live "now" that would re-inflate on
   * every render (that was archive#1311's bug, fixed elsewhere by anchoring
   * on a real server `updatedAt` instead of `Date.now` at read time; see
   * `useActiveChatSessions.helpers.ts`). `latestChatTimestamp`
   * (`home-view-model.ts`) seeds its reduce over `messages`/
   * `ephemeralMessages` with this instead of a literal `0`: a chat with no
   * messages yet has neither array populated, so the reduce used to bottom
   * out at its seed and epoch-0 flowed into both the recency sort and the
   * inbox bucket split, rendering as "Earlier" stamped "20668d" (days since
   * 1970). A chat that exists has an age, and it is not 56 years.
   */
  createdAt?: number;
  /**
   * archive#1224 (offline): `'queued'` means this session's latest
   * turn is sitting in the persisted outbound queue waiting for
   * reconnect — the composer stays usable (unlike `'sending'`) and the
   * turn's own pending state renders via its ephemeral system notice.
   */
  status?: 'idle' | 'sending' | 'error' | 'queued';
  isProcessingStep?: boolean;
  error?: string | null;
  abortController?: AbortController;
  /**
   * a Stop request is in flight for this session. Set before the
   * interrupt is dispatched and cleared in the `finally` that releases the
   * local stream, so the composer can disable Stop (no second command, no
   * second receipt) and show the indeterminate "Stop requested — waiting for
   * the engine" state instead of an instant claim. Session-scoped
   * bookkeeping, deliberately NOT persisted: a request in flight cannot
   * survive the page that issued it, and a restored `true` would be a
   * pending state with nothing pending behind it.
   */
  stopPending?: boolean;
  /** The reply Stop belongs to, until the transcript catches up. Never persisted. */
  stoppingTurnId?: string;
  /**
   * review: the per-turn idempotency key of a dispatch that has
   * been sent but whose `turn.started` has not arrived yet. Stop sends it with
   * the interrupt so a cancel the server has to hold (the engine session does
   * not exist yet) is bound to the turn THAT dispatch produces, instead of
   * staying armed on the thread and interrupting whatever starts next.
   * Session-scoped and not persisted — a dispatch cannot outlive its page.
   */
  pendingClientTurnId?: string;
  /**
   * Keys this window sent in this session whose turn Station has not started
   * (as far as this window knows), newest last and bounded. A bubble whose key
   * is here but which has no other delivery fact reads "Not confirmed" rather
   * than delivered. Session-scoped and not persisted, like `deliveryChecks`.
   */
  localSendKeys?: readonly string[];
  /**
   * The pending send's key when its outbox row was written before the
   * request (the send survives the app closing). Absent when the send went
   * without one: attachments, a visual skill, or storage that failed or was
   * too slow.
   */
  durableClientTurnId?: string;
  /**
   * What Station said about this chat's own sends, by send key: the delivery
   * lookup's answer while a request is slow, and `started` once Station
   * answered with the turn. Read by `messageDeliveryStateFor`. Observations,
   * not state to restore: session-scoped and not persisted (a send outliving
   * its page is the outbox's, which keeps its own answer).
   */
  deliveryChecks?: Readonly<
    Record<
      string,
      import('@kontourai/station-contracts/orchestration').TurnDeliveryOutcome
    >
  >;
  /**
   * #2309: this composer submitted a turn and the server has not reported it
   * open yet. Set by the send paths together with `status: 'sending'`, and
   * cleared by `mergeChatUpdates` the moment the server's activity shows an
   * open turn or `status` leaves `'sending'`, and by the witnessed
   * `turn.started`. It is the only client-local liveness once a server
   * activity record exists: a `status: 'sending'` outside this window (the
   * event handlers set it for any turn they witness) proves nothing.
   * Session-scoped and not persisted.
   */
  sendAwaitingTurnStart?: boolean;
  /**
   * #3157: the conversation's latest turn ended on a provider usage limit.
   * Automatic queue drains wait (the provider would refuse the follow-up, and
   * its turn would retire the resume Station holds for the reset); a turn
   * starting clears it. Set by the live `runtime.error` and by snapshots, from
   * the server's own verdict. Session-scoped and not persisted.
   */
  usageLimitStopped?: boolean;
  /**
   * #2309: the turn the record showed open when the current send window
   * began (a stopped turn not yet aborted, typically). That turn opening
   * again in the record is not this send's acknowledgement. Not persisted.
   */
  sendAwaitingPriorTurnId?: string;
  /**
   * #2309: a queue drain has popped this chat's head and not dispatched it
   * yet (`queueDrain.ts`). A second trigger for the same turn end must not
   * pop the next one meanwhile. Session-scoped, not persisted.
   */
  queueDrainSettling?: boolean;
  /**
   * #2309: a turn end found this chat's binding being re-proved and could not
   * send its queued follow-up; the revalidation sends it when it settles
   * (`resumeHeldQueueDrain`). Session-scoped, not persisted.
   */
  queueDrainHeldForOpen?: boolean;
  /** #2309: see `ConversationActivityCarrier.stopSettledTurnId`. Not persisted. */
  stopSettledTurnId?: string;
  /**
   * #2309: the server's activity record for this chat's conversation, the
   * newest by `asOfSequence` across every carrier. Liveness, Stop/steer
   * targeting and the working clock read it; the legacy fields below
   * (`orchestrationTurnOpen`, `openTurnId`) remain only as the fallback for a
   * server that does not send one. Written through
   * `ActiveChatsStore.applyConversationActivity` or any `updateChat`, which
   * both keep the newest copy (`mergeChatUpdates`). Not persisted: a reload
   * reads it fresh from the server.
   */
  conversationActivity?: ConversationTurnActivity;
  agentSlug?: string;
  agentName?: string;
  title?: string;
  conversationId?: string;
  /**
   * Replaceable execution-session identity for the next live command. The
   * store key and `conversationId` remain the durable, human-visible
   * conversation identity; this only routes session-keyed SSE, approvals and
   * interrupts after a continuation creates a child session.
   */
  currentSessionId?: string;
  /** Persisted only for a tab opened through the authoritative resolver. */
  conversationOpenState?: ConversationOpenResolution;
  /** A persisted identity is never a persisted continuation grant. */
  conversationOpenPending?: boolean;
  /** The reload point-read failed; it is an explicit non-mutable state. */
  conversationOpenFailed?: boolean;
  projectSlug?: string;
  projectName?: string;
  focusDirectoryId?: string;
  executionMode?: ExecutionMode;
  executionScope?: 'project' | 'global';
  agentConnectionId?: string;
  /**
   * The execution Session `agentConnectionId` was observed for (conversation
   * open, that Session's own `session.started`, or the send that started it).
   * The connection describes the chat's current Session only when this names
   * it; a successor Session can start on another connection (#4162).
   */
  agentConnectionObservedFor?: string;
  providerId?: string;
  defaultProviderId?: string;
  provider?: EngineId;
  providerOptions?: Record<string, unknown>;
  /**
   * The approval posture the adapter last confirmed as actually applied
   * (from `session.configured` at start, then refreshed by every
   * `turn.started`'s metadata). Not persisted — deliberately ephemeral,
   * re-derived fresh from the next server event on reconnect
   * (archive#727). Used only to detect "an escalation to `never` was
   * confirmed client-side but not yet applied server-side" so the composer
   * chip can show a pending state instead of overclaiming.
   */
  lastAppliedApprovalMode?: ApprovalMode;
  reportedApprovalReviewer?: EngineApprovalReviewer;
  /**
   * Whether the engine refused the recorded full access on its latest turn
   * (`turn.started` metadata `approvalEscalationRejected`). Not persisted,
   * like the report above.
   */
  approvalEscalationRejected?: boolean;
  /**
   * #3290: Station could not move the engine onto the rules its latest turn
   * asked for (`turn.started` metadata `approvalTakeoverFailed`); the
   * engine kept the posture `lastAppliedApprovalMode` names, or its own
   * settings. Not persisted, like the reports above.
   */
  approvalTakeoverFailed?: boolean;
  /** Private memory requested on a new chat, consumed when it is recorded. */
  initialChatMemoryMode?: import('@kontourai/station-contracts/knowledge-memory').InitialChatMemoryMode;
  /**
   * #2436: a pick the server has not received yet (see
   * `ApprovalPostureState`, utils/approvalMode.ts). Persisted: an offline
   * pick survives a reload and rides the next send.
   */
  queuedApprovalMode?: ApprovalMode;
  startAutopilot?: import('../lib/newChatIntent').StartAutopilot;
  startWorkspaceMode?: import('@kontourai/station-contracts/workspace-isolation').WorkspaceIsolationMode;
  queuedApprovalDefaultNamespace?: string;
  /**
   * #2436: the latest server-recorded posture decision this client has
   * folded, and its server global sequence. Persisted as a cache of the
   * server's record; a newer recorded event always replaces it.
   */
  approvalPosture?: ApprovalMode;
  approvalPostureSequence?: number;
  orchestrationSessionStarted?: boolean;
  orchestrationProvider?: EngineId;
  orchestrationDurability?: ProviderDurabilityProfile;
  orchestrationModel?: string;
  orchestrationStatus?: string;
  /**
   * Client mirror of the server's turn-level fold (archive#761): true from
   * turn.started until a terminal turn event (turn.completed/turn.aborted/
   * runtime.error/session.exited); reseeded from the snapshot's
   * hasActiveTurn on reconnect. The authority for "is a turn open" — UI
   * `status` is not (it drops to 'idle' during an in-turn approval), which
   * is why archive#1076's live-status guard reads this instead.
   */
  orchestrationTurnOpen?: boolean;
  /**
   * archive#1410: the turn id of the currently-open turn, stamped by
   * `turn.started`. Exists so a terminal event can be checked against the
   * turn whose text is actually buffered in `streamingMessage` — adapters do
   * emit a terminal for an EARLIER turn after the next one has begun
   * streaming, and attaching that turn's provenance to this turn's bubble
   * would report the wrong engine, model, tools, and usage with full
   * confidence. Mirrors the server-side projection's own identity guard
   * (`runtime-event-projection.ts`'s `adoptTerminalIdentity`), so the live
   * render and a later reload agree.
   *
   * Session-scoped bookkeeping, deliberately NOT persisted: a reload
   * rehydrates the transcript from the server, where the same guard has
   * already been applied.
   */
  openTurnId?: string;
  /**
   * archive#3352: `true` once the local streaming shell has STOPPED being the
   * authority for `openTurnId`'s content, because a reconnect-fallback
   * snapshot refetched that turn from the bounded window instead
   * (`applyOrchestrationSnapshot`). The shell only ever holds what arrived on
   * THIS connection, so after a missed-event gap it is the less complete of
   * the two copies; `useActiveChatTranscript`'s open-turn suppression (which
   * exists so the shell and the projection do not both render the same turn)
   * has to reverse for exactly that turn or the refetched text is fetched and
   * then discarded. Cleared by `turn.started`, which opens a turn the shell
   * does own from its first token; inert once `orchestrationTurnOpen` goes
   * false, since the suppression it disables is gated on that too.
   *
   * Session-scoped bookkeeping, deliberately NOT persisted (the persistence
   * allow-list below never reads it), exactly like `openTurnId`.
   */
  openTurnShellSuperseded?: boolean;
  /**
   * #2304: when the open turn started, in epoch ms, from the SERVER's
   * `turn.started.createdAt` — stamped by `turn.started`, or seeded from the
   * bounded window's `turn.started` when this client attached to a turn that
   * was already running. The "Working for" clock derives from this, so a
   * remount (navigation, dock teardown, virtualizer drop) keeps counting the
   * turn instead of restarting at 0:00 from the component's own mount.
   *
   * Cleared by any update that sets `orchestrationTurnOpen: false`
   * (`mergeChatUpdates`) and by a reconnect catch-up for an open turn
   * (`applyOrchestrationSnapshot`), and replaced by every non-steer
   * `turn.started`. A turn that ended unobserved WITHOUT the fold passing
   * through `false` or a catch-up (a gap no snapshot fallback reported)
   * would still leave its start here until the next `turn.started`.
   * Session-scoped bookkeeping, deliberately NOT persisted, like
   * `openTurnId`.
   */
  openTurnStartedAt?: number;
  orchestrationHistoryRevision?: number;
  messages?: ChatMessage[];
  ephemeralMessages?: EphemeralMessage[];
  /**
   * Why the command in the box was not sent, shown on the box while it still
   * holds that line. One at a time; each press on Send replaces it. Not
   * persisted.
   */
  commandNotice?: { line: string; text: string; attempt: number };
  toolCalls?: ToolCallState[];
  streamingMessage?: StreamingMessage;
  model?: string;
  modelSource?: EffectiveModelSource;
  /**
   * Picker-owned request; server events exclusively own the reported `model`.
   * `undefined` means no outstanding picker request, a string is a requested
   * override, and `null` is an explicit request to use the engine default.
   */
  executionAgentId?: string;
  executionOnCurrentStation?: boolean;
  expectedDefinitionFingerprint?: string;
  /**
   * The credential selection the person signed in to when this chat was
   * started from "Sign in and start" (`ExecutionTarget.expectedCredential`):
   * sent with the first send, which the server refuses if the selection it
   * would use is another. Not persisted.
   */
  expectedCredential?: ExpectedCredentialSelection;
  requestedModel?: string | null;
  /** The chosen model a confirmed list no longer offers, until the next turn or pick. */
  droppedModel?: string;
  requestedModelSource?: EffectiveModelSource;
  requestedProviderOptions?: Record<string, unknown>;
  defaultModel?: string;
  defaultModelSource?: EffectiveModelSource;
  sessionAutoApprove?: string[];
  pendingApprovals?: string[];
  pendingRequestKinds?: Record<string, 'input' | 'approval'>;
  /**
   * #3071: the turn each request in `pendingApprovals` names
   * (`request.opened.turnId`), for the requests that name one. It is what
   * the shared settle rule (`requestIdsSettledByTurnAbort`) reads when a
   * turn ends by abort or cancellation: a request naming that turn is
   * settled with no `request.resolved`, one naming no turn is kept. A
   * request learned from a snapshot's `openRequestIds` has no entry; a live
   * abort cannot settle what it cannot name, so that request stays until a
   * `request.resolved`, the next snapshot, or the server refusing its answer.
   */
  pendingApprovalTurnIds?: Record<string, string>;
  /**
   * Requests the user has answered from the approval queue whose
   * `request.resolved` has not arrived yet. They are still open on the
   * server (so they stay in `pendingApprovals`), but they no longer wait on
   * the user: status surfaces count `pendingApprovals` minus these. A
   * decision that fails to deliver takes its request back off this list.
   */
  answeredApprovals?: string[];
  /**
   * #2880: recorded decisions the engine has reported NOT acknowledged
   * (`request.delivery` `unacknowledged`). A later `acknowledged` for the
   * same request removes it, and the list empties when the session ends or
   * the chat moves to another execution. Not persisted: live-stream state.
   */
  unacknowledgedDecisions?: UnacknowledgedDecision[];
  approvalToasts?: Map<string, string>;
  /**
   * why the last drain of `queuedMessages` failed, kept as a
   * durable field rather than only as an ephemeral notice. The retained text
   * survived a reload only if the queue did, and the REASON did not survive at
   * all (ephemeral notices are deliberately never persisted, archive#1292), so
   * a user who reloaded found their follow-up either gone or sitting in the
   * queue with no explanation and no way to act on it.
   */
  queuedMessageFailure?: {
    /** Local queue review required after an execution binding change. */
    reviewReason?: 'execution-binding-changed';
    message: string;
    /** The server's own refusal code, when it supplied one. */
    code?: string;
    at: number;
  };
  /**
   * archive#3706: a queued follow-up the drain permanently REFUSED — dropped
   * from `queuedMessages`, its optimistic bubble rolled back. Before this
   * field, the only surviving copy of the user's text was the ephemeral
   * notice's echo, and ephemeral notices are deliberately never persisted
   * (archive#1292) — so a reload before the user copied it lost text the
   * notice had explicitly offered back. Same principle as
   * `queuedMessages`: user-authored content Station held on their behalf, so
   * losing it on reload is data loss, not state cleanup.
   *
   * NOT a queue: nothing drains it, nothing retries it (the refusal is
   * permanent for this conversation), and it never marks the chat failed.
   * Rows leave only by the user's own dismiss.
   */
  unsentMessages?: UnsentMessageRecord[];
  isEditingQueue?: boolean;
  currentModeId?: string | null;
  planArtifact?: PlanArtifact | null;
  flowRun?: FlowRunBinding | null;
  activityHint?: ChatActivityHint;
  backgroundTasks?: ChatBackgroundTask[];
  liveUsage?: ChatLiveUsage;
  /** The engine's MCP servers (`engine-mcp.status`), in the engine's order. */
  engineMcpServers?: ChatEngineMcpServer[];
  /**
   * The latest `engine-mcp.status` said this session can reconnect a server
   * (`reconnect: true`). Absent: no Reconnect or Sign in action is offered.
   */
  engineMcpReconnect?: true;
  /**
   * A complete `engine-mcp.status` arrived since this chat was opened, so
   * `engineMcpServers` is the engine's whole list; until then it holds only
   * the partial reports, which update the conversation's stored list.
   */
  engineMcpComplete?: true;
  /**
   * Synthetic event-replay occupant of this store key. Lineage ids stay
   * unset so live SSE cannot fuzzy-match the source thread into it.
   */
  replay?: ChatReplayState;
};

export type ActiveChatsMap = Record<string, ChatUIState>;

export type ChatReplayState = {
  /** User-facing history reader; absent for developer replay debugging. */
  mode?: 'timeline';
  elapsedMs?: number;
  connectionPhase?:
    | 'unknown'
    | 'receiving'
    | 'caught-up'
    | 'interrupted'
    | 'closed';
  connectionElapsedMs?: number;
  sourceThreadId: string;
  tapeEventCount: number;
};

export type ActiveChatMetadata = {
  initialChatMemoryMode?: ChatUIState['initialChatMemoryMode'];
  stationBinding?: ChatStationBindingV1;
  stationBindingInvalid?: boolean;
  stationBindingLegacy?: unknown;
  agentSlug: string;
  agentName: string;
  title: string;
  conversationId?: string;
  currentSessionId?: string;
  /** Present only on a synthetic event-replay chat. Never persisted. */
  replay?: ChatReplayState;
  conversationOpenPending?: boolean;
  projectSlug?: string;
  projectName?: string;
  executionMode?: ExecutionMode;
  executionScope?: 'project' | 'global';
  agentConnectionId?: string;
  /**
   * The execution Session `agentConnectionId` was observed for (conversation
   * open, that Session's own `session.started`, or the send that started it).
   * The connection describes the chat's current Session only when this names
   * it; a successor Session can start on another connection (#4162).
   */
  agentConnectionObservedFor?: string;
  providerId?: string;
  defaultProviderId?: string;
  provider?: EngineId;
  model?: string;
  modelSource?: EffectiveModelSource;
  executionAgentId?: string;
  executionOnCurrentStation?: boolean;
  expectedDefinitionFingerprint?: string;
  requestedModel?: string | null;
  droppedModel?: string;
  requestedModelSource?: EffectiveModelSource;
  requestedProviderOptions?: Record<string, unknown>;
  defaultModel?: string;
  defaultModelSource?: EffectiveModelSource;
  providerOptions?: Record<string, unknown>;
  orchestrationSessionStarted?: boolean;
  currentModeId?: string | null;
  planArtifact?: PlanArtifact | null;
};

export type PersistedActiveChat = {
  retainedTranscript?: unknown;
  stationBinding?: unknown;
  stationBindingInvalid?: boolean;
  stationBindingLegacy?: unknown;
  peerChat?: unknown;
  peerChatLegacy?: unknown;
  peerChatTranscript?: unknown;
  peerChatInvalid?: boolean;
  taskShaping?: boolean;
  /** #5463: the app this chat was sent from, named in its header. */
  sentFromApp?: string;
  skillExperienceDraft?: SkillExperienceDraft;
  skillExperienceDraftInvalid?: boolean;
  skillExperienceActive?: boolean;
  skillExperienceMode?: 'guided' | 'alongside' | 'chat';
  input?: string;
  sessionId: string;
  /**
   * Absent for a chat persisted ONLY because it holds unsent records
   * (archive#3706): a drop can land while a new chat is still awaiting
   * conversation promotion, and filtering those chats out of serialization
   * silently destroyed the record's one durable copy.
   */
  conversationId?: string;
  /** Last known child identity only; admission is re-resolved after reload. */
  currentSessionId?: string;
  agentSlug: string;
  /** archive#1795: carried through reload so a rehydrated chat keeps its
   * real creation floor instead of losing it (and falling back to the
   * `latestChatTimestamp` 0-seed) the moment `hydrateActiveChats` runs. */
  createdAt?: number;
  /** archive#1566: the (user-set or auto-generated) conversation title, so
   * it survives a reload instead of showing the default until the next
   * conversation-list fetch resolves. */
  title?: string;
  model?: string;
  modelSource?: EffectiveModelSource;
  executionAgentId?: string;
  executionOnCurrentStation?: boolean;
  expectedDefinitionFingerprint?: string;
  requestedModel?: string | null;
  droppedModel?: string;
  requestedModelSource?: EffectiveModelSource;
  requestedProviderOptions?: Record<string, unknown>;
  startWorkspaceMode?: ChatUIState['startWorkspaceMode'];
  initialChatMemoryMode?: ChatUIState['initialChatMemoryMode'];
  /** See ChatUIState.queuedApprovalMode (#2436). */
  queuedApprovalMode?: ApprovalMode;
  queuedApprovalDefaultNamespace?: string;
  approvalPosture?: ApprovalMode;
  approvalPostureSequence?: number;
  /**
   * #2436 migration only: the unreleased #2334 fields. Read once by
   * `hydrateActiveChats` (`migratedApprovalPick`), never written.
   */
  pendingApprovalMode?: unknown;
  approvalModeOverride?: unknown;
  defaultModel?: string;
  defaultModelSource?: EffectiveModelSource;
  projectSlug?: string;
  projectName?: string;
  executionMode?: ExecutionMode;
  executionScope?: 'project' | 'global';
  agentConnectionId?: string;
  /**
   * The execution Session `agentConnectionId` was observed for (conversation
   * open, that Session's own `session.started`, or the send that started it).
   * The connection describes the chat's current Session only when this names
   * it; a successor Session can start on another connection (#4162).
   */
  agentConnectionObservedFor?: string;
  providerId?: string;
  defaultProviderId?: string;
  provider?: EngineId;
  providerOptions?: Record<string, unknown>;
  orchestrationSessionStarted?: boolean;
  orchestrationProvider?: EngineId;
  orchestrationModel?: string;
  orchestrationStatus?: string;
  orchestrationTurnOpen?: boolean;
  sessionAutoApprove?: string[];
  // archive#1292: ephemeral notices are deliberately NOT persisted — they're
  // transient turn-completion/error/offline state, not durable transcript
  // content, and persisting them let a stale one survive reload and
  // reappear next to the rehydrated durable `[CHAT_ERROR]` block. There is
  // no `ephemeralMessages` field here any more; `hydrateActiveChats` always
  // starts a rehydrated session with an empty array, including for legacy
  // sessionStorage payloads that still carry the old field.
  inputHistory?: string[];
  /**
   * Follow-ups the user typed while a turn was running, held on THIS DEVICE
   * (Station has not seen them) until that turn ends and the drain sends
   * them; the delivery state calls them held-on-device. They live in this
   * tab's session storage, so they survive a reload but not the app or tab
   * closing. User-authored content all the same — losing it on reload is
   * data loss, not state cleanup. Persisted with the
   * reason the last drain failed so the queue can explain itself and offer a
   * retry after a reload. Deliberately unlike `ephemeralMessages`
   * (archive#1292): those are transient notices ABOUT a turn, this is the
   * turn the user is still waiting to send.
   */
  queuedMessages?: string[];
  queuedMessageMetadata?: PendingMessageMetadata[];
  pendingQueueDispatch?: { content: string; metadata: PendingMessageMetadata };
  pendingSendNow?: {
    messageId: string;
    threadId: string;
    turnId: string;
    terminalConfirmed?: true;
  };
  queuedMessageFailure?: {
    /** Local queue review required after an execution binding change. */
    reviewReason?: 'execution-binding-changed';
    message: string;
    code?: string;
    at: number;
  };
  /** archive#3706 — see ChatUIState.unsentMessages. */
  unsentMessages?: UnsentMessageRecord[];
  currentModeId?: string | null;
  planArtifact?: PlanArtifact | null;
  flowRun?: FlowRunBinding | null;
  /** Never contains File bytes or upload grants. */
  attachmentStages?: ComposerAttachmentStageSnapshot[];
};

export type BackendTimestampMessage = {
  timestamp?: string | number | Date;
};

export type ActiveChatsStoreOptions = {
  storageKey?: string;
  storage?: Pick<Storage, 'getItem' | 'setItem'> &
    Partial<Pick<Storage, 'removeItem'>>;
  getBackendMessages?: (
    agentSlug: string,
    conversationId: string,
  ) => BackendTimestampMessage[];
  now?: () => number;
  randomId?: () => string;
};

export function defaultBackendMessages(): BackendTimestampMessage[] {
  return [];
}

function readTimestamp(value: BackendTimestampMessage['timestamp']): number {
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'string') {
    return new Date(value).getTime();
  }
  return 0;
}

/**
 * Is a turn in flight for this chat?
 *
 * (live verification): the composer gated Stop on
 * `abortController`, which the send path clears the moment the orchestration
 * POST returns its receipt — seconds BEFORE the engine's provider session even
 * exists, and long before the turn it started finishes streaming. Stop was
 * therefore offered for the first few seconds of a turn and absent for the
 * rest of it, which is the whole of the time a user actually wants it.
 *
 * The three signals below are the three ways this client knows a turn is
 * outstanding, and every consumer (composer control, cancel hook, ctrl-c
 * shortcut) reads this one derivation:
 * - `abortController` — an HTTP stream this browser is still holding.
 * - `status === 'sending'` — a dispatch this composer made and no terminal
 *   turn event has closed (`turnHandlers` returns it to `idle`).
 * - `orchestrationTurnOpen` — the client mirror of the SERVER's own turn fold,
 *   which also covers a turn started elsewhere and observed here.
 */
export function isTurnInFlight(
  chat:
    | (Pick<
        ChatUIState,
        'abortController' | 'status' | 'orchestrationTurnOpen'
      > &
        Pick<
          ChatUIState,
          'conversationActivity' | 'sendAwaitingTurnStart' | 'stopSettledTurnId'
        >)
    | null
    | undefined,
): boolean {
  if (!chat) return false;
  if (chat.abortController) return true;
  // #2309: with a server record the three signals collapse to two — the
  // server's open turn (any device's, any lineage child's) and this
  // composer's own unacknowledged send. The legacy fold below is only for a
  // server that sends no record.
  const server = serverTurnLive(chat);
  if (server !== undefined) return server;
  return chat.status === 'sending' || !!chat.orchestrationTurnOpen;
}

export function createDefaultChatState(
  metadata?: ActiveChatMetadata,
  /**
   * archive#1795: the chat's creation time, stamped by the caller (the
   * store's own `this.now`) so it is real, testable, and never
   * `Date.now` read again later (that would reinflate recency on every
   * render — see the `ChatUIState.createdAt` doc comment). Defaults to
   * `Date.now` for the handful of direct callers (tests, mostly) that
   * don't thread a clock through.
   */
  createdAt: number = Date.now(),
): ChatUIState {
  return {
    input: '',
    attachments: [],
    queuedMessages: [],
    inputHistory: [],
    providerOptions: {},
    orchestrationSessionStarted: false,
    createdAt,
    ...metadata,
  };
}

export function hydrateActiveChats(
  sessions: PersistedActiveChat[] | unknown,
): ActiveChatsMap {
  const chats: ActiveChatsMap = {};
  // Every nested field is read through a shape check: this payload can come
  // from an older UI build or be corrupt, and a value render cannot read
  // crashed the whole chat pane on every retry (see persisted-chat-shape.ts).
  if (!Array.isArray(sessions)) return chats;
  for (const candidate of sessions as unknown[]) {
    if (
      !isPlainRecord(candidate) ||
      typeof candidate.sessionId !== 'string' ||
      typeof candidate.agentSlug !== 'string'
    ) {
      continue;
    }
    const session = candidate as PersistedActiveChat;
    const stationBinding = readChatStationBinding(session.stationBinding);
    const peerChat = stationBinding
      ? undefined
      : readPeerChatBinding(session.peerChat);
    const text = (value: unknown) => optionalString(value);
    const queuedMessageFailure = readQueuedMessageFailure(
      session.queuedMessageFailure,
    );
    const unsentMessages = readUnsentMessages(session.unsentMessages);
    const experienceDraft = readSkillExperienceDraft(
      session.skillExperienceDraft,
    );
    const dispatch = session.pendingQueueDispatch;
    const pendingDispatch =
      typeof dispatch?.content === 'string' &&
      typeof dispatch.metadata?.id === 'string'
        ? dispatch
        : undefined;
    const peerChatTranscript =
      session.peerChatTranscript ??
      (session.peerChat !== undefined ? candidate.messages : undefined);
    chats[session.sessionId] = {
      retainedTranscript: readRetainedChatTranscript(
        session.retainedTranscript,
        stationBinding,
        session.conversationId,
      ),
      ...(peerChatTranscript !== undefined
        ? {
            messages: readPeerChatMessages(peerChatTranscript),
            peerChatTranscript,
          }
        : {}),
      ...(experienceDraft ? { skillExperienceDraft: experienceDraft } : {}),
      ...(session.skillExperienceDraftInvalid ||
      (session.skillExperienceDraft !== undefined && !experienceDraft)
        ? { skillExperienceDraftInvalid: true }
        : {}),
      ...(session.skillExperienceActive === true
        ? { skillExperienceActive: true }
        : {}),
      ...(['guided', 'alongside', 'chat'].includes(
        String(session.skillExperienceMode),
      )
        ? { skillExperienceMode: session.skillExperienceMode }
        : {}),
      input:
        stationBinding?.affinity.kind !== 'host' &&
        (stationBinding ||
          session.stationBinding !== undefined ||
          session.peerChat !== undefined ||
          session.peerChatInvalid ||
          session.stationBindingInvalid)
          ? (text(session.input) ?? '')
          : '',
      attachments: [],
      ...(typeof session.pendingSendNow?.messageId === 'string' &&
      typeof session.pendingSendNow.threadId === 'string' &&
      typeof session.pendingSendNow.turnId === 'string'
        ? { pendingSendNow: session.pendingSendNow }
        : {}),
      attachmentStages: readAttachmentStages(session.attachmentStages),
      queuedMessages: [
        ...(pendingDispatch ? [pendingDispatch.content] : []),
        ...stringList(session.queuedMessages),
      ],
      ...(pendingDispatch ? { queueDrainHeldForOpen: true } : {}),
      queuedMessageMetadata: [
        ...(pendingDispatch
          ? [{ ...pendingDispatch.metadata, originUnverified: true as const }]
          : []),
        ...stringList(session.queuedMessages).map<PendingMessageMetadata>(
          (_, index) => {
            const metadata = session.queuedMessageMetadata?.[index];
            return {
              originUnverified: true,
              id:
                typeof metadata?.id === 'string'
                  ? metadata.id
                  : randomCorrelationId(),
              mode: metadata?.mode === 'steer' ? 'steer' : 'queue',
              ...(metadata?.delivery === 'steering' ||
              metadata?.delivery === 'indeterminate'
                ? { delivery: 'indeterminate' as const }
                : {}),
              ...(typeof metadata?.steerThreadId === 'string'
                ? { steerThreadId: metadata.steerThreadId }
                : {}),
              ...(typeof metadata?.steerTurnId === 'string'
                ? { steerTurnId: metadata.steerTurnId }
                : {}),
              ...(typeof metadata?.inboxSteerConversationId === 'string'
                ? {
                    inboxSteerConversationId: metadata.inboxSteerConversationId,
                  }
                : {}),
              ...(typeof metadata?.inboxSteerHead === 'string'
                ? { inboxSteerHead: metadata.inboxSteerHead }
                : {}),
            };
          },
        ),
      ],
      ...(queuedMessageFailure ? { queuedMessageFailure } : {}),
      ...(!text(session.conversationId) &&
      (pendingDispatch || stringList(session.queuedMessages).length)
        ? {
            conversationOpenFailed: true,
            queuedMessageFailure: {
              code: 'unconfirmed-first-send',
              message:
                'The first turn was not confirmed. Your messages are retained; open the confirmed conversation before sending them.',
              at: Date.now(),
            },
            queueDrainHeldForOpen: true,
          }
        : {}),
      ...(unsentMessages.length ? { unsentMessages } : {}),
      inputHistory: stringList(session.inputHistory),
      agentSlug: session.agentSlug,
      stationBinding,
      stationBindingLegacy:
        session.stationBindingLegacy ??
        (!stationBinding ? session.stationBinding : undefined),
      stationBindingInvalid:
        session.stationBindingInvalid === true ||
        (session.stationBinding !== undefined && !stationBinding),
      peerChat,
      peerChatLegacy: session.peerChatLegacy ?? session.peerChat,
      peerChatInvalid:
        session.peerChatInvalid === true ||
        (!stationBinding && session.peerChat !== undefined && !peerChat),
      conversationId: text(session.conversationId),
      currentSessionId: text(session.currentSessionId),
      ...(!session.conversationId &&
      !session.currentSessionId &&
      (session.initialChatMemoryMode === 'read-only' ||
        session.initialChatMemoryMode === 'temporary')
        ? { initialChatMemoryMode: session.initialChatMemoryMode }
        : {}),
      conversationOpenPending: typeof session.conversationId === 'string',
      createdAt:
        typeof session.createdAt === 'number' ? session.createdAt : undefined,
      title: text(session.title),
      model: text(session.model),
      modelSource: text(session.modelSource) as EffectiveModelSource,
      executionAgentId: text(session.executionAgentId),
      executionOnCurrentStation:
        session.executionOnCurrentStation === true ? true : undefined,
      expectedDefinitionFingerprint: text(
        session.expectedDefinitionFingerprint,
      ),
      requestedModel:
        session.requestedModel === null ? null : text(session.requestedModel),
      droppedModel: text(session.droppedModel),
      requestedModelSource: text(
        session.requestedModelSource,
      ) as EffectiveModelSource,
      // #2436: an approval posture never rides the model-options bags. A
      // pick persisted there (or in the unreleased #2334 fields) becomes a
      // queued pick the server records on the next send.
      requestedProviderOptions: withoutLegacyApprovalMode(
        plainRecordOrUndefined(session.requestedProviderOptions),
      ),
      ...(session.startWorkspaceMode === 'shared' ||
      session.startWorkspaceMode === 'worktree'
        ? { startWorkspaceMode: session.startWorkspaceMode }
        : {}),
      ...(() => {
        const queued = isApprovalMode(session.queuedApprovalMode)
          ? session.queuedApprovalMode
          : migratedApprovalPick(session);
        return queued
          ? {
              queuedApprovalMode: queued,
              ...(typeof session.queuedApprovalDefaultNamespace === 'string' &&
              session.queuedApprovalDefaultNamespace.length <= 2048
                ? {
                    queuedApprovalDefaultNamespace:
                      session.queuedApprovalDefaultNamespace,
                  }
                : {}),
            }
          : {};
      })(),
      ...(isApprovalMode(session.approvalPosture)
        ? {
            approvalPosture: session.approvalPosture,
            ...(typeof session.approvalPostureSequence === 'number'
              ? { approvalPostureSequence: session.approvalPostureSequence }
              : {}),
          }
        : {}),
      defaultModel: text(session.defaultModel),
      defaultModelSource: text(
        session.defaultModelSource,
      ) as EffectiveModelSource,
      taskShaping: session.taskShaping === true || undefined,
      sentFromApp: text(session.sentFromApp),
      projectSlug: text(session.projectSlug),
      projectName: text(session.projectName),
      executionMode: text(session.executionMode) as ExecutionMode,
      executionScope:
        session.executionScope === 'project' ||
        session.executionScope === 'global'
          ? session.executionScope
          : undefined,
      agentConnectionId: text(session.agentConnectionId),
      agentConnectionObservedFor: text(session.agentConnectionObservedFor),
      providerId: text(session.providerId),
      defaultProviderId: text(session.defaultProviderId),
      provider: text(session.provider) as EngineId,
      providerOptions:
        withoutLegacyApprovalMode(
          plainRecordOrUndefined(session.providerOptions),
        ) || {},
      orchestrationSessionStarted: session.orchestrationSessionStarted === true,
      orchestrationProvider: text(session.orchestrationProvider) as EngineId,
      orchestrationModel: text(session.orchestrationModel),
      // archive#3300: never resurrect a LIVE status claim from storage. The
      // fields that could re-derive it (`orchestrationTurnOpen`, `status`,
      // `streamingMessage`, `openTurnId`) are deliberately not persisted, so
      // a restored 'running'/'awaiting-approval' is a label nothing can
      // verify — and for a turn that settled while the app was hidden it
      // rendered "Working…" under the settled answer. Settled statuses are
      // facts about the past and survive; the SSE snapshot/state-changed
      // sync supplies the live truth after connect.
      orchestrationStatus:
        session.orchestrationStatus === 'running' ||
        session.orchestrationStatus === 'awaiting-approval'
          ? undefined
          : text(session.orchestrationStatus),
      sessionAutoApprove: stringList(session.sessionAutoApprove),
      // archive#1292: never read a persisted value here (even from an old
      // payload that still has the field) — a rehydrated session always
      // starts with no ephemeral notices.
      ephemeralMessages: [],
      currentModeId:
        session.currentModeId === null ? null : text(session.currentModeId),
      planArtifact: readPlanArtifact(session.planArtifact),
      flowRun: readFlowRunBinding(session.flowRun),
    };
  }
  return chats;
}

/**
 * The one derivation of a chat's DURABLE IDENTITY — the id it is addressable
 * by after a reload, and the id `?chat=` carries (archive#3782/archive#3765).
 *
 * A chat is promoted to a conversation by its first successful turn
 * (`useActiveChatSessionMessaging`'s success path assigns the receipt's
 * `conversationId`). Serialization also retains authored pending messages
 * before that receipt, holding them for identity verification after reload.
 * Until then the session id is the only handle anything has on the chat, and
 * it is the id `useChatDockActiveChatSync` matches on
 * (`session.conversationId === activeChat || session.id === activeChat`), so
 * both halves resolve to the same chat.
 *
 * What this exists to prevent is the third answer: `null`. Two dock call sites
 * used to read the conversation id and fall back to clearing the URL pointer,
 * which erases a restorable id at the exact moment the chat is being focused
 * or migrated — the observable half of archive#3765 ("the dock reopens with No active
 * session").
 */
export function activeChatDurableId(
  sessionId: string,
  chat: { conversationId?: string } | undefined,
): string {
  return chat?.conversationId ? chat.conversationId : sessionId;
}

/**
 * Whether a chat is DURABLE — whether anything about it outlives a reload.
 *
 * A chat is promoted to a conversation by its first successful turn, and a
 * chat holding unsent records or authored pending messages has durable work
 * even before that receipt. A chat with neither is a draft the store admits to
 * its live map and never writes; a retained queue without a confirmed
 * conversation identity is held for review after reload.
 *
 * Exported because it is half of the answer to "what counts as open work" —
 * see `activeChatHasWork` below.
 */
export function isDurableActiveChat(chat: {
  stationBinding?: ChatStationBindingV1;
  stationBindingInvalid?: boolean;
  stationBindingLegacy?: unknown;
  peerChat?: PeerChatBinding;
  peerChatLegacy?: unknown;
  peerChatTranscript?: unknown;
  peerChatInvalid?: boolean;
  conversationId?: string;
  unsentMessages?: unknown[];
  queuedMessages?: unknown[];
  pendingQueueDispatch?: { content: string };
  replay?: unknown;
  skillExperienceDraft?: unknown;
  skillExperienceDraftInvalid?: boolean;
}): boolean {
  if (chat.replay) return false;
  return Boolean(
    chat.peerChat ||
      (chat.stationBinding && chat.stationBinding.affinity.kind !== 'host') ||
      chat.stationBindingInvalid ||
      chat.peerChatInvalid ||
      chat.conversationId ||
      chat.unsentMessages?.length ||
      chat.skillExperienceDraft ||
      chat.skillExperienceDraftInvalid ||
      chat.queuedMessages?.length ||
      chat.pendingQueueDispatch,
  );
}

/**
 * Whether a chat is WORK — whether anything has been put into it.
 *
 * #1582 B9: a chat created and never typed into counted as "1 open chat" and
 * produced a Continue card on Home, and a reload made both
 * disappear. It was a draft the store admits to its live map and never writes.
 * The count and the card read the raw map; only the write path applied a
 * predicate, so the two surfaces disagreed about the same chat.
 *
 * Durability is the larger half and the reason the two are defined together:
 * a chat that survives a reload is obviously work. The second clause covers
 * the window durability alone would misreport — between the user pressing send
 * and the dispatch receipt arriving, a first turn has messages but no
 * conversation id yet (`useActiveChatSessionMessaging` assigns it from the
 * receipt). Counting that chat as nothing would blink a live turn out of the
 * sidebar and back. Authored queued follow-ups are durable work even before
 * that first receipt arrives; hydration holds them until their conversation
 * identity is confirmed. An unsent draft in the composer is deliberately
 * excluded from this work count.
 */
export function activeChatHasWork(chat: {
  conversationId?: string;
  unsentMessages?: unknown[];
  messages?: unknown[];
}): boolean {
  return isDurableActiveChat(chat) || Boolean(chat.messages?.length);
}

export function serializeActiveChats(
  chats: ActiveChatsMap,
): PersistedActiveChat[] {
  return Object.entries(chats)
    .filter(([, chat]) => isDurableActiveChat(chat))
    .map(([sessionId, chat]) => ({
      sessionId,
      ...((chat.stationBinding &&
        chat.stationBinding.affinity.kind !== 'host') ||
      chat.peerChat ||
      chat.peerChatInvalid ||
      chat.stationBindingInvalid
        ? { input: chat.input }
        : {}),
      ...(chat.skillExperienceDraft
        ? { skillExperienceDraft: chat.skillExperienceDraft }
        : {}),
      ...(chat.skillExperienceDraftInvalid
        ? { skillExperienceDraftInvalid: true }
        : {}),
      ...(chat.skillExperienceActive ? { skillExperienceActive: true } : {}),
      ...(chat.skillExperienceMode
        ? { skillExperienceMode: chat.skillExperienceMode }
        : {}),
      conversationId: chat.conversationId,
      currentSessionId: chat.currentSessionId,
      retainedTranscript: readRetainedChatTranscript(
        chat.retainedTranscript,
        chat.stationBinding,
        chat.conversationId,
      ),
      agentSlug: chat.agentSlug!,
      stationBinding: chat.stationBinding ?? chat.stationBindingLegacy,
      stationBindingLegacy: chat.stationBindingLegacy,
      stationBindingInvalid: chat.stationBindingInvalid,
      peerChat: chat.stationBinding
        ? passivePeerChatBackup(chat.peerChatLegacy)
        : (chat.peerChat ?? chat.peerChatLegacy),
      peerChatLegacy: chat.peerChatLegacy,
      ...(chat.peerChat ||
      chat.peerChatInvalid ||
      chat.peerChatTranscript !== undefined
        ? { peerChatTranscript: chat.peerChatTranscript ?? chat.messages }
        : {}),
      peerChatInvalid: chat.peerChatInvalid,
      queuedMessages: chat.queuedMessages || [],
      queuedMessageMetadata: chat.queuedMessageMetadata,
      pendingQueueDispatch: chat.pendingQueueDispatch,
      pendingSendNow: chat.pendingSendNow,
      ...(chat.queuedMessageFailure
        ? { queuedMessageFailure: chat.queuedMessageFailure }
        : {}),
      ...(chat.unsentMessages?.length
        ? { unsentMessages: chat.unsentMessages }
        : {}),
      createdAt: chat.createdAt,
      title: chat.title,
      model: chat.model,
      modelSource: chat.modelSource,
      executionAgentId: chat.executionAgentId,
      executionOnCurrentStation: chat.executionOnCurrentStation,
      expectedDefinitionFingerprint: chat.expectedDefinitionFingerprint,
      requestedModel: chat.requestedModel,
      droppedModel: chat.droppedModel,
      requestedModelSource: chat.requestedModelSource,
      requestedProviderOptions: chat.requestedProviderOptions,
      startWorkspaceMode: chat.startWorkspaceMode,
      ...(chat.initialChatMemoryMode &&
      !chat.conversationId &&
      !chat.currentSessionId
        ? { initialChatMemoryMode: chat.initialChatMemoryMode }
        : {}),
      // #2436: a queued pick survives a reload and rides the next send; the
      // folded posture is a cache of the server's record, ordered by its
      // sequence, so a newer recorded event replaces it.
      ...(chat.queuedApprovalMode
        ? {
            queuedApprovalMode: chat.queuedApprovalMode,
            ...(chat.queuedApprovalDefaultNamespace
              ? {
                  queuedApprovalDefaultNamespace:
                    chat.queuedApprovalDefaultNamespace,
                }
              : {}),
          }
        : {}),
      ...(chat.approvalPosture
        ? {
            approvalPosture: chat.approvalPosture,
            ...(chat.approvalPostureSequence !== undefined
              ? { approvalPostureSequence: chat.approvalPostureSequence }
              : {}),
          }
        : {}),
      defaultModel: chat.defaultModel,
      defaultModelSource: chat.defaultModelSource,
      taskShaping: chat.taskShaping,
      sentFromApp: chat.sentFromApp,
      projectSlug: chat.projectSlug,
      projectName: chat.projectName,
      executionMode: chat.executionMode,
      executionScope: chat.executionScope,
      agentConnectionId: chat.agentConnectionId,
      agentConnectionObservedFor: chat.agentConnectionObservedFor,
      providerId: chat.providerId,
      defaultProviderId: chat.defaultProviderId,
      provider: chat.provider,
      providerOptions: chat.providerOptions || {},
      orchestrationSessionStarted: chat.orchestrationSessionStarted || false,
      orchestrationProvider: chat.orchestrationProvider,
      orchestrationModel: chat.orchestrationModel,
      orchestrationStatus: chat.orchestrationStatus,
      sessionAutoApprove: chat.sessionAutoApprove || [],
      // archive#1292: ephemeral notices are intentionally excluded from the
      // persisted shape — see the doc comment on PersistedActiveChat.
      inputHistory: chat.inputHistory || [],
      currentModeId: chat.currentModeId,
      planArtifact: chat.planArtifact || null,
      flowRun: chat.flowRun || null,
      attachmentStages: chat.attachmentStages || [],
    }));
}

/**
 * The most queued follow-ups one chat retains, and the most bytes of them.
 *
 * review: the queue became persisted content, and persisted
 * content in `sessionStorage` needs a ceiling — the store shares one quota
 * with every other chat, and a quota failure is silent at the point where the
 * user believes their text is safe. Bounded oldest-first, with the drop
 * reported (see `boundQueuedMessages`); a ceiling that discards without
 * saying so would be exactly the kind of silent loss this lane exists to
 * remove.
 */
export const QUEUED_MESSAGES_MAX_COUNT = 50;
export const QUEUED_MESSAGES_MAX_BYTES = 64 * 1024;

/**
 * Applies those ceilings, dropping from the FRONT (the oldest, next-to-drain
 * end) — the newest follow-up is the one the user just typed and is watching.
 * Returns the entries removed so the caller can say what happened.
 */
export function boundQueuedMessages(queued: readonly string[]): {
  kept: string[];
  dropped: string[];
} {
  const kept = [...queued];
  const dropped: string[] = [];
  while (kept.length > QUEUED_MESSAGES_MAX_COUNT) {
    dropped.push(kept.shift() as string);
  }
  const size = (entries: readonly string[]) =>
    entries.reduce((total, entry) => total + entry.length * 2, 0);
  while (kept.length > 1 && size(kept) > QUEUED_MESSAGES_MAX_BYTES) {
    dropped.push(kept.shift() as string);
  }
  return { kept, dropped };
}

export interface PendingMessageMetadata {
  id: string;
  mode: 'queue' | 'steer';
  delivery?: 'steering' | 'indeterminate';
  /** Legacy storage has no originating Station or authority. Never automatically send it. */
  originUnverified?: true;
  steerThreadId?: string;
  steerTurnId?: string;
  /** A possibly submitted inbox steer must be reconciled through its inbox. */
  inboxSteerConversationId?: string;
  inboxSteerHead?: string;
}

function reconcilePendingMetadata(
  messages: string[],
  previous: Pick<ChatUIState, 'queuedMessages' | 'queuedMessageMetadata'>,
): PendingMessageMetadata[] {
  const remaining = previous.queuedMessages.map((message, index) => ({
    message,
    metadata: previous.queuedMessageMetadata?.[index],
  }));
  return messages.map((message) => {
    const index = remaining.findIndex((entry) => entry.message === message);
    const matched =
      index >= 0 ? remaining.splice(index, 1)[0].metadata : undefined;
    return matched ?? { id: randomCorrelationId(), mode: 'queue' };
  });
}

export function mergeChatUpdates(
  current: ChatUIState,
  updates: Partial<ChatUIState>,
): {
  chat: ChatUIState;
  shouldPersist: boolean;
  /**
   * Queued follow-ups this update pushed past the ceiling. The store turns a
   * non-empty list into a visible notice; nothing is dropped silently.
   */
  droppedQueuedMessages: string[];
} {
  let nextUpdates =
    'input' in updates && !('historyIndex' in updates)
      ? { ...updates, historyIndex: -1 }
      : updates;
  if (
    'queuedApprovalMode' in nextUpdates &&
    !('queuedApprovalDefaultNamespace' in nextUpdates)
  )
    nextUpdates = { ...nextUpdates, queuedApprovalDefaultNamespace: undefined };
  const bounded =
    nextUpdates.queuedMessages !== undefined
      ? boundQueuedMessages(nextUpdates.queuedMessages)
      : { kept: undefined, dropped: [] as string[] };
  const chat: ChatUIState = {
    ...current,
    ...nextUpdates,
    ...(bounded.kept
      ? {
          queuedMessages: bounded.kept,
          queuedMessageMetadata: nextUpdates.queuedMessageMetadata
            ? nextUpdates.queuedMessageMetadata.slice(bounded.dropped.length)
            : reconcilePendingMetadata(bounded.kept, current),
        }
      : {}),
    // #2304: clears the open turn's start for every writer that closes the
    // turn fold (terminal events, session exit, a snapshot reporting
    // `hasActiveTurn: false`, conversation switch). A snapshot that reseeds
    // the fold to `true` never passes through here; the reconnect catch-up
    // clears the start itself (`snapshotHandlers.ts`).
    ...(nextUpdates.orchestrationTurnOpen === false
      ? { openTurnStartedAt: undefined }
      : {}),
    // It answers one line: gone once something else is written there.
    ...(nextUpdates.input &&
    current.commandNotice &&
    nextUpdates.input.trim() !== current.commandNotice.line
      ? { commandNotice: undefined }
      : {}),
  };
  // #2309: a chat's activity record never regresses. Every writer (the
  // store's carrier seam, an open-resolution patch, a snapshot) passes
  // through here, so the keep-newest rule holds for all of them rather than
  // for whichever caller remembered it. An update that omits the field, or
  // passes `undefined`, leaves the current record alone.
  chat.conversationActivity = newerConversationActivity(
    current.conversationActivity,
    nextUpdates.conversationActivity,
  );
  // A record describes ONE conversation. When the chat now names a different
  // one (or none), the old record is not about it.
  if (
    chat.conversationActivity &&
    chat.conversationActivity.conversationId !== chat.conversationId
  ) {
    chat.conversationActivity = undefined;
  }
  // The optimistic send window closes when the server shows THIS send's turn
  // open, or the composer is no longer sending. See `sendAwaitingTurnStart`.
  // A turn that was already open when the window began is not this send's
  // turn: after a settled Stop the record still names the stopped turn until
  // its `turn.aborted` lands, and closing on it would leave a gap in which a
  // second Enter dispatches a second turn.
  if (nextUpdates.sendAwaitingTurnStart === true) {
    chat.sendAwaitingPriorTurnId =
      current.conversationActivity?.openTurn?.turnId;
  }
  const openTurnId = chat.conversationActivity?.openTurn?.turnId;
  // #2324: a turn the engine opened on its own is never this send's turn,
  // however it races the send; its reply is not the send's answer.
  const openTurnIsProviders =
    chat.conversationActivity?.openTurn?.trigger === 'provider';
  if (
    chat.status !== 'sending' ||
    (openTurnId !== undefined &&
      !openTurnIsProviders &&
      openTurnId !== chat.sendAwaitingPriorTurnId &&
      openTurnId !== chat.stopSettledTurnId)
  ) {
    chat.sendAwaitingTurnStart = undefined;
  }
  if (!chat.sendAwaitingTurnStart) chat.sendAwaitingPriorTurnId = undefined;
  // Only the stopped reply may wait for its final row. A new send or a
  // different execution takes the status line immediately.
  if (chat.stoppingTurnId) {
    const turnId = chat.conversationActivity ? openTurnId : chat.openTurnId;
    if (
      chat.conversationId !== current.conversationId ||
      chat.currentSessionId !== current.currentSessionId ||
      chat.sendAwaitingTurnStart ||
      (turnId && turnId !== chat.stoppingTurnId)
    )
      chat.stoppingTurnId = undefined;
  }
  // A settled Stop names one turn; once the record shows a different open
  // turn (or none), the note has done its job.
  if (
    chat.stopSettledTurnId !== undefined &&
    chat.conversationActivity?.openTurn?.turnId !== chat.stopSettledTurnId
  ) {
    chat.stopSettledTurnId = undefined;
  }
  const shouldPersist =
    'retainedTranscript' in nextUpdates ||
    ('input' in nextUpdates &&
      Boolean(
        chat.stationBinding?.affinity.kind !== 'host' &&
          (chat.stationBinding ||
            chat.peerChat ||
            chat.peerChatInvalid ||
            chat.stationBindingInvalid),
      )) ||
    'stationBinding' in nextUpdates ||
    'stationBindingLegacy' in nextUpdates ||
    'stationBindingInvalid' in nextUpdates ||
    'peerChat' in nextUpdates ||
    'peerChatLegacy' in nextUpdates ||
    'peerChatTranscript' in nextUpdates ||
    ('messages' in nextUpdates &&
      Boolean(chat.peerChat || chat.peerChatInvalid)) ||
    'peerChatInvalid' in nextUpdates ||
    'skillExperienceDraft' in nextUpdates ||
    'skillExperienceDraftInvalid' in nextUpdates ||
    'skillExperienceActive' in nextUpdates ||
    'skillExperienceMode' in nextUpdates ||
    'conversationId' in nextUpdates ||
    'title' in nextUpdates ||
    'executionMode' in nextUpdates ||
    'executionScope' in nextUpdates ||
    'agentConnectionId' in nextUpdates ||
    'executionAgentId' in nextUpdates ||
    'executionOnCurrentStation' in nextUpdates ||
    'expectedDefinitionFingerprint' in nextUpdates ||
    'providerId' in nextUpdates ||
    'defaultProviderId' in nextUpdates ||
    'model' in nextUpdates ||
    'modelSource' in nextUpdates ||
    'requestedModel' in nextUpdates ||
    'droppedModel' in nextUpdates ||
    'requestedModelSource' in nextUpdates ||
    'requestedProviderOptions' in nextUpdates ||
    'taskShaping' in nextUpdates ||
    'sentFromApp' in nextUpdates ||
    'startWorkspaceMode' in nextUpdates ||
    'initialChatMemoryMode' in nextUpdates ||
    'queuedApprovalMode' in nextUpdates ||
    'approvalPosture' in nextUpdates ||
    'defaultModel' in nextUpdates ||
    'defaultModelSource' in nextUpdates ||
    'provider' in nextUpdates ||
    'providerOptions' in nextUpdates ||
    'orchestrationSessionStarted' in nextUpdates ||
    'sessionAutoApprove' in nextUpdates ||
    // archive#1292: ephemeralMessages is deliberately excluded — it is never
    // part of the persisted shape (see PersistedActiveChat), so scheduling a
    // debounced sessionStorage write whenever a notice appears/dismisses
    // would just be wasted work.
    'currentModeId' in nextUpdates ||
    'planArtifact' in nextUpdates ||
    // Both of these ARE part of the persisted
    // shape (`serializeActiveChats`), and leaving them out of this decision
    // is why enqueueing a follow-up, or recording the reason a drain refused
    // one, called `notify(false)` and scheduled no write at all. Reload
    // survival then depended on some unrelated persistent update happening to
    // fire before the tab went away — which is not retention, it is luck.
    'queuedMessages' in nextUpdates ||
    'queuedMessageMetadata' in nextUpdates ||
    'pendingQueueDispatch' in nextUpdates ||
    'pendingSendNow' in nextUpdates ||
    'queuedMessageFailure' in nextUpdates ||
    // archive#3706: this field IS part of the persisted
    // shape, and a Dismiss writes ONLY it — without this line the dismiss
    // scheduled no storage write, so a dismissed row resurrected on reload.
    // The exact failure the comment above describes: not retention, luck.
    'unsentMessages' in nextUpdates ||
    'flowRun' in nextUpdates ||
    'attachmentStages' in nextUpdates;
  return { chat, shouldPersist, droppedQueuedMessages: bounded.dropped };
}

export function clearInputState(chat: ChatUIState): ChatUIState {
  return {
    ...chat,
    input: '',
    attachments: [],
  };
}

export function appendInputHistory(
  chat: ChatUIState,
  input: string,
): ChatUIState {
  return {
    ...chat,
    inputHistory: [...(chat.inputHistory || []), input],
    historyIndex: -1,
    savedInput: undefined,
  };
}

export function navigateHistoryUpState(chat: ChatUIState): ChatUIState | null {
  const history = chat.inputHistory || [];
  if (history.length === 0) {
    return null;
  }
  const currentIndex = chat.historyIndex ?? -1;
  if (currentIndex === -1) {
    return {
      ...chat,
      input: history[history.length - 1],
      historyIndex: history.length - 1,
      savedInput: chat.input || '',
    };
  }
  if (currentIndex === 0) {
    return null;
  }
  return {
    ...chat,
    input: history[currentIndex - 1],
    historyIndex: currentIndex - 1,
  };
}

export function navigateHistoryDownState(
  chat: ChatUIState,
): ChatUIState | null {
  const currentIndex = chat.historyIndex ?? -1;
  if (currentIndex === -1) {
    return null;
  }
  const history = chat.inputHistory || [];
  const nextIndex = currentIndex + 1;
  if (nextIndex >= history.length) {
    return {
      ...chat,
      input: chat.savedInput || '',
      historyIndex: -1,
      savedInput: undefined,
    };
  }
  return {
    ...chat,
    input: history[nextIndex],
    historyIndex: nextIndex,
  };
}

export function clearEphemeralMessagesState(chat: ChatUIState): ChatUIState {
  return {
    ...chat,
    ephemeralMessages: [],
  };
}

/**
 * #4266: the title a chat takes when its first send is confirmed. This is
 * the one moment the local messages are known to be the whole conversation
 * (this client wrote all of them), so it is the one moment they may name it;
 * once the session starts they are a bounded window that can begin with
 * "Continue". Kept as `title`, so it is persisted and survives a reload. A
 * low-content first message names nothing and leaves the chat untitled.
 */
function firstSendTitle(chat: ChatUIState): string | undefined {
  if (chat.conversationId) return undefined;
  if (chat.title && chat.title !== 'New chat') return undefined;
  for (const message of chat.messages ?? []) {
    if (message.role !== 'user' || typeof message.content !== 'string')
      continue;
    const title = displayTitleFromPrompt(message.content);
    if (title && !isLowContentPrompt(title)) return title;
  }
  return undefined;
}

export function assignConversationIdState(
  chat: ChatUIState,
  conversationId: string,
): ChatUIState {
  const title = firstSendTitle(chat);
  return {
    ...chat,
    ...(title ? { title } : {}),
    conversationId,
    ...(chat.initialChatMemoryMode ? { initialChatMemoryMode: undefined } : {}),
    // #2309: a record describes one conversation; see `mergeChatUpdates`.
    ...(chat.conversationActivity &&
    chat.conversationActivity.conversationId !== conversationId
      ? { conversationActivity: undefined }
      : {}),
  };
}

export function removeQueuedMessageState(
  chat: ChatUIState,
  index: number,
): ChatUIState {
  if (chat.queueSendNowPending || chat.queueDrainSettling) return chat;
  const queuedMessages = [...(chat.queuedMessages || [])];
  const queuedMessageMetadata = [...(chat.queuedMessageMetadata || [])];
  queuedMessages.splice(index, 1);
  queuedMessageMetadata.splice(index, 1);
  return {
    ...chat,
    queuedMessages,
    queuedMessageMetadata,
  };
}

export function editQueuedMessageState(
  chat: ChatUIState,
  index: number,
  newContent: string,
): ChatUIState {
  if (
    chat.queueSendNowPending ||
    chat.queueDrainSettling ||
    chat.queuedMessageMetadata?.[index]?.delivery
  )
    return chat;
  const queuedMessages = [...(chat.queuedMessages || [])];
  queuedMessages[index] = newContent;
  return {
    ...chat,
    queuedMessages,
  };
}

/**
 * Moves a queued message from `fromIndex` to `toIndex` (used by the ▲/▼
 * reorder buttons — see QueuedMessages.tsx). `toIndex` is clamped into the
 * valid range; an out-of-range `fromIndex` or a clamped move that resolves
 * to the same position is a no-op that returns the identical `chat` object
 * (siblings like removeQueuedMessageState always return a new object —
 * this one deliberately doesn't, so callers can skip a re-render/notify
 * when nothing actually moved).
 */
export function reorderQueuedMessageState(
  chat: ChatUIState,
  fromIndex: number,
  toIndex: number,
): ChatUIState {
  if (chat.queueSendNowPending || chat.queueDrainSettling) return chat;
  const queuedMessages = chat.queuedMessages || [];
  const length = queuedMessages.length;
  if (fromIndex < 0 || fromIndex >= length) {
    return chat;
  }
  const clampedToIndex = Math.max(0, Math.min(toIndex, length - 1));
  if (clampedToIndex === fromIndex) {
    return chat;
  }
  const nextQueuedMessages = [...queuedMessages];
  const [moved] = nextQueuedMessages.splice(fromIndex, 1);
  nextQueuedMessages.splice(clampedToIndex, 0, moved);
  const metadata = [...(chat.queuedMessageMetadata ?? [])];
  if (metadata.length === length) {
    const [movedMetadata] = metadata.splice(fromIndex, 1);
    metadata.splice(clampedToIndex, 0, movedMetadata);
  }
  return {
    ...chat,
    queuedMessageMetadata: metadata,
    queuedMessages: nextQueuedMessages,
  };
}

export function clearQueueState(chat: ChatUIState): ChatUIState {
  if (chat.queueSendNowPending || chat.queueDrainSettling) return chat;
  return {
    ...chat,
    queuedMessages: [],
    queuedMessageMetadata: [],
  };
}

/**
 * The chat with every turn-bound notice whose condition is over removed
 * (`turn-idle` once no turn is in flight, `turn-started` once the open turn
 * is known or none is in flight). The same chat object when nothing goes, so
 * an update that settles nothing changes nothing.
 */
export function settleEphemeralMessages(chat: ChatUIState): ChatUIState {
  const notices = chat.ephemeralMessages;
  if (!notices?.length) return chat;
  const busy = isTurnInFlight(chat);
  const started =
    !!chat.conversationActivity?.openTurn?.turnId || !!chat.openTurnId;
  const kept = notices.filter((notice) => {
    if (notice.endsWhen === 'turn-idle') return busy;
    if (notice.endsWhen === 'turn-started') return busy && !started;
    return true;
  });
  return kept.length === notices.length
    ? chat
    : { ...chat, ephemeralMessages: kept };
}

/** Whether `text` stands first in the message box, exactly as it was typed. */
export const standsFirstInBox = (box: string, text: string) =>
  box === text || box.startsWith(`${text}\n`);

/**
 * The chat without the buttons that would send a refused message again although
 * the person has edited it, or taken it out of the box. The same chat object
 * when none goes.
 */
export function withoutEditedResends(chat: ChatUIState): ChatUIState {
  const edited = (message: ChatMessage | EphemeralMessage) =>
    message.action?.whileInBox !== undefined &&
    !standsFirstInBox(chat.input, message.action.whileInBox);
  const messages = chat.messages?.some(edited)
    ? chat.messages.map((message) =>
        edited(message) ? { ...message, action: undefined } : message,
      )
    : chat.messages;
  const notices = chat.ephemeralMessages?.some(edited)
    ? chat.ephemeralMessages.map((notice) =>
        edited(notice)
          ? { ...notice, action: undefined, secondAction: undefined }
          : notice,
      )
    : chat.ephemeralMessages;
  return messages === chat.messages && notices === chat.ephemeralMessages
    ? chat
    : { ...chat, messages, ephemeralMessages: notices };
}

/**
 * The notices left once the person sends again: every `next-send` notice
 * goes. Undefined when none does, so the caller can leave the field alone.
 */
export function ephemeralAfterSend(
  notices: readonly EphemeralMessage[] | undefined,
): EphemeralMessage[] | undefined {
  if (!notices?.some((notice) => notice.endsWhen === 'next-send'))
    return undefined;
  return notices.filter((notice) => notice.endsWhen !== 'next-send');
}

export function createEphemeralMessageState(
  chat: ChatUIState,
  message: {
    role: ChatRole;
    content: string;
    endsWhen: EphemeralEnd;
    attachments?: any[];
    action?: {
      label: string;
      handler: () => void;
      /** One short line under the button: what pressing it does. */
      note?: string;
      /** Ask first with the shared unconfirmed-message discard. */
      confirm?: 'unconfirmed-discard';
      /** See `ChatMessage.action` in types.ts. */
      whileInBox?: string;
    };
    secondAction?: { label: string; handler: () => void };
    sendFailure?: boolean;
    deliveryNotice?: import('../utils/messageDeliveryState').ConversationDeliveryNotice;
    queuedRetry?: boolean;
    childWorkKey?: string;
    extensionStatus?: 'compaction' | 'clear';
    backgroundTaskNotice?: BackgroundTaskNotice;
  },
  now: () => number,
  randomId: () => string,
  getBackendMessages: (
    agentSlug: string,
    conversationId: string,
  ) => BackendTimestampMessage[],
  conversationId: string,
): ChatUIState | null {
  if (!chat) {
    return null;
  }
  const current = chat.ephemeralMessages || [];
  const backendMessages =
    chat.agentSlug && conversationId
      ? getBackendMessages(chat.agentSlug, conversationId)
      : [];
  const latestTimestamp =
    backendMessages.length > 0
      ? Math.max(
          ...backendMessages.map((entry) => readTimestamp(entry.timestamp)),
        )
      : now();
  return {
    ...chat,
    ephemeralMessages: [
      ...current,
      {
        ...message,
        id: `ephemeral-${now()}-${randomId()}`,
        // archive#1292: every notice gets a real, monotonically-later-than-
        // backend timestamp here — the transcript sort in
        // useDerivedSessions.buildSessionMessages relies on this being
        // present (never falls back to 0) to keep the notice from sorting
        // ahead of the whole transcript. The old, since-deleted
        // `insertAfterCount` field would have needed a second read site to
        // do anything; this guaranteed timestamp alone is sufficient
        // ordering, so it was dropped rather than implemented.
        timestamp: latestTimestamp + 1,
        ephemeral: true,
      },
    ],
  };
}
