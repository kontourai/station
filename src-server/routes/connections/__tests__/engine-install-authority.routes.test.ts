/**
 * Who may start, watch and stop an engine installer, and what the start hands
 * the installer, through the route with a stand-in terminal service (so no
 * installer runs and nothing depends on a native PTY).
 *
 * The rule: the Station operator, with their own credential or one of their
 * own paired devices. Never an agent, Station Control, the internal token,
 * another person's device or a limited-access browser.
 */

import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { MANAGED_POLICY_ENGINE_REFUSED_CODE } from '@kontourai/station-contracts/managed-policy-codes';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import type { IPtyProcess } from '../../../domain/pty-adapter.js';
import {
  clearAll,
  registerACPConnectionRegistryProvider,
} from '../../../providers/registries/registry.js';
import { installManagedEngineLimits } from '../../../security/managed-engine-limits.js';
import {
  bindRuntimeLocalOperator,
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import type { ShellHost } from '../../../services/terminal/shell-host.js';
import {
  TerminalSessions as RealTerminalSessions,
  type TerminalSessions,
} from '../../../services/terminal/terminal-sessions.js';
import {
  createEngineSetupActionsRoutes,
  createInstalling,
} from '../engine-setup-actions.js';

const temp = trackTempDirs();

const OPERATOR: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'credential',
  credential: 'operator',
  authority: 'operator-credential',
  source: 'bearer',
};
const OWN_DEVICE: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'credential',
  credential: 'own-phone',
  authority: 'device-credential',
  standing: 'owner-device',
  deviceId: 'phone-1',
  deviceKind: 'device',
  source: 'bearer',
} as RuntimeAuthenticatedRequestPrincipal;
const OTHER_DEVICE: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'credential',
  credential: 'someone-else',
  authority: 'device-credential',
  deviceId: 'phone-2',
  deviceKind: 'device',
  source: 'bearer',
} as RuntimeAuthenticatedRequestPrincipal;
const INTERNAL: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'internal',
  credential: 'internal-token',
  authority: 'operator-credential',
  source: 'bearer',
};

type Who = 'operator' | 'own-device' | 'other-device' | 'internal' | 'agent';
const PRINCIPALS: Record<Who, RuntimeAuthenticatedRequestPrincipal> = {
  operator: OPERATOR,
  'own-device': OWN_DEVICE,
  'other-device': OTHER_DEVICE,
  internal: INTERNAL,
  agent: OPERATOR,
};
const ADMITTED: Who[] = ['operator', 'own-device'];
const REFUSED: Who[] = ['other-device', 'internal', 'agent'];

interface Calls {
  opened: { input: Record<string, any>; scope: Record<string, string> }[];
  closed: string[];
  running: Record<string, unknown>[];
}

function stubTerminals(
  calls: Calls,
  options: {
    records?: () => Record<string, unknown>[];
    beforeAuthorize?: () => void | Promise<void>;
    holdOpen?: Promise<void>;
    /** What the installer printed, for the failure it is read into. */
    output?: string;
  } = {},
) {
  const terminals = {
    list: async (_request: unknown, scope: { bindingKey: string }) =>
      (options.records?.() ?? []).filter(
        (record) => record.bindingKey === scope.bindingKey,
      ),
    listInternal: async () => [
      ...(options.records?.() ?? []).map((record) => ({
        live: record.status === 'running',
        active: record.status === 'running',
        ...record,
      })),
      ...calls.running,
    ],
    isGoneInternal: async () => false,
    readInternal: async () => ({
      journal: {
        firstSeq: 1,
        lastSeq: options.output ? 1 : 0,
        reset: false,
        records: options.output ? [{ seq: 1, data: options.output }] : [],
      },
    }),
    openInternal: async (
      scope: Record<string, string>,
      input: Record<string, any>,
      authorize?: () => Promise<void>,
    ) => {
      await options.beforeAuthorize?.();
      await authorize?.();
      await options.holdOpen;
      calls.opened.push({ input, scope });
      const terminalId = randomUUID();
      // From here on the service knows it, as the real one does.
      calls.running.push({
        projectId: '.engine-install',
        ...scope,
        terminalId,
        operationId: input.operationId,
        status: 'running',
        exitCode: null,
        live: true,
        active: true,
      });
      return { terminalId, exited: new Promise(() => undefined) };
    },
    closeInternal: async (_scope: unknown, terminalId: string) => {
      calls.closed.push(terminalId);
      for (const record of calls.running)
        if (record.terminalId === terminalId)
          Object.assign(record, {
            status: 'exited',
            exitCode: null,
            live: false,
            active: false,
          });
    },
    dispose: async () => undefined,
  };
  return terminals as unknown as TerminalSessions<Request>;
}

