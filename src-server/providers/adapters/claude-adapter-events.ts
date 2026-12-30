import crypto from 'node:crypto';
import type {
  PermissionMode,
  PermissionResult,
  PermissionUpdate,
  SDKMessage,
  TerminalReason,
} from '@anthropic-ai/claude-agent-sdk';
import type { ChatAttachmentInput } from '@kontourai/station-contracts/chat-attachment';
import { isReportableChildWorkModelId } from '@kontourai/station-contracts/child-work';
import {
  CLAUDE_ARTIFACT_TOOL_NAME,
  parseClaudeArtifactPublish,
} from '@kontourai/station-contracts/claude-artifact';
import { CLAUDE_PROXY_VERSION_FAILURE } from '@kontourai/station-contracts/connection';
import { sanitizeUntrustedDisplayText } from '@kontourai/station-contracts/orchestration';
import {
  ENGINE_SESSION_BINDING_DEAD_CODE,
  ENGINE_SIGN_IN_REQUIRED_CODE,
  ENGINE_TURN_FAILED_CODE,
  NATIVE_RESUME_IDENTITY_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import type {
  ProviderRuntimeEvent as CanonicalRuntimeEvent,
  ProviderRuntimeErrorEvent,
  ToolOutputReceipt,
} from '@kontourai/station-contracts/runtime-events';
import { CLAUDE_FILE_EDIT_TOOLS } from '@kontourai/station-shared/tool-request-preview';
import { STATION_BROWSER_MCP_SERVER_ID } from '../../tools/station-browser-policy.js';
import type { ProviderSession } from '../adapter-shape.js';
import { reportedModelMetadata } from '../llm/effective-model-metadata.js';
import {
  ModelImageCollector,
  redactInlineData,
  summarizeImageOmissions,
} from '../model-image-attachments.js';
import { providerFailure } from '../provider-failure.js';
import {
  classifyEngineStartupFailure,
  engineStartupFailureEvent,
} from '../provider-startup-failure.js';
import {
  type ClaudeChildWorkContext,
  type ClaudeChildWorkState,
  observeClaudeAgentReturn,
  observeClaudeSubagentReply,
  observeClaudeTaskNotification,
  observeClaudeTaskProgress,
  observeClaudeTaskStarted,
  observeClaudeTaskUpdated,
} from './claude-adapter-child-work.js';
import { mapPermissionModeToApprovalMode } from './claude-approval-mode.js';
import {
  classifyClaudeResultOutcome,
  claudeResultFailureText,
} from './claude-result-outcome.js';
import { claudeSourceResumeCursor } from './claude-resume-cursor.js';
import {
  type ClaudeSdkTurnContext,
  type ClaudeSdkTurnLedger,
  claudeReplyWasStopped,
  claudeTurnTerminalMetadata,
  clearClaudeSdkTurns,
  ensureClaudeTurnStartPublished,
  observeClaudeBackgroundChildSettling,
  observeClaudeCommandLifecycle,
  observeClaudeEmptyResult,
  observeClaudeInit,
  observeClaudeReplyFrame,
  observeClaudeToolRoundBoundary,
  readClaudeCommandLifecycle,
  resolveClaudeResultTarget,
  settleClaudeResultTarget,
} from './claude-sdk-turns.js';
import {
  type ClaudeUsageLimitState,
  observeClaudeRateLimit,
  takeClaudeSignInRefusal,
  takeClaudeUsageLimitDetails,
} from './claude-usage-limit.js';
import {
  NATIVE_TURN_IDENTITY_METADATA_KEY,
  nativeSessionIdentityKey,
} from './native-resume-binding.js';
import {
  type ParagraphBoundaryState,
  withParagraphBreak,
} from './paragraph-boundary.js';
import { UNRESOLVED_TOOL_OUTPUT } from './unresolved-tool-output.js';

/**
 * Claude Code names no kind for a call, but these built-in tools only ever
 * write files. Its other tools stay without one: a command may write too.
 */
const claudeToolKind = (toolName: string) =>
  CLAUDE_FILE_EDIT_TOOLS.has(toolName) ? { toolKind: 'edit' as const } : {};

/** A token figure is only usable when it is a finite, non-negative count. */
function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

/**
 * Claude's primary token accounting, retaining only usable figures. A result
 * may carry a partial or malformed usage block after startup/crash failures;
 * omitted figures stay omitted while the total is derived from whichever
 * valid components the engine did report.
 */
function claudeTokenUsageFields(usage: unknown): {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
} {
  if (!usage || typeof usage !== 'object') return {};
  const raw = usage as Record<string, unknown>;
  const promptTokens = tokenCount(raw.input_tokens);
  const completionTokens = tokenCount(raw.output_tokens);
  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(promptTokens !== undefined || completionTokens !== undefined
      ? { totalTokens: (promptTokens ?? 0) + (completionTokens ?? 0) }
      : {}),
  };
}

/**
 * Claude's cache accounting, mapped to the canonical field names. Every
 * field is emitted only when the engine reported it: an absent cache figure
 * means "not reported", and turning that into `0` would claim a measurement
 * (archive#3201).
 */
function claudeCacheUsageFields(usage: unknown): {
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
} {
  if (!usage || typeof usage !== 'object') return {};
  const raw = usage as Record<string, unknown>;
  const cacheReadTokens = tokenCount(raw.cache_read_input_tokens);
  const cacheWriteTokens = tokenCount(raw.cache_creation_input_tokens);
  return {
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
  };
}

/**
 * Tokens occupying the context window on this request: the uncached prompt
 * plus cache reads plus cache creations, which is how Anthropic's usage
 * block decomposes one request's input. Returns nothing when the engine
 * reported no input figure at all — an unreported occupancy stays
 * unreported rather than becoming a zero-token context.
 */
function claudeContextOccupancyField(usage: unknown): {
  contextTokens?: number;
} {
  if (!usage || typeof usage !== 'object') return {};
  const raw = usage as Record<string, unknown>;
  const parts = [
    tokenCount(raw.input_tokens),
    tokenCount(raw.cache_read_input_tokens),
    tokenCount(raw.cache_creation_input_tokens),
  ];
  if (parts.every((part) => part === undefined)) return {};
  return {
    contextTokens: parts.reduce((sum: number, part) => sum + (part ?? 0), 0),
  };
}

/**
 * Claude's `stop_reason` for a turn the engine handed back to its SDK host
 * with a tool call it declined to run itself — the outcome of a `PreToolUse`
 * hook answering `permissionDecision: 'defer'`. The call itself arrives on
 * `result.deferred_tool_use`, and the engine will never emit a `tool_result`
 * for it: whatever executes it is the host's problem.
 */
const CLAUDE_DEFERRED_TOOL_STOP_REASON = 'tool_deferred';

/**
 * The `terminal_reason` values that name a deferral BY NAME rather than
 * leaving it to the `stop_reason` string. Typed against the SDK's own
 * `TerminalReason` union, so dropping or renaming either member breaks the
 * build here instead of quietly falling through to `'stop'` —
 * `'tool_deferred_unavailable'` in particular is a deferral Station would
 * otherwise only recognise if it happened to also set `stop_reason`.
 */
const CLAUDE_DEFERRED_TERMINAL_REASONS: readonly TerminalReason[] = [
  'tool_deferred',
  'tool_deferred_unavailable',
];

function claudeResultDeferredTurn(message: SDKMessage & { type: 'result' }) {
  const terminalReason =
    'terminal_reason' in message ? message.terminal_reason : undefined;
  return (
    (terminalReason !== undefined &&
      CLAUDE_DEFERRED_TERMINAL_REASONS.includes(terminalReason)) ||
    ('stop_reason' in message &&
      message.stop_reason === CLAUDE_DEFERRED_TOOL_STOP_REASON)
  );
}

/**
 * What a reader is told about a deferred tool call. Station has no executor
 * for one — it does not ask the engine to defer (`preToolPolicyHookOutput`,
 * claude-adapter.ts) — so the honest record is that the call did not run and
 * why, not the absence a client renders as "No result recorded".
 */
const CLAUDE_DEFERRED_TOOL_ERROR =
  'The engine handed this tool call back to Station to execute, which Station cannot do. The tool did not run.';

/**
 * The deferred call off a `result` message, when the engine reported one.
 *
 * `deferred_tool_use` is the SDK's own structured field (`SDKDeferredToolUse`)
 * and is the ONLY signal used here — deliberately not "every id still in
 * `activeToolCalls` when a result arrives", which would settle a backgrounded
 * `Task` (whose `tool_result` legitimately arrives after the turn ends, and
 * whose lifecycle `activeTasks`/`settleClaudeTask` owns) as a failure it is
 * not.
 */
function claudeDeferredToolUse(
  message: SDKMessage & { type: 'result' },
): { id: string; name?: string } | undefined {
  // Narrowed off the SDK type, not off a `Record<string, unknown>` cast: an
  // upstream rename of `deferred_tool_use` must break this compile rather than
  // silently return `undefined` forever and restore the original defect.
  const deferred =
    'deferred_tool_use' in message ? message.deferred_tool_use : undefined;
  if (!deferred || typeof deferred !== 'object') return undefined;
  const { id, name } = deferred as { id?: unknown; name?: unknown };
  if (typeof id !== 'string' || !id) return undefined;
  return {
    id,
    ...(typeof name === 'string' && name ? { name } : {}),
  };
}

