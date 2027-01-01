import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REQUIRED_SLOT_DEFAULTS } from '@kontourai/station-contracts/required-slots';
import {
  createWorkspaceHomeRoleGrant,
  WORKSPACE_HOME_PROJECTION_FIELDS,
} from '@kontourai/station-contracts/workspace-home-role';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { ensureStationHomeSchema } from '../../domain/home-schema-gate.js';
import { clearAll } from '../../providers/registries/registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import { DistributionProfileService } from '../../services/plugins/distribution-profile-service.js';
import {
  computeWorkspaceHomeRoleInstallDigest,
  workspaceHomeRolePath,
  writeWorkspaceHomeRoleGrant,
} from '../../services/plugins/workspace-home-role-service.js';
import { StationRuntime } from '../bootstrap/station-runtime.js';
import {
  DIRECT_LISTENER_LINK,
  installListenerLink,
  listenDirect,
} from '../bootstrap/supervisor-link.js';

// Neither home should adopt a developer's engine or probe their accounts.
vi.mock('../bootstrap/engine-prerequisite-priming.js', () => ({
  primeEnginePrerequisites: async () => {},
}));
vi.mock('../bootstrap/native-engine-adoption.js', async (original) => ({
  ...(await original<
    typeof import('../bootstrap/native-engine-adoption.js')
  >()),
  adoptDetectedNativeEngines: async () => ({ outcomes: {} }),
}));
vi.mock('../bootstrap/runtime-startup.js', async (original) => ({
  ...(await original<typeof import('../bootstrap/runtime-startup.js')>()),
  checkOllamaAvailability: async () => false,
}));
vi.mock('../../providers/llm/bedrock.js', async (original) => ({
  ...(await original<typeof import('../../providers/llm/bedrock.js')>()),
  checkBedrockCredentials: async () => false,
}));

const temp = trackTempDirs();
const origin = 'https://station.minimal.test';
const defaults = {
  home: { source: 'default', filler: { id: REQUIRED_SLOT_DEFAULTS.home } },
  chat: { source: 'default', filler: { id: REQUIRED_SLOT_DEFAULTS.chat } },
};

afterEach(() => {
  installListenerLink(null);
  vi.unstubAllEnvs();
});

async function newHome(profile: 'standard' | 'minimal') {
  const home = temp('station-minimal-');
  await ensureStationHomeSchema(home);
  mkdirSync(join(home, 'config'), { recursive: true });
  writeFileSync(
    join(home, 'config', 'app.json'),
    JSON.stringify({
      distributionProfile: profile,
      builtinAgentEngineConnectionId: null,
      stationName: 'plain-station',
    }),
  );
  return home;
}

async function boot<T>(
  home: string,
  use: (api: Api, runtime: StationRuntime, base: string) => Promise<T>,
) {
  vi.stubEnv('STATION_HOME', home);
  vi.stubEnv('STATION_INSTANCE_ID', 'minimal-host-test');
  vi.stubEnv('ALLOWED_ORIGINS', origin);
  vi.stubEnv('STATION_TELEMETRY_TIER', 'off');
  vi.stubEnv('STATION_MCP_SUBREGISTRY_URL', undefined);
  vi.stubEnv('CODEX_HOME', join(home, 'no-codex'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, 'no-claude'));
  let base = '';
  installListenerLink({
    ...DIRECT_LISTENER_LINK,
    listen: async (name, server) => {
      const bound = await listenDirect(server, { host: '127.0.0.1', port: 0 });
      if (name === 'api') base = `http://127.0.0.1:${bound.port}`;
      return bound;
    },
  });
  const runtime = new StationRuntime({
    projectHomeDir: home,
    localAccounts: { publicOrigin: origin },
    projectSharing: true,
    port: 0,
    host: '127.0.0.1',
    logLevel: 'error',
  });
  try {
    await runtime.initialize();
    const { credential } =
      await runtime['environmentSecurityService'].initialize();
    vi.stubEnv('STATION_API_BASE', base);
    vi.stubEnv('STATION_INTERNAL_API_TOKEN', credential);
    return await use(client(base, credential), runtime, base);
  } finally {
    await runtime.shutdown();
    // Each production restart gets a fresh process-wide provider registry.
    clearAll();
  }
}

type Api = ReturnType<typeof client>;
function client(base: string, credential: string, cookie?: string) {
  return async (
    path: string,
    method = 'GET',
    body?: object,
    expected = 200,
  ) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        authorization: `Bearer ${credential}`,
        ...(cookie && { cookie, origin }),
        ...(body && { 'content-type': 'application/json' }),
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    expect(response.status, `${method} ${path}: ${text.slice(0, 500)}`).toBe(
      expected,
    );
    return JSON.parse(text);
  };
}

