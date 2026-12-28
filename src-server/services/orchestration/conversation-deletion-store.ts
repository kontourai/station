/**
 * What Station keeps of a deleted chat, and what a delete clears beside its
 * Sessions.
 *
 * The note is written before anything is removed and is never removed itself.
 * It holds ids, times and progress, never a word of the chat; the folder an
 * engine ran in only until its copy is dealt with. It lets a delete
 * that Station did not finish go on at the next start, refuses a message that
 * still arrives for the chat, keeps the engine's own copy from coming back as
 * an outside chat, and lets every other place say "deleted" instead of
 * "unavailable".
 *
 * Finishing later follows one rule: act only on a note, never on something
 * that is missing. A note that did not reach `removing` removed nothing and is
 * dropped. An id alone is not enough either, because a chat's id can be used
 * again: the note also holds when the old chat was created.
 */
import { type EraseHandle, tableExists } from '../../utils/erase-rows.js';
import { createLogger } from '../../utils/logger.js';
import type { SqliteDatabase } from './sqlite-database.js';

const logger = createLogger({ name: 'conversation-deletion-store' });

/** The one connection `EventStore` owns, as this module uses it. */
interface DeletionDatabase extends EraseHandle {
  readonly isTransaction: boolean;
  prepare(sql: string): ReturnType<EraseHandle['prepare']> & {
    run(...values: unknown[]): unknown;
  };
}

/**
 * - `prepared`: written down; nothing is removed yet.
 * - `removing`: the point of no return; every later start goes on from here.
 * - `removed`: every row of the chat is gone; other places may still be left.
 * - `complete`: gone everywhere Station can reach.
 */
export type ConversationDeletionState =
  | 'prepared'
  | 'removing'
  | 'removed'
  | 'complete';

/** What is left to do after the rows are gone, each one safe to repeat. */
export const CONVERSATION_DELETION_STEPS = [
  'records',
  'attachments',
  'archive',
  'engine-copy',
  'write-ahead',
  'monitoring-log',
] as const;
export type ConversationDeletionStep =
  (typeof CONVERSATION_DELETION_STEPS)[number];

export interface DeletedSession {
  sessionId: string;
  conversationId: string;
  /** When this Session was created; absent when it never started. */
  createdAt?: string;
  provider?: string;
  /** The engine's own id for it, so its copy is not listed as an outside chat. */
  nativeSessionId?: string;
  /** Where the engine ran, which is how it finds its own copy. */
  cwd?: string;
  /** The ids Station gave the messages it sent to the engine. */
  sentMessageIds?: readonly string[];
  /** Station started it; false for one that came from outside, or continued it. */
  stationStarted?: boolean;
}

