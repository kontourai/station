/**
 * #2493: confinement is a server-derived axis beside the approval mode. A
 * session reaches `host` (Codex `danger-full-access`, Claude
 * `bypassPermissions`) only when the caller that STARTED it may grant full
 * access: the operator in person or a device holding `approval:full-access`.
 * Any other starter that reaches `never` through an Agent or Station default
 * gets `workspace`: Codex keeps `never` inside its workspace sandbox, Claude
 * applies `auto`.
 *
 * Everything real except the engines and the Station's own HTTP discovery
 * reads: the security service pairs devices, the runtime auth boundary
 * stamps principal and scope, the orchestration routes mint (or do not mint)
 * the grant, the production foreground and delegation executors
 * (`station-control-delegation.ts`) carry it, and the real
 * `OrchestrationService` derives confinement and hands the engine its input.
 * The recording engines read exactly what an adapter would receive.
 */

import { join } from 'node:path';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import { UNKNOWN_CLIENT_ORIGIN } from '@kontourai/station-contracts/client-origin';
import { STEERING_ENGINE_DURABILITY } from '@kontourai/station-contracts/engine-capability-matrix';
import {
  PAIRING_SCOPE_APPROVAL_FULL_ACCESS,
  PAIRING_SCOPE_PRESETS,
  pairingScopePresetString,
} from '@kontourai/station-contracts/environment-security';
import {
  MANAGED_POLICY_APPROVAL_CEILING_CODE,
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import {
  type ApprovalMode,
  CLIENT_ORIGIN_STANDING_METADATA_KEY,
  type ProviderSendTurnInput,
  type ProviderSessionStartInput,
} from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { confinementProvidersForTests } from '../../../__test-utils__/confinement-providers.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { keyedTurnRequest } from '../../../__test-utils__/turn-admission-fixture.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import {
  type ChatMemoryTurn,
  prepareChatMemoryCapture,
} from '../../../knowledge-store/chat-memory-capture.js';
import { ChatMemoryPolicy } from '../../../knowledge-store/chat-memory-policy.js';
import { KnowledgeStoreProvider } from '../../../knowledge-store/knowledge-store-provider.js';
import { withMemoryBriefRequest } from '../../../knowledge-store/memory-brief-provider.js';
import { MemoryReviewService } from '../../../knowledge-store/memory-review.js';
import { MemoryRootManager } from '../../../knowledge-store/memory-root.js';
import type {
  ProviderAdapterMetadata,
  ProviderAdapterShape,
  ProviderSession,
} from '../../../providers/adapter-shape.js';
import type { IProviderAdapterRegistry } from '../../../providers/provider-interfaces.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import { configureRuntimeHttp } from '../../../runtime/bootstrap/runtime-http.js';
import { createAgentDispatchActorResolver } from '../../../runtime/mcp/station-control-caller.js';
import { configureDevicePairingHostRoutes } from '../../../runtime/routes/runtime-routes.js';
import { fullAccessGrantForTesting } from '../../../security/coding-authority.js';
import {
  installManagedApprovalCeiling,
  ManagedApprovalCeilingRefusedError,
  ManagedApprovalCeilingStartRefusedError,
} from '../../../security/managed-approval-ceiling.js';
import { isRuntimeRequestPrincipalCurrent } from '../../../security/runtime-request-security.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { ApprovalPosture } from '../../../services/orchestration/approval-posture.js';
import { FileDelegationAttemptClaimStore } from '../../../services/orchestration/delegation-attempt-claim-store.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import {
  OrchestrationCommandDispatchError,
  OrchestrationService,
} from '../../../services/orchestration/orchestration-service.js';
import { UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION } from '../../../services/orchestration/session-owner-attribution.js';
import { ProjectChatDefaultsService } from '../../../services/projects/project-chat-defaults.js';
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
import {
  grantEndedWithMaker,
  grantMakerView,
} from '../../system/grant-makers.js';
import { createWebhookTurnStarter } from '../../webhooks/webhook-turn-starter.js';
import { createOrchestrationRoutes } from '../orchestration.js';

const CURRENT_API = 'http://confinement.test';
process.env.STATION_API_BASE = CURRENT_API;

const fetchMock = vi.fn<typeof fetch>();

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const AGENTS = {
  'codex-agent': 'codex',
  'claude-agent': 'claude',
  'opencode-agent': 'opencode',
  'request-agent': 'acp',
} as const;

function installStationDiscovery(): void {
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === `${CURRENT_API}/.well-known/station/v1`)
      return json({ environmentId: 'environment-current' });
    for (const [slug, provider] of Object.entries(AGENTS)) {
      const connectionId = `${provider === 'acp' ? slug : provider}-connection`;
      if (url === `${CURRENT_API}/api/agents/${slug}`)
        return json({
          success: true,
          data: {
            slug,
            name: slug,
            available: true,
            execution: { agentConnectionId: connectionId },
          },
        });
      if (url === `${CURRENT_API}/api/connections/${connectionId}`)
        return json({
          success: true,
          data: {
            id: connectionId,
            kind: 'agent',
            type: provider,
            enabled: true,
            status: 'ready',
            capabilities: ['agent-runtime'],
            config: { provider },
          },
        });
    }
    throw new Error(`Unexpected request in confinement test: ${url}`);
  });
}

class RecordingEngine implements ProviderAdapterShape {
  readonly metadata: ProviderAdapterMetadata;
  readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  readonly starts: ProviderSessionStartInput[] = [];
  readonly turns: ProviderSendTurnInput[] = [];
  private readonly sessions = new Map<string, ProviderSession>();

  constructor(readonly provider: 'claude' | 'codex' | 'acp' | 'opencode') {
    this.metadata = {
      displayName: provider,
      description: `${provider} confinement test engine`,
      capabilities: ['agent-runtime'],
      durability: STEERING_ENGINE_DURABILITY,
    };
  }

  async startSession(
    input: ProviderSessionStartInput,
  ): Promise<ProviderSession> {
    this.starts.push(input);
    const now = new Date().toISOString();
    for (const method of ['session.started', 'session.configured'] as const)
      this.events.push({
        eventId: `${input.threadId}:${method}:${this.starts.length}`,
        provider: this.provider,
        threadId: input.threadId,
        createdAt: now,
        method,
        sessionId: input.threadId,
        // Like the real adapters, preserve the working directory for a
        // Project follow-up whose composer omits the workspace.
        metadata: { ...input.metadata, cwd: input.cwd },
      } as CanonicalRuntimeEvent);
    const session: ProviderSession = {
      provider: this.provider,
      threadId: input.threadId,
      cwd: input.cwd,
      status: 'ready',
      createdAt: now,
      updatedAt: now,
      ...(this.resumable ? { resumeCursor: { threadId: input.threadId } } : {}),
    };
    this.sessions.set(input.threadId, session);
    return session;
  }

  /** When set, every turn completes (the session goes idle and is reused, #2540). */
  completeTurns = false;
  /** When set, every turn starts and stays open (#2898 steering). */
  openTurns = false;
  readonly steers: Array<{ threadId: string; input: string; turnId?: string }> =
    [];

  async steerTurn(threadId: string, input: string, turnId?: string) {
    this.steers.push({ threadId, input, ...(turnId ? { turnId } : {}) });
  }

  /** Ends the open turn `turnId` on `threadId`. */
  completeTurn(
    threadId: string,
    turnId: string,
    invocationId: ProviderSendTurnInput['invocationId'],
  ) {
    this.events.push({
      provider: this.provider,
      threadId,
      turnId,
      createdAt: new Date().toISOString(),
      eventId: `${turnId}:completed`,
      invocationId,
      method: 'turn.completed',
      outputText: 'done',
    } as CanonicalRuntimeEvent);
  }

  async sendTurn(input: ProviderSendTurnInput) {
    this.turns.push(input);
    const turnId = `${this.provider}-turn-${this.turns.length}`;
    if (this.openTurns)
      this.events.push({
        invocationId: input.invocationId,
        provider: this.provider,
        threadId: input.threadId,
        turnId,
        createdAt: new Date().toISOString(),
        eventId: `${turnId}:started`,
        method: 'turn.started',
        prompt: input.input,
      } as CanonicalRuntimeEvent);
    if (this.completeTurns) {
      const base = {
        provider: this.provider,
        threadId: input.threadId,
        turnId,
        invocationId: input.invocationId,
        createdAt: new Date().toISOString(),
      } as const;
      this.events.push({
        ...base,
        eventId: `${turnId}:started`,
        method: 'turn.started',
        prompt: input.input,
      } as CanonicalRuntimeEvent);
      this.events.push({
        ...base,
        eventId: `${turnId}:completed`,
        method: 'turn.completed',
        outputText: 'done',
      } as CanonicalRuntimeEvent);
    }
    return { threadId: input.threadId, turnId };
  }

  async interruptTurn() {
    return { outcome: 'no-active-turn' } as const;
  }
  async respondToRequest(): Promise<void> {}
  /** When set, sessions carry a resume cursor (parkable, #2540). */
  resumable = false;
  /** When set, `stopSession` reports the engine's exit, as a real one does. */
  exitOnStop = false;
  async stopSession(threadId: string): Promise<void> {
    this.sessions.delete(threadId);
    if (this.exitOnStop)
      this.events.push({
        eventId: `${threadId}:exited:${Date.now()}`,
        provider: this.provider,
        threadId,
        createdAt: new Date().toISOString(),
        method: 'session.exited',
      } as CanonicalRuntimeEvent);
  }
  async listSessions(): Promise<ProviderSession[]> {
    return [...this.sessions.values()];
  }
  async hasSession(threadId: string): Promise<boolean> {
    return this.sessions.has(threadId);
  }
  async stopAll(): Promise<void> {}
  streamEvents(options?: {
    signal?: AbortSignal;
  }): AsyncIterable<CanonicalRuntimeEvent> {
    return this.events.iterable(options);
  }
}

