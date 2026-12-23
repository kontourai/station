import { closeSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  StorageReport,
  StorageReportStore,
} from '@kontourai/station-contracts/system-status';

type Store = Pick<StorageReportStore, 'path' | 'fileBytes' | 'walBytes'>;
type Details = Pick<StorageReportStore, 'pages' | 'largestTables'>;
type Limits = {
  home: string;
  orchestrationPath: string;
  detailed: boolean;
  /** ISO time: Sessions last updated before it are past the retention window. */
  archiveCutoff?: string;
};
const { home, orchestrationPath, detailed, archiveCutoff } = JSON.parse(
  process.argv[2],
) as Limits;

function fileSize(path: string): number {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat?.isFile() ? stat.size : 0;
}

function inventory() {
  const stores: Store[] = [];
  let complete = true;
  const pending = [home];
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) pending.push(path);
        if (entry.isFile() && /\.(sqlite|db)$/i.test(entry.name)) {
          try {
            const stat = lstatSync(path, { throwIfNoEntry: false });
            if (!stat?.isFile()) continue;
            const store = {
              path: relative(home, path).split(sep).join('/'),
              fileBytes: stat.size,
              walBytes: fileSize(`${path}-wal`),
            };
            stores.push(store);
            process.send?.({ store });
          } catch {
            complete = false;
          }
        }
      }
    } catch {
      complete = false;
    }
  }
  stores.sort((a, b) => b.fileBytes + b.walBytes - a.fileBytes - a.walBytes);
  return { stores, complete };
}

function hasWalHeader(path: string): boolean {
  const fd = openSync(path, 'r');
  try {
    const header = Buffer.alloc(20);
    return (
      readSync(fd, header, 0, header.length, 0) === header.length &&
      header.toString('ascii', 0, 16) === 'SQLite format 3\0' &&
      header[18] === 2 &&
      header[19] === 2
    );
  } finally {
    closeSync(fd);
  }
}

function pages(db: DatabaseSync): Details['pages'] {
  return db
    .prepare(
      `SELECT page_count AS count, page_size AS size, freelist_count AS freelistCount
     FROM pragma_page_count(), pragma_page_size(), pragma_freelist_count()`,
    )
    .get() as NonNullable<Details['pages']>;
}

function largestTables(db: DatabaseSync): Details['largestTables'] {
  // Include indexes in the table they belong to. Restrict counts to ordinary
  // and shadow tables so the read never calls an extension's virtual table.
  const tables = db
    .prepare(
      `SELECT s.tbl_name AS name, sum(d.pgsize) AS bytes
     FROM dbstat('main', 1) AS d
     JOIN sqlite_schema AS s ON s.name = d.name
     JOIN sqlite_schema AS t ON t.name = s.tbl_name AND t.type = 'table'
     WHERE t.rootpage > 0 AND t.name NOT GLOB 'sqlite_*'
     GROUP BY s.tbl_name ORDER BY bytes DESC, name LIMIT 5`,
    )
    .all() as { name: string; bytes: number }[];
  return tables.map((table) => {
    const identifier = table.name.replaceAll('"', '""');
    const row = db
      .prepare(`SELECT count(*) AS rows FROM main."${identifier}"`)
      .get();
    return { ...table, rows: Number(row?.rows) };
  });
}

function largestSessions(db: DatabaseSync): StorageReport['largestSessions'] {
  // Both stores attribute bytes to the Session (thread) that owns the event.
  // The spill table counts each stored body once, even when many events refer to it.
  const hasSpill = db
    .prepare(
      "SELECT 1 FROM sqlite_schema WHERE name = 'orchestration_event_content'",
    )
    .get();
  return db
    .prepare(
      `SELECT thread_id AS sessionId, sum(bytes) AS estimatedBytes
     FROM (
       SELECT thread_id, sum(octet_length(payload)) AS bytes
       FROM orchestration_events GROUP BY thread_id
       ${hasSpill ? 'UNION ALL SELECT thread_id, sum(bytes) FROM orchestration_event_content GROUP BY thread_id' : ''}
     )
     GROUP BY thread_id ORDER BY estimatedBytes DESC, sessionId LIMIT 10`,
    )
    .all() as NonNullable<StorageReport['largestSessions']>;
}

/**
 * Sessions past the retention window that are not archived, and their stored
 * event bytes: what archiving could move out of the conversation database.
 */
function archivable(db: DatabaseSync, cutoff: string) {
  const has = (name: string) =>
    db.prepare('SELECT 1 FROM sqlite_schema WHERE name = ?').get(name) !==
    undefined;
  if (!has('orchestration_conversation_history'))
    return { sessions: 0, estimatedBytes: 0 };
  const row = db
    .prepare(
      `SELECT count(*) AS sessions, coalesce(sum(bytes), 0) AS estimatedBytes
     FROM (
       SELECT h.thread_id,
         (SELECT coalesce(sum(octet_length(payload)), 0)
            FROM orchestration_events e WHERE e.thread_id = h.thread_id)
         ${has('orchestration_event_content') ? '+ (SELECT coalesce(sum(bytes), 0) FROM orchestration_event_content c WHERE c.thread_id = h.thread_id)' : ''}
           AS bytes
       FROM orchestration_conversation_history h
       ${has('orchestration_retention') ? 'LEFT JOIN orchestration_retention r ON r.thread_id = h.thread_id' : ''}
       WHERE h.updated_at < ? ${has('orchestration_retention') ? 'AND r.archived_at IS NULL' : ''}
     )`,
    )
    .get(cutoff) as { sessions: number; estimatedBytes: number };
  return {
    sessions: Number(row.sessions),
    estimatedBytes: Number(row.estimatedBytes),
  };
}

function openWalReader(path: string) {
  // Rollback-mode readers can hold up a commit. WAL readers can coexist with
  // a writer. Require existing sidecars so live inspection normally needs no
  // SQLite filesystem writes.
  if (
    !hasWalHeader(path) ||
    !fileSize(`${path}-shm`) ||
    !lstatSync(`${path}-wal`, { throwIfNoEntry: false })?.isFile()
  )
    return;
  return new DatabaseSync(path, {
    readOnly: true,
    timeout: 0,
    defensive: true,
  });
}

function inspect(store: Store, read: (db: DatabaseSync) => object) {
  try {
    const db = openWalReader(join(home, store.path));
    if (!db) return;
    try {
      db.exec('PRAGMA trusted_schema = OFF; PRAGMA temp_store = FILE');
      process.send?.({ path: store.path, ...read(db) });
    } finally {
      db.close();
    }
  } catch {
    // SQLite details remain unavailable for a busy or unreadable store.
  }
}

const found = inventory();
process.send?.({ complete: found.complete });
if (detailed) {
  for (const store of found.stores)
    inspect(store, (db) => ({ pages: pages(db) }));
  const orchestration = found.stores.find(
    (store) => join(home, store.path) === orchestrationPath,
  );
  if (orchestration)
    inspect(orchestration, (db) => ({
      largestSessions: largestSessions(db),
      ...(archiveCutoff ? { archivable: archivable(db, archiveCutoff) } : {}),
    }));
  for (const store of found.stores.slice().reverse())
    inspect(store, (db) => ({ largestTables: largestTables(db) }));
}
