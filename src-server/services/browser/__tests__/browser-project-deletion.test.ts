import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { LocalTargetStore } from '../browser-local-targets.js';
import {
  deleteBrowserProject,
  hasBrowserData,
} from '../browser-project-deletion.js';
import { BrowserProjectSettingsStore } from '../browser-project-settings.js';
import {
  type BrowserSessionActor,
  browserProfileDir,
  browserProfileFor,
} from '../browser-session-registry.js';

const temp = trackTempDirs();
const OPERATOR: BrowserSessionActor = { kind: 'operator' };

/** What an earlier run of Station left, with its Browser switched off now. */
function setup(...projects: string[]) {
  const home = temp('browser-project-deletion-');
  const profile = (projectId: string) =>
    browserProfileDir(home, browserProfileFor(projectId, OPERATOR)!.profileRef);
  for (const projectId of projects) {
    mkdirSync(profile(projectId), { recursive: true });
    writeFileSync(join(profile(projectId), 'Cookies'), 'logged in');
    new BrowserProjectSettingsStore(home).setBrowserEvaluate(
      projectId,
      true,
      'operator',
    );
    new LocalTargetStore(home).add(
      projectId,
      { host: '127.0.0.1', port: 8080, label: 'Preview' },
      'operator',
      { ports: [] } as never,
    );
  }
  writeFileSync(
    join(home, 'browser', 'sessions.json'),
    JSON.stringify({
      version: 2,
      generations: Object.fromEntries(
        projects.map((id) => [`${id}\u001foperator`, 1]),
      ),
      sessions: projects.map((projectId) => ({
        browserSessionId: `session-${projectId}`,
        projectId,
        projectSlug: projectId,
        principalKey: 'operator',
        reach: 'operator',
        profileRef: browserProfileFor(projectId, OPERATOR)!.profileRef,
        url: `https://${projectId}.example/account`,
        state: 'closed',
        updatedAt: new Date().toISOString(),
      })),
    }),
  );
  return { home, profile };
}

test('removes what an earlier run left when this Station runs no Browser', async () => {
  const f = setup('pier', 'birch');
  await deleteBrowserProject(f.home, 'pier');
  expect(hasBrowserData(f.home, 'pier')).toBe(false);
  expect(hasBrowserData(f.home, 'birch')).toBe(true);
  for (const file of [
    'sessions.json',
    'project-settings.json',
    'local-targets.json',
  ]) {
    const stored = readFileSync(join(f.home, 'browser', file), 'utf8');
    expect(stored, file).not.toContain('pier');
    expect(stored, file).toContain('birch');
  }
});

test('makes nothing where there was no Browser', async () => {
  const home = temp('browser-project-deletion-');
  await deleteBrowserProject(home, 'pier');
  expect(existsSync(join(home, 'browser'))).toBe(false);
});

test.skipIf(process.platform === 'win32')(
  'leaves a profile that another process has open, and removes it later',
  async () => {
    const f = setup('pier');
    const lock = join(f.profile('pier'), 'SingletonLock');
    symlinkSync(`this-computer-${process.pid}`, lock);
    await expect(deleteBrowserProject(f.home, 'pier')).rejects.toThrow(
      'Another process',
    );
    expect(hasBrowserData(f.home, 'pier')).toBe(true);
    // The process ended, and left its lock behind.
    rmSync(lock);
    symlinkSync(`this-computer-${2 ** 22 + 1}`, lock);
    await deleteBrowserProject(f.home, 'pier');
    expect(hasBrowserData(f.home, 'pier')).toBe(false);
  },
);
