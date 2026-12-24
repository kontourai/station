/**
 * Pull requests beside a chat that works in its own copy, through the
 * PRODUCTION composition. The Session list this route reads can leave out a
 * chat's Project, so the copy has to be found from the chat itself. The
 * resolver's own suite proves which folders it accepts; this proves that the
 * route hands it the folder, and only after the caller may read the chat.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';
import { routeTaskGraphStub } from './helpers/route-task-graph.js';

const support = vi.hoisted(
  () => new Proxy({}, { get: () => () => undefined }) as never,
);

vi.mock('../runtime-route-support.js', () => ({
  configureRuntimeSupportServices: () => ({
    schedulerService: support,
    notificationService: support,
    attentionProjection: support,
    webPushService: support,
    webPushEnabled: false,
  }),
  createRuntimeSystemRouteDeps: () => support,
}));

// Ingress has its own suite; the middleware below stands in for its output.
vi.mock('../../bootstrap/runtime-http.js', async (importOriginal) => ({
  configureRuntimeHttp: () => undefined,
  configureRuntimeRouteClassificationGate: () => undefined,
  installStationEnvelopeMarker: (
    await importOriginal<typeof import('../../bootstrap/runtime-http.js')>()
  ).installStationEnvelopeMarker,
  LOOPBACK_DEVICE_SESSION_COOKIE: 'station-device',
  SECURE_DEVICE_SESSION_COOKIE: '__Host-station-device',
}));

/** Callable at every depth, never thenable. */
function deepCallable(): unknown {
  const proxy: unknown = new Proxy(() => undefined, {
    get: (_target, property) => (property === 'then' ? undefined : proxy),
    apply: () => proxy,
  });
  return proxy;
}

function stub(overrides: object) {
  return new Proxy(overrides, {
    get: (target, property) =>
      property in target ? Reflect.get(target, property) : deepCallable(),
  });
}

const OPERATOR = 'operator-credential';

describe('configureRuntimeRoutes — pull requests beside a chat in its own copy', () => {
  const tempDir = trackTempDirs();

  test('reads the copy of the chat’s current Session, for a caller who may read the chat', async () => {
    const root = realpathSync(tempDir('station-pr-chat-copy-'));
    const homeDir = join(root, 'home');
    const project = join(root, 'project');
    const copy = join(root, 'copies', 'chat-1');
    mkdirSync(join(homeDir, 'security'), { recursive: true, mode: 0o700 });
    mkdirSync(project);
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-c',
          'user.name=Sam',
          '-c',
          'user.email=sam@example.test',
          '-c',
          'commit.gpgsign=false',
          ...args,
        ],
        { cwd: project, windowsHide: true },
      );
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'start');
    git('remote', 'add', 'origin', 'https://github.com/harbor/booking.git');
    git('worktree', 'add', '-q', '-b', 'chat-1', copy);

    // The chat began in the Project folder and works in its copy since.
    const folders: Record<string, string> = {
      'chat-1': project,
      'chat-1:2': copy,
    };
    let readable = true;
    const readFolder = vi.fn((id: string) =>
      folders[id] ? { threadId: id, cwd: folders[id] } : undefined,
    );
    const app = new Hono();
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'credential',
        credential: OPERATOR,
        authority: undefined,
        source: 'bearer',
        locality: 'home-possession',
      });
      await next();
    });
    const context = stub({
      deploymentAuthentication: undefined,
      app,
      port: 4321,
      host: '127.0.0.1',
      appConfig: {},
      configLoader: {
        getProjectHomeDir: () => homeDir,
        loadAppConfig: () => ({}),
      },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      activeAgents: new Map(),
      agentMetadataMap: new Map(),
      agentFixedTokens: new Map(),
      agentTools: new Map(),
      agentStats: new Map(),
      agentStatus: new Map(),
      memoryAdapters: new Map(),
      metricsLog: [],
      monitoringEvents: [],
      projectService: stub({
        listProjects: () => [],
        getProject: () => ({ slug: 'booking', workingDirectory: project }),
      }),
      orchestrationEventStore: stub({
        sessionTurnBoundaryAuthority: () => ({
          reconcile: () => ({ kind: 'available', interrupted: [] }),
        }),
        conversationSessions: (id: string) =>
          id === 'chat-1'
            ? [{ sessionId: 'chat-1' }, { sessionId: 'chat-1:2' }]
            : [],
        readSessionByThread: readFolder,
      }),
      orchestrationService: stub({
        canUserReadSession: () => readable,
        // As the running app answers: the chat, without its Project.
        listSessions: async () => [{ threadId: 'chat-1' }],
      }),
      environmentSecurityService: stub({
        authorizeCredential: (candidate: string) => candidate === OPERATOR,
        verifyOperatorCredential: (candidate: string) => candidate === OPERATOR,
      }),
      taskGraphService: routeTaskGraphStub(),
    });
    Reflect.set(context, 'buildRuntimeContext', () => context);
    const result = configureRuntimeRoutes(context as never);
    await result.kitLifecycleReady;

    const ask = async (thread?: string) => {
      const query = new URLSearchParams({
        project: 'booking',
        workingDirectory: copy,
        ...(thread ? { thread } : {}),
      });
      const response = await app.request(
        `/api/pull-requests/context?${query}`,
        {},
        { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never,
      );
      return JSON.stringify(await response.json());
    };
    const outside = 'Requested repository is outside the project checkout';

    const own = await ask('chat-1');
    // The folder was accepted: what is missing here is only a forge provider.
    expect(own).toContain('Provider unavailable');
    expect(await ask()).toContain(outside);

    readable = false;
    readFolder.mockClear();
    expect(await ask('chat-1')).toContain('Session is unavailable');
    expect(readFolder).not.toHaveBeenCalled();
  });
});
