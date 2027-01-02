/**
 * #2377 slice A: the station-control authority guard through the REAL
 * boundary — a listening server with the production runtime security
 * boundary (`configureRuntimeHttp`), the production guard, the production
 * station-control MCP route and in-process Claude delivery serving the REAL
 * tool registrations, and real token mints for every delivery channel. Only
 * the Station routes the tools call are stubs, and each records whether it
 * was reached.
 *
 * Callers, as Station actually delivers them:
 *  - bound: Claude in-process (`type: 'sdk'`), the only `bound` channel;
 *  - delegated-custody: an ACP engine's header token over HTTP MCP;
 *  - bearer-exposed: Codex's URL token over HTTP MCP;
 *  - pooled child: a stdio station-control child with no caller credential
 *    (slice D: no engine delivers one any more; it stands for any caller-less
 *    tool process);
 *  - raw token: anything holding the per-boot internal token, with no caller.
 *
 * Slice D (decision 4): every caller-less request is refused, reads included.
 */

import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import {
  getOrchestrationSession,
  interruptTurn,
  listOrchestrationSessions,
  respondToRequest,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { Hono } from 'hono';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { keyedTurnToolArguments } from '../../__test-utils__/turn-admission-fixture.js';
import { StationAgentAdapter } from '../../providers/adapters/station-agent-adapter.js';
import { createStationControlCallerRoutes } from '../../routes/mcp/station-control-caller-route.js';
import {
  createStationControlMcpRoutes,
  STATION_CONTROL_MCP_PATH,
} from '../../routes/mcp/station-control-mcp-route.js';
import { configureRuntimeHttp } from '../../runtime/bootstrap/runtime-http.js';
import {
  resolveStationControlCallerForRequest,
  type StationControlCallerRecordResolver,
} from '../../runtime/mcp/station-control-caller.js';
import { claudeInProcessStationControlOptions } from '../../runtime/mcp/station-control-in-process.js';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpHeaderAuth,
  mintStationControlMcpToken,
} from '../../runtime/mcp/station-control-mcp-token.js';
import { jobEditRetargetsGrantedWork } from '../../runtime/routes/runtime-routes.js';
import {
  principalKey,
  UnattendedGrantStore,
} from '../../services/agents/unattended-grant-store.js';
import { ApprovalRegistry } from '../../services/approvals/approval-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import { EventBus as RealEventBus } from '../../services/orchestration/event-bus.js';
import {
  gateMediatedMcpCall,
  recordPersonApprovedCall,
} from '../../services/plugins/mediated-untrusted-content-gate.js';
import { sharedUntrustedContentLedger } from '../../services/plugins/untrusted-content-policy.js';
import { createStationControlMcpServer } from '../../tools/station-control-mcp-server.js';
import {
  STATION_CONTROL_TOOL_POLICY,
  type StationControlToolPolicy,
  stationControlToolListable,
} from '../../tools/station-control-policy.js';
import {
  __resetStationControlStdioEntryForTests,
  api,
  installStationControlStdioEntry,
  STATION_CONTROL_CALLER_PATH,
  STATION_CONTROL_CALLER_TOKEN_HEADER,
  stationControlCallerPrincipal,
  withStationControlCallerContext,
} from '../../tools/station-control-shared.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../utils/internal-api-token.js';
import type { Logger } from '../../utils/logger.js';
import {
  isBoundRuntimeLocalOperator,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../runtime-request-security.js';
import {
  createStationControlAuthorityGuard,
  STATION_CONTROL_GUARD_CARVE_OUTS,
} from '../station-control-authority-guard.js';
import {
  type StationControlRequestAuthority,
  stationControlRequestAuthority,
} from '../station-control-request-authority.js';
import {
  __resetStationServerSelfAttestationForTests,
  INTERNAL_SERVER_SELF_HEADER,
  runAsStationServer,
} from '../station-server-scope.js';

const OPERATOR_CREDENTIAL = 'test-only-operator-credential-authority-guard';
let stationControlDefinition: ToolDef = { id: 'station-control', kind: 'mcp' };

/**
 * Session ids name the principal Station recorded for the session: the
 * operator as a recorded owner, another person, or no recorded owner at all
 * (since #2662 a session without a recorded owner has no acting principal).
 */
const resolveRecord: StationControlCallerRecordResolver = (sessionId) => {
  const principal = sessionId.startsWith('op-')
    ? {
        id: LOCAL_OPERATOR_PRINCIPAL_ID,
        source: 'session-owner' as const,
      }
    : sessionId.startsWith('person-')
      ? { id: 'human:local:someone-else', source: 'session-owner' as const }
      : undefined;
  return {
    ...(principal ? { principal } : {}),
    localProjectId: 'local-project-a',
    projectIdSource: 'session-record',
    projectSlug: 'project-a',
  };
};

let server: ReturnType<typeof serve>;
let baseUrl: string;
let port: number;
const refusals: string[] = [];
/** #4769: the sessions whose start ran with a restricted network. */
const restrictedSessions = new Set<string>();
const PEER_ENVIRONMENT_ID = 'env-authority-peer';
let peerServer: ReturnType<typeof serve>;
const peerReceived: Array<{ path: string; body: any }> = [];
const dispatchBodies: Array<Record<string, any>> = [];
let securityNow = Date.now();
const hits: string[] = [];
let boundaryProbe:
  | {
      leaf: string;
      reached: Array<StationControlRequestAuthority | undefined>;
    }
  | undefined;
/** The headers each stub route last received, by its label. */
const lastHeaders = new Map<string, Headers>();
/**
 * Slice B: what the guard recorded for the last request each read stub
 * received — who it acts for, and whether it still reads as the local
 * operator in person.
 */
const observed = new Map<
  string,
  { owner: string | null | undefined; localOperator: boolean }
>();
const makeTempDir = trackTempDirs({ lifetime: 'file' });
let grants: UnattendedGrantStore;
/** The jobs the scheduler would list; `granted` has a live grant. */
const JOBS = [
  {
    name: 'granted',
    provider: 'builtin',
    prompt: 'the reviewed prompt',
    agent: 'reviewer',
    enabled: true,
    monitor: {
      kind: 'github-pull-request' as const,
      objective: 'review-ready' as const,
      target: 'https://github.com/org/repo/pull/1',
      agentId: 'reviewer',
      projectId: 'project-a',
    },
    unattendedPrincipal: {
      kind: 'scheduled-job' as const,
      jobId: 'job-granted',
    },
  },
  {
    name: 'plain',
    provider: 'builtin',
    prompt: 'p',
    enabled: true,
    unattendedPrincipal: { kind: 'scheduled-job' as const, jobId: 'job-plain' },
  },
];

function quietLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn().mockReturnThis(),
    setLevel: vi.fn(),
    getLevel: vi.fn(() => 'info' as const),
  } as unknown as Logger;
}

