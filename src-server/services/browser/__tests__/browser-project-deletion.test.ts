import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { LocalTargetStore } from '../browser-local-targets.js';
import {
  deleteBrowserProject,
  hasBrowserData,
} from '../browser-project-deletion.js';
import { BrowserProjectSettingsStore } from '../browser-project-settings.js';
import {
  type BrowserSessionActor,
  BrowserSessionRegistry,
  browserProfileDir,
  browserProfileFor,
} from '../browser-session-registry.js';

const temp = trackTempDirs();
const OPERATOR: BrowserSessionActor = { kind: 'operator' };
const ADMIN: BrowserSessionActor = {
  kind: 'project-admin',
  principalId: 'human:deployment:admin',
};

function setup(options: { shutdown?: () => Promise<void> } = {}) {
  const home = temp('browser-project-deletion-');
  const shutdown = vi.fn(options.shutdown ?? (async () => {}));
  const profile = (projectId: string, actor = OPERATOR) =>
    browserProfileDir(home, browserProfileFor(projectId, actor)!.profileRef);
  const registry = new BrowserSessionRegistry({
    stationHome: home,
    idleShutdownMs: 1,
    hostResolver: {
      resolve: async () =>
        ({
          kind: 'server-chromium',
          shutdown,
          // A browser makes its profile when it opens a page.
          openTarget: async ({ profileDir }: { profileDir: string }) => {
            mkdirSync(profileDir, { recursive: true });
            writeFileSync(join(profileDir, 'Cookies'), 'logged in');
            return { targetId: 'page', cdpSessionId: 'page' };
          },
          closeTarget: async () => {},
          cdp: () => ({ send: async () => ({}), on: () => () => {} }),
          onExit: () => () => {},
        }) as never,
    },
  });
  const service = {
    registry,
    projectSettings: new BrowserProjectSettingsStore(home),
    localTargets: new LocalTargetStore(home),
  };
  const open = (projectId: string, actor = OPERATOR) =>
    registry.createSession({
      projectId,
      projectSlug: projectId,
      url: `https://${projectId}.example/account`,
      actor,
    });
  const stored = (file: string) =>
    existsSync(join(home, 'browser', file))
      ? readFileSync(join(home, 'browser', file), 'utf8')
      : '';
  return { home, registry, service, shutdown, profile, open, stored };
}

test("ends every person's browser and removes logins, pages and permissions of this Project only", async () => {
  const f = setup();
  await f.open('pier');
  await f.open('pier', ADMIN);
  const other = await f.open('birch');
  f.service.projectSettings.setBrowserEvaluate('pier', true, 'operator');
  f.service.localTargets.add(
    'pier',
    { host: '127.0.0.1', port: 8080, label: 'Preview' },
    'operator',
    { ports: [] } as never,
  );
  expect(hasBrowserData(f.home, 'pier')).toBe(true);

  expect(await deleteBrowserProject(f.home, 'pier', f.service)).toBe(true);

  expect(f.shutdown).toHaveBeenCalledTimes(2);
  expect(hasBrowserData(f.home, 'pier')).toBe(false);
  for (const file of [
    'sessions.json',
    'project-settings.json',
    'local-targets.json',
  ])
    expect(f.stored(file), file).not.toContain('pier');
  expect(f.registry.getSession(other.browserSessionId)?.state).toBe('live');
  expect(existsSync(join(f.profile('birch'), 'Cookies'))).toBe(true);
  // Nothing opens it again.
  await expect(f.open('pier')).rejects.toMatchObject({
    code: 'invalid-project',
  });
  expect(hasBrowserData(f.home, 'pier')).toBe(false);
});

test('waits for a browser that is ending by itself', async () => {
  let ended = () => {};
  const f = setup({
    shutdown: () =>
      new Promise((resolve) => {
        ended = resolve;
      }),
  });
  const session = await f.open('pier');
  await f.registry.closeSession(session.browserSessionId, OPERATOR);
  await vi.waitFor(() => expect(f.shutdown).toHaveBeenCalledOnce());
  const deletion = deleteBrowserProject(f.home, 'pier', f.service);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(hasBrowserData(f.home, 'pier')).toBe(true);
  ended();
  expect(await deletion).toBe(true);
  expect(hasBrowserData(f.home, 'pier')).toBe(false);
});

test.skipIf(process.platform === 'win32')(
  'leaves a profile another process has open, and removes it later',
  async () => {
    const f = setup();
    const profile = f.profile('pier');
    mkdirSync(profile, { recursive: true });
    const lock = (pid: number) =>
      symlinkSync(`this-computer-${pid}`, join(profile, 'SingletonLock'));
    lock(process.pid);
    expect(await deleteBrowserProject(f.home, 'pier', f.service)).toBe(false);
    expect(hasBrowserData(f.home, 'pier')).toBe(true);
    // The process is gone, and its lock was left behind.
    rmSync(join(profile, 'SingletonLock'));
    lock(2 ** 22 + 1);
    expect(await deleteBrowserProject(f.home, 'pier', f.service)).toBe(true);
    expect(hasBrowserData(f.home, 'pier')).toBe(false);
  },
);

test('removes what an earlier run left when this Station runs no Browser', async () => {
  const f = setup();
  await f.open('pier');
  await f.open('birch');
  await f.registry.shutdown();
  expect(await deleteBrowserProject(f.home, 'pier')).toBe(true);
  expect(hasBrowserData(f.home, 'pier')).toBe(false);
  expect(f.stored('sessions.json')).not.toContain('pier');
  expect(f.stored('sessions.json')).toContain('birch');
  // And makes nothing where there was nothing.
  const empty = temp('browser-project-deletion-');
  expect(await deleteBrowserProject(empty, 'pier')).toBe(true);
  expect(existsSync(join(empty, 'browser'))).toBe(false);
});