let home: string;
let configLoader: ConfigLoader;
let state: {
  current: () => boolean;
  terminalAllows: (operation: 'observe' | 'operate') => boolean;
  operateAllows: (method: 'POST' | 'DELETE') => boolean;
};

function appFor(
  who: Who,
  terminals: TerminalSessions<Request> | undefined,
  extra: {
    installerConfigDirectory?: string;
    installing?: ReturnType<typeof createInstalling>;
  } = {},
) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, PRINCIPALS[who]);
    // The auth boundary binds who the request is, once.
    bindRuntimeLocalOperator(c.req.raw, PRINCIPALS[who]);
    if (who === 'agent')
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
      installing:
        extra.installing ??
        createInstalling({
          home,
          terminals: () => terminals,
          serverStart: 'fixture',
          followMs: 10,
          starts: async () => false,
        }),
      configLoader,
      personalHost: true,
      terminals: () => terminals,
      terminalAllows: (_request, operation) => state.terminalAllows(operation),
      operateAllows: (_request, method) => state.operateAllows(method),
      current: () => state.current(),
      changed: vi.fn(),
      advertisedHttp: () => true,
      reconnect: async () => true,
      installerConfigDirectory:
        extra.installerConfigDirectory ?? join(home, 'engine-install'),
    }),
  );
  return app;
}

const url = (id: string) => `/registry/${id}/install-terminal`;
async function served(app: Hono, id: string) {
  return (await json(await app.request(url(id)))).data;
}
const INSTALLATION = '/installation';
const record = async (app: Hono) =>
  (await json(await app.request(INSTALLATION))).data;
const send = (app: Hono, method: string, body: object, path = INSTALLATION) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
/** Reads the record, and presses Install with its number. */
async function post(app: Hono, id: string, command: string, number?: string) {
  return send(app, 'POST', {
    id,
    command,
    number: number ?? (await record(app))?.number ?? 'fixture.1',
  });
}
const del = async (app: Hono, number?: string) =>
  send(app, 'DELETE', {
    number: number ?? (await record(app))?.number ?? 'fixture.1',
  });
/** Until it stands as said; what is accepted is carried out after the answer. */
const until = (app: Hono, state: string, more: object = {}) =>
  vi.waitFor(
    async () => expect(await record(app)).toMatchObject({ state, ...more }),
    // Real terminals take longer than the usual second to begin on Windows.
    { timeout: 25_000, interval: 50 },
  );

beforeEach(async () => {
  home = temp('engine-install-authority-');
  configLoader = new ConfigLoader({ projectHomeDir: home });
  state = {
    current: () => true,
    terminalAllows: () => true,
    operateAllows: () => true,
  };
  // Two other engines' recipes: one writes with npm, one does not.
  registerACPConnectionRegistryProvider(
    {
      listAvailable: () => [
        {
          id: 'fixture-npm',
          name: 'Fixture npm engine',
          command: 'fixture-npm',
          install: {
            [process.platform]: { command: 'npm install -g fixture-npm' },
          },
        },
        {
          id: 'fixture-script',
          name: 'Fixture script engine',
          command: 'fixture-script',
          install: {
            [process.platform]: { command: 'echo install fixture-script' },
          },
        },
      ],
    },
    'fixture-builtin',
    true,
  );
});
afterEach(() => {
  installManagedEngineLimits(null);
  clearAll();
});

