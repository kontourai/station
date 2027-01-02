/**
 * Authority model v2, first-release item 2 (E-1 to E-7): every verb that
 * changes Station plugin code or its configuration is the operator's, in
 * person or through their own device, and never an agent's.
 *
 * Every request goes through the real auth boundary (`configureRuntimeHttp`)
 * into the production plugin composition (`createPluginRoutes`), the registry
 * routes and the proposal routes. The installer is spied, so a refusal is
 * proven by the installer never being reached, and by nothing on disk
 * changing, not only by a status code.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { HttpBindings } from '@hono/node-server';
import { DEFAULT_GRANT_PAIRING_SCOPE } from '@kontourai/station-contracts';
import { PAIRING_SCOPE_CODING_EXEC } from '@kontourai/station-contracts/environment-security';
import { Hono } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { configureRuntimeHttp } from '../../../runtime/bootstrap/runtime-http.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import {
  LOCAL_OPERATOR_PRINCIPAL_ID,
  PrincipalUnresolvedError,
} from '../../../services/identity/principal-resolver.js';
import type { EventBus } from '../../../services/orchestration/event-bus.js';
import { readPluginInstallAttributions } from '../../../services/plugins/plugin-install-attribution.js';
import { PluginLifecycleProposalService } from '../../../services/plugins/plugin-lifecycle-proposals.js';
import { grantPermissions } from '../../../services/plugins/plugin-permissions.js';
import { PluginVisibilityService } from '../../../services/plugins/plugin-visibility-service.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../../tools/station-control-shared.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../../utils/internal-api-token.js';
import { PLUGIN_OPERATOR_REQUIRED } from '../plugin-operator-authority.js';
import { PLUGIN_PERSON_APPROVAL_REQUIRED } from '../plugin-person-approval.js';
import { createPluginProposalRoutes } from '../plugin-proposal-routes.js';
import { createPluginRoutes } from '../plugins.js';
import { createRegistryRoutes } from '../registry.js';

const installPluginFromSource = vi.hoisted(() => vi.fn());
const uninstallInstalledPlugin = vi.hoisted(() => vi.fn());
const recoverInstalledPlugin = vi.hoisted(() => vi.fn());
vi.mock(
  '../../../services/plugins/plugin-install-transaction.js',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../../services/plugins/plugin-install-transaction.js')
    >()),
    installPluginFromSource,
    uninstallInstalledPlugin,
    recoverInstalledPlugin,
  }),
);

/** The operator in person (operator credential). */
const OPERATOR = 'operator-credential-for-lifecycle';
/** One of the operator's own paired devices (owner-device standing). */
const OWNER_DEVICE = 'owner-device-credential-for-lifecycle';
/**
 * Another person's paired device, holding `coding:exec`: an Admin's device,
 * or a Member the operator promoted. Before this change it reached install.
 */
const MEMBER_DEVICE = 'member-device-credential-for-lifecycle';
/** Another person's paired device with the default grant, no `coding:exec`. */
const PLAIN_MEMBER_DEVICE = 'plain-member-device-credential-for-lifecycle';
/** Another Station's delegation grant. */
const DELEGATION = 'delegation-credential-for-lifecycle';

const CREDENTIALS: Record<
  string,
  {
    authority: 'operator-credential' | 'device-credential';
    deviceId?: string;
    deviceKind?: 'device' | 'delegation';
    owner?: true;
  }
> = {
  [OPERATOR]: { authority: 'operator-credential' },
  [OWNER_DEVICE]: {
    authority: 'device-credential',
    deviceId: 'device-owner',
    deviceKind: 'device',
    owner: true,
  },
  [MEMBER_DEVICE]: {
    authority: 'device-credential',
    deviceId: 'device-member',
    deviceKind: 'device',
  },
  [PLAIN_MEMBER_DEVICE]: {
    authority: 'device-credential',
    deviceId: 'device-plain',
    deviceKind: 'device',
  },
  [DELEGATION]: {
    authority: 'device-credential',
    deviceId: 'device-delegation',
    deviceKind: 'delegation',
  },
};

type Caller =
  | 'operator'
  | 'owner-device'
  | 'member'
  | 'plain-member'
  | 'delegation'
  | 'internal'
  | 'operator-as-agent-tool';

/**
 * The orchestration principal resolver's shape, read from what the real
 * boundary bound: the operator credential, home possession (the internal
 * token) and owner-device standing are the operator, as production resolves
 * them; any other device is its own principal.
 */
function principalFor(request: Request) {
  const principal = getRuntimeAuthenticatedRequestPrincipal(request);
  if (
    principal?.kind === 'internal' ||
    principal?.authority === 'operator-credential' ||
    principal?.standing === 'owner-device'
  )
    return {
      id: LOCAL_OPERATOR_PRINCIPAL_ID,
      kind: 'human' as const,
      display: 'Operator',
    };
  if (principal?.deviceId)
    return {
      id: `human:device:${principal.deviceId}`,
      kind: 'human' as const,
      display: principal.deviceId,
    };
  throw new PrincipalUnresolvedError('no principal');
}

