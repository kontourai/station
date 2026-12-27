import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { closeSharedAttachedPathProbe } from '../../orchestration/attached-session-path-probe.js';
import {
  ProjectBindingsStore,
  projectBindingStorePath,
} from '../project-binding-store.js';
import {
  type FolderReader,
  projectCheckout,
} from '../project-folder-guests.js';

const tempDir = trackTempDirs();
let home: string;
let folder: string;
const project = () => ({ id: 'id-atlas', workingDirectory: folder });
const folders = (repository: FolderReader['repository']): FolderReader => ({
  realPath: async (path) => path,
  repository,
});
const never = folders(() => new Promise<undefined>(() => {}));

beforeEach(() => {
  home = tempDir('station-project-checkout-');
  folder = join(home, 'notes');
  mkdirSync(folder);
});

afterEach(() => {
  vi.useRealTimers();
  closeSharedAttachedPathProbe();
});

async function bind(kind: 'git-checkout' | 'local-directory') {
  await new ProjectBindingsStore(home).upsertProjectBinding({
    projectId: 'id-atlas',
    resourceId: 'docs',
    kind,
    path: folder,
    remotes: [],
    verifiedAt: 1,
    state: 'bound',
  });
}

test('tells a repository from a folder, as the helper process reads them', async () => {
  const read = () => projectCheckout(home, project(), undefined, 30_000);
  expect(await read()).toBe('folder');
  mkdirSync(join(folder, '.git'));
  expect(await read()).toBe('repository');
}, 40_000);

test('a drive that never answers holds the question for two seconds', async () => {
  vi.useFakeTimers();
  const settled = vi.fn();
  void projectCheckout(home, project(), never).then(settled);
  await vi.advanceTimersByTimeAsync(1_900);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(settled).toHaveBeenCalledWith('folder');
});

test('a folder saved with ~ is looked for in the home folder', async () => {
  const repository = vi.fn<FolderReader['repository']>(async () => undefined);
  await projectCheckout(
    home,
    { id: 'id-atlas', workingDirectory: '~/atlas' },
    folders(repository),
  );
  expect(repository).toHaveBeenCalledWith(join(homedir(), 'atlas'));
});

test('a folder that cannot be read is still a folder', async () => {
  const failing = folders(() => Promise.reject(new Error('EIO')));
  expect(await projectCheckout(home, project(), failing)).toBe('folder');
});

test('an attached repository counts without reading its folder', async () => {
  await bind('git-checkout');
  const bare = { id: 'id-atlas', workingDirectory: undefined };
  expect(await projectCheckout(home, bare, never)).toBe('repository');
});

test('an attached folder is a folder, and nothing at all is nothing', async () => {
  const bare = { id: 'id-atlas', workingDirectory: undefined };
  expect(await projectCheckout(home, bare, never)).toBe(false);
  await bind('local-directory');
  expect(await projectCheckout(home, bare, never)).toBe('folder');
});

test('unreadable bindings leave it open only when there is no folder', async () => {
  const path = projectBindingStorePath(home);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, '{');
  const none = folders(async () => undefined);
  expect(await projectCheckout(home, project(), none)).toBe('folder');
  await expect(
    projectCheckout(home, { id: 'id-atlas', workingDirectory: undefined }),
  ).rejects.toThrow();
});
