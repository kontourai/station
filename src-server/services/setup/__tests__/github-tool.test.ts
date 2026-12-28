/**
 * GitHub's tool, fetched by Station: with archives made here, unpacked by this
 * computer's own tools. Nothing is downloaded from GitHub and no `gh` runs.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { installationsFixture } from '../../../__test-utils__/installations-fixture.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  findCliBinary,
  wellKnownInstallDirCandidates,
} from '../../../providers/auth/cli-auth.js';
import {
  sha256,
  type TarEntry,
  tarGz,
} from '../../engines/__tests__/fixtures/managed-install-fixture.js';
import { GitHubTool, renewGitHubTool } from '../github-tool.js';
import { githubToolFolder, isStationsGitHubTool } from '../station-tools.js';

const temp = trackTempDirs();
const NAME = process.platform === 'win32' ? 'gh.exe' : 'gh';
const FILES = 'https://release-assets.githubusercontent.com/file';
const program = (says: string): TarEntry[] => [
  { name: 'gh_1/', type: 'dir' },
  { name: 'gh_1/bin/', type: 'dir' },
  { name: `gh_1/bin/${NAME}`, body: says, mode: 0o755 },
  { name: 'gh_1/share/man/man1/gh.1', body: 'manual' },
];

/** GitHub as it answers: a forwarding, then the file. */
function github(
  archive: Buffer,
  {
    publishes = archive,
    version = '2.0.0',
    host = `${process.platform}-${process.arch}`,
  } = {},
) {
  const asked: string[] = [];
  const answer = vi.fn(async (url: string, _init?: RequestInit) => {
    asked.push(url);
    return url === FILES
      ? new Response(new Uint8Array(publishes))
      : new Response(null, { status: 302, headers: { location: FILES } });
  });
  return {
    asked,
    answer,
    deps: {
      version,
      builds: {
        [host]: {
          file: 'gh.tar.gz',
          bytes: archive.length,
          sha256: sha256(archive),
        },
      },
      fetch: answer as unknown as typeof fetch,
    },
  };
}
const said = (home: string) =>
  readFileSync(join(githubToolFolder(home), NAME), 'utf8');

test('the one program, in Station’s own folder and nowhere else', async () => {
  const home = temp('github-tool-');
  const { deps, asked } = github(tarGz(program('new')));
  const tool = new GitHubTool(home, deps);
  expect(tool.installed()).toBeUndefined();
  expect(await tool.fetch()).toEqual({ exitCode: 0 });
  expect(said(home)).toBe('new');
  expect(tool.installed()).toBe('2.0.0');
  if (process.platform !== 'win32')
    expect(statSync(join(githubToolFolder(home), NAME)).mode & 0o777).toBe(
      0o755,
    );
  // Neither the archive nor the manuals stay.
  expect(readdirSync(home)).toEqual(['tools']);
  expect(readdirSync(join(home, 'tools'))).toEqual(['gh']);
  expect(readdirSync(join(home, 'tools', 'gh')).sort()).toEqual([
    'bin',
    'version.json',
  ]);
  expect(asked).toEqual([
    'https://github.com/cli/cli/releases/download/v2.108.0/gh.tar.gz',
    FILES,
  ]);
});