export interface ClaudeMessageState extends ClaudeUsageLimitState {
  session: ProviderSession;
  configuredClaudeEndpoint?: boolean;
  /** Set only for the temporary delivery Agent and its matching authored MCP server. */
  deliveryProbeServerId?: string;
  requireNativeResumeIdentity?: true;
  /** Live SDK permission mode; unset until Station sent one or init reported it. */
  currentPermissionMode?: PermissionMode;
  allGranted?: boolean;
  allowsBypassPermissions?: boolean;
  /** The latest `init` proved the in-process Station browser is the only server of its name (`stationBrowserVerifiedByInit`). */
  stationBrowserVerified?: boolean;
  /**
   * The turn the SDK is running now, which frames and results attribute to.
   * Derived: only the turn ledger (`sdkTurns`) writes it.
   */
  activeTurnId?: string;
  /**
   * #2324: every turn the SDK holds — the running one and the sends queued
   * behind it — each with its own Stop mark. The one owner of Claude turn
   * identity; see `claude-sdk-turns.ts`. A requested Stop is marked on the
   * stopped turn's own entry, because Claude reports that intentional
   * interruption as an `is_error: true` result with `stop_reason: null`, and
   * without it the terminal-result mapper would turn the stop receipt into a
   * `runtime.error` and overwrite the canceled lifecycle with Failed.
   */
  sdkTurns?: ClaudeSdkTurnLedger;
  /**
   * The SDK result mapper consumed the structured error receipt for a
   * requested interruption. Claude can immediately rethrow that same receipt
   * from the Query iterator; the adapter catch consumes this marker so the
   * wrapper cannot re-enter the lifecycle as an unscoped `runtime.error`.
   */
  interruptedResultObserved?: boolean;
  lastSessionState: 'idle' | 'running' | 'requires_action';
  /**
   * archive#1182: the model reported by the most recent top-level
   * `assistant` SDK message's `message.model` (the actual Anthropic API
   * response field, not the `init` message's requested-model echo). Reset
   * to `undefined` whenever the SDK starts running a different turn (the
   * turn ledger, `claude-sdk-turns.ts`) so a turn that produces no assistant
   * message before completing does not inherit a stale value from the
   * previous turn.
   */
  lastReportedModel?: string;
  /**
   * Live subagent/background tasks keyed by `task_id`, built from the SDK's
   * `task_started`/`task_updated` system messages and cleared on settle.
   * Lazily initialized so existing record constructors stay valid.
   */
  activeTasks?: Map<string, ClaudeActiveTask>;
  /**
   * #2540: housekeeping tasks the SDK keeps out of the transcript
   * (`skip_transcript`, e.g. a post-turn memory save) that have not ended.
   * They publish nothing and are no child work, but they run in the engine,
   * so the finished-session park waits for them.
   */
  housekeepingTasks?: Set<string>;
  /**
   * #2540: whether the engine's last `init` reported only Station's own
   * in-process (`sdk`) MCP servers. Anything else (a user, project or plugin
   * server, or one whose origin the engine does not report) can hold state
   * in a process Station cannot see. Absent until an `init`.
   */
  mcpServersStationOnly?: boolean;
  /**
   * #2540: the engine ran a hook Station did not install: it reported a
   * `hook_started` (Station's own hooks are SDK callbacks, which report no
   * hook events). Such a hook may still run, or rewake the engine, after the
   * turn (`async`, `asyncRewake`), so it holds the engine for the rest of
   * this process's life as far as the finished-session park is concerned.
   */
  foreignHookObserved?: boolean;
  /** #2540: the CLI version the engine's last `init` reported. */
  claudeCodeVersion?: string;
  /**
   * #2348: called with a task's id when the engine reports it ended (either
   * terminal). The adapter withdraws the permission requests THAT subagent
   * raised — `canUseTool`'s `agentID` is the subagent's `task_id` (captured:
   * `claude-2.1.281-subagent-permission.jsonl`) — so a late "Allow <tool>
   * for this session" cannot mint a grant for a call that never ran, while a
   * sibling subagent's request stays answerable.
   */
  onTaskSettled?: (taskId: string) => void;
  /** #3163: the CLAUDE_CONFIG_DIR the engine was spawned with, when set. */
  claudeConfigHome?: string;
  /**
   * #2457: the session's child work (its subagents) as the contract's
   * registry. Owned by `claude-adapter-child-work.ts`.
   */
  childWork?: ClaudeChildWorkState;
  /**
   * `toolCallId → { toolName, turnId, terminalPublished }` for top-level
   * assistant `tool_use` blocks whose `tool_result` has not arrived yet.
   * Doubles as the replay guard: a `tool_result` for an untracked id (e.g.
   * resume replay) is ignored. `turnId` is the dispatched turn the call
   * belongs to, so a late result (a stopped turn's, or a backgrounded
   * Task's) lands on the turn that issued the call rather than on whichever
   * turn is active.
   *
   * Entries are settled by their own `tool_result`, by the SDK's deferral
   * report above, or — station#1558 — by the SESSION ending
   * (`settleUnresolvedClaudeToolCalls`), which is the one moment a still-open
   * call is provably never going to report. Never by a TURN ending, which
   * would falsely settle a backgrounded Task that legitimately outlives its
   * turn.
   *
   * A task settled through `settleClaudeTask` (its `task_updated` /
   * `task_notification` terminal) keeps its entry — the real `tool_result`
   * may still arrive and is still the authoritative output — but is marked
   * `terminalPublished` so the session-end settle does not contradict the
   * outcome the task already reported (station#1558 fix round, H1). The
   * deferral path is the asymmetric case: it DELETES the entry, so a later
   * `tool_result` for a deferred id is swallowed by the replay guard — by
   * design, since the engine handed that call back and Station's terminal
   * already says it did not run.
   */
  activeToolCalls?: Map<string, ClaudeActiveToolCall>;
  /**
   * station#1569 (item 1): entries moved out of `activeToolCalls` by the
   * session-end settle, kept so a `tool_result` that STILL drains afterwards
   * is published as the real terminal instead of being dropped by the replay
   * guard above.
   *
   * The settle runs either from `consumeMessages`' `finally` — after which no
   * further message can arrive, so this map is simply never read — or from
   * `stopSession` when its bounded grace elapses on an engine whose iterator
   * did not end at `close()`. That second case is the whole reason this map
   * exists: the SDK can still be holding a queued `tool_result`, and the
   * `unresolved` Station just published is an admitted non-answer, not an
   * observed outcome. A real result that arrives after it CORRECTS it — and
   * is consumed as a correction rather than as a second result, because both
   * folds supersede an `unresolved` row in place (station#1569 H1:
   * `runtime-event-projection.ts`'s `unresolvedToolsByCallId`,
   * `messageParts.ts`'s `toolPartSettleableBy`).
   *
   * Entries whose terminal a settled Task already published
   * (`terminalPublished`) are recorded here too: their own docblock says the
   * real `tool_result` remains the authoritative output, and the settle
   * skipping them must not also take that away.
   *
   * Not a replay-guard hole: this map is only ever populated at the end of
   * THIS record's session, and a resume builds a new record.
   */
  settledToolCalls?: Map<string, ClaudeActiveToolCall>;
  /**
   * Set when a failed result was classified independently of native binding state
   * (`classifyClaudeResultOutcome`) has already been published as a
   * `runtime.error` for this record. The SDK re-throws the SAME failure a
   * moment later as a generic wrapped Error once the underlying `claude`
   * CLI process exits (see `claude-result-outcome.ts`'s doc comment) —
   * `consumeMessages`' catch (`claude-adapter.ts`) checks this flag so that
   * near-duplicate isn't published a second time as an unrelated raw-text
   * `runtime.error`.
   */
  terminalResultObserved?: 'failed' | 'binding-dead';
  /** Captured at query start, never replaced by an init/result session_id. */
  attemptedResumeCursor?: string;
  /** Captured from this query's configuration home when it starts. */
  readonly nativeOwnershipBindingKey?: string;
  /**
   * archive#3457: the assistant message currently streaming content blocks,
   * taken from the last `message_start` stream event's `message.id` (the
   * Anthropic message id, globally unique). Content-block `index` is only
   * unique WITHIN one message — index 0 recurs in every assistant message a
   * turn produces — so this is the discriminator that keeps two text blocks
   * either side of a tool call from collapsing onto one `itemId`. Lazily
   * minted when deltas arrive without a preceding `message_start`, which is
   * why the id is combined with `activeTurnId`: a stale lazily-minted key
   * must never let a later turn's index 0 reuse an earlier turn's value.
   */
  contentMessageKey?: string;
  /** Paragraph breaks between this turn's assistant messages. */
  textBoundary?: ParagraphBoundaryState;
}

/**
 * The `itemId` for a Claude content delta: stable across every delta of one
 * content block, distinct for every other block and every other turn — the
 * contract documented on `ContentTextDeltaEvent.itemId`.
 *
 * The value this replaced, `${session_id}:${message.uuid}`, was per-CHUNK:
 * each `stream_event` is its own SDK message with its own `uuid`, so no two
 * deltas of the same block ever shared an id and any consumer grouping by
 * `itemId` saw one item per token (archive#3457).
 */
function claudeContentItemId(
  record: ClaudeMessageState,
  message: { session_id: string },
  streamEvent: { index?: unknown },
): string {
  // `index` is required on `content_block_delta` in the SDK's own event
  // type; the fallback only covers a shape that never reaches this code.
  const blockIndex =
    typeof streamEvent?.index === 'number' ? streamEvent.index : 0;
  record.contentMessageKey ??= crypto.randomUUID();
  const turnKey = record.activeTurnId ?? 'no-turn';
  return `${message.session_id}:${turnKey}:${record.contentMessageKey}:${blockIndex}`;
}

export interface ClaudeActiveTask {
  taskId: string;
  toolCallId: string;
  toolName: string;
  /** The turn running when the task started, for its `tool.*` events. */
  turnId?: string;
  /**
   * A subagent's own tool call (`owned_by_subagent`): it keeps its `tool.*`
   * events but is not child work.
   */
  ownedBySubagent?: boolean;
  /** Set once the session end published this task's `unresolved` terminal. */
  unresolvedPublished?: boolean;
}

/** Namespace for Claude-Code-specific `extension.notification` events. */
export const CLAUDE_EXTENSION_NAMESPACE = 'claude-code';

interface MapClaudeMessageParams {
  provider: ProviderSession['provider'];
  record: ClaudeMessageState;
  message: SDKMessage;
  publish: (event: CanonicalRuntimeEvent) => void;
  /** Adapter-owned observability seam for dropped non-turn result messages. */
  logInfo?: (message: string, details: Record<string, unknown>) => void;
  /** Interrupts the SDK (see `ClaudeSdkTurnContext.interruptEngine`). */
  interruptEngine?: () => void;
}

