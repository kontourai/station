/** Which processes of a table are a command's: the rule that decides a kill. */
import { describe, expect, test } from 'vitest';
import {
  followDescendants,
  type PosixProcess,
  parseLinuxStat,
  parsePsTable,
} from '../owned-descendants.js';

const at = (
  pid: number,
  ppid: number,
  pgid: number,
  start: number,
): PosixProcess => ({ pid, ppid, pgid, start, zombie: false });

describe('followDescendants', () => {
  test('follows children, and everyone in a group one of them is in', () => {
    const owned = new Map([[10, 5]]);
    followDescendants(owned, [
      at(1, 0, 1, 0),
      at(13, 1, 12, 7), // Its parent ended; its group is owned.
      at(12, 11, 12, 6), // A session of its own.
      at(11, 10, 10, 5),
      at(10, 9, 10, 5),
      at(20, 1, 20, 6), // Unrelated, started meanwhile.
    ]);
    expect([...owned.keys()].sort()).toEqual([10, 11, 12, 13]);
  });

  test('a reused pid is dropped, and its children are not followed', () => {
    const owned = new Map([[10, 5]]);
    followDescendants(owned, [at(10, 1, 10, 9), at(11, 10, 10, 9)]);
    expect(owned.size).toBe(0);
  });

  test('a process older than its parent was handed over, and is left alone', () => {
    const owned = new Map([[10, 5]]);
    followDescendants(owned, [at(10, 9, 10, 5), at(4, 10, 4, 2)]);
    expect([...owned.keys()]).toEqual([10]);
  });

  test('never takes in this process', () => {
    const owned = new Map([[10, 5]]);
    followDescendants(owned, [
      at(10, 9, 10, 5),
      at(process.pid, 10, process.pid, 6),
    ]);
    expect([...owned.keys()]).toEqual([10]);
  });
});

test('a Linux stat line is read past a name with spaces and parentheses', () => {
  // Fields 3 to 6, 15 more, then field 22: the start time.
  const rest = `S 7 8 9 ${Array.from({ length: 15 }, () => 0).join(' ')} 4242 1 2`;
  expect(parseLinuxStat(`31 (a) b (c) ${rest}\n`)).toEqual({
    pid: 31,
    ppid: 7,
    pgid: 8,
    start: 4242,
    zombie: false,
  });
  expect(parseLinuxStat('31 no name')).toBeNull();
});

test('a macOS table is read whole or not at all', () => {
  const good = '   31     7     8 Ss   Mon Dec 21 21:42:01 2026    \n';
  expect(parsePsTable(good)).toEqual([
    {
      pid: 31,
      ppid: 7,
      pgid: 8,
      start: Date.parse('Mon Dec 21 21:42:01 2026'),
      zombie: false,
    },
  ]);
  expect(parsePsTable(`${good}garbled`)).toBeNull();
  expect(parsePsTable('')).toBeNull();
});
