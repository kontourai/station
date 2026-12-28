import type * as fs from 'node:fs';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { createStationHomeUpdateBackup } from '../station-home-archive.js';
import { ensureStationHomeSchemaSync } from '../station-home-schema.js';
import { keepEarlierStationHomeData } from '../station-home-update-restore.js';

/** The backup lies on another disk, so it is copied and not moved. */
const { asked } = vi.hoisted(() => ({
  asked: { made: [] as string[], refuse: false },
}));
vi.mock('node:fs', async (original) => {
  const real = await original<typeof fs>();
  return {
    ...real,
    renameSync: (from: string, to: string) => {
      if (/update-backups[\\/]one$/.test(from))
        throw Object.assign(new Error('another disk'), { code: 'EXDEV' });
      real.renameSync(from, to);
    },
  };
});
vi.mock('../station-home-folder.js', async (original) => {
  const real = await original<typeof import('../station-home-folder.js')>();
  return {
    ...real,
    createPrivateDirectorySync: (
      path: string,
      options?: { forKeys?: boolean },
    ) => {
      if (options?.forKeys && path.includes('kept-data')) {
        // Nothing has been copied by then.
        expect(existsSync(path)).toBe(false);
        asked.made.push(path);
        if (asked.refuse) throw new Error('not private');
      }
      real.createPrivateDirectorySync(path, options);
    },
  };
});

const makeTempDir = trackTempDirs();
afterEach(() => {
  asked.made = [];
  asked.refuse = false;
});

function home() {
  const root = makeTempDir('station-kept-copy-');
  const homeDir = join(root, 'home');
  ensureStationHomeSchemaSync(homeDir);
  mkdirSync(join(homeDir, 'config'), { recursive: true });
  writeFileSync(join(homeDir, 'config', 'app.json'), '{"made":"up"}');
  const backupDir = join(root, 'runtime', 'update-backups', 'one');
  mkdirSync(join(backupDir, '..'), { recursive: true });
  createStationHomeUpdateBackup({ homeDir, backupDir });
  return { homeDir, backupDir };
}

test('the earlier data goes into a folder that was made private first', () => {
  const { homeDir, backupDir } = home();
  const kept = keepEarlierStationHomeData(homeDir, backupDir);
  expect(asked.made).toHaveLength(1);
  expect(readFileSync(join(kept, 'home', 'config', 'app.json'), 'utf8')).toBe(
    '{"made":"up"}',
  );
});

test('without such a folder nothing is copied, and the original stays', () => {
  const { homeDir, backupDir } = home();
  asked.refuse = true;
  expect(() => keepEarlierStationHomeData(homeDir, backupDir)).toThrow(
    'not private',
  );
  expect(existsSync(join(backupDir, 'home', 'config', 'app.json'))).toBe(true);
});