function artifact(name: string) {
  const source = join(temp('station-home-plugin-'), name);
  mkdirSync(join(source, 'dist'), { recursive: true });
  writeFileSync(
    join(source, 'plugin.json'),
    JSON.stringify({
      name,
      version: '1.0.0',
      workspacePanes: [
        {
          version: '1.0',
          id: `${name}-home`,
          name: 'Library',
          rendererId: `renderer:plugin:${name}:home`,
          renderer: { kind: 'plugin-component', name: 'library' },
          requiredRendererCapabilities: ['trusted-plugin-react'],
          placement: { supportedRegions: ['standalone'] },
          modes: [{ id: 'default' }],
          provenance: { origin: 'plugin', pluginId: name },
          lifecycle: { stage: 'stable' },
        },
      ],
    }),
  );
  writeFileSync(join(source, 'dist', 'bundle.js'), `// ${name}`);
  return source;
}

async function install(api: Api, source: string) {
  const preview = await api('/api/plugins/preview', 'POST', { source });
  expect(preview).toMatchObject({
    valid: true,
    contentDigest: expect.any(String),
    permissions: { required: [] },
  });
  const { contentDigest, grantRevision, registryTrustRevision } = preview;
  const result = await api('/api/plugins/install', 'POST', {
    source,
    consent: {
      permissions: [],
      dependencies: [],
      contentDigest,
      grantRevision,
      registryTrustRevision,
    },
  });
  expect(result).toMatchObject({
    success: true,
    permissions: { autoGranted: [], consentGranted: [], pendingConsent: [] },
  });
}

// Earlier Home consent is the only seeded grant. All installation, removal and
// reads go through the running Station's authenticated routes.
async function earlierConsent(home: string, name: string) {
  const entry = new DistributionProfileService(home)
    .listPluginWorkspacePaneContributions()
    .find((item) => item.pluginName === name);
  if (!entry) throw new Error('Missing installed Home pane');
  const grant = createWorkspaceHomeRoleGrant({
    descriptor: entry.descriptor,
    contribution: entry.contribution,
    grantedAt: new Date().toISOString(),
    projectionFields: WORKSPACE_HOME_PROJECTION_FIELDS,
  });
  const digest = computeWorkspaceHomeRoleInstallDigest(
    join(home, 'plugins'),
    name,
  );
  if (!grant || !digest) throw new Error('Home pane is ineligible');
  await writeWorkspaceHomeRoleGrant(home, grant, digest);
}

const role = '/api/plugins/home-role';
const layouts = '/api/registry/layouts';
const task = {
  projectId: 'library',
  title: 'Compare sources',
  description: 'Keep the original citations.',
};

const note = 'The archive closes on Friday.';

async function createWork(api: Api) {
  await api('/api/projects', 'POST', { slug: 'library', name: 'Library' }, 201);
  const { data } = await api('/api/tasks', 'POST', task, 201);
  expect(data.id).toEqual(expect.any(String));
  const path = `/api/tasks/${data.id}`;
  expect((await api(`${path}/room`)).data.kind).toBe('opened');
  const posted = await api(`${path}/room/messages`, 'POST', {
    proposalId: crypto.randomUUID(),
    text: note,
    occurredAt: new Date().toISOString(),
    expectedTaskCreatedAt: data.createdAt,
  });
  expect(posted.data.kind).toBe('committed');
  return path;
}

async function readWork(api: Api, path: string) {
  expect((await api(path)).data).toMatchObject(task);
  expect((await api(`${path}/room/history`)).data.records).toMatchObject([
    { body: { kind: 'human-message', text: note } },
  ]);
}

async function inventory(api: Api) {
  const result: Record<string, string[]> = {};
  for (const path of [
    '/api/skills',
    '/api/agents',
    '/api/templates?type=agent',
    '/api/registry/plugins',
    '/api/registry/integrations',
    layouts,
  ]) {
    const { success, data, partial } = await api(path);
    expect(success, path).toBe(true);
    expect(partial, path).not.toBe(true);
    expect(Array.isArray(data), path).toBe(true);
    result[path] = data.map(
      (row: {
        catalog?: { itemId: string };
        id?: string;
        slug?: string;
        name?: string;
      }) => {
        const name = row.catalog?.itemId ?? row.slug ?? row.id ?? row.name;
        if (!name) throw new Error(`Unnamed contribution from ${path}`);
        return name;
      },
    );
  }
  expect(result['/api/agents']).toContain('station');
  expect((await api('/api/plugins')).plugins).toEqual([]);
  expect(result['/api/registry/integrations']).toContain('station-control');
  return result;
}

