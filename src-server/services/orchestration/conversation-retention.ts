import { closeSync, existsSync, openSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { overwriteDeletedText } from '../../utils/erase-rows.js';
import { errorMessage } from '../../utils/error-message.js';
import { createLogger } from '../../utils/logger.js';
import { isSqliteContentionError } from '../../utils/sqlite-wal.js';
import { PROJECTION_FOLD_METHODS } from './session-projection-reader.js';
import type { SqliteDatabase } from './sqlite-database.js';

const logger = createLogger({ name: 'conversation-retention' });

const DAY_MS = 86_400_000;
const quoteColumn = (name: string) => `"${name.replaceAll('"', '""')}"`;
const SCAN_LIMIT = 64;
const MOVE_LIMIT = 24;
const MAX_PASS_BYTES = 64 * 1024 ** 2;
const MAX_PASS_ROWS = 100_000;
/** Given back to the disk at a time: a megabyte. */
const VACUUM_PAGES = 256;

const TABLES = [
  ['orchestration_events', 'thread_id = ?'],
  ['orchestration_event_content', 'thread_id = ?'],
  ['orchestration_declared_outputs', 'thread_id = ?'],
  [
    'orchestration_declared_output_handle_uses',
    'event_id IN (SELECT id FROM orchestration_events WHERE thread_id = ?)',
  ],
] as const;

export const CONVERSATION_RETENTION_SCHEMA = `
CREATE TABLE IF NOT EXISTS orchestration_retention (
  thread_id TEXT PRIMARY KEY,
  archived_at INTEGER,
  reopened_at INTEGER,
  environment_id TEXT,
  event_count INTEGER
);
CREATE INDEX IF NOT EXISTS idx_conversation_retention_age
  ON orchestration_conversation_history(updated_at, thread_id);
CREATE TABLE IF NOT EXISTS orchestration_archived_ids (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  PRIMARY KEY (kind, id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_orchestration_archived_ids_thread
  ON orchestration_archived_ids(thread_id);
CREATE TRIGGER IF NOT EXISTS orchestration_archived_thread_write_fence
BEFORE INSERT ON orchestration_events
WHEN EXISTS (SELECT 1 FROM orchestration_retention WHERE thread_id = NEW.thread_id AND archived_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Restore archived conversation before writing events'); END;
CREATE TRIGGER IF NOT EXISTS orchestration_archived_event_identity
BEFORE INSERT ON orchestration_events
WHEN EXISTS (SELECT 1 FROM orchestration_archived_ids WHERE kind = 'event' AND id = NEW.id)
BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER IF NOT EXISTS orchestration_archived_declaration_identity
BEFORE INSERT ON orchestration_declared_outputs
WHEN EXISTS (SELECT 1 FROM orchestration_archived_ids WHERE kind = 'declaration' AND id = NEW.declaration_id)
BEGIN SELECT RAISE(ABORT, 'Declaration ID belongs to an archived conversation'); END;
CREATE TRIGGER IF NOT EXISTS orchestration_archived_handle_identity
BEFORE INSERT ON orchestration_declared_output_handle_uses
WHEN EXISTS (SELECT 1 FROM orchestration_archived_ids WHERE kind = 'handle' AND id = NEW.handle)
BEGIN SELECT RAISE(ABORT, 'Output handle belongs to an archived conversation'); END;

`;

export function conversationRetentionDays(value: string | undefined): number {
  if (value === undefined) return 30;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > 3650)
    throw new Error(
      'STATION_CONVERSATION_RETENTION_DAYS must be an integer from 1 to 3650.',
    );
  return days;
}

/** SQLite says so of a file that is damaged, or is no database at all. */
export function isDamagedDatabase(error: unknown): boolean {
  const code = (error as { errcode?: unknown } | undefined)?.errcode;
  // The low byte: SQLITE_CORRUPT and SQLITE_NOTADB, also in longer forms.
  return typeof code === 'number' && [11, 26].includes(code & 0xff);
}

/** Why the archive can't be read, where waiting does not help. */
export type ArchiveProblem = 'damaged' | 'missing';

type HotDatabase = SqliteDatabase & { readonly isTransaction: boolean };
type Candidate = { thread_id: string; updated_at: string };
type Marker = { event_count: number; archived_at: number };
interface ArchivedListing {
  archivedAt: number;
  eventCount: number;
  rows: unknown[];
}
type Pass = {
  moved: { conversationId: string; sessions: number; events: number }[];
  busy: boolean;
};

