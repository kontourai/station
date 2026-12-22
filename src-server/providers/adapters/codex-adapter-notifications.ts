import crypto from 'node:crypto';
import {
  type ProviderRuntimeEvent as CanonicalRuntimeEvent,
  ENGINE_MCP_ERROR_MAX_CHARS,
  ENGINE_MCP_SERVER_NAME_MAX_CHARS,
  type ProviderRuntimeErrorEvent,
} from '@kontourai/station-contracts/runtime-events';
import { redactSecrets } from '@kontourai/station-shared/redaction';
import {
  isCodexWebSearchCompletion,
  markNativeWebRead,
} from '../../services/plugins/native-web-read-marks.js';
import { adapterTurnDuration, providerOps } from '../../telemetry/metrics.js';
import { providerFailure } from '../provider-failure.js';
import { projectBoundedToolOutput } from '../tool-output-projection.js';
import {
  observeCodexSubagentItem,
  observeCodexThreadStarted,
} from './codex-adapter-child-work.js';
import {
  codexResumeCursor,
  deriveHostToolOutputAndImages,
  deriveToolArguments,
  deriveToolName,
  deriveToolOutputAndImages,
  extractString,
  extractTokenFigure,
  extractToolError,
  extractToolStatus,
  hostImageReadTimedOut,
  isRecord,
  mapSessionStatus,
  mapThreadStatusToState,
  mapToolCompletionStatus,
  mapTurnFinishReason,
  needsHostImageRead,
} from './codex-adapter-events.js';
import {
  type CodexSessionRecord,
  codexTurnAlreadyTerminal,
  markCodexTurnTerminal,
} from './codex-adapter-types.js';
import { mapCodexApprovalReviewer } from './codex-approval-mode.js';
import {
  codexUsageLimitDetails,
  observeCodexRateLimits,
} from './codex-usage-limit.js';
import { UNRESOLVED_TOOL_OUTPUT } from './unresolved-tool-output.js';

const CODEX_WARNING_LINE_MAX_CHARS = 1024;
const KEY_MATERIAL = /[A-Za-z0-9+/=]{16,}/g;
const PADDED_BODY_LINE = /^[A-Za-z0-9+/]+={1,2}$/;

