import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import { createInterface } from 'node:readline';
import type { ChildWorkEndedBy } from '@kontourai/station-contracts/child-work';
import {
  ENGINE_MEMORY_EXHAUSTED_CODE,
  WORKLOAD_COMMAND_OOM_KILLED_CODE,
} from '@kontourai/station-contracts/provider';
import type {
  ApprovalStatus,
  ProviderRuntimeEvent as CanonicalRuntimeEvent,
  ProviderRuntimeErrorEvent,
} from '@kontourai/station-contracts/runtime-events';
import {
  type ChildWorkloadNotice,
  type ChildWorkloadOomKill,
  type ChildWorkloadOutcome,
  childWorkloadMemoryExhausted,
  childWorkloadOutcome,
  watchChildWorkloadNotices,
} from '@kontourai/station-shared/child-workload';
import {
  WORKLOAD_COMMAND_OOM_KILLED_TYPE,
  WORKLOAD_TRANSCRIPT_NAMESPACE,
} from '@kontourai/station-shared/extension-transcript-markers';
import {
  toolRequestNeedsPerson,
  toolRequestSessionGrantFromPayload,
} from '@kontourai/station-shared/tool-request-preview';
import type { DestructiveRequestGuard } from '../../security/destructive-request-guard.js';
import {
  assertEngineAllowedByManagedPolicy,
  managedEngineLaunch,
} from '../../security/managed-engine-limits.js';
import {
  engineProgramForLaunch,
  resolveEngineProgram,
} from '../../services/connections/engine-program.js';
import { ensureEngineSpawnTmpDir } from '../../services/infra/engine-spawn-tmpdir.js';
import {
  releaseOwnedChildAfterGroupExit,
  spawnOwnedChild,
} from '../../services/infra/process-utils.js';
import { stampLaunchExit } from '../../services/infra/session-tmpdir.js';
import { raceWithSignal } from '../../utils/bounded-async.js';
import { childProcessEnvironment } from '../../utils/child-process-environment.js';
import { onNdjsonLines } from '../../utils/ndjson-lines.js';
import { findCliBinary, resolveAugmentedPathSync } from '../auth/cli-auth.js';
import { cliInvocation } from '../auth/windows-cli-invocation.js';
import { providerFailure } from '../provider-failure.js';
import { AsyncEventQueue } from '../sessions/async-event-queue.js';
import {
  routeCodexChildNotification,
  settleOpenCodexChildren,
} from './codex-adapter-child-work.js';
import {
  buildApprovalResult,
  codexApprovalOffersSessionWideGrant,
  deriveApprovalToolName,
  extractThreadId,
  hasId,
  hasMethod,
  mapApprovalResolutionStatus,
  mapServerRequestToEvent,
  resolveSessionGrantAutoApproval,
} from './codex-adapter-events.js';
import {
  handleCodexNotification,
  settleUnresolvedCodexToolCalls,
} from './codex-adapter-notifications.js';
import {
  type AwaitingApprovalAcknowledgement,
  type CodexProcessLike,
  type CodexSessionRecord,
  type JsonRpcId,
  markCodexTurnTerminal,
} from './codex-adapter-types.js';
import {
  CODEX_APPROVAL_ACK_WINDOW_MS,
  CODEX_APPROVAL_ACKNOWLEDGEMENT,
  CODEX_DECISION_REPLY_REFUSED_CODE,
  CODEX_DECISION_UNACKNOWLEDGED_CODE,
  jsonRpcIdKey,
  readJsonRpcId,
  refuseCodexApprovalReply,
} from './codex-approval-delivery.js';
import { terminateCodexProcess } from './codex-process-termination.js';
import { CodexRpcError } from './codex-rpc-error.js';
import {
  EngineWorkloadNotices,
  workloadNoticeWarning,
} from './engine-workload-notices.js';

type JsonRpcRequest = {
  id?: JsonRpcId;
  method: string;
  params?: unknown;
};

type JsonRpcResponse = {
  id: JsonRpcId;
  result?: unknown;
  error?: {
    code?: number;
    message?: string;
  };
};

// The app-server process, rather than notification params, is authoritative
// for account-scoped routing. A payload-supplied thread id can name another
// connection and must never redirect an account observation there.
const ACCOUNT_SCOPED_NOTIFICATION_METHODS = new Set([
  'account/rateLimits/updated',
]);

export function createCodexProcess(
  processFactory?: () => CodexProcessLike,
  extraEnv?: Record<string, string>,
  extraArgs?: string[],
  tmpDir?: string,
  binaryPath?: unknown,
): CodexProcessLike {
  // archive#896 wave 2 / archive#1195: `extraEnv`/`extraArgs` only reach the real
  // spawn path — test-double factories are unaffected (they don't take
  // these arguments at all).
  return processFactory
    ? processFactory()
    : spawnCodexProcess(extraEnv, extraArgs, tmpDir, binaryPath);
}

export function createCodexSessionRecord(options: {
  externalThreadId: string;
  process: CodexProcessLike;
  provider: 'codex';
  threadId: string;
  model: string;
  resumeCursor?: unknown;
  nowIso: () => string;
}): CodexSessionRecord {
  const {
    externalThreadId,
    process,
    provider,
    threadId,
    model,
    resumeCursor,
    nowIso,
  } = options;
  return {
    externalThreadId,
    codexThreadId: '',
    process,
    session: {
      provider,
      threadId,
      status: 'connecting',
      model,
      resumeCursor,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    },
    rpcRequestCounter: 0,
    pendingRpcRequests: new Map(),
    turnInvocationIds: new Map(),
    pendingApprovals: new Map(),
    approvedTools: new Set(),
    lastSessionState: 'idle',
    turnOutput: new Map(),
    toolNames: new Map(),
    openToolCalls: new Map(),
    stopped: false,
  };
}

/**
 * The most notifications that ever wait behind a pending host image read.
 * Reaching it settles that read synchronously (as if its deadline passed) and
 * drains the queue in order. The read's own deadline normally drains it long
 * before this.
 *
 * It MUST stay well below `ASYNC_EVENT_QUEUE_DEFAULT_CAPACITY` (4,096), the
 * capacity of the event queue this transport publishes into. A drain pushes
 * every queued notification's events in ONE synchronous run, before the
 * consumer can take any; a drain larger than that queue's free space
 * overflows it, which clears its buffer and rejects the iterator ("Async
 * event queue capacity exceeded."). 1,024 leaves room for the events the
 * consumer has not taken yet plus the rest of the stdout chunk being
 * handled — and a single chunk of JSON-RPC lines holds only a few hundred
 * lines, so the cap is reached across chunks, not within one.
 */
export const MAX_QUEUED_NOTIFICATIONS = 1_024;

export class CodexAdapterTransport {
  private readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  private readonly sessions = new Map<string, CodexSessionRecord>();
  /**
   * #2458 fix round (P1a): codex thread id → record, PER EMITTING PROCESS.
   * Each session runs its own app-server, and a thread id is only meaningful
   * on the process streaming it: two sessions may resume the same codex
   * thread, and a process may stream, as its own child, a thread id another
   * session owns. A single global map let the later registration capture the
   * earlier session's events (and, with a process guard on top, drop them).
   */
  private readonly threadLookup = new Map<
    CodexProcessLike,
    Map<string, CodexSessionRecord>
  >();

  constructor(
    private readonly now: () => Date,
    private readonly terminateProcess: (
      process: CodexProcessLike,
    ) => Promise<void> = terminateCodexProcess,
    private readonly onQuotaUpdate?: (
      record: CodexSessionRecord,
      payload: unknown,
    ) => void,
    private readonly onNotificationError?: (method: string) => void,
    private readonly onSessionExit?: (threadId: string) => void,
    private readonly onStderr?: () => void,
    private readonly guardCommand?: DestructiveRequestGuard,
  ) {}

  streamEvents(options?: {
    signal?: AbortSignal;
  }): AsyncIterable<CanonicalRuntimeEvent> {
    return this.events.iterable(options);
  }

  registerSession(record: CodexSessionRecord): void {
    if (this.sessions.has(record.externalThreadId)) {
      throw new Error(
        `Codex session already exists: ${record.externalThreadId}`,
      );
    }
    this.sessions.set(record.externalThreadId, record);
  }

  unregisterSession(record: CodexSessionRecord): void {
    this.sessions.delete(record.externalThreadId);
    this.closeBoundChannel(record);
    const threads = this.threadLookup.get(record.process);
    if (threads) {
      for (const [threadId, owner] of threads) {
        if (owner === record) threads.delete(threadId);
      }
      if (threads.size === 0) this.threadLookup.delete(record.process);
    }
  }

