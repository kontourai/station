/**
 * Who reaches the routes that install programs on the Station's computer,
 * fetch GitHub's tool, sign it in to GitHub or out, and keep a folder's changes
 * with Git: real credentials, made by real pairing, through the real auth
 * boundary, its table of scopes and the gate for agents' tools. What the routes
 * would start and the account session are stood in for. Nothing is installed.
 */
import { realpathSync } from 'node:fs';
import type { HttpBindings } from '@hono/node-server';
import { pairingScopePresetString } from '@kontourai/station-contracts';
import { ACCOUNT_AUTHENTICATION_FAILURE_HEADER } from '@kontourai/station-contracts/application-session';
import { Hono } from 'hono';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { installationsFixture } from '../../../__test-utils__/installations-fixture.js';
import { DEVICE_WITHOUT_HOST_SHELL } from '../../../__test-utils__/owner-standing.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { registerACPConnectionRegistryProvider } from '../../../providers/registries/registry.js';
import { installAccountBoundDeviceGate } from '../../../runtime/bootstrap/account-bound-device-gate.js';
import { createOrchestrationRequestPrincipalResolver } from '../../../runtime/bootstrap/orchestration-request-principal.js';
import { configureRuntimeHttp } from '../../../runtime/bootstrap/runtime-http.js';
import { resolveStationControlCallerForRequest } from '../../../runtime/mcp/station-control-caller.js';
import { isOperatorInPersonNotAgent } from '../../../security/coding-authority.js';
import { isRuntimeRequestPrincipalCurrent } from '../../../security/runtime-request-security.js';
import { createStationControlAuthorityGuard } from '../../../security/station-control-authority-guard.js';
import { EngineSignInService } from '../../../services/acp/engine-sign-in.js';
import type { Installations } from '../../../services/engines/installations.js';
import { deploymentAccountPrincipal } from '../../../services/identity/deployment-authentication-service.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import type { EventBus } from '../../../services/orchestration/event-bus.js';
import type { FileTreeService } from '../../../services/projects/file-tree-service.js';
import type { GitHubSignInManager } from '../../../services/projects/github-sign-in.js';
import { RepositoryAcquisitionService } from '../../../services/projects/repository-acquisition-service.js';
import type { RepositoryProviderCatalog } from '../../../services/projects/repository-provider-catalog.js';
import type { TrackChanges } from '../../../services/projects/track-changes/track-changes.js';
import type { GitHubTool } from '../../../services/setup/github-tool.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../../tools/station-control-shared.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../../utils/internal-api-token.js';
import { createLogger } from '../../../utils/logger.js';
import { createCodingRoutes } from '../../projects/coding.js';
import { createRepositoryAcquisitionRoutes } from '../../projects/repository-acquisition-routes.js';
import { createACPSignInRoutes } from '../acp-sign-in.js';
import {
  createEngineSetupActionsRoutes,
  createInstalling,
} from '../engine-setup-actions.js';
import { createGitHubToolRoutes } from '../github-tool.js';

vi.mock('../../../services/setup/git-install.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  gitIsReady: async () => true,
}));

const temp = trackTempDirs({ lifetime: 'file' });
const COMMAND = 'echo install fixture-engine';
const GITHUB = '/api/projects/repository-providers/github';
type Route = readonly [method: string, path: string, body?: object];
/** Every route that installs or signs in, with what a page would send. */
const INSTALLING: readonly Route[] = [
  ['GET', '/acp/installation'],
  [
    'POST',
    '/acp/installation',
    { id: 'fixture-engine', command: COMMAND, number: 'fixture.1' },
  ],
  ['DELETE', '/acp/installation', { number: 'fixture.1' }],
  ['POST', '/acp/installation/check', { number: 'fixture.1' }],
  ['POST', '/acp/installation/clear', { number: 'fixture.1' }],
  ['GET', '/api/github-tool'],
  ['POST', '/api/github-tool', { number: 'fixture.1' }],
  ['DELETE', '/api/github-tool', { number: 'fixture.1' }],
  ['GET', `${GITHUB}/sign-in`],
  ['POST', `${GITHUB}/sign-in`],
  ['DELETE', `${GITHUB}/sign-in`],
  ['GET', `${GITHUB}/account`],
  ['POST', `${GITHUB}/sign-out`, { account: 'maya' }],
];
/** Every route of Changes that asks for Git or keeps changes with it. */
const tracking = (): readonly Route[] => {
  const body = { projectSlug: 'acme', path: folder };
  const at = '/api/coding/git/track-changes';
  return [
    ['GET', '/api/coding/git/ready'],
    ['GET', `${at}?${new URLSearchParams(body)}`],
    ['POST', at, body],
    ['DELETE', at, body],
  ];
};
const everything = () => [...INSTALLING, ...tracking()];