const ESC = String.fromCharCode(0x1b);
/** CSI and two-character escape sequences (colour, cursor), as terminals emit them. */
const ANSI_ESCAPE_SEQUENCE = new RegExp(
  `${ESC}(?:\\[[0-?]*[ -/]*[@-~]|[@-_][0-?]*[ -/]*[@-~])`,
  'g',
);
/** Remaining C0 controls except tab. */
const CONTROL_CHARACTERS = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(8)}${String.fromCharCode(11)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`,
  'g',
);

/** A warning line without escapes or controls. */
function plainLine(line: string): string {
  return line
    .replace(ANSI_ESCAPE_SEQUENCE, '')
    .replace(CONTROL_CHARACTERS, '')
    .trim();
}

/** One warning line as Station keeps it: no escapes, redacted, bounded; empty when blank. */
function cleanCodexDiagnosticLine(line: string): string {
  return boundedLine(plainLine(line));
}

/** A plain line redacted, then cut to the kept length. */
function boundedLine(plain: string): string {
  if (!plain) return '';
  const redacted = redactSecrets(plain);
  if (/-----BEGIN|-----END/.test(plain) || PADDED_BODY_LINE.test(plain))
    return '';
  const safe = redacted.replace(/\S+/g, (token) => {
    if (
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(token) ||
      (!/^[A-Za-z0-9+/=]+$/.test(token) &&
        (/^(?:\/|\.\/)/.test(token) ||
          /\/[^\s/]+\.[A-Za-z0-9]+(?::\d+)?$/.test(token)))
    )
      return token;
    return token.replace(KEY_MATERIAL, '[REDACTED]');
  });
  return safe.length > CODEX_WARNING_LINE_MAX_CHARS
    ? `${safe.slice(0, CODEX_WARNING_LINE_MAX_CHARS)}…`
    : safe;
}

/** A `configWarning` text as published: one bounded, redacted, plain line each. */
function boundedConfigWarningText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value
    .split(/\r?\n/)
    .map(cleanCodexDiagnosticLine)
    .filter(Boolean)
    .join('\n');
  return text || undefined;
}

/**
 * station#1569 (item 4): settle every tool item still open when the SESSION
 * ends as `tool.completed` status `'unresolved'` — the terminal the Claude
 * adapter publishes for the same moment
 * (`settleUnresolvedClaudeToolCalls`).
 *
 * Until this existed, a `tool.started` whose completion never arrived got no
 * terminal at all: `publishOrphanedTurnFailure` closes the orphaned TURN with
 * a `runtime.error`, which tells a reader the turn ended badly but leaves
 * every individual tool row of that turn running forever.
 *
 * Called ONLY at session end (`codex-adapter-transport.ts`, all four
 * `session.exited` sites), never at a turn boundary, and always BEFORE the
 * exit event — `session.exited` closes a still-running card client-side
 * (`background-tasks-store.ts`), and a card closed as "Stopped" no longer
 * accepts the honest terminal. The map is cleared before publishing, so a
 * session that reaches two of those sites settles each call exactly once.
 *
 * Each entry lands on the turn that ISSUED it, read from the entry itself.
 */
export function settleUnresolvedCodexToolCalls({
  record,
  nowIso,
  publish,
}: {
  record: CodexSessionRecord;
  nowIso: string;
  publish: (event: CanonicalRuntimeEvent) => void;
}): void {
  if (record.openToolCalls.size === 0) return;
  const entries = [...record.openToolCalls];
  record.openToolCalls.clear();
  for (const [itemId, { toolName, turnId }] of entries) {
    publish({
      eventId: crypto.randomUUID(),
      provider: 'codex',
      threadId: record.externalThreadId,
      createdAt: nowIso,
      method: 'tool.completed',
      turnId,
      itemId,
      toolCallId: itemId,
      toolName,
      status: 'unresolved',
      output: UNRESOLVED_TOOL_OUTPUT,
    });
  }
}

interface CodexAdapterNotification {
  method: string;
  params?: unknown;
}

interface HandleCodexNotificationOptions {
  notification: CodexAdapterNotification;
  nowIso: () => string;
  publish: (event: CanonicalRuntimeEvent) => void;
  record?: CodexSessionRecord;
  onBoundCallEnd?: (turnId: string, callId?: string) => void;
  onQuotaUpdate?: (record: CodexSessionRecord, payload: unknown) => void;
}

function codexInterruptedTurnIsTerminal(
  record: CodexSessionRecord,
  turnId: string,
): boolean {
  return (
    record.cancelledBoundTurns?.has(turnId) === true &&
    codexTurnAlreadyTerminal(record, turnId)
  );
}

/**
 * Handles one notification. Returns a promise only when handling had to wait
 * on I/O (an image read from the host); the transport holds every later
 * notification for the same session behind it, so the tool's terminal is
 * never published after the turn that contains it.
 */
/** A turn that ended writes no more: drops what was kept to assemble it. */
export function retireCodexTurnOutput(
  record: CodexSessionRecord,
  turnId: string,
): void {
  record.turnOutput.delete(turnId);
  record.turnOutputItemId?.delete(turnId);
  record.turnFinalMessageStart?.delete(turnId);
  if (record.openAgentMessage?.turnId === turnId)
    record.openAgentMessage = undefined;
  if (record.retriedTurn?.turnId === turnId) record.retriedTurn = undefined;
}

export function handleCodexNotification(
  options: HandleCodexNotificationOptions,
): Promise<void> | undefined {
  const { notification, nowIso, publish, record, onQuotaUpdate } = options;
  if (!record) {
    return;
  }

  switch (notification.method) {
    case 'thread/settings/updated': {
      const payload = notification.params;
      if (
        record.stopped ||
        !record.codexThreadId ||
        !isRecord(payload) ||
        payload.threadId !== record.codexThreadId ||
        !isRecord(payload.threadSettings) ||
        !Object.hasOwn(payload.threadSettings, 'approvalsReviewer')
      )
        return;
      const reviewer = mapCodexApprovalReviewer(
        payload.threadSettings.approvalsReviewer,
      );
      if (record.reportedApprovalReviewer === reviewer) return;
      record.reportedApprovalReviewer = reviewer;
      publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso(),
        method: 'session.approval-reviewer-observed',
        reviewer,
      });
      return;
    }
    case 'thread/status/changed': {
      if (!isRecord(notification.params)) return;
      const nextState = mapThreadStatusToState(notification.params.status);
      if (record.lastSessionState === nextState) return;
      const previousState = record.lastSessionState;
      record.lastSessionState = nextState;
      record.session = {
        ...record.session,
        status: mapSessionStatus(nextState),
        updatedAt: nowIso(),
      };
      publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso(),
        method: 'session.state-changed',
        sessionId: record.externalThreadId,
        from:
          previousState === 'running'
            ? 'running'
            : previousState === 'errored'
              ? 'errored'
              : 'idle',
        to:
          nextState === 'running'
            ? 'running'
            : nextState === 'errored'
              ? 'errored'
              : 'idle',
      });
      return;
    }
    case 'item/agentMessage/delta': {
      if (!isRecord(notification.params)) return;
      const turnId = extractString(notification.params.turnId);
      const itemId = extractString(notification.params.itemId);
      const delta = extractString(notification.params.delta);
      if (
        !turnId ||
        !itemId ||
        !delta ||
        codexInterruptedTurnIsTerminal(record, turnId)
      )
        return;
      writeCodexText(record, turnId, itemId, delta, nowIso, publish);
      return;
    }
    case 'item/reasoning/textDelta': {
      if (!isRecord(notification.params)) return;
      const turnId = extractString(notification.params.turnId);
      const itemId = extractString(notification.params.itemId);
      const delta = extractString(notification.params.delta);
      if (
        !turnId ||
        !itemId ||
        !delta ||
        codexInterruptedTurnIsTerminal(record, turnId)
      )
        return;
      publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso(),
        method: 'content.reasoning-delta',
        turnId,
        itemId,
        delta,
      });
      return;
    }
    case 'thread/tokenUsage/updated': {
      if (record.withholdCumulativeUsage) {
        if (!record.cumulativeUsageWithheldWarningPublished) {
          record.cumulativeUsageWithheldWarningPublished = true;
          publish({
            eventId: crypto.randomUUID(),
            provider: 'codex',
            threadId: record.externalThreadId,
            createdAt: nowIso(),
            method: 'runtime.warning',
            severity: 'warning',
            code: 'codex-inherited-usage-withheld',
            message:
              'Codex usage is unavailable for this continuation because the provider counter includes inherited source history.',
          });
        }
        return;
      }
      if (
        !isRecord(notification.params) ||
        !isRecord(notification.params.tokenUsage)
      ) {
        return;
      }
      const usage = isRecord(notification.params.tokenUsage.total)
        ? notification.params.tokenUsage.total
        : notification.params.tokenUsage;
      publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso(),
        method: 'token-usage.updated',
        turnId: extractString(notification.params.turnId) ?? undefined,
        promptTokens: extractTokenFigure(usage.inputTokens) ?? undefined,
        completionTokens: extractTokenFigure(usage.outputTokens) ?? undefined,
        totalTokens: extractTokenFigure(usage.totalTokens) ?? undefined,
        cacheReadTokens:
          extractTokenFigure(usage.cachedInputTokens) ?? undefined,
      });
      return;
    }
    case 'thread/started': {
      // #2458: a thread a subagent spawn created registers as child work;
      // the session's own thread start maps to nothing here.
      observeCodexThreadStarted(
        { record, nowIso, publish },
        notification.params,
      );
      return;
    }
    case 'model/rerouted': {
      // v2 `ModelReroutedNotification` (codex 0.167 app-server schema).
      const reroute = codexModelReroute(record, notification.params);
      if (!reroute) return;
      publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso(),
        method: 'model.rerouted',
        ...reroute,
      });
      return;
    }
    case 'mcpServer/startupStatus/updated': {
      // v2 `McpServerStatusUpdatedNotification`: one server per notice.
      const server = codexMcpServerStatus(record, notification.params);
      if (!server) return;
      publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso(),
        method: 'engine-mcp.status',
        servers: [server],
        complete: false,
      });
      return;
    }
    case 'account/rateLimits/updated': {
      // #3157: the reset a usage-limit failure resumes at.
      observeCodexRateLimits(record, notification.params);
      onQuotaUpdate?.(record, notification.params);
      return;
    }
    case 'item/started': {
      observeCodexItemAfterRetry(record, notification.params);
      handleCodexItemStarted(record, notification.params, nowIso, publish);
      return;
    }
    case 'item/completed': {
      // #4828: a web search or page open marks the conversation as having
      // read content written by others.
      if (isCodexWebSearchCompletion(notification))
        markNativeWebRead([record.externalThreadId]);
      return handleCodexItemCompleted(
        record,
        notification.params,
        nowIso,
        publish,
        options.onBoundCallEnd,
      );
    }
    case 'item/commandExecution/outputDelta':
    case 'item/fileChange/outputDelta':
    case 'item/mcpToolCall/progress': {
      if (!isRecord(notification.params)) return;
      const turnId = extractString(notification.params.turnId);
      const itemId = extractString(notification.params.itemId);
      const message =
        extractString(notification.params.delta) ??
        extractString(notification.params.message);
      if (!turnId || !itemId || !message) return;
      const preview = projectBoundedToolOutput(message);
      publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso(),
        method: 'tool.progress',
        turnId,
        itemId,
        toolCallId: itemId,
        message: preview.value as string,
        ...(preview.receipt ? { outputReceipt: preview.receipt } : {}),
      });
      return;
    }
    case 'turn/completed': {
      if (
        !isRecord(notification.params) ||
        !isRecord(notification.params.turn)
      ) {
        return;
      }
      const turn = notification.params.turn;
      const turnId = extractString(turn.id);
      if (!turnId) return;
      const alreadyTerminal = codexInterruptedTurnIsTerminal(record, turnId);
      const active = turnId === record.activeTurnId;
      // An acknowledged Stop already emitted the terminal but still needs
      // the engine's final cursor. A newer turn owns its own session state.
      const ownsSettlement =
        active ||
        (record.activeTurnId === undefined &&
          (!alreadyTerminal || record.terminalPublishedForTurnId === turnId));
      if (alreadyTerminal && !ownsSettlement) return;
      const outputText = record.turnOutput.get(turnId);
      const finalMessageStart = record.turnFinalMessageStart?.get(turnId);
      retireCodexTurnOutput(record, turnId);
      if (active) {
        if (record.activeTurnStartedAt) {
          adapterTurnDuration.record(Date.now() - record.activeTurnStartedAt, {
            provider: 'codex',
          });
        }
        record.activeTurnId = undefined;
        record.activeTurnStartedAt = undefined;
      }
      if (ownsSettlement) {
        record.session = {
          ...record.session,
          status: 'ready',
          updatedAt: nowIso(),
          resumeCursor: codexResumeCursor(
            record.codexThreadId,
            record.session.resumeCursor,
            turnId,
          ),
        };
      }
      if (alreadyTerminal) return;
      options.onBoundCallEnd?.(turnId);
      markCodexTurnTerminal(record, turnId);
      // archive#3442: Codex reports a genuinely failed turn (e.g. a
      // usage-limit or context-window exhaustion mid-turn) through the SAME
      // `turn/completed` notification as a success — `turn.status` is the
      // real signal (app-server protocol: completed | interrupted | failed |
      // inProgress), with `turn.error` populated only when it is `failed`.
      // Publishing this as `turn.completed` (as this branch used to,
      // unconditionally, via `mapTurnFinishReason` collapsing `failed` into
      // `'other'`) discarded the one structured sighting of the failure and
      // folded the session lifecycle to 'completed' — the projector only
      // ever derives 'failed' from a `runtime.error` event. Publish that
      // instead, mirroring the `case 'error'` notification below.
      if (turn.status === 'failed') {
        const turnError = isRecord(turn.error) ? turn.error : undefined;
        const codexErrorInfo = extractString(turnError?.codexErrorInfo);
        const usageLimit = codexUsageLimitDetails(record, codexErrorInfo);
        publish({
          eventId: crypto.randomUUID(),
          provider: 'codex',
          threadId: record.externalThreadId,
          createdAt: nowIso(),
          method: 'runtime.error',
          ...providerFailure(
            usageLimit ? 'quota_exhausted' : 'provider_error',
            'failed',
            usageLimit?.resetAt,
          ),
          severity: 'error',
          turnId,
          message: extractString(turnError?.message) ?? 'Codex turn failed.',
          // archive#3451 finding 3: `turn.status === 'failed'` is codex's own
          // final word on this turn — the opposite of the `'error'`
          // notification's `willRetry` signal below, so `retriable: false`
          // is a real fact, not a guess. `code` is a plain passthrough of
          // `codexErrorInfo` when codex hands us one (already captured into
          // `details` below); nothing here invents a classification the data
          // does not support.
          retriable: false,
          ...(codexErrorInfo ? { code: codexErrorInfo } : {}),
          details: {
            additionalDetails: extractString(turnError?.additionalDetails),
            codexErrorInfo: turnError?.codexErrorInfo,
            ...usageLimit,
          },
        } satisfies ProviderRuntimeErrorEvent);
        providerOps.add(1, {
          operation: 'adapter-turn-complete',
          provider: 'codex',
        });
        return;
      }
      publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso(),
        method: 'turn.completed',
        turnId,
        finishReason: mapTurnFinishReason(turn.status),
        outputText,
        ...(finalMessageStart ? { finalMessageStart } : {}),
      });
      providerOps.add(1, {
        operation: 'adapter-turn-complete',
        provider: 'codex',
      });
      return;
    }
    case 'configWarning': {
      // Codex's own warning about its configuration (an untrusted project
      // folder, a key it ignored), sent once on stdout. It is also printed
      // to stderr, which is withheld, so this is the one user-facing copy.
      if (!isRecord(notification.params)) return;
      const summary = boundedConfigWarningText(notification.params.summary);
      if (!summary) return;
      const details = boundedConfigWarningText(notification.params.details);
      const path = boundedConfigWarningText(notification.params.path);
      publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso(),
        method: 'runtime.warning',
        severity: 'warning',
        code: 'codex-config-warning',
        message: summary,
        ...(details || path
          ? {
              details: {
                ...(details ? { details } : {}),
                ...(path ? { path } : {}),
              },
            }
          : {}),
      });
      return;
    }
    case 'error': {
      if (
        !isRecord(notification.params) ||
        !isRecord(notification.params.error)
      ) {
        return;
      }
      const errorTurnId = extractString(notification.params.turnId);
      if (errorTurnId && codexInterruptedTurnIsTerminal(record, errorTurnId))
        return;
      const willRetry = Boolean(notification.params.willRetry);
      if (willRetry && errorTurnId)
        record.retriedTurn = { turnId: errorTurnId, written: new Set() };
      if (willRetry && record.openAgentMessage?.turnId === errorTurnId)
        record.openAgentMessage.abandoned = true;
      // archive#3451 finding B2: when `willRetry` is falsy this event IS a
      // genuine terminal for the turn it names — every consumer downstream
      // (the lifecycle fold, the stall watchdog, the trackEngineTurn
      // telemetry gate, turn-checkpoint-capture's settle capture) already
      // treats a non-deferred `runtime.error` as closing it. Before this fix
      // nothing here recorded that fact, so the record still held the turn
      // as unresolved: a later stop or exit would then synthesize a SECOND
      // terminal via `publishOrphanedTurnFailure`, double-counting
      // `trackEngineTurn`, double-firing checkpoint capture's settle, and —
      // worse — letting that synthesized event's generic message overwrite
      // `blockedReason` and erase the real cause this notification just
      // reported.
      if (errorTurnId && !willRetry) {
        options.onBoundCallEnd?.(errorTurnId);
        markCodexTurnTerminal(record, errorTurnId);
        retireCodexTurnOutput(record, errorTurnId);
      }
      // #3157: the same usage-limit facts the turn's failed `turn/completed`
      // carries, so both terminals arm one recovery and hold the queue.
      const usageLimit = willRetry
        ? undefined
        : codexUsageLimitDetails(
            record,
            extractString(notification.params.error.codexErrorInfo),
          );
      publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso(),
        method: 'runtime.error',
        ...providerFailure(
          usageLimit ? 'quota_exhausted' : 'provider_error',
          'failed',
          usageLimit?.resetAt,
        ),
        severity: 'error',
        turnId: errorTurnId ?? undefined,
        message:
          extractString(notification.params.error.message) ??
          'Codex runtime error',
        retriable: willRetry,
        details: {
          additionalDetails: extractString(
            notification.params.error.additionalDetails,
          ),
          ...usageLimit,
        },
      } satisfies ProviderRuntimeErrorEvent);
      return;
    }
    default:
      return;
  }
}

/** A Codex model id: one token, at most 200 characters. */
const CODEX_MODEL_ID = /^[A-Za-z0-9._:/@-]{1,200}$/;
const CODEX_MCP_SERVER_NAME_MAX_CHARS = ENGINE_MCP_SERVER_NAME_MAX_CHARS;
const CODEX_MCP_ERROR_MAX_CHARS = ENGINE_MCP_ERROR_MAX_CHARS;

/**
 * `model/rerouted` → `model.rerouted`. Codex names the turn and thread it
 * rerouted; a thread other than the session's own is a subagent's, so the
 * reroute is attributed to that child. The only reason Codex 0.167 defines
 * (`highRiskCyberActivity`) is neither a refusal nor an availability
 * fallback, so it reads `other`. Codex does not say the new model sticks,
 * so the scope is `turn` and the session's model is left as it was.
 */
function codexModelReroute(
  record: CodexSessionRecord,
  params: unknown,
): Pick<
  Extract<CanonicalRuntimeEvent, { method: 'model.rerouted' }>,
  'fromModel' | 'toModel' | 'trigger' | 'scope' | 'childWorkId' | 'turnId'
> | null {
  if (!isRecord(params)) return null;
  const fromModel = extractString(params.fromModel);
  const toModel = extractString(params.toModel);
  if (
    !fromModel ||
    !toModel ||
    !CODEX_MODEL_ID.test(fromModel) ||
    !CODEX_MODEL_ID.test(toModel)
  )
    return null;
  const threadId = extractString(params.threadId);
  const childWorkId =
    threadId && threadId !== record.codexThreadId ? threadId : undefined;
  const turnId = extractString(params.turnId);
  return {
    fromModel,
    toModel,
    trigger: 'other',
    scope: 'turn',
    ...(childWorkId ? { childWorkId } : {}),
    ...(turnId && !childWorkId ? { turnId } : {}),
  };
}

const CODEX_MCP_STATES: Readonly<
  Record<string, 'starting' | 'ready' | 'failed'>
> = {
  starting: 'starting',
  ready: 'ready',
  failed: 'failed',
  cancelled: 'failed',
};

/**
 * `mcpServer/startupStatus/updated` → one `engine-mcp.status` server. A
 * `reauthenticationRequired` failure reads `needs-auth`; a cancelled start
 * reads `failed`. A notice naming another thread is not this session's.
 * Codex reads its MCP servers from its own config (Station's passthrough
 * included), so the scope is `engine-config`.
 */
function codexMcpServerStatus(
  record: CodexSessionRecord,
  params: unknown,
):
  | Extract<
      CanonicalRuntimeEvent,
      { method: 'engine-mcp.status' }
    >['servers'][number]
  | null {
  if (!isRecord(params)) return null;
  const threadId = extractString(params.threadId);
  if (threadId && threadId !== record.codexThreadId) return null;
  const name = boundedLine(plainLine(extractString(params.name) ?? ''));
  if (!name || name.length > CODEX_MCP_SERVER_NAME_MAX_CHARS) return null;
  const status = extractString(params.status);
  const reported = status ? CODEX_MCP_STATES[status] : undefined;
  if (!reported) return null;
  const state =
    reported === 'failed' && params.failureReason === 'reauthenticationRequired'
      ? 'needs-auth'
      : reported;
  const rawError = extractString(params.error);
  const error = rawError
    ? boundedLine(plainLine(rawError)).slice(0, CODEX_MCP_ERROR_MAX_CHARS)
    : status === 'cancelled'
      ? 'Startup cancelled'
      : '';
  return {
    name,
    state,
    ...(error ? { error } : {}),
    scope: 'engine-config',
  };
}

/** Adds assistant text to the turn: its output so far and its next delta. */
function writeCodexText(
  record: CodexSessionRecord,
  turnId: string,
  itemId: string,
  delta: string,
  nowIso: () => string,
  publish: (event: CanonicalRuntimeEvent) => void,
): void {
  const open = record.openAgentMessage;
  if (open?.itemId !== itemId || open.restarted)
    discardAbandonedCodexText(record, turnId, nowIso, publish);
  // The same item writing on was not abandoned after all.
  else delete open.abandoned;
  const priorOutput = record.turnOutput.get(turnId) ?? '';
  if (record.openAgentMessage?.itemId !== itemId)
    record.openAgentMessage = { turnId, itemId, start: priorOutput.length };
  record.turnOutputItemId ??= new Map();
  // A new agent message after text from an earlier one opens a new
  // paragraph. The break rides IN the delta, so the live fold, the
  // durable replay, and `outputText` below all see the same bytes — the
  // terminal's prefix reconciliation compares them verbatim.
  const separator =
    priorOutput.length > 0 &&
    record.turnOutputItemId.get(turnId) !== itemId &&
    !/\n\n$/.test(priorOutput)
      ? '\n\n'
      : '';
  if (
    priorOutput.length > 0 &&
    record.turnOutputItemId.get(turnId) !== itemId
  ) {
    record.turnFinalMessageStart ??= new Map();
    record.turnFinalMessageStart.set(
      turnId,
      priorOutput.length + separator.length,
    );
  }
  record.turnOutputItemId.set(turnId, itemId);
  if (record.retriedTurn?.turnId === turnId)
    record.retriedTurn.written.add(itemId);
  const text = `${separator}${delta}`;
  if (
    record.openAgentMessage &&
    record.openAgentMessage.textStart === undefined
  )
    record.openAgentMessage.textStart = priorOutput.length + separator.length;
  record.turnOutput.set(turnId, `${priorOutput}${text}`);
  publish({
    eventId: crypto.randomUUID(),
    provider: 'codex',
    threadId: record.externalThreadId,
    createdAt: nowIso(),
    method: 'content.text-delta',
    turnId,
    itemId,
    delta: text,
  });
}

/** #6860: takes back a half-written message that its retry is replacing. */
function discardAbandonedCodexText(
  record: CodexSessionRecord,
  turnId: string,
  nowIso: () => string,
  publish: (event: CanonicalRuntimeEvent) => void,
): void {
  const open = record.openAgentMessage;
  if (!open?.abandoned || open.turnId !== turnId) return;
  record.openAgentMessage = undefined;
  const output = record.turnOutput.get(turnId) ?? '';
  if (output.length <= open.start) return;
  record.turnOutput.set(turnId, output.slice(0, open.start));
  // Whatever is written next opens its own paragraph, a reused id included.
  record.turnOutputItemId?.delete(turnId);
  record.turnFinalMessageStart?.delete(turnId);
  publish({
    eventId: crypto.randomUUID(),
    provider: 'codex',
    threadId: record.externalThreadId,
    createdAt: nowIso(),
    method: 'content.text-discarded',
    turnId,
    itemId: open.itemId,
  });
}

/**
 * #6860: what a retried turn starts next. Only text replaces the abandoned
 * text, so no start takes it back: a tool, a compaction or an item this build
 * does not know may be all the retry ever does. A steer sent while Codex
 * reconnects changes nothing either.
 */
function observeCodexItemAfterRetry(
  record: CodexSessionRecord,
  params: unknown,
): void {
  if (!record.openAgentMessage || !isRecord(params) || !isRecord(params.item))
    return;
  const turnId = extractString(params.turnId);
  const type = extractString(params.item.type);
  if (!turnId || !type) return;
  const open = record.openAgentMessage;
  if (type === 'userMessage') {
    if (!open.abandoned) record.openAgentMessage = undefined;
  } else if (
    type === 'agentMessage' &&
    open.abandoned &&
    open.itemId === extractString(params.item.id)
  )
    open.restarted = true;
}

function handleCodexItemStarted(
  record: CodexSessionRecord,
  params: unknown,
  nowIso: () => string,
  publish: (event: CanonicalRuntimeEvent) => void,
): void {
  if (!isRecord(params) || !isRecord(params.item)) return;
  const turnId = extractString(params.turnId);
  const itemId = extractString(params.item.id);
  const type = extractString(params.item.type);
  if (!turnId || !itemId || !type) return;
  // #2458: a subagent item is child work, never a tool call.
  if (
    observeCodexSubagentItem(
      { record, nowIso, publish },
      { item: params.item, turnId },
      'started',
      record.codexThreadId,
    )
  ) {
    return;
  }

  const toolName = deriveToolName(params.item);
  if (!toolName) return;
  record.toolNames.set(itemId, toolName);
  record.openToolCalls.set(itemId, { toolName, turnId });
  publish({
    eventId: crypto.randomUUID(),
    provider: 'codex',
    threadId: record.externalThreadId,
    createdAt: nowIso(),
    method: 'tool.started',
    turnId,
    itemId,
    toolCallId: itemId,
    toolName,
    arguments: deriveToolArguments(params.item),
  });
}

function handleCodexItemCompleted(
  record: CodexSessionRecord,
  params: unknown,
  nowIso: () => string,
  publish: (event: CanonicalRuntimeEvent) => void,
  onBoundCallEnd: HandleCodexNotificationOptions['onBoundCallEnd'],
): Promise<void> | undefined {
  if (!isRecord(params) || !isRecord(params.item)) return;
  const turnId = extractString(params.turnId);
  const itemId = extractString(params.item.id);
  if (!turnId || !itemId) return;
  if (params.item.type === 'dynamicToolCall') onBoundCallEnd?.(turnId, itemId);
  // A retry can deliver its message whole, with no deltas.
  const text = extractString(params.item.text);
  const open = record.openAgentMessage;
  if (
    params.item.type === 'agentMessage' &&
    text &&
    record.retriedTurn?.turnId === turnId &&
    !record.retriedTurn.written.has(itemId) &&
    // Streamed before the drop and completed after it: already written.
    (open?.itemId !== itemId || open.restarted) &&
    !codexInterruptedTurnIsTerminal(record, turnId)
  )
    writeCodexText(record, turnId, itemId, text, nowIso, publish);
  else if (
    params.item.type === 'agentMessage' &&
    text &&
    record.retriedTurn?.turnId === turnId &&
    open?.itemId === itemId &&
    open.textStart !== undefined &&
    !codexInterruptedTurnIsTerminal(record, turnId)
  ) {
    // The rest of a message whose last deltas were lost with the stream.
    const received = (record.turnOutput.get(turnId) ?? '').slice(
      open.textStart,
    );
    if (!text.startsWith(received)) {
      // The retry worded it differently: the completed text is the message.
      open.abandoned = true;
      discardAbandonedCodexText(record, turnId, nowIso, publish);
      writeCodexText(record, turnId, itemId, text, nowIso, publish);
    } else if (text.length > received.length)
      writeCodexText(
        record,
        turnId,
        itemId,
        text.slice(received.length),
        nowIso,
        publish,
      );
  }
  // A completed message is part of the reply, whatever happens next.
  if (record.openAgentMessage?.itemId === itemId)
    record.openAgentMessage = undefined;
  // #2458: a subagent item is child work, never a tool call.
  if (
    observeCodexSubagentItem(
      { record, nowIso, publish },
      { item: params.item, turnId },
      'completed',
      record.codexThreadId,
    )
  ) {
    return;
  }
  const item = params.item;
  // An image item may be reported only on completion, with no `item/started`
  // before it. Open its row here so the image still has one to land on; a
  // start that did arrive is not repeated.
  const type = extractString(params.item.type);
  if (
    (type === 'imageView' || type === 'imageGeneration') &&
    !record.toolNames.has(itemId)
  ) {
    handleCodexItemStarted(record, params, nowIso, publish);
  }
  const toolName = record.toolNames.get(itemId);
  if (!toolName || !record.openToolCalls.has(itemId)) return;
  const settle = ({
    output,
    attachments,
  }: ReturnType<typeof deriveToolOutputAndImages>) => {
    // A session that ended while the image was being read has already
    // settled this call as `unresolved` (or is closing); the late read
    // publishes nothing against a closed record.
    if (record.stopped || !record.openToolCalls.has(itemId)) return;
    const preview = projectBoundedToolOutput(output);
    record.openToolCalls.delete(itemId);
    publish({
      eventId: crypto.randomUUID(),
      provider: 'codex',
      threadId: record.externalThreadId,
      createdAt: nowIso(),
      method: 'tool.completed',
      turnId,
      itemId,
      toolCallId: itemId,
      toolName,
      status: mapToolCompletionStatus(extractToolStatus(item)),
      output: preview.value,
      ...(preview.receipt ? { outputReceipt: preview.receipt } : {}),
      error: extractToolError(item),
      ...(attachments ? { attachments } : {}),
    });
  };
  if (!needsHostImageRead(item)) {
    settle(deriveToolOutputAndImages(item));
    return;
  }
  // Only the session's own workspace is readable; with none known, the read
  // is refused and the output says so.
  const cwd = record.session.cwd;
  // The transport may need the terminal NOW (its notification queue hit its
  // bound): this publishes the deadline's own outcome synchronously, and the
  // read's later result is then ignored because the call is no longer open.
  const settleNow = () => settle(hostImageReadTimedOut(item));
  record.settleHostImageReadNow = settleNow;
  return deriveHostToolOutputAndImages(item, {
    roots: typeof cwd === 'string' && cwd.length > 0 ? [cwd] : [],
  })
    .then(settle)
    .finally(() => {
      if (record.settleHostImageReadNow === settleNow) {
        record.settleHostImageReadNow = undefined;
      }
    });
}