// Registered before this file's own afterEach, so (after-hooks run last
// registered first) the services below are disposed before their home goes.
const makeTempDir = trackTempDirs();
const cleanups: Array<() => Promise<void> | void> = [];

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  installStationDiscovery();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture(
  defaults: {
    station?: ApprovalMode;
    agents?: Partial<Record<keyof typeof AGENTS, ApprovalMode>>;
  } = { station: 'never' },
  /** #1796: whether the service reads a device grantor's full access live. */
  liveGrantCheck = true,
  /**
   * A Project `alpha` this Station serves (over the discovery fetch) and
   * whose new-chat defaults the service applies, as the runtime composes it.
   */
  project?: Partial<ProjectConfig>,
) {
  vi.stubEnv('STATION_HOSTED_TENANT_REGISTRY_FILE', undefined);
  const root = makeTempDir('station-confinement-');
  const chatMemory = new ChatMemoryPolicy(root, (id) => id);
  const initializeChatMemory = vi.fn(
    (
      _context: unknown,
      owner: string,
      id: string,
      mode: 'read-only' | 'temporary',
    ) => {
      chatMemory.initialize(owner, id, mode);
    },
  );
  const projectRecord: ProjectConfig | undefined = project
    ? {
        id: 'project-alpha',
        slug: 'alpha',
        name: 'Alpha',
        workingDirectory: makeTempDir('station-confinement-alpha-'),
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
        ...project,
      }
    : undefined;
  const chatDefaults = projectRecord
    ? new ProjectChatDefaultsService({
        homeDir: root,
        getProject: (slug) => (slug === 'alpha' ? projectRecord : undefined),
      })
    : undefined;
  if (projectRecord) {
    const discovery = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input, init) =>
      String(input) === `${CURRENT_API}/api/projects/alpha`
        ? json({ success: true, data: projectRecord })
        : discovery!(input, init),
    );
  }
  const security = new EnvironmentSecurityService({
    homeDir: join(root, 'home'),
  });
  const operator = await security.initialize();
  const pair = (name: string, fullAccess = false) => {
    const offer = security.devicePairing.createOffer({
      endpoint: 'https://station.example.test',
      scope: pairingScopePresetString('standard'),
    });
    const requested = security.devicePairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: name,
    });
    security.devicePairing.confirmRequest(
      requested.requestId,
      {
        kind: 'presented-credential',
      },
      undefined,
      { matchNumber: requested.matchNumber, mayDeny: true },
    );
    const paired = security.devicePairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: requested.requestId,
    });
    if (fullAccess)
      security.devicePairing.setDeviceScope(
        paired.device.id,
        [...PAIRING_SCOPE_PRESETS.standard, PAIRING_SCOPE_APPROVAL_FULL_ACCESS],
        { kind: 'presented-credential' },
      );
    return paired;
  };

  const store = new EventStore(join(root, 'orchestration.sqlite'));
  const eventBus = new EventBus();
  const codex = new RecordingEngine('codex');
  const claude = new RecordingEngine('claude');
  const acp = new RecordingEngine('acp');
  const opencode = new RecordingEngine('opencode');
  const engines = [codex, claude, acp, opencode];
  const registry: IProviderAdapterRegistry = {
    register() {},
    get: (provider) => engines.find((a) => a.provider === provider),
    list: () => engines,
  };
  const service = new OrchestrationService({
    adapterRegistry: registry,
    eventBus,
    eventStore: store,
    resolveStationDefaultApprovalMode: async () => defaults.station,
    acpApprovalControl: (id: string) =>
      id === 'request-agent-connection' ? 'requests' : undefined,
    ...(chatDefaults ? { projectChatDefaults: chatDefaults } : {}),
    // #2494: Seatbelt available on any host, so Claude resolves the same.
    confinementProviders: confinementProvidersForTests(),
    ...(liveGrantCheck
      ? {
          isFullAccessGrantorCurrent: (deviceId: string) =>
            security.deviceHoldsFullAccess(deviceId),
        }
      : {}),
    loadAgentExecutionConfig: async (slug: string) => {
      const mode = defaults.agents?.[slug as keyof typeof AGENTS];
      return mode ? { approvalMode: mode } : undefined;
    },
    resolveSessionAgent: async (input: ProviderSessionStartInput) => ({
      ...input,
      agent: { slug: String(input.metadata?.agentSlug ?? 'agent') },
    }),
    logger: { debug: vi.fn(), warn: vi.fn() },
  } as never);
  cleanups.push(async () => {
    await service.shutdown();
    store.close();
  });

  const {
    continueExecutionTargetMessage,
    delegateTask,
    executeExecutionTargetMessage,
    handoffExecutionTargetMessage,
  } = await import('../../../tools/station-control-delegation.js');
  const readAuthority = (userId: string) =>
    sessionReadAuthorityFromRequest(userId, undefined, undefined);

  const memory = {
    enabled: false,
    standing: false,
  };
  const persistence = new FileStorageAdapter(root);
  const manager = new MemoryRootManager(
    new KnowledgeStoreProvider(persistence),
    persistence,
    root,
    () => memory.enabled,
    chatMemory,
  );
  const review = new MemoryReviewService({ manager, home: root });
  const owner = readAuthority(LOCAL_OPERATOR_PRINCIPAL_ID);
  const app = new Hono();
  configureRuntimeHttp({
    app: app as never,
    logger: createLogger({ name: 'confinement-test', level: 'error' }),
    eventBus: { emit() {} } as unknown as EventBus,
    security: {
      verifyCredential: (candidate, request) =>
        request !== undefined &&
        security.authorizeCredential(candidate, request),
      recognizeCredential: (candidate) => security.verifyCredential(candidate),
      resolveGrantedScope: (candidate) =>
        security.resolveGrantedScope(candidate),
      resolveCredentialAuthority: (candidate) =>
        security.verifyOperatorCredential(candidate)
          ? 'operator-credential'
          : security.identifyDevice(candidate)
            ? 'device-credential'
            : undefined,
      resolveCredentialDeviceId: (candidate) =>
        security.identifyDevice(candidate)?.id,
      resolveCredentialLocality: (candidate) =>
        security.credentialLocality(candidate),
      resolveCredentialMintKind: (candidate) =>
        security.credentialMintKind(candidate),
      allowedOrigins: [],
    },
  });
  // The runtime's own composition (runtime-routes.ts): each executor gets
  // the route's request object spread into it, plus the read authority.
  app.route(
    '/api/orchestration',
    createOrchestrationRoutes(service, {
      delegationAttemptClaimStore: new FileDelegationAttemptClaimStore(root),
      eventBus,
      logger: { debug: vi.fn() },
      getUserId: () => LOCAL_OPERATOR_PRINCIPAL_ID,
      initializeChatMemory,
      withPrivateMemoryBrief: (
        c: { req: { raw: Request } },
        send: () => Promise<unknown>,
        turn?: ChatMemoryTurn,
      ) =>
        withMemoryBriefRequest(
          async () => null,
          send,
          turn &&
            prepareChatMemoryCapture(
              {
                enabled: () => memory.enabled,
                security,
                manager,
                review,
                chatMemory,
                service,
                store,
                ownsConversation: (id, chat) =>
                  service.sessionRecordedOwnerId(chat) === id,
                standingHome: () => memory.standing,
              },
              c.req.raw,
              owner,
              turn,
            ),
        ),
      resolveAgentDispatchActor: createAgentDispatchActorResolver(),
      executeForegroundMessage: (input: { userId: string }) =>
        executeExecutionTargetMessage(
          { ...input, readAuthority: readAuthority(input.userId) } as never,
          service,
        ),
      continueForegroundMessage: (input: { userId: string }) =>
        continueExecutionTargetMessage(
          { ...input, readAuthority: readAuthority(input.userId) } as never,
          service,
        ),
      delegateTask: (input: { userId: string }) =>
        delegateTask(
          { ...input, readAuthority: readAuthority(input.userId) } as never,
          service,
        ),
      handoffConversation: (input: { userId: string }) =>
        handoffExecutionTargetMessage(
          { ...input, readAuthority: readAuthority(input.userId) } as never,
          service,
        ),
    } as never),
  );

  // #1796 G3: the operator's device-access routes, wired as runtime-routes
  // wires them, so a revocation resets what the device had granted.
  configureDevicePairingHostRoutes(app as never, security.devicePairing, {
    verifyOperatorCredential: (candidate) =>
      security.verifyOperatorCredential(candidate),
    isApprovalCurrent: (req) => isRuntimeRequestPrincipalCurrent(req, security),
    isRequestPrincipalCurrent: (req) =>
      isRuntimeRequestPrincipalCurrent(req, security),
    resetFullAccessGrantedBy: (input) =>
      service.resetFullAccessGrantedBy(input),
  });

  const request = async (
    headers: Record<string, string>,
    path: string,
    body: unknown,
    env?: unknown,
    method = 'POST',
  ) => {
    const res = await app.request(
      path,
      {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        ...(method === 'DELETE'
          ? {}
          : {
              body: JSON.stringify(
                path.includes('/chat') || path.includes('/delegations')
                  ? keyedTurnRequest(body)
                  : body,
              ),
            }),
      },
      env as never,
    );
    const text = await res.text();
    return { status: res.status, text, body: JSON.parse(text) as any };
  };
  const bearer = (credential: string) => ({
    Authorization: `Bearer ${credential}`,
  });
  /**
   * Station's own internal principal: the per-boot token, the `local`
   * caller marker and a loopback socket. An agent's station-control tool
   * arrives this way; with or without its origin marker, it may be an agent.
   */
  const internal = (marked: boolean) =>
    [
      {
        [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        [INTERNAL_PROXY_CALLER_HEADER]: 'local',
        ...(marked
          ? {
              [STATION_CONTROL_ORIGIN_HEADER]:
                STATION_CONTROL_ORIGIN_AGENT_TOOL,
            }
          : {}),
      },
      { incoming: { socket: { remoteAddress: '127.0.0.1' } } },
    ] as const;

  const chat = async (
    headers: Record<string, string>,
    agent: keyof typeof AGENTS,
    env?: unknown,
  ) => {
    const response = await request(
      headers,
      '/api/orchestration/chat',
      {
        message: 'go',
        target: { environment: { kind: 'current' }, agent },
      },
      env,
    );
    expect(response.status, response.text).toBe(200);
    return response.body.data as { conversationId: string };
  };

  return {
    root,
    chatMemory,
    memory,
    manager,
    review,
    owner,
    initializeChatMemory,
    chatDefaults,
    operator,
    pair,
    security,
    service,
    store,
    codex,
    claude,
    acp,
    opencode,
    request,
    bearer,
    internal,
    chat,
    readAuthority,
    delegateTask,
    executeExecutionTargetMessage,
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

function engineFor(f: Fixture, agent: keyof typeof AGENTS): RecordingEngine {
  return f[AGENTS[agent]];
}

/** The start the engine received and the stamp its start event persisted. */
function lastStart(f: Fixture, agent: keyof typeof AGENTS) {
  const start = engineFor(f, agent).starts.at(-1);
  expect(start).toBeDefined();
  return {
    confinement: start!.confinement,
    approvalMode: start!.modelOptions?.approvalMode,
    stamp: start!.metadata?.stationConfinement,
    // #2494: named only for Seatbelt; Codex engages its own sandbox always.
    plan:
      start!.confinementPlan?.mechanism === 'seatbelt' ? 'seatbelt' : undefined,
  };
}

describe('#2493: who may start a session unconfined', () => {
  test('the operator in person starting at the Station default never is host on both engines', async () => {
    const f = await fixture();
    for (const agent of ['codex-agent', 'claude-agent'] as const) {
      await f.chat(f.bearer(f.operator.credential), agent);
      expect(lastStart(f, agent)).toEqual({
        confinement: 'host',
        approvalMode: 'never',
        stamp: 'host',
      });
    }
  });

  test('a device holding approval:full-access is host', async () => {
    const f = await fixture();
    const granted = f.pair('Laptop', true);
    await f.chat(f.bearer(granted.credential), 'codex-agent');
    expect(lastStart(f, 'codex-agent')).toEqual({
      confinement: 'host',
      approvalMode: 'never',
      stamp: 'host',
    });
  });

  test('a device without the grant reaching never through the Station default is confined: Codex keeps never, Claude keeps never under its Seatbelt plan', async () => {
    const f = await fixture();
    const phone = f.pair('Phone');
    await f.chat(f.bearer(phone.credential), 'codex-agent');
    expect(lastStart(f, 'codex-agent')).toEqual({
      confinement: 'workspace',
      approvalMode: 'never',
      stamp: 'workspace',
    });
    expect(f.codex.turns.at(-1)?.confinement).toBe('workspace');

    await f.chat(f.bearer(phone.credential), 'claude-agent');
    expect(lastStart(f, 'claude-agent')).toEqual({
      confinement: 'workspace',
      // #2494: requested as full access, with the Seatbelt plan the
      // adapter applies it under (Auto unless it observes the profile).
      approvalMode: 'never',
      plan: 'seatbelt',
      stamp: 'workspace',
    });
  });

  test("a device without the grant reaching never through an Agent's own default is confined", async () => {
    const f = await fixture({ agents: { 'claude-agent': 'never' } });
    const phone = f.pair('Phone');
    await f.chat(f.bearer(phone.credential), 'claude-agent');
    expect(lastStart(f, 'claude-agent')).toEqual({
      confinement: 'workspace',
      // #2494: requested as full access, with the Seatbelt plan the
      // adapter applies it under (Auto unless it observes the profile).
      approvalMode: 'never',
      plan: 'seatbelt',
      stamp: 'workspace',
    });
    // The operator starting the same Agent is not.
    await f.chat(f.bearer(f.operator.credential), 'claude-agent');
    expect(lastStart(f, 'claude-agent')).toMatchObject({
      confinement: 'host',
      approvalMode: 'never',
    });
  });

  test.each([
    ['with', true],
    ['without', false],
  ] as const)(
    "an agent's station-control call %s its origin marker is confined",
    async (_label, marked) => {
      const f = await fixture();
      const [headers, env] = f.internal(marked);
      await f.chat(headers, 'claude-agent', env);
      expect(lastStart(f, 'claude-agent')).toEqual({
        confinement: 'workspace',
        // #2494: requested as full access, with the Seatbelt plan the
        // adapter applies it under (Auto unless it observes the profile).
        approvalMode: 'never',
        plan: 'seatbelt',
        stamp: 'workspace',
      });
    },
  );

  test('a delegation is host only for a caller that may grant it', async () => {
    const f = await fixture();
    const phone = f.pair('Phone');
    const delegate = (credential: string) =>
      f.request(f.bearer(credential), '/api/orchestration/delegations', {
        prompt: 'go',
        target: { environment: { kind: 'current' }, agent: 'codex-agent' },
      });
    const byOperator = await delegate(f.operator.credential);
    expect(byOperator.status, byOperator.text).toBe(200);
    expect(lastStart(f, 'codex-agent')).toMatchObject({
      confinement: 'host',
      stamp: 'host',
    });
    const byPhone = await delegate(phone.credential);
    expect(byPhone.status, byPhone.text).toBe(200);
    expect(lastStart(f, 'codex-agent')).toMatchObject({
      confinement: 'workspace',
      stamp: 'workspace',
    });
  });

  test('in-process starters carry no grant: delegateTask and executeExecutionTargetMessage called without one start confined', async () => {
    const f = await fixture();
    // Driven here: the two in-process entry points, called exactly as the
    // delegate_task and send_message tools call them (no grant field at all).
    // Not driven: the webhook seam and Discord. They are covered
    // structurally: they reach executeExecutionTargetMessage /
    // continueExecutionTargetMessage with an input that has no
    // `fullAccessGrant` (runtime-routes.ts, station-runtime.ts), and a start
    // without a grant is confined in `prepareStart` whoever called it.
    await f.delegateTask(
      {
        prompt: 'go',
        delegationAttemptClaimStore: new FileDelegationAttemptClaimStore(
          f.root,
        ),
        target: {
          environment: { kind: 'current' },
          agent: agentId('codex-agent'),
        },
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
      },
      f.service,
    );
    expect(lastStart(f, 'codex-agent')).toMatchObject({
      confinement: 'workspace',
      approvalMode: 'never',
    });
    await f.executeExecutionTargetMessage(
      {
        message: 'go',
        target: {
          environment: { kind: 'current' },
          agent: agentId('claude-agent'),
        },
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
        readAuthority: f.readAuthority(LOCAL_OPERATOR_PRINCIPAL_ID),
      },
      f.service,
    );
    expect(lastStart(f, 'claude-agent')).toMatchObject({
      confinement: 'workspace',
      // #2494: requested as full access, with the Seatbelt plan the
      // adapter applies it under (Auto unless it observes the profile).
      approvalMode: 'never',
      plan: 'seatbelt',
    });
  });

  test("a webhook turn's session is readable by the operator only and acts for no one", async () => {
    const f = await fixture();
    const startTurn = createWebhookTurnStarter({
      readAuthorityFor: f.readAuthority,
      orchestrationService: f.service,
    });
    const started = await startTurn({
      target: {
        environment: { kind: 'current' },
        agent: agentId('claude-agent'),
      },
      message: 'from a webhook',
      ephemeral: true,
      webhookTokenId: 'token-1',
    });
    const sessionId = f.claude.starts.at(-1)!.threadId;
    expect(started.conversationId).toEqual(expect.any(String));
    expect(f.store.findSessionOwnerUserId(sessionId)).toBe(
      LOCAL_OPERATOR_PRINCIPAL_ID,
    );
    expect(
      f.service.canUserReadSession(
        sessionId,
        f.readAuthority(LOCAL_OPERATOR_PRINCIPAL_ID),
      ),
    ).toBe(true);
    expect(
      f.service.canUserReadSession(sessionId, f.readAuthority('stranger')),
    ).toBe(false);
    // An external sender drives it: it must never act (or elevate) as the
    // operator.
    expect(f.service.resolveSessionActingPrincipal(sessionId)).toBeUndefined();
  });

  async function memoryFixture(project?: Partial<ProjectConfig>) {
    const f = await fixture({ station: 'auto' }, true, project);
    vi.stubEnv('STATION_HOME', f.root);
    f.memory.enabled = true;
    f.claude.completeTurns = true;
    return {
      ...f,
      headers: {
        ...f.bearer(f.operator.credential),
        'x-station-client-origin': '1;web',
      },
    };
  }

  test('an accepted explicit chat request proposes once, and only owner review puts it in the brief', async () => {
    const f = await memoryFixture();
    const { headers } = f;
    const body = {
      clientTurnId: 'remember-once',
      message: 'Remember: release day = Friday',
      target: { environment: { kind: 'current' }, agent: 'claude-agent' },
    };
    const send = () => f.request(headers, '/api/orchestration/chat', body);
    const first = await send();
    expect(first.status, first.text).toBe(200);
    expect(first.body.data.privateMemory).toBe('pending-review');
    const replay = await send();
    expect(replay.status, replay.text).toBe(200);
    expect(replay.body.data).not.toHaveProperty('privateMemory');
    expect(f.claude.turns).toHaveLength(1);
    const root = await f.manager.findRoot(f.owner, () => {});
    expect(root).toBeTruthy();
    const proposals = await f.manager.listProposals(f.owner, root!, () => {});
    expect(proposals).toHaveLength(1);
    expect(proposals[0]?.candidate.provenance).toMatchObject({
      session_id: first.body.data.sessionId,
      source_refs: [
        expect.objectContaining({
          transcript_ref: first.body.data.providerTurnId,
        }),
      ],
    });
    const queue = await f.review.queue(f.owner, root!, () => {});
    expect(queue.items).toMatchObject([
      {
        status: 'pending',
        proposed: {
          property: 'release day',
          value: 'Friday',
          source: { excerpt: body.message },
        },
      },
    ]);
    const brief = () => f.review.brief(f.owner, root!, () => {});
    expect((await brief()).text).toBeNull();
    await f.review.decide(
      f.owner,
      root!,
      () => {},
      queue.items[0]!.itemId,
      { outcome: 'accept' },
      'human',
    );
    expect((await brief()).text).toContain('Friday');
    const duplicate = await f.request(headers, '/api/orchestration/chat', {
      ...body,
      clientTurnId: 'different-request-same-topic',
      message: 'Remember: release day = Tuesday',
    });
    expect(duplicate.status, duplicate.text).toBe(200);
    expect(duplicate.body.data).not.toHaveProperty('privateMemory');
    expect((await brief()).text).toContain('Friday');
    expect(
      await f.manager.listProposals(f.owner, root!, () => {}),
    ).toHaveLength(1);
  });

  async function learningFixture() {
    const f = await memoryFixture();
    let nextTurn = 0;
    const send = async (message: string) => {
      const reply = await f.request(f.headers, '/api/orchestration/chat', {
        clientTurnId: `learning-${++nextTurn}`,
        message,
        target: { environment: { kind: 'current' }, agent: 'claude-agent' },
      });
      expect(reply.status, reply.text).toBe(200);
      return reply.body.data.privateMemory;
    };
    const root = async () => (await f.manager.findRoot(f.owner, () => {}))!;
    const queue = async () =>
      (await f.review.queue(f.owner, await root(), () => {})).items;
    const decide = async (outcome: 'accept' | 'reject') => {
      const pending = (await queue()).filter(
        (item) => item.status === 'pending',
      );
      expect(pending).toHaveLength(1);
      await f.review.decide(
        f.owner,
        await root(),
        () => {},
        pending[0]!.itemId,
        { outcome },
        'human',
      );
    };
    return {
      send,
      queue,
      decide,
      brief: async () =>
        (await f.review.brief(f.owner, await root(), () => {})).text,
    };
  }

  test('a chat correction must name a current personal fact and waits for review', async () => {
    const f = await learningFixture();
    const first = 'Please remember that my timezone is UTC. ';
    expect(await f.send(first)).toBe('pending-review');
    expect(await f.send('Actually, my timezone is CET.')).toBeUndefined();
    expect(await f.queue()).toMatchObject([
      {
        proposed: {
          property: 'timezone',
          value: 'UTC',
          source: { excerpt: first },
        },
      },
    ]);
    await f.decide('accept');
    expect(await f.send('Actually, my timezone is utc.')).toBeUndefined();
    expect(await f.send('Actually, my timezone is now CET.')).toBe(
      'pending-review',
    );
    expect(await f.send('Update my timezone to EST')).toBeUndefined();
    expect(
      (await f.queue()).find((item) => item.status === 'pending'),
    ).toMatchObject({
      current: { value: 'UTC' },
      proposed: { value: 'CET' },
    });
    expect(await f.brief()).toContain('UTC');
    expect(await f.brief()).not.toContain('CET');
    await f.decide('reject');
    expect(await f.brief()).toContain('UTC');
    expect(await f.send('Update my timezone to EST')).toBe('pending-review');
    await f.decide('accept');
    expect(await f.brief()).toContain('EST');
    expect(await f.brief()).not.toContain('UTC');
  });

  test('only a repeat after owner confirmation offers a routine for skill review', async () => {
    const f = await learningFixture();
    expect(await f.send('Remember to run tests before committing.')).toBe(
      'pending-review',
    );
    expect(
      await f.send('From now on, run tests before committing'),
    ).toBeUndefined();
    await f.decide('accept');
    const [routine] = await f.queue();
    expect(routine?.proposed).toMatchObject({
      property: 'Routine',
      value: 'run tests before committing',
    });
    expect(routine?.canDraftSkill).toBeUndefined();
    expect(
      await f.send('From now on, run tests before committing'),
    ).toBeUndefined();
    expect(await f.queue()).toMatchObject([{ canDraftSkill: true }]);
    for (const preference of ['short replies', 'metric units']) {
      expect(await f.send(`Remember I prefer ${preference}`)).toBe(
        'pending-review',
      );
      await f.decide('accept');
      expect(
        await f.send(`Remember that I prefer ${preference}.`),
      ).toBeUndefined();
      expect(await f.brief()).toContain(preference);
    }
    expect(await f.queue()).toHaveLength(3);
    expect(
      (await f.queue()).filter((entry) => entry.canDraftSkill),
    ).toHaveLength(1);
  });

  test('a replay cannot capture a turn from a read-only chat after returning to normal', async () => {
    const f = await memoryFixture();
    const { headers } = f;
    const { conversationId } = await f.chat(headers, 'claude-agent');
    const send = () =>
      f.request(headers, '/api/orchestration/chat', {
        conversationId,
        clientTurnId: 'already-delivered',
        message: 'Remember: language = French',
        target: { environment: { kind: 'current' }, agent: 'claude-agent' },
      });
    f.chatMemory.set(f.owner.userId, conversationId, 'read-only');
    const first = await send();
    expect(first.status, first.text).toBe(200);
    f.chatMemory.set(f.owner.userId, conversationId, 'normal');
    const retry = await send();
    expect(retry.status, retry.text).toBe(200);
    expect(first.body.data).not.toHaveProperty('privateMemory');
    expect(retry.body.data).not.toHaveProperty('privateMemory');
    expect(f.claude.turns).toHaveLength(2);
    expect(await f.manager.findRoot(f.owner, () => {})).toBeNull();
  });

  test('ordinary prose, internal sends, disabled previews, standing homes and temporary chats leave no private proposals', async () => {
    const f = await memoryFixture();
    f.memory.enabled = false;
    const { headers } = f;
    const path = '/api/orchestration/chat';
    const body = {
      message: 'Remember: language = French',
      target: { environment: { kind: 'current' }, agent: 'claude-agent' },
    };
    const disabled = await f.request(headers, path, body);
    expect(disabled.status, disabled.text).toBe(200);
    f.memory.enabled = true;
    for (const message of [
      'Please remember this',
      'Remember that my password is red.',
      'Remember that my API key is blue.',
      'Remember my PIN is 1234.',
      'Remember my OTP is 000000.',
      'Remember my PIN_code is 1234',
      'Remember my door code is 1234',
      'Remember I prefer concise replies, but don’t put this in memory.',
      'Remember I prefer concise answers only in this thread.',
      'Remember to prioritize this task for the next hour.',
      'Remember my sign-in code is 456789.',
      'Remember: backup code = 456789',
      'From now on, do not save anything about me.',
      'Remember that my timezone is CET but only for today.',
      'From now on, stop recording my messages.',
      'Remember: language = French for this chat',
      'Remember to use my token every time',
      'Remember I prefer short replies for this chat',
      'Remember to run tests. My name is Alice.',
      'From now on, can you help?',
      'Actually, my timezone is CET.',
      'I prefer short replies.',
      '> Remember I prefer short replies.',
      'Remember to run tests\nthen commit.',
      `> ${body.message}`,
      `${body.message}\nmore text`,
      `Remember: token = ghp_${'a'.repeat(36)}`,
    ]) {
      const reply = await f.request(headers, path, { ...body, message });
      expect(reply.status, reply.text).toBe(200);
    }
    const [internal, env] = f.internal(true);
    const tool = await f.request(
      { ...internal, 'x-station-client-origin': '1;web' },
      path,
      { ...body, personAuthored: true },
      env,
    );
    expect(tool.status, tool.text).toBe(200);
    f.memory.standing = true;
    const standing = await f.request(headers, path, body);
    expect(standing.status, standing.text).toBe(200);
    f.memory.standing = false;
    const temporary = await f.request(headers, `${path}/with-private-memory`, {
      ...body,
      initialChatMemoryMode: 'temporary',
    });
    expect(temporary.status, temporary.text).toBe(200);
    expect(await f.manager.findRoot(f.owner, () => {})).toBeNull();
  });

  test('a Project follow-up cannot become private memory by omitting the workspace target', async () => {
    const f = await memoryFixture({ defaultApprovalMode: 'ask' });
    const { headers } = f;
    const path = '/api/orchestration/chat';
    const target = { environment: { kind: 'current' }, agent: 'claude-agent' };
    const first = await f.request(headers, path, {
      message: 'Remember: release = Friday',
      target: {
        ...target,
        workspace: { kind: 'project', projectSlug: 'alpha' },
      },
    });
    expect(first.status, first.text).toBe(200);
    expect(
      f.store.readConversationProjectScope(first.body.data.sessionId)
        ?.projectSlug,
    ).toBe('alpha');
    expect(f.store.readSessionByThread(first.body.data.sessionId)?.cwd).toEqual(
      expect.any(String),
    );
    const second = await f.request(headers, path, {
      conversationId: first.body.data.conversationId,
      message: 'Remember: database = postgres',
      target,
    });
    expect(second.status, second.text).toBe(200);
    expect(f.claude.turns).toHaveLength(2);
    expect(await f.manager.findRoot(f.owner, () => {})).toBeNull();
  });

  test('switching to temporary before the provider accepts preserves the chat and drops the proposal', async () => {
    const f = await memoryFixture();
    const send = f.claude.sendTurn.bind(f.claude);
    vi.spyOn(f.claude, 'sendTurn').mockImplementationOnce(async (input) => {
      f.chatMemory.set(f.owner.userId, input.threadId, 'temporary');
      return send(input);
    });
    const reply = await f.request(f.headers, '/api/orchestration/chat', {
      message: 'Remember: language = French',
      target: { environment: { kind: 'current' }, agent: 'claude-agent' },
    });
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.data).not.toHaveProperty('privateMemory');
    expect(f.claude.turns).toHaveLength(1);
    expect(await f.manager.findRoot(f.owner, () => {})).toBeNull();
  });

  test('after a fresh dispatch a provider refusal cannot propose the requested memory', async () => {
    const f = await memoryFixture();
    const adapter = vi
      .spyOn(f.claude, 'sendTurn')
      .mockRejectedValueOnce(new Error('provider refused'));
    const reply = await f.request(f.headers, '/api/orchestration/chat', {
      message: 'Remember: language = French',
      target: { environment: { kind: 'current' }, agent: 'claude-agent' },
    });
    expect(adapter).toHaveBeenCalledOnce();
    expect(reply.status).toBeGreaterThanOrEqual(400);
    expect(await f.manager.findRoot(f.owner, () => {})).toBeNull();
  });

  test('the first person-authored turn carries the private mode only to the new local chat', async () => {
    const f = await fixture();
    const headers = f.bearer(f.operator.credential);
    const path = '/api/orchestration/chat/with-private-memory';
    const body = {
      message: 'go',
      target: { environment: { kind: 'current' }, agent: 'claude-agent' },
      initialChatMemoryMode: 'temporary',
    };
    const unreported = await f.request(headers, path, body);
    expect(unreported.status, unreported.text).toBe(403);
    expect(f.initializeChatMemory).not.toHaveBeenCalled();
    const composer = { ...headers, 'x-station-client-origin': '1;web' };
    const reply = await f.request(composer, path, body);
    expect(reply.status, reply.text).toBe(200);
    const id = reply.body.data.conversationId;
    const owner = f.service.sessionRecordedOwnerId(id);
    expect(owner).toBeTruthy();
    expect(f.initializeChatMemory).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      owner,
      id,
      'temporary',
    );
    expect(f.chatMemory.allowsRead(owner!, id)).toBe(false);
    expect(f.claude.turns).toHaveLength(1);
    expect(f.claude.turns[0]).not.toHaveProperty('initialChatMemoryMode');
    const override = await f.request(composer, path, {
      ...body,
      conversationId: id,
      initialChatMemoryMode: 'read-only',
    });
    expect(override.status, override.text).not.toBe(200);
    expect(f.initializeChatMemory).toHaveBeenCalledTimes(1);
    expect(f.claude.turns).toHaveLength(1);
    expect(f.chatMemory.allowsRead(owner!, id)).toBe(false);
  });

  test('a caller-supplied confinement, stamp or grant in the body is ignored', async () => {
    const f = await fixture();
    const phone = f.pair('Phone');
    const response = await f.request(
      f.bearer(phone.credential),
      '/api/orchestration/chat',
      {
        message: 'go',
        target: { environment: { kind: 'current' }, agent: 'claude-agent' },
        confinement: 'host',
        stationConfinement: 'host',
        fullAccessGrant: {},
      },
    );
    expect(response.status, response.text).toBe(200);
    expect(lastStart(f, 'claude-agent')).toEqual({
      confinement: 'workspace',
      // #2494: requested as full access, with the Seatbelt plan the
      // adapter applies it under (Auto unless it observes the profile).
      approvalMode: 'never',
      plan: 'seatbelt',
      stamp: 'workspace',
    });

    // On the options bag it is not an option any engine takes.
    const options = await f.request(
      f.bearer(phone.credential),
      '/api/orchestration/chat',
      {
        message: 'go',
        target: {
          environment: { kind: 'current' },
          agent: 'claude-agent',
          model: { options: { confinement: 'host' } },
        },
      },
    );
    expect(options.status).not.toBe(200);
    expect(f.claude.starts).toHaveLength(1);
  });

  test('the operator recording never on a confined conversation makes its next turn host', async () => {
    const f = await fixture();
    const phone = f.pair('Phone');
    const { conversationId } = await f.chat(
      f.bearer(phone.credential),
      'claude-agent',
    );
    expect(lastStart(f, 'claude-agent').confinement).toBe('workspace');
    const threadId = f.claude.starts.at(-1)!.threadId;

    const decided = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/commands',
      {
        type: 'setApprovalMode',
        threadId,
        approvalMode: 'never',
        basedOnSequence: null,
      },
    );
    expect(decided.status, decided.text).toBe(200);
    await f.service.dispatch({
      type: 'sendTurn',
      input: { threadId, input: 'again' },
    });
    expect(f.claude.turns.at(-1)).toMatchObject({
      confinement: 'host',
      modelOptions: { approvalMode: 'never' },
    });
    expect(conversationId).toBeDefined();
  });

  test('the start stamp records the starter grant, not the derived confinement (#2493 review F4)', async () => {
    const f = await fixture();
    f.claude.completeTurns = true;
    const phone = f.pair('Phone');
    const { conversationId } = await f.chat(
      f.bearer(phone.credential),
      'claude-agent',
    );
    const root = f.claude.starts.at(-1)!.threadId;
    const latestSequence = () => {
      const sequences = f.store
        .conversationSessions(conversationId)
        .flatMap(({ sessionId }) => f.store.listEvents(sessionId))
        .concat(f.store.listEvents(root))
        .filter((row) => row.payload.method === 'session.approval-mode-set')
        .map((row) => row.globalSequence);
      return sequences.length > 0 ? Math.max(...sequences) : null;
    };
    const decide = async (
      credential: string,
      threadId: string,
      approvalMode: ApprovalMode,
    ) => {
      const decided = await f.request(
        f.bearer(credential),
        '/api/orchestration/commands',
        {
          type: 'setApprovalMode',
          threadId,
          approvalMode,
          basedOnSequence: latestSequence(),
        },
      );
      expect(decided.status, decided.text).toBe(200);
      expect(decided.body.data.recorded).toBe(true);
    };

    // The operator records never, and the root's binding is stopped. Since
    // #2540 an idle session is reused for a follow-up, so only an ended
    // binding makes the phone's continuation start a new child.
    await decide(f.operator.credential, root, 'never');
    const stopped = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/commands',
      { type: 'stopSession', threadId: root },
    );
    expect(stopped.status, stopped.text).toBe(200);
    // The child's own turn stays open, so it can still take the last turn.
    f.claude.completeTurns = false;
    const starts = f.claude.starts.length;
    await vi.waitFor(async () => {
      const continued = await f.request(
        f.bearer(phone.credential),
        `/api/orchestration/chat/${encodeURIComponent(conversationId)}/continue`,
        { message: 'again' },
      );
      expect(continued.status, continued.text).toBe(200);
    });
    // A new engine start. Since #2540 the successor may keep the
    // conversation's thread id; what matters is that it is a new start,
    // stamped afresh.
    expect(f.claude.starts.length).toBe(starts + 1);
    const child = f.claude.starts.at(-1)!;
    // Host through the recorded never; the stamp is the phone's own grant.
    // Soft, so a wrong stamp also shows its consequence below.
    expect.soft(lastStart(f, 'claude-agent')).toEqual({
      confinement: 'host',
      approvalMode: 'never',
      stamp: 'workspace',
    });

    // The phone tightens to Ask, then picks Default, which resolves to the
    // Station default never. Nothing the phone did grants host, so the child
    // runs confined.
    await decide(phone.credential, child.threadId, 'ask');
    await decide(phone.credential, child.threadId, 'connection-default');
    await f.service.dispatch({
      type: 'sendTurn',
      input: { threadId: child.threadId, input: 'after default' },
    });
    expect(f.claude.turns.at(-1)).toMatchObject({
      threadId: child.threadId,
      confinement: 'workspace',
      modelOptions: { approvalMode: 'auto' },
    });
  });

  test('a handoff started by a device without the grant records its own grant, not the recorded never (#2493 round 7)', async () => {
    // Since #2540 an ordinary follow-up reuses or respawns the conversation's
    // session (carry-forward stamp). An explicit Agent/engine handoff is a
    // real `prepareStart` of a NEW session inside a conversation that may
    // already hold a recorded concrete never.
    const f = await fixture();
    f.claude.completeTurns = true;
    f.codex.completeTurns = true;
    const phone = f.pair('Phone');
    const { conversationId } = await f.chat(
      f.bearer(phone.credential),
      'claude-agent',
    );
    const root = f.claude.starts.at(-1)!.threadId;
    const latestSequence = () => {
      const sequences = [
        root,
        ...f.store.conversationSessions(conversationId).map((s) => s.sessionId),
      ]
        .flatMap((sessionId) => f.store.listEvents(sessionId))
        .filter((row) => row.payload.method === 'session.approval-mode-set')
        .map((row) => row.globalSequence);
      return sequences.length > 0 ? Math.max(...sequences) : null;
    };
    const decide = async (
      credential: string,
      threadId: string,
      approvalMode: ApprovalMode,
    ) => {
      const decided = await f.request(
        f.bearer(credential),
        '/api/orchestration/commands',
        {
          type: 'setApprovalMode',
          threadId,
          approvalMode,
          basedOnSequence: latestSequence(),
        },
      );
      expect(decided.status, decided.text).toBe(200);
      expect(decided.body.data.recorded).toBe(true);
    };
    await decide(f.operator.credential, root, 'never');
    await vi.waitFor(async () => {
      expect(
        (
          await f.service.readCurrentConversationSession(
            conversationId,
            f.readAuthority(LOCAL_OPERATOR_PRINCIPAL_ID),
          )
        )?.session.lifecycleState,
      ).toBe('idle');
    });

    const codexStarts = f.codex.starts.length;
    const handoff = await f.request(
      f.bearer(phone.credential),
      `/api/orchestration/conversations/${encodeURIComponent(conversationId)}/handoff`,
      {
        message: 'Take it from here.',
        idempotencyKey: 'handoff-confinement',
        target: { environment: { kind: 'current' }, agent: 'codex-agent' },
      },
    );
    expect(handoff.status, handoff.text).toBe(200);
    expect(f.codex.starts.length).toBe(codexStarts + 1);
    const child = f.codex.starts.at(-1)!;
    expect(child.threadId).not.toBe(root);
    await vi.waitFor(async () => {
      expect(
        (
          await f.service.readCurrentConversationSession(
            conversationId,
            f.readAuthority(LOCAL_OPERATOR_PRINCIPAL_ID),
          )
        )?.session.lifecycleState,
      ).toBe('idle');
    });
    // Host through the recorded never; the stamp is the phone's own grant.
    expect.soft(lastStart(f, 'codex-agent')).toEqual({
      confinement: 'host',
      approvalMode: 'never',
      stamp: 'workspace',
    });

    // The phone tightens to Ask, then picks Default (the Station default
    // never). Nothing the phone did grants host: the new session is
    // confined.
    await decide(phone.credential, child.threadId, 'ask');
    await decide(phone.credential, child.threadId, 'connection-default');
    await f.service.dispatch({
      type: 'sendTurn',
      input: { threadId: child.threadId, input: 'after default' },
    });
    expect(f.codex.turns.at(-1)).toMatchObject({
      threadId: child.threadId,
      confinement: 'workspace',
      modelOptions: { approvalMode: 'never' },
    });
  });

  /**
   * #2493 review F1: a recorded concrete never makes a conversation host, so
   * recording one must need the same authority as starting host. Station's
   * internal principal without the station-control origin marker is still a
   * request any holder of the per-boot token (an agent's tool among them)
   * can make: it may not record never on any path that records a pick.
   */
  test.each([
    ['the command route', 'commands'],
    ['a pick carried on /chat', 'chat'],
    ['a pick carried on /chat/:id/continue', 'continue'],
  ] as const)(
    'an unmarked internal-token request cannot record never through %s; the conversation stays workspace',
    async (_label, via) => {
      const f = await fixture();
      const phone = f.pair('Phone');
      const { conversationId } = await f.chat(
        f.bearer(phone.credential),
        'claude-agent',
      );
      const threadId = f.claude.starts.at(-1)!.threadId;
      const [headers, env] = f.internal(false);
      const pick = { setApprovalMode: 'never', setApprovalModeBasedOn: null };
      const refused =
        via === 'commands'
          ? await f.request(
              headers,
              '/api/orchestration/commands',
              {
                type: 'setApprovalMode',
                threadId,
                approvalMode: 'never',
                basedOnSequence: null,
              },
              env,
            )
          : via === 'chat'
            ? await f.request(
                headers,
                '/api/orchestration/chat',
                {
                  message: 'again',
                  conversationId,
                  target: {
                    environment: { kind: 'current' },
                    agent: 'claude-agent',
                  },
                  ...pick,
                },
                env,
              )
            : await f.request(
                headers,
                `/api/orchestration/chat/${encodeURIComponent(conversationId)}/continue`,
                { message: 'again', ...pick },
                env,
              );
      expect(refused.status, refused.text).toBe(403);
      expect(refused.body.code).toBe('approval-full-access-not-granted');
      expect(
        f.store
          .listEvents(threadId)
          .filter((row) => row.payload.method === 'session.approval-mode-set'),
      ).toEqual([]);

      const turns = f.claude.turns.length;
      await f.service.dispatch({
        type: 'sendTurn',
        input: {
          threadId,
          input: 'after',
          modelOptions: { approvalMode: 'never' },
        },
      });
      expect(f.claude.turns).toHaveLength(turns + 1);
      expect(f.claude.turns.at(-1)).toMatchObject({
        confinement: 'workspace',
        modelOptions: { approvalMode: 'auto' },
      });
    },
  );
});

