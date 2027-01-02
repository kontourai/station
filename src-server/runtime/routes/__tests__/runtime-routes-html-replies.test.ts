import { join } from 'node:path';
import { DEFAULT_GRANT_PAIRING_SCOPE } from '@kontourai/station-contracts';
import type { TaskWorkChatMutationResult } from '@kontourai/station-contracts/task-graph';
import { Hono } from 'hono';
import { expect, test, vi } from 'vitest';
import { z } from 'zod';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { STATION_CONTROL_CALLER_TOKEN_HEADER } from '../../../tools/station-control-shared.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../../utils/internal-api-token.js';
import { createLogger } from '../../../utils/logger.js';
import { mintStationControlMcpToken } from '../../mcp/station-control-mcp-token.js';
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
    createRuntimeSystemRouteDeps: () =>
      new Proxy(
        { getAppConfig: () => ({}) },
        {
          get: (target, key) => Reflect.get(target, key) ?? (() => undefined),
        },
      ),
  };
});

/** Composition prerequisites only; HTTP requests still use the real auth/routes. */
function deepStub<T extends object>(overrides: T): T {
  return new Proxy(overrides, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      const stub: unknown = new Proxy(() => undefined, {
        get: (_target, key) => (key === 'then' ? undefined : stub),
      });
      return stub;
    },
  });
}

/** A browser on this machine, dialling its loopback directly. */
const SAME_MACHINE = {
  incoming: { socket: { remoteAddress: '127.0.0.1' } },
} as never;
/** A phone reaching this host over the tailnet. */
const REMOTE_PHONE = {
  incoming: { socket: { remoteAddress: '100.96.12.7' } },
} as never;