  private closeBoundChannel(record: CodexSessionRecord): void {
    if (record.boundChannelClosed) return;
    record.boundChannelClosed = true;
    this.cancelBoundToolApprovals(record);
    void record.closeBoundTools?.().catch(() => {});
  }

  cancelBoundToolApprovals(
    record: CodexSessionRecord,
    scope?: { turnId: string } | { requestId: string } | { rpcKey: string },
  ): void {
    for (const [requestId, pending] of record.boundToolApprovals ?? []) {
      if (scope && 'turnId' in scope && pending.turnId !== scope.turnId)
        continue;
      if (scope && 'requestId' in scope && requestId !== scope.requestId)
        continue;
      if (scope && 'rpcKey' in scope && pending.rpcKey !== scope.rpcKey)
        continue;
      record.boundToolApprovals!.delete(requestId);
      pending.resolve(false);
      this.publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: this.now().toISOString(),
        requestId,
        method: 'request.resolved',
        status: 'cancelled',
        ...(scope && 'rpcKey' in scope
          ? { response: { reason: 'closed-by-engine' } }
          : {}),
      });
    }
  }

  private closeBoundRequest(record: CodexSessionRecord, rpcKey: string): void {
    record.cancelledBoundRequests ??= new Set();
    record.cancelledBoundRequests.add(rpcKey);
    this.cancelBoundToolApprovals(record, { rpcKey });
  }

  setCodexThreadId(record: CodexSessionRecord, codexThreadId: string): void {
    record.codexThreadId = codexThreadId;
    let threads = this.threadLookup.get(record.process);
    if (!threads) {
      threads = new Map();
      this.threadLookup.set(record.process, threads);
    }
    threads.set(codexThreadId, record);
  }

  handleProcess(record: CodexSessionRecord): void {
    record.process.stdout.on('data', (chunk: Buffer | string) => {
      const limit = record.stdoutIngressLimit;
      if (!limit || limit.exceeded) return;
      limit.observedBytes += Buffer.byteLength(chunk);
      if (limit.observedBytes <= limit.maxBytes) return;
      limit.exceeded = true;
      record.stopped = true;
      this.settleAcknowledgementWatches(record);
      this.rejectPendingRpcRequests(
        record,
        () =>
          new Error('Codex bounded stdout ingress exceeded its byte limit.'),
      );
      record.process.stdout.pause();
      void this.terminateRecord(record).catch(() => {});
    });
    // `\n`-only framing: readline would split a JSON-RPC message whose text
    // carries a raw U+2028/U+2029, which serde_json does not escape.
    onNdjsonLines(record.process.stdout, (line) =>
      this.handleStdoutLine(record, line),
    );

    const stderr = createInterface({ input: record.process.stderr });
    let reportedStderr = false;
    stderr.on('line', (line) => {
      if (!line.trim() || reportedStderr) return;
      reportedStderr = true;
      this.onStderr?.();
    });

    const workloadOutcome = childWorkloadOutcome(record.process);
    // OOMPolicy=continue: the kernel kills one process in Codex's scope,
    // normally a command, and Codex keeps running. The command's own failure
    // is Codex's to report; Station adds that memory was the cause. #5113:
    // near-cap pressure is announced the same way, and Codex is told both.
    const stopWatchingWorkload = watchChildWorkloadNotices(
      record.process,
      (notice) => this.receiveWorkloadNotice(record, notice),
    );
    record.process.once('exit', () => {
      stopWatchingWorkload?.();
      record.workloadNotices?.end();
    });
    record.process.on('exit', (code, signal) => {
      this.closeBoundChannel(record);
      // An intentional stop (stopSession/stopAll) already settled pending
      // requests and published session.exited — skip re-running that here
      // so a synchronous `exit` from kill() (as the test doubles emit)
      // doesn't produce a duplicate session.exited.
      if (record.stopped) return;
      this.settleAcknowledgementWatches(record);
      const nowIso = this.now().toISOString();
      this.settlePendingApprovalsAtTeardown(record, nowIso);
      const interruptedTurnId = this.rejectPendingRpcRequests(
        record,
        () =>
          new Error(
            `Codex app-server exited before responding (${signal ? `signal: ${signal}` : `code: ${code ?? 'unknown'}`})`,
          ),
      );
      // archive#3451 fix round D2: only skip synthesis when the interrupt
      // that was in flight targeted the CURRENT active turn — an abandoned
      // interrupt for an earlier turn must not disarm this turn's synthesis.
      void this.finalizeUnexpectedExit(
        record,
        code,
        signal ?? record.process.signalCode,
        workloadOutcome,
        nowIso,
        interruptedTurnId !== undefined &&
          interruptedTurnId === record.activeTurnId,
      );
    });
    // archive#3451 fix round D3: a third teardown door for spawn/kill
    // failures on the ChildProcess itself. It does NOT see stdin write
    // failures (#774 corrected D3's claim that it did): that EPIPE emits on
    // the stdin stream, handled by the dedicated door below.
    record.process.on('error', (error) => {
      this.closeBoundChannel(record);
      if (record.stopped) return;
      record.stopped = true;
      this.settleAcknowledgementWatches(record);
      const nowIso = this.now().toISOString();
      this.settlePendingApprovalsAtTeardown(record, nowIso);
      const interruptedTurnId = this.rejectPendingRpcRequests(
        record,
        () => new Error(`Codex app-server failed to start: ${error.message}`),
      );
      this.settleUnresolvedToolCalls(record, nowIso, undefined);
      this.publishOrphanedTurnFailure(
        record,
        nowIso,
        `Codex app-server process error before the turn finished: ${error.message}`,
        {
          skipSynthesis:
            interruptedTurnId !== undefined &&
            interruptedTurnId === record.activeTurnId,
        },
      );
      this.unregisterSession(record);
      this.publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso,
        method: 'session.exited',
        sessionId: record.externalThreadId,
        reason: 'process-error',
      });
    });
    // #774: a stdin WRITE landing after the reader is gone emits 'error'
    // (EPIPE) on the stdin stream — NOT on the ChildProcess, whose 'error'
    // only covers spawn/kill failures. Unhandled, that error took down the
    // whole server. Same teardown door and shape as the ChildProcess
    // 'error' handler above. Idempotent against a simultaneous process
    // 'exit': whichever fires first wins (`record.stopped` for the
    // stdin-order, the session-registry check inside
    // `finalizeUnexpectedExit` and `publishOrphanedTurnFailure`'s
    // terminalPublishedForTurnId guard for the exit-order).
    record.process.stdin.on('error', (error) => {
      this.closeBoundChannel(record);
      // Exit-first double fire: `finalizeUnexpectedExit` already unregistered
      // the session — nothing is in flight anymore, and re-running this door
      // would duplicate `session.exited`. (For the stdin-first order the
      // same idempotence runs through `record.stopped`, set here and read by
      // the process 'exit' handler.)
      if (
        record.stopped ||
        this.sessions.get(record.externalThreadId) !== record
      ) {
        return;
      }
      record.stopped = true;
      this.settleAcknowledgementWatches(record);
      const nowIso = this.now().toISOString();
      this.settlePendingApprovalsAtTeardown(record, nowIso);
      const interruptedTurnId = this.rejectPendingRpcRequests(
        record,
        () =>
          new Error(`Codex app-server stdin write failed: ${error.message}`),
      );
      this.settleUnresolvedToolCalls(record, nowIso, undefined);
      this.publishOrphanedTurnFailure(
        record,
        nowIso,
        `Codex app-server stdin write failed before the turn finished: ${error.message}`,
        {
          skipSynthesis:
            interruptedTurnId !== undefined &&
            interruptedTurnId === record.activeTurnId,
        },
      );
      this.unregisterSession(record);
      record.session = {
        ...record.session,
        status: 'closed',
        updatedAt: nowIso,
      };
      // The reader being gone does not guarantee the process is dead
      // (a wedged child can simply stop reading); reap it like the other
      // unexpected-exit doors do — and like them, an unconfirmed reap
      // warns instead of vanishing.
      void this.terminateRecord(record).catch(() => {
        this.publish({
          eventId: crypto.randomUUID(),
          provider: 'codex',
          threadId: record.externalThreadId,
          createdAt: nowIso,
          method: 'runtime.warning',
          severity: 'warning',
          message:
            'Codex process tree cleanup was not confirmed after a stdin write failure.',
          code: 'codex-process-cleanup-unconfirmed',
        });
      });
      this.publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso,
        method: 'session.exited',
        sessionId: record.externalThreadId,
        reason: 'process-error',
      });
    });
  }

  handleStdoutLine(record: CodexSessionRecord, line: string): void {
    if (record.stdoutIngressLimit?.exceeded) return;
    const trimmed = line.trim();
    if (!trimmed) return;

    let message: unknown;
    try {
      message = JSON.parse(trimmed);
    } catch {
      this.publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: this.now().toISOString(),
        method: 'runtime.warning',
        severity: 'warning',
        message: 'Failed to parse Codex JSON-RPC payload.',
        code: 'codex-json-parse',
      });
      return;
    }

    if (hasMethod(message) && hasId(message)) {
      this.handleServerRequest(
        record,
        message as JsonRpcRequest & { id: JsonRpcId },
      );
      return;
    }

    if (hasMethod(message)) {
      this.handleNotification(
        record,
        message as { method: string; params?: unknown },
      );
      return;
    }

    if (hasId(message)) {
      this.handleResponse(record, message as JsonRpcResponse);
    }
  }

  sendNotification(
    record: CodexSessionRecord,
    method: string,
    params?: unknown,
  ): void {
    const payload =
      params === undefined
        ? { jsonrpc: '2.0', method }
        : { jsonrpc: '2.0', method, params };
    record.process.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  sendResponse(
    record: CodexSessionRecord,
    requestId: JsonRpcId,
    result: unknown,
  ): void {
    record.process.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: requestId, result })}\n`,
    );
  }

  /**
   * #2880: answer one approval Codex asked for and record the decision.
   *
   * `request.resolved` means "decision recorded" and is published whether or
   * not the reply can be sent. A reply that fails Codex's decision
   * vocabulary is refused and never written — Codex acknowledges even a
   * reply it cannot parse, so this check is the only thing that keeps a
   * malformed reply from reading as delivered — and is reported as
   * `unacknowledged` (`invalid-reply`). A written reply is watched until
   * Codex's `serverRequest/resolved` names it; nothing is ever re-sent.
   */
  replyToApproval(
    record: CodexSessionRecord,
    input: {
      requestId: string;
      rpcRequestId: JsonRpcId;
      method: string;
      result: unknown;
      status: ApprovalStatus;
      blocking?: boolean;
    },
  ): void {
    const refusal = refuseCodexApprovalReply(input.method, input.result);
    if (refusal === undefined) {
      this.sendResponse(record, input.rpcRequestId, input.result);
    }
    const threadId = record.externalThreadId;
    this.publish({
      eventId: crypto.randomUUID(),
      provider: 'codex',
      threadId,
      createdAt: this.now().toISOString(),
      requestId: input.requestId,
      method: 'request.resolved',
      status: input.status,
      ...(input.blocking === false ? { blocking: false } : {}),
      acknowledgement: CODEX_APPROVAL_ACKNOWLEDGEMENT,
    });
    if (refusal !== undefined) {
      this.publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId,
        createdAt: this.now().toISOString(),
        requestId: input.requestId,
        method: 'request.delivery',
        outcome: 'unacknowledged',
        reason: 'invalid-reply',
        waitedMs: 0,
      });
      this.publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId,
        createdAt: this.now().toISOString(),
        method: 'runtime.warning',
        severity: 'warning',
        code: CODEX_DECISION_REPLY_REFUSED_CODE,
        message: `Station recorded the decision but did not send it to Codex, because ${refusal}. Codex is still waiting for an answer to this request.`,
        details: { requestId: input.requestId },
      });
      return;
    }
    this.watchAcknowledgement(record, input.requestId, input.rpcRequestId);
  }

  private watchAcknowledgement(
    record: CodexSessionRecord,
    requestId: string,
    rpcRequestId: JsonRpcId,
  ): void {
    if (record.acknowledgementsClosed) {
      // A reply written after the session ended (the #2316 cancel that a
      // turn/interrupt rejected by that teardown runs): nothing can
      // acknowledge it any more, so it settles now — no window, no warning.
      this.publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: this.now().toISOString(),
        requestId,
        method: 'request.delivery',
        outcome: 'unacknowledged',
        reason: 'no-acknowledgement',
        waitedMs: 0,
      });
      return;
    }
    record.awaitingAcknowledgements ??= new Map();
    const watches = record.awaitingAcknowledgements;
    const key = jsonRpcIdKey(rpcRequestId);
    const entry: AwaitingApprovalAcknowledgement = {
      requestId,
      rpcRequestId,
      sentAt: this.now().getTime(),
      warned: false,
    };
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (record.stopped || watches.get(key) !== entry) return;
      entry.warned = true;
      const waitedMs = Math.max(0, this.now().getTime() - entry.sentAt);
      this.publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: this.now().toISOString(),
        requestId,
        method: 'request.delivery',
        outcome: 'unacknowledged',
        reason: 'no-acknowledgement',
        waitedMs,
      });
      this.publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: this.now().toISOString(),
        method: 'runtime.warning',
        severity: 'warning',
        code: CODEX_DECISION_UNACKNOWLEDGED_CODE,
        message: `Codex has not yet acknowledged the decision on this request after ${Math.round(waitedMs / 1000)} s. The decision is recorded; Station has not re-sent it.`,
        details: { requestId, waitedMs },
      });
    }, CODEX_APPROVAL_ACK_WINDOW_MS);
    entry.timer.unref?.();
    watches.set(key, entry);
  }

  /**
   * #2880: Codex's `serverRequest/resolved` — the engine closed the request.
   * Matched on the wire id's value AND type. A late acknowledgement still
   * publishes `acknowledged`, which supersedes the earlier `unacknowledged`.
   *
   * An id Station has NOT replied to yet but still holds pending means Codex
   * closed the request on its own (e.g. on a turn interrupt, ahead of
   * Station's #2316 cancel reply). Codex will never read an answer to it, so
   * the request settles here — `request.resolved` `cancelled`, reason
   * `closed-by-engine`, and no `acknowledgement` because Station made no
   * decision — and leaves `pendingApprovals`. No later reply is written for
   * it, so no decision can ever read as acknowledged by a request Codex
   * discarded before seeing it. Any other id (an auto-approved grant) is
   * ignored.
   */
  private acknowledgeServerRequest(
    record: CodexSessionRecord,
    params: unknown,
  ): void {
    const rpcRequestId = readJsonRpcId(
      params && typeof params === 'object'
        ? (params as { requestId?: unknown }).requestId
        : undefined,
    );
    if (rpcRequestId === undefined) return;
    const key = jsonRpcIdKey(rpcRequestId);
    if (record.activeBoundRequests?.has(key)) {
      this.closeBoundRequest(record, key);
      return;
    }
    const entry = record.awaitingAcknowledgements?.get(key);
    if (!entry) {
      for (const [requestId, pending] of record.pendingApprovals) {
        if (jsonRpcIdKey(pending.rpcRequestId) !== key) continue;
        record.pendingApprovals.delete(requestId);
        this.publish({
          eventId: crypto.randomUUID(),
          provider: 'codex',
          threadId: record.externalThreadId,
          createdAt: this.now().toISOString(),
          requestId,
          method: 'request.resolved',
          status: 'cancelled',
          ...(pending.blocking === false ? { blocking: false } : {}),
          response: { reason: 'closed-by-engine' },
        });
        return;
      }
      return;
    }
    record.awaitingAcknowledgements?.delete(key);
    if (entry.timer) clearTimeout(entry.timer);
    this.publish({
      eventId: crypto.randomUUID(),
      provider: 'codex',
      threadId: record.externalThreadId,
      createdAt: this.now().toISOString(),
      requestId: entry.requestId,
      method: 'request.delivery',
      outcome: 'acknowledged',
      waitedMs: Math.max(0, this.now().getTime() - entry.sentAt),
    });
  }

  /**
   * #2880: at every session-end door, a reply still waiting settles now: the
   * process that could acknowledge it is gone, so it is reported
   * `unacknowledged` (`no-acknowledgement`, the time actually waited) before
   * `session.exited` — the same representation Muse uses when its host goes
   * — rather than 30 s later or never. Each entry is kept, timer cleared and
   * marked reported, so an acknowledgement still in the pipe supersedes it
   * like any late one and a second door publishes nothing twice. The record
   * is marked closed, so a reply written after this settles at once too.
   */
  private settleAcknowledgementWatches(record: CodexSessionRecord): void {
    record.acknowledgementsClosed = true;
    for (const entry of record.awaitingAcknowledgements?.values() ?? []) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = undefined;
      if (entry.warned) continue;
      entry.warned = true;
      this.publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: this.now().toISOString(),
        requestId: entry.requestId,
        method: 'request.delivery',
        outcome: 'unacknowledged',
        reason: 'no-acknowledgement',
        waitedMs: Math.max(0, this.now().getTime() - entry.sentAt),
      });
    }
  }

  sendErrorResponse(
    record: CodexSessionRecord,
    requestId: JsonRpcId,
    message: string,
  ): void {
    record.process.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: requestId,
        error: { code: -32601, message },
      })}\n`,
    );
  }

  async sendRequest<T = unknown>(
    record: CodexSessionRecord,
    method: string,
    params?: unknown,
    /**
     * archive#3451 fix round D2: tracking-only, never serialized onto the
     * wire — the turn a `turn/interrupt` request targets, so a forced
     * teardown's in-flight check can compare against `record.activeTurnId`
     * instead of assuming any pending interrupt belongs to the CURRENT turn.
     */
    options?: {
      turnId?: string;
      /** #776: rejecting this request settles the open approvals itself. */
      settlesApprovals?: boolean;
      mapResult?: (result: unknown) => T;
    },
  ): Promise<T> {
    const id = String(++record.rpcRequestCounter);
    const payload =
      params === undefined
        ? { jsonrpc: '2.0', id, method }
        : { jsonrpc: '2.0', id, method, params };
    const response = new Promise<T>((resolve, reject) => {
      record.pendingRpcRequests.set(id, {
        resolve: (result) => {
          try {
            resolve(
              options?.mapResult ? options.mapResult(result) : (result as T),
            );
          } catch (error) {
            reject(error);
          }
        },
        reject,
        method,
        turnId: options?.turnId,
        ...(options?.settlesApprovals ? { settlesApprovals: true } : {}),
      });
    });
    record.process.stdin.write(`${JSON.stringify(payload)}\n`);
    return response;
  }

  requireSession(threadId: string): CodexSessionRecord {
    const record = this.sessions.get(threadId);
    if (!record) {
      throw new Error(`Codex session not found for thread: ${threadId}`);
    }
    return record;
  }

  publish(
    event: CanonicalRuntimeEvent,
    sourceRecord?: CodexSessionRecord,
  ): void {
    if (event.method === 'session.exited') this.onSessionExit?.(event.threadId);
    // chat-host-images: which launch this exit ends, taken now (see
    // `stampLaunchExit`).
    stampLaunchExit(event);
    const origins = (sourceRecord ?? this.sessions.get(event.threadId))
      ?.turnInvocationIds;
    if (event.turnId && origins && !origins.has(event.turnId)) {
      origins.set(event.turnId, null);
    }
    const invocationId = event.turnId ? origins?.get(event.turnId) : undefined;
    this.events.push(
      event.invocationId === undefined && invocationId
        ? { ...event, invocationId }
        : event,
    );
  }

  listSessions(): CodexSessionRecord[] {
    return [...this.sessions.values()];
  }

  hasSession(threadId: string): boolean {
    return this.sessions.has(threadId);
  }

  setStdoutIngressLimit(record: CodexSessionRecord, maxBytes: number): void {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
      throw new RangeError('Codex stdout ingress limit must be positive.');
    }
    record.stdoutIngressLimit = {
      maxBytes,
      observedBytes: 0,
      exceeded: false,
    };
  }

  clearStdoutIngressLimit(record: CodexSessionRecord): void {
    if (!record.stdoutIngressLimit?.exceeded) {
      delete record.stdoutIngressLimit;
    }
  }

  getSession(threadId: string): CodexSessionRecord | undefined {
    return this.sessions.get(threadId);
  }

  /**
   * Every `request.opened` gets a matching `request.resolved` even when the
   * session ends mid-approval (mirrors claude-adapter/acp-adapter,
   * archive#164/#148). Runs at the deliberate stop, and at the three
   * unexpected-teardown doors (process exit, process error, stdin error)
   * through {@link settlePendingApprovalsAtTeardown} (#776): the
   * app-server's stdio is gone, so no answer can ever be delivered and a
   * still-open approval would otherwise stay pending forever. Station made
   * no decision here, so the status is `cancelled` with no acknowledgement.
   *
   * A door does NOT run this while an approval-settling `turn/interrupt` is
   * in flight (or once an earlier door deferred to one): that interrupt's
   * #2316 cancel reply resolves the approvals instead, as `cancelled` with
   * `acknowledgement: 'engine'`, followed by an immediate `unacknowledged`
   * delivery (#2880).
   */
  private settlePendingApprovals(
    record: CodexSessionRecord,
    nowIso: string,
  ): void {
    for (const [requestId, pending] of record.pendingApprovals) {
      this.publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso,
        requestId,
        method: 'request.resolved',
        status: mapApprovalResolutionStatus('cancel'),
        ...(pending.blocking === false ? { blocking: false } : {}),
      });
    }
    record.pendingApprovals.clear();
  }

  /**
   * #776 at an unexpected-teardown door, called BEFORE the door rejects the
   * in-flight RPCs: when one of them settles the approvals itself (the
   * parent `turn/interrupt`; its #2316 `finally` replies `cancel` to each,
   * which publishes `request.resolved` and, since the door closed the
   * acknowledgement watches, an `unacknowledged` delivery at once, #2880),
   * the door leaves them to it, and so does every later door for this
   * record. Otherwise it settles them here.
   */
  private settlePendingApprovalsAtTeardown(
    record: CodexSessionRecord,
    nowIso: string,
  ): void {
    if (record.approvalsLeftToInterrupt) return;
    for (const pending of record.pendingRpcRequests.values())
      if (pending.settlesApprovals) {
        record.approvalsLeftToInterrupt = true;
        return;
      }
    this.settlePendingApprovals(record, nowIso);
  }

  async stopSession(threadId: string, nowIso: () => string): Promise<void> {
    const record = this.sessions.get(threadId);
    if (!record) {
      return;
    }
    record.stopped = true;
    record.workloadNotices?.end();
    this.closeBoundChannel(record);
    this.settleAcknowledgementWatches(record);

    // Settle outstanding inbound approval requests before teardown so the
    // request event contract holds. We do not attempt to write an RPC
    // response back to the Codex process here since it is being killed
    // immediately after.
    this.settlePendingApprovals(record, nowIso());

    // Reject outstanding outgoing JSON-RPC calls so awaiters (sendTurn,
    // interruptTurn, thread/start, etc.) never hang on a stopped session.
    // archive#3473 fix round (closes the reopened double-terminal): capture
    // whether a `turn/interrupt` was among them BEFORE force-rejecting — see
    // `rejectPendingRpcRequests`'s doc. archive#3451 fix round D2: compare
    // its target turnId against the CURRENT active turn immediately — an
    // abandoned interrupt for an earlier, already-superseded turn must not
    // disarm THIS turn's synthesis.
    const interruptedTurnId = this.rejectPendingRpcRequests(
      record,
      () => new Error('Codex session stopped'),
    );
    const interruptWasInFlightForActiveTurn =
      interruptedTurnId !== undefined &&
      interruptedTurnId === record.activeTurnId;

    try {
      await this.terminateRecord(record);
    } catch (error) {
      record.stopped = false;
      record.acknowledgementsClosed = false;
      throw error;
    }
    this.unregisterSession(record);
    record.session = {
      ...record.session,
      status: 'closed',
      updatedAt: nowIso(),
    };
    // archive#3473 path 2: a `stopSession` reached without a prior
    // `interruptTurn` (e.g. a hard session close, not the cooperative-stop
    // Stop button — see `interruptTurn`'s own comment) can still be tearing
    // down mid-turn. Publish the turn's terminal fact before the session's —
    // unless an interrupt was in flight for this exact turn (see
    // `publishOrphanedTurnFailure`'s `skipSynthesis` doc): that RPC's caller
    // owns the turn's terminal fate and, for the one caller that also calls
    // `stopSession` (the cooperative-stop deadline), already published it.
    // A requested stop is not an interruption: a child still running reads
    // "No result", as Claude's does, never `engine-exit` (#4266).
    this.settleUnresolvedToolCalls(record, nowIso(), undefined);
    this.publishOrphanedTurnFailure(
      record,
      nowIso(),
      'Codex session was stopped before the turn finished.',
      { skipSynthesis: interruptWasInFlightForActiveTurn },
    );
    this.publish({
      eventId: crypto.randomUUID(),
      provider: 'codex',
      threadId,
      createdAt: nowIso(),
      method: 'session.exited',
      sessionId: threadId,
      reason: 'stopped',
    });
  }

  async stopAll(nowIso: () => string): Promise<void> {
    try {
      await Promise.all(
        [...this.sessions.keys()].map((threadId) =>
          this.stopSession(threadId, nowIso),
        ),
      );
    } finally {
      this.events.close();
    }
  }

  private handleResponse(
    record: CodexSessionRecord,
    response: JsonRpcResponse,
  ): void {
    // Station only issues string ids (`sendRequest`), and a peer echoes the
    // id with its type, so a numeric id is never a reply to one of ours —
    // `String()` would let a numeric `1` settle our pending `"1"` (#562).
    if (typeof response.id !== 'string') return;
    const requestId = response.id;
    const pending = record.pendingRpcRequests.get(requestId);
    if (!pending) return;
    record.pendingRpcRequests.delete(requestId);
    if (response.error) {
      pending.reject(
        new CodexRpcError(
          response.error.code,
          response.error.message ??
            `Codex JSON-RPC error (${response.error.code ?? 'unknown'})`,
        ),
      );
      return;
    }
    pending.resolve(response.result);
  }

  private handleServerRequest(
    record: CodexSessionRecord,
    request: JsonRpcRequest & { id: JsonRpcId },
  ): void {
    if (request.method === 'item/tool/call') {
      if (!record.boundToolHandler) {
        this.sendErrorResponse(record, request.id, 'Bound tool unavailable');
        return;
      }
      const key = jsonRpcIdKey(request.id);
      record.activeBoundRequests ??= new Map();
      if (
        record.activeBoundRequests.has(key) ||
        record.activeBoundRequests.size >= 16
      ) {
        this.sendErrorResponse(record, request.id, 'Bound tool refused');
        return;
      }
      record.activeBoundRequests.set(key, undefined);
      const mayReply = () =>
        !record.stopped && !record.cancelledBoundRequests?.has(key);
      void record
        .boundToolHandler(request.params, key)
        .then(
          (result) => {
            if (mayReply()) this.sendResponse(record, request.id, result);
          },
          (error: unknown) => {
            if (mayReply()) {
              const message =
                error instanceof Error &&
                error.message === 'bound-tool-executed-result-withheld'
                  ? 'Bound tool executed; result withheld'
                  : error instanceof Error &&
                      error.message === 'bound-tool-session-restart-required'
                    ? 'Bound tool unavailable; restart the Session'
                    : error instanceof Error &&
                        error.message === 'bound-catalog-withdrawn'
                      ? 'This Station tool is not served on this channel in this Session; use the station-control MCP tool of the same name'
                      : 'Bound tool refused';
              this.sendErrorResponse(record, request.id, message);
            }
          },
        )
        .finally(() => {
          record.activeBoundRequests?.delete(key);
          record.cancelledBoundRequests?.delete(key);
        });
      return;
    }
    // #562: the reply must carry the id exactly as received (value and
    // type). Codex sends numeric ids and drops a reply whose id is `"0"`
    // for request `0`, leaving the approval recorded but never delivered.
    const requestId = request.id;
    const canonicalRequestId = crypto.randomUUID();
    const event = mapServerRequestToEvent(
      record.externalThreadId,
      canonicalRequestId,
      request.method,
      request.params,
      this.now().toISOString(),
    );
    if (!event) {
      this.sendErrorResponse(
        record,
        requestId,
        `Unsupported server request: ${request.method}`,
      );
      return;
    }

    // Approval details are delivered whole, whatever their size: EventStore
    // stores large values out of line and every approval surface loads them
    // before it offers Allow (docs/design/event-content-spill.md). This
    // replaced #4118's refusal of approvals over 48 KiB.

    const payload = (request.params ?? {}) as Record<string, unknown>;
    const toolName = deriveApprovalToolName(request.method, payload);
    // Tool-level session grant: "Allow for this session" covers every later
    // call of the tool, not just the one call the engine asked about
    // (Station's own grant, on top of the decision Codex was sent; see
    // `deriveApprovalToolName` for requests that never match one). Granted
    // tools never re-prompt; denies are never cached. A
    // data-collecting elicitation has no truthful auto-acceptance, so it
    // always re-prompts even under a grant.
    const allowOnce = toolName
      ? resolveSessionGrantAutoApproval(request.method, payload)
      : null;
    const guarded =
      toolName === 'shell_exec'
        ? this.guardCommand?.({
            threadId: record.externalThreadId,
            toolName,
            command: payload.command,
            ...(record.denyApprovals ? { denyApprovals: true } : {}),
            ...(typeof payload.cwd === 'string' ? { cwd: payload.cwd } : {}),
          })
        : undefined;
    const allOffered =
      guarded === undefined &&
      event.requestType === 'approval' &&
      !record.denyApprovals &&
      codexApprovalOffersSessionWideGrant(request.method, payload) &&
      !toolRequestNeedsPerson(toolName, event.payload?.toolKind) &&
      toolRequestSessionGrantFromPayload(event.payload, event.provider) !==
        'none' &&
      allowOnce !== null;
    if (guarded?.decision === 'refuse') {
      this.sendResponse(
        record,
        requestId,
        buildApprovalResult(request.method, payload, 'decline'),
      );
      this.publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: this.now().toISOString(),
        ...(event.turnId ? { turnId: event.turnId } : {}),
        method: 'runtime.warning',
        severity: 'warning',
        code: 'destructive-command-refused',
        message: guarded.reason,
      });
      return;
    }
    const grantedAutoApproval =
      guarded === undefined &&
      ((allOffered && record.allGranted) ||
        (toolName && record.approvedTools.has(toolName)))
        ? allowOnce
        : null;
    if (grantedAutoApproval !== null) {
      this.sendResponse(record, requestId, grantedAutoApproval);
      return;
    }

    record.pendingApprovals.set(canonicalRequestId, {
      openedEventId: event.eventId,
      allOffered,
      ...(guarded ? { singleCall: true as const } : {}),
      ...(event.blocking === false ? { blocking: false } : {}),
      rpcRequestId: requestId,
      method: request.method,
      title: event.title,
      threadId: record.externalThreadId,
      payload,
      ...(toolName ? { toolName } : {}),
    });
    this.publish(
      allOffered
        ? { ...event, payload: { ...event.payload, sessionGrantAll: true } }
        : guarded
          ? {
              ...event,
              payload: { ...event.payload, singleCallApproval: true },
            }
          : event,
    );
  }

  private handleNotification(
    emittingRecord: CodexSessionRecord,
    notification: {
      method: string;
      params?: unknown;
    },
  ): void {
    // Account-scoped notifications have no thread routing in their payload;
    // they are attributed to the process that emitted them. Once that process
    // is retired, any buffered stdout is stale and has no claim on a shared
    // account cache (including a same-profile replacement).
    if (
      ACCOUNT_SCOPED_NOTIFICATION_METHODS.has(notification.method) &&
      emittingRecord.stopped
    ) {
      return;
    }
    // #2880: the reply was written to the EMITTING process's stdin, and wire
    // ids are scoped to that process, so its acknowledgement matches there.
    if (notification.method === 'serverRequest/resolved') {
      this.acknowledgeServerRequest(emittingRecord, notification.params);
      return;
    }
    const threadId = extractThreadId(notification.params);
    // #2458: resolved only among the threads of the process that EMITTED
    // the line (see `threadLookup`). A miss is a thread this process streams
    // but no session registered on it: a subagent's stream.
    const ownHit = threadId
      ? this.threadLookup.get(emittingRecord.process)?.get(threadId)
      : undefined;
    const record = ACCOUNT_SCOPED_NOTIFICATION_METHODS.has(notification.method)
      ? emittingRecord
      : threadId
        ? ownHit
        : emittingRecord;

    if (!record && threadId) {
      // #2458: a thread this transport does not own is a Codex subagent's
      // stream on the emitting process's stdio. It goes to the child-work
      // mapper and NEVER to `handleCodexNotification`: a child's
      // `turn/completed` would close the parent's turn and its token usage
      // would be counted as the parent's.
      try {
        routeCodexChildNotification(
          {
            record: emittingRecord,
            nowIso: () => this.now().toISOString(),
            publish: (event) => this.publish(event),
          },
          threadId,
          notification,
        );
      } catch {
        this.onNotificationError?.(notification.method);
      }
      return;
    }

    const deliver = () => {
      try {
        return handleCodexNotification({
          record,
          notification,
          nowIso: () => this.now().toISOString(),
          publish: (event) => this.publish(event),
          onQuotaUpdate: this.onQuotaUpdate,
          onBoundCallEnd: (turnId, callId) => {
            // A bound call cannot outlive its turn. Native approvals (including
            // child work) have their own lifetime and never enter this map.
            if (!record?.activeBoundRequests) return;
            for (const [key, call] of record.activeBoundRequests) {
              if (call?.turnId !== turnId) continue;
              if (callId !== undefined && call.callId !== callId) continue;
              this.closeBoundRequest(record, key);
            }
          },
        });
      } catch {
        // Readline notification delivery is a transport boundary: malformed
        // provider data must never escape and disrupt subsequent messages.
        this.onNotificationError?.(notification.method);
        return undefined;
      }
    };
    // Handling is synchronous except for an image read from the host. While
    // one is pending, this session's later NOTIFICATIONS wait in an explicit
    // queue, so their publish order stays the engine's order (a tool's
    // terminal never lands after the turn that contains it). The common path
    // never waits.
    //
    // Bounded three ways:
    // - time: the read itself has a deadline (`HOST_IMAGE_READ_DEADLINE_MS`)
    //   after which it settles as an omission marker, and the queue drains;
    // - size: the queue never holds more than `MAX_QUEUED_NOTIFICATIONS`. At
    //   the cap the pending read's terminal is published NOW, synchronously,
    //   with the deadline's outcome (the "could not be read in time" note),
    //   and the queue drains in order in the same call — so the bound holds
    //   even when one stdout callback delivers thousands of lines before any
    //   microtask can run, and order is never broken (a turn's terminal
    //   passing its own image tool would close the tool card as stopped in
    //   `background-tasks-store.ts` and drop the real result);
    // - lifetime: queued work for a session that has since stopped or been
    //   unregistered is discarded, never run against a closed record.
    //
    // Ordering contract for what does NOT go through this queue: server
    // REQUESTS (approval prompts, `handleServerRequest`) and RPC responses
    // are handled as they arrive. A request.opened can therefore be published
    // before the terminal of an image tool whose read is still pending. That
    // is safe because approvals bind to their call by request/call id, never
    // by position, and the approval must not wait on an unrelated file read.
    if (!record) {
      deliver();
      return;
    }
    // Read fresh each time: settling below clears it through a method call.
    const readPending = () => record.pendingHostImageRead !== undefined;
    if (readPending()) {
      const run = () =>
        record.stopped || this.sessions.get(record.externalThreadId) !== record
          ? undefined
          : deliver();
      // Each pass settles one pending read and delivers at least one queued
      // notification, so this loop ends; afterwards the queue has room or
      // nothing is pending any more.
      while (
        readPending() &&
        (record.queuedNotifications?.length ?? 0) >= MAX_QUEUED_NOTIFICATIONS
      ) {
        this.settlePendingHostImageReadNow(record);
      }
      if (readPending()) {
        record.queuedNotifications ??= [];
        record.queuedNotifications.push(run);
        return;
      }
    }
    this.awaitHostImageRead(record, deliver(), notification.method);
  }

  /** Hold this session's later notifications until `pending` settles. */
  private awaitHostImageRead(
    record: CodexSessionRecord,
    pending: Promise<void> | undefined,
    method: string,
  ): void {
    if (!pending) return;
    record.pendingHostImageRead = pending;
    void pending
      .catch(() => {
        this.onNotificationError?.(method);
      })
      .then(() => {
        // Settled early (queue bound) and already drained past it.
        if (record.pendingHostImageRead !== pending) return;
        record.pendingHostImageRead = undefined;
        this.drainQueuedNotifications(record);
      });
  }

  /**
   * Deliver queued notifications in order until one starts another host read
   * (which then holds the rest) or the queue is empty.
   */
  private drainQueuedNotifications(record: CodexSessionRecord): void {
    const queue = record.queuedNotifications;
    if (!queue) return;
    let next = 0;
    while (next < queue.length && !record.pendingHostImageRead) {
      const run = queue[next];
      next += 1;
      this.awaitHostImageRead(record, run?.(), 'queued');
    }
    queue.splice(0, next);
    if (queue.length === 0 && record.queuedNotifications === queue) {
      record.queuedNotifications = undefined;
    }
  }

  /**
   * Publish the pending host read's terminal now (its deadline outcome), stop
   * waiting for it, and drain the queue behind it in order.
   */
  private settlePendingHostImageReadNow(record: CodexSessionRecord): void {
    const settleNow = record.settleHostImageReadNow;
    record.settleHostImageReadNow = undefined;
    record.pendingHostImageRead = undefined;
    try {
      settleNow?.();
    } catch {
      this.onNotificationError?.('item/completed');
    }
    this.drainQueuedNotifications(record);
  }

  private terminateRecord(record: CodexSessionRecord): Promise<void> {
    if (record.terminationPromise) return record.terminationPromise;
    const operation = this.terminateProcess(record.process).finally(() => {
      if (record.terminationPromise === operation) {
        record.terminationPromise = undefined;
      }
    });
    record.terminationPromise = operation;
    return operation;
  }

  private async finalizeUnexpectedExit(
    record: CodexSessionRecord,
    code: number | null,
    signal: NodeJS.Signals | null,
    workloadOutcome: Promise<ChildWorkloadOutcome | undefined> | undefined,
    nowIso: string,
    interruptWasInFlight: boolean,
  ): Promise<void> {
    try {
      await this.terminateRecord(record);
    } catch {
      this.publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso,
        method: 'runtime.warning',
        severity: 'warning',
        message:
          'Codex process tree cleanup was not confirmed after the app-server exited.',
        code: 'codex-process-cleanup-unconfirmed',
      });
      // station#1569 (L1): still settle. This handler runs ON the
      // app-server's exit, so its stdio is gone and no notification can ever
      // arrive for a call still open — whatever happened to the rest of its
      // process tree. What went unconfirmed is the REAP, which says nothing
      // about whether a result is still coming: it is not. Returning here
      // without settling left those rows running forever and made the
      // contract's "settled at session end" claim false for this path.
      //
      // Same guard as the ordinary path below, for the same reason: a
      // deliberate stop has `stopSession`'s own settle. station#1586 (item 3)
      // dropped the supersession half of it at both doors — a record the
      // thread no longer owns still publishes TURN-keyed terminals safely
      // (PR #1560/#1570); only the thread-keyed facts stay withheld. See the
      // ordinary path's comment for why that half is defensive rather than a
      // fix for an observed leak.
      if (!record.stopped) {
        this.settleUnresolvedToolCalls(record, nowIso, 'engine-exit');
      }
      return;
    }
    const outcome = workloadOutcome
      ? await raceWithSignal(
          workloadOutcome,
          AbortSignal.timeout(12_000),
        ).catch(() => undefined)
      : undefined;
    const memoryExhausted = childWorkloadMemoryExhausted(outcome, signal);
    if (
      record.stopped ||
      this.sessions.get(record.externalThreadId) !== record
    ) {
      // `stopSession` owns the settle for a stop already in flight, so a
      // stopped record publishes nothing here.
      //
      // station#1586 (item 3): a record this thread no longer owns settles
      // its own open calls. Those calls are this record's, its process is
      // gone, and every tool terminal carries the turnId that ISSUED the call
      // (PR #1560) — read from the entry itself, never from whatever turn is
      // active now — while both folds attribute by turn (PR #1570), so a row
      // lands on the stopped session's own turn rather than on any
      // successor's.
      //
      // DEFENSIVE, stated precisely (station#1586 fix round, M3): no
      // production path reaches this branch with an OPEN call today. A
      // restart cannot install a successor mid-drain — `registerSession`
      // throws while the old record is still registered, and it is only
      // unregistered after this method's `await terminateRecord` — and every
      // other unregister site (`stopSession`, the process `error` door, the
      // stdin EPIPE door) sets `stopped` first, so it takes the arm above.
      // Nor is there a second door that could arrive after the ordinary
      // path below: only the `exit` handler reaches this method, the stdin
      // EPIPE door returns before it, and the process `error` door publishes
      // its own terminals. So the settle is not a fix for an observed leak
      // — as things stand nothing reaches it at all; it is here so that this
      // branch cannot become the one door that abandons rows if the
      // registration lifecycle changes — which is exactly how the Claude
      // adapter's own restart window (station#1569 item 6, an observed path
      // there because its `stopSession` removes the record BEFORE awaiting
      // the drain) came to need it.
      //
      // What stays withheld is what is genuinely thread-keyed rather than
      // turn-keyed: `session.exited` below (a client reads it as "this
      // thread's session ended" and closes the thread's still-running cards,
      // which now belong to the live session) and the orphaned-turn
      // `runtime.error` (`publishOrphanedTurnFailure` dedupes on
      // `record.terminalPublishedForTurnId` — the superseded record's own
      // bookkeeping — and the turn it would close is not the one in flight).
      if (!record.stopped) {
        this.settleUnresolvedToolCalls(record, nowIso, 'engine-exit');
      }
      return;
    }
    this.unregisterSession(record);
    record.session = {
      ...record.session,
      status: 'closed',
      updatedAt: nowIso,
    };
    // archive#3473 path 1: the app-server process died with no `turn/completed`
    // notification ever arriving for the turn it was mid-way through. Publish
    // the turn's terminal fact before the session's, so nothing turnId-keyed
    // (the completion-notification listener, `hasActiveTurn`, the stall
    // watchdog) is left waiting on a turn that is already over.
    this.settleUnresolvedToolCalls(record, nowIso, 'engine-exit');
    this.publishOrphanedTurnFailure(
      record,
      nowIso,
      memoryExhausted && outcome
        ? memoryExhaustedMessage(outcome)
        : `Codex app-server exited before the turn finished (${signal ? `signal: ${signal}` : `code: ${code ?? 'unknown'}`}).`,
      {
        skipSynthesis: interruptWasInFlight,
        workloadOutcome: outcome,
        exitSignal: signal,
        ...(memoryExhausted ? { code: ENGINE_MEMORY_EXHAUSTED_CODE } : {}),
      },
    );
    this.publish({
      eventId: crypto.randomUUID(),
      provider: 'codex',
      threadId: record.externalThreadId,
      createdAt: nowIso,
      method: 'session.exited',
      sessionId: record.externalThreadId,
      exitCode: code ?? undefined,
      reason: memoryExhausted
        ? 'memory-exhausted'
        : code === 0
          ? 'completed'
          : 'process-exit',
    });
  }

  /**
   * station#1569 (item 4): every tool item still open when the session ends
   * gets its honest terminal, on the turn that issued it.
   *
   * Placed immediately before `publishOrphanedTurnFailure` at all four
   * session-end doors for the reason that method's own comment gives —
   * before `session.exited`, which closes a still-running card client-side
   * (`background-tasks-store.ts`). Innermost terminal first: the tool rows,
   * then the orphaned turn, then the session.
   *
   * Unconditional, unlike the turn synthesis beside it: an open tool call is
   * a fact in `record.openToolCalls`, not an inference from `activeTurnId`,
   * and no other path publishes a terminal for it. The helper is idempotent
   * (it clears the map first), so a session that reaches two doors — a stdin
   * EPIPE followed by the process `exit`, say — settles each call once.
   */
  private settleUnresolvedToolCalls(
    record: CodexSessionRecord,
    nowIso: string,
    /**
     * What ended a still-running child, when observed. `engine-exit` only
     * where the app-server process is known to have gone unbidden (it
     * exited): Codex runs children as threads inside that process. A
     * deliberate `stopSession` passes none, since a requested stop is not an
     * interruption, and the process `error` and stdin EPIPE doors cannot
     * say the process is gone.
     * Either way the child settles `unresolved`; `engine-exit` is what makes
     * it read as interrupted. Tool calls stay `unresolved` at every door:
     * whether the tool ran is unknown however the process ended.
     */
    childEndedBy: ChildWorkEndedBy | undefined,
  ): void {
    settleUnresolvedCodexToolCalls({
      record,
      nowIso,
      publish: (event) => this.publish(event, record),
    });
    // #2458: a subagent still running when its session ends can never
    // report again, so it settles here — same doors, same moment.
    settleOpenCodexChildren(
      {
        record,
        nowIso: () => nowIso,
        publish: (event) => this.publish(event, record),
      },
      childEndedBy,
    );
  }

  /**
   * archive#3473: synthesizes the turn-scoped terminal event neither
   * `stopSession` nor `finalizeUnexpectedExit` previously published when the
   * session ends with `record.activeTurnId` still set — an in-flight turn
   * that no `turn/completed` notification ever closed. Publishing
   * `runtime.error` — never `turn.aborted` — lands on the SAME arm archive#3442
   * already covers and tests, with no new dedupe key. Leaves `retriable`
   * unset: this is neither codex's own definitive turn failure nor its
   * `willRetry` signal, it is Station observing the session end with the
   * turn unresolved. Always call BEFORE publishing `session.exited`.
   *
   * archive#3473 fix round (H3): the double-terminal guard is
   * `record.terminalPublishedForTurnId`, an EXPLICIT fact — not, as before,
   * inferred from `record.activeTurnId` being cleared. `interruptTurn` no
   * longer clears `activeTurnId` on dispatch (only on a confirmed publish),
   * because doing so left two other callers (the recovery interrupt hook,
   * the accept-then-abort race cleanup) with NO fallback when their RPC
   * rejects — their comments say a LATER canonical terminal owns closing the
   * turn, and this synthesis is that later terminal. `activeTurnId` alone
   * can therefore no longer answer "was a terminal already published."
   *
   * `skipSynthesis` closes the race THIS guard reopened for the one caller
   * that DOES have an unconditional fallback: `runCooperativeStop`'s
   * deadline branch always publishes its own `turn.aborted` before calling
   * `stopSession`, so if `stopSession`/`finalizeUnexpectedExit` had to force-
   * reject a `turn/interrupt` RPC that was in flight FOR THE CURRENT
   * `activeTurnId` (see `rejectPendingRpcRequests` — archive#3451 fix round
   * D2 turn-scopes this comparison so an abandoned interrupt for an EARLIER,
   * already-superseded turn cannot disarm a LATER turn's synthesis), some
   * caller already owns — or, for the cooperative-stop path specifically,
   * already published — that turn's terminal, and synthesizing here would
   * double it.
   *
   * Disclosed residual (narrowed by D2, not eliminated): the signal only
   * answers "is a turn/interrupt for THIS turn currently pending," not "does
   * its caller have a guaranteed fallback." An unanswered `turn/interrupt`
   * still disarms synthesis for the turn it targets regardless of which
   * caller dispatched it — `runCooperativeStop`'s deadline always supplies
   * one anyway, but the recovery interrupt hook and the accept-then-abort
   * cleanup do not, and if the process happens to die while THEIR interrupt
   * attempt for THIS turn is still outstanding, this guard suppresses the
   * one synthesis they were relying on.
   */
  /**
   * #5113: a transition in Codex's own workload scope. The transcript shows
   * it at once (a `runtime.warning`); Codex itself is told by a `turn/steer`
   * into the running turn, which it reads at its next model request (after
   * the tool call in progress returns), or, with no turn running or a steer
   * refused, as an extra text item of the next `turn/start`.
   */
  private receiveWorkloadNotice(
    record: CodexSessionRecord,
    notice: ChildWorkloadNotice,
  ): void {
    if (record.stopped) return;
    if (notice.kind === 'oom-kill')
      this.publishCommandOomKill(record, notice.kill);
    else
      this.publish(
        {
          eventId: crypto.randomUUID(),
          provider: 'codex',
          threadId: record.externalThreadId,
          createdAt: this.now().toISOString(),
          method: 'runtime.warning',
          ...(record.activeTurnId ? { turnId: record.activeTurnId } : {}),
          ...workloadNoticeWarning(notice),
        },
        record,
      );
    record.workloadNotices ??= new EngineWorkloadNotices('codex');
    record.workloadNotices.receive(notice);
    void this.steerWorkloadNotices(record);
  }

  private async steerWorkloadNotices(
    record: CodexSessionRecord,
  ): Promise<void> {
    const turnId = record.activeTurnId;
    const notices = record.workloadNotices;
    if (!turnId || record.stopped || !notices) return;
    const batch = notices.take();
    if (!batch) return;
    try {
      await this.sendRequest(record, 'turn/steer', {
        threadId: record.codexThreadId,
        input: [{ type: 'text', text: batch.text, text_elements: [] }],
        expectedTurnId: turnId,
      });
      notices.delivered(batch, 'mid-turn');
    } catch {
      // The turn ended or refuses steering: the next turn/start carries it.
      notices.restore(batch);
    }
  }

  /**
   * A process in Codex's own scope was killed by the kernel OOM killer while
   * Codex kept running. Station does not know which command it was, so it
   * reports only that: a live warning naming the budget, and a transcript
   * marker. It never fabricates a tool result; Codex reports the command's
   * own failure.
   */
  private publishCommandOomKill(
    record: CodexSessionRecord,
    kill: ChildWorkloadOomKill,
  ): void {
    if (record.stopped) return;
    const nowIso = this.now().toISOString();
    const budget = kill.memoryMaxBytes
      ? ` the ${toMiB(kill.memoryMaxBytes)} MiB`
      : ' its';
    const turn = record.activeTurnId ? { turnId: record.activeTurnId } : {};
    this.publish(
      {
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso,
        method: 'runtime.warning',
        severity: 'warning',
        ...turn,
        code: WORKLOAD_COMMAND_OOM_KILLED_CODE,
        message: `A command Codex started was killed for exceeding${budget} workload memory budget. Codex is still running.`,
        details: {
          newKills: kill.newKills,
          oomKills: kill.oomKills,
          ...(kill.memoryMaxBytes
            ? { memoryMaxBytes: kill.memoryMaxBytes }
            : {}),
        },
      },
      record,
    );
    this.publish(
      {
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso,
        method: 'extension.notification',
        ...turn,
        namespace: WORKLOAD_TRANSCRIPT_NAMESPACE,
        type: WORKLOAD_COMMAND_OOM_KILLED_TYPE,
        payload: { newKills: kill.newKills, oomKills: kill.oomKills },
      },
      record,
    );
  }

  private publishOrphanedTurnFailure(
    record: CodexSessionRecord,
    nowIso: string,
    message: string,
    options: {
      skipSynthesis: boolean;
      workloadOutcome?: ChildWorkloadOutcome;
      exitSignal?: NodeJS.Signals | null;
      code?: string;
    },
  ): void {
    if (
      !record.activeTurnId ||
      record.terminalPublishedForTurnId === record.activeTurnId ||
      options.skipSynthesis
    ) {
      return;
    }
    const turnId = record.activeTurnId;
    record.activeTurnId = undefined;
    markCodexTurnTerminal(record, turnId);
    this.publish(
      {
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        createdAt: nowIso,
        method: 'runtime.error',
        ...providerFailure('engine_crashed'),
        severity: 'error',
        turnId,
        message,
        code: options.code ?? 'codex-turn-orphaned',
        ...(options.exitSignal || options.workloadOutcome
          ? {
              details: {
                exitSignal: options.exitSignal ?? undefined,
                workload: options.workloadOutcome,
              },
            }
          : {}),
      } satisfies ProviderRuntimeErrorEvent,
      record,
    );
  }

  /**
   * Force-rejects every outstanding outgoing JSON-RPC call so awaiters
   * (sendTurn, interruptTurn, thread/start, etc.) never hang on a
   * stopped/dead session. Returns the turnId a `turn/interrupt` request among
   * them targeted, if any — inspected synchronously, before anything is
   * cleared, since that is the one moment this fact is observable at all.
   *
   * archive#3451 fix round D2: returns the TARGET turnId, not a bare
   * boolean. `pendingRpcRequests` has no timeout eviction — an abandoned
   * interrupt (the accept-then-abort race cleanup gives up after ~5s but
   * never cancels the RPC) can still be pending when a LATER, unrelated
   * turn's teardown reaches this same rejection. A boolean here would have
   * skipped that later turn's synthesis for an interrupt that targeted a
   * different one; the caller now compares this against the CURRENT
   * `record.activeTurnId` before deciding to skip.
   */
  private rejectPendingRpcRequests(
    record: CodexSessionRecord,
    makeError: () => Error,
  ): string | undefined {
    let interruptedTurnId: string | undefined;
    for (const pending of record.pendingRpcRequests.values()) {
      if (pending.method === 'turn/interrupt') {
        interruptedTurnId = pending.turnId;
      }
      pending.reject(makeError());
    }
    record.pendingRpcRequests.clear();
    return interruptedTurnId;
  }
}