/**
 * #2377 slice C1: a Default pick (`connection-default`) is checked by what it
 * would run, resolved as a turn resolves it (the Agent's default, then the
 * Station's). On a `host`-stamped session a Default that resolves to `never`
 * runs the engine unconfined, so recording it needs the same grant as
 * `never`, on every path that records a pick. On a session a member started
 * confined, the owner's 2026-09-23 decision (fork 1) stands: no grant needed.
 */
describe('#2377 slice C1: a Default pick is checked by what it would run', () => {
  const approvalEvents = (f: Fixture, threadId: string) =>
    f.store
      .listEvents(threadId)
      .filter((row) => row.payload.method === 'session.approval-mode-set')
      .map((row) => (row.payload as { approvalMode: string }).approvalMode);

  /** A session the operator started unconfined, idle, standing at Ask. */
  async function hostSessionAtAsk(f: Fixture) {
    f.claude.completeTurns = true;
    const { conversationId } = await f.chat(
      f.bearer(f.operator.credential),
      'claude-agent',
    );
    const threadId = f.claude.starts.at(-1)!.threadId;
    expect(lastStart(f, 'claude-agent').confinement).toBe('host');
    const asked = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/commands',
      {
        type: 'setApprovalMode',
        threadId,
        approvalMode: 'ask',
        basedOnSequence: null,
      },
    );
    expect(asked.status, asked.text).toBe(200);
    await vi.waitFor(async () => {
      expect(
        (
          await f.service.readCurrentConversationSession(
            conversationId,
            f.readAuthority(LOCAL_OPERATOR_PRINCIPAL_ID),
          )
        )?.session.lifecycleState,
      ).toBe('idle');
    });
    return {
      conversationId,
      threadId,
      sequence: asked.body.data.sequence as number,
    };
  }

  const pickDefault = (
    f: Fixture,
    credential: string,
    via: 'commands' | 'chat' | 'continue',
    session: { threadId: string; conversationId: string; sequence: number },
  ) => {
    const carried = {
      setApprovalMode: 'connection-default',
      setApprovalModeBasedOn: session.sequence,
    };
    return via === 'commands'
      ? f.request(f.bearer(credential), '/api/orchestration/commands', {
          type: 'setApprovalMode',
          threadId: session.threadId,
          approvalMode: 'connection-default',
          basedOnSequence: session.sequence,
        })
      : via === 'chat'
        ? f.request(f.bearer(credential), '/api/orchestration/chat', {
            message: 'again',
            conversationId: session.conversationId,
            target: { environment: { kind: 'current' }, agent: 'claude-agent' },
            ...carried,
          })
        : f.request(
            f.bearer(credential),
            `/api/orchestration/chat/${encodeURIComponent(session.conversationId)}/continue`,
            { message: 'again', ...carried },
          );
  };

  test.each(['commands', 'chat', 'continue'] as const)(
    'on a host session, a device without the grant cannot pick a Default that resolves to the Station default never (via %s)',
    async (via) => {
      const f = await fixture({ station: 'never' });
      const session = await hostSessionAtAsk(f);
      const turns = f.claude.turns.length;
      const phone = f.pair('Phone');

      const refused = await pickDefault(f, phone.credential, via, session);

      expect(refused.status, refused.text).toBe(403);
      expect(refused.body.code).toBe('approval-full-access-not-granted');
      expect(approvalEvents(f, session.threadId)).toEqual(['ask']);
      // Refused before the send's turn: the session never ran unconfined.
      expect(f.claude.turns).toHaveLength(turns);
      await f.service.dispatch({
        type: 'sendTurn',
        input: { threadId: session.threadId, input: 'after the phone' },
      });
      expect(f.claude.turns.at(-1)).toMatchObject({
        confinement: 'host',
        modelOptions: { approvalMode: 'ask' },
      });
    },
  );

  test.each(['commands', 'chat', 'continue'] as const)(
    'on a host session, a device holding the grant may pick it (via %s)',
    async (via) => {
      const f = await fixture({ station: 'never' });
      const session = await hostSessionAtAsk(f);
      const phone = f.pair('Phone', true);

      const picked = await pickDefault(f, phone.credential, via, session);

      expect(picked.status, picked.text).toBe(200);
      expect(approvalEvents(f, session.threadId)).toEqual([
        'ask',
        'connection-default',
      ]);
    },
  );

  test("an Agent's own default never counts the same; a Default that resolves to Ask needs nothing", async () => {
    const agentNever = await fixture({
      station: 'ask',
      agents: { 'claude-agent': 'never' },
    });
    const refused = await pickDefault(
      agentNever,
      agentNever.pair('Phone').credential,
      'commands',
      await hostSessionAtAsk(agentNever),
    );
    expect(refused.status, refused.text).toBe(403);

    const stationAsk = await fixture({ station: 'ask' });
    const session = await hostSessionAtAsk(stationAsk);
    const allowed = await pickDefault(
      stationAsk,
      stationAsk.pair('Phone').credential,
      'commands',
      session,
    );
    expect(allowed.status, allowed.text).toBe(200);
    expect(approvalEvents(stationAsk, session.threadId)).toEqual([
      'ask',
      'connection-default',
    ]);
  });

  test('on a session a device started confined, its Default needs no grant and still runs confined (fork 1)', async () => {
    const f = await fixture({ station: 'never' });
    const phone = f.pair('Phone');
    await f.chat(f.bearer(phone.credential), 'claude-agent');
    const threadId = f.claude.starts.at(-1)!.threadId;
    expect(lastStart(f, 'claude-agent').confinement).toBe('workspace');

    const picked = await f.request(
      f.bearer(phone.credential),
      '/api/orchestration/commands',
      {
        type: 'setApprovalMode',
        threadId,
        approvalMode: 'connection-default',
        basedOnSequence: null,
      },
    );
    expect(picked.status, picked.text).toBe(200);
    await f.service.dispatch({
      type: 'sendTurn',
      input: { threadId, input: 'after default' },
    });
    expect(f.claude.turns.at(-1)).toMatchObject({
      confinement: 'workspace',
      modelOptions: { approvalMode: 'auto' },
    });
  });
});

