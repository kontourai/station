import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import {
  gitCommand,
  gitProgram,
  MISSING_GIT,
  programAt,
  readGitHeadSha,
} from '../git.js';

const LINK = '/var/db/xcode_select_link';
const XCODE = '/Applications/Xcode.app/Contents/Developer';
const CLT = '/Library/Developer/CommandLineTools';
const APPLE = '/usr/bin/git';
const git = (directory: string) => `${directory}/usr/bin/git`;

/** `programs` says what a path starts, where that is not the path itself. */
function mac(
  files: string[],
  selected?: string,
  programs: Record<string, string | undefined> = {},
) {
  const present = new Set(files);
  return {
    present,
    platform: 'darwin' as const,
    exists: (path: string) => present.has(path),
    program: (path: string) =>
      path in programs ? programs[path] : present.has(path) ? path : undefined,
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

  test('goes by the program that would start, not by the first file', () => {
    const PATH = '/me/bin:/usr/bin';
    // A link to the stand-in is the stand-in.
    const link = mac([APPLE, '/me/bin/git'], undefined, {
      '/me/bin/git': APPLE,
    });
    expect(gitCommand({ PATH }, link)).toBe(MISSING_GIT);
    // A file or folder that can't be started is passed over.
    const unusable = mac([APPLE, '/me/bin/git'], undefined, {
      '/me/bin/git': undefined,
    });
    expect(gitCommand({ PATH }, unusable)).toBe(MISSING_GIT);
  });

  test('a relative folder on the PATH says nothing: git is started elsewhere', () => {
    const PATH = 'tools:.:/usr/bin';
    expect(gitCommand({ PATH }, mac([APPLE, 'tools/git', './git']))).toBe(
      MISSING_GIT,
    );
  });

  test.skipIf(process.platform === 'win32')(
    'names one program by its full path, from whatever folder it is started',
    () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'git-program-')));
      const shell = '#!/bin/sh\necho "$0"\n';
      try {
        for (const name of ['near', 'plain', 'far', 'elsewhere'])
          mkdirSync(join(root, name));
        writeFileSync(join(root, 'near', 'git'), shell, { mode: 0o755 });
        writeFileSync(join(root, 'plain', 'git'), shell, { mode: 0o644 });
        writeFileSync(join(root, 'far', 'git'), shell, { mode: 0o755 });
        const PATH = [
          relative(process.cwd(), join(root, 'near')),
          join(root, 'plain'),
          join(root, 'far'),
        ].join(':');
        const program = gitProgram({ PATH });
        expect(program).toBe(join(root, 'far', 'git'));
        expect(
          execFileSync(program ?? '', [], {
            cwd: join(root, 'elsewhere'),
            encoding: 'utf8',
          }).trim(),
        ).toBe(program);
        expect(gitProgram({ PATH: join(root, 'plain') })).toBeUndefined();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform === 'win32')(
    'reads links, folders and rights from the disk',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'git-command-'));
      try {
        const at = (name: string) => {
          mkdirSync(join(root, name));
          return join(root, name);
        };
        const [linked, folder, plain, real] = [
          at('linked'),
          at('folder'),
          at('plain'),
          at('real'),
        ];
        writeFileSync(join(real, 'git'), '#!/bin/sh\n', { mode: 0o755 });
        symlinkSync(join(real, 'git'), join(linked, 'git'));
        mkdirSync(join(folder, 'git'));
        writeFileSync(join(plain, 'git'), '', { mode: 0o644 });
        expect(programAt(join(linked, 'git'))).toBe(
          realpathSync(join(real, 'git')),
        );
        expect(programAt(join(folder, 'git'))).toBeUndefined();
        expect(programAt(join(plain, 'git'))).toBeUndefined();
        expect(programAt(join(root, 'git'))).toBeUndefined();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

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
