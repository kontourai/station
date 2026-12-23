import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type KeptHomeDataRecord,
  keptHomeDataRoot,
  listKeptHomeData,
  removeKeptHomeData,
  writeKeptHomeDataRecord,
} from '@kontourai/station-shared/station-home-kept-data';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { scheduleKeptHomeDataCleanup } from '../kept-home-data-cleanup.js';

const makeTempDir = trackTempDirs();

function kept(home: string, id: string, record: Partial<KeptHomeDataRecord>) {
  const dir = join(keptHomeDataRoot(home), id);
  writeKeptHomeDataRecord(dir, {
    schemaVersion: 'station.kept-home-data/v1',
    phase: 'replaced',
    fingerprint: '',
    newerData: false,
    replaced: 'replaced-1',
    earlierDataFrom: '',
    startedAt: '2026-12-23T00:00:00.000Z',
    ...record,
  });
  for (const copy of ['earlier', 'replaced-1']) {
    mkdirSync(join(dir, copy));
    writeFileSync(join(dir, copy, 'x'), 'x');
  }
  return (copy: string) => existsSync(join(dir, copy, 'x'));
}

test('a server that ran well removes only what nobody can need any more', async () => {
  const home = join(makeTempDir('station-kept-cleanup-'), 'stable');
  const automatic = kept(home, 'a', {});
  const chosen = kept(home, 'b', { keepUntilRemoved: true });
  const usedSince = kept(home, 'c', { newerData: true });
  const unfinished = kept(home, 'd', { phase: 'copying' });
  const undecided = kept(home, 'e', { phase: 'attempted' });
  const current = kept(home, 'f', {
    phase: 'attempted',
    keepUntilRemoved: true,
  });
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f'])
    expect(() => removeKeptHomeData(home, id)).toThrow('nothing was removed');
  const logger = { info: vi.fn(), warn: vi.fn() };
  scheduleKeptHomeDataCleanup(home, logger, 0);
  await vi.waitFor(() => expect(logger.info).toHaveBeenCalledOnce());
  expect([automatic('earlier'), automatic('replaced-1')]).toEqual([
    false,
    false,
  ]);
  for (const holds of [chosen, usedSince])
    expect([holds('earlier'), holds('replaced-1')]).toEqual([false, true]);
  for (const holds of [unfinished, undecided, current])
    expect([holds('earlier'), holds('replaced-1')]).toEqual([true, true]);
  // Proven: what a person's choice left may now be deleted, and nothing else.
  for (const id of ['d', 'e'])
    expect(() => removeKeptHomeData(home, id)).toThrow('nothing was removed');
  for (const id of ['b', 'c', 'f']) removeKeptHomeData(home, id);
  expect(listKeptHomeData(home).map(({ id }) => id)).toEqual(['d', 'e']);
});

test('a server that shuts down first removes nothing', async () => {
  const home = join(makeTempDir('station-kept-cleanup-'), 'stable');
  const automatic = kept(home, 'a', {});
  const logger = { info: vi.fn(), warn: vi.fn() };
  scheduleKeptHomeDataCleanup(home, logger, 20)();
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(automatic('earlier')).toBe(true);
  expect(logger.info).not.toHaveBeenCalled();
});
