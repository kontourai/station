/**
 * Durable, event-driven reactive watches (`watch_pull_request` and
 * `watch_workflow_run`).
 *
 * Registers durable SQLite subscriptions scoped to the verified calling
 * Session so an agent sleeps at 0 tokens and wakes only when a matching
 * Telltale / webhook event arrives — zero polling loops.
 *
 * - `until: 'checks'` always evaluates the authoritative required check set
 *   for the PR's exact current head commit (pending, failed, passed, truncated,
 *   approval-required) rather than settling on the first workflow, a stale SHA,
 *   a missing SHA, or an unrelated workflow.
 * - Wakes are persisted in a durable SQLite outbox (`reactive_watch_wakes`)
 *   keyed by an idempotent `delivery_key` (`reactive-watch:<watchId>:<key>`).
 *   A watch is NEVER marked `terminal` until the conversation inbox accepts
 *   the wake; capacity refusals and restarts retry the exact same key
 *   idempotently.
 */

import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import type { AutomationEvent } from '@kontourai/station-contracts/automation';
import type { IPullRequestProvider } from '@kontourai/station-contracts/pull-request-provider';
import type {
  ReactivePullRequestWatchFilter,
  ReactivePullRequestWatchUntil,
  ReactiveWatchKind,
  ReactiveWatchRecord,
  ReactiveWorkflowRunWatchFilter,
} from '@kontourai/station-contracts/pull-request-watch';
import { applyWalJournalMode } from '../../utils/sqlite-wal.js';
import type { FeaturePreviewSelector } from '../feature-previews/feature-preview-registry.js';
import { sameGitHubRepository } from './github-workflow-run.js';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (
    path: string,
    options?: { timeout?: number },
  ) => {
    exec(sql: string): void;
    prepare(sql: string): {
      run: (...args: unknown[]) => { changes?: number | bigint };
      get: (...args: unknown[]) => unknown;
      all: (...args: unknown[]) => unknown[];
    };
    close(): void;
  };
};

const MAX_ACTIVE_PER_CONVERSATION = 16;
const MAX_ACTIVE_TOTAL = 256;
const SHA_PATTERN = /^[0-9a-f]{40}$/i;
const PASSING_CHECK_CONCLUSIONS = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);

const REACTIVE_WATCH_CLIENT_TURN_PREFIX = 'reactive-watch:';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS reactive_watches (
  watch_id TEXT PRIMARY KEY,
  dedupe_hash TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pull-request', 'workflow-run')),
  session_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  repository TEXT NOT NULL,
  filter_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('armed', 'terminal', 'cancelled')),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  last_event_key TEXT,
  terminal_reason TEXT
);
CREATE INDEX IF NOT EXISTS reactive_watches_armed
  ON reactive_watches(state, repository);
CREATE INDEX IF NOT EXISTS reactive_watches_conversation
  ON reactive_watches(conversation_id, state);

