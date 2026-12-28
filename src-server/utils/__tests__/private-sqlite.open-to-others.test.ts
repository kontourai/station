import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { openPrivateSqlite } from '../private-sqlite.js';

const { closed, warn } = vi.hoisted(() => ({
  closed: { value: true },
  warn: vi.fn(),
}));
vi.mock('../logger.js', async (original) => ({
  ...(await original<typeof import('../logger.js')>()),
  createLogger: () => ({ info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn }),
}));
vi.mock('@kontourai/station-shared/station-home-folder', async (original) => ({
  ...(await original<
    typeof import('@kontourai/station-shared/station-home-folder')
  >()),
  closeToOthers: () => closed.value,
}));

const makeTempDir = trackTempDirs();

test('a database that cannot be closed to others opens, and the log names it', () => {
  const folder = join(makeTempDir('private-sqlite-'), 'authentication');
  const path = join(folder, 'sessions.sqlite');
  openPrivateSqlite(path, 'Test').close();
  expect(warn).not.toHaveBeenCalled();
  closed.value = false;
  const database = openPrivateSqlite(path, 'Test');
  try {
    database.exec('CREATE TABLE made_up (key TEXT)');
  } finally {
    database.close();
  }
  expect(warn.mock.calls.map(([, { path: named }]) => named)).toEqual([
    folder,
    path,
  ]);
  expect(warn.mock.calls[0][0]).toContain("Station couldn't close it");
});
