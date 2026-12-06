/**
 * station#3413: `list_project_activity`, `get_session_digest` and
 * `read_conversation`'s `aroundMessageId` at the REAL boundary:
 * `configureRuntimeRoutes` with the real runtime auth boundary, the real
 * station-control guard, caller and scope derivation
 * (`createStationControlDispatchScope`) over REAL session records (a real
 * `EventStore` + `OrchestrationService`), the real unified-search service and
 * the real station-control MCP server with really minted per-session tokens.
 *
 * Every event is written through `EventStore.appendEvent`, the writer the
 * runtime uses (a declared pull request with its terminal-turn admission,
 * a paired-Station Activity record through
 * `recordPeerDelegationActivityDispatch`), never a hand-written row.
 *
 * Sessions (owner A, the Station operator, unless noted):
 *  - Project 1: `a-caller` (the caller), `a-peer` (the rich one), `a-running`,
 *    `a-failed`, `a-stopped`, `a-long`, `a-anchor`, `a-child-1` (delegated by
 *    `a-peer` during its turn 2);
 *  - Project 2: `a-other-project`, `a-child-p2` (also delegated by `a-peer`);
 *  - the global space: `g-caller`, `a-global`, and a paired-Station Activity
 *    record (another host's, in no Project);
 *  - `carol-p1`: Project 1, owned by another person.
 */
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import type { Milestone } from '@kontourai/station-contracts/milestone-feed';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { runCli } from '../../../../packages/cli/src/cli.js';
import { scaleLivenessMs } from '../../../../scripts/lib/liveness-scale.mjs';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { __resetStationServerSelfAttestationForTests } from '../../../security/station-server-scope.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { createConversationForkContext } from '../../../services/orchestration/conversation-fork-context.js';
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
  stationControlToolCatalog,
} from '../../../tools/station-control-mcp-server.js';
import {
  __resetStationControlStdioEntryForTests,
  api,
  type StationControlCaller,
  stationControlCallerPrincipal,
  withStationControlCallerContext,
} from '../../../tools/station-control-shared.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../../utils/internal-api-token.js';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpToken,
  type StationControlMcpTokenChannel,
} from '../../mcp/station-control-mcp-token.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';

/**
 * The scheduler stand-in's records, for the one case that needs a settled
 * run (#5868). Empty, it answers as the inert stub always did.
 */
const scheduler = vi.hoisted(() => ({
  broadcast: undefined as ((data: string) => void) | undefined,
  jobs: undefined as unknown[] | undefined,
  logs: undefined as unknown[] | undefined,
}));

