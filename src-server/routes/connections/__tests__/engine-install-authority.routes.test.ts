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
import type { TerminalSessions } from '../../../services/terminal/terminal-sessions.js';
import { createEngineSetupActionsRoutes } from '../engine-setup-actions.js';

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
}

function stubTerminals(
  calls: Calls,
  options: {
    records?: () => Record<string, unknown>[];
    all?: () => Record<string, unknown>[];
    beforeAuthorize?: () => void | Promise<void>;
    holdOpen?: Promise<void>;
  } = {},
) {
  const terminals = {
    list: async (_request: unknown, scope: { bindingKey: string }) =>
      (options.records?.() ?? []).filter(
        (record) => record.bindingKey === scope.bindingKey,
      ),
    listInternal: async () => options.all?.() ?? options.records?.() ?? [],
    readInternal: async () => ({
      journal: { firstSeq: 1, lastSeq: 0, reset: false, records: [] },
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
      return { terminalId: randomUUID(), exited: new Promise(() => undefined) };
    },
    closeInternal: async (_scope: unknown, terminalId: string) => {
      calls.closed.push(terminalId);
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
};

function appFor(
  who: Who,
  terminals: TerminalSessions<Request> | undefined,
  extra: { installerConfigDirectory?: string } = {},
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
      configLoader,
      personalHost: true,
      terminals: () => terminals,
      terminalAllows: (_request, operation) => state.terminalAllows(operation),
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
function post(
  app: Hono,
  id: string,
  command: string,
  operationId = randomUUID(),
) {
  return app.request(url(id), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ command, operationId }),
  });
}
function del(app: Hono, id: string, target: Record<string, string>) {
  return app.request(url(id), {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(target),
  });
}

beforeEach(async () => {
  home = temp('engine-install-authority-');
  configLoader = new ConfigLoader({ projectHomeDir: home });
  state = { current: () => true, terminalAllows: () => true };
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
      const calls: Calls = { opened: [], closed: [] };
      const app = appFor(who, stubTerminals(calls));
      const view = await served(app, id);
      expect(view).toMatchObject({ allowed: true, canStop: true });
      const response = await post(app, id, view.command);
      expect(response.status).toBe(200);
      expect(calls.opened).toHaveLength(1);
    }
  });

  test.each(REFUSED)(
    '%s is refused with a code, and nothing launches',
    async (who) => {
      const calls: Calls = { opened: [], closed: [] };
      const app = appFor(who, stubTerminals(calls));
      const read = await app.request(url('claude'));
      expect(read.status).toBe(403);
      expect(await json(read)).toMatchObject({ code: 'operator_only' });
      const start = await post(app, 'claude', 'anything');
      expect(start.status).toBe(403);
      expect(await json(start)).toMatchObject({ code: 'operator_only' });
      const stop = await del(app, 'claude', {
        terminalId: randomUUID(),
        operationId: randomUUID(),
      });
      expect(stop.status).toBe(403);
      expect(calls.opened).toEqual([]);
      expect(calls.closed).toEqual([]);
    },
  );

  test('an operator device without terminal operate scope can watch but neither start nor stop', async () => {
    state.terminalAllows = (operation) => operation === 'observe';
    const calls: Calls = { opened: [], closed: [] };
    const app = appFor('own-device', stubTerminals(calls));
    const view = await served(app, 'codex');
    expect(view).toMatchObject({ allowed: false, canStop: false });
    const start = await post(app, 'codex', view.command);
    expect(start.status).toBe(403);
    expect(await json(start)).toMatchObject({ code: 'terminal_scope' });
    expect(calls.opened).toEqual([]);
  });

  test('the operator’s phone sees the terminal and the reason, and can stop it', async () => {
    const terminalId = randomUUID();
    const operationId = randomUUID();
    const calls: Calls = { opened: [], closed: [] };
    const record = {
      projectId: '.engine-install',
      bindingKey: 'install:codex',
      terminalId,
      operationId,
      status: 'running',
      exitCode: null,
    };
    const app = appFor(
      'own-device',
      stubTerminals(calls, { records: () => [record] }),
    );
    expect((await served(app, 'codex')).terminal).toMatchObject({ terminalId });
    expect((await del(app, 'codex', { terminalId, operationId })).status).toBe(
      200,
    );
    expect(calls.closed).toEqual([terminalId]);
  });

  test('a credential that loses its standing while the request waits in the queue launches nothing', async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: Calls = { opened: [], closed: [] };
    const app = appFor('operator', stubTerminals(calls, { holdOpen: hold }));
    const command = (await served(app, 'codex')).command;
    const first = post(app, 'codex', command);
    const second = post(app, 'codex', command);
    // The second request is queued behind the first. Its credential is
    // withdrawn before the queue reaches it.
    await new Promise((resolve) => setTimeout(resolve, 20));
    state.current = () => false;
    release();
    expect((await first).status).toBe(200);
    const refused = await second;
    expect(refused.status).toBe(403);
    expect(calls.opened).toHaveLength(1);
  });

  test('a scope withdrawn after admission and before the spawn launches nothing', async () => {
    const calls: Calls = { opened: [], closed: [] };
    const app = appFor(
      'operator',
      stubTerminals(calls, {
        beforeAuthorize: () => {
          state.terminalAllows = () => false;
        },
      }),
    );
    const response = await post(
      app,
      'codex',
      (await served(app, 'codex')).command,
    );
    expect(response.status).toBe(403);
    expect(calls.opened).toEqual([]);
  });

  test('the command must be the reviewed one', async () => {
    const calls: Calls = { opened: [], closed: [] };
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
    const calls: Calls = { opened: [], closed: [] };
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
    const calls: Calls = { opened: [], closed: [] };
    const app = appFor('operator', stubTerminals(calls));
    const view = await served(app, 'claude');
    expect(view.allowed).toBe(true);
    expect((await post(app, 'claude', view.command)).status).toBe(200);
  });

  test('a policy that changes after admission refuses at the spawn with the typed code, not a generic failure', async () => {
    const calls: Calls = { opened: [], closed: [] };
    const app = appFor(
      'operator',
      stubTerminals(calls, {
        beforeAuthorize: () => policy({ allowed: ['acp'] }),
      }),
    );
    const view = await served(app, 'claude');
    expect(view.allowed).toBe(true);
    const response = await post(app, 'claude', view.command);
    expect(response.status).toBe(403);
    expect(await json(response)).toMatchObject({
      code: MANAGED_POLICY_ENGINE_REFUSED_CODE,
    });
    expect(calls.opened).toEqual([]);
  });

  test('once the policy denies the engine, a running attempt can still be watched and stopped', async () => {
    const terminalId = randomUUID();
    const operationId = randomUUID();
    const calls: Calls = { opened: [], closed: [] };
    const app = appFor(
      'operator',
      stubTerminals(calls, {
        records: () => [
          {
            projectId: '.engine-install',
            bindingKey: 'install:claude',
            terminalId,
            operationId,
            status: 'running',
            exitCode: null,
          },
        ],
      }),
    );
    policy({ allowed: ['acp'] });
    const view = await served(app, 'claude');
    expect(view).toMatchObject({ allowed: false, canStop: true });
    expect(view.terminal).toMatchObject({ terminalId });
    expect((await del(app, 'claude', { terminalId, operationId })).status).toBe(
      200,
    );
    expect(calls.closed).toEqual([terminalId]);
  });
});

