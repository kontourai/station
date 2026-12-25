/**
 * An outside edit must survive Station's save even when nothing about the
 * file but its bytes changed: same size, same inode and, on a fast machine,
 * the same clock tick. File times are frozen here, so no case waits for a
 * clock or passes by luck.
 */
import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  SetupImportReceiptStore,
  SetupImportStoreChangedError,
} from '../../services/setup/setup-import-receipt-store.js';
import {
  AgentRegistryConflictError,
  loadOrCreateAgentRegistry,
  saveNativeEngineConnection,
  updateAgentRegistry,
} from '../agent-registry.js';
import { ConfigLoader } from '../config-loader.js';
import { loadAppConfigFile } from '../config-loader-app.js';

const hooks = vi.hoisted(() => ({
  afterLock: undefined as ((path: string) => void) | undefined,
  freeze<T>(stats: T): T {
    const times = stats as { mtimeMs?: unknown; mtimeNs?: unknown };
    if (times?.mtimeMs === undefined) return stats;
    const big = typeof times.mtimeMs === 'bigint';
    const at = { value: big ? 1n : 1 };
    return Object.defineProperties(stats, {
      mtimeMs: at,
      ctimeMs: at,
      ...(big ? { mtimeNs: at, ctimeNs: at } : {}),
    });
  },
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const frozen =
    (stat: (...args: never[]) => unknown) =>
    (...args: never[]) =>
      hooks.freeze(stat(...args));
  return {
    ...actual,
    fstatSync: frozen(actual.fstatSync),
    lstatSync: frozen(actual.lstatSync),
    statSync: frozen(actual.statSync),
  };
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    stat: async (...args: Parameters<typeof actual.stat>) =>
      hooks.freeze(await actual.stat(...args)),
    lstat: async (...args: Parameters<typeof actual.lstat>) =>
      hooks.freeze(await actual.lstat(...args)),
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const stat = handle.stat.bind(handle);
      handle.stat = (async (...options: Parameters<typeof stat>) =>
        hooks.freeze(await stat(...options))) as typeof handle.stat;
      return handle;
    },
  };
});
vi.mock(
  '@kontourai/station-shared/lifecycle-events',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@kontourai/station-shared/lifecycle-events')
      >();
    return {
      ...actual,
      acquireFileMutationLockAsync: async (
        ...args: Parameters<typeof actual.acquireFileMutationLockAsync>
      ) => {
        const release = await actual.acquireFileMutationLockAsync(...args);
        hooks.afterLock?.(String(args[0]));
        return release;
      },
    };
  },
);

const makeTempDir = trackTempDirs();
let home: string;
let loader: ConfigLoader;
let registry: string;
let settings: string;

beforeEach(async () => {
  // Without links, as on a Mac where the temp folder is behind one.
  home = realpathSync(makeTempDir('unseen-config-edit-'));
  loader = new ConfigLoader({ projectHomeDir: home });
  await loadOrCreateAgentRegistry(loader);
  await loadAppConfigFile(home);
  registry = join(home, 'config', 'agent-registry.json');
  settings = join(home, 'config', 'app.json');
});
afterEach(() => {
  hooks.afterLock = undefined;
});

/** Replaces text in place, and proves only the bytes changed. */
function editOutside(path: string, from: string, to: string): string {
  const signature = () => {
    const { dev, ino, size, mtimeNs, ctimeNs } = statSync(path, {
      bigint: true,
    });
    return [dev, ino, size, mtimeNs, ctimeNs].join(':');
  };
  const before = signature();
  const source = readFileSync(path, 'utf8');
  const edited = source.replace(from, to);
  expect(edited).not.toBe(source);
  writeFileSync(path, edited);
  expect(signature()).toBe(before);
  return edited;
}
const editRegistry = () =>
  editOutside(registry, '"revision": 0', '"revision": 7');

