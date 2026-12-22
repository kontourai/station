import type { ApprovalMode } from '@kontourai/station-contracts/provider';
import type {
  ProviderInterruptTurnResult,
  ProviderSession,
} from '../adapter-shape.js';
import type { CodexChildWorkState } from './codex-adapter-child-work.js';
import type { CodexThreadSandbox } from './codex-approval-mode.js';
import type { CodexUsageLimitState } from './codex-usage-limit.js';
import type { EngineWorkloadNotices } from './engine-workload-notices.js';

export interface CodexProcessLike {
  readonly pid?: number;
  stdin: NodeJS.WritableStream;
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): this;
  on(event: 'error', listener: (error: Error) => void): this;
  once(
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): this;
  removeListener(
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): this;
}

export interface PendingRpcRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  /**
   * archive#3473 fix round: recorded so a forced teardown (`stopSession`, the
   * process `exit` handler) can tell whether a `turn/interrupt` request was
   * in flight for the turn it is about to force-reject, WITHOUT racing
   * `interruptTurn`'s own bookkeeping — inspecting what is synchronously
   * still pending in the map is the one signal available at the exact
   * moment of rejection.
   */
  method: string;
  /**
   * archive#3451 fix round D2: the turn a `turn/interrupt` request targets.
   * Without this, `rejectPendingRpcRequests`'s in-flight signal carried no
   * turn identity — `pendingRpcRequests` has no timeout eviction (entries
   * leave only via a matching response or a force-reject), so an
   * `interruptTurn` call the caller abandoned (the accept-then-abort race
   * cleanup gives up after ~5s but never cancels the RPC) could still be
   * pending when a LATER, unrelated turn's process death forces a
   * rejection — skipping that later turn's synthesis for an interrupt that
   * targeted a different one. Only set for `turn/interrupt`; every other
   * RPC method leaves it `undefined`.
   */
  turnId?: string;
  /**
   * #776: this request's own settlement cancels the session's open approvals
   * (the parent `turn/interrupt`, whose #2316 `finally` writes the cancel
   * reply). An unexpected-teardown door that rejects it leaves the approvals
   * to that reply rather than resolving them first, so #2880 still records
   * the reply's delivery.
   */
  settlesApprovals?: boolean;
}

/**
 * A JSON-RPC 2.0 request id exactly as the peer sent it (#562). Codex issues
 * its server requests with numeric ids and matches replies by value AND type,
 * so a reply carrying `"0"` for request `0` is silently dropped. Never
 * normalize this to a string; echo it back unchanged.
 */
export type JsonRpcId = string | number;

export interface PendingApprovalRequest {
  openedEventId?: string;
  allOffered?: boolean;
  /** Answered for this call only; no session grant is kept. */
  singleCall?: true;
  blocking?: boolean;
  rpcRequestId: JsonRpcId;
  method: string;
  title: string;
  threadId: string;
  payload: Record<string, unknown>;
  /**
   * Tool-level session-grant identity (`deriveApprovalToolName`), stored so
   * `respondToRequest` can remember an `acceptForSession` grant without
   * re-deriving it. Absent when the method has no stable tool identity.
   */
  toolName?: string;
}

/**
 * #2880: a decision Station wrote to Codex and is waiting to see
 * acknowledged (`serverRequest/resolved` naming `rpcRequestId`).
 */
export interface AwaitingApprovalAcknowledgement {
  /** Station's canonical request id (the one events carry). */
  requestId: string;
  rpcRequestId: JsonRpcId;
  /** `Date.now()`-style milliseconds when the reply was written. */
  sentAt: number;
  timer?: ReturnType<typeof setTimeout>;
  /** An `unacknowledged` has been published; a late ack supersedes it. */
  warned: boolean;
}