/**
 * #2915: record a permission mode the engine now runs in, when it differs
 * from the one Station last knew, and report it as `session.configured`
 * metadata (the channel the composer's applied-mode chip reads). Called for
 * the engine's own `status` report of a mode change, and when a session
 * answer forwards a `setMode` update, so Station's view (and the next turn's
 * "has the mode changed" check, and per-turn metadata) matches the engine.
 */
/**
 * Whether the engine's `init` report proves the in-process Station browser is
 * the ONLY server named `station-browser`: exactly one entry of that name, and
 * its `source` is `sdk`. The SDK documents `source: 'sdk'` as an in-process
 * server only the host registers ("Key trust on this, not on the name",
 * `McpServerStatus.source` in sdk.d.ts). The engine's merge order between an
 * SDK-registered server and a discovered one of the same name (`.mcp.json`,
 * user config) lives in the compiled CLI and could not be established from
 * the installed code, so this fails closed: an absent `source` (an older CLI),
 * a second entry of the name, or a non-`sdk` source all read as unverified.
 */
function stationBrowserVerifiedByInit(
  mcpServers: readonly { name: string; source?: string }[] | undefined,
): boolean {
  const named = (mcpServers ?? []).filter(
    (server) => server.name === STATION_BROWSER_MCP_SERVER_ID,
  );
  return named.length === 1 && named[0].source === 'sdk';
}

export function reportClaudePermissionMode(
  record: Pick<
    ClaudeMessageState,
    'currentPermissionMode' | 'allGranted' | 'session'
  >,
  mode: PermissionMode,
  publish: (event: CanonicalRuntimeEvent) => void,
  provider: ProviderSession['provider'],
): void {
  if (record.currentPermissionMode === mode) return;
  record.currentPermissionMode = mode;
  record.allGranted = false;
  const approvalMode = mapPermissionModeToApprovalMode(mode);
  publish({
    eventId: crypto.randomUUID(),
    provider,
    threadId: record.session.threadId,
    createdAt: new Date().toISOString(),
    method: 'session.configured',
    sessionId: record.session.threadId,
    metadata: {
      permissionMode: mode,
      ...(approvalMode ? { approvalMode } : {}),
    },
  });
}

function deliveryProbeInventory(record: ClaudeMessageState, tools: unknown) {
  const serverId = record.deliveryProbeServerId;
  if (!serverId) return {};
  const names: string[] = [];
  let bytes = 2;
  let truncated = !Array.isArray(tools);
  if (Array.isArray(tools)) {
    for (const name of tools) {
      if (typeof name !== 'string') {
        truncated = true;
        continue;
      }
      if (!name.startsWith(`mcp__${serverId}__`)) continue;
      if (names.length >= 32 || Buffer.byteLength(name, 'utf8') > 128) {
        truncated = true;
        continue;
      }
      const encodedBytes = Buffer.byteLength(JSON.stringify(name), 'utf8') + 1;
      if (bytes + encodedBytes > 2048) {
        truncated = true;
        continue;
      }
      bytes += encodedBytes;
      names.push(name);
    }
  }
  return {
    engineToolNames: names,
    ...(truncated ? { engineToolNamesTruncated: true } : {}),
  };
}

export function isClaudeInitMessage(
  message: SDKMessage,
): message is Extract<SDKMessage, { type: 'system'; subtype: 'init' }> {
  return message.type === 'system' && message.subtype === 'init';
}

