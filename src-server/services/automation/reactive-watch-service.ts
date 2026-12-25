/**
 * Durable, event-driven reactive watches (`watch_pull_request` and
 * `watch_workflow_run`).
 *
 * Registers durable SQLite subscriptions scoped to the verified calling
 * Session so an agent sleeps at 0 tokens and wakes only when a matching
 * Telltale / webhook event arrives — zero polling loops. Watches auto-clean
 * up into `terminal` state once their terminal condition is reached.
 */

import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import type { AutomationEvent } from '@kontourai/station-contracts/automation';
import type {
  ReactivePullRequestWatchFilter,
  ReactivePullRequestWatchUntil,
  ReactiveWatchKind,
  ReactiveWatchRecord,
  ReactiveWorkflowRunWatchFilter,
} from '@kontourai/station-contracts/pull-request-watch';
import { applyWalJournalMode } from '../../utils/sqlite-wal.js';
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
`;

export interface ReactiveWatchWakePayload {
  watch: ReactiveWatchRecord;
  event: AutomationEvent;
  terminal: boolean;
  terminalReason?: string;
  message: string;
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
): string {
  const statusLine = terminal
    ? `Watch ${watch.id} reached terminal state (${terminalReason ?? 'completed'}) and was automatically cleaned up.`
    : `Watch ${watch.id} matched an update and remains armed.`;
  return `[Station Reactive Watch — ${watch.kind} on ${watch.repository}]\n${statusLine}\nEvent: ${event.type} (${event.semanticKey})\n${JSON.stringify(event.fields)}\n[/Station Reactive Watch]`;
}

export interface ReactiveWatchServiceOptions {
  /** SQLite file path or `:memory:`. */
  dbPath: string;
  onWake?: (payload: ReactiveWatchWakePayload) => void | Promise<void>;
  now?: () => number;
}

export class ReactiveWatchService {
  private readonly db: InstanceType<typeof DatabaseSync>;
  private readonly now: () => number;
  private readonly onWake?: (
    payload: ReactiveWatchWakePayload,
  ) => void | Promise<void>;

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
    this.onWake = options.onWake;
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
    const filter: ReactivePullRequestWatchFilter = {
      pullRequestNumber: input.pullRequestNumber,
      until: input.until ?? 'merged',
      ...(input.headSha ? { headSha: input.headSha } : {}),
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
    const filter: ReactiveWorkflowRunWatchFilter = {
      ...(input.workflowPath ? { workflowPath: input.workflowPath } : {}),
      ...(input.runId ? { runId: input.runId } : {}),
      ...(input.headBranch ? { headBranch: input.headBranch } : {}),
      ...(input.headSha ? { headSha: input.headSha } : {}),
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

  /**
   * Matches an incoming normalized Telltale/automation event against all
   * armed watches, dispatches wakes, and auto-cleans up terminal watches.
   */
  async handleEvent(
    event: AutomationEvent,
  ): Promise<ReactiveWatchWakePayload[]> {
    const repo = event.fields.repository;
    if (!repo) return [];
    const rows = this.db
      .prepare(
        `SELECT * FROM reactive_watches WHERE state = 'armed' AND repository = ?`,
      )
      .all(repo.toLowerCase()) as WatchRow[];
    const wakes: ReactiveWatchWakePayload[] = [];
    for (const row of rows) {
      if (!sameGitHubRepository(repo, row.repository)) continue;
      if (row.last_event_key === event.semanticKey) continue;
      const watch = rowToRecord(row);
      const match =
        watch.kind === 'pull-request'
          ? matchPullRequestWatch(
              watch.filter as ReactivePullRequestWatchFilter,
              event,
            )
          : matchWorkflowRunWatch(
              watch.filter as ReactiveWorkflowRunWatchFilter,
              event,
            );
      if (!match.matched) continue;
      const ts = this.now();
      const nextState = match.terminal ? 'terminal' : 'armed';
      this.db
        .prepare(
          `UPDATE reactive_watches
              SET state = ?, updated_at_ms = ?, last_event_key = ?, terminal_reason = COALESCE(?, terminal_reason)
            WHERE watch_id = ? AND state = 'armed'`,
        )
        .run(
          nextState,
          ts,
          event.semanticKey,
          match.terminalReason ?? null,
          watch.id,
        );
      const updatedWatch: ReactiveWatchRecord = {
        ...watch,
        state: nextState,
        updatedAt: new Date(ts).toISOString(),
        lastEventKey: event.semanticKey,
        ...(match.terminalReason
          ? { terminalReason: match.terminalReason }
          : {}),
      };
      const payload: ReactiveWatchWakePayload = {
        watch: updatedWatch,
        event,
        terminal: match.terminal,
        ...(match.terminalReason
          ? { terminalReason: match.terminalReason }
          : {}),
        message: buildWakeMessage(
          updatedWatch,
          event,
          match.terminal,
          match.terminalReason,
        ),
      };
      wakes.push(payload);
      await this.onWake?.(payload);
    }
    return wakes;
  }

  close(): void {
    this.db.close();
  }
}

function matchPullRequestWatch(
  filter: ReactivePullRequestWatchFilter,
  event: AutomationEvent,
): { matched: boolean; terminal: boolean; terminalReason?: string } {
  if (event.type.startsWith('github.pull_request.')) {
    const prNumber = Number(event.fields['pull_request.number']);
    if (prNumber !== filter.pullRequestNumber) {
      return { matched: false, terminal: false };
    }
    if (event.type === 'github.pull_request.closed') {
      const merged = event.fields['pull_request.merged'] === 'true';
      return {
        matched: true,
        terminal: true,
        terminalReason: merged ? 'merged' : 'closed_unmerged',
      };
    }
    return { matched: true, terminal: false };
  }
  if (
    event.type === 'github.check_suite.completed' ||
    event.type === 'github.workflow_run.completed'
  ) {
    const sha =
      event.fields['check_suite.head_sha'] ?? event.fields['run.head_sha'];
    if (!filter.headSha || sha !== filter.headSha) {
      return { matched: false, terminal: false };
    }
    const terminal = filter.until === 'checks';
    return {
      matched: true,
      terminal,
      ...(terminal ? { terminalReason: 'checks_settled' } : {}),
    };
  }
  return { matched: false, terminal: false };
}

function matchWorkflowRunWatch(
  filter: ReactiveWorkflowRunWatchFilter,
  event: AutomationEvent,
): { matched: boolean; terminal: boolean; terminalReason?: string } {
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
  if (filter.headSha && event.fields['run.head_sha'] !== filter.headSha) {
    return { matched: false, terminal: false };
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