type Caller = { headers: Record<string, string>; from?: string };
type Who =
  | 'owner'
  | 'phone of the owner'
  | 'limited phone'
  | 'phone that only reads'
  | 'device of another person'
  | 'same device without an account session'
  | 'connected Station'
  | 'agent with the credential of the owner'
  | 'agent with the internal key'
  | 'somebody without a credential';

let app: Hono;
let callers: Record<Who, Caller>;
let installations: Installations;
let folder: string;
const fetchTool = vi.fn(async () => ({ exitCode: 0 }));
const gitHub = {
  start: vi.fn(),
  cancel: vi.fn(),
  view: vi.fn(async () => ({ signIn: null, gitKeepsOwnSignIn: false })),
  signOut: vi.fn(async () => 'signed-out'),
};
const account = vi.fn(async () => 'maya');
const changes = {
  offer: vi.fn(async () => ({ state: 'none' })),
  start: vi.fn(async () => ({ state: 'none' })),
  undo: vi.fn(async () => ({ state: 'none' })),
};

beforeAll(async () => {
  const home = temp('installation-callers-');
  folder = realpathSync(temp('installation-callers-project-'));
  const security = new EnvironmentSecurityService({
    homeDir: home,
    environment: {},
  });
  const operator = await security.initialize();
  const pairing = security.devicePairing;
  const pair = (
    scope: string,
    {
      kind,
      person,
    }: { kind?: 'delegation'; person?: { subject: string; name: string } } = {},
  ): Caller => {
    const offer = pairing.createOffer({
      endpoint: 'https://station.example.test',
      scope,
      ...(kind ? { kind } : {}),
    });
    const request = pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Fixture',
      ...(person
        ? {
            accountCandidate: {
              issuer: 'https://accounts.example.test',
              subject: person.subject,
              displayName: person.name,
            },
            accountCandidateSessionId: 'provider-session',
            requireAccountBinding: true,
          }
        : {}),
    });
    pairing.confirmRequest(
      request.requestId,
      { kind: 'presented-credential' },
      person
        ? { principalId: 'human:deployment:operator', kind: 'account' }
        : undefined,
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    const { credential } = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
    });
    return { headers: { Authorization: `Bearer ${credential}` } };
  };
  const person = { subject: 'someone-else', name: 'Someone Else' };
  const paired = pair(pairingScopePresetString('standard'), { person });
  const owner = { Authorization: `Bearer ${operator.credential}` };
  callers = {
    owner: { headers: owner },
    'phone of the owner': pair(pairingScopePresetString('standard')),
    'limited phone': pair(DEVICE_WITHOUT_HOST_SHELL),
    'phone that only reads': pair(pairingScopePresetString('read-only')),
    'device of another person': {
      headers: { ...paired.headers, Cookie: 'session=current' },
    },
    'same device without an account session': paired,
    'connected Station': pair(DEVICE_WITHOUT_HOST_SHELL, {
      kind: 'delegation',
    }),
    'agent with the credential of the owner': {
      headers: {
        ...owner,
        [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL,
      },
    },
    'agent with the internal key': {
      headers: {
        [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        [INTERNAL_PROXY_CALLER_HEADER]: 'local',
      },
      from: '127.0.0.1',
    },
    'somebody without a credential': { headers: {} },
  };

  registerACPConnectionRegistryProvider(
    {
      listAvailable: () => [
        {
          id: 'fixture-engine',
          name: 'Fixture engine',
          command: 'fixture-engine',
          install: { [process.platform]: { command: COMMAND } },
        },
      ],
    },
    'fixture-builtin',
    true,
  );
  app = new Hono();
  configureRuntimeHttp({
    app: app as never,
    logger: createLogger({ name: 'installation-callers', level: 'error' }),
    eventBus: { emit() {} } as unknown as EventBus,
    security: {
      allowedOrigins: [],
      verifyCredential: (credential, request) =>
        request
          ? security.authorizeCredential(credential, request)
          : security.verifyCredential(credential),
      recognizeCredential: (credential) =>
        security.verifyCredential(credential),
      resolveGrantedScope: (credential) =>
        security.resolveGrantedScope(credential),
      resolveCredentialAuthority: (credential) =>
        security.verifyOperatorCredential(credential)
          ? 'operator-credential'
          : security.identifyDevice(credential)
            ? 'device-credential'
            : undefined,
      resolveCredentialDeviceId: (credential) =>
        security.identifyDevice(credential)?.id,
      resolveCredentialDeviceKind: (credential) =>
        security.identifyDevice(credential)?.kind,
      resolveCredentialLocality: (credential) =>
        security.credentialLocality(credential),
      resolveCredentialMintKind: (credential) =>
        security.credentialMintKind(credential),
      resolveCredentialOwnerStanding: (credential) =>
        security.credentialHasOwnerStanding(credential),
    },
  } as Parameters<typeof configureRuntimeHttp>[0]);
  // As in runtime-routes, check the account session before the handler
  // resolves the caller. Both cases use the very same paired device.
  const principal = deploymentAccountPrincipal(
    'https://accounts.example.test',
    person.subject,
    person.name,
  );
  const hasCredential = (request: Request) =>
    request.headers.get('cookie') === 'session=current';
  const service = {
    hasCredential,
    current: (request: Request) =>
      hasCredential(request)
        ? { kind: 'authenticated' as const, principal }
        : { kind: 'absent' as const },
    resolvePrincipal: (request: Request) =>
      hasCredential(request) ? principal : undefined,
  };
  installAccountBoundDeviceGate(app, {
    identifyDevice: (credential) => security.identifyDevice(credential),
    identifyIngress: () => null,
    deploymentAuthentication: { service },
  });
  app.use(
    '*',
    createStationControlAuthorityGuard({
      resolveCaller: (request) =>
        resolveStationControlCallerForRequest(request),
      isOperatorPrincipal: (id) => id === LOCAL_OPERATOR_PRINCIPAL_ID,
    }),
  );
  const current = (request: Request) =>
    isRuntimeRequestPrincipalCurrent(request, security);
  installations = installationsFixture(home);
  const configLoader = new ConfigLoader({ projectHomeDir: home });
  app.route(
    '/acp',
    createEngineSetupActionsRoutes({
      installing: {
        ...createInstalling({ home, terminals: () => undefined }),
        installations,
      },
      configLoader,
      personalHost: true,
      terminals: () => undefined,
      // Neither is what refuses anybody here.
      terminalAllows: () => true,
      operateAllows: () => true,
      installerConfigDirectory: home,
      current,
      changed: () => {},
      advertisedHttp: () => true,
      reconnect: async () => true,
    }),
  );
  app.route(
    '/acp',
    createACPSignInRoutes({
      ctx: { configLoader } as never,
      service: new EngineSignInService({ terminal: null }),
      installations,
    }),
  );
  app.route(
    '/api/github-tool',
    createGitHubToolRoutes({
      tool: {
        version: '2.0.0',
        build: { file: 'gh', bytes: 14_000_000, sha256: '' },
        fetch: fetchTool,
      } as unknown as GitHubTool,
      installations,
      current,
      find: async () => null,
    }),
  );
  app.route(
    '/api/projects',
    createRepositoryAcquisitionRoutes(
      new RepositoryAcquisitionService(home),
      // As the running Station puts it together.
      (request) => isOperatorInPersonNotAgent(request) && current(request),
      { gitHubAccount: account } as unknown as RepositoryProviderCatalog,
      () => gitHub as unknown as GitHubSignInManager,
    ),
  );
  const resolvePrincipal = createOrchestrationRequestPrincipalResolver({
    environmentSecurityService: security,
    deploymentAuthentication: service,
  });
  app.route(
    '/api/coding',
    createCodingRoutes({} as unknown as FileTreeService, {
      memberCaller: async () => undefined,
      resolveProjectFolder: (slug) => (slug === 'acme' ? folder : undefined),
      visibility: { resolvePrincipal: (c) => resolvePrincipal(c as never) },
      trackChanges: changes as unknown as TrackChanges,
    }),
  );
}, 180_000);
beforeEach(() => {
  vi.clearAllMocks();
});

