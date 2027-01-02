/**
 * Framework-agnostic interfaces for the agent runtime boundary.
 *
 * These types decouple Station's application layer (routes, streaming pipeline,
 * memory, services) from the underlying agent framework (currently VoltAgent +
 * Vercel AI SDK, eventually Strands).
 *
 * The adapter pattern: one file implements IAgentFramework per framework.
 * Everything else imports from here.
 *
 * Key design: the runtime defines WHAT should happen (approve tools, track
 * usage, persist messages) via IAgentHooks. The adapter defines HOW to wire
 * those hooks into its native lifecycle system. Adding a new framework means
 * implementing the hook wiring, not reimplementing business logic.
 */

import type { LanguageModelV3 } from '@ai-sdk/provider';
import type {
  AgentDelegationContext,
  AgentSpec,
} from '@kontourai/station-contracts/agent';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type { FleetRoutingReceiptEnvelope } from '@kontourai/station-contracts/fleet-routing-receipt';
import type { AllowedApprovalDecision } from '@kontourai/station-contracts/input-request';
import type {
  ConnectionReadinessEvidence,
  ProviderConnectionConfig,
} from '@kontourai/station-contracts/tool';
import type {
  MCPConnection,
  MCPLocalConnectionCustody,
} from '@kontourai/station-shared/mcp';
import type { UIMessage } from 'ai';
import type { FleetCandidateResolution } from '../services/inference/fleet-candidate-service.js';
import type { EventStore } from '../services/orchestration/event-store.js';
import type {
  MCPToolLoaderProvenance,
  MCPToolProvenanceGeneration,
} from '../services/orchestration/mcp-tool-provenance.js';
import type { PluginActivationSession } from '../services/plugins/plugin-activation-composition.js';
import type { IntegrationSecretResolver } from '../services/secrets/secret-binding-administration.js';
import type { Logger } from '../utils/logger.js';
import type { StationTemplatePrompt } from './agents/runtime-template-variables.js';
import type { UnsealedFleetRoutingEnvelope } from './conversation/fleet-routing-envelope.js';
import type { ToolServerConnectionStatus } from './mcp/tool-server-connections.js';

// ── Stream Events ──────────────────────────────────────

/*
 * Station's stream events (#6653).
 *
 * `IStreamChunk` is what an `IAgent`'s `fullStream` yields and what the
 * streaming pipeline (`runtime/streaming/handlers/`), the durable owner, the
 * recovery path and the `/chat` SSE writer read. It is Station's own union,
 * not a copy of any engine's: each adapter maps its native events into it
 * (`voltagent-adapter.ts` from the AI SDK's `TextStreamPart`,
 * `strands-stream-events.ts` from Strands' `AgentStreamEvent`), and a
 * compile-time check in the VoltAgent adapter fails when an AI SDK part no
 * longer fits the variant Station types it as.
 *
 * The variants below are exactly the events something in Station reads by
 * type. Each lists only the fields a consumer reads or a producer is known
 * to set; a field some producer omits is optional. Reading a field a variant
 * does not declare is a type error, so a new consumer must add the field
 * here first. `runtime/streaming/__tests__/stream-event-union.test.ts` pins
 * the inventory.
 */

/** A text block opened. VoltAgent forwards the model's; Strands synthesizes one. */
export interface TextStartStreamEvent {
  type: 'text-start';
  id?: string;
}

/** Text the model produced. Strands deltas carry no `id`. */
export interface TextDeltaStreamEvent {
  type: 'text-delta';
  id?: string;
  text: string;
}

/** A text block closed. */
export interface TextEndStreamEvent {
  type: 'text-end';
  id?: string;
}

/** A reasoning block opened (an engine's, or `ReasoningHandler`'s from `<thinking>`). */
export interface ReasoningStartStreamEvent {
  type: 'reasoning-start';
  id?: string;
}

/** Reasoning text. Strands deltas carry no `id`. */
export interface ReasoningDeltaStreamEvent {
  type: 'reasoning-delta';
  id?: string;
  text: string;
}

/**
 * A reasoning block closed. `MetadataHandler` reports `text` when present;
 * no current producer sets it.
 */
export interface ReasoningEndStreamEvent {
  type: 'reasoning-end';
  id?: string;
  text?: string;
}

/**
 * The model called a tool. Strands reports `input` as `{}` (its tool-start
 * event precedes the arguments); `ToolCallHandler` adds `server` and `tool`
 * parsed from `toolName`.
 */
export interface ToolCallStreamEvent {
  type: 'tool-call';
  toolCallId: string;
  toolName: string;
  input: unknown;
  server?: string | null;
  tool?: string;
}

/**
 * A tool call's outcome. `error` is the safe, adapter-chosen text
 * ({@link GENERIC_TOOL_FAILURE_MESSAGE} unless the denial reason is
 * Station-composed); `policyDenied` is archive#3091's badge. Strands results
 * carry no `toolName` and may carry no `toolCallId`. `status` is read by
 * `MetadataHandler`, though neither engine sets it today.
 */
export interface ToolResultStreamEvent {
  type: 'tool-result';
  toolCallId?: string;
  toolName?: string;
  output?: unknown;
  error?: string;
  policyDenied?: true;
  status?: 'success' | 'error';
}

/** A model step began. SSE writes only its `type`; Strands sets `id: '0'`. */
export interface StartStepStreamEvent {
  type: 'start-step';
  id?: string;
}

/** A model step ended. SSE writes only its `type`; Strands sets `id: '0'`. */
export interface FinishStepStreamEvent {
  type: 'finish-step';
  id?: string;
}

