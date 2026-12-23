import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { trackTempDirs } from '../__test-utils__/temp-dirs.js';
import { eraseLeftovers, eraseRows } from './erase-rows.js';

const makeTempDir = trackTempDirs();
const SECRET = 'quokka-lighthouse';
let home: string;
let db: DatabaseSync;
const stored = () =>
  readdirSync(home).some((name) =>
    readFileSync(join(home, name)).includes(SECRET),
  );
beforeEach(() => {
  home = makeTempDir('erase-rows-');
  db = new DatabaseSync(join(home, 'x.sqlite'));
  db.exec(
    'PRAGMA journal_mode=WAL; CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL) STRICT',
  );
  db.prepare('INSERT INTO notes VALUES (1, ?), (2, ?)').run(SECRET, 'kept');
});
afterEach(() => db.close());

it('overwrites deleted rows in the file and in the write-ahead file', () => {
  expect(stored()).toBe(true);
  eraseRows(db, () => db.exec('DELETE FROM notes WHERE id=1'));
  expect(stored()).toBe(false);
  expect(db.prepare('SELECT text FROM notes').all()).toHaveLength(1);
});

it('clears what an earlier edit left behind only with the rebuild', () => {
  db.exec(
    "PRAGMA wal_checkpoint(TRUNCATE); UPDATE notes SET text='x' WHERE id=1",
  );
  eraseRows(db, () => db.exec('DELETE FROM notes WHERE id=1'));
  expect(eraseLeftovers(db)).toBe(true);
  expect(stored()).toBe(false);
});

it('deletes nothing when the work inside fails, and leaves the setting as it was', () => {
  expect(() =>
    eraseRows(db, () => {
      db.exec('DELETE FROM notes');
      throw new Error('stopped');
    }),
  ).toThrow('stopped');
  expect(db.prepare('SELECT COUNT(*) n FROM notes').get()?.n).toBe(2);
  expect(db.prepare('PRAGMA secure_delete').get()?.secure_delete).toBe(0);
});

it('says so when somebody is still reading, and finishes later', () => {
  const reader = new DatabaseSync(join(home, 'x.sqlite'));
  reader.exec('BEGIN; SELECT * FROM notes');
  reader.prepare('SELECT * FROM notes').all();
  eraseRows(db, () => db.exec('DELETE FROM notes WHERE id=1'));
  expect(eraseLeftovers(db)).toBe(false);
  reader.exec('COMMIT');
  reader.close();
  expect(eraseLeftovers(db)).toBe(true);
  expect(stored()).toBe(false);
});