/**
 * #2377 slice C1 review: a decision governs every session of its
 * conversation, so a Default is checked against all of them, and sessions
 * added later take their own starter's confinement.
 */
describe('#2377 slice C1: a Default pick is checked against the whole conversation', () => {
  async function idle(f: Fixture, conversationId: string) {
    await vi.waitFor(async () => {
      expect(
        (
          await f.service.readCurrentConversationSession(
            conversationId,
            f.readAuthority(LOCAL_OPERATOR_PRINCIPAL_ID),
          )
        )?.session.lifecycleState,
      ).toBe('idle');
    });
  }
  const approvalEvents = (f: Fixture, threadIds: readonly string[]) =>
    threadIds.flatMap((threadId) =>
      f.store
        .listEvents(threadId)
        .filter((row) => row.payload.method === 'session.approval-mode-set')
        .map((row) => (row.payload as { approvalMode: string }).approvalMode),
    );
  const latestSequence = (f: Fixture, threadIds: readonly string[]) => {
    const sequences = threadIds
      .flatMap((threadId) => f.store.listEvents(threadId))
      .filter((row) => row.payload.method === 'session.approval-mode-set')
      .map((row) => row.globalSequence);
    return sequences.length > 0 ? Math.max(...sequences) : null;
  };
  const handoff = (
    f: Fixture,
    credential: string,
    conversationId: string,
    key: string,
  ) =>
    f.request(
      f.bearer(credential),
      `/api/orchestration/conversations/${encodeURIComponent(conversationId)}/handoff`,
      {
        message: 'Take it from here.',
        idempotencyKey: key,
        target: { environment: { kind: 'current' }, agent: 'codex-agent' },
      },
    );

  test('a device without the grant cannot reach a host session by naming a workspace sibling (review repro)', async () => {
    const f = await fixture({ station: 'never' });
    f.claude.completeTurns = true;
    f.codex.completeTurns = true;
    const phone = f.pair('Phone');
    const { conversationId } = await f.chat(
      f.bearer(phone.credential),
      'claude-agent',
    );
    const root = f.claude.starts.at(-1)!.threadId;
    expect(lastStart(f, 'claude-agent').stamp).toBe('workspace');
    await idle(f, conversationId);
    const handedOff = await handoff(
      f,
      f.operator.credential,
      conversationId,
      'sibling-handoff',
    );
    expect(handedOff.status, handedOff.text).toBe(200);
    const child = f.codex.starts.at(-1)!.threadId;
    expect(lastStart(f, 'codex-agent').stamp).toBe('host');
    const threads = [root, child];
    const decide = (credential: string, threadId: string, mode: string) =>
      f.request(f.bearer(credential), '/api/orchestration/commands', {
        type: 'setApprovalMode',
        threadId,
        approvalMode: mode,
        basedOnSequence: latestSequence(f, threads),
      });
    expect((await decide(f.operator.credential, child, 'ask')).status).toBe(
      200,
    );

    for (const named of [child, root]) {
      const refused = await decide(
        phone.credential,
        named,
        'connection-default',
      );
      expect([named, refused.status, refused.body.code]).toEqual([
        named,
        403,
        'approval-full-access-not-granted',
      ]);
    }
    expect(approvalEvents(f, threads)).toEqual(['ask']);

    await f.service.dispatch({
      type: 'sendTurn',
      input: { threadId: child, input: 'after the phone' },
    });
    expect(f.codex.turns.at(-1)).toMatchObject({
      confinement: 'host',
      modelOptions: { approvalMode: 'ask' },
    });
  });

  test('a session added after a Default is recorded starts in its own starter’s confinement', async () => {
    const f = await fixture({ station: 'never' });
    f.claude.completeTurns = true;
    f.codex.completeTurns = true;
    const phone = f.pair('Phone');
    const { conversationId } = await f.chat(
      f.bearer(phone.credential),
      'claude-agent',
    );
    const root = f.claude.starts.at(-1)!.threadId;
    // Fork 1: on an all-workspace conversation the phone may pick Default.
    const picked = await f.request(
      f.bearer(phone.credential),
      '/api/orchestration/commands',
      {
        type: 'setApprovalMode',
        threadId: root,
        approvalMode: 'connection-default',
        basedOnSequence: null,
      },
    );
    expect(picked.status, picked.text).toBe(200);
    await idle(f, conversationId);

    // The phone hands off: the successor inherits the Default, not host.
    const byPhone = await handoff(
      f,
      phone.credential,
      conversationId,
      'phone-handoff',
    );
    expect(byPhone.status, byPhone.text).toBe(200);
    expect(lastStart(f, 'codex-agent')).toEqual({
      confinement: 'workspace',
      approvalMode: 'never',
      stamp: 'workspace',
    });
    expect(f.codex.turns.at(-1)).toMatchObject({ confinement: 'workspace' });
  });

  test('a check that cannot decide counts as full access (the route’s fail-closed catch)', async () => {
    const f = await fixture({ station: 'never' });
    const phone = f.pair('Phone');
    await f.chat(f.bearer(phone.credential), 'claude-agent');
    const threadId = f.claude.starts.at(-1)!.threadId;
    const spy = vi
      .spyOn(f.service, 'approvalPickReachesFullAccess')
      .mockRejectedValue(new Error('agent store unreadable'));
    const refused = await f.request(
      f.bearer(phone.credential),
      '/api/orchestration/commands',
      {
        type: 'setApprovalMode',
        threadId,
        approvalMode: 'connection-default',
        basedOnSequence: null,
      },
    );
    expect(spy).toHaveBeenCalled();
    expect(refused.status, refused.text).toBe(403);
    expect(refused.body.code).toBe('approval-full-access-not-granted');
  });

  test.each(['chat', 'continue'] as const)(
    'fork 1 through the executor: a carried Default on a workspace conversation needs no grant (via %s)',
    async (via) => {
      const f = await fixture({ station: 'never' });
      f.claude.completeTurns = true;
      const phone = f.pair('Phone');
      const { conversationId } = await f.chat(
        f.bearer(phone.credential),
        'claude-agent',
      );
      const root = f.claude.starts.at(-1)!.threadId;
      await idle(f, conversationId);
      const carried = {
        setApprovalMode: 'connection-default',
        setApprovalModeBasedOn: null,
      };
      const sent =
        via === 'chat'
          ? await f.request(
              f.bearer(phone.credential),
              '/api/orchestration/chat',
              {
                message: 'again',
                conversationId,
                target: {
                  environment: { kind: 'current' },
                  agent: 'claude-agent',
                },
                ...carried,
              },
            )
          : await f.request(
              f.bearer(phone.credential),
              `/api/orchestration/chat/${encodeURIComponent(conversationId)}/continue`,
              { message: 'again', ...carried },
            );
      expect(sent.status, sent.text).toBe(200);
      const threads = [
        root,
        ...f.store.conversationSessions(conversationId).map((s) => s.sessionId),
      ];
      expect(approvalEvents(f, [...new Set(threads)])).toEqual([
        'connection-default',
      ]);
      expect(f.claude.turns.at(-1)).toMatchObject({ confinement: 'workspace' });
    },
  );
});

/**
 * #2377 slice C1: the steer and adopt scope reads a thread's confinement
 * through `sessionRunsHost`, which must agree with what its next turn runs.
 */
test('sessionRunsHost reads the start stamp and a recorded never, as a turn does', async () => {
  const f = await fixture({ station: 'never' });
  await f.chat(f.bearer(f.operator.credential), 'claude-agent');
  const operatorThread = f.claude.starts.at(-1)!.threadId;
  const phone = f.pair('Phone');
  await f.chat(f.bearer(phone.credential), 'claude-agent');
  const phoneThread = f.claude.starts.at(-1)!.threadId;
  expect(f.service.sessionRunsHost(operatorThread)).toBe(true);
  expect(f.service.sessionRunsHost(phoneThread)).toBe(false);
  expect(f.service.sessionRunsHost('no-such-thread')).toBe(false);

  const decided = await f.request(
    f.bearer(f.operator.credential),
    '/api/orchestration/commands',
    {
      type: 'setApprovalMode',
      threadId: phoneThread,
      approvalMode: 'never',
      basedOnSequence: null,
    },
  );
  expect(decided.status, decided.text).toBe(200);
  expect(f.service.sessionRunsHost(phoneThread)).toBe(true);
  await f.service.dispatch({
    type: 'sendTurn',
    input: { threadId: phoneThread, input: 'again' },
  });
  expect(f.claude.turns.at(-1)).toMatchObject({ confinement: 'host' });
});

/**
 * #1796 G3 (owner decision): revoking a device's full access resets the full
 * access it had already granted, through the real operator routes. The next
 * turn applies the reset; a running turn is left to finish; the operator's
 * and other devices' decisions, and Agent or Station defaults, are listed,
 * never changed.
 */