/**
 * The finish reasons Station names. Engines also report their own words
 * (Strands: `end_turn`, `tool_use` and so on), which pass through unchanged:
 * `CompletionHandler` records the value as is and the relay maps anything it
 * does not recognize to `other`.
 */
export type StationFinishReason =
  | 'stop'
  | 'length'
  | 'tool-calls'
  | 'content-filter'
  | 'error'
  | 'other'
  | typeof TOOL_DENIED_FINISH_REASON;

/** The turn (VoltAgent) or one model message (Strands) finished. */
export interface FinishStreamEvent {
  type: 'finish';
  // `string & {}` keeps the named reasons visible while admitting an engine's own.
  finishReason?: StationFinishReason | (string & {});
}

/**
 * An engine-reported failure. VoltAgent emits it for a model error after
 * output started; Strands throws instead. `error` is the raw cause and never
 * reaches SSE (`streamErrorPartCause`).
 */
export interface ErrorStreamEvent {
  type: 'error';
  error?: unknown;
}

/**
 * Token usage for one Strands model message. VoltAgent reports usage only on
 * the `usage` result promise. Still written to SSE, so it stays a stream
 * event until a slice removes it from the wire deliberately.
 */
export interface UsageStreamEvent {
  type: 'usage';
  promptTokens?: number;
  completionTokens?: number;
}

/**
 * Station asks the person to approve a tool call (`stream-orchestrator.ts`
 * injects it). The type string is the same as the AI SDK's own approval
 * part, whose shape differs; neither engine forwards that part, because
 * Station tools never set `needsApproval`.
 */
export interface ToolApprovalRequestStreamEvent {
  type: 'tool-approval-request';
  approvalId: string;
  allowedDecisions: readonly AllowedApprovalDecision[];
  toolName: string;
  server?: string | null;
  tool?: string;
  toolDescription?: string;
  guardianReason?: string;
  toolArgs?: unknown;
  purpose?: string;
}

/** A tool server asks the person for structured input (#3284). */
export interface McpElicitationRequestStreamEvent {
  type: 'mcp-elicitation-request';
  approvalId: string;
  inputRequest: unknown;
}

/** The engine events Station reads by type. */
export type EngineStreamEvent =
  | TextStartStreamEvent
  | TextDeltaStreamEvent
  | TextEndStreamEvent
  | ReasoningStartStreamEvent
  | ReasoningDeltaStreamEvent
  | ReasoningEndStreamEvent
  | ToolCallStreamEvent
  | ToolResultStreamEvent
  | StartStepStreamEvent
  | FinishStepStreamEvent
  | FinishStreamEvent
  | ErrorStreamEvent
  | UsageStreamEvent;

/** Events Station itself injects into a running stream. */
export type StationInjectedStreamEvent =
  | ToolApprovalRequestStreamEvent
  | McpElicitationRequestStreamEvent;

/** Every event a Station consumer reads by type. */
export type StationStreamEvent = EngineStreamEvent | StationInjectedStreamEvent;

/**
 * Engine events no Station consumer reads by type. They still reach SSE
 * clients unchanged; dropping any of them from the wire is a behavior change
 * for a later slice, after checking `src-ui` and the SDK for readers.
 * `tool-call-delta` is Strands' (an AI SDK 4 name); `input-guardrail-blocked`
 * is VoltAgent's.
 */
export const PASSTHROUGH_STREAM_CHUNK_TYPES = [
  'start',
  'tool-input-start',
  'tool-input-delta',
  'tool-input-end',
  'tool-error',
  'tool-output-denied',
  'source',
  'file',
  'abort',
  'raw',
  'input-guardrail-blocked',
  'tool-call-delta',
] as const;

export type PassthroughStreamChunkType =
  (typeof PASSTHROUGH_STREAM_CHUNK_TYPES)[number];

/** An event forwarded to SSE without any consumer reading its fields. */
export interface PassthroughStreamChunk {
  type: PassthroughStreamChunkType;
  [key: string]: unknown;
}

/** One chunk of an `IAgent`'s `fullStream`. */
export type IStreamChunk = StationStreamEvent | PassthroughStreamChunk;

/**
 * The `type` of every part in an engine's native stream union `P` that does
 * not enter `IStreamChunk` unchanged: a part Station types by name whose
 * shape no longer fits that variant, or a part name that is neither typed
 * nor listed in {@link PASSTHROUGH_STREAM_CHUNK_TYPES}. `never` when the
 * engine's parts all fit. An adapter that forwards its native parts without
 * mapping them (VoltAgent) requires this to be `never` at the cast.
 *
 * `tool-approval-request` is exempt: the AI SDK's part of that name has a
 * different shape from Station's injected event, and neither engine forwards
 * it because Station tools never set `needsApproval`.
 */
export type UnmappedStreamParts<P> = P extends { type: infer T extends string }
  ? T extends StationStreamEvent['type']
    ? T extends ToolApprovalRequestStreamEvent['type']
      ? never
      : P extends Extract<StationStreamEvent, { type: T }>
        ? never
        : T
    : T extends PassthroughStreamChunkType
      ? never
      : T
  : never;

/**
 * archive#3113: the single fixed message either engine adapter substitutes
 * for an ORDINARY (non-policy) tool failure's real error text before it
 * leaves the framework boundary — see voltagent-adapter.ts's
 * `normalizeVoltAgentToolErrors` and strands-stream-events.ts's
 * `mapStrandsStreamEvent`. A tool's own thrown/returned error text may embed
 * remote-server or caller-controlled content (the tool could be backed by an
 * MCP server, a shell command, arbitrary user input echoed back, etc.), and
 * Station has no way to know it is safe — so it never crosses this
 * boundary. A denial is exempt from this substitution when — and only when —
 * its reason carries `ToolCallDenial.stationComposedReason`: the marker meaning
 * `denial-message.ts` composed the text (Station prose, a sanitized tool name,
 * and any foreign fragment flattened, capped, quoted and attributed —
 * archive#3210). It is NOT `policyDenied` that grants the exemption; that
 * marker derives provenance, not authorship, and the two came apart.
 * One shared literal, not two independently-worded ones, so the failure
 * reads identically regardless of which engine ran the agent.
 */