export function mapClaudeSdkMessage({
  provider,
  record,
  message,
  publish,
  logInfo,
  interruptEngine,
}: MapClaudeMessageParams): void {
  const createdAt = new Date().toISOString();
  const turnContext: ClaudeSdkTurnContext = {
    provider,
    record,
    publish,
    createdAt,
    logInfo,
    interruptEngine,
  };
  const childWorkContext: ClaudeChildWorkContext = {
    provider,
    record,
    publish,
    createdAt,
    onBackgroundChildSettling: () =>
      observeClaudeBackgroundChildSettling(turnContext),
  };

  if (isClaudeInitMessage(message)) {
    if (
      record.requireNativeResumeIdentity &&
      message.session_id !== record.attemptedResumeCursor
    ) {
      record.terminalResultObserved = 'binding-dead';
      record.session.status = 'dead';
      clearClaudeSdkTurns(turnContext);
      publish({
        eventId: crypto.randomUUID(),
        provider,
        threadId: record.session.threadId,
        createdAt,
        method: 'runtime.error',
        ...providerFailure('session_gone'),
        severity: 'error',
        code: ENGINE_SESSION_BINDING_DEAD_CODE,
        retriable: false,
        message:
          'The engine opened a different native conversation; the requested resume was refused.',
        metadata: { [NATIVE_RESUME_IDENTITY_METADATA_KEY]: 'mismatch' },
      } satisfies ProviderRuntimeErrorEvent);
      interruptEngine?.();
      return;
    }
    const sourceCursor = claudeSourceResumeCursor(record.session.resumeCursor);
    record.session.resumeCursor = sourceCursor
      ? { ...sourceCursor, claudeSessionId: message.session_id }
      : message.session_id;
    // The init message's `cwd` is the engine process's working directory,
    // which follows the agent's own `cd` between turns: a resumed query
    // reports wherever the shell last stopped. The session's folder is the
    // one Station launched it in, so a report never rebinds it; it fills in
    // only a session that started without one.
    record.session.cwd ??= message.cwd;
    record.session.model = message.model;
    record.stationBrowserVerified = stationBrowserVerifiedByInit(
      message.mcp_servers,
    );
    record.claudeCodeVersion =
      typeof message.claude_code_version === 'string'
        ? message.claude_code_version
        : undefined;
    record.mcpServersStationOnly =
      Array.isArray(message.mcp_servers) &&
      message.mcp_servers.every(
        (server: { source?: string }) => server.source === 'sdk',
      );
    record.session.status = 'ready';
    record.session.updatedAt = createdAt;
    if (message.permissionMode) {
      if (record.currentPermissionMode !== message.permissionMode)
        record.allGranted = false;
      record.currentPermissionMode = message.permissionMode;
      if (message.permissionMode === 'bypassPermissions') {
        record.allowsBypassPermissions = true;
      }
    }
    const appliedApprovalMode = mapPermissionModeToApprovalMode(
      message.permissionMode,
    );
    publish({
      eventId: crypto.randomUUID(),
      provider,
      threadId: record.session.threadId,
      createdAt,
      method: 'session.configured',
      sessionId: record.session.threadId,
      model: message.model,
      cwd: record.session.cwd,
      metadata: {
        ...deliveryProbeInventory(record, message.tools),
        ...(record.attemptedResumeCursor === message.session_id
          ? { [NATIVE_RESUME_IDENTITY_METADATA_KEY]: 'matched' }
          : {}),
        ...(message.permissionMode
          ? { permissionMode: message.permissionMode }
          : {}),
        ...(appliedApprovalMode ? { approvalMode: appliedApprovalMode } : {}),
      },
    });
    // #2324: every SDK turn begins with `init`; one no `command_lifecycle`
    // `started` preceded is a turn the engine opened itself.
    observeClaudeInit(turnContext, message.capabilities);
    return;
  }

  const lifecycle = readClaudeCommandLifecycle(message);
  if (lifecycle) {
    observeClaudeCommandLifecycle(turnContext, lifecycle);
    return;
  }

  if (
    message.type === 'system' &&
    message.subtype === 'session_state_changed'
  ) {
    const from = mapClaudeSessionState(record.lastSessionState);
    const to = mapClaudeSessionState(message.state);
    record.lastSessionState = message.state;
    record.session.status =
      message.state === 'running'
        ? 'running'
        : message.state === 'requires_action'
          ? 'ready'
          : 'ready';
    record.session.updatedAt = createdAt;
    const liveTasks =
      to === 'idle' && record.activeTasks?.size
        ? [...record.activeTasks.values()].filter(
            (task) => !task.ownedBySubagent,
          )
        : [];
    publish({
      eventId: crypto.randomUUID(),
      provider,
      threadId: record.session.threadId,
      createdAt,
      method: 'session.state-changed',
      sessionId: record.session.threadId,
      from,
      to,
      // The turn is honestly over (queued messages must drain), but
      // backgrounded work continues — clients can keep an activity
      // affordance alive off this reason plus the child-work running set.
      reason: liveTasks.length > 0 ? 'background-tasks' : undefined,
    });
    return;
  }

  // #2540: every hook the engine runs is reported (`includeHookEvents`), and
  // Station's own hooks are SDK callbacks, which report none: any hook seen
  // here is one Station did not install.
  if (message.type === 'system' && message.subtype === 'hook_started') {
    record.foreignHookObserved = true;
    return;
  }

  if (message.type === 'system' && message.subtype === 'task_started') {
    if (message.skip_transcript === true) {
      // Ambient/housekeeping task — the SDK asks consumers to keep it out
      // of the inline transcript. It still runs in the engine (#2540).
      if (!record.housekeepingTasks) record.housekeepingTasks = new Set();
      record.housekeepingTasks.add(message.task_id);
      return;
    }
    const toolCallId = message.tool_use_id ?? message.task_id;
    const toolName = claudeTaskToolName(message);
    if (message.is_backgrounded === true)
      markClaudeToolCallBackgrounded(record, toolCallId);
    const startedCall = record.activeToolCalls?.get(toolCallId);
    if (startedCall) startedCall.registeredAsTask = true;
    if (!record.activeTasks) {
      record.activeTasks = new Map();
    }
    const ownedBySubagent =
      (message as { owned_by_subagent?: unknown }).owned_by_subagent === true;
    record.activeTasks.set(message.task_id, {
      taskId: message.task_id,
      toolCallId,
      toolName,
      ...(record.activeTurnId ? { turnId: record.activeTurnId } : {}),
      ...(ownedBySubagent ? { ownedBySubagent } : {}),
    });
    publish({
      eventId: crypto.randomUUID(),
      provider,
      threadId: record.session.threadId,
      createdAt,
      turnId: record.activeTurnId,
      itemId: toolCallId,
      method: 'tool.started',
      toolCallId,
      toolName,
      arguments: {
        description: message.description,
        task_type: message.task_type,
        ...(message.prompt ? { prompt: message.prompt } : {}),
      },
    });
    // station#1877 / #2457: the live set changed, so the child-work snapshot
    // goes out now — not only if this turn later goes idle with work running.
    observeClaudeTaskStarted(childWorkContext, message);
    return;
  }

  if (message.type === 'system' && message.subtype === 'task_progress') {
    const tracked = record.activeTasks?.get(message.task_id);
    if (!tracked) {
      observeClaudeTaskProgress(childWorkContext, message);
      return;
    }
    const detail = message.last_tool_name
      ? `${message.description} — ${message.last_tool_name}`
      : message.description;
    publish({
      eventId: crypto.randomUUID(),
      provider,
      threadId: record.session.threadId,
      createdAt,
      turnId: record.activeTurnId,
      itemId: tracked.toolCallId,
      method: 'tool.progress',
      toolCallId: tracked.toolCallId,
      message: detail || tracked.toolName,
      progress: undefined,
    });
    observeClaudeTaskProgress(childWorkContext, message);
    return;
  }

  if (message.type === 'system' && message.subtype === 'task_updated') {
    observeClaudeTaskUpdated(childWorkContext, message);
    const terminal = mapClaudeTaskStatus(message.patch?.status);
    if (terminal) {
      record.onTaskSettled?.(message.task_id);
      record.housekeepingTasks?.delete(message.task_id);
    }
    const tracked = record.activeTasks?.get(message.task_id);
    if (!tracked) return;
    if (message.patch?.is_backgrounded === true)
      markClaudeToolCallBackgrounded(record, tracked.toolCallId);
    if (terminal) {
      settleClaudeTask({
        provider,
        record,
        publish,
        createdAt,
        task: tracked,
        status: terminal,
        summary: message.patch?.error,
      });
    }
    return;
  }

  if (message.type === 'system' && message.subtype === 'task_notification') {
    const tracked = record.activeTasks?.get(message.task_id);
    // #2457: child work settles on EVERY notification — an unrecognised
    // status as `unresolved`, never as success — and the second terminal of
    // the station#1892 pair enriches the first through the contract reducer.
    observeClaudeTaskNotification(childWorkContext, message, {
      ownedBySubagent: tracked?.ownedBySubagent === true,
    });
    record.onTaskSettled?.(message.task_id);
    // Any notification ends a housekeeping task, whatever its status says.
    record.housekeepingTasks?.delete(message.task_id);
    const status = mapClaudeTaskStatus(message.status);
    // SDK/CLI version skew must not turn an unrecognised terminal status into
    // a persisted tool success. This matches task_updated's no-op contract.
    if (!status || !tracked) return;
    settleClaudeTask({
      provider,
      record,
      publish,
      createdAt,
      task: tracked,
      status,
      summary: message.summary,
    });
    return;
  }

  if (message.type === 'system' && message.subtype === 'api_retry') {
    // SDK retry notices contain structured counters; only this bounded
    // display projection crosses into chat, never error bodies or logs.
    const reason = message.no_response
      ? 'No response headers'
      : message.error_status === null
        ? 'Connection failed'
        : message.error === 'rate_limit'
          ? 'Rate limited'
          : message.error === 'overloaded'
            ? 'Provider overloaded'
            : 'Provider request failed';
    publish({
      eventId: crypto.randomUUID(),
      provider,
      threadId: record.session.threadId,
      createdAt,
      turnId: record.activeTurnId,
      method: 'extension.notification',
      namespace: CLAUDE_EXTENSION_NAMESPACE,
      type: 'api/retry',
      payload: {
        attempt: message.attempt,
        delayMs: message.retry_delay_ms,
        reason,
      },
    });
    return;
  }

  if (message.type === 'system' && message.subtype === 'thinking_tokens') {
    publish({
      eventId: crypto.randomUUID(),
      provider,
      threadId: record.session.threadId,
      createdAt,
      turnId: record.activeTurnId,
      method: 'extension.notification',
      namespace: CLAUDE_EXTENSION_NAMESPACE,
      type: 'thinking/tokens',
      payload: {
        estimatedTokens: message.estimated_tokens,
        estimatedTokensDelta: message.estimated_tokens_delta,
      },
    });
    return;
  }

  if (message.type === 'system' && message.subtype === 'status') {
    // The engine reports a changed permission mode on a status message
    // (its own plan-mode entry, a forwarded setMode, …).
    if (message.permissionMode)
      reportClaudePermissionMode(
        record,
        message.permissionMode,
        publish,
        provider,
      );
    publish({
      eventId: crypto.randomUUID(),
      provider,
      threadId: record.session.threadId,
      createdAt,
      turnId: record.activeTurnId,
      method: 'extension.notification',
      namespace: CLAUDE_EXTENSION_NAMESPACE,
      type: 'session/status',
      // `status: null` is the SDK's "status cleared" signal — forward it so
      // clients drop the hint.
      payload: {
        status: message.status ?? null,
        ...(message.compact_result
          ? { compactResult: message.compact_result }
          : {}),
      },
    });
    return;
  }

  if (message.type === 'stream_event') {
    if (claudeReplyWasStopped(record, message)) return;
    const streamEvent = message.event as any;
    if (
      message.parent_tool_use_id === null &&
      CLAUDE_REPLY_STREAM_EVENTS.has(streamEvent?.type)
    ) {
      // #2324: a top-level reply frame names the turn it belongs to, or —
      // with nothing running — is a reply the engine began on its own.
      observeClaudeReplyFrame(turnContext, message);
    }
    if (streamEvent?.type === 'message_start') {
      // A new assistant message opens: every content-block index that
      // follows belongs to it, not to the previous message's blocks.
      record.contentMessageKey =
        typeof streamEvent.message?.id === 'string'
          ? streamEvent.message.id
          : crypto.randomUUID();
      return;
    }
    const itemId = claudeContentItemId(record, message, streamEvent);
    if (
      streamEvent?.type === 'content_block_delta' &&
      streamEvent.delta?.type === 'text_delta' &&
      typeof streamEvent.delta.text === 'string'
    ) {
      // A second assistant message in one turn (a stop-hook continuation,
      // merged sends) opens a new paragraph; the text blocks of ONE message
      // stay joined verbatim — they split at citation boundaries mid-prose.
      record.textBoundary ??= {};
      publish({
        eventId: crypto.randomUUID(),
        provider,
        threadId: record.session.threadId,
        createdAt,
        turnId: record.activeTurnId,
        itemId,
        method: 'content.text-delta',
        // Only the top-level reply's messages: a subagent's `message_start`
        // also moves `contentMessageKey`, and is no paragraph of this reply.
        delta:
          message.parent_tool_use_id == null
            ? withParagraphBreak(
                record.textBoundary,
                record.activeTurnId ?? 'no-turn',
                record.contentMessageKey ?? 'no-message',
                streamEvent.delta.text,
              )
            : streamEvent.delta.text,
      });
    }
    if (
      streamEvent?.type === 'content_block_delta' &&
      streamEvent.delta?.type === 'thinking_delta' &&
      typeof streamEvent.delta.thinking === 'string'
    ) {
      publish({
        eventId: crypto.randomUUID(),
        provider,
        threadId: record.session.threadId,
        createdAt,
        turnId: record.activeTurnId,
        itemId,
        method: 'content.reasoning-delta',
        delta: streamEvent.delta.thinking,
      });
    }
    return;
  }

  if (message.type === 'tool_progress') {
    publish({
      eventId: crypto.randomUUID(),
      provider,
      threadId: record.session.threadId,
      createdAt,
      turnId: record.activeTurnId,
      itemId: message.tool_use_id,
      method: 'tool.progress',
      toolCallId: message.tool_use_id,
      message: `Running ${message.tool_name}`,
      progress: undefined,
    });
    return;
  }

  if (message.type === 'rate_limit_event') {
    // #3157: the reset a usage-limit stop resumes at.
    observeClaudeRateLimit(record, message.rate_limit_info);
    return;
  }

  if (message.type === 'result') {
    // #2324: the result closes the turn it names (its user uuids), else the
    // running turn — never "whichever turn Station allocated last". Resolved
    // before anything is published so its usage lands on the same turn.
    const target = resolveClaudeResultTarget(record, message);
    if (target.kind === 'stale-stop') {
      record.interruptedResultObserved = true;
      return;
    }
    const usageLimit = takeClaudeUsageLimitDetails(record, message);
    const signInRefused = takeClaudeSignInRefusal(record, message);
    const resultTurn =
      target.kind === 'turn' && target.turn.kind !== 'untracked'
        ? target.turn
        : undefined;
    const resultTurnId = resultTurn?.turnId;
    const resultInvocationId = resultTurn?.startEvent?.invocationId;
    // A send the ledger still holds as queued (no lifecycle messages) gets
    // its start before any fact about its end.
    if (resultTurn) ensureClaudeTurnStartPublished(turnContext, resultTurn);
    publish({
      eventId: crypto.randomUUID(),
      provider,
      threadId: record.session.threadId,
      createdAt,
      turnId: resultTurnId,
      method: 'token-usage.updated',
      ...claudeTokenUsageFields(message.usage),
      // Cache figures Claude reports on every result and Station used to
      // discard, so the session fold and the per-turn envelope now see the
      // same fields the transcript importer already maps
      // (`decodeClaudeUsage`, `claude-transcript-session-source.ts`).
      ...claudeCacheUsageFields(message.usage),
      // The tokens this request actually put in front of the model — the
      // uncached prompt plus what was read from and written to the cache.
      // Claude reports the parts, not the sum, and this event is the only
      // place the parts are all present; `contextWindowTokens` is
      // deliberately absent because the engine does not report the window
      // size (the model inventory resolves that upstream). Per-turn in a
      // streaming-input session, so the LATEST one is current occupancy —
      // which is why the fold keeps the latest rather than summing.
      ...claudeContextOccupancyField(message.usage),
      // archive#1299 item 4: Claude reports what the query cost, so carry
      // it verbatim rather than recomputing it from tokens against a local
      // price table. NOTE the scope mismatch on this one message — the
      // usage fields above are per-turn, while `total_cost_usd` is the
      // running total for the whole `query()` call. `PROVIDER_COST_SCOPE`
      // in `@kontourai/station-shared/usage-fold` is where that is
      // declared; summing this field per turn would multiply the session's
      // cost. Guarded because a crashed/startup-error result can carry a
      // missing or non-numeric value, and an unreported cost must stay
      // unreported rather than becoming a reported zero.
      ...(typeof message.total_cost_usd === 'number' &&
      Number.isFinite(message.total_cost_usd) &&
      message.total_cost_usd >= 0
        ? { reportedCostUsd: message.total_cost_usd }
        : {}),
    });
    // A structured error result ends the query/turn, never a successful
    // response. Preserve it once before the SDK throws its wrapper. Only
    // cursor-matched missing-session evidence disproves the native binding;
    // refusals, limits and other query failures do not make that claim.
    const outcome = classifyClaudeResultOutcome(
      message,
      record.attemptedResumeCursor,
    );
    if (outcome !== 'ok') {
      if (target.kind === 'turn' && target.turn.stopRequested) {
        // The receipt for a requested Stop, which already published this
        // turn's `turn.aborted`. Only the stopped turn's own entry is
        // consumed: a send queued behind the Stop keeps its own.
        record.interruptedResultObserved = true;
        settleClaudeResultTarget(turnContext, target);
        logInfo?.('Dropped Claude error result for requested interruption', {
          threadId: record.session.threadId,
          turnId: target.turn.turnId,
          resultKind: 'requested-interruption',
        });
        return;
      }
      record.terminalResultObserved = outcome;
      record.session.status = outcome === 'binding-dead' ? 'dead' : 'error';
      if (target.kind === 'turn') settleClaudeResultTarget(turnContext, target);
      clearClaudeSdkTurns(turnContext);
      const failureText = claudeResultFailureText(message);
      const proxyVersionFailure =
        outcome === 'failed' &&
        !usageLimit &&
        record.configuredClaudeEndpoint &&
        /\binvalid_request_error\b/.test(failureText) &&
        /\bdoes not support this model; version \d+\.\d+(?:\.\d+)? or newer is required\b/.test(
          failureText,
        );
      const startupFailure =
        outcome === 'failed' && !usageLimit && !proxyVersionFailure
          ? classifyEngineStartupFailure('claude', failureText)
          : undefined;
      publish({
        eventId: crypto.randomUUID(),
        provider,
        threadId: record.session.threadId,
        createdAt,
        turnId: resultTurnId,
        ...(resultInvocationId !== undefined
          ? { invocationId: resultInvocationId }
          : {}),
        method: 'runtime.error',
        ...providerFailure(
          usageLimit
            ? 'quota_exhausted'
            : outcome === 'binding-dead'
              ? 'session_gone'
              : signInRefused
                ? 'auth'
                : 'provider_error',
          'failed',
          usageLimit?.resetAt,
        ),
        severity: 'error',
        code:
          outcome === 'binding-dead'
            ? ENGINE_SESSION_BINDING_DEAD_CODE
            : signInRefused
              ? ENGINE_SIGN_IN_REQUIRED_CODE
              : ENGINE_TURN_FAILED_CODE,
        retriable: false,
        message: proxyVersionFailure
          ? CLAUDE_PROXY_VERSION_FAILURE
          : failureText,
        ...(startupFailure ? engineStartupFailureEvent(startupFailure) : {}),
        ...(usageLimit ? { details: { ...usageLimit } } : {}),
        // #2324 review F1: a failed turn the engine opened on its own ends
        // with this error; it carries the trigger its start did.
        ...(resultTurn?.kind === 'provider'
          ? { metadata: claudeTurnTerminalMetadata(resultTurn) }
          : {}),
      } satisfies ProviderRuntimeErrorEvent);
      return;
    }
    // Claude emits a successful `result` for resume/init handshakes. It has
    // normal result fields (including usage), but `num_turns: 0` proves the
    // runtime did not execute Station's queued prompt, so it closes nothing.
    if (message.num_turns === 0) {
      // Whatever turn the engine was beginning did not happen.
      observeClaudeEmptyResult(turnContext);
      logInfo?.('Dropped Claude handshake result before lifecycle mapping', {
        threadId: record.session.threadId,
        resultKind: 'resume-init-handshake',
        numTurns: message.num_turns,
        inheritedActiveTurnId: record.activeTurnId,
      });
      return;
    }
    if (target.kind === 'none' || !resultTurn) {
      if (target.kind === 'turn') settleClaudeResultTarget(turnContext, target);
      // No turn Station holds asked for this: usage remains useful; a
      // lifecycle completion would be fabricated.
      logInfo?.('Dropped Claude result without a dispatched local turn', {
        threadId: record.session.threadId,
        resultKind: 'non-dispatched-terminal',
        inheritedActiveTurnId: record.activeTurnId,
      });
      return;
    }
    if (resultTurn.stopRequested) {
      // A stopped turn that finished on its own before the interrupt landed.
      // Its `turn.aborted` is already published; this result must not be
      // published under a send queued after the Stop.
      settleClaudeResultTarget(turnContext, target);
      logInfo?.('Dropped Claude result for a stopped turn', {
        threadId: record.session.threadId,
        turnId: resultTurn.turnId,
        resultKind: 'stopped-turn-result',
      });
      return;
    }
    {
      const turnId = resultTurn.turnId;
      // Read before the ledger moves: a turn that stops running resets it.
      const reportedModel = record.lastReportedModel;
      // A turn the engine ended by handing a tool call back to its host: the
      // call is unresolved and will stay that way. Settle it as the error it
      // is, before the completion, so the transcript carries a reason instead
      // of a started call with no outcome (#1536 finding B1) — and so this
      // class can never again read as an ordinary stop, whatever produced it.
      const deferred = claudeDeferredToolUse(message);
      const deferredTurn =
        Boolean(deferred) || claudeResultDeferredTurn(message);
      // The name comes from the tracked `tool_use` this call was started from,
      // or from the engine's own report of it — never invented: with neither,
      // the completion is skipped and `finishReason` below carries the signal
      // on its own, because a `tool.completed` naming a placeholder tool is a
      // worse record than one fewer event.
      const deferredToolName = deferred
        ? (record.activeToolCalls?.get(deferred.id)?.toolName ?? deferred.name)
        : undefined;
      if (deferred && deferredToolName) {
        record.activeToolCalls?.delete(deferred.id);
        publish({
          eventId: crypto.randomUUID(),
          provider,
          threadId: record.session.threadId,
          createdAt,
          turnId,
          itemId: deferred.id,
          method: 'tool.completed',
          toolCallId: deferred.id,
          toolName: deferredToolName,
          status: 'error',
          error: CLAUDE_DEFERRED_TOOL_ERROR,
        });
      }
      settleClaudeResultTarget(turnContext, target);
      const nativeIdentityKey =
        !deferredTurn && record.nativeOwnershipBindingKey && message.session_id
          ? nativeSessionIdentityKey(
              provider,
              record.nativeOwnershipBindingKey,
              message.session_id,
            )
          : undefined;
      publish({
        eventId: crypto.randomUUID(),
        provider,
        threadId: record.session.threadId,
        createdAt,
        turnId,
        ...(resultInvocationId !== undefined
          ? { invocationId: resultInvocationId }
          : {}),
        method: 'turn.completed',
        // `'other'` — not `'stop'` and not `'tool-calls'` — for a deferral:
        // the turn did not reach a self-reported outcome, and `'other'`
        // deliberately carries no clear authority
        // (`PROVIDER_PROVEN_FINISH_REASONS`, finish-reason-authority.ts), so
        // it cannot supersede a recorded runtime error or clear auth health.
        finishReason: deferredTurn
          ? 'other'
          : message.stop_reason === 'tool_use'
            ? 'tool-calls'
            : // The reply stopped at the output limit, or because the model's
              // context window ran out: either way it is incomplete.
              message.stop_reason === 'max_tokens' ||
                message.stop_reason === 'model_context_window_exceeded'
              ? 'max-tokens'
              : 'stop',
        outputText:
          message.type === 'result' && 'result' in message
            ? message.result
            : undefined,
        // archive#1182: `reportedModel` is the SDK's own `assistant`
        // message's `message.model` (the Anthropic Messages API response's
        // resolved model) — a structured API field, never text parsed out of
        // the assistant's own reply. Absent when no assistant message arrived
        // this turn (e.g. an immediate error). #2324: a provider-triggered
        // turn's terminal carries `trigger`, like its start.
        ...(reportedModel || resultTurn.kind === 'provider' || nativeIdentityKey
          ? {
              metadata: {
                ...(reportedModel ? reportedModelMetadata(reportedModel) : {}),
                ...claudeTurnTerminalMetadata(resultTurn),
                ...(nativeIdentityKey
                  ? { [NATIVE_TURN_IDENTITY_METADATA_KEY]: nativeIdentityKey }
                  : {}),
              },
            }
          : {}),
      });
      // Sends the engine merged into this one reply are answered by it too.
      // The send guard makes this rare (it takes a send racing a Stop), but
      // a merged send that is not closed would stay open forever.
      for (const folded of target.folded) {
        if (folded.stopRequested) continue;
        publish({
          eventId: crypto.randomUUID(),
          provider,
          threadId: record.session.threadId,
          createdAt,
          turnId: folded.turnId,
          ...(folded.startEvent?.invocationId !== undefined
            ? { invocationId: folded.startEvent.invocationId }
            : {}),
          method: 'turn.completed',
          finishReason: 'other',
        });
      }
    }
    return;
  }

  if (message.type === 'assistant') {
    if (
      message.parent_tool_use_id === null &&
      claudeReplyWasStopped(record, message)
    )
      return;
    if (message.parent_tool_use_id === null && message.error === 'rate_limit')
      record.usageLimitReply = true;
    if (
      message.parent_tool_use_id === null &&
      message.error === 'authentication_failed'
    )
      record.signInReply = true;
    // #2324: before the model capture below — a frame that starts a turn
    // resets the previous turn's reported model.
    if (message.parent_tool_use_id === null) {
      observeClaudeReplyFrame(turnContext, message);
    }
    // archive#1182: capture the runtime-reported model off every top-level
    // assistant message (the `init` system message's `model` merely echoes
    // what Station requested — see effective-model-metadata.ts's docblock
    // and the incident this ticket traces — but each assistant message's
    // `message.model` comes back from the actual Anthropic API response
    // after resolution, so it can genuinely disagree with what was
    // requested). Captured before the tool_use-only filtering below so a
    // pure-text or pure-tool-call assistant message both count.
    if (
      message.parent_tool_use_id === null &&
      typeof message.message?.model === 'string' &&
      // `<synthetic>` text (an API error, a usage limit) names no model.
      isReportableChildWorkModelId(message.message.model)
    ) {
      record.lastReportedModel = message.message.model.trim();
    }
    // Surface top-level tool calls as canonical tool.started events so the
    // UI shows "Running Bash…"-style activity immediately, even for fast
    // tools that never emit SDK `tool_progress`. Subagent-internal calls
    // (`parent_tool_use_id != null`) stay out of the main transcript; their
    // model is that subagent's own (#3163).
    observeClaudeSubagentReply(childWorkContext, message);
    if (message.parent_tool_use_id !== null) return;
    const content = message.message?.content;
    if (!Array.isArray(content)) return;
    const toolTitles = claudeToolUseTitles(message);
    for (const block of content) {
      if (
        !block ||
        typeof block !== 'object' ||
        (block as { type?: string }).type !== 'tool_use'
      ) {
        continue;
      }
      const toolUse = block as { id?: string; name?: string; input?: unknown };
      if (typeof toolUse.id !== 'string' || typeof toolUse.name !== 'string') {
        continue;
      }
      if (!record.activeToolCalls) {
        record.activeToolCalls = new Map();
      }
      record.activeToolCalls.set(toolUse.id, {
        toolName: toolUse.name,
        turnId: record.activeTurnId,
        startedAtMs: Date.now(),
        ...((toolUse.input as { run_in_background?: unknown } | undefined)
          ?.run_in_background === true
          ? { backgrounded: true as const }
          : {}),
      });
      publish({
        eventId: crypto.randomUUID(),
        provider,
        threadId: record.session.threadId,
        createdAt,
        turnId: record.activeTurnId,
        itemId: toolUse.id,
        method: 'tool.started',
        toolCallId: toolUse.id,
        toolName: toolUse.name,
        ...claudeToolKind(toolUse.name),
        ...toolTitles.get(toolUse.id),
        arguments: toolUse.input,
      });
    }
    return;
  }

  if (message.type === 'user') {
    // Close out tracked tool calls when their tool_result arrives. Only ids
    // recorded from a live assistant tool_use are honored, which naturally
    // ignores resume replays and subagent-internal results.
    if (message.parent_tool_use_id !== null) return;
    const content = (message.message as { content?: unknown })?.content;
    if (!Array.isArray(content)) return;
    // The SDK's structured tool output belongs to the whole message, so it
    // is attributed to a result only when the message carries exactly one.
    const resultBlockCount = content.filter(
      (block) =>
        Boolean(block) &&
        typeof block === 'object' &&
        (block as { type?: string }).type === 'tool_result',
    ).length;
    const structuredOutput =
      resultBlockCount === 1
        ? (message as { tool_use_result?: unknown }).tool_use_result
        : undefined;
    for (const block of content) {
      if (
        !block ||
        typeof block !== 'object' ||
        (block as { type?: string }).type !== 'tool_result'
      ) {
        continue;
      }
      const toolResult = block as {
        tool_use_id?: string;
        is_error?: boolean;
        content?: unknown;
      };
      const toolCallId = toolResult.tool_use_id;
      if (typeof toolCallId !== 'string') continue;
      const tracked = record.activeToolCalls?.get(toolCallId);
      // station#1569 (item 1): an id the session-end settle already moved to
      // `settledToolCalls` is not an untracked id. It is a call Station told
      // the reader it had no answer for, and this is the answer arriving late
      // — the only authoritative outcome Station ever receives for it.
      // Dropping it (the `continue` below) left `unresolved` standing over a
      // result that exists. See the field's docblock for when this is
      // reachable at all, and station#1569 H1 for the fold rule that makes
      // this event REPLACE that row rather than add a second one.
      const settled = tracked
        ? undefined
        : record.settledToolCalls?.get(toolCallId);
      const entry = tracked ?? settled;
      if (!entry) continue;
      const toolName = entry.toolName;
      if (tracked) {
        record.activeToolCalls?.delete(toolCallId);
        // Parallel calls report one by one; the round ends with the last.
        const roundOpen = [...(record.activeToolCalls?.values() ?? [])].some(
          (call) => call.turnId === tracked.turnId && !call.backgrounded,
        );
        if (!roundOpen) observeClaudeToolRoundBoundary(record, tracked.turnId);
      } else {
        record.settledToolCalls?.delete(toolCallId);
        logInfo?.('Claude tool result arrived after the session-end settle', {
          threadId: record.session.threadId,
          toolCallId,
          toolName,
          // Read off the settle record, not asserted: `terminalPublished`
          // is why the settle skipped publishing `unresolved` for this id
          // (a Task terminal already stood), and its absence is why it did.
          // So this names the claim this event actually replaces.
          supersedes: entry.terminalPublished ? 'task-terminal' : 'unresolved',
        });
      }
      if (
        (toolName === 'Agent' || toolName === 'Task') &&
        toolResult.is_error !== true &&
        content.filter(
          (candidate) =>
            candidate &&
            typeof candidate === 'object' &&
            'type' in candidate &&
            candidate.type === 'tool_result',
        ).length === 1
      )
        observeClaudeAgentReturn(
          childWorkContext,
          toolCallId,
          message.tool_use_result,
        );
      const images = collectClaudeToolResultImages(toolResult.content);
      const claudeArtifact =
        toolName === CLAUDE_ARTIFACT_TOOL_NAME && toolResult.is_error !== true
          ? parseClaudeArtifactPublish(structuredOutput)
          : undefined;
      publish({
        eventId: crypto.randomUUID(),
        provider,
        threadId: record.session.threadId,
        createdAt,
        // The turn that issued the tool_use, not whichever turn is active
        // now: a stopped turn's delayed result must not land on its
        // successor (the #921 window), or the provenance fold sees a start
        // without a completion on one turn and the reverse on the other.
        turnId: entry.turnId ?? record.activeTurnId,
        itemId: toolCallId,
        method: 'tool.completed',
        toolCallId,
        toolName,
        ...claudeToolKind(toolName),
        status: toolResult.is_error === true ? 'error' : 'success',
        output: withImageOmissions(
          summarizeClaudeToolResult(toolResult.content),
          images.omissions,
        ),
        ...(claudeToolResultOutputReceipt(toolResult.content)
          ? { outputReceipt: claudeToolResultOutputReceipt(toolResult.content) }
          : {}),
        ...(images.attachments ? { attachments: images.attachments } : {}),
        ...(claudeArtifact ? { claudeArtifact } : {}),
      });
    }
    return;
  }

  if (message.type === 'auth_status' && message.error) {
    publish({
      eventId: crypto.randomUUID(),
      provider,
      threadId: record.session.threadId,
      createdAt,
      method: 'runtime.warning',
      severity: 'warning',
      message: message.error,
    });
  }
}