export interface ConversationDeletion {
  conversationId: string;
  /** Whose chat it was: only they and the operator hear that it is deleted. */
  ownerUserId?: string;
  state: ConversationDeletionState;
  requestedAt: string;
  removedAt?: string;
  /** Automations this delete paused, to turn on again if it is given up. */
  pausedAutomationIds: string[];
  /** An engine Station could not confirm as stopped. */
  engineMayRun: boolean;
  /** Part of it is, or was once, in the archive of older chats. */
  wasArchived: boolean;
  /** Children first: the order in which they are removed. */
  sessions: DeletedSession[];
  /** Files the chat used, by the hash of their content, until they are gone. */
  attachmentRefs: string[];
  /**
   * A copied chat that may be copied again: its note goes with the last step,
   * and not before, so no late step meets the new copy.
   */
  mayReturn: boolean;
  stepsLeft: ConversationDeletionStep[];
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS conversation_deletions (
  conversation_id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('prepared', 'removing', 'removed', 'complete')),
  requested_at TEXT NOT NULL,
  removed_at TEXT,
  paused_automations TEXT NOT NULL,
  engine_may_run INTEGER NOT NULL,
  steps_left TEXT NOT NULL,
  attachment_refs TEXT NOT NULL DEFAULT '[]',
  may_return INTEGER NOT NULL DEFAULT 0,
  owner_user_id TEXT,
  was_archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS conversation_deletion_sessions (
  session_id TEXT PRIMARY KEY,
  deletion_id TEXT NOT NULL REFERENCES conversation_deletions(conversation_id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  created_at TEXT,
  provider TEXT,
  native_session_id TEXT,
  cwd TEXT,
  sent_message_ids TEXT,
  station_started INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS conversation_deletion_sessions_native
  ON conversation_deletion_sessions(native_session_id) WHERE native_session_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS conversation_fork_origins (
  event_id TEXT PRIMARY KEY,
  source_conversation_id TEXT NOT NULL,
  target_conversation_id TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS conversation_fork_origins_target
  ON conversation_fork_origins(target_conversation_id);
-- Whatever still writes, nothing comes back: not a late engine, not a split
-- that was being made of the chat.
CREATE TRIGGER IF NOT EXISTS conversation_deletion_write_fence
BEFORE INSERT ON orchestration_events
WHEN EXISTS (
  SELECT 1 FROM conversation_deletion_sessions session
  JOIN conversation_deletions note ON note.conversation_id = session.deletion_id
  WHERE session.session_id = NEW.thread_id AND note.state IN ('removed', 'complete')
)
BEGIN SELECT RAISE(ABORT, 'This chat was deleted'); END;
`;

/** Another delete already names one of these Sessions. Nothing was changed. */
export class ConversationDeletionOverlapError extends Error {
  constructor() {
    super('Part of this chat is already being deleted.');
    this.name = 'ConversationDeletionOverlapError';
  }
}

/** The fields a split chat still reads of its origin. None of them is text. */
const FORK_ORIGIN_FIELDS = [
  'method',
  'provider',
  'eventId',
  'threadId',
  'createdAt',
  'sourceConversationId',
  'targetConversationId',
  'targetAgent',
  'forkedAt',
  'branchPointTurnId',
  'sourceSessionId',
  'continuation',
  'contextDigest',
  'relation',
] as const;

/**
 * Tables that name a chat and keep their row when it is deleted, each with the
 * reason. A test holds every table that names a chat to one list or the other.
 */
export const KEPT_AFTER_DELETION: Readonly<Record<string, string>> = {
  task_review_threads: 'the Task’s review; it keeps what it quotes',
  task_review_events: 'the Task’s review',
  task_review_captures: 'the Task’s review',
  task_review_shared_answers: 'the Task’s review',
  task_review_shared_acceptances: 'the Task’s review',
  project_task_room_execution_bindings: 'the Task’s record, ids only',
  project_task_room_shared_turns: 'the Task’s record, ids only',
  recorded_changes: 'the Task’s history; of a chat it has the id only',
  recorded_change_texts:
    'the Task’s own fields, old and new; of a linked chat the id only',
  worktree_output_settlements: 'what became of a worktree’s files',
  worktree_cleanup_preservations: 'why a worktree’s files were kept',
  orchestration_native_session_owners:
    'ids only; the engine’s copy stays out of the list',
  orchestration_native_session_bindings:
    'ids only; the engine’s copy stays out of the list',
  orchestration_usage_export_invalidations: 'tells an export to correct itself',
  automation_rule_session_starts: 'ids only, of a rule that stays',
  copied_chat_deletion_items:
    'ids only, of copied chats that are being deleted; each goes with its chat',
  chats_left_in_knowledge_index:
    'ids only; each goes once the Knowledge index no longer holds the chat',
  voice_turn_runs: 'ids and times only',
  orchestration_conversation_fork_context:
    'the row stays without its text, so one request cannot start it twice',
  conversation_deletions: 'the note itself',
  conversation_deletion_sessions: 'the note itself',
  conversation_fork_origins: 'the origin of a chat that still exists',
};

/**
 * Rows about a chat that `EventStore.deleteThread` leaves, by the column that
 * names it. Every table that can hold a chat's words, or that would act on a
 * chat which is gone, belongs here.
 */
export const DELETED_WITH_CONVERSATION: readonly {
  table: string;
  conversation?: readonly string[];
  session?: readonly string[];
  /** Names work the chat handed off, which itself stays. */
  handedOff?: string;
}[] = [
  {
    table: 'agent_wake_ups',
    conversation: ['conversation_id'],
    session: ['session_id'],
  },
  {
    table: 'agent_job_proposals',
    conversation: ['conversation_id'],
    session: ['session_id'],
  },
  {
    table: 'automation_proposals',
    conversation: ['conversation_id'],
    session: ['session_id'],
  },
  { table: 'coordinator_wakes', conversation: ['conversation_id'] },
  { table: 'coordinator_wake_items', session: ['session_id'] },
  { table: 'context_compaction_policies', conversation: ['conversation_id'] },
  {
    // Its record holds the summary that was written of the chat.
    table: 'context_compaction_intents',
    conversation: ["json_extract(record_json, '$.observation.conversationId')"],
  },
  { table: 'peer_delegation_attempts', conversation: ['parent_id'] },
  { table: 'task_question_wake_routes', conversation: ['conversation_id'] },
  {
    table: 'orchestration_work_claims',
    conversation: ['conversation_id'],
    session: ['session_id'],
  },
  {
    table: 'orchestration_session_work_item_associations',
    conversation: ['conversation_id'],
    session: ['session_id'],
  },
  { table: 'orchestration_declared_outputs', session: ['thread_id'] },
  { table: 'orchestration_steer_inputs', session: ['thread_id'] },
  { table: 'orchestration_thread_content', session: ['thread_id'] },
  { table: 'orchestration_usage_projection_cache', session: ['thread_id'] },
  { table: 'provider_session_adoptions', session: ['target_thread_id'] },
  {
    table: 'delegation_result_deliveries',
    conversation: ['child_conversation_id', 'parent_conversation_id'],
    session: ['child_session_id'],
  },
  {
    table: 'delegation_result_owners',
    conversation: ['child_conversation_id', 'parent_conversation_id'],
  },
  {
    table: 'delegation_result_session_watches',
    conversation: ['watch_id'],
    session: ['session_id'],
    handedOff: 'watch_id',
  },
  {
    table: 'delegation_result_pull_request_watches',
    conversation: ['watch_id'],
    handedOff: 'watch_id',
  },
  {
    table: 'delegation_result_knowledge',
    conversation: ['child_conversation_id'],
    handedOff: 'child_conversation_id',
  },
  {
    table: 'delegation_result_suppressions',
    conversation: ['child_conversation_id'],
    handedOff: 'child_conversation_id',
  },
  {
    table: 'delegation_result_cancel_links',
    conversation: ['child_conversation_id'],
    handedOff: 'child_conversation_id',
  },
];

interface DeletionRow {
  conversation_id: string;
  state: ConversationDeletionState;
  requested_at: string;
  removed_at: string | null;
  paused_automations: string;
  engine_may_run: number;
  steps_left: string;
  attachment_refs: string;
  may_return: number;
  owner_user_id: string | null;
  was_archived: number;
}

interface SessionRow {
  session_id: string;
  conversation_id: string;
  created_at: string | null;
  provider: string | null;
  native_session_id: string | null;
  cwd: string | null;
  sent_message_ids: string | null;
  station_started: number;
}

export class ConversationDeletionStore {
  private deletedStatement?: ReturnType<DeletionDatabase['prepare']>;
  private deletedNativeStatement?: ReturnType<DeletionDatabase['prepare']>;

  constructor(
    private readonly db: DeletionDatabase,
    /** Where a chat's events are now: an old one's are in the archive. */
    private readonly readEvents: <T>(
      threadId: string,
      query: (db: SqliteDatabase) => T,
    ) => T = (_threadId, query) => query(db),
  ) {
    db.exec(SCHEMA);
  }

  /** Runs `work` in a transaction of its own, or inside the caller's. */
  private atomically<T>(work: () => T): T {
    if (this.db.isTransaction) return work();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /**
   * Writes the note. Throws, with nothing changed, while an earlier delete of
   * the chat has not finished: that one goes on instead.
   */
  prepare(input: {
    conversationId: string;
    ownerUserId?: string;
    requestedAt: string;
    engineMayRun: boolean;
    mayReturn?: boolean;
    sessions: readonly DeletedSession[];
  }): void {
    if (!input.sessions.length)
      throw new Error('A chat without a Session cannot be deleted.');
    this.atomically(() => {
      const earlier = this.read(input.conversationId);
      if (earlier && earlier.state !== 'prepared')
        throw new Error(
          earlier.state === 'complete'
            ? 'This chat is already deleted.'
            : 'This chat is already being deleted.',
        );
      this.drop(input.conversationId);
      this.db
        .prepare(
          `INSERT INTO conversation_deletions (conversation_id, state, requested_at,
             paused_automations, engine_may_run, steps_left, may_return, owner_user_id)
           VALUES (?, 'prepared', ?, '[]', ?, ?, ?, ?)`,
        )
        .run(
          input.conversationId,
          input.requestedAt,
          input.engineMayRun ? 1 : 0,
          JSON.stringify(CONVERSATION_DELETION_STEPS),
          input.mayReturn ? 1 : 0,
          input.ownerUserId ?? null,
        );
      if (
        input.sessions.some(({ sessionId }) => this.conversationOf(sessionId))
      )
        throw new ConversationDeletionOverlapError();
      const insert = this.db.prepare(
        `INSERT INTO conversation_deletion_sessions (session_id, deletion_id,
           conversation_id, position, created_at, provider, native_session_id,
           cwd, sent_message_ids, station_started)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      // The chat's own id is always one of them, so every question about an id
      // is answered by this one list.
      const listed = new Set(input.sessions.map(({ sessionId }) => sessionId));
      const missing = new Set(
        input.sessions
          .map(({ conversationId }) => conversationId)
          .filter((id) => !listed.has(id)),
      );
      const sessions: DeletedSession[] = [
        ...input.sessions,
        ...[...missing].map((id) => ({ sessionId: id, conversationId: id })),
      ];
      for (const [position, session] of sessions.entries())
        insert.run(
          session.sessionId,
          input.conversationId,
          session.conversationId,
          position,
          session.createdAt ?? null,
          session.provider ?? null,
          session.nativeSessionId ?? null,
          session.cwd ?? null,
          session.sentMessageIds
            ? JSON.stringify(session.sentMessageIds)
            : null,
          session.stationStarted ? 1 : 0,
        );
    });
  }

