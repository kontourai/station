import { statfsSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const path = process.argv[2]!;
const db = new DatabaseSync(path, { timeout: 0 });
try {
  db.exec('PRAGMA busy_timeout = 0; PRAGMA temp_store = FILE');
  // TRUNCATE refuses promptly while a reader or writer holds the WAL.
  if (db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy === 0) {
    const autoVacuum = db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum;
    if (autoVacuum === 0) {
      const size = Number(db.prepare('PRAGMA page_size').get()?.page_size);
      const pages = Number(db.prepare('PRAGMA page_count').get()?.page_count);
      const disk = statfsSync(dirname(path));
      // VACUUM can need twice the database size in additional space.
      if (disk.bavail * disk.bsize >= 2 * size * pages)
        db.exec('PRAGMA auto_vacuum = INCREMENTAL; VACUUM');
    } else if (autoVacuum === 1) {
      db.exec('PRAGMA auto_vacuum = INCREMENTAL');
    }
    if (db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum === 2)
      db.exec('PRAGMA incremental_vacuum(8192)');
    db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  }
} catch (error) {
  if ((error as { errcode?: number }).errcode !== 5) throw error;
} finally {
  db.close();
}
