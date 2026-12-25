import { describe, expect, test, vi } from 'vitest';
import { gitCommand, MISSING_GIT, readGitHeadSha } from '../git.js';

const LINK = '/var/db/xcode_select_link';
const XCODE = '/Applications/Xcode.app/Contents/Developer';
const CLT = '/Library/Developer/CommandLineTools';
const APPLE = '/usr/bin/git';
const git = (directory: string) => `${directory}/usr/bin/git`;

function mac(files: string[], selected?: string) {
  const present = new Set(files);
  return {
    present,
    platform: 'darwin' as const,
    exists: (path: string) => present.has(path),
    developerDir: vi.fn(() => selected),
  };
}
const env = { PATH: '/usr/bin:/bin' };

describe('gitCommand', () => {
  test('is git everywhere but on a Mac, whatever is installed', () => {
    for (const platform of ['linux', 'win32'] as const)
      expect(gitCommand(env, { ...mac([]), platform })).toBe('git');
  });

  test("starts nothing when Apple's stand-in is the only git", () => {
    expect(gitCommand(env, mac([APPLE]))).toBe(MISSING_GIT);
    expect(gitCommand({}, mac([APPLE]))).toBe(MISSING_GIT);
  });

  test('with developer tools, asks no other program', () => {
    const host = mac([APPLE, LINK, git(LINK)]);
    expect(gitCommand(env, host)).toBe('git');
    expect(host.developerDir).not.toHaveBeenCalled();
  });

  test('another git earlier on the PATH is used without developer tools', () => {
    const host = mac([APPLE, '/opt/homebrew/bin/git']);
    expect(gitCommand({ PATH: '/opt/homebrew/bin:/usr/bin' }, host)).toBe(
      'git',
    );
    expect(gitCommand({ PATH: '/usr/bin:/opt/homebrew/bin' }, host)).toBe(
      MISSING_GIT,
    );
  });

  test('believes the selected folder only when git is in it', () => {
    expect(gitCommand(env, mac([APPLE], '/gone'))).toBe(MISSING_GIT);
    expect(gitCommand(env, mac([APPLE, git('/tools')], '/tools'))).toBe('git');
  });

  test('DEVELOPER_DIR names the tools folder or the Xcode app', () => {
    const files = [APPLE, git('/X.app/Contents/Developer')];
    for (const DEVELOPER_DIR of ['/X.app', '/X.app/Contents/Developer'])
      expect(gitCommand({ ...env, DEVELOPER_DIR }, mac(files))).toBe('git');
    // It decides alone: git started with it does not fall back either.
    expect(
      gitCommand({ ...env, DEVELOPER_DIR: '/gone' }, mac([APPLE, git(CLT)])),
    ).toBe(MISSING_GIT);
  });

  test('notices tools installed after it said there are none', () => {
    for (const installed of [[LINK, git(LINK)], [git(CLT)], [git(XCODE)]]) {
      const host = mac([APPLE]);
      expect(gitCommand(env, host)).toBe(MISSING_GIT);
      for (const file of installed) host.present.add(file);
      expect(gitCommand(env, host)).toBe('git');
    }
  });

  test('a missing git fails to start, as on a computer that has none', () => {
    vi.stubEnv('PATH', '/no/such/folder');
    try {
      expect(() => readGitHeadSha('/')).toThrow(/ENOENT/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