export const GENERIC_TOOL_FAILURE_MESSAGE = 'Tool call failed.';

/**
 * archive#3179: the `finish` chunk's `finishReason` when a turn ended
 * because a tool call was denied rather than because the model stopped.
 *
 * `@voltagent/core` aborts its own operation controller the moment a
 * `ToolDeniedError` is seen, so the engine never emits a `finish` chunk of
 * its own on that path — the stream simply stops. Without a substitute the
 * route's `CompletionHandler` keeps its `'completed'` default and the turn
 * is reported to monitoring, the dedup store, and the client as a SUCCESS
 * that produced nothing (verified end to end, not inferred). This literal
 * is emitted ONLY from a real observed denial, and only when the engine
 * emitted no `finish` of its own.
 */
export const TOOL_DENIED_FINISH_REASON = 'tool-denied';

// ── Tool ───────────────────────────────────────────────

export interface ITool {
  name: string;
  replay?: 'safe' | 'unsafe';
  id?: string;
  description?: string;
  parameters?: any;
  _meta?: Record<string, unknown>;
  ui?: { resourceUri: string };
  resource?: { uri: string };
  execute(input: any, options?: any): Promise<any>;
}

// ── Memory ─────────────────────────────────────────────

interface IConversation {
  id: string;
  resourceId: string;
  userId: string;
  title?: string;
  metadata?: Record<string, any>;
}

/**
 * The conversation memory an `IAgent` exposes (`getMemory()`): a smaller view
 * of Station's storage contract (`ConversationMemoryStorage`), with the same
 * message shape. `durableStationMemory` adapts storage to it.
 */
export interface IMemory {
  getConversation(id: string): Promise<IConversation | null>;
  createConversation(opts: {
    id: string;
    resourceId: string;
    userId: string;
    title?: string;
    metadata?: Record<string, unknown>;
  }): Promise<IConversation>;
  getConversations(resourceId: string): Promise<IConversation[]>;
  getMessages(userId: string, conversationId: string): Promise<UIMessage[]>;
  addMessage(
    message: UIMessage,
    userId: string,
    conversationId: string,
    context?: MemoryOperationContext,
  ): Promise<void>;
  updateConversation(
    id: string,
    updates: Parameters<ConversationMemoryStorage['updateConversation']>[1],
  ): Promise<void>;
  clearMessages(userId: string, conversationId?: string): Promise<void>;
  removeLastMessage?(userId: string, conversationId: string): Promise<void>;
}

// ── Agent ──────────────────────────────────────────────

export interface TokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface IGenerateResult {
  text?: string;
  object?: any;
  usage?: TokenUsage;
  toolCalls?: any[];
  toolResults?: any[];
  reasoning?: string;
  steps?: any[];
}

export interface IStreamResult {
  fullStream: AsyncIterable<IStreamChunk>;
  text?: Promise<string>;
  usage?: Promise<TokenUsage>;
  finishReason?: Promise<string>;
}

/** One authored chat message as `streamText` may receive it. */
export interface ModelInputMessage {
  id?: string;
  role: string;
  parts?: Array<{ type: string; text?: string }>;
}

/**
 * #3112: composes the model-facing form of one turn's authored input — the
 * ambient, skill, project and retrieval context the model reads ahead of the
 * typed text.
 */
export type ModelInputComposer = (
  input: string | ModelInputMessage[],
) => string | ModelInputMessage[];

export interface IAgent {
  readonly id: string;
  readonly name: string;
  readonly model?: any;
  readonly instructions?: string | (() => string);
  withAdditionalTools?(tools: ITool[]): IAgent;
  generateText(prompt: string, options?: any): Promise<IGenerateResult>;
  generateVisualAnswer?(
    prompt: string,
    frames: string[],
    options: { conversationId: string; userId: string; signal: AbortSignal },
  ): Promise<IGenerateResult>;
  /**
   * `input` is the authored turn: what the framework persists as the user
   * message and titles a conversation from. `options.composeModelInput`
   * ({@link ModelInputComposer}), when present, is applied only where the
   * model reads that turn — never to what is stored.
   */
  streamText(input: string, options?: any): Promise<IStreamResult>;
  generateObject?(prompt: string, options?: any): Promise<IGenerateResult>;
  getMemory(): IMemory | null;
}

// ── Lifecycle Hooks ────────────────────────────────────
//
// The runtime provides these implementations. The adapter wires them
// into the framework's native hook system. This means approval logic,
// usage tracking, and persistence sync are written ONCE and work
// across all frameworks.

export interface ToolCallContext {
  toolName: string;
  replay?: 'safe' | 'unsafe';
  toolCallId: string;
  toolArgs: any;
  toolDescription?: string;
  /** Untrusted model-stated intent; display-only, never approval evidence. */
  purpose?: string;
  /** Station-owned built-in identity, supplied by the tool loader. */
  builtin?: Readonly<{ integrationId: string }>;
  /** Server-only loader authority; never inferred from a model-visible name. */
  mcp?: Readonly<{
    provenance: MCPToolLoaderProvenance;
    trustedArguments: unknown;
  }>;
}

