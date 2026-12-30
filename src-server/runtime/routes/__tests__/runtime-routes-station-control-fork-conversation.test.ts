/**
 * `fork_conversation` at the REAL boundary: `configureRuntimeRoutes` with the
 * real runtime auth boundary, the real station-control guard, caller and
 * scope derivation over REAL session records (a real `EventStore` +
 * `OrchestrationService`), the real fork route and the real station-control
 * MCP server with really minted per-session tokens.
 *
 * Sessions (owner A, the Station operator, unless noted); each has a stored
 * conversation of the same id with one completed assistant turn:
 *  - Project 1: `a-caller`, `a-peer`;
 *  - Project 2: `a-other`;
 *  - the global space: `g-caller`;
 *  - `carol-p1`: Project 1, owned by another person.
 */
import { realpathSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { STATION_DEFAULT_ORCHESTRATION_TOOLS } from '@kontourai/station-contracts/agent';
import { CLIENT_ORIGIN_HEADER } from '@kontourai/station-contracts/client-origin';
import { STATION_SESSION_TOOLS_METADATA_KEY } from '@kontourai/station-contracts/provider';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { keyedTurnRequest } from '../../../__test-utils__/turn-admission-fixture.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ensureStationHomeSchemaSync } from '../../../domain/home-schema-gate.js';
import { __resetStationServerSelfAttestationForTests } from '../../../security/station-server-scope.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { SESSION_LOCAL_PROJECT_ID_METADATA_KEY } from '../../../services/orchestration/session-project-identity.js';
import { ProjectManifestStore } from '../../../services/projects/project-manifest-store.js';
import { ProjectService } from '../../../services/projects/project-service.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import { createRuntimeSearch } from '../../../services/search/runtime-search.js';
import {
  createSelectedStationControlMcpServer,
  createStationControlMcpServer,
} from '../../../tools/station-control-mcp-server.js';
import {
  __resetStationControlStdioEntryForTests,
  controlRequestOptions,
  type StationControlCaller,
  stationControlCallerPrincipal,
  withStationControlCallerContext,
} from '../../../tools/station-control-shared.js';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpToken,
  type StationControlMcpTokenChannel,
} from '../../mcp/station-control-mcp-token.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';

vi.mock('../runtime-route-support.js', () => {
  const stub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: () => ({
      schedulerService: stub,
      notificationService: stub,
      attentionProjection: stub,
      webPushService: stub,
      webPushEnabled: false,
    }),
    createRuntimeSystemRouteDeps: () => stub,
  };
});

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

const OPERATOR_CREDENTIAL = 'test-only-operator-credential-fork';
const A = LOCAL_OPERATOR_PRINCIPAL_ID;
const CAROL = 'human:tailscale-serve:carol';
const AGENT = 'codex-agent';
const makeTempDir = trackTempDirs();
const BASE_TIME = Date.parse('2026-10-28T10:00:00.000Z');

type Caller = { session: string; channel: StationControlMcpTokenChannel };
const ASSURANCE = {
  'sdk-in-process': 'bound',
  'http-header-token': 'delegated-custody',
  'url-token': 'bearer-exposed',
} as const;
const bound = (session: string): Caller => ({
  session,
  channel: 'sdk-in-process',
});
const delegated = (session: string): Caller => ({
  session,
  channel: 'http-header-token',
});
const bearer = (session: string): Caller => ({
  session,
  channel: 'url-token',
});

const OWNER: Record<string, string> = {
  'a-caller': A,
  'a-peer': A,
  'a-other': A,
  'g-caller': A,
  'carol-p1': CAROL,
  'a-default': A,
  'a-default-task': A,
  'a-caller-task': A,
};

