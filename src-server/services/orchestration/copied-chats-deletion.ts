/**
 * Deleting all chats Station copied from other tools for one Project, or for
 * the folders in no Project. Offered only while copying is off there: the
 * copies would come back at once.
 *
 * Each chat goes by its own delete, one after the other, so everything that
 * holds for one holds here. What is left is written down, so a restart goes on
 * with it. A chat that goes this way may be copied again, but only after its
 * delete is completely done.
 */
import type { CopiedChats } from '@kontourai/station-contracts/orchestration';
import type { EraseHandle } from '../../utils/erase-rows.js';
import { errorMessage } from '../../utils/error-message.js';
import {
  type ConversationDeletionOutcome,
  ConversationDeletionRefusedError,
} from './conversation-deletion.js';

/** A Project's slug; nothing for chats from folders in no Project. */
export type CopiedChatsScope = string | undefined;

interface CopiedChatsDatabase extends EraseHandle {
  prepare(sql: string): ReturnType<EraseHandle['prepare']> & {
    run(...values: unknown[]): unknown;
  };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS copied_chat_deletions (
  project_slug TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('running', 'done', 'stopped')),
  requested_at TEXT NOT NULL,
  total INTEGER NOT NULL,
  deleted INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS copied_chat_deletion_items (
  project_slug TEXT NOT NULL REFERENCES copied_chat_deletions(project_slug) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (project_slug, thread_id)
);
`;

/** No Project's slug is empty. */
const keyOf = (scope: CopiedChatsScope) => scope ?? '';
const scopeOf = (key: string): CopiedChatsScope => key || undefined;

export interface CopiedChat {
  threadId: string;
  /** Somebody went on with it in Station. */
  continued: boolean;
  /** A chat split from it still needs it. */
  needed: boolean;
  /** Its folder belongs to other Projects too, so it is not this one's. */
  shared: boolean;
}

/** Each chat that stays is counted under one reason. */
const mayGo = (chat: CopiedChat) =>
  !chat.shared && !chat.continued && !chat.needed;

interface Job {
  state: 'running' | 'done' | 'stopped';
  total: number;
  deleted: number;
}

/** What is left of a deletion, in the chats' own database. */
export class CopiedChatsDeletionStore {
  constructor(private readonly db: CopiedChatsDatabase) {
    db.exec(SCHEMA);
  }

  private atomically(work: () => void): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      work();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  begin(
    scope: CopiedChatsScope,
    threadIds: readonly string[],
    requestedAt: string,
  ): void {
    const key = keyOf(scope);
    this.atomically(() => {
      this.dropItems(key);
      this.db
        .prepare(
          `INSERT OR REPLACE INTO copied_chat_deletions
             (project_slug, state, requested_at, total, deleted)
           VALUES (?, 'running', ?, ?, 0)`,
        )
        .run(key, requestedAt, threadIds.length);
      const add = this.db.prepare(
        `INSERT INTO copied_chat_deletion_items (project_slug, thread_id, position)
         VALUES (?, ?, ?)`,
      );
      for (const [position, id] of threadIds.entries())
        add.run(key, id, position);
    });
  }

  read(scope: CopiedChatsScope): Job | undefined {
    const row = this.db
      .prepare(
        'SELECT state, total, deleted FROM copied_chat_deletions WHERE project_slug = ?',
      )
      .get(keyOf(scope));
    return (
      row && {
        state: row.state as Job['state'],
        total: Number(row.total),
        deleted: Number(row.deleted),
      }
    );
  }

  left(scope: CopiedChatsScope): string[] {
    return this.db
      .prepare(
        'SELECT thread_id FROM copied_chat_deletion_items WHERE project_slug = ? ORDER BY position',
      )
      .all(keyOf(scope))
      .map((row) => String(row.thread_id));
  }

  running(): CopiedChatsScope[] {
    return this.db
      .prepare(
        "SELECT project_slug FROM copied_chat_deletions WHERE state = 'running' ORDER BY requested_at",
      )
      .all()
      .map((row) => scopeOf(String(row.project_slug)));
  }

  /** One chat is gone, or stays after all and is not counted any more. */
  settle(
    scope: CopiedChatsScope,
    threadId: string,
    how: 'deleted' | 'stays',
  ): void {
    const key = keyOf(scope);
    this.atomically(() => {
      this.db
        .prepare(
          'DELETE FROM copied_chat_deletion_items WHERE project_slug = ? AND thread_id = ?',
        )
        .run(key, threadId);
      this.db
        .prepare(
          how === 'deleted'
            ? 'UPDATE copied_chat_deletions SET deleted = deleted + 1 WHERE project_slug = ?'
            : 'UPDATE copied_chat_deletions SET total = total - 1 WHERE project_slug = ?',
        )
        .run(key);
    });
  }

  end(scope: CopiedChatsScope, state: 'done' | 'stopped'): void {
    const key = keyOf(scope);
    this.atomically(() => {
      this.dropItems(key);
      this.db
        .prepare(
          'UPDATE copied_chat_deletions SET state = ? WHERE project_slug = ?',
        )
        .run(state, key);
    });
  }

  /** Its Project is deleted. A new one with its slug starts without this. */
  forget(projectSlug: string, deletedAt?: string): boolean {
    const known = this.db
      .prepare(
        'SELECT requested_at FROM copied_chat_deletions WHERE project_slug = ?',
      )
      .get(projectSlug);
    if (!known || (deletedAt && String(known.requested_at) > deletedAt))
      return false;
    this.db
      .prepare('DELETE FROM copied_chat_deletion_items WHERE project_slug = ?')
      .run(projectSlug);
    this.db
      .prepare('DELETE FROM copied_chat_deletions WHERE project_slug = ?')
      .run(projectSlug);
    return true;
  }

  private dropItems(key: string): void {
    this.db
      .prepare('DELETE FROM copied_chat_deletion_items WHERE project_slug = ?')
      .run(key);
  }
}

/** Copying is on here, so a copy that is deleted would come back. */
export class CopyingIsOnError extends Error {
  readonly code = 'copying_is_on';

  constructor() {
    super('Turn off copying chats from other tools first.');
    this.name = 'CopyingIsOnError';
  }
}

/** Refusals that do not pass by themselves within minutes. */
const STAYS: ReadonlySet<string> = new Set([
  'chat_leads_task',
  'chat_in_orbit',
  'chat_needed_by_split',
  'chat_kept_as_file',
  'chat_not_yours',
]);

const RETRY_AFTER_MS = [5_000, 30_000, 120_000, 600_000] as const;
/** So that a long deletion never takes more than half of Station's time. */
const LONGEST_PAUSE_MS = 1_000;
const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Dependencies {
  store: CopiedChatsDeletionStore;
  /** The operator's copied chats there, or the one of them that is named. */
  copies(scope: CopiedChatsScope, threadId?: string): readonly CopiedChat[];
  /** Whether Station copies chats there now. Throws when that is not known. */
  copying(scope: CopiedChatsScope): boolean | Promise<boolean>;
  /** Why at least one of these must stay (`ConversationDeletionPorts.refusal`). */
  refusal(
    threadIds: readonly string[],
  ): Promise<ConversationDeletionRefusedError | undefined>;
  /** Deletes one, so that it may be copied again once that is all done. */
  remove(threadId: string): Promise<ConversationDeletionOutcome>;
  /** Their last step, for all of them at once: it reads the whole log. */
  clearMonitoringLog(): Promise<void>;
  logger: { warn(message: string, details?: Record<string, unknown>): void };
}

export class CopiedChatsDeletion {
  private readonly runs = new Map<string, Promise<void>>();
  private readonly waiting = new Map<string, Set<string>>();
  private readonly retries = new Map<
    string,
    { attempt: number; timer: ReturnType<typeof setTimeout> }
  >();
  private stopped = false;

  constructor(private readonly deps: Dependencies) {}

  /** What would go, what would stay and why, and how far a deletion is. */
  async read(scope: CopiedChatsScope): Promise<CopiedChats> {
    if (
      this.deps.store.read(scope)?.state === 'running' &&
      !this.runs.has(keyOf(scope)) &&
      (await this.deps.copying(scope))
    )
      this.end(scope, 'stopped');
    const found = this.deps.copies(scope);
    const free = found.filter(mayGo);
    const needed = new Set(
      await this.neededElsewhere(free.map(({ threadId }) => threadId)),
    );
    const job = this.deps.store.read(scope);
    return {
      deletable: free.length - needed.size,
      continued: found.filter((chat) => chat.continued && !chat.shared).length,
      needed:
        needed.size +
        found.filter((chat) => chat.needed && !chat.continued && !chat.shared)
          .length,
      shared: found.filter(({ shared }) => shared).length,
      ...(job
        ? {
            deletion: {
              ...job,
              waiting: this.waiting.get(keyOf(scope))?.size ?? 0,
            },
          }
        : {}),
    };
  }

  /** Begins, and answers at once. A deletion that runs already goes on. */
  async start(scope: CopiedChatsScope): Promise<CopiedChats> {
    if (await this.deps.copying(scope)) throw new CopyingIsOnError();
    if (this.deps.store.read(scope)?.state !== 'running') {
      const free = this.deps
        .copies(scope)
        .filter(mayGo)
        .map(({ threadId }) => threadId);
      const needed = new Set(await this.neededElsewhere(free));
      // Nothing was awaited since: two requests at once begin one deletion.
      if (this.deps.store.read(scope)?.state !== 'running')
        this.deps.store.begin(
          scope,
          free.filter((id) => !needed.has(id)),
          new Date().toISOString(),
        );
    }
    this.go(scope);
    return this.read(scope);
  }

  /** After a start of Station. */
  resume(): void {
    for (const scope of this.deps.store.running()) this.go(scope);
  }

  /**
   * The Project is deleted at this time. Its copied chats stay from here on,
   * like all its chats; the one being deleted is finished by its own note.
   */
  forgetProject(projectSlug: string, deletedAt?: string): void {
    if (!this.deps.store.forget(projectSlug, deletedAt)) return;
    clearTimeout(this.retries.get(projectSlug)?.timer);
    this.retries.delete(projectSlug);
    this.waiting.delete(projectSlug);
  }

  /** At the end of this run. The chat being deleted is finished by its note. */
  stop(): void {
    this.stopped = true;
    for (const { timer } of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
  }

  private go(scope: CopiedChatsScope): void {
    const key = keyOf(scope);
    if (this.stopped || this.runs.has(key)) return;
    clearTimeout(this.retries.get(key)?.timer);
    const run = this.round(scope)
      .catch((error) => {
        this.deps.logger.warn('Deleting copied chats goes on later', {
          error: errorMessage(error),
        });
        return true;
      })
      .then((more) => {
        this.runs.delete(key);
        if (more) this.goLater(scope);
      });
    this.runs.set(key, run);
  }

  /** Tries each one that is left once. Whether some are left after it. */
  private async round(scope: CopiedChatsScope): Promise<boolean> {
    const { store } = this.deps;
    const waiting = new Set<string>();
    this.waiting.set(keyOf(scope), waiting);
    let copying = false;
    for (const threadId of store.left(scope)) {
      if (this.stopped) return false;
      // Its Project is deleted: the rest stays.
      if (!store.read(scope)) break;
      // Turned on again meanwhile: what has not begun is dropped.
      if (await this.deps.copying(scope)) {
        copying = true;
        break;
      }
      const startedAt = performance.now();
      const outcome = await this.removeOne(scope, threadId);
      if (outcome === 'waits') waiting.add(threadId);
      else store.settle(scope, threadId, outcome);
      await pause(Math.min(LONGEST_PAUSE_MS, performance.now() - startedAt));
    }
    await this.deps.clearMonitoringLog();
    if (!store.read(scope)) return false;
    if (waiting.size && !copying) return true;
    this.end(scope, copying ? 'stopped' : 'done');
    return false;
  }

  private async removeOne(
    scope: CopiedChatsScope,
    threadId: string,
  ): Promise<'deleted' | 'stays' | 'waits'> {
    try {
      const [now] = this.deps.copies(scope, threadId);
      // Not there any more: a person deleted it alone meanwhile.
      if (!now) return 'deleted';
      if (!mayGo(now)) return 'stays';
      await this.deps.remove(threadId);
      return 'deleted';
    } catch (error) {
      if (
        error instanceof ConversationDeletionRefusedError &&
        STAYS.has(error.code)
      )
        return 'stays';
      this.deps.logger.warn('A copied chat is deleted later', {
        threadId,
        error: errorMessage(error),
      });
      return 'waits';
    }
  }

  /**
   * Those that a Task or Orbit needs. Usually none, which is one question for
   * all; otherwise it asks for halves until it knows which.
   */
  private async neededElsewhere(ids: readonly string[]): Promise<string[]> {
    if (!ids.length || !(await this.deps.refusal(ids))) return [];
    if (ids.length === 1) return [...ids];
    const middle = Math.ceil(ids.length / 2);
    return [
      ...(await this.neededElsewhere(ids.slice(0, middle))),
      ...(await this.neededElsewhere(ids.slice(middle))),
    ];
  }

  private end(scope: CopiedChatsScope, state: 'done' | 'stopped'): void {
    const key = keyOf(scope);
    clearTimeout(this.retries.get(key)?.timer);
    this.retries.delete(key);
    this.waiting.delete(key);
    this.deps.store.end(scope, state);
  }

  private goLater(scope: CopiedChatsScope): void {
    if (this.stopped) return;
    const key = keyOf(scope);
    const attempt = this.retries.get(key)?.attempt ?? 0;
    const timer = setTimeout(
      () => this.go(scope),
      RETRY_AFTER_MS[Math.min(attempt, RETRY_AFTER_MS.length - 1)],
    );
    timer.unref?.();
    this.retries.set(key, { attempt: attempt + 1, timer });
  }
}
