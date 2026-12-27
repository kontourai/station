import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NO_GLOBAL_GIT_CONFIG_ENV } from '@kontourai/station-shared/git-no-global-config';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  execGit,
  execGitSync,
  gitEnv,
  hardenedGitEnv,
  spawnGit,
} from '../git-exec.js';

describe('gitEnv', () => {
  let savedGitDir: string | undefined;
  let savedGitWorkTree: string | undefined;

  beforeEach(() => {
    savedGitDir = process.env.GIT_DIR;
    savedGitWorkTree = process.env.GIT_WORK_TREE;
  });

  afterEach(() => {
    if (savedGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = savedGitDir;
    if (savedGitWorkTree === undefined) delete process.env.GIT_WORK_TREE;
    else process.env.GIT_WORK_TREE = savedGitWorkTree;
  });

  test('removes GIT_DIR and GIT_WORK_TREE even when present in process.env', () => {
    process.env.GIT_DIR = '/some/inherited/.git';
    process.env.GIT_WORK_TREE = '/some/inherited/worktree';

    const env = gitEnv();

    expect('GIT_DIR' in env).toBe(false);
    expect('GIT_WORK_TREE' in env).toBe(false);
    expect(env.GIT_DIR).toBeUndefined();
    expect(env.GIT_WORK_TREE).toBeUndefined();
  });

  test('preserves other environment variables', () => {
    process.env.GIT_DIR = '/inherited/.git';
    const env = gitEnv();

    // PATH is always present in process.env; it must survive sanitization.
    expect(env.PATH).toBe(process.env.PATH);
  });

  test('applies extra vars and lets extra override inherited ones', () => {
    process.env.GIT_DIR = '/inherited/.git';

    const env = gitEnv({ STATION_TEST_VAR: 'hello', PATH: '/custom/path' });

    expect(env.STATION_TEST_VAR).toBe('hello');
    expect(env.PATH).toBe('/custom/path');
    // Sanitization still wins over anything carried in from process.env.
    expect('GIT_DIR' in env).toBe(false);
  });

  test('extra cannot reintroduce GIT_DIR / GIT_WORK_TREE', () => {
    const env = gitEnv({
      GIT_DIR: '/evil/.git',
      GIT_WORK_TREE: '/evil/worktree',
    });

    expect('GIT_DIR' in env).toBe(false);
    expect('GIT_WORK_TREE' in env).toBe(false);
  });
});

/**
 * Windows compares environment names without case, and Node's snapshot of
 * `process.env` keeps the spelling the parent used. Each test inherits the
 * spelling the host reads as the same name (lowercase on Windows, the only
 * spelling git reads elsewhere), so the scrub is proved against the host's own
 * rule and not a simulated one.
 */
describe('inherited git configuration in the host spelling', () => {
  const spell = (name: string) =>
    process.platform === 'win32' ? name.toLowerCase() : name;
  const spellings = (env: NodeJS.ProcessEnv, name: string) =>
    Object.keys(env).filter((key) => key.toUpperCase() === name);
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  const makeTemp = trackTempDirs();
  const temp = () => makeTemp('station-env-names-');

  test('gitEnv drops the whole config family however it is spelled', () => {
    vi.stubEnv(spell('GIT_CONFIG_PARAMETERS'), "'test.inherited=VISIBLE'");
    vi.stubEnv(spell('GIT_CONFIG_COUNT'), '1');
    vi.stubEnv(spell('GIT_CONFIG_KEY_0'), 'test.inherited');
    vi.stubEnv(spell('GIT_CONFIG_VALUE_0'), 'VISIBLE');
    const env = gitEnv();
    for (const name of [
      'GIT_CONFIG_PARAMETERS',
      'GIT_CONFIG_COUNT',
      'GIT_CONFIG_KEY_0',
      'GIT_CONFIG_VALUE_0',
    ])
      expect(spellings(env, name), name).toEqual([]);
  });

  test('an explicit value leaves exactly one spelling of its name', () => {
    vi.stubEnv(
      spell('GIT_CONFIG_GLOBAL'),
      join(tmpdir(), 'elsewhere.gitconfig'),
    );
    vi.stubEnv(spell('GIT_TERMINAL_PROMPT'), '1');
    const env = hardenedGitEnv(NO_GLOBAL_GIT_CONFIG_ENV);
    expect(spellings(env, 'GIT_CONFIG_GLOBAL')).toEqual(['GIT_CONFIG_GLOBAL']);
    expect(env.GIT_CONFIG_GLOBAL).toBe('');
    expect(spellings(env, 'GIT_TERMINAL_PROMPT')).toEqual([
      'GIT_TERMINAL_PROMPT',
    ]);
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
  });

  test('legacy GIT_CONFIG, inherited or supplied, never replaces the repository scopes', () => {
    const dir = temp();
    const repo = join(dir, 'repo');
    execFileSync('git', ['init', '-q', repo], { windowsHide: true });
    execFileSync('git', ['-C', repo, 'config', 'test.own', 'REPO-LOCAL'], {
      windowsHide: true,
    });
    const alternate = join(dir, 'alternate.gitconfig');
    writeFileSync(
      alternate,
      ['[test]', '  fromlegacy = VISIBLE', ''].join('\n'),
    );
    vi.stubEnv(spell('GIT_CONFIG'), alternate);

    // Control: plain git reads ONLY that file for `git config --list`, which
    // is what would blind the repository-config judge.
    const plain = execFileSync('git', ['config', '--list'], {
      cwd: repo,
      encoding: 'utf8',
      windowsHide: true,
    });
    expect(plain).toContain('test.fromlegacy=VISIBLE');
    expect(plain).not.toContain('test.own=REPO-LOCAL');

    for (const env of [undefined, { GIT_CONFIG: alternate }]) {
      expect(spellings(gitEnv(env), 'GIT_CONFIG')).toEqual([]);
      expect(spellings(hardenedGitEnv(env), 'GIT_CONFIG')).toEqual([]);
      const station = String(
        execGitSync(['config', '--list'], {
          cwd: repo,
          env: { ...NO_GLOBAL_GIT_CONFIG_ENV, ...env },
          encoding: 'utf8',
        }),
      );
      expect(station).toContain('test.own=REPO-LOCAL');
      expect(station).not.toContain('VISIBLE');
    }
  });

  test('real git, with the inherited family set, sees none of it', () => {
    const dir = temp();
    const repo = join(dir, 'repo');
    execFileSync('git', ['init', '-q', repo], { windowsHide: true });
    const elsewhere = join(dir, 'elsewhere.gitconfig');
    writeFileSync(
      elsewhere,
      ['[test]', '  fromglobal = VISIBLE', ''].join('\n'),
    );
    vi.stubEnv(spell('GIT_CONFIG_COUNT'), '1');
    vi.stubEnv(spell('GIT_CONFIG_KEY_0'), 'test.frompair');
    vi.stubEnv(spell('GIT_CONFIG_VALUE_0'), 'VISIBLE');
    vi.stubEnv(spell('GIT_CONFIG_PARAMETERS'), "'test.fromparameters=VISIBLE'");
    vi.stubEnv(spell('GIT_CONFIG_GLOBAL'), elsewhere);

    // Control: plain git reads every one of them, so seeing none below means
    // the scrub removed them, not that the spelling was never read.
    const plain = execFileSync('git', ['config', '--list'], {
      cwd: repo,
      encoding: 'utf8',
      windowsHide: true,
    });
    for (const key of ['frompair', 'fromparameters', 'fromglobal'])
      expect(plain, `control reads ${key}`).toContain(`test.${key}=VISIBLE`);

    const station = String(
      execGitSync(['config', '--list'], {
        cwd: repo,
        env: { ...NO_GLOBAL_GIT_CONFIG_ENV },
        encoding: 'utf8',
      }),
    );
    expect(station).not.toContain('VISIBLE');
    // The settings Station adds itself still arrive: one count, its own pairs.
    expect(station).toContain('credential.helper=');
  });
});

// `DEVELOPER_DIR` naming a folder without tools is what a Mac without them is
// to `/usr/bin/git`, on a Mac that has them.
describe.runIf(process.platform === 'darwin')(
  "a Mac whose only git is Apple's stand-in",
  () => {
    const makeTempDir = trackTempDirs();
    const apple = { PATH: '/usr/bin:/bin' };

    test('every way of starting git fails as if there were none', async () => {
      const env = { ...apple, DEVELOPER_DIR: makeTempDir('station-no-tools-') };
      const missing = { code: 'ENOENT', path: '/var/empty/git' };
      await expect(execGit(['--version'], { env })).rejects.toMatchObject({
        code: 'ENOENT',
      });
      expect(() => execGitSync(['--version'], { env })).toThrow(
        expect.objectContaining(missing),
      );
      const failure = await new Promise((resolve) => {
        spawnGit(['--version'], { env }).once('error', resolve);
      });
      expect(failure).toMatchObject(missing);
    });

    test('with the tools, the same git answers', async () => {
      const { stdout } = await execGit(['--version'], { env: apple });
      expect(stdout).toMatch(/^git version /);
    });
  },
);