describe('station-control fork_conversation', () => {
  const closers: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    __resetStationControlMcpTokensForTests();
    __resetStationControlStdioEntryForTests();
    delete process.env.STATION_API_BASE;
    for (const close of closers.splice(0)) await close();
  });

  async function setup(
    options: { realFeaturePreviews?: boolean; holdMs?: number } = {},
  ) {
    __resetStationServerSelfAttestationForTests();
    // The home-schema gate refuses a home that is not canonical (a macOS
    // temp dir is `/var`, really `/private/var`).
    const home = realpathSync(makeTempDir('station-control-fork-'));
    // Boot stamps the home's schema; the fork's Agent lookup reads the
    // registry, which refuses an unstamped home.
    ensureStationHomeSchemaSync(home);
    const storage = new FileStorageAdapter(home);
    const projects = new ProjectService(
      storage,
      new ProjectManifestStore(home, storage),
    );
    const p1 = await projects.createProject({ name: 'One', slug: 'project-1' });
    const p2 = await projects.createProject({ name: 'Two', slug: 'project-2' });

    const store = new EventStore(join(home, 'orchestration.sqlite'));
    let tick = 0;
    const at = () => new Date(BASE_TIME + tick++ * 1000).toISOString();
    const files = new FileMemoryAdapter({ projectHomeDir: home });

    const startSession = async (
      threadId: string,
      owner: string,
      project: { id: string; slug: string } | undefined,
      extra: Record<string, unknown> = {},
    ) => {
      store.appendEvent({
        eventId: `${threadId}:start`,
        threadId,
        sessionId: threadId,
        provider: 'codex',
        method: 'session.started',
        createdAt: at(),
        metadata: {
          userId: owner,
          agentSlug: AGENT,
          ...extra,
          ...(project
            ? {
                [SESSION_LOCAL_PROJECT_ID_METADATA_KEY]: project.id,
                projectSlug: project.slug,
              }
            : {}),
        },
      } as never);
      store.upsertSession({
        threadId,
        provider: 'codex',
        status: 'ready',
        createdAt: at(),
        updatedAt: at(),
      } as never);
      // The stored conversation the fork reads: one completed turn.
      await files.createConversation({
        id: threadId,
        resourceId: AGENT,
        userId: owner,
        title: `Conversation ${threadId}`,
        metadata: project ? { projectSlug: project.slug } : {},
      });
      await files.addMessages(
        [
          {
            id: `${threadId}-user`,
            role: 'user',
            parts: [{ type: 'text', text: `Question in ${threadId}` }],
          },
          {
            id: `${threadId}-answer`,
            role: 'assistant',
            parts: [{ type: 'text', text: `Answer in ${threadId}` }],
            metadata: { turnId: `${threadId}-turn`, answerEligible: true },
          },
        ],
        owner,
        threadId,
      );
    };

    await startSession('a-caller', A, p1);
    await startSession('a-peer', A, p1);
    await startSession('a-other', A, p2);
    await startSession('g-caller', A, undefined);
    await startSession('carol-p1', CAROL, p1);
    // #6067: a person's own chat whose start recorded the default tools.
    await startSession('a-default', A, p1, {
      [STATION_SESSION_TOOLS_METADATA_KEY]: {
        version: 1,
        tools: 'orchestration',
      },
    });
    // A task that chat delegated, and one another chat delegated.
    await startSession('a-default-task', A, p1, {
      delegation: { parentSessionId: 'a-default', depth: 1 },
    });
    await startSession('a-caller-task', A, p1, {
      delegation: { parentSessionId: 'a-caller', depth: 1 },
    });

    const orchestration = new OrchestrationService({
      eventStore: store,
      adoptionLedger: store.createAdoptionLedger(),
      eventBus: new EventBus(),
      adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
      logger: { debug() {}, warn() {} },
      // A tool call waits this long for the person before it is told to wait.
      defaultToolsTargetHoldMs: options.holdMs ?? 50,
    } as never);
    orchestration.initialize();
    const taskGraph = new TaskGraphService(home, {
      projectService: { getProject: () => p1 },
    });
    const runtimeSearch = createRuntimeSearch({
      stationId: '66666666-6666-4666-8666-666666666666',
      tasks: taskGraph,
      transcripts: orchestration,
    });
    closers.push(async () => {
      await runtimeSearch.close();
      try {
        await orchestration.shutdown();
      } catch (error) {
        // Tolerated as in the Project activity suite (#3266).
        const causes =
          error instanceof AggregateError ? (error.errors as unknown[]) : [];
        if (
          causes.length === 0 ||
          !causes.every(
            (cause) =>
              cause instanceof Error &&
              cause.message.includes(
                'Transcript reader retirement is still pending',
              ),
          )
        )
          throw error;
      }
      await expect
        .poll(() => store.close().kind, { timeout: 15_000 })
        .toBe('closed');
    });
    await awaitSessionAttachmentSettled(orchestration);

    const app = new Hono();
    // The real registry on request, so a preview's own choice gates its
    // route; otherwise every preview is the inert stub below.
    const featurePreviews = options.realFeaturePreviews
      ? new FeaturePreviewRegistry(home, {
          info() {},
          error() {},
        } as never)
      : undefined;
    const context = deepStub({
      ...(featurePreviews ? { featurePreviews } : {}),
      // RD-7: every person is held to Project roles. This suite's other
      // person stands where main put a person who is not an account: a
      // member of every Project, with every action but approve.
      projectMembership: deepStub({
        admissionsForResolvedPrincipal: (principalId: string) =>
          principalId === CAROL
            ? projects
                .listProjects()
                .map((project) => project.id)
                .map((localProjectId) => ({
                  scope: { localProjectId, localProjectSlug: localProjectId },
                  member: {
                    status: 'active',
                    actions: [
                      'view',
                      'discuss',
                      'edit',
                      'execute',
                      'manage-members',
                      'manage-extensions',
                      'manage-layouts',
                      'manage-compute',
                    ],
                  },
                }))
            : [],
        activeMemberPrincipalIds: () => [CAROL],
      }),
      projectSharedTasks: undefined,
      deploymentAuthentication: undefined,
      localAccounts: undefined,
      applicationSessions: undefined,
      app,
      port: 4321,
      appConfig: {},
      eventBus: new EventBus(),
      configLoader: {
        getProjectHomeDir: () => home,
        loadAppConfig: () => ({}),
        // The one Agent of this fixture, as the delegation rules read it.
        loadAgent: async (slug: string) => {
          if (slug !== AGENT) throw new Error(`Agent '${slug}' not found`);
          return { name: 'Codex agent' };
        },
      },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      activeAgents: new Map(),
      agentService: {
        listAgents: async () => [{ slug: AGENT, name: 'Codex agent' }],
      },
      agentMetadataMap: new Map(),
      agentFixedTokens: new Map(),
      agentTools: new Map(),
      agentStats: new Map(),
      agentStatus: new Map(),
      memoryAdapters: new Map([
        ['default', files],
        [AGENT, files],
      ]),
      createMemoryAdapter: () => files,
      metricsLog: [],
      monitoringEvents: [],
      orchestrationEventStore: store,
      orchestrationService: orchestration,
      runtimeSearch,
      storageAdapter: storage,
      taskGraphService: taskGraph,
      projectService: projects,
      environmentSecurityService: deepStub({
        verifyCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL,
        authorizeCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL,
        verifyOperatorCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL,
        resolveGrantedScope: (credential: string) =>
          credential === OPERATOR_CREDENTIAL
            ? 'orchestration:read orchestration:operate'
            : undefined,
        identifyDevice: () => undefined,
        canSharePersonalConversation: () => false,
        personalConversationOwnerIds: (id: string) => [id],
        devicePairing: deepStub({ listDevices: () => [] }),
      }),
    });
    Reflect.set(context as object, 'buildRuntimeContext', () => context);
    const result = configureRuntimeRoutes(
      context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
    );
    await result.kitLifecycleReady;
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
    const realFetch = globalThis.fetch;

    const mcp = createStationControlMcpServer();
    const sent: any[] = [];
    const transport: any = {
      start: async () => {},
      close: async () => {},
      send: async (message: unknown) => {
        sent.push(message);
      },
    };
    await mcp.connect(transport);
    let nextId = 1;
    const rpc = async (method: string, params: object): Promise<any> => {
      nextId += 1;
      const id = nextId;
      setImmediate(() =>
        transport.onmessage({ jsonrpc: '2.0', id, method, params }),
      );
      for (let i = 0; i < 1_000; i += 1) {
        const found = sent.find((message) => message.id === id);
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`no response for ${method}`);
    };
    await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'engine', version: '1' },
    });
    closers.unshift(() => mcp.close());

    /** A station-control tool call, as the engine's MCP client makes it. */
    const fork = (caller: Caller, args: Record<string, unknown>) =>
      callTool(caller, 'fork_conversation', { agent: AGENT, ...args });
    /**
     * #6067: the same call from a session whose credential is held to the
     * default orchestration set, through the server that credential builds
     * (only the tools it names), as `station-control-mcp-route.ts` does.
     */
    async function forkHeldToDefaultSet(
      caller: Caller,
      args: Record<string, unknown>,
    ) {
      const tools = [...STATION_DEFAULT_ORCHESTRATION_TOOLS];
      const held = createSelectedStationControlMcpServer(
        tools,
        undefined,
        'station-control',
        ASSURANCE[caller.channel],
      );
      const out: any[] = [];
      const wire: any = {
        start: async () => {},
        close: async () => {},
        send: async (message: unknown) => {
          out.push(message);
        },
      };
      await held.connect(wire);
      closers.unshift(() => held.close());
      const ask = async (id: number, method: string, params: object) => {
        setImmediate(() =>
          wire.onmessage({ jsonrpc: '2.0', id, method, params }),
        );
        for (let i = 0; i < 1_000; i += 1) {
          const found = out.find((message) => message.id === id);
          if (found) return found;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error(`no response for ${method}`);
      };
      await ask(1, 'initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'engine', version: '1' },
      });
      const response = await withStationControlCallerContext(
        verifiedCaller(caller, tools),
        () =>
          ask(2, 'tools/call', {
            name: 'fork_conversation',
            arguments: { agent: AGENT, ...args },
          }),
      );
      const text = response.result?.content?.[0]?.text as string | undefined;
      return {
        isError: response.result?.isError === true,
        body: text === undefined ? undefined : (JSON.parse(text) as any),
      };
    }
    /** The caller as Station verified it, with the token it presents. */
    function verifiedCaller(caller: Caller, allowedTools?: readonly string[]) {
      const { token } = mintStationControlMcpToken(
        caller.session,
        caller.channel,
        undefined,
        undefined,
        allowedTools,
      );
      const owner = OWNER[caller.session];
      const verified: StationControlCaller = owner
        ? {
            sessionId: caller.session,
            assurance: ASSURANCE[caller.channel],
            principal: stationControlCallerPrincipal(owner, 'session-owner'),
          }
        : { sessionId: caller.session, assurance: ASSURANCE[caller.channel] };
      return { token, resolve: () => verified };
    }

    /**
     * A fork POSTed to the real route with the agent's own credential: the
     * request headers the control tool sends (`controlRequestOptions`), in the
     * caller's context. The tool's schema has no `relation`, so only a request
     * made this way can carry the marker through the agent ingress.
     */
    function agentForkOverHttp(
      caller: Caller,
      source: string,
      body: Record<string, unknown>,
    ) {
      return withStationControlCallerContext(
        verifiedCaller(caller),
        async () => {
          const response = await realFetch(
            `${base}/agents/${AGENT}/conversations/${source}/fork`,
            {
              method: 'POST',
              headers: {
                ...controlRequestOptions().headers,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ targetAgent: AGENT, ...body }),
            },
          );
          return {
            status: response.status,
            body: (await response.json()) as any,
          };
        },
      );
    }
    async function callTool(
      caller: Caller,
      name: string,
      args: Record<string, unknown>,
    ): Promise<{ isError: boolean; body: any }> {
      const response = await withStationControlCallerContext(
        verifiedCaller(caller),
        () => rpc('tools/call', { name, arguments: args }),
      );
      const text = response.result?.content?.[0]?.text as string | undefined;
      let body: unknown = text;
      try {
        body = text === undefined ? undefined : JSON.parse(text);
      } catch {
        // A validation refusal is plain text.
      }
      return { isError: response.result?.isError === true, body };
    }

    /** The person's own fork, through the same route with the operator's credential. */
    async function personFork(source: string, body: Record<string, unknown>) {
      const response = await realFetch(
        `${base}/agents/${AGENT}/conversations/${source}/fork`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ targetAgent: AGENT, ...body }),
        },
      );
      return { status: response.status, body: (await response.json()) as any };
    }

    /** Forks Station recorded from a source conversation. */
    const forksOf = (source: string) =>
      store.readConversationForkProvenance(source).forkedTo.length;

    /**
     * An answer to a request, POSTed to the real `/commands` route with the
     * headers given: who is answering is the route's own derivation.
     */
    async function answerOverHttp(
      headers: Record<string, string>,
      threadId: string,
      requestId: string,
      decision: 'accept' | 'decline',
    ) {
      const response = await realFetch(`${base}/api/orchestration/commands`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(
          keyedTurnRequest({
            type: 'respondToRequest',
            threadId,
            requestId,
            decision,
          }),
        ),
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
      };
      return { status: response.status, error: body.error, code: body.code };
    }
    /** The open default-tools questions of a chat. */
    const openQuestions = (threadId: string) =>
      store
        .listUnresolvedRequestEvents(threadId)
        .map((stored) => stored.payload as any)
        .filter((event) => event.approvalOrigin === 'default-tools-target');
    /** Headers of a Station Control tool call from `caller`. */
    const toolHeaders = (caller: Caller) =>
      withStationControlCallerContext(verifiedCaller(caller), () => ({
        ...(controlRequestOptions().headers as Record<string, string>),
      }));

    /**
     * `settle_conversation` as the tool sends it: a PUT to the real work
     * state route with the caller's own credential.
     */
    async function settleOverHttp(
      caller: Caller,
      conversationId: string,
      settled = true,
    ) {
      const response = await realFetch(
        `${base}/api/conversations/${conversationId}/work-state`,
        {
          method: 'PUT',
          headers: {
            ...toolHeaders(caller),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ settled }),
        },
      );
      const body = (await response.json().catch(() => ({}))) as {
        code?: string;
        reason?: string;
      };
      return response.status === 200
        ? 'settled'
        : `${response.status} ${body.code ?? ''}${body.reason ? `:${body.reason}` : ''}`;
    }

    /** A raw request to the mounted runtime with the headers given. */
    const rawRequest = async (
      method: string,
      path: string,
      headers: Record<string, string>,
      body: unknown,
    ) => {
      const response = await realFetch(`${base}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      const parsed = (await response.json().catch(() => ({}))) as {
        code?: string;
      };
      return `${response.status} ${parsed.code ?? ''}`.trim();
    };

    return {
      rawRequest,
      callTool,
      settleOverHttp,
      fork,
      forkHeldToDefaultSet,
      personFork,
      forksOf,
      agentForkOverHttp,
      answerOverHttp,
      openQuestions,
      toolHeaders,
      store,
      featurePreviews,
      orchestration,
    };
  }

  test('every caller kind forks a conversation in its own Project, into its own Project', async () => {
    const { fork, forksOf } = await setup();
    for (const [index, kind] of [bound, delegated, bearer].entries()) {
      const made = await fork(kind('a-caller'), {
        conversationId: 'a-peer',
        idempotencyKey: `same-project-${index}`,
      });
      expect([index, made.body?.success], JSON.stringify(made.body)).toEqual([
        index,
        true,
      ]);
      expect(made.body.data.conversationId).not.toBe('a-peer');
      expect(made.body.data.branchPointTurnId).toBe('a-peer-turn');
      expect(forksOf('a-peer')).toBe(index + 1);
    }
  });

  test("a caller that is not a bound operator cannot fork another Project's or another person's conversation, and nothing is written", async () => {
    const { fork, forksOf } = await setup();
    for (const kind of [delegated, bearer]) {
      const otherProject = await fork(kind('a-caller'), {
        conversationId: 'a-other',
      });
      expect(
        otherProject.body,
        JSON.stringify(otherProject.body),
      ).toMatchObject({
        success: false,
        code: 'station_control_out_of_scope',
      });
      const fromGlobal = await fork(kind('g-caller'), {
        conversationId: 'a-peer',
      });
      expect(fromGlobal.body, JSON.stringify(fromGlobal.body)).toMatchObject({
        success: false,
        code: 'station_control_out_of_scope',
      });
      // Into the caller's OWN Project, so only the source rule stands between
      // another scope's transcript and a copy of it here.
      for (const source of ['a-other', 'g-caller']) {
        const copied = await fork(kind('a-caller'), {
          conversationId: source,
          targetProjectSlug: 'project-1',
        });
        expect(
          [source, copied.body],
          JSON.stringify(copied.body),
        ).toMatchObject([
          source,
          { success: false, code: 'station_control_out_of_scope' },
        ]);
      }
    }
    // Another person's Session in the same Project is not the owner's: only
    // a bound operator reaches it, so an operator-owned caller whose
    // credential could have been copied is refused before anything is read.
    for (const kind of [delegated, bearer]) {
      const carols = await fork(kind('a-caller'), {
        conversationId: 'carol-p1',
      });
      expect(carols.body, JSON.stringify(carols.body)).toMatchObject({
        success: false,
        code: 'station_control_assurance_insufficient',
      });
    }
    expect([
      forksOf('a-other'),
      forksOf('a-peer'),
      forksOf('g-caller'),
      forksOf('carol-p1'),
    ]).toEqual([0, 0, 0, 0]);
  });

  test('a credential held to the default orchestration set forks in its own Project and nowhere else (#6067)', async () => {
    const { forkHeldToDefaultSet, forksOf } = await setup();
    // A header credential, as Codex and ACP engines hold.
    const made = await forkHeldToDefaultSet(delegated('a-caller'), {
      conversationId: 'a-peer',
      idempotencyKey: 'default-set-own',
    });
    expect(made.body?.success, JSON.stringify(made.body)).toBe(true);
    expect(made.body.data.conversationId).not.toBe('a-peer');
    expect(forksOf('a-peer')).toBe(1);
    // Another Project's conversation, and a copy of it into its own Project.
    for (const args of [
      { conversationId: 'a-other' },
      { conversationId: 'a-other', targetProjectSlug: 'project-1' },
      { conversationId: 'a-peer', targetProjectSlug: 'project-2' },
    ]) {
      const refused = await forkHeldToDefaultSet(delegated('a-caller'), args);
      expect([args, refused.body]).toMatchObject([
        args,
        { success: false, code: 'station_control_out_of_scope' },
      ]);
    }
    // Another person's conversation in the same Project.
    const carols = await forkHeldToDefaultSet(delegated('a-caller'), {
      conversationId: 'carol-p1',
    });
    expect(carols.body, JSON.stringify(carols.body)).toMatchObject({
      success: false,
      code: 'station_control_assurance_insufficient',
    });
    expect([
      forksOf('a-other'),
      forksOf('a-peer'),
      forksOf('carol-p1'),
    ]).toEqual([0, 1, 0]);
  });

  // #6067: a chat's default tools on the in-process (bound) credential, the
  // operator's own chat. Into its own Project a fork is made unasked; into
  // another Project Station asks the person on that chat first, through the
  // real service: the request it publishes, a person's answer, and the grant.
  // The person, answering in Station's own web app.
  const PERSON = {
    authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
    [CLIENT_ORIGIN_HEADER]: '1;web;9.9.9+abcdef0',
  };
  const OUTSIDE = { conversationId: 'a-peer', targetProjectSlug: 'project-2' };

  test("a chat's default tools copy a chat into another Project only after the person approves that call, and not at all once declined", async () => {
    const { fork, forksOf, store, answerOverHttp, openQuestions } = await setup(
      { holdMs: 20_000 },
    );
    const own = await fork(bound('a-default'), {
      conversationId: 'a-peer',
      idempotencyKey: 'default-own',
    });
    expect(own.body?.success, JSON.stringify(own.body)).toBe(true);
    expect(store.listUnresolvedRequestEvents('a-default')).toEqual([]);

    // The call waits while the person is asked; nothing is copied meanwhile.
    const declined = fork(bound('a-default'), OUTSIDE);
    await vi.waitFor(() => expect(openQuestions('a-default')).toHaveLength(1));
    const [question] = openQuestions('a-default');
    expect(question).toMatchObject({
      method: 'request.opened',
      approvalOrigin: 'default-tools-target',
      // The chat being copied is named by its title, not as "this chat".
      title: 'Copy "Conversation a-peer" to Codex agent in Two?',
      payload: { toolName: 'fork_conversation' },
    });
    expect(forksOf('a-peer')).toBe(1);
    // Declined: refused with a reason the agent can relay, nothing copied.
    expect(
      (await answerOverHttp(PERSON, 'a-default', question.requestId, 'decline'))
        .status,
    ).toBe(200);
    expect((await declined).body, 'declined').toMatchObject({
      success: false,
      code: 'station_control_out_of_scope',
      error: expect.stringContaining('The person declined this in Station.'),
    });
    expect(forksOf('a-peer')).toBe(1);

    // A new call asks again; the person approves this one, and it copies.
    const approved = fork(bound('a-default'), OUTSIDE);
    await vi.waitFor(() => expect(openQuestions('a-default')).toHaveLength(1));
    const [again] = openQuestions('a-default');
    expect(again.requestId).not.toBe(question.requestId);
    expect(
      (await answerOverHttp(PERSON, 'a-default', again.requestId, 'accept'))
        .status,
    ).toBe(200);
    const made = await approved;
    expect(made.body?.success, JSON.stringify(made.body)).toBe(true);
    expect(forksOf('a-peer')).toBe(2);
    expect(store.listUnresolvedRequestEvents('a-default')).toEqual([]);

    // Second review, finding 2: that approval was for that call. The same
    // copy again is asked again, and so is a copy of another chat.
    for (const next of [OUTSIDE, { ...OUTSIDE, conversationId: 'a-caller' }]) {
      const pending = fork(bound('a-default'), next);
      await vi.waitFor(() =>
        expect(openQuestions('a-default')).toHaveLength(1),
      );
      const [asked] = openQuestions('a-default');
      expect(asked.title).toBe(
        `Copy "Conversation ${next.conversationId}" to Codex agent in Two?`,
      );
      await answerOverHttp(PERSON, 'a-default', asked.requestId, 'decline');
      expect((await pending).body?.success).toBe(false);
    }
    expect(forksOf('a-peer')).toBe(2);
    expect(forksOf('a-caller')).toBe(0);
    // The control: the same bound operator chat without the record is not
    // asked (`a bound operator keeps the operator's reach`, below).
  });

  test('nobody answers while the call waits: refused as waiting, the question is closed, and a later answer starts nothing', async () => {
    const { fork, forksOf, answerOverHttp, openQuestions, store } =
      await setup();
    const waited = await fork(bound('a-default'), OUTSIDE);
    expect(waited.body, JSON.stringify(waited.body)).toMatchObject({
      success: false,
      code: 'station_control_out_of_scope',
      error: expect.stringContaining('nobody answered while it waited'),
    });
    expect(openQuestions('a-default')).toEqual([]);
    const closed = store
      .listEvents('a-default')
      .map((stored) => stored.payload as any)
      .filter((event) => event.method === 'request.opened')
      .at(-1);
    // The person clicks Approve on the card they still see: nothing starts.
    const late = await answerOverHttp(
      PERSON,
      'a-default',
      closed.requestId,
      'accept',
    );
    expect(late.status).not.toBe(200);
    expect(forksOf('a-peer')).toBe(0);
    // And the next identical call is asked again, not let through.
    const next = await fork(bound('a-default'), OUTSIDE);
    expect(next.body?.success).toBe(false);
    expect(forksOf('a-peer')).toBe(0);
  });

  // Second review, finding 2: only the target was tested for "outside", so
  // a chat in another Project could be copied into the caller's own unasked.
  test("a chat outside the caller's own Project is asked about, wherever the copy lands", async () => {
    const { fork, forksOf, answerOverHttp, openQuestions } = await setup({
      holdMs: 20_000,
    });
    for (const from of ['a-other', 'g-caller']) {
      const pending = fork(bound('a-default'), {
        conversationId: from,
        targetProjectSlug: 'project-1',
      });
      await vi.waitFor(() =>
        expect(openQuestions('a-default')).toHaveLength(1),
      );
      const [asked] = openQuestions('a-default');
      expect(asked.title).toBe(
        `Copy "Conversation ${from}" to Codex agent in One?`,
      );
      expect(forksOf(from)).toBe(0);
      await answerOverHttp(PERSON, 'a-default', asked.requestId, 'accept');
      const made = await pending;
      expect(made.body?.success, JSON.stringify(made.body)).toBe(true);
      expect(forksOf(from)).toBe(1);
    }
  });

  // Second review, finding 1: the question could be answered by anything
  // that was not Station's internal principal, and the CLI is one such
  // thing an agent's shell can run. Each row answers a question a call is
  // waiting on, through the real `/commands` route.
  test('who may answer it: a person in a Station app; not the CLI, an unreported client, an MCP client, an agent-marked request or a Station Control call', async () => {
    const { fork, forksOf, answerOverHttp, openQuestions, toolHeaders } =
      await setup({ holdMs: 20_000 });
    const operator = { authorization: `Bearer ${OPERATOR_CREDENTIAL}` };
    const refusedRows: Array<[string, Record<string, string>]> = [
      [
        'the CLI under the operator’s credential (`station approvals respond`)',
        { ...operator, [CLIENT_ORIGIN_HEADER]: '1;cli;9.9.9+abcdef0' },
      ],
      ['the operator’s credential with no client surface', operator],
      [
        'an MCP client under the operator’s credential',
        { ...operator, [CLIENT_ORIGIN_HEADER]: '1;mcp;9.9.9+abcdef0' },
      ],
      [
        'a web-surface request that carries Station’s agent-tool marker',
        {
          ...PERSON,
          'x-station-control-origin': 'agent-tool',
        },
      ],
      [
        // Another chat of the same owner: minting for the asking chat here
        // would replace the credential its waiting call holds.
        'a Station Control tool call acting for the same owner',
        toolHeaders(bound('a-caller')),
      ],
    ];
    // A delegation-kind device is the sixth principal `personTypedRequest`
    // refuses. This fixture does not model a paired device's credential, so
    // that row is `security/__tests__/person-authorship.test.ts`'s and, for what the service
    // does with a person's answer that was not typed in an app,
    // `default-tools-target-approval.test.ts`.
    const pending = fork(bound('a-default'), OUTSIDE);
    await vi.waitFor(() => expect(openQuestions('a-default')).toHaveLength(1));
    const [question] = openQuestions('a-default');
    const outcomes: Record<string, unknown> = {};
    for (const [label, headers] of refusedRows) {
      const answered = await answerOverHttp(
        headers,
        'a-default',
        question.requestId,
        'accept',
      );
      outcomes[label] = `${answered.status} ${answered.code ?? ''}`.trim();
      // Still the same open question, and nothing copied.
      expect(
        [label, openQuestions('a-default').map((q) => q.requestId)],
        JSON.stringify(answered),
      ).toEqual([label, [question.requestId]]);
      expect(forksOf('a-peer')).toBe(0);
    }
    const REFUSED = '409 request_event_changed';
    expect(outcomes).toEqual({
      'the CLI under the operator’s credential (`station approvals respond`)':
        REFUSED,
      'the operator’s credential with no client surface': REFUSED,
      'an MCP client under the operator’s credential': REFUSED,
      'a web-surface request that carries Station’s agent-tool marker': REFUSED,
      'a Station Control tool call acting for the same owner': REFUSED,
    });
    // The CLI is told why, in words it can show.
    const cli = await answerOverHttp(
      refusedRows[0]![1],
      'a-default',
      question.requestId,
      'accept',
    );
    expect(cli.error).toBe(
      'A person must answer this request in the Station app. It cannot be answered from the command line or by an agent.',
    );
    // The person, in the web app: accepted, and the waiting call copies.
    const accepted = await answerOverHttp(
      PERSON,
      'a-default',
      question.requestId,
      'accept',
    );
    expect(accepted.status, JSON.stringify(accepted)).toBe(200);
    expect((await pending).body?.success).toBe(true);
    expect(forksOf('a-peer')).toBe(1);
  });

  // #6067 second review, finding 8: the settle guard's production wiring
  // (`runtime-routes.ts`: who the default-tools caller is, and which
  // conversations it delegated) was reached by no test. Through the mounted
  // runtime, with the tool's own credential.
  test("settle_conversation from a chat's default tools: its own chat and a task it delegated, and no other conversation", async () => {
    const { settleOverHttp, featurePreviews, callTool } = await setup({
      realFeaturePreviews: true,
    });
    await featurePreviews!.setEnabled('conversation-resolution', true);
    const listing = await callTool(
      delegated('a-default'),
      'list_conversations',
      { source: 'runtime' },
    );
    expect(listing.body).toMatchObject({
      success: true,
      data: expect.arrayContaining([
        expect.objectContaining({ id: 'a-default', canSettle: true }),
        expect.objectContaining({ id: 'a-default-task', canSettle: true }),
        expect.objectContaining({
          id: 'a-peer',
          canRead: true,
          canSettle: false,
        }),
        expect.objectContaining({
          id: 'a-other',
          canRead: false,
          canSettle: false,
        }),
      ]),
    });
    const REFUSED =
      '403 station_control_out_of_scope:default-tools-conversation';
    for (const channel of [bound, delegated])
      expect({
        channel: channel('a-default').channel,
        own: await settleOverHttp(channel('a-default'), 'a-default'),
        'a task it delegated': await settleOverHttp(
          channel('a-default'),
          'a-default-task',
        ),
        'another chat in its Project': await settleOverHttp(
          channel('a-default'),
          'a-peer',
        ),
        'a task another chat delegated': await settleOverHttp(
          channel('a-default'),
          'a-caller-task',
        ),
        'a chat in another Project': await settleOverHttp(
          channel('a-default'),
          'a-other',
        ),
        // Reopening is held to the same conversations.
        'reopen another chat': await settleOverHttp(
          channel('a-default'),
          'a-peer',
          false,
        ),
      }).toEqual({
        channel: channel('a-default').channel,
        own: 'settled',
        'a task it delegated': 'settled',
        'another chat in its Project': REFUSED,
        'a task another chat delegated': REFUSED,
        'a chat in another Project': REFUSED,
        'reopen another chat': REFUSED,
      });
    // The control: the same owner's bound chat without the record keeps the
    // admission it had (#6677), so only the record changes the answer.
    expect(await settleOverHttp(bound('a-caller'), 'a-peer')).toBe('settled');
    expect(await settleOverHttp(bound('a-caller'), 'a-other')).toBe('settled');
  });

  // #6067 second review, follow-up: `PATCH /api/tasks/:taskId/status` had no
  // person check of its own. Through the mounted runtime: what the central
  // guard does with a Station Control call, and what the route itself does
  // with a request that guard does not decide.
  test('an agent cannot change a Task’s status: a Station Control call has no tool for the route, and an agent-marked or peer request is refused by the route', async () => {
    const { rawRequest, toolHeaders } = await setup();
    const status = (headers: Record<string, string>) =>
      rawRequest('PATCH', '/api/tasks/task-1/status', headers, {
        status: 'done',
      });
    const operator = { authorization: `Bearer ${OPERATOR_CREDENTIAL}` };
    expect({
      'a Station Control call, bound': await status(
        toolHeaders(bound('a-caller')),
      ),
      'a Station Control call, header credential': await status(
        toolHeaders(delegated('a-caller')),
      ),
      'the operator’s credential with the agent-tool marker': await status({
        ...operator,
        'x-station-control-origin': 'agent-tool',
      }),
    }).toEqual({
      'a Station Control call, bound': '403 station_control_route_unmapped',
      'a Station Control call, header credential':
        '403 station_control_route_unmapped',
      'the operator’s credential with the agent-tool marker':
        '403 task_status_person_only',
    });
    // Another Station's delegation device is refused by the same route
    // check; this fixture does not model a paired device's credential, so
    // that principal is bound directly in `tasks.routes.test.ts`.
    // The person's own request reaches the route's work (there is no such
    // Task here, which the Task service says, not a person check).
    expect(await status(operator)).not.toContain('403');
  });

  test("a bound caller that is not the operator keeps its owner's reach and no more", async () => {
    const { fork, forksOf } = await setup();
    // Carol's own conversation, from her bound Session. A bound caller is
    // held to its owner's Project actions, not its Session's scope; on a
    // personal host an identity that is not a deployment account holds view
    // and execute (`ownerMay`), so this is admitted.
    const own = await fork(bound('carol-p1'), {
      conversationId: 'carol-p1',
      targetProjectSlug: 'project-1',
    });
    expect(own.body?.success, JSON.stringify(own.body)).toBe(true);
    // Bound never reaches another owner's conversation: the operator's
    // reads as Carol's role not being enough, before anything is read.
    const operators = await fork(bound('carol-p1'), {
      conversationId: 'a-peer',
      targetProjectSlug: 'project-1',
    });
    expect(operators.body, JSON.stringify(operators.body)).toMatchObject({
      success: false,
      code: 'station_control_role_required',
    });
    // Across Projects: bound reaches where its owner may act, a copied
    // credential of the same owner stays in its Session's Project.
    const acrossBound = await fork(bound('carol-p1'), {
      conversationId: 'carol-p1',
      targetProjectSlug: 'project-2',
    });
    expect(acrossBound.body?.success, JSON.stringify(acrossBound.body)).toBe(
      true,
    );
    const acrossCopied = await fork(delegated('carol-p1'), {
      conversationId: 'carol-p1',
      targetProjectSlug: 'project-2',
    });
    expect(acrossCopied.body, JSON.stringify(acrossCopied.body)).toMatchObject({
      success: false,
      code: 'station_control_out_of_scope',
    });
    expect([forksOf('carol-p1'), forksOf('a-peer')]).toEqual([2, 0]);
  });

  test('a fork never lands in a scope the caller could not otherwise reach', async () => {
    const { fork, forksOf } = await setup();
    for (const kind of [delegated, bearer]) {
      // Its own conversation, into another Project.
      const intoOther = await fork(kind('a-caller'), {
        conversationId: 'a-caller',
        targetProjectSlug: 'project-2',
      });
      expect(intoOther.body).toMatchObject({
        success: false,
        code: 'station_control_out_of_scope',
      });
      // From the global space, its own conversation into a Project.
      const globalIntoProject = await fork(kind('g-caller'), {
        conversationId: 'g-caller',
        targetProjectSlug: 'project-1',
      });
      expect(globalIntoProject.body).toMatchObject({
        success: false,
        code: 'station_control_out_of_scope',
      });
    }
    expect([forksOf('a-caller'), forksOf('g-caller')]).toEqual([0, 0]);
    // The same request into its own Project is admitted.
    const own = await fork(delegated('a-caller'), {
      conversationId: 'a-caller',
      targetProjectSlug: 'project-1',
    });
    expect(own.body?.success, JSON.stringify(own.body)).toBe(true);
    expect(forksOf('a-caller')).toBe(1);
  });

  test('replaying a fork key does not hand back a fork outside the caller scope', async () => {
    const { fork, forksOf } = await setup();
    const request = {
      conversationId: 'a-caller',
      targetProjectSlug: 'project-2',
      idempotencyKey: 'into-project-2',
    };
    // The bound operator may fork its own conversation into Project 2.
    const made = await fork(bound('a-caller'), request);
    expect(made.body?.success, JSON.stringify(made.body)).toBe(true);
    // The same owner's copied credential replays the same key: the saved
    // fork is in Project 2, which that caller could not reach.
    for (const kind of [delegated, bearer]) {
      const replayed = await fork(kind('a-caller'), request);
      expect(replayed.body, JSON.stringify(replayed.body)).toMatchObject({
        success: false,
        code: 'station_control_out_of_scope',
      });
    }
    expect(forksOf('a-caller')).toBe(1);
  });

  test("a bound operator keeps the operator's reach; a person's own fork is not scoped by this rule", async () => {
    const { fork, personFork, forksOf } = await setup();
    const operator = await fork(bound('a-caller'), {
      conversationId: 'a-other',
      targetProjectSlug: 'project-2',
    });
    expect(operator.body?.success, JSON.stringify(operator.body)).toBe(true);
    const person = await personFork('a-other', {
      targetProjectSlug: 'project-2',
    });
    expect(person.status, JSON.stringify(person.body)).toBe(200);
    expect(forksOf('a-other')).toBe(2);
  });

  // #5865: a side chat is a fork recorded with `relation: 'side-chat'`,
  // offered behind the Side chats preview. The real registry decides here.
  test('the Side chats preview gates a side chat at the real route, and a side chat is a person’s own', async () => {
    const { personFork, forksOf, agentForkOverHttp, store, featurePreviews } =
      await setup({ realFeaturePreviews: true });
    if (!featurePreviews) throw new Error('The real registry was not built.');
    const previews = featurePreviews;
    expect(previews.list()).toContainEqual(
      expect.objectContaining({
        id: 'side-chats',
        label: 'Side chats',
        enabled: false,
      }),
    );

    // Off: the side chat is refused and nothing is recorded. An ordinary
    // fork of the same chat is unaffected.
    const refused = await personFork('a-caller', {
      relation: 'side-chat',
      idempotencyKey: 'side-1',
    });
    expect(refused).toMatchObject({
      status: 404,
      body: {
        success: false,
        code: 'feature_preview_disabled',
        previewId: 'side-chats',
      },
    });
    expect(forksOf('a-caller')).toBe(0);
    const ordinary = await personFork('a-caller', { idempotencyKey: 'plain' });
    expect(ordinary.status, JSON.stringify(ordinary.body)).toBe(200);
    expect(ordinary.body.data).not.toHaveProperty('relation');

    // On: the same request is admitted, and recorded as a side chat.
    await previews.setEnabled('side-chats', true);
    const made = await personFork('a-caller', {
      relation: 'side-chat',
      idempotencyKey: 'side-1',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const sideChat = made.body.data.conversationId as string;
    expect(made.body.data.relation).toBe('side-chat');
    expect(
      store.readConversationForkProvenance(sideChat).forkedFrom,
    ).toMatchObject({
      sourceConversationId: 'a-caller',
      relation: 'side-chat',
    });

    // A side chat is a person's own. The same credential an engine's control
    // tool sends, on the real route, with the preview on: the marked request is
    // refused and records nothing, while the same credential's ordinary fork is
    // accepted.
    const agentMarked = await agentForkOverHttp(
      delegated('a-caller'),
      'a-caller',
      {
        relation: 'side-chat',
        idempotencyKey: 'agent-side',
      },
    );
    expect(agentMarked).toMatchObject({
      status: 403,
      body: { success: false },
    });
    expect(
      store
        .readConversationForkProvenance('a-caller')
        .forkedTo.filter((entry) => entry.relation === 'side-chat'),
    ).toHaveLength(1);
    const agentOrdinary = await agentForkOverHttp(
      delegated('a-caller'),
      'a-caller',
      { idempotencyKey: 'agent-plain' },
    );
    expect(agentOrdinary.status, JSON.stringify(agentOrdinary.body)).toBe(200);
    expect(agentOrdinary.body.data).not.toHaveProperty('relation');
  });
});