/** #6859: the call no longer blocks its turn, so a steer need not move it. */
function markClaudeToolCallBackgrounded(
  record: ClaudeMessageState,
  toolCallId: string | undefined,
): void {
  const call = toolCallId && record.activeToolCalls?.get(toolCallId);
  if (call) call.backgrounded = true;
}

interface ClaudeActiveToolCall {
  toolName: string;
  turnId?: string;
  /** #6859: when the call was seen, and whether it blocks its turn. */
  startedAtMs?: number;
  backgrounded?: true;
  /** Claude registered it as a task, so it can be moved now. */
  registeredAsTask?: true;
  /**
   * station#1558 (fix round, H1): a terminal `tool.completed` has already
   * been published for this call id by a path that does NOT remove the entry
   * — today only `settleClaudeTask`, whose Task terminal arrives before (and
   * independently of) the `tool_result` the entry is still waiting for.
   * The session-end settle skips these: publishing `unresolved` for a call
   * the engine already reported as succeeded would contradict it.
   */
  terminalPublished?: true;
}

/**
 * station#1558: what a reader is told about a `tool_use` that was still open
 * when its SESSION ended. Retained under the Claude name for this adapter's
 * own consumers; station#1569 (item 4) moved the sentence itself to
 * `unresolved-tool-output.ts` once three more adapters had to say the same
 * thing (see that module).
 */
