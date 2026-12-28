/**
 * Authority model v2 (RD-1, RD-2, RD-7, RD-10; E-16, E-19, E-20, E-29): a
 * request's authority comes from its principal, never from how it connected.
 *
 * Every request here goes through the production composition
 * (`configureRuntimeRoutes`, its real auth boundary and principal resolver)
 * with credentials minted by the real `DevicePairingService`. The caller
 * matrix:
 *
 * - the operator credential, the operator's owner device, and a Read-only
 *   display the operator paired without naming a person (bound to the
 *   operator): the operator, who passes every Project check;
 * - a device bound to a person (a Tailscale identity): held to Project
 *   roles, with no Project access until added (before the fix it had
 *   operator rules on every Project route);
 * - a remote Station's delegation credential: no Project, file or
 *   conversation rules at all.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  pairingScopePresetString,
} from '@kontourai/station-contracts/environment-security';
import {
  humanPrincipal,
  type PrincipalRef,
} from '@kontourai/station-contracts/principal';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { waitingDeviceReply } from '../../../../tests/helpers/waiting-device.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ConsentChannelService } from '../../../services/consent/consent-channel.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { ProjectManifestStore } from '../../../services/projects/project-manifest-store.js';
import { createProjectMembershipRuntime } from '../../../services/projects/project-membership-runtime.js';
import { ProjectService } from '../../../services/projects/project-service.js';
import { RepositoryAcquisitionService } from '../../../services/projects/repository-acquisition-service.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import { DEVICE_OWNER_REVIEW_FILE } from '../../../services/ssh/device-owner-review.js';
import {
  DevicePairingService,
  type PairingApproval,
} from '../../../services/ssh/device-pairing-service.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_INGRESS_IDENTITY_HEADER,
} from '../../../utils/internal-api-token.js';
import {
  ownLoginReader,
  runDeviceOwnerMigration,
} from '../../bootstrap/device-owner-migration.js';
import { configureRuntimeRoutes as configureRuntimeRoutesProduction } from '../runtime-routes.js';

vi.mock('../runtime-route-support.js', () => {
  const runtimeSupportStub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: () => ({
      schedulerService: runtimeSupportStub,
      notificationService: runtimeSupportStub,
      attentionProjection: runtimeSupportStub,
      webPushService: runtimeSupportStub,
      webPushEnabled: false,
    }),
    createRuntimeSystemRouteDeps: () => runtimeSupportStub,
  };
});

function deepStub<T extends object>(overrides: T): T {
  return new Proxy(overrides, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      const proxy: unknown = new Proxy(() => undefined, {
        get: (_target, property) => (property === 'then' ? undefined : proxy),
      });
      return proxy;
    },
  }) as T;
}

const OPERATOR_SECRET = 'operator-secret-principal-authority';
const operatorApproval: PairingApproval = { kind: 'presented-credential' };
const REMOTE_TAILNET_ENV = {
  incoming: { socket: { remoteAddress: '100.96.12.7' } },
} as never;
/** Tailscale Serve re-dials this backend from loopback with WhoIs attached. */
const SERVE_PROXY_ENV = {
  incoming: { socket: { remoteAddress: '127.0.0.1' } },
} as never;
const serveHeaders = (login: string) => ({
  [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
  [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
    JSON.stringify({ provider: 'tailscale-serve', login }),
  ).toString('base64url'),
});

// Registered first, so its cleanup runs after the stores below are closed.
const makeTempDir = trackTempDirs();
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  vi.restoreAllMocks();
});

function person(login: string): PrincipalRef {
  return humanPrincipal('tailscale-serve', login, login);
}

/** Pair a device through the real pairing store, the way the routes do. */
function pair(
  pairing: DevicePairingService,
  options: {
    name: string;
    scope?: string;
    kind?: 'device' | 'delegation';
    /** Tailnet login that requested it; bound to that person when `bind`. */
    requester?: string;
    bind?: boolean;
  },
) {
  const offer = pairing.createOffer({
    endpoint: 'https://station.example.test',
    scope: options.scope ?? pairingScopePresetString('standard'),
    ...(options.kind ? { kind: options.kind } : {}),
  });
  const base = {
    requesterPosition: 'off-box' as const,
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: options.name,
  };
  const request = options.requester
    ? pairing.requestPairing({
        ...base,
        source: 'tailnet',
        requester: { provider: 'tailscale-serve', login: options.requester },
      })
    : pairing.requestPairing(base);
  pairing.confirmRequest(
    request.requestId,
    operatorApproval,
    options.bind
      ? { principalId: LOCAL_OPERATOR_PRINCIPAL_ID, kind: 'verified-ingress' }
      : undefined,
    { matchNumber: request.matchNumber, mayDeny: true },
  );
  return pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: request.requestId,
  });
}