export class ConversationRetention {
  private scanAfter?: Candidate;
  private pruneAfter = '';
  private markerStatement?: ReturnType<SqliteDatabase['prepare']>;
  /** By thread: an archived chat cannot change until it is restored. */
  private readonly listings = new Map<string, ArchivedListing>();

  private listingFailureLogged = false;

  constructor(
    private readonly hot: HotDatabase,
    private readonly path: string,
  ) {}

  private get archivePath() {
    return `${this.path}.archive.sqlite`;
  }

  get fileName(): string {
    return basename(this.archivePath);
  }

  /** Nothing when the error is about something else, or passes by itself. */
  problem(error: unknown): ArchiveProblem | undefined {
    if (isDamagedDatabase(error)) return 'damaged';
    const code = (error as { errcode?: unknown } | undefined)?.errcode;
    // SQLITE_CANTOPEN also stands for a file that is only locked away.
    return code === 14 && !existsSync(this.archivePath) ? 'missing' : undefined;
  }

  private marker(threadId: string): Marker | undefined {
    this.markerStatement ??= this.hot.prepare(
      'SELECT event_count, archived_at FROM orchestration_retention WHERE thread_id = ? AND archived_at IS NOT NULL',
    );
    return this.markerStatement.get(threadId) as Marker | undefined;
  }

  read<T>(
    threadId: string,
    query: (db: SqliteDatabase, archived: boolean) => T,
  ): T {
    for (let attempt = 0; attempt < 3; attempt++) {
      const marker = this.marker(threadId);
      const cold = marker
        ? new DatabaseSync(this.archivePath, { readOnly: true, timeout: 0 })
        : undefined;
      try {
        const result = query(cold ?? this.hot, cold !== undefined);
        if (marker?.archived_at === this.marker(threadId)?.archived_at)
          return result;
      } finally {
        cold?.close();
      }
    }
    throw new Error('Conversation archive changed during the read.');
  }