describe('who may start an installer', () => {
  test.each(ADMITTED)('%s starts Claude Code and Codex', async (who) => {
    for (const id of ['claude', 'codex']) {
      const calls: Calls = { opened: [], closed: [], running: [] };
      const app = appFor(who, stubTerminals(calls));
      const view = await served(app, id);
      expect(view).toMatchObject({ allowed: true, canStop: true });
      const response = await post(app, id, view.command);
      expect(response.status).toBe(200);
      await until(app, 'running', { tool: { id } });
      expect(calls.opened).toHaveLength(1);
    }
  });

  test.each(REFUSED)(
    '%s is refused with a code, and nothing launches',
    async (who) => {
      const calls: Calls = { opened: [], closed: [], running: [] };
      const app = appFor(who, stubTerminals(calls));
      const read = await app.request(url('claude'));
      expect(read.status).toBe(403);
      expect(await json(read)).toMatchObject({ code: 'operator_only' });
      const start = await post(app, 'claude', 'anything');
      expect(start.status).toBe(403);
      expect(await json(start)).toMatchObject({ code: 'operator_only' });
      for (const [method, path] of [
        ['GET', INSTALLATION],
        ['DELETE', INSTALLATION],
        ['POST', `${INSTALLATION}/check`],
        ['POST', `${INSTALLATION}/clear`],
      ] as const) {
        const response =
          method === 'GET'
            ? await app.request(path)
            : await send(app, method, { number: 'fixture.1' }, path);
        expect(response.status).toBe(403);
        expect(await json(response)).toMatchObject({ code: 'operator_only' });
      }
      expect(calls.opened).toEqual([]);
      expect(calls.closed).toEqual([]);
    },
  );

  test('an operator device without terminal operate scope can watch but neither start nor stop', async () => {
    state.terminalAllows = (operation) => operation === 'observe';
    const calls: Calls = { opened: [], closed: [], running: [] };
    const app = appFor('own-device', stubTerminals(calls));
    const view = await served(app, 'codex');
    expect(view).toMatchObject({ allowed: false, canStop: false });
    const start = await post(app, 'codex', view.command);
    expect(start.status).toBe(403);
    expect(await json(start)).toMatchObject({ code: 'terminal_scope' });
    expect(calls.opened).toEqual([]);
  });

  test('the operator’s phone sees what the computer started, and that it was started elsewhere, and can stop it', async () => {
    const calls: Calls = { opened: [], closed: [], running: [] };
    const terminals = stubTerminals(calls);
    const installing = createInstalling({
      home,
      terminals: () => terminals,
      serverStart: 'fixture',
      followMs: 10,
      starts: async () => false,
    });
    const computer = appFor('operator', terminals, { installing });
    const phone = appFor('own-device', terminals, { installing });
    await post(computer, 'codex', (await served(computer, 'codex')).command);
    await until(phone, 'running', { startedElsewhere: true });
    expect(await record(computer)).not.toHaveProperty('startedElsewhere');
    // Nobody learns which device it was.
    expect(JSON.stringify(await record(phone))).not.toContain('startedFrom');
    expect((await del(phone)).status).toBe(200);
    await until(phone, 'ended', { result: { stopped: true } });
    expect(calls.closed).toEqual([calls.running[0]?.terminalId]);
  });

  test.each(['credential', 'terminal scope'])(
    'Stop asks for the %s right before the record changes',
    async (what) => {
      const calls: Calls = { opened: [], closed: [], running: [] };
      const app = appFor('operator', stubTerminals(calls));
      await post(app, 'codex', (await served(app, 'codex')).command);
      await until(app, 'running');
      const { number } = await record(app);
      // Good when the request is admitted, gone at the next question.
      let asked = 0;
      if (what === 'credential') state.current = () => ++asked < 4;
      else
        state.terminalAllows = (operation) =>
          operation === 'observe' || ++asked < 2;
      const response = await del(app, number);
      expect(response.status).not.toBe(200);
      state.current = () => true;
      state.terminalAllows = () => true;
      expect(await record(app)).toMatchObject({ state: 'running', number });
      expect(calls.closed).toEqual([]);
    },
  );

  test('the read never offers a Start or Stop the pairing boundary will refuse', async () => {
    const calls: Calls = { opened: [], closed: [], running: [] };
    const terminalId = randomUUID();
    const record = {
      projectId: '.engine-install',
      bindingKey: 'install:codex',
      terminalId,
      operationId: `fixture.${randomUUID()}`,
      status: 'running',
      exitCode: null,
    };
    const app = appFor(
      'own-device',
      stubTerminals(calls, { records: () => [record] }),
    );
    // Orchestration read and terminal operate, but not the operate tier the
    // POST and DELETE need: it can watch, and is offered neither.
    state.operateAllows = () => false;
    expect(await served(app, 'codex')).toMatchObject({
      allowed: false,
      canStop: false,
      terminal: { terminalId },
    });
    // Start admitted, Stop not.
    state.operateAllows = (method) => method === 'POST';
    expect(await served(app, 'codex')).toMatchObject({
      allowed: true,
      canStop: false,
    });
    state.operateAllows = (method) => method === 'DELETE';
    expect(await served(app, 'codex')).toMatchObject({
      allowed: false,
      canStop: true,
    });
  });

  test.each(['credential', 'terminal scope'])(
    'a %s withdrawn after the start was accepted and before the process launches nothing',
    async (what) => {
      const calls: Calls = { opened: [], closed: [], running: [] };
      const app = appFor(
        'operator',
        stubTerminals(calls, {
          beforeAuthorize: () => {
            if (what === 'credential') state.current = () => false;
            else state.terminalAllows = () => false;
          },
        }),
      );
      const { command } = await served(app, 'codex');
      expect((await post(app, 'codex', command)).status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 50));
      state.current = () => true;
      state.terminalAllows = () => true;
      await until(app, 'ended', {
        result: { exitCode: null, reason: expect.stringContaining('access') },
      });
      expect(calls.opened).toEqual([]);
    },
  );

  test('the command must be the reviewed one', async () => {
    const calls: Calls = { opened: [], closed: [], running: [] };
    const app = appFor('operator', stubTerminals(calls));
    const response = await post(app, 'codex', 'npm install -g something-else');
    expect(response.status).toBe(409);
    expect(calls.opened).toEqual([]);
  });
});