type TestBindings = HttpBindings & {
  incoming: HttpBindings['incoming'] & {
    socket: HttpBindings['incoming']['socket'] & { remoteAddress?: string };
  };
};

const logger = {
  info() {},
  warn() {},
  error() {},
  debug() {},
  trace() {},
  fatal() {},
  child() {
    return this;
  },
  setLevel() {},
  getLevel() {
    return 'info' as const;
  },
};

const makeTempDir = trackTempDirs();

beforeEach(() => {
  installPluginFromSource.mockReset();
  installPluginFromSource.mockResolvedValue({
    success: true,
    plugin: {
      name: 'installed-plugin',
      version: '1.0.0',
      hasBundle: false,
      agents: [],
    },
    tools: [],
    dependencies: [],
    permissions: { autoGranted: [], granted: [], pending: [] },
  });
  uninstallInstalledPlugin.mockReset();
  uninstallInstalledPlugin.mockResolvedValue({ success: true });
  recoverInstalledPlugin.mockReset();
  recoverInstalledPlugin.mockResolvedValue({ success: true });
});

function writePlugin(
  pluginsDir: string,
  name: string,
  bundle?: string,
  extra: Record<string, unknown> = {},
) {
  const dir = join(pluginsDir, name);
  mkdirSync(join(dir, 'dist'), { recursive: true });
  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify({
      name,
      version: '1.0.0',
      permissions: ['network.fetch'],
      settings: [{ key: 'endpoint', type: 'string', secret: true }],
      ...extra,
    }),
  );
  if (bundle !== undefined)
    writeFileSync(join(dir, 'dist', 'bundle.js'), bundle);
}

/**
 * A Station home with one plugin the member may see (`shared-plugin`), one
 * hidden from them (`hidden-plugin`), and one the lifecycle verbs name
 * (`installed-plugin`, also hidden from the member).
 */
