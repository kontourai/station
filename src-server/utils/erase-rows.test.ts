import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { trackTempDirs } from '../__test-utils__/temp-dirs.js';
import {
  emptyWriteAhead,
  eraseLeftovers,
  eraseRows,
  overwriteDeletedText,
} from './erase-rows.js';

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
  expect(eraseRows(db, () => db.exec('DELETE FROM notes WHERE id=1'))).toBe(
    true,
  );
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
  expect(eraseRows(db, () => db.exec('DELETE FROM notes WHERE id=1'))).toBe(
    false,
  );
  expect(eraseLeftovers(db)).toBe(false);
  reader.exec('COMMIT');
  reader.close();
  expect(eraseLeftovers(db)).toBe(true);
  expect(stored()).toBe(false);
});

it('overwrites for a whole connection, across transactions of its own', () => {
  expect(overwriteDeletedText(db)).toBe(true);
  db.exec('BEGIN; DELETE FROM notes WHERE id=1; COMMIT');
  db.prepare('INSERT INTO notes VALUES (3, ?)').run(SECRET);
  db.exec('BEGIN; DELETE FROM notes WHERE id=3; COMMIT');
  expect(emptyWriteAhead(db)).toBe(true);
  expect(stored()).toBe(false);
  expect(db.prepare('PRAGMA secure_delete').get()?.secure_delete).toBe(1);
  // One more delete of its own doesn't switch it off for the others.
  eraseRows(db, () => db.exec('DELETE FROM notes WHERE id=2'));
  expect(db.prepare('PRAGMA secure_delete').get()?.secure_delete).toBe(1);
});

it('empties what a process that stopped left in the write-ahead file', () => {
  const reader = new DatabaseSync(join(home, 'x.sqlite'));
  reader.prepare('SELECT * FROM notes').all();
  overwriteDeletedText(db);
  db.exec('DELETE FROM notes WHERE id=1');
  // The other connection keeps the file: the last one to close empties it.
  db.close();
  expect(stored()).toBe(true);
  db = new DatabaseSync(join(home, 'x.sqlite'));
  expect(emptyWriteAhead(db)).toBe(true);
  expect(stored()).toBe(false);
  reader.close();
});

it('never waits for another connection, and keeps the timeout of its own', () => {
  db.exec('PRAGMA busy_timeout = 5000');
  const writer = new DatabaseSync(join(home, 'x.sqlite'));
  writer.exec("BEGIN IMMEDIATE; INSERT INTO notes VALUES (9, 'open')");
  const started = Date.now();
  expect(emptyWriteAhead(db)).toBe(false);
  expect(eraseLeftovers(db)).toBe(false);
  expect(Date.now() - started).toBeLessThan(2500);
  expect(db.prepare('PRAGMA busy_timeout').get()?.timeout).toBe(5000);
  writer.exec('ROLLBACK');
  writer.close();
});

/** Without the letters it shares with the word stored before it. */
const inSearchTable = () =>
  db
    .prepare('SELECT block FROM "found text_data"')
    .all()
    .some(({ block }) =>
      Buffer.from(block as Uint8Array).includes('imtlaterne'),
    );
const withSearchTable = () => {
  db.exec('CREATE VIRTUAL TABLE "found text" USING fts5(text)');
  const add = db.prepare('INSERT INTO "found text" VALUES (?)');
  add.run('qxz other words');
  add.run('qxzimtlaterne once');
  expect(inSearchTable()).toBe(true);
};

it('takes the words out of a search table as well', () => {
  withSearchTable();
  eraseRows(db, () =>
    db.exec(`DELETE FROM "found text" WHERE "found text" MATCH 'once'`),
  );
  expect(inSearchTable()).toBe(false);
  expect(
    db
      .prepare(`SELECT COUNT(*) n FROM "found text" WHERE text MATCH 'other'`)
      .get()?.n,
  ).toBe(1);
});

it('clears what a search table kept of earlier deletions with the rebuild', () => {
  withSearchTable();
  db.exec(`DELETE FROM "found text" WHERE "found text" MATCH 'once'`);
  expect(inSearchTable()).toBe(true);
  expect(eraseLeftovers(db)).toBe(true);
  expect(inSearchTable()).toBe(false);
});