async function harness(
  options: {
    singleUser?: boolean;
    /**
     * Open the home as an upgrade from a Station older than RD-2 does: the
     * devices below exist, the owner review sidecar does not, and startup
     * runs the one-time migration.
     */
    legacyUpgrade?: boolean;
  } = {},
) {
  const home = makeTempDir('station-principal-authority-');
  mkdirSync(join(home, 'security'), { mode: 0o700 });
  const openPairing = (newHome = false) =>
    new DevicePairingService({
      homeDir: home,
      environmentId: '33333333-3333-4333-8333-333333333333',
      ownerDeviceStanding: true,
      newHome,
    });
  let pairing = openPairing(true);
  const ownerDevice = pair(pairing, { name: 'Operator phone' });
  const display = pair(pairing, {
    name: 'Kitchen display',
    scope: pairingScopePresetString('read-only'),
  });
  const people = options.singleUser
    ? undefined
    : {
        bob: pair(pairing, {
          name: 'Bob phone',
          requester: 'bob@example.test',
          bind: true,
        }).credential,
        carol: pair(pairing, {
          name: 'Carol phone',
          requester: 'carol@example.test',
          bind: true,
        }).credential,
        dana: pair(pairing, {
          name: 'Dana phone',
          requester: 'dana@example.test',
          bind: true,
        }).credential,
        erin: pair(pairing, {
          name: 'Erin phone',
          requester: 'erin@example.test',
          bind: true,
        }).credential,
        peer: pair(pairing, {
          name: 'Peer Station',
          kind: 'delegation',
          scope: pairingScopePresetString('delegation'),
        }).credential,
      };
  const storage = new FileStorageAdapter(home);
  const projects = new ProjectService(
    storage,
    new ProjectManifestStore(home, storage),
  );
  const shared = await projects.createProject({
    name: 'Shared work',
    slug: 'shared',
    workingDirectory: home,
  });
  const owned = await projects.createProject({
    name: 'Dana owns this',
    slug: 'owned',
  });
  await projects.createProject({
    name: 'Operator only',
    slug: 'private-project',
  });
  const membership = createProjectMembershipRuntime(
    home,
    'environment-local',
    storage,
  );
  cleanup.push(() => membership.close());
  const authorityFor = (principal: PrincipalRef) => ({
    current: async () => ({ principal, verifiedEmails: [] }),
    // The membership bootstrap seam: these fixtures seed rows directly.
    operator: async () => {},
  });
  const operator: PrincipalRef = {
    id: LOCAL_OPERATOR_PRINCIPAL_ID,
    kind: 'human',
    display: 'Operator',
  };
  // A one-person Station: the operator alone, nothing shared, nobody else.
  if (!options.singleUser) {
    const sharedScope = (
      await membership.service.enable(
        shared.slug,
        shared.id,
        authorityFor(operator),
      )
    ).scope;
    for (const [login, role] of [
      ['bob@example.test', 'contributor'],
      ['carol@example.test', 'viewer'],
    ] as const) {
      const invitation = await membership.service.invite(
        sharedScope,
        {
          email: null,
          role,
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
        authorityFor(operator),
      );
      await membership.service.accept(
        invitation.token,
        authorityFor(person(login)),
      );
    }
    // Dana enabled sharing on her own Project, so she is its owner.
    await membership.service.enable(
      owned.slug,
      owned.id,
      authorityFor(person('dana@example.test')),
    );
  }

  if (options.legacyUpgrade) {
    rmSync(join(home, 'security', DEVICE_OWNER_REVIEW_FILE));
    pairing = openPairing();
    await runDeviceOwnerMigration({
      devicePairing: pairing,
      memberPrincipalIds: () => membership.service.activeMemberPrincipalIds(),
      groupPrincipalIds: () => [],
      earlierGuests: () => false,
      recordedLogins: () => [],
      localAccountList: () => [],
      hostTailnetLogin: async () => undefined,
    });
  }

  const memory = new FileMemoryAdapter({ projectHomeDir: home });
  for (const [id, userId] of [
    ['operator-chat', LOCAL_OPERATOR_PRINCIPAL_ID],
    ...(options.singleUser
      ? []
      : ([['bob-chat', person('bob@example.test').id]] as const)),
  ] as const) {
    await memory.createConversation({
      id,
      resourceId: 'default',
      userId,
      title: id,
      metadata: {},
    });
    await memory.addMessage(
      {
        id: `${id}-first`,
        role: 'user',
        parts: [{ type: 'text', text: `First message in ${id}` }],
      } as never,
      'agent:default',
      id,
    );
  }

  const taskGraph = new TaskGraphService(home, {
    projectService: { getProject: () => shared },
  });
  const sharedTask = await taskGraph.createTask({
    projectId: shared.id,
    title: 'Board task',
  });
  const store = new EventStore(join(home, 'orchestration.sqlite'));
  cleanup.push(() => store.close());
  const app = new Hono();
  const consentChannel = new ConsentChannelService();
  consentChannel.markListening(4322);
  // Surfaces an unhandled route error's own stack (the runtime logger
  // redacts it), so a failing assertion names the real cause.
  app.use('*', async (c, next) => {
    await next();
    if (c.error) console.error('[route error]', c.error.stack);
  });
  const context = deepStub({
    app,
    consentChannel,
    // This computer's own Tailscale login, as local tailscaled names it.
    readOwnLogin: ownLoginReader(pairing, async () => 'me@example.test'),
    // No account provider on this Station: explicit, not a stub.
    deploymentAuthentication: undefined,
    localAccounts: undefined,
    applicationSessions: undefined,
    stationPeople: undefined,
    repositoryAcquisitions: new RepositoryAcquisitionService(home, () =>
      projects.listProjects(),
    ),
    // A folder listing that answers, so a route a caller reaches says so.
    fileTreeService: {
      listDirectory: async () => ({ entries: [], total: 0, truncated: false }),
    },
    port: 4321,
    appConfig: {},
    configLoader: {
      getProjectHomeDir: () => home,
      loadAppConfig: () => ({}),
    },
    logger: {
      debug() {},
      info() {},
      warn() {},
      error: (...args: unknown[]) => console.error('[runtime error]', ...args),
    },
    featurePreviews: new FeaturePreviewRegistry(home, {
      info() {},
      warn() {},
      error() {},
      debug() {},
    } as never),
    projectMembership: membership.service,
    projectSharedTasks: membership.sharedTasks,
    storageAdapter: storage,
    projectService: projects,
    activeAgents: new Map(),
    agentService: { listAgents: () => [] },
    agentMetadataMap: new Map(),
    agentFixedTokens: new Map(),
    agentTools: new Map(),
    agentStats: new Map(),
    agentStatus: new Map(),
    memoryAdapters: new Map([['default', memory]]),
    metricsLog: [],
    monitoringEvents: [],
    orchestrationEventStore: store,
    eventBus: new EventBus(),
    taskGraphService: taskGraph,
    // No chat is running, so Delete's stop step finds nothing to wait for.
    orchestrationService: deepStub({
      listActiveTurnThreadIds: () => [],
      resolveSessionProjectSlug: () => undefined,
      interruptTurn: async () => {},
    }),
    environmentSecurityService: deepStub({
      verifyCredential: (credential: string) =>
        credential === OPERATOR_SECRET || pairing.verifyCredential(credential),
      authorizeCredential: (credential: string) =>
        credential === OPERATOR_SECRET || pairing.verifyCredential(credential),
      verifyOperatorCredential: (credential: string) =>
        credential === OPERATOR_SECRET,
      resolveGrantedScope: (credential: string) =>
        credential === OPERATOR_SECRET
          ? DEFAULT_GRANT_PAIRING_SCOPE
          : pairing.identifyDevice(credential)?.scope,
      identifyDevice: (credential: string) =>
        pairing.identifyDevice(credential),
      credentialHasOwnerStanding: (credential: string) =>
        pairing.credentialHasOwnerStanding(credential),
      deviceHasOwnerStanding: (deviceId: string) =>
        pairing.deviceHasOwnerStanding(deviceId),
      canSharePersonalConversation: (requester: string, owner: string) =>
        pairing.canSharePersonalConversation(requester, owner),
      credentialLocality: (credential: string) =>
        pairing.credentialLocality(credential),
      credentialMintKind: (credential: string) =>
        pairing.credentialMintKind(credential),
      groupAssignments: () => [],
      devicePairing: pairing,
      getPublicHandshake: async () => ({
        environmentId: pairing.environmentId(),
      }),
    }),
  });
  Reflect.set(context as object, 'buildRuntimeContext', () => context);
  const result = configureRuntimeRoutesProduction(
    context as unknown as Parameters<
      typeof configureRuntimeRoutesProduction
    >[0],
  );
  await result.kitLifecycleReady;
  cleanup.push(() => result.projectRoomRuntime.close());

  const call = (
    credential: string,
    path: string,
    init: RequestInit = {},
    env: never = REMOTE_TAILNET_ENV,
  ) =>
    Promise.resolve(
      app.request(
        path,
        {
          ...init,
          headers: {
            Authorization: `Bearer ${credential}`,
            ...(init.body ? { 'Content-Type': 'application/json' } : {}),
            ...(init.headers as Record<string, string> | undefined),
          },
        },
        env,
      ),
    ).then(async (response) => {
      if (response.status >= 400)
        console.error(
          `[${response.status}] ${init.method ?? 'GET'} ${path}`,
          await response.clone().text(),
        );
      return response;
    });
  return {
    app,
    call,
    projects,
    privateTaskId: sharedTask.id,
    memory,
    get pairing() {
      return pairing;
    },
    devices: { ownerDevice: ownerDevice.device, display: display.device },
    credentials: {
      operator: OPERATOR_SECRET,
      ownerDevice: ownerDevice.credential,
      display: display.credential,
      bob: people?.bob ?? '',
      carol: people?.carol ?? '',
      dana: people?.dana ?? '',
      erin: people?.erin ?? '',
      peer: people?.peer ?? '',
    },
  };
}

const projectSlugs = async (response: Response) => {
  expect(response.status, await response.clone().text()).toBe(200);
  const body = (await response.json()) as { data?: Array<{ slug: string }> };
  return (body.data ?? []).map((project) => project.slug).sort();
};

describe('authority model v2: principals are held to Project roles (E-16, RD-7)', () => {
  test('a person bound to a device sees only the Projects they were added to', async () => {
    const h = await harness();
    // Bob is a contributor on `shared` only. Before the fix his Tailscale-
    // bound phone had operator rules and read every Project.
    expect(
      await projectSlugs(await h.call(h.credentials.bob, '/api/projects')),
    ).toEqual(['shared']);
    expect(
      (await h.call(h.credentials.bob, '/api/projects/private-project')).status,
    ).toBe(404);
    expect(
      (await h.call(h.credentials.bob, '/api/projects/shared')).status,
    ).toBe(200);
    // Erin was added nowhere, so she sees nothing (RD-7).
    expect(
      await projectSlugs(await h.call(h.credentials.erin, '/api/projects')),
    ).toEqual([]);
    expect(
      (await h.call(h.credentials.erin, '/api/projects/shared')).status,
    ).toBe(404);
  });

  test('the operator passes every Project check however they connect', async () => {
    const h = await harness();
    for (const credential of [
      h.credentials.operator,
      h.credentials.ownerDevice,
      h.credentials.display,
    ]) {
      expect(
        await projectSlugs(await h.call(credential, '/api/projects')),
        credential,
      ).toEqual(['owned', 'private-project', 'shared']);
      expect(
        (await h.call(credential, '/api/projects/private-project')).status,
      ).toBe(200);
    }
  });

  test('a device bound to the operator stays the operator behind a WhoIs identity', async () => {
    const h = await harness();
    // One phone, many proofs: the operator's Read-only display reached
    // through Tailscale Serve under someone's tailnet login is still the
    // operator, narrowed to reading. The login is only a proof.
    const response = await h.call(
      h.credentials.display,
      '/api/projects/private-project',
      { headers: serveHeaders('someone@example.test') },
      SERVE_PROXY_ENV,
    );
    expect(response.status).toBe(200);
    const refused = await h.call(
      h.credentials.display,
      '/api/projects/private-project',
      {
        method: 'PUT',
        body: JSON.stringify({ goal: 'A display cannot write.' }),
        headers: serveHeaders('someone@example.test'),
      },
      SERVE_PROXY_ENV,
    );
    expect(refused.status).toBe(403);
  });

  test('a person-bound device under a different WhoIs identity is refused', async () => {
    const h = await harness();
    const response = await h.call(
      h.credentials.bob,
      '/api/projects/shared',
      { headers: serveHeaders('mallory@example.test') },
      SERVE_PROXY_ENV,
    );
    // The binding conflicts with the proof: refused, never an unhandled
    // resolution failure (500).
    expect(response.status, await response.text()).toBe(403);
  });
});

describe('the Task board is the operator’s; a person uses their Projects (E-29)', () => {
  test('a person and a remote Station see an empty Task board; the operator sees it all', async () => {
    const h = await harness();
    // A person: an empty board, the board's other leaves refused.
    const list = await h.call(h.credentials.bob, '/api/tasks');
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ success: true, data: [] });
    expect(
      (await h.call(h.credentials.bob, `/api/tasks/${h.privateTaskId}`)).status,
    ).toBe(403);
    // Another Station: refused by the gate for other Stations.
    for (const path of ['/api/tasks', `/api/tasks/${h.privateTaskId}`]) {
      const refused = await h.call(h.credentials.peer, path);
      expect(refused.status, path).toBe(403);
      expect(((await refused.json()) as { code?: string }).code, path).toBe(
        'station_connection_refused',
      );
    }
    for (const credential of [h.credentials.operator, h.credentials.display]) {
      const list = await h.call(credential, '/api/tasks');
      expect(list.status).toBe(200);
      expect(
        ((await list.json()) as { data: { id: string }[] }).data.map(
          (task) => task.id,
        ),
      ).toEqual([h.privateTaskId]);
    }
  });
});