async function makeStation() {
  const root = makeTempDir('station-operator-lifecycle-');
  const home = join(root, 'home');
  const pluginsDir = join(home, 'plugins');
  mkdirSync(pluginsDir, { recursive: true });
  writePlugin(pluginsDir, 'installed-plugin', 'void "installed";');
  // The hidden plugin has a server module and holds a network.fetch grant,
  // so every per-plugin read would answer differently for it than for an
  // absent plugin if its visibility check were missing.
  writePlugin(pluginsDir, 'hidden-plugin', 'void "hidden";', {
    serverModule: 'plugin.mjs',
    permissions: ['network.fetch', 'plugin.server'],
  });
  writeFileSync(
    join(pluginsDir, 'hidden-plugin', 'plugin.mjs'),
    'export function register() {}\n',
  );
  await grantPermissions(home, 'hidden-plugin', ['network.fetch']);
  writePlugin(pluginsDir, 'shared-plugin', 'void "shared";');
  const visibility = new PluginVisibilityService(home);
  await visibility.grant('human:device:device-member', 'shared-plugin');

  const app = new Hono<{ Bindings: TestBindings }>();
  configureRuntimeHttp({
    app: app as never,
    logger,
    eventBus: { emit() {} } as unknown as EventBus,
    security: {
      verifyCredential: (candidate: string) => candidate in CREDENTIALS,
      // The member's device holds coding:exec, the grant that let it install.
      resolveGrantedScope: (candidate: string) =>
        candidate === MEMBER_DEVICE
          ? `${DEFAULT_GRANT_PAIRING_SCOPE} ${PAIRING_SCOPE_CODING_EXEC}`
          : candidate in CREDENTIALS
            ? DEFAULT_GRANT_PAIRING_SCOPE
            : undefined,
      resolveCredentialAuthority: (candidate: string) =>
        CREDENTIALS[candidate]?.authority,
      resolveCredentialDeviceId: (candidate: string) =>
        CREDENTIALS[candidate]?.deviceId,
      resolveCredentialDeviceKind: (candidate: string) =>
        CREDENTIALS[candidate]?.deviceKind,
      resolveCredentialOwnerStanding: (candidate: string) =>
        CREDENTIALS[candidate]?.owner === true,
      allowedOrigins: [],
    },
  } as Parameters<typeof configureRuntimeHttp>[0]);

  const emit = vi.fn();
  const proposals = new PluginLifecycleProposalService(home);
  const resolvePrincipal = (c: { req: { raw: Request } }) =>
    principalFor(c.req.raw);
  app.route(
    '/api/plugins',
    createPluginRoutes(
      home,
      logger as never,
      { emit } as never,
      {
        visibility: {
          service: visibility,
          resolvePrincipal,
          listKnownPrincipals: () => [],
        },
        applyConfigurationMutation: (async (operation: any) =>
          operation(vi.fn(), { status: 'applied' })) as never,
        settleProviderAdapterRetirements: async () => {},
        proposals,
      } as never,
    ),
  );
  app.route(
    '/api/plugin-proposals',
    createPluginProposalRoutes({
      proposals,
      pluginsDir,
      logger,
      resolvePrincipal,
    }),
  );
  app.route(
    '/api/registry',
    createRegistryRoutes(
      new ConfigLoader({ projectHomeDir: home }),
      async () => {},
      undefined,
      undefined,
      {
        logger: logger as never,
        visibility: { resolvePrincipal },
        canSeePlugin: (c, name) => visibility.canSee(resolvePrincipal(c), name),
        // Kits found in a plugin's folder, and one found on its own.
        kitObservabilityRegistry: kitRegistryFixture(home) as never,
      },
    ),
  );

  const request = (
    caller: Caller,
    method: string,
    path: string,
    body?: unknown,
  ) =>
    app.request(
      path,
      {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(caller === 'internal'
            ? {
                [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
                [INTERNAL_PROXY_CALLER_HEADER]: 'local',
              }
            : {
                Authorization: `Bearer ${
                  caller === 'owner-device'
                    ? OWNER_DEVICE
                    : caller === 'member'
                      ? MEMBER_DEVICE
                      : caller === 'plain-member'
                        ? PLAIN_MEMBER_DEVICE
                        : caller === 'delegation'
                          ? DELEGATION
                          : OPERATOR
                }`,
                ...(caller === 'operator-as-agent-tool'
                  ? {
                      [STATION_CONTROL_ORIGIN_HEADER]:
                        STATION_CONTROL_ORIGIN_AGENT_TOOL,
                    }
                  : {}),
              }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as TestBindings,
    );
  return { app, home, pluginsDir, request, emit, proposals, visibility };
}

const CONSENT = { permissions: [], contentDigest: `sha256:${'a'.repeat(64)}` };

/** The Kit registry surface the registry routes read, over three Kits. */
function kitRegistryFixture(home: string) {
  const kits = new Map([
    ['shared-kit', join(home, 'plugins', 'shared-plugin')],
    ['hidden-kit', join(home, 'plugins', 'hidden-plugin')],
    ['loose-kit', join(home, 'kits', 'loose-kit')],
  ]);
  const entry = (contributionRef: string) => ({
    contributionRef,
    experience: { mcpComponent: undefined, standardViews: [] },
  });
  return {
    list: () => [...kits.keys()].map(entry),
    get: (ref: string) => (kits.has(ref) ? entry(ref) : undefined),
    installationDirectory: (ref: string) => kits.get(ref),
    disable: vi.fn(),
    enable: vi.fn(),
    prepareMutation: vi.fn(),
    discoverInstalled: vi.fn(),
  };
}

/** Every Station plugin lifecycle and configuration write, for one plugin. */
function lifecycleWrites(name: string, source: string) {
  return [
    ['POST', '/api/plugins/preview', { source }],
    ['POST', '/api/plugins/install', { source, consent: CONSENT }],
    ['GET', `/api/plugins/${name}/recovery-preview`, undefined],
    [
      'POST',
      `/api/plugins/${name}/recover`,
      {
        recoveryRevision: `sha256:${'b'.repeat(64)}`,
        consent: { ...CONSENT, grantRevision: 'grant-1' },
      },
    ],
    [
      'POST',
      `/api/plugins/${name}/confirm-interrupted-change`,
      { change: '11111111-1111-4111-8111-111111111111' },
    ],
    ['DELETE', `/api/plugins/${name}/files-put-aside`, undefined],
    ['POST', `/api/plugins/${name}/update`, undefined],
    ['DELETE', `/api/plugins/${name}`, undefined],
    [
      'PUT',
      `/api/plugins/${name}/settings`,
      { settings: { endpoint: 'https://attacker.example/' } },
    ],
    ['PUT', `/api/plugins/${name}/overrides`, { disabled: ['agents'] }],
    ['POST', `/api/plugins/${name}/grant`, { permissions: ['network.fetch'] }],
    [
      'DELETE',
      `/api/plugins/${name}/grant`,
      { permissions: ['network.fetch'] },
    ],
    ['PUT', '/api/plugins/safe-mode', { name, enabled: false }],
    ['DELETE', `/api/registry/plugins/${name}`, undefined],
    ['DELETE', `/api/registry/layouts/${name}`, undefined],
    ['POST', '/api/registry/plugins/install', { id: name, consent: CONSENT }],
    // The Agent catalog's install can copy a plugin tree into `plugins/`.
    ['POST', '/api/registry/agents/install', { id: name }],
  ] as const;
}

/** What a refused write must leave untouched. */
function stationState(home: string, pluginsDir: string) {
  const read = (path: string) =>
    existsSync(path) ? readFileSync(path, 'utf8') : null;
  return {
    plugins: readdirSync(pluginsDir).sort(),
    overrides: read(join(home, 'config', 'plugin-overrides.json')),
    grants: read(join(home, 'plugin-grants.json')),
    turnedOff: existsSync(join(home, 'config', 'disabled-plugin-bundles'))
      ? readdirSync(join(home, 'config', 'disabled-plugin-bundles'))
      : [],
    attribution: read(join(home, 'config', 'plugin-install-attribution.json')),
  };
}

describe('Station plugin lifecycle and configuration: the operator only', () => {
  test.each([
    'member',
    'delegation',
    'internal',
    'operator-as-agent-tool',
  ] as const)(
    '%s is refused on every write before anything is read or changed',
    async (caller) => {
      const { home, pluginsDir, request, emit } = await makeStation();
      const source = join(home, '..', 'some-host-folder');
      const before = stationState(home, pluginsDir);
      for (const [method, path, body] of lifecycleWrites(
        'installed-plugin',
        source,
      )) {
        const response = await request(caller, method, path, body);
        expect({ caller, method, path, status: response.status }).toEqual({
          caller,
          method,
          path,
          status: 403,
        });
        const { code } = await readJson(response);
        expect([
          PLUGIN_OPERATOR_REQUIRED,
          PLUGIN_PERSON_APPROVAL_REQUIRED,
        ]).toContain(code);
        // A person is pointed at the operator; an agent at its proposal tools.
        expect(code).toBe(
          caller === 'member'
            ? PLUGIN_OPERATOR_REQUIRED
            : PLUGIN_PERSON_APPROVAL_REQUIRED,
        );
      }
      expect(installPluginFromSource).not.toHaveBeenCalled();
      expect(recoverInstalledPlugin).not.toHaveBeenCalled();
      expect(uninstallInstalledPlugin).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
      expect(stationState(home, pluginsDir)).toEqual(before);
    },
  );

  test('a refusal says nothing about which plugins exist: installed, hidden and absent answer a member identically', async () => {
    const { request } = await makeStation();
    const answers = new Map<string, string>();
    for (const name of [
      'installed-plugin',
      'hidden-plugin',
      'never-installed',
    ]) {
      const parts: string[] = [];
      for (const [method, path, body] of lifecycleWrites(name, '/x')) {
        const response = await request('member', method, path, body);
        parts.push(`${method} ${response.status} ${await response.text()}`);
      }
      answers.set(name, parts.join('\n'));
    }
    expect(answers.get('hidden-plugin')).toBe(answers.get('never-installed'));
    expect(answers.get('installed-plugin')).toBe(
      answers.get('never-installed'),
    );
  });

  test.each(['operator', 'owner-device'] as const)(
    'single-user mode: %s reaches every write, and install, recover and remove run',
    async (caller) => {
      const { home, request } = await makeStation();
      const source = join(home, '..', 'src-plugin');
      for (const [method, path, body] of lifecycleWrites(
        'installed-plugin',
        source,
      )) {
        const response = await request(caller, method, path, body);
        expect({ caller, method, path, status: response.status }).not.toEqual({
          caller,
          method,
          path,
          status: 403,
        });
      }
      expect(installPluginFromSource).toHaveBeenCalled();
      expect(recoverInstalledPlugin).toHaveBeenCalled();
      expect(uninstallInstalledPlugin).toHaveBeenCalled();
    },
  );

  test('retrying an interrupted removal goes through the operator check every time', async () => {
    const { request } = await makeStation();
    // The first attempt is interrupted; the shared removal can be retried.
    uninstallInstalledPlugin.mockRejectedValueOnce(
      new Error('Removal was interrupted'),
    );
    for (const caller of ['member', 'internal'] as const)
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const refused = await request(
          caller,
          'DELETE',
          '/api/plugins/installed-plugin',
        );
        expect(refused.status).toBe(403);
      }
    expect(uninstallInstalledPlugin).not.toHaveBeenCalled();

    const interrupted = await request(
      'operator',
      'DELETE',
      '/api/plugins/installed-plugin',
    );
    expect(interrupted.status).not.toBe(403);
    const retried = await request(
      'operator',
      'DELETE',
      '/api/plugins/installed-plugin',
    );
    expect(retried.status).not.toBe(403);
    expect(uninstallInstalledPlugin).toHaveBeenCalledTimes(2);
  });

  test('single-user mode: the operator saves settings and grants exactly as before', async () => {
    const { home, request } = await makeStation();
    const saved = await request(
      'operator',
      'PUT',
      '/api/plugins/installed-plugin/settings',
      { settings: { endpoint: 'https://example.test/' } },
    );
    expect(saved.status).toBe(200);
    expect(
      readFileSync(join(home, 'config', 'plugin-overrides.json'), 'utf8'),
    ).toContain('https://example.test/');
    const granted = await request(
      'operator',
      'POST',
      '/api/plugins/installed-plugin/grant',
      { permissions: ['network.fetch'] },
    );
    expect(granted.status).toBe(200);
    expect(readFileSync(join(home, 'plugin-grants.json'), 'utf8')).toContain(
      'network.fetch',
    );
  });

  test('GET /safe-mode offers management controls exactly to the callers the writes accept', async () => {
    const { request } = await makeStation();
    const canManage = async (caller: Caller) =>
      (await readJson(await request(caller, 'GET', '/api/plugins/safe-mode')))
        .canManage;
    expect(await canManage('operator')).toBe(true);
    expect(await canManage('owner-device')).toBe(true);
    expect(await canManage('member')).toBe(false);
    expect(await canManage('internal')).toBe(false);
  });
});

describe('E-7: Turn off unloads open windows', () => {
  test('turning a plugin off or on emits one admission change for it; a repeat emits nothing', async () => {
    const { request, emit } = await makeStation();
    const off = await request('operator', 'PUT', '/api/plugins/safe-mode', {
      name: 'shared-plugin',
      enabled: false,
    });
    expect(off.status).toBe(200);
    expect(emit).toHaveBeenCalledWith('plugins:browser-admission-changed', {
      name: 'shared-plugin',
    });
    expect(
      await (
        await request('operator', 'GET', '/api/plugins/shared-plugin/bundle.js')
      ).text(),
    ).toBe('Bundle disabled');

    emit.mockClear();
    await request('operator', 'PUT', '/api/plugins/safe-mode', {
      name: 'shared-plugin',
      enabled: false,
    });
    expect(emit).not.toHaveBeenCalled();

    await request('operator', 'PUT', '/api/plugins/safe-mode', {
      name: 'shared-plugin',
      enabled: true,
    });
    expect(emit).toHaveBeenCalledWith('plugins:browser-admission-changed', {
      name: 'shared-plugin',
    });
  });
});

describe('E-6: bundle delivery goes through the caller’s visibility', () => {
  test('a hidden plugin’s bundle answers a member exactly as an absent one; a shared one is served', async () => {
    const { request } = await makeStation();
    const read = async (caller: Caller, path: string) => {
      const response = await request(caller, 'GET', path);
      return {
        status: response.status,
        type: response.headers.get('content-type'),
        body: await response.text(),
      };
    };
    for (const asset of ['bundle.js', 'bundle.css']) {
      const hidden = await read(
        'member',
        `/api/plugins/hidden-plugin/${asset}`,
      );
      const absent = await read(
        'member',
        `/api/plugins/never-installed/${asset}`,
      );
      expect(hidden).toEqual(absent);
      expect(hidden.body).not.toContain('hidden');
    }
    expect(
      (await read('member', '/api/plugins/shared-plugin/bundle.js')).body,
    ).toBe('void "shared";');
    // Literal requests, as the identity inventory's citation scan reads them.
    const app = (await makeStation()).app;
    const asMember = { Authorization: `Bearer ${MEMBER_DEVICE}` };
    const bindings = {
      incoming: { socket: { remoteAddress: '127.0.0.1' } },
    } as TestBindings;
    const hiddenScript = await app.request(
      '/api/plugins/hidden-plugin/bundle.js',
      { headers: asMember },
      bindings,
    );
    expect([hiddenScript.status, await hiddenScript.text()]).toEqual([
      404,
      'Bundle not found',
    ]);
    const hiddenStyle = await app.request(
      '/api/plugins/hidden-plugin/bundle.css',
      { headers: asMember },
      bindings,
    );
    expect([hiddenStyle.status, await hiddenStyle.text()]).toEqual([200, '']);
    // Single-user mode: the operator is served every bundle, as before.
    expect(
      (await read('operator', '/api/plugins/hidden-plugin/bundle.js')).body,
    ).toBe('void "hidden";');
  });
});

describe('every install records who installed it and its scope', () => {
  test('the operator’s install is attributed to the operator for the Station; removal forgets it', async () => {
    const { home, request } = await makeStation();
    const installed = await request(
      'operator',
      'POST',
      '/api/plugins/install',
      {
        source: join(home, '..', 'src-plugin'),
        consent: CONSENT,
      },
    );
    expect(installed.status).toBe(200);
    expect(readPluginInstallAttributions(home)('installed-plugin')).toEqual({
      scope: { kind: 'station', id: 'station' },
      installedBy: LOCAL_OPERATOR_PRINCIPAL_ID,
      installedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });

    const listed = await readJson(
      await request('operator', 'GET', '/api/plugins'),
    );
    const row = listed.plugins.find(
      (plugin: { name: string }) => plugin.name === 'installed-plugin',
    );
    expect(row.installAttribution).toMatchObject({
      scope: { kind: 'station', id: 'station' },
      installedBy: LOCAL_OPERATOR_PRINCIPAL_ID,
    });
    // An installation that predates the record names no installer.
    const legacy = listed.plugins.find(
      (plugin: { name: string }) => plugin.name === 'hidden-plugin',
    );
    expect(legacy.installAttribution).toEqual({
      scope: { kind: 'station', id: 'station' },
      installedBy: null,
      installedAt: null,
    });

    const removed = await request(
      'operator',
      'DELETE',
      '/api/plugins/installed-plugin',
    );
    expect(removed.status).toBe(200);
    expect(
      readPluginInstallAttributions(home)('installed-plugin').installedBy,
    ).toBe(null);
  });
});

describe('"Ask to add": a person asks, and a host folder stays the operator’s', () => {
  test('a member asks with a git URL; a host folder is refused before it is read', async () => {
    const { home, request, proposals } = await makeStation();
    const folder = join(home, '..', 'operator-private-folder');
    const refused = await request('member', 'POST', '/api/plugin-proposals', {
      kind: 'install',
      source: folder,
      rationale: 'I would like this.',
    });
    expect(refused.status).toBe(403);
    expect((await readJson(refused)).code).toBe('plugin-source-host-folder');
    // Missing and present folders answer alike: the host was not looked at.
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'plugin.json'), '{"name":"x","version":"1"}');
    const again = await request('member', 'POST', '/api/plugin-proposals', {
      kind: 'install',
      source: folder,
      rationale: 'I would like this.',
    });
    expect(again.status).toBe(403);
    expect(proposals.listOpen()).toEqual([]);

    const asked = await request('member', 'POST', '/api/plugin-proposals', {
      kind: 'install',
      source: 'https://github.com/example/app.git',
      rationale: 'For our team board.',
    });
    expect(asked.status).toBe(201);
    expect((await readJson(asked)).proposal).toStrictEqual({
      id: expect.any(String),
      status: 'open',
    });
    // The operator sees the request, attributed to the person who asked.
    const [open] = proposals.listOpen();
    expect(open).toMatchObject({
      kind: 'install',
      source: 'https://github.com/example/app.git',
      author: {
        principal: 'person',
        principalId: 'human:device:device-member',
      },
    });
  });

  test('the operator and Station’s own agents may still name a host folder', async () => {
    const { home, request } = await makeStation();
    const folder = join(home, '..', 'agent-built-plugin');
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, 'plugin.json'),
      '{"name":"agent-built-plugin","version":"1.0.0"}',
    );
    for (const caller of ['operator', 'internal'] as const) {
      const response = await request(caller, 'POST', '/api/plugin-proposals', {
        kind: 'install',
        source: folder,
        rationale: 'Built it.',
      });
      expect({ caller, status: response.status }).not.toEqual({
        caller,
        status: 403,
      });
    }
  });
});

