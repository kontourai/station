import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { trackTempDirs } from '../../../../__test-utils__/temp-dirs.js';

const temp = trackTempDirs();

/**
 * Every place under `home` that still holds one of `words`: a file by its
 * path, a database table as `file#table`, and `file#freed` when only the
 * bytes a deleted row left behind hold it.
 *
 * A search table (FTS5) keeps its words in a hidden table of its own, without
 * the letters a word shares with the one before it, and keeps them after the
 * row is deleted. So databases are also searched for each word without its
 * first letters: choose words that begin like no other.
 *
 * Don't replace this with a plain search for the whole word (`grep`). It finds
 * nothing in a search table that still holds the word in shortened form.
 */
export function tracesInHome(home: string, words: readonly string[]): string[] {
  const found = new Set<string>();
  const holds = (bytes: Buffer) => words.some((word) => bytes.includes(word));
  const stored = words.flatMap((word) =>
    word.length > 8 ? [word, word.slice(3)] : [word],
  );
  const databaseHolds = (bytes: Buffer) =>
    stored.some((word) => bytes.includes(word));
  const scratch = temp('traces-in-home-');
  try {
    for (const entry of readdirSync(home, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile() || /-(wal|shm)$/.test(entry.name)) continue;
      const path = join(entry.parentPath, entry.name);
      const place = relative(home, path).replaceAll('\\', '/');
      if (words.some((word) => place.includes(word))) found.add(place);
      const bytes = readFileSync(path);
      if (!bytes.subarray(0, 13).equals(Buffer.from('SQLite format'))) {
        if (holds(bytes)) found.add(place);
        continue;
      }
      // A copy, so that looking never changes or locks a live database.
      const copy = join(scratch, 'copy.sqlite');
      rmSync(copy, { force: true });
      rmSync(`${copy}-wal`, { force: true });
      rmSync(`${copy}-shm`, { force: true });
      copyFileSync(path, copy);
      const log = existsSync(`${path}-wal`)
        ? readFileSync(`${path}-wal`)
        : undefined;
      if (log) copyFileSync(`${path}-wal`, `${copy}-wal`);
      const db = new DatabaseSync(copy);
      let inRows = false;
      try {
        for (const { name } of db
          .prepare(
            "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'",
          )
          .all()) {
          const rows = db.prepare(`SELECT * FROM "${name}"`).all();
          if (
            rows.some((row) =>
              Object.values(row).some(
                (value) =>
                  (typeof value === 'string' &&
                    databaseHolds(Buffer.from(value))) ||
                  (value instanceof Uint8Array &&
                    databaseHolds(Buffer.from(value))),
              ),
            )
          ) {
            inRows = true;
            found.add(`${place}#${name}`);
          }
        }
      } finally {
        db.close();
      }
      if (!inRows && (databaseHolds(bytes) || (log && databaseHolds(log))))
        found.add(`${place}#freed`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return [...found].sort();
}