export interface ToolCallResult {
  output?: any;
  error?: Error;
  /** Unprojected MCP result content, kept separate from model output. */
  mcp?: Readonly<{ trustedContent: unknown }>;
}

/**
 * Identity of an invocation that has no human approval channel. A principal
 * must faithfully denote what actually executes and never be constructed for
 * a non-existent or non-executing target. Selection among targets the caller
 * is authorized to run is legitimate; fabricating identity is not.
 * Request-supplied values may be used only after the server resolves them to a
 * real executing target. This is descriptive identity for future standing-
 * grant resolution only; it MUST NOT by itself change an approval decision.
 * `delegated-child` is the target shape for the next slice: production code
 * does not construct it yet. `automation-rule` names the server-issued id of
 * an Automation rule (a recreated rule is a new principal); its dispatch path
 * is a later slice, so production code does not construct it yet either.
 */
export type UnattendedPrincipal =
  | { kind: 'voice'; agentSlug: string; sessionId: string }
  | { kind: 'scheduled-job'; jobId: string }
  | { kind: 'delegated-child'; originAgentSlug: string }
  | { kind: 'automation-rule'; ruleId: string };

/**
 * What an unattended standing-grant lookup found. Only literal `true`
 * authorizes. `'store-unavailable'` is a denial too, reported separately so
 * the user is not told to record a grant in a store that cannot be read.
 */
export type UnattendedGrantResolution = boolean | 'store-unavailable';

export interface InvocationContext {
  /** Cancellation of this operation, independent of the foreground connection. */
  abortSignal?: AbortSignal;
  /** Wrapped tools commit a one-use approval only when execution begins. */
  onToolDispatch?: (commit: () => void) => void;
  agentSlug: string;
  conversationId?: string;
  /** Exact Session/turn/principal exist only on an authorized orchestration relay. */
  sessionId?: string;
  turnId?: string;
  principalId?: string;
  userId?: string;
  traceId?: string;
  delegation?: AgentDelegationContext;
  /**
   * Identifies who invokes on an unattended surface for later standing-grant
   * resolution. It is descriptive identity only and MUST NOT by itself change
   * any approval decision in this slice.
   */
  unattendedPrincipal?: UnattendedPrincipal;
}

/**
 * A denied tool call with the human-readable reason for the denial. The
 * adapters surface `reason` in the error the model/user sees, so it should
 * say what happened and what to do about it — never a generic label
 * (archive#1834: every denial used to read as a delegated-child block).
 */
export interface ToolCallDenial {
  allowed: false;
  reason: string;
  /**
   * Set ONLY by Station's own staged pre-tool policy evaluator
   * (`pre-tool-policy.ts`'s `deny()`) — never inferred elsewhere, and never
   * set by a denial that originated from a human declining an interactive
   * approval request (that path returns this same shape without the marker).
   * archive#3091: this is the one authoritative signal that distinguishes
   * "Station's policy blocked this" from "the user declined this" once the
   * denial crosses into the UI's approval vocabulary — an absent value means
   * "we don't know why", never "policy denied it".
   *
   * archive#3210: this is PROVENANCE ("the policy evaluator produced this"),
   * not a statement about who wrote `reason`. It deliberately no longer gates
   * whether `reason` reaches the user verbatim — see
   * `stationComposedReason` below.
   */
  policyDenied?: true;
  /**
   * archive#3210: on a `ToolCallDenial` this is set by `denial-message.ts`'s
   * `stationDenial()` and by nothing else — that function is the one composer
   * of a user-visible denial reason. It derives exactly
   * one thing: this `reason` string was composed by Station — its sentence is
   * Station prose, its tool name has been reduced to a safe identifier charset
   * and capped, and any foreign fragment inside it (an LLM guardian's verdict,
   * an external config-protection hook's `stderr`) has been flattened to one
   * line, capped, wrapped in quotes it cannot contain, and attributed to the
   * source that spoke it.
   *
   * This — not `policyDenied` — is what licenses an engine adapter to carry
   * the reason to the user (and to the model, which reads it as the failed
   * call's error) instead of `GENERIC_TOOL_FAILURE_MESSAGE`. The two markers
   * are independent on purpose: a human decline is composed but not policy
   * denied, and a denial synthesized outside the composer is redacted even if
   * some future caller marks it policy denied.
   *
   * The bound this does NOT give you, because the mechanism does not support
   * it: downstream the marker travels as an own property on a thrown error
   * (`@voltagent/core` copies every own-enumerable property of a thrown error
   * into the tool's resolved output, and that copy is exactly how the marker
   * arrives). An IN-PROCESS tool can therefore set it on an error of its own
   * and have its own text rendered verbatim. A remote MCP server cannot — its
   * error crosses the protocol as `{ code, data }` and is reconstructed on
   * this side. See `denial-message.ts`'s `stationDenial()` for the full
   * statement of the limit.
   */
  stationComposedReason?: true;
}

export interface IAgentHooks {
  /** One completed model generation, separate from invocation billing totals. */
  afterModelGeneration?(
    observation: ModelGenerationObservation,
  ): void | Promise<void>;
  /**
   * Called before a tool executes. Return `true` to allow; ANY other value
   * denies execution (adapters must compare against `true`, never rely on
   * truthiness — a `ToolCallDenial` object is truthy). A `ToolCallDenial`
   * carries the denial reason for the surfaced error.
   * Used for: tool approval/elicitation flow.
   */
  beforeToolCall?(
    tool: ToolCallContext,
    invocation: InvocationContext,
  ): Promise<boolean | ToolCallDenial>;