export interface CodexSessionRecord extends CodexUsageLimitState {
  boundToolHandler?: (params: unknown, rpcKey: string) => Promise<unknown>;
  boundChannelClosed?: boolean;
  boundChannelCurrent?: () => boolean;
  closeBoundTools?: () => Promise<void>;
  /**
   * The session's Station pre-tool policy, held for the engine's life even
   * without bound tools: Station reads its launch binding to restart a
   * session whose integrations or Agent changed at its next turn. Codex's
   * own MCP calls never pass through it.
   */
  launchPolicy?: unknown;
  boundToolApprovals?: Map<
    string,
    {
      resolve: (allowed: boolean) => void;
      turnId: string;
      rpcKey: string;
      toolName: string;
      allOffered: boolean;
    }
  >;
  cancelledBoundTurns?: Set<string>;
  /** Wire id to admitted dynamic call, including while policy is pending. */
  activeBoundRequests?: Map<
    string,
    { turnId: string; callId: string } | undefined
  >;
  cancelledBoundRequests?: Set<string>;
  preparedResumeBindingKey?: string;
  externalThreadId: string;
  codexThreadId: string;
  promptSuggestions?: boolean;
  sampledTurnId?: string;
  reportedApprovalReviewer?: import('@kontourai/station-contracts/provider').EngineApprovalReviewer;
  process: CodexProcessLike;
  session: ProviderSession;
  rpcRequestCounter: number;
  pendingRpcRequests: Map<string, PendingRpcRequest>;
  /** A native ID reused by another request stays unattributed (null). */
  turnInvocationIds: Map<string, string | null>;
  pendingApprovals: Map<string, PendingApprovalRequest>;
  /**
   * #776: a teardown door found an approval-settling `turn/interrupt` in
   * flight and left the open approvals to its #2316 cancel reply. Every
   * later door (a reap's own `exit`, a stdin error before the session
   * unregisters) leaves them too, since the rejected interrupt's `finally`
   * has not necessarily run yet.
   */
  approvalsLeftToInterrupt?: boolean;
  /**
   * Tool-level session grants from `acceptForSession` (mirrors
   * claude-adapter/station-agent-adapter `approvedTools`). Station's own
   * grant, on top of the decision Codex is sent: Station remembers the
   * tool name itself and
   * auto-accepts later calls without re-prompting. Dies with the session.
   */
  approvedTools: Set<string>;
  allGranted?: boolean;
  denyApprovals?: boolean;
  /**
   * The approval mode the latest turn ran at (`never` is full access), from
   * the posture it was sent. Absent until a turn sends one.
   */
  appliedApprovalMode?: ApprovalMode;
  /**
   * #2880: replies written and not yet acknowledged, keyed by
   * `jsonRpcIdKey(rpcRequestId)` so the wire id's type is part of the match.
   * Optional so hand-built fixtures stay valid; created on first use.
   * Settled at every session-end door (see `settleAcknowledgementWatches`).
   */
  awaitingAcknowledgements?: Map<string, AwaitingApprovalAcknowledgement>;
  /**
   * #2880: set at every session-end door once waiting replies are settled.
   * A reply written after that (a #2316 cancel run by a turn/interrupt the
   * teardown rejected) settles `unacknowledged` at once, with no window.
   */
  acknowledgementsClosed?: boolean;
  /**
   * #2559: the sandbox the thread runs in, from `thread/start`,
   * `thread/resume` or `thread/fork`'s own report, updated whenever a turn
   * sends a `sandboxPolicy`. `turn/start` takes no sandbox mode string, so
   * this is what a turn's sandbox actually is.
   */
  threadSandbox?: CodexThreadSandbox;
  activeTurnId?: string;
  activeTurnStartedAt?: number;
  /**
   * archive#3473 fix round: the turn id whose terminal (a real
   * `turn.completed`/`turn/completed{status:'failed'}`/`turn/interrupt`
   * success, or a synthesized orphaned-turn `runtime.error`) has already been
   * published. `publishOrphanedTurnFailure` reads this instead of inferring
   * "no terminal yet" from `activeTurnId` alone — `activeTurnId` answers a
   * DIFFERENT question (is codex still tracking this turn) that stopped
   * being equivalent to "has a terminal been published" the moment
   * `interruptTurn` needed to leave `activeTurnId` untouched on a failed
   * RPC (see `interruptTurn`'s own comment). Reset to `undefined` whenever a
   * new turn starts.
   */
  terminalPublishedForTurnId?: string;
  lastSessionState: 'idle' | 'running' | 'errored';
  turnOutput: Map<string, string>;
  /**
   * `turnId → itemId` of the agent message `turnOutput` last grew from.
   * Codex streams each commentary update as its own `agentMessage` item, and
   * the items carry no whitespace between them, so a turn's updates ran
   * together ("…the PR.The focused tests…"). A change of item is where the
   * adapter inserts the paragraph break. Optional so existing records and
   * fixtures stay valid; created on first use.
   */
  turnOutputItemId?: Map<string, string>;
  /** #6856: `turnId → index` where that last agent message starts. */
  turnFinalMessageStart?: Map<string, number>;
  /**
   * #6860: the agent message streaming now, and where it starts in its turn's
   * output (its paragraph break included). `abandoned` once Codex says it
   * lost the stream and will retry: Codex never completes that message, and
   * the next attempt writes the reply again, usually under another item id.
   */
  /**
   * #6860: the turn Codex last retried and the messages it has streamed since.
   * A message it completes without streaming exists only in its completion.
   */
  retriedTurn?: { turnId: string; written: Set<string> };
  openAgentMessage?: {
    turnId: string;
    itemId: string;
    start: number;
    /** Where its own text starts, after that paragraph break. */
    textStart?: number;
    abandoned?: true;
    /** The retry opened this same item id again: its next text is new. */
    restarted?: true;
  };
  toolNames: Map<string, string>;
  /**
   * `itemId → { toolName, turnId }` for tool items whose `tool.started` has
   * been published and whose completion has not arrived. Doubles as the
   * completion guard (an unknown id is ignored) and, since station#1569
   * (item 4), as what the session-end settle iterates: an entry still here
   * when the SESSION ends can never report, and is published as
   * `tool.completed` status `'unresolved'` on the turn that ISSUED it.
   *
   * `turnId` is captured at start rather than read from `activeTurnId` at
   * settle time. Codex serialises turns today, so the two agree — but one is
   * the fact and the other is a coincidence of the current concurrency
   * model.
   */
  openToolCalls: Map<string, { toolName: string; turnId: string }>;
  /**
   * Private quota-cache routing identity, resolved when this app-server
   * process starts. It must never be copied into runtime events.
   */
  quotaConnectionId?: string;
  quotaAccountScope?: 'profile' | 'global';
  quotaCacheKey?: string;
  /**
   * Set by `CodexAdapterTransport.stopSession` before killing the process so
   * the process `exit` handler can tell an intentional stop apart from a
   * crash/natural exit and skip re-running the settle-and-publish logic
   * (avoids a duplicate `session.exited`, since `kill()` may synchronously
   * emit `exit` in some process implementations, including the test
   * doubles).
   */
  stopped: boolean;
  /**
   * #5113: workload notices Codex has not been told yet. The transport
   * steers them into a running turn; otherwise they go with the next
   * `turn/start` input.
   */
  workloadNotices?: EngineWorkloadNotices;
  /**
   * Set while a notification is waiting on I/O (an image read from the host);
   * the transport delivers this session's later notifications after it.
   */
  pendingHostImageRead?: Promise<void>;
  /**
   * Notifications waiting, in arrival order, behind
   * {@link pendingHostImageRead}. Never longer than the transport's
   * `MAX_QUEUED_NOTIFICATIONS`.
   */
  queuedNotifications?: Array<() => Promise<void> | undefined>;
  /**
   * Publishes the pending host image read's terminal NOW, synchronously, with
   * the deadline's outcome. Set only while such a read is pending.
   */
  settleHostImageReadNow?: () => void;
  terminationPromise?: Promise<void>;
  /** Total raw stdout bytes accepted while a bounded adoption/recovery phase is active. */
  stdoutIngressLimit?: {
    maxBytes: number;
    observedBytes: number;
    exceeded: boolean;
  };
  /** Forked cumulative usage includes source history and is withheld until a durable baseline exists. */
  withholdCumulativeUsage?: boolean;
  cumulativeUsageWithheldWarningPublished?: boolean;
  /**
   * #2458: this session's Codex subagents as child work
   * (`codex-adapter-child-work.ts`). Created on first use.
   */
  childModelAcceptsImages?: (modelId: string | undefined) => boolean;
  childWork?: CodexChildWorkState;
  /**
   * The absolute `CODEX_HOME` this session's app-server was spawned under,
   * where Codex writes every thread's rollout (a child's included). Absent
   * when the home was not an absolute path, so no transcript is offered.
   */
  codexHome?: string;
  /**
   * #2486 review: single-flight guard for the parent's own `turn/interrupt`.
   * `stopProviderTask` (per-child) and `interruptTurn`'s cascade (plain
   * Stop) can both reach the parent step for the SAME record — e.g. two
   * concurrent per-child stops for different children of one parent. Set
   * while a parent interrupt is in flight so a second caller awaits the
   * SAME RPC instead of sending its own; cleared once it settles.
   */
  parentInterruptInFlight?: {
    turnId: string;
    promise: Promise<ProviderInterruptTurnResult>;
  };
  /**
   * #2486: turns that already published their terminal, newest last and
   * bounded. Unlike `terminalPublishedForTurnId`, a new turn starting does
   * not reset it, so an interrupt that resolves after its turn ended AND a
   * newer turn began still sees that its turn already has a terminal.
   */
  recentTerminalTurnIds?: string[];
}

const RECENT_TERMINAL_TURN_LIMIT = 16;

/** Record that `turnId`'s terminal has been published (or is about to be). */
export function markCodexTurnTerminal(
  record: CodexSessionRecord,
  turnId: string | undefined,
): void {
  record.terminalPublishedForTurnId = turnId;
  if (!turnId) return;
  const recent = (record.recentTerminalTurnIds ?? []).filter(
    (id) => id !== turnId,
  );
  recent.push(turnId);
  record.recentTerminalTurnIds = recent.slice(-RECENT_TERMINAL_TURN_LIMIT);
}

/** Whether `turnId` has already published its terminal. */
export function codexTurnAlreadyTerminal(
  record: CodexSessionRecord,
  turnId: string,
): boolean {
  return (
    record.terminalPublishedForTurnId === turnId ||
    (record.recentTerminalTurnIds ?? []).includes(turnId)
  );
}