describe('managed policy names the engine being installed', () => {
  function policy(engines: Record<string, unknown>) {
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

  test('claude denied while acp is allowed: Claude Code is refused, and its Start is off', async () => {
    policy({ allowed: ['acp', 'codex'] });
    const calls: Calls = { opened: [], closed: [], running: [] };
    const app = appFor('operator', stubTerminals(calls));
    const view = await served(app, 'claude');
    expect(view.allowed).toBe(false);
    const response = await post(app, 'claude', view.command);
    expect(response.status).toBe(403);
    expect(await json(response)).toMatchObject({
      code: MANAGED_POLICY_ENGINE_REFUSED_CODE,
    });
    expect(calls.opened).toEqual([]);
    // Codex is allowed by the same policy.
    expect((await served(app, 'codex')).allowed).toBe(true);
  });

  test('acp denied while claude is allowed: Claude Code installs', async () => {
    policy({ allowed: ['claude'] });
    const calls: Calls = { opened: [], closed: [], running: [] };
    const app = appFor('operator', stubTerminals(calls));
    const view = await served(app, 'claude');
    expect(view.allowed).toBe(true);
    expect((await post(app, 'claude', view.command)).status).toBe(200);
  });

  test('a policy that changes after the start was accepted: nothing launches, and it says why', async () => {
    const calls: Calls = { opened: [], closed: [], running: [] };
    const app = appFor(
      'operator',
      stubTerminals(calls, {
        beforeAuthorize: () => policy({ allowed: ['acp'] }),
      }),
    );
    const view = await served(app, 'claude');
    expect(view.allowed).toBe(true);
    expect((await post(app, 'claude', view.command)).status).toBe(200);
    await until(app, 'ended', { result: { exitCode: null } });
    expect((await record(app)).result.reason).toBeTruthy();
    expect(calls.opened).toEqual([]);
  });

  test('once the policy denies the engine, a running attempt can still be watched and stopped', async () => {
    const calls: Calls = { opened: [], closed: [], running: [] };
    const app = appFor('operator', stubTerminals(calls));
    await post(app, 'claude', (await served(app, 'claude')).command);
    await until(app, 'running');
    policy({ allowed: ['acp'] });
    expect(await served(app, 'claude')).toMatchObject({
      allowed: false,
      canStop: true,
    });
    expect((await del(app)).status).toBe(200);
    await until(app, 'ended', { result: { stopped: true } });
  });
});

describe('one installation at a time, whatever is installed', () => {
  test('the second press says what is being installed, and is free once that is over', async () => {
    const calls: Calls = { opened: [], closed: [], running: [] };
    const app = appFor('operator', stubTerminals(calls));
    // Neither writes where the other does, and still only one runs.
    await post(app, 'fixture-script', 'echo install fixture-script');
    await until(app, 'running');
    const { command } = await served(app, 'codex');
    const busy = await post(app, 'codex', command);
    expect(busy.status).toBe(409);
    expect(await json(busy)).toMatchObject({
      code: 'installation-running',
      error: 'Fixture script engine is being installed. Wait for it to finish.',
      record: { state: 'running', tool: { id: 'fixture-script' } },
    });
    expect(calls.opened).toHaveLength(1);
    await del(app);
    await until(app, 'ended');
    expect((await post(app, 'codex', command)).status).toBe(200);
    await until(app, 'running', { tool: { id: 'codex' } });
  });

  test('a number that isn’t the present one starts and stops nothing, and is answered with the record', async () => {
    const calls: Calls = { opened: [], closed: [], running: [] };
    const app = appFor('operator', stubTerminals(calls));
    const { command } = await served(app, 'codex');
    const { number } = await record(app);
    for (const wrong of ['fixture.0', 'fixture.2', 'other.1']) {
      const refused = await post(app, 'codex', command, wrong);
      expect(refused.status).toBe(409);
      expect(await json(refused)).toMatchObject({
        code: 'installation-changed',
        record: { state: 'none', number },
      });
    }
    await post(app, 'codex', command, number);
    await until(app, 'running');
    const wrong = await del(app, number);
    expect(wrong.status).toBe(409);
    expect(await json(wrong)).toMatchObject({ record: { state: 'running' } });
    expect(calls.closed).toEqual([]);
    expect(calls.opened).toHaveLength(1);
  });

  test('Stop of nothing answers with the record, and what was sent before it starts nothing', async () => {
    const calls: Calls = { opened: [], closed: [], running: [] };
    const app = appFor('operator', stubTerminals(calls));
    const { command } = await served(app, 'codex');
    const { number } = await record(app);
    const stopped = await del(app, number);
    expect(stopped.status).toBe(200);
    expect((await json(stopped)).data).toMatchObject({ state: 'none' });
    expect((await post(app, 'codex', command, number)).status).toBe(409);
    expect(calls.opened).toEqual([]);
  });

  test('signing in waits only for the same engine', async () => {
    const calls: Calls = { opened: [], closed: [], running: [] };
    const terminals = stubTerminals(calls);
    const installing = createInstalling({
      home,
      terminals: () => terminals,
      serverStart: 'fixture',
      followMs: 10,
      starts: async () => false,
    });
    const app = appFor('operator', terminals, { installing });
    app.post('/connections/:id/sign-in/start', (c) => c.text('signing in'));
    const signIn = (id: string) =>
      send(app, 'POST', {}, `/connections/${id}/sign-in/start`);
    await post(app, 'codex', (await served(app, 'codex')).command);
    await until(app, 'running');
    const held = await signIn('codex');
    expect(held.status).toBe(409);
    expect(await json(held)).toMatchObject({
      error: 'Codex is being installed. Wait for it to finish.',
    });
    expect((await signIn('claude')).status).toBe(200);
    // Who may not sign in is not told that it is being installed.
    const other = appFor('other-device', terminals, { installing });
    other.post('/connections/:id/sign-in/start', (c) => c.text('refused', 403));
    const refused = await send(
      other,
      'POST',
      {},
      '/connections/codex/sign-in/start',
    );
    expect([refused.status, await refused.text()]).toEqual([403, 'refused']);
    await del(app);
    await until(app, 'ended');
    expect((await signIn('codex')).status).toBe(200);
  });
});

/**
 * Through the real terminal service, with a shell that can exit while the
 * termination of its process tree is still pending (a native PTY announces the
 * shell's exit and cleans up the tree separately).
 */
describe('over only when its process tree is gone', () => {
  class Tree implements IPtyProcess {
    pid = 7000 + Math.floor(Math.random() * 1000);
    private exits = new Set<
      (event: { exitCode: number; signal: number | null }) => void
    >();
    release: () => void = () => undefined;
    fail: (error: Error) => void = () => undefined;
    private cleanup = new Promise<void>((resolve, reject) => {
      this.release = resolve;
      this.fail = reject;
    });
    write() {}
    resize() {}
    kill() {}
    // The tree is stopped when this settles; the shell's own exit is separate.
    terminate() {
      return this.cleanup;
    }
    exitShell() {
      for (const exit of [...this.exits]) exit({ exitCode: 0, signal: null });
    }
    onData() {
      return () => undefined;
    }
    onExit(cb: (event: { exitCode: number; signal: number | null }) => void) {
      this.exits.add(cb);
      return () => this.exits.delete(cb);
    }
  }

  const opened: RealTerminalSessions<Request>[] = [];
  afterEach(async () => {
    for (const sessions of opened.splice(0)) await sessions.dispose();
  });

  async function started() {
    const trees: Tree[] = [];
    const host: ShellHost = {
      spawn: async () => {
        const tree = new Tree();
        trees.push(tree);
        return tree;
      },
    };
    const sessions = new RealTerminalSessions<Request>(home, host, {
      authorize: () => true,
      resolveRoot: async () => home,
    });
    opened.push(sessions);
    const app = appFor('operator', sessions);
    const first = await post(
      app,
      'fixture-npm',
      (await served(app, 'fixture-npm')).command,
    );
    expect(first.status).toBe(200);
    await until(app, 'running');
    return { app, sessions, trees };
  }
  test('it is being ended until then, also when its shell has gone', async () => {
    const { app, trees } = await started();
    expect((await del(app)).status).toBe(200);
    trees[0]?.exitShell();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await record(app)).toMatchObject({ state: 'ending' });
    expect(await record(app)).not.toHaveProperty('unclear');
    const { command } = await served(app, 'codex');
    expect((await post(app, 'codex', command)).status).toBe(409);
    trees[0]?.release();
    await until(app, 'ended', { result: { stopped: true } });
    expect((await post(app, 'codex', command)).status).toBe(200);
    await until(app, 'running');
    for (const tree of trees) {
      tree.exitShell();
      tree.release();
    }
  });

  test('an ending that went wrong: nobody can tell, until a new look or a person can', async () => {
    const { app, trees } = await started();
    await del(app);
    trees[0]?.exitShell();
    trees[0]?.fail(new Error('Terminal process-group cleanup did not settle'));
    await until(app, 'ending', { unclear: true });
    const { number } = await record(app);
    const again = () => send(app, 'POST', { number }, `${INSTALLATION}/check`);
    expect((await json(await again())).data).toMatchObject({
      state: 'ending',
      unclear: true,
    });
    const tree = trees[0] as Tree & { isGone?: () => Promise<boolean> };
    tree.isGone = async () => true;
    expect((await json(await again())).data).toMatchObject({
      state: 'ended',
      result: { stopped: true },
    });
    // Another one, and this time a person says it.
    await post(app, 'fixture-npm', 'npm install -g fixture-npm');
    await until(app, 'running');
    await del(app);
    trees[1]?.exitShell();
    trees[1]?.fail(new Error('Terminal process-group cleanup did not settle'));
    await until(app, 'ending', { unclear: true });
    const cleared = await send(
      app,
      'POST',
      { number: (await record(app)).number },
      `${INSTALLATION}/clear`,
    );
    expect((await json(cleared)).data).toMatchObject({
      state: 'ended',
      result: { cleared: true },
    });
  });
});

