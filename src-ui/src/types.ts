import type {
  AgentExecutionConfig,
  AgentSource,
  AgentTools,
  AgentUIConfig,
  SlashCommand,
} from '@kontourai/station-contracts/agent';
import type {
  AgentId,
  EngineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { StagedAttachmentReference } from '@kontourai/station-contracts/attachment-staging';
import type { BoardReference } from '@kontourai/station-contracts/board';
import type { ChatHostImageMap } from '@kontourai/station-contracts/chat-host-images';
import type { ClientOriginSender } from '@kontourai/station-contracts/client-origin';
import type {
  AllowedApprovalDecision,
  InputRequestForm,
  InputRequestRecord,
  InputRequestUrl,
} from '@kontourai/station-contracts/input-request';
import type {
  ApprovalMode,
  EngineApprovalReviewer,
  EngineId,
  ProviderDurabilityProfile,
} from '@kontourai/station-contracts/provider';
import type { RequestDeliveryEvent } from '@kontourai/station-contracts/runtime-events';
import type { ExecutionMode } from '@kontourai/station-contracts/tool';
import type { TurnChangedFiles } from '@kontourai/station-contracts/turn-changed-files';
import type { UIBlock } from '@kontourai/station-contracts/ui-block';
import type { RegistryCatalogTab } from '@kontourai/station-sdk';
import type {
  ToolRequestRuleGrant,
  ToolRequestServerGrant,
  ToolRequestSessionGrant,
} from '@kontourai/station-shared/tool-request-preview';
import type { AgentPageTab } from './app-shell/agent-routes';
import type { ChatStationBindingV1 } from './connections/station-connection';
import type {
  ChatActivityHint,
  ChatBackgroundTask,
  ChatEngineMcpServer,
  ChatLiveUsage,
  FlowGateVerdictInfo,
  FlowRunBinding,
} from './contexts/active-chats-state';
import type { PeerChatBinding } from './lib/peer-chat';
import type { EffectiveModelSource } from './utils/execution';
import type { TransformationReceipt } from './utils/heif-normalizer';
import type { PlanArtifact } from './utils/planArtifacts';

export type {
  LayoutAction,
  LayoutComponentRef,
  LayoutDefinition,
  LayoutDefinitionMetadata,
  LayoutSkill,
  LayoutTab,
} from '@kontourai/station-contracts/layout';
export type { WorkflowMetadata } from '@kontourai/station-contracts/runtime';
export type {
  FlowGateVerdictInfo,
  FlowRunBinding,
} from './contexts/active-chats-state';

interface AgentCommands {
  [commandName: string]: SlashCommand;
}

export interface AgentSummary {
  slug: AgentId;
  name: string;
  model?: string;
  updatedAt?: string;
  description?: string;
  icon?: string;
  source?: AgentSource;
  ui?: AgentUIConfig;
  commands?: AgentCommands;
  /**
   * Derived, not restated. A hand-listed copy of this shape once omitted a
   * field the contract defined, which is how the editor silently destroyed it
   * on every save (archive#2693) — a type that claims to BE the whole tools
   * object has to come from the contract.
   */
  toolsConfig?: Partial<AgentTools>;
  execution?: AgentExecutionConfig;
  workflowWarnings?: string[];
  modelOptions?: Array<{ id: string; name: string; originalId: string }> | null;
  /** Owning project slug; absent = global scope (agent-engine-unification.md §3.3). */
  project?: string;
}

export interface FileAttachment {
  id: string;
  name: string;
  type: string;
  size: number;
  data: string; // base64 or URL
  preview?: string; // For images
  /**
   * Present only when the composer shrank the image to fit the attachment caps
   * (archive#3375). `name`, `type`, `size` and `data` all describe what will
   * actually be sent; this describes what the user chose, so the composer can
   * say the image was resized instead of implying the original went out.
   */
  resized?: {
    /** Decoded byte count of the file the user selected or pasted. */
    fromBytes: number;
    fromMimeType: string;
    width: number;
    height: number;
  };
  /**
   * Byte-free local provenance for an image that changed containers before it
   * entered the archive#4134 staging seam. It contains digests and bounded metadata,
   * never source bytes, EXIF, a path, or a native capability grant.
   */
  transformation?: TransformationReceipt;
}

/**
 * Persistable composer staging state. It deliberately contains neither the
 * selected File/data URL nor a short-lived upload grant; those stay only in
 * the mounted composer's memory while an upload is supervised.
 */
export interface ComposerAttachmentStageSnapshot {
  clientAttachmentId: string;
  name: string;
  mimeType: string;
  size: number;
  state:
    | 'queued'
    | 'uploading'
    | 'retryable'
    | 'complete'
    /** Server accepted the bound turn; its upload bytes were deliberately released. */
    | 'accepted'
    | 'cancelled'
    | 'failed';
  progress: number;
  stageId?: string;
  reference?: StagedAttachmentReference;
  /** Older validated Station hosts intentionally use inline delivery. */
  delivery?: 'legacy-inline' | 'staged';
  /** A reload has retained the stage reference but cannot retain File bytes. */
  needsFile?: boolean;
  /**
   * The completed upload outlived its server stage TTL, so it must be
   * uploaded again before it can be sent. Distinguishes "time ran out" from
   * a failed upload so the chip can say which one happened.
   */
  expired?: boolean;
  /** See `ComposerAttachmentStageUpdate.capacityFull`. */
  capacityFull?: boolean;
  /** See `ComposerAttachmentStageUpdate.callerUnresolved`. */
  callerUnresolved?: boolean;
  error?: string;
  /** Retained provenance is safe across reload; source bytes are never retained. */
  transformation?: TransformationReceipt;
}

export interface ChatMessage {
  /** This view loaded the row from history without observing its arrival. */
  historyEntry?: true;
  /** Stable server/event identity when the projection can provide one. */
  id?: string;
  /** Stable client identity while an optimistic user row awaits persistence. */
  clientId?: string;
  /** Durable event identity on a rehydrated authored user row, never optimistic. */
  sourceEventId?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  model?: string;
  modelOptions?: Record<string, string | number | boolean>;
  /** archive#1292: set only on entries in `ChatUIState.ephemeralMessages` — the
   * dismissible transcript notice flag. Every notice is created through
   * `addEphemeralMessage`/`createEphemeralMessageState`, which always sets
   * this; there is no writer that sets it on any other message. */
  ephemeral?: boolean;
  /** The send was refused or failed, and its optimistic user row may be gone. */
  sendFailure?: boolean;
  terminalSession?: boolean;
  continueInNewChat?: { targetAgent?: string };
  action?: {
    label: string;
    handler: () => void;
  };
  /** A lesser way on, drawn after `action`. */
  secondAction?: { label: string; handler: () => void };
  deliveryNotice?: import('./utils/messageDeliveryState').ConversationDeliveryNotice;
  /** Child identity on a local completion notice, for inline-card deduplication. */
  childWorkKey?: string;
  showContinue?: boolean;
  timestamp?: number;
  traceId?: string;
  /**
   * A steer Station delivered by stopping the step that was running (the
   * engine has no additive steer channel); the bubble says so, because the
   * step it stopped otherwise reads as cancelled for no reason.
   */
  steerInterruptedRun?: boolean;
  /** Why this turn ran without the chat's full access; the bubble says so. */
  fullAccessRefused?: import('@kontourai/station-contracts/runtime-events').FullAccessRefusal;
  steer?: true;
  /**
   * A check-back Station sent into the chat (the agent scheduled it): sent
   * as the person, written by nobody. The bubble shows it as Station's.
   */
  stationCheckBack?: boolean;
  /**
   * Station's own continuation after the engine was killed for exceeding its
   * memory budget: written by Station, not the person.
   */
  stationMemoryContinuation?: boolean;
  /**
   * #4512: Station's own continuation after a restart cut the turn off
   * (unattended work it continued): written by Station, not the person.
   */
  stationRestartContinuation?: boolean;
  /**
   * The turn Continue started after an interruption, whoever pressed it. Its
   * text is Station's fixed prompt, so the row is a note, not a bubble.
   */
  turnInterruptedContinuation?: boolean;
  /**
   * A delegated Task's brief or an Automation's run: a Station flow sent it,
   * the person did not type it. The row says which (`stationTurnOrigin`).
   */
  stationOrigin?: 'delegation' | 'automation';
  /**
   * An in-place engine rewind hid this turn from the engine. The row stays
   * in the transcript, shown dimmed with a Rewound badge.
   */
  rewound?: boolean;
  /**
   * The interrupted-turn boundary this row reports: the restart notice, or
   * the stopped row that says the same in its place.
   * Continue keys its send on it.
   */
  interruptedTurnBoundaryId?: string;
  /** Station lost the accepted turn’s outcome. This is not a retry grant. */
  turnObservationLost?: true;
  /**
   * #3419: the agent that sent this user-role row, from the server's own
   * record. Its presence is what makes the row an incoming agent message
   * rather than the person's; `content` is the sender's own words.
   */
  sender?: ClientOriginSender;
  fromPrompt?: boolean;
  contentParts?: Array<{
    type:
      | 'text'
      | 'image'
      | 'file'
      | 'tool-invocation'
      | 'reasoning'
      | 'ui-block'
      | 'flow-run-attached'
      | 'flow-gate-verdict'
      // Persisted SDK refresh parts arrive as `tool-<toolName>`.
      | (string & {});
    content?: string;
    image?: string;
    mediaType?: string;
    url?: string;
    name?: string;
    // Flat `tool-invocation` tool-part fields — the single chat tool vocabulary.
    toolName?: string;
    /** See `MessagePart.toolKind`: the engine's own category, when reported. */
    toolKind?: string;
    server?: string;
    originalName?: string;
    args?: any;
    input?: any;
    result?: any;
    output?: any;
    htmlReply?: import('@kontourai/station-contracts/html-reply').HtmlReplyReference;
    mcpAppPreview?: import('@kontourai/station-contracts/board').McpAppPreviewReference;
    claudeArtifact?: import('@kontourai/station-contracts/claude-artifact').ClaudeArtifactLink;
    stationControlRefusal?: import('@kontourai/station-contracts/station-control-refusal').StationControlRefusalView;
    /** chat-24: see `MessagePart.modelReroute`. */
    modelReroute?: import('@kontourai/station-shared/conversation-message').MessagePart['modelReroute'];
    appearanceProposal?: import('@kontourai/station-contracts/custom-appearance').CustomAppearanceProposalReference;
    error?: string;
    errorText?: string;
    state?: string;
    isError?: boolean;
    needsApproval?: boolean;
    approvalId?: string;
    /** #2316: see `MessagePart.approvalThreadId` in `packages/shared/src/conversation-message.ts`. */
    approvalThreadId?: string;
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
    allowedDecisions?: AllowedApprovalDecision[];
    /** See `MessagePart.approvalServerGrant`. */
    approvalServerGrant?: ToolRequestServerGrant;
    /** See `MessagePart.approvalRuleGrant`. */
    approvalRuleGrant?: ToolRequestRuleGrant;
    /** See `MessagePart.approvalAllGrant`. */
    approvalAllGrant?: true;
    /**
     * #3390: an open form request (a harness question or a tool server's
     * elicitation), answered on the pending-requests card.
     */
    /** Semantic kind retained even before a form body is loaded. */
    requestKind?: 'input' | 'approval';
    inputRequest?: InputRequestForm;
    /**
     * An open link request (an MCP server's sign-in page, a URL-mode
     * elicitation, an engine's link), opened from the pending-requests card.
     */
    inputRequestUrl?: InputRequestUrl;
    /** #3390: an `input-request` part's record; see `MessagePart`. */
    inputRequestRecord?: InputRequestRecord;
    cancelled?: boolean;
    approvalStatus?:
      | 'auto-approved'
      | 'user-approved'
      | 'user-denied'
      | 'policy-denied'
      | 'expired';
    /** See `MessagePart.approvalDecidedBy`. */
    approvalDecidedBy?: string;
    activityAt?: string;
    /** When the call started (ISO), from its `tool.started`; see `MessagePart.startedAt`. */
    startedAt?: string;
    completedAt?: string;
    progressMessage?: string;
    /** archive#3769: the durable projection's own runtime.error marker — see
     * `MessagePart.runtimeError` in `packages/shared/src/conversation-message.ts`. */
    runtimeError?: boolean;
    /** #765 A1: the structured `RuntimeErrorEvent.code` carried beside
     * `runtimeError`, so a rehydrated failure translates like the live one. */
    runtimeErrorCode?: string;
    /** Station's own sentence about a refused sign-in, not the agent's work. */
    failureText?: boolean;
    uiBlock?: UIBlock;
    toolCallId?: string;
    /** Durable terminal result event, shared with streaming parts. */
    sourceEventId?: string;
    flowRunAttached?: FlowRunBinding;
    flowGateVerdict?: FlowGateVerdictInfo;
    conversationHandoff?: import('@kontourai/station-contracts/orchestration').ConversationHandoffProjection;
    conversationContextBoundary?: import('@kontourai/station-contracts/conversation-context-boundary').ConversationContextBoundaryTranscriptMarker;
  }>;
  attachments?: FileAttachment[];
  toolCalls?: Array<{
    toolCallId: string;
    toolName: string;
    args: any;
    result?: any;
    state?: string;
    error?: string;
  }>;
  /** archive#1410: the canonical turn this assistant row projects, when known. */
  turnId?: string;
  /** chat-host-images: host image paths this turn's reply named, by path. */
  hostImages?: ChatHostImageMap;
  /** Execution Session that produced this historical assistant row. */
  sessionId?: string;
  /**
   * Agent selected by the execution Session that produced this row.  This is
   * transcript lineage, not the current conversation selection: after a
   * handoff those are intentionally different facts.
   */
  agentSlug?: AgentId;
  agentDisplayName?: string;
  agentIcon?: string;
  /** True only for a normally completed assistant turn. */
  answerEligible?: boolean;
  /** How this row's turn ended, on its last row; absent while open. */
  turnEnded?: 'completed' | 'aborted';
  /** The engine's or Station's stop reason, raw, on an empty stopped row. */
  turnEndedReason?: string;
  /** Who stopped that turn, when Station recorded it. */
  turnStoppedBy?: 'person' | 'stall' | 'restart';
  /** The turn stopped at the engine's output limit; the reply is incomplete. */
  turnCutOff?: 'max-tokens';
  /**
   * archive#1410: the turn's provenance envelope exactly as the server sent
   * it. Untyped on purpose — see `TurnProvenanceCard`, which narrows it
   * through `isSupportedTurnProvenanceEnvelope` so an envelope this build
   * does not understand degrades to an honest unavailable state.
   */
  provenance?: unknown;
  /** Workspace effect between this turn's captured baseline and settle. */
  changedFiles?: TurnChangedFiles;
}

type ChatSessionSource = 'manual' | 'prompt' | 'workflow';

type ChatSessionStatus = 'idle' | 'sending' | 'error' | 'queued';

/**
 * One permanently refused follow-up (archive#3706). `content` is the user's
 * own text; `reason` is the refusal as it was shown to them; `id` is the
 * dismiss/render identity (`at` is a timestamp for ordering, NOT an identity —
 * two drains can settle in the same millisecond).
 */
export interface UnsentMessageRecord {
  id: string;
  content: string;
  reason: string;
  at: number;
}

/**
 * #2880: a recorded decision the engine reported NOT acknowledged, and why:
 * `no-acknowledgement` (sent; none arrived in the adapter's window) or
 * `invalid-reply` (Station refused to send it; the engine is still waiting).
 */
export interface UnacknowledgedDecision {
  requestId: string;
  reason: NonNullable<RequestDeliveryEvent['reason']>;
}

export interface ChatSession {
  retainedTranscript?: import('./lib/retained-chat-transcript').RetainedChatTranscript;
  stationConnectionUnavailable?: boolean;
  stationBinding?: ChatStationBindingV1;
  stationBindingInvalid?: boolean;
  peerChat?: PeerChatBinding;
  peerChatInvalid?: boolean;
  taskShaping?: boolean;
  /** #5463: the app this chat was sent from, named in its header. */
  sentFromApp?: string;
  skillExperienceDraft?: import('./lib/skill-experience-draft').SkillExperienceDraft;
  skillExperienceDraftInvalid?: boolean;
  skillExperienceActive?: boolean;
  skillExperienceMode?: 'guided' | 'alongside' | 'chat';
  id: string;
  conversationId?: string;
  /** Replaceable execution context beneath this durable conversation. */
  currentSessionId?: string;
  /**
   * The server's exact admission result for a picker-opened conversation.
   * This is committed with the tab and is never reconstructed from an Agent,
   * a model, or an inventory row when controls subsequently render.
   */
  conversationOpenState?: import('@kontourai/station-contracts/orchestration').ConversationOpenResolution;
  conversationOpenPending?: boolean;
  conversationOpenFailed?: boolean;
  agentSlug: AgentId;
  agentName: string;
  title: string;
  source: ChatSessionSource;
  sourceId?: string;
  messages: ChatMessage[];
  input: string;
  attachments: FileAttachment[];
  queuedMessages: string[];
  queuedMessageMetadata?: import('./contexts/active-chats-state').PendingMessageMetadata[];
  queueSendNowPending?: boolean;
  streamingMessage?: import('./contexts/active-chats-state').StreamingMessage;
  /** See ChatUIState.queuedMessageFailure (active-chats-state.ts) — persisted. */
  queuedMessageFailure?: { message: string; code?: string; at: number };
  /** See ChatUIState.usageLimitStopped (#3157) — session-scoped. */
  usageLimitStopped?: boolean;
  /** See ChatUIState.unsentMessages (archive#3706) — persisted, not a queue. */
  unsentMessages?: UnsentMessageRecord[];
  outboundQueuedTurns?: Array<{
    clientTurnId: string;
    content: string;
    attachments?: FileAttachment[];
    createdAt: number;
    status: 'pending' | 'invoking' | 'accepted' | 'failed' | 'may-have-started';
    lastError?: string;
    refusalCode?: import('@kontourai/station-contracts/model-provider-ambiguous').RelayPreEffectRefusalCode;
    /** See ChatUIState.outboundQueuedTurns (active-chats-state.ts). */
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
  }>;
  status: ChatSessionStatus;
  isThinking?: boolean;
  error?: string | null;
  createdAt: number;
  updatedAt: number;
  provider?: EngineId;
  providerOptions?: Record<string, unknown>;
  /** See ChatUIState.lastAppliedApprovalMode (active-chats-state.ts) — not persisted. */
  lastAppliedApprovalMode?: ApprovalMode;
  reportedApprovalReviewer?: EngineApprovalReviewer;
  /** See ChatUIState.approvalEscalationRejected (active-chats-state.ts, #2436). */
  approvalEscalationRejected?: boolean;
  /** #3290: the engine's latest turn could not take the recorded posture. */
  approvalTakeoverFailed?: boolean;
  /** See ChatUIState.queuedApprovalMode (active-chats-state.ts, #2436). */
  queuedApprovalMode?: ApprovalMode;
  queuedApprovalDefaultNamespace?: string;
  /** See ChatUIState.approvalPosture (active-chats-state.ts, #2436). */
  approvalPosture?: ApprovalMode;
  approvalPostureSequence?: number;
  /** See ChatUIState.stopPending (active-chats-state.ts) — not persisted. */
  stopPending?: boolean;
  /** The reply Stop belongs to, until the transcript catches up. Never persisted. */
  stoppingTurnId?: string;
  model?: string;
  modelSource?: EffectiveModelSource;
  executionAgentId?: string;
  executionOnCurrentStation?: boolean;
  expectedDefinitionFingerprint?: string;
  /** Null explicitly resets the picker override; see ChatUIState.requestedModel. */
  requestedModel?: string | null;
  requestedModelSource?: EffectiveModelSource;
  requestedProviderOptions?: Record<string, unknown>;
  defaultModel?: string;
  defaultModelSource?: EffectiveModelSource;
  orchestrationProvider?: EngineId;
  orchestrationDurability?: ProviderDurabilityProfile;
  orchestrationModel?: string;
  orchestrationStatus?: string;
  /** This tab's transcript is served by the bounded orchestration window. */
  orchestrationSessionStarted?: boolean;
  /** Authoritative live-turn fold; it stays true while approval is pending. */
  orchestrationTurnOpen?: boolean;
  /** The one current turn whose streaming row must remain unfolded. */
  openTurnId?: string;
  /** See ChatUIState.openTurnShellSuperseded (active-chats-state.ts). */
  openTurnShellSuperseded?: boolean;
  /** #2309: see ChatUIState.conversationActivity (active-chats-state.ts). */
  conversationActivity?: import('@kontourai/station-contracts/orchestration').ConversationTurnActivity;
  /** #2309: see ChatUIState.sendAwaitingTurnStart (active-chats-state.ts). */
  sendAwaitingTurnStart?: boolean;
  /**
   * The send awaiting its turn start is one Station's delivery lookup said it
   * has (`received`): the session may still be starting.
   */
  pendingSendStationHasIt?: boolean;
  /** #2309: see ChatUIState.queueDrainSettling (active-chats-state.ts). */
  queueDrainSettling?: boolean;
  /** #2309: see ChatUIState.stopSettledTurnId (active-chats-state.ts). */
  stopSettledTurnId?: string;
  /** See ChatUIState.openTurnStartedAt (active-chats-state.ts). */
  openTurnStartedAt?: number;
  /** Incremented only when bounded persisted history must reconcile. */
  orchestrationHistoryRevision?: number;
  inputHistory: string[];
  abortController?: AbortController;
  projectSlug?: string;
  projectName?: string;
  focusDirectoryId?: string;
  executionMode?: ExecutionMode;
  executionScope?: 'project' | 'global';
  agentConnectionId?: EngineConnectionId;
  /** See ChatUIState.agentConnectionObservedFor (active-chats-state.ts). */
  agentConnectionObservedFor?: string;
  providerId?: string;
  defaultProviderId?: string;
  currentModeId?: string | null;
  planArtifact?: PlanArtifact | null;
  pendingApprovals?: string[];
  pendingRequestKinds?: Record<string, 'input' | 'approval'>;
  /** See ChatUIState.answeredApprovals. */
  answeredApprovals?: string[];
  /** See ChatUIState.unacknowledgedDecisions (#2880). */
  unacknowledgedDecisions?: UnacknowledgedDecision[];
  isProcessingStep?: boolean;
  flowRun?: FlowRunBinding | null;
  /** See ChatUIState.activityHint — transient streaming-indicator hint. */
  activityHint?: ChatActivityHint;
  /** See ChatUIState.backgroundTasks — live provider background tasks. */
  backgroundTasks?: ChatBackgroundTask[];
  /** Latest provider-reported usage observation for the live context meter. */
  liveUsage?: ChatLiveUsage;
  /** See ChatUIState.engineMcpServers — the engine's MCP servers. */
  engineMcpServers?: ChatEngineMcpServer[];
  /** See ChatUIState.engineMcpReconnect. */
  engineMcpReconnect?: true;
  /** See ChatUIState.engineMcpComplete. */
  engineMcpComplete?: true;
  /** Synthetic event-replay chat; absent on ordinary sessions. */
  replay?: {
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
}

export interface Tool {
  id: string;
  name: string;
  displayName?: string;
  source?: string;
  origin?: import('@kontourai/station-contracts/tool').ToolOrigin;
  builtin?: boolean;
  description?: string;
  kind?: 'mcp' | 'builtin' | 'custom';
  transport?: string;
  icon?: string;
  iconUrl?: string;
  enabled?: boolean;
  parameters?: any;
  server?: string;
  toolName?: string;
  group?: string;
  title?: string;
  readOnly?: boolean;
  classificationSource?: 'station' | 'publisher';
  probe?: import('@kontourai/station-contracts/tool').ToolServerProbeResult;
  tools?: {
    name: string;
    toolName?: string;
    description?: string;
    readOnly?: boolean;
    classificationSource?: 'station' | 'publisher';
    group?: string;
    title?: string;
    disabled?: boolean;
  }[];
}

export type { TemplateVariable } from '@kontourai/station-contracts/config';
export type AppConfig = Partial<
  import('@kontourai/station-contracts/config').AppConfig
>;

/** The Station page's sections; their paths and words live in `views/station/station-sections.ts`. */
export type StationSection =
  | 'overview'
  | 'fleet'
  | 'devices'
  | 'people'
  | 'stations'
  | 'saved';

export type SkillFilter = 'written' | 'added' | 'apps' | 'command';

export type NavigationView =
  | { type: 'home' }
  | { type: 'chats'; chatId?: string; usage?: true }
  | { type: 'agents' }
  | { type: 'agent-new' }
  | {
      type: 'agent-edit';
      slug: string;
      tab?: AgentPageTab;
    }
  | {
      type: 'guidance';
      tab?: 'skills' | 'browse';
      filter?: SkillFilter;
      selectedId?: string;
    }
  /** The Customize page's landing. Its items keep their own view types. */
  | { type: 'customize' }
  | { type: 'connections-models' }
  | { type: 'connections-model-edit'; id: string }
  /** A subscription provider: an engine's sign-in, by the engine's connection id. */
  | { type: 'connections-subscription'; id: string }
  | { type: 'connections-engines' }
  | { type: 'connections-engine-edit'; id: string }
  | { type: 'connections-engine-new'; providerId: string }
  | { type: 'connections-tools' }
  | { type: 'connections-tool-edit'; id: string }
  | { type: 'connections-knowledge' }
  | { type: 'connections-computers' }
  /** The Station page: devices, people and other Stations, `/station[/<section>]`. */
  | { type: 'station'; section: StationSection }
  | { type: 'apps'; tab: 'discover' | 'library' }
  | { type: 'registry'; tab?: RegistryCatalogTab }
  | { type: 'developer'; tab?: DeveloperTab }
  | { type: 'schedule' }
  | { type: 'standing-agents'; orbitId?: string }
  /** One automation's own page: `/automations/<name>`, `name` its slug. */
  | { type: 'automation'; name: string }
  | { type: 'settings' }
  | { type: 'appearance' }
  | { type: 'profile' }
  | { type: 'notifications' }
  | { type: 'all-work' }
  | { type: 'task'; taskId: string }
  // archive#4079: the board face, reached by URL only (no sidebar
  // item this slice — see docs/design/... and page-frame-registry.ts).
  | { type: 'board'; reference: BoardReference }
  /**
   * #2062: one of the viewer's own Boards — a Layout owned by a principal
   * rather than a project. Distinct from `board` above, which is the
   * archive#4079 task/session board face; the two share an English word and
   * nothing else (see docs/glossary.md).
   */
  | { type: 'personal-board'; boardSlug: string }
  | { type: 'project'; slug: string }
  | { type: 'project-files'; slug: string }
  | { type: 'project-session-board'; slug: string }
  | { type: 'project-flow-console'; slug: string; runId?: string }
  | {
      type: 'workspace-pane';
      projectSlug: string;
      descriptorId: string;
      instanceId: string;
      /** Present only for a pane whose renderer is bound to a Project layout. */
      layoutSlug?: string;
    }
  | { type: 'project-new' }
  | { type: 'project-edit'; slug: string }
  // `tab` is the layout tab named by the third path segment
  // (`/projects/<p>/layouts/<l>/<tabId>`), the shape `setLayoutTab` writes.
  | { type: 'layout'; projectSlug: string; layoutSlug: string; tab?: string }
  | { type: 'not-found'; path: string };

export type DeveloperTab =
  | 'logs'
  | 'system'
  | 'telemetry'
  | 'memory'
  | 'archive';

export type DockMode = 'left' | 'bottom' | 'right';

/**
 * Parse a persisted dock-mode value (URL param or device setting).
 * The desktop overlay bottom mode was retired (archive#1043): `bottom` now means
 * the inline grid placement, and the transitional `bottom-inline` name
 * normalizes to it.
 */
export function normalizeDockMode(
  value: string | null | undefined,
): DockMode | null {
  if (value === 'left' || value === 'bottom' || value === 'right') return value;
  if (value === 'bottom-inline') return 'bottom';
  return null;
}
