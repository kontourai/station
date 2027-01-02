import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import {
  createStationHomeBackup,
  restoreStationHomeBackup,
} from '../station-home-archive.js';
import { StationDriveNotPrivateError } from '../station-home-folder.js';
import { ensureStationHomeSchemaSync } from '../station-home-schema.js';

const drive = vi.hoisted(() => ({ refused: '' }));
vi.mock('../station-home-folder.js', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('../station-home-folder.js')>();
  return {
    ...real,
    refuseDriveWithoutRights: (path: string) => {
      if (drive.refused && path.startsWith(drive.refused))
        throw new real.StationDriveNotPrivateError();
    },
  };
});
afterEach(() => {
  drive.refused = '';
});
const makeTempDir = trackTempDirs();

it('puts nothing back onto a drive that keeps no rights', () => {
  const home = join(makeTempDir('station-restore-drive-'), 'home');
  ensureStationHomeSchemaSync(home);
  const { backupDir } = createStationHomeBackup({
    homeDir: home,
    outputDir: join(makeTempDir('station-restore-drive-'), 'backup'),
  });
  const target = join(
    realpathSync(makeTempDir('station-restore-drive-')),
    'home',
  );
  drive.refused = dirname(target);
  const restore = () =>
    restoreStationHomeBackup({ homeDir: target, backupDir, confirm: true });
  expect(restore).toThrow(StationDriveNotPrivateError);
  expect(readdirSync(dirname(target))).toEqual([]);
  drive.refused = '';
  restore();
  expect(existsSync(target)).toBe(true);
});