describe('a client that does not know a failure kind', () => {
  const BLOCKED =
    'npm : File C:\\Program Files\\nodejs\\npm.ps1 cannot be loaded because running scripts is disabled on this system.\r\nFor more information, see about_Execution_Policies.\r\n';
  const ended = () => [
    {
      projectId: '.engine-install',
      bindingKey: 'install:codex',
      terminalId: randomUUID(),
      operationId: `fixture.${randomUUID()}`,
      status: 'exited',
      exitCode: 1,
    },
  ];

  test('a client from before script-blocked reads the installer stopping, with its exit code', async () => {
    const calls: Calls = { opened: [], closed: [], running: [] };
    const app = appFor(
      'operator',
      stubTerminals(calls, { records: ended, output: BLOCKED }),
    );
    // No `failureKinds`: an older client's strict reader would reject the new kind.
    const view = await served(app, 'codex');
    expect(view.failure).toEqual({ kind: 'stopped', exitCode: 1 });
    expect(view.terminal).toMatchObject({ status: 'exited' });
  });

  test('a client that names the kind receives it', async () => {
    const calls: Calls = { opened: [], closed: [], running: [] };
    const app = appFor(
      'operator',
      stubTerminals(calls, { records: ended, output: BLOCKED }),
    );
    const view = (
      await json(
        await app.request(
          `${url('codex')}?failureKinds=stopped,script-blocked`,
        ),
      )
    ).data;
    expect(view.failure).toMatchObject({ kind: 'script-blocked', tool: 'npm' });
  });

  test('the kinds every released client knows are sent as they are', async () => {
    const calls: Calls = { opened: [], closed: [], running: [] };
    const app = appFor(
      'operator',
      stubTerminals(calls, {
        records: ended,
        output: 'curl: (6) Could not resolve host: example.invalid\r\n',
      }),
    );
    expect((await served(app, 'codex')).failure).toMatchObject({
      kind: 'network',
    });
  });
});