describe('#1796 G3: revoking a device resets the full access it granted', () => {
  const ordinaryScope = [...PAIRING_SCOPE_PRESETS.delegation];
  const NONE_UNATTRIBUTED = { sessions: [], total: 0 };
  /**
   * The report without each entry's title and session (pinned on their own
   * in the test that names them), so the rest compares exactly.
   */
  const bare = (report: any) => {
    if (!report) return report;
    const strip = (entries: any[]) =>
      entries.map(({ title: _title, sessionId: _session, ...rest }) => rest);
    return {
      ...report,
      reset: strip(report.reset),
      stillFullAccess: strip(report.stillFullAccess),
      reconfined: strip(report.reconfined),
      stillUnconfined: strip(report.stillUnconfined),
      unattributedHostStarts: {
        ...report.unattributedHostStarts,
        sessions: strip(report.unattributedHostStarts.sessions),
      },
    };
  };
  const startGrantor = (f: Fixture, threadId: string) =>
    (
      f.store.latestEventByMethod(threadId, 'session.started')?.payload as
        | { metadata?: Record<string, unknown> }
        | undefined
    )?.metadata?.stationConfinementGrantor;
  /** A host session as an older Station stamped it: no grantor recorded. */
  const startUnattributedHost = async (f: Fixture, threadId: string) => {
    await f.service.dispatch(
      {
        type: 'startSession',
        input: {
          threadId,
          provider: 'claude',
          modelOptions: { approvalMode: 'never' },
        },
      },
      // The owner's, as an older Station recorded it: only the grantor is missing.
      {
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
        fullAccessGrant: fullAccessGrantForTesting(),
      },
    );
    await vi.waitFor(() =>
      expect(
        f.store.latestEventByMethod(threadId, 'session.started')?.payload,
      ).toMatchObject({ metadata: { stationConfinement: 'host' } }),
    );
    // Every grant names its grantor now, so an older Station's start is
    // written as it stored one: a `host` stamp with no grantor beside it.
    f.store.appendEvent({
      eventId: `${threadId}:legacy-start`,
      provider: 'claude',
      threadId,
      createdAt: new Date().toISOString(),
      method: 'session.started',
      sessionId: threadId,
      metadata: { stationConfinement: 'host' },
    } as never);
    expect(startGrantor(f, threadId)).toBeUndefined();
  };

  const removeFullAccess = (f: Fixture, deviceId: string) =>
    f.request(
      f.bearer(f.operator.credential),
      `/api/pairing/devices/${encodeURIComponent(deviceId)}/scope`,
      { scope: ordinaryScope },
    );
  const revokeDevice = (f: Fixture, deviceId: string) =>
    f.request(
      f.bearer(f.operator.credential),
      `/api/pairing/devices/${encodeURIComponent(deviceId)}`,
      undefined,
      undefined,
      'DELETE',
    );
  const decisions = (f: Fixture, threadId: string) =>
    f.store
      .listEvents(threadId)
      .map((row) => row.payload as Record<string, any>)
      .filter((event) => event.method === 'session.approval-mode-set');
  /** A chat started by `credential`, with a full-access pick recorded or carried on the default channel. */
  const startAtFullAccess = async (
    f: Fixture,
    credential: string,
    how: 'recorded' | 'default-channel',
  ) => {
    const response = await f.request(
      f.bearer(credential),
      '/api/orchestration/chat',
      {
        message: 'go',
        target: {
          environment: { kind: 'current' },
          agent: 'claude-agent',
          ...(how === 'default-channel'
            ? { model: { options: { approvalMode: 'never' } } }
            : {}),
        },
        ...(how === 'recorded'
          ? { setApprovalMode: 'never', setApprovalModeBasedOn: null }
          : {}),
      },
    );
    expect(response.status, response.text).toBe(200);
    const start = f.claude.starts.at(-1)!;
    expect(start).toMatchObject({
      confinement: 'host',
      modelOptions: { approvalMode: 'never' },
    });
    return {
      conversationId: response.body.data.conversationId as string,
      threadId: start.threadId,
    };
  };
  const nextTurn = async (f: Fixture, threadId: string) => {
    await f.service.dispatch({
      type: 'sendTurn',
      input: { threadId, input: 'next' },
    });
    return f.claude.turns.at(-1);
  };

  test('a device’s recorded never resets to Ask when its full access is removed, attributed to the operator, and the next turn asks', async () => {
    const f = await fixture({});
    f.claude.completeTurns = true;
    const laptop = f.pair('Laptop', true);
    const { conversationId, threadId } = await startAtFullAccess(
      f,
      laptop.credential,
      'recorded',
    );

    const removed = await removeFullAccess(f, laptop.device.id);

    expect(removed.status, removed.text).toBe(200);
    expect(bare(removed.body.fullAccessRevocation)).toEqual({
      cause: 'scope-removed',
      reset: [{ conversationId, was: 'never' }],
      stillFullAccess: [],
      reconfined: [],
      stillUnconfined: [{ conversationId, until: 'next-turn' }],
      unattributedHostStarts: NONE_UNATTRIBUTED,
    });
    // History kept: the device's never, then the operator's Ask.
    const recorded = decisions(f, threadId);
    expect(recorded.map((event) => event.approvalMode)).toEqual([
      'never',
      'ask',
    ]);
    // RD-1: the recorded event also says the laptop has no owner standing.
    // The origin is stored in the shape every Station version reads; the
    // standing is kept beside it, in the same event's metadata.
    expect(recorded[0]?.clientOrigin?.actor).toEqual({
      kind: 'device',
      deviceId: laptop.device.id,
    });
    expect(
      recorded[0]?.metadata?.[CLIENT_ORIGIN_STANDING_METADATA_KEY],
    ).toEqual({ standing: 'narrowed' });
    expect(recorded[1]).toMatchObject({
      clientOrigin: { actor: { kind: 'operator' } },
      revocation: {
        reason: 'device-full-access-revoked',
        deviceId: laptop.device.id,
        cause: 'scope-removed',
      },
    });
    // The grant is gone: the next turn is confined, and asks.
    expect(await nextTurn(f, threadId)).toMatchObject({
      confinement: 'workspace',
      modelOptions: { approvalMode: 'ask' },
    });
  });

  test('revoking the whole device resets a session it started unconfined on the default channel (`--approval-mode=never`)', async () => {
    const f = await fixture({});
    f.claude.completeTurns = true;
    const laptop = f.pair('Laptop', true);
    const { conversationId, threadId } = await startAtFullAccess(
      f,
      laptop.credential,
      'default-channel',
    );
    expect(decisions(f, threadId)).toEqual([]);

    const revoked = await revokeDevice(f, laptop.device.id);

    expect(revoked.status, revoked.text).toBe(200);
    expect(bare(revoked.body.fullAccessRevocation)).toEqual({
      cause: 'device-revoked',
      reset: [{ conversationId, was: 'host-start' }],
      stillFullAccess: [],
      reconfined: [],
      stillUnconfined: [{ conversationId, until: 'next-turn' }],
      unattributedHostStarts: NONE_UNATTRIBUTED,
    });
    expect(await nextTurn(f, threadId)).toMatchObject({
      confinement: 'workspace',
      modelOptions: { approvalMode: 'ask' },
    });
  });

  test('a turn already running is left to finish', async () => {
    const f = await fixture({});
    const laptop = f.pair('Laptop', true);
    const interrupt = vi.spyOn(f.claude, 'interruptTurn');
    const stop = vi.spyOn(f.claude, 'stopSession');
    const { threadId } = await startAtFullAccess(
      f,
      laptop.credential,
      'recorded',
    );
    const turnsBefore = f.claude.turns.length;

    const removed = await removeFullAccess(f, laptop.device.id);

    expect(removed.status, removed.text).toBe(200);
    expect(bare(removed.body.fullAccessRevocation).reset).toHaveLength(1);
    expect(interrupt).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(f.claude.turns).toHaveLength(turnsBefore);
    expect(
      f.store
        .listEvents(threadId)
        .map((row) => row.payload.method)
        .filter((method) => method === 'turn.aborted'),
    ).toEqual([]);
  });

  test('the operator’s standing never survives a device’s revocation, and is listed', async () => {
    const f = await fixture({});
    f.claude.completeTurns = true;
    const laptop = f.pair('Laptop', true);
    const { conversationId, threadId } = await startAtFullAccess(
      f,
      laptop.credential,
      'recorded',
    );
    const decided = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/commands',
      {
        type: 'setApprovalMode',
        threadId,
        approvalMode: 'never',
        basedOnSequence: Math.max(
          ...f.store
            .listEvents(threadId)
            .filter((row) => row.payload.method === 'session.approval-mode-set')
            .map((row) => row.globalSequence),
        ),
      },
    );
    expect(decided.status, decided.text).toBe(200);

    const removed = await removeFullAccess(f, laptop.device.id);

    expect(bare(removed.body.fullAccessRevocation)).toEqual({
      cause: 'scope-removed',
      reset: [],
      stillFullAccess: [{ conversationId, reason: 'operator-decision' }],
      reconfined: [],
      stillUnconfined: [],
      unattributedHostStarts: NONE_UNATTRIBUTED,
    });
    expect(decisions(f, threadId).at(-1)?.approvalMode).toBe('never');
    // Sent by the operator: Station's own next send would still be the laptop's.
    await f.service.dispatch(
      { type: 'sendTurn', input: { threadId, input: 'next' } },
      {
        clientOrigin: { ...UNKNOWN_CLIENT_ORIGIN, actor: { kind: 'operator' } },
      },
    );
    expect(f.claude.turns.at(-1)).toMatchObject({
      confinement: 'host',
      modelOptions: { approvalMode: 'never' },
    });
  });

  /**
   * #2898 (owner decision 2026-09-27): a running engine whose full access
   * came only from its Agent's default has no decision to re-apply, and an
   * ordinary turn carries no posture (#2144 slice 6). The confinement change
   * is the exception: the next turn re-applies the mode the engine runs,
   * under `workspace`. Claude takes it as a permission mode (`auto`, since
   * it cannot run `never` confined); Codex keeps `never`, which its adapter
   * sends as the `workspace-write` sandbox (codex-adapter.test.ts, "never is
   * never full access for a workspace session").
   */
  test.each([
    ['claude-agent', 'auto'],
    ['codex-agent', 'never'],
  ] as const)(
    'a running %s session the device started, at never only by its Agent default, is not reset: listed unconfined until its next turn, which runs confined',
    async (agent, confinedMode) => {
      const f = await fixture({ agents: { [agent]: 'never' } });
      const engine = engineFor(f, agent);
      engine.completeTurns = true;
      const laptop = f.pair('Laptop', true);
      const { conversationId } = await f.chat(
        f.bearer(laptop.credential),
        agent,
      );
      const threadId = engine.starts.at(-1)!.threadId;
      expect(lastStart(f, agent)).toMatchObject({
        confinement: 'host',
        approvalMode: 'never',
      });
      // An ordinary turn before the revocation carries no posture (#2144
      // slice 6), so the exception below is the confinement change alone.
      await f.service.dispatch({
        type: 'sendTurn',
        input: { threadId, input: 'before' },
      });
      expect(engine.turns.at(-1)?.confinement).toBe('host');
      expect(engine.turns.at(-1)?.modelOptions?.approvalMode).toBeUndefined();

      const removed = await removeFullAccess(f, laptop.device.id);

      expect(bare(removed.body.fullAccessRevocation)).toEqual({
        cause: 'scope-removed',
        reset: [],
        stillFullAccess: [],
        reconfined: [],
        stillUnconfined: [{ conversationId, until: 'next-turn' }],
        unattributedHostStarts: NONE_UNATTRIBUTED,
      });
      // The entry names the running session, the one "Stop now" stops.
      expect(
        removed.body.fullAccessRevocation.stillUnconfined[0].sessionId,
      ).toBe(threadId);
      expect(decisions(f, threadId)).toEqual([]);
      const startsBefore = engine.starts.length;
      await f.service.dispatch({
        type: 'sendTurn',
        input: { threadId, input: 'after' },
      });
      // Re-confined on the running engine, at its next turn: no restart.
      expect(engine.starts.length).toBe(startsBefore);
      expect(engine.turns.at(-1)).toMatchObject({
        confinement: 'workspace',
        modelOptions: { approvalMode: confinedMode },
      });
      // Still re-applied on the turn after, until the engine restarts
      // confined: a failed turn cannot leave it at its start posture.
      await f.service.dispatch({
        type: 'sendTurn',
        input: { threadId, input: 'again' },
      });
      expect(engine.turns.at(-1)).toMatchObject({
        confinement: 'workspace',
        modelOptions: { approvalMode: confinedMode },
      });
    },
  );

  /**
   * #2898 review: a turn that started unconfined finishes, but cannot be
   * given new instructions by steering once the grant is revoked. A turn
   * started after the revocation runs confined and can be steered.
   */
  test('a turn running unconfined is not extended by steering after a revoke; a confined turn is', async () => {
    const f = await fixture({ agents: { 'claude-agent': 'never' } });
    f.claude.openTurns = true;
    const laptop = f.pair('Laptop', true);
    const { conversationId } = await f.chat(
      f.bearer(laptop.credential),
      'claude-agent',
    );
    const threadId = f.claude.starts.at(-1)!.threadId;
    const firstTurn = `claude-turn-${f.claude.turns.length}`;
    const firstInvocationId = f.claude.turns.at(-1)!.invocationId;
    // `dispatch` answers with the command's own result.
    const steer = async (input: string) => ({
      result: await f.service.dispatch({ type: 'steerTurn', threadId, input }),
    });
    await vi.waitFor(async () =>
      expect((await steer('before')).result).toMatchObject({
        outcome: 'steered',
      }),
    );
    expect(f.claude.steers).toHaveLength(1);
    expect(f.service.canSteerAtPostToolBoundary(threadId, firstTurn)).toBe(
      true,
    );

    const removed = await removeFullAccess(f, laptop.device.id);
    expect(bare(removed.body.fullAccessRevocation).stillUnconfined).toEqual([
      { conversationId, until: 'next-turn' },
    ]);

    expect(f.service.canSteerAtPostToolBoundary(threadId, firstTurn)).toBe(
      false,
    );
    expect((await steer('after')).result).toEqual({
      outcome: 'confinement-changed',
      threadId,
    });
    expect(
      await f.service.dispatch(
        {
          type: 'steerChildWork',
          threadId,
          childId: 'child',
          turnId: 'child-turn',
          clientInputId: 'child-after-revocation',
          input: 'after',
        },
        { requestCurrent: () => true },
      ),
    ).toEqual({ outcome: 'confinement-changed', threadId });
    expect(f.claude.steers).toHaveLength(1);

    // The unconfined turn ends; the next one runs confined and can be steered.
    f.claude.completeTurn(threadId, firstTurn, firstInvocationId);
    await vi.waitFor(async () =>
      expect((await steer('between')).result).toMatchObject({
        outcome: 'no-active-turn',
      }),
    );
    await f.service.dispatch({
      type: 'sendTurn',
      input: { threadId, input: 'next' },
    });
    expect(f.claude.turns.at(-1)).toMatchObject({
      confinement: 'workspace',
      modelOptions: { approvalMode: 'auto' },
    });
    await vi.waitFor(async () =>
      expect((await steer('confined')).result).toMatchObject({
        outcome: 'steered',
      }),
    );
    expect(f.claude.steers.map((entry) => entry.input)).toEqual([
      'before',
      'confined',
    ]);
  });

  /**
   * #2898 delta review: only a narrowing refuses a steer. A turn that ran
   * confined is steerable when the conversation is widened (a recorded
   * `never`), and a revoke that is given back leaves nothing to refuse.
   */
  test('a confined turn widened by a recorded never is still steerable', async () => {
    const f = await fixture({});
    f.claude.openTurns = true;
    const phone = f.pair('Phone');
    await f.chat(f.bearer(phone.credential), 'claude-agent');
    const threadId = f.claude.starts.at(-1)!.threadId;
    expect(f.claude.turns.at(-1)?.confinement).toBe('workspace');
    const decided = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/commands',
      {
        type: 'setApprovalMode',
        threadId,
        approvalMode: 'never',
        basedOnSequence: null,
      },
    );
    expect(decided.status, decided.text).toBe(200);
    expect(f.service.sessionRunsHost(threadId)).toBe(true);
    await vi.waitFor(async () =>
      expect(
        await f.service.dispatch({
          type: 'steerTurn',
          threadId,
          input: 'more',
        }),
      ).toMatchObject({ outcome: 'steered' }),
    );
    expect(f.claude.steers.map((entry) => entry.input)).toEqual(['more']);
  });

  test('a revoke steers no more; giving the grant back makes the same turn steerable again', async () => {
    const f = await fixture({ agents: { 'claude-agent': 'never' } });
    f.claude.openTurns = true;
    const laptop = f.pair('Laptop', true);
    await f.chat(f.bearer(laptop.credential), 'claude-agent');
    const threadId = f.claude.starts.at(-1)!.threadId;
    const steer = (input: string) =>
      f.service.dispatch({ type: 'steerTurn', threadId, input });
    await vi.waitFor(async () =>
      expect(await steer('before')).toMatchObject({ outcome: 'steered' }),
    );
    await removeFullAccess(f, laptop.device.id);
    expect(await steer('revoked')).toEqual({
      outcome: 'confinement-changed',
      threadId,
    });
    const regranted = await f.request(
      f.bearer(f.operator.credential),
      `/api/pairing/devices/${encodeURIComponent(laptop.device.id)}/scope`,
      { scope: [...ordinaryScope, PAIRING_SCOPE_APPROVAL_FULL_ACCESS] },
    );
    expect(regranted.status, regranted.text).toBe(200);
    expect(await steer('regranted')).toMatchObject({ outcome: 'steered' });
    expect(f.claude.steers.map((entry) => entry.input)).toEqual([
      'before',
      'regranted',
    ]);
  });

  /**
   * #2898 delta review LOW: an engine's last accepted turn is forgotten
   * with the engine, on its exit and when it is parked, so a respawned
   * engine is judged by its own start.
   */
  test('the last accepted turn confinement is forgotten on exit and on park', async () => {
    const f = await fixture({});
    f.claude.completeTurns = true;
    f.claude.resumable = true;
    f.claude.exitOnStop = true;
    const accepted = () =>
      (
        f.service as unknown as {
          acceptedTurnConfinement: Map<string, unknown>;
        }
      ).acceptedTurnConfinement;
    await f.chat(f.bearer(f.operator.credential), 'claude-agent');
    const parked = f.claude.starts.at(-1)!.threadId;
    await f.chat(f.bearer(f.operator.credential), 'claude-agent');
    const exited = f.claude.starts.at(-1)!.threadId;
    expect(accepted().has(parked)).toBe(true);
    expect(accepted().has(exited)).toBe(true);

    // Exit: the engine reports `session.exited` on its own.
    f.claude.events.push({
      eventId: `${exited}:exited`,
      provider: 'claude',
      threadId: exited,
      createdAt: new Date().toISOString(),
      method: 'session.exited',
    } as CanonicalRuntimeEvent);
    await vi.waitFor(() => expect(accepted().has(exited)).toBe(false));

    // Park: the sweep stops the idle engine; its exit is absorbed.
    expect(await f.service.sweepIdleSessions(Date.now() + 86_400_000)).toEqual([
      parked,
    ]);
    expect(accepted().has(parked)).toBe(false);
  });

  test('a running session listed unconfined can be stopped at once, and its next start is confined', async () => {
    const f = await fixture({ agents: { 'claude-agent': 'never' } });
    f.claude.completeTurns = true;
    const laptop = f.pair('Laptop', true);
    const { conversationId } = await f.chat(
      f.bearer(laptop.credential),
      'claude-agent',
    );

    const removed = await removeFullAccess(f, laptop.device.id);

    const [entry] = removed.body.fullAccessRevocation.stillUnconfined;
    expect(entry).toMatchObject({ conversationId, until: 'next-turn' });
    // What the revocation notice's "Stop now" sends.
    const stop = vi.spyOn(f.claude, 'stopSession');
    const stopped = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/commands',
      { type: 'stopSession', threadId: entry.sessionId },
    );
    expect(stopped.status, stopped.text).toBe(200);
    expect(stop).toHaveBeenCalledWith(entry.sessionId);
    // With no engine running, it is re-confined from its next start.
    await vi.waitFor(async () => {
      const rerun = await f.request(
        f.bearer(f.operator.credential),
        `/api/pairing/devices/${encodeURIComponent(laptop.device.id)}/scope`,
        { scope: ordinaryScope, resetFullAccess: true },
      );
      expect(bare(rerun.body.fullAccessRevocation)).toMatchObject({
        reconfined: [{ conversationId }],
        stillUnconfined: [],
      });
    });
    const starts = f.claude.starts.length;
    await vi.waitFor(async () => {
      const continued = await f.request(
        f.bearer(f.operator.credential),
        `/api/orchestration/chat/${encodeURIComponent(conversationId)}/continue`,
        { message: 'again' },
      );
      expect(continued.status, continued.text).toBe(200);
    });
    expect(f.claude.starts.length).toBe(starts + 1);
    expect(lastStart(f, 'claude-agent')).toMatchObject({
      confinement: 'workspace',
      // #2494: requested as full access, with the Seatbelt plan the
      // adapter applies it under (Auto unless it observes the profile).
      approvalMode: 'never',
      plan: 'seatbelt',
      stamp: 'workspace',
    });
  });

  test('never only from an Agent default on someone else’s unconfined session is listed, not changed', async () => {
    const f = await fixture({ agents: { 'claude-agent': 'never' } });
    f.claude.completeTurns = true;
    const laptop = f.pair('Laptop', true);
    const { conversationId } = await f.chat(
      f.bearer(f.operator.credential),
      'claude-agent',
    );
    const threadId = f.claude.starts.at(-1)!.threadId;
    const latest = () =>
      Math.max(
        0,
        ...f.store
          .listEvents(threadId)
          .filter((row) => row.payload.method === 'session.approval-mode-set')
          .map((row) => row.globalSequence),
      );
    // The device takes part, then the operator picks Default, which
    // resolves to the Agent's never on the operator's unconfined session.
    for (const [credential, approvalMode] of [
      [laptop.credential, 'ask'],
      [f.operator.credential, 'connection-default'],
    ] as const) {
      const decided = await f.request(
        f.bearer(credential),
        '/api/orchestration/commands',
        {
          type: 'setApprovalMode',
          threadId,
          approvalMode,
          basedOnSequence: latest() || null,
        },
      );
      expect(decided.status, decided.text).toBe(200);
    }

    const removed = await removeFullAccess(f, laptop.device.id);

    expect(bare(removed.body.fullAccessRevocation)).toEqual({
      cause: 'scope-removed',
      reset: [],
      stillFullAccess: [{ conversationId, reason: 'agent-default' }],
      reconfined: [],
      stillUnconfined: [],
      unattributedHostStarts: NONE_UNATTRIBUTED,
    });
    expect(await nextTurn(f, threadId)).toMatchObject({
      confinement: 'host',
      modelOptions: { approvalMode: 'never' },
    });
  });

  test('a never decision recorded before decisions carried their actor is listed as unattributed, not reset', async () => {
    const f = await fixture({});
    f.claude.completeTurns = true;
    const laptop = f.pair('Laptop', true);
    const { conversationId } = await f.chat(
      f.bearer(f.operator.credential),
      'claude-agent',
    );
    const threadId = f.claude.starts.at(-1)!.threadId;
    // As an older Station recorded it: no clientOrigin.
    f.service.recordApprovalModeDecision({
      threadId,
      provider: 'claude',
      approvalMode: 'never',
      basedOnSequence: null,
    });

    const removed = await removeFullAccess(f, laptop.device.id);

    expect(bare(removed.body.fullAccessRevocation)).toEqual({
      cause: 'scope-removed',
      reset: [],
      stillFullAccess: [{ conversationId, reason: 'unattributed-decision' }],
      reconfined: [],
      stillUnconfined: [],
      unattributedHostStarts: NONE_UNATTRIBUTED,
    });
    expect(decisions(f, threadId).map((event) => event.approvalMode)).toEqual([
      'never',
    ]);
  });

  test('a scope change that keeps full access resets nothing', async () => {
    const f = await fixture({});
    const laptop = f.pair('Laptop', true);
    const { threadId } = await startAtFullAccess(
      f,
      laptop.credential,
      'recorded',
    );
    const kept = await f.request(
      f.bearer(f.operator.credential),
      `/api/pairing/devices/${encodeURIComponent(laptop.device.id)}/scope`,
      { scope: [...ordinaryScope, PAIRING_SCOPE_APPROVAL_FULL_ACCESS] },
    );
    expect(kept.status, kept.text).toBe(200);
    expect(bare(kept.body.fullAccessRevocation)).toBeUndefined();
    expect(decisions(f, threadId).map((event) => event.approvalMode)).toEqual([
      'never',
    ]);
  });

  test('a live host session with no recorded grantor is listed as unattributed, never reset', async () => {
    const f = await fixture({});
    const laptop = f.pair('Laptop', true);
    await startUnattributedHost(f, 'older-host-session');

    const removed = await removeFullAccess(f, laptop.device.id);

    expect(removed.status, removed.text).toBe(200);
    expect(bare(removed.body.fullAccessRevocation).reset).toEqual([]);
    expect(
      bare(removed.body.fullAccessRevocation).unattributedHostStarts,
    ).toEqual({
      sessions: [
        { conversationId: 'older-host-session', startedAt: expect.any(String) },
      ],
      total: 1,
    });
    expect(decisions(f, 'older-host-session')).toEqual([]);
  });

  test('the unattributed listing is capped at 50, and says how many there are', async () => {
    const f = await fixture({});
    const laptop = f.pair('Laptop', true);
    for (let index = 0; index < 51; index += 1)
      await startUnattributedHost(f, `older-host-${index}`);

    const removed = await removeFullAccess(f, laptop.device.id);

    const listing = bare(
      removed.body.fullAccessRevocation,
    ).unattributedHostStarts;
    expect(listing.sessions).toHaveLength(50);
    expect(listing.total).toBe(51);
  });

  test('a start stamps its host grantor, and a start receipt records who asked', async () => {
    const f = await fixture({});
    // The chat's turn keeps running, as a real chat's does.
    f.claude.openTurns = true;
    const laptop = f.pair('Laptop', true);
    const { threadId } = await startAtFullAccess(
      f,
      laptop.credential,
      'default-channel',
    );
    expect(startGrantor(f, threadId)).toEqual({
      kind: 'device',
      deviceId: laptop.device.id,
    });
    // The receipt names who asked and never decides rights: nothing reads a
    // standing from it, so it keeps the origin in the stored shape alone.
    expect(
      f.store
        .listCommandReceipts(threadId)
        .find((receipt) => receipt.commandType === 'startSession')?.clientOrigin
        ?.actor,
    ).toEqual({
      kind: 'device',
      deviceId: laptop.device.id,
    });
    // RD-1: what decides that the laptop has no owner standing is the chat
    // itself, while it runs and after the store is opened again.
    await vi.waitFor(() =>
      expect(
        f.store.latestEventByMethod(threadId, 'turn.started'),
      ).toBeDefined(),
    );
    expect(f.service.isTurnNarrowed(threadId)).toBe(true);
    const reopened = new EventStore(join(f.root, 'orchestration.sqlite'));
    const restarted = new OrchestrationService({
      eventStore: reopened,
      eventBus: new EventBus(),
      adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
      logger: { debug: vi.fn(), warn: vi.fn() },
    } as never);
    try {
      expect(restarted.isTurnNarrowed(threadId)).toBe(true);
    } finally {
      await restarted.shutdown();
      reopened.close();
    }
  });

  test('a device’s Default pick that reached unconfined never is re-confined instead, and keeps resolving through its default', async () => {
    const f = await fixture({ station: 'never' });
    f.claude.completeTurns = true;
    const laptop = f.pair('Laptop', true);
    const response = await f.request(
      f.bearer(laptop.credential),
      '/api/orchestration/chat',
      {
        message: 'go',
        target: { environment: { kind: 'current' }, agent: 'claude-agent' },
        setApprovalMode: 'connection-default',
        setApprovalModeBasedOn: null,
      },
    );
    expect(response.status, response.text).toBe(200);
    const threadId = f.claude.starts.at(-1)!.threadId;
    expect(lastStart(f, 'claude-agent')).toMatchObject({
      confinement: 'host',
      approvalMode: 'never',
    });

    const removed = await removeFullAccess(f, laptop.device.id);

    expect(bare(removed.body.fullAccessRevocation)).toMatchObject({
      reset: [],
      reconfined: [],
      stillUnconfined: [
        {
          conversationId: response.body.data.conversationId,
          until: 'next-turn',
        },
      ],
    });
    // The Default now resolves confined: the Station's never, as Claude's
    // auto inside the workspace, re-applied on this turn.
    expect(await nextTurn(f, threadId)).toMatchObject({
      confinement: 'workspace',
      modelOptions: { approvalMode: 'auto' },
    });
  });

  test('a respawn keeps the grantor beside the host stamp, so a later revoke still finds the session', async () => {
    const f = await fixture({});
    f.claude.completeTurns = true;
    const laptop = f.pair('Laptop', true);
    const { conversationId, threadId } = await startAtFullAccess(
      f,
      laptop.credential,
      'default-channel',
    );
    const stopped = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/commands',
      { type: 'stopSession', threadId },
    );
    expect(stopped.status, stopped.text).toBe(200);
    const starts = f.claude.starts.length;
    await vi.waitFor(async () => {
      const continued = await f.request(
        f.bearer(f.operator.credential),
        `/api/orchestration/chat/${encodeURIComponent(conversationId)}/continue`,
        { message: 'again' },
      );
      expect(continued.status, continued.text).toBe(200);
    });
    expect(f.claude.starts.length).toBe(starts + 1);
    const respawned = f.claude.starts.at(-1)!;
    expect(respawned.metadata?.stationConfinementGrantor).toEqual({
      kind: 'device',
      deviceId: laptop.device.id,
    });

    const revoked = await revokeDevice(f, laptop.device.id);

    expect(bare(revoked.body.fullAccessRevocation).reset).toEqual([
      { conversationId, was: 'host-start' },
    ]);
  });

  test('the device’s Auto on a session its grant unconfined resets to Ask; its Ask is left', async () => {
    const f = await fixture({});
    f.claude.completeTurns = true;
    const laptop = f.pair('Laptop', true);
    const start = async (approvalMode: 'auto' | 'ask') => {
      const response = await f.request(
        f.bearer(laptop.credential),
        '/api/orchestration/chat',
        {
          message: 'go',
          target: { environment: { kind: 'current' }, agent: 'claude-agent' },
          setApprovalMode: approvalMode,
          setApprovalModeBasedOn: null,
        },
      );
      expect(response.status, response.text).toBe(200);
      const threadId = f.claude.starts.at(-1)!.threadId;
      expect(lastStart(f, 'claude-agent').stamp).toBe('host');
      return {
        conversationId: response.body.data.conversationId as string,
        threadId,
      };
    };
    const auto = await start('auto');
    const ask = await start('ask');

    const removed = await removeFullAccess(f, laptop.device.id);

    expect(bare(removed.body.fullAccessRevocation).reset).toEqual([
      { conversationId: auto.conversationId, was: 'auto-on-host' },
    ]);
    // Both engines are running: each is listed until its next turn.
    const unconfined = bare(
      removed.body.fullAccessRevocation,
    ).stillUnconfined.map(
      (entry: { conversationId: string; until: string }) =>
        `${entry.conversationId} ${entry.until}`,
    );
    expect(bare(removed.body.fullAccessRevocation).reconfined).toEqual([]);
    expect(unconfined.sort()).toEqual(
      [
        `${auto.conversationId} next-turn`,
        `${ask.conversationId} next-turn`,
      ].sort(),
    );
    expect(
      decisions(f, ask.threadId).map((event) => event.approvalMode),
    ).toEqual(['ask']);
    expect(await nextTurn(f, auto.threadId)).toMatchObject({
      confinement: 'workspace',
      modelOptions: { approvalMode: 'ask' },
    });
  });

  test('without a live grant check the sessions stay unconfined, and are listed so', async () => {
    const f = await fixture({}, false);
    f.claude.completeTurns = true;
    const laptop = f.pair('Laptop', true);
    const { conversationId, threadId } = await startAtFullAccess(
      f,
      laptop.credential,
      'recorded',
    );

    const removed = await removeFullAccess(f, laptop.device.id);

    expect(bare(removed.body.fullAccessRevocation)).toMatchObject({
      reset: [{ conversationId, was: 'never' }],
      reconfined: [],
      stillUnconfined: [{ conversationId, until: 'grant-not-checked' }],
    });
    expect(await nextTurn(f, threadId)).toMatchObject({
      confinement: 'host',
      modelOptions: { approvalMode: 'ask' },
    });
  });

  test('a device that regains full access does not get its old sessions back at full access', async () => {
    const f = await fixture({});
    f.claude.completeTurns = true;
    const laptop = f.pair('Laptop', true);
    const { threadId } = await startAtFullAccess(
      f,
      laptop.credential,
      'recorded',
    );
    await removeFullAccess(f, laptop.device.id);
    const regranted = await f.request(
      f.bearer(f.operator.credential),
      `/api/pairing/devices/${encodeURIComponent(laptop.device.id)}/scope`,
      { scope: [...ordinaryScope, PAIRING_SCOPE_APPROVAL_FULL_ACCESS] },
    );
    expect(regranted.status, regranted.text).toBe(200);
    // The stamp applies again, but the reset Ask stands: no full access
    // without a new pick.
    expect(await nextTurn(f, threadId)).toMatchObject({
      modelOptions: { approvalMode: 'ask' },
    });
  });

  test('a start whose full-access grant names no grantor is refused, and nothing starts', async () => {
    const f = await fixture({});
    const starts = f.claude.starts.length;
    await expect(
      f.service.dispatch(
        {
          type: 'startSession',
          input: {
            threadId: 'actorless-grant',
            provider: 'claude',
            modelOptions: { approvalMode: 'never' },
          },
        },
        { fullAccessGrant: fullAccessGrantForTesting(null) },
      ),
    ).rejects.toThrow(/must name who granted it/);
    expect(f.claude.starts).toHaveLength(starts);
    expect(
      f.store.latestEventByMethod('actorless-grant', 'session.started'),
    ).toBeUndefined();
  });

  test('H3: a reset that failed can be re-run, and running it again changes nothing more', async () => {
    const f = await fixture({});
    f.claude.completeTurns = true;
    const laptop = f.pair('Laptop', true);
    const { conversationId, threadId } = await startAtFullAccess(
      f,
      laptop.credential,
      'recorded',
    );
    vi.spyOn(f.service, 'resetFullAccessGrantedBy').mockRejectedValueOnce(
      new Error('store unavailable'),
    );

    const failed = await removeFullAccess(f, laptop.device.id);

    expect(failed.status).toBe(200);
    expect(failed.body.fullAccessRevocationError).toBe('reset_failed');
    expect(decisions(f, threadId).map((event) => event.approvalMode)).toEqual([
      'never',
    ]);
    // A scope write that keeps it absent, without asking, resets nothing.
    const plain = await removeFullAccess(f, laptop.device.id);
    expect(bare(plain.body.fullAccessRevocation)).toBeUndefined();
    const retry = () =>
      f.request(
        f.bearer(f.operator.credential),
        `/api/pairing/devices/${encodeURIComponent(laptop.device.id)}/scope`,
        { scope: ordinaryScope, resetFullAccess: true },
      );

    const retried = await retry();

    expect(bare(retried.body.fullAccessRevocation)).toMatchObject({
      reset: [{ conversationId, was: 'never' }],
      stillUnconfined: [{ conversationId, until: 'next-turn' }],
    });
    // A turn since then ran confined, on the same running engine: a re-run
    // lists it as re-confined, with nothing left to stop.
    expect(await nextTurn(f, threadId)).toMatchObject({
      confinement: 'workspace',
    });
    const again = await retry();
    expect(bare(again.body.fullAccessRevocation)).toMatchObject({
      reset: [],
      reconfined: [{ conversationId }],
      stillUnconfined: [],
    });
    expect(decisions(f, threadId).map((event) => event.approvalMode)).toEqual([
      'never',
      'ask',
    ]);
  });

  test('each listed conversation carries its title and a session to open it by', async () => {
    const f = await fixture({});
    f.claude.completeTurns = true;
    const laptop = f.pair('Laptop', true);
    const { conversationId, threadId } = await startAtFullAccess(
      f,
      laptop.credential,
      'recorded',
    );

    const removed = await removeFullAccess(f, laptop.device.id);

    const entry = { conversationId, sessionId: threadId, title: 'go' };
    expect(removed.body.fullAccessRevocation.reset).toEqual([
      { ...entry, was: 'never' },
    ]);
    // Its engine is running: listed, by that running session, until its
    // next turn.
    expect(removed.body.fullAccessRevocation.stillUnconfined).toEqual([
      { ...entry, until: 'next-turn' },
    ]);
  });
});

