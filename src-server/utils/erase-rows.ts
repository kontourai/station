/**
 * Deleting for good. SQLite keeps what it deletes: in freed pages, in the space
 * an updated row left behind, and in the write-ahead file. Every store that
 * deletes something a person expects to be gone uses these.
 */
import type { DatabaseSync } from 'node:sqlite';

/**
 * Runs `remove` in one transaction and overwrites what it removes, in the file
 * and in the write-ahead file. Quick at any size.
 *
 * What earlier edits and deletions left in the file stays until
 * `eraseLeftovers`.
 */
export function eraseRows(db: DatabaseSync, remove: () => void) {
  db.exec('PRAGMA secure_delete=ON');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      remove();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.exec('PRAGMA secure_delete=OFF');
  }
  emptyWriteAhead(db);
}

/** `false` while another connection is reading; the next one finishes it. */
function emptyWriteAhead(db: DatabaseSync): boolean {
  return (
    Number(db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy) === 0
  );
}

/**
 * Rebuilds the file without anything earlier edits and deletions left in it.
 * It blocks its caller: about half a second for 25 MB and two or three for
 * 100 MB, so not while somebody waits. `false`: not done, try again later.
 */
export function eraseLeftovers(db: DatabaseSync): boolean {
  try {
    db.exec('VACUUM');
    return emptyWriteAhead(db);
  } catch {
    return false;
  }
}

export const tableExists = (db: DatabaseSync, name: string) =>
  !!db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
    .get(name);