beforeAll(async () => {
  __resetStationServerSelfAttestationForTests();
  grants = new UnattendedGrantStore(makeTempDir('authority-guard-grants-'));
  await grants.grantTool(
    principalKey({ kind: 'scheduled-job', jobId: 'job-granted' }),
    'station-control_update_config',
    'human:local:operator',
  );
  const app = new Hono();
  configureRuntimeHttp({
    app: app as never,
    logger: quietLogger(),
    eventBus: { emit: vi.fn() } as unknown as EventBus,
    security: {
      // This file walks every tool route several times as one internal
      // principal, so the production budget (300 mutations a minute per
      // principal) 429s the later tests once enough tool routes exist (#4003's
      // Task brief, memory and claim routes crossed it). The budget itself is
      // pinned in runtime-mutation-budget.test.ts.
      maxMutationsPerWindow: 10_000,
      verifyCredential: (candidate: string) =>
        candidate === OPERATOR_CREDENTIAL,
      resolveGrantedScope: () => 'orchestration:read orchestration:operate',
      resolveCredentialAuthority: () => 'operator-credential',
      now: () => securityNow,
      maxFailures: 1_000,
      windowMs: 60_000,
      audit: () => {},
      allowedOrigins: [],
    },
  } as Parameters<typeof configureRuntimeHttp>[0]);
  // The production guard, registered where `configureRuntimeRoutes` does:
  // after the boundary, before every route.
  app.use(
    '*',
    createStationControlAuthorityGuard({
      resolveCaller: (request) =>
        resolveStationControlCallerForRequest(request, resolveRecord),
      isOperatorPrincipal: (id) => id === LOCAL_OPERATOR_PRINCIPAL_ID,
      // The production check, over a real grant store.
      retargetsGrantedJob: (jobName, changes) =>
        jobEditRetargetsGrantedWork(jobName, changes, async () => JOBS, grants),
      // #3483: the production gate over a stub station-control definition.
      untrustedContentGate: async ({ conversationIds, toolNames }) => {
        const verdict = await gateMediatedMcpCall({
          conversationIds,
          serverId: 'station-control',
          toolNames,
          definition: async () => stationControlDefinition,
        });
        return verdict.allowed ? undefined : verdict.reason;
      },
      // #4828: the production carry over the shared ledger.
      delegatedResultRead: (conversationIds) =>
        sharedUntrustedContentLedger.carryDescendantRead(...conversationIds),
      networkRestrictedSession: (sessionId) =>
        restrictedSessions.has(sessionId),
      onRefusal: (refusal) => refusals.push(refusal.code),
    }),
  );
  // The matrix stops at the authority boundary. A 204 with this probe's
  // record proves the guard forwarded the exact leaf to its next handler.
  // Other tests still exercise the representative route handlers below.
  app.use('*', async (c, next) => {
    if (boundaryProbe?.leaf !== `${c.req.method} ${c.req.path}`) return next();
    boundaryProbe.reached.push(stationControlRequestAuthority(c.req.raw));
    return c.body(null, 204);
  });
  let resolvePort!: (value: number) => void;
  const listening = new Promise<number>((resolve) => {
    resolvePort = resolve;
  });
  server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, (info) =>
    resolvePort((info as AddressInfo).port),
  );
  port = await listening;
  baseUrl = `http://127.0.0.1:${port}`;
  process.env.STATION_API_BASE = baseUrl;
  app.route(
    '',
    createStationControlMcpRoutes({ port, resolveCallerRecord: resolveRecord }),
  );
  app.route(
    '/api/orchestration',
    createStationControlCallerRoutes({ resolveRecord }),
  );
  // The peer Station on its own loopback listener. Since #2377 slice C2b no
  // tool reaches it: a tool calls this Station's dispatch route, which
  // forwards (stubbed below, so a tool call that reached the peer would show).
  app.get('/.well-known/station/v1', (c) =>
    c.json({ environmentId: 'env-authority-current' }),
  );
  app.post('/api/orchestration/delegations', async (c) => {
    hits.push('POST /api/orchestration/delegations');
    dispatchBodies.push(await c.req.json<Record<string, unknown>>());
    return c.json({
      success: true,
      data: {
        taskId: 'task:local',
        sessionId: 'task:local',
        conversationId: 'task:local',
        status: 'dispatched',
        resumable: true,
        target: { kind: 'agent', id: 'writer' },
      },
    });
  });
  const peerApp = new Hono();
  peerApp.post('/api/orchestration/*', async (c) => {
    peerReceived.push({ path: c.req.path, body: await c.req.json() });
    return c.json({
      success: true,
      data: {
        taskId: 'task:peer',
        sessionId: 'task:peer',
        conversationId: 'conversation-peer-child',
        status: 'dispatched',
        resumable: true,
        providerTurnId: 'turn-peer',
        target: { kind: 'agent', id: 'writer' },
      },
    });
  });
  let resolvePeerPort!: (value: number) => void;
  const peerListening = new Promise<number>((resolve) => {
    resolvePeerPort = resolve;
  });
  peerServer = serve(
    { fetch: peerApp.fetch, hostname: '127.0.0.1', port: 0 },
    (info) => resolvePeerPort((info as AddressInfo).port),
  );
  await peerListening;
  // Stubs for the Station routes the representative tools call. Each records
  // that it was reached, so "allowed" means the request got through.
  const record = (label: string, body: unknown) => (c: any) => {
    hits.push(label);
    lastHeaders.set(label, new Headers(c.req.raw.headers));
    return c.json(body);
  };
  const ok = { success: true, data: { ok: true } };
  app.get('/agents', record('GET /agents', []));
  app.put('/config/app', record('PUT /config/app', { success: true }));
  app.put(
    '/scheduler/jobs/:target/disable',
    record('PUT /scheduler/jobs/:target/disable', ok),
  );
  app.post('/scheduler/jobs', record('POST /scheduler/jobs', ok));
  app.put('/scheduler/jobs/:target', record('PUT /scheduler/jobs/:target', ok));
  app.post(
    '/api/orchestration/commands',
    record('POST /api/orchestration/commands', ok),
  );
  // The Station agent relay's target: answers one finished turn.
  app.post('/api/agents/:id/chat', (c) => {
    hits.push('POST /api/agents/:id/chat');
    lastHeaders.set(
      'POST /api/agents/:id/chat',
      new Headers(c.req.raw.headers),
    );
    return new Response(
      `data: ${JSON.stringify({ type: 'finish', finishReason: 'stop' })}\n\ndata: [DONE]\n\n`,
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    );
  });
  app.post('/api/providers', record('POST /api/providers', ok));
  // Slice B read stubs: each records who the request acts for.
  const observe = (label: string) => (c: any) => {
    hits.push(label);
    const authority = stationControlRequestAuthority(c.req.raw);
    observed.set(label, {
      owner:
        authority?.kind === 'caller'
          ? (authority.caller.principal?.id ?? null)
          : authority?.kind === 'caller-less'
            ? null
            : undefined,
      localOperator: isBoundRuntimeLocalOperator(c.req.raw),
    });
    return c.json({
      success: true,
      data: {
        items: [],
        hasMore: false,
        coverage: 'complete',
        sources: ['runtime'],
        currentChat: null,
      },
    });
  };
  app.get('/api/conversations', observe('GET /api/conversations'));
  app.get('/api/diagnostics/logs', observe('GET /api/diagnostics/logs'));
  app.get(
    '/scheduler/jobs/:target/logs',
    observe('GET /scheduler/jobs/:target/logs'),
  );
  app.post('/api/board/pin', record('POST /api/board/pin', ok));
  app.post(
    '/api/notifications/agent',
    record('POST /api/notifications/agent', { status: 'sent' }),
  );
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await new Promise<void>((resolve) => peerServer.close(() => resolve()));
  delete process.env.STATION_API_BASE;
  __resetStationControlStdioEntryForTests();
  __resetStationServerSelfAttestationForTests();
});

beforeEach(() => {
  // Each authority case owns a fresh mutation-budget window.
  securityNow += 60_001;
  __resetStationControlMcpTokensForTests();
  __resetStationControlStdioEntryForTests();
  hits.length = 0;
  refusals.length = 0;
  lastHeaders.clear();
  observed.clear();
});

async function readJsonRpc(response: Response): Promise<any> {
  const text = await response.text();
  if ((response.headers.get('content-type') ?? '').includes('application/json'))
    return JSON.parse(text);
  const dataLine = text.split('\n').find((line) => line.startsWith('data: '));
  if (!dataLine) throw new Error(`No SSE data line: ${text}`);
  return JSON.parse(dataLine.slice('data: '.length));
}

type Engine = (id: number, method: string, params?: object) => Promise<any>;

/** Codex (`?token=`) or ACP (bearer header) over the real HTTP MCP route. */
function httpEngine(credential: { query?: string; bearer?: string }): Engine {
  const url = `${baseUrl}${STATION_CONTROL_MCP_PATH}${
    credential.query ? `?token=${encodeURIComponent(credential.query)}` : ''
  }`;
  return async (id, method, params = {}) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(credential.bearer
          ? { authorization: `Bearer ${credential.bearer}` }
          : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    expect(response.status).toBe(200);
    return readJsonRpc(response);
  };
}

/** The engine's side of an in-memory MCP connection. */
function memoryTransport() {
  const sent: any[] = [];
  const transport: any = {
    start: async () => {},
    close: async () => {},
    send: async (message: unknown) => {
      sent.push(message);
    },
  };
  const request: Engine = async (id, method, params = {}) => {
    setImmediate(() =>
      transport.onmessage({ jsonrpc: '2.0', id, method, params }),
    );
    for (let i = 0; i < 500; i += 1) {
      const found = sent.find((m) => m.id === id);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`no response for ${id}`);
  };
  return { transport, request };
}

async function initialized(engine: Engine): Promise<Engine> {
  await engine(1, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'engine', version: '1' },
  });
  return engine;
}

type Channel = 'bound' | 'delegated-custody' | 'bearer-exposed' | 'pooled';

/** One engine per channel, acting for the session `sessionId` names. */
async function engineFor(
  channel: Channel,
  sessionId: string,
): Promise<{ call: Engine; close: () => Promise<void> }> {
  if (channel === 'bound') {
    const options = claudeInProcessStationControlOptions(() => resolveRecord);
    const instance = options.createInProcessStationControl(sessionId);
    const { transport, request } = memoryTransport();
    await instance.connect(transport);
    return {
      call: await initialized(request),
      close: () => instance.close(),
    };
  }
  if (channel === 'pooled') {
    // A pooled stdio child: the stdio entry ran with no per-session caller
    // credential, and the server has no caller context for it.
    installStationControlStdioEntry();
    const pooled = createStationControlMcpServer();
    const { transport, request } = memoryTransport();
    await pooled.connect(transport);
    return {
      call: await initialized(request),
      close: () => pooled.close(),
    };
  }
  const token =
    channel === 'delegated-custody'
      ? mintStationControlMcpHeaderAuth(port, sessionId).token
      : mintStationControlMcpToken(sessionId, 'url-token').token;
  return {
    call: await initialized(
      httpEngine(
        channel === 'delegated-custody' ? { bearer: token } : { query: token },
      ),
    ),
    close: async () => {},
  };
}

