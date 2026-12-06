import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const platformMock = vi.hoisted(() => vi.fn(() => 'darwin'));
const homeMock = vi.hoisted(() => ({ value: undefined as string | undefined }));
const existsSyncMock = vi.hoisted(() =>
  vi.fn((_path: string): boolean => false),
);

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return {
    ...actual,
    platform: platformMock,
    // A test names the home it means; every other case keeps the real one.
    homedir: () => homeMock.value ?? actual.homedir(),
  };
});
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  existsSync: existsSyncMock,
  // #2663: a hit must be a runnable file. These cases describe presence
  // only, so the same predicate answers the file and execute-bit checks.
  statSync: (path: string) => {
    if (existsSyncMock(path)) return { isFile: () => true };
    throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
  },
  accessSync: (path: string) => {
    if (!existsSyncMock(path))
      throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
  },
}));
// The cases for folders an installer writes to turn the login-shell capture
// on, because those folders are searched only with it on. No real shell runs:
// the capture fails at once, which leaves the well-known folders as the only
// addition to PATH.
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: (...args: unknown[]) => {
    const callback = args.at(-1) as (error: Error) => void;
    callback(new Error('no login shell in this test'));
    return { kill() {} };
  },
}));
// archive#977: keep this file hermetic -- cli-auth.ts's module-load-time
// login-shell resolve would otherwise spawn a real shell subprocess during
// this file's import. These tests only care about process.env.PATH
// ordering, so the login-shell portion is disabled outright.
vi.stubEnv('STATION_DISABLE_LOGIN_PATH_RESOLVE', '1');

const { findCliBinary } = await import('../cli-auth.js');
const { npmPrefixBinDirectory } = await import('../npm-prefix.js');