// A second signed-in person with their own device, invited to a different
// Project. A second operator token would still be the same person.
async function otherReader(api: Api, runtime: StationRuntime, base: string) {
  const members = runtime['projectMembership']?.service;
  const accounts = runtime['localAccounts']?.service;
  if (!members || !accounts) throw new Error('Local accounts unavailable');
  const team = await api(
    '/api/projects',
    'POST',
    { slug: 'team', name: 'Team' },
    201,
  );
  const owner = {
    current: async () => ({
      principal: {
        id: LOCAL_OPERATOR_PRINCIPAL_ID,
        kind: 'human' as const,
        display: 'Owner',
      },
      verifiedEmails: [],
    }),
    operator: async () => {},
  };
  const { scope } = await members.enable('team', team.data.id, owner);
  const { token } = await members.invite(
    scope,
    {
      email: null,
      role: 'admin',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    },
    owner,
  );
  const body = JSON.stringify({
    username: 'casey',
    password: 'casey password 12345',
  });
  const headers = { origin, 'content-type': 'application/json' };
  const signup = await fetch(`${base}/api/account-auth/sign-up/username`, {
    method: 'POST',
    headers: { ...headers, 'x-station-invitation': token },
    body,
  });
  expect(signup.status).toBe(200);
  const pairing = runtime['environmentSecurityService'].devicePairing;
  const { credential } = pairing.mintDeviceSession({
    endpoint: base,
    deviceName: 'Laptop',
    locality: 'home-possession',
    mintKind: 'ui-bootstrap',
  });
  const signed = await fetch(`${base}/api/account-auth/sign-in/username`, {
    method: 'POST',
    headers: { ...headers, authorization: `Bearer ${credential}` },
    body,
  });
  expect(signed.status).toBe(200);
  const cookie = signed.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
  const account = await accounts.authenticate(
    new Request(origin, { headers: { cookie } }),
  );
  if (account.kind !== 'authenticated') throw new Error(account.kind);
  const offer = pairing.createOffer({
    endpoint: origin,
    scope: 'orchestration:read',
  });
  const request = pairing.requestPairing({
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: 'Casey',
    requesterPosition: 'off-box',
    source: 'same-origin',
    requireAccountBinding: true,
    accountCandidate: {
      issuer: accounts.describe().issuer,
      subject: account.session.subject,
      displayName: account.session.displayName,
    },
    accountCandidateSessionId: account.session.sessionId,
  });
  pairing.confirmRequest(
    request.requestId,
    { kind: 'presented-credential' },
    { principalId: account.principal.id, kind: 'account' },
    { matchNumber: request.matchNumber, mayDeny: true },
  );
  const device = pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: request.requestId,
  });
  return async (address: string, path: string) => {
    const guest = client(address, device.credential, cookie);
    expect((await guest('/api/account-auth/session')).data.principal.id).toBe(
      account.principal.id,
    );
    expect(account.principal.id).not.toBe(LOCAL_OPERATOR_PRINCIPAL_ID);
    expect(
      await guest('/api/projects/library', 'GET', undefined, 404),
    ).toMatchObject({ error: 'Project not found' });
    expect(await guest(path, 'GET', undefined, 403)).toMatchObject({
      error: { code: 'account_bound_device_route_forbidden' },
    });
  };
}

test('a fresh minimal Station keeps work accessible after a refused start and a stale layout request', async ({
  annotate,
}) => {
  const home = await newHome('minimal');
  await boot(home, async (api) => {
    expect(await api(role)).toMatchObject({
      status: { state: 'none' },
      slots: defaults,
    });
    expect(await api(layouts)).toMatchObject({ success: true, data: [] });
    await annotate(`Minimal ${JSON.stringify(await inventory(api))}`);
    const path = await createWork(api);
    expect(
      await api(
        '/api/projects/library/layouts/apply',
        'POST',
        { layoutId: 'builtin:coding' },
        400,
      ),
    ).toMatchObject({
      persisted: false,
      error: 'Layout is not a known installed contribution',
    });
    expect(
      await api(
        '/api/orchestration/chat',
        'POST',
        {
          message: 'Read the citations.',
          clientTurnId: 'offline-1',
          target: {
            environment: { kind: 'current' },
            agent: 'station',
            workspace: { kind: 'project', projectSlug: 'library' },
          },
        },
        400,
      ),
    ).toMatchObject({
      error: 'No enabled LLM provider connection is configured.',
    });
    await readWork(api, path);
  });
}, 90000);