  /**
   * Called after a tool executes.
   * Used for: tool call counting, monitoring events.
   */
  afterToolCall?(
    tool: ToolCallContext,
    result: ToolCallResult,
    invocation: InvocationContext,
  ): void;

  /**
   * Called exactly once when an invocation ends, however it ends: success,
   * error or abort. Adapters call it from a `finally` path, unlike
   * `afterInvocation`, which a failed invocation may skip. Used for:
   * releasing per-turn state (#3483).
   */
  endInvocation?(invocation: InvocationContext): void;

  /**
   * Called after the full agent invocation completes.
   * Used for: usage tracking, cost calculation, message enrichment,
   * conversation stats update.
   *
   * Does NOT handle message persistence — that's the adapter's job,
   * since each framework has its own message format.
   */
  afterInvocation?(context: {
    invocation: InvocationContext;
    usage?: TokenUsage;
    toolCallCount: number;
    error?: Error;
  }): Promise<void>;
}

export interface ModelGenerationObservation {
  /** Captured from the actual direct model instance; absent for unresolved Dispatch/fallback routes. */
  connectionId?: string;
  connectionConfigurationDigest?: string;
  invocation: InvocationContext;
  modelId: string;
  modelIdentitySource: 'provider-response' | 'runtime-model';
  source: 'voltagent-step' | 'strands-metadata';
  inputTokenAccounting: 'total' | 'provider-specific';
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens?: number;
  cacheWriteInputTokens?: number;
  promptTokenBreakdown?: import('@kontourai/station-contracts/conversation-context-boundary').ConversationPromptTokenBreakdown;
}

// ── Framework Adapter ──────────────────────────────────

/**
 * Live connection evidence for Dispatch candidate grading (archive#1426).
 *
 * Backed by `ConnectionService`, so callers get every requested connection's
 * actual current `ConnectionEvidenceLevel` instead of a self-asserted
 * constant. Batched by design (fix round, SF-5): resolving connection
 * readiness triggers a full connection-discovery pass, including health
 * probes, so a Dispatch candidate set — small and bounded — is resolved in
 * ONE call per resolution, never once per candidate. archive#1431:
 * `createConfiguredDispatchModel` resolves candidate evidence lazily behind
 * a short TTL rather than once at construction, so this source is now
 * invoked once per TTL window over the life of a built Dispatch model
 * (still never once per candidate, and never once per Dispatch request
 * within a window).
 *
 * A connection id absent from the returned map means "no evidence
 * available" — callers must treat that as `unavailable`, never assume a
 * default level. The map may also come back empty on a lookup failure (see
 * `dispatch-model-policy.ts`'s `fetchReadinessEvidenceMap`, which wraps this
 * call in try/catch and degrades to an empty map rather than throwing).
 */
export interface DispatchEvidenceSource {
  modelConnectionFailover?: import('./conversation/provider-failover.js').ModelConnectionFailover;
  getConnectionReadinessEvidence(
    connectionIds: readonly string[],
  ): Promise<ReadonlyMap<string, ConnectionReadinessEvidence>>;
  /**
   * Live per-candidate tool-surface evidence (archive#1430), backing
   * `deriveDispatchCapabilities`'s `structured-tools` derivation.
   *
   * Optional so every existing `DispatchEvidenceSource` (test doubles, and
   * any call path that predates this field) still satisfies the interface;
   * `dispatch-model-policy.ts` treats its absence identically to "no signal
   * for any candidate" — capabilities grade exactly as they did before this
   * method existed, never a crash and never an inferred `true`.
   *
   * Returns one entry PER requested binding, in the SAME order (not a map —
   * a `connectionId` alone is not a unique key here, since one connection
   * can expose many models). Each entry is the matching
   * `LaunchableModelRecord.toolSurface` from the deterministic,
   * compute-on-demand model inventory (`ConnectionService.listLaunchableModelInventory()`
   * via `ConnectionService.getModelToolSurface`, never the route-populated
   * `getCachedLaunchableModelInventory()` snapshot — archive#1430's second
   * finding is that the cached snapshot depends on whether the Connections
   * page happened to be visited) — `null` when the model is unknown to the
   * inventory or its tool support is genuinely unreported, `[]` when the
   * inventory affirmatively knows it does NOT support tools, and an array
   * containing `'tool-calls'` when it does.
   *
   * Batched like `getConnectionReadinessEvidence` (SF-5 discipline): ONE
   * inventory computation for every requested candidate, not one per
   * candidate.
   */
  getModelToolSurface?(
    bindings: readonly { connectionId: string; modelId: string }[],
  ): Promise<ReadonlyArray<readonly string[] | null>>;
}

/**
 * Everything the fleet half of Dispatch routing needs, in one object
 * (archive#1398).
 *
 * Bundled rather than threaded as three optional fields because they are
 * useless apart: routing to a peer without recording the decision is the
 * "no artifact" posture this feature exists to differentiate against, and
 * recording a decision without the deciding Station's own environment id
 * produces a receipt that cannot say whose log it is. Absent means fleet
 * routing is simply not wired on this call path, and an agent that asked for
 * it is warned loudly rather than silently served local-only routing.
 */