CREATE TABLE IF NOT EXISTS reactive_watch_wakes (
  delivery_key TEXT PRIMARY KEY,
  watch_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  event_key TEXT NOT NULL,
  event_json TEXT NOT NULL,
  message TEXT NOT NULL,
  terminal INTEGER NOT NULL CHECK (terminal IN (0, 1)),
  terminal_reason TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reactive_watch_wakes_pending
  ON reactive_watch_wakes(status, created_at_ms);
`;

export interface ReactiveWatchPullRequestCheck {
  readonly name: string;
  readonly completed: boolean;
  readonly conclusion: string | null;
  readonly required: boolean;
  readonly approvalRequired?: boolean;
  readonly actionsRunId?: string;
}

export interface ReactiveWatchPullRequestObservation {
  readonly state: 'OPEN' | 'CLOSED' | 'MERGED';
  readonly headSha: string;
  readonly checks: readonly ReactiveWatchPullRequestCheck[];
  readonly checksTruncated: boolean;
  readonly reviewGateSatisfied?: boolean;
}

export type ReactiveWatchPullRequestObserver = (input: {
  repository: string;
  pullRequestNumber: number;
}) => Promise<ReactiveWatchPullRequestObservation | undefined>;

export async function observeGitHubWatch(
  providers: readonly IPullRequestProvider[],
  {
    repository,
    pullRequestNumber,
  }: Parameters<ReactiveWatchPullRequestObserver>[0],
): Promise<ReactiveWatchPullRequestObservation | undefined> {
  const [owner, name] = repository.split('/');
  if (!owner || !name) return undefined;
  const github = providers.find(
    (p) =>
      p.id === 'github' &&
      p.canServeHost('github.com') &&
      p.getFeedbackObservation,
  );
  const result = await github?.getFeedbackObservation?.(
    { host: 'github.com', repository: { owner, name } },
    String(pullRequestNumber),
  );
  if (result?.state !== 'observed') return undefined;
  const { state, headSha, checks, checksTruncated } = result.observation;
  return { state, headSha, checks, checksTruncated };
}

export interface ReactiveWatchWakePayload {
  ownerUserId: string;
  deliveryKey: string;
  watch: ReactiveWatchRecord;
  event: AutomationEvent;
  terminal: boolean;
  terminalReason?: string;
  message: string;
}

export type ReactiveWatchWakeDeliveryResult =
  | Readonly<{ status: 'accepted' }>
  | Readonly<{ status: 'retry'; reason: string }>
  | Readonly<{ status: 'rejected'; reason: string }>;

export interface ReactiveWatchPendingWake {
  deliveryKey: string;
  watchId: string;
  conversationId: string;
  eventKey: string;
  terminal: boolean;
  terminalReason?: string;
  status: 'pending' | 'accepted' | 'failed';
  attempts: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export type ReactiveWatchRegisterResult =
  | Readonly<{
      status: 'armed' | 'already-armed';
      watch: ReactiveWatchRecord;
    }>
  | Readonly<{ status: 'capacity'; error: string }>;

interface WatchRow {
  watch_id: string;
  kind: ReactiveWatchKind;
  session_id: string;
  conversation_id: string;
  owner_user_id: string;
  repository: string;
  filter_json: string;
  state: 'armed' | 'terminal' | 'cancelled';
  created_at_ms: number;
  updated_at_ms: number;
  last_event_key: string | null;
  terminal_reason: string | null;
}

interface WakeRow {
  delivery_key: string;
  watch_id: string;
  conversation_id: string;
  event_key: string;
  event_json: string;
  message: string;
  terminal: number;
  terminal_reason: string | null;
  status: 'pending' | 'accepted' | 'failed';
  attempts: number;
  last_error: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

interface MatchOutcome {
  matched: boolean;
  terminal: boolean;
  terminalReason?: string;
  wakeKey?: string;
  detail?: string;
}

function rowToRecord(row: WatchRow): ReactiveWatchRecord {
  return {
    id: row.watch_id,
    kind: row.kind,
    sessionId: row.session_id,
    conversationId: row.conversation_id,
    repository: row.repository,
    filter: JSON.parse(row.filter_json) as ReactiveWatchRecord['filter'],
    state: row.state,
    createdAt: new Date(row.created_at_ms).toISOString(),
    updatedAt: new Date(row.updated_at_ms).toISOString(),
    ...(row.last_event_key ? { lastEventKey: row.last_event_key } : {}),
    ...(row.terminal_reason ? { terminalReason: row.terminal_reason } : {}),
  };
}

function wakeRowToRecord(row: WakeRow): ReactiveWatchPendingWake {
  return {
    deliveryKey: row.delivery_key,
    watchId: row.watch_id,
    conversationId: row.conversation_id,
    eventKey: row.event_key,
    terminal: row.terminal === 1,
    ...(row.terminal_reason ? { terminalReason: row.terminal_reason } : {}),
    status: row.status,
    attempts: row.attempts,
    ...(row.last_error ? { lastError: row.last_error } : {}),
    createdAt: new Date(row.created_at_ms).toISOString(),
    updatedAt: new Date(row.updated_at_ms).toISOString(),
  };
}

function dedupeHash(
  conversationId: string,
  kind: ReactiveWatchKind,
  repository: string,
  filter: unknown,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([conversationId, kind, repository.toLowerCase(), filter]),
    )
    .digest('hex');
}

function buildWakeMessage(
  watch: ReactiveWatchRecord,
  event: AutomationEvent,
  terminal: boolean,
  terminalReason?: string,
  detail?: string,
): string {
  const statusLine = terminal
    ? `Watch ${watch.id} reached terminal state (${terminalReason ?? 'completed'}) and was automatically cleaned up.`
    : `Watch ${watch.id} matched an update and remains armed.`;
  return [
    `[Station Reactive Watch — ${watch.kind} on ${watch.repository}]`,
    statusLine,
    ...(detail ? [detail] : []),
    `Event: ${event.type} (${event.semanticKey})`,
    JSON.stringify(event.fields),
    '[/Station Reactive Watch]',
  ].join('\n');
}

function normalizeSha(value: string | undefined): string | undefined {
  if (!value || !SHA_PATTERN.test(value)) return undefined;
  return value.toLowerCase();
}

function evaluateAuthoritativePullRequestChecks(
  observation: ReactiveWatchPullRequestObservation,
  eventSha: string,
  pinnedHeadSha: string | undefined,
): MatchOutcome {
  if (observation.state !== 'OPEN') {
    const merged = observation.state === 'MERGED';
    const reason = merged ? 'merged' : 'closed_unmerged';
    return {
      matched: true,
      terminal: true,
      terminalReason: reason,
      wakeKey: `pr:${reason}:${observation.headSha.toLowerCase()}`,
      detail: `Authoritative PR state: ${observation.state} (head ${observation.headSha}).`,
    };
  }
  const authoritativeHead = normalizeSha(observation.headSha);
  if (!authoritativeHead || authoritativeHead !== eventSha) {
    // Stale SHA or event from an unrelated branch/PR.
    return { matched: false, terminal: false };
  }
  if (pinnedHeadSha && pinnedHeadSha !== authoritativeHead) {
    // PR head moved past the pinned headSha; do not settle on stale SHA.
    return { matched: false, terminal: false };
  }

  const current = observation.checks.filter(
    (check) => check.conclusion?.toUpperCase() !== 'STALE',
  );
  const required = current.filter((check) => check.required);
  // Unknown requirements and review approval alone cannot establish CI success.
  const gate = required;

  const failed = gate.filter(
    (check) =>
      !check.approvalRequired &&
      check.completed &&
      check.conclusion !== null &&
      !PASSING_CHECK_CONCLUSIONS.has(check.conclusion.toUpperCase()),
  );
  if (failed.length > 0) {
    const scopeLabel = 'required checks';
    const names = failed
      .slice(0, 10)
      .map((check) => `${check.name} (${check.conclusion})`)
      .join(', ');
    return {
      matched: true,
      terminal: true,
      terminalReason: 'checks_failed',
      wakeKey: `checks:${authoritativeHead}:failed`,
      detail: `Authoritative ${scopeLabel} failed on ${authoritativeHead}: ${names}.`,
    };
  }

  const approvalRequired = gate.some((check) => check.approvalRequired);
  const pending = gate.some(
    (check) => !check.completed || check.conclusion === null,
  );
  const passed =
    !approvalRequired &&
    !observation.checksTruncated &&
    gate.length > 0 &&
    !pending;
  if (passed) {
    const scopeLabel = 'required checks';
    const names = gate
      .slice(0, 10)
      .map((check) => check.name)
      .join(', ');
    return {
      matched: true,
      terminal: true,
      terminalReason: 'checks_passed',
      wakeKey: `checks:${authoritativeHead}:passed`,
      detail: names
        ? `All authoritative ${scopeLabel} passed on ${authoritativeHead}: ${names}.`
        : `Authoritative review/check gate passed on ${authoritativeHead}.`,
    };
  }

  // Required checks are still pending, truncated, awaiting approval, or not yet reported.
  return { matched: false, terminal: false };
}

export interface ReactiveWatchServiceOptions {
  /** SQLite file path or `:memory:`. */
  dbPath: string;
  /**
   * Live Feature Preview selector (`github-automation-actions`). When
   * provided and disabled, events and pending wake flushes are ignored and
   * queued inbox wakes are refused at placement.
   */
  preview?: FeaturePreviewSelector | undefined;
  /**
   * Authoritative pull request observer (e.g. GitHub GraphQL
   * `statusCheckRollup` with `isRequired(pullRequestNumber)`). Required to
   * settle `until: 'checks'` watches — absent or failing observer fails closed.
   */
  observePullRequest?: ReactiveWatchPullRequestObserver;
  /**
   * Whether the chat of a watch may still hear of it. Asked before GitHub is
   * read for it and again right before a wake is handed over. A watch refused
   * here ends: nothing is read for it any more and its place is free. Throws
   * when Station cannot tell; then nothing is handed over and nothing ends.
   */
  mayWake?: (watch: {
    sessionId: string;
    conversationId: string;
    ownerUserId: string;
  }) => boolean;
  /**
   * Durable wake delivery sink (e.g. `ThreadInboxDelivery.submit`). A watch
   * transitions to `terminal` ONLY after `deliverWake` returns
   * `{ status: 'accepted' }`.
   */
  deliverWake?: (
    payload: ReactiveWatchWakePayload,
  ) =>
    | ReactiveWatchWakeDeliveryResult
    | Promise<ReactiveWatchWakeDeliveryResult>;
  /**
   * Convenience callback for tests without a full inbox sink. Resolved call
   * counts as `{ status: 'accepted' }`; thrown error counts as `{ status: 'retry' }`.
   */
  onWake?: (payload: ReactiveWatchWakePayload) => void | Promise<void>;
  now?: () => number;
}

export class ReactiveWatchService {
  private readonly db: InstanceType<typeof DatabaseSync>;
  private readonly now: () => number;
  private readonly preview?: FeaturePreviewSelector;
  private readonly observePullRequest?: ReactiveWatchPullRequestObserver;
  private readonly deliverWakeFn?: ReactiveWatchServiceOptions['deliverWake'];
  private readonly mayWake?: ReactiveWatchServiceOptions['mayWake'];
  private readonly onWake?: ReactiveWatchServiceOptions['onWake'];
  private closed = false;

  constructor(options: ReactiveWatchServiceOptions) {
    if (options.dbPath !== ':memory:') {
      mkdirSync(dirname(options.dbPath), { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(options.dbPath, { timeout: 5_000 });
    if (options.dbPath !== ':memory:') {
      applyWalJournalMode(this.db, { store: 'reactive watches' });
      try {
        chmodSync(options.dbPath, 0o600);
      } catch {
        // File permissions may not be settable on non-POSIX filesystems.
      }
    }
    this.db.exec(SCHEMA);
    this.now = options.now ?? Date.now;
    this.preview = options.preview;
    this.observePullRequest = options.observePullRequest;
    this.deliverWakeFn = options.deliverWake;
    this.mayWake = options.mayWake;
    this.onWake = options.onWake;
  }

  private isEnabled(): boolean {
    if (!this.preview) return true;
    return this.preview.select({ enabled: () => true, disabled: () => false });
  }

  /**
   * Placement guard for `ThreadInboxDelivery`: refuses queued `reactive-watch:`
   * entries when the preview is turned off or the watch no longer belongs to
   * that conversation.
   */
  placementRefusal(input: {
    conversationId: string;
    clientTurnId: string;
  }): { reasonCode: string; reason: string } | undefined {
    if (!input.clientTurnId.startsWith(REACTIVE_WATCH_CLIENT_TURN_PREFIX)) {
      return undefined;
    }
    if (!this.isEnabled()) {
      return {
        reasonCode: 'feature_preview_disabled',
        reason:
          'Enable GitHub automation Tasks in Settings → Advanced → Feature previews.',
      };
    }
    if (this.closed) {
      return {
        reasonCode: 'reactive_watches_unavailable',
        reason: 'Reactive watches are unavailable on this Station.',
      };
    }
    try {
      const wake = this.db
        .prepare(
          'SELECT watch_id, conversation_id FROM reactive_watch_wakes WHERE delivery_key = ?',
        )
        .get(input.clientTurnId) as
        | { watch_id: string; conversation_id: string }
        | undefined;
      if (!wake || wake.conversation_id !== input.conversationId) {
        return {
          reasonCode: 'reactive_watch_invalid',
          reason:
            'Reactive watch delivery no longer matches this conversation.',
        };
      }
      const watch = this.db
        .prepare('SELECT * FROM reactive_watches WHERE watch_id = ?')
        .get(wake.watch_id) as WatchRow | undefined;
      const allowed = watch && this.wakeAllowed(watch);
      if (allowed === 'unknown')
        throw new Error('Station cannot tell whose chat this is.');
      if (!watch || watch.state === 'cancelled' || allowed === 'no') {
        return {
          reasonCode: 'reactive_watch_cancelled',
          reason: 'This reactive watch was cancelled.',
        };
      }
      return undefined;
    } catch {
      return {
        reasonCode: 'reactive_watches_unavailable',
        reason: 'Reactive watch state is unavailable.',
      };
    }
  }

  registerPullRequestWatch(input: {
    sessionId: string;
    conversationId: string;
    ownerUserId: string;
    repository: string;
    pullRequestNumber: number;
    until?: ReactivePullRequestWatchUntil;
    headSha?: string;
  }): ReactiveWatchRegisterResult {
    const normalizedHeadSha = input.headSha?.toLowerCase();
    const filter: ReactivePullRequestWatchFilter = {
      pullRequestNumber: input.pullRequestNumber,
      until: input.until ?? 'merged',
      ...(normalizedHeadSha ? { headSha: normalizedHeadSha } : {}),
    };
    return this.register({
      kind: 'pull-request',
      sessionId: input.sessionId,
      conversationId: input.conversationId,
      ownerUserId: input.ownerUserId,
      repository: input.repository,
      filter,
    });
  }

  registerWorkflowRunWatch(input: {
    sessionId: string;
    conversationId: string;
    ownerUserId: string;
    repository: string;
    workflowPath?: string;
    runId?: string;
    headBranch?: string;
    headSha?: string;
    conclusions?: readonly string[];
    oneShot?: boolean;
  }): ReactiveWatchRegisterResult {
    const normalizedHeadSha = input.headSha?.toLowerCase();
    const filter: ReactiveWorkflowRunWatchFilter = {
      ...(input.workflowPath ? { workflowPath: input.workflowPath } : {}),
      ...(input.runId ? { runId: input.runId } : {}),
      ...(input.headBranch ? { headBranch: input.headBranch } : {}),
      ...(normalizedHeadSha ? { headSha: normalizedHeadSha } : {}),
      ...(input.conclusions?.length
        ? { conclusions: [...input.conclusions].sort() }
        : {}),
      oneShot: input.oneShot ?? true,
    };
    return this.register({
      kind: 'workflow-run',
      sessionId: input.sessionId,
      conversationId: input.conversationId,
      ownerUserId: input.ownerUserId,
      repository: input.repository,
      filter,
    });
  }

  private register(input: {
    kind: ReactiveWatchKind;
    sessionId: string;
    conversationId: string;
    ownerUserId: string;
    repository: string;
    filter: ReactivePullRequestWatchFilter | ReactiveWorkflowRunWatchFilter;
  }): ReactiveWatchRegisterResult {
    const hash = dedupeHash(
      input.conversationId,
      input.kind,
      input.repository,
      input.filter,
    );
    const existing = this.db
      .prepare(
        `SELECT * FROM reactive_watches WHERE dedupe_hash = ? AND state = 'armed'`,
      )
      .get(hash) as WatchRow | undefined;
    if (existing) {
      return { status: 'already-armed', watch: rowToRecord(existing) };
    }
    const perConv = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS count FROM reactive_watches WHERE conversation_id = ? AND state = 'armed'`,
        )
        .get(input.conversationId) as { count: number }
    ).count;
    if (perConv >= MAX_ACTIVE_PER_CONVERSATION) {
      return {
        status: 'capacity',
        error: `This conversation already has ${MAX_ACTIVE_PER_CONVERSATION} active watches.`,
      };
    }
    const total = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS count FROM reactive_watches WHERE state = 'armed'`,
        )
        .get() as { count: number }
    ).count;
    if (total >= MAX_ACTIVE_TOTAL) {
      return {
        status: 'capacity',
        error: `Station active watch limit (${MAX_ACTIVE_TOTAL}) reached.`,
      };
    }
    const id = `rw_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
    const ts = this.now();
    this.db
      .prepare(
        `INSERT INTO reactive_watches
           (watch_id, dedupe_hash, kind, session_id, conversation_id, owner_user_id,
            repository, filter_json, state, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'armed', ?, ?)`,
      )
      .run(
        id,
        hash,
        input.kind,
        input.sessionId,
        input.conversationId,
        input.ownerUserId,
        input.repository.toLowerCase(),
        JSON.stringify(input.filter),
        ts,
        ts,
      );
    const row = this.db
      .prepare('SELECT * FROM reactive_watches WHERE watch_id = ?')
      .get(id) as WatchRow;
    return { status: 'armed', watch: rowToRecord(row) };
  }

  listWatches(conversationId: string): ReactiveWatchRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM reactive_watches WHERE conversation_id = ? ORDER BY created_at_ms DESC`,
      )
      .all(conversationId) as WatchRow[];
    return rows.map(rowToRecord);
  }

  listPendingWakes(conversationId?: string): ReactiveWatchPendingWake[] {
    const rows = (
      conversationId
        ? this.db
            .prepare(
              `SELECT * FROM reactive_watch_wakes WHERE status = 'pending' AND conversation_id = ? ORDER BY created_at_ms ASC`,
            )
            .all(conversationId)
        : this.db
            .prepare(
              `SELECT * FROM reactive_watch_wakes WHERE status = 'pending' ORDER BY created_at_ms ASC`,
            )
            .all()
    ) as WakeRow[];
    return rows.map(wakeRowToRecord);
  }

  /**
   * Matches an incoming normalized Telltale/automation event against all
   * armed watches, persists wakes durably, and dispatches them idempotently.
   * Terminal state is recorded ONLY once the inbox accepts the wake.
   */
  async handleEvent(
    event: AutomationEvent,
  ): Promise<ReactiveWatchWakePayload[]> {
    if (this.closed || !this.isEnabled()) return [];
    const repo = event.fields.repository;
    if (!repo) return [];
    const rows = this.db
      .prepare(
        `SELECT * FROM reactive_watches WHERE state = 'armed' AND repository = ?`,
      )
      .all(repo.toLowerCase()) as WatchRow[];
    const delivered: ReactiveWatchWakePayload[] = [];
    const observationCache = new Map<
      string,
      ReactiveWatchPullRequestObservation | undefined
    >();

    for (const row of rows) {
      if (this.closed || !this.isEnabled()) break;
      if (!sameGitHubRepository(repo, row.repository)) continue;
      // Known: an event that comes while Station cannot tell is not kept.
      if (this.wakeAllowed(row) !== 'yes') continue;

      // If this watch already has an undelivered terminal wake in the durable
      // outbox, retry that wake rather than creating a second match.
      const pendingTerminal = this.db
        .prepare(
          `SELECT * FROM reactive_watch_wakes WHERE watch_id = ? AND terminal = 1 AND status = 'pending' ORDER BY created_at_ms ASC LIMIT 1`,
        )
        .get(row.watch_id) as WakeRow | undefined;
      if (pendingTerminal) {
        const retried = await this.deliverWakeRow(pendingTerminal);
        if (retried) delivered.push(retried);
        continue;
      }

      if (row.last_event_key === event.semanticKey) continue;
      const watch = rowToRecord(row);
      const match =
        watch.kind === 'pull-request'
          ? await this.matchPullRequestWatch(
              watch,
              watch.filter as ReactivePullRequestWatchFilter,
              event,
              observationCache,
            )
          : matchWorkflowRunWatch(
              watch.filter as ReactiveWorkflowRunWatchFilter,
              event,
            );
      if (!match.matched) continue;

      const wakeKey = match.wakeKey ?? event.semanticKey;
      const deliveryKey = `${REACTIVE_WATCH_CLIENT_TURN_PREFIX}${watch.id}:${wakeKey}`;
      const existingWake = this.db
        .prepare('SELECT * FROM reactive_watch_wakes WHERE delivery_key = ?')
        .get(deliveryKey) as WakeRow | undefined;

      if (existingWake) {
        if (existingWake.status === 'accepted') {
          if (existingWake.terminal === 1 && row.state === 'armed') {
            this.markWatchDelivered(
              watch.id,
              true,
              existingWake.event_key,
              existingWake.terminal_reason ?? undefined,
              this.now(),
            );
          }
          continue;
        }
        if (existingWake.status === 'pending') {
          const retried = await this.deliverWakeRow(existingWake);
          if (retried) delivered.push(retried);
        }
        continue;
      }

      const ts = this.now();
      const message = buildWakeMessage(
        watch,
        event,
        match.terminal,
        match.terminalReason,
        match.detail,
      );
      this.db
        .prepare(
          `INSERT OR IGNORE INTO reactive_watch_wakes
             (delivery_key, watch_id, conversation_id, event_key, event_json,
              message, terminal, terminal_reason, status, attempts, last_error,
              created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, NULL, ?, ?)`,
        )
        .run(
          deliveryKey,
          watch.id,
          watch.conversationId,
          event.semanticKey,
          JSON.stringify(event),
          message,
          match.terminal ? 1 : 0,
          match.terminalReason ?? null,
          ts,
          ts,
        );
      const persisted = this.db
        .prepare('SELECT * FROM reactive_watch_wakes WHERE delivery_key = ?')
        .get(deliveryKey) as WakeRow | undefined;
      if (persisted && persisted.status === 'pending') {
        const accepted = await this.deliverWakeRow(persisted);
        if (accepted) delivered.push(accepted);
      }
    }
    return delivered;
  }

  /**
   * Retries every durably persisted pending wake (for restart recovery and
   * after inbox capacity clears). Safe to call repeatedly: every delivery uses
   * its stable idempotent `deliveryKey`.
   */
  async flushPendingWakes(
    conversationId?: string,
  ): Promise<ReactiveWatchWakePayload[]> {
    if (this.closed || !this.isEnabled()) return [];
    const pendingRows = (
      conversationId
        ? this.db
            .prepare(
              `SELECT * FROM reactive_watch_wakes WHERE status = 'pending' AND conversation_id = ? ORDER BY created_at_ms ASC`,
            )
            .all(conversationId)
        : this.db
            .prepare(
              `SELECT * FROM reactive_watch_wakes WHERE status = 'pending' ORDER BY created_at_ms ASC`,
            )
            .all()
    ) as WakeRow[];
    const delivered: ReactiveWatchWakePayload[] = [];
    for (const wakeRow of pendingRows) {
      if (this.closed || !this.isEnabled()) break;
      const accepted = await this.deliverWakeRow(wakeRow);
      if (accepted) delivered.push(accepted);
    }
    return delivered;
  }

  /**
   * Whether this watch may wake its chat now. `no` ends it; `unknown` (Station
   * cannot read whose chat it is) hands nothing over and ends nothing.
   */
  private wakeAllowed(row: WatchRow): 'yes' | 'no' | 'unknown' {
    try {
      if (
        !this.mayWake ||
        this.mayWake({
          sessionId: row.session_id,
          conversationId: row.conversation_id,
          ownerUserId: row.owner_user_id,
        })
      )
        return 'yes';
    } catch {
      return 'unknown';
    }
    this.db
      .prepare(
        `UPDATE reactive_watches
            SET state = 'cancelled', updated_at_ms = ?, terminal_reason = 'chat_not_owners'
          WHERE watch_id = ? AND state = 'armed'`,
      )
      .run(this.now(), row.watch_id);
    return 'no';
  }

  private async deliverWakeRow(
    wakeRow: WakeRow,
  ): Promise<ReactiveWatchWakePayload | undefined> {
    const watchRow = this.db
      .prepare('SELECT * FROM reactive_watches WHERE watch_id = ?')
      .get(wakeRow.watch_id) as WatchRow | undefined;
    const allowed = watchRow && this.wakeAllowed(watchRow);
    if (allowed === 'unknown') return undefined;
    if (!watchRow || watchRow.state === 'cancelled' || allowed === 'no') {
      const ts = this.now();
      this.db
        .prepare(
          `UPDATE reactive_watch_wakes
              SET status = 'failed', last_error = 'watch_cancelled', updated_at_ms = ?
            WHERE delivery_key = ? AND status = 'pending'`,
        )
        .run(ts, wakeRow.delivery_key);
      return undefined;
    }

    const watch = rowToRecord(watchRow);
    const event = JSON.parse(wakeRow.event_json) as AutomationEvent;
    const terminal = wakeRow.terminal === 1;
    const terminalReason = wakeRow.terminal_reason ?? undefined;
    const payload: ReactiveWatchWakePayload = {
      deliveryKey: wakeRow.delivery_key,
      ownerUserId: watchRow.owner_user_id,
      watch: {
        ...watch,
        state: terminal ? 'terminal' : watch.state,
        lastEventKey: wakeRow.event_key,
        ...(terminalReason ? { terminalReason } : {}),
      },
      event,
      terminal,
      ...(terminalReason ? { terminalReason } : {}),
      message: wakeRow.message,
    };

    const result = await this.invokeDelivery(payload);
    if (this.closed) return undefined;
    const ts = this.now();
    if (result.status === 'accepted') {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db
          .prepare(
            `UPDATE reactive_watch_wakes
                SET status = 'accepted', attempts = attempts + 1, last_error = NULL, updated_at_ms = ?
              WHERE delivery_key = ?`,
          )
          .run(ts, wakeRow.delivery_key);
        this.markWatchDelivered(
          watch.id,
          terminal,
          wakeRow.event_key,
          terminalReason,
          ts,
        );
        this.db.exec('COMMIT');
      } catch (error) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          // Ignore rollback failure.
        }
        throw error;
      }
      const updatedWatchRow = this.db
        .prepare('SELECT * FROM reactive_watches WHERE watch_id = ?')
        .get(watch.id) as WatchRow | undefined;
      return {
        ...payload,
        watch: updatedWatchRow ? rowToRecord(updatedWatchRow) : payload.watch,
      };
    }

    if (result.status === 'retry') {
      this.db
        .prepare(
          `UPDATE reactive_watch_wakes
              SET attempts = attempts + 1, last_error = ?, updated_at_ms = ?
            WHERE delivery_key = ? AND status = 'pending'`,
        )
        .run(result.reason, ts, wakeRow.delivery_key);
      return undefined;
    }

    this.db
      .prepare(
        `UPDATE reactive_watch_wakes
            SET status = 'failed', attempts = attempts + 1, last_error = ?, updated_at_ms = ?
          WHERE delivery_key = ? AND status = 'pending'`,
      )
      .run(result.reason, ts, wakeRow.delivery_key);
    return undefined;
  }

  private markWatchDelivered(
    watchId: string,
    terminal: boolean,
    eventKey: string,
    terminalReason: string | undefined,
    ts: number,
  ): void {
    const nextState = terminal ? 'terminal' : 'armed';
    this.db
      .prepare(
        `UPDATE reactive_watches
            SET state = ?, updated_at_ms = ?, last_event_key = ?, terminal_reason = COALESCE(?, terminal_reason)
          WHERE watch_id = ? AND state = 'armed'`,
      )
      .run(nextState, ts, eventKey, terminalReason ?? null, watchId);
  }

  private async invokeDelivery(
    payload: ReactiveWatchWakePayload,
  ): Promise<ReactiveWatchWakeDeliveryResult> {
    if (this.deliverWakeFn) {
      try {
        return await this.deliverWakeFn(payload);
      } catch (error) {
        return {
          status: 'retry',
          reason: error instanceof Error ? error.message : String(error),
        };
      }
    }
    if (this.onWake) {
      try {
        await this.onWake(payload);
        return { status: 'accepted' };
      } catch (error) {
        return {
          status: 'retry',
          reason: error instanceof Error ? error.message : String(error),
        };
      }
    }
    return { status: 'retry', reason: 'wake_delivery_unavailable' };
  }

  private async readAuthoritativePullRequest(
    repository: string,
    pullRequestNumber: number,
    cache: Map<string, ReactiveWatchPullRequestObservation | undefined>,
  ): Promise<ReactiveWatchPullRequestObservation | undefined> {
    if (!this.observePullRequest) return undefined;
    const key = `${repository.toLowerCase()}#${pullRequestNumber}`;
    if (cache.has(key)) return cache.get(key);
    let observation: ReactiveWatchPullRequestObservation | undefined;
    try {
      observation = await this.observePullRequest({
        repository,
        pullRequestNumber,
      });
    } catch {
      observation = undefined;
    }
    cache.set(key, observation);
    return observation;
  }

  private async matchPullRequestWatch(
    watch: ReactiveWatchRecord,
    filter: ReactivePullRequestWatchFilter,
    event: AutomationEvent,
    observationCache: Map<
      string,
      ReactiveWatchPullRequestObservation | undefined
    >,
  ): Promise<MatchOutcome> {
    if (event.type.startsWith('github.pull_request.')) {
      const prNumber = Number(event.fields['pull_request.number']);
      if (
        !Number.isInteger(prNumber) ||
        prNumber !== filter.pullRequestNumber
      ) {
        return { matched: false, terminal: false };
      }
      if (event.type === 'github.pull_request.closed') {
        const merged = event.fields['pull_request.merged'] === 'true';
        const reason = merged ? 'merged' : 'closed_unmerged';
        return {
          matched: true,
          terminal: true,
          terminalReason: reason,
          wakeKey: `pr:${reason}:${filter.pullRequestNumber}`,
        };
      }
      if (filter.until === 'checks') {
        // Stay quiet on synchronize/reopened/ready_for_review while waiting
        // for the authoritative required check set on the PR head to settle.
        return { matched: false, terminal: false };
      }
      return { matched: true, terminal: false };
    }

    if (
      event.type === 'github.check_suite.completed' ||
      event.type === 'github.workflow_run.completed'
    ) {
      const eventSha = normalizeSha(
        event.fields['check_suite.head_sha'] ?? event.fields['run.head_sha'],
      );
      if (!eventSha) {
        // Missing or malformed head SHA: never match or settle.
        return { matched: false, terminal: false };
      }
      const pinnedHeadSha = normalizeSha(filter.headSha);
      if (filter.headSha && (!pinnedHeadSha || eventSha !== pinnedHeadSha)) {
        return { matched: false, terminal: false };
      }

      if (filter.until === 'checks') {
        // Authoritative required check set for the exact current PR head is
        // mandatory: fail closed if the observer is absent or unreadable.
        const observation = await this.readAuthoritativePullRequest(
          watch.repository,
          filter.pullRequestNumber,
          observationCache,
        );
        if (!observation) return { matched: false, terminal: false };
        return evaluateAuthoritativePullRequestChecks(
          observation,
          eventSha,
          pinnedHeadSha,
        );
      }

      // `until: 'merged' | 'closed'`: only wake on check events matching an
      // explicit pinned headSha (and verify it is not stale when observable).
      if (!pinnedHeadSha) {
        return { matched: false, terminal: false };
      }
      if (this.observePullRequest) {
        const observation = await this.readAuthoritativePullRequest(
          watch.repository,
          filter.pullRequestNumber,
          observationCache,
        );
        if (observation && normalizeSha(observation.headSha) !== eventSha) {
          return { matched: false, terminal: false };
        }
      }
      return { matched: true, terminal: false };
    }

    return { matched: false, terminal: false };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}