export const CLAUDE_UNRESOLVED_TOOL_OUTPUT = UNRESOLVED_TOOL_OUTPUT;

/**
 * Settle every `tool_use` still tracked in `record.activeToolCalls` as
 * `status: 'unresolved'` (station#1558).
 *
 * Called ONLY when the SESSION ends — `stopSession`, and the end of
 * `consumeMessages` (the SDK iterator finishing or throwing, i.e. the
 * `claude` process exiting). Never on a turn ending: `activeToolCalls`
 * deliberately outlives its turn so a backgrounded `Task`'s legitimately
 * late `tool_result` still settles the real call (see that field's
 * docblock), and settling at a turn boundary would fabricate a non-outcome
 * for a call that is still perfectly capable of producing a real one.
 *
 * Each entry is settled on the turn that ISSUED it (`tracked.turnId`), not
 * on whichever turn was active last — the same rule the real `tool_result`
 * path follows. The map is cleared before publishing, so a session that ends
 * through both paths settles each call exactly once and never touches an
 * entry that was already settled by its own result or by the SDK's deferral
 * report (both remove the entry) — nor one whose terminal a settled Task
 * already published (`terminalPublished`, skipped below).
 */
export function settleUnresolvedClaudeToolCalls({
  provider,
  record,
  publish,
  createdAt,
}: {
  provider: ProviderSession['provider'];
  record: ClaudeMessageState;
  publish: (event: CanonicalRuntimeEvent) => void;
  createdAt?: string;
}): void {
  const open = record.activeToolCalls;
  if (!open || open.size === 0) return;
  const settledAt = createdAt ?? new Date().toISOString();
  const entries = [...open];
  open.clear();
  // station#1569 (item 1): remember what was settled. `stopSession`'s grace
  // can elapse while the SDK still holds a queued `tool_result`, and the
  // replay guard used to drop it — leaving `unresolved` standing over a
  // result Station had actually received. See `settledToolCalls`.
  const settled = (record.settledToolCalls ??= new Map());
  for (const [toolCallId, tracked] of entries) {
    settled.set(toolCallId, tracked);
    // station#1558 (fix round, H1): a call whose terminal was already
    // published (a settled backgrounded Task) is not unresolved — its outcome
    // was reported, only its `tool_result` never came back. Publishing
    // `unresolved` here would contradict that outcome with a second terminal.
    if (tracked.terminalPublished) continue;
    publish({
      eventId: crypto.randomUUID(),
      provider,
      threadId: record.session.threadId,
      createdAt: settledAt,
      ...(tracked.turnId !== undefined ? { turnId: tracked.turnId } : {}),
      itemId: toolCallId,
      method: 'tool.completed',
      toolCallId,
      toolName: tracked.toolName,
      status: 'unresolved',
      output: CLAUDE_UNRESOLVED_TOOL_OUTPUT,
    });
  }
}

