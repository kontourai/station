import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';

/**
 * Where under `folder` one of `words` stands: files by name and by content,
 * compressed ones too, and every row of every SQLite table. For proving that
 * something deleted left nothing behind. Let the test find each word first:
 * a search that cannot see it would prove nothing.
 */
export function findInFolder(
  folder: string,
  words: readonly string[],
): string[] {
  const holds = (bytes: Buffer) => words.some((word) => bytes.includes(word));
  const places: string[] = [];
  for (const entry of readdirSync(folder, {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(folder, path);
    if (words.some((word) => entry.name.includes(word)))
      places.push(`${name} (its name)`);
    if (!entry.isFile()) continue;
    let bytes: Buffer;
    try {
      bytes = readFileSync(path);
    } catch (error) {
      // A file that went since the folder was read has nothing left in it.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (holds(bytes)) places.push(name);
    if (bytes[0] === 0x1f && bytes[1] === 0x8b && holds(gunzipSync(bytes)))
      places.push(`${name} (compressed)`);
    if (bytes.subarray(0, 15).toString() !== 'SQLite format 3') continue;
    const db = new DatabaseSync(path, { readOnly: true, timeout: 10_000 });
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      for (const { name: table } of tables) {
        let rows: Iterable<Record<string, unknown>>;
        try {
          rows = db.prepare(`SELECT * FROM "${table}"`).iterate() as Iterable<
            Record<string, unknown>
          >;
          for (const row of rows)
            if (
              Object.values(row).some((value) =>
                typeof value === 'string'
                  ? words.some((word) => value.includes(word))
                  : value instanceof Uint8Array && holds(Buffer.from(value)),
              )
            ) {
              places.push(`${name}: ${table}`);
              break;
            }
        } catch (error) {
          // A virtual table whose module only Station loads. Its own tables,
          // beside it, are read like any other.
          if (!/no such module/.test(String(error))) throw error;
        }
      }
    } finally {
      db.close();
    }
  }
  return places.sort();
}