/** Each from an address of its own: many refusals from one are held back. */
let asked = 0;
const call = (who: Who, method: string, path: string, body?: object) =>
  app.request(
    path,
    {
      method,
      headers: {
        ...callers[who].headers,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
    {
      incoming: {
        socket: {
          remoteAddress: callers[who].from ?? `100.96.12.${++asked % 250}`,
        },
      },
    } as unknown as HttpBindings,
  );

test.each([
  ['limited phone', 403, everything],
  ['phone that only reads', 403, everything],
  ['device of another person', 403, everything],
  ['same device without an account session', 401, everything],
  ['connected Station', 403, everything],
  ['agent with the internal key', 403, everything],
  ['agent with the credential of the owner', 403, () => INSTALLING],
  ['somebody without a credential', 401, everything],
] as const)(
  '%s is refused, learns nothing and starts nothing',
  async (who, status, routes) => {
    const before = await installations.read();
    const answers = [];
    for (const [method, path, body] of routes()) {
      const response = await call(who, method, path, body);
      const text = await response.text();
      answers.push(`${method} ${path} ${response.status}`);
      expect(text).not.toContain('maya');
      expect(text).not.toContain('fixture');
      expect(text).not.toContain('"success":true');
      if (who === 'same device without an account session') {
        expect(
          response.headers.get(ACCOUNT_AUTHENTICATION_FAILURE_HEADER),
        ).toBe('account');
        expect(JSON.parse(text)).toEqual({
          error: { code: 'account_authentication_required' },
        });
      }
    }
    expect(await installations.read()).toEqual(before);
    for (const started of [
      fetchTool,
      account,
      ...Object.values(gitHub),
      ...Object.values(changes),
    ])
      expect(started).not.toHaveBeenCalled();
    expect(answers).toEqual(
      routes().map(([method, path]) => `${method} ${path} ${status}`),
    );
  },
);

test.each(['owner', 'phone of the owner'] as const)(
  '%s reads every one of them',
  async (who) => {
    for (const [method, path] of everything()) {
      if (method !== 'GET') continue;
      const response = await call(who, method, path);
      expect(`${path} ${response.status}`).toBe(`${path} 200`);
    }
    expect(account).toHaveBeenCalledOnce();
    expect(changes.offer).toHaveBeenCalledOnce();
  },
);

test('the phone of the owner starts a GitHub sign-in, ends it and signs out', async () => {
  const phone = 'phone of the owner';
  for (const [method, path, body] of INSTALLING.filter(
    ([method, path]) => path.startsWith(GITHUB) && method !== 'GET',
  ))
    expect((await call(phone, method, path, body)).status).toBe(200);
  expect(gitHub.start).toHaveBeenCalledOnce();
  expect(gitHub.cancel).toHaveBeenCalledOnce();
  expect(gitHub.signOut).toHaveBeenCalledOnce();
});

test('while an engine is installed, only who may sign in hears of it', async () => {
  const { number } = await installations.read();
  await installations.download(number, {
    tool: { id: 'fixture-engine', name: 'Fixture engine' },
    allowed: () => true,
    run: () => new Promise(() => {}),
  });
  const start = async (who: Who) => {
    const response = await call(
      who,
      'POST',
      '/acp/connections/fixture-engine/sign-in/start',
      { methodId: 'any' },
    );
    return `${response.status} ${await response.text()}`;
  };
  expect(await start('owner')).toMatch(/^409 .*Fixture engine is being/);
  for (const who of [
    'limited phone',
    'phone that only reads',
    'device of another person',
    'connected Station',
    'agent with the credential of the owner',
    'agent with the internal key',
  ] as const) {
    const answer = await start(who);
    expect(answer).toMatch(/^403 /);
    expect(answer).not.toContain('Fixture engine');
  }
});