/**
 * Session end: every task still in `record.activeTasks` published a
 * `tool.started` whose terminal the engine can no longer send, so its call
 * settles `unresolved` here.
 *
 * `settleUnresolvedClaudeToolCalls` cannot cover this alone: a backgrounded
 * agent that settled (its `tool_use` marked `terminalPublished`) and was then
 * woken again by its own background command's notification re-opens the SAME
 * call through a new `task_started`. That call's card was left running for
 * good when the engine stopped. Runs before `settleUnresolvedClaudeToolCalls`
 * and marks the call `terminalPublished`, so each call settles once.
 *
 * The entries stay in `activeTasks`: a terminal the SDK still drains after a
 * stop's grace settles the real outcome through `settleClaudeTask`, as it
 * already corrects an `unresolved` tool call.
 */
export function settleOpenClaudeTasks({
  provider,
  record,
  publish,
  createdAt,
}: {
  provider: ProviderSession['provider'];
  record: ClaudeMessageState;
  publish: (event: CanonicalRuntimeEvent) => void;
  createdAt?: string;
}): void {
  const open = record.activeTasks;
  if (!open || open.size === 0) return;
  const settledAt = createdAt ?? new Date().toISOString();
  const published = new Set<string>();
  for (const task of open.values()) {
    if (task.unresolvedPublished) continue;
    task.unresolvedPublished = true;
    if (published.has(task.toolCallId)) continue;
    published.add(task.toolCallId);
    const trackedCall = record.activeToolCalls?.get(task.toolCallId);
    if (trackedCall) trackedCall.terminalPublished = true;
    publish({
      eventId: crypto.randomUUID(),
      provider,
      threadId: record.session.threadId,
      createdAt: settledAt,
      ...(task.turnId !== undefined ? { turnId: task.turnId } : {}),
      itemId: task.toolCallId,
      method: 'tool.completed',
      toolCallId: task.toolCallId,
      toolName: task.toolName,
      status: 'unresolved',
      output: CLAUDE_UNRESOLVED_TOOL_OUTPUT,
    });
  }
}

/**
 * #2309/#2324: stream events that mean the model is producing a reply.
 * `ping`, `message_delta` and `message_stop` do not begin one.
 */
const CLAUDE_REPLY_STREAM_EVENTS: ReadonlySet<unknown> = new Set([
  'message_start',
  'content_block_start',
  'content_block_delta',
]);

function claudeTaskToolName(message: {
  subagent_type?: string;
  task_type?: string;
  workflow_name?: string;
}): string {
  if (message.subagent_type) return `Task (${message.subagent_type})`;
  if (message.task_type === 'local_workflow' && message.workflow_name) {
    return `Workflow (${message.workflow_name})`;
  }
  return 'Task';
}

/**
 * Map SDK task statuses (both `task_notification.status` and
 * `task_updated.patch.status`) to canonical `tool.completed` statuses.
 * Returns undefined for non-terminal or unknown values so callers can
 * treat SDK/CLI version skew as a no-op.
 */
function mapClaudeTaskStatus(
  status: string | undefined,
): 'success' | 'error' | 'cancelled' | undefined {
  switch (status) {
    case 'completed':
      return 'success';
    case 'failed':
      return 'error';
    case 'stopped':
    case 'killed':
      return 'cancelled';
    default:
      return undefined;
  }
}

/**
 * A task's terminal, as the `tool.completed` of the call that spawned it.
 * Its child-work settle is `claude-adapter-child-work.ts`'s; this is only the
 * transcript's tool card.
 */
function settleClaudeTask(params: {
  provider: ProviderSession['provider'];
  record: ClaudeMessageState;
  publish: (event: CanonicalRuntimeEvent) => void;
  createdAt: string;
  task: ClaudeActiveTask;
  status: 'success' | 'error' | 'cancelled';
  summary?: string;
}): void {
  const { provider, record, publish, createdAt, task, status, summary } =
    params;
  record.activeTasks?.delete(task.taskId);
  // station#1558 (fix round, H1): this publishes the call's terminal, but the
  // `tool_use` entry stays — the real `tool_result` can still arrive and is
  // still the authoritative output, and dropping the entry would make the
  // replay guard swallow it. Marking it is what stops the session-end settle
  // from publishing a second, contradicting `unresolved` terminal for a Task
  // that reported success.
  const trackedCall = record.activeToolCalls?.get(task.toolCallId);
  if (trackedCall) trackedCall.terminalPublished = true;
  publish({
    eventId: crypto.randomUUID(),
    provider,
    threadId: record.session.threadId,
    createdAt,
    // #2457: the turn that issued the call, not whichever turn is running
    // when a backgrounded task ends — the same rule the `tool_result` path
    // follows.
    ...(trackedCall?.turnId !== undefined
      ? { turnId: trackedCall.turnId }
      : task.turnId !== undefined
        ? { turnId: task.turnId }
        : {}),
    itemId: task.toolCallId,
    method: 'tool.completed',
    toolCallId: task.toolCallId,
    toolName: task.toolName,
    status,
    output: summary,
    error: status === 'error' ? summary : undefined,
  });
}

const CLAUDE_TOOL_RESULT_OUTPUT_LIMIT = 2000;

/**
 * The images in a `tool_result` — a `Read` of a PNG, an MCP screenshot — as
 * attachments, plus a marker for each one Station would not keep.
 *
 * {@link summarizeClaudeToolResult} keeps only text blocks, so before this an
 * image-only result reached the transcript as a result with no output at all:
 * the model saw a picture and the user saw nothing. Anthropic image blocks
 * carry their bytes as `{source: {type: 'base64', media_type, data}}`; a
 * `url` source names bytes Station never received, so it is reported rather
 * than fetched.
 */
function collectClaudeToolResultImages(content: unknown): {
  attachments?: ChatAttachmentInput[];
  omissions: string[];
} {
  if (!Array.isArray(content)) return { omissions: [] };
  const collector = new ModelImageCollector();
  const omissions: string[] = [];
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    if ((part as { type?: unknown }).type !== 'image') continue;
    const source = (part as { source?: unknown }).source;
    const outcome =
      source &&
      typeof source === 'object' &&
      (source as { type?: unknown }).type === 'base64'
        ? collector.addBase64(
            (source as { media_type?: unknown }).media_type,
            (source as { data?: unknown }).data,
          )
        : ({
            kind: 'omitted',
            marker: '[image not shown: only inline image data can be shown]',
          } as const);
    if (outcome.kind === 'omitted') omissions.push(outcome.marker);
  }
  return { attachments: collector.result(), omissions };
}

/** Append what was dropped to the text a reader already sees. */
function withImageOmissions(
  summary: string | undefined,
  omissions: readonly string[],
): string | undefined {
  // One bounded summary, not a line per image: enough rejected blocks used to
  // push the output past EventStore's ingress ceiling and lose the terminal.
  const omitted = summarizeImageOmissions(omissions);
  if (!omitted) return summary;
  return [summary, omitted].filter(Boolean).join('\n');
}

/**
 * The receipt for the head-slice {@link summarizeClaudeToolResult} performs,
 * or undefined when nothing was dropped (archive#4237).
 *
 * Without this, a consumer of `tool.completed` cannot tell a complete output
 * from the first 2000 characters of a long one — and the command-evidence
 * spool was recording the head slice as a complete output whose "tail" was
 * in fact its beginning. ACP already emits a receipt for the same reason
 * (`acp-tool-update-supervisor.ts`); this brings the Claude path level.
 *
 * `strategy` is `utf8-tail` to match the vocabulary, though this projection
 * keeps the HEAD — the receipt's job is to say bytes were dropped and how
 * many, which is what a reader needs in order not to trust completeness.
 */