async function callTool(
  channel: Channel,
  sessionId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ result: any; hits: string[]; isError?: unknown }> {
  hits.length = 0;
  const engine = await engineFor(channel, sessionId);
  try {
    const response = await engine.call(9, 'tools/call', {
      name,
      arguments: keyedTurnToolArguments(name, args),
    });
    const text = response.result?.content?.[0]?.text;
    let parsed: unknown = response;
    if (typeof text === 'string') {
      try {
        parsed = JSON.parse(text);
      } catch {
        // A tool that reports a failure as prose (the dispatch tools) is
        // kept readable instead of failing the parse.
        parsed = { text };
      }
    }
    return {
      result: parsed as any,
      hits: [...hits],
      // #2795: the MCP flag as the engine received it over the real
      // transport (HTTP MCP, or in-process for the bound channel).
      isError: response.result?.isError,
    };
  } finally {
    await engine.close();
    __resetStationControlStdioEntryForTests();
  }
}

function internalHeaders(extra: Record<string, string> = {}) {
  return {
    'content-type': 'application/json',
    [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
    [INTERNAL_PROXY_CALLER_HEADER]: 'local',
    ...extra,
  };
}

/** The credential a tool of this channel forwards on its REST calls. */
function forwardedCaller(
  channel: Channel,
  sessionId: string,
): string | undefined {
  switch (channel) {
    case 'bound':
      return mintStationControlMcpToken(sessionId, 'sdk-in-process').token;
    case 'delegated-custody':
      return mintStationControlMcpHeaderAuth(port, sessionId).token;
    case 'bearer-exposed':
      return mintStationControlMcpToken(sessionId, 'url-token').token;
    case 'pooled':
      return undefined;
  }
}

async function rest(
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: unknown,
): Promise<{ status: number; code?: string }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let code: string | undefined;
  try {
    code = (JSON.parse(text) as { code?: string }).code;
  } catch {
    code = undefined;
  }
  return { status: response.status, ...(code ? { code } : {}) };
}

// ── representative tools, one per policy class, end to end ───────────────

interface Row {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly route: string;
  /** The job a scheduler row edits, when it matters (grants are per job). */
  readonly job?: string;
  /** Drive only the REST boundary (see the row). */
  readonly restOnly?: boolean;
  /** Per caller: `allowed` or the exact typed refusal. */
  readonly expect: Record<string, 'allowed' | string>;
}

const ROWS: readonly Row[] = [
  {
    tool: 'list_agents',
    args: {},
    route: 'GET /agents',
    expect: {
      'bound op-': 'allowed',
      'delegated-custody op-': 'allowed',
      'bearer-exposed op-': 'allowed',
      'pooled none': 'station_control_caller_required',
    },
  },
  {
    tool: 'update_config',
    args: { updates: { theme: 'dark' } },
    route: 'PUT /config/app',
    expect: {
      'bound op-': 'allowed',
      'bound person-': 'station_control_role_required',
      'bound ownerless-': 'station_control_role_required',
      'delegated-custody op-': 'station_control_assurance_insufficient',
      'bearer-exposed op-': 'station_control_assurance_insufficient',
      'pooled none': 'station_control_caller_required',
    },
  },
  {
    tool: 'disable_job',
    args: { name: 'nightly' },
    route: 'PUT /scheduler/jobs/:target/disable',
    expect: {
      'bound op-': 'allowed',
      'bound person-': 'station_control_role_required',
      'delegated-custody op-': 'station_control_assurance_insufficient',
      'bearer-exposed op-': 'station_control_assurance_insufficient',
      'pooled none': 'station_control_caller_required',
    },
  },
  {
    tool: 'create_provider',
    args: { type: 'ollama', name: 'local', config: {} },
    route: 'POST /api/providers',
    expect: {
      'bound op-': 'station_control_person_only',
      'delegated-custody op-': 'station_control_person_only',
      'bearer-exposed op-': 'station_control_person_only',
      'pooled none': 'station_control_person_only',
    },
  },
  {
    tool: 'add_job',
    args: { name: 'j', prompt: 'p', trustAllTools: true },
    route: 'POST /scheduler/jobs',
    expect: {
      'bound op-': 'station_control_person_only',
      'bearer-exposed op-': 'station_control_person_only',
      'pooled none': 'station_control_person_only',
    },
  },
  {
    tool: 'add_job',
    args: { name: 'j', prompt: 'p' },
    route: 'POST /scheduler/jobs',
    expect: {
      'bound op-': 'allowed',
      'delegated-custody op-': 'station_control_assurance_insufficient',
      'pooled none': 'station_control_caller_required',
    },
  },
  {
    tool: 'update_job',
    args: { name: 'nightly', trustAllTools: true },
    route: 'PUT /scheduler/jobs/:target',
    expect: {
      'bound op-': 'station_control_person_only',
      'delegated-custody op-': 'station_control_person_only',
      'bearer-exposed op-': 'station_control_person_only',
      'pooled none': 'station_control_person_only',
    },
  },
  {
    // M1: `granted` holds a person's unattended grant, so changing what it
    // runs is a person's step — decided by the server (the tool cannot read
    // the grant store), and the typed code reaches the agent.
    tool: 'update_job',
    args: { name: 'granted', prompt: 'run something else' },
    job: 'granted',
    // Decided by the server only: the tool-side check passes, and the typed
    // code reaches the agent because the scheduler SDK error keeps the
    // envelope's code (#2708 A-1).
    route: 'PUT /scheduler/jobs/:target',
    expect: {
      'bound op-': 'station_control_person_only',
      'delegated-custody op-': 'station_control_assurance_insufficient',
      'pooled none': 'station_control_caller_required',
    },
  },
  {
    tool: 'update_job',
    args: { name: 'plain', prompt: 'run something else' },
    job: 'plain',
    route: 'PUT /scheduler/jobs/:target',
    expect: {
      'bound op-': 'allowed',
      'bound person-': 'station_control_role_required',
    },
  },
  // Slice B (decision 2): a principal-scoped read needs a session with a
  // recorded owner; slice D: a caller-less request reads nothing at all.
  {
    tool: 'list_conversations',
    args: { agent: 'station' },
    route: 'GET /api/conversations',
    expect: {
      'bound person-': 'allowed',
      'delegated-custody person-': 'allowed',
      'bearer-exposed person-': 'allowed',
      'bound ownerless-': 'station_control_role_required',
      'pooled none': 'station_control_caller_required',
    },
  },
  {
    tool: 'read_logs',
    args: {},
    route: 'GET /api/diagnostics/logs',
    expect: {
      'bound op-': 'allowed',
      'bearer-exposed person-': 'allowed',
      'pooled none': 'station_control_caller_required',
    },
  },
  {
    // The guard forwards every channel; the scheduler route admits each run
    // against its recorded target (agent-schedule-authority.routes.test.ts).
    tool: 'get_job_logs',
    args: { name: 'nightly' },
    route: 'GET /scheduler/jobs/:target/logs',
    expect: {
      'bound op-': 'allowed',
      'bound person-': 'allowed',
      'delegated-custody op-': 'allowed',
      'bearer-exposed op-': 'allowed',
      'pooled none': 'station_control_caller_required',
    },
  },
  {
    tool: 'board_pin',
    args: {
      reference: { kind: 'session', id: 's' },
      name: 'w',
      block: { type: 'card', body: 'hello' },
    },
    route: 'POST /api/board/pin',
    expect: {
      'bound person-': 'allowed',
      'delegated-custody person-': 'allowed',
      'bearer-exposed person-': 'allowed',
      'pooled none': 'station_control_caller_required',
    },
  },
];

const CHANNEL_ASSURANCE = {
  bound: 'bound',
  'delegated-custody': 'delegated-custody',
  'bearer-exposed': 'bearer-exposed',
} as const;

/** Whether a session on `channel` is never offered `tool` (see below). */
function hiddenFrom(channel: Channel, tool: string): boolean {
  if (channel === 'pooled') return false;
  const policy = (
    STATION_CONTROL_TOOL_POLICY as Record<string, StationControlToolPolicy>
  )[tool];
  return (
    !!policy && !stationControlToolListable(policy, CHANNEL_ASSURANCE[channel])
  );
}

let sessionCounter = 0;
function nextSession(prefix: string): string {
  sessionCounter += 1;
  return `${prefix === 'none' ? 'x-' : prefix}${sessionCounter}`;
}
function cases(row: Row) {
  return Object.entries(row.expect).map(([key, outcome]) => {
    const [channel, prefix] = key.split(' ') as [Channel, string];
    return { channel, prefix, outcome };
  });
}

describe('each policy class through the real tools, per delivery channel', () => {
  for (const row of ROWS.filter((candidate) => !candidate.restOnly))
    for (const { channel, prefix, outcome } of cases(row))
      test(`${row.tool}${row.args.trustAllTools ? ' (trustAllTools)' : ''}${row.job ? ` (${row.job} job)` : ''} via ${channel} (${prefix}) → ${outcome}`, async () => {
        const sessionId = nextSession(prefix);
        const {
          result,
          hits: reached,
          isError,
        } = await callTool(channel, sessionId, row.tool, row.args);
        if (hiddenFrom(channel, row.tool)) {
          // Not offered to this credential at all (`tools/list` leaves it
          // out), so the engine cannot reach the tool; the REST rows below
          // show the server still refuses what the tool would have sent.
          expect(outcome).not.toBe('allowed');
          expect(reached).toEqual([]);
          expect(isError ?? result?.error).toBeTruthy();
        } else if (outcome === 'allowed') {
          expect(reached).toEqual([row.route]);
          expect(result?.code).toBeUndefined();
        } else {
          expect(reached).toEqual([]);
          // The engine still reads the typed body, flagged as an MCP error.
          expect(result).toMatchObject({ success: false, code: outcome });
          expect(typeof result.error).toBe('string');
          expect(isError).toBe(true);
        }
      });
});

