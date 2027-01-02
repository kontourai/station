import { randomUUID } from 'node:crypto';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { GitInstallPlan } from '@kontourai/station-contracts/acp';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { MANAGED_POLICY_ENGINE_REFUSED_CODE } from '@kontourai/station-contracts/managed-policy-codes';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { NodePtyAdapter } from '../../../adapters/node-pty-adapter.js';
import {
  loadOrCreateAgentRegistry,
  materializeEngineAgent,
  registerEngineConnection,
} from '../../../domain/agent-registry.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import {
  clearAll,
  registerACPConnectionRegistryProvider,
} from '../../../providers/registries/registry.js';
import { installManagedEngineLimits } from '../../../security/managed-engine-limits.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import { createInstallerAttempts } from '../../../services/engines/installer-attempts.js';
import { InProcessShellHost } from '../../../services/terminal/shell-host.js';
import { TerminalSessions } from '../../../services/terminal/terminal-sessions.js';
import {
  createEngineSetupActionsRoutes,
  createInstalling,
} from '../engine-setup-actions.js';

const temp = trackTempDirs();
const FIXTURE = '/registry/fixture-engine/install-terminal';
const slow =
  process.platform === 'win32' ? 'Start-Sleep -Seconds 60' : 'sleep 60';
function installPolicy(engines: Record<string, unknown>) {
  const parsed = parseManagedPolicyDocument({
    schemaVersion: 1,
    organization: 'Acme',
    limits: { engines },
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  installManagedEngineLimits({
    document: parsed.document,
    summary: summarizeManagedPolicy(parsed.document),
  });
}
const command =
  process.platform === 'win32'
    ? 'Write-Output engine-installed'
    : "printf 'engine-installed\\n'";
let installCommand = command;
let sessions: TerminalSessions<Request>;
let configLoader: ConfigLoader;
let terminalAllowed = true;
let current = true;
let http = true;
let changed = vi.fn();
let home: string;
function createSessions(at = home) {
  return new TerminalSessions<Request>(
    at,
    new InProcessShellHost(new NodePtyAdapter(), () =>
      process.platform === 'win32' ? 'cmd.exe' : '/bin/sh',
    ),
    {
      authorize: () => current,
      resolveRoot: async () => home,
      legacyProjectSlug: async () => '.engine-install',
    },
  );
}
/** The record and what follows it, as one start of Station has them. */
const installing = (
  more: Partial<Parameters<typeof createInstalling>[0]> = {},
) =>
  createInstalling({
    home,
    terminals: () => sessions,
    serverStart: 'fixture',
    followMs: 20,
    ...more,
  });
function app(
  agent = false,
  extra: Partial<Parameters<typeof createEngineSetupActionsRoutes>[0]> = {},
) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      kind: 'credential',
      credential: 'fixture-owner',
      authority: 'operator-credential',
      source: 'bearer',
    });
    if (agent)
      bindStationControlRequestAuthority(c.req.raw, {
        kind: 'caller',
        boundOperator: true,
        caller: { sessionId: 'fixture', assurance: 'bound' },
      });
    await next();
  });
  app.route(
    '/',
    createEngineSetupActionsRoutes({
      configLoader,
      personalHost: true,
      terminals: () => sessions,
      terminalAllows: () => terminalAllowed,
      operateAllows: () => true,
      installerConfigDirectory: join(home, 'engine-install'),
      current: () => current,
      changed,
      advertisedHttp: () => http,
      installing: installing(),
      reconnect: async () => true,
      ...extra,
    }),
  );
  return app;
}
const send = (router: Hono, method: string, body: object, path = '') =>
  router.request(`/installation${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const record = async (router: Hono) =>
  (await json(await router.request('/installation'))).data;
/** Reads how it stands, and presses Install with that number. */
async function start(
  router: Hono,
  installer = command,
  { id = 'fixture-engine', number }: { id?: string; number?: string } = {},
) {
  return send(router, 'POST', {
    id,
    command: installer,
    number: number ?? (await record(router))?.number ?? 'fixture.1',
  });
}
const stop = async (router: Hono, number?: string) =>
  send(router, 'DELETE', { number: number ?? (await record(router)).number });
/** A cold PowerShell takes longer than the usual second. */
const until = (router: Hono, state: string, more: object = {}) =>
  vi.waitFor(
    async () => {
      const now = await record(router);
      expect(now).toMatchObject({ state, ...more });
      return now;
    },
    { timeout: 25_000, interval: 50 },
  );
const page = async (router: Hono, at = FIXTURE) =>
  (await json(await router.request(at))).data;

beforeEach(async () => {
  home = temp('engine-setup-actions-');
  configLoader = new ConfigLoader({ projectHomeDir: home });
  await loadOrCreateAgentRegistry(configLoader);
  installCommand = command;
  terminalAllowed = true;
  current = true;
  http = true;
  changed = vi.fn();
  registerACPConnectionRegistryProvider(
    {
      listAvailable: () => [
        {
          id: 'fixture-engine',
          name: 'Fixture engine',
          command: 'fixture-engine',
          args: ['acp', '--process-per-session'],
          install: {
            [process.platform]: {
              command: installCommand,
              docsUrl: 'https://example.test/install',
            },
          },
        },
      ],
    },
    'fixture-builtin',
    true,
  );
  sessions = createSessions();
});
afterEach(async () => {
  await sessions.dispose();
  clearAll();
});

vi.setConfig({ testTimeout: 40_000 });

describe('person-owned engine setup actions', () => {
  describe('through a restart of Station', () => {
    const again = () =>
      app(false, { installing: installing({ serverStart: 'again' }) });

    test('what runs is found again, has a new number, and can be stopped', async () => {
      installCommand = slow;
      const before = app();
      await start(before, slow);
      const { number } = await until(before, 'running');
      const router = again();
      expect(await record(router)).toMatchObject({
        state: 'running',
        number: 'again.1',
        tool: { id: 'fixture-engine', name: 'Fixture engine' },
      });
      // Sent before the restart, and arriving now.
      expect((await stop(router, number)).status).toBe(409);
      expect((await start(router, slow, { number })).status).toBe(409);
      expect((await stop(router)).status).toBe(200);
      await until(router, 'ended', { result: { stopped: true } });
      expect((await page(router)).terminal.status).toBe('exited');
    });

    test('what has ended is still answered for, and a late start starts nothing', async () => {
      const before = app();
      const { number } = await record(before);
      await start(before);
      await until(before, 'ended', { result: { exitCode: 0 } });
      const open = vi.spyOn(sessions, 'openInternal');
      const router = again();
      expect(await record(router)).toMatchObject({
        state: 'ended',
        result: { exitCode: 0 },
      });
      const late = await start(router, command, { number });
      expect(late.status).toBe(409);
      expect(await json(late)).toMatchObject({
        code: 'installation-changed',
        record: { state: 'ended', number: 'again.1' },
      });
      expect(open).not.toHaveBeenCalled();
    });
  });

  test('called stopped only when it is: a record can say failed while its process lives', async () => {
    const terminalId = randomUUID();
    const operationId = 'fixture.2';
    let alive = true;
    const retained = {
      projectId: '.engine-install',
      bindingKey: 'install:fixture-engine',
      terminalId,
      operationId,
      status: 'failed',
      exitCode: null,
    };
    sessions = {
      list: async () => [retained],
      listInternal: async () => [{ ...retained, active: alive }],
      readInternal: async () => {
        throw new Error('no journal');
      },
      dispose: async () => undefined,
    } as unknown as TerminalSessions<Request>;
    const router = app();
    expect((await page(router)).terminal.status).toBe('running');
    alive = false;
    expect((await page(router)).terminal.status).toBe('failed');
  });

  test('an installer runs in the system’s own shell, whatever the search path holds', async () => {
    const mine = temp('same-names-');
    for (const name of ['sh', 'powershell.exe'])
      copyFileSync(process.execPath, join(mine, name));
    vi.stubEnv('PATH', `${mine}${delimiter}${process.env.PATH}`);
    try {
      const router = app();
      const open = vi.spyOn(sessions, 'openInternal');
      expect((await start(router)).status).toBe(200);
      await until(router, 'ended', { result: { exitCode: 0 } });
      const file = open.mock.calls[0][1].launch?.file ?? '';
      expect(file.toLowerCase()).toMatch(
        process.platform === 'win32'
          ? /^[a-z]:\\windows\\system32\\windowspowershell\\v1\.0\\powershell\.exe$/
          : /^\/bin\/sh$/,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('the engine is listed while Windows is still asked for App Installer, and only an install asks', async () => {
    installCommand = 'winget install X.Y';
    let answer = (_place: string | null) => {};
    const winget = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          answer = resolve;
        }),
    );
    const open = vi.spyOn(sessions, 'openInternal');
    const router = app(false, { winget });
    expect((await page(router)).command).toBe(installCommand);
    expect(winget).not.toHaveBeenCalled();

    // The press is answered at once; what takes time comes after it.
    const pressed = await start(router, installCommand);
    expect((await json(pressed)).data).toMatchObject({ state: 'preparing' });
    await expect.poll(() => winget.mock.calls.length).toBe(1);
    expect(await page(router)).toMatchObject({
      command: installCommand,
      terminal: null,
    });
    answer(null);
    await until(router, 'ended', {
      result: {
        exitCode: null,
        reason: expect.stringContaining('App Installer'),
      },
    });

    // Stopped while it still looks: found or not, nothing starts.
    await start(router, installCommand);
    await expect.poll(() => winget.mock.calls.length).toBe(2);
    expect((await json(await stop(router))).data.state).toBe('ending');
    answer('C:\\Apps\\winget.exe');
    await until(router, 'ended', { result: { stopped: true } });
    expect((await page(router)).terminal).toBeNull();

    // The next press asks again, and starts what it finds by its full path.
    open.mockClear();
    open.mockRejectedValue(new Error('far enough'));
    await start(router, installCommand);
    await expect.poll(() => winget.mock.calls.length).toBe(3);
    answer('C:\\Apps\\winget.exe');
    await until(router, 'ended', { result: { reason: 'far enough' } });
    expect(open.mock.calls[0][1].launch?.args.at(-1)).toBe(
      "& 'C:\\Apps\\winget.exe' install X.Y",
    );
  });

  test('a reviewed installer runs in a durable terminal, and one number never starts two', async () => {
    const router = app();
    const open = vi.spyOn(sessions, 'openInternal');
    const { number } = await record(router);
    const both = await Promise.all([
      start(router, command, { number }),
      start(router, command, { number }),
    ]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
    const { terminalId } = await until(router, 'ended', {
      result: { exitCode: 0 },
    });
    // The answer was lost, and the browser sends it again.
    expect((await start(router, command, { number })).status).toBe(409);
    expect(open).toHaveBeenCalledTimes(1);
    const { terminal } = await page(router);
    expect(terminal).toMatchObject({
      terminalId,
      status: 'exited',
      exitCode: 0,
    });
    const output = await sessions.readInternal(
      { projectId: terminal.projectId, bindingKey: terminal.bindingKey },
      terminalId,
      0,
    );
    expect(
      output.journal.records.map((entry) => entry.data).join(''),
    ).toContain('engine-installed');
  });

  test('a managed policy that no longer lets an engine install keeps its running installer watchable and stoppable', async () => {
    installCommand = slow;
    const router = app();
    await start(router, slow);
    await until(router, 'running');
    installPolicy({ allowed: ['claude'] });
    try {
      expect(await page(router)).toMatchObject({
        allowed: false,
        canStop: true,
        terminal: { status: 'running' },
      });
      expect((await stop(router)).status).toBe(200);
      // Stopped is not finished: no exit code, and it says it was stopped.
      await until(router, 'ended', {
        result: { exitCode: null, stopped: true },
      });
      const refused = await start(router, slow);
      expect(refused.status).toBe(403);
      expect(await json(refused)).toMatchObject({
        code: MANAGED_POLICY_ENGINE_REFUSED_CODE,
      });
    } finally {
      installManagedEngineLimits(null);
    }
    expect(await page(router)).toMatchObject({
      terminal: { status: 'exited', exitCode: null },
      failure: { kind: 'stopped', exitCode: null },
    });
  });

  describe('Git, a tool beside the engines', () => {
    const path = '/registry/git/install-terminal';
    const git = { id: 'git' };
    const run = (text: string) => async (): Promise<GitInstallPlan> => ({
      how: 'run',
      command: text,
    });

    test('installs through the same record and terminal, and no engine policy stops it', async () => {
      installPolicy({ allowed: ['claude'] });
      try {
        const router = app(false, {
          gitInstall: async () => ({ how: 'run', command, asks: 'linux' }),
        });
        expect(await page(router, path)).toMatchObject({
          name: 'Git',
          command,
          allowed: true,
          terminal: null,
        });
        expect((await start(router, command, git)).status).toBe(200);
        await until(router, 'ended', {
          tool: { id: 'git', name: 'Git' },
          result: { exitCode: 0 },
        });
        expect((await page(router, path)).terminal).toMatchObject({
          bindingKey: 'install:git',
          status: 'exited',
          exitCode: 0,
        });
      } finally {
        installManagedEngineLimits(null);
      }
    });

    test.each<[string, GitInstallPlan]>([
      ['another command', { how: 'run', command: 'another one' }],
      [
        'a command to copy',
        { how: 'copy', command: 'sudo apt-get install git' },
      ],
      ['only a guide', { how: 'guide' }],
    ])(
      'while it runs the plan has become %s: every page still sees it, and can stop it',
      async (_what, later) => {
        const plan: { now: GitInstallPlan } = {
          now: { how: 'run', command: slow },
        };
        const router = app(false, { gitInstall: async () => plan.now });
        await start(router, slow, git);
        await until(router, 'running');
        plan.now = later;
        // Another page has read nothing before this.
        expect(await record(router)).toMatchObject({
          state: 'running',
          tool: { id: 'git', name: 'Git' },
        });
        // Pressing Install there says what runs, not that the plan changed.
        const pressed = await start(router, slow, git);
        expect(await json(pressed)).toMatchObject({
          code: 'installation-running',
          error: 'Git is being installed. Wait for it to finish.',
        });
        expect((await stop(router)).status).toBe(200);
        await until(router, 'ended', { result: { stopped: true } });
      },
    );

    test.skipIf(process.platform === 'win32')(
      'its command finds only the system’s own programs',
      async () => {
        const open = vi.spyOn(sessions, 'openInternal');
        const router = app(false, { gitInstall: run(command) });
        await start(router, command, git);
        await until(router, 'ended');
        expect(open.mock.calls[0]?.[1].launch?.env?.PATH).toBe(
          '/usr/sbin:/usr/bin:/sbin:/bin',
        );
      },
    );

    test('a command for a person to copy never starts here, and an agent starts none', async () => {
      const copy = 'sudo apt-get install -y git';
      const open = vi.spyOn(sessions, 'openInternal');
      const copied = app(false, {
        gitInstall: async () => ({ how: 'copy', command: copy }),
      });
      expect((await copied.request(path)).status).toBe(404);
      expect((await start(copied, copy, git)).status).toBe(404);
      const agent = app(true, { gitInstall: run(command) });
      expect((await start(agent, command, git)).status).toBe(403);
      expect(open).not.toHaveBeenCalled();
    });
  });

  describe('an installer that waits for an answer', () => {
    const asks =
      process.platform === 'win32'
        ? "Write-Output 'Start it now? [y/N]'; Start-Sleep -Seconds 60"
        : "printf 'Start it now? [y/N] '; sleep 60";
    async function endOf(router: Hono) {
      installCommand = asks;
      expect((await start(router, asks)).status).toBe(200);
      return until(router, 'ended');
    }
    const soon = () => createInstallerAttempts({ quietMs: 300, pollMs: 50 });

    test('is stopped, and the read says it asked', async () => {
      const starts = vi.fn(async () => false);
      const router = app(false, {
        installing: installing({ attempts: soon(), starts }),
      });
      // Nobody pressed Stop, and the record says what happened all the same.
      expect((await endOf(router)).result).toMatchObject({
        exitCode: null,
        failure: { kind: 'needs-answer', exitCode: null },
      });
      const data = await page(router, `${FIXTURE}?failureKinds=needs-answer`);
      expect(data.failure).toEqual({ kind: 'needs-answer', exitCode: null });
      expect(data).not.toHaveProperty('installed');
      expect(starts).toHaveBeenCalledWith('fixture-engine');
      // A client that does not know the kind still reads that it stopped.
      expect((await page(router)).failure).toEqual({
        kind: 'stopped',
        exitCode: null,
      });
    }, 30_000);

    test('counts as installed when its program is there and starts', async () => {
      const router = app(false, {
        installing: installing({ attempts: soon(), starts: async () => true }),
      });
      expect((await endOf(router)).result).toMatchObject({ installed: true });
      const data = await page(router);
      expect(data.installed).toBe(true);
      expect(data).not.toHaveProperty('failure');
    }, 30_000);
  });

  describe('an installer that ends badly says why', () => {
    // The terminal service is stood in for, so the route's own reading of an
    // ended installer is what runs, on every host. The journal holds output
    // captured from a shell that could not find `npm`.
    const missingNpm = 'sh: 1: npm: not found\r\n';
    function installerEnded(
      record: { status: string; exitCode: number | null },
      journal: () => Promise<string>,
      options: Parameters<typeof app>[1] = {},
    ) {
      const terminalId = randomUUID();
      const stub = {
        // Its process is gone.
        listInternal: async () => [],
        list: async () => [
          {
            projectId: '.engine-install',
            bindingKey: 'install:fixture-engine',
            terminalId,
            operationId: 'fixture.2',
            ...record,
          },
        ],
        readInternal: async (
          _scope: unknown,
          _id: string,
          fromSeq: number,
        ) => ({
          journal: {
            lastSeq: 1,
            records: fromSeq >= 1 ? [] : [{ seq: 1, data: await journal() }],
          },
        }),
        dispose: async () => undefined,
      };
      sessions = stub as unknown as TerminalSessions<Request>;
      return app(false, options);
    }
    async function read(router: Hono) {
      const response = await router.request(
        '/registry/fixture-engine/install-terminal',
      );
      expect(response.status).toBe(200);
      return (await json(response)).data;
    }

    test('names what the installer could not find', async () => {
      const data = await read(
        installerEnded(
          { status: 'exited', exitCode: 127 },
          async () => missingNpm,
        ),
      );
      expect(data.failure).toEqual({
        kind: 'missing-node',
        tool: 'npm',
        exitCode: 127,
      });
    });

    test('a journal that cannot be read still says the installer stopped', async () => {
      const data = await read(
        installerEnded({ status: 'failed', exitCode: null }, async () => {
          throw new Error('journal unavailable');
        }),
      );
      expect(data.failure).toEqual({ kind: 'stopped', exitCode: null });
    });

    // `curl … | bash` without a network: bash gets nothing and ends well.
    const noNetwork = 'curl: (6) Could not resolve host: example.test\r\n';
    test.each([
      ['no download and no program', noNetwork, false, 'network'],
      ['no download, but the program is there', noNetwork, true, undefined],
      ['an installer that ran', `Installing\r\n${noNetwork}`, false, undefined],
    ])('after a good exit code: %s', async (_case, printed, there, kind) => {
      const data = await read(
        installerEnded({ status: 'exited', exitCode: 0 }, async () => printed, {
          installing: installing({ starts: async () => there }),
        }),
      );
      expect(data.failure).toEqual(kind && { kind, exitCode: 0 });
      expect(data).not.toHaveProperty('installed');
    });

    test.each([
      ['after a bad end', 1, missingNpm],
      ['after a good end without a download', 0, noNetwork],
    ])(
      'the program that is there is asked with a small environment: %s',
      async (_case, exitCode, printed) => {
        const mine = temp('installed-engine-');
        const seen = join(mine, 'seen');
        const windows = process.platform === 'win32';
        writeFileSync(
          join(mine, windows ? 'fixture-engine.cmd' : 'fixture-engine'),
          windows
            ? `@set > "${seen}"\r\n@echo 1.0.0\r\n`
            : `#!/bin/sh\n/usr/bin/env > '${seen}'\necho 1.0.0\n`,
          { mode: 0o755 },
        );
        vi.stubEnv('PATH', `${mine}${delimiter}${process.env.PATH}`);
        vi.stubEnv('STATION_FIXTURE_TOKEN', 'fixture-secret');
        try {
          await read(
            installerEnded(
              { status: 'exited', exitCode },
              async () => printed,
              {
                installing: installing({
                  attempts: {
                    ...createInstallerAttempts(),
                    // Began without the program, as a first one does.
                    installedAnyway: (_terminalId, starts) => starts(),
                  },
                }),
              },
            ),
          );
          const env = readFileSync(seen, 'utf8');
          expect(env).toMatch(/^PATH=/im);
          expect(env).not.toContain('fixture-secret');
        } finally {
          vi.unstubAllEnvs();
        }
      },
      30_000,
    );

    test('says nothing while the installer is still running', async () => {
      const data = await read(
        installerEnded(
          { status: 'running', exitCode: null },
          async () => missingNpm,
        ),
      );
      expect(data).not.toHaveProperty('failure');
    });
  });

  describe('the reason comes from the newest attempt in its own binding', () => {
    type Entry = { seq: number; data: string };
    // A journal service that honours what it is asked: the binding must match
    // the terminal, and only records after `fromSeq` come back.
    function journals(
      attempts: {
        bindingKey: string;
        terminalId: string;
        exitCode: number;
        records: Entry[];
      }[],
    ) {
      const stub = {
        listInternal: async () => [],
        list: async (_request: unknown, scope: { bindingKey: string }) =>
          attempts
            .filter((attempt) => attempt.bindingKey === scope.bindingKey)
            .map((attempt) => ({
              projectId: '.engine-install',
              bindingKey: attempt.bindingKey,
              terminalId: attempt.terminalId,
              operationId: 'fixture.2',
              status: 'exited',
              exitCode: attempt.exitCode,
            })),
        readInternal: async (
          scope: { bindingKey: string },
          terminalId: string,
          fromSeq: number,
        ) => {
          const attempt = attempts.find(
            (item) =>
              item.terminalId === terminalId &&
              item.bindingKey === scope.bindingKey,
          );
          if (!attempt) throw new Error('Terminal not found');
          return {
            journal: {
              lastSeq: attempt.records.at(-1)?.seq ?? 0,
              records: attempt.records.filter((record) => record.seq > fromSeq),
            },
          };
        },
        dispose: async () => undefined,
      };
      sessions = stub as unknown as TerminalSessions<Request>;
      return app();
    }
    const read = async (router: Hono) =>
      (
        await json(
          await router.request('/registry/fixture-engine/install-terminal'),
        )
      ).data;

    test('an earlier attempt and another engine’s installer are not read', async () => {
      const router = journals([
        {
          bindingKey: 'install:fixture-engine',
          terminalId: randomUUID(),
          exitCode: 13,
          records: [{ seq: 1, data: 'npm error code EACCES\r\n' }],
        },
        {
          bindingKey: 'install:fixture-engine',
          terminalId: randomUUID(),
          exitCode: 6,
          records: [
            { seq: 1, data: 'curl: (6) Could not resolve host: x\r\n' },
          ],
        },
        {
          bindingKey: 'install:other-engine',
          terminalId: randomUUID(),
          exitCode: 127,
          records: [{ seq: 1, data: 'sh: 1: npm: not found\r\n' }],
        },
      ]);
      expect((await read(router)).failure).toEqual({
        kind: 'network',
        exitCode: 6,
      });
    });

    test('a long journal is read from a whole line, not from the middle of one', async () => {
      // 300 records, so the read starts part-way. Its first record begins in
      // the middle of a line whose front is not here: the part that is
      // left looks like a shell diagnostic and is not one.
      const records: Entry[] = Array.from({ length: 300 }, (_, index) => ({
        seq: index + 1,
        data: 'downloading…\r\n',
      }));
      // The read begins after record 44, so record 45 is the first it gets.
      records[44] = { seq: 45, data: 'sh: 1: npm: not found\r\n' };
      records[299] = { seq: 300, data: 'npm error code EACCES\r\n' };
      const router = journals([
        {
          bindingKey: 'install:fixture-engine',
          terminalId: randomUUID(),
          exitCode: 1,
          records,
        },
      ]);
      expect((await read(router)).failure).toEqual({
        kind: 'permissions',
        exitCode: 1,
      });
    });

    test('a legacy npm cleanup warning before its error does not choose the remedy', async () => {
      // npm before version 10 prints `WARN` and `ERR!`.
      const router = journals([
        {
          bindingKey: 'install:fixture-engine',
          terminalId: randomUUID(),
          exitCode: 1,
          records: [
            {
              seq: 1,
              data: 'npm WARN cleanup EPERM: operation not permitted\r\n',
            },
            { seq: 2, data: 'npm ERR! code ENOTFOUND\r\n' },
          ],
        },
      ]);
      expect((await read(router)).failure).toEqual({
        kind: 'network',
        exitCode: 1,
      });
    });

    test('a short journal is read from its first line', async () => {
      const router = journals([
        {
          bindingKey: 'install:fixture-engine',
          terminalId: randomUUID(),
          exitCode: 127,
          records: [
            { seq: 1, data: 'sh: 1: npm: not found\r\n' },
            { seq: 2, data: 'npm error code EACCES\r\n' },
          ],
        },
      ]);
      expect((await read(router)).failure).toEqual({
        kind: 'missing-node',
        tool: 'npm',
        exitCode: 127,
      });
    });
  });

  test('a delayed Stop for an ended installer cannot stop its successor', async () => {
    const router = app();
    await start(router);
    const { number: first } = await until(router, 'ended');
    installCommand = slow;
    await start(router, slow);
    await until(router, 'running');
    expect((await stop(router, first)).status).toBe(409);
    expect(await record(router)).toMatchObject({ state: 'running' });
    expect((await stop(router)).status).toBe(200);
    await until(router, 'ended');
  });

  test('an agent, a changed command and withdrawn authority refuse before launch', async () => {
    const open = vi.spyOn(sessions, 'openInternal');
    expect((await start(app(true))).status).toBe(403);
    const changed = await start(app(), 'different command');
    expect(changed.status).toBe(409);
    expect(await json(changed)).toMatchObject({
      code: 'engine-installer-changed',
      record: { state: 'none' },
    });
    current = false;
    expect((await start(app())).status).toBe(403);
    expect(open).not.toHaveBeenCalled();
  });

  test('recommended setup repairs arguments in place and refuses an unreviewed command', async () => {
    const saved = {
      id: 'legacy-name',
      name: 'My engine',
      command: '/usr/local/bin/fixture-engine',
      args: ['acp'],
      enabled: true,
    };
    await configLoader.saveACPConfig({ connections: [saved] });
    http = false;
    const router = app();
    const view = await json(
      await router.request('/connections/legacy-name/station-tools'),
    );
    expect(view.data.recommended).toMatchObject({
      id: 'fixture-engine',
      args: ['acp', '--process-per-session'],
    });
    const { name: _name, ...launch } = view.data.recommended;
    const denied = await router.request(
      '/connections/legacy-name/recommended-setup',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...launch, args: ['unreviewed'] }),
      },
    );
    expect(denied.status).toBe(409);
    expect((await configLoader.loadACPConfig()).connections).toEqual([saved]);
    const repaired = await router.request(
      '/connections/legacy-name/recommended-setup',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(launch),
      },
    );
    expect(repaired.status).toBe(200);
    expect((await configLoader.loadACPConfig()).connections).toEqual([
      { ...saved, args: ['acp', '--process-per-session'] },
    ]);
  });

  test('Station tools require a proved HTTP channel and preserve authored settings and tool restrictions', async () => {
    const saved = {
      id: 'fixture-engine',
      name: 'Fixture engine',
      command: 'fixture-engine',
      enabled: true,
    };
    await configLoader.saveACPConfig({ connections: [saved] });
    await registerEngineConnection(configLoader, engineConnectionId(saved.id), {
      kind: 'user-acp',
    });
    const agent = await materializeEngineAgent(
      configLoader,
      saved.id,
      saved.name,
    );
    await configLoader.mutateAgent(agent.slug, (value) => ({
      ...value,
      prompt: 'Keep this prompt',
      tools: {
        mcpServers: ['own-tools'],
        askBeforeUse: ['station-control_*'],
        available: ['own-tools_*'],
      },
    }));
    http = false;
    expect(
      (
        await app().request('/connections/fixture-engine/station-tools', {
          method: 'POST',
        })
      ).status,
    ).toBe(409);
    http = true;
    expect(
      (
        await app(true).request('/connections/fixture-engine/station-tools', {
          method: 'POST',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app().request('/connections/fixture-engine/station-tools', {
          method: 'POST',
        })
      ).status,
    ).toBe(200);
    const result = await configLoader.loadAgent(agent.slug);
    expect(result.prompt).toBe('Keep this prompt');
    expect(result.tools).toMatchObject({
      mcpServers: [
        'own-tools',
        'station-control',
        'station-knowledge',
        'station-docs',
      ],
      askBeforeUse: ['station-control_*'],
      available: ['own-tools_*'],
    });
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