test('a used home keeps notes, access and consent through withdrawal, replacement and removal', async ({
  annotate,
}) => {
  const home = await newHome('standard');
  const name = 'alex-library';
  const replacement = 'sam-library';
  const alternate = artifact(replacement);
  const registryUrl = join(alternate, '..', 'catalog.json');
  writeFileSync(
    registryUrl,
    JSON.stringify({
      version: 1,
      plugins: [
        {
          id: replacement,
          displayName: 'Library by Sam',
          description: 'A local replacement pane.',
          version: '1.0.0',
          source: './sam-library',
        },
      ],
    }),
  );
  const source = artifact(name);
  const { path, denied } = await boot(home, async (api, runtime, base) => {
    const { data } = await api(`${layouts}/installed`);
    expect(data.map((row: { id: string }) => row.id).sort()).toEqual([
      'builtin:coding',
      'builtin:session-board',
      'builtin:tasks',
    ]);
    await annotate(`Standard ${JSON.stringify(await inventory(api))}`);
    const path = await createWork(api);
    const denied = await otherReader(api, runtime, base);
    await denied(base, path);
    await install(api, source);
    await earlierConsent(home, name);
    expect(await api(role)).toMatchObject({
      status: { state: 'granted' },
      slots: { home: { source: 'override' } },
    });
    await api('/config/app', 'PUT', {
      distributionProfile: 'minimal',
      registryUrl,
    });
    return { path, denied };
  });
  vi.stubEnv('STATION_MCP_CURATED_REGISTRY', 'off');
  vi.stubEnv('FLOW_AGENTS_SKILLS_ROOT', join(home, 'missing-skills'));
  async function withdrawn(api: Api) {
    const items = await inventory(api);
    expect(items['/api/registry/plugins']).toEqual([replacement]);
    expect(items['/api/skills']).toEqual([]);
    expect(items[layouts]).toEqual([]);
    await annotate(`Withdrawn ${JSON.stringify(items)}`);
  }
  const grant = readFileSync(workspaceHomeRolePath(home));
  await boot(home, async (api, _runtime, base) => {
    expect((await api('/config/app')).data).toMatchObject({
      distributionProfile: 'minimal',
      stationName: 'plain-station',
    });
    expect(await api(layouts)).toMatchObject({ success: true, data: [] });
    await readWork(api, path);
    await denied(base, path);
    expect(await api(role)).toMatchObject({
      status: { state: 'lapsed', reason: 'pane-disabled' },
      slots: defaults,
    });
    expect(await api(`${role}/candidates`)).toMatchObject({
      success: true,
      candidates: [],
    });
    expect(
      await api(
        `${role}/requests`,
        'POST',
        { pluginName: name, paneId: `${name}-home` },
        400,
      ),
    ).toMatchObject({ error: expect.stringContaining('not eligible') });
    expect(readFileSync(workspaceHomeRolePath(home))).toEqual(grant);
    await api(`/api/plugins/${name}`, 'DELETE');
    expect((await api(role)).status.reason).toBe('plugin-missing');
    await api(role, 'DELETE');
    await withdrawn(api);
    await api('/config/app', 'PUT', {
      distributionProfile: {
        id: 'local-only',
        registrySources: [{ id: 'authors', kind: 'local', source: 'plugins' }],
      },
    });
  });
  await boot(home, async (api) => {
    for (const [author, artifactPath] of [
      [name, source],
      [replacement, alternate],
    ] as const) {
      await install(api, artifactPath);
      expect((await api(`${role}/candidates`)).candidates).toMatchObject([
        { pluginName: author, paneId: `${author}-home` },
      ]);
      expect(await api(role)).toMatchObject({
        status: { state: 'none' },
        slots: defaults,
      });
      await readWork(api, path);
      await api(`/api/plugins/${author}`, 'DELETE');
      expect((await api(`${role}/candidates`)).candidates).toEqual([]);
    }
  });
  await boot(home, async (api, _runtime, base) => {
    await withdrawn(api);
    expect(await api(role)).toMatchObject({
      status: { state: 'none' },
      slots: defaults,
    });
    await readWork(api, path);
    await denied(base, path);
  });
}, 180000);
