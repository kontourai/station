import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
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

test.each(['project-settings.json', 'local-targets.json'])(
  'what %s holds of other Projects stays, also what this version cannot use',
  async (file) => {
    const f = setup('pier', 'birch');
    const path = join(f.home, 'browser', file);
    const newer = { ...JSON.parse(readFileSync(path, 'utf8')), version: 2 };
    writeFileSync(path, JSON.stringify(newer));
    await deleteBrowserProject(f.home, 'pier');
    delete newer.projects.pier;
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(newer);
  },
);

test.each(['project-settings.json', 'local-targets.json'])(
  'is not complete while a damaged %s names the Project',
  async (file) => {
    const f = setup('pier');
    const path = join(f.home, 'browser', file);
    const damaged = readFileSync(path, 'utf8').slice(0, -8);
    writeFileSync(path, damaged);
    await expect(deleteBrowserProject(f.home, 'pier')).rejects.toThrow();
    expect(readFileSync(path, 'utf8')).toBe(damaged);
  },
);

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

describe.skipIf(process.platform === 'win32')('a lock on the profile', () => {
  const lockedBy = (pid: number) => {
    const f = setup('pier');
    symlinkSync(
      `this-computer-${pid}`,
      join(f.profile('pier'), 'SingletonLock'),
    );
    return f;
  };

  test('of a browser that has it open keeps the profile until it ends', async () => {
    const f = setup('pier');
    // Any program, started for this profile as Station starts Chromium.
    const browser = spawn(
      process.execPath,
      [
        '-e',
        'setInterval(() => {}, 1000)',
        '--',
        `--user-data-dir=${f.profile('pier')}`,
      ],
      { stdio: 'ignore', windowsHide: true },
    );
    const ended = once(browser, 'exit');
    try {
      await once(browser, 'spawn');
      symlinkSync(
        `this-computer-${browser.pid}`,
        join(f.profile('pier'), 'SingletonLock'),
      );
      await expect(deleteBrowserProject(f.home, 'pier')).rejects.toThrow(
        'Another process',
      );
      expect(hasBrowserData(f.home, 'pier')).toBe(true);
    } finally {
      browser.kill('SIGKILL');
      await ended;
    }
    // Killed, it left its lock behind.
    await deleteBrowserProject(f.home, 'pier');
    expect(hasBrowserData(f.home, 'pier')).toBe(false);
  });

  test('whose number belongs to another program by now keeps nothing', async () => {
    const f = lockedBy(process.pid);
    await deleteBrowserProject(f.home, 'pier');
    expect(hasBrowserData(f.home, 'pier')).toBe(false);
  });
});