describe('Stop matches the attempt', () => {
  test('both ids must name one attempt in the engine’s own binding', async () => {
    const terminalId = randomUUID();
    const operationId = randomUUID();
    const calls: Calls = { opened: [], closed: [] };
    const app = appFor(
      'operator',
      stubTerminals(calls, {
        records: () => [
          {
            projectId: '.engine-install',
            bindingKey: 'install:codex',
            terminalId,
            operationId,
            status: 'running',
            exitCode: null,
          },
        ],
      }),
    );
    // The right terminal with another attempt's operation id, and the other way.
    await del(app, 'codex', { terminalId, operationId: randomUUID() });
    await del(app, 'codex', { terminalId: randomUUID(), operationId });
    // Another engine's route cannot name this engine's attempt.
    await del(app, 'claude', { terminalId, operationId });
    expect(calls.closed).toEqual([]);
    await del(app, 'codex', { terminalId, operationId });
    expect(calls.closed).toEqual([terminalId]);
  });
});

describe('npm installs run one at a time', () => {
  const running = (bindingKey: string, status = 'running') => ({
    projectId: '.engine-install',
    bindingKey,
    terminalId: randomUUID(),
    operationId: randomUUID(),
    status,
    exitCode: status === 'exited' ? 0 : null,
  });

  test('Codex waits for a running npm install of another engine, then starts', async () => {
    let other = running('install:fixture-npm');
    const calls: Calls = { opened: [], closed: [] };
    const app = appFor(
      'operator',
      stubTerminals(calls, { all: () => [other] }),
    );
    const command = (await served(app, 'codex')).command;
    const busy = await post(app, 'codex', command);
    expect(busy.status).toBe(409);
    expect(await json(busy)).toMatchObject({ code: 'engine-install-busy' });
    expect(calls.opened).toEqual([]);
    other = running('install:fixture-npm', 'exited');
    expect((await post(app, 'codex', command)).status).toBe(200);
  });

  test('a running installer that is not npm does not hold Codex back', async () => {
    const calls: Calls = { opened: [], closed: [] };
    const app = appFor(
      'operator',
      stubTerminals(calls, { all: () => [running('install:fixture-script')] }),
    );
    expect(
      (await post(app, 'codex', (await served(app, 'codex')).command)).status,
    ).toBe(200);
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
    const calls: Calls = { opened: [], closed: [] };
    const app = appFor('operator', stubTerminals(calls));
    await post(app, 'codex', (await served(app, 'codex')).command);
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
      const calls: Calls = { opened: [], closed: [] };
      const app = appFor('operator', stubTerminals(calls));
      await post(app, 'codex', (await served(app, 'codex')).command);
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