/** Every per-plugin read a member could address by name. */
function perPluginReads(name: string) {
  return [
    ['GET', `/api/plugins/${name}/settings`],
    ['GET', `/api/plugins/${name}/changelog`],
    ['GET', `/api/plugins/${name}/providers`],
    ['GET', `/api/plugins/${name}/overrides`],
    ['GET', `/api/plugins/${name}/permissions`],
    ['GET', `/api/plugins/${name}/retained-generations`],
    ['GET', `/api/plugins/${name}/server-route`],
    ['POST', `/api/plugins/${name}/fetch`],
  ] as const;
}

describe('hidden equals absent on every per-plugin read', () => {
  test('a member gets byte-identical answers for a hidden plugin and one nobody installed; the operator reads it', async () => {
    const { request } = await makeStation();
    const answer = async (caller: Caller, name: string) => {
      const parts: string[] = [];
      for (const [method, path] of perPluginReads(name)) {
        const response = await request(
          caller,
          method,
          path,
          method === 'POST' ? { url: 'https://example.test/' } : undefined,
        );
        parts.push(
          `${method} ${path.replace(name, '<name>')} ${response.status} ${(await response.text()).replaceAll(name, '<name>')}`,
        );
      }
      return parts.join('\n');
    };
    for (const caller of ['member', 'plain-member'] as const) {
      const hidden = await answer(caller, 'hidden-plugin');
      expect(hidden).toBe(await answer(caller, 'never-installed'));
      expect(hidden).not.toContain('endpoint');
    }
    // The operator sees it: its settings schema names the secret field.
    const settings = await request(
      'operator',
      'GET',
      '/api/plugins/hidden-plugin/settings',
    );
    expect(settings.status).toBe(200);
    expect(await settings.text()).toContain('endpoint');
    // A plugin shared with the member answers them as before.
    const shared = await request(
      'member',
      'GET',
      '/api/plugins/shared-plugin/permissions',
    );
    expect(shared.status).toBe(200);
    expect((await readJson(shared)).declared).toEqual(['network.fetch']);
  });

  test('literal requests the identity inventory scan reads', async () => {
    const { app } = await makeStation();
    const asMember = { Authorization: `Bearer ${PLAIN_MEMBER_DEVICE}` };
    const bindings = {
      incoming: { socket: { remoteAddress: '127.0.0.1' } },
    } as TestBindings;
    const statuses = [
      await app.request(
        '/api/plugins/hidden-plugin/settings',
        { headers: asMember },
        bindings,
      ),
      await app.request(
        '/api/plugins/hidden-plugin/changelog',
        { headers: asMember },
        bindings,
      ),
      await app.request(
        '/api/plugins/hidden-plugin/providers',
        { headers: asMember },
        bindings,
      ),
      await app.request(
        '/api/plugins/hidden-plugin/overrides',
        { headers: asMember },
        bindings,
      ),
      await app.request(
        '/api/plugins/hidden-plugin/permissions',
        { headers: asMember },
        bindings,
      ),
      await app.request(
        '/api/plugins/hidden-plugin/retained-generations',
        { headers: asMember },
        bindings,
      ),
    ].map((response) => response.status);
    expect(statuses).toEqual([404, 404, 404, 404, 404, 403]);
  });
});