const toMiB = (bytes: number) => Math.round(bytes / 1024 / 1024);

/** User-facing copy: what happened, and what Station does on the next turn. */
function memoryExhaustedMessage(outcome: ChildWorkloadOutcome): string {
  const budget = outcome.memoryMaxBytes
    ? ` Its workload budget is ${toMiB(outcome.memoryMaxBytes)} MiB${outcome.memoryPeakBytes ? ` (peak ${toMiB(outcome.memoryPeakBytes)} MiB)` : ''}, shared by Codex and every command it runs.`
    : '';
  return `Codex ran out of memory and was stopped, along with the commands it was running.${budget} When the chat continues, Station tells Codex which commands were interrupted and to run memory-heavy steps one at a time.`;
}

/** Exported for the #4520 spawn-level test; the transport is its caller. */
export function spawnCodexProcess(
  extraEnv?: Record<string, string>,
  extraArgs?: string[],
  /** A session's own Station-owned TMPDIR (`session-tmpdir.ts`), never env-supplied. */
  tmpDir?: string,
  binaryPath?: unknown,
): ChildProcessWithoutNullStreams {
  // #4515: every `codex app-server` child (sessions, model listing) starts
  // here, so an engine the managed policy does not allow is refused before
  // anything is resolved or spawned.
  assertEngineAllowedByManagedPolicy('codex');
  // #4520: a managed policy's pinned binary, arguments and environment are
  // merged into every Codex launch (`managedEngineLaunch`).
  const launch = managedEngineLaunch(
    'codex',
    {
      command: engineProgramForLaunch(
        resolveEngineProgram('codex', { binaryPath }),
        findCliBinary,
      ),
      args: ['app-server', ...(extraArgs ?? [])],
      env: {
        ...process.env,
        PATH: resolveAugmentedPathSync(),
        ...extraEnv,
      } as Record<string, string | undefined>,
    },
    'station',
  );
  const invocation = cliInvocation(launch.command, [...launch.args]);
  // archive#1195: `extraArgs` carries `-c mcp_servers.<id>....` session-layer
  // config overrides (codex-mcp-passthrough.ts) — appended AFTER
  // `app-server` on the spawn argv itself, never written to any config
  // file and never touching the user's real `~/.codex/config.toml` (see
  // that module's header comment for why this is the wire-safe channel).
  //
  // archive#896 wave 2: `extraEnv` layers an app-home profile
  // (`CODEX_HOME`) over a copy of the process env; `childProcessEnvironment`
  // scrubs boot-internal secrets from that copy.
  //
  // #2663: PATH is the augmented search PATH the `codex` binary was resolved
  // from, as the Claude and ACP spawns already get through
  // `augmentedSpawnEnv`. An npm-installed codex is `#!/usr/bin/env node`;
  // found through a login-shell or mise directory the service PATH lacks, it
  // was adopted and then died with `env: node: No such file or directory`.
  // Layered UNDER `extraEnv`, so a per-connection override still wins.
  //
  // archive#1908: every real Codex `app-server` child gets a Station-owned
  // tmp dir Station reaps on a schedule (see `reapEngineSpawnTmpDir`).
  //
  // station#2072: `extraEnv` now carries per-connection env overrides, so
  // TMPDIR is merged LAST — matching the claude seam's documented "TMPDIR
  // is final" invariant. The sanitizer refuses a configured TMPDIR
  // outright; this ordering is the backstop that keeps Station's engine
  // spawn tmp dir authoritative even if one arrives anyway.
  //
  // #561: the app-server is detached (its own process group), so it
  // outlives a SIGKILLed Station. `spawnOwnedChild` records it in the
  // owned-process registry for the next startup sweep. A failed registry
  // write still spawns, as for every other owned child: refusing would turn
  // an unwritable or untrusted temp dir into a Codex outage, while the
  // in-process termination paths work either way. The record is released
  // only once the whole group has exited.
  const { proc, release } = spawnOwnedChild(
    invocation.command,
    invocation.args,
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: childProcessEnvironment({
        ...launch.env,
        TMPDIR: tmpDir ?? ensureEngineSpawnTmpDir(),
      }),
    },
  );
  releaseOwnedChildAfterGroupExit(proc, release);
  // All three stdio streams are pipes, so none of them is null.
  return proc as ChildProcessWithoutNullStreams;
}
