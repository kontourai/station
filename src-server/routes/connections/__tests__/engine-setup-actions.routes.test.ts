import { randomUUID } from 'node:crypto';
import { copyFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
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
function createSessions() {
  return new TerminalSessions<Request>(
    home,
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
  test('an installer runs in the system’s own shell, whatever the search path holds', async () => {
    const mine = temp('same-names-');
    for (const name of ['sh', 'powershell.exe'])
      copyFileSync(process.execPath, join(mine, name));
    vi.stubEnv('PATH', `${mine}${delimiter}${process.env.PATH}`);
    try {
      const router = app();
      const expectExit = observeInstaller(router);
      const open = vi.mocked(sessions.openInternal);
      const response = await start(router, randomUUID());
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

    const pending = start(router, randomUUID(), installCommand);
    await expect.poll(() => winget.mock.calls.length).toBe(1);
    expect(await read()).toMatchObject({
      command: installCommand,
      terminal: null,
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

    // The next press asks again, and starts what it finds by its full path.
    open.mockRejectedValue(new Error('far enough'));
    const next = start(router, randomUUID(), installCommand);
    await expect.poll(() => winget.mock.calls.length).toBe(2);
    answer('C:\\Apps\\winget.exe');
    await next;
    expect(open.mock.calls[0][1].launch?.args.at(-1)).toBe(
      "& 'C:\\Apps\\winget.exe' install X.Y",
    );
  });

  test('a reviewed installer runs in a durable terminal and response-loss retries never launch it twice', async () => {
    const router = app();
    const expectExit = observeInstaller(router);
    const operationId = randomUUID();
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
    const launched = await json(
      await start(router, randomUUID(), installCommand),
    );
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
      const refused = await start(router, randomUUID(), installCommand);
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
      const data = await endOf(router, randomUUID());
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
        randomUUID(),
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
    ) {
      const terminalId = randomUUID();
      const stub = {
        list: async () => [
          {
            projectId: '.engine-install',
            bindingKey: 'install:fixture-engine',
            terminalId,
            operationId: randomUUID(),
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
      return app();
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

    test('says nothing after an installer that succeeded', async () => {
      const data = await read(
        installerEnded(
          { status: 'exited', exitCode: 0 },
          async () => missingNpm,
        ),
      );
      expect(data).not.toHaveProperty('failure');
    });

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
        list: async (_request: unknown, scope: { bindingKey: string }) =>
          attempts
            .filter((attempt) => attempt.bindingKey === scope.bindingKey)
            .map((attempt) => ({
              projectId: '.engine-install',
              bindingKey: attempt.bindingKey,
              terminalId: attempt.terminalId,
              operationId: randomUUID(),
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
    const first = (await json(await start(router, randomUUID()))).data.terminal;
    await expectExit(first.terminalId);
    installCommand =
      process.platform === 'win32' ? 'Start-Sleep -Seconds 60' : 'sleep 60';
    const second = (
      await json(await start(router, randomUUID(), installCommand))
    ).data.terminal;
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
    expect((await start(app(true), randomUUID())).status).toBe(403);
    expect((await start(app(), randomUUID(), 'different command')).status).toBe(
      409,
    );
    current = false;
    expect((await start(app(), randomUUID())).status).toBe(403);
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