  /** Before each automation is paused, so a stop in between can undo it. */
  rememberPaused(conversationId: string, automationIds: readonly string[]) {
    this.db
      .prepare(
        "UPDATE conversation_deletions SET paused_automations = ? WHERE conversation_id = ? AND state = 'prepared'",
      )
      .run(JSON.stringify(automationIds), conversationId);
  }

  /** It was asked to stop and did not say that it did. */
  markEngineMayRun(conversationId: string): void {
    this.db
      .prepare(
        'UPDATE conversation_deletions SET engine_may_run = 1 WHERE conversation_id = ?',
      )
      .run(conversationId);
  }

  /**
   * The point of no return, and the split chats' origins with it. `waiting`
   * are the files of messages that wait in the chat: no event names them yet.
   */
  startRemoving(conversationId: string, waiting: readonly string[] = []): void {
    this.atomically(() => {
      const note = this.read(conversationId);
      if (note?.state !== 'prepared')
        throw new Error('This chat’s deletion was not prepared.');
      this.keepForkOrigins(note.sessions);
      this.db
        .prepare(
          "UPDATE conversation_deletions SET state = 'removing', was_archived = ?, attachment_refs = ? WHERE conversation_id = ?",
        )
        .run(
          this.wasArchived(note.sessions) ? 1 : 0,
          JSON.stringify([
            ...new Set([...this.attachmentRefsOf(note.sessions), ...waiting]),
          ]),
          conversationId,
        );
    });
  }