describe('tools/list offers only tools the credential could ever be allowed', () => {
  async function listed(channel: Channel, sessionId: string) {
    const engine = await engineFor(channel, sessionId);
    try {
      const response = await engine.call(5, 'tools/list', {});
      return new Set<string>(
        (response.result?.tools ?? []).map(
          (tool: { name: string }) => tool.name,
        ),
      );
    } finally {
      await engine.close();
      __resetStationControlStdioEntryForTests();
    }
  }

  // Literal pins beside the table-derived sweep below, so a table edit that
  // loosened these tools could not silently pass the derived check.
  const OPERATOR_ONLY = ['add_job', 'update_config', 'disable_job'];
  const PERSON_ONLY = ['create_provider', 'create_integration'];
  const ANY_CALLER = [
    'list_agents',
    'list_jobs',
    'get_job_logs',
    'board_pin',
    'notify_user',
  ];

  for (const channel of ['delegated-custody', 'bearer-exposed'] as const)
    test(`a ${channel} session is not offered operator-only or person-only tools`, async () => {
      const names = await listed(channel, nextSession('op-'));
      for (const tool of [...OPERATOR_ONLY, ...PERSON_ONLY])
        expect(names.has(tool), tool).toBe(false);
      for (const tool of ANY_CALLER) expect(names.has(tool), tool).toBe(true);
      for (const [tool, policy] of Object.entries(
        STATION_CONTROL_TOOL_POLICY as Record<string, StationControlToolPolicy>,
      ))
        if (names.has(tool))
          expect(stationControlToolListable(policy, channel), tool).toBe(true);
    });

  test('a bound session is offered operator tools but never a person-only one', async () => {
    const names = await listed('bound', nextSession('op-'));
    for (const tool of [...OPERATOR_ONLY, ...ANY_CALLER])
      expect(names.has(tool), tool).toBe(true);
    for (const tool of PERSON_ONLY) expect(names.has(tool), tool).toBe(false);
  });

  test('a hidden tool called by name anyway reaches nothing, and the server still refuses its route', async () => {
    const sessionId = nextSession('op-');
    const {
      hits: reached,
      isError,
      result,
    } = await callTool('delegated-custody', sessionId, 'update_config', {
      updates: { theme: 'dark' },
    });
    expect(reached).toEqual([]);
    expect(isError ?? result?.error).toBeTruthy();
    const caller = forwardedCaller('delegated-custody', sessionId)!;
    expect(
      await rest(
        'PUT',
        '/config/app',
        internalHeaders({ [STATION_CONTROL_CALLER_TOKEN_HEADER]: caller }),
        { theme: 'dark' },
      ),
    ).toEqual({ status: 403, code: 'station_control_assurance_insufficient' });
  });
});

describe('slice B: who a tool call acts for, per delivery channel', () => {
  // Decision 2: an agent reads as its session's owner at every assurance,
  // and only a bound operator caller still reads as the operator in person
  // (the internal token's home-possession, which unredacted logs key on).
  const CASES: readonly [Channel, string, string | null, boolean][] = [
    ['bound', 'op-', LOCAL_OPERATOR_PRINCIPAL_ID, true],
    ['delegated-custody', 'op-', LOCAL_OPERATOR_PRINCIPAL_ID, false],
    ['bearer-exposed', 'op-', LOCAL_OPERATOR_PRINCIPAL_ID, false],
    ['bound', 'person-', 'human:local:someone-else', false],
    ['delegated-custody', 'person-', 'human:local:someone-else', false],
    ['bearer-exposed', 'person-', 'human:local:someone-else', false],
    ['bound', 'ownerless-', null, false],
  ];
  for (const [channel, prefix, owner, localOperator] of CASES)
    test(`read_logs via ${channel} (${prefix}) acts for ${owner ?? 'no one'}; local operator: ${localOperator}`, async () => {
      const { hits: reached } = await callTool(
        channel,
        nextSession(prefix),
        'read_logs',
        {},
      );
      expect(reached).toEqual(['GET /api/diagnostics/logs']);
      expect(observed.get('GET /api/diagnostics/logs')).toEqual({
        owner,
        localOperator,
      });
    });

  test('the raw internal token alone acts for no one: it is refused, never read as the operator in person', async () => {
    observed.delete('GET /api/diagnostics/logs');
    const response = await rest(
      'GET',
      '/api/diagnostics/logs',
      internalHeaders(),
    );
    expect(response).toEqual({
      status: 403,
      code: 'station_control_caller_required',
    });
    expect(observed.has('GET /api/diagnostics/logs')).toBe(false);
  });
});

describe('the server enforces the same refusal for each channel’s forwarded credential', () => {
  // The tool-side check answered first above. This drives the REST route
  // with exactly what each channel's tool forwards, so the server guard —
  // the enforcement point — is what decides.
  for (const row of ROWS)
    for (const { channel, prefix, outcome } of cases(row))
      test(`${row.route}${row.args.trustAllTools ? ' (trustAllTools)' : ''}${row.job ? ` (${row.job} job)` : ''} with a ${channel} (${prefix}) caller → ${outcome}`, async () => {
        const sessionId = nextSession(prefix);
        const caller = forwardedCaller(channel, sessionId);
        const [method, pattern] = row.route.split(' ') as [string, string];
        const path = pattern.replace(':target', row.job ?? 'nightly');
        // What each tool actually sends: update_config its `updates`,
        // update_job every field but the route's `name`.
        const { name: _jobName, ...jobEdit } = row.args;
        const body =
          method === 'GET'
            ? undefined
            : row.tool === 'update_config'
              ? row.args.updates
              : row.tool === 'update_job'
                ? jobEdit
                : row.args;
        hits.length = 0;
        const response = await rest(
          method,
          path,
          internalHeaders(
            caller ? { [STATION_CONTROL_CALLER_TOKEN_HEADER]: caller } : {},
          ),
          body,
        );
        if (outcome === 'allowed') {
          expect(response.status).toBe(200);
          expect(hits).toEqual([row.route]);
        } else {
          expect(response).toEqual({ status: 403, code: outcome });
          expect(hits).toEqual([]);
        }
      });

  test('the raw internal token (no caller) reaches nothing, reads included', async () => {
    expect(await rest('GET', '/agents', internalHeaders())).toEqual({
      status: 403,
      code: 'station_control_caller_required',
    });
    expect(
      await rest('PUT', '/config/app', internalHeaders(), { theme: 'x' }),
    ).toEqual({ status: 403, code: 'station_control_caller_required' });
    expect(await rest('POST', '/api/providers', internalHeaders(), {})).toEqual(
      { status: 403, code: 'station_control_person_only' },
    );
    expect(hits).toEqual([]);
  });

  test('a pooled child’s own REST call carries no caller and no server attestation', async () => {
    installStationControlStdioEntry();
    expect(
      await api('/config/app', { method: 'PUT', body: '{}' }),
    ).toMatchObject({
      success: false,
      code: 'station_control_caller_required',
    });
    expect(await api('/agents')).toMatchObject({
      success: false,
      code: 'station_control_caller_required',
    });
    expect(hits).toEqual([]);
  });

  test('a forged or revoked caller credential is no caller at all', async () => {
    expect(
      await rest(
        'PUT',
        '/config/app',
        internalHeaders({ [STATION_CONTROL_CALLER_TOKEN_HEADER]: 'forged' }),
        {},
      ),
    ).toEqual({ status: 403, code: 'station_control_caller_required' });
    expect(hits).toEqual([]);
  });

  test('#4769: a restricted session acting for the operator is refused the routes of withheld tools, and keeps the rest', async () => {
    const sessionId = nextSession('op-');
    const headers = () =>
      internalHeaders({
        [STATION_CONTROL_CALLER_TOKEN_HEADER]: forwardedCaller(
          'bound',
          sessionId,
        )!,
      });
    // Unrestricted, the operator's bound session may change a setting.
    hits.length = 0;
    expect(await rest('PUT', '/config/app', headers(), { theme: 'x' })).toEqual(
      { status: 200 },
    );
    restrictedSessions.add(sessionId);
    try {
      hits.length = 0;
      for (const [method, path, body] of [
        ['PUT', '/config/app', { theme: 'x' }],
        ['POST', '/api/device-agent/open', {}],
        ['POST', '/api/orchestration/delegations', {}],
      ] as const)
        expect(await rest(method, path, headers(), body), path).toEqual({
          status: 403,
          code: 'station_control_network_restricted',
        });
      expect(hits).toEqual([]);
      // A read the allow-list keeps still reaches its route.
      expect(await rest('GET', '/agents', headers())).toEqual({ status: 200 });
      expect(hits).toEqual(['GET /agents']);
    } finally {
      restrictedSessions.delete(sessionId);
    }
  });

  test('a route handler that authorizes the caller itself (notify_user) is left to it once a caller is verified', async () => {
    // Slice D: the guard refuses a caller-less request before any route.
    expect(
      await rest('POST', '/api/notifications/agent', internalHeaders(), {}),
    ).toEqual({ status: 403, code: 'station_control_caller_required' });
    expect(hits).toEqual([]);
    const caller = forwardedCaller('bearer-exposed', nextSession('person-'))!;
    expect(
      await rest(
        'POST',
        '/api/notifications/agent',
        internalHeaders({ [STATION_CONTROL_CALLER_TOKEN_HEADER]: caller }),
        {},
      ),
    ).toEqual({ status: 200 });
    expect(hits).toEqual(['POST /api/notifications/agent']);
  });

  test('the caller projection answers a verified caller and refuses a caller-less one', async () => {
    expect(
      await rest('GET', STATION_CONTROL_CALLER_PATH, internalHeaders()),
    ).toEqual({ status: 403, code: 'station_control_caller_required' });
    const caller = forwardedCaller('bearer-exposed', nextSession('person-'))!;
    const response = await rest(
      'GET',
      STATION_CONTROL_CALLER_PATH,
      internalHeaders({ [STATION_CONTROL_CALLER_TOKEN_HEADER]: caller }),
    );
    expect(response.status).toBe(200);
  });
});

