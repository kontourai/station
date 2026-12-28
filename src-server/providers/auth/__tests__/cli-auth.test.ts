import { describe, expect, test, vi } from 'vitest';
import { scrubBootInternalSecrets } from '../../../utils/child-process-environment.js';
import {
  buildCliRuntimePrerequisites,
  type CliCommandResult,
  inheritedSpawnEnv,
  parseCliAuthState,
} from '../cli-auth.js';

describe('inheritedSpawnEnv (#4774)', () => {
  // Pinned here, not read from the scrub list: the keys a start's spawn
  // environment must never carry.
  const SCRUBBED = {
    STATION_INTERNAL_API_TOKEN: 'internal-token',
    STATION_UI_BOOTSTRAP_TOKEN: 'bootstrap-token',
    STATION_STDOUT_LOGS: '0',
    NODE_COMPILE_CACHE: '/cache',
    STATION_SUPERVISOR_PID: '1',
    STATION_SUPERVISOR_BIRTH: '2',
    STATION_SUPERVISOR_IPC: '3',
    STATION_SUPERVISOR_GENERATION: '4',
    STATION_SERVICE_MANAGED: '1',
    STATION_SERVICE_LAUNCHER: 'context',
  };
  const ORDINARY = {
    PATH: '/usr/bin',
    HOME: '/home/someone',
    TMPDIR: '/tmp/ambient',
    ANTHROPIC_API_KEY: 'fixture-key',
    ANTHROPIC_AUTH_TOKEN: 'fixture-auth-token',
    CLAUDE_CODE_OAUTH_TOKEN: 'fixture-oauth-token',
    CLAUDE_CONFIG_DIR: '/home/someone/.claude',
  };

  test('removes the boot-internal secrets and supervisor settings, passes every other key through', () => {
    const input = { ...SCRUBBED, ...ORDINARY };
    const env = inheritedSpawnEnv(input);
    for (const key of Object.keys(SCRUBBED))
      expect(env, `${key} must be scrubbed`).not.toHaveProperty(key);
    expect(env).toEqual(ORDINARY);
    // The caller's object is left as it was.
    expect(input).toEqual({ ...SCRUBBED, ...ORDINARY });
  });

  test("scrubs exactly what the start-side spawn environment's scrub does", () => {
    const input = { ...SCRUBBED, ...ORDINARY };
    expect(inheritedSpawnEnv(input)).toEqual(scrubBootInternalSecrets(input));
  });
});

describe('parseCliAuthState', () => {
  test('treats explicit login-required output as unauthenticated', () => {
    const result: CliCommandResult = {
      stdout: '',
      stderr: 'Not logged in. Run codex login.',
      code: 1,
    };

    expect(parseCliAuthState(result, 'codex')).toBe('unauthenticated');
  });

  test('treats json auth markers as authenticated', () => {
    const result: CliCommandResult = {
      stdout: JSON.stringify({ authenticated: true }),
      stderr: '',
      code: 0,
    };

    expect(parseCliAuthState(result, 'claude')).toBe('authenticated');
  });

  test('treats zero exit code without markers as authenticated', () => {
    const result: CliCommandResult = {
      stdout: 'Logged in',
      stderr: '',
      code: 0,
    };

    expect(parseCliAuthState(result, 'claude')).toBe('authenticated');
  });

  test('falls back to unknown for inconclusive failures', () => {
    const result: CliCommandResult = {
      stdout: '',
      stderr: 'something unexpected happened',
      code: 1,
    };

    expect(parseCliAuthState(result, 'claude')).toBe('unknown');
  });
});