describe('the Project brief needs edit; renaming and deleting need the owner (E-20)', () => {
  test('a contributor writes the brief; a viewer and a non-member cannot', async () => {
    const h = await harness();
    const putBrief = (credential: string, slug: string) =>
      h.call(credential, `/api/projects/${slug}`, {
        method: 'PUT',
        body: JSON.stringify({ goal: `Brief from ${credential.slice(0, 4)}` }),
      });
    expect((await putBrief(h.credentials.bob, 'shared')).status).toBe(200);
    expect((await h.projects.getProject('shared')).goal).toMatch(/^Brief from/);
    expect((await putBrief(h.credentials.carol, 'shared')).status).toBe(403);
    // Before the fix a Tailscale-bound person rewrote any Project's brief.
    expect((await putBrief(h.credentials.bob, 'private-project')).status).toBe(
      404,
    );
    expect(
      (await h.projects.getProject('private-project')).goal,
    ).toBeUndefined();
  });

  test('renaming and deleting need the owner; other settings stay the operator’s', async () => {
    const h = await harness();
    const rename = (credential: string, slug: string) =>
      h.call(credential, `/api/projects/${slug}`, {
        method: 'PUT',
        body: JSON.stringify({ name: 'Renamed' }),
      });
    expect((await rename(h.credentials.bob, 'shared')).status).toBe(403);
    expect((await rename(h.credentials.dana, 'owned')).status).toBe(200);
    expect(
      (
        await h.call(h.credentials.dana, '/api/projects/owned', {
          method: 'PUT',
          body: JSON.stringify({ defaultModel: 'model-a' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await h.call(h.credentials.bob, '/api/projects/shared', {
          method: 'DELETE',
        })
      ).status,
    ).toBe(403);
    // Deleting a Project is final and the Station owner's alone: a person
    // holding the Project's owner role renames it, but deletes nothing.
    const refused = await h.call(h.credentials.dana, '/api/projects/owned', {
      method: 'DELETE',
    });
    expect(refused.status).toBe(403);
    expect(h.projects.getProject('owned').slug).toBe('owned');
  });

  // The owner's own device narrowed to work without terminals is no owner in
  // person: it deletes no Project, and is told who may.
  test('only the Station owner with full standing deletes a Project', async () => {
    const h = await harness();
    const narrowed = pair(h.pairing, {
      name: 'Work phone',
      scope: 'orchestration:read orchestration:operate',
    });
    const refused = await h.call(narrowed.credential, '/api/projects/shared', {
      method: 'DELETE',
    });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      code: 'project_delete_owner_only',
      error: expect.stringContaining("Only this Station's owner"),
    });
    expect(h.projects.getProject('shared').slug).toBe('shared');
    expect(
      (
        await h.call(h.credentials.ownerDevice, '/api/projects/shared', {
          method: 'DELETE',
        })
      ).status,
    ).toBe(200);
  });

  test('the operator writes, renames and deletes any Project', async () => {
    const h = await harness();
    for (const body of [{ goal: 'Operator brief' }, { name: 'Operator name' }])
      expect(
        (
          await h.call(h.credentials.operator, '/api/projects/shared', {
            method: 'PUT',
            body: JSON.stringify(body),
          })
        ).status,
      ).toBe(200);
    expect(
      (
        await h.call(
          h.credentials.ownerDevice,
          '/api/projects/private-project',
          {
            method: 'DELETE',
          },
        )
      ).status,
    ).toBe(200);
  });
});

describe('a remote Station is never a person (RD-10, E-19)', () => {
  test('a delegation credential reads Projects as on main, and gets no file rules', async () => {
    const h = await harness();
    // A connected Station is no person and no member: it reads the Projects
    // it chooses where work runs from as main's Station gate allows, never
    // a person's narrowed catalogue, a storage failure (500), or an empty
    // catalogue that reads as "a person with no Projects".
    const catalogue = await h.call(h.credentials.peer, '/api/projects');
    expect(catalogue.status, await catalogue.clone().text()).toBe(200);
    expect(
      ((await catalogue.json()) as { data: { slug: string }[] }).data
        .map((project) => project.slug)
        .sort(),
    ).toEqual(['owned', 'private-project', 'shared']);
    for (const path of [
      '/api/projects/private-project',
      '/api/projects/shared',
    ] as const) {
      const response = await h.call(h.credentials.peer, path);
      expect(response.status, `${path} ${await response.text()}`).toBe(200);
    }
    // The host's files: refused by the gate for other Stations.
    const files = await h.call(
      h.credentials.peer,
      '/api/coding/files?projectSlug=shared',
    );
    expect(files.status).toBe(403);
    expect(((await files.json()) as { code?: string }).code).toBe(
      'station_connection_refused',
    );
    // A person, even a member, reaches the host's files only through the
    // Project routes, never `/api/coding` (#6088 now covers every person):
    // the address is the Station owner's.
    const personFiles = await h.call(
      h.credentials.bob,
      '/api/coding/files?projectSlug=shared',
    );
    expect(personFiles.status).toBe(403);
    expect(((await personFiles.json()) as { code?: string }).code).toBe(
      'station_owner_only',
    );
    expect(
      (
        await h.call(
          h.credentials.operator,
          '/api/coding/files?projectSlug=shared',
        )
      ).status,
    ).toBe(200);
    // Writing a Project is no call a Station makes: the Station gate refuses
    // it before any route, with its one fixed answer.
    expect(
      (
        await h.call(h.credentials.peer, '/api/projects/private-project', {
          method: 'PUT',
          body: JSON.stringify({ goal: 'Written by a peer' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (await h.projects.getProject('private-project')).goal,
    ).toBeUndefined();
  });
});

describe('conversations: changing another principal’s needs ownership (E-29)', () => {
  test('a person renames and deletes only their own conversation', async () => {
    const h = await harness();
    const rename = (credential: string, id: string) =>
      h.call(credential, `/agents/station/conversations/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: 'Renamed' }),
      });
    expect((await rename(h.credentials.bob, 'operator-chat')).status).toBe(404);
    expect(
      (
        await h.call(
          h.credentials.bob,
          '/agents/station/conversations/operator-chat',
          {
            method: 'DELETE',
          },
        )
      ).status,
    ).toBe(404);
    expect((await rename(h.credentials.bob, 'bob-chat')).status).toBe(200);
  });

  test('a person and a remote Station change or summarize only their own conversation', async () => {
    const h = await harness();
    const texts = async (id: string) =>
      (await h.memory.getMessages('agent:default', id)).map((message) =>
        JSON.stringify(message.parts),
      );
    const before = await texts('operator-chat');
    expect(before).toHaveLength(1);
    const context = (credential: string, id: string, body: object) =>
      h.call(credential, `/agents/station/conversations/${id}/context`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    for (const credential of [h.credentials.bob, h.credentials.peer]) {
      // A person gets the route's not-found; another Station is refused by
      // the Station gate before any route.
      const refusedAs = credential === h.credentials.peer ? 403 : 404;
      // Adding context writes model-facing text into the transcript; clearing
      // history erases it. Neither is anyone's but the owner's.
      expect(
        (
          await context(credential, 'operator-chat', {
            action: 'add-system-message',
            content: 'Injected by someone else',
          })
        ).status,
      ).toBe(refusedAs);
      expect(
        (
          await context(credential, 'operator-chat', {
            action: 'clear-history',
          })
        ).status,
      ).toBe(refusedAs);
      // The transcript's size and summary are its owner's too.
      expect(
        (
          await h.call(
            credential,
            '/agents/station/conversations/operator-chat/stats',
          )
        ).status,
      ).toBe(refusedAs);
      expect(
        (
          await h.call(
            credential,
            '/agents/station/conversations/operator-chat/summary',
            { method: 'DELETE' },
          )
        ).status,
      ).toBe(refusedAs);
    }
    expect(await texts('operator-chat')).toEqual(before);
    // Reading the stored transcript is its owner's too: a person reads
    // nothing of the operator's conversation, and the export holds none.
    for (const path of [
      '/agents/station/conversations/operator-chat/messages',
      '/agents/station/conversations/operator-chat/export',
    ]) {
      const read = await h.call(h.credentials.bob, path);
      expect(await read.text(), path).not.toContain(
        'First message in operator-chat',
      );
    }
    const own = await h.call(
      h.credentials.operator,
      '/agents/station/conversations/operator-chat/messages',
    );
    expect(await own.text()).toContain('First message in operator-chat');
    // A remote Station never adds context, even to an unknown conversation:
    // the Station gate refuses it before any route.
    expect(
      (
        await context(h.credentials.peer, 'not-stored-yet', {
          action: 'add-system-message',
          content: 'From a peer',
        })
      ).status,
    ).toBe(403);
    // A person still manages their own conversation's context.
    expect(
      (
        await context(h.credentials.bob, 'bob-chat', {
          action: 'add-system-message',
          content: 'Bob’s own note',
        })
      ).status,
    ).toBe(200);
    expect((await texts('bob-chat')).join('')).toContain('Bob’s own note');
  });

  test('the operator may change anyone’s', async () => {
    const h = await harness();
    expect(
      (
        await h.call(
          h.credentials.operator,
          '/agents/station/conversations/bob-chat',
          {
            method: 'PATCH',
            body: JSON.stringify({ title: 'Operator renamed' }),
          },
        )
      ).status,
    ).toBe(200);
    // Adding context and clearing history stay the operator's on any
    // conversation, as before.
    for (const body of [
      { action: 'add-system-message', content: 'Operator note' },
      { action: 'clear-history' },
    ])
      expect(
        (
          await h.call(
            h.credentials.operator,
            '/agents/station/conversations/bob-chat/context',
            { method: 'POST', body: JSON.stringify(body) },
          )
        ).status,
      ).toBe(200);
    expect(await h.memory.getMessages('agent:default', 'bob-chat')).toEqual([]);
  });
});

describe('devices paired before every device had a principal (RD-2 migration)', () => {
  test('on a Station with other people an unconfirmed device is not the operator until confirmed', async () => {
    const h = await harness({ legacyUpgrade: true });
    // The operator's phone held owner standing (a host shell), so it already
    // acted as the operator and stays so. The read-only display did not.
    const listed = h.pairing.listDevices();
    expect(
      listed.find((device) => device.id === h.devices.ownerDevice.id)
        ?.ownerConfirmation,
    ).toBeUndefined();
    expect(
      listed.find((device) => device.id === h.devices.display.id)
        ?.ownerConfirmation,
    ).toBe('unconfirmed');
    expect(
      await projectSlugs(
        await h.call(h.credentials.ownerDevice, '/api/projects'),
      ),
    ).toEqual(['owned', 'private-project', 'shared']);
    const expectWaiting = async (response: Response) => {
      expect({ status: response.status, body: await response.json() }).toEqual(
        waitingDeviceReply,
      );
    };
    await expectWaiting(await h.call(h.credentials.display, '/api/projects'));
    expect(
      (await h.call(h.credentials.display, '/api/projects/private-project'))
        .status,
    ).toBe(404);
    expect(
      (
        await h.call(
          h.credentials.display,
          '/agents/station/conversations/operator-chat/stats',
        )
      ).status,
    ).toBe(404);
    // A tailnet login riding along does not make it that person either.
    await expectWaiting(
      await h.call(
        h.credentials.display,
        '/api/projects',
        { headers: serveHeaders('bob@example.test') },
        SERVE_PROXY_ENV,
      ),
    );
    // The operator confirms "This is my device": it reads as the operator,
    // narrowed by its scope, as before.
    h.pairing.answerDeviceOwner(h.devices.display.id, 'owners');
    expect(
      await projectSlugs(await h.call(h.credentials.display, '/api/projects')),
    ).toEqual(['owned', 'private-project', 'shared']);
  });

  test('on a one-person Station the upgrade asks nothing and changes nothing', async () => {
    const h = await harness({ singleUser: true, legacyUpgrade: true });
    expect(
      h.pairing.listDevices().map((device) => device.ownerConfirmation),
    ).toEqual([undefined, undefined]);
    for (const credential of [h.credentials.ownerDevice, h.credentials.display])
      expect(
        await projectSlugs(await h.call(credential, '/api/projects')),
      ).toEqual(['owned', 'private-project', 'shared']);
  });
});

/**
 * The single-user gate (authority model v2 §2.5): with one principal, the
 * operator's main journeys on a fresh home show no new prompt, choice or
 * refusal. Pairing asks nothing, the new device is the operator's, and every
 * Project and conversation action the operator took before still works,
 * from the host credential and from the operator's own devices alike.
 */
describe('single-user mode stays frictionless', () => {
  test('the operator walks the main flows on a fresh home', async () => {
    const h = await harness({ singleUser: true });
    const operator = h.credentials.operator;

    // Projects: list, create, write the brief, rename, delete.
    expect(await projectSlugs(await h.call(operator, '/api/projects'))).toEqual(
      ['owned', 'private-project', 'shared'],
    );
    const created = await h.call(operator, '/api/projects', {
      method: 'POST',
      body: JSON.stringify({ name: 'Fresh work', slug: 'fresh-work' }),
    });
    expect(created.status, await created.clone().text()).toBeLessThan(300);
    for (const body of [
      { goal: 'Ship the release', instructions: 'Keep it small.' },
      { name: 'Fresh work, renamed', description: 'Mine.' },
    ])
      expect(
        (
          await h.call(operator, '/api/projects/fresh-work', {
            method: 'PUT',
            body: JSON.stringify(body),
          })
        ).status,
      ).toBe(200);
    expect(await h.projects.getProject('fresh-work')).toMatchObject({
      goal: 'Ship the release',
      name: 'Fresh work, renamed',
    });

    // Conversations: rename and delete the operator's own.
    expect(
      (
        await h.call(operator, '/agents/station/conversations/operator-chat', {
          method: 'PATCH',
          body: JSON.stringify({ title: 'Renamed' }),
        })
      ).status,
    ).toBe(200);

    // Pairing a phone over Tailscale: nothing to ask on a one-person
    // Station, and the approved phone is the operator's.
    const offer = h.pairing.createOffer({
      endpoint: 'https://station.example.test',
      scope: pairingScopePresetString('read-only'),
    });
    const pending = h.pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'My phone',
      source: 'tailnet',
      requester: { provider: 'tailscale-serve', login: 'me@example.test' },
    });
    const inbox = (await (
      await h.call(operator, '/api/pairing/requests')
    ).json()) as {
      requests: Array<{ requestId: string; deviceOwner?: string }>;
    };
    expect(
      inbox.requests.find((entry) => entry.requestId === pending.requestId)
        ?.deviceOwner,
    ).toBe('operator');
    const approved = await h.call(
      operator,
      `/api/pairing/requests/${pending.requestId}/confirm`,
      {
        method: 'POST',
        body: JSON.stringify({ matchNumber: pending.matchNumber }),
      },
    );
    expect(approved.status, await approved.clone().text()).toBe(200);
    const phone = h.pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    });
    expect(phone.device.principalBinding).toBeUndefined();
    // The phone reads every Project, as the operator, behind Tailscale too.
    expect(
      await projectSlugs(
        await h.call(
          phone.credential,
          '/api/projects',
          { headers: serveHeaders('me@example.test') },
          SERVE_PROXY_ENV,
        ),
      ),
    ).toEqual(['fresh-work', 'owned', 'private-project', 'shared']);

    // The operator's owner device does everything the host credential does.
    expect(
      (
        await h.call(h.credentials.ownerDevice, '/api/projects/fresh-work', {
          method: 'PUT',
          body: JSON.stringify({ goal: 'From my laptop' }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await h.call(
          h.credentials.ownerDevice,
          '/agents/station/conversations/operator-chat',
          { method: 'DELETE' },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await h.call(operator, '/api/projects/fresh-work', {
          method: 'DELETE',
        })
      ).status,
    ).toBe(200);
  });
});