describe('who the guard does not decide', () => {
  test('the operator UI (a credential, never kind:internal) is unchanged on a guarded mutation', async () => {
    const response = await rest(
      'PUT',
      '/config/app',
      {
        'content-type': 'application/json',
        authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
      },
      { theme: 'dark' },
    );
    expect(response).toEqual({ status: 200 });
    expect(hits).toEqual(['PUT /config/app']);
    expect(refusals).toEqual([]);
  });

  test('Station’s own server code, inside an explicit server scope, carries the attestation and is not refused', async () => {
    // How an entry point (a person's chat, a webhook, the relay) calls its
    // own API: no caller context, inside `runAsStationServer`.
    expect(
      await runAsStationServer(() =>
        api('/config/app', { method: 'PUT', body: '{}' }),
      ),
    ).toEqual({ success: true });
    expect(hits).toEqual(['PUT /config/app']);
    expect(
      lastHeaders.get('PUT /config/app')?.has(INTERNAL_SERVER_SELF_HEADER),
    ).toBe(true);
  });

  test('an in-process call with no caller context and no server scope is refused: a lost context is no authority', async () => {
    expect(
      await api('/config/app', { method: 'PUT', body: '{}' }),
    ).toMatchObject({
      success: false,
      code: 'station_control_caller_required',
    });
    expect(hits).toEqual([]);
  });

  test('a forged server attestation is refused like any caller-less request', async () => {
    expect(
      await rest(
        'PUT',
        '/config/app',
        internalHeaders({ [INTERNAL_SERVER_SELF_HEADER]: 'forged' }),
        {},
      ),
    ).toEqual({ status: 403, code: 'station_control_caller_required' });
    expect(hits).toEqual([]);
  });

  // H1: a station-control tool call never carries the server attestation,
  // on any delivery channel, for an allowed mutation or a read — even when
  // the engine was driven from inside a server scope. The stub records the
  // headers the tool's REST call actually carried.
  for (const channel of [
    'bound',
    'delegated-custody',
    'bearer-exposed',
  ] as const)
    for (const [tool, args, label] of [
      [
        'board_pin',
        {
          reference: { kind: 'session', id: 's' },
          name: 'w',
          block: { type: 'card', body: 'hello' },
        },
        'POST /api/board/pin',
      ],
      ['list_agents', {}, 'GET /agents'],
    ] as const)
      test(`a ${channel} tool call (${tool}) carries its caller token and never the server attestation`, async () => {
        const { hits: reached } = await runAsStationServer(() =>
          callTool(channel, nextSession('op-'), tool, args),
        );
        expect(reached).toEqual([label]);
        const headers = lastHeaders.get(label);
        expect(headers?.has(STATION_CONTROL_CALLER_TOKEN_HEADER)).toBe(true);
        expect(headers?.has(INTERNAL_SERVER_SELF_HEADER)).toBe(false);
      });

  test('the carve-outs are exactly the readiness reads', async () => {
    expect(
      STATION_CONTROL_GUARD_CARVE_OUTS.map(
        (carveOut) => `${carveOut.method} ${carveOut.pattern.source}`,
      ),
    ).toEqual([
      'GET ^\\/api\\/system\\/identity$',
      'GET ^\\/api\\/system\\/instance$',
    ]);
    // Carved out: reaches routing (404 here, no handler mounted).
    for (const path of ['/api/system/identity', '/api/system/instance'])
      expect(await rest('GET', path, internalHeaders(), undefined)).toEqual({
        status: 404,
      });
    // Exact, not a prefix.
    for (const [method, path] of [
      ['GET', '/api/system/identity/extra'],
      ['POST', '/api/system/identity'],
    ] as const)
      expect(
        await rest(
          method,
          path,
          internalHeaders(),
          method === 'GET' ? undefined : {},
        ),
      ).toEqual({
        status: 403,
        code: 'station_control_route_unmapped',
      });
  });
});

describe('the server guard alone gives agents a typed refusal (F2)', () => {
  // The tool-side check is switched off by handing the tool a caller context
  // that claims a bound operator while forwarding no credential: the tool
  // lets the call through, and only the server guard decides.
  const toolSideOff = <T>(operation: () => T): T =>
    withStationControlCallerContext(
      {
        token: undefined,
        resolve: () => ({
          sessionId: 'claims-operator',
          assurance: 'bound',
          principal: stationControlCallerPrincipal(
            LOCAL_OPERATOR_PRINCIPAL_ID,
            'session-owner',
          ),
        }),
      },
      operation,
    );
  const handlers = () =>
    (
      createStationControlMcpServer() as unknown as {
        _registeredTools: Record<
          string,
          { handler: (args: unknown, extra?: unknown) => Promise<any> }
        >;
      }
    )._registeredTools;

  // An SDK-client tool (board_pin), an agent CRUD tool (delete_agent), a raw
  // `api()` tool (update_config), and (#2708 A-1) one SDK-client tool per
  // station-control family whose fetcher reads the envelope through the
  // SDK's envelope helper: scheduler, knowledge, integrations, reviews,
  // plugins and conversations. Skills is below: `install_skill` answers
  // `message`, not `error`. Orchestration's tools wrap their fetcher errors,
  // so its fetchers are driven directly below.
  test.each([
    ['disable_job', { name: 'nightly' }],
    ['list_conversations', { agent: 'station' }],
    ['get_conversation_messages', { agent: 'station', conversationId: 'c1' }],
    ['reindex_knowledge', {}],
    ['delete_integration', { id: 'x' }],
    ['list_review_receipts', { projectSlug: 'project-a' }],
    ['list_plugins', {}],
    // #2708 A-3a: every agent CRUD tool's fetcher now reads the envelope
    // through the helper.
    ['create_agent', { name: 'A', slug: 'a', systemPrompt: 'p' }],
    ['update_agent', { slug: 'a', name: 'B' }],
    ['delete_agent', { slug: 'a' }],
    ['update_config', { updates: { theme: 'dark' } }],
    [
      'board_pin',
      {
        reference: { kind: 'session', id: 's' },
        name: 'w',
        block: { type: 'card', body: 'hello' },
      },
    ],
  ] as const)('%s keeps the server’s code and error', async (name, args) => {
    const handler = handlers()[name]?.handler;
    const result = await toolSideOff(() => handler!(args, {}));
    expect(JSON.parse(result.content[0].text)).toEqual({
      success: false,
      code: 'station_control_caller_required',
      error: expect.stringContaining('verified calling session'),
    });
    expect(hits).toEqual([]);
    expect(refusals).toEqual(['station_control_caller_required']);
  });

  // #2708 A-1b review: the delegation tools wrap Station's answer in their
  // own sentence and used to throw it, so the agent got text only. Against
  // THIS Station (the current target) they now relay its guard's typed code,
  // keeping their sentence. A peer's code is never relayed (see
  // orchestration-portable-delegation.test.ts).
  test.each([
    ['list_delegated_tasks', {}],
    // #2795: the dispatch tools used to throw the guard's refusal, losing
    // its code for the agent and the invoke telemetry.
    ['send_message', { agent: 'writer', message: 'hi' }],
    ['delegate_task', { agent: 'writer', prompt: 'do it' }],
    ['continue_task', { taskId: 'task:1', message: 'One more thing' }],
    ['get_task', { taskId: 'task:1' }],
    ['get_task_events', { taskId: 'task:1' }],
    ['interrupt_task', { taskId: 'task:1' }],
    [
      'respond_to_task_request',
      { taskId: 'task:1', requestId: 'r1', decision: 'accept' },
    ],
  ] as const)('%s relays the server’s typed code', async (name, args) => {
    const handler = handlers()[name]?.handler;
    const result = await toolSideOff(() => handler!(args, {}));
    // `toToolEnvelope`'s failure shape; the code is this Station's guard's.
    expect(JSON.parse(result.content[0].text)).toEqual({
      success: false,
      code: 'station_control_caller_required',
      error: expect.any(String),
    });
    expect(hits).toEqual([]);
    expect(refusals).toEqual(['station_control_caller_required']);
  });

  test('install_skill keeps the server’s code beside its message', async () => {
    const handler = handlers().install_skill?.handler;
    const result = await toolSideOff(() => handler!({ id: 'x' }, {}));
    expect(JSON.parse(result.content[0].text)).toEqual({
      success: false,
      code: 'station_control_caller_required',
      message: expect.stringContaining('verified calling session'),
    });
    expect(hits).toEqual([]);
    expect(refusals).toEqual(['station_control_caller_required']);
  });
});