describe('#3567: keyed input and model changes', () => {
  test('refuses a changed-model retry without another Session or turn, while original input replays', async () => {
    const f = await fixture();
    f.claude.completeTurns = true;
    // The engine cannot change model per turn. A changed-model retry must
    // still compare submitted input before replay or Session selection.
    (f.claude as { metadata: ProviderAdapterMetadata }).metadata = {
      ...f.claude.metadata,
      modelLaunch: {
        defaultAtStart: 'engine-selected',
        omissionAtResume: 'engine-selected',
        omissionPerTurn: 'engine-selected',
        overrideAtStart: true,
        overrideAtResume: true,
        overridePerTurn: false,
      },
    };
    const start = f.claude.startSession.bind(f.claude);
    f.claude.startSession = async (input) => ({
      ...(await start(input)),
      ...(input.modelId ? { model: input.modelId } : {}),
    });
    const headers = f.bearer(f.operator.credential);
    const target = { environment: { kind: 'current' }, agent: 'claude-agent' };
    const first = await f.request(headers, '/api/orchestration/chat', {
      message: 'send this once',
      clientTurnId: 'retry-key',
      target,
    });
    expect(first.status, first.text).toBe(200);
    const { conversationId, sessionId, providerTurnId } = first.body.data as {
      conversationId: string;
      sessionId: string;
      providerTurnId: string;
    };
    await new Promise((resolve) => setTimeout(resolve, 100));
    const retry = await f.request(headers, '/api/orchestration/chat', {
      message: 'send this once',
      conversationId,
      clientTurnId: 'retry-key',
      target: { ...target, model: { override: 'claude-other-model' } },
    });
    expect(retry.status, retry.text).toBe(409);
    expect(retry.body).toMatchObject({
      success: false,
      code: 'client_turn_input_conflict',
    });
    expect(f.claude.starts).toHaveLength(1);
    expect(f.claude.turns).toHaveLength(1);

    const replay = await f.request(headers, '/api/orchestration/chat', {
      message: 'send this once',
      conversationId,
      clientTurnId: 'retry-key',
      target,
    });
    expect(replay.status, replay.text).toBe(200);
    expect(replay.body.data).toMatchObject({
      conversationId,
      sessionId,
      providerTurnId,
    });
    expect(f.claude.starts).toHaveLength(1);
    expect(f.claude.turns).toHaveLength(1);
  });
});

describe('#2494: the confinement a start records reaches the delegation receipt', () => {
  test('a delegation receipt carries the confinement read back from the started session, keyed on who started it', async () => {
    // At Auto, so Claude engages nothing: since #2494 a workspace Claude
    // start at full access engages Seatbelt, whose record its adapter writes.
    const f = await fixture({ station: 'auto' });
    const phone = f.pair('Phone');
    const delegate = (credential: string, agent: keyof typeof AGENTS) =>
      f.request(f.bearer(credential), '/api/orchestration/delegations', {
        prompt: 'go',
        target: { environment: { kind: 'current' }, agent },
      });

    const byPhone = await delegate(phone.credential, 'claude-agent');
    expect(byPhone.status, byPhone.text).toBe(200);
    // Read back from the session's own start record, which the start path
    // wrote: Claude engages no mechanism, on the member floor.
    expect(byPhone.body.data.resolution.confinement).toEqual({
      level: 'host',
      required: false,
      posture: 'no-mechanism',
      workspaceAccess: 'mounted',
      policyBasis: 'workspace-floor',
    });
    expect(f.claude.starts.at(-1)!.metadata?.stationConfinementRecord).toEqual(
      byPhone.body.data.resolution.confinement,
    );

    const byOperator = await delegate(f.operator.credential, 'claude-agent');
    expect(byOperator.status, byOperator.text).toBe(200);
    expect(byOperator.body.data.resolution.confinement).toMatchObject({
      level: 'host',
      posture: 'no-mechanism',
      policyBasis: 'operator-policy',
    });
  });

  test('a delegated Codex start at never requires os-profile; with no observed record the receipt claims none', async () => {
    const f = await fixture();
    const phone = f.pair('Phone');
    const response = await f.request(
      f.bearer(phone.credential),
      '/api/orchestration/delegations',
      {
        prompt: 'go',
        target: { environment: { kind: 'current' }, agent: 'codex-agent' },
      },
    );
    expect(response.status, response.text).toBe(200);
    expect(f.codex.starts.at(-1)!.confinementPlan).toEqual({
      requiredLevel: 'os-profile',
      policyBasis: 'workspace-floor',
      mechanism: 'codex-sandbox',
      level: 'os-profile',
      workspaceAccess: 'mounted',
    });
    // This recording engine observes nothing, so nothing is claimed: the
    // receipt never fills a posture in from the plan.
    expect(response.body.data.resolution).not.toHaveProperty('confinement');
  });
});

