/**
 * #3276: Agent audience enforcement through the PRODUCTION composition.
 *
 * `configureRuntimeRoutes` with the real runtime auth boundary, the real
 * station-control authority guard and caller re-derivation over real session
 * records, the real Project membership store, a real deployment-account
 * service, and a real `AgentService` over a real `ConfigLoader` reading the
 * Agents' `agent.json` files from a real Station home. Nothing below calls
 * the audience helpers directly.
 *
 * The two kinds of member caller that exist today:
 *  - a station-control tool call whose session is owned by B, a deployment
 *    account (#2377 slice B), made exactly as the tool makes it;
 *  - B's own request: an account session presented on a credential that is
 *    not account-bound (here the operator credential the browser also holds).
 * Account-bound collaborator Devices never reach an Agent path (their gate
 * forbids it before this one runs) and are covered by that gate's tests.
 *
 * The operator owns and shares `b-project`; B accepted a `contributor`
 * invitation (view, discuss, edit, execute). Agents:
 *  - `concierge`   b-project, audience: members holding `discuss`  -> admitted
 *  - `ops-only`    b-project, no audience (operator-only)         -> hidden
 *  - `viewers-desk` b-project, audience: role `viewer` only        -> hidden
 *  - `elsewhere`   a-project, audience: members holding `view`     -> hidden
 */
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { AGENT_AUDIENCE_VERSION } from '@kontourai/station-contracts/agent';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import {
  DEPLOYMENT_AUTHENTICATION_VERSION,
  type DeploymentAuthenticationProvider,
} from '@kontourai/station-contracts/deployment-authentication';
import { STATION_CONNECTION_REFUSED_CODE } from '@kontourai/station-contracts/environment-security';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { UNIFIED_SEARCH_V1 } from '@kontourai/station-contracts/unified-search';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ensureStationHomeSchemaSync } from '../../../domain/home-schema-gate.js';
import { __resetStationServerSelfAttestationForTests } from '../../../security/station-server-scope.js';
import { AgentService } from '../../../services/agents/agent-service.js';
import {
  ApprovalInboxNotificationProvider,
  wireApprovalInboxNotifications,
} from '../../../services/approvals/approval-inbox.js';
import { ApprovalRegistry } from '../../../services/approvals/approval-registry.js';
import { LaunchabilityRevision } from '../../../services/connections/launchability-revision.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import {
  DeploymentAuthenticationService,
  deploymentAccountPrincipal,
} from '../../../services/identity/deployment-authentication-service.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { NotificationService } from '../../../services/notifications/notification-service.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { ProjectManifestStore } from '../../../services/projects/project-manifest-store.js';
import { createProjectMembershipRuntime } from '../../../services/projects/project-membership-runtime.js';
import { ProjectService } from '../../../services/projects/project-service.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import { createRuntimeSearch } from '../../../services/search/runtime-search.js';
import {
  __resetStationControlStdioEntryForTests,
  api,
  withStationControlCallerContext,
} from '../../../tools/station-control-shared.js';
import { createLogger } from '../../../utils/logger.js';
import { STATION_OWNER_ONLY_SIGNED_IN } from '../../bootstrap/account-bound-device-gate.js';
import {
  agentCatalogForCaller,
  installAgentAudienceGate,
} from '../../bootstrap/agent-audience-gate.js';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpToken,
} from '../../mcp/station-control-mcp-token.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';

/** The real notification service and approval inbox each test composes. */
const support = vi.hoisted(() => ({
  notifications: undefined as Record<string, unknown> | undefined,
}));

vi.mock('../runtime-route-support.js', async (importOriginal) => {
  const stub = new Proxy({}, { get: () => () => undefined });
  return {
    ...(await importOriginal<typeof import('../runtime-route-support.js')>()),
    configureRuntimeSupportServices: () => ({
      schedulerService: stub,
      notificationService: stub,
      attentionProjection: stub,
      webPushService: stub,
      webPushEnabled: false,
      ...support.notifications,
    }),
  };
});

// The gate for other people closes most addresses before their route. Held
// open here, the gates and routes behind it show what they decide themselves.
const personGate = vi.hoisted(() => ({ open: false }));
vi.mock(
  '../../bootstrap/account-bound-device-gate.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../bootstrap/account-bound-device-gate.js')
      >();
    return {
      ...actual,
      installPersonGate: (
        app: Parameters<typeof actual.installPersonGate>[0],
        deps: Parameters<typeof actual.installPersonGate>[1],
      ) =>
        actual.installPersonGate(app, {
          ...deps,
          personHeldToProjects: async (request) =>
            !personGate.open && (await deps.personHeldToProjects(request)),
        }),
    };
  },
);

/** Answers every unlisted member with an inert, non-thenable proxy. */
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

const OPERATOR_CREDENTIAL = 'test-only-operator-credential-agent-audience';
/**
 * A phone paired without a person binding (the owner's, by default). A
 * member reaches Station signed in to their account on it: a device with a
 * valid account session is that account's person. The operator's credential
 * with an account signed in stays the operator.
 */
const PHONE_CREDENTIAL = 'test-only-phone-credential-agent-audience';
const PHONE = {
  id: 'audience-phone',
  name: 'Phone',
  kind: 'device',
  credentialKind: 'device',
  scope: 'orchestration:read orchestration:operate',
  revokedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
} as const;
/** Another Station, connected to hand work over to this one. */
const STATION_CREDENTIAL = 'test-only-station-credential-agent-audience';
const CONNECTED_STATION = {
  ...PHONE,
  id: 'audience-station',
  name: 'Office',
  kind: 'delegation',
} as const;
const knownCredential = (credential: string) =>
  credential === OPERATOR_CREDENTIAL ||
  credential === PHONE_CREDENTIAL ||
  credential === STATION_CREDENTIAL;
const phoneFor = (credential: string) =>
  credential === PHONE_CREDENTIAL
    ? PHONE
    : credential === STATION_CREDENTIAL
      ? CONNECTED_STATION
      : undefined;
const ISSUER = 'https://id.example.test';
const B_REF = deploymentAccountPrincipal(ISSUER, 'bob', 'Bob');
const A_REF = {
  id: LOCAL_OPERATOR_PRINCIPAL_ID,
  kind: 'human',
  display: 'Operator',
} as const;
const NOW = new Date().toISOString();
const ACCOUNT_COOKIE = 'test_account=present';
const OUTAGE_COOKIE = 'test_account=outage';
const makeTempDir = trackTempDirs();

const AGENTS = {
  concierge: {
    name: 'Concierge',
    prompt: 'CONCIERGE-PRIVATE-PROMPT',
    description: 'Answers client questions',
    project: 'b-project',
    audience: {
      version: AGENT_AUDIENCE_VERSION,
      kind: 'project-permission',
      permission: 'discuss',
    },
    tools: { mcpServers: ['private-crm'] },
  },
  'ops-only': {
    name: 'Ops only',
    prompt: 'OPS-PRIVATE-PROMPT',
    project: 'b-project',
    execution: { agentConnectionId: 'missing-engine' },
  },
  'viewers-desk': {
    name: 'Viewers desk',
    prompt: 'VIEWERS-PRIVATE-PROMPT',
    project: 'b-project',
    audience: {
      version: AGENT_AUDIENCE_VERSION,
      kind: 'project-roles',
      roles: ['viewer'],
    },
  },
  elsewhere: {
    name: 'Elsewhere',
    prompt: 'ELSEWHERE-PRIVATE-PROMPT',
    project: 'a-project',
    audience: {
      version: AGENT_AUDIENCE_VERSION,
      kind: 'project-permission',
      permission: 'view',
    },
  },
} as const;
const HIDDEN = ['ops-only', 'viewers-desk', 'elsewhere', 'no-such-agent'];