/**
 * #2708 A-1b: the orchestration fetchers against the real guard. The
 * delegation tools that call them wrap a failure in their own sentence
 * (`listDelegatedTasks`, `loadDelegatedTask`), so the tool envelope is not
 * where their code surfaces; the fetcher's error is. Each is called the way a
 * caller-less station-control request reaches Station (the raw internal
 * token, no caller credential), and the guard's typed refusal must arrive on
 * the SDK error as status and code.
 */
describe('orchestration fetchers keep the guard’s typed refusal', () => {
  const asRawToken = { headers: internalHeaders() };
  test.each([
    [
      'getOrchestrationSession',
      () => getOrchestrationSession(baseUrl, 't1', asRawToken),
    ],
    [
      'listOrchestrationSessions',
      () => listOrchestrationSessions(baseUrl, asRawToken),
    ],
    [
      'interruptTurn',
      () => interruptTurn(baseUrl, { threadId: 't1' }, asRawToken),
    ],
    [
      'respondToRequest',
      () =>
        respondToRequest(
          baseUrl,
          { threadId: 't1', requestId: 'r1', decision: 'accept' },
          asRawToken,
        ),
    ],
  ] as const)('%s', async (_name, call) => {
    const failure = await call().catch((caught: unknown) => caught);
    expect(failure).toBeInstanceOf(StationHttpError);
    expect(failure).toMatchObject({
      status: 403,
      code: 'station_control_caller_required',
      message: expect.stringContaining('verified calling session'),
    });
    expect(hits).toEqual([]);
    expect(refusals).toEqual(['station_control_caller_required']);
  });
});

describe('the usage-limit banner routes (#3157): a person acts, an agent cannot', () => {
  const ROUTES = [
    ['GET', '/api/orchestration/sessions/op-limited/usage-limit'],
    ['POST', '/api/orchestration/sessions/op-limited/usage-limit/resume'],
    ['POST', '/api/orchestration/sessions/op-limited/usage-limit/cancel'],
  ] as const;

  test.each([
    ['the raw internal token', () => internalHeaders()],
    [
      'a bound operator caller',
      () =>
        internalHeaders({
          [STATION_CONTROL_CALLER_TOKEN_HEADER]: mintStationControlMcpToken(
            'op-limited',
            'sdk-in-process',
          ).token,
        }),
    ],
    [
      'a bearer-exposed operator caller',
      () =>
        internalHeaders({
          [STATION_CONTROL_CALLER_TOKEN_HEADER]: mintStationControlMcpToken(
            'op-limited',
            'url-token',
          ).token,
        }),
    ],
  ])('%s is refused before any handler runs', async (_label, headers) => {
    for (const [method, path] of ROUTES)
      expect(
        await rest(method, path, headers(), method === 'GET' ? undefined : {}),
      ).toEqual({ status: 403, code: 'station_control_route_unmapped' });
    expect(hits).toEqual([]);
  });

  test('the operator UI, a credential and never kind:internal, is not the guard’s to refuse', async () => {
    for (const [method, path] of ROUTES) {
      const response = await rest(
        method,
        path,
        {
          'content-type': 'application/json',
          authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
        },
        method === 'GET' ? undefined : {},
      );
      // The harness serves no such route, so it is a plain 404: the guard let
      // the credential through to routing instead of refusing it.
      expect(response.code).toBeUndefined();
    }
  });
});

describe('the Station agent relay (M2): server code, not a carve-out', () => {
  test('a bare internal token on the relay path is refused', async () => {
    expect(
      await rest('POST', '/api/agents/default/chat', internalHeaders(), {
        input: 'hi',
      }),
    ).toEqual({ status: 403, code: 'station_control_route_unmapped' });
    expect(hits).toEqual([]);
  });

  test('the relay itself reaches /chat with the server attestation', async () => {
    const eventBus = new RealEventBus();
    const adapter = new StationAgentAdapter({
      apiBase: baseUrl,
      hasAgent: () => true,
      eventBus,
      approvalRegistry: new ApprovalRegistry(
        { info: vi.fn(), warn: vi.fn() },
        { eventBus },
      ),
    });
    await adapter.startSession({
      threadId: 'relay-thread',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer' },
    });
    await adapter.sendTurn({ threadId: 'relay-thread', input: 'hello' });
    await vi.waitFor(() => expect(hits).toEqual(['POST /api/agents/:id/chat']));
    expect(
      lastHeaders
        .get('POST /api/agents/:id/chat')
        ?.has(INTERNAL_SERVER_SELF_HEADER),
    ).toBe(true);
    expect(refusals).toEqual([]);
  });
});

describe('answering a pending request (M4): only the bound operator', () => {
  const respond = { type: 'respondToRequest', threadId: 't', requestId: 'r' };
  test.each([
    ['bound', 'op-', 'allowed'],
    ['bound', 'person-', 'station_control_role_required'],
    ['delegated-custody', 'op-', 'station_control_assurance_insufficient'],
    ['bearer-exposed', 'op-', 'station_control_assurance_insufficient'],
    ['pooled', 'none', 'station_control_caller_required'],
  ] as const)(
    'a %s (%s) caller answering with acceptForSession → %s',
    async (channel, prefix, outcome) => {
      const caller = forwardedCaller(channel, nextSession(prefix));
      const response = await rest(
        'POST',
        '/api/orchestration/commands',
        internalHeaders(
          caller ? { [STATION_CONTROL_CALLER_TOKEN_HEADER]: caller } : {},
        ),
        { ...respond, decision: 'acceptForSession' },
      );
      if (outcome === 'allowed') {
        expect(response).toEqual({ status: 200 });
        expect(hits).toEqual(['POST /api/orchestration/commands']);
      } else {
        expect(response).toEqual({ status: 403, code: outcome });
        expect(hits).toEqual([]);
      }
    },
  );

  // M-2: setting a session's approval mode to ANY value is an approval
  // decision (`auto` or a reset loosen it as surely as `never`).
  test.each([
    ['bound', 'op-', 'allowed'],
    ['bound', 'person-', 'station_control_role_required'],
    ['delegated-custody', 'op-', 'station_control_assurance_insufficient'],
    ['bearer-exposed', 'op-', 'station_control_assurance_insufficient'],
    ['pooled', 'none', 'station_control_caller_required'],
  ] as const)(
    'a %s (%s) caller setting any approval mode → %s',
    async (channel, prefix, outcome) => {
      for (const mode of ['auto', 'connection-default', 'never']) {
        hits.length = 0;
        const caller = forwardedCaller(channel, nextSession(prefix));
        const response = await rest(
          'POST',
          '/api/orchestration/commands',
          internalHeaders(
            caller ? { [STATION_CONTROL_CALLER_TOKEN_HEADER]: caller } : {},
          ),
          { type: 'setApprovalMode', threadId: 't', mode },
        );
        if (outcome === 'allowed') {
          expect([mode, response]).toEqual([mode, { status: 200 }]);
          expect(hits).toEqual(['POST /api/orchestration/commands']);
        } else {
          expect([mode, response]).toEqual([
            mode,
            { status: 403, code: outcome },
          ]);
          expect(hits).toEqual([]);
        }
      }
    },
  );

  test('the operator UI still sets an approval mode', async () => {
    expect(
      await rest(
        'POST',
        '/api/orchestration/commands',
        {
          'content-type': 'application/json',
          authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
        },
        { type: 'setApprovalMode', threadId: 't', mode: 'auto' },
      ),
    ).toEqual({ status: 200 });
    expect(refusals).toEqual([]);
  });

  // Slice C3: an interrupt is held to the caller's scope like a steer; this
  // harness composes no thread reader, so the guard cannot read the thread
  // and refuses (fail closed). The scoped outcomes are proved in the
  // production composition (`runtime-routes-station-control-authority`).
  test('an interrupt whose thread the guard cannot read is refused, and the operator UI still answers', async () => {
    const bearer = forwardedCaller('bearer-exposed', nextSession('op-'));
    expect(
      await rest(
        'POST',
        '/api/orchestration/commands',
        internalHeaders({ [STATION_CONTROL_CALLER_TOKEN_HEADER]: bearer! }),
        { type: 'interruptTurn', threadId: 't' },
      ),
    ).toEqual({ status: 403, code: 'station_control_assurance_insufficient' });
    expect(refusals).toEqual(['station_control_assurance_insufficient']);
    refusals.length = 0;
    expect(
      await rest(
        'POST',
        '/api/orchestration/commands',
        {
          'content-type': 'application/json',
          authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
        },
        { ...respond, decision: 'accept' },
      ),
    ).toEqual({ status: 200 });
    expect(refusals).toEqual([]);
  });
});