const makeTempDir = trackTempDirs();
test('runtime visual reply actions follow the current preview, Session and Task authority', async () => {
  const home = makeTempDir('html-reply-runtime-auth-');
  const store = new EventStore(join(home, 'events.sqlite'));
  for (const threadId of ['publisher', 'other-session']) {
    store.upsertSession({
      provider: 'codex',
      threadId,
      cwd: home,
      status: 'running',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
  const reference = store.htmlReplyPages().publish('publisher', 'publisher', {
    version: 1,
    html: '<h1>Authorized page</h1>',
    height: 400,
    choices: [{ id: 'chart', label: 'Chart' }],
  });
  const mcpAppPreview = {
    version: 1,
    sessionId: 'publisher',
    eventId: 'chart-result',
  };
  const chartResource = 'ui://demo/chart';
  let currentChartResource = chartResource;
  store.setMcpAppResourceResolver((tool) =>
    tool === 'demo/chart' ? chartResource : undefined,
  );
  const chartEvent = {
    provider: 'codex' as const,
    threadId: 'publisher',
    turnId: 'chart-turn',
    createdAt: new Date().toISOString(),
    itemId: 'chart-item',
    toolCallId: 'chart-call',
    toolName: 'demo/chart',
  };
  const chartResult = { content: [{ type: 'text', text: 'Recorded chart' }] };
  store.appendEvent({
    ...chartEvent,
    eventId: 'chart-start',
    method: 'tool.started',
    arguments: { range: 'week' },
  });
  store.appendEvent({
    ...chartEvent,
    eventId: mcpAppPreview.eventId,
    method: 'tool.completed',
    status: 'success',
    output: chartResult,
  });
  store.appendEvent({
    ...chartEvent,
    eventId: 'forged-chart',
    method: 'tool.completed',
    status: 'success',
    toolName: 'demo/ordinary',
    output: chartResult,
    mcpAppResourceUri: chartResource,
  });
  const app = new Hono();
  let allow = true;
  const canRead = vi.fn(
    (sessionId: string, authority: { userId: string }) =>
      ['publisher', 'other-session'].includes(sessionId) &&
      authority.userId === LOCAL_OPERATOR_PRINCIPAL_ID &&
      allow,
  );
  const operator = 'html-reply-test-operator';
  const isOperator = (credential: string) => credential === operator;
  let frameOrigin = 'http://sandbox-one.test';
  const task = {
    id: 'review',
    projectId: 'charts',
    createdAt: '2026-10-02T00:00:00.000Z',
  };
  let workChat: TaskWorkChatMutationResult | undefined;
  const featurePreviews = new FeaturePreviewRegistry(
    home,
    createLogger({ name: 'html-replies-test', level: 'error' }),
  );
  const context = deepStub({
    featurePreviews,
    mcpService: deepStub({
      getOpenMCPAppResourceUri: (tool: string) =>
        tool === 'demo/chart' ? currentChartResource : undefined,
    }),
    getMcpUiFrameOrigin: () => frameOrigin,
    projectMembership: undefined,
    projectSharedTasks: undefined,
    deploymentAuthentication: undefined,
    localAccounts: undefined,
    applicationSessions: undefined,
    app,
    port: 4321,
    appConfig: {},
    configLoader: {
      getProjectHomeDir: () => home,
      loadAppConfig: () => ({}),
      loadStoredAppConfig: async () => ({}),
    },
    logger: createLogger({
      name: 'html-reply-runtime-fixture',
      level: 'error',
    }),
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
    orchestrationEventStore: store,
    orchestrationService: deepStub({
      resolveSessionActingPrincipal: (id: string) =>
        id === 'publisher'
          ? {
              id: LOCAL_OPERATOR_PRINCIPAL_ID,
              source: 'session-owner' as const,
              elevationEligible: true,
            }
          : undefined,
      canUserReadSession: canRead,
      // Both chats are the owner's: they may change what they may read, so a
      // refused pin below is about the widget, not about the chat.
      ownerWritesInSomebodyElses: () => false,
      canUserMutateSession: (sessionId: string, userId: string) =>
        canRead(sessionId, { userId }),
      firstStartedMetadataOfThread: () => undefined,
    }),
    storageAdapter: deepStub({
      getProject: () => {
        throw new Error('No project');
      },
    }),
    taskGraphService: {
      ...routeTaskGraphStub(),
      listTasks: () => [task],
      readTask: (id: string) => (id === task.id ? task : null),
      readTaskView: (id: string) => (id === task.id ? task : null),
      listTaskWorkChatCandidates: () => (workChat ? [workChat] : []),
      readSessionRelations: () => ({
        links: workChat
          ? []
          : [
              {
                sourceType: 'task',
                sourceId: task.id,
                relationType: 'spawned_session',
                targetType: 'session',
                targetId: 'publisher',
              },
            ],
      }),
    },
    projectService: { listProjects: () => [] },
    environmentSecurityService: deepStub({
      verifyCredential: isOperator,
      authorizeCredential: isOperator,
      verifyOperatorCredential: isOperator,
      resolveGrantedScope: (credential: string) =>
        isOperator(credential) ? DEFAULT_GRANT_PAIRING_SCOPE : undefined,
      identifyDevice: () => undefined,
      credentialLocality: () => undefined,
      credentialMintKind: () => undefined,
    }),
  });
  Reflect.set(context, 'buildRuntimeContext', () => context);
  try {
    const runtime = configureRuntimeRoutes(
      context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
    );
    await runtime.kitLifecycleReady;
    const path = `/api/html-replies/publisher/${reference.pageId}`;
    const response = await app.request(
      path,
      { headers: { Authorization: `Bearer ${operator}` } },
      SAME_MACHINE,
    );
    expect(response.status).toBe(200);
    const responseSchema = z.object({
      data: z.object({ html: z.string() }),
      frameOrigin: z.string(),
      actions: z.unknown().optional(),
    });
    const rawBody = await response.json();
    expect(rawBody).not.toHaveProperty('interactive');
    expect(rawBody).not.toHaveProperty('data.choices');
    const body = responseSchema.parse(rawBody);
    expect(body.data.html).toBe('<h1>Authorized page</h1>');
    expect(body.frameOrigin).toBe(frameOrigin);
    frameOrigin = 'http://sandbox-two.test';
    const afterRestart = await app.request(
      path,
      { headers: { Authorization: `Bearer ${operator}` } },
      SAME_MACHINE,
    );
    expect(responseSchema.parse(await afterRestart.json()).frameOrigin).toBe(
      frameOrigin,
    );
    // The frame listener binds the host's loopback: a phone would dial its
    // own and be refused, so it is offered no frame origin and renders the
    // page in the opaque-origin sandbox instead.
    const remote = await app.request(
      path,
      { headers: { Authorization: `Bearer ${operator}` } },
      REMOTE_PHONE,
    );
    expect(remote.status).toBe(200);
    const remoteBody = (await remote.json()) as {
      data: { html: string };
      frameOrigin?: string;
    };
    expect(remoteBody.data.html).toBe('<h1>Authorized page</h1>');
    expect(remoteBody.frameOrigin).toBeUndefined();
    // Nor does the app config hand it one for MCP Apps, whether read
    // directly or through the boot payload.
    for (const [read, config] of [
      ['/config/app', (body: any) => body.data],
      ['/api/boot', (body: any) => body.sections.config.data.data],
    ] as const) {
      const local = config(
        await (
          await app.request(
            read,
            { headers: { Authorization: `Bearer ${operator}` } },
            SAME_MACHINE,
          )
        ).json(),
      );
      expect(local.mcpUiFrameOrigin).toBe(frameOrigin);
      const phone = config(
        await (
          await app.request(
            read,
            { headers: { Authorization: `Bearer ${operator}` } },
            REMOTE_PHONE,
          )
        ).json(),
      );
      expect(phone.mcpUiFrameOrigin).toBeUndefined();
    }
    expect(canRead).toHaveBeenCalledWith(
      'publisher',
      expect.objectContaining({ userId: LOCAL_OPERATOR_PRINCIPAL_ID }),
    );
    const headers = {
      Authorization: `Bearer ${operator}`,
      'Content-Type': 'application/json',
    };
    const board = { kind: 'task', id: task.id, projectId: task.projectId };
    const request = (
      path: string,
      body?: Record<string, unknown>,
      requestHeaders: Record<string, string> = headers,
    ) =>
      app.request(
        path,
        {
          headers: requestHeaders,
          ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        },
        SAME_MACHINE,
      );
    const pin = () =>
      request('/api/board/pin', { reference: board, htmlReply: reference });
    const keep = () =>
      request('/api/tasks/review/outputs', { htmlReply: reference });
    const appPin = (requestHeaders: Record<string, string> = headers) =>
      request(
        '/api/board/pin',
        { reference: board, mcpAppPreview },
        requestHeaders,
      );
    const appRead =
      '/api/board/mcp-app-preview?sessionId=publisher&eventId=chart-result';
    const taskBoard = '/api/board?kind=task&id=review&projectId=charts';
    const appOff = await appPin();
    expect(appOff.status).toBe(404);
    expect(await appOff.json()).toMatchObject({
      code: 'feature_preview_disabled',
    });
    expect(await (await request(taskBoard)).json()).toMatchObject({
      data: { widgets: [] },
    });
    const appReadOff = await request(appRead);
    expect(appReadOff.status).toBe(200);
    expect(await appReadOff.json()).not.toHaveProperty('data.actions');
    const offPin = await pin();
    expect(offPin.status).toBe(404);
    expect(await offPin.json()).toMatchObject({
      code: 'feature_preview_disabled',
    });
    const offKeep = await keep();
    expect(offKeep.status).toBe(404);
    expect(await offKeep.json()).toMatchObject({
      code: 'feature_preview_disabled',
    });
    await featurePreviews.setEnabled('html-reply-choices', true);
    expect(await (await request(path)).json()).toMatchObject({
      interactive: true,
      data: { choices: [{ id: 'chart', label: 'Chart' }] },
      actions: { board, taskId: task.id },
    });
    workChat = {
      task: { taskId: task.id, taskCreatedAt: '2026-10-01T00:00:00.000Z' },
      conversationId: 'publisher',
      linked: true,
      revision: 1,
    };
    const staleWorkChat = await request(path);
    expect(staleWorkChat.status).toBe(200);
    expect(responseSchema.parse(await staleWorkChat.json()).actions).toEqual({
      board: { kind: 'session', id: 'publisher' },
    });
    const staleKeep = await keep();
    expect(staleKeep.status).toBe(404);
    expect(await staleKeep.json()).toMatchObject({
      error: 'Task output not found',
    });
    workChat.task.taskCreatedAt = task.createdAt;
    const currentWorkChat = await request(path);
    expect(currentWorkChat.status).toBe(200);
    expect(responseSchema.parse(await currentWorkChat.json()).actions).toEqual({
      board,
      taskId: task.id,
    });
    const agentCaller = {
      [STATION_CONTROL_CALLER_TOKEN_HEADER]: mintStationControlMcpToken(
        'publisher',
        'sdk-in-process',
      ).token,
    };
    const agentHeaders = {
      'Content-Type': 'application/json',
      [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
      [INTERNAL_PROXY_CALLER_HEADER]: 'local',
      ...agentCaller,
    };
    const agentPin = await request(
      '/api/board/pin',
      { reference: board, htmlReply: reference },
      agentHeaders,
    );
    expect(agentPin.status).toBe(404);
    expect(await agentPin.json()).toMatchObject({
      code: 'board_widget_not_found',
    });
    for (const requestHeaders of [
      agentHeaders,
      { ...headers, ...agentCaller },
    ]) {
      const forbidden = await appPin(requestHeaders);
      expect(forbidden.status).toBe(404);
      expect(await forbidden.json()).toMatchObject({
        code: 'board_widget_not_found',
      });
    }
    for (const refused of [
      {
        reference: board,
        mcpAppPreview: { ...mcpAppPreview, sessionId: 'other-session' },
      },
      {
        reference: board,
        mcpAppPreview: { ...mcpAppPreview, eventId: 'forged-chart' },
      },
      { reference: { kind: 'session', id: 'other-session' }, mcpAppPreview },
    ]) {
      const denied = await request('/api/board/pin', refused);
      expect(denied.status).toBe(404);
      expect(await denied.json()).toMatchObject({
        code: 'board_widget_not_found',
      });
    }
    expect(
      (
        await request('/api/board/pin', {
          reference: board,
          name: 'mcp-app-preview:forged',
          block: { type: 'card', body: 'Forged widget' },
        })
      ).status,
    ).toBe(400);
    expect(await (await request(taskBoard)).json()).toMatchObject({
      data: { widgets: [] },
    });
    const recordedApp = await request(appRead);
    expect(recordedApp.status).toBe(200);
    expect(await recordedApp.json()).toMatchObject({
      data: {
        reference: mcpAppPreview,
        resourceUri: chartResource,
        toolRef: 'demo/chart',
        args: { range: 'week' },
        result: chartResult,
        actions: { board },
      },
    });
    const keepWithoutOperator = await request(
      '/api/tasks/review/outputs',
      { htmlReply: reference },
      agentHeaders,
    );
    expect(keepWithoutOperator.status).toBe(403);
    expect(await keepWithoutOperator.json()).toMatchObject({
      code: 'station_control_route_unmapped',
    });
    // An operator-authenticated request carrying the caller token reaches the
    // keep handler and must still be treated as agent-originated there.
    const agentKeep = await request(
      '/api/tasks/review/outputs',
      { htmlReply: reference },
      { ...headers, ...agentCaller },
    );
    expect(agentKeep.status).toBe(404);
    expect(await agentKeep.json()).toMatchObject({
      error: 'Task output not found',
    });
    const wrongSessionPin = await request('/api/board/pin', {
      reference: { kind: 'session', id: 'other-session' },
      htmlReply: reference,
    });
    expect(wrongSessionPin.status).toBe(404);
    expect(await wrongSessionPin.json()).toMatchObject({
      code: 'board_widget_not_found',
    });
    const reservedNamePin = await request(
      '/api/board/pin',
      {
        reference: board,
        name: `html-reply:${reference.pageId}`,
        block: {
          type: 'card',
          title: 'Ordinary widget',
          body: 'Board content',
        },
      },
      agentHeaders,
    );
    expect(reservedNamePin.status).toBe(400);
    for (const boardPath of [
      '/api/board?kind=task&id=review&projectId=charts',
      '/api/board?kind=session&id=other-session',
    ]) {
      const read = await request(boardPath);
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({ data: { widgets: [] } });
    }
    const outputs = await request('/api/tasks/review/outputs');
    expect(outputs.status).toBe(200);
    expect(await outputs.json()).toEqual({ success: true, data: [] });
    expect(
      (await request('/api/tasks/other/outputs', { htmlReply: reference }))
        .status,
    ).toBe(404);
    const pinned = await pin();
    expect(pinned.status).toBe(200);
    expect(await pinned.json()).toMatchObject({
      data: { widgets: [{ htmlReply: reference }] },
    });
    const kept = await keep();
    expect(kept.status).toBe(201);
    const keptBody = z
      .object({ data: z.object({ id: z.string(), source: z.unknown() }) })
      .parse(await kept.json());
    expect(keptBody.data.source).toEqual({ kind: 'html-reply', reference });
    expect(await (await keep()).json()).toMatchObject({
      data: { id: keptBody.data.id },
    });
    const acceptedApp = await appPin();
    expect(acceptedApp.status).toBe(200);
    const appWidget = expect.objectContaining({
      mcpAppPreview,
      name: expect.stringMatching(/^mcp-app-preview:/),
      block: expect.objectContaining({
        derivedFrom: [{ kind: 'toolCallId', toolCallId: 'chart-call' }],
      }),
    });
    expect(await acceptedApp.json()).toMatchObject({
      data: { widgets: [expect.anything(), appWidget] },
    });
    expect(await (await appPin()).json()).toMatchObject({
      data: { widgets: [expect.anything(), appWidget] },
    });
    expect(
      (
        await request('/api/board/pin', {
          reference: { kind: 'session', id: 'publisher' },
          mcpAppPreview,
        })
      ).status,
    ).toBe(200);
    currentChartResource = 'ui://demo/replaced';
    expect((await request(appRead)).status).toBe(404);
    expect((await appPin()).status).toBe(404);
    currentChartResource = chartResource;
    allow = false;
    expect((await pin()).status).toBe(404);
    expect((await keep()).status).toBe(404);
    expect((await appPin()).status).toBe(404);
    expect((await request(appRead)).status).toBe(404);
    const filtered = await request(taskBoard);
    expect(filtered.status).toBe(200);
    expect(await filtered.json()).toMatchObject({
      data: { widgets: [{ htmlReply: reference }] },
    });
    expect(
      (
        await app.request(
          path,
          { headers: { Authorization: `Bearer ${operator}` } },
          SAME_MACHINE,
        )
      ).status,
    ).toBe(404);
    store.htmlReplyPages().deleteThread('publisher');
    const snapshot = await request(
      `/api/tasks/review/outputs/${keptBody.data.id}/content`,
    );
    expect(snapshot.status).toBe(200);
    expect(snapshot.headers.get('content-type')).toBe(
      'application/octet-stream',
    );
    expect(snapshot.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(await snapshot.text()).toBe('<h1>Authorized page</h1>');
  } finally {
    store.close();
  }
});
