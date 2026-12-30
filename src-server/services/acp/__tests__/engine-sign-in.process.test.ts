/**
 * Engine sign-in against a real engine process: the fake ACP agent (the ACP
 * SDK's agent side) behind a stub program with the engine's name, so the
 * built-in descriptor for that engine applies exactly as in production.
 */
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ACPConnectionConfig } from '@kontourai/station-contracts/acp';
import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { AcpAdapter } from '../../../providers/adapters/acp-adapter.js';
import { BUILTIN_ACP_ENGINES } from '../../../providers/llm/builtin-acp-engines.js';
import {
  clearAll,
  registerACPConnectionRegistryProvider,
} from '../../../providers/registries/registry.js';
import { installManagedEngineLimits } from '../../../security/managed-engine-limits.js';
import { ACPProbe } from '../acp-probe.js';
import { ACPProcess } from '../acp-process.js';
import {
  engineSignInStatus,
  resetEngineAuthStatus,
} from '../engine-auth-status.js';
import {
  EngineCredentials,
  registerEngineCredentials,
} from '../engine-credentials.js';
import {
  ENGINE_SIGN_IN_TERMINAL_PROJECT,
  ENGINE_SIGN_IN_TERMINAL_SCOPE,
  EngineSignInService,
  type SignInTerminalHost,
} from '../engine-sign-in.js';

const FAKE_AGENT = fileURLToPath(
  new URL(
    '../../../providers/__tests__/fixtures/fake-acp-agent.mjs',
    import.meta.url,
  ),
);
const PROFILES = fileURLToPath(
  new URL(
    '../../../providers/__tests__/fixtures/acp-engine-profiles/',
    import.meta.url,
  ),
);
const posix = process.platform !== 'win32';
const makeTempDir = trackTempDirs();
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

beforeEach(() => {
  registerACPConnectionRegistryProvider(
    { listAvailable: () => BUILTIN_ACP_ENGINES.map((entry) => ({ ...entry })) },
    'builtin-acp-connections',
    true,
  );
});
afterEach(() => {
  clearAll();
  resetEngineAuthStatus();
  registerEngineCredentials(null);
  installManagedEngineLimits(null);
  vi.unstubAllEnvs();
});

