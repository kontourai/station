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
import { createEngineSetupActionsRoutes } from '../engine-setup-actions.js';

const temp = trackTempDirs();
/** A number as Station hands it out, of this start of the server. */
const number = () => `fixture.${randomUUID()}`;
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
      serverStart: 'fixture',
      reconnect: async () => true,
      ...extra,
    }),
  );
  return app;
}
function start(app: Hono, operationId: string, installer = command) {
  return app.request('/registry/fixture-engine/install-terminal', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ command: installer, operationId }),
  });
}

function observeInstaller(router: Hono) {
  const open = vi.spyOn(sessions, 'openInternal');
  return async (terminalId: string) => {
    expect(open).toHaveBeenCalledTimes(1);
    // A cold PowerShell can outlast expect.poll's default deadline. Wait for
    // the real process exit, then check the terminal a reconnect would read.
    const launched = await open.mock.results[0].value;
    expect(launched.terminalId).toBe(terminalId);
    await expect(launched.exited).resolves.toMatchObject({ exitCode: 0 });
    const response = await router.request(
      '/registry/fixture-engine/install-terminal',
    );
    expect(response.status).toBe(200);
    expect((await json(response)).data.terminal).toMatchObject({
      terminalId,
      status: 'exited',
      exitCode: 0,
    });
  };
}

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