describe('buildCliRuntimePrerequisites', () => {
  const findInstalledTestBinary = (command: string) => `/test/bin/${command}`;

  test.each([true, false])(
    'reports an absolute program override on the original CLI prerequisite (found: %s)',
    async (found) => {
      const binaryPath = found
        ? process.execPath
        : `${process.execPath}.missing`;
      const [program] = await buildCliRuntimePrerequisites({
        command: 'codex',
        binaryPath,
        programSource: 'connection',
        displayName: 'Codex',
        versionArgs: ['--version'],
        installStep: 'Install Codex.',
        authStep: 'Log in.',
        detectOnly: true,
      });
      expect(program).toMatchObject({
        id: 'codex-cli',
        status: found ? 'installed' : 'missing',
        source: 'connection-override',
        description: expect.stringContaining('program set for this engine'),
        ...(found ? { found: true, programPath: binaryPath } : {}),
      });
      if (!found) expect(program.found).toBeUndefined();
    },
  );

  test('runs independent version and auth probes concurrently', async () => {
    const resolvers: Array<(result: CliCommandResult) => void> = [];
    const calls: string[][] = [];
    const pending = buildCliRuntimePrerequisites({
      command: 'node',
      displayName: 'Test CLI',
      versionArgs: ['--version'],
      authArgs: ['login', 'status'],
      installStep: 'Install it.',
      authStep: 'Log in.',
      findBinary: findInstalledTestBinary,
      runCommand: async (_command, args) => {
        calls.push(args);
        return new Promise((resolve) => resolvers.push(resolve));
      },
    });

    expect(calls).toEqual([['--version'], ['login', 'status']]);
    expect(resolvers).toHaveLength(2);
    for (const resolve of resolvers) {
      resolve({ stdout: 'ok', stderr: '', code: 0 });
    }

    await expect(pending).resolves.toEqual([
      expect.objectContaining({ id: 'node-cli', status: 'installed' }),
      expect.objectContaining({ id: 'node-auth', status: 'installed' }),
    ]);
  });

  test('login descriptions name observed credential presence, not a live session', async () => {
    const authenticated = await buildCliRuntimePrerequisites({
      command: 'claude',
      displayName: 'Claude',
      versionArgs: ['--version'],
      authArgs: ['login', 'status'],
      installStep: 'Install it.',
      authStep: 'Log in.',
      findBinary: findInstalledTestBinary,
      detectAuthState: async () => 'authenticated',
      runCommand: async () => ({ stdout: 'ok', stderr: '', code: 0 }),
    });
    const missing = await buildCliRuntimePrerequisites({
      command: 'claude',
      displayName: 'Claude',
      versionArgs: ['--version'],
      authArgs: ['login', 'status'],
      installStep: 'Install it.',
      authStep: 'Log in.',
      findBinary: findInstalledTestBinary,
      detectAuthState: async () => 'unauthenticated',
      runCommand: async () => ({ stdout: 'ok', stderr: '', code: 0 }),
    });

    expect(
      authenticated.find((prerequisite) => prerequisite.id === 'claude-auth'),
    ).toMatchObject({
      status: 'installed',
      description: 'Claude CLI credentials are present on this Station.',
    });
    expect(
      missing.find((prerequisite) => prerequisite.id === 'claude-auth'),
    ).toMatchObject({
      status: 'missing',
      description: 'Claude CLI is not authenticated.',
    });
  });

  test('reuses identical version and capability probes', async () => {
    const calls: string[][] = [];
    await buildCliRuntimePrerequisites({
      command: 'node',
      displayName: 'Test CLI',
      versionArgs: ['--version'],
      authArgs: ['--version'],
      installStep: 'Install it.',
      authStep: 'Log in.',
      findBinary: findInstalledTestBinary,
      runCommand: async (_command, args) => {
        calls.push(args);
        return { stdout: 'v1.0.0', stderr: '', code: 0 };
      },
    });

    expect(calls).toEqual([['--version']]);
  });

  test('uses a non-command auth detector and fails closed when inconclusive', async () => {
    const calls: string[][] = [];
    const prerequisites = await buildCliRuntimePrerequisites({
      command: 'node',
      displayName: 'Test CLI',
      versionArgs: ['--version'],
      authArgs: [],
      installStep: 'Install it.',
      authStep: 'Log in.',
      findBinary: findInstalledTestBinary,
      runCommand: async (_command, args) => {
        calls.push(args);
        return { stdout: 'v1.0.0', stderr: '', code: 0 };
      },
      detectAuthState: async () => 'unknown',
    });

    expect(calls).toEqual([['--version']]);
    expect(prerequisites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'node-auth', status: 'error' }),
      ]),
    );
  });

  test('an unverified sign-in stays optional, while a detector that does answer still decides', async () => {
    const build = (state: 'authenticated' | 'unauthenticated' | 'unknown') =>
      buildCliRuntimePrerequisites({
        command: 'node',
        displayName: 'Test CLI',
        versionArgs: ['--version'],
        installStep: 'Install it.',
        authStep: 'Sign in.',
        findBinary: findInstalledTestBinary,
        runCommand: async () => ({ stdout: 'v1.0.0', stderr: '', code: 0 }),
        detectAuthState: async () => state,
        unverifiedAuthDescription: 'Sign-in is not checked.',
      });

    expect(await build('unknown')).toContainEqual(
      expect.objectContaining({
        id: 'node-auth',
        status: 'error',
        category: 'optional',
        description: 'Sign-in is not checked.',
      }),
    );
    expect(await build('authenticated')).toContainEqual(
      expect.objectContaining({
        id: 'node-auth',
        status: 'installed',
        category: 'required',
      }),
    );
    expect(await build('unauthenticated')).toContainEqual(
      expect.objectContaining({
        id: 'node-auth',
        status: 'missing',
        category: 'required',
      }),
    );
  });

  test('records a completed version-probe failure on the CLI prerequisite', async () => {
    const prerequisites = await buildCliRuntimePrerequisites({
      command: 'node',
      displayName: 'Test CLI',
      versionArgs: ['--version'],
      authArgs: ['--version'],
      installStep: 'Install it.',
      authStep: 'Log in.',
      findBinary: findInstalledTestBinary,
      runCommand: async () => ({
        stdout: '',
        stderr: 'launcher failed',
        code: 1,
      }),
    });

    expect(prerequisites).toEqual([
      expect.objectContaining({
        id: 'node-cli',
        status: 'error',
        found: true,
        installGuide: {
          steps: [
            'Run the installed program on the Station computer. Fix any errors and check again.',
          ],
        },
      }),
    ]);
  });

  test('keeps a probe with no result as unverifiable auth evidence', async () => {
    const prerequisites = await buildCliRuntimePrerequisites({
      command: 'node',
      displayName: 'Test CLI',
      versionArgs: ['--version'],
      authArgs: ['--version'],
      installStep: 'Install it.',
      authStep: 'Log in.',
      findBinary: findInstalledTestBinary,
      runCommand: async () => null,
    });

    expect(prerequisites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'node-auth', status: 'error' }),
      ]),
    );
  });

  test('propagates cancellation to every active CLI probe', async () => {
    const controller = new AbortController();
    const observedSignals: AbortSignal[] = [];
    const pending = buildCliRuntimePrerequisites({
      command: 'node',
      displayName: 'Test CLI',
      versionArgs: ['--version'],
      authArgs: ['login', 'status'],
      installStep: 'Install it.',
      authStep: 'Log in.',
      signal: controller.signal,
      findBinary: findInstalledTestBinary,
      runCommand: async (_command, _args, signal) => {
        if (signal) observedSignals.push(signal);
        return new Promise((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          });
        });
      },
    });

    controller.abort(new Error('probe cancelled'));

    await expect(pending).rejects.toThrow('probe cancelled');
    expect(observedSignals).toEqual([controller.signal, controller.signal]);
  });
});