  /**
   * The id is another chat's by now. The note lets go of it: nothing under it
   * is removed, and it is not a deleted chat's id any more.
   */
  releaseId(conversationId: string, sessionId: string): void {
    this.db
      .prepare(
        'DELETE FROM conversation_deletion_sessions WHERE deletion_id = ? AND session_id = ?',
      )
      .run(conversationId, sessionId);
  }

  /**
   * After the last Session's rows are gone: everything else that names the
   * chat, and the mark that says so, in one transaction.
   */
  finishRemoving(conversationId: string, removedAt: string): void {
    this.atomically(() => {
      const note = this.read(conversationId);
      if (note?.state !== 'removing')
        throw new Error('This chat’s deletion has not started.');
      this.removeLeftovers(note.sessions);
      this.db
        .prepare(
          "UPDATE conversation_deletions SET state = 'removed', removed_at = ? WHERE conversation_id = ?",
        )
        .run(removedAt, conversationId);
    });
  }

  /**
   * `complete` with the last step. A note is never removed after that; only one
   * of a chat that may be copied again goes with that step.
   */
  finishStep(conversationId: string, step: ConversationDeletionStep): void {
    this.atomically(() => {
      const note = this.read(conversationId);
      if (note?.state !== 'removed') return;
      const left = note.stepsLeft.filter((name) => name !== step);
      if (!left.length && note.mayReturn) {
        this.drop(conversationId);
        return;
      }
      this.db
        .prepare(
          'UPDATE conversation_deletions SET steps_left = ?, state = ? WHERE conversation_id = ?',
        )
        .run(
          JSON.stringify(left),
          left.length ? 'removed' : 'complete',
          conversationId,
        );
      // What only this step needed is not kept any longer.
      if (step === 'attachments')
        this.db
          .prepare(
            "UPDATE conversation_deletions SET attachment_refs = '[]' WHERE conversation_id = ?",
          )
          .run(conversationId);
      if (step === 'engine-copy')
        this.db
          .prepare(
            'UPDATE conversation_deletion_sessions SET cwd = NULL, sent_message_ids = NULL WHERE deletion_id = ?',
          )
          .run(conversationId);
    });
  }

