import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { windowsPathAccess } from '@kontourai/station-shared/windows-file-security';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { openPrivateSqlite } from '../private-sqlite.js';

const makeTempDir = trackTempDirs();

test.runIf(process.platform === 'win32')(
  'a database is only opened in a folder that others are shut out of',
  () => {
    const folder = join(makeTempDir('private-sqlite-'), 'authentication');
    mkdirSync(folder);
    execFileSync(
      join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe'),
      [folder, '/grant', '*S-1-5-32-545:(OI)(CI)RX'],
      { windowsHide: true },
    );
    expect(windowsPathAccess(folder).others).toBe(true);
    const path = join(folder, 'sessions.sqlite');
    const database = openPrivateSqlite(path, 'Test');
    try {
      database.exec('CREATE TABLE made_up (key TEXT)');
      expect(windowsPathAccess(folder).others).toBe(false);
      expect(windowsPathAccess(path).others).toBe(false);
    } finally {
      database.close();
    }
    // As when somebody moved it here from a folder that was open.
    execFileSync(
      join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe'),
      [path, '/grant', '*S-1-5-32-545:R'],
      { windowsHide: true },
    );
    expect(windowsPathAccess(path).others).toBe(true);
    openPrivateSqlite(path, 'Test').close();
    expect(windowsPathAccess(path).others).toBe(false);
  },
);