export function claudeToolResultOutputReceipt(
  content: unknown,
): ToolOutputReceipt | undefined {
  const summary = summarizeClaudeToolResult(content);
  if (summary === undefined) return undefined;
  const retainedBytes = Buffer.byteLength(summary, 'utf8');
  if (summary.length < CLAUDE_TOOL_RESULT_OUTPUT_LIMIT) return undefined;
  const full = fullClaudeToolResultText(content);
  const omittedBytesAtLeast = Math.max(
    0,
    Buffer.byteLength(full, 'utf8') - retainedBytes,
  );
  if (omittedBytesAtLeast === 0) return undefined;
  return {
    truncated: true,
    reasons: ['bytes'],
    retainedBytes,
    omittedBytesAtLeast,
    omittedUpdates: 0,
    strategy: 'utf8-tail',
    fullOutput: 'unavailable',
  };
}

/** The untruncated text {@link summarizeClaudeToolResult} slices. */
function fullClaudeToolResultText(content: unknown): string {
  // Redacted BEFORE any slice: a head slice of `Screenshot: data:…;base64,…`
  // would otherwise persist the first bytes of the image as text. Both the
  // summary and its receipt measure this redacted text.
  if (typeof content === 'string') return redactInlineData(content);
  if (Array.isArray(content)) {
    return redactInlineData(
      content
        .map((part) =>
          part && typeof part === 'object' && 'text' in part
            ? String((part as { text: unknown }).text)
            : '',
        )
        .filter(Boolean)
        .join('\n'),
    );
  }
  return '';
}

/**
 * The text a Claude tool result shows, head-sliced to
 * `CLAUDE_TOOL_RESULT_OUTPUT_LIMIT`. Shared by the live adapter and the
 * transcript source (`claude-transcript-session-source.ts`), so both redact
 * inline image data before slicing.
 */
export function summarizeClaudeToolResult(
  content: unknown,
): string | undefined {
  if (typeof content === 'string') {
    return fullClaudeToolResultText(content).slice(
      0,
      CLAUDE_TOOL_RESULT_OUTPUT_LIMIT,
    );
  }
  if (Array.isArray(content)) {
    const text = fullClaudeToolResultText(content);
    return text ? text.slice(0, CLAUDE_TOOL_RESULT_OUTPUT_LIMIT) : undefined;
  }
  return undefined;
}

export function mapClaudeSessionState(
  state: 'idle' | 'running' | 'requires_action',
): 'idle' | 'running' | 'awaiting-approval' {
  if (state === 'requires_action') {
    return 'awaiting-approval';
  }
  return state;
}

/**
 * #2348: how Station settles a permission request the subagent that raised
 * it can no longer be waiting on — the engine reported that subagent ended
 * (`onTaskSettled`). A plain denial of the one call, never the `cancel`
 * mapping's `interrupt: true`, which could abort the parent's turn. The
 * message lets a subagent that is somehow still live ask again.
 */
export function withdrawnSubagentPermissionResult(): PermissionResult {
  return {
    behavior: 'deny',
    message:
      'The permission request was withdrawn before it was answered. Request it again if the call is still needed.',
  };
}

/**
 * #2932: the ask flags the Claude CLI sends on `can_use_tool`
 * (`suppress_always_allow_rule`, `default_to_no`,
 * `requires_user_interaction`). Agent SDK 0.3.278, the one the lockfile
 * resolves, forwards and types `suppressAlwaysAllowRule` and `defaultToNo`
 * but still drops `requires_user_interaction`. The adapter reads that one
 * from the engine's frame and passes it in under the name the other two
 * follow, so an SDK that forwards it needs no change. Each is copied only
 * when it is `true`.
 */
export function claudeAskFlags(options: object): {
  suppressAlwaysAllowRule?: true;
  defaultToNo?: true;
  requiresUserInteraction?: true;
} {
  const record = options as Record<string, unknown>;
  return {
    ...(record.suppressAlwaysAllowRule === true
      ? { suppressAlwaysAllowRule: true }
      : {}),
    ...(record.defaultToNo === true ? { defaultToNo: true } : {}),
    ...(record.requiresUserInteraction === true
      ? { requiresUserInteraction: true }
      : {}),
  };
}

/** Claude Code's sandbox network-access ask; its input is `{host}`. */
const CLAUDE_SANDBOX_NETWORK_TOOL = 'SandboxNetworkAccess';
/**
 * Room for the host in a network title. A longer host keeps its end, where
 * the registrable domain is, behind a leading "…" (#2911's Codex bound).
 */
const MAX_NETWORK_TITLE_HOST_LENGTH = 120;
/**
 * An ASCII host: dot-separated labels of letters, digits, hyphen and
 * underscore (IPv4 and punycode included), or a bracketed IPv6 address.
 * Nothing in it can be invisible or pass for the title's own words.
 */
const NETWORK_TITLE_HOST_SYNTAX =
  /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.?)$/;

/**
 * #2932: the title of a sandbox network ask, which the engine sends with no
 * title of its own: "Allow network access to <host>", so every surface names
 * the host being allowed. The host is engine-supplied text: it is shown only
 * when the RAW value is a plain ASCII host (cut from the left past 120 code
 * points), and otherwise as "an unrecognised host". The syntax check runs
 * before any sanitising, so an invisible or control character in the host
 * (zero-width, bidi, soft hyphen, NUL) cannot be stripped away to show a
 * different host from the one the engine remembers. Undefined for any other
 * tool.
 */
export function claudeSandboxNetworkTitle(
  toolName: string,
  toolInput: Record<string, unknown>,
): string | undefined {
  if (toolName !== CLAUDE_SANDBOX_NETWORK_TOOL) return undefined;
  const host = typeof toolInput.host === 'string' ? toolInput.host : '';
  if (!host.trim()) return 'Allow network access to an unnamed host';
  if (!NETWORK_TITLE_HOST_SYNTAX.test(host))
    return 'Allow network access to an unrecognised host';
  const shown =
    host.length <= MAX_NETWORK_TITLE_HOST_LENGTH
      ? host
      : `\u2026${host.slice(host.length - (MAX_NETWORK_TITLE_HOST_LENGTH - 1))}`;
  return `Allow network access to ${shown}`;
}

/** Bound on engine-supplied request text (`description`, `decisionReason`). */
const MAX_CLAUDE_REQUEST_TEXT_LENGTH = 1000;
/** ANSI CSI and OSC escape sequences, removed whole before sanitising. */
const ANSI_ESCAPE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching terminal escapes is the point.
  /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)?)/g;

/**
 * #2932: engine-supplied request text made one bounded, visible line. The
 * CLI documents that `decision_reason` may carry ANSI escapes, so whole
 * escape sequences are removed first (sanitising alone would drop the ESC
 * and leave `[0m`), then control, format and separator characters. Plain
 * text, such as the escalation-reason literals, is returned unchanged.
 * Undefined when the value is not a string or nothing visible remains.
 */
export function claudeRequestDisplayText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return (
    sanitizeUntrustedDisplayText(
      value.replace(ANSI_ESCAPE, ''),
      MAX_CLAUDE_REQUEST_TEXT_LENGTH,
    ) || undefined
  );
}

/**
 * Map an adapter-level permission decision plus the original `toolInput`
 * and any SDK-proposed `PermissionUpdate` suggestions into the exact
 * `PermissionResult` shape the `@anthropic-ai/claude-agent-sdk` control
 * protocol requires (`sdk.d.ts` `PermissionResult`). Mirrors the ACP
 * adapter's `mapAcpDecisionToOutcome` pattern: pure, exported, and
 * directly unit-testable against the documented SDK contract.
 *
 * `accept`/`acceptForSession` resolve to the `allow` variant and always
 * echo `toolInput` verbatim as `updatedInput` (Station does not expose an
 * input-editing UI in the approval flow). `acceptForSession` additionally
 * forwards `updatedPermissions`, forcing every suggested
 * `PermissionUpdate.destination` to `'session'` regardless of what the SDK
 * proposed, so "for this session" is honest even when the SDK suggested a
 * disk-persisted destination like `'localSettings'`. `decline`/`cancel`
 * resolve to the `deny` variant; `cancel` additionally sets `interrupt`.
 */
export function mapClaudeDecisionToPermissionResult(
  decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
  toolInput: Record<string, unknown>,
  suggestions: PermissionUpdate[] | undefined,
): PermissionResult {
  if (decision === 'accept' || decision === 'acceptForSession') {
    return {
      behavior: 'allow',
      updatedInput: toolInput,
      updatedPermissions:
        decision === 'acceptForSession'
          ? suggestions?.map((update) => ({
              ...update,
              destination: 'session',
            }))
          : undefined,
    };
  }

  if (decision === 'decline') {
    return {
      behavior: 'deny',
      message: 'User declined the permission request.',
    };
  }

  return {
    behavior: 'deny',
    message: 'User cancelled the permission request.',
    interrupt: true,
  };
}

const MAX_TOOL_TITLE_CHARS = 80;

/**
 * Claude Code's own display names for this message's tool calls
 * (`tool_use_meta`: `display_name` and `server_display_name`, sent for
 * claude.ai connectors), by tool-use id. Engine text, so each is shown in its
 * display form and bounded; a malformed entry is skipped.
 */
function claudeToolUseTitles(
  message: unknown,
): ReadonlyMap<string, { toolTitle?: string; toolServerTitle?: string }> {
  const titles = new Map<
    string,
    { toolTitle?: string; toolServerTitle?: string }
  >();
  const meta =
    message && typeof message === 'object'
      ? Reflect.get(message, 'tool_use_meta')
      : undefined;
  if (!Array.isArray(meta)) return titles;
  const text = (value: unknown) =>
    typeof value === 'string'
      ? sanitizeUntrustedDisplayText(value, MAX_TOOL_TITLE_CHARS) || undefined
      : undefined;
  for (const entry of meta) {
    if (!entry || typeof entry !== 'object') continue;
    const id = Reflect.get(entry, 'id');
    if (typeof id !== 'string' || !id) continue;
    const toolTitle = text(Reflect.get(entry, 'display_name'));
    const toolServerTitle = text(Reflect.get(entry, 'server_display_name'));
    if (!toolTitle && !toolServerTitle) continue;
    titles.set(id, {
      ...(toolTitle ? { toolTitle } : {}),
      ...(toolServerTitle ? { toolServerTitle } : {}),
    });
  }
  return titles;
}