  /** Gives a delete up. Only while nothing is removed. */
  giveUp(conversationId: string): void {
    this.atomically(() => {
      if (this.read(conversationId)?.state === 'prepared')
        this.drop(conversationId);
    });
  }

  private drop(conversationId: string): void {
    this.db
      .prepare(
        'DELETE FROM conversation_deletion_sessions WHERE deletion_id = ?',
      )
      .run(conversationId);
    this.db
      .prepare('DELETE FROM conversation_deletions WHERE conversation_id = ?')
      .run(conversationId);
  }

  read(conversationId: string): ConversationDeletion | undefined {
    const row = this.db
      .prepare('SELECT * FROM conversation_deletions WHERE conversation_id = ?')
      .get(conversationId) as DeletionRow | undefined;
    return row && this.noteOf(row);
  }

  /**
   * Deletes to go on with after a start, oldest first. Not their whole notes,
   * which are read one by one.
   */
  unfinished(): Pick<ConversationDeletion, 'conversationId' | 'state'>[] {
    const rows: unknown[] = this.db
      .prepare(
        "SELECT conversation_id, state FROM conversation_deletions WHERE state != 'complete' ORDER BY requested_at, conversation_id",
      )
      .all();
    return (rows as Pick<DeletionRow, 'conversation_id' | 'state'>[]).map(
      (row) => ({ conversationId: row.conversation_id, state: row.state }),
    );
  }

  /**
   * Whether this id belonged to a chat, or a part of one, whose rows are being
   * removed or gone. A prepared delete is not one yet. Asked for every event
   * an engine sends, so the statement is kept.
   */
  isDeleted(id: string): boolean {
    this.deletedStatement ??= this.db.prepare(
      `SELECT 1 FROM conversation_deletions note
         JOIN conversation_deletion_sessions session
           ON session.deletion_id = note.conversation_id
         WHERE session.session_id = ? AND note.state != 'prepared'`,
    );
    return !!this.deletedStatement.get(id);
  }

  /** Of a chat that `isDeleted`: whose it was. */
  ownerOf(id: string): string | undefined {
    const conversationId = this.conversationOf(id);
    return conversationId && this.read(conversationId)?.ownerUserId;
  }

  /** Deletes that wait for this one step, whatever else they wait for. */
  waitingFor(step: ConversationDeletionStep): ConversationDeletion[] {
    return this.unfinished().flatMap(({ conversationId, state }) => {
      const note = state === 'removed' && this.read(conversationId);
      return note && note.stepsLeft.includes(step) ? [note] : [];
    });
  }

  /**
   * Whether a delete of this chat has begun, prepared ones included. For
   * whoever is about to make something depend on the chat: write that first,
   * then ask, and take it back when this says yes. The delete marks first and
   * asks after, so the two can never both go through.
   */
  isBeingDeleted(id: string): boolean {
    return !!this.db
      .prepare(
        'SELECT 1 FROM conversation_deletion_sessions WHERE session_id = ?',
      )
      .get(id);
  }