describe('buildCliRuntimePrerequisites detecting only', () => {
  const found = (command: string) => `/test/bin/${command}`;
  const base = {
    command: 'tool',
    displayName: 'Tool',
    versionArgs: ['--version'],
    authArgs: ['login', 'status'],
    installStep: 'Install it.',
    authStep: 'Log in.',
  };

  test('a program found on the path reads as installed and nothing is run', async () => {
    const run = vi.fn(async () => ({ stdout: 'x', stderr: '', code: 0 }));
    const detectAuthState = vi.fn(async () => 'authenticated' as const);
    const rows = await buildCliRuntimePrerequisites({
      ...base,
      findBinary: found,
      runCommand: run,
      // May start the program, so a detect-only read must not call it.
      detectAuthState,
      detectOnly: true,
    });
    expect(run).not.toHaveBeenCalled();
    expect(detectAuthState).not.toHaveBeenCalled();
    expect(rows[0]).toMatchObject({ id: 'tool-cli', status: 'installed' });
    // Without a file-only answer the sign-in row says Station has not asked.
    expect(rows[1]).toMatchObject({ id: 'tool-auth', status: 'error' });
  });

  test('the sign-in row comes from the file-only reader when the adapter has one', async () => {
    const run = vi.fn(async () => ({ stdout: 'x', stderr: '', code: 0 }));
    const rows = await buildCliRuntimePrerequisites({
      ...base,
      findBinary: found,
      runCommand: run,
      detectOnly: true,
      detectAuthStateFromFiles: async () => 'authenticated',
    });
    expect(run).not.toHaveBeenCalled();
    expect(rows[1]).toMatchObject({ id: 'tool-auth', status: 'installed' });
  });

  test('an unknown sign-in while detecting is optional, says Station checks it once the engine is on, and adds no remedy', async () => {
    const rows = await buildCliRuntimePrerequisites({
      ...base,
      findBinary: found,
      detectOnly: true,
      detectAuthStateFromFiles: async () => 'unknown',
      // The full check's wording must not win over the detect-only one.
      unverifiedAuthDescription: 'Tool has no sign-in check Station can run.',
    });
    const login = rows.find((row) => row.id === 'tool-auth');
    expect(login).toMatchObject({
      category: 'optional',
      description:
        'Station checks the Tool sign-in once this engine is turned on.',
    });
    expect(login?.installGuide).toBeUndefined();
    // A required row would block the engine; nothing here does.
    expect(
      rows.filter(
        (row) => row.category === 'required' && row.status !== 'installed',
      ),
    ).toEqual([]);
  });

  test('the full check still owns a required sign-in row for an unknown state', async () => {
    const rows = await buildCliRuntimePrerequisites({
      ...base,
      findBinary: found,
      runCommand: async () => ({ stdout: 'x', stderr: '', code: 0 }),
      detectAuthState: async () => 'unknown',
    });
    expect(rows.find((row) => row.id === 'tool-auth')).toMatchObject({
      category: 'required',
      description: expect.stringMatching(/could not be verified safely/),
    });
  });

  test('a program that says nothing in its time is silent, not broken', async () => {
    const asked = (result: object) =>
      buildCliRuntimePrerequisites({
        ...base,
        findBinary: found,
        runCommand: async () => ({
          stdout: '',
          stderr: '',
          code: 1,
          ...result,
        }),
      });
    expect((await asked({ timedOut: true }))[0]).toMatchObject({
      id: 'tool-cli',
      status: 'error',
      reason: 'timed_out',
      description: expect.stringContaining('did not answer in time'),
    });
    // The same for a program the person chose; its file is there.
    const [chosen] = await buildCliRuntimePrerequisites({
      ...base,
      findBinary: found,
      binaryPath: '/chosen/tool',
      programSource: 'connection',
      runCommand: async () => ({
        stdout: '',
        stderr: '',
        code: 1,
        timedOut: true,
      }),
    });
    expect(chosen).toMatchObject({ status: 'error', reason: 'timed_out' });
    // The control: one that ended with an error still says so.
    const failed = (await asked({}))[0];
    expect(failed.description).toContain('failed to run cleanly');
    expect(failed).not.toHaveProperty('reason');
  });

  test('a sign-in check that says nothing in its time is no sign-in problem', async () => {
    const rows = await buildCliRuntimePrerequisites({
      ...base,
      findBinary: found,
      runCommand: async () => ({ stdout: 'x', stderr: '', code: 0 }),
      detectAuthState: async () => 'silent',
    });
    expect(rows.find((row) => row.id === 'tool-auth')).toMatchObject({
      status: 'error',
      reason: 'timed_out',
      category: 'required',
    });
  });

  test('a program that is not found still reads as missing, and nothing is run', async () => {
    const run = vi.fn(async () => ({ stdout: 'x', stderr: '', code: 0 }));
    const rows = await buildCliRuntimePrerequisites({
      ...base,
      findBinary: () => null,
      runCommand: run,
      detectOnly: true,
    });
    expect(run).not.toHaveBeenCalled();
    expect(rows.map((row) => [row.id, row.status])).toEqual([
      ['tool-cli', 'missing'],
      ['tool-auth', 'missing'],
    ]);
  });

  test('without detectOnly the same inputs run the program, as before', async () => {
    const run = vi.fn(async () => ({ stdout: 'x', stderr: '', code: 0 }));
    await buildCliRuntimePrerequisites({
      ...base,
      findBinary: found,
      runCommand: run,
      detectAuthStateFromFiles: async () => 'unauthenticated',
    });
    expect(run).toHaveBeenCalledTimes(2);
  });
});