vi.mock('../runtime-route-support.js', () => {
  const stub = new Proxy({}, { get: () => () => undefined });
  const schedulerService = new Proxy(
    {
      subscribe: (send: (data: string) => void) => {
        scheduler.broadcast = send;
        return () => {
          scheduler.broadcast = undefined;
        };
      },
      listJobs: () => scheduler.jobs,
      getJobLogs: () => scheduler.logs,
    } as Record<string | symbol, unknown>,
    {
      get: (target, property) =>
        property in target ? target[property] : () => undefined,
    },
  );
  return {
    configureRuntimeSupportServices: () => ({
      schedulerService,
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

const OPERATOR_CREDENTIAL = 'test-only-operator-credential-project-activity';
const A = LOCAL_OPERATOR_PRINCIPAL_ID;
const CAROL = 'human:tailscale-serve:carol';
const makeTempDir = trackTempDirs();
const BASE_TIME = Date.parse('2026-10-05T10:00:00.000Z');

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

/** The Project 1 Sessions a caller in Project 1 may list (as `a-caller`). */
const PROJECT_1_SESSIONS = [
  'a-anchor',
  'a-caller',
  'a-child-1',
  'a-failed',
  'a-long',
  'a-peer',
  'a-running',
  'a-stopped',
  'cfg-only',
];

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Whether the `session-cli-reads` Feature Preview is on (read per request). */
let personReadsPreviewOn = true;
/** Whether the `milestone-feed` Feature Preview is on (read per request). */
let milestoneFeedPreviewOn = true;

describe('station-control Project activity, digest and read anchor (#3413)', () => {
  const closers: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    __resetStationControlMcpTokensForTests();
    __resetStationControlStdioEntryForTests();
    personReadsPreviewOn = true;
    milestoneFeedPreviewOn = true;
    scheduler.jobs = undefined;
    scheduler.logs = undefined;
    delete process.env.STATION_API_BASE;
    for (const close of closers.splice(0)) await close();
  });

  async function setup(
    options: {
      filler?: number;
      nativeSearch?: boolean;
      operatorCurrent?: () => boolean;
      /**
       * Close the Project room runtimes composition opened before the temp
       * home is removed, as the runtime's own shutdown does. Their SQLite
       * stores are what Windows refuses to delete while open.
       */
      closeRooms?: boolean;
    } = {},
  ) {
    __resetStationServerSelfAttestationForTests();
    const home = makeTempDir('station-control-project-activity-');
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

    const startSession = (
      threadId: string,
      owner: string,
      project: { id: string; slug: string } | undefined,
      options: {
        status?: 'ready' | 'running' | 'closed';
        metadata?: Record<string, unknown>;
        worktree?: { path: string; branch: string };
      } = {},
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
          agentSlug: 'codex-agent',
          ...(project
            ? {
                [SESSION_LOCAL_PROJECT_ID_METADATA_KEY]: project.id,
                projectSlug: project.slug,
              }
            : {}),
          ...(options.worktree
            ? {
                // The stamp a worktree-isolated start records.
                worktree: {
                  mode: 'worktree',
                  repoPath: '/repo',
                  baseRef: 'origin/main',
                  cleanupPolicy: 'preserve',
                  preserveOnFailure: true,
                  createdAt: new Date(BASE_TIME).toISOString(),
                  ...options.worktree,
                },
              }
            : {}),
          ...options.metadata,
        },
      } as never);
      store.upsertSession({
        threadId,
        provider: 'codex',
        status: options.status ?? 'ready',
        createdAt: at(),
        updatedAt: at(),
        ...(options.worktree ? { cwd: options.worktree.path } : {}),
      } as never);
    };

    interface TurnOptions {
      prompt?: string;
      tools?: Array<{
        name: string;
        kind?: string;
        path?: string;
        status?: 'success' | 'error';
      }>;
      /** How the turn ends; `open` writes no terminal. */
      end: 'completed' | 'failed' | 'aborted' | 'cancelled' | 'open';
      answer?: string;
      pullRequests?: Array<{ owner: string; name: string; ref: string }>;
      /** A message steered into the running turn (the same turn id, `inputKind: 'steer'`). */
      steer?: string;
    }
    const writeTurn = (threadId: string, n: number, options: TurnOptions) => {
      const turnId = `${threadId}-turn-${n}`;
      const base = { threadId, turnId, provider: 'codex' } as const;
      store.appendEvent({
        ...base,
        eventId: `${turnId}:start`,
        method: 'turn.started',
        createdAt: at(),
        prompt: options.prompt ?? `${threadId} request ${n}`,
      } as never);
      if (options.steer !== undefined)
        store.appendEvent({
          ...base,
          eventId: `${turnId}:steer`,
          method: 'turn.started',
          createdAt: at(),
          inputKind: 'steer',
          prompt: options.steer,
        } as never);
      (options.tools ?? []).forEach((tool, index) => {
        const toolCallId = `${turnId}:call-${index}`;
        store.appendEvent({
          ...base,
          eventId: `${toolCallId}:started`,
          method: 'tool.started',
          createdAt: at(),
          itemId: toolCallId,
          toolCallId,
          toolName: tool.name,
          ...(tool.kind ? { toolKind: tool.kind } : {}),
          arguments: tool.path ? { path: tool.path } : { command: 'ls' },
        } as never);
        store.appendEvent({
          ...base,
          eventId: `${toolCallId}:completed`,
          method: 'tool.completed',
          createdAt: at(),
          itemId: toolCallId,
          toolCallId,
          toolName: tool.name,
          ...(tool.kind ? { toolKind: tool.kind } : {}),
          status: tool.status ?? 'success',
        } as never);
      });
      if (options.end === 'open') return;
      if (options.end === 'failed')
        store.appendEvent({
          ...base,
          eventId: `${turnId}:error`,
          method: 'runtime.error',
          createdAt: at(),
          severity: 'error',
          message: 'The engine failed',
        } as never);
      else if (options.end === 'aborted')
        store.appendEvent({
          ...base,
          eventId: `${turnId}:abort`,
          method: 'turn.aborted',
          createdAt: at(),
          reason: 'user-stop',
        } as never);
      else {
        const eventId = `${turnId}:done`;
        const declared = (options.pullRequests ?? []).map((pr, index) => ({
          handle: `${turnId}:handle-${index}`,
          declaration: {
            version: 'declared-output/v1' as const,
            declarationId: `${turnId}:declaration-${index}`,
            sessionId: threadId,
            eventId,
            turnId,
            toolCallId: `${turnId}:declare-${index}`,
            declaredAt: at(),
            descriptor: {
              kind: 'pull-request' as const,
              provider: 'github',
              host: 'github.com',
              repository: { owner: pr.owner, name: pr.name },
              ref: pr.ref,
              nativeId: `${pr.owner}/${pr.name}#${pr.ref}`,
            },
          },
        }));
        store.appendEvent(
          {
            ...base,
            eventId,
            method: 'turn.completed',
            createdAt: at(),
            finishReason: options.end === 'cancelled' ? 'cancelled' : 'stop',
            outputText: options.answer ?? `${threadId} answer ${n}`,
          } as never,
          declared,
        );
      }
    };

    // Sessions.
    startSession('a-caller', A, p1);
    startSession('a-peer', A, p1, {
      worktree: { path: '/work/a-peer', branch: 'feat/a-peer' },
    });
    startSession('a-running', A, p1, { status: 'running' });
    startSession('a-failed', A, p1);
    startSession('a-stopped', A, p1);
    startSession('a-long', A, p1);
    startSession('a-anchor', A, p1);
    // Runs unconfined: another Session's host is never a scoped caller's to read.
    startSession('a-host', A, p1, {
      metadata: { stationConfinement: 'host' },
    });
    startSession('a-other-project', A, p2);
    startSession('g-caller', A, undefined);
    startSession('a-global', A, undefined);
    startSession('carol-p1', CAROL, p1);
    // A Session whose only start record is a `session.configured` carrying its
    // Project: the scope owner reads that record when no `session.started`
    // has metadata, so the list's narrowing must keep it as a candidate.
    store.appendEvent({
      eventId: 'cfg-only:configured',
      threadId: 'cfg-only',
      sessionId: 'cfg-only',
      provider: 'codex',
      method: 'session.configured',
      createdAt: at(),
      metadata: {
        userId: A,
        agentSlug: 'codex-agent',
        [SESSION_LOCAL_PROJECT_ID_METADATA_KEY]: p1.id,
        projectSlug: p1.slug,
      },
    } as never);
    store.upsertSession({
      threadId: 'cfg-only',
      provider: 'codex',
      status: 'ready',
      createdAt: at(),
      updatedAt: at(),
    } as never);
    // A Session whose Project cannot be confirmed (a slug with no recorded
    // Project id): its own scope is unreadable, so it matches nothing.
    startSession('u-caller', A, undefined, {
      metadata: { projectSlug: 'project-1' },
    });

    writeTurn('a-caller', 1, { end: 'completed', prompt: 'CALLER-WORK' });
    writeTurn('cfg-only', 1, {
      end: 'completed',
      prompt: 'CONFIGURED-ONLY-WORK',
    });
    writeTurn('a-host', 1, { end: 'completed', prompt: 'HOST-SECRET' });
    writeTurn('a-running', 1, {
      end: 'open',
      prompt: 'RUNNING-WORK still going',
    });
    writeTurn('a-failed', 1, { end: 'failed', prompt: 'FAILED-WORK' });
    writeTurn('a-stopped', 1, { end: 'aborted', prompt: 'STOPPED-WORK' });
    writeTurn('a-other-project', 1, {
      end: 'completed',
      prompt: 'OTHER-PROJECT-SECRET',
    });
    writeTurn('a-global', 1, { end: 'completed', prompt: 'GLOBAL-SECRET' });
    writeTurn('g-caller', 1, { end: 'completed', prompt: 'G-CALLER-WORK' });
    writeTurn('carol-p1', 1, { end: 'completed', prompt: 'CAROL-SECRET' });
    // Filler: other Projects' Sessions (two turns each), for the scale checks.
    for (let n = 0; n < (options.filler ?? 0); n += 1) {
      startSession(`f-${n}`, A, p2);
      writeTurn(`f-${n}`, 1, { end: 'completed' });
      writeTurn(`f-${n}`, 2, { end: 'completed' });
    }

    // The rich Session: every kind of turn, in order.
    writeTurn('a-peer', 1, {
      end: 'completed',
      prompt: `${'  \n'}Fix the flaky retry test\nSecond line that is not the request`,
      tools: [
        { name: 'Bash' },
        { name: 'Bash' },
        { name: 'Bash' },
        { name: 'Read' },
        { name: 'Read' },
        { name: 'edit_file', kind: 'edit', path: 'src/retry.ts' },
        { name: 'edit_file', kind: 'edit', path: 'src/retry.ts' },
        { name: 'delete_file', kind: 'delete', path: 'src/old.ts' },
        // Not a recorded kind: a path in a tool's arguments alone is not a file touched.
        { name: 'search', path: 'src/never-listed.ts' },
        // A failed edit touched nothing.
        {
          name: 'edit_file',
          kind: 'edit',
          path: 'src/failed.ts',
          status: 'error',
        },
      ],
      pullRequests: [{ owner: 'kontourai', name: 'station', ref: '3413' }],
      steer: 'STEER-NOT-A-TURN please also check the docs',
    });
    // The turn during which two children are delegated (below).
    writeTurn('a-peer', 2, {
      end: 'failed',
      prompt: 'Second request',
      tools: [{ name: 'delegate_task' }],
    });
    // Delegated children, started after turn 2 began and before turn 3: the
    // metadata the delegation start stamps (`parentConversationId` with the
    // provenance stamp). Station-derived, in two Projects.
    for (const [threadId, project] of [
      ['a-child-1', p1],
      ['a-child-p2', p2],
    ] as const)
      startSession(threadId, A, project, {
        metadata: {
          taskId: `task:${threadId}`,
          delegation: { parentConversationId: 'a-peer' },
          stationDelegationProvenance: 'caller-derived',
        },
      });
    writeTurn('a-child-1', 1, { end: 'completed', prompt: 'CHILD-WORK' });
    writeTurn('a-child-p2', 1, { end: 'completed', prompt: 'CHILD-P2-WORK' });
    writeTurn('a-peer', 3, { end: 'aborted', prompt: 'Third request' });
    writeTurn('a-peer', 4, { end: 'cancelled', prompt: 'Fourth request' });
    writeTurn('a-peer', 5, { end: 'open', prompt: 'x'.repeat(5000) });

    // A long Session: sixty turns, each with a long multi-line request, many
    // distinct tools, many files and pull requests.
    for (let n = 1; n <= 60; n += 1)
      writeTurn('a-long', n, {
        end: 'completed',
        prompt: `Turn ${n} ${'long request \u001b'.repeat(400)}\nsecond\nthird`,
        tools: Array.from({ length: 14 }, (_, index) => ({
          name: `tool_${'x'.repeat(40)}_${index}`,
          kind: 'edit',
          path: `src/${'deep/'.repeat(30)}file-${n}-${index}.ts`,
        })),
        pullRequests: Array.from({ length: 7 }, (_, index) => ({
          owner: 'kontourai',
          name: 'station',
          ref: String(n * 10 + index),
        })),
      });

    // A transcript to search and read at a hit: sixty messages, the marker
    // in the user message of turn 17 and in the assistant message of turn 23.
    for (let n = 1; n <= 30; n += 1)
      writeTurn('a-anchor', n, {
        end: 'completed',
        prompt:
          n === 17 ? 'The zephyrquartz marker is here' : `Anchor question ${n}`,
        answer: n === 23 ? 'Answer holding quasarmarker' : `Anchor answer ${n}`,
      });

    const orchestration = new OrchestrationService({
      eventStore: store,
      adoptionLedger: store.createAdoptionLedger(),
      eventBus: new EventBus(),
      adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
      logger: { debug() {}, warn() {} },
    });
    orchestration.initialize();
    // Another Station's Activity record (a paired-Station delegation), in no
    // Project, through the writer the delegation route uses.
    orchestration.recordPeerDelegationActivityDispatch({
      taskId: 'remote-task',
      conversationId: 'remote-conversation',
      prompt: 'REMOTE-SECRET work on another Station',
      userId: A,
      environment: { id: 'peer-env', name: 'Peer Station', kind: 'peer' },
      target: { kind: 'agent', id: 'remote-agent' },
    });
    const taskGraph = new TaskGraphService(home, {
      projectService: { getProject: () => p1 },
    });
    const runtimeSearch = createRuntimeSearch({
      stationId: '44444444-4444-4444-8444-444444444444',
      tasks: taskGraph,
      transcripts: orchestration,
    });
    closers.push(async () => {
      await runtimeSearch.close();
      try {
        await orchestration.shutdown();
      } catch (error) {
        // `shutdown` checks the transcript worker's phase right after its own
        // close window; only that exact pending-retirement report is
        // tolerated (tracked in #3266).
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
    const runtimeBus = new EventBus();
    /**
     * A runtime event on the runtime's bus, in the frame
     * `OrchestrationService` publishes it in (the event beside its sequence).
     */
    const publishRuntimeEvent = (event: Record<string, unknown>) =>
      runtimeBus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {
        event: {
          eventId: `${String(event.threadId)}:${String(event.method)}:${tick}`,
          provider: 'codex',
          createdAt: at(),
          ...event,
        },
        globalSequence: tick,
      });
    const context = deepStub({
      projectMembership: undefined,
      projectSharedTasks: undefined,
      deploymentAuthentication: undefined,
      localAccounts: undefined,
      applicationSessions: undefined,
      app,
      port: 4321,
      appConfig: {},
      eventBus: runtimeBus,
      configLoader: {
        getProjectHomeDir: () => home,
        loadAppConfig: () => ({}),
      },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      activeAgents: new Map(),
      agentService: { listAgents: () => [] },
      agentMetadataMap: new Map(),
      agentFixedTokens: new Map(),
      agentTools: new Map(),
      agentStats: new Map(),
      agentStatus: new Map(),
      memoryAdapters: new Map([
        ['default', new FileMemoryAdapter({ projectHomeDir: home })],
      ]),
      metricsLog: [],
      monitoringEvents: [],
      featurePreviews: {
        bind: (definition: { id: string }) => ({
          select: <T>(branches: { enabled: () => T; disabled: () => T }) =>
            (
              definition.id === 'milestone-feed'
                ? milestoneFeedPreviewOn
                : personReadsPreviewOn
            )
              ? branches.enabled()
              : branches.disabled(),
        }),
      },
      orchestrationEventStore: store,
      orchestrationService: orchestration,
      runtimeSearch: options.nativeSearch === false ? undefined : runtimeSearch,
      storageAdapter: storage,
      taskGraphService: taskGraph,
      projectService: projects,
      environmentSecurityService: deepStub({
        verifyCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL,
        authorizeCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL &&
          (options.operatorCurrent?.() ?? true),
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
    if (options.closeRooms)
      closers.push(async () => {
        await result.projectRoomRuntime?.close();
        await result.projectTaskRoomRuntime?.close();
      });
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
    // The requests the tools send to Station's own routes: a refusal made by
    // a tool's own schema never sends one.
    const routeRequests: string[] = [];
    const workSearchStatuses: number[] = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (
        url.startsWith(base) &&
        /\/api\/orchestration\/session-activity/.test(url)
      )
        routeRequests.push(new URL(url).pathname);
      const response = await realFetch(input, init);
      if (
        url.startsWith(base) &&
        new URL(url).pathname === '/api/conversations/work/search'
      )
        workSearchStatuses.push(response.status);
      return response;
    });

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

    const OWNER: Record<string, string | undefined> = {
      'a-caller': A,
      'a-peer': A,
      'g-caller': A,
      'u-caller': A,
      'a-host': A,
      'p-old': A,
      'u-old': A,
      'carol-p1': CAROL,
    };
    /** A station-control tool call, as the engine's MCP client makes it. */
    async function tool(
      caller: Caller,
      name: string,
      args: Record<string, unknown>,
    ): Promise<{ isError: boolean; body: any }> {
      const { token } = mintStationControlMcpToken(
        caller.session,
        caller.channel,
      );
      const owner = OWNER[caller.session];
      const verified: StationControlCaller = owner
        ? {
            sessionId: caller.session,
            assurance: ASSURANCE[caller.channel],
            principal: stationControlCallerPrincipal(owner, 'session-owner'),
          }
        : { sessionId: caller.session, assurance: ASSURANCE[caller.channel] };
      const response = await withStationControlCallerContext(
        { token, resolve: () => verified },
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

    /** A request exactly as a tool makes it, bypassing the tool's own schema. */
    async function asTool(caller: Caller, path: string): Promise<any> {
      const { token } = mintStationControlMcpToken(
        caller.session,
        caller.channel,
      );
      return withStationControlCallerContext(
        { token, resolve: () => null },
        () => api(path),
      );
    }

    /** A request with only the internal credential (a raw token, a pooled child). */
    async function rawRequest(
      path: string,
      extra: Record<string, string> = {},
    ) {
      const response = await realFetch(`${base}${path}`, {
        headers: {
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_PROXY_CALLER_HEADER]: 'local',
          ...extra,
        },
      });
      return {
        status: response.status,
        body: (await response.json()) as any,
      };
    }

    /** A person's own request: the operator's credential, no caller. */
    async function personRequest(path: string) {
      const response = await realFetch(`${base}${path}`, {
        headers: { authorization: `Bearer ${OPERATOR_CREDENTIAL}` },
      });
      return {
        status: response.status,
        body: (await response.json()) as any,
      };
    }

    return {
      base,
      home,
      personRequest,
      store,
      memory: context.memoryAdapters.get('default')!,
      orchestration,
      tool,
      asTool,
      rawRequest,
      routeRequests,
      workSearchStatuses,
      appendTurn: writeTurn,
      startSession,
      at,
      p1,
      publishRuntimeEvent,
    };
  }

  const ids = (body: any): string[] =>
    ((body?.data?.sessions ?? []) as { sessionId: string }[])
      .map((row) => row.sessionId)
      .sort();

  describe('work discovery through MCP tools/call', () => {
    test(
      'other Projects do not exhaust this caller’s admitted search scan',
      async () => {
        const { tool, memory } = await setup();
        for (let start = 0; start < 2_001; start += 32)
          await Promise.all(
            Array.from({ length: Math.min(32, 2_001 - start) }, (_, offset) =>
              memory.createConversation({
                id: `other-project-${start + offset}`,
                userId: A,
                resourceId: 'default',
                title: 'Unrelated conversation',
                metadata: { projectSlug: 'project-2' },
              }),
            ),
          );
        const result = await tool(bearer('a-caller'), 'search_conversations', {
          query: 'zephyrquartz',
        });
        expect(result.isError, JSON.stringify(result.body)).toBe(false);
        expect(result.body.data).toMatchObject({
          state: 'available',
          results: [expect.objectContaining({ conversationId: 'a-anchor' })],
          incompleteSources: [],
        });
      },
      scaleLivenessMs(90_000),
    );

    test(
      'marks the 2,001st admitted metadata candidate partial and keeps a native-only hit',
      async () => {
        const { tool, startSession, appendTurn, p1, orchestration } =
          await setup();
        const agent = 'scan-agent';
        const metadata = { agentSlug: agent };
        startSession('scan-indexed-anchor', A, p1, { metadata });
        appendTurn('scan-indexed-anchor', 0, {
          prompt: 'exactbudgetneedle',
          end: 'completed',
        });
        for (let n = 0; n < 2_000; n += 1)
          startSession(`scan-exact-${n}`, A, p1, { metadata });
        const count = async () =>
          (
            await orchestration.listSessionReadModel(
              sessionReadAuthorityFromRequest(A, undefined, undefined),
              { purpose: 'work-search' },
            )
          ).filter((row) => row.assignedAgentSlug === agent).length;
        const search = () =>
          tool(bearer('a-caller'), 'search_conversations', {
            query: 'exactbudgetneedle',
            agent,
          });
        expect(await count()).toBe(2_001); // 2,000 metadata candidates and one indexed hit.
        expect(await search()).toMatchObject({
          isError: false,
          body: {
            data: {
              state: 'available',
              results: [
                expect.objectContaining({
                  conversationId: 'scan-indexed-anchor',
                }),
              ],
              incompleteSources: [],
            },
          },
        });
        startSession('scan-exact-overflow', A, p1, { metadata });
        expect(await count()).toBe(2_002);
        expect(await search()).toMatchObject({
          isError: false,
          body: {
            data: {
              state: 'partial',
              results: [
                expect.objectContaining({
                  conversationId: 'scan-indexed-anchor',
                }),
              ],
              incompleteSources: [
                {
                  source: 'station.conversations',
                  state: 'partial',
                  reason: 'metadata-scan-limit',
                },
              ],
            },
          },
        });
      },
      scaleLivenessMs(90_000),
    );

    test('reports an ordinary file transcript reader error as a sanitized HTTP 503', async () => {
      const { asTool, memory, workSearchStatuses } = await setup();
      const id = 'file-reader-error';
      await memory.createConversation({
        id,
        userId: A,
        resourceId: 'default',
        title: 'private fixture transcript',
        metadata: { projectSlug: 'project-1' },
      });
      const realGetConversation = memory.getConversation.bind(memory);
      const failed = vi
        .spyOn(memory, 'getConversation')
        .mockImplementation(async (conversationId) => {
          if (conversationId === id)
            throw new Error('fixture private disk error');
          return realGetConversation(conversationId);
        });
      expect(
        await asTool(
          bound('a-caller'),
          '/api/conversations/work/search?query=private+fixture',
        ),
      ).toEqual({ success: false, error: 'Search unavailable' });
      expect(failed).toHaveBeenCalledWith(id);
      expect(workSearchStatuses).toEqual([503]);
    });

    test('skips an unreadable file lineage without losing readable indexed matches', async () => {
      const { tool, memory, store, startSession, p1, at } = await setup();
      startSession('stored-lineage', A, p1);
      await memory.createConversation({
        id: 'stored-lineage',
        userId: A,
        resourceId: 'default',
        title: 'zephyrquartz unreadable title',
        metadata: { projectSlug: 'project-1' },
      });
      let predecessor = 'stored-lineage';
      for (let n = 1; n <= 64; n += 1)
        predecessor = store.reserveNextConversationSession({
          conversationId: 'stored-lineage',
          predecessorSessionId: predecessor,
          proposedSessionId: `stored-lineage-${n}`,
          createdAt: at(),
        }).lineage.sessionId;
      const read = await tool(bound('a-caller'), 'read_conversation', {
        conversationId: 'stored-lineage',
      });
      expect(read.body).toMatchObject({
        success: false,
        code: 'conversation_lineage_too_long',
      });
      const result = await tool(bound('a-caller'), 'search_conversations', {
        query: 'zephyrquartz',
      });
      expect(result.isError, JSON.stringify(result.body)).toBe(false);
      expect(result.body.data).toMatchObject({
        state: 'partial',
        results: [expect.objectContaining({ conversationId: 'a-anchor' })],
        incompleteSources: expect.arrayContaining([
          {
            source: 'station.files',
            state: 'partial',
            reason: 'conversation-lineage-too-long',
          },
        ]),
      });
    });

    test('bounds file transcript reads per search and reports unsearched files as partial', async () => {
      const { tool, memory } = await setup();
      for (let n = 0; n < 33; n += 1) {
        const id = `budget-${n}`;
        await memory.createConversation({
          id,
          userId: A,
          resourceId: 'default',
          title: 'Budget file',
          metadata: { projectSlug: 'project-1' },
        });
        await memory.addMessage(
          {
            id: `${id}-message`,
            role: 'user',
            parts: [{ type: 'text', text: 'filebudget match' }],
          },
          A,
          id,
        );
      }
      const reads = vi.spyOn(memory, 'getMessages');
      const result = await tool(bound('a-caller'), 'search_conversations', {
        query: 'filebudget',
        limit: 50,
      });
      expect(result.isError, JSON.stringify(result.body)).toBe(false);
      expect(result.body.data).toMatchObject({
        state: 'partial',
        incompleteSources: expect.arrayContaining([
          {
            source: 'station.files',
            state: 'partial',
            reason: 'transcript-read-limit',
          },
        ]),
      });
      expect(result.body.data.results).toHaveLength(32);
      expect(new Set(reads.mock.calls.map(([, id]) => id)).size).toBe(32);
    });

    test('reports the missing native message search source instead of a conclusive miss', async () => {
      const { tool } = await setup({ nativeSearch: false });
      const result = await tool(bearer('a-caller'), 'search_conversations', {
        query: 'zephyrquartz',
      });
      expect(result.isError, JSON.stringify(result.body)).toBe(false);
      expect(result.body.data).toMatchObject({
        state: 'partial',
        results: [],
        incompleteSources: expect.arrayContaining([
          {
            source: 'station.messages',
            state: 'unavailable',
            reason: 'source-unavailable',
          },
        ]),
      });
    });

    test('skips a stale file listing that no longer reads while retaining an existing empty conversation', async () => {
      const { tool, memory } = await setup();
      for (const id of ['deleted-file', 'empty-file'])
        await memory.createConversation({
          id,
          userId: A,
          resourceId: 'default',
          title: 'vacancy title',
          metadata: { projectSlug: 'project-1' },
        });
      const listed = await memory.getConversationsByUserId(A);
      await memory.deleteConversation('deleted-file');
      // The listing precedes deletion; transcript admission must still check the current read.
      vi.spyOn(memory, 'getConversationsByUserId').mockResolvedValue(listed);
      const result = await tool(bound('a-caller'), 'search_conversations', {
        query: 'vacancy',
      });
      expect(result.isError, JSON.stringify(result.body)).toBe(false);
      expect(result.body.data.results).toEqual([
        expect.objectContaining({ conversationId: 'empty-file' }),
      ]);
    });

    test('searches as the CLI person through the authenticated route', async () => {
      const { base, rawRequest } = await setup();
      const output = vi.spyOn(console, 'log').mockImplementation(() => {});
      const cli = (query: string, ...flags: string[]) =>
        runCli([
          'conversation',
          'search',
          query,
          ...flags,
          `--api-base=${base}`,
          `--credential=${OPERATOR_CREDENTIAL}`,
        ]);
      try {
        await cli('zephyrquartz', '--project=project-1');
        expect(JSON.parse(String(output.mock.lastCall?.[0]))).toMatchObject({
          results: [
            expect.objectContaining({
              conversationId: 'a-anchor',
              projectSlug: 'project-1',
            }),
          ],
        });
        await cli('CAROL-SECRET');
        expect(JSON.parse(String(output.mock.lastCall?.[0]))).toMatchObject({
          results: [],
        });
        expect(
          await rawRequest('/api/conversations/work/search?query=zephyrquartz'),
        ).toMatchObject({
          status: 403,
          body: { code: 'station_control_caller_required' },
        });
      } finally {
        output.mockRestore();
      }
    });

    test('CLI deletes only the person’s owned saved conversation from the matching Agent', async () => {
      const { base, memory } = await setup();
      for (const [id, userId] of [
        ['mine', A],
        ['a-anchor', A],
        ['foreign', CAROL],
        ['legacy', 'old-os-alias'],
      ] as const) {
        await memory.createConversation({
          id,
          userId,
          resourceId: 'default',
          title: id,
          metadata: {},
        });
      }
      const output = vi.spyOn(console, 'log').mockImplementation(() => {});
      const remove = (agent: string, id: string, ...flags: string[]) =>
        runCli([
          'conversation',
          'delete',
          agent,
          id,
          ...flags,
          `--api-base=${base}`,
          `--credential=${OPERATOR_CREDENTIAL}`,
        ]);
      try {
        await expect(remove('station', 'mine')).rejects.toThrow(
          'requires --confirm',
        );
        await expect(memory.getConversation('mine')).resolves.toMatchObject({
          userId: A,
        });
        for (const [agent, id] of [
          ['assistant', 'mine'],
          ['station', 'foreign'],
          ['station', 'legacy'],
        ] as const) {
          await expect(remove(agent, id, '--confirm')).rejects.toMatchObject({
            status: 404,
            code: 'owned_conversation_not_found',
          });
        }
        await expect(
          remove('station', 'a-anchor', '--confirm'),
        ).rejects.toMatchObject({
          status: 409,
        });
        await expect(memory.getConversation('a-anchor')).resolves.toMatchObject(
          { userId: A },
        );
        await remove('station', 'mine', '--confirm');
        expect(JSON.parse(String(output.mock.lastCall?.[0]))).toMatchObject({
          success: true,
        });
        await expect(memory.getConversation('mine')).resolves.toBeNull();
        await expect(memory.getConversation('foreign')).resolves.toMatchObject({
          userId: CAROL,
        });
        await expect(memory.getConversation('legacy')).resolves.toMatchObject({
          userId: 'old-os-alias',
        });
      } finally {
        output.mockRestore();
      }
    });

    test('CLI owned delete refuses authority lost during an asynchronous ownership read', async () => {
      let current = true;
      const { base, memory } = await setup({ operatorCurrent: () => current });
      await memory.createConversation({
        id: 'revoke-during-read',
        userId: A,
        resourceId: 'default',
        title: 'Keep this conversation',
        metadata: {},
      });
      const get = memory.getConversation.bind(memory);
      const expected = await get('revoke-during-read');
      let reads = 0;
      const lookup = vi
        .spyOn(memory, 'getConversation')
        .mockImplementation(async (id) => {
          const stored = await get(id);
          if (id === 'revoke-during-read' && ++reads === 2) current = false;
          return stored;
        });
      try {
        await expect(
          runCli([
            'conversation',
            'delete',
            'station',
            'revoke-during-read',
            '--confirm',
            `--api-base=${base}`,
            `--credential=${OPERATOR_CREDENTIAL}`,
          ]),
        ).rejects.toMatchObject({
          status: 404,
          code: 'owned_conversation_not_found',
        });
        expect(reads).toBe(2);
        await expect(get('revoke-during-read')).resolves.toEqual(expected);
      } finally {
        lookup.mockRestore();
      }
    });

    test('CLI owned delete refuses a different owner recorded after the adapter cached the conversation', async () => {
      const { base, home, memory } = await setup();
      const row = {
        id: 'owner-changed',
        resourceId: 'default',
        title: 'Saved',
        metadata: {},
      };
      await memory.createConversation({ ...row, userId: A });
      const writer = new FileMemoryAdapter({ projectHomeDir: home });
      await writer.createConversation({ ...row, userId: CAROL });
      await expect(memory.getConversation(row.id)).resolves.toMatchObject({
        userId: A,
      });

      await expect(
        runCli([
          'conversation',
          'delete',
          'station',
          row.id,
          '--confirm',
          `--api-base=${base}`,
          `--credential=${OPERATOR_CREDENTIAL}`,
        ]),
      ).rejects.toMatchObject({
        status: 404,
        code: 'owned_conversation_not_found',
      });
      const fresh = new FileMemoryAdapter({ projectHomeDir: home });
      await expect(fresh.getConversation(row.id)).resolves.toMatchObject({
        userId: CAROL,
      });
    });

    test.each([false, true])(
      'CLI owned fork delete reports the actual retirement boundary (already committed: %s)',
      async (afterRetirement) => {
        let current = true;
        const { base, memory, store, orchestration, at } = await setup({
          operatorCurrent: () => current,
        });
        const id = 'revoke-fork';
        const snapshot = createConversationForkContext({
          forkEventId: 'revoke-fork-event',
          sourceConversationId: 'a-anchor',
          sourceSessionId: 'a-anchor',
          sourceAgent: 'codex-agent',
          targetConversationId: id,
          targetAgent: 'station',
          ownerUserId: A,
          branchPointTurnId: 'revoke-fork-turn',
          sourceTitle: 'Source',
          createdAt: at(),
          messages: [],
        });
        store.reserveConversationForkContext(snapshot);
        await memory.createConversation({
          id,
          userId: A,
          resourceId: 'default',
          title: snapshot.title,
          metadata: {},
        });
        const before = await memory.getConversation(id);
        const retire =
          orchestration.deleteUnstartedConversationForkContext.bind(
            orchestration,
          );
        const boundary = vi
          .spyOn(orchestration, 'deleteUnstartedConversationForkContext')
          .mockImplementationOnce(async (...args) => {
            if (!afterRetirement) current = false;
            const result = await retire(...args);
            if (afterRetirement) current = false;
            return result;
          });
        try {
          await expect(
            runCli([
              'conversation',
              'delete',
              'station',
              id,
              '--confirm',
              `--api-base=${base}`,
              `--credential=${OPERATOR_CREDENTIAL}`,
            ]),
          ).rejects.toMatchObject(
            afterRetirement
              ? { status: 409, code: 'owned_conversation_deletion_incomplete' }
              : { status: 404, code: 'owned_conversation_not_found' },
          );
          expect(boundary).toHaveBeenCalledOnce();
          expect(store.conversationForkContextReference(id)?.state).toBe(
            afterRetirement ? 'deleted' : 'prepared',
          );
          await expect(memory.getConversation(id)).resolves.toEqual(before);
        } finally {
          boundary.mockRestore();
        }
      },
    );

    test('searches title and content, misses, filters agent/project, bounds results and preserves read authorization', async () => {
      const { tool, asTool, startSession, p1, memory } = await setup();
      startSession('a-title', A, p1, {
        metadata: { delegationTitle: 'Title-only celestine' },
      });
      await memory.createConversation({
        id: 'stored-chat',
        userId: A,
        resourceId: 'default',
        title: 'Stored nephrite',
        metadata: { projectSlug: 'project-1' },
      });
      await memory.addMessage(
        {
          id: 'stored-message',
          role: 'user',
          parts: [{ type: 'text', text: 'Stored cinnabar message' }],
        },
        A,
        'stored-chat',
      );
      const search = (query: string, extra = {}) =>
        tool(bearer('a-caller'), 'search_conversations', { query, ...extra });
      const bodyHit = await search('zephyrquartz');
      expect(bodyHit.isError, JSON.stringify(bodyHit.body)).toBe(false);
      expect(bodyHit.body.data.results).toEqual([
        expect.objectContaining({
          conversationId: 'a-anchor',
          agent: 'codex-agent',
          projectSlug: 'project-1',
          updatedAt: expect.any(String),
          snippet: expect.stringContaining('zephyrquartz'),
        }),
      ]);
      expect((await search('celestine')).body.data.results).toEqual([
        expect.objectContaining({
          conversationId: 'a-title',
          title: 'Title-only celestine',
          snippet: 'Title-only celestine',
        }),
      ]);
      for (const query of ['nephrite', 'cinnabar']) {
        const stored = await tool(bound('a-caller'), 'search_conversations', {
          query,
        });
        expect(stored.body.data.results, JSON.stringify(stored.body)).toEqual([
          expect.objectContaining({
            conversationId: 'stored-chat',
            title: 'Stored nephrite',
            agent: 'station',
            projectSlug: 'project-1',
            snippet: expect.stringContaining(query),
          }),
        ]);
      }
      expect(
        (await search('no-such-conversation-marker')).body.data,
      ).toMatchObject({ state: 'available', results: [] });
      expect(
        (await search('zephyrquartz', { agent: 'another-agent' })).body.data
          .results,
      ).toEqual([]);
      expect(
        (await search('zephyrquartz', { projectSlug: 'project-2' })).body.data
          .results,
      ).toEqual([]);
      for (const query of [
        'OTHER-PROJECT-SECRET',
        'CAROL-SECRET',
        'HOST-SECRET',
        'GLOBAL-SECRET',
      ]) {
        expect((await search(query)).body.data.results, query).toEqual([]);
      }
      // An explicit filter cannot grant another Project. A bound operator can
      // read it, but still defaults discovery to its own Project.
      expect(
        (await search('OTHER-PROJECT-SECRET', { projectSlug: 'project-2' }))
          .body.data.results,
      ).toEqual([]);
      expect(
        (
          await tool(bound('a-caller'), 'search_conversations', {
            query: 'OTHER-PROJECT-SECRET',
          })
        ).body.data.results,
      ).toEqual([]);
      expect(
        (
          await tool(bound('a-caller'), 'search_conversations', {
            query: 'OTHER-PROJECT-SECRET',
            projectSlug: 'project-2',
          })
        ).body.data.results,
      ).toEqual([
        expect.objectContaining({ conversationId: 'a-other-project' }),
      ]);
      expect(
        (
          await tool(bearer('no-record'), 'search_conversations', {
            query: 'zephyrquartz',
          })
        ).isError,
      ).toBe(true);
      for (const limit of [0, 51, 1.5])
        expect((await search('work', { limit })).isError).toBe(true);
      expect(
        await asTool(
          bearer('a-caller'),
          '/api/conversations/work/search?query=work&limit=51',
        ),
      ).toMatchObject({ success: false, code: 'invalid_search_request' });
      const bounded = await search('request', { limit: 1 });
      expect(bounded.body.data.results).toHaveLength(1);
      expect(bounded.body.data.state).toBe('partial');
    });

    test('lists computed active work from real writers with paths/branch and a recent window, never other owners or Projects', async () => {
      const { tool, asTool } = await setup();
      // Old fixture timestamps fall outside the recent window, but an open
      // turn remains active regardless of age.
      const clock = vi
        .spyOn(Date, 'now')
        .mockReturnValue(BASE_TIME + 20 * 24 * 60 * 60_000);
      const old = await tool(bearer('a-caller'), 'list_active_work', {});
      expect(old.isError, JSON.stringify(old.body)).toBe(false);
      expect(ids(old.body)).toEqual(['a-peer', 'a-running']);
      expect(
        old.body.data.sessions.find((row: any) => row.sessionId === 'a-peer'),
      ).toMatchObject({
        agent: 'codex-agent',
        engine: 'codex',
        projectSlug: 'project-1',
        status: 'Running',
        turnRunning: true,
        workingDirectory: '/work/a-peer',
        worktree: { path: '/work/a-peer', branch: 'feat/a-peer' },
      });
      clock.mockReturnValue(BASE_TIME + 60 * 60_000);
      const recent = await tool(bearer('a-caller'), 'list_active_work', {
        activeWithinMinutes: 120,
      });
      expect(ids(recent.body)).toEqual(PROJECT_1_SESSIONS);
      expect(
        (
          await tool(bearer('a-caller'), 'list_active_work', {
            activeWithinMinutes: 10080,
          })
        ).isError,
      ).toBe(false);
      expect(
        (
          await tool(bearer('a-caller'), 'list_active_work', {
            activeWithinMinutes: 10081,
          })
        ).isError,
      ).toBe(true);

      for (const row of recent.body.data.sessions) {
        expect(row.lastActivityAt).toEqual(expect.any(String));
        expect(row.status).toEqual(expect.any(String));
        expect(row.engine).toBe('codex');
      }
      const page = await tool(bearer('a-caller'), 'list_active_work', {
        limit: 1,
        activeWithinMinutes: 120,
      });
      expect(page.body.data.sessions).toHaveLength(1);
      expect(page.body.data.nextCursor).toEqual(expect.any(String));
      expect(
        (await tool(bearer('a-caller'), 'list_active_work', { limit: 51 }))
          .isError,
      ).toBe(true);
      expect(
        await asTool(
          bearer('a-caller'),
          '/api/orchestration/session-activity/active-work?limit=51',
        ),
      ).toMatchObject({
        success: false,
        code: 'project_activity_limit_out_of_range',
      });
      expect(
        (
          await tool(bearer('carol-p1'), 'list_active_work', {
            activeWithinMinutes: 120,
          })
        ).body.data.sessions.map((row: any) => row.sessionId),
      ).toEqual(['carol-p1']);
    });
  });

  describe('list_project_activity', () => {
    test('lists exactly the caller’s own Project, for every caller kind, and never another Project, owner or host', async () => {
      const { tool } = await setup();
      for (const caller of [
        bound('a-caller'),
        delegated('a-caller'),
        bearer('a-caller'),
      ]) {
        const listed = await tool(caller, 'list_project_activity', {});
        // A bound operator keeps the operator's reach to an unconfined
        // Session; a scoped caller never reaches one, and it reads as absent.
        const expected =
          caller.channel === 'sdk-in-process'
            ? [...PROJECT_1_SESSIONS, 'a-host'].sort()
            : [...PROJECT_1_SESSIONS];
        expect([caller.channel, listed.isError, ids(listed.body)]).toEqual([
          caller.channel,
          false,
          expected,
        ]);
        const text = JSON.stringify(listed.body);
        // Another Project, another person and another Station are absent,
        // not reported as hidden.
        for (const secret of [
          'a-other-project',
          'a-child-p2',
          'a-global',
          'g-caller',
          'carol-p1',
          'REMOTE-SECRET',
          'peer-delegation',
          'OTHER-PROJECT-SECRET',
          'CAROL-SECRET',
          ...(caller.channel === 'sdk-in-process'
            ? []
            : ['a-host', 'HOST-SECRET']),
        ])
          expect([caller.channel, secret, text.includes(secret)]).toEqual([
            caller.channel,
            secret,
            false,
          ]);
        // No Session here has claimed anything (claims are tested in
        // runtime-routes-station-control-work-claims.test.ts): the field is
        // not there, not even empty.
        expect(text).not.toMatch(/claim/i);
      }
    });

    test('a caller whose own Session runs host still lists itself as self, and its Project', async () => {
      const { tool } = await setup();
      for (const caller of [
        bound('a-host'),
        delegated('a-host'),
        bearer('a-host'),
      ]) {
        const listed = await tool(caller, 'list_project_activity', {});
        // The `host` refusal keeps a scoped caller out of OTHER unconfined
        // Sessions; its own is not another, as its digest already reads.
        expect([caller.channel, ids(listed.body)]).toEqual([
          caller.channel,
          [...PROJECT_1_SESSIONS, 'a-host'].sort(),
        ]);
        const own = listed.body.data.sessions.filter(
          (row: any) => row.self === true,
        );
        expect([caller.channel, own.map((row: any) => row.sessionId)]).toEqual([
          caller.channel,
          ['a-host'],
        ]);
      }
    });

    test('a caller its conversation has moved past lists the conversation’s current Session as self, even when it runs host', async () => {
      const { tool, store, startSession, at, p1 } = await setup();
      // `p-old` is in Project 1; `u-old`'s scope cannot be read. Each
      // conversation continued in a successor that runs unconfined.
      for (const [root, project, metadata] of [
        ['p-old', p1, undefined],
        ['u-old', undefined, { projectSlug: 'project-1' }],
      ] as const) {
        startSession(root, A, project, metadata ? { metadata } : {});
        store.reserveConversationHandoff({
          conversationId: root,
          predecessorSessionId: root,
          sessionId: `${root}-next`,
          idempotencyKey: `${root}-switch`,
          messageDigest: `${root}-digest`,
          targetAgentId: 'codex-agent',
          targetEnvironmentId: 'this-station',
          createdAt: at(),
        });
        startSession(`${root}-next`, A, project, {
          metadata: { ...metadata, stationConfinement: 'host' },
        });
      }
      for (const caller of [bearer('p-old'), delegated('p-old')]) {
        const listed = await tool(caller, 'list_project_activity', {});
        const own = listed.body.data.sessions.filter(
          (row: any) => row.self === true,
        );
        expect([caller.channel, own.map((row: any) => row.sessionId)]).toEqual([
          caller.channel,
          ['p-old-next'],
        ]);
        // Another unconfined Session of the Project is still not its to see.
        expect([caller.channel, ids(listed.body).includes('a-host')]).toEqual([
          caller.channel,
          false,
        ]);
      }
      for (const caller of [bearer('u-old'), delegated('u-old')]) {
        const listed = await tool(caller, 'list_project_activity', {});
        expect([caller.channel, ids(listed.body)]).toEqual([
          caller.channel,
          ['u-old-next'],
        ]);
      }
    });

    test('a caller in the global space lists the global space only, and never another host', async () => {
      const { tool } = await setup();
      for (const caller of [
        bound('g-caller'),
        delegated('g-caller'),
        bearer('g-caller'),
      ]) {
        const listed = await tool(caller, 'list_project_activity', {});
        expect([caller.channel, ids(listed.body)]).toEqual([
          caller.channel,
          ['a-global', 'g-caller'],
        ]);
      }
    });

    test('another person lists only their own Sessions in the Project', async () => {
      const { tool } = await setup();
      const listed = await tool(
        bearer('carol-p1'),
        'list_project_activity',
        {},
      );
      // Carol's session has no recorded Project membership, so she may be
      // refused or see only her own; she never sees the operator's.
      expect(JSON.stringify(listed.body)).not.toMatch(/a-peer|CALLER-WORK/);
      // Her own Session is there: the check above is not vacuous.
      expect(ids(listed.body)).toEqual(['carol-p1']);
    });

    test('says what each Session is: the ladder word, whether a turn runs, engine, agent, activity, worktree and self', async () => {
      const { tool } = await setup();
      const listed = await tool(
        bearer('a-caller'),
        'list_project_activity',
        {},
      );
      const rows = new Map<string, any>(
        listed.body.data.sessions.map((row: any) => [row.sessionId, row]),
      );
      // The words are the status ladder's, written out independently here.
      expect(rows.get('a-running')).toMatchObject({
        status: 'Running',
        turnRunning: true,
      });
      expect(rows.get('a-failed')).toMatchObject({
        status: 'Failed',
        turnRunning: false,
      });
      expect(rows.get('a-stopped')).toMatchObject({
        status: 'Stopped',
        turnRunning: false,
      });
      expect(rows.get('a-anchor')).toMatchObject({
        status: 'Done',
        turnRunning: false,
      });
      expect(rows.get('a-caller')).toMatchObject({
        self: true,
        engine: 'codex',
        agent: 'codex-agent',
        title: expect.stringContaining('CALLER-WORK'),
      });
      expect(rows.get('a-peer')).toMatchObject({
        worktree: { path: '/work/a-peer', branch: 'feat/a-peer' },
      });
      expect(rows.get('a-peer').self).toBeUndefined();
      expect(rows.get('a-running').worktree).toBeUndefined();
      for (const row of rows.values())
        expect(Date.parse(row.lastActivityAt)).toBeGreaterThan(BASE_TIME - 1);
      // Newest activity first.
      const times = listed.body.data.sessions.map(
        (row: any) => row.lastActivityAt,
      );
      expect(times).toEqual([...times].sort().reverse());
    });

    test('pages cover every Session once, and a limit past the maximum is refused at the tool and at the route', async () => {
      const { tool, asTool, routeRequests } = await setup();
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = await tool(bearer('a-caller'), 'list_project_activity', {
          limit: 3,
          ...(cursor ? { cursor } : {}),
        });
        expect(page.isError).toBe(false);
        expect(page.body.data.sessions.length).toBeLessThanOrEqual(3);
        seen.push(...page.body.data.sessions.map((row: any) => row.sessionId));
        cursor = page.body.data.nextCursor ?? undefined;
        pages += 1;
      } while (cursor && pages < 10);
      expect(pages).toBe(3);
      expect([...seen].sort()).toEqual([...PROJECT_1_SESSIONS]);
      expect(new Set(seen).size).toBe(PROJECT_1_SESSIONS.length);

      routeRequests.length = 0;
      const refused = await tool(bearer('a-caller'), 'list_project_activity', {
        limit: 51,
      });
      expect(refused.isError).toBe(true);
      expect(routeRequests).toEqual([]);
      const viaRoute = await asTool(
        bearer('a-caller'),
        '/api/orchestration/session-activity?limit=51',
      );
      expect(viaRoute).toMatchObject({
        success: false,
        code: 'project_activity_limit_out_of_range',
      });
      const atMaximum = await tool(
        bearer('a-caller'),
        'list_project_activity',
        {
          limit: 50,
        },
      );
      expect(atMaximum.isError).toBe(false);
      expect(ids(atMaximum.body)).toEqual([...PROJECT_1_SESSIONS]);
      const forged = await tool(bearer('a-caller'), 'list_project_activity', {
        cursor: 'bm90LWEtY3Vyc29y',
      });
      expect(forged).toMatchObject({
        isError: true,
        body: { code: 'project_activity_cursor_invalid' },
      });
    });

    test('a Project-narrowed call folds and walks only its own Project’s Sessions', async () => {
      const { tool, orchestration } = await setup({ filler: 150 });
      const fold = vi.spyOn(orchestration, 'listSessionReadModel');
      const listed = await tool(
        bearer('a-caller'),
        'list_project_activity',
        {},
      );
      expect(ids(listed.body)).toEqual([...PROJECT_1_SESSIONS]);
      // The read model was asked for the candidates of the caller's Project
      // only: none of the 150 other-Project Sessions was folded.
      const folded = fold.mock.calls.flatMap(
        ([, options]) => options?.threadIds ?? ['(whole inventory)'],
      );
      expect(folded.length).toBeGreaterThan(0);
      expect(folded.filter((id) => id.startsWith('f-'))).toEqual([]);
      expect(folded).not.toContain('(whole inventory)');
      // A global caller's candidates exclude every Project's Sessions too.
      fold.mockClear();
      const global = await tool(
        bearer('g-caller'),
        'list_project_activity',
        {},
      );
      expect(ids(global.body)).toEqual(['a-global', 'g-caller']);
      const globalFolded = fold.mock.calls.flatMap(
        ([, options]) => options?.threadIds ?? ['(whole inventory)'],
      );
      expect(globalFolded).not.toContain('(whole inventory)');
      expect(
        globalFolded.filter(
          (id) => id.startsWith('f-') || id.startsWith('a-p'),
        ),
      ).toEqual([]);
    });

    test('a raw token and a pooled child carry no caller: both leaves refuse', async () => {
      const { rawRequest } = await setup();
      const extras: Record<string, string>[] = [
        {},
        { 'x-station-control-caller-binding': 'a'.repeat(43) },
      ];
      for (const extra of extras)
        for (const path of [
          '/api/orchestration/session-activity',
          '/api/orchestration/session-activity/a-peer/digest',
        ]) {
          const answer = await rawRequest(path, extra);
          expect([path, answer.status, answer.body.code]).toEqual([
            path,
            403,
            expect.stringMatching(/^station_control_/),
          ]);
          expect(JSON.stringify(answer.body)).not.toContain('a-peer');
        }
    });
  });

  describe('get_session_digest', () => {
    const NOT_FOUND = { success: false, code: 'session_not_found' };

    test('caller kind × target: same Project reads, another Project, global, another owner, another host and an unknown id read as absent', async () => {
      const { tool } = await setup();
      for (const caller of [
        bound('a-caller'),
        delegated('a-caller'),
        bearer('a-caller'),
      ]) {
        const rows: Array<[string, boolean]> = [];
        for (const target of [
          'a-peer',
          'a-host',
          'a-other-project',
          'a-global',
          'carol-p1',
          'a-child-p2',
          'peer-delegation:x',
          'no-such-session',
        ]) {
          const digest = await tool(caller, 'get_session_digest', {
            sessionId: target,
          });
          rows.push([target, digest.isError === false]);
        }
        // A bound operator keeps the operator's reach across Projects and the
        // global space, as for `read_conversation`, but never another
        // person's Session or another host's.
        const expected: Array<[string, boolean]> =
          caller.channel === 'sdk-in-process'
            ? [
                ['a-peer', true],
                ['a-host', true],
                ['a-other-project', true],
                ['a-global', true],
                ['carol-p1', false],
                ['a-child-p2', true],
                ['peer-delegation:x', false],
                ['no-such-session', false],
              ]
            : [
                ['a-peer', true],
                ['a-host', false],
                ['a-other-project', false],
                ['a-global', false],
                ['carol-p1', false],
                ['a-child-p2', false],
                ['peer-delegation:x', false],
                ['no-such-session', false],
              ];
        expect([caller.channel, rows]).toEqual([caller.channel, expected]);
      }
    });

    test('another Project’s Session reads exactly like one that does not exist, with no detail', async () => {
      const { tool } = await setup();
      const other = await tool(bearer('a-caller'), 'get_session_digest', {
        sessionId: 'a-other-project',
      });
      const unknown = await tool(bearer('a-caller'), 'get_session_digest', {
        sessionId: 'a-unknown-project',
      });
      expect(other).toMatchObject({ isError: true, body: NOT_FOUND });
      expect(other.body).toEqual(unknown.body);
      expect(JSON.stringify(other.body)).not.toMatch(
        /OTHER-PROJECT-SECRET|project-2/,
      );
    });

    test('the remote host record is absent even from a bound operator in the global space', async () => {
      const { tool, store } = await setup();
      const remote = store
        .readSessions()
        .find((session) => session.threadId.startsWith('peer-delegation:'));
      expect(remote).toBeDefined();
      for (const caller of [bound('g-caller'), bearer('g-caller')]) {
        const digest = await tool(caller, 'get_session_digest', {
          sessionId: remote!.threadId,
        });
        expect([caller.channel, digest.isError, digest.body]).toMatchObject([
          caller.channel,
          true,
          NOT_FOUND,
        ]);
        expect(JSON.stringify(digest.body)).not.toContain('REMOTE-SECRET');
      }
    });

    test('is derived only from recorded events: every turn’s facts match the log, and a new event changes it', async () => {
      const { tool, store, appendTurn } = await setup();
      const first = await tool(bearer('a-caller'), 'get_session_digest', {
        sessionId: 'a-peer',
      });
      expect(first.isError).toBe(false);
      const { session, turns, page } = first.body.data;
      expect(session).toMatchObject({
        sessionId: 'a-peer',
        engine: 'codex',
        agent: 'codex-agent',
        projectSlug: 'project-1',
        turnCount: 5,
        worktree: { path: '/work/a-peer', branch: 'feat/a-peer' },
      });
      expect(session.title).toEqual(expect.any(String));
      // Newest first: 5, 4, 3, 2, 1.
      expect(turns.map((turn: any) => turn.turnId)).toEqual([
        'a-peer-turn-5',
        'a-peer-turn-4',
        'a-peer-turn-3',
        'a-peer-turn-2',
        'a-peer-turn-1',
      ]);
      // A steer into a running turn shares its turn id: it is not a turn, so
      // it neither adds one nor changes the request or the count.
      expect(JSON.stringify(first.body)).not.toContain('STEER-NOT-A-TURN');
      expect(
        store
          .listEvents('a-peer')
          .filter((event) => (event.payload as any).inputKind === 'steer'),
      ).toHaveLength(1);
      const byId = new Map<string, any>(
        turns.map((turn: any) => [turn.turnId, turn]),
      );
      // The outcome of each turn, from its recorded terminal event.
      expect(
        turns.map((turn: any) => [turn.turnId.slice(-1), turn.outcome]),
      ).toEqual([
        ['5', 'open'],
        ['4', 'interrupted'],
        ['3', 'interrupted'],
        ['2', 'failed'],
        ['1', 'completed'],
      ]);
      const one = byId.get('a-peer-turn-1');
      // The request's first non-empty line, and only that.
      expect(one.request).toBe('Fix the flaky retry test');
      expect(JSON.stringify(one)).not.toContain('Second line');
      expect(one.toolCalls).toEqual([
        { tool: 'Bash', calls: 3 },
        { tool: 'edit_file', calls: 3 },
        { tool: 'Read', calls: 2 },
        { tool: 'delete_file', calls: 1 },
        { tool: 'search', calls: 1 },
      ]);
      // Files only from a call whose engine reported an edit, delete or move
      // kind AND that succeeded; a path in a plain tool's arguments is not one.
      expect(one.files).toEqual(['src/retry.ts', 'src/old.ts']);
      expect(one.filesTotal).toBe(2);
      expect(one.pullRequests).toEqual([
        { host: 'github.com', repository: 'kontourai/station', ref: '3413' },
      ]);
      // A turn that had none says nothing: no empty placeholders.
      const two = byId.get('a-peer-turn-2');
      // A turn that called tools none of which carried an engine tool kind says
      // so: an absent `files` there is unknown, not none. A turn whose engine
      // did report kinds, and a turn with no tool calls, carry no marker.
      expect(two.filesReported).toBe(false);
      expect(one.filesReported).toBeUndefined();
      expect(byId.get('a-peer-turn-3').filesReported).toBeUndefined();
      expect(two.files).toBeUndefined();
      expect(two.pullRequests).toBeUndefined();
      // A long single line is clipped, and says so.
      const five = byId.get('a-peer-turn-5');
      expect(five.requestClipped).toBe(true);
      expect(five.request.length).toBeLessThan(300);
      // Delegated children: Station-derived, visible, in the turn they started.
      expect(two.delegatedChildren).toEqual([
        {
          sessionId: 'a-child-1',
          title: expect.stringContaining('CHILD-WORK'),
        },
      ]);
      expect(
        turns
          .filter((turn: any) => turn.turnId !== 'a-peer-turn-2')
          .every((turn: any) => turn.delegatedChildren === undefined),
      ).toBe(true);
      // Nothing is named that nothing computes: no summary, no model, no claim.
      expect(Object.keys(first.body.data).sort()).toEqual([
        'nextCursor',
        'page',
        'session',
        'turns',
      ]);
      expect(JSON.stringify(first.body)).not.toMatch(/summary|claim/i);
      expect(page).toMatchObject({ maxBytes: 8192, order: 'newest-first' });

      // Independent recomputation from the stored events, not from the tool.
      const events = store
        .listEvents('a-peer')
        .map((event) => event.payload as any);
      for (const turn of turns) {
        const own = events.filter((event) => event.turnId === turn.turnId);
        const started = own.filter((event) => event.method === 'tool.started');
        const total = turn.toolCalls.reduce(
          (sum: number, entry: any) => sum + entry.calls,
          0,
        );
        expect([turn.turnId, total]).toEqual([turn.turnId, started.length]);
      }

      // A recorded fact appears; a model summary could not have.
      try {
        appendTurn('a-peer', 6, {
          end: 'completed',
          prompt: 'A brand new request',
          tools: [{ name: 'NewTool' }],
        });
      } catch (error) {
        const sqlite =
          error instanceof Error
            ? {
                code: Reflect.get(error, 'code'),
                errcode: Reflect.get(error, 'errcode'),
                errstr: Reflect.get(error, 'errstr'),
              }
            : undefined;
        throw new Error(
          `Appending a turn after the digest read failed: ${JSON.stringify(sqlite)}`,
          { cause: error },
        );
      }
      const second = await tool(bearer('a-caller'), 'get_session_digest', {
        sessionId: 'a-peer',
      });
      expect(second.body.data.session.turnCount).toBe(6);
      expect(second.body.data.turns[0]).toMatchObject({
        turnId: 'a-peer-turn-6',
        request: 'A brand new request',
        toolCalls: [{ tool: 'NewTool', calls: 1 }],
        outcome: 'completed',
      });
    });

    test('a caller whose own scope cannot be read still reads and lists its OWN conversation, and nothing else', async () => {
      const { tool } = await setup();
      for (const caller of [bearer('u-caller'), delegated('u-caller')]) {
        const own = await tool(caller, 'get_session_digest', {
          sessionId: 'u-caller',
        });
        expect([
          caller.channel,
          own.isError,
          own.body.data?.session?.sessionId,
        ]).toEqual([caller.channel, false, 'u-caller']);
        // The rule refuses every other Session to it: absent, and a list of
        // its own conversation only.
        for (const target of ['a-peer', 'a-global', 'g-caller']) {
          const other = await tool(caller, 'get_session_digest', {
            sessionId: target,
          });
          expect([caller.channel, target, other.body.code]).toEqual([
            caller.channel,
            target,
            'session_not_found',
          ]);
        }
        const listed = await tool(caller, 'list_project_activity', {});
        expect([caller.channel, ids(listed.body)]).toEqual([
          caller.channel,
          ['u-caller'],
        ]);
        expect(listed.body.data.sessions[0].self).toBe(true);
      }
    });

    test('a bound operator also sees a delegated child in another Project; a scoped caller does not', async () => {
      const { tool } = await setup();
      const scoped = await tool(bearer('a-caller'), 'get_session_digest', {
        sessionId: 'a-peer',
      });
      const wide = await tool(bound('a-caller'), 'get_session_digest', {
        sessionId: 'a-peer',
      });
      const childrenOf = (answer: any) =>
        answer.body.data.turns
          .flatMap((turn: any) => turn.delegatedChildren ?? [])
          .map((child: any) => child.sessionId)
          .sort();
      expect(childrenOf(scoped)).toEqual(['a-child-1']);
      expect(childrenOf(wide)).toEqual(['a-child-1', 'a-child-p2']);
      expect(JSON.stringify(scoped.body)).not.toContain('CHILD-P2-WORK');
    });

    test('a long Session stays under its cap on every page, and paging loses no turn', async () => {
      const { tool, asTool } = await setup();
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = await tool(bearer('a-caller'), 'get_session_digest', {
          sessionId: 'a-long',
          turnLimit: 25,
          ...(cursor ? { cursor } : {}),
        });
        expect(page.isError).toBe(false);
        // The cap is a literal here, not read from the constant under test.
        expect(bytes(page.body.data.turns)).toBeLessThanOrEqual(8192);
        expect(page.body.data.page.bytes).toBeLessThanOrEqual(8192);
        expect(page.body.data.session.turnCount).toBe(60);
        seen.push(...page.body.data.turns.map((turn: any) => turn.turnId));
        cursor = page.body.data.nextCursor ?? undefined;
        pages += 1;
      } while (cursor && pages < 100);
      // Twenty-five turns of this size cannot fit 8 KiB, so the byte cap, not
      // the turn window, ended pages; and every turn arrived once, in order.
      expect(pages).toBeGreaterThan(3);
      expect(seen).toEqual(
        Array.from({ length: 60 }, (_, index) => `a-long-turn-${60 - index}`),
      );

      // Past the bound is refused, never cut to it.
      const over = await tool(bearer('a-caller'), 'get_session_digest', {
        sessionId: 'a-long',
        turnLimit: 26,
      });
      expect(over.isError).toBe(true);
      const viaRoute = await asTool(
        bearer('a-caller'),
        '/api/orchestration/session-activity/a-long/digest?turnLimit=26',
      );
      expect(viaRoute).toMatchObject({
        success: false,
        code: 'session_digest_limit_out_of_range',
      });
      // A cursor from another Session is refused, after scope is decided.
      const first = await tool(bearer('a-caller'), 'get_session_digest', {
        sessionId: 'a-long',
        turnLimit: 2,
      });
      const foreign = await tool(bearer('a-caller'), 'get_session_digest', {
        sessionId: 'a-peer',
        cursor: first.body.data.nextCursor,
      });
      expect(foreign).toMatchObject({
        isError: true,
        body: { code: 'session_digest_cursor_invalid' },
      });
      const probe = await tool(bearer('a-caller'), 'get_session_digest', {
        sessionId: 'a-other-project',
        cursor: first.body.data.nextCursor,
      });
      expect(probe.body).toMatchObject({ code: 'session_not_found' });
    });
  });

  describe('read_conversation aroundMessageId', () => {
    const textOf = (page: any) =>
      JSON.stringify(page.body.data.messages.map((m: any) => m.text));

    test('a search, then a read at the hit, reaches the matched message on the first page, with cursors both ways', async () => {
      const { tool } = await setup();
      for (const [phrase, marker, role] of [
        ['zephyrquartz', 'The zephyrquartz marker is here', 'user'],
        ['quasarmarker', 'Answer holding quasarmarker', 'assistant'],
      ] as const) {
        const found = await tool(bearer('a-caller'), 'search_sessions', {
          query: phrase,
        });
        expect(found.isError).toBe(false);
        const hit = found.body.data.results.find(
          (result: any) => result.sessionId === 'a-anchor',
        );
        expect(hit?.messageId).toEqual(expect.any(String));

        const page = await tool(bearer('a-caller'), 'read_conversation', {
          sessionId: hit.sessionId,
          aroundMessageId: hit.messageId,
          limit: 10,
        });
        expect(JSON.stringify(page.body).slice(0, 400)).toMatch(
          /"success":true/,
        );
        const messages = page.body.data.messages;
        // The matched message, on this first page, and with its neighbours.
        const matched = messages.find((m: any) => m.id === hit.messageId);
        expect([phrase, matched?.role, matched?.text]).toEqual([
          phrase,
          role,
          marker,
        ]);
        expect(messages.length).toBeLessThanOrEqual(10);
        expect(messages.length).toBeGreaterThan(1);
        expect(messages[0].id).not.toBe(hit.messageId);
        expect(page.body.data.prevCursor).toEqual(expect.any(String));
        expect(page.body.data.nextCursor).toEqual(expect.any(String));
        // The same read, from the start, would not have reached it on page one.
        const firstPage = await tool(bearer('a-caller'), 'read_conversation', {
          sessionId: 'a-anchor',
          limit: 10,
        });
        expect(textOf(firstPage)).not.toContain(marker);
      }
    });

    test('walking prevCursor and nextCursor from an anchor covers the transcript once, in order', async () => {
      const { tool } = await setup();
      const around = await tool(bearer('a-caller'), 'read_conversation', {
        sessionId: 'a-anchor',
        aroundMessageId: 'a-anchor-turn-17:start:user',
        limit: 7,
      });
      expect(JSON.stringify(around.body).slice(0, 400)).toMatch(
        /"success":true/,
      );
      const indexes = (page: any) =>
        page.body.data.messages.map((m: any) => m.index);
      const collected = new Map<number, string>();
      const record = (page: any) => {
        for (const message of page.body.data.messages)
          collected.set(message.index, message.id);
      };
      record(around);
      let backward = around;
      let steps = 0;
      while (backward.body.data.prevCursor && steps < 20) {
        backward = await tool(bearer('a-caller'), 'read_conversation', {
          sessionId: 'a-anchor',
          cursor: backward.body.data.prevCursor,
          limit: 7,
        });
        expect(backward.isError).toBe(false);
        // Each older page ends exactly where the last one began.
        record(backward);
        steps += 1;
      }
      let forward = around;
      while (forward.body.data.nextCursor && steps < 40) {
        forward = await tool(bearer('a-caller'), 'read_conversation', {
          sessionId: 'a-anchor',
          cursor: forward.body.data.nextCursor,
          limit: 7,
        });
        expect(forward.isError).toBe(false);
        record(forward);
        steps += 1;
      }
      expect([...collected.keys()].sort((a, b) => a - b)).toEqual(
        Array.from({ length: 60 }, (_, index) => index),
      );
      expect(new Set(collected.values()).size).toBe(60);
      // The anchor was the 33rd message (turn 17's user message).
      expect(indexes(around)).toContain(32);
      expect(backward.body.data.prevCursor).toBeNull();
      expect(forward.body.data.nextCursor).toBeNull();
    });

    test("from: 'end' starts at the newest messages and prevCursor walks back to the first", async () => {
      const { tool } = await setup();
      const newest = await tool(bearer('a-caller'), 'read_conversation', {
        sessionId: 'a-anchor',
        from: 'end',
        limit: 7,
      });
      expect(newest.isError).toBe(false);
      expect(newest.body.data.messageCount).toBe(60);
      expect(newest.body.data.messages.map((m: any) => m.index)).toEqual([
        53, 54, 55, 56, 57, 58, 59,
      ]);
      expect(newest.body.data.nextCursor).toBeNull();
      const collected = new Set<number>(
        newest.body.data.messages.map((m: any) => m.index),
      );
      let page = newest;
      let steps = 0;
      while (page.body.data.prevCursor && steps < 20) {
        page = await tool(bearer('a-caller'), 'read_conversation', {
          sessionId: 'a-anchor',
          cursor: page.body.data.prevCursor,
          limit: 7,
        });
        expect(page.isError).toBe(false);
        for (const message of page.body.data.messages)
          collected.add(message.index);
        steps += 1;
      }
      expect([...collected].sort((a, b) => a - b)).toEqual(
        Array.from({ length: 60 }, (_, index) => index),
      );
      // Reading from the start still begins at the first message.
      const oldest = await tool(bearer('a-caller'), 'read_conversation', {
        sessionId: 'a-anchor',
        from: 'start',
        limit: 7,
      });
      expect(oldest.body.data.messages[0].index).toBe(0);
    });

    test("from: 'end' beside a cursor or an anchor, or an unknown from, is refused", async () => {
      const { tool, asTool } = await setup();
      const withAnchor = await tool(bearer('a-caller'), 'read_conversation', {
        sessionId: 'a-anchor',
        from: 'end',
        aroundMessageId: 'a-anchor-turn-17:start:user',
      });
      expect(withAnchor).toMatchObject({
        isError: true,
        body: { code: 'conversation_read_from_conflict' },
      });
      const withCursor = await asTool(
        bearer('a-caller'),
        '/api/conversations/a-anchor/read?from=end&cursor=bm90LWEtY3Vyc29y',
      );
      expect(withCursor).toMatchObject({
        success: false,
        code: 'conversation_read_from_conflict',
      });
      const unknown = await asTool(
        bearer('a-caller'),
        '/api/conversations/a-anchor/read?from=middle',
      );
      expect(unknown).toMatchObject({
        success: false,
        code: 'conversation_read_from_invalid',
      });
    });

    test('a stale or foreign message id is refused, never answered with page one, and a cursor beside it is refused', async () => {
      const { tool, asTool } = await setup();
      const stale = await tool(bearer('a-caller'), 'read_conversation', {
        sessionId: 'a-anchor',
        aroundMessageId: 'a-anchor-turn-99:start:user',
      });
      expect(stale).toMatchObject({
        isError: true,
        body: { success: false, code: 'conversation_read_anchor_not_found' },
      });
      expect(stale.body.data).toBeUndefined();
      // A real message id, but of another conversation in the same Project.
      const foreign = await tool(bearer('a-caller'), 'read_conversation', {
        sessionId: 'a-anchor',
        aroundMessageId: 'a-peer-turn-1:start:user',
      });
      expect(foreign).toMatchObject({
        isError: true,
        body: { code: 'conversation_read_anchor_not_found' },
      });
      expect(JSON.stringify(foreign.body)).not.toContain('Fix the flaky');
      const both = await tool(bearer('a-caller'), 'read_conversation', {
        sessionId: 'a-anchor',
        aroundMessageId: 'a-anchor-turn-17:start:user',
        cursor: 'bm90LWEtY3Vyc29y',
      });
      expect(both).toMatchObject({
        isError: true,
        body: { code: 'conversation_read_anchor_with_cursor' },
      });
      const tooLong = await asTool(
        bearer('a-caller'),
        `/api/conversations/a-anchor/read?aroundMessageId=${'x'.repeat(513)}`,
      );
      expect(tooLong).toMatchObject({
        success: false,
        code: 'conversation_read_anchor_invalid',
      });
    });

    test('an anchor never widens what may be read: another Project and another owner are refused as before', async () => {
      const { tool } = await setup();
      const otherProject = await tool(bearer('a-caller'), 'read_conversation', {
        sessionId: 'a-other-project',
        aroundMessageId: 'a-other-project-turn-1:start:user',
      });
      expect(otherProject).toMatchObject({
        isError: true,
        body: { code: 'conversation_out_of_scope' },
      });
      const otherOwner = await tool(bearer('a-caller'), 'read_conversation', {
        sessionId: 'carol-p1',
        aroundMessageId: 'carol-p1-turn-1:start:user',
      });
      expect(otherOwner).toMatchObject({
        isError: true,
        body: { code: 'conversation_not_found' },
      });
      expect(JSON.stringify([otherProject.body, otherOwner.body])).not.toMatch(
        /OTHER-PROJECT-SECRET|CAROL-SECRET/,
      );
    });
  });

  describe('the tools in the catalog', () => {
    test('both are read-only and grouped with Chats', () => {
      const catalog = stationControlToolCatalog();
      for (const name of ['list_project_activity', 'get_session_digest']) {
        const entry = catalog.find((tool) => tool.name === name);
        expect([name, entry?.group, entry?.readOnly]).toEqual([
          name,
          'Chats',
          true,
        ]);
      }
    });
  });

  describe('the person leaves: station activity and station sessions digest (#3427)', () => {
    const PERSON = '/api/orchestration/session-reads';
    const P2_SESSIONS = ['a-child-p2', 'a-other-project'];
    const GLOBAL_SESSIONS = ['a-global', 'g-caller'];

    test('without a Project, a person lists their own Sessions in every Project and the global space', async () => {
      const { personRequest } = await setup();
      const listed = await personRequest(`${PERSON}/activity?limit=50`);
      expect(listed.status).toBe(200);
      const seen = ids(listed.body);
      for (const id of [
        ...PROJECT_1_SESSIONS,
        ...P2_SESSIONS,
        ...GLOBAL_SESSIONS,
      ])
        expect(seen).toContain(id);
      // Another person's Session and another host's record never.
      expect(seen).not.toContain('carol-p1');
      expect(JSON.stringify(listed.body)).not.toMatch(
        /CAROL-SECRET|remote-conversation|peer-env/,
      );
      // A person is no Session: nothing is `self`.
      expect(JSON.stringify(listed.body)).not.toMatch(/"self"/);
    });

    test('a Project narrows to exactly its Sessions; an unknown Project is not found', async () => {
      const { personRequest } = await setup();
      const listed = await personRequest(
        `${PERSON}/activity?projectSlug=project-1&limit=50`,
      );
      expect(listed.status).toBe(200);
      // The person's own unconfined Session too: the `host` rule keeps an
      // AGENT out of another Session that runs `host`, not its owner.
      expect(ids(listed.body)).toEqual(
        [...PROJECT_1_SESSIONS, 'a-host'].sort(),
      );
      const missing = await personRequest(
        `${PERSON}/activity?projectSlug=no-such-project`,
      );
      expect([missing.status, missing.body.code]).toEqual([
        404,
        'project_not_found',
      ]);
    });

    test('a digest reads a person’s own Session, and another owner’s as not found', async () => {
      const { personRequest } = await setup();
      const own = await personRequest(`${PERSON}/a-peer/digest`);
      expect(own.status).toBe(200);
      expect(own.body.data.session).toMatchObject({
        sessionId: 'a-peer',
        projectSlug: 'project-1',
      });
      expect(own.body.data.turns.length).toBeGreaterThan(0);
      const other = await personRequest(`${PERSON}/carol-p1/digest`);
      expect([other.status, other.body.code]).toEqual([
        404,
        'session_not_found',
      ]);
      expect(JSON.stringify(other.body)).not.toMatch(/CAROL-SECRET/);
    });

    test('agents and internal requests never reach the person leaves; the person never reaches the agent leaves', async () => {
      const { personRequest, rawRequest } = await setup();
      for (const path of [`${PERSON}/activity`, `${PERSON}/a-peer/digest`]) {
        const raw = await rawRequest(path);
        expect([path, raw.status]).toEqual([path, 403]);
        expect(JSON.stringify(raw.body)).not.toMatch(/a-peer|sessions/);
      }
      for (const path of [
        '/api/orchestration/session-activity',
        '/api/orchestration/session-activity/a-peer/digest',
      ]) {
        const asPerson = await personRequest(path);
        expect([path, asPerson.status, asPerson.body.code]).toEqual([
          path,
          403,
          'station_control_caller_required',
        ]);
      }
    });

    test('the operator still reads their own Session whose folder is gone; an agent does not', async () => {
      const { personRequest, startSession, tool } = await setup();
      // A global Session whose recorded folder no longer exists: its scope
      // cannot be read, so the agent rule refuses it.
      startSession('a-gone', A, undefined, {
        worktree: {
          path: '/nonexistent/station-person-reads-gone',
          branch: 'gone',
        },
      });
      const listed = await personRequest(`${PERSON}/activity?limit=50`);
      expect(ids(listed.body)).toContain('a-gone');
      expect((await personRequest(`${PERSON}/a-gone/digest`)).status).toBe(200);
      // The wait leaf is composed with its own copy of the rule.
      expect(
        (await personRequest(`${PERSON}/a-gone/wait?until=idle`)).status,
      ).toBe(200);
      const agent = await tool(bearer('g-caller'), 'list_project_activity', {
        limit: 50,
      });
      // The control: the scope really is unreadable, not merely global.
      expect(ids(agent.body)).toContain('a-global');
      expect(ids(agent.body)).not.toContain('a-gone');
    });

    test('off, the preview refuses both leaves with its typed answer', async () => {
      const { personRequest } = await setup();
      personReadsPreviewOn = false;
      for (const path of [`${PERSON}/activity`, `${PERSON}/a-peer/digest`]) {
        const refused = await personRequest(path);
        expect([path, refused.status, refused.body.code]).toEqual([
          path,
          404,
          'feature_preview_disabled',
        ]);
        expect(refused.body.previewId).toBe('session-cli-reads');
      }
    });
  });

  describe('the milestone feed (#5868)', () => {
    const PERSON = '/api/orchestration/milestones';
    /** Text an event carries that a milestone must never repeat. */
    const WORDS = {
      outputText: 'MILESTONE-SECRET-ANSWER',
      title: 'MILESTONE-SECRET-TITLE',
      description: 'MILESTONE-SECRET-DESCRIPTION',
    };
    const sessionsOf = (milestones: Milestone[] | undefined) =>
      (milestones ?? []).map((milestone) => milestone.sessionId);
    /** A turn id as Station issues one; an engine's own would not be carried. */
    const feedTurn = (name: string) =>
      `turn:${createHash('sha256').update(name).digest('hex')}`;

    /**
     * One finished turn in each of these Sessions, an approval in `a-peer`
     * and a failed turn in `a-failed`, as the runtime publishes them.
     */
    const publishMoments = (
      publishRuntimeEvent: (event: Record<string, unknown>) => void,
    ) => {
      for (const threadId of [
        'a-peer',
        'a-other-project',
        'a-global',
        'a-host',
        'carol-p1',
      ])
        publishRuntimeEvent({
          threadId,
          method: 'turn.completed',
          turnId: feedTurn(threadId),
          finishReason: 'stop',
          outputText: WORDS.outputText,
        });
      publishRuntimeEvent({
        threadId: 'a-peer',
        method: 'request.opened',
        requestId: 'feed-request-1',
        requestType: 'approval',
        title: WORDS.title,
        description: WORDS.description,
      });
      publishRuntimeEvent({
        threadId: 'a-failed',
        method: 'runtime.error',
        turnId: feedTurn('a-failed'),
        severity: 'error',
        message: WORDS.description,
      });
    };

    test('a person receives a finished turn for a chat they can read, and none for another person’s chat', async () => {
      const { personRequest, publishRuntimeEvent, p1 } = await setup({
        closeRooms: true,
      });
      const start = await personRequest(PERSON);
      expect([start.status, start.body.data.milestones]).toEqual([200, []]);
      publishMoments(publishRuntimeEvent);
      const page = await personRequest(
        `${PERSON}?after=${start.body.data.cursor}`,
      );
      expect(page.status).toBe(200);
      const milestones = page.body.data.milestones as Milestone[];
      // The operator owns every one of these but Carol's.
      expect(sessionsOf(milestones)).toEqual([
        'a-peer',
        'a-other-project',
        'a-global',
        'a-host',
        'a-peer',
        'a-failed',
      ]);
      expect(milestones[0]).toEqual({
        kind: 'turn.finished',
        sessionId: 'a-peer',
        conversationId: 'a-peer',
        projectId: p1.id,
        turnId: feedTurn('a-peer'),
        occurredAt: expect.any(String),
      });
      expect(milestones.slice(4)).toMatchObject([
        { kind: 'person.needed', requestId: 'feed-request-1' },
        { kind: 'turn.failed', turnId: feedTurn('a-failed') },
      ]);
      // Ids and times only: none of the events' words, and no trace of
      // Carol's chat.
      const serialized = JSON.stringify(page.body);
      for (const word of [...Object.values(WORDS), 'carol'])
        expect([word, serialized.includes(word)]).toEqual([word, false]);
      // Narrowed to one Project.
      expect(
        sessionsOf(
          (await personRequest(`${PERSON}?projectSlug=project-2`)).body.data
            .milestones,
        ),
      ).toEqual(['a-other-project']);
    });

    test('an agent receives a finished turn for a chat in its own Project, and none outside it, in a host Session or of another person', async () => {
      const { tool, publishRuntimeEvent, routeRequests } = await setup({
        closeRooms: true,
      });
      publishMoments(publishRuntimeEvent);
      const inProject = await tool(bearer('a-caller'), 'list_milestones', {});
      expect(inProject.isError, JSON.stringify(inProject.body)).toBe(false);
      expect(sessionsOf(inProject.body.data.milestones)).toEqual([
        'a-peer',
        'a-peer',
        'a-failed',
      ]);
      expect(inProject.body.data.milestones[0]).toMatchObject({
        kind: 'turn.finished',
        turnId: feedTurn('a-peer'),
      });
      expect(routeRequests).toContain(
        '/api/orchestration/session-activity/milestones',
      );
      const serialized = JSON.stringify(inProject.body);
      for (const word of Object.values(WORDS))
        expect([word, serialized.includes(word)]).toEqual([word, false]);
      // A caller in the global space reads the global space only.
      expect(
        sessionsOf(
          (await tool(bearer('g-caller'), 'list_milestones', {})).body.data
            .milestones,
        ),
      ).toEqual(['a-global']);
      // A bound operator keeps the operator's reach, but a Session that runs
      // `host` is never returned to an agent, and never another person's.
      const reach = sessionsOf(
        (await tool(bound('a-caller'), 'list_milestones', {})).body.data
          .milestones,
      );
      expect(reach).toEqual([
        'a-peer',
        'a-other-project',
        'a-global',
        'a-peer',
        'a-failed',
      ]);
      // The cursor continues, and waitSeconds holds the call open.
      const cursor = inProject.body.data.cursor as string;
      const waiting = tool(bearer('a-caller'), 'list_milestones', {
        after: cursor,
        waitSeconds: 20,
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      publishRuntimeEvent({
        threadId: 'a-other-project',
        method: 'turn.completed',
        turnId: feedTurn('a-other-project-2'),
      });
      publishRuntimeEvent({
        threadId: 'a-running',
        method: 'turn.aborted',
        turnId: feedTurn('a-running'),
        reason: 'user-stop',
      });
      expect((await waiting).body.data.milestones).toMatchObject([
        { kind: 'turn.stopped', sessionId: 'a-running' },
      ]);
      // A call that is waiting when the caller's credential is revoked is
      // answered with a refusal, never with the milestone that arrives next.
      const revoked = tool(bearer('a-caller'), 'list_milestones', {
        after: (await waiting).body.data.cursor,
        waitSeconds: 20,
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      __resetStationControlMcpTokensForTests();
      publishRuntimeEvent({
        threadId: 'a-peer',
        method: 'turn.completed',
        turnId: feedTurn('a-peer-after-revocation'),
      });
      const refused = await revoked;
      expect(refused.isError).toBe(true);
      expect(refused.body.code).toBe('authorization_expired');
      expect(JSON.stringify(refused.body)).not.toContain('a-peer');
    });

    test('a person’s leaf refuses an agent, and the agent’s leaf refuses a person', async () => {
      const { asTool, personRequest, rawRequest } = await setup({
        closeRooms: true,
      });
      expect(
        await personRequest('/api/orchestration/session-activity/milestones'),
      ).toMatchObject({
        status: 403,
        body: { code: 'station_control_caller_required' },
      });
      expect(await rawRequest(PERSON)).toMatchObject({
        status: 403,
        body: { code: expect.any(String) },
      });
      const refused = await asTool(bearer('a-caller'), PERSON);
      expect(refused.success).toBe(false);
    });

    test('station milestones reads the feed as the person through the authenticated route', async () => {
      const { base, publishRuntimeEvent } = await setup({ closeRooms: true });
      publishMoments(publishRuntimeEvent);
      const output = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        await runCli([
          'milestones',
          '--project=project-1',
          '--json',
          `--api-base=${base}`,
          `--credential=${OPERATOR_CREDENTIAL}`,
        ]);
        const printed = JSON.parse(String(output.mock.lastCall?.[0]));
        expect(
          printed.milestones.map((milestone: Milestone) => [
            milestone.kind,
            milestone.sessionId,
          ]),
        ).toEqual([
          ['turn.finished', 'a-peer'],
          ['turn.finished', 'a-host'],
          ['person.needed', 'a-peer'],
          ['turn.failed', 'a-failed'],
        ]);
        expect(printed.cursor).toEqual(expect.any(String));
      } finally {
        output.mockRestore();
      }
    });

    test('with the preview off the feed does not exist: the routes are absent, nothing is held, the CLI says so and the tool is not offered', async () => {
      const { base, personRequest, tool, publishRuntimeEvent } = await setup({
        closeRooms: true,
      });
      const listed = (allowed?: readonly string[]) => {
        const names: string[] = [];
        createSelectedStationControlMcpServer(
          allowed,
          (name) => names.push(name),
          'station-control',
          'bound',
        );
        return names;
      };
      // On: a session's server offers the tool.
      expect(listed()).toContain('list_milestones');
      const before = (await personRequest(PERSON)).body.data.cursor as string;
      milestoneFeedPreviewOn = false;
      // Published while off: never held.
      publishMoments(publishRuntimeEvent);
      for (const path of [PERSON, `${PERSON}/stream`]) {
        const refused = await personRequest(path);
        expect([path, refused.status, refused.body.code]).toEqual([
          path,
          404,
          'feature_preview_disabled',
        ]);
        expect(refused.body.previewId).toBe('milestone-feed');
      }
      // The other preview's leaves are untouched by this one.
      expect(
        (await personRequest('/api/orchestration/session-reads/activity'))
          .status,
      ).toBe(200);
      // A session's server no longer offers the tool, and a call made from a
      // list built earlier is refused by the route.
      expect(listed()).not.toContain('list_milestones');
      expect(listed()).toContain('list_active_work');
      const refusedTool = await tool(bearer('a-caller'), 'list_milestones', {});
      expect(refusedTool.isError).toBe(true);
      expect(refusedTool.body).toMatchObject({
        code: 'feature_preview_disabled',
        previewId: 'milestone-feed',
      });
      const error = await runCli([
        'milestones',
        `--api-base=${base}`,
        `--credential=${OPERATOR_CREDENTIAL}`,
      ]).catch((caught: unknown) => caught);
      expect(String((error as Error).message)).toMatch(
        /Enable Milestone feed in Settings → Advanced → Feature previews/,
      );
      // Back on: what was published while it was off is not there, and the
      // reader that was following is told it missed milestones.
      milestoneFeedPreviewOn = true;
      // This fixture's preview announces no change, so the first request is
      // what turns the feed back on.
      expect((await personRequest(PERSON)).body.data.milestones).toEqual([]);
      publishRuntimeEvent({
        threadId: 'a-peer',
        method: 'turn.completed',
        turnId: feedTurn('a-peer-after'),
      });
      const after = await personRequest(`${PERSON}?after=${before}`);
      expect(
        (after.body.data.milestones as Milestone[]).map(
          (milestone) => milestone.turnId,
        ),
      ).toEqual([feedTurn('a-peer-after')]);
      expect(after.body.data.missed).toEqual({ reason: 'restarted' });
    });

    test('a scheduled run reaches the chat its own record names, and an agent only when that chat is its own', async () => {
      const { personRequest, tool } = await setup({ closeRooms: true });
      // The job targets `a-caller` now; run-1 was claimed while it still
      // targeted `a-peer`, which is what the run's own record says.
      const job = {
        name: 'nightly',
        provider: 'built-in',
        prompt: 'p',
        enabled: true,
        createdBy: { userId: A },
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'job-1' },
        target: { kind: 'conversation', conversationId: 'a-caller' },
      };
      scheduler.jobs = [job];
      scheduler.logs = [
        {
          id: 'run-1',
          job: 'nightly',
          jobId: 'job-1',
          runTarget: { kind: 'conversation', conversationId: 'a-peer' },
          startedAt: new Date(BASE_TIME).toISOString(),
          success: true,
        },
      ];
      scheduler.broadcast!(
        JSON.stringify({ event: 'job.completed', job: 'nightly', id: 'run-1' }),
      );
      const runs = (milestones: Milestone[]) =>
        milestones
          .filter((milestone) => milestone.kind.startsWith('run.'))
          .map(({ kind, sessionId, conversationId, runId }) => ({
            kind,
            sessionId,
            conversationId,
            runId,
          }));
      // The person who owns both chats receives it, on `a-peer`.
      await vi.waitFor(async () =>
        expect(
          runs((await personRequest(PERSON)).body.data.milestones),
        ).toEqual([
          {
            kind: 'run.finished',
            sessionId: 'a-peer',
            conversationId: 'a-peer',
            runId: 'run-1',
          },
        ]),
      );
      // An agent in `a-caller`, the same Project and owner: the chat rule
      // admits `a-peer`, the scheduler's rule does not.
      const other = await tool(bearer('a-caller'), 'list_milestones', {});
      expect(other.isError, JSON.stringify(other.body)).toBe(false);
      expect(runs(other.body.data.milestones)).toEqual([]);
      // The agent whose own chat the run belongs to receives it.
      const own = await tool(bearer('a-peer'), 'list_milestones', {});
      expect(runs(own.body.data.milestones)).toEqual([
        {
          kind: 'run.finished',
          sessionId: 'a-peer',
          conversationId: 'a-peer',
          runId: 'run-1',
        },
      ]);
      // Nothing of the job reaches either reader.
      for (const body of [own.body, other.body])
        expect(JSON.stringify(body)).not.toContain('nightly');
    });

    test('the tool is read-only and grouped with Chats', () => {
      const entry = stationControlToolCatalog().find(
        (tool) => tool.name === 'list_milestones',
      );
      expect([entry?.group, entry?.readOnly]).toEqual(['Chats', true]);
    });
  });
});
