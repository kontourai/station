import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../../__test-utils__/temp-dirs.js';
import { tracesInHome } from './traces-in-home.js';

const temp = trackTempDirs();
const WORD = 'qxzimtlaterne';

test('finds a word in a file, a name, a row, a search table and freed space', () => {
  const home = temp('traces-in-home-');
  mkdirSync(join(home, 'files', WORD), { recursive: true });
  writeFileSync(join(home, 'files', WORD, 'a.txt'), 'nothing');
  writeFileSync(join(home, 'files', 'b.txt'), `about the ${WORD}`);
  writeFileSync(join(home, 'files', 'c.txt'), 'nothing');

  const rows = new DatabaseSync(join(home, 'rows.sqlite'));
  rows.exec('CREATE TABLE notes (text TEXT); CREATE TABLE other (text TEXT)');
  rows.prepare('INSERT INTO notes VALUES (?)').run(WORD);
  rows.close();

  const freed = new DatabaseSync(join(home, 'freed.sqlite'));
  freed.exec('CREATE TABLE notes (text TEXT)');
  freed.prepare('INSERT INTO notes VALUES (?)').run(WORD);
  freed.exec('DELETE FROM notes');
  freed.close();

  // Overwritten and rebuilt, and still in the search table's own hidden one.
  const search = new DatabaseSync(join(home, 'search.sqlite'));
  search.exec('PRAGMA secure_delete = ON');
  search.exec('CREATE VIRTUAL TABLE found USING fts5(text)');
  // Shares its beginning, which the search table then stores only once.
  search.prepare('INSERT INTO found VALUES (?)').run('qxz other words');
  search.prepare('INSERT INTO found VALUES (?)').run(`${WORD} once`);
  search.exec("DELETE FROM found WHERE found MATCH 'once'");
  search.exec('VACUUM');
  search.close();

  expect(tracesInHome(home, [WORD])).toEqual([
    'files/b.txt',
    `files/${WORD}/a.txt`,
    'freed.sqlite#freed',
    'rows.sqlite#notes',
    'search.sqlite#found_data',
  ]);
});