/** A program named like the engine that runs the fake agent with a profile. */
function engineProgram(
  program: string,
  profile: string,
  extra: string[] = [],
): { command: string; record: () => Array<Record<string, unknown>> } {
  const dir = makeTempDir('station-sign-in-engine-');
  const record = join(dir, 'record.jsonl');
  writeFileSync(record, '');
  const command = join(dir, program);
  const quoted = [
    process.execPath,
    FAKE_AGENT,
    '--engine-profile',
    join(PROFILES, profile),
    '--record',
    record,
    ...extra,
  ]
    .map((part) => `'${part.replaceAll("'", `'\\''`)}'`)
    .join(' ');
  writeFileSync(command, `#!/bin/sh\nexec ${quoted} "$@"\n`);
  chmodSync(command, 0o755);
  return {
    command,
    record: () =>
      readFileSync(record, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
}

function connection(id: string, command: string): ACPConnectionConfig {
  return { id, name: id, command, args: [], enabled: true };
}

type OpenedTerminal = Parameters<SignInTerminalHost['open']>[0] & {
  terminalId: string;
};

/** A terminal host that records what it was asked to run. */
function recordingTerminal() {
  const opened: OpenedTerminal[] = [];
  const exits = new Map<string, (exit: { exitCode: number | null }) => void>();
  let next = 0;
  const host: SignInTerminalHost = {
    open: async (input) => {
      const terminalId = `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`;
      opened.push({ ...input, terminalId });
      return {
        terminalId,
        exited: new Promise((resolve) => exits.set(terminalId, resolve)),
      };
    },
    close: async () => undefined,
  };
  return {
    host,
    opened,
    exit: async (input: OpenedTerminal, exitCode: number) => {
      exits.get(input.terminalId)?.({ exitCode });
      // The exit is observed through the session's promise.
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

async function settle(service: EngineSignInService, connectionId: string) {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const attempt = service.attempt(connectionId);
    if (attempt && attempt.state !== 'running') return attempt;
    if (Date.now() > deadline) throw new Error('sign-in did not finish');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe.runIf(posix)('engine sign-in through a live handshake', () => {
  test('a reviewed device login uses CLI argv and requires the engine’s status confirmation after exit', async () => {
    const grok = engineProgram('grok', 'factory-droid.json');
    const original = readFileSync(grok.command, 'utf8');
    const marker = join(grok.command, '..', 'signed-in');
    writeFileSync(
      grok.command,
      `#!/bin/sh\nif [ "$1" = login ] && [ "$2" = --help ]; then printf '%s\\n' --device-auth; exit 0; fi\nif [ "$1" = --help ]; then echo '  logout  Sign out and clear cached credentials'; exit 0; fi\nif [ "$1" = models ]; then if [ -f "${marker}" ]; then printf 'You are logged in with grok.com.\\n'; else printf 'You are not authenticated.\\n'; fi; exit 0; fi\n${original.slice(original.indexOf('\n') + 1)}`,
    );
    const terminal = recordingTerminal();
    const service = new EngineSignInService({
      terminal: terminal.host,
    });
    const config = {
      ...connection('grok-build', grok.command),
      args: ['agent', 'stdio'],
    };
    await service.refreshMethods(config);
    expect(service.methodsView(config).methods?.[0]).toMatchObject({
      id: 'station:device-login',
      kind: 'terminal',
    });
    await service.startTerminal(config, 'station:device-login');
    expect(terminal.opened[0].launch.args).toEqual(['login', '--device-auth']);
    await terminal.exit(terminal.opened[0], 0);
    await expect.poll(() => service.attempt(config.id)?.state).toBe('failed');
    await service.startTerminal(config, 'station:device-login');
    writeFileSync(marker, 'signed in');
    await service.refreshMethods(config);
    await terminal.exit(terminal.opened[1], 0);
    await expect
      .poll(() => service.attempt(config.id)?.state)
      .toBe('succeeded');
    await service.startTerminal(config, 'station:cli-sign-out', true);
    expect(terminal.opened[2].launch.args).toEqual(['logout']);
    rmSync(marker);
    await terminal.exit(terminal.opened[2], 0);
    expect(await settle(service, config.id)).toMatchObject({
      operation: 'sign-out',
      state: 'succeeded',
    });
    await service.dispose();
  });

  test('switches a shared CLI account only after confirmed sign-out', async () => {
    const kiro = engineProgram('kiro-cli', 'factory-droid.json');
    const original = readFileSync(kiro.command, 'utf8');
    const stateFile = join(kiro.command, '..', 'account-state');
    writeFileSync(stateFile, 'Builder ID');
    writeFileSync(
      kiro.command,
      `#!/bin/sh\nif [ "$1" = login ] && [ "$2" = --help ]; then printf '%s\\n' --use-device-flow --social; exit 0; fi\nif [ "$1" = --help ]; then echo '  logout  Log out of Kiro'; exit 0; fi\nif [ "$1" = whoami ]; then account=$(cat '${stateFile}'); if [ -n "$account" ]; then echo "Logged in with $account"; else echo 'Not logged in'; fi; exit 0; fi\n${original.slice(original.indexOf('\n') + 1)}`,
    );
    const terminal = recordingTerminal();
    const onSignedIn = vi.fn();
    const service = new EngineSignInService({
      terminal: terminal.host,
      onSignedIn,
    });
    const cli = {
      ...connection('kiro', kiro.command),
      args: ['acp', '--agent-engine', 'v2'],
    };
    const kas = {
      ...connection('kiro-kas', kiro.command),
      args: ['acp', '--agent-engine', 'v3', '--auth-method', 'cli'],
    };
    await service.refreshMethods(cli);
    expect(
      service.methodsView(cli).methods?.map((method) => method.id),
    ).not.toContain('station:cli-sign-out');
    expect((await engineSignInStatus(kas)).state).toBe('authenticated');
    expect(service.methodsView(cli, true).methods).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'station:cli-sign-out',
          operation: 'sign-out',
        }),
        expect.objectContaining({
          id: 'station:google-sign-in',
          name: 'Sign in with Google',
        }),
      ]),
    );
    await expect(
      service.startTerminal(cli, 'station:google-sign-in'),
    ).rejects.toThrow('already signed in');
    expect(terminal.opened).toHaveLength(0);

    await service.startTerminal(cli, 'station:cli-sign-out', true);
    expect(terminal.opened[0].launch.args).toEqual(['logout']);
    await expect(
      service.startTerminal(kas, 'station:device-login'),
    ).rejects.toThrow('signing out of');
    await terminal.exit(terminal.opened[0], 0);
    expect(await settle(service, cli.id)).toMatchObject({
      operation: 'sign-out',
      state: 'failed',
      message: 'The engine did not confirm sign-out.',
    });

    await service.startTerminal(kas, 'station:cli-sign-out', true);
    expect(terminal.opened[1].launch.args).toEqual(['logout']);
    writeFileSync(stateFile, '');
    await terminal.exit(terminal.opened[1], 0);
    expect(await settle(service, kas.id)).toMatchObject({
      operation: 'sign-out',
      state: 'succeeded',
    });

    expect(onSignedIn).not.toHaveBeenCalled();
    expect((await engineSignInStatus(cli)).state).toBe('unauthenticated');
    await service.startTerminal(cli, 'station:google-sign-in');
    expect(terminal.opened[2].launch.args).toEqual([
      'login',
      '--social',
      'google',
      '--use-device-flow',
    ]);
    // The other way to the same account learns where the sign-in runs, and
    // neither refusal disturbs it.
    await expect(
      service.startTerminal(kas, 'station:device-login'),
    ).rejects.toMatchObject({
      status: 409,
      message: `A sign-in for this account is already running at ${cli.name}.`,
      runningAt: { connectionId: cli.id, engineName: cli.name },
    });
    await expect(
      service.startTerminal(cli, 'station:device-login'),
    ).rejects.toMatchObject({
      message: 'A sign-in for this engine is already running.',
      runningAt: undefined,
    });
    expect(service.attempt(cli.id)?.state).toBe('running');
    await terminal.exit(terminal.opened[2], 1);
    expect(await settle(service, cli.id)).toMatchObject({ state: 'failed' });
    await service.startTerminal(cli, 'station:github-sign-in');
    expect(terminal.opened[3].launch.args).toEqual([
      'login',
      '--social',
      'github',
      '--use-device-flow',
    ]);
    writeFileSync(stateFile, 'GitHub');
    await terminal.exit(terminal.opened[3], 0);
    expect(await settle(service, cli.id)).toMatchObject({ state: 'succeeded' });
    expect(onSignedIn).toHaveBeenCalledExactlyOnceWith(cli);
    expect((await engineSignInStatus(kas)).state).toBe('authenticated');
    expect(service.attempt(kas.id)).toBeNull();

    await service.startTerminal(kas, 'station:cli-sign-out', true);
    expect(terminal.opened[4].launch.args).toEqual(['logout']);
    writeFileSync(stateFile, '');
    await terminal.exit(terminal.opened[4], 0);
    expect(await settle(service, kas.id)).toMatchObject({
      operation: 'sign-out',
      state: 'succeeded',
    });
    expect(service.attempt(cli.id)).toBeNull();
    expect(onSignedIn).toHaveBeenCalledTimes(1);
    await service.dispose();
  });

  test('the handshake offers terminal sign-in and lists methods minus hidden ones', async () => {
    const droid = engineProgram('droid', 'factory-droid.json');
    const service = new EngineSignInService({ terminal: null });
    const config = connection('droid', droid.command);
    await service.refreshMethods(config);
    expect(droid.record()[0]).toEqual({
      method: 'initialize',
      clientAuth: { terminal: true },
    });
    // factory-api-key is hidden by the descriptor: the key field replaces it.
    expect(service.methodsView(config).methods).toEqual([
      { id: 'device-pairing', name: 'Pair this device', kind: 'agent' },
    ]);
  });

  test.each([true, false])(
    'Antigravity terminal sign-in follows the managed profile opt-in (%s)',
    async (enabled) => {
      const home = makeTempDir('station-agy-sign-in-home-');
      const profile = join(home, 'engine-profiles', 'antigravity');
      mkdirSync(profile, { recursive: true, mode: 0o700 });
      vi.stubEnv('STATION_HOME', home);
      vi.stubEnv('GEMINI_HOME', enabled ? '' : profile);
      const geminiHome = enabled ? profile : '';
      const policy = parseManagedPolicyDocument({
        schemaVersion: 1,
        organization: 'Acme',
        limits: {
          engines: {
            instances: {
              acp: { locked: true, environment: { GEMINI_HOME: geminiHome } },
            },
          },
        },
      });
      if (!policy.ok) throw new Error(JSON.stringify(policy.problems));
      installManagedEngineLimits({
        document: policy.document,
        summary: summarizeManagedPolicy(policy.document),
      });
      const data = JSON.parse(
        readFileSync(join(PROFILES, 'antigravity.json'), 'utf8'),
      );
      data.initialize.authMethods = [
        {
          id: 'terminal-login',
          name: 'Terminal login',
          type: 'terminal',
          args: ['--login'],
        },
      ];
      const fixture = join(home, 'antigravity-fixture.json');
      writeFileSync(fixture, JSON.stringify(data));
      const agy = engineProgram('agy', relative(PROFILES, fixture));
      const terminal = recordingTerminal();
      const service = new EngineSignInService({ terminal: terminal.host });
      const args = ['acp', '--process-per-session'];
      await service.startTerminal(
        { ...connection('antigravity', agy.command), args },
        'terminal-login',
      );
      const [opened] = terminal.opened;
      expect(opened.launch.args).toEqual([
        ...args,
        ...(enabled
          ? [
              `--gemini-dir=${realpathSync(profile)}`,
              '--app-data-dir=antigravity-acp',
            ]
          : []),
        '--login',
      ]);
      expect(opened.launch.env.GEMINI_HOME).toBe(geminiHome);
      await terminal.exit(opened, 0);
    },
  );

  test('a terminal method runs the engine program with only the handshake args', async () => {
    const pi = engineProgram('pi-acp', 'pi-acp.json');
    const terminal = recordingTerminal();
    const service = new EngineSignInService({ terminal: terminal.host });
    const config = { ...connection('pi', pi.command), args: ['--from-config'] };
    const attempt = await service.startTerminal(config, 'pi_terminal_login');
    expect(terminal.opened).toHaveLength(1);
    const [opened] = terminal.opened;
    expect(opened.launch.file).toBe(pi.command);
    // The protocol: the configured invocation plus the method's args.
    expect(opened.launch.args).toEqual(['--from-config', '--terminal-login']);
    // A client attaches by the session id, under the sign-in scope.
    expect(attempt).toMatchObject({
      kind: 'terminal',
      state: 'running',
      terminal: {
        projectSlug: ENGINE_SIGN_IN_TERMINAL_PROJECT,
        ...ENGINE_SIGN_IN_TERMINAL_SCOPE,
        terminalId: opened.terminalId,
      },
    });
    // The descriptor's terms note reaches the method it names.
    expect(service.methodsView(config).methods?.[0]).toMatchObject({
      id: 'pi_terminal_login',
      kind: 'terminal',
      termsNotice: { provider: 'Anthropic' },
    });

    await terminal.exit(opened, 0);
    expect(service.attempt('pi')?.state).toBe('succeeded');
    expect(await engineSignInStatus(config)).toMatchObject({
      state: 'authenticated',
      source: 'sign-in',
    });
  });

  test.each([
    ['cancel', (s: EngineSignInService) => s.cancel('pi')],
    ['forget', (s: EngineSignInService) => s.forget('pi')],
    ['dispose', (s: EngineSignInService) => s.dispose()],
  ] as const)(
    '%s closes a terminal whose opening is still pending',
    async (_how, end) => {
      const pi = engineProgram('pi-acp', 'pi-acp.json');
      const terminal = recordingTerminal();
      let finishOpen!: (
        opened: Awaited<ReturnType<SignInTerminalHost['open']>>,
      ) => void;
      let opening!: () => void;
      const opened = new Promise<void>((resolve) => {
        opening = resolve;
      });
      const close = vi.fn(async () => undefined);
      terminal.host.close = close;
      terminal.host.open = (input) => {
        terminal.opened.push({ ...input, terminalId: 'pending-session' });
        opening();
        return new Promise((resolve) => {
          finishOpen = resolve;
        });
      };
      const service = new EngineSignInService({ terminal: terminal.host });
      const started = service.startTerminal(
        connection('pi', pi.command),
        'pi_terminal_login',
      );
      await opened;
      end(service);
      const input = terminal.opened[0];
      let exited!: (exit: { exitCode: number | null }) => void;
      finishOpen({
        terminalId: input.terminalId,
        exited: new Promise((resolve) => {
          exited = resolve;
        }),
      });
      expect(await started).toMatchObject({ state: 'cancelled' });
      expect(close).toHaveBeenCalledExactlyOnceWith(input.terminalId);
      exited({ exitCode: 0 });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(
        (await engineSignInStatus(connection('pi', pi.command))).state,
      ).toBe('unknown');
    },
  );

  test.each([
    ['cancel', (s: EngineSignInService) => s.cancel('pi')],
    ['forget', (s: EngineSignInService) => s.forget('pi')],
    ['dispose', (s: EngineSignInService) => s.dispose()],
  ] as const)(
    '%s prevents a pending handshake from starting a login or restoring methods',
    async (_how, end) => {
      const pi = engineProgram('pi-acp', 'pi-acp.json');
      const terminal = recordingTerminal();
      let releaseStart!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseStart = resolve;
      });
      let initialized!: () => void;
      const ready = new Promise<void>((resolve) => {
        initialized = resolve;
      });
      const processes: ACPProcess[] = [];
      const service = new EngineSignInService({
        terminal: terminal.host,
        processFactory: (options) => {
          const process = new ACPProcess(options);
          processes.push(process);
          const start = process.start.bind(process);
          vi.spyOn(process, 'start').mockImplementation(async () => {
            const result = await start();
            initialized();
            await gate;
            return result;
          });
          return process;
        },
      });
      const config = connection('pi', pi.command);
      const started = service.startTerminal(config, 'pi_terminal_login');
      const settled = started.then(
        () => ({ ok: true }),
        (error: unknown) => ({ ok: false, error }),
      );
      try {
        await ready;
        end(service);
        releaseStart();
        expect(await settled).toMatchObject({
          ok: false,
          error: expect.objectContaining({
            message: expect.stringContaining(
              'cancelled or its connection changed',
            ),
          }),
        });
        expect(terminal.opened).toEqual([]);
        expect(service.methodsView(config)).toEqual({});
        expect(service.attempt('pi')).toBeNull();
        expect((await engineSignInStatus(config)).state).toBe('unknown');
      } finally {
        releaseStart();
        service.dispose();
        await settled;
        await Promise.all(processes.map((process) => process.destroy()));
      }
    },
  );

  test('a terminal result cannot establish sign-in after another invocation replaces its generation', async () => {
    const pi = engineProgram('pi-acp', 'pi-acp.json');
    const terminal = recordingTerminal();
    const service = new EngineSignInService({ terminal: terminal.host });
    const config = connection('pi', pi.command);
    await service.startTerminal(config, 'pi_terminal_login');
    await service.refreshMethods({ ...config, args: ['--other-profile'] });
    await terminal.exit(terminal.opened[0], 0);
    expect(service.attempt('pi')?.state).toBe('cancelled');
    expect((await engineSignInStatus(config)).state).toBe('unknown');
  });

  test('a terminal sign-in that exits non-zero fails and claims nothing', async () => {
    const pi = engineProgram('pi-acp', 'pi-acp.json');
    const terminal = recordingTerminal();
    const service = new EngineSignInService({ terminal: terminal.host });
    const config = connection('pi', pi.command);
    await service.startTerminal(config, 'pi_terminal_login');
    await terminal.exit(terminal.opened[0], 1);
    expect(service.attempt('pi')).toMatchObject({ state: 'failed' });
    expect((await engineSignInStatus(config)).state).toBe('unknown');
  });

  test('a method the handshake did not advertise, or a non-terminal one, never opens a terminal', async () => {
    const droid = engineProgram('droid', 'factory-droid.json');
    const terminal = recordingTerminal();
    const service = new EngineSignInService({ terminal: terminal.host });
    const config = connection('droid', droid.command);
    await expect(
      service.startTerminal(config, 'pi_terminal_login'),
    ).rejects.toThrow('does not offer');
    await expect(
      service.startTerminal(config, 'device-pairing'),
    ).rejects.toThrow('does not run in a terminal');
    await expect(
      service.startTerminal(config, 'factory-api-key'),
    ).rejects.toThrow('does not offer');
    expect(terminal.opened).toEqual([]);
  });

  test('an agent method is passed to authenticate and its printed link is shown', async () => {
    const droid = engineProgram('droid', 'factory-droid.json', [
      '--authenticate-stderr',
      'Open https://app.factory.ai/device?code=ABCD-1234 to pair. Your code: ABCD-1234',
      '--authenticate-delay-ms',
      '300',
    ]);
    const onSignedIn = vi.fn();
    const service = new EngineSignInService({ terminal: null, onSignedIn });
    const config = connection('droid', droid.command);
    const started = await service.startAgent(config, 'device-pairing');
    expect(started).toMatchObject({ kind: 'agent', state: 'running' });
    const finished = await settle(service, 'droid');
    expect(finished.state).toBe('succeeded');
    expect(finished.links).toEqual([
      'https://app.factory.ai/device?code=ABCD-1234',
    ]);
    expect(droid.record()).toContainEqual({
      method: 'authenticate',
      methodId: 'device-pairing',
    });
    expect(onSignedIn).toHaveBeenCalledExactlyOnceWith(config);
    expect(await engineSignInStatus(config)).toMatchObject({
      state: 'authenticated',
      source: 'sign-in',
    });
  });

  test.each([
    ['cancel', (s: EngineSignInService) => s.cancel('droid')],
    ['forget', (s: EngineSignInService) => s.forget('droid')],
    ['dispose', (s: EngineSignInService) => s.dispose()],
  ] as const)(
    '%s during agent initialization never dispatches authenticate',
    async (_how, end) => {
      const droid = engineProgram('droid', 'factory-droid.json');
      let releaseStart!: () => void;
      const startGate = new Promise<void>((resolve) => {
        releaseStart = resolve;
      });
      let initialized!: () => void;
      const ready = new Promise<void>((resolve) => {
        initialized = resolve;
      });
      let releaseDestroy!: () => void;
      const destroyGate = new Promise<void>((resolve) => {
        releaseDestroy = resolve;
      });
      const processes: ACPProcess[] = [];
      const service = new EngineSignInService({
        terminal: null,
        processFactory: (options) => {
          const process = new ACPProcess(options);
          processes.push(process);
          // Discovery completes normally; hold only the sign-in's process.
          if (processes.length === 2) {
            const start = process.start.bind(process);
            vi.spyOn(process, 'start').mockImplementation(async () => {
              const result = await start();
              initialized();
              await startGate;
              return result;
            });
            const destroy = process.destroy.bind(process);
            vi.spyOn(process, 'destroy').mockImplementation(async () => {
              await destroyGate;
              await destroy();
            });
          }
          return process;
        },
      });
      const config = connection('droid', droid.command);
      try {
        await service.startAgent(config, 'device-pairing');
        await ready;
        const authenticate = vi.spyOn(processes[1], 'authenticate');
        end(service);
        releaseStart();
        // Let the service continuation resume while cleanup remains pending.
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(authenticate).not.toHaveBeenCalled();
        expect(
          droid.record().some((entry) => entry.method === 'authenticate'),
        ).toBe(false);
        expect((await engineSignInStatus(config)).state).toBe('unknown');
      } finally {
        releaseStart();
        releaseDestroy();
        service.dispose();
        await Promise.all(processes.map((process) => process.destroy()));
      }
    },
  );

  test('a refused authenticate fails with the engine reason and claims nothing', async () => {
    const droid = engineProgram('droid', 'factory-droid.json', [
      '--authenticate-fail',
    ]);
    const onSignedIn = vi.fn();
    const service = new EngineSignInService({ terminal: null, onSignedIn });
    const config = connection('droid', droid.command);
    await service.startAgent(config, 'device-pairing');
    const finished = await settle(service, 'droid');
    expect(finished.state).toBe('failed');
    expect(finished.message).toContain('Pairing was declined');
    expect(onSignedIn).not.toHaveBeenCalled();
    expect((await engineSignInStatus(config)).state).toBe('unknown');
  });

  test('an authenticate that never finishes times out', async () => {
    const droid = engineProgram('droid', 'factory-droid.json', [
      '--authenticate-delay-ms',
      '60000',
    ]);
    const service = new EngineSignInService({
      terminal: null,
      timeouts: { agent: 300 },
    });
    await service.startAgent(
      connection('droid', droid.command),
      'device-pairing',
    );
    expect((await settle(service, 'droid')).state).toBe('timed-out');
  });

  test.each([
    ['cancel', (s: EngineSignInService) => s.cancel('droid')],
    ['forget', (s: EngineSignInService) => s.forget('droid')],
    ['dispose', (s: EngineSignInService) => s.dispose()],
  ] as const)('%s ends a running sign-in', async (how, end) => {
    const droid = engineProgram('droid', 'factory-droid.json', [
      '--authenticate-delay-ms',
      '60000',
    ]);
    const service = new EngineSignInService({ terminal: null });
    await service.startAgent(
      connection('droid', droid.command),
      'device-pairing',
    );
    expect(service.attempt('droid')?.state).toBe('running');
    end(service);
    if (how === 'forget') {
      expect(service.attempt('droid')).toBeNull();
      // Another start is not refused as "already running".
      await service.startAgent(
        connection('droid', droid.command),
        'device-pairing',
      );
      service.dispose();
      return;
    }
    expect((await settle(service, 'droid')).state).toBe('cancelled');
  });

  test('a terminal method is never passed to authenticate', async () => {
    const pi = engineProgram('pi-acp', 'pi-acp.json');
    const service = new EngineSignInService({ terminal: null });
    await expect(
      service.startAgent(connection('pi', pi.command), 'pi_terminal_login'),
    ).rejects.toThrow('runs in a terminal');
    expect(pi.record().some((entry) => entry.method === 'authenticate')).toBe(
      false,
    );
  });

  test('an engine refusal at the probe is recorded as signed out', async () => {
    const droid = engineProgram('droid', 'factory-droid.json', [
      '--fail',
      'auth-required-on-session-new',
    ]);
    const config = connection('droid', droid.command);
    const probe = new ACPProbe(
      config,
      quiet,
      makeTempDir('station-sign-in-home-'),
    );
    try {
      await probe.probe('request').catch(() => undefined);
      expect(await engineSignInStatus(config)).toMatchObject({
        state: 'unauthenticated',
        source: 'refusal',
      });
      // Said as what it is, so a surface can offer the sign-in.
      expect(probe.lastError?.code).toBe('engine-sign-in-required');
    } finally {
      await probe.dispose();
    }
  });
});