  /** The noted chat that this Session, or this chat, goes or went with. */
  conversationOf(id: string): string | undefined {
    const row = this.db
      .prepare(
        'SELECT deletion_id FROM conversation_deletion_sessions WHERE session_id = ?',
      )
      .get(id);
    return row && String(row.deletion_id);
  }

  /**
   * Whether the engine's own copy with this id was a chat deleted here. An
   * engine reached over ACP is found again under its own name, so an ACP
   * chat's id counts for every engine.
   */
  isDeletedNativeSession(provider: string, nativeSessionId: string): boolean {
    this.deletedNativeStatement ??= this.db.prepare(
      `SELECT 1 FROM conversation_deletion_sessions session
         JOIN conversation_deletions note ON note.conversation_id = session.deletion_id
         WHERE session.native_session_id = ? AND session.provider IN (?, 'acp')
           AND note.state != 'prepared' LIMIT 1`,
    );
    return !!this.deletedNativeStatement.get(nativeSessionId, provider);
  }

  /**
   * A list in a note that cannot be read must not keep the deleted words. The
   * delete goes on as if it had just begun, since every step may run twice.
   * What only the list knew then stays: the engine's own copy, without the
   * times of the turns, and an automation that was paused.
   */
  private listOf<T>(
    text: string,
    isItem: (item: unknown) => boolean,
    otherwise: readonly T[],
    conversationId: string,
  ): T[] {
    try {
      const list: unknown = JSON.parse(text);
      if (Array.isArray(list) && list.every(isItem)) return list as T[];
    } catch {
      // Said below.
    }
    logger.warn('Part of a deletion’s note cannot be read; it starts again', {
      conversationId,
    });
    return [...otherwise];
  }

  private noteOf(row: DeletionRow): ConversationDeletion {
    const isText = (item: unknown) => typeof item === 'string';
    const id = row.conversation_id;
    const sessions: unknown[] = this.db
      .prepare(
        `SELECT session_id, conversation_id, created_at, provider, native_session_id,
                cwd, sent_message_ids, station_started
         FROM conversation_deletion_sessions WHERE deletion_id = ? ORDER BY position`,
      )
      .all(row.conversation_id);
    return {
      conversationId: row.conversation_id,
      state: row.state,
      requestedAt: row.requested_at,
      ...(row.removed_at !== null ? { removedAt: row.removed_at } : {}),
      pausedAutomationIds: this.listOf(row.paused_automations, isText, [], id),
      engineMayRun: row.engine_may_run === 1,
      stepsLeft: this.listOf<ConversationDeletionStep>(
        row.steps_left,
        (step) =>
          (CONVERSATION_DELETION_STEPS as readonly unknown[]).includes(step),
        CONVERSATION_DELETION_STEPS,
        id,
      ),
      attachmentRefs: this.listOf(row.attachment_refs, isText, [], id),
      mayReturn: row.may_return === 1,
      wasArchived: row.was_archived === 1,
      ...(row.owner_user_id !== null ? { ownerUserId: row.owner_user_id } : {}),
      sessions: (sessions as SessionRow[]).map((session) => ({
        sessionId: session.session_id,
        conversationId: session.conversation_id,
        ...(session.created_at !== null
          ? { createdAt: session.created_at }
          : {}),
        ...(session.provider !== null ? { provider: session.provider } : {}),
        ...(session.native_session_id !== null
          ? { nativeSessionId: session.native_session_id }
          : {}),
        ...(session.cwd !== null ? { cwd: session.cwd } : {}),
        ...(session.sent_message_ids !== null
          ? {
              sentMessageIds: this.listOf(
                session.sent_message_ids,
                isText,
                [],
                id,
              ),
            }
          : {}),
        stationStarted: session.station_started === 1,
      })),
    };
  }