describe('person-owned engine setup actions', () => {
  describe('one number starts at most one installer', () => {
    const path = '/registry/fixture-engine/install-terminal';
    const stop = (router: Hono, operationId: string) =>
      router.request(path, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ operationId }),
      });

    test('Station hands out a new one with every answer', async () => {
      const router = app();
      const read = async () =>
        (await json(await router.request(path))).data.operation;
      const [first, second] = [await read(), await read()];
      expect(first).toMatch(/^fixture\.[0-9a-f-]{36}$/);
      expect(second).not.toBe(first);
      const expectExit = observeInstaller(router);
      const { data } = await json(await start(router, first));
      await expectExit(data.terminal.terminalId);
    });

    test.each(['stopped before it arrived', 'never seen'])(
      'a number of an earlier server start: %s',
      async (what) => {
        const operationId = number();
        if (what !== 'never seen')
          expect((await stop(app(), operationId)).status).toBe(200);
        const open = vi.spyOn(sessions, 'openInternal');
        // The server has started again, and the late start arrives now.
        const again = app(false, { serverStart: 'again' });
        for (const _ of [1, 2]) {
          const late = await start(again, operationId);
          expect(late.status).toBe(409);
          expect(await json(late)).toMatchObject({
            code: 'engine-install-look-again',
          });
        }
        expect(await json(await stop(again, operationId))).toMatchObject({
          code: 'engine-install-look-again',
        });
        expect(open).not.toHaveBeenCalled();
      },
    );

    test('an installer from before is still named, answered for and stopped', async () => {
      installCommand =
        process.platform === 'win32' ? 'Start-Sleep -Seconds 60' : 'sleep 60';
      const operationId = number();
      await start(app(), operationId, installCommand);
      const open = vi.spyOn(sessions, 'openInternal');
      const again = app(false, { serverStart: 'again' });
      const repeated = await json(
        await start(again, operationId, installCommand),
      );
      expect(repeated.data.terminal).toMatchObject({
        operationId,
        status: 'running',
      });
      expect(open).not.toHaveBeenCalled();
      expect((await stop(again, operationId)).status).toBe(200);
      expect((await json(await again.request(path))).data.terminal.status).toBe(
        'exited',
      );
    });

    test('a finished one whose terminal is gone by now', async () => {
      const router = app();
      const expectExit = observeInstaller(router);
      const operationId = number();
      const { data } = await json(await start(router, operationId));
      await expectExit(data.terminal.terminalId);
      // Retired: Station keeps only so many terminals.
      const retained = sessions;
      sessions = createSessions(temp('another-home-'));
      const open = vi.spyOn(sessions, 'openInternal');
      try {
        expect(await json(await start(router, operationId))).toMatchObject({
          code: 'engine-install-look-again',
        });
        expect(open).not.toHaveBeenCalled();
      } finally {
        await retained.dispose();
      }
    });
  });

  test('called stopped only when it is: a record can say failed while its process lives', async () => {
    const terminalId = randomUUID();
    const operationId = number();
    let alive = true;
    let ends = false;
    const record = {
      projectId: '.engine-install',
      bindingKey: 'install:fixture-engine',
      terminalId,
      operationId,
      status: 'failed',
      exitCode: null,
    };
    const closeInternal = vi.fn(async () => {
      if (ends) alive = false;
    });
    sessions = {
      list: async () => [record],
      listInternal: async () => [{ ...record, active: alive }],
      readInternal: async () => {
        throw new Error('no journal');
      },
      closeInternal,
      dispose: async () => undefined,
    } as unknown as TerminalSessions<Request>;
    const router = app();
    const path = '/registry/fixture-engine/install-terminal';
    const status = async () =>
      (await json(await router.request(path))).data.terminal.status;
    const stop = () =>
      router.request(path, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ terminalId, operationId }),
      });
    expect(await status()).toBe('running');
    const refused = await stop();
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({
      code: 'engine-install-still-running',
    });
    expect(await status()).toBe('running');
    ends = true;
    expect((await stop()).status).toBe(200);
    expect(closeInternal).toHaveBeenCalledTimes(2);
    expect(await status()).toBe('failed');
  });

  test('an installer runs in the system’s own shell, whatever the search path holds', async () => {
    const mine = temp('same-names-');
    for (const name of ['sh', 'powershell.exe'])
      copyFileSync(process.execPath, join(mine, name));
    vi.stubEnv('PATH', `${mine}${delimiter}${process.env.PATH}`);
    try {
      const router = app();
      const expectExit = observeInstaller(router);
      const open = vi.mocked(sessions.openInternal);
      const response = await start(router, number());
      expect(response.status).toBe(200);
      const { terminalId } = (await json(response)).data.terminal;
      const file = open.mock.calls[0][1].launch?.file ?? '';
      expect(file.toLowerCase()).toMatch(
        process.platform === 'win32'
          ? /^[a-z]:\\windows\\system32\\windowspowershell\\v1\.0\\powershell\.exe$/
          : /^\/bin\/sh$/,
      );
      await expectExit(terminalId);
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
    const read = async () =>
      (
        await json(
          await router.request('/registry/fixture-engine/install-terminal'),
        )
      ).data;
    expect((await read()).command).toBe(installCommand);
    expect(winget).not.toHaveBeenCalled();

    const pending = start(router, number(), installCommand);
    await expect.poll(() => winget.mock.calls.length).toBe(1);
    expect(await read()).toMatchObject({
      command: installCommand,
      terminal: null,
      preparing: expect.stringMatching(/^fixture\./),
    });
    answer(null);
    const refused = await pending;
    expect(refused.status).toBe(503);
    expect(await json(refused)).toMatchObject({
      code: 'engine-installer-unavailable',
      error: expect.stringContaining('App Installer'),
    });
    expect(open).not.toHaveBeenCalled();
    expect((await read()).terminal).toBeNull();

    // Stopped while it still looks: found or not, nothing starts.
    const operationId = number();
    const early = start(router, operationId, installCommand);
    await expect.poll(() => winget.mock.calls.length).toBe(2);
    const stop = router.request('/registry/fixture-engine/install-terminal', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operationId }),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    answer('C:\\Apps\\winget.exe');
    expect((await stop).status).toBe(200);
    expect(await json(await early)).toMatchObject({
      code: 'engine-install-stopped',
    });
    expect((await read()).terminal).toBeNull();
    open.mockClear();

    // The next press asks again, and starts what it finds by its full path.
    open.mockRejectedValue(new Error('far enough'));
    const next = start(router, number(), installCommand);
    await expect.poll(() => winget.mock.calls.length).toBe(3);
    answer('C:\\Apps\\winget.exe');
    await next;
    expect(open.mock.calls[0][1].launch?.args.at(-1)).toBe(
      "& 'C:\\Apps\\winget.exe' install X.Y",
    );
  });

  test('a reviewed installer runs in a durable terminal and response-loss retries never launch it twice', async () => {
    const router = app();
    const expectExit = observeInstaller(router);
    const operationId = number();
    const [a, b] = await Promise.all([
      start(router, operationId),
      start(router, operationId),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const first = (await json(a)).data.terminal;
    expect((await json(b)).data.terminal.terminalId).toBe(first.terminalId);
    await expectExit(first.terminalId);
    const output = await sessions.readInternal(
      { projectId: first.projectId, bindingKey: first.bindingKey },
      first.terminalId,
      0,
    );
    expect(
      output.journal.records.map((record) => record.data).join(''),
    ).toContain('engine-installed');
    await sessions.dispose();
    sessions = createSessions();
    const recoveredOpen = vi.spyOn(sessions, 'openInternal');
    expect(
      (await json(await start(router, operationId))).data.terminal.terminalId,
    ).toBe(first.terminalId);
    expect(recoveredOpen).not.toHaveBeenCalled();
  });

  test('a managed policy that no longer lets an engine install keeps its running installer watchable and stoppable', async () => {
    installCommand =
      process.platform === 'win32' ? 'Start-Sleep -Seconds 60' : 'sleep 60';
    const router = app();
    const launched = await json(await start(router, number(), installCommand));
    const target = {
      terminalId: launched.data.terminal.terminalId,
      operationId: launched.data.terminal.operationId,
    };
    installPolicy({ allowed: ['claude'] });
    try {
      const retained = await json(
        await router.request('/registry/fixture-engine/install-terminal'),
      );
      expect(retained.data).toMatchObject({
        allowed: false,
        canStop: true,
        terminal: { status: 'running' },
      });
      const refused = await start(router, number(), installCommand);
      expect(refused.status).toBe(403);
      expect(await json(refused)).toMatchObject({
        code: MANAGED_POLICY_ENGINE_REFUSED_CODE,
      });
      expect(
        (
          await router.request('/registry/fixture-engine/install-terminal', {
            method: 'DELETE',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(target),
          })
        ).status,
      ).toBe(200);
    } finally {
      installManagedEngineLimits(null);
    }
    // Stopped is not finished: no exit code, and the read says it stopped.
    expect(
      (
        await json(
          await router.request('/registry/fixture-engine/install-terminal'),
        )
      ).data,
    ).toMatchObject({
      terminal: { status: 'exited', exitCode: null },
      failure: { kind: 'stopped', exitCode: null },
    });
  });

  describe('Git, a tool beside the engines', () => {
    const path = '/registry/git/install-terminal';
    test('installs through the same terminal, and no engine policy stops it', async () => {
      installPolicy({ allowed: ['claude'] });
      try {
        const router = app(false, {
          gitInstall: async () => ({ how: 'run', command, asks: 'linux' }),
        });
        expect((await json(await router.request(path))).data).toMatchObject({
          name: 'Git',
          command,
          allowed: true,
          terminal: null,
        });
        const started = await router.request(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ command, operationId: number() }),
        });
        expect(started.status).toBe(200);
        expect((await json(started)).data.terminal.bindingKey).toBe(
          'install:git',
        );
        await vi.waitFor(
          async () =>
            expect(
              (await json(await router.request(path))).data.terminal,
            ).toMatchObject({ status: 'exited', exitCode: 0 }),
          { timeout: 20_000, interval: 100 },
        );
      } finally {
        installManagedEngineLimits(null);
      }
    });

    test('it can be stopped also when Git would be installed another way by now', async () => {
      const slow =
        process.platform === 'win32' ? 'Start-Sleep -Seconds 60' : 'sleep 60';
      const plan: { now: GitInstallPlan } = {
        now: { how: 'run', command: slow },
      };
      const router = app(false, { gitInstall: async () => plan.now });
      const operationId = number();
      const send = (method: string, body: object) =>
        router.request(path, {
          method,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      const started = await json(
        await send('POST', { command: slow, operationId }),
      );
      plan.now = { how: 'copy', command: 'sudo apt-get install -y git' };
      const stopped = await send('DELETE', {
        terminalId: started.data.terminal.terminalId,
        operationId,
      });
      expect(stopped.status).toBe(200);
    });

    describe('Stop names only what this person started', () => {
      const slow =
        process.platform === 'win32' ? 'Start-Sleep -Seconds 60' : 'sleep 60';
      const setup = () => {
        const router = app(false, {
          gitInstall: async () => ({ how: 'run', command: slow }),
        });
        const send = (method: string, body: object) =>
          router.request(path, {
            method,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          });
        const now = async () =>
          (await json(await router.request(path))).data.terminal;
        return { send, now };
      };

      test('while its start is still on the way', async () => {
        const { send, now } = setup();
        const operationId = number();
        const [, stopped] = await Promise.all([
          send('POST', { command: slow, operationId }),
          send('DELETE', { operationId }),
        ]);
        expect(stopped.status).toBe(200);
        await vi.waitFor(async () => {
          const terminal = await now();
          expect(['running', 'starting']).not.toContain(terminal?.status);
        });
      });

      test('when it arrives before its start: that one starts nothing', async () => {
        const { send, now } = setup();
        const operationId = number();
        expect((await send('DELETE', { operationId })).status).toBe(200);
        // However often it is sent again.
        for (const _ of [1, 2, 3]) {
          const late = await send('POST', { command: slow, operationId });
          expect(late.status).toBe(409);
          expect(await json(late)).toMatchObject({
            code: 'engine-install-stopped',
          });
        }
        expect(await now()).toBeNull();
      });

      test('and leaves another device’s installer running', async () => {
        const { send, now } = setup();
        const theirs = number();
        await send('POST', { command: slow, operationId: theirs });
        const mine = number();
        const refused = await send('POST', {
          command: slow,
          operationId: mine,
        });
        expect(refused.status).toBe(409);
        expect(await json(refused)).toMatchObject({
          code: 'engine-install-running',
        });
        await send('DELETE', { operationId: mine });
        expect(await now()).toMatchObject({
          operationId: theirs,
          status: 'running',
        });
        await send('DELETE', { operationId: theirs });
      });
    });

    test.skipIf(process.platform === 'win32')(
      'its command finds only the system’s own programs',
      async () => {
        const open = vi.spyOn(sessions, 'openInternal');
        const router = app(false, {
          gitInstall: async () => ({ how: 'run', command }),
        });
        await router.request(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ command, operationId: number() }),
        });
        expect(open.mock.calls[0]?.[1].launch?.env?.PATH).toBe(
          '/usr/sbin:/usr/bin:/sbin:/bin',
        );
        // A command that is just ending can't be cleared away.
        await vi.waitFor(async () =>
          expect(
            (await json(await router.request(path))).data.terminal,
          ).toMatchObject({ status: 'exited' }),
        );
      },
    );

    test('a command for a person to copy never starts here, and an agent starts none', async () => {
      const copy = 'sudo apt-get install -y git';
      const open = vi.spyOn(sessions, 'openInternal');
      const post = (router: Hono, text: string) =>
        router.request(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ command: text, operationId: number() }),
        });
      const copied = app(false, {
        gitInstall: async () => ({ how: 'copy', command: copy }),
      });
      expect((await copied.request(path)).status).toBe(404);
      expect((await post(copied, copy)).status).toBe(404);
      const agent = app(true, {
        gitInstall: async () => ({ how: 'run', command }),
      });
      expect((await post(agent, command)).status).toBe(403);
      expect(open).not.toHaveBeenCalled();
    });
  });

  describe('an installer that waits for an answer', () => {
    const asks =
      process.platform === 'win32'
        ? "Write-Output 'Start it now? [y/N]'; Start-Sleep -Seconds 60"
        : "printf 'Start it now? [y/N] '; sleep 60";
    async function endOf(
      router: Hono,
      operationId: string,
      kinds = '?failureKinds=needs-answer',
    ) {
      installCommand = asks;
      const started = await start(router, operationId, asks);
      expect(started.status).toBe(200);
      return vi.waitFor(
        async () => {
          const { data } = await json(
            await router.request(
              `/registry/fixture-engine/install-terminal${kinds}`,
            ),
          );
          expect(data.terminal).toMatchObject({
            operationId,
            status: 'exited',
          });
          return data;
        },
        { timeout: 20_000, interval: 100 },
      );
    }
    const soon = () => createInstallerAttempts({ quietMs: 300, pollMs: 50 });

    test('is stopped, and the read says it asked', async () => {
      const starts = vi.fn(async () => false);
      const router = app(false, { attempts: soon(), programStarts: starts });
      const data = await endOf(router, number());
      expect(data.failure).toEqual({ kind: 'needs-answer', exitCode: null });
      expect(data).not.toHaveProperty('installed');
      expect(starts).toHaveBeenCalledWith('fixture-engine');
      // A client that does not know the kind still reads that it stopped.
      const older = await json(
        await router.request('/registry/fixture-engine/install-terminal'),
      );
      expect(older.data.failure).toEqual({ kind: 'stopped', exitCode: null });
    }, 30_000);

    test('counts as installed when its program is there and starts', async () => {
      const data = await endOf(
        app(false, { attempts: soon(), programStarts: async () => true }),
        number(),
      );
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
            operationId: number(),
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
          programStarts: async () => there,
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
                attempts: {
                  ...createInstallerAttempts(),
                  // Began without the program, as a first installation does.
                  installedAnyway: (_terminalId, starts) => starts(),
                },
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
              operationId: number(),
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
    const expectExit = observeInstaller(router);
    const first = (await json(await start(router, number()))).data.terminal;
    await expectExit(first.terminalId);
    installCommand =
      process.platform === 'win32' ? 'Start-Sleep -Seconds 60' : 'sleep 60';
    const second = (await json(await start(router, number(), installCommand)))
      .data.terminal;
    const stop = (terminal: { terminalId: string; operationId: string }) =>
      router.request('/registry/fixture-engine/install-terminal', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          terminalId: terminal.terminalId,
          operationId: terminal.operationId,
        }),
      });
    expect((await stop(first)).status).toBe(200);
    expect(
      (
        await json(
          await router.request('/registry/fixture-engine/install-terminal'),
        )
      ).data.terminal,
    ).toMatchObject({ terminalId: second.terminalId, status: 'running' });
    expect((await stop(second)).status).toBe(200);
  });

  test('an agent, a changed command and withdrawn authority refuse before launch', async () => {
    const open = vi.spyOn(sessions, 'openInternal');
    expect((await start(app(true), number())).status).toBe(403);
    expect((await start(app(), number(), 'different command')).status).toBe(
      409,
    );
    current = false;
    expect((await start(app(), number())).status).toBe(403);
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