/**
 * A Project's last-used values are recorded and inherited only for a person's
 * own chat (`project-chat-defaults.ts`). The `/chat` route derives that from
 * the request (`isPersonChatRequest`) and the foreground seam carries it to
 * the session start as `personChatStart`; these drive the real HTTP stack,
 * route and seam and read what the start received.
 */
describe('only a person’s own /chat is marked as a person chat', () => {
  const personFlags = (f: Fixture) => {
    const spy = vi.spyOn(f.service, 'startSessionInternal');
    return () =>
      spy.mock.calls.map(
        (call) =>
          (call[2] as { personChatStart?: true } | undefined)?.personChatStart,
      );
  };

  test('the operator in person and a paired device are marked', async () => {
    const f = await fixture();
    const flags = personFlags(f);
    await f.chat(f.bearer(f.operator.credential), 'claude-agent');
    await f.chat(f.bearer(f.pair('Phone').credential), 'codex-agent');
    expect(flags()).toEqual([true, true]);
  });

  test.each([
    ['with', true],
    ['without', false],
  ] as const)(
    "an agent's station-control call %s its origin marker is not",
    async (_label, marked) => {
      const f = await fixture();
      const flags = personFlags(f);
      const [headers, env] = f.internal(marked);
      await f.chat(headers, 'claude-agent', env);
      expect(flags()).toEqual([undefined]);
    },
  );

  test('a request marked as an agent tool is not, even on the operator credential', async () => {
    // What `station chat` sends when an agent runs it through Station's
    // tools: the person's credential, plus the agent-origin marker. Only the
    // route's agent check (`requestMayBeAnAgent`) tells it apart.
    const f = await fixture();
    const flags = personFlags(f);
    await f.chat(
      {
        ...f.bearer(f.operator.credential),
        [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL,
      },
      'claude-agent',
    );
    expect(flags()).toEqual([undefined]);
  });

  test('an automatic replay through /chat/background is not', async () => {
    const f = await fixture();
    const flags = personFlags(f);
    const response = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/chat/background',
      {
        message: 'go',
        target: { environment: { kind: 'current' }, agent: 'claude-agent' },
      },
    );
    expect(response.status, response.text).toBeLessThan(300);
    await vi.waitFor(() => expect(flags().length).toBe(1));
    expect(flags()).toEqual([undefined]);
  });
});

/**
 * A person's personal per-engine default travels as a HINT on the first
 * send (`personalApprovalDefault`), and the server applies it only below the
 * Agent's default and the Project's layer (`recordPersonalApprovalDefault`),
 * through the real route, executor and session start.
 */
describe('the personal approval default hint', () => {
  const firstSend = async (
    f: Fixture,
    headers: Record<string, string>,
    body: Record<string, unknown>,
    agent: keyof typeof AGENTS = 'claude-agent',
  ) =>
    f.request(headers, '/api/orchestration/chat', {
      message: 'go',
      target: { environment: { kind: 'current' }, agent },
      ...body,
    });

  test('applies when nothing above it decides, and becomes the conversation’s decision', async () => {
    const f = await fixture({ station: 'ask' });
    const sent = await firstSend(f, f.bearer(f.operator.credential), {
      personalApprovalDefault: 'auto',
    });
    expect(sent.status, sent.text).toBe(200);
    expect(lastStart(f, 'claude-agent').approvalMode).toBe('auto');
    expect(sent.body.data.approvalMode).toMatchObject({
      recorded: true,
      approvalMode: 'auto',
    });
  });

  test.each(['opencode-agent', 'request-agent'] as const)(
    'records and applies the personal default for %s',
    async (agent) => {
      const f = await fixture({ station: 'ask' });
      const sent = await firstSend(
        f,
        f.bearer(f.operator.credential),
        {
          personalApprovalDefault: 'auto',
        },
        agent,
      );
      expect(sent.status, sent.text).toBe(200);
      expect(lastStart(f, agent)).toMatchObject({
        approvalMode: 'auto',
        confinement: 'host',
      });
      expect(sent.body.data.approvalMode).toMatchObject({
        approvalMode: 'auto',
        recorded: true,
      });
    },
  );

  test('an Agent default beats it', async () => {
    const f = await fixture({
      station: 'ask',
      agents: { 'claude-agent': 'ask' },
    });
    await firstSend(f, f.bearer(f.operator.credential), {
      personalApprovalDefault: 'auto',
    });
    expect(lastStart(f, 'claude-agent').approvalMode).toBe('ask');
  });

  test('an explicit pick beats it', async () => {
    const f = await fixture({ station: 'ask' });
    const sent = await firstSend(f, f.bearer(f.operator.credential), {
      setApprovalMode: 'ask',
      setApprovalModeBasedOn: null,
      personalApprovalDefault: 'auto',
    });
    expect(sent.status, sent.text).toBe(200);
    expect(lastStart(f, 'claude-agent').approvalMode).toBe('ask');
  });

  test('it never grants full access beyond today’s gate', async () => {
    const f = await fixture({ station: 'ask' });
    const phone = f.pair('Phone');
    const refused = await firstSend(f, f.bearer(phone.credential), {
      personalApprovalDefault: 'never',
    });
    expect(refused.status).toBe(403);
    expect(refused.text).toContain('approval-full-access-not-granted');
    expect(f.claude.starts).toHaveLength(0);
    // The operator in person may grant it, as a carried pick may.
    await firstSend(f, f.bearer(f.operator.credential), {
      personalApprovalDefault: 'never',
    });
    expect(lastStart(f, 'claude-agent')).toMatchObject({
      approvalMode: 'never',
      confinement: 'host',
    });
  });

  test('an agent’s call is not a person’s chat: its hint is ignored', async () => {
    const f = await fixture({ station: 'ask' });
    const [headers, env] = f.internal(true);
    const sent = await f.request(
      headers,
      '/api/orchestration/chat',
      {
        message: 'go',
        target: { environment: { kind: 'current' }, agent: 'claude-agent' },
        personalApprovalDefault: 'auto',
      },
      env,
    );
    expect(sent.status, sent.text).toBe(200);
    expect(lastStart(f, 'claude-agent').approvalMode).toBe('ask');
  });
});

/**
 * The hint through the real route, executor and session start in a Project
 * chat: the Project's layer sits above it, so it never overrides that layer,
 * and a full-access hint the Project or Agent outranks is moot, not refused.
 */
describe('the personal approval default hint in a Project chat', () => {
  const projectSend = (
    f: Fixture,
    headers: Record<string, string>,
    personalApprovalDefault: ApprovalMode,
  ) =>
    f.request(headers, '/api/orchestration/chat', {
      message: 'go',
      target: {
        environment: { kind: 'current' },
        agent: 'claude-agent',
        workspace: { kind: 'project', projectSlug: 'alpha' },
      },
      personalApprovalDefault,
    });

  test('a fixed Project mode wins over the hint', async () => {
    const f = await fixture({ station: 'auto' }, true, {
      defaultApprovalMode: 'ask',
    });
    const sent = await projectSend(f, f.bearer(f.operator.credential), 'auto');
    expect(sent.status, sent.text).toBe(200);
    expect(f.claude.starts.at(-1)?.metadata?.projectSlug).toBe('alpha');
    expect(lastStart(f, 'claude-agent').approvalMode).toBe('ask');
    expect(sent.body.data.approvalMode).toBeUndefined();
  });

  test('a last-used Project with history wins over the hint', async () => {
    const f = await fixture({ station: 'auto' }, true, {
      defaultApprovalModeSelection: 'last-used',
    });
    await f.chatDefaults!.recordStart({
      projectSlug: 'alpha',
      userId: LOCAL_OPERATOR_PRINCIPAL_ID,
      agentSlug: 'claude-agent',
      approvalMode: 'ask',
      startedAt: '2026-10-20T00:00:00.000Z',
    });
    const sent = await projectSend(f, f.bearer(f.operator.credential), 'auto');
    expect(sent.status, sent.text).toBe(200);
    expect(lastStart(f, 'claude-agent').approvalMode).toBe('ask');
  });

  test('a full-access hint from a device without the grant is moot, not refused, when the Project decides', async () => {
    const f = await fixture({ station: 'auto' }, true, {
      defaultApprovalMode: 'ask',
    });
    const phone = f.pair('Phone');
    const sent = await projectSend(f, f.bearer(phone.credential), 'never');
    expect(sent.status, sent.text).toBe(200);
    expect(lastStart(f, 'claude-agent')).toMatchObject({
      approvalMode: 'ask',
      confinement: 'workspace',
    });
  });

  test('a full-access hint from a device without the grant is moot when the Agent decides', async () => {
    const f = await fixture({
      station: 'auto',
      agents: { 'claude-agent': 'ask' },
    });
    const phone = f.pair('Phone');
    const sent = await f.request(
      f.bearer(phone.credential),
      '/api/orchestration/chat',
      {
        message: 'go',
        target: { environment: { kind: 'current' }, agent: 'claude-agent' },
        personalApprovalDefault: 'never',
      },
    );
    expect(sent.status, sent.text).toBe(200);
    expect(lastStart(f, 'claude-agent').approvalMode).toBe('ask');
  });
});

/**
 * #4518: the managed approval ceiling (`limits.maxApprovalMode`) at every gate
 * a run's posture is chosen or changed, through the real routes, the real
 * executors and the real `OrchestrationService`. The policy is parsed and
 * summarized by the real contract, then installed as the entrypoint does.
 */
describe('#4518: the managed approval ceiling', () => {
  const installCeiling = (maxApprovalMode: 'ask' | 'auto') => {
    const parsed = parseManagedPolicyDocument({
      schemaVersion: 1,
      organization: 'Acme',
      supportUrl: 'https://help.acme.example/station',
      limits: { maxApprovalMode },
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    installManagedApprovalCeiling({
      summary: summarizeManagedPolicy(parsed.document),
    });
  };
  const managedRefusal = {
    success: false,
    code: MANAGED_POLICY_APPROVAL_CEILING_CODE,
    error:
      "Acme's policy manages approval modes: the broadest allowed is Auto. For help, visit https://help.acme.example/station",
  };
  afterEach(() => installManagedApprovalCeiling(null));

  test('an engine that refuses to start under the ceiling answers the managed 403, not an indeterminate start', async () => {
    // #4570 verification: Muse refuses at start when its only runtime would
    // run above the ceiling. Raised inside the start boundary, it must stay
    // a definitive refusal carrying the managed code and the support link.
    const f = await fixture({ station: 'ask' });
    installCeiling('ask');
    vi.spyOn(f.codex, 'startSession').mockRejectedValueOnce(
      new ManagedApprovalCeilingStartRefusedError(
        'This engine can only run here without approval prompts (Auto).',
      ),
    );
    const refused = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/chat',
      {
        message: 'go',
        target: { environment: { kind: 'current' }, agent: 'codex-agent' },
      },
    );
    expect(refused.status, refused.text).toBe(403);
    expect(refused.body.code).toBe(MANAGED_POLICY_APPROVAL_CEILING_CODE);
    // #4570 live verification: the engine's reason leads, so an allowed Ask
    // pick does not read as refused for no reason.
    expect(refused.body.error).toContain(
      'This engine can only run here without approval prompts (Auto).',
    );
    expect(refused.body.error).toContain('https://help.acme.example/station');
    expect(refused.body.error).not.toContain('may have completed');
  });

  test('a dormant session whose recovery start the ceiling refuses is a definitive refusal carrying the managed code', async () => {
    // #4570 delta review: the first send to a parked session starts its
    // engine through lazy recovery, outside the start route. The start
    // refusal must keep its code and its definitive classification there
    // too, or the route cannot answer the managed 403.
    const f = await fixture({ station: 'ask' });
    f.claude.completeTurns = true;
    f.claude.resumable = true;
    f.claude.exitOnStop = true;
    const { conversationId } = await f.chat(
      f.bearer(f.operator.credential),
      'claude-agent',
    );
    const threadId = f.claude.starts.at(-1)!.threadId;
    expect(await f.service.sweepIdleSessions(Date.now() + 86_400_000)).toEqual([
      threadId,
    ]);
    installCeiling('ask');
    const reason = 'This engine runs here without approval prompts (Auto).';
    const starts = f.claude.starts.length;
    const startSpy = vi
      .spyOn(f.claude, 'startSession')
      .mockRejectedValue(new ManagedApprovalCeilingStartRefusedError(reason));

    const refused = await f.service
      .dispatch({ type: 'sendTurn', input: { threadId, input: 'again' } })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(startSpy).toHaveBeenCalled();
    expect(refused).toBeInstanceOf(OrchestrationCommandDispatchError);
    const dispatchError = refused as OrchestrationCommandDispatchError;
    expect(dispatchError.code).toBe(MANAGED_POLICY_APPROVAL_CEILING_CODE);
    expect(dispatchError.receipt.status).toBe('rejected');
    expect(dispatchError.failurePhase).toBe('refused');
    expect(dispatchError.retryable).toBe(false);
    expect(dispatchError.outcome).toBeUndefined();

    // The route over the same path answers the managed 403 with the reason.
    const continued = await f.request(
      f.bearer(f.operator.credential),
      `/api/orchestration/chat/${encodeURIComponent(conversationId)}/continue`,
      { message: 'again' },
    );
    expect(continued.status, continued.text).toBe(403);
    expect(continued.body.code).toBe(MANAGED_POLICY_APPROVAL_CEILING_CODE);
    expect(continued.body.error).toContain(reason);
    expect(continued.body.error).toContain('https://help.acme.example/station');
    // No engine process was spawned for either send.
    expect(f.claude.starts.length).toBe(starts);
  });

  test('a new chat that picks full access is refused before any engine starts', async () => {
    const f = await fixture();
    installCeiling('auto');
    const refused = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/chat',
      {
        message: 'go',
        setApprovalMode: 'never',
        setApprovalModeBasedOn: null,
        target: { environment: { kind: 'current' }, agent: 'claude-agent' },
      },
    );
    expect(refused.status, refused.text).toBe(403);
    expect(refused.body).toEqual(managedRefusal);
    expect(f.claude.starts).toHaveLength(0);
  });

  test('a mode switch above the ceiling is refused for the operator too; one at it is recorded', async () => {
    const f = await fixture({});
    installCeiling('auto');
    await f.chat(f.bearer(f.operator.credential), 'codex-agent');
    const threadId = f.codex.starts.at(-1)!.threadId;
    const pick = (approvalMode: string) =>
      f.request(
        f.bearer(f.operator.credential),
        '/api/orchestration/commands',
        {
          type: 'setApprovalMode',
          threadId,
          approvalMode,
          basedOnSequence: null,
        },
      );
    const never = await pick('never');
    expect(never.status, never.text).toBe(403);
    expect(never.body).toEqual(managedRefusal);
    // The one decision writer refuses too, whoever calls it.
    expect(() =>
      f.service.recordApprovalModeDecision({
        threadId,
        provider: 'codex',
        approvalMode: 'never',
        basedOnSequence: null,
      }),
    ).toThrow(ManagedApprovalCeilingRefusedError);
    const auto = await pick('auto');
    expect(auto.status, auto.text).toBe(200);
  });

  test('a Station default above the ceiling starts new chats at the ceiling, never host, on both engines', async () => {
    const f = await fixture({ station: 'never' });
    installCeiling('auto');
    for (const agent of ['codex-agent', 'claude-agent'] as const) {
      // The operator in person: without the policy this start is host at
      // never (the first #2493 probe above).
      await f.chat(f.bearer(f.operator.credential), agent);
      expect(lastStart(f, agent)).toEqual({
        confinement: 'workspace',
        approvalMode: 'auto',
        stamp: 'workspace',
      });
    }
  });

  test('with no default anywhere, a start under the ceiling sends Ask rather than leaving the engine on its own settings', async () => {
    const f = await fixture({});
    // Control: without a policy Station sends no posture.
    await f.chat(f.bearer(f.operator.credential), 'codex-agent');
    expect(lastStart(f, 'codex-agent').approvalMode).toBeUndefined();
    installCeiling('auto');
    for (const agent of ['codex-agent', 'claude-agent'] as const) {
      await f.chat(f.bearer(f.operator.credential), agent);
      expect(lastStart(f, agent).approvalMode).toBe('ask');
    }
  });

  test('a thread recorded above the ceiling starts no turn until its mode is lowered', async () => {
    const f = await fixture({});
    await f.chat(f.bearer(f.operator.credential), 'claude-agent');
    const threadId = f.claude.starts.at(-1)!.threadId;
    // Recorded before the policy was installed.
    const decided = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/commands',
      {
        type: 'setApprovalMode',
        threadId,
        approvalMode: 'never',
        basedOnSequence: null,
      },
    );
    expect(decided.status, decided.text).toBe(200);
    installCeiling('auto');
    const turnsBefore = f.claude.turns.length;
    await expect(
      f.service.dispatch({
        type: 'sendTurn',
        input: { threadId, input: 'again' },
      }),
    ).rejects.toMatchObject({
      code: MANAGED_POLICY_APPROVAL_CEILING_CODE,
      kind: 'permission_denied',
    });
    expect(f.claude.turns).toHaveLength(turnsBefore);

    const lowered = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/commands',
      {
        type: 'setApprovalMode',
        threadId,
        approvalMode: 'auto',
        // A lowering is at least as strict as the standing never, so the
        // compare-and-set records it whatever basis it carries.
        basedOnSequence: null,
      },
    );
    expect(lowered.status, lowered.text).toBe(200);
    await f.service.dispatch({
      type: 'sendTurn',
      input: { threadId, input: 'lowered' },
    });
    expect(f.claude.turns.at(-1)).toMatchObject({
      confinement: 'workspace',
      modelOptions: { approvalMode: 'auto' },
    });
  });

  test('a webhook start under a full-access Station default starts at the ceiling', async () => {
    const f = await fixture({ station: 'never' });
    installCeiling('ask');
    const startTurn = createWebhookTurnStarter({
      readAuthorityFor: f.readAuthority,
      orchestrationService: f.service,
    });
    await startTurn({
      target: {
        environment: { kind: 'current' },
        agent: agentId('codex-agent'),
      },
      message: 'from a webhook',
      ephemeral: true,
      webhookTokenId: 'token-1',
    });
    expect(lastStart(f, 'codex-agent')).toEqual({
      confinement: 'workspace',
      approvalMode: 'ask',
      stamp: 'workspace',
    });
  });

  test('a delegation, by the operator or an agent tool, starts at the ceiling', async () => {
    const f = await fixture({ station: 'never' });
    installCeiling('auto');
    const delegated = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/delegations',
      {
        prompt: 'go',
        target: { environment: { kind: 'current' }, agent: 'codex-agent' },
      },
    );
    expect(delegated.status, delegated.text).toBe(200);
    expect(lastStart(f, 'codex-agent')).toMatchObject({
      confinement: 'workspace',
      approvalMode: 'auto',
    });
    await f.delegateTask(
      {
        prompt: 'go',
        delegationAttemptClaimStore: new FileDelegationAttemptClaimStore(
          f.root,
        ),
        target: {
          environment: { kind: 'current' },
          agent: agentId('claude-agent'),
        },
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
      },
      f.service,
    );
    expect(lastStart(f, 'claude-agent')).toMatchObject({
      confinement: 'workspace',
      approvalMode: 'auto',
    });
  });

  test('a start carrying a posture above the ceiling on its options (the default channel) is lowered, not refused', async () => {
    const f = await fixture({});
    installCeiling('ask');
    const sent = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/chat',
      {
        message: 'go',
        target: {
          environment: { kind: 'current' },
          agent: 'codex-agent',
          model: { options: { approvalMode: 'auto' } },
        },
      },
    );
    expect(sent.status, sent.text).toBe(200);
    expect(lastStart(f, 'codex-agent').approvalMode).toBe('ask');
  });
  test('a personal default lowered to the ceiling is recorded as a default, not a pick, and follows the ceiling in force after a restart', async () => {
    const f = await fixture({});
    installCeiling('auto');
    const sent = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/chat',
      {
        message: 'go',
        target: { environment: { kind: 'current' }, agent: 'codex-agent' },
        personalApprovalDefault: 'never',
      },
    );
    expect(sent.status, sent.text).toBe(200);
    expect(lastStart(f, 'codex-agent').approvalMode).toBe('auto');
    const threadId = f.codex.starts.at(-1)!.threadId;
    const decisions = f.store
      .listEvents(threadId)
      .filter((row) => row.payload.method === 'session.approval-mode-set')
      .map((row) => row.payload as { approvalMode: string; source?: string });
    // Recorded at the ceiling and marked as the person's default: nobody
    // picked Auto here.
    expect(decisions).toEqual([
      expect.objectContaining({
        approvalMode: 'auto',
        source: 'personal-default',
      }),
    ]);

    // The policy is tightened, as a restart would install it: the chat is
    // lowered to the new ceiling, not refused for a choice nobody made.
    installCeiling('ask');
    await f.service.dispatch({
      type: 'sendTurn',
      input: { threadId, input: 'after tightening' },
    });
    expect(f.codex.turns.at(-1)?.modelOptions?.approvalMode).toBe('ask');

    // After a restart: a fresh store over the same database, read under each
    // policy the next process could install.
    const reopened = new EventStore(join(f.root, 'orchestration.sqlite'));
    try {
      const posture = new ApprovalPosture({ store: reopened });
      const startAfterRestart = () =>
        posture.resolve({
          threadId,
          provider: 'codex',
          phase: 'start',
          confinement: 'workspace',
        });
      expect(await startAfterRestart()).toEqual({ approvalMode: 'ask' });
      installManagedApprovalCeiling(null);
      // No policy: the recorded default applies as recorded.
      expect(await startAfterRestart()).toEqual({ approvalMode: 'auto' });
    } finally {
      reopened.close();
    }

    // A pick at the same value is still a pick: tightening refuses it.
    installCeiling('auto');
    const picked = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/commands',
      {
        type: 'setApprovalMode',
        threadId,
        approvalMode: 'auto',
        basedOnSequence: null,
      },
    );
    expect(picked.status, picked.text).toBe(200);
    installCeiling('ask');
    await expect(
      f.service.dispatch({
        type: 'sendTurn',
        input: { threadId, input: 'after the pick' },
      }),
    ).rejects.toMatchObject({ code: MANAGED_POLICY_APPROVAL_CEILING_CODE });
  });
  test('a carried never (the CLI --approval-mode=never default channel) is lowered to the ceiling, not refused; a known ACP full-access mode still is', async () => {
    const f = await fixture({});
    installCeiling('auto');
    const send = (
      credential: string,
      options: Record<string, unknown>,
      agent: keyof typeof AGENTS = 'codex-agent',
    ) =>
      f.request(f.bearer(credential), '/api/orchestration/chat', {
        message: 'go',
        target: {
          environment: { kind: 'current' },
          agent,
          model: { options },
        },
      });
    const phone = f.pair('Phone');
    for (const credential of [f.operator.credential, phone.credential]) {
      const sent = await send(credential, { approvalMode: 'never' });
      expect(sent.status, sent.text).toBe(200);
      expect(lastStart(f, 'codex-agent')).toMatchObject({
        approvalMode: 'auto',
        confinement: 'workspace',
      });
    }
    const startsBefore = f.claude.starts.length;
    const acp = await send(
      f.operator.credential,
      { mode: 'bypassPermissions' },
      'claude-agent',
    );
    expect(acp.status, acp.text).toBe(403);
    expect(acp.body).toEqual(managedRefusal);
    expect(f.claude.starts).toHaveLength(startsBefore);
  });
});