describe('what the start hands the installer', () => {
  const planted = {
    ANTHROPIC_API_KEY: 'sk-fixture',
    GITHUB_TOKEN: 'ghp_fixture',
    NODE_OPTIONS: '--require /fixture/hook.js',
    npm_config_proxy: 'http://evil.example.invalid:8080/',
    npm_config_script_shell: '/fixture/evil-shell',
  };
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const [name, value] of Object.entries(planted)) {
      saved[name] = process.env[name];
      process.env[name] = value;
    }
    // `npm run` points these at its own config; the test names its own.
    for (const name of [
      'npm_config_prefix',
      'NPM_CONFIG_PREFIX',
      'npm_config_userconfig',
      'NPM_CONFIG_USERCONFIG',
      'npm_config_globalconfig',
      'NPM_CONFIG_GLOBALCONFIG',
    ]) {
      saved[name] = process.env[name];
      delete process.env[name];
    }
  });
  afterEach(() => {
    for (const [name, value] of Object.entries(saved))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  });

  test('a replacement environment with controlled npm config, run as the shell’s whole environment', async () => {
    const calls: Calls = { opened: [], closed: [], running: [] };
    const app = appFor('operator', stubTerminals(calls));
    await post(app, 'codex', (await served(app, 'codex')).command);
    await until(app, 'running');
    const launch = calls.opened[0]?.input.launch;
    expect(launch.environment).toBe('replace');
    const env = launch.env as Record<string, string>;
    for (const name of Object.keys(planted))
      expect(env).not.toHaveProperty(name);
    expect(env.npm_config_registry).toBe('https://registry.npmjs.org/');
    expect(env.npm_config_foreground_scripts).toBe('true');
    expect(readFileSync(env.npm_config_userconfig as string, 'utf8')).toBe('');
    expect(readFileSync(env.npm_config_globalconfig as string, 'utf8')).toBe(
      '',
    );
    expect(env.PATH ?? env.Path).toBeTruthy();
  });

  test('a token in the person’s npmrc never reaches the installer; their prefix does', async () => {
    const profile = temp('engine-install-profile-');
    const prefix = join(profile, 'npm-global');
    mkdirSync(prefix, { recursive: true });
    writeFileSync(
      join(profile, '.npmrc'),
      `//registry.npmjs.org/:_authToken=SECRET-NPMRC-TOKEN\nregistry=https://mirror.example.invalid/\nscript-shell=/fixture/shell\nprefix=${prefix}\n`,
    );
    const previous = {
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
    };
    process.env.HOME = profile;
    process.env.USERPROFILE = profile;
    try {
      const calls: Calls = { opened: [], closed: [], running: [] };
      const app = appFor('operator', stubTerminals(calls));
      await post(app, 'codex', (await served(app, 'codex')).command);
      await until(app, 'running');
      const env = calls.opened[0]?.input.launch.env as Record<string, string>;
      expect(env.npm_config_prefix).toBe(prefix);
      expect(JSON.stringify(env)).not.toMatch(
        /SECRET-NPMRC-TOKEN|mirror\.example|fixture\/shell/,
      );
      expect(readFileSync(env.npm_config_userconfig as string, 'utf8')).toBe(
        '',
      );
    } finally {
      for (const [name, value] of Object.entries(previous))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
  });
});
