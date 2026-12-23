import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Every place under `home` that still holds one of `words`: a file by its
 * path, a database table as `file#table`, and `file#freed` when only the
 * bytes a deleted row left behind hold it.
 */
export function tracesInHome(home: string, words: readonly string[]): string[] {
  const found = new Set<string>();
  const holds = (bytes: Buffer) => words.some((word) => bytes.includes(word));
  const scratch = mkdtempSync(join(tmpdir(), 'traces-in-home-'));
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
                  (typeof value === 'string' && holds(Buffer.from(value))) ||
                  (value instanceof Uint8Array && holds(Buffer.from(value))),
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
      if (!inRows && (holds(bytes) || (log && holds(log))))
        found.add(`${place}#freed`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return [...found].sort();
}