export interface DispatchFleetRouting {
  /** The DECIDING Station's environment id — stamped on every envelope. */
  environmentId: string;
  /**
   * Consults every paired peer and returns routable candidates plus a named
   * exclusion for everything that did not make it
   * (`services/inference/fleet-candidate-service.ts`). Never throws.
   */
  resolveCandidates(): Promise<FleetCandidateResolution>;
  /**
   * Appends one sealed record to the hash-chained local receipt log and
   * returns it.
   *
   * Returns the SEALED envelope rather than `void` (archive#1398 security
   * review, L-5) because `receiptId` is only knowable after sealing, and it
   * is the value anything wanting to reference this decision needs — the
   * `TurnProvenanceRoutingReceiptRef` shape in `turn-provenance.ts` is
   * literally `{ kind, receiptId }`. Discarding it here would force any
   * later consumer to re-read the log and guess which record was theirs.
   * Nothing consumes it yet: the envelope→turn join stays deferred because
   * Dispatch carries no turn identity, and a positional join is the wrong
   * answer (see that file's corrected docblock).
   */
  appendReceipt(
    envelope: UnsealedFleetRoutingEnvelope,
  ): Promise<FleetRoutingReceiptEnvelope>;
  /**
   * Optional durable-operation adapter. It observes an already-authorized
   * Station turn and the sealed fleet receipt; it never decides routing or
   * changes the Dispatch result.
   */
  observer?: import('./conversation/authorized-turn-correlation.js').FleetDispatchCorrelationObserver;
}

export interface AgentCreationConfig {
  appConfig: AppConfig;
  projectHomeDir: string;
  usageAggregator?: import('../analytics/usage-aggregator.js').UsageAggregator;
  modelCatalog?: BedrockModelCatalog;
  approvalRegistry?: ApprovalRegistry;
  listProviderConnections?: () => ProviderConnectionConfig[];
  /** Live connection evidence for Dispatch candidate grading. */
  dispatchEvidenceSource?: DispatchEvidenceSource;
  /** Fleet candidates + the routing-receipt log (archive#1398). */
  fleetRouting?: DispatchFleetRouting;
  /** Used for Dispatch grading diagnostics (loud-path/exclusion logging). */
  logger?: Logger;
  /** Runtime-provided hooks — adapter wires these into native lifecycle */
  hooks?: IAgentHooks;
}

/** The runtime state and services an engine needs to build a registered Agent. */
export interface AgentCreationOptions {
  processedPrompt: string | (() => string);
  templatePrompt?: StationTemplatePrompt;
  memoryAdapter: FileMemoryAdapter;
  configLoader: ConfigLoader;
  mcpConfigs: Map<string, MCPConnection>;
  mcpCustody: MCPLocalConnectionCustody;
  mcpConnectionStatus: Map<string, ToolServerConnectionStatus>;
  integrationMetadata: Map<
    string,
    { type: string; transport?: string; toolCount?: number }
  >;
  toolNameMapping: Map<
    string,
    {
      original: string;
      normalized: string;
      server: string | null;
      tool: string;
    }
  >;
  toolNameReverseMapping: Map<string, string>;
  mcpToolProvenanceGeneration?: MCPToolProvenanceGeneration;
  approvalRegistry: ApprovalRegistry;
  agentFixedTokens: Map<
    string,
    { systemPromptTokens: number; mcpServerTokens: number }
  >;
  memoryAdapters: Map<string, FileMemoryAdapter>;
  logger: any;
  /** Actually-bound Station listener port used in OAuth redirect registration. */
  serverPort: number;
  skillTool?: ITool;
  guardTools?: (tools: ITool[]) => ITool[];
  runtimeOwnedStation?: boolean;
  /** Runtime-composed only; never exposed through ToolDef/configuration. */
  integrationSecretResolver?: IntegrationSecretResolver;
}

/** What loading an Agent's tools reads from {@link AgentCreationOptions}. */
export type AgentToolLoadOptions = Pick<
  AgentCreationOptions,
  | 'configLoader'
  | 'mcpConfigs'
  | 'mcpCustody'
  | 'mcpConnectionStatus'
  | 'integrationMetadata'
  | 'toolNameMapping'
  | 'toolNameReverseMapping'
  | 'mcpToolProvenanceGeneration'
  | 'integrationSecretResolver'
  | 'logger'
  | 'serverPort'
  | 'runtimeOwnedStation'
>;

export interface AgentBundle {
  agent: IAgent;
  tools: ITool[];
  memoryAdapter: FileMemoryAdapter;
  fixedTokens: { systemPromptTokens: number; mcpServerTokens: number };
}

/**
 * A model an engine runs on. Station's model contract is the AI SDK provider
 * specification, so every engine accepts a `LanguageModelV3`. An engine may
 * instead hand back its own wrapper around one (Strands: `VercelModel`, or
 * its native `BedrockModel`); that wrapper is opaque outside the adapter, and
 * a caller only passes it back to the same framework's `createTempAgent`.
 */
export type EngineModel = LanguageModelV3 | EngineOwnedModel;

/** An engine's own model object. Only the adapter that created it reads it. */
export type EngineOwnedModel = object;

export interface IAgentFramework {
  createAgent(
    slug: string,
    spec: AgentSpec,
    config: AgentCreationConfig,
    opts: AgentCreationOptions,
  ): Promise<AgentBundle>;
  destroyAgent(slug: string): Promise<void>;
  loadTools(
    slug: string,
    spec: AgentSpec,
    opts: AgentToolLoadOptions,
  ): Promise<ITool[]>;
  shutdown(): Promise<void>;

  /** Create the model the given spec runs on */
  createModel(
    spec: AgentSpec,
    config: AgentCreationConfig,
  ): Promise<EngineModel>;

