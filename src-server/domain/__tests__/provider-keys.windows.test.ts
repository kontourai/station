import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, toNamespacedPath } from 'node:path';
import {
  closeStationHomeSync,
  createLockedFoldersSync,
  providerKeysPath,
} from '@kontourai/station-shared/station-home-folder';
import {
  windowsAccountNumber,
  windowsPathAccess,
} from '@kontourai/station-shared/windows-file-security';
import { afterEach, expect, test } from 'vitest';
import { standBetweenWindows } from '../../../packages/shared/src/__tests__/fixtures/windows-functions.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { DataFolderAccess } from '../../services/infra/data-folder-access.js';
import { FileStorageAdapter } from '../file-storage-adapter.js';

const makeTempDir = trackTempDirs();
/** For this one path Windows refuses to write back a list. */
let refusedFor: string | undefined;
if (process.platform === 'win32')
  standBetweenWindows({
    SetFileSecurityW:
      (real) =>
      (...args) =>
        args[0] === (refusedFor && toNamespacedPath(refusedFor))
          ? 0
          : real(...args),
  });
afterEach(() => {
  refusedFor = undefined;
});
const icacls = (...args: string[]) =>
  execFileSync(
    join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe'),
    args,
    { windowsHide: true },
  );
const connection = {
  id: 'made-up',
  name: 'Made up',
  type: 'openai-compat',
  config: { apiKey: 'a key of its own' },
  enabled: true,
  capabilities: ['llm'],
} as Parameters<FileStorageAdapter['saveProviderConnection']>[0];

test.runIf(process.platform === 'win32')(
  'provider keys are closed to others when they are read and when they are written',
  async () => {
    const home = makeTempDir('provider-keys-');
    createLockedFoldersSync(home);
    const storage = new FileStorageAdapter(home);
    await storage.saveProviderConnection(connection);
    const keys = providerKeysPath(home);
    expect(windowsPathAccess(keys).others).toBe(false);

    const open = (path: string, rights: string) =>
      icacls(path, '/grant', `*S-1-5-32-545:${rights}`);
    open(keys, 'R');
    expect(windowsPathAccess(keys).others).toBe(true);
    expect(storage.listProviderConnections()).toHaveLength(1);
    expect(windowsPathAccess(keys).others).toBe(false);

    open(join(home, 'config'), '(OI)(CI)RX');
    await storage.saveProviderConnection({ ...connection, name: 'Again' });
    expect(windowsPathAccess(keys).others).toBe(false);
  },
);

test.runIf(process.platform === 'win32')(
  "a running Station tells it at once when saving a key changed another's file",
  async () => {
    const home = makeTempDir('provider-keys-others-');
    writeFileSync(join(home, '.station-home-schema.json'), '{"version":1}');
    createLockedFoldersSync(home);
    expect(closeStationHomeSync(home)).toEqual({ state: 'private' });
    const config = join(home, 'config');
    const theirs = join(config, 'deep', 'theirs.txt');
    mkdirSync(join(config, 'deep'));
    icacls(config, '/grant', '*S-1-5-32-546:(OI)(CI)(RX)');
    writeFileSync(theirs, 'theirs');
    // Windows' own guest account: real on every computer. Only as an owner.
    const guest = windowsAccountNumber().replace(/-\d+$/, '-501');
    icacls(theirs, '/setowner', `*${guest}`);
    icacls(config, '/remove', '*S-1-5-32-546');
    // Nothing to tell at the start; then another program opens the folder.
    const access = new DataFolderAccess(home);
    expect(access.disclosure()).toBeUndefined();
    icacls(config, '/grant', '*S-1-5-32-546:(OI)(CI)(RX)');
    expect(access.disclosure()).toBeUndefined();

    refusedFor = theirs;
    await new FileStorageAdapter(home).saveProviderConnection(connection);
    expect(JSON.parse(readFileSync(providerKeysPath(home), 'utf8'))).toEqual([
      expect.objectContaining({ config: connection.config }),
    ]);
    expect(windowsPathAccess(config).others).toBe(false);
    expect(access.disclosure()).toMatchObject({ others: { changed: theirs } });
  },
);