/** Edits once, when Station has taken `path`'s lock to save it. */
function editAtSave(path: string, edit: () => string): () => string {
  let edited = '';
  hooks.afterLock = (lock) => {
    if (lock !== `${path}.mutation`) return;
    hooks.afterLock = undefined;
    edited = edit();
  };
  return () => {
    expect(edited).not.toBe('');
    return edited;
  };
}

test('a registry update keeps an edit made while it was being prepared', async () => {
  let edited = '';
  await expect(
    updateAgentRegistry(loader, 0, (current) => {
      edited = editRegistry();
      return current;
    }),
  ).rejects.toBeInstanceOf(AgentRegistryConflictError);
  expect(readFileSync(registry, 'utf8')).toBe(edited);
});

test('a registry update keeps an edit made just before it is saved', async () => {
  const edited = editAtSave(registry, editRegistry);
  await expect(
    updateAgentRegistry(loader, 0, (current) => current),
  ).rejects.toBeInstanceOf(AgentRegistryConflictError);
  expect(readFileSync(registry, 'utf8')).toBe(edited());
});

test('adding an engine registers it on top of a registry edit made while its settings are saved', async () => {
  const saveSettings = vi.fn(async () => {
    editRegistry();
  });
  await expect(
    saveNativeEngineConnection(
      loader,
      engineConnectionId('codex'),
      saveSettings,
    ),
  ).resolves.toEqual({ registered: true });
  expect(saveSettings).toHaveBeenCalledOnce();
  const saved = JSON.parse(readFileSync(registry, 'utf8'));
  // One past the edited revision, so the edit was the starting point.
  expect(saved.revision).toBe(8);
  expect(saved.engineConnections).toMatchObject([{ id: 'codex' }]);
});

test('a settings change keeps an edit made while it was being prepared', async () => {
  await loader.mutateAppConfig(() => ({ defaultModel: 'model-a' }));
  let edited = '';
  await expect(
    loader.mutateAppConfig(() => {
      edited = editOutside(settings, 'model-a', 'model-b');
      return { defaultModel: 'model-c' };
    }),
  ).rejects.toMatchObject({ name: 'AppConfigConflictError' });
  expect(readFileSync(settings, 'utf8')).toBe(edited);
});

test('replacing the settings file keeps an edit made just before it is saved', async () => {
  await loader.mutateAppConfig(() => ({ defaultModel: 'model-a' }));
  const next = { ...JSON.parse(readFileSync(settings, 'utf8')) };
  const edited = editAtSave(settings, () =>
    editOutside(settings, 'model-a', 'model-b'),
  );
  await expect(
    loader.saveAppConfig({ ...next, defaultModel: 'model-c' }),
  ).rejects.toMatchObject({ name: 'AppConfigConflictError' });
  expect(readFileSync(settings, 'utf8')).toBe(edited());
});

test('updating an old settings file starts again from an edit made meanwhile', async () => {
  const old = JSON.parse(readFileSync(settings, 'utf8'));
  writeFileSync(
    settings,
    JSON.stringify({
      ...old,
      defaultModel: 'model-a',
      telemetryEnabled: false,
    }),
  );
  const edited = editAtSave(settings, () =>
    editOutside(settings, 'model-a', 'model-b'),
  );
  expect((await loadAppConfigFile(home)).defaultModel).toBe('model-b');
  edited();
  const saved = JSON.parse(readFileSync(settings, 'utf8'));
  expect(saved.defaultModel).toBe('model-b');
  expect(saved).not.toHaveProperty('telemetryEnabled');
});

test('a setup import record keeps an edit made while it was being prepared', async () => {
  const path = join(home, 'setup-imports.json');
  writeFileSync(path, JSON.stringify({ value: 'model-a' }));
  const store = new SetupImportReceiptStore(path, () => ({ value: 'empty' }));
  let edited = '';
  await expect(
    store.mutate<{ value: string }>((current) => {
      edited = editOutside(path, 'model-a', 'model-b');
      return { value: `${current.value}-next` };
    }),
  ).rejects.toBeInstanceOf(SetupImportStoreChangedError);
  expect(readFileSync(path, 'utf8')).toBe(edited);
});