  /** Create a lightweight agent for one-shot invocations (no persistence) */
  createTempAgent(opts: {
    /**
     * #4515: `agent-run` is a run of Station's own agent (the default agent,
     * a chat's model-override agent, `/invoke`, a scheduled job) and is
     * refused while the managed policy does not allow `station-agent`;
     * `utility` is Station's own work on a model connection (a title, a
     * summary, the approval guardian, a review guide). Required so a new
     * caller decides.
     */
    purpose: 'agent-run' | 'utility';
    /** Canonical Agent owning optional prompt history; never inferred from display name. */
    agentId?: string;
    name: string;
    instructions: string | (() => string);
    templatePrompt?: StationTemplatePrompt;
    model: EngineModel;
    tools?: ITool[];
    maxSteps?: number;
    /**
     * The conversation store this agent reads and writes. Optional only for
     * callers that genuinely want a throwaway agent; omitting it gives the
     * framework's own in-process default, which is what left Model-connection
     * agents with no conversation history at all (archive#914).
     */
    memoryAdapter?: ConversationMemoryStorage;
    /**
     * archive#1834: the shared beforeToolCall gate for this agent's tools.
     * Any temp agent given tools MUST also be given hooks — omitting them
     * leaves those tools completely ungated (the default agent, scheduler
     * jobs, /invoke and the CLI all execute through temp agents). Callers
     * that pass `tools: []` may omit this.
     */
    hooks?: IAgentHooks;
    durable?: { home: string; slug: string; definition: string };
  }): Promise<IAgent>;
}

// ── Runtime Context ────────────────────────────────────
//
// Shared state passed to extracted route modules so they can
// access runtime internals without importing StationRuntime.

import type { FileMemoryAdapter } from '../adapters/file/memory-adapter.js';
import type { ConfigLoader } from '../domain/config-loader.js';
import type {
  ConversationMemoryStorage,
  MemoryOperationContext,
} from '../domain/conversation-memory-storage.js';
import type { IStorageAdapter } from '../domain/storage-adapter.js';
import type { BedrockModelCatalog } from '../providers/llm/bedrock-models.js';
import type { ACPManager } from '../services/acp/acp-bridge.js';
import type { ApprovalRegistry } from '../services/approvals/approval-registry.js';
import type { ProviderService } from '../services/connections/provider-service.js';
import type { FeedbackService } from '../services/feedback/feedback-service.js';
import type { KnowledgeService } from '../services/knowledge/knowledge-service.js';
import type { EventBus } from '../services/orchestration/event-bus.js';
import type { ACPProviderSecretResolver } from '../services/secrets/secret-binding-administration.js';
import type { createAgentHooks } from './agents/agent-hooks.js';

export type AgentConfigurationMutationOperation<T> = (
  beginMutation: () => void,
  activation?: AgentConfigurationActivation,
) => Promise<T>;

export interface AgentConfigurationActivation {
  /**
   * Acceptance-time activation state. A pending receipt means activation was
   * queued after the durable write; it is not a live status subscription and
   * may have completed by the time a caller inspects the response.
   */
  status: 'applied' | 'pending';
  reason?: string;
  /**
   * Set on a pending receipt. `required`: a plugin activation that did not
   * complete; nothing resumes it, and the plugin stays inactive until a
   * person recovers it. `none`: the runtime reload continues on the
   * reconciliation rail and finishes without anyone's action.
   */
  recovery?: 'required' | 'none';
  /** Set when the pass was stopped at its deadline: that deadline. */
  deadlineMs?: number;
}

export interface AgentConfigurationMutationOptions<T> {
  /** Private installer session. The runtime owns composition, final ready CAS,
   * and invalidation on failure/deadline; request data cannot construct it. */
  pluginActivation?: PluginActivationSession;
  /**
   * The mutation changed installed plugin bytes, so the live Skill registry
   * must be rediscovered before the rebuilt Agent generation is published.
   * The runtime retains this obligation across failed or timed-out activation
   * and its reconciliation rail retries it.
   */
  rediscoverSkills?: boolean;
  /**
   * A persisted agent can be activated without rebuilding the unrelated
   * provider and connection graph. Connection/provider writes omit this and
   * continue through the full runtime reload path.
   */
  resolveAgentSlug?: (result: T) => string;
  /** A deferred delete is complete when the reloaded catalog omits the slug. */
  expectedAgentPresence?: 'present' | 'absent';
  /**
   * Return after the durable write and reconcile the live runtime separately.
   * Agent CRUD uses this so a slow model/runtime rebuild cannot hold the save
   * response open; connection, provider, and plugin mutations keep their
   * existing synchronous activation semantics.
   */
  activationMode?: 'wait' | 'defer';
}

export type AgentConfigurationMutationRunner = <T>(
  operation: AgentConfigurationMutationOperation<T>,
  options?: AgentConfigurationMutationOptions<T>,
) => Promise<T>;

export interface RuntimeContext {
  loadProjectTools?: (
    slug: string,
    projectSlug: string,
  ) => Promise<ITool[] | undefined>;
  // Maps
  activeAgents: Map<string, any>;
  agentSpecs: Map<string, AgentSpec>;
  agentTools: Map<string, ITool[]>;
  memoryAdapters: Map<string, FileMemoryAdapter>;
  mcpConnectionStatus: Map<string, ToolServerConnectionStatus>;
  integrationMetadata: Map<
    string,
    { type: string; transport?: string; toolCount?: number }
  >;
  toolNameMapping: Map<
    string,
    {
      original: string;
      normalized: string;
      server: string | null;
      tool: string;
    }
  >;
  toolNameReverseMapping: Map<string, string>;
  globalToolRegistry: Map<string, ITool>;
  agentFixedTokens: Map<
    string,
    { systemPromptTokens: number; mcpServerTokens: number }
  >;
  agentStatus: Map<string, 'idle' | 'running'>;
  agentHooksMap: Map<string, ReturnType<typeof createAgentHooks>>;