function matchWorkflowRunWatch(
  filter: ReactiveWorkflowRunWatchFilter,
  event: AutomationEvent,
): MatchOutcome {
  if (event.type !== 'github.workflow_run.completed') {
    return { matched: false, terminal: false };
  }
  if (filter.runId && event.fields['run.id'] !== filter.runId) {
    return { matched: false, terminal: false };
  }
  if (
    filter.workflowPath &&
    event.fields['workflow.path'] !== filter.workflowPath
  ) {
    return { matched: false, terminal: false };
  }
  if (
    filter.headBranch &&
    event.fields['run.head_branch'] !== filter.headBranch
  ) {
    return { matched: false, terminal: false };
  }
  if (filter.headSha) {
    const eventSha = normalizeSha(event.fields['run.head_sha']);
    if (!eventSha || eventSha !== filter.headSha.toLowerCase()) {
      return { matched: false, terminal: false };
    }
  }
  if (
    filter.conclusions?.length &&
    !filter.conclusions.includes(event.fields['run.conclusion'] ?? '')
  ) {
    return { matched: false, terminal: false };
  }
  const terminal = filter.oneShot !== false || filter.runId !== undefined;
  return {
    matched: true,
    terminal,
    ...(terminal
      ? {
          terminalReason: `workflow_run_${event.fields['run.conclusion'] ?? 'completed'}`,
        }
      : {}),
  };
}