  // The hot transaction is the commit point. A cold copy is usable only while
  // the hot marker exists. Interrupted copies are replaceable under the same
  // hot writer lock. Never remove the copy in the restore/delete transaction.
  restore(threadId: string, now = Date.now()): void {
    const marker = this.marker(threadId);
    if (!marker) return;
    if (!this.hot.isTransaction)
      throw new Error('Archive restore needs a hot writer.');
    this.hot
      .prepare('DELETE FROM orchestration_archived_ids WHERE thread_id = ?')
      .run(threadId);
    this.hot
      .prepare(
        'UPDATE orchestration_retention SET archived_at = NULL, reopened_at = ?, environment_id = NULL, event_count = NULL WHERE thread_id = ?',
      )
      .run(now, threadId);
    const cold = new DatabaseSync(this.archivePath, { readOnly: true });
    try {
      for (const [table, match] of TABLES) {
        const columns = this.columns(this.hot, table);
        const insert = this.hot.prepare(
          `INSERT INTO ${table} (${columns.map(quoteColumn).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        );
        let count = 0;
        for (const row of cold
          .prepare(
            `SELECT ${columns.map(quoteColumn).join(', ')} FROM ${table} WHERE ${match}`,
          )
          .iterate(threadId)) {
          insert.run(...columns.map((column) => row[column] as SQLInputValue));
          count++;
        }
        if (table === 'orchestration_events' && count !== marker.event_count)
          throw new Error(
            'Conversation archive event count does not match the hot marker.',
          );
      }
    } finally {
      cold.close();
    }
  }

  /**
   * The events a list row is folded from, for each of these threads that is
   * archived: the first and the latest of every method the fold reads, and the
   * ones in between that the live table's kept facts name. The
   * live table has none of them, and a row built from nothing loses its name,
   * Agent and Project and reads as queued. Each chat is read once and kept
   * while it stays archived, so a list that is polled opens the archive only
   * for a chat it has not shown before. An archive that is missing or damaged
   * costs those rows their facts, never the list.
   */
  archivedListings(
    threadIds: readonly string[],
  ): ReadonlyMap<string, ArchivedListing> {
    const wanted = new Set(threadIds);
    const markers = new Map(
      (
        this.hot
          .prepare(
            'SELECT thread_id, event_count, archived_at FROM orchestration_retention WHERE archived_at IS NOT NULL',
          )
          .all() as Array<Marker & { thread_id: string }>
      ).map((row) => [row.thread_id, row]),
    );
    for (const id of this.listings.keys())
      if (!markers.has(id)) this.listings.delete(id);
    const result = new Map<string, ArchivedListing>();
    const missing: Array<Marker & { thread_id: string }> = [];
    for (const [id, marker] of markers) {
      if (!wanted.has(id)) continue;
      const known = this.listings.get(id);
      if (known?.archivedAt === marker.archived_at) result.set(id, known);
      else missing.push(marker);
    }
    if (!missing.length) return result;
    const methods = PROJECTION_FOLD_METHODS.map(() => '?').join(', ');
    let cold: DatabaseSync | undefined;
    try {
      cold = new DatabaseSync(this.archivePath, { readOnly: true, timeout: 0 });
      const read = cold.prepare(
        `SELECT * FROM orchestration_events
         WHERE thread_id = ?1 AND sequence IN (
           SELECT MIN(sequence) FROM orchestration_events
             WHERE thread_id = ?1 AND method IN (${methods}) GROUP BY method
           UNION
           SELECT MAX(sequence) FROM orchestration_events
             WHERE thread_id = ?1 AND method IN (${methods}) GROUP BY method
           UNION
           SELECT sequence FROM orchestration_events
             WHERE thread_id = ?1 AND id IN (SELECT value FROM json_each(?))
         ) ORDER BY sequence`,
      );
      const facts = this.hot.prepare(
        'SELECT event_id FROM orchestration_session_projection_facts WHERE thread_id = ?',
      );
      for (const marker of missing) {
        const listing = {
          archivedAt: marker.archived_at,
          eventCount: marker.event_count,
          rows: read.all(
            marker.thread_id,
            ...PROJECTION_FOLD_METHODS,
            ...PROJECTION_FOLD_METHODS,
            JSON.stringify(
              (facts.all(marker.thread_id) as Array<{ event_id: string }>).map(
                (fact) => fact.event_id,
              ),
            ),
          ),
        };
        this.listings.set(marker.thread_id, listing);
        result.set(marker.thread_id, listing);
      }
    } catch (error) {
      // Being written right now: the next read has it.
      if (!isSqliteContentionError(error)) this.logUnreadable(error);
    } finally {
      cold?.close();
    }
    return result;
  }

  /**
   * Whose archived chat this is, for the list. When the archive is missing or
   * damaged nobody can say, so that chat is not listed and the others are.
   */
  listedOwner(readOwner: () => string | undefined): string | undefined {
    try {
      return readOwner();
    } catch (error) {
      if (isSqliteContentionError(error)) throw error;
      this.logUnreadable(error);
      return undefined;
    }
  }

  private logUnreadable(error: unknown): void {
    if (this.listingFailureLogged) return;
    this.listingFailureLogged = true;
    logger.warn('The archive of older chats could not be read for the list', {
      error: errorMessage(error),
    });
  }

  archivedEventCount(threadId: string): number | undefined {
    return this.marker(threadId)?.event_count;
  }

  isArchived(threadId: string): boolean {
    return this.marker(threadId) !== undefined;
  }

  forget(threadId: string): void {
    this.hot
      .prepare('DELETE FROM orchestration_retention WHERE thread_id = ?')
      .run(threadId);
  }

  /** For good, and without bringing it back; `clearCopies` takes the copy. */
  drop(threadId: string): void {
    if (!this.hot.isTransaction)
      throw new Error('Dropping an archived chat needs a hot writer.');
    this.hot
      .prepare('DELETE FROM orchestration_archived_ids WHERE thread_id = ?')
      .run(threadId);
    this.forget(threadId);
  }

  /**
   * Removes the copy of a chat that is no longer archived, in short pieces: a
   * long chat in one piece would hold up everybody. Safe to repeat, and to
   * stop anywhere.
   */
  async clearCopies(threadId: string, pieceMs: number): Promise<void> {
    let free = Number.POSITIVE_INFINITY;
    while (existsSync(this.archivePath)) {
      const left = this.withWriter(() => {
        if (this.marker(threadId)) return 0;
        const cold = this.openCold();
        try {
          if (this.removeSomeCopies(cold, threadId, pieceMs))
            return Number.POSITIVE_INFINITY;
          cold.exec(`PRAGMA incremental_vacuum(${VACUUM_PAGES})`);
          const row = cold.prepare('PRAGMA freelist_count').get();
          return Number(row?.freelist_count ?? 0);
        } finally {
          cold.close();
        }
      });
      // A file that cannot shrink is left as it is.
      if (left === 0 || (Number.isFinite(left) && left >= free)) return;
      free = left;
      await new Promise((resolve) => setTimeout(resolve, pieceMs / 2));
    }
  }

  /** Whether some are left after one piece. */
  private removeSomeCopies(
    cold: DatabaseSync,
    threadId: string,
    pieceMs: number,
  ): boolean {
    if (
      !cold
        .prepare('SELECT 1 FROM archive_threads WHERE thread_id = ?')
        .get(threadId)
    )
      return false;
    const until = performance.now() + pieceMs;
    cold.exec('BEGIN IMMEDIATE');
    try {
      for (const [table, match] of [...TABLES].reverse()) {
        const remove = cold.prepare(
          `DELETE FROM ${table} WHERE rowid IN
             (SELECT rowid FROM ${table} WHERE ${match} LIMIT 8)`,
        );
        while (Number(remove.run(threadId).changes) > 0)
          if (performance.now() >= until) {
            cold.exec('COMMIT');
            return true;
          }
      }
      cold
        .prepare('DELETE FROM archive_threads WHERE thread_id = ?')
        .run(threadId);
      cold.exec('COMMIT');
      return false;
    } catch (error) {
      if (cold.isTransaction) cold.exec('ROLLBACK');
      throw error;
    }
  }

  pruneThread(threadId: string): void {
    if (!existsSync(this.archivePath)) return;
    this.withWriter(() => {
      if (this.marker(threadId)) return;
      const cold = this.openCold();
      try {
        this.removeCopies(cold, [threadId]);
      } finally {
        cold.close();
      }
    });
  }

  run(input: {
    days: number;
    now: number;
    lineage: (threadId: string) => {
      conversationId: string;
      members: string[];
    };
    blocked: (threadId: string) => boolean;
    onMoved?: (moved: Pass['moved'][number]) => void;
  }): Pass {
    const result: Pass = { moved: [], busy: false };
    if (this.hot.isTransaction) return { ...result, busy: true };
    const cutoff = new Date(input.now - input.days * DAY_MS).toISOString();
    const candidates = this.hot
      .prepare(
        `SELECT h.thread_id, h.updated_at
       FROM orchestration_conversation_history h
       LEFT JOIN orchestration_retention archived ON archived.thread_id = h.thread_id
       WHERE h.updated_at < ? AND archived.archived_at IS NULL
         AND (h.updated_at, h.thread_id) > (?, ?)
       ORDER BY h.updated_at, h.thread_id LIMIT ?`,
      )
      .all(
        cutoff,
        this.scanAfter?.updated_at ?? '',
        this.scanAfter?.thread_id ?? '',
        SCAN_LIMIT,
      ) as Candidate[];
    const visited = new Set<string>();
    let remainingBytes = MAX_PASS_BYTES;
    let remainingRows = MAX_PASS_ROWS;
    try {
      for (const candidate of candidates) {
        this.scanAfter = candidate;
        if (!visited.has(candidate.thread_id)) {
          const moved = this.withWriter(() => {
            const { conversationId, members } = input.lineage(
              candidate.thread_id,
            );
            for (const id of members) visited.add(id);
            if (members.length > SCAN_LIMIT) return;
            const hot = members.filter(
              (id) => !this.marker(id) && this.hasEvents(id),
            );
            if (!hot.length) return;
            const size = this.measure(hot);
            if (size.bytes > remainingBytes || size.rows > remainingRows)
              return;
            if (
              members.some(
                (id) => !this.oldEnough(id, cutoff) || input.blocked(id),
              )
            )
              return;
            const moved = this.move(conversationId, hot, input.now);
            remainingBytes -= size.bytes;
            remainingRows -= size.rows;
            return moved;
          });
          if (moved) {
            result.moved.push(moved);
            input.onMoved?.(moved);
          }
        }
        if (
          result.moved.length === MOVE_LIMIT ||
          remainingBytes <= 0 ||
          remainingRows <= 0
        )
          break;
      }
      if (
        !candidates.length ||
        (this.scanAfter === candidates.at(-1) && candidates.length < SCAN_LIMIT)
      )
        this.scanAfter = undefined;
      this.prune();
    } catch (error) {
      if (!isSqliteContentionError(error)) throw error;
      result.busy = true;
    }
    return result;
  }

  private oldEnough(threadId: string, cutoff: string): boolean {
    return !this.hot
      .prepare(
        `SELECT 1 FROM provider_session_state WHERE thread_id = ?1 AND updated_at >= ?2
       UNION ALL SELECT 1 FROM orchestration_conversation_history WHERE thread_id = ?1 AND updated_at >= ?2
       UNION ALL SELECT 1 FROM orchestration_retention WHERE thread_id = ?1 AND reopened_at >= unixepoch(?2) * 1000
       UNION ALL SELECT 1 FROM orchestration_events
         WHERE thread_id = ?1 AND (created_at >= ?2 OR observed_at >= ?2) LIMIT 1`,
      )
      .get({ '1': threadId, '2': cutoff });
  }

  private measure(ids: string[]): { bytes: number; rows: number } {
    const totals = { bytes: 0, rows: 0 };
    for (const [table, bytes] of [
      ['orchestration_events', 'octet_length(payload)'],
      ['orchestration_event_content', 'bytes'],
      ['orchestration_declared_outputs', 'octet_length(descriptor)'],
    ] as const) {
      const measure = this.hot.prepare(
        `SELECT count(*) AS rows, coalesce(sum(size), 0) AS bytes
         FROM (SELECT ${bytes} AS size FROM ${table} WHERE thread_id = ? LIMIT ?)`,
      );
      for (const id of ids) {
        const row = measure.get(id, MAX_PASS_ROWS + 1) as typeof totals;
        totals.bytes += row.bytes;
        totals.rows += row.rows;
        if (totals.bytes > MAX_PASS_BYTES || totals.rows > MAX_PASS_ROWS)
          return totals;
      }
    }
    return totals;
  }

  private hasEvents(threadId: string): boolean {
    return Boolean(
      this.hot
        .prepare(
          'SELECT 1 FROM orchestration_events WHERE thread_id = ? LIMIT 1',
        )
        .get(threadId),
    );
  }

  private eventCount(threadId: string): number {
    const row = this.hot
      .prepare(
        'SELECT count(*) AS count FROM orchestration_events WHERE thread_id = ?',
      )
      .get(threadId) as { count: number };
    return row.count;
  }

  private move(conversationId: string, threadIds: string[], now: number) {
    const cold = this.openCold();
    try {
      const source = pathToFileURL(resolve(this.path));
      source.searchParams.set('mode', 'ro');
      cold.prepare('ATTACH DATABASE ? AS hot').run(source.href);
      cold.exec('BEGIN IMMEDIATE');
      this.deleteCopies(cold, threadIds);
      for (const [table, match] of TABLES) {
        cold.exec(
          `CREATE TABLE IF NOT EXISTS main.${table} AS SELECT * FROM hot.${table} WHERE 0`,
        );
        const key =
          table === 'orchestration_declared_output_handle_uses'
            ? 'event_id'
            : table === 'orchestration_events'
              ? 'thread_id, sequence'
              : 'thread_id';
        cold.exec(
          `CREATE INDEX IF NOT EXISTS main.archive_${table} ON ${table}(${key})`,
        );
        const columns = this.columns(this.hot, table)
          .map(quoteColumn)
          .join(', ');
        const hotMatch = match.replace(
          'FROM orchestration_events',
          'FROM hot.orchestration_events',
        );
        for (const threadId of threadIds) {
          cold
            .prepare(
              `INSERT INTO main.${table} (${columns}) SELECT ${columns} FROM hot.${table} WHERE ${hotMatch}`,
            )
            .run(threadId);
        }
      }
      const record = cold.prepare(
        'INSERT OR IGNORE INTO archive_threads VALUES (?)',
      );
      for (const id of threadIds) record.run(id);
      cold.exec('COMMIT');
    } finally {
      cold.close();
    }

    let events = 0;
    for (const id of threadIds) {
      const count = this.eventCount(id);
      events += count;
      this.hot
        .prepare(
          `INSERT INTO orchestration_retention(thread_id, archived_at, environment_id, event_count)
         VALUES (?, ?, (
           SELECT json_extract(payload, '$.metadata.environmentId') FROM orchestration_events
           WHERE thread_id = ? AND method IN ('session.started', 'session.configured')
             AND json_valid(payload) AND json_type(payload, '$.metadata.environmentId') = 'text'
           ORDER BY sequence DESC LIMIT 1
         ), ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           archived_at = excluded.archived_at, environment_id = excluded.environment_id,
           event_count = excluded.event_count`,
        )
        .run(id, now, id, count);
      // IDs stay reserved while their owning rows are outside the hot indexes.
      this.hot
        .prepare(
          `INSERT INTO orchestration_archived_ids(kind, id, thread_id)
         SELECT 'event', id, thread_id FROM orchestration_events WHERE thread_id = ?1
         UNION ALL SELECT 'declaration', declaration_id, thread_id
           FROM orchestration_declared_outputs WHERE thread_id = ?1
         UNION ALL SELECT 'handle', uses.handle, event.thread_id
           FROM orchestration_declared_output_handle_uses uses
           JOIN orchestration_events event ON event.id = uses.event_id
           WHERE event.thread_id = ?1`,
        )
        .run(id);
      for (const [table, match] of [...TABLES].reverse())
        this.hot.prepare(`DELETE FROM ${table} WHERE ${match}`).run(id);
    }
    return {
      conversationId,
      sessions: threadIds.length,
      events,
    };
  }

  private openCold(): DatabaseSync {
    closeSync(openSync(this.archivePath, 'a', 0o600));
    const db = new DatabaseSync(this.archivePath, { timeout: 0 });
    try {
      db.exec(`PRAGMA synchronous = FULL; PRAGMA temp_store = FILE; PRAGMA auto_vacuum = INCREMENTAL;
        CREATE TABLE IF NOT EXISTS archive_threads(thread_id TEXT PRIMARY KEY)`);
      overwriteDeletedText(db);
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  private columns(db: SqliteDatabase, table: string): string[] {
    return (
      db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
    ).map(({ name }) => name);
  }

  private deleteCopies(cold: DatabaseSync, ids: string[]) {
    for (const id of ids) {
      if (
        !cold
          .prepare('SELECT 1 FROM archive_threads WHERE thread_id = ?')
          .get(id)
      )
        continue;
      for (const [table, match] of [...TABLES].reverse()) {
        const where = match.replace(
          'FROM orchestration_events',
          'FROM main.orchestration_events',
        );
        cold.prepare(`DELETE FROM main.${table} WHERE ${where}`).run(id);
      }
      cold.prepare('DELETE FROM archive_threads WHERE thread_id = ?').run(id);
    }
  }

  private removeCopies(cold: DatabaseSync, ids: string[]) {
    if (!ids.length) return;
    cold.exec('BEGIN IMMEDIATE');
    try {
      this.deleteCopies(cold, ids);
      cold.exec('COMMIT');
    } catch (error) {
      if (cold.isTransaction) cold.exec('ROLLBACK');
      throw error;
    }
    cold.exec('PRAGMA incremental_vacuum(8192)');
  }

  prune(): void {
    if (!existsSync(this.archivePath)) return;
    this.withWriter(() => {
      const cold = this.openCold();
      try {
        const ids = cold
          .prepare(
            'SELECT thread_id FROM archive_threads WHERE thread_id > ? ORDER BY thread_id LIMIT ?',
          )
          .all(this.pruneAfter, SCAN_LIMIT)
          .map((row) => String(row.thread_id));
        this.removeCopies(
          cold,
          ids.filter((id) => !this.marker(id)),
        );
        this.pruneAfter = ids.length === SCAN_LIMIT ? ids.at(-1)! : '';
      } finally {
        cold.close();
      }
    });
  }

  private withWriter<T>(operation: () => T): T {
    const prior = this.hot.prepare('PRAGMA busy_timeout').get() as {
      timeout: number;
    };
    this.hot.exec('PRAGMA busy_timeout = 0');
    try {
      this.hot.exec('BEGIN IMMEDIATE');
      try {
        const result = operation();
        this.hot.exec('COMMIT');
        return result;
      } catch (error) {
        if (this.hot.isTransaction) this.hot.exec('ROLLBACK');
        throw error;
      }
    } finally {
      this.hot.exec(`PRAGMA busy_timeout = ${prior.timeout}`);
    }
  }
}