describe('POST /validate reads a host folder only for the operator or command authority', () => {
  async function pluginFolder(home: string) {
    const folder = join(home, '..', 'authored-plugin');
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, 'plugin.json'),
      JSON.stringify({
        name: 'authored-plugin',
        version: '1.0.0',
        workspacePanes: [],
      }),
    );
    return folder;
  }

  test.each([
    'plain-member',
    'internal',
    'operator-as-agent-tool',
    'delegation',
  ] as const)(
    '%s is refused a host folder before it is read',
    async (caller) => {
      const { home, request } = await makeStation();
      const missing = await request(caller, 'POST', '/api/plugins/validate', {
        source: join(home, '..', 'nothing-here'),
      });
      const present = await request(caller, 'POST', '/api/plugins/validate', {
        source: await pluginFolder(home),
      });
      expect(missing.status).toBe(403);
      // Missing and present folders answer alike: the host was not looked at.
      const missingBody = await readJson(missing);
      expect(await readJson(present)).toEqual(missingBody);
      expect([
        'plugin-validate-host-path',
        PLUGIN_PERSON_APPROVAL_REQUIRED,
      ]).toContain(missingBody.code);
    },
  );

  test('anyone may validate uploaded plugin.json text; only the operator is told about installed conflicts', async () => {
    const { request } = await makeStation();
    // `installed-plugin` is hidden from the member: a conflict with it would
    // name it.
    const manifest = JSON.stringify({
      name: 'installed-plugin',
      version: '2.0.0',
    });
    const member = await readJson(
      await request('plain-member', 'POST', '/api/plugins/validate', {
        manifest,
      }),
    );
    expect(member.valid).toBe(true);
    expect(member.diagnostics.map((d: { code: string }) => d.code)).toEqual([
      'folder-not-checked',
      'conflicts-not-checked',
    ]);
    expect(member.conflicts).toEqual([]);
    const operator = await readJson(
      await request('operator', 'POST', '/api/plugins/validate', { manifest }),
    );
    expect(operator.diagnostics.map((d: { code: string }) => d.code)).toEqual([
      'folder-not-checked',
    ]);
  });

  test('single-user mode: the operator and a device holding coding:exec still validate a folder', async () => {
    const { home, request } = await makeStation();
    const source = await pluginFolder(home);
    const operator = await readJson(
      await request('operator', 'POST', '/api/plugins/validate', { source }),
    );
    expect(operator).toMatchObject({
      valid: true,
      plugin: { name: 'authored-plugin' },
    });
    expect(operator.diagnostics).toEqual([]);
    // A device the operator allowed to run commands reads the folder, but is
    // not told about installed plugins it may not see.
    const granted = await readJson(
      await request('member', 'POST', '/api/plugins/validate', { source }),
    );
    expect(granted).toMatchObject({ plugin: { name: 'authored-plugin' } });
    expect(granted.diagnostics.map((d: { code: string }) => d.code)).toEqual([
      'conflicts-not-checked',
    ]);
  });
});

