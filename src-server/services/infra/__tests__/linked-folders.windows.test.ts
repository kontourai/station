import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { windowsPathAccess } from '@kontourai/station-shared/windows-file-security';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { windowsLogFiles } from '../windows-server-log-file.js';

const makeTempDir = trackTempDirs();

/** A home in which `name` leads to a folder somewhere else. */
function linked(name: string) {
  const root = makeTempDir('station-linked-');
  const home = join(root, 'home');
  const elsewhere = join(root, 'elsewhere');
  mkdirSync(home);
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, join(home, name), 'junction');
  return { home, elsewhere };
}

test.runIf(process.platform === 'win32')(
  'behind linked logs nothing is made, and nothing is written',
  () => {
    const { home, elsewhere } = linked('logs');
    // Not found (2): it made nothing, so there is nothing to open.
    expect(() => windowsLogFiles.prepare(join(home, 'logs', 'server'))).toThrow(
      'Windows path open failed: 2',
    );
    expect(readdirSync(elsewhere)).toEqual([]);
  },
);

test.runIf(process.platform === 'win32')(
  'listing providers behind a linked config changes no rights there',
  () => {
    const { home, elsewhere } = linked('config');
    const file = join(elsewhere, 'providers.json');
    writeFileSync(file, '[]');
    const before = windowsPathAccess(file);
    expect(before.ownList).toBe(false);
    expect(new FileStorageAdapter(home).listProviderConnections()).toEqual([]);
    expect(windowsPathAccess(file)).toEqual(before);
  },
);
