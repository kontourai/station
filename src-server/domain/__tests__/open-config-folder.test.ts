import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { createProviderRoutes } from '../../routes/connections/providers.js';
import { ProviderService } from '../../services/connections/provider-service.js';
import { FileStorageAdapter } from '../file-storage-adapter.js';
import { runStartupMigrations } from '../migration.js';

/** The folder with the keys belongs to somebody else, or can't be closed. */
const { open } = vi.hoisted(() => ({ open: { value: true } }));
vi.mock('@kontourai/station-shared/station-home-folder', async (original) => {
  const real =
    await original<
      typeof import('@kontourai/station-shared/station-home-folder')
    >();
  return {
    ...real,
    requireClosedToOthers: (path: string) => {
      if (open.value) throw new real.OpenToOthersError(path);
    },
  };
});

const makeTempDir = trackTempDirs();
beforeEach(() => {
  open.value = true;
});

test('a start leaves its own entry out, does the rest, and adds it later', async () => {
  const home = makeTempDir('open-config-');
  // From before Projects: the migration behind the two saves.
  mkdirSync(join(home, 'layouts', 'mine'), { recursive: true });
  writeFileSync(
    join(home, 'layouts', 'mine', 'layout.json'),
    JSON.stringify({ slug: 'mine', name: 'Mine', tabs: [] }),
  );
  await runStartupMigrations(home);
  const storage = new FileStorageAdapter(home);
  expect(storage.listProviderConnections()).toEqual([]);
  expect(existsSync(join(home, 'config', 'providers.json'))).toBe(false);
  expect(readdirSync(join(home, 'projects'))).not.toEqual([]);

  open.value = false;
  await runStartupMigrations(home);
  expect(storage.listProviderConnections()).toMatchObject([
    { id: 'lancedb-builtin' },
  ]);
});

test('a start still stops at any other failed save', async () => {
  const home = makeTempDir('open-config-');
  open.value = false;
  vi.spyOn(
    FileStorageAdapter.prototype,
    'saveProviderConnection',
  ).mockRejectedValueOnce(new Error('disk full'));
  await expect(runStartupMigrations(home)).rejects.toThrow('disk full');
});

test('a person who saves a key is told that nothing was saved, and why', async () => {
  const home = makeTempDir('open-config-');
  const app = createProviderRoutes(
    new ProviderService(new FileStorageAdapter(home), async () => ({
      defaultModel: 'made-up',
      invokeModel: 'made-up',
      structureModel: 'made-up',
    })),
  );
  const answer = await app.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'bedrock', name: 'Test', config: {} }),
  });
  const said = (await answer.json()) as { error: string };
  expect(said.error).toBe(
    "Nothing was saved. Other accounts on this computer can open the folder with your keys, and Station couldn't close it. See the notice about the data folder.",
  );
  expect(said).toMatchObject({ success: false, persisted: false });
  expect(answer.status).toBe(400);
  expect(existsSync(join(home, 'config', 'providers.json'))).toBe(false);
});
