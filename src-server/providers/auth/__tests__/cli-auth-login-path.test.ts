import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * archive#977: dedicated coverage for the login-shell PATH fallback. Each
 * test resets modules and re-imports cli-auth.ts fresh so the
 * module-level "resolve once per process lifetime" cache never leaks
 * between tests -- every test gets its own resolution.
 */

const platformMock = vi.hoisted(() => vi.fn(() => 'darwin'));
const existsSyncMock = vi.hoisted(() =>
  vi.fn((_path: string): boolean => false),
);
const execFileMock = vi.hoisted(() => vi.fn());
const readFileSyncMock = vi.hoisted(() => vi.fn());

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  platform: platformMock,
  homedir: () => '/home/test-user',
}));
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  existsSync: existsSyncMock,
  readFileSync: readFileSyncMock,
  // #2663: a hit must be a runnable file. These cases describe presence
  // only, so the same predicate answers the file and execute-bit checks.
  statSync: (path: string) => {
    if (existsSyncMock(path)) return { isFile: () => true, size: 100 };
    throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
  },
  accessSync: (path: string) => {
    if (!existsSyncMock(path))
      throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
  },
}));
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: execFileMock,
}));

const SENTINEL_START = '__STATION_LOGIN_PATH_START_7f3a9c__';
const SENTINEL_END = '__STATION_LOGIN_PATH_END_7f3a9c__';

/**
 * Resolves the mocked execFile call with a successful login-shell PATH,
 * sentinel-wrapped exactly as the real -ic capture produces it. `noise`
 * simulates banner/prompt/rc-file stdout an interactive shell can emit
 * around the sentinel-wrapped payload.
 */
function resolveLoginPathWith(pathValue: string, noise = '') {
  const stdout = `${noise}${SENTINEL_START}${pathValue}${SENTINEL_END}${noise}`;
  execFileMock.mockImplementation((_file, _args, _opts, callback) => {
    callback(null, { stdout, stderr: '' });
  });
}

/** Rejects the mocked execFile call, simulating a missing shell/timeout. */
function rejectLoginPathResolve() {
  execFileMock.mockImplementation((_file, _args, _opts, callback) => {
    callback(new Error('mock: login shell unavailable'));
  });
}

/** Resolves with UNWRAPPED stdout -- no sentinels at all (e.g. a shell that
 * ran but never reached our printf, or an incompatible -ic environment). */
function resolveLoginPathWithoutSentinels(stdout: string) {
  execFileMock.mockImplementation((_file, _args, _opts, callback) => {
    callback(null, { stdout, stderr: '' });
  });
}