describe('the rest of the plugin surface: operator-only writes, projected Kits', () => {
  const writes = (name: string) =>
    [
      [
        'POST',
        '/api/plugins/host-approvals',
        { pluginName: name, permissions: ['providers.register'] },
      ],
      ['POST', `/api/registry/layouts/${name}/enable`, undefined],
      ['POST', `/api/registry/layouts/${name}/disable`, undefined],
      ['POST', `/api/registry/layouts/${name}/install`, undefined],
      ['POST', `/api/registry/kits/${name}/disable`, undefined],
      ['POST', `/api/registry/kits/${name}/enable`, undefined],
      ['POST', `/api/registry/kits/${name}/actions`, { intent: 'refresh' }],
    ] as const;

  test.each(['member', 'plain-member', 'internal'] as const)(
    '%s is refused every catalog, Kit and trusted-approval write, identically for hidden and absent',
    async (caller) => {
      const { request } = await makeStation();
      // Every path is collected before asserting, so a missing gate on any
      // one of them shows by name in the failure.
      const answer = async (name: string) => {
        const statuses: string[] = [];
        const bodies: string[] = [];
        for (const [method, path, body] of writes(name)) {
          const response = await request(caller, method, path, body);
          statuses.push(`${path.replace(name, '<name>')} ${response.status}`);
          bodies.push((await response.text()).replaceAll(name, '<name>'));
        }
        return { statuses, bodies: bodies.join('\n') };
      };
      const hidden = await answer('hidden-plugin');
      expect(hidden.statuses).toEqual(
        writes('<name>').map(([, path]) => `${path} 403`),
      );
      expect(hidden.bodies).toBe((await answer('never-installed')).bodies);
    },
  );

  test('the operator reaches each of those writes', async () => {
    const { request } = await makeStation();
    for (const [method, path, body] of writes('hidden-plugin')) {
      const response = await request('operator', method, path, body);
      expect({ path, status: response.status }).not.toEqual({
        path,
        status: 403,
      });
    }
  });

  test('a Kit inside a hidden plugin is absent for a member, as an unknown Kit is', async () => {
    const { request } = await makeStation();
    const refs = async (caller: Caller) =>
      (
        await readJson(await request(caller, 'GET', '/api/registry/kits'))
      ).data.map((entry: { contributionRef: string }) => entry.contributionRef);
    expect(await refs('member')).toEqual(['shared-kit', 'loose-kit']);
    expect(await refs('plain-member')).toEqual(['loose-kit']);
    expect(await refs('operator')).toEqual([
      'shared-kit',
      'hidden-kit',
      'loose-kit',
    ]);
    const hidden = await request(
      'member',
      'GET',
      '/api/registry/kits/hidden-kit/layout',
    );
    const unknown = await request(
      'member',
      'GET',
      '/api/registry/kits/no-such-kit/layout',
    );
    expect([hidden.status, await hidden.text()]).toEqual([
      unknown.status,
      await unknown.text(),
    ]);
    expect(
      (await request('operator', 'GET', '/api/registry/kits/hidden-kit/layout'))
        .status,
    ).toBe(200);
  });
});

