/**
 * Deleting for good. SQLite keeps what it deletes: in freed pages, in the space
 * an updated row left behind, in the write-ahead file, and in the hidden tables
 * of a full-text search. Every store that deletes something a person expects to
 * be gone uses these, and nothing else.
 *
 * One delete, on its own: `eraseRows`. Several transactions, or a connection
 * that deletes at many places: `overwriteDeletedText` once when it is opened,
 * and `emptyWriteAhead` after the last delete. Both ways, call
 * `emptyWriteAhead` at every opening too: a process that stopped in between
 * left the words there. Say "deleted for good" only once it answered `true`.
 *
 * None of these waits for another connection.
 *
 * What no function here can do for you:
 * - `overwriteDeletedText` is a setting of one connection. Every other one that
 *   writes, also in a worker or another process, needs its own call.
 * - Copies of the text in other tables, in files next to the database, and in
 *   exports. Search the whole home for an invented word to find them.
 */
import { statfsSync } from 'node:fs';
import { dirname } from 'node:path';

/** What these need of a database: `node:sqlite`'s own class, however it was loaded. */
export interface EraseHandle {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...values: unknown[]): Record<string, unknown> | undefined;
    all(...values: unknown[]): Record<string, unknown>[];
  };
}

const pragma = (db: EraseHandle, name: 'busy_timeout' | 'secure_delete') =>
  Number(Object.values(db.prepare(`PRAGMA ${name}`).get() ?? {})[0] ?? 0);

/** A name taken from the schema, as SQL can refer to it. */
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

function withoutWaiting<T>(db: EraseHandle, work: () => T): T {
  const timeout = pragma(db, 'busy_timeout');
  db.exec('PRAGMA busy_timeout = 0');
  try {
    return work();
  } finally {
    db.exec(`PRAGMA busy_timeout = ${timeout}`);
  }
}

/** The full-text search tables of this file, read from it so none is missed. */
function searchTables(db: EraseHandle): string[] {
  return db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND sql LIKE 'CREATE VIRTUAL TABLE%USING fts5%'",
    )
    .all()
    .map(({ name }) => String(name));
}

/**
 * From now on this connection overwrites what it deletes. A search table needs
 * a switch of its own, which stays set in the file. Call it outside a
 * transaction. `false` when that switch could not be set because another
 * connection is writing: call it again before relying on it.
 */
export function overwriteDeletedText(db: EraseHandle): boolean {
  db.exec('PRAGMA secure_delete = ON');
  return withoutWaiting(db, () => {
    let complete = true;
    for (const table of searchTables(db)) {
      const set = db
        .prepare(
          `SELECT v FROM ${quoted(`${table}_config`)} WHERE k='secure-delete'`,
        )
        .get()?.v;
      if (Number(set) === 1) continue;
      try {
        db.exec(
          `INSERT INTO ${quoted(table)}(${quoted(table)}, rank) VALUES('secure-delete', 1)`,
        );
      } catch {
        complete = false;
      }
    }
    return complete;
  });
}

/**
 * Moves everything into the database and empties the write-ahead file, which
 * otherwise still holds what was just overwritten. `false` while another
 * connection reads or writes: the next call finishes it.
 */
export function emptyWriteAhead(db: EraseHandle): boolean {
  try {
    return withoutWaiting(
      db,
      () =>
        // A busy checkpoint answers so, without an error.
        Number(db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy) === 0,
    );
  } catch {
    return false;
  }
}

/**
 * Runs `remove` in one transaction of its own and overwrites what it removes.
 * Quick at any size. It throws, with nothing removed, when that can't be done.
 * `false` when the rows are gone but the write-ahead file isn't empty yet: call
 * `emptyWriteAhead` later.
 *
 * What earlier edits and deletions left in the file stays until
 * `eraseLeftovers`.
 */
export function eraseRows(db: EraseHandle, remove: () => void): boolean {
  const before = pragma(db, 'secure_delete');
  try {
    if (!overwriteDeletedText(db))
      throw new Error('The database is busy; nothing was deleted');
    db.exec('BEGIN IMMEDIATE');
    try {
      remove();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.exec(`PRAGMA secure_delete = ${before}`);
  }
  return emptyWriteAhead(db);
}

/** Rebuilding a file can need twice its size in additional space. */
function hasRoomToRebuild(db: EraseHandle): boolean {
  const file = db
    .prepare('PRAGMA database_list')
    .all()
    .find(({ name }) => name === 'main')?.file;
  if (typeof file !== 'string' || !file) return true;
  const size =
    Number(db.prepare('PRAGMA page_size').get()?.page_size) *
    Number(db.prepare('PRAGMA page_count').get()?.page_count);
  const disk = statfsSync(dirname(file));
  return disk.bavail * disk.bsize >= 2 * size;
}

/**
 * Rebuilds the file without anything earlier edits and deletions left in it.
 * It blocks its caller: about half a second for 25 MB and two or three for
 * 100 MB, so not while somebody waits, and in a worker for a large file.
 * `false`: not done, or not yet in the file itself, because another connection
 * uses it or the disk is too full. Only `true` may be written down as done.
 *
 * It may renumber the rows of a table without an INTEGER PRIMARY KEY.
 */
export function eraseLeftovers(db: EraseHandle): boolean {
  try {
    return withoutWaiting(db, () => {
      if (!hasRoomToRebuild(db) || !overwriteDeletedText(db)) return false;
      // Merges a search table's parts, and leaves out what was deleted.
      for (const table of searchTables(db))
        db.exec(
          `INSERT INTO ${quoted(table)}(${quoted(table)}) VALUES('optimize')`,
        );
      db.exec('VACUUM');
      return emptyWriteAhead(db);
    });
  } catch {
    return false;
  }
}

export const tableExists = (db: EraseHandle, name: string) =>
  !!db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
    .get(name);