describe('login-shell PATH fallback', () => {
  beforeEach(() => {
    vi.resetModules();
    platformMock.mockReturnValue('darwin');
    existsSyncMock.mockReset().mockImplementation(() => false);
    execFileMock.mockReset();
    vi.unstubAllEnvs();
    // Test runs keep Station's search to the PATH; here the rest of it is the point.
    vi.stubEnv('STATION_DISABLE_LOGIN_PATH_RESOLVE', '0');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test('findCliBinary finds a command only on the login-shell PATH, not on process.env.PATH', async () => {
    vi.stubEnv('PATH', '/usr/bin');
    resolveLoginPathWith('/opt/nix/bin');
    existsSyncMock.mockImplementation(
      (candidate) => candidate === '/opt/nix/bin/codex',
    );

    const { resolveAugmentedPath, findCliBinary } = await import(
      '../cli-auth.js'
    );
    await resolveAugmentedPath();

    expect(findCliBinary('codex')).toBe('/opt/nix/bin/codex');
  });

  test('precedence: a command on both process.env.PATH and the login PATH resolves from process.env.PATH first', async () => {
    vi.stubEnv('PATH', '/usr/bin:/opt/tools/bin');
    resolveLoginPathWith('/opt/nix/bin');
    existsSyncMock.mockImplementation(
      (candidate) =>
        candidate === '/opt/tools/bin/codex' ||
        candidate === '/opt/nix/bin/codex',
    );

    const { resolveAugmentedPath, findCliBinary } = await import(
      '../cli-auth.js'
    );
    await resolveAugmentedPath();

    expect(findCliBinary('codex')).toBe('/opt/tools/bin/codex');
  });

  test('degrades to process.env.PATH alone when the login shell resolve fails, without throwing', async () => {
    vi.stubEnv('PATH', '/usr/bin');
    rejectLoginPathResolve();
    existsSyncMock.mockImplementation(
      (candidate) => candidate === '/usr/bin/codex',
    );

    const { resolveAugmentedPath, findCliBinary, resolveLoginShellPath } =
      await import('../cli-auth.js');

    await expect(resolveLoginShellPath()).resolves.toBe('');
    await resolveAugmentedPath();

    expect(findCliBinary('codex')).toBe('/usr/bin/codex');
  });

  test('the opt-out flag disables the login-PATH search entirely', async () => {
    vi.stubEnv('PATH', '/usr/bin');
    vi.stubEnv('STATION_DISABLE_LOGIN_PATH_RESOLVE', '1');
    resolveLoginPathWith('/opt/nix/bin');
    existsSyncMock.mockImplementation(
      (candidate) => candidate === '/opt/nix/bin/codex',
    );

    const { resolveAugmentedPath, findCliBinary } = await import(
      '../cli-auth.js'
    );
    const combined = await resolveAugmentedPath();

    expect(combined).toBe('/usr/bin');
    expect(findCliBinary('codex')).toBeNull();
    expect(execFileMock).not.toHaveBeenCalled();
  });

  test('finds OpenCode in its standard install directory when the service PATH omits it and the shell capture fails', async () => {
    platformMock.mockReturnValue('linux');
    vi.stubEnv('PATH', '/usr/bin');
    rejectLoginPathResolve();
    existsSyncMock.mockImplementation(
      (candidate) =>
        candidate === '/home/test-user/.opencode/bin' ||
        candidate === '/home/test-user/.opencode/bin/opencode',
    );

    const { findCliBinaryAsync, resolveAugmentedPath } = await import(
      '../cli-auth.js'
    );

    expect(await findCliBinaryAsync('opencode')).toBe(
      '/home/test-user/.opencode/bin/opencode',
    );
    expect((await resolveAugmentedPath()).split(':')).toContain(
      '/home/test-user/.opencode/bin',
    );

    vi.stubEnv('STATION_DISABLE_LOGIN_PATH_RESOLVE', '1');
    expect(await findCliBinaryAsync('opencode')).toBeNull();
    expect(await resolveAugmentedPath()).toBe('/usr/bin');
  });

  // archive#977 review HIGH: -ic (interactive) can print a MOTD/banner,
  // a prompt fragment, or rc-file echo/debug output to stdout around the
  // captured PATH. The sentinel extraction must pull out exactly the PATH
  // between the two markers and ignore everything else.
  test('extracts the PATH from between sentinels, ignoring banner/prompt noise', async () => {
    vi.stubEnv('PATH', '/usr/bin');
    resolveLoginPathWith(
      '/opt/nix/bin:/opt/nix/sbin',
      'Last login: Mon Jan 1 00:00:00\nwelcome-message-line\n$ ',
    );
    existsSyncMock.mockImplementation(
      (candidate) => candidate === '/opt/nix/bin/codex',
    );

    const { resolveLoginShellPath, resolveAugmentedPath, findCliBinary } =
      await import('../cli-auth.js');

    await expect(resolveLoginShellPath()).resolves.toBe(
      '/opt/nix/bin:/opt/nix/sbin',
    );
    await resolveAugmentedPath();
    expect(findCliBinary('codex')).toBe('/opt/nix/bin/codex');
  });

  test('degrades to empty when the shell output never contains the sentinels', async () => {
    vi.stubEnv('PATH', '/usr/bin');
    resolveLoginPathWithoutSentinels('/opt/nix/bin (no sentinels here)');

    const { resolveLoginShellPath } = await import('../cli-auth.js');

    await expect(resolveLoginShellPath()).resolves.toBe('');
  });

  // archive#977 review disclosed gap: the sync findCliBinary can observe a
  // cold cache (resolution still in flight) and report "missing" on that
  // one call; it self-heals once resolution lands.
  test('cold-cache: the first sync call can miss a login-PATH-only command, then self-heals', async () => {
    vi.stubEnv('PATH', '/usr/bin');
    let releaseExecFile!: (value: unknown) => void;
    execFileMock.mockImplementation((_file, _args, _opts, callback) => {
      new Promise((resolve) => {
        releaseExecFile = resolve;
      }).then(() => {
        callback(null, {
          stdout: `${SENTINEL_START}/opt/nix/bin${SENTINEL_END}`,
          stderr: '',
        });
      });
    });
    existsSyncMock.mockImplementation(
      (candidate) => candidate === '/opt/nix/bin/codex',
    );

    const { findCliBinary, resolveAugmentedPath } = await import(
      '../cli-auth.js'
    );

    // First call kicks off resolution but reads the cold cache -- misses.
    expect(findCliBinary('codex')).toBeNull();

    releaseExecFile(undefined);
    await resolveAugmentedPath();

    // Second call sees the now-resolved login PATH -- self-heals.
    expect(findCliBinary('codex')).toBe('/opt/nix/bin/codex');
  });
});

describe('runCliCommand connection env overlay', () => {
  beforeEach(() => {
    vi.resetModules();
    platformMock.mockReturnValue('darwin');
    existsSyncMock.mockReset().mockImplementation(() => false);
    execFileMock.mockReset();
    vi.unstubAllEnvs();
    // Only the probe itself reaches execFile; no login-shell capture.
    vi.stubEnv('STATION_DISABLE_LOGIN_PATH_RESOLVE', '1');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test('probes a Windows npm CLI through Node while preserving literal arguments', async () => {
    platformMock.mockReturnValue('win32');
    const shim = 'C:\\tools\\codex.cmd';
    const entry = 'C:\\tools\\node_modules\\@openai\\codex\\bin\\codex.js';
    existsSyncMock.mockImplementation(
      (path) => path === shim || path === entry,
    );
    readFileSyncMock.mockReturnValue(
      '"%_prog%" "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
    );
    execFileMock.mockImplementation((_file, _args, _opts, callback) => {
      callback(null, { stdout: 'codex-cli 0.166.0', stderr: '' });
    });
    const { runCliCommand } = await import('../cli-auth.js');
    const args = ['--version', 'literal & argument'];
    const result = await runCliCommand(shim, args);
    expect(result?.code).toBe(0);
    expect(execFileMock).toHaveBeenCalledWith(
      process.execPath,
      [entry, ...args],
      expect.objectContaining({ windowsHide: true }),
      expect.any(Function),
    );
  });

  test('asks an engine npm installed on Windows by its bare name', async () => {
    // Windows itself looks `codex` up as `codex.exe` only: `spawn codex ENOENT`.
    platformMock.mockReturnValue('win32');
    vi.stubEnv('PATH', 'C:\\tools');
    vi.stubEnv('STATION_DISABLE_LOGIN_PATH_RESOLVE', '1');
    const entry = 'C:\\tools\\node_modules\\@openai\\codex\\bin\\codex.js';
    existsSyncMock.mockImplementation(
      (path) => path === 'C:\\tools/codex.cmd' || path === entry,
    );
    readFileSyncMock.mockReturnValue(
      '"%_prog%" "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
    );
    execFileMock.mockImplementation((_file, _args, _opts, callback) => {
      callback(null, { stdout: '', stderr: 'Logged in using ChatGPT' });
    });
    const { runCliCommand } = await import('../cli-auth.js');
    expect(await runCliCommand('codex', ['login', 'status'])).toMatchObject({
      code: 0,
      stderr: 'Logged in using ChatGPT',
    });
    expect(execFileMock).toHaveBeenCalledWith(
      process.execPath,
      [entry, 'login', 'status'],
      expect.anything(),
      expect.any(Function),
    );
  });

  test.each([
    '"%_prog%" "%dp0%\\node_modules\\..\\evil.js" %*',
    '"%_prog%" "%dp0%\\node_modules\\%OTHER%\\evil.js" %*',
    '@echo off\r\ncustom-launcher %*',
  ])(
    'refuses an unfamiliar Windows launcher without invoking a shell: %s',
    async (shimText) => {
      platformMock.mockReturnValue('win32');
      existsSyncMock.mockReturnValue(true);
      readFileSyncMock.mockReturnValue(shimText);
      execFileMock.mockImplementation((_file, _args, _opts, callback) => {
        callback(null, { stdout: 'unexpected launcher execution', stderr: '' });
      });
      const { runCliCommand } = await import('../cli-auth.js');
      const result = await runCliCommand('C:\\tools\\codex.cmd', ['--version']);
      expect(result?.code).toBe(1);
      expect(execFileMock).not.toHaveBeenCalled();
    },
  );

  async function probedEnv(
    envOverlay?: Record<string, string>,
  ): Promise<NodeJS.ProcessEnv> {
    let captured: NodeJS.ProcessEnv | undefined;
    execFileMock.mockImplementation((_file, _args, opts, callback) => {
      captured = opts.env;
      callback(null, { stdout: 'Logged in', stderr: '' });
    });
    const { runCliCommand } = await import('../cli-auth.js');
    await runCliCommand('codex', ['login', 'status'], undefined, envOverlay);
    if (!captured) throw new Error('the probe never reached execFile');
    return captured;
  }

  test('the overlay reaches the probe, over the inherited value', async () => {
    vi.stubEnv('CODEX_HOME', '/home/test-user/.codex');
    const env = await probedEnv({ CODEX_HOME: '/home/test-user/.codex_vibe' });
    expect(env.CODEX_HOME).toBe('/home/test-user/.codex_vibe');
  });

  test('an empty-string overlay value masks the inherited one', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-ambient');
    const env = await probedEnv({ OPENAI_API_KEY: '' });
    expect(env.OPENAI_API_KEY).toBe('');
  });

  test('without an overlay the inherited value is untouched', async () => {
    vi.stubEnv('CODEX_HOME', '/home/test-user/.codex');
    const env = await probedEnv();
    expect(env.CODEX_HOME).toBe('/home/test-user/.codex');
  });

  test('an overlay cannot smuggle a boot-internal secret into the probe', async () => {
    const { BOOT_INTERNAL_SECRET_ENV_KEYS } = await import(
      '../../../utils/child-process-environment.js'
    );
    const overlay = Object.fromEntries(
      BOOT_INTERNAL_SECRET_ENV_KEYS.map((key) => [key, 'leaked-secret']),
    );
    const env = await probedEnv({ ...overlay, CODEX_HOME: '/overlay-home' });
    // The overlay did reach the probe, so its absence below is the scrub.
    expect(env.CODEX_HOME).toBe('/overlay-home');
    for (const key of BOOT_INTERNAL_SECRET_ENV_KEYS) {
      expect(env[key]).toBeUndefined();
    }
  });

  test('an overlay cannot replace the Station-owned TMPDIR', async () => {
    const baseline = await probedEnv();
    const env = await probedEnv({ TMPDIR: '/elsewhere' });
    expect(env.TMPDIR).toBe(baseline.TMPDIR);
    expect(env.TMPDIR).not.toBe('/elsewhere');
  });
});

describe('detect-only readiness on a POSIX host', () => {
  beforeEach(() => {
    vi.resetModules();
    platformMock.mockReturnValue('darwin');
    existsSyncMock.mockReset().mockImplementation(() => false);
    execFileMock.mockReset();
    vi.unstubAllEnvs();
    // Test runs keep Station's search to the PATH; here the rest of it is the point.
    vi.stubEnv('STATION_DISABLE_LOGIN_PATH_RESOLVE', '0');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // The login-shell capture is a child process on POSIX only, so a host that
  // does not mock the platform cannot show this regression.
  test('a turned-off engine is found by its absolute path and by the process PATH without starting a login shell', async () => {
    vi.stubEnv('PATH', '/usr/bin');
    resolveLoginPathWith('/opt/nix/bin');
    existsSyncMock.mockImplementation(
      (candidate) =>
        candidate === '/opt/engines/agent' || candidate === '/usr/bin/agent',
    );
    const { buildCliRuntimePrerequisites } = await import('../cli-auth.js');
    const read = (command: string) =>
      buildCliRuntimePrerequisites({
        command,
        displayName: 'Agent',
        versionArgs: ['--version'],
        installStep: 'Install it.',
        authStep: 'Sign in.',
        detectOnly: true,
      });

    const absolute = await read('/opt/engines/agent');
    const relative = await read('agent');
    for (const rows of [absolute, relative])
      expect(rows.find((row) => row.id.endsWith('-cli'))?.status).toBe(
        'installed',
      );
    expect(execFileMock).not.toHaveBeenCalled();
  });

  test('a detect-only read never reaches a program found only through the login shell, and a full read still starts the capture', async () => {
    vi.stubEnv('PATH', '/usr/bin');
    resolveLoginPathWith('/opt/nix/bin');
    existsSyncMock.mockImplementation(
      (candidate) => candidate === '/opt/nix/bin/agent',
    );
    const { buildCliRuntimePrerequisites } = await import('../cli-auth.js');
    const input = {
      command: 'agent',
      displayName: 'Agent',
      versionArgs: ['--version'],
      installStep: 'Install it.',
      authStep: 'Sign in.',
    };

    const detected = await buildCliRuntimePrerequisites({
      ...input,
      detectOnly: true,
    });
    expect(detected[0]?.status).toBe('missing');
    expect(execFileMock).not.toHaveBeenCalled();

    await buildCliRuntimePrerequisites(input);
    expect(execFileMock).toHaveBeenCalled();
  });
});

test('the saved Path of Windows is read with its own reg, by its fixed place and with only what it needs', async () => {
  vi.resetModules();
  platformMock.mockReturnValue('win32');
  vi.stubEnv('SystemRoot', 'C:\\Windows');
  vi.stubEnv('STATION_FIXTURE_TOKEN', 'fixture-secret');
  execFileMock.mockReset().mockImplementation((_file, _args, _opts, done) => {
    done(null, { stdout: '    Path    REG_SZ    C:\\Saved\r\n', stderr: '' });
  });
  try {
    vi.stubEnv('PATH', 'C:\\Process');
    vi.stubEnv('STATION_DISABLE_LOGIN_PATH_RESOLVE', '0');
    const { recaptureLoginShellPath, resolveAugmentedPath } = await import(
      '../cli-auth.js'
    );
    const refreshed = await recaptureLoginShellPath(undefined, { fresh: true });
    expect(refreshed).toBe(true);
    expect(await resolveAugmentedPath()).toContain('C:\\Saved');
    const asked = execFileMock.mock.calls.filter(([, args]) =>
      args.includes('query'),
    );
    expect(asked.length).toBeGreaterThan(0);
    for (const [file, , { env }] of asked) {
      expect(file).toBe('C:\\Windows\\System32\\reg.exe');
      expect(env.SystemRoot).toBe('C:\\Windows');
      expect(env).not.toHaveProperty('STATION_FIXTURE_TOKEN');
      expect(env).not.toHaveProperty('PATH');
    }
  } finally {
    execFileMock.mockReset();
    platformMock.mockReturnValue('darwin');
    vi.unstubAllEnvs();
  }
});