describe('findCliBinary', () => {
  beforeEach(() => {
    existsSyncMock.mockReset().mockImplementation(() => false);
    platformMock.mockReturnValue('darwin');
    homeMock.value = undefined;
  });

  test('splits PATH on ":" on POSIX and returns the first hit', () => {
    vi.stubEnv('PATH', '/usr/local/bin:/opt/tools/bin');
    existsSyncMock.mockImplementation(
      (candidate) => candidate === '/opt/tools/bin/opencode',
    );

    expect(findCliBinary('opencode')).toBe('/opt/tools/bin/opencode');
    // The POSIX delimiter must not be ';' — a single entry, not two.
    expect(
      existsSyncMock.mock.calls.some(([candidate]) =>
        String(candidate).includes(':'),
      ),
    ).toBe(false);
    vi.unstubAllEnvs();
  });

  test('splits PATH on ";" on Windows and probes executable suffixes', () => {
    platformMock.mockReturnValue('win32');
    vi.stubEnv('PATH', 'C:\\one;C:\\two');
    existsSyncMock.mockImplementation(
      (candidate) => candidate === 'C:\\two/kiro-cli.exe',
    );

    expect(findCliBinary('kiro-cli')).toBe('C:\\two/kiro-cli.exe');
    // Splitting on ':' instead would produce a single mangled dir containing
    // ';' — assert no probed candidate ever contains the ';' delimiter.
    expect(
      existsSyncMock.mock.calls.some(([candidate]) =>
        String(candidate).includes(';'),
      ),
    ).toBe(false);
    vi.unstubAllEnvs();
  });

  test('returns null when nothing on PATH matches', () => {
    vi.stubEnv('PATH', '/usr/local/bin');
    expect(findCliBinary('missing-tool')).toBeNull();
    vi.unstubAllEnvs();
  });

  // archive#766: an ACP connection configured with a fully qualified command
  // (the only spelling that works for a version-manager install) probed
  // AVAILABLE while `chat` refused with "prerequisites missing: CLI, login",
  // because this search joined the absolute path onto each PATH dir.
  test('an absolute command resolves to itself, never a PATH join', () => {
    vi.stubEnv('PATH', '/usr/local/bin');
    const absolute = '/opt/engines/opencode-ai/bin/opencode.exe';
    existsSyncMock.mockImplementation((candidate) => candidate === absolute);

    expect(findCliBinary(absolute)).toBe(absolute);
    expect(
      existsSyncMock.mock.calls.some(([candidate]) =>
        String(candidate).startsWith('/usr/local/bin/'),
      ),
    ).toBe(false);
    vi.unstubAllEnvs();
  });

  test('an absolute command that does not exist is null, not a PATH fallback', () => {
    vi.stubEnv('PATH', '/usr/local/bin');
    // A same-named binary IS on PATH: resolving to it would launch a
    // different program than the one the connection names.
    existsSyncMock.mockImplementation(
      (candidate) => candidate === '/usr/local/bin/opencode.exe',
    );

    expect(findCliBinary('/opt/engines/opencode.exe')).toBeNull();
    vi.unstubAllEnvs();
  });

  test('a ~/ command expands before the absolute check (station#3155)', () => {
    vi.stubEnv('PATH', '/usr/local/bin');
    vi.stubEnv('HOME', '/Users/tester');
    existsSyncMock.mockImplementation(
      (candidate) => candidate === '/Users/tester/bin/agent',
    );

    expect(findCliBinary('~/bin/agent')).toBe('/Users/tester/bin/agent');
    vi.unstubAllEnvs();
  });

  // A native Claude Code installs into ~/.local/bin on Linux and macOS and
  // into %USERPROFILE%\.local\bin on Windows, and neither installer adds that
  // folder to PATH (real installs in disposable containers confirmed it on
  // Linux). Station finds it through its well-known folders, so these cases
  // give PATH nothing that names the folder.
  describe('a program an installer put where PATH does not look', () => {
    test('a claude in ~/.local/bin is found on POSIX though PATH does not name it', () => {
      homeMock.value = '/home/tester';
      vi.stubEnv('PATH', '/usr/bin:/bin');
      vi.stubEnv('STATION_DISABLE_LOGIN_PATH_RESOLVE', '0');
      expect(process.env.PATH).not.toContain('.local');
      existsSyncMock.mockImplementation(
        (candidate) =>
          candidate === '/home/tester/.local/bin' ||
          candidate === '/home/tester/.local/bin/claude',
      );
      expect(findCliBinary('claude')).toBe('/home/tester/.local/bin/claude');
      vi.unstubAllEnvs();
    });

    test('with no claude in ~/.local/bin, nothing is found', () => {
      homeMock.value = '/home/tester';
      vi.stubEnv('STATION_DISABLE_LOGIN_PATH_RESOLVE', '0');
      vi.stubEnv('PATH', '/usr/bin:/bin');
      existsSyncMock.mockImplementation(
        (candidate) => candidate === '/home/tester/.local/bin',
      );
      expect(findCliBinary('claude')).toBeNull();
      vi.unstubAllEnvs();
    });

    test('a claude in %USERPROFILE%\\.local\\bin is found on Windows though Path does not name it', () => {
      platformMock.mockReturnValue('win32');
      const profile = 'C:\\Users\\tester';
      const folder = join(profile, '.local', 'bin');
      vi.stubEnv('STATION_DISABLE_LOGIN_PATH_RESOLVE', '0');
      vi.stubEnv('USERPROFILE', profile);
      vi.stubEnv('PATH', 'C:\\Windows\\System32');
      existsSyncMock.mockImplementation(
        (candidate) =>
          candidate === folder || candidate === `${folder}/claude.exe`,
      );
      expect(findCliBinary('claude')).toBe(`${folder}/claude.exe`);
      vi.unstubAllEnvs();
    });

    test('a program in the npm prefix’s launcher folder is found on POSIX though PATH does not name it', () => {
      homeMock.value = '/home/tester';
      const prefix = resolve('/opt/npm-global');
      const folder = npmPrefixBinDirectory(prefix, process.platform);
      vi.stubEnv('STATION_DISABLE_LOGIN_PATH_RESOLVE', '0');
      vi.stubEnv('PATH', '/usr/bin:/bin');
      vi.stubEnv('npm_config_prefix', prefix);
      existsSyncMock.mockImplementation(
        (candidate) => candidate === folder || candidate === `${folder}/codex`,
      );
      expect(findCliBinary('codex')).toBe(`${folder}/codex`);
      vi.unstubAllEnvs();
    });

    test('a program in the npm prefix’s folder is found on Windows though Path does not name it', () => {
      platformMock.mockReturnValue('win32');
      const prefix = resolve('/opt/npm-global');
      const folder = npmPrefixBinDirectory(prefix, process.platform);
      vi.stubEnv('STATION_DISABLE_LOGIN_PATH_RESOLVE', '0');
      vi.stubEnv('USERPROFILE', 'C:\\Users\\tester');
      vi.stubEnv('PATH', 'C:\\Windows\\System32');
      vi.stubEnv('npm_config_prefix', prefix);
      existsSyncMock.mockImplementation(
        (candidate) =>
          candidate === folder || candidate === `${folder}/codex.cmd`,
      );
      expect(findCliBinary('codex')).toBe(`${folder}/codex.cmd`);
      vi.unstubAllEnvs();
    });
  });
});