describe.runIf(posix)('a stored key reaches only its own connection', () => {
  test('the session launch and the probe give the key to that connection alone', async () => {
    const home = makeTempDir('station-sign-in-keys-');
    const credentials = new EngineCredentials(home);
    registerEngineCredentials(credentials);
    const withKey = engineProgram('droid', 'factory-droid.json', [
      '--record-env',
      'FACTORY_API_KEY',
    ]);
    const withoutKey = engineProgram('droid', 'factory-droid.json', [
      '--record-env',
      'FACTORY_API_KEY',
    ]);
    const keyed = connection('droid-keyed', withKey.command);
    const plain = connection('droid-plain', withoutKey.command);
    await credentials.set(keyed.id, 'FACTORY_API_KEY', 'fk-secret-1', [
      'FACTORY_API_KEY',
    ]);
    const previous = process.env.FACTORY_API_KEY;
    delete process.env.FACTORY_API_KEY;
    const adapter = new AcpAdapter({
      getConnections: async () => [keyed, plain],
      logger: quiet,
    });
    try {
      for (const config of [keyed, plain])
        await adapter.startSession({
          provider: 'acp',
          threadId: `thread-${config.id}`,
          cwd: makeTempDir('station-sign-in-cwd-'),
          confinement: 'workspace',
          metadata: { connectionId: config.id },
        } as never);
      expect(withKey.record()[0]).toEqual({
        env: 'FACTORY_API_KEY',
        value: 'fk-secret-1',
      });
      expect(withoutKey.record()[0]).toEqual({
        env: 'FACTORY_API_KEY',
        value: null,
      });

      const probe = new ACPProbe(keyed, quiet, home);
      try {
        await probe.probe('request').catch(() => undefined);
      } finally {
        await probe.dispose();
      }
      const launches = withKey
        .record()
        .filter((entry) => entry.env === 'FACTORY_API_KEY');
      expect(launches).toHaveLength(2);
      expect(launches[1]).toEqual({
        env: 'FACTORY_API_KEY',
        value: 'fk-secret-1',
      });
    } finally {
      await adapter.stopAll();
      if (previous !== undefined) process.env.FACTORY_API_KEY = previous;
    }
  });
});