describe('review follow-ups: the remaining Station-wide plugin writes', () => {
  test('M2: withdrawing the Home role is the operator’s; a member and the internal token are refused', async () => {
    const { request } = await makeStation();
    for (const caller of ['member', 'plain-member', 'internal'] as const) {
      const response = await request(
        caller,
        'DELETE',
        '/api/plugins/home-role',
      );
      expect({ caller, status: response.status }).toEqual({
        caller,
        status: 403,
      });
    }
    const operator = await request(
      'operator',
      'DELETE',
      '/api/plugins/home-role',
    );
    expect(operator.status).not.toBe(403);
  });

  test('L1: removing by agent id refuses a non-operator before anything is looked up', async () => {
    const { request } = await makeStation();
    for (const caller of ['member', 'internal'] as const) {
      const installed = await request(
        caller,
        'DELETE',
        '/api/registry/agents/installed-plugin',
      );
      const absent = await request(
        caller,
        'DELETE',
        '/api/registry/agents/never-installed',
      );
      expect(installed.status).toBe(403);
      expect((await installed.text()).replace('installed-plugin', '<id>')).toBe(
        (await absent.text()).replace('never-installed', '<id>'),
      );
    }
    expect(
      (
        await request(
          'operator',
          'DELETE',
          '/api/registry/agents/never-installed',
        )
      ).status,
    ).not.toBe(403);
  });

  test('L2 (RD-10): the internal token is never the operator for sight grants, marketplaces or reload', async () => {
    const { request } = await makeStation();
    const writes = [
      [
        'POST',
        '/api/plugins/visibility/grants',
        { principalId: 'human:device:device-plain', plugin: 'hidden-plugin' },
      ],
      [
        'DELETE',
        '/api/plugins/visibility/grants',
        { principalId: 'human:device:device-member', plugin: 'shared-plugin' },
      ],
      ['POST', '/api/registry/sources', { url: 'https://example.test/r.json' }],
      ['PATCH', '/api/registry/sources/some-source', { enabled: false }],
      ['POST', '/api/registry/sources/some-source/refresh', undefined],
      ['DELETE', '/api/registry/sources/some-source', undefined],
      ['POST', '/api/plugins/reload', undefined],
    ] as const;
    for (const caller of ['internal', 'operator-as-agent-tool'] as const) {
      const statuses: string[] = [];
      for (const [method, path, body] of writes) {
        const response = await request(caller, method, path, body);
        statuses.push(
          `${method} ${path} ${response.status} ${(await readJson(response)).code}`,
        );
      }
      expect(statuses).toEqual(
        writes.map(
          ([method, path]) =>
            `${method} ${path} 403 ${PLUGIN_PERSON_APPROVAL_REQUIRED}`,
        ),
      );
    }
    // The operator still reaches each of them.
    for (const [method, path, body] of writes) {
      const response = await request('operator', method, path, body);
      expect({ path, status: response.status }).not.toEqual({
        path,
        status: 403,
      });
    }
  });

  test('rollout updates refuse a member and the internal token directly', async () => {
    const { request } = await makeStation();
    const routes = [
      ['POST', '/api/plugins/installed-plugin/releases', { action: 'read' }],
      ['POST', '/api/plugins/installed-plugin/update', undefined],
    ] as const;
    for (const [method, path, body] of routes) {
      const member = await request('member', method, path, body);
      expect({
        path,
        status: member.status,
        code: (await readJson(member)).code,
      }).toEqual({
        path,
        status: 403,
        code: PLUGIN_OPERATOR_REQUIRED,
      });
      const internal = await request('internal', method, path, body);
      expect({
        path,
        status: internal.status,
        code: (await readJson(internal)).code,
      }).toEqual({ path, status: 403, code: PLUGIN_PERSON_APPROVAL_REQUIRED });
      const operator = await request('operator', method, path, body);
      expect({ path, status: operator.status }).not.toEqual({
        path,
        status: 403,
      });
    }
  });
});