  // Services
  approvalRegistry: ApprovalRegistry;
  configLoader: ConfigLoader;
  /**
   * The projected Agent read (`agentCatalogReadSeam`), when this runtime owns
   * an `AgentService`.
   *
   * The reserved Station identity's record is deliberately stored WITHOUT an
   * engine binding and gets one from the service projection
   * (`docs/design/agent-engine-unification.md` §7.1.1). A reader that calls
   * `configLoader.loadAgent` directly therefore sees a binding-free record for
   * an identity that IS bound to an external engine — which is how
   * `GET /agents/station/tools` answered 409 "exists but is not active" for an
   * agent the runtime was actively running on OpenCode.
   *
   * Optional only so transport-only fixtures need not supply it; every
   * production construction wires it. An absent seam falls back to the raw
   * record, which fails closed (409) rather than overclaiming.
   */
  loadProjectedAgent?: (slug: string) => Promise<AgentSpec>;
  appConfig: AppConfig;
  modelCatalog?: BedrockModelCatalog;
  framework: IAgentFramework;
  acpBridge: ACPManager;
  acpProviderSecretResolver?: ACPProviderSecretResolver;
  providerService: ProviderService;
  knowledgeService: KnowledgeService;
  memoryPitfall?: (
    request: Request,
    sessionId: string,
    action: import('../knowledge-store/memory-pitfall.js').MemoryToolAction,
  ) => Promise<boolean>;
  /**
   * Whether somebody besides this session's owner may read its answers: then
   * Station adds none of the owner's private notes or profile to its turns.
   */
  readByOthers?: (sessionId: string) => boolean;
  /**
   * The briefing from the signed-in person's private memory, for a new
   * session's first turn. Set only when the Private memory preview is on. It
   * re-derives the person and their access from the request, so a caller with
   * no identity or no access gets `null`, never someone else's memory.
   */
  memoryBrief?: (
    request: Request,
    session?: import('../knowledge-store/memory-brief-provider.js').MemoryBriefSession,
  ) => Promise<
    import('../knowledge-store/memory-brief-provider.js').MemoryBrief | null
  >;
  feedbackService: FeedbackService;
  usageAggregator?: import('../analytics/usage-aggregator.js').UsageAggregator;
  storageAdapter: IStorageAdapter;
  eventBus: EventBus;
  orchestrationEventStore: EventStore;
  logger: any;
  /** Live connection evidence for Dispatch candidate grading (archive#1426). */
  dispatchEvidenceSource?: DispatchEvidenceSource;
  /** Fleet candidates + the routing-receipt log (archive#1398). */
  fleetRouting?: DispatchFleetRouting;

  // Monitoring / metrics (used by chat and monitoring routes)
  monitoringEvents: import('node:events').EventEmitter;
  monitoringEmitter?: import('../monitoring/emitter.js').MonitoringEmitter;
  agentStats: Map<
    string,
    { conversationCount: number; messageCount: number; lastUpdated: number }
  >;
  metricsLog: Array<{
    timestamp: number;
    agentSlug: string;
    event: string;
    conversationId?: string;
    messageCount?: number;
    cost?: number;
  }>;

  // Methods
  createBedrockModel(spec: AgentSpec): Promise<any>;
  replaceTemplateVariables(text: string): string;
  getNormalizedToolName(originalName: string): string;
  getOriginalToolName(normalizedName: string): string;
  getAgentConfigurationRevision(): number | null;
  /** Only an active Agent writer. A failed or closed runtime remains unavailable. */
  agentConfigurationReload?(): Promise<void> | undefined;
  /** The built-in Assistant's effective binding lives outside the saved Agent spec. */
  assistantEngineState?(): {
    undecided: boolean;
    choice: string | null | undefined;
    bound?: string;
    adoption?: { readonly connectionId: string };
    settings: Pick<
      AppConfig,
      | 'systemPrompt'
      | 'templateVariables'
      | 'defaultModel'
      | 'defaultLLMProvider'
      | 'defaultApprovalMode'
      | 'approvalGuardian'
      | 'runtime'
    >;
  };
  settleBuiltinEngine?(): Promise<void>;
  /** Wait briefly for tool servers of this Agent that are still connecting. */
  waitForAgentTools?(slug: string): Promise<void>;
  /**
   * Whether a turn that chose `agent` may still run on it: it is the running
   * Agent, or that Agent has only gained tools since.
   */
  isRuntimeAgentCurrent?(slug: string, agent: unknown): boolean;
  /**
   * Whether THIS agent's activation is running right now. Lets a read route
   * distinguish "still being activated" from "exists but is not active" —
   * two very different things that read identically from `activeAgents`
   * alone.
   *
   * Per slug, and derived from the in-flight work itself, because the first
   * version was neither: a global "reconciliation is scheduled" flag told an
   * unrelated inactive agent it was activating, and flipped false the instant
   * reconciliation began, so the one agent genuinely mid-activation was told
   * it simply was not active. Optional so route unit tests and transport-only
   * fixtures need not supply it; absent means "no claim".
   */
  isAgentConfigurationActivationPending?: (slug: string) => boolean;
  /**
   * Why this agent's activation was abandoned, if it was. Set only after
   * repeated passes failed to activate it — the point at which "still
   * activating" stops being true and a caller is owed the actual reason
   * instead of an indefinite retry. Absent means no claim.
   */
  getAgentActivationFailure?: (
    slug: string,
  ) => { reason: string; at: string } | undefined;
  commitAgentConfigurationRead<T>(
    expectedRevision: number,
    operation: () => Promise<T>,
  ): Promise<T>;
  reloadAgents(): Promise<void>;
  applyAgentConfigurationMutation: AgentConfigurationMutationRunner;
  initialize(): Promise<void>;
  persistEvent(event: any): Promise<void>;
}