describe('a job a person granted (M1): an agent cannot change what it runs', () => {
  const bound = () =>
    internalHeaders({
      [STATION_CONTROL_CALLER_TOKEN_HEADER]: forwardedCaller(
        'bound',
        nextSession('op-'),
      )!,
    });
  test.each([
    ['prompt', { prompt: 'something else' }],
    ['agent', { agent: 'another-agent' }],
    ['provider', { provider: 'elsewhere' }],
  ] as const)(
    'changing a granted job’s %s is a person’s step even for the bound operator',
    async (_field, change) => {
      expect(
        await rest('PUT', '/scheduler/jobs/granted', bound(), change),
      ).toEqual({ status: 403, code: 'station_control_person_only' });
      expect(hits).toEqual([]);
    },
  );

  test.each([
    ['agentId', { agentId: 'another-agent' }],
    ['projectId', { projectId: 'another-project' }],
    ['target', { target: 'https://github.com/org/other/pull/2' }],
  ] as const)(
    'changing a granted job’s monitor %s is a person’s step even for the bound operator',
    async (_field, change) => {
      const monitor = { ...JOBS[0]!.monitor, ...change };
      expect(
        await rest('PUT', '/scheduler/jobs/granted', bound(), { monitor }),
      ).toEqual({ status: 403, code: 'station_control_person_only' });
      expect(hits).toEqual([]);
    },
  );

  test('other edits, unchanged values, and ungranted jobs stay the operator’s', async () => {
    for (const [target, body] of [
      ['granted', { enabled: false }],
      ['granted', { prompt: 'the reviewed prompt' }],
      ['granted', { monitor: JOBS[0]!.monitor }],
      ['plain', { prompt: 'something else' }],
    ] as const)
      expect(
        await rest('PUT', `/scheduler/jobs/${target}`, bound(), body),
      ).toEqual({ status: 200 });
    expect(hits).toHaveLength(4);
  });

  test('a revoked grant no longer holds the job', async () => {
    const store = new UnattendedGrantStore(makeTempDir('authority-revoked-'));
    const key = principalKey({ kind: 'scheduled-job', jobId: 'job-granted' });
    await store.grantTool(key, 'tool', 'human:local:operator');
    expect(
      await jobEditRetargetsGrantedWork(
        'granted',
        { prompt: 'x' },
        async () => JOBS,
        store,
      ),
    ).toBe(true);
    await store.revokeGrant(key, 'tool');
    expect(
      await jobEditRetargetsGrantedWork(
        'granted',
        { prompt: 'x' },
        async () => JOBS,
        store,
      ),
    ).toBe(false);
  });
});

// ── every tool, table-driven through the same boundary ───────────────────

/** Every (method, concrete path) any tool reaches, with its owners. */
function everyToolRoute() {
  const routes = new Map<
    string,
    { method: string; path: string; owners: StationControlToolPolicy[] }
  >();
  for (const policy of Object.values(
    STATION_CONTROL_TOOL_POLICY,
  ) as StationControlToolPolicy[])
    for (const route of policy.routes) {
      const path = route.path.replace(/:[A-Za-z]+/g, 'zz');
      const key = `${route.method} ${path}`;
      const entry = routes.get(key) ?? {
        method: route.method,
        path,
        owners: [],
      };
      entry.owners.push(policy);
      routes.set(key, entry);
    }
  return [...routes.values()];
}

/**
 * A cancel naming a wake-up the guard cannot find is refused whoever asks
 * (`wake-up-stays-in-own-conversation` fails closed); this table's `zz` id
 * names none.
 */
function refusesUnknownWakeUp(
  method: string,
  owners: readonly StationControlToolPolicy[],
): boolean {
  return (
    method === 'DELETE' &&
    owners.some((owner) =>
      owner.routes.some((route) =>
        route.rules?.includes('wake-up-stays-in-own-conversation'),
      ),
    )
  );
}

function expectedBoundaryOutcome(
  channel: Channel,
  method: string,
  owners: readonly StationControlToolPolicy[],
) {
  if (owners.every((owner) => owner.personOnly === 'always')) {
    return 'station_control_person_only';
  }
  if (channel === 'pooled') return 'station_control_caller_required';

  // These requests act for the recorded operator. At a shared leaf either
  // owner can admit the request. The route itself handles route-owned scope.
  const admitsCaller = owners.some(
    (owner) =>
      owner.personOnly !== 'always' &&
      (owner.enforcedBy === 'route' ||
        channel === 'bound' ||
        owner.assurance === 'any' ||
        (channel === 'delegated-custody' &&
          owner.assurance === 'delegated-custody')),
  );
  if (!admitsCaller) return 'station_control_assurance_insufficient';
  if (refusesUnknownWakeUp(method, owners)) {
    return 'station_control_out_of_scope';
  }
  return 'allowed';
}

describe('every tool route, table-driven through the real boundary', () => {
  test.each([
    'bound',
    'delegated-custody',
    'bearer-exposed',
    'pooled',
  ] as const)(
    '%s caller reaches exactly the leaves its authority allows',
    async (channel) => {
      const sessionId = nextSession('op-');
      const caller = forwardedCaller(channel, sessionId);
      const headers = internalHeaders(
        caller ? { [STATION_CONTROL_CALLER_TOKEN_HEADER]: caller } : {},
      );
      for (const { method, path, owners } of everyToolRoute()) {
        const leaf = `${method} ${path}`;
        const outcome = expectedBoundaryOutcome(channel, method, owners);
        const probe = { leaf, reached: [] };
        boundaryProbe = probe;
        try {
          const response = await rest(
            method,
            path,
            headers,
            method === 'GET' ? undefined : {},
          );
          if (outcome === 'allowed') {
            expect(response, leaf).toEqual({ status: 204 });
            expect(probe.reached, leaf).toEqual([
              expect.objectContaining({
                kind: 'caller',
                boundOperator: channel === 'bound',
                caller: expect.objectContaining({
                  sessionId,
                  assurance: channel,
                  principal: expect.objectContaining({
                    id: LOCAL_OPERATOR_PRINCIPAL_ID,
                    source: 'session-owner',
                  }),
                }),
              }),
            ]);
          } else {
            expect(response, leaf).toEqual({ status: 403, code: outcome });
            expect(probe.reached, leaf).toEqual([]);
          }
        } finally {
          boundaryProbe = undefined;
        }
      }
    },
  );
});

describe('a tool’s call to a saved Environment (#2377 slice C2b)', () => {
  // The tool no longer resolves, connects to or holds a credential for
  // another Station: it names the Environment to this Station's dispatch
  // route, whose remote verdict (a bound operator) and forward are pinned in
  // `runtime-routes-station-control-dispatch-scope.test.ts` and the lineage
  // suite. Here: whatever the channel, the tool reaches only that route.
  test.each([
    ['bound', 'op-'],
    ['delegated-custody', 'op-'],
    ['bearer-exposed', 'op-'],
    ['bound', 'person-'],
  ] as const)(
    'a %s (%s) caller’s delegate_task goes to this Station’s route, never the peer',
    async (channel, prefix) => {
      peerReceived.length = 0;
      dispatchBodies.length = 0;
      const response = await callTool(
        channel,
        nextSession(prefix),
        'delegate_task',
        {
          prompt: 'Draft the plan',
          agent: 'writer',
          environmentId: PEER_ENVIRONMENT_ID,
        },
      );
      expect(response.isError, JSON.stringify(response.result)).not.toBe(true);
      expect(peerReceived).toEqual([]);
      expect(dispatchBodies).toHaveLength(1);
      expect(dispatchBodies[0]!.target.environment).toEqual({
        kind: 'saved',
        id: PEER_ENVIRONMENT_ID,
      });
      expect(dispatchBodies[0]).not.toHaveProperty('delegation');
    },
  );
});