test('the pins are whole, and of one version', () => {
  for (const [platform, arch] of [
    ['darwin', 'arm64'],
    ['darwin', 'x64'],
    ['linux', 'arm64'],
    ['linux', 'x64'],
    ['win32', 'arm64'],
    ['win32', 'x64'],
  ] as const) {
    const { build, version } = new GitHubTool(temp('github-tool-'), {
      platform,
      arch,
    });
    expect(build?.file).toContain(`gh_${version}_`);
    expect(build?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(build?.bytes).toBeGreaterThan(10_000_000);
  }
  const none = new GitHubTool(temp('github-tool-'), {
    platform: 'freebsd',
    arch: 'x64',
  });
  expect(none.build).toBeUndefined();
});

describe('nothing half-finished stays, and an earlier copy keeps working', () => {
  const good = tarGz(program('new'));
  const other = Buffer.from(good);
  other[20] = (other[20] ?? 0) ^ 1;
  test.each([
    [
      'other bytes than published',
      github(good, { publishes: other }),
      'not-as-published',
    ],
    [
      'shorter than published',
      github(good, { publishes: good.subarray(0, 99) }),
      'not-as-published',
    ],
    [
      'an entry that leaves its folder',
      github(tarGz([...program('x'), { name: '../outside', body: 'x' }])),
      'not-as-published',
    ],
    [
      'no program in it',
      github(tarGz([{ name: 'README', body: 'x' }])),
      'not-as-published',
    ],
    [
      'GitHub isn’t there',
      {
        ...github(good),
        deps: {
          ...github(good).deps,
          fetch: (async () => {
            throw new TypeError('fetch failed');
          }) as unknown as typeof fetch,
        },
      },
      'unreachable',
    ],
  ] as const)('%s', async (_what, { deps }, failure) => {
    const home = temp('github-tool-');
    await new GitHubTool(home, {
      ...github(tarGz(program('old')), { version: '1.0.0' }).deps,
    }).fetch();
    const tool = new GitHubTool(home, deps);
    expect(await tool.fetch()).toEqual({ exitCode: null, reason: failure });
    expect(tool.failure).toBe(failure);
    expect(said(home)).toBe('old');
    expect(tool.installed()).toBe('1.0.0');
    expect(readdirSync(join(home, 'tools'))).toEqual(['gh']);
    expect(existsSync(join(home, 'outside'))).toBe(false);
  });
});

test('stopped: no failure, and nothing of it stays', async () => {
  const home = temp('github-tool-');
  const { deps, answer } = github(tarGz(program('new')));
  const stopped = new AbortController();
  answer.mockImplementationOnce(async (_url, init) => {
    stopped.abort();
    init?.signal?.throwIfAborted();
    throw new Error('the signal was not passed on');
  });
  const tool = new GitHubTool(home, deps);
  expect(await tool.fetch(stopped.signal)).toEqual({ exitCode: null });
  expect(tool.failure).toBeUndefined();
  expect(readdirSync(join(home, 'tools'))).toEqual([]);
});

test('what a hard stop left is cleared by the next one', async () => {
  const home = temp('github-tool-');
  mkdirSync(join(home, 'tools', '.gh-1234'), { recursive: true });
  writeFileSync(join(home, 'tools', '.gh-1234', 'archive'), 'half');
  await new GitHubTool(home, github(tarGz(program('new'))).deps).fetch();
  expect(readdirSync(join(home, 'tools'))).toEqual(['gh']);
});

describe('after an update of Station', () => {
  const next = () => github(tarGz(program('new')), { version: '3.0.0' });

  test('an older copy of its own is replaced, at the same path', async () => {
    const home = temp('github-tool-');
    await new GitHubTool(home, github(tarGz(program('old'))).deps).fetch();
    const installations = installationsFixture(home);
    const tool = new GitHubTool(home, next().deps);
    expect(await renewGitHubTool(tool, installations)).toBe(true);
    await vi.waitFor(async () =>
      expect(await installations.read()).toMatchObject({ state: 'ended' }),
    );
    expect(said(home)).toBe('new');
    expect(tool.installed()).toBe('3.0.0');
    expect(await renewGitHubTool(tool, installations)).toBe(false);
  });

  test('without one, nothing is fetched', async () => {
    const home = temp('github-tool-');
    const { deps, asked } = next();
    expect(
      await renewGitHubTool(
        new GitHubTool(home, deps),
        installationsFixture(home),
      ),
    ).toBe(false);
    expect(asked).toEqual([]);
    expect(existsSync(join(home, 'tools'))).toBe(false);
  });
});

test('Station’s copy is looked for last, so the person’s own comes first', async () => {
  const home = temp('github-tool-');
  const mine = temp('own-gh-');
  await new GitHubTool(home, github(tarGz(program('station'))).deps).fetch();
  vi.stubEnv('STATION_HOME', home);
  vi.stubEnv('PATH', mine);
  try {
    expect(wellKnownInstallDirCandidates().at(-1)).toBe(githubToolFolder(home));
    writeFileSync(join(mine, NAME), 'mine', { mode: 0o755 });
    const found = findCliBinary('gh');
    expect(resolve(found as string)).toBe(resolve(mine, NAME));
    expect(isStationsGitHubTool(found as string)).toBe(false);
    expect(isStationsGitHubTool(join(githubToolFolder(home), NAME))).toBe(true);
  } finally {
    vi.unstubAllEnvs();
  }
});