  /**
   * A chat split from this one reads its origin from this chat's own events.
   * The origin is kept beside the note under the same event id, without any
   * text. A split that is deleted with it needs none.
   */
  private keepForkOrigins(sessions: readonly DeletedSession[]): void {
    const going = new Set(sessions.map((session) => session.conversationId));
    const keep = this.db.prepare(
      `INSERT OR REPLACE INTO conversation_fork_origins
         (event_id, source_conversation_id, target_conversation_id, payload)
       VALUES (?, ?, ?, ?)`,
    );
    for (const { sessionId } of sessions)
      for (const row of this.readEvents(sessionId, (db) =>
        db
          .prepare(
            "SELECT id, payload FROM orchestration_events WHERE thread_id = ? AND method = 'conversation.forked'",
          )
          .all(sessionId),
      ) as {
        id: string;
        payload: string;
      }[]) {
        const event = JSON.parse(row.payload) as Record<string, unknown>;
        const { sourceConversationId, targetConversationId } = event;
        if (
          typeof sourceConversationId !== 'string' ||
          typeof targetConversationId !== 'string'
        )
          throw new Error('A chat split from this one has no readable origin.');
        if (going.has(targetConversationId)) continue;
        keep.run(
          row.id,
          sourceConversationId,
          targetConversationId,
          JSON.stringify(
            Object.fromEntries(
              FORK_ORIGIN_FIELDS.flatMap((field) =>
                event[field] === undefined ? [] : [[field, event[field]]],
              ),
            ),
          ),
        );
      }
  }

  /** One that was opened again has a copy there until the next pass. */
  private wasArchived(sessions: readonly DeletedSession[]): boolean {
    if (!tableExists(this.db, 'orchestration_retention')) return false;
    const row = this.db.prepare(
      'SELECT 1 FROM orchestration_retention WHERE thread_id = ?',
    );
    return sessions.some(({ sessionId }) => row.get(sessionId));
  }

  /** Read while the rows still say so: a stop later must not forget a file. */
  private attachmentRefsOf(sessions: readonly DeletedSession[]): string[] {
    if (!tableExists(this.db, 'orchestration_attachment_refs')) return [];
    const refs = this.db.prepare(
      'SELECT DISTINCT blob_ref FROM orchestration_attachment_refs WHERE thread_id = ?',
    );
    return [
      ...new Set(
        sessions.flatMap(({ sessionId }) =>
          refs
            .all(sessionId)
            .map((row) => String((row as { blob_ref: unknown }).blob_ref)),
        ),
      ),
    ];
  }

  /** What waits for work elsewhere to report back to these chats. */
  private handedOffBy(conversationIds: readonly string[]): string[] {
    if (!tableExists(this.db, 'delegation_result_owners')) return [];
    const children = this.db.prepare(
      'SELECT child_conversation_id AS id FROM delegation_result_owners WHERE parent_conversation_id = ?',
    );
    return conversationIds.flatMap((id) =>
      children.all(id).map((row) => String((row as { id: unknown }).id)),
    );
  }

  private removeLeftovers(sessions: readonly DeletedSession[]): void {
    const sessionIds = sessions.map((session) => session.sessionId);
    // A chat whose own id was let go is another chat now.
    const conversationIds = [
      ...new Set(sessions.map((session) => session.conversationId)),
    ].filter((id) => sessionIds.includes(id));
    // Read before the rows that say so go with the chat.
    const handedOffIds = this.handedOffBy(conversationIds);
    for (const {
      table,
      conversation = [],
      session = [],
      handedOff,
    } of DELETED_WITH_CONVERSATION) {
      if (!tableExists(this.db, table)) continue;
      for (const [columns, ids] of [
        [conversation, conversationIds],
        [session, sessionIds],
        [handedOff ? [handedOff] : [], handedOffIds],
      ] as const)
        for (const column of columns) {
          const remove = this.db.prepare(
            `DELETE FROM ${table} WHERE ${column} = ?`,
          );
          for (const id of ids) remove.run(id);
        }
    }
    // A chat that was itself split off, or a side chat, keeps its own copy of
    // the messages it started from. Its row stays so the same request cannot
    // start it again; the copy goes.
    const forget = this.db.prepare(
      `UPDATE orchestration_conversation_fork_context
       SET state = 'deleted', snapshot_json = NULL WHERE target_conversation_id = ?`,
    );
    const forgetOrigin = this.db.prepare(
      'DELETE FROM conversation_fork_origins WHERE target_conversation_id = ?',
    );
    for (const id of conversationIds) {
      forget.run(id);
      forgetOrigin.run(id);
    }
  }
}