/**
 * A chat's full access belongs to whoever may choose it. Each message asks for
 * its own sender; the recorded choice stays as it is.
 */
describe('full access applies to a message only if its sender may choose it', () => {
  const LIMITED = [
    'orchestration:read',
    'orchestration:operate',
  ] as unknown as readonly (typeof PAIRING_SCOPE_PRESETS.standard)[number][];
  const FULL = { confinement: 'host', modelOptions: { approvalMode: 'never' } };
  const NORMAL = {
    confinement: 'workspace',
    modelOptions: { approvalMode: 'ask' },
  };

  /** The owner's chat at full access, and a phone that may not choose it. */
  const ownersChat = async (
    options: Parameters<typeof fixture>[0] = {},
    agent: 'claude-agent' | 'codex-agent' | 'opencode-agent' = 'claude-agent',
  ) => {
    const f = await fixture(options);
    const engine = engineFor(f, agent);
    engine.completeTurns = true;
    const phone = f.pair('Phone');
    f.security.devicePairing.setDeviceScope(phone.device.id, LIMITED, {
      kind: 'presented-credential',
    });
    const started = await f.request(
      f.bearer(f.operator.credential),
      '/api/orchestration/chat',
      {
        message: 'go',
        target: { environment: { kind: 'current' }, agent },
        setApprovalMode: 'never',
        setApprovalModeBasedOn: null,
      },
    );
    expect(started.status, started.text).toBe(200);
    const conversationId = started.body.data.conversationId as string;
    const threadId = engine.starts.at(-1)!.threadId;
    expect(engine.turns.at(-1)).toMatchObject(FULL);
    const send = async (credential: string, message = 'next') => {
      const before = engine.turns.length;
      const response = await f.request(
        f.bearer(credential),
        `/api/orchestration/chat/${encodeURIComponent(conversationId)}/continue`,
        { message, environment: { kind: 'current' } },
      );
      return {
        response,
        turn: engine.turns.length > before ? engine.turns.at(-1) : undefined,
      };
    };
    const station = async (
      context?: Parameters<typeof f.service.dispatch>[1],
      internal?: Parameters<typeof f.service.dispatch>[2],
    ) => {
      await f.service.dispatch(
        { type: 'sendTurn', input: { threadId, input: 'by itself' } },
        context,
        internal,
      );
      return engine.turns.at(-1);
    };
    /** What each turn's record says, oldest first. */
    const marks = () =>
      f.store
        .listEvents(threadId)
        .map((row) => row.payload as Record<string, any>)
        .filter((event) => event.method === 'turn.started')
        .map((event) => event.fullAccessRefused);
    return { f, engine, phone, conversationId, threadId, send, station, marks };
  };
  const standing = (f: Fixture, threadId: string) =>
    f.store.latestApprovalModeDecision([threadId])?.approvalMode;

  test.each(['claude-agent', 'codex-agent', 'opencode-agent'] as const)(
    'on %s a phone without the right runs with the normal approvals, and the owner has full access again',
    async (agent) => {
      const { f, phone, threadId, send, marks } = await ownersChat({}, agent);
      const limited = await send(phone.credential);
      expect(limited.response.status, limited.response.text).toBe(200);
      expect(limited.turn).toMatchObject(NORMAL);
      expect(standing(f, threadId)).toBe('never');

      expect((await send(f.operator.credential)).turn).toMatchObject(FULL);
      await vi.waitFor(() =>
        expect(marks()).toEqual([undefined, 'device', undefined]),
      );
    },
  );

  test('a phone that may choose it keeps it; once it may not, its next message asks', async () => {
    const { f, send } = await ownersChat();
    const laptop = f.pair('Laptop', true);
    expect((await send(laptop.credential)).turn).toMatchObject(FULL);
    f.security.devicePairing.setDeviceScope(laptop.device.id, LIMITED, {
      kind: 'presented-credential',
    });
    expect((await send(laptop.credential)).turn).toMatchObject(NORMAL);
  });

  test('Station’s own send goes on for the last sender, asked now', async () => {
    const { f, phone, send, station } = await ownersChat();
    expect(await station()).toMatchObject(FULL);
    await send(phone.credential);
    expect(await station()).toMatchObject(NORMAL);
    await send(f.operator.credential);
    expect(await station()).toMatchObject(FULL);
  });

  test.each([
    ['a member', 'orchestration:operate'],
    ['a member whose record still holds the right', 'approval:full-access'],
  ])('%s runs with the normal approvals', async (_who, scope) => {
    const { f, station, marks } = await ownersChat();
    const pairing = f.security.devicePairing;
    const member = 'human:tailscale-serve:casey@example.test';
    const offer = pairing.createOffer({
      endpoint: 'https://station.example.test',
      scope: pairingScopePresetString('standard'),
    });
    const asked = pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Casey’s phone',
      source: 'tailnet',
      requester: { provider: 'tailscale-serve', login: 'casey@example.test' },
    });
    pairing.confirmRequest(
      asked.requestId,
      { kind: 'presented-credential' },
      { principalId: member, kind: 'verified-ingress' },
      { matchNumber: asked.matchNumber, mayDeny: true },
    );
    const { device } = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: asked.requestId,
    });
    if (scope === 'approval:full-access')
      pairing.setDeviceScope(
        device.id,
        [...PAIRING_SCOPE_PRESETS.standard, PAIRING_SCOPE_APPROVAL_FULL_ACCESS],
        { kind: 'presented-credential' },
      );
    expect(pairing.deviceOwner(device.id)).toMatchObject({ kind: 'person' });

    // As the message arrives once a member may ask the agent: sent by their
    // device. That they may not ask it yet is another rule's answer.
    expect(
      await station({
        clientOrigin: {
          ...UNKNOWN_CLIENT_ORIGIN,
          actor: { kind: 'device', deviceId: device.id },
        },
      }),
    ).toMatchObject(NORMAL);
    await vi.waitFor(() => expect(marks().at(-1)).toBe('device'));
  });

  test('a connected Station never gets it, even with the right in its stored record', async () => {
    const { f, station, marks } = await ownersChat();
    const pairing = f.security.devicePairing;
    const offer = pairing.createOffer({
      endpoint: 'https://station.example.test',
      kind: 'delegation',
      scope: pairingScopePresetString('delegation'),
    });
    const asked = pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Office Station',
    });
    pairing.confirmRequest(
      asked.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: asked.matchNumber, mayDeny: true },
    );
    const { device } = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: asked.requestId,
    });
    expect(pairing.deviceOwner(device.id)).toEqual({ kind: 'station' });
    // No route gives a Station this; an older or edited record can hold it.
    const holds = vi
      .spyOn(pairing, 'deviceHoldsScope')
      .mockImplementation(() => true);
    expect(pairing.deviceMayGiveFullAccess(device.id)).toBe(false);
    expect(
      await station({
        clientOrigin: {
          ...UNKNOWN_CLIENT_ORIGIN,
          actor: { kind: 'device', deviceId: device.id },
        },
      }),
    ).toMatchObject(NORMAL);
    await vi.waitFor(() => expect(marks().at(-1)).toBe('device'));
    holds.mockRestore();
  });

  test('a sender Station doesn’t know, and work nobody here sent, never get it', async () => {
    const { station, marks } = await ownersChat();
    expect(
      await station({ clientOrigin: UNKNOWN_CLIENT_ORIGIN }),
    ).toMatchObject(NORMAL);
    // What follows such a turn by itself is still its sender's.
    expect(await station()).toMatchObject(NORMAL);
    expect(
      await station({ ownerAttribution: UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION }),
    ).toMatchObject(NORMAL);
    await vi.waitFor(() =>
      expect(marks()).toEqual([undefined, 'outside', 'outside', 'outside']),
    );
  });

  test('an automation keeps the chat’s choice while whoever made it may make it', async () => {
    const f = await fixture();
    f.claude.completeTurns = true;
    const laptop = f.pair('Laptop', true);
    const chat = await f.request(
      f.bearer(laptop.credential),
      '/api/orchestration/chat',
      {
        message: 'go',
        target: { environment: { kind: 'current' }, agent: 'claude-agent' },
        setApprovalMode: 'never',
        setApprovalModeBasedOn: null,
      },
    );
    expect(chat.status, chat.text).toBe(200);
    const { threadId } = f.claude.starts.at(-1)!;
    const phone = f.pair('Phone');
    f.security.devicePairing.setDeviceScope(phone.device.id, LIMITED, {
      kind: 'presented-credential',
    });
    const automation = async () => {
      await f.service.dispatch(
        { type: 'sendTurn', input: { threadId, input: 'scheduled' } },
        undefined,
        { dispatchOrigin: 'automation' },
      );
      return f.claude.turns.at(-1);
    };
    // The last sender does not matter to it.
    await f.request(
      f.bearer(phone.credential),
      `/api/orchestration/chat/${encodeURIComponent(chat.body.data.conversationId)}/continue`,
      { message: 'next', environment: { kind: 'current' } },
    );
    expect(await automation()).toMatchObject(FULL);
    // Stored without the reset a change of access makes.
    f.security.devicePairing.setDeviceScope(laptop.device.id, LIMITED, {
      kind: 'presented-credential',
    });
    expect((await automation())?.confinement).toBe('workspace');
  });

  test('a phone without the right cannot add to a turn that runs with full access; the owner can', async () => {
    const { f, engine, phone, threadId, send } = await ownersChat();
    engine.completeTurns = false;
    engine.openTurns = true;
    await send(f.operator.credential);
    const turnId = `claude-turn-${engine.turns.length}`;
    const origin = (deviceId?: string) => ({
      ...UNKNOWN_CLIENT_ORIGIN,
      actor: deviceId
        ? ({ kind: 'device', deviceId } as const)
        : ({ kind: 'operator' } as const),
    });
    const steer = (deviceId?: string) =>
      f.service.dispatch(
        { type: 'steerTurn', threadId, input: 'also this' },
        { clientOrigin: origin(deviceId) },
      );
    await vi.waitFor(async () =>
      expect(await steer()).toMatchObject({ outcome: 'steered' }),
    );
    expect(await steer(phone.device.id)).toEqual({
      outcome: 'confinement-changed',
      threadId,
    });
    expect(
      f.service.canSteerAtPostToolBoundary(threadId, turnId, origin()),
    ).toBe(true);
    expect(
      f.service.canSteerAtPostToolBoundary(
        threadId,
        turnId,
        origin(phone.device.id),
      ),
    ).toBe(false);
  });

  test('a default of full access is what a confined starter gets, and the owner returns to it', async () => {
    const { f, phone, send, threadId } = await ownersChat({
      agents: { 'claude-agent': 'never' },
    });
    expect((await send(phone.credential)).turn).toMatchObject({
      confinement: 'workspace',
      modelOptions: { approvalMode: 'auto' },
    });
    expect((await send(f.operator.credential)).turn).toMatchObject(FULL);
    expect(standing(f, threadId)).toBe('never');
  });

  test.each([
    'less access',
    'removal',
    'pairing again with less',
    'none',
  ] as const)(
    'Autopilot a device turned on ends with its right to: %s',
    async (end) => {
      const f = await fixture();
      f.claude.completeTurns = true;
      const laptop = f.pair('Laptop', true);
      const pairing = f.security.devicePairing;
      const makers = {
        deviceOf: () => undefined,
        record: () => undefined,
        of: (grantId: string) => pairing.grantMaker(grantId)?.deviceId,
        mayStill: (deviceId: string) =>
          f.security.deviceHoldsFullAccess(deviceId),
      };
      const grant = {
        id: 'autopilot-1',
        scope: { kind: 'user' },
        expiry: { kind: 'until-restart' },
        createdAt: Date.now(),
        expiresAt: null,
        createdBy: 'operator',
        ownerPrincipalId: LOCAL_OPERATOR_PRINCIPAL_ID,
      } as const;
      f.service.setAutopilotGrantResolver(() =>
        grantEndedWithMaker(makers, grant.id) ? [] : [grant],
      );
      pairing.recordGrantMaker(grant.id, {
        kind: 'autopilot',
        deviceId: laptop.device.id,
      });
      const { conversationId } = await f.chat(
        f.bearer(f.operator.credential),
        'claude-agent',
      );
      expect(f.claude.starts.at(-1)?.modelOptions?.approvalMode).toBe('never');
      expect(grantMakerView(makers, grant.id)).toEqual({
        madeByDevice: { deviceId: laptop.device.id },
      });

      if (end === 'less access')
        pairing.setDeviceScope(laptop.device.id, LIMITED, {
          kind: 'presented-credential',
        });
      else if (end !== 'none')
        pairing.revokeDevice(laptop.device.id, 'operator-credential');
      const { threadId } = f.claude.starts.at(-1)!;
      expect(f.service.isAutopilotActiveFor(threadId)).toBe(end === 'none');
      expect(grantMakerView(makers, grant.id)).toEqual({
        madeByDevice: { deviceId: laptop.device.id },
        ...(end === 'none' ? {} : { endedWithMaker: true }),
      });
      expect(conversationId).toBeTruthy();
    },
  );
});