describe('configureRuntimeRoutes: an Agent is listed and usable only by its audience (#3276)', () => {
  const closers: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    personGate.open = false;
    __resetStationControlMcpTokensForTests();
    __resetStationControlStdioEntryForTests();
    delete process.env.STATION_API_BASE;
    for (const close of closers.splice(0)) await close();
  });

  async function setup(
    memberRole: 'viewer' | 'contributor' | 'admin' = 'contributor',
    /** Everybody may read every chat, which gives nobody the right to change one. */
    chatsAreShared = false,
  ) {
    __resetStationServerSelfAttestationForTests();
    const home = realpathSync(makeTempDir('station-agent-audience-'));
    ensureStationHomeSchemaSync(home);

    // Real session records: each session's owner is its start record.
    const store = new EventStore(join(home, 'orchestration.sqlite'));
    for (const [threadId, userId] of [
      ['a-agent', LOCAL_OPERATOR_PRINCIPAL_ID],
      ['b-agent', B_REF.id],
    ] as const) {
      store.appendEvent({
        eventId: `${threadId}:start`,
        threadId,
        sessionId: threadId,
        provider: 'claude',
        method: 'session.started',
        createdAt: NOW,
        metadata: { userId },
      });
    }
    const orchestration = new OrchestrationService({
      eventStore: store,
      adoptionLedger: store.createAdoptionLedger(),
      eventBus: new EventBus(),
      adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
      logger: { debug() {}, warn() {} },
      ...(chatsAreShared
        ? {
            personalConversationAccess: {
              canRead: () => true,
              ownerIds: (id: string) => [id],
            },
          }
        : {}),
    });
    orchestration.initialize();
    closers.push(async () => {
      await orchestration.shutdown();
      await expect.poll(() => store.close().kind).toBe('closed');
    });
    await awaitSessionAttachmentSettled(orchestration);

    const storage = new FileStorageAdapter(home);
    const projects = new ProjectService(
      storage,
      new ProjectManifestStore(home, storage),
    );
    await projects.createProject({
      name: 'A private',
      slug: 'a-project',
      workingDirectory: home,
    });
    const bProject = await projects.createProject({
      name: 'B shared',
      slug: 'b-project',
      workingDirectory: home,
    });
    const membership = createProjectMembershipRuntime(
      home,
      'environment-local',
      storage,
    );
    closers.push(() => membership.close());
    // The operator shares b-project and B accepts a `contributor` invitation
    // (view, discuss, edit, execute) through the real membership owner.
    const asOperatorAuthority = {
      current: async () => ({ principal: A_REF, verifiedEmails: [] }),
      operator: async () => {},
    };
    const asBAuthority = {
      current: async () => ({ principal: B_REF, verifiedEmails: [] }),
      operator: async () => {
        throw new Error('B is not the operator');
      },
    };
    const enabled = await membership.service.enable(
      'b-project',
      bProject.id,
      asOperatorAuthority,
    );
    const { token } = await membership.service.invite(
      enabled.scope,
      {
        email: null,
        role: memberRole,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      },
      asOperatorAuthority,
    );
    await membership.service.accept(token, asBAuthority);
    const revokeB = async () => {
      const current = await membership.service.administration(
        'b-project',
        asOperatorAuthority,
      );
      const member = current.members.find(
        (entry) => entry.principal.id === B_REF.id,
      )!;
      await membership.service.changeMember(
        current.scope,
        B_REF.id,
        member.revision,
        { role: 'contributor', status: 'revoked' },
        asOperatorAuthority,
      );
    };

    // The Agents, exactly as `agent.json` stores them.
    for (const [slug, spec] of Object.entries(AGENTS)) {
      const dir = join(home, 'agents', slug);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'agent.json'), JSON.stringify(spec));
    }
    const configLoader = new ConfigLoader({ projectHomeDir: home });
    const agentService = new AgentService(
      configLoader,
      { findLayoutsUsingAgent: () => [] } as never,
      new Map(),
      new Map(),
      new Map(),
      { info() {}, warn() {}, error() {}, debug() {} },
    );

    // B's account session: authenticated only when its cookie is presented.
    const provider: DeploymentAuthenticationProvider = {
      version: DEPLOYMENT_AUTHENTICATION_VERSION,
      issuer: ISSUER,
      displayName: 'Test accounts',
      sessionCookies: ['test_account'],
      endpoints: [{ path: '/logout', methods: ['POST'], operation: 'logout' }],
      authenticate: async ({ headers }) => {
        // A provider outage: the service answers `unavailable`.
        if (headers.get('cookie')?.includes(OUTAGE_COOKIE))
          throw new Error('provider unreachable');
        return {
          kind: 'authenticated',
          session: {
            subject: 'bob',
            displayName: 'Bob',
            sessionId: 'session-bob',
            authenticatedAt: new Date(Date.now() - 1000).toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            contacts: [],
          },
        };
      },
      handle: async () => new Response(null, { status: 204 }),
    };

    const quiet = { info() {}, warn() {}, error() {}, debug() {} };
    const eventBus = new EventBus();
    const approvalRegistry = new ApprovalRegistry(quiet, { eventBus });
    // The production notification service and approval inbox, wired to the
    // registry exactly as the runtime support composition wires them.
    const notificationService = new NotificationService(eventBus, home, 60_000);
    const approvalInbox = new ApprovalInboxNotificationProvider({
      approvalRegistry,
      orchestrationService: orchestration,
    });
    notificationService.addProvider(approvalInbox);
    closers.push(
      wireApprovalInboxNotifications(
        eventBus,
        approvalInbox,
        notificationService,
        quiet,
      ),
      () => notificationService.shutdown(),
    );
    support.notifications = {
      notificationService,
      approvalInboxProvider: approvalInbox,
    };
    const app = new Hono();
    const mcpProbe = vi.fn();
    const featurePreviews = new FeaturePreviewRegistry(
      home,
      createLogger({ name: 'agent-audience-test' }),
    );
    const tasks = new TaskGraphService(home, {
      projectService: { getProject: () => bProject },
    });
    const runtimeSearch = createRuntimeSearch({
      stationId: 'environment-local',
      tasks,
      transcripts: orchestration,
    });
    closers.unshift(async () => {
      await runtimeSearch.close();
    });
    const context = deepStub({
      approvalRegistry,
      featurePreviews,
      projectMembership: membership.service,
      projectSharedTasks: membership.sharedTasks,
      deploymentAuthentication: {
        service: new DeploymentAuthenticationService(provider),
        publicOrigin: 'https://station.example.test',
      },
      localAccounts: undefined,
      applicationSessions: undefined,
      app,
      port: 4321,
      appConfig: {},
      eventBus,
      configLoader,
      mcpService: deepStub({
        listIntegrations: () => configLoader.listIntegrations(),
        getIntegration: (id: string) => configLoader.loadIntegration(id),
        probeIntegration: mcpProbe,
        getMCPToolCatalog: () => [],
      }),
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      activeAgents: new Map(),
      agentService,
      getAgentConfigurationRevision: () => 1,
      commitAgentConfigurationRead: <T>(
        _revision: number,
        read: () => Promise<T>,
      ) => read(),
      getVoltAgent: () => ({ getAgents: async () => [] }),
      applyAgentConfigurationMutation: undefined,
      getLiveAppConfig: () => ({}),
      providerService: Object.assign(new LaunchabilityRevision(), {
        listProviderConnections: () => [],
      }),
      connectionService: deepStub({
        endWith: (dispose: () => void) => {
          closers.unshift(dispose);
        },
        accountsInUse: async () => new Map<string, string | undefined>(),
        checkGatedModelConnectionIds: () => new Set<string>(),
        listRuntimeConnections: async (): Promise<AgentConnectionView[]> => [
          {
            id: engineConnectionId('claude'),
            name: 'Claude Code',
            kind: 'agent',
            type: 'claude',
            enabled: true,
            capabilities: ['agent-runtime'],
            config: { engineId: 'claude' },
            status: 'ready',
            prerequisites: [],
            setup: { state: 'ready', detected: true, configured: true },
          },
        ],
        listEngineConnectionIdentities: async () => [
          {
            id: engineConnectionId('claude'),
            engineId: 'claude',
            type: 'claude',
          },
        ],
      }),
      agentMetadataMap: new Map(),
      agentFixedTokens: new Map(),
      agentTools: new Map(),
      agentStats: new Map(),
      agentStatus: new Map(),
      memoryAdapters: new Map(),
      metricsLog: [],
      orchestrationEventStore: store,
      orchestrationService: orchestration,
      storageAdapter: storage,
      taskGraphService: tasks,
      runtimeSearch,
      projectService: projects,
      environmentSecurityService: deepStub({
        verifyCredential: knownCredential,
        authorizeCredential: knownCredential,
        verifyOperatorCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL,
        resolveGrantedScope: (credential: string) =>
          knownCredential(credential)
            ? 'orchestration:read orchestration:operate'
            : undefined,
        identifyDevice: phoneFor,
        canSharePersonalConversation: () => false,
        personalConversationOwnerIds: (id: string) => [id],
        devicePairing: deepStub({ identifyDevice: phoneFor }),
      }),
    });
    Reflect.set(context as object, 'buildRuntimeContext', () => context);
    let resolvePort!: (port: number) => void;
    const listening = new Promise<number>((resolve) => {
      resolvePort = resolve;
    });
    const server = serve(
      { fetch: app.fetch, hostname: '127.0.0.1', port: 0 },
      (info) => resolvePort((info as AddressInfo).port),
    );
    closers.unshift(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    const base = `http://127.0.0.1:${await listening}`;
    process.env.STATION_API_BASE = base;
    Reflect.set(context, 'port', Number(new URL(base).port));
    const result = configureRuntimeRoutes(
      context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
    );
    await result.kitLifecycleReady;
    return {
      base,
      revokeB,
      home,
      approvalRegistry,
      bProject,
      notificationService,
      configLoader,
      mcpProbe,
      featurePreviews,
      context,
      tasks,
      membership,
      projects,
      asOperatorAuthority,
      asBAuthority,
    };
  }

  /** A request exactly as a station-control tool in `session` makes it. */
  async function asTool(
    session: string,
    path: string,
    init?: RequestInit,
  ): Promise<{ status: number; body: any }> {
    const token = mintStationControlMcpToken(session, 'sdk-in-process').token;
    // `api()` answers the parsed body; the status is read from the refusal
    // envelope the routes answer with.
    const body = await withStationControlCallerContext(
      { token, resolve: () => null },
      () => api(path, init),
    );
    return { status: 0, body };
  }

  /** B's own request: B's account session on a non-account-bound credential. */
  async function asAccount(
    base: string,
    path: string,
    init: RequestInit = {},
    cookie = ACCOUNT_COOKIE,
  ): Promise<{ status: number; body: any; cacheControl: string | null }> {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        // Signed in on the phone: the account's person.
        authorization: `Bearer ${PHONE_CREDENTIAL}`,
        cookie,
      },
    });
    return {
      status: response.status,
      body: await response.json().catch(() => null),
      cacheControl: response.headers.get('cache-control'),
    };
  }

  async function asOperator(
    base: string,
    path: string,
    init: RequestInit = {},
  ): Promise<{ status: number; body: any }> {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
      },
    });
    return {
      status: response.status,
      body: await response.json().catch(() => null),
    };
  }

  /** The gate's answer to somebody signed in on one of the owner's devices. */
  const ownerOnly = [403, STATION_OWNER_ONLY_SIGNED_IN];

  const slugs = (body: any): string[] =>
    ((body?.data ?? []) as { slug: string }[]).map((agent) => agent.slug);

  const memberConcierge = {
    version: 'station.member-agent/v1',
    kind: 'member-agent',
    slug: 'concierge',
    name: 'Concierge',
    description: 'Answers client questions',
    project: 'b-project',
  };

  test.each(['claude', 'station'])(
    'Project admins author scoped %s agents and My access reflects current standing without promoting Station authority',
    async (engineId) => {
      const { base, bProject, revokeB, home, configLoader, mcpProbe } =
        await setup('admin');
      const access = await asAccount(base, '/api/tool-library/access');
      expect(access.status).toBe(200);
      expect(access.body.data.station.operator).toBe(false);
      expect(access.body.data.projects).toEqual([
        expect.objectContaining({
          id: bProject.id,
          role: 'admin',
          canManageAgents: true,
          canManageTools: false,
        }),
      ]);
      const catalog = await asAccount(
        base,
        '/api/tool-library/catalog?project=b-project',
      );
      expect(catalog.body.data.engines).toContainEqual({
        id: 'station',
        name: 'Station',
        engineId: 'station',
      });
      const draft = (expectedActor: string, name: string): RequestInit => ({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId: bProject.id,
          expectedActor,
          draft: {
            name,
            prompt: 'Help this Project',
            engineId,
            tools: { mcpServers: [], available: [] },
          },
        }),
      });
      const authored = '/api/tool-library/projects/b-project/agents';
      // An Agent runs on the owner's computer and account, so making one is
      // the owner's for now, a Project admin's request included.
      const atTheGate = await asAccount(
        base,
        authored,
        draft(B_REF.id, 'Project helper'),
      );
      expect([atTheGate.status, atTheGate.body]).toEqual(ownerOnly);
      expect((await asAccount(base, authored)).body.data).toEqual([]);
      // What the route behind the gate does for a Project admin.
      personGate.open = true;
      const saved = await asAccount(
        base,
        authored,
        draft(B_REF.id, 'Project helper'),
      );
      expect(saved.status).toBe(200);
      const persisted = JSON.parse(
        readFileSync(
          join(home, 'agents', saved.body.data.slug, 'agent.json'),
          'utf8',
        ),
      );
      expect(persisted.execution.approvalMode).toBe('ask');
      expect(persisted.execution.agentConnectionId).toBe(
        engineId === 'station' ? undefined : engineId,
      );
      expect(persisted.tools.browser).toBe(false);
      const listed = await asAccount(
        base,
        '/api/tool-library/projects/b-project/agents',
      );
      expect(listed.body.data).toEqual([
        expect.objectContaining({
          slug: saved.body.data.slug,
          projectId: bProject.id,
          spec: expect.objectContaining({
            name: 'Project helper',
            project: 'b-project',
            prompt: 'Help this Project',
            execution:
              engineId === 'station' ? {} : { agentConnectionId: engineId },
          }),
        }),
      ]);
      expect(
        (await asAccount(base, '/api/tool-library/projects/a-project/agents'))
          .status,
      ).toBe(403);
      await configLoader.saveIntegration('disabled-reports', {
        id: 'disabled-reports',
        kind: 'mcp',
        transport: 'stdio',
        command: 'node',
        enabled: false,
      });
      const discovery = await asAccount(
        base,
        '/api/tool-library/sources/disabled-reports/discover',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            project: 'b-project',
            projectId: bProject.id,
            expectedActor: B_REF.id,
          }),
        },
      );
      expect(discovery.status).toBe(403);
      expect(mcpProbe).not.toHaveBeenCalled();
      await revokeB();
      expect(
        (await asAccount(base, '/api/tool-library/projects/b-project/agents'))
          .status,
      ).toBe(403);
      const after = await asAccount(base, '/api/tool-library/access');
      expect(after.body.data.projects).toEqual([]);
      personGate.open = false;
      const byOwner = await asOperator(
        base,
        authored,
        draft(LOCAL_OPERATOR_PRINCIPAL_ID, 'Owner helper'),
      );
      expect(byOwner.status, JSON.stringify(byOwner.body)).toBe(200);
    },
  );

  test('a member’s account request lists only the admitted Agent, as a member view', async () => {
    const { base } = await setup();
    for (const path of ['/api/agents', '/agents']) {
      const listed = await asAccount(base, path);
      expect([path, listed.status]).toEqual([path, 200]);
      expect(listed.body.data).toEqual([memberConcierge]);
      expect(listed.cacheControl).toBe('no-store');
      // Operator configuration never reaches the member.
      expect(JSON.stringify(listed.body)).not.toMatch(
        /PRIVATE-PROMPT|private-crm/,
      );
    }
  });

  test('only the operator is told why an admitted Agent’s shared requests can’t run', async () => {
    const { base, configLoader } = await setup();
    await configLoader.updateAgent('concierge', {
      execution: {
        modelConnectionId: 'removed',
        sharedTurns: {
          version: 'station.agent-shared-turns/v1',
          mode: 'model-only',
          allowedModelIds: ['writer:7b'],
        },
      },
    });
    const operator = await asOperator(base, '/api/agents/concierge');
    expect(operator.body.data.sharedRequestsIssue).toBe('provider-missing');
    const listed = await asAccount(base, '/api/agents');
    expect(listed.body.data).toEqual([memberConcierge]);
    const detail = await asAccount(base, '/api/agents/concierge');
    expect(detail.body.data).toEqual(memberConcierge);
  });

  test('a member’s account request reads an admitted Agent; every other slug is the uniform not-found', async () => {
    const { base } = await setup();
    const detail = await asAccount(base, '/api/agents/concierge');
    expect(detail.status).toBe(200);
    expect(detail.body.data).toEqual(memberConcierge);

    const unknown = await asAccount(base, '/api/agents/no-such-agent');
    expect(unknown.status).toBe(404);
    for (const slug of HIDDEN) {
      for (const path of [
        `/api/agents/${slug}`,
        `/api/agents/${slug}/binding`,
        `/agents/${slug}/tools`,
      ]) {
        const refused = await asAccount(base, path);
        // Byte-identical to an Agent that does not exist.
        expect([path, refused.status, refused.body]).toEqual([
          path,
          unknown.status,
          unknown.body,
        ]);
        expect(refused.cacheControl).toBe('no-store');
      }
    }
  });

  test('a member’s account request cannot invoke a hidden Agent (not-found) or start a turn on an admitted one yet (R2 lands with #3277)', async () => {
    const { base } = await setup();
    const json = (body: unknown): RequestInit => ({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    for (const slug of HIDDEN) {
      const invoke = await asAccount(
        base,
        `/agents/${slug}/invoke`,
        json({ input: 'hello' }),
      );
      expect([slug, invoke.status, invoke.body?.error]).toEqual([
        slug,
        404,
        'Agent not found',
      ]);
      for (const path of [
        '/api/orchestration/chat',
        '/api/orchestration/chat/with-private-memory',
      ]) {
        const ownersOnly = path.endsWith('/with-private-memory');
        const body = json({
          target: { environment: { kind: 'current' }, agent: slug },
          message: 'hello',
          ...(ownersOnly ? { initialChatMemoryMode: 'temporary' } : {}),
        });
        if (ownersOnly) {
          const atTheGate = await asAccount(base, path, body);
          expect([atTheGate.status, atTheGate.body]).toEqual(ownerOnly);
          personGate.open = true;
        }
        const chat = await asAccount(base, path, body);
        personGate.open = false;
        expect([path, slug, chat.status, chat.body?.error]).toEqual([
          path,
          slug,
          404,
          'Agent not found',
        ]);
      }
    }
    const invokeAdmitted = await asAccount(
      base,
      '/agents/concierge/invoke',
      json({ input: 'hello' }),
    );
    expect(invokeAdmitted.status).toBe(403);
    expect(invokeAdmitted.body.code).toBe('member_agent_turns_unavailable');
    const chatAdmitted = await asAccount(
      base,
      '/api/orchestration/delegations',
      json({
        target: { environment: { kind: 'current' }, agent: 'concierge' },
        input: 'hello',
      }),
    );
    expect(chatAdmitted.status).toBe(403);
    expect(chatAdmitted.body.code).toBe('member_agent_turns_unavailable');
  });

  test('a station-control call in a session B owns lists and reads only the admitted Agent', async () => {
    await setup();
    const listed = await asTool('b-agent', '/agents');
    expect(listed.body.data).toEqual([memberConcierge]);
    const enriched = await asTool('b-agent', '/api/agents');
    expect(enriched.body.data).toEqual([memberConcierge]);
    expect(
      (await asTool('b-agent', '/api/agents/concierge')).body.data,
    ).toEqual(memberConcierge);
    const unknown = (await asTool('b-agent', '/api/agents/no-such-agent')).body;
    expect(unknown).toEqual({ success: false, error: 'Agent not found' });
    for (const slug of HIDDEN)
      expect([
        slug,
        (await asTool('b-agent', `/api/agents/${slug}`)).body,
      ]).toEqual([slug, unknown]);
  });

  test('a station-control call in a session B owns cannot dispatch to a hidden Agent', async () => {
    await setup();
    for (const slug of HIDDEN) {
      const dispatched = await asTool(
        'b-agent',
        '/api/orchestration/delegations',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            target: {
              environment: { kind: 'current' },
              agent: slug,
              workspace: { kind: 'project', projectSlug: 'b-project' },
            },
            input: 'hello',
          }),
        },
      );
      expect([slug, dispatched.body]).toEqual([
        slug,
        { success: false, error: 'Agent not found' },
      ]);
    }
  });

  test('a station-control call that acts for no principal is admitted to no Agent (fail closed)', async () => {
    await setup();
    // A verified caller whose session has no recorded owner resolves to no
    // `PrincipalRef`; the guard admits its read, and this gate lists nothing.
    expect((await asTool('ownerless-session', '/agents')).body).toEqual({
      success: true,
      data: [],
    });
    // Slice D: the raw internal token with no verified caller is refused by
    // the guard before this gate.
    expect(await api('/agents')).toMatchObject({
      success: false,
      code: 'station_control_caller_required',
    });
    // `GET /api/agents/:id` is a dispatch route the guard already refuses to
    // a caller-less request, before this gate.
    expect(await api('/api/agents/concierge')).toMatchObject({
      success: false,
      code: 'station_control_caller_required',
    });
  });

  // What a connected Station may call is decided by its own gate, closed by
  // default (`station-connection-calls.ts`). It is nobody's member, and this
  // gate must not read that as "no Agent for you": handed-over work, the Agent
  // list and chats from there would all end in "Agent not found".
  test('a connected Station reaches the routes for handed-over work and chats like the operator; a call that acts for nobody gets no Agent', async () => {
    const { base } = await setup();
    const as = async (
      credential: string,
      path: string,
      body?: unknown,
    ): Promise<{ status: number; body: any }> => {
      const response = await fetch(`${base}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          authorization: `Bearer ${credential}`,
          'content-type': 'application/json',
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return {
        status: response.status,
        body: await response.json().catch(() => null),
      };
    };
    const refusals = [
      'Agent not found',
      'member_agent_turns_unavailable',
      'member_agent_catalog_read_only',
    ];
    const target = {
      environment: { kind: 'current' },
      agent: 'concierge',
    };
    const handovers = [
      ['/api/orchestration/delegations', { target, prompt: 'hello' }],
      [
        '/api/orchestration/delegations/unknown/continue',
        { message: 'and then?' },
      ],
      ['/api/orchestration/chat', { target, message: 'hello' }],
      ['/api/orchestration/chat/unknown/continue', { message: 'and then?' }],
    ] as const;
    for (const [path, body] of handovers) {
      const sent = { ...body, clientTurnId: randomUUID() };
      const station = await as(STATION_CREDENTIAL, path, sent);
      // Whatever the route behind the gate answers, it is the route's.
      expect(
        refusals,
        `${path}: ${JSON.stringify(station.body)}`,
      ).not.toContain(station.body?.error);
      expect(refusals, path).not.toContain(station.body?.code);
      expect(station.body?.code, path).not.toBe(
        STATION_CONNECTION_REFUSED_CODE,
      );
    }
    expect(slugs((await as(STATION_CREDENTIAL, '/api/agents')).body)).toContain(
      'concierge',
    );
    expect((await as(STATION_CREDENTIAL, '/api/agents/concierge')).status).toBe(
      200,
    );

    // Nothing it isn't listed for: changing an Agent, or running it directly.
    for (const [path, body] of [
      ['/agents', { slug: 'mine', name: 'Mine' }],
      ['/agents/concierge/invoke', { input: 'hello' }],
      ['/api/orchestration/chat/with-private-memory', { target }],
    ] as const) {
      const refused = await as(STATION_CREDENTIAL, path, body);
      expect([refused.status, refused.body?.code], path).toEqual([
        403,
        STATION_CONNECTION_REFUSED_CODE,
      ]);
    }

    // A real nobody: a tool call whose session has no recorded owner.
    for (const [path, body] of handovers) {
      const nobody = await asTool('ownerless-session', path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, clientTurnId: randomUUID() }),
      });
      expect(nobody.body?.success, path).toBe(false);
      expect(
        nobody.body?.error === 'Agent not found' ||
          nobody.body?.code !== undefined,
        `${path}: ${JSON.stringify(nobody.body)}`,
      ).toBe(true);
    }
    expect((await asTool('ownerless-session', '/agents')).body.data).toEqual(
      [],
    );
  });

  test('revoking the membership hides the Agent on the next request', async () => {
    const { base, revokeB } = await setup();
    expect(slugs((await asAccount(base, '/api/agents')).body)).toEqual([
      'concierge',
    ]);
    // The audience is read from CURRENT membership for every decision.
    await revokeB();
    expect(slugs((await asAccount(base, '/api/agents')).body)).toEqual([]);
    expect((await asAccount(base, '/api/agents/concierge')).status).toBe(404);
    expect(slugs((await asTool('b-agent', '/agents')).body)).toEqual([]);
  });

  test('Agent tool review uses the signed-in person on create, edit and attach', async () => {
    const { base, configLoader } = await setup('admin');
    for (const id of ['reports', 'notes']) {
      await configLoader.saveIntegration(id, {
        id,
        kind: 'mcp',
        transport: 'stdio',
        command: 'node',
        enabled: true,
      });
    }
    const write = (body: unknown, method = 'POST') => ({
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const create = write({
      slug: 'review-helper',
      name: 'Review helper',
      prompt: 'Help review changes.',
      tools: { mcpServers: ['reports'] },
    });
    // A Project admin has no Station-wide Agent editing rights.
    expect((await asAccount(base, '/agents', create)).status).toBe(403);
    const saved = await asOperator(base, '/agents', create);
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    expect(saved.body.data.tools.askBeforeUse).toContain('mcp/reports/*');
    const path = '/agents/review-helper';
    const edited = await asOperator(
      base,
      path,
      write(
        {
          tools: { mcpServers: ['notes'] },
        },
        'PUT',
      ),
    );
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body.data.tools.askBeforeUse).toContain('mcp/notes/*');
    const attached = await asOperator(
      base,
      `${path}/tools`,
      write({ toolId: 'reports' }),
    );
    expect(attached.status, JSON.stringify(attached.body)).toBe(200);
    expect(
      (await configLoader.loadAgent('review-helper'))?.tools?.mcpServers,
    ).toEqual(['notes', 'reports']);
  });

  test('#6397: a named maintainer accepts an Agent themselves, and losing Project access holds it', async () => {
    const h = await setup();
    const root = '/api/tool-library/projects/b-project';
    const agent = `${root}/agents/concierge/stewardship`;
    const post = (
      as: typeof asOperator,
      path: string,
      actor: string,
      body: object,
      method = 'POST',
    ) =>
      as(h.base, path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: h.bProject.id,
          expectedActor: actor,
          ...body,
        }),
      });
    const operator = LOCAL_OPERATOR_PRINCIPAL_ID;

    // Off by default: nothing new starts, and reads show no maintainer.
    expect(
      (
        await post(asOperator, agent, operator, {
          action: 'claim',
          expectedRevision: 0,
        })
      ).status,
    ).toBe(403);
    await h.featurePreviews.setEnabled('task-collaboration', true);

    // B sees only the Agent the audience admits, and can change nothing.
    const seen = await asAccount(h.base, `${root}/stewardship`);
    expect(seen.status).toBe(200);
    expect(seen.body.data).toHaveLength(1);
    expect(seen.body.data[0]).toMatchObject({
      name: 'Concierge',
      stewardship: { agentId: 'concierge', may: [], canMessage: false },
    });
    expect(JSON.stringify(seen.body)).not.toMatch(/PROMPT|ops-only|activity/);
    expect(
      (
        await post(asAccount, agent, B_REF.id, {
          action: 'suspend',
          expectedRevision: 0,
        })
      ).status,
    ).toBe(403);
    // A hidden Agent and an unknown one answer the same.
    const [hidden, unknown] = await Promise.all(
      ['ops-only', 'no-such-agent'].map((slug) =>
        post(asAccount, `${root}/agents/${slug}/stewardship`, B_REF.id, {
          action: 'suspend',
          expectedRevision: 0,
        }),
      ),
    );
    expect(hidden).toEqual(unknown);

    // The operator offers it. Only B, signed in as B, can accept.
    const offered = await post(asOperator, agent, operator, {
      action: 'offer',
      to: B_REF.id,
      expectedRevision: 0,
    });
    expect(offered.status, JSON.stringify(offered.body)).toBe(200);
    expect(
      (
        await post(asOperator, agent, operator, {
          action: 'accept',
          expectedRevision: 1,
        })
      ).status,
    ).toBe(403);
    const accepted = await post(asAccount, agent, B_REF.id, {
      action: 'accept',
      expectedRevision: 1,
    });
    expect(accepted.body.data.view).toMatchObject({
      maintainer: { principalId: B_REF.id },
      may: ['offer', 'suspend'],
    });

    // The maintainer suspends it. The operator's own direct turn is refused,
    // and the catalog says why.
    expect(
      (
        await post(asAccount, agent, B_REF.id, {
          action: 'suspend',
          expectedRevision: 2,
        })
      ).status,
    ).toBe(200);
    const invoke = () =>
      asOperator(h.base, '/agents/concierge/invoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'Hello' }),
      });
    expect(await invoke()).toMatchObject({
      status: 409,
      body: { code: 'agent_held' },
    });
    const listed = await asOperator(h.base, '/api/agents');
    expect(
      listed.body.data.find(
        (row: { slug: string }) => row.slug === 'concierge',
      ),
    ).toMatchObject({
      available: false,
      unavailableReason: expect.stringContaining('suspended'),
    });
    await post(asAccount, agent, B_REF.id, {
      action: 'resume',
      expectedRevision: 3,
    });
    expect((await invoke()).body?.code).not.toBe('agent_held');

    // B leaves the Project. The Agent waits for someone to accept it.
    await h.revokeB();
    await expect
      .poll(async () => (await invoke()).body?.error)
      .toContain('new maintainer');
    const left = await asOperator(h.base, `${root}/stewardship`);
    const view = left.body.data.find(
      (row: { stewardship: { agentId: string } }) =>
        row.stewardship.agentId === 'concierge',
    ).stewardship;
    expect(view.maintainerLeftAt).toBeTruthy();
    // Turning the preview off cannot strand a hold: resume and answers stay
    // open, and the operator can always turn it back on to take over.
    const claimed = await post(asOperator, agent, operator, {
      action: 'claim',
      expectedRevision: view.revision,
    });
    expect(claimed.status, JSON.stringify(claimed.body)).toBe(200);
    expect((await invoke()).body?.code).not.toBe('agent_held');
  });

  test('#6397: a saved team names only Agents the reader may see, and only an admin changes it', async () => {
    const h = await setup();
    await h.featurePreviews.setEnabled('task-collaboration', true);
    const path = '/api/tool-library/projects/b-project/teams';
    const body = (actor: string, members: string[]) => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: h.bProject.id,
        expectedActor: actor,
        expectedRevision: 0,
        name: 'Triage',
        members: members.map((id) => ({ id, revision: 'a'.repeat(64) })),
      }),
    });
    expect(
      (await asAccount(h.base, path, body(B_REF.id, ['concierge']))).status,
    ).toBe(403);
    // An Agent owned by another Project cannot join.
    expect(
      (
        await asOperator(
          h.base,
          path,
          body(LOCAL_OPERATOR_PRINCIPAL_ID, ['concierge', 'elsewhere']),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await asOperator(
          h.base,
          path,
          body(LOCAL_OPERATOR_PRINCIPAL_ID, ['concierge', 'ops-only']),
        )
      ).status,
    ).toBe(200);
    const read = await asAccount(h.base, path);
    expect(read.body.data).toMatchObject({
      canEdit: false,
      teams: [{ name: 'Triage', hiddenMembers: 1 }],
    });
    expect(
      read.body.data.teams[0].members.map((row: { id: string }) => row.id),
    ).toEqual(['concierge']);
    expect(JSON.stringify(read.body)).not.toContain('ops-only');
  });

  // Teams and stewardship sit behind the Project's admin role: a person who
  // is the Project's admin saves a team, a contributor does not.
  test.each([
    ['admin', 200],
    ['contributor', 403],
  ] as const)(
    'a Project %s, signed in on a phone, saves a team: %s',
    async (role, status) => {
      const h = await setup(role);
      await h.featurePreviews.setEnabled('task-collaboration', true);
      const saved = await asAccount(
        h.base,
        '/api/tool-library/projects/b-project/teams',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: h.bProject.id,
            expectedActor: B_REF.id,
            expectedRevision: 0,
            name: 'Triage',
            members: [{ id: 'concierge', revision: 'a'.repeat(64) }],
          }),
        },
      );
      expect(saved.status, JSON.stringify(saved.body)).toBe(status);
    },
  );

  test('the operator’s own requests are unchanged: every Agent, through the Agent routes', async () => {
    const { base } = await setup();
    const listed = await asOperator(base, '/agents');
    // The gate did not answer: the Agent route's own catalog shape, with the
    // operator configuration a member never receives.
    expect(
      listed.body?.data?.some?.((agent: any) => agent.kind === 'member-agent'),
    ).not.toBe(true);
    const operatorTool = await asTool('a-agent', '/api/agents/ops-only');
    expect(operatorTool.body).not.toEqual({
      success: false,
      error: 'Agent not found',
    });
  });

  test('#3284 MCP prompts: a member gets the uniform not-found for a hidden Agent and no list or run on an admitted one; the operator reaches the routes', async () => {
    // Only B's own account request: no station-control tool maps to these
    // routes, so a tool call is refused before this gate.
    const { base } = await setup();
    const run = (): RequestInit => ({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        serverId: 'private-crm',
        name: 'summarize',
        arguments: {},
      }),
    });
    const unknown = await asAccount(base, '/api/agents/no-such-agent');
    expect(unknown.status).toBe(404);
    for (const slug of HIDDEN) {
      for (const [path, init] of [
        [`/agents/${slug}/mcp-prompts`, {}],
        [`/agents/${slug}/mcp-prompts/run`, run()],
      ] as const) {
        const refused = await asAccount(base, path, init);
        // Byte-identical to an Agent that does not exist.
        expect([path, refused.status, refused.body]).toEqual([
          path,
          unknown.status,
          unknown.body,
        ]);
        expect(refused.cacheControl).toBe('no-store');
      }
    }
    // An admitted Agent: the prompt list names the Agent's MCP servers, which
    // a member never receives, and running a prompt reads it with the Agent's
    // server connection to feed a turn, so both follow the member-turn rule.
    for (const [path, init] of [
      ['/agents/concierge/mcp-prompts', {}],
      ['/agents/concierge/mcp-prompts/run', run()],
    ] as const) {
      const refused = await asAccount(base, path, init);
      expect([path, refused.status, refused.body?.code]).toEqual([
        path,
        403,
        'member_agent_turns_unavailable',
      ]);
      expect(JSON.stringify(refused.body)).not.toMatch(/private-crm/);
    }
    // The operator is not gated: the prompt routes themselves answer (this
    // composition activates no Agent, so their own "not active" refusal).
    for (const [path, init] of [
      ['/agents/ops-only/mcp-prompts', {}],
      ['/agents/ops-only/mcp-prompts/run', run()],
    ] as const) {
      const reached = await asOperator(base, path, init);
      expect([path, reached.status, reached.body]).toEqual([
        path,
        404,
        { success: false, error: "Agent 'ops-only' is not active." },
      ]);
    }
  });

  test('a member’s direct tool call on an admitted Agent is refused and runs nothing; the operator’s reaches the tool', async () => {
    const h = await setup();
    // The Agent is live with one tool, so a refusal is the gate's and not
    // the route's own "not found".
    const execute = vi.fn(async () => ({
      content: [{ type: 'text', text: 'looked up' }],
    }));
    const live = h.context as unknown as {
      activeAgents: Map<string, unknown>;
      agentTools: Map<string, unknown[]>;
    };
    live.activeAgents.set('concierge', { id: 'concierge' });
    live.agentTools.set('concierge', [
      { name: 'lookup', description: 'Look up', execute },
    ]);
    const call = (): RequestInit => ({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'x' }),
    });
    const refused = await asAccount(
      h.base,
      '/agents/concierge/tools/lookup',
      call(),
    );
    expect([refused.status, refused.body?.code]).toEqual([
      403,
      'member_agent_turns_unavailable',
    ]);
    expect(execute).not.toHaveBeenCalled();
    // The same call by the operator gets past the gate to the tool, so the
    // refusal above is the member rule and not a broken route.
    const reached = await asOperator(
      h.base,
      '/agents/concierge/tools/lookup',
      call(),
    );
    expect([reached.status, reached.body]).toMatchObject([
      200,
      { success: true },
    ]);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  // The owner's own phone, signed in to an account: it is that account's
  // person, so an owner-only address is refused; signing out of the account
  // here is the way out, and the refusal says so.
  test('an owner-only address refused on the owner’s phone signed in to an account says to sign out here', async () => {
    const { base } = await setup();
    const refused = await asAccount(base, '/api/coding/files?projectSlug=b');
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({
      success: false,
      code: 'station_owner_only',
      error:
        "You're signed in to an account on this device. Sign out of it here to use Station as its owner.",
      details: { accountSignOutHelps: true },
    });
    // The same phone without the account is the owner's.
    const owner = await asAccount(
      base,
      '/api/coding/files?projectSlug=b',
      {},
      '',
    );
    expect(owner.body?.code).not.toBe('station_owner_only');
  });

  // Only the Station's owner creates a Project. A person signed in on a
  // device that isn't tied to them (here the phone with their account) reads
  // their Project list and makes none.
  test('a person lists their Projects but creates none', async () => {
    const h = await setup();
    const listed = await asAccount(h.base, '/api/projects');
    expect(listed.status).toBe(200);
    const refused = await asAccount(h.base, '/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Made by a person' }),
    });
    expect([refused.status, refused.body?.code]).toEqual([
      403,
      'station_owner_only',
    ]);
  });

  // The public device-access request answers a signed-in person exactly as
  // it answers somebody with no credential: a request the owner answers,
  // nothing more.
  test('a signed-in person gets no more from the public device-access request than somebody signed out', async () => {
    const { base } = await setup();
    const path = '/.well-known/station/v1/pairing/access-request';
    const body = JSON.stringify({ deviceName: 'Phone' });
    const init = {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body,
    };
    const signedIn = await asAccount(base, path, init);
    const anonymous = await fetch(`${base}${path}`, init);
    const anonymousBody = await anonymous.json().catch(() => null);
    const shape = (value: unknown) =>
      value && typeof value === 'object'
        ? Object.keys(value as object).sort()
        : value;
    expect(signedIn.status).not.toBe(403);
    expect([signedIn.status, shape(signedIn.body)]).toEqual([
      anonymous.status,
      shape(anonymousBody),
    ]);
  });

  const send = (method: string, body?: unknown): RequestInit => ({
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const CREATE = {
    slug: 'member-made',
    name: 'Member made',
    prompt: 'MEMBER-MADE-PROMPT',
  };
  /** Every non-turn write an Agent path accepts, addressed to `slug`. */
  const addressedMutations = (slug: string): [string, string, unknown][] => [
    ['PUT', `/agents/${slug}`, { name: 'Renamed', prompt: 'x' }],
    ['DELETE', `/agents/${slug}`, undefined],
    ['POST', `/agents/${slug}/tools`, { serverId: 'private-crm' }],
    ['PUT', `/agents/${slug}/tools/allowed`, { allowed: [] }],
    ['DELETE', `/agents/${slug}/tools/private-crm`, undefined],
    ['POST', `/agents/${slug}/workflows`, { filename: 'w.md', content: 'x' }],
    ['PUT', `/agents/${slug}/workflows/w.md`, { content: 'x' }],
    ['DELETE', `/agents/${slug}/workflows/w.md`, undefined],
  ];

  test('a member cannot create, materialize, edit or delete an Agent: 403 on the collection and admitted Agents, the uniform not-found on hidden ones', async () => {
    const { base, home } = await setup();
    const collection = [
      ['/agents', CREATE],
      ['/agents/', CREATE],
      ['/agents/materialize-engine', { engineId: 'claude' }],
    ] as const;
    // All of it is the owner's, whether the Agent is hidden, admitted or none.
    for (const [method, path, body] of [
      ...collection.map(([path, body]) => ['POST', path, body] as const),
      ...['concierge', ...HIDDEN].flatMap(addressedMutations),
    ]) {
      const refused = await asAccount(base, path, send(method, body));
      expect([method, path, refused.status, refused.body]).toEqual([
        method,
        path,
        ...ownerOnly,
      ]);
    }
    // What the Agent gate behind that one answers by itself.
    personGate.open = true;
    for (const [path, body] of collection) {
      const refused = await asAccount(base, path, send('POST', body));
      expect([path, refused.status, refused.body?.code]).toEqual([
        path,
        403,
        'member_agent_catalog_read_only',
      ]);
      expect(refused.cacheControl).toBe('no-store');
      // A station-control call B's session makes is refused too — by the
      // station-control role guard, which answers a catalog write before
      // this gate runs.
      expect([
        path,
        (await asTool('b-agent', path, send('POST', body))).body?.success,
      ]).toEqual([path, false]);
    }
    for (const [method, path, body] of addressedMutations('concierge')) {
      const refused = await asAccount(base, path, send(method, body));
      expect([method, path, refused.status, refused.body?.code]).toEqual([
        method,
        path,
        403,
        'member_agent_catalog_read_only',
      ]);
    }
    const unknown = await asAccount(base, '/api/agents/no-such-agent');
    for (const slug of HIDDEN)
      for (const [method, path, body] of addressedMutations(slug)) {
        const refused = await asAccount(base, path, send(method, body));
        expect([method, path, refused.status, refused.body]).toEqual([
          method,
          path,
          unknown.status,
          unknown.body,
        ]);
      }
    // Nothing was written: no new Agent, and the admitted one is intact.
    expect(existsSync(join(home, 'agents', 'member-made'))).toBe(false);
    expect(
      JSON.parse(
        readFileSync(join(home, 'agents', 'concierge', 'agent.json'), 'utf8'),
      ),
    ).toEqual(AGENTS.concierge);
    expect(existsSync(join(home, 'agents', 'ops-only', 'agent.json'))).toBe(
      true,
    );
  });

  test('the operator still creates and deletes Agents through the Agent route', async () => {
    const { base, home } = await setup();
    const created = await asOperator(base, '/agents', send('POST', CREATE));
    expect(created.body?.code).not.toBe('member_agent_catalog_read_only');
    expect([created.status, created.body?.success]).toEqual([201, true]);
    expect(existsSync(join(home, 'agents', 'member-made', 'agent.json'))).toBe(
      true,
    );
    const deleted = await asOperator(base, '/agents/ops-only', send('DELETE'));
    expect([deleted.status, deleted.body?.success]).toEqual([200, true]);
    expect(existsSync(join(home, 'agents', 'ops-only', 'agent.json'))).toBe(
      false,
    );
  });

  test('a member’s /api/boot carries only member views; the operator’s boot carries the operator catalog', async () => {
    const { base } = await setup();
    // It carries the Station's own settings too, so it is the owner's; the app
    // starts a member without it. Behind the gate it stays free of others'.
    const atTheGate = await asAccount(base, '/api/boot');
    expect([atTheGate.status, atTheGate.body]).toEqual(ownerOnly);
    personGate.open = true;
    const boot = await asAccount(base, '/api/boot');
    personGate.open = false;
    expect(boot.status).toBe(200);
    expect(boot.body.sections.agents).toEqual({
      data: { success: true, data: [memberConcierge] },
    });
    // A failed capabilities read would leave part of this disclosure check empty.
    expect(boot.body.sections.capabilities.data?.runtime).toEqual(
      expect.any(String),
    );
    // No hidden Agent's name, and no Agent's prompt or tools, anywhere in it.
    expect(JSON.stringify(boot.body)).not.toMatch(
      /PRIVATE-PROMPT|private-crm|Ops only|Viewers desk|Elsewhere/,
    );

    const operator = await asOperator(base, '/api/boot');
    expect(operator.status).toBe(200);
    const catalog = operator.body.sections.agents.data.data as any[];
    expect(catalog.map((agent) => agent.slug).sort()).toEqual(
      ['concierge', 'elsewhere', 'ops-only', 'viewers-desk'].sort(),
    );
    expect(catalog.some((agent) => agent.kind === 'member-agent')).toBe(false);
    const live = await asOperator(base, '/api/agents');
    expect(live.status).toBe(200);
    const unavailable = catalog.find((agent) => agent.slug === 'ops-only');
    expect(unavailable).toMatchObject({
      available: false,
      unavailableReason: expect.any(String),
    });
    expect(unavailable).toEqual(
      live.body.data.find(
        (agent: { slug: string }) => agent.slug === 'ops-only',
      ),
    );
  });

  test('a member’s /api/boot carries the member Project catalogue that GET /api/projects gives it; the operator’s boot is unchanged', async () => {
    const { base, home, bProject } = await setup();
    const listed = await asAccount(base, '/api/projects');
    expect(listed.status).toBe(200);
    const memberB = {
      version: 'station.member-project/v1',
      kind: 'member-project',
      id: bProject.id,
      slug: 'b-project',
      name: 'B shared',
      actions: ['view'],
    };
    expect(listed.body.data).toEqual([memberB]);

    // Closed at the gate (the test above); this is what is behind it.
    personGate.open = true;
    const boot = await asAccount(base, '/api/boot');
    personGate.open = false;
    expect(boot.status).toBe(200);
    expect(boot.body.sections.projects).toEqual({
      data: { success: true, data: [memberB] },
    });
    // The other Project, and every field the member view excludes (local
    // paths, model, knowledge and layout metadata), appear nowhere.
    const projectsSection = JSON.stringify(boot.body.sections.projects);
    expect(projectsSection).not.toMatch(
      /workingDirectory|layoutCount|hasKnowledge|defaultModel|defaultProviderId|knowledgeNamespaces/,
    );
    expect(projectsSection).not.toContain(home);
    expect(JSON.stringify(boot.body)).not.toMatch(/A private|"a-project"/);

    const operator = await asOperator(base, '/api/boot');
    const operatorProjects = operator.body.sections.projects.data.data as any[];
    expect(operatorProjects.map((project) => project.slug).sort()).toEqual([
      'a-project',
      'b-project',
    ]);
    expect(
      operatorProjects.every((project) => project.workingDirectory === home),
    ).toBe(true);
  });

  // Deleting a Project takes several steps, its members last. When one before
  // that has to be tried again, they stay on record for as long as that takes.
  test('a deleted Project hides nothing else from its members while it is cleaned up', async () => {
    const { base, tasks, membership, projects, ...as } = await setup();
    const harbor = await projects.createProject({
      name: 'Harbor',
      slug: 'harbor',
    });
    const { scope } = await membership.service.enable(
      'harbor',
      harbor.id,
      as.asOperatorAuthority,
    );
    const { token } = await membership.service.invite(
      scope,
      {
        email: null,
        role: 'contributor',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      },
      as.asOperatorAuthority,
    );
    await membership.service.accept(token, as.asBAuthority);
    const task = await tasks.createTask({
      projectId: harbor.id,
      title: 'Paint the winter buoys',
    });
    membership.sharedTasks.share({
      scope,
      taskId: task.id,
      taskCreatedAt: task.createdAt,
      sharedBy: A_REF.id,
    });
    // Closed at the gate for a member; this is what is behind it.
    const behindTheGate = async (path: string) => {
      personGate.open = true;
      try {
        return await asAccount(base, path);
      } finally {
        personGate.open = false;
      }
    };
    const pages = async () => {
      const answers = {
        projects: await asAccount(base, '/api/projects'),
        boot: await behindTheGate('/api/boot'),
        inbox: await behindTheGate('/api/attention'),
        project: await asAccount(base, '/api/projects/harbor'),
        search: await asAccount(base, '/api/search', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            version: UNIFIED_SEARCH_V1,
            query: 'winter',
            filters: { kinds: ['task'] },
          }),
        }),
      };
      expect(
        Object.entries(answers).map(([page, { status }]) => [page, status]),
      ).toEqual(Object.keys(answers).map((page) => [page, 200]));
      return Object.fromEntries(
        Object.entries(answers).map(([page, { body }]) => [
          page,
          JSON.stringify(body),
        ]),
      );
    };
    const before = await pages();
    expect(before.projects).toContain('B shared');
    expect(before.boot).toContain('B shared');

    // The step that forgets the members doesn't run: one before it hangs.
    vi.spyOn(membership.service, 'deleteProject').mockReturnValue(false);
    const deleted = await asOperator(base, '/api/projects/b-project', {
      method: 'DELETE',
    });
    // A refusal says why.
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    expect(deleted.body.success).toBe(true);
    expect(
      membership.service
        .admissionsForResolvedPrincipal(B_REF.id)
        .map(({ scope: { localProjectSlug } }) => localProjectSlug)
        .sort(),
    ).toEqual(['b-project', 'harbor']);

    const after = await pages();
    // Agents are a list of their own: one of that Project still names it.
    const { agents: _agents, ...sections } = JSON.parse(after.boot!).sections;
    for (const [page, text] of Object.entries({
      ...after,
      boot: JSON.stringify(sections),
    }))
      expect(text, page).not.toMatch(/b-project|B shared/);
    for (const page of ['projects', 'boot', 'project'])
      expect(after[page], page).toContain('Harbor');
    expect(after.search).toContain('Paint the winter buoys');
  });

  test('no board outside Projects is a member’s to read or change, their own chat’s included; the operator’s calls pass', async () => {
    const { base, tasks } = await setup('viewer', true);
    const task = await tasks.createTask({
      projectId: 'b-project',
      title: 'Shared plan',
    });
    const pin = (reference: object) =>
      send('POST', {
        reference,
        name: 'note',
        block: { type: 'card', title: 'Note', body: 'Kept' },
      });
    const boards = {
      'the owner’s chat': { kind: 'session', id: 'a-agent' },
      'their own chat': { kind: 'session', id: 'b-agent' },
      'a Task they only view': {
        kind: 'task',
        id: task.id,
        projectId: task.projectId,
      },
    };
    const statuses: Record<string, number[]> = {};
    for (const [name, reference] of Object.entries(boards)) {
      const query = new URLSearchParams(reference as Record<string, string>);
      statuses[name] = [
        (await asAccount(base, `/api/board?${query}`)).status,
        (await asAccount(base, '/api/board/pin', pin(reference))).status,
        (await asOperator(base, '/api/board/pin', pin(reference))).status,
      ];
    }
    expect(statuses).toEqual({
      'the owner’s chat': [403, 403, 200],
      'their own chat': [403, 403, 200],
      'a Task they only view': [403, 403, 200],
    });
  });

  test('a member cannot answer a pending approval through the registry route or a respond command; the operator still can', async () => {
    const { base, approvalRegistry } = await setup();
    const pending = approvalRegistry.register('operator-approval', 60_000);
    // The route answers a member exactly as for an approval that does not
    // exist: this one names no chat, so it is the Station owner's alone.
    const refused = await asAccount(
      base,
      '/tool-approval/operator-approval',
      send('POST', { approved: true }),
    );
    const unknown = await asAccount(
      base,
      '/tool-approval/no-such-approval',
      send('POST', { approved: true }),
    );
    expect([refused.status, refused.body]).toEqual([
      404,
      { success: false, error: 'Approval request not found' },
    ]);
    expect([unknown.status, unknown.body]).toEqual([
      refused.status,
      refused.body,
    ]);
    const command = await asAccount(
      base,
      '/api/orchestration/commands',
      send('POST', {
        type: 'respondToRequest',
        threadId: 'a-agent',
        requestId: 'r1',
        decision: 'accept',
      }),
    );
    expect([command.status, command.body?.code]).toEqual([
      403,
      'member_agent_turns_unavailable',
    ]);
    // The operator's tool call is still waiting on the operator.
    expect(approvalRegistry.has('operator-approval')).toBe(true);
    // Any other command is not an approval answer and keeps its own rules.
    const other = await asAccount(
      base,
      '/api/orchestration/commands',
      send('POST', { type: 'interruptTurn', threadId: 'a-agent' }),
    );
    expect(other.body?.code).not.toBe('member_agent_turns_unavailable');

    const answered = await asOperator(
      base,
      '/tool-approval/operator-approval',
      send('POST', { approved: true }),
    );
    expect([answered.status, answered.body]).toEqual([200, { success: true }]);
    await expect(pending).resolves.toBe(true);
  });

  // The operator's own proof is the operator, whatever account is signed in
  // alongside; an account signed in on a phone is that account's person.
  test('the owner at the computer with an account signed in answers an approval; a guest’s account on the owner’s phone cannot', async () => {
    const { base, approvalRegistry } = await setup();
    const pending = approvalRegistry.register('owner-approval', 60_000);
    const guest = await asAccount(
      base,
      '/tool-approval/owner-approval',
      send('POST', { approved: true }),
    );
    expect(guest.status).toBe(404);
    expect(approvalRegistry.has('owner-approval')).toBe(true);
    const owner = await fetch(`${base}/tool-approval/owner-approval`, {
      ...send('POST', { approved: true }),
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
        cookie: ACCOUNT_COOKIE,
      },
    });
    expect(owner.status, await owner.clone().text()).toBe(200);
    await expect(pending).resolves.toBe(true);
  });

  test('notifications: a member acts on and dismisses ordinary rows, is refused a live approval, and bulk clear keeps it; the operator is unchanged', async () => {
    const { base, approvalRegistry, notificationService } = await setup();
    const ordinary = (title: string) =>
      notificationService.schedule('test-source', {
        category: 'activity',
        title,
        actions: [{ id: 'ack', label: 'Acknowledge' }],
      });
    const rows = async () =>
      Object.fromEntries(
        (await notificationService.list()).map((row) => [row.title, row]),
      );
    // A live approval, opened by the registry and carded by the inbox.
    void approvalRegistry.register('live-approval', 60_000);
    await expect
      .poll(async () => (await rows())['Approval needed']?.status)
      .toBe('delivered');
    const approval = (await rows())['Approval needed']!;
    const [acted, dismissed] = [
      await ordinary('Ordinary to act on'),
      await ordinary('Ordinary to dismiss'),
    ];

    // The Station's notifications are the owner's; a member has their
    // mentions. Nothing changes at the gate.
    for (const [method, path] of [
      ['POST', `/notifications/${acted.id}/action/ack`],
      ['DELETE', `/notifications/${dismissed.id}`],
      ['POST', `/notifications/${approval.id}/action/accept`],
      ['DELETE', `/notifications/${approval.id}`],
      ['DELETE', '/notifications'],
    ] as const) {
      const refused = await asAccount(base, path, send(method));
      expect([path, refused.status, refused.body]).toEqual([
        path,
        ...ownerOnly,
      ]);
    }
    expect(Object.keys(await rows()).sort()).toEqual([
      'Approval needed',
      'Ordinary to act on',
      'Ordinary to dismiss',
    ]);

    // What the routes behind the gate decide by themselves.
    personGate.open = true;
    const action = await asAccount(
      base,
      `/notifications/${acted.id}/action/ack`,
      send('POST'),
    );
    expect([action.status, action.body]).toEqual([200, { success: true }]);
    const dismiss = await asAccount(
      base,
      `/notifications/${dismissed.id}`,
      send('DELETE'),
    );
    expect([dismiss.status, dismiss.body]).toEqual([200, { success: true }]);

    for (const [method, path] of [
      ['POST', `/notifications/${approval.id}/action/accept`],
      ['DELETE', `/notifications/${approval.id}`],
    ] as const) {
      const refused = await asAccount(base, path, send(method));
      expect([method, refused.status, refused.body?.code]).toEqual([
        method,
        403,
        'member_agent_turns_unavailable',
      ]);
    }
    expect(approvalRegistry.has('live-approval')).toBe(true);

    // Bulk clear: ordinary rows go, the live approval stays.
    await ordinary('Ordinary to bulk clear');
    expect(Object.keys(await rows())).toContain('Ordinary to bulk clear');
    const cleared = await asAccount(base, '/notifications', send('DELETE'));
    expect([cleared.status, cleared.body]).toEqual([200, { success: true }]);
    const after = await rows();
    // Clearing removes a row from the store.
    expect(Object.keys(after)).not.toContain('Ordinary to bulk clear');
    expect(after['Approval needed']?.status).toBe('delivered');
    expect(approvalRegistry.has('live-approval')).toBe(true);

    personGate.open = false;
    // The operator still answers it through the inbox.
    const answered = await asOperator(
      base,
      `/notifications/${approval.id}/action/accept`,
      send('POST'),
    );
    expect([answered.status, answered.body]).toEqual([200, { success: true }]);
    expect(approvalRegistry.has('live-approval')).toBe(false);
  });

  test('a Project member cannot obtain Inbox reply or approval controls before sending anything', async () => {
    const { base } = await setup();
    for (const resource of ['input-requests', 'requests']) {
      const read = await asAccount(
        base,
        `/api/orchestration/sessions/fixture-thread/${resource}/fixture-request?eventId=fixture-event`,
      );
      expect(read.status).toBe(403);
      expect(read.body?.code).toBe('member_agent_turns_unavailable');
    }
  });

  test('an account whose authentication is unavailable is refused before boot or the Agent list answers', async () => {
    const { base } = await setup();
    // The deployment-authentication boundary answers a provider outage
    // itself, so neither surface ever sees an undecided caller from it.
    for (const path of ['/api/boot', '/api/agents'])
      expect([
        path,
        (await asAccount(base, path, {}, OUTAGE_COOKIE)).status,
      ]).toEqual([path, 503]);
  });
});

describe('agentCatalogForCaller: an undecided caller is an error for boot, an empty list for GET /api/agents (#3276)', () => {
  const deps = {
    // What the runtime composition answers when resolving the caller threw.
    caller: async () => ({ kind: 'none', unresolved: true }) as const,
    listAgents: async () => [
      {
        slug: 'concierge',
        name: 'Concierge',
        project: 'b-project',
        audience: AGENTS.concierge.audience,
      },
    ],
    holdReason: () => undefined,
  };

  test('boot’s catalog read rejects, so the section reports an error', async () => {
    const app = new Hono();
    app.get('/catalog', async (c) =>
      c.json(await agentCatalogForCaller(deps, c)),
    );
    expect((await app.request('/catalog')).status).toBe(500);
    await expect(agentCatalogForCaller(deps, {} as never)).rejects.toThrow(
      'could not be resolved',
    );
  });

  test('the gate’s own list still answers an empty list', async () => {
    const app = new Hono();
    installAgentAudienceGate(app as never, deps);
    const listed = await app.request('/api/agents');
    expect([listed.status, await listed.json()]).toEqual([
      200,
      { success: true, data: [] },
    ]);
  });
});