describe('after untrusted content, station-control applies the permission (#3483)', () => {
  beforeEach(() => {
    stationControlDefinition = { id: 'station-control', kind: 'mcp' };
  });
  const marked = async (channel: Channel) => {
    const sessionId = nextSession('op-');
    sharedUntrustedContentLedger.markConversation(
      sessionId,
      Promise.resolve(true),
    );
    await sharedUntrustedContentLedger.conversationHasRead(sessionId);
    const caller = forwardedCaller(channel, sessionId)!;
    const headers = internalHeaders({
      [STATION_CONTROL_CALLER_TOKEN_HEADER]: caller,
    });
    return { sessionId, headers };
  };

  test("a call that changes things asks, and only a person's approval admits it once", async () => {
    const { sessionId, headers } = await marked('bound');
    hits.length = 0;
    expect(await rest('PUT', '/config/app', headers, { theme: 'x' })).toEqual({
      status: 403,
      code: 'station_control_untrusted_content',
    });
    // Reads are not gated.
    expect(await rest('GET', '/agents', headers)).toEqual({ status: 200 });
    recordPersonApprovedCall(sessionId, 'station-control', 'update_config');
    expect(await rest('PUT', '/config/app', headers, { theme: 'x' })).toEqual({
      status: 200,
    });
    expect(await rest('PUT', '/config/app', headers, { theme: 'x' })).toEqual({
      status: 403,
      code: 'station_control_untrusted_content',
    });
    expect(hits).toEqual(['GET /agents', 'PUT /config/app']);
  });

  test("the person's allow lets it run and their deny refuses it even when approved", async () => {
    const { sessionId, headers } = await marked('bound');
    stationControlDefinition = {
      id: 'station-control',
      kind: 'mcp',
      untrustedContentPermissions: { tools: { update_config: 'allow' } },
    };
    expect(await rest('PUT', '/config/app', headers, { theme: 'x' })).toEqual({
      status: 200,
    });
    stationControlDefinition = {
      id: 'station-control',
      kind: 'mcp',
      untrustedContentPermissions: { default: 'deny' },
    };
    recordPersonApprovedCall(sessionId, 'station-control', 'update_config');
    expect(await rest('PUT', '/config/app', headers, { theme: 'x' })).toEqual({
      status: 403,
      code: 'station_control_untrusted_content',
    });
  });

  // #6067 (review missing test 16): the default orchestration set has three
  // tools that change things. In a conversation marked as having read
  // content written by others each is refused at this seam, on the
  // in-process and the header credential alike, whatever the chat's approval
  // mode; the set's conversation reads still pass.
  test.each(['bound', 'delegated-custody'] as const)(
    'the default set after untrusted content (%s): delegate_task, fork_conversation and settle_conversation are refused, conversation reads pass, and a person admits one call',
    async (channel) => {
      const { sessionId, headers } = await marked(channel);
      const writes = [
        [
          'delegate_task',
          'POST',
          '/api/orchestration/delegations',
          { prompt: 'go', target: { agent: 'writer' } },
        ],
        [
          'fork_conversation',
          'POST',
          '/agents/writer/conversations/c1/fork',
          { targetAgent: 'writer' },
        ],
        [
          'settle_conversation',
          'PUT',
          '/api/conversations/c1/work-state',
          { state: 'settled' },
        ],
      ] as const;
      for (const [tool, method, path, body] of writes)
        expect([tool, await rest(method, path, headers, body)]).toEqual([
          tool,
          { status: 403, code: 'station_control_untrusted_content' },
        ]);
      for (const [tool, path] of [
        ['read_conversation', '/agents/writer/conversations/c1/messages'],
        ['search_conversations', '/api/conversations/work/search'],
      ] as const) {
        // The guard forwards a read to its leaf: this fixture mounts no
        // handler there, so the answer is the leaf's own, never the guard's
        // 403.
        const read = await rest('GET', path, headers);
        expect([tool, read.status === 403, read.code]).toEqual([
          tool,
          false,
          undefined,
        ]);
      }
      // Only a person's approval of that tool, in that conversation, admits
      // it, and only once.
      recordPersonApprovedCall(sessionId, 'station-control', 'delegate_task');
      const [, method, path, body] = writes[0];
      expect(await rest(method, path, headers, body)).toEqual({ status: 200 });
      expect(await rest(method, path, headers, body)).toEqual({
        status: 403,
        code: 'station_control_untrusted_content',
      });
    },
  );

  test('a conversation with no untrusted content is unaffected', async () => {
    const sessionId = nextSession('op-');
    const headers = internalHeaders({
      [STATION_CONTROL_CALLER_TOKEN_HEADER]: forwardedCaller(
        'bound',
        sessionId,
      )!,
    });
    expect(await rest('PUT', '/config/app', headers, { theme: 'x' })).toEqual({
      status: 200,
    });
  });
});

describe("a delegated child's untrusted read reaches its parent (#4828)", () => {
  const callerHeaders = (sessionId: string) =>
    internalHeaders({
      [STATION_CONTROL_CALLER_TOKEN_HEADER]: forwardedCaller(
        'bound',
        sessionId,
      )!,
    });
  const childRead = (parentSessionId: string) =>
    sharedUntrustedContentLedger.markConversation(
      `child-of-${parentSessionId}`,
      Promise.resolve(true),
      {
        mode: 'isolated-child',
        depth: 1,
        maxDepth: 3,
        parentAgentSlug: agentId('writer'),
        parentConversationId: parentSessionId,
        parentSessionId,
        rootAgentSlug: agentId('writer'),
        rootConversationId: parentSessionId,
      },
    );

  test('a delegation tool call by the parent marks it when its child read untrusted content', async () => {
    const sessionId = nextSession('op-');
    childRead(sessionId);
    await sharedUntrustedContentLedger.conversationHasRead(
      `child-of-${sessionId}`,
    );
    expect(
      await sharedUntrustedContentLedger.conversationHasRead(sessionId),
    ).toBe(false);
    // `GET /agents` is `list_agents`: no delegated result, nothing carried.
    expect(await rest('GET', '/agents', callerHeaders(sessionId))).toEqual({
      status: 200,
    });
    expect(
      await sharedUntrustedContentLedger.conversationHasRead(sessionId),
    ).toBe(false);
    // The delegation route the delegation tools reach carries the read.
    expect(
      await rest(
        'POST',
        '/api/orchestration/delegations',
        callerHeaders(sessionId),
        {},
      ),
    ).toEqual({ status: 200 });
    expect(
      await sharedUntrustedContentLedger.conversationHasRead(sessionId),
    ).toBe(true);
  });

  test.each([
    ['GET', '/api/connections/agents'],
    ['GET', '/api/agents'],
    ['GET', '/api/projects/acme'],
  ])(
    'an admitted %s %s, which returns no child result, does not mark the parent (#4853)',
    async (method, path) => {
      const sessionId = nextSession('op-');
      childRead(sessionId);
      await sharedUntrustedContentLedger.conversationHasRead(
        `child-of-${sessionId}`,
      );
      const probe = { leaf: `${method} ${path}`, reached: [] };
      boundaryProbe = probe;
      try {
        // 204 from the boundary probe: the guard admitted the call.
        expect(await rest(method, path, callerHeaders(sessionId))).toEqual({
          status: 204,
        });
        expect(probe.reached).toHaveLength(1);
      } finally {
        boundaryProbe = undefined;
      }
      expect(
        await sharedUntrustedContentLedger.conversationHasRead(sessionId),
      ).toBe(false);
    },
  );

  test("a delegation read that returns the child's result still marks the parent (#4853)", async () => {
    const sessionId = nextSession('op-');
    childRead(sessionId);
    await sharedUntrustedContentLedger.conversationHasRead(
      `child-of-${sessionId}`,
    );
    const path = '/api/orchestration/delegations/task-1';
    const probe = { leaf: `GET ${path}`, reached: [] };
    boundaryProbe = probe;
    try {
      expect(await rest('GET', path, callerHeaders(sessionId))).toEqual({
        status: 204,
      });
    } finally {
      boundaryProbe = undefined;
    }
    expect(
      await sharedUntrustedContentLedger.conversationHasRead(sessionId),
    ).toBe(true);
  });

  test('a parent whose children read nothing untrusted is not marked', async () => {
    const sessionId = nextSession('op-');
    expect(
      await rest(
        'POST',
        '/api/orchestration/delegations',
        callerHeaders(sessionId),
        {},
      ),
    ).toEqual({ status: 200 });
    expect(
      await sharedUntrustedContentLedger.conversationHasRead(sessionId),
    ).toBe(false);
  });
});

describe('bounded authority inspection', () => {
  test('refuses oversized and malformed bodies and preserves valid leaf bodies', async () => {
    const headers = internalHeaders({
      [STATION_CONTROL_CALLER_TOKEN_HEADER]: forwardedCaller(
        'bound',
        nextSession('op-'),
      )!,
    });
    const app = new Hono();
    app.use(
      '*',
      createStationControlAuthorityGuard({
        resolveCaller: (request) =>
          resolveStationControlCallerForRequest(request, resolveRecord),
        isOperatorPrincipal: (id) => id === LOCAL_OPERATOR_PRINCIPAL_ID,
      }),
    );
    const leafBodies: unknown[] = [];
    app.post('/scheduler/jobs', async (c) => {
      leafBodies.push(await c.req.json());
      return c.json({ success: true });
    });
    const request = (body: RequestInit['body']) => {
      const options: RequestInit & { duplex: 'half' } = {
        method: 'POST',
        headers,
        body,
        duplex: 'half',
      };
      const value = new Request('http://guard.test/scheduler/jobs', options);
      setRuntimeAuthenticatedRequestPrincipal(value, {
        kind: 'internal',
        credential: getInternalApiToken(),
        authority: undefined,
        source: 'bearer',
      });
      return value;
    };
    const chunk = new TextEncoder().encode('x'.repeat(262144));
    let chunks = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (chunks++ < 5) controller.enqueue(chunk);
        else controller.close();
      },
    });
    const response = await app.fetch(request(body));
    expect(response.status).toBe(413);
    expect(await response.json()).toHaveProperty(
      'code',
      'station_control_request_body_refused',
    );
    expect(leafBodies).toEqual([]);
    for (const malformed of [' ', '{', new Uint8Array([0xff])]) {
      const rejected = await app.fetch(request(malformed));
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toHaveProperty(
        'code',
        'station_control_request_body_refused',
      );
    }
    expect(leafBodies).toEqual([]);
    const control = {
      name: 'bounded-control',
      prompt: 'preserved',
      agent: 'station',
    };
    expect((await app.fetch(request(JSON.stringify(control)))).status).toBe(
      200,
    );
    expect(leafBodies).toEqual([control]);
  });
});
