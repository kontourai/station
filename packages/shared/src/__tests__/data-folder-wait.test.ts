import type * as fs from 'node:fs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  dataFolderEntrySeen,
  onDataFolderWait,
  reportDataFolderWaitOnStderr,
  whileClosingDataFolder,
  windowsGoesThroughDataFolder,
} from '../data-folder-wait.js';

const { writeSync } = vi.hoisted(() => ({ writeSync: vi.fn() }));
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof fs>()),
  writeSync,
}));

const said: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  said.length = 0;
  onDataFolderWait((state) => said.push(state));
});
afterEach(() => {
  onDataFolderWait(undefined);
  vi.useRealTimers();
});

const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);

test('says nothing about a folder that is closed quickly', () => {
  whileClosingDataFolder(() => {
    for (let at = 0; at < 1_000; at += 1) dataFolderEntrySeen();
    pass(2_900);
    dataFolderEntrySeen();
    windowsGoesThroughDataFolder();
  });
  expect(said).toEqual([]);
});

test('says once that it takes long, and when it is over', () => {
  const answer = whileClosingDataFolder(() => {
    dataFolderEntrySeen();
    pass(3_000);
    dataFolderEntrySeen();
    expect(said).toEqual(['long']);
    pass(9_000);
    dataFolderEntrySeen();
    windowsGoesThroughDataFolder();
    return 'closed';
  });
  expect(answer).toBe('closed');
  expect(said).toEqual(['long', 'over']);
});

test('says it before the step that reports nothing, when there is much inside', () => {
  whileClosingDataFolder(() => {
    for (let at = 0; at < 50_000; at += 1) dataFolderEntrySeen();
    expect(said).toEqual([]);
    windowsGoesThroughDataFolder();
    expect(said).toEqual(['long']);
  });
});

test('is over as well when closing failed, and starts anew with the next', () => {
  expect(() =>
    whileClosingDataFolder(() => {
      pass(3_000);
      dataFolderEntrySeen();
      throw new Error('refused');
    }),
  ).toThrow('refused');
  expect(said).toEqual(['long', 'over']);
  whileClosingDataFolder(dataFolderEntrySeen);
  // A Station that runs looks at single files, outside of any closing.
  dataFolderEntrySeen();
  expect(said).toHaveLength(2);
});

test('closes all the same when nobody can be told', () => {
  onDataFolderWait(() => {
    throw new Error('EPIPE');
  });
  expect(
    whileClosingDataFolder(() => {
      pass(3_000);
      dataFolderEntrySeen();
      return 'closed';
    }),
  ).toBe('closed');
});

test('writes two lines on stderr for the desktop app', () => {
  reportDataFolderWaitOnStderr();
  whileClosingDataFolder(() => {
    pass(3_000);
    dataFolderEntrySeen();
  });
  expect(writeSync.mock.calls).toEqual([
    [2, 'station-data-folder-wait\n'],
    [2, 'station-data-folder-wait-over\n'],
  ]);
});
