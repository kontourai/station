/**
 * #6655: every root API family answers under `/api` exactly as at its root
 * path, as `configureRuntimeRoutes` composes it behind the real runtime auth
 * boundary (it installs `configureRuntimeHttp`, which installs the alias
 * routing, itself). Each family is asked
 * the same request on both paths with no credential (authentication
 * refusal), with a read-only credential on a change (scope refusal), and as
 * the operator, and must give the same answer each time. Root callers, such
 * as clients written for older hosts, are unchanged.
 */
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { __resetStationServerSelfAttestationForTests } from '../../../security/station-server-scope.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';
import { routeTaskGraphStub } from './helpers/route-task-graph.js';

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

// Built at runtime so no credential-shaped literal sits in the source.
const OPERATOR = ['alias', 'operator', 'credential'].join('-');
const READER = ['alias', 'reader', 'credential'].join('-');

const makeTempDir = trackTempDirs();
const closers: Array<() => Promise<void> | void> = [];
let base = '';
let app: Hono;

beforeAll(async () => {
  const homeDir = makeTempDir('station-api-route-aliases-');
  __resetStationServerSelfAttestationForTests();
  const registry = new FeaturePreviewRegistry(homeDir, {
    debug() {},
    info() {},
    warn() {},
    error() {},
  } as never);
  app = new Hono();
  const known = (credential: string) =>
    credential === OPERATOR || credential === READER;
  const overrides = {
    projectSharedTasks: undefined,
    deploymentAuthentication: undefined,
    localAccounts: undefined,
    applicationSessions: undefined,
    managedPolicy: null,
    app,
    port: 4321,
    appConfig: {},
    featurePreviews: registry,
    configLoader: {
      getProjectHomeDir: () => homeDir,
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
    memoryAdapters: new Map(),
    metricsLog: [],
    monitoringEvents: [],
    eventBus: deepStub({ subscribe: () => () => {} }),
    orchestrationEventStore: deepStub({
      sessionTurnBoundaryAuthority: () => ({
        reconcile: () => ({ kind: 'available', interrupted: [] }),
        hasPossibleEffect: () => ({ kind: 'available', active: false }),
      }),
      conversationSessions: () => [],
      readSessionByThread: () => undefined,
    }),
    orchestrationService: deepStub({
      canUserReadSession: () => true,
      canUserReadConversation: () => true,
      firstStartedMetadataOfThread: () => undefined,
    }),
    storageAdapter: deepStub({
      getProject: () => {
        throw new Error('no project');
      },
    }),
    projectMembership: deepStub({ admissionsForResolvedPrincipal: () => [] }),
    taskGraphService: routeTaskGraphStub(),
    projectService: { listProjects: () => [] },
    environmentSecurityService: deepStub({
      verifyCredential: known,
      authorizeCredential: known,
      verifyOperatorCredential: (credential: string) => credential === OPERATOR,
      resolveGrantedScope: (credential: string) =>
        credential === OPERATOR
          ? // Automations need `access:manage` even to read.
            'orchestration:read orchestration:operate access:manage'
          : credential === READER
            ? 'orchestration:read'
            : undefined,
      identifyDevice: () => undefined,
      devicePairing: deepStub({}),
    }),
  };
  const context = deepStub(overrides);
  Reflect.set(context as object, 'buildRuntimeContext', () => context);
  const result = configureRuntimeRoutes(
    context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
  );
  await result.kitLifecycleReady;
  closers.push(() => result.projectRoomRuntime?.close());
  const port = await new Promise<number>((resolve) => {
    const server = serve(
      { fetch: app.fetch, hostname: '127.0.0.1', port: 0 },
      (info) => resolve((info as AddressInfo).port),
    );
    closers.unshift(
      () =>
        new Promise<void>((done) => {
          (
            server as unknown as { closeAllConnections?: () => void }
          ).closeAllConnections?.();
          server.close(() => done());
        }),
    );
  });
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  for (const close of closers.splice(0)) await close();
});

interface Answer {
  status: number;
  type: string | null;
  body: string;
}

async function ask(
  method: string,
  path: string,
  credential?: string,
  body?: unknown,
): Promise<Answer> {
  const controller = new AbortController();
  const response = await fetch(`${base}${path}`, {
    method,
    signal: controller.signal,
    headers: {
      ...(credential ? { authorization: `Bearer ${credential}` } : {}),
      'content-type': 'application/json',
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const type = response.headers.get('content-type');
  // A stream answers with headers first; its body never ends.
  if (type?.startsWith('text/event-stream')) {
    controller.abort();
    return { status: response.status, type, body: '<stream>' };
  }
  return {
    status: response.status,
    type,
    body: (await response.text())
      .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '<time>')
      .replace(/"(requestId|traceId|correlationId)":"[^"]*"/g, '"$1":"<id>"'),
  };
}

/** One read and one change per family, at its root and `/api` paths. */
const FAMILIES: ReadonlyArray<{
  root: string;
  api: string;
  read: string;
  change: { method: string; path: string; body?: unknown };
}> = [
  {
    root: '/acp',
    api: '/api/acp',
    read: '/status',
    change: { method: 'POST', path: '/connections/none/station-tools' },
  },
  {
    root: '/agents',
    api: '/api/agent-runtime',
    read: '',
    change: { method: 'POST', path: '', body: { slug: 'alias-probe' } },
  },
  {
    root: '/automations',
    api: '/api/automations',
    read: '/sources',
    change: { method: 'POST', path: '/sources', body: {} },
  },
  {
    root: '/bedrock',
    api: '/api/bedrock',
    read: '/pricing',
    change: { method: 'GET', path: '/models' },
  },
  {
    root: '/config',
    api: '/api/config',
    read: '/delegation-grants',
    change: { method: 'POST', path: '/delegation-grants', body: {} },
  },
  {
    root: '/events',
    api: '/api/events',
    read: '',
    change: { method: 'GET', path: '' },
  },
  {
    root: '/integrations',
    api: '/api/integrations',
    read: '/alias-probe',
    change: { method: 'DELETE', path: '/alias-probe' },
  },
  {
    root: '/invoke',
    api: '/api/invoke',
    read: '',
    change: { method: 'POST', path: '', body: {} },
  },
  {
    root: '/tool-approval',
    api: '/api/tool-approval',
    read: '/alias-probe',
    change: { method: 'POST', path: '/alias-probe', body: {} },
  },
  {
    root: '/monitoring',
    api: '/api/monitoring',
    read: '/stats',
    change: { method: 'GET', path: '/metrics' },
  },
  {
    root: '/notifications',
    api: '/api/notifications',
    read: '',
    change: { method: 'POST', path: '/alias-probe/read' },
  },
  {
    root: '/remote-task-engines',
    api: '/api/remote-task-engines',
    read: '/connections',
    change: { method: 'POST', path: '/connections', body: {} },
  },
  {
    root: '/scheduler',
    api: '/api/scheduler',
    read: '/status',
    change: { method: 'POST', path: '/jobs', body: {} },
  },
];

describe('configureRuntimeRoutes: each family answers the same under /api', () => {
  test.each(FAMILIES)('$root and $api', async (family) => {
    const read = (prefix: string, credential?: string) =>
      ask('GET', `${prefix}${family.read}`, credential);
    const change = (prefix: string, credential?: string) =>
      ask(
        family.change.method,
        `${prefix}${family.change.path}`,
        credential,
        family.change.body,
      );

    // Authentication refusal: no credential.
    const unauthenticated = await read(family.root);
    expect(unauthenticated.status).toBe(401);
    expect(await read(family.api)).toEqual(unauthenticated);
    expect(await change(family.api)).toEqual(await change(family.root));

    // Scope refusal, or the read tier's answer when the change is a read.
    const readerChange = await change(family.root, READER);
    if (family.change.method !== 'GET') {
      expect(readerChange.status).toBe(403);
      expect(readerChange.body).toContain('insufficient_scope');
    }
    expect(await change(family.api, READER)).toEqual(readerChange);

    // The operator's answer, refusals by the handler included.
    const operator = await read(family.root, OPERATOR);
    expect(operator.status).not.toBe(401);
    expect(operator.status).not.toBe(403);
    expect(await read(family.api, OPERATOR)).toEqual(operator);
    expect(await change(family.api, OPERATOR)).toEqual(
      await change(family.root, OPERATOR),
    );
  });

  test('the static /api routes under a family path keep their own handlers', async () => {
    const status = await ask('GET', '/api/integrations/status', OPERATOR);
    const toolServer = await ask('GET', '/integrations/status', OPERATOR);
    // The integration-status route, not a tool server named `status`.
    expect(status.body).not.toEqual(toolServer.body);
    const preferences = await ask(
      'GET',
      '/api/notifications/preferences',
      OPERATOR,
    );
    expect(preferences.status).not.toBe(404);
    expect(preferences.body).not.toEqual(
      (await ask('GET', '/notifications/preferences', OPERATOR)).body,
    );
  });

  test('every path under a static /api mount keeps that mount, whatever the method', () => {
    for (const [method, path] of [
      ['GET', '/api/integrations/status'],
      ['PUT', '/api/integrations/status'],
      ['POST', '/api/notifications/agent/probe'],
      ['DELETE', '/api/notifications/agent'],
      ['PATCH', '/api/notifications/preferences/extra'],
      ['GET', '/api/notifications/deliveries'],
    ] as const)
      expect(
        app.getPath(new Request(`http://station.test${path}`, { method })),
      ).toBe(path);
    expect(
      app.getPath(
        new Request('http://station.test/api/notifications/n-1/read', {
          method: 'POST',
        }),
      ),
    ).toBe('/notifications/n-1/read');
  });

  test('a path that only starts like a family is not mapped', async () => {
    expect((await ask('GET', '/api/scheduler-status', OPERATOR)).status).toBe(
      (await ask('GET', '/api/unmapped-family', OPERATOR)).status,
    );
  });
});

describe('configureRuntimeRoutes: /agents middleware stays on the agent runtime family', () => {
  function matchedRoutePaths(method: string, path: string): string[] {
    const routed = app.getPath(
      new Request(`http://station.test${path}`, { method }),
    );
    // Each match is `[[handler, route], params]`.
    return app.router.match(method, routed)[0].map(([[, route]]) => route.path);
  }

  test('/api/agents routes reach no root /agents handler or middleware', () => {
    for (const [method, path] of [
      ['GET', '/api/agents'],
      ['GET', '/api/agents/station'],
      ['POST', '/api/agents/station/chat'],
      ['PUT', '/api/agents/station'],
      ['POST', '/api/agents/station/tools'],
      ['POST', '/api/agents/unattended-grants'],
    ] as const) {
      const paths = matchedRoutePaths(method, path);
      expect(
        paths.some((entry) => entry.startsWith('/agents')),
        path,
      ).toBe(false);
    }
  });

  test('/api/agent-runtime routes reach the same middleware as /agents', () => {
    for (const [method, path] of [
      ['GET', '/agents/station/conversations'],
      ['POST', '/agents'],
      ['PUT', '/agents/station'],
      ['POST', '/agents/station/invoke'],
    ] as const) {
      const root = matchedRoutePaths(method, path);
      expect(root.some((entry) => entry.startsWith('/agents'))).toBe(true);
      expect(
        matchedRoutePaths(
          method,
          path.replace('/agents', '/api/agent-runtime'),
        ),
      ).toEqual(root);
    }
  });
});
