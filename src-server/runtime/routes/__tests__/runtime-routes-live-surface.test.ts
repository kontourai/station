/**
 * #90 (lane B review, S1/M2): who may drive a live surface, decided by the
 * REAL composition — `configureRuntimeRoutes` with the real
 * `configureRuntimeHttp` credential pipeline (bearer parsing, a real
 * `DevicePairingService`, the real principal resolver). No hand-set
 * authenticated principal: the fixture pairs real devices and presents
 * their credentials, exactly as the pairing tests do.
 *
 * In personal mode every credential resolves to a HUMAN principal —
 * including the per-boot internal token the station-control MCP child
 * presents — so "the principal is human" refuses nothing. The composition
 * must refuse agent-originated credentials itself.
 */
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  pairingScopePresetString,
  STATION_CONNECTION_REFUSED_CODE,
} from '@kontourai/station-contracts/environment-security';
import {
  type LiveSurfaceRecord,
  LiveSurfaceRecordDecoder,
} from '@kontourai/station-contracts/live-surface';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { SyntheticLiveSurfaceProducer } from '../../../__test-utils__/synthetic-live-surface-producer.js';
import { authorizeBrowserSurfaceAction } from '../../../services/browser/browser-live-surfaces.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { DevicePairingService } from '../../../services/ssh/device-pairing-service.js';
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
import { configureRuntimeRoutes } from '../runtime-routes.js';
import { routeTaskGraphStub } from './helpers/route-task-graph.js';

/**
 * Another Station is stopped at the gate, before these routes. Opened here to
 * show that they refuse it by themselves too.
 */
const stationGate = vi.hoisted(() => ({ open: false }));
vi.mock('../../../security/station-connection-calls.js', async (original) => {
  const actual =
    await original<
      typeof import('../../../security/station-connection-calls.js')
    >();
  return {
    ...actual,
    stationMayCall: (call: Parameters<typeof actual.stationMayCall>[0]) =>
      stationGate.open || actual.stationMayCall(call),
  };
});
afterEach(() => {
  stationGate.open = false;
});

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

const OPERATOR_SECRET = 'operator-secret-live-surface-fixture';
const SURFACE = 'browser:composition';
const REMOTE = {
  incoming: { socket: { remoteAddress: '100.96.12.7' } },
} as never;
const LOOPBACK = {
  incoming: { socket: { remoteAddress: '127.0.0.1' } },
} as never;
const REGISTRY_ENV = 'STATION_HOSTED_TENANT_REGISTRY_FILE';

describe('live surface routes in the runtime composition', () => {
  const directories: string[] = [];
  const originalRegistry = process.env[REGISTRY_ENV];
  afterEach(() => {
    vi.restoreAllMocks();
    if (originalRegistry === undefined) delete process.env[REGISTRY_ENV];
    else process.env[REGISTRY_ENV] = originalRegistry;
    for (const directory of directories.splice(0))
      rmSync(directory, { recursive: true, force: true });
  });

  function pair(
    pairing: DevicePairingService,
    kind: 'device' | 'delegation',
    scope = DEFAULT_GRANT_PAIRING_SCOPE,
  ) {
    const offer = pairing.createOffer({
      endpoint: 'https://station.example.test',
      scope,
      kind,
    });
    const request = pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: `${kind} fixture`,
    });
    pairing.confirmRequest(
      request.requestId,
      {
        kind: 'presented-credential',
      },
      undefined,
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    return pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
    });
  }

  async function setup(
    options: {
      projectMembership?: object;
      /** The operator's chats, each by its running session's id. */
      chats?: Record<string, string>;
    } = {},
  ) {
    const homeDir = mkdtempSync(join(tmpdir(), 'station-live-surface-'));
    directories.push(homeDir);
    mkdirSync(join(homeDir, 'security'), { mode: 0o700 });
    const pairing = new DevicePairingService({
      homeDir,
      environmentId: '33333333-3333-4333-8333-333333333333',
    });
    const currentPairing = { value: pairing };
    const device = pair(pairing, 'device');
    const delegation = pair(pairing, 'delegation');
    const readOnly = pair(
      pairing,
      'device',
      pairingScopePresetString('read-only'),
    );
    const app = new Hono();
    const errors = vi.fn();
    const context = deepStub({
      // Explicitly absent (a deep stub would otherwise answer these with a
      // callable proxy and the auth pipeline would treat them as installed).
      projectMembership: options.projectMembership,
      projectSharedTasks: undefined,
      deploymentAuthentication: undefined,
      localAccounts: undefined,
      applicationSessions: undefined,
      app,
      port: 4321,
      appConfig: {},
      configLoader: {
        getProjectHomeDir: () => homeDir,
        loadAppConfig: () => ({}),
      },
      logger: { debug() {}, info() {}, warn() {}, error: errors },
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
      // Route composition starts the boot-only dispatch repair; model the
      // empty authority explicitly (same shape as the hosted composition test).
      ...(options.chats
        ? {
            orchestrationService: deepStub({
              canUserReadConversation: async (
                id: string,
                reader: { userId: string },
              ) =>
                reader.userId === LOCAL_OPERATOR_PRINCIPAL_ID &&
                Object.values(options.chats!).includes(id),
            }),
          }
        : {}),
      orchestrationEventStore: deepStub({
        ...(options.chats
          ? {
              conversationForSession: (id: string) =>
                Object.hasOwn(options.chats!, id)
                  ? { conversationId: options.chats![id] }
                  : undefined,
            }
          : {}),
        sessionTurnBoundaryAuthority: () => ({
          reconcile: () => ({ kind: 'available', interrupted: [] }),
        }),
      }),
      taskGraphService: routeTaskGraphStub(),
      projectService: {
        listProjects: () => [{ id: 'alpha', slug: 'alpha' }],
        getProject: () => ({}),
      },
      featurePreviews: new FeaturePreviewRegistry(
        homeDir,
        createLogger({ name: 'browser-device-wiring-test', level: 'error' }),
      ),
      environmentSecurityService: deepStub({
        verifyCredential: (credential: string) =>
          credential === OPERATOR_SECRET ||
          currentPairing.value.verifyCredential(credential),
        authorizeCredential: (credential: string) =>
          credential === OPERATOR_SECRET ||
          currentPairing.value.verifyCredential(credential),
        verifyOperatorCredential: (credential: string) =>
          credential === OPERATOR_SECRET,
        resolveGrantedScope: (credential: string) =>
          credential === OPERATOR_SECRET
            ? DEFAULT_GRANT_PAIRING_SCOPE
            : currentPairing.value.identifyDevice(credential)?.scope,
        identifyDevice: (credential: string) =>
          currentPairing.value.identifyDevice(credential),
        credentialLocality: (credential: string) =>
          currentPairing.value.credentialLocality(credential),
        credentialMintKind: (credential: string) =>
          currentPairing.value.credentialMintKind(credential),
        devicePairing: pairing,
      }),
    });
    Reflect.set(context as object, 'buildRuntimeContext', () => context);
    const result = configureRuntimeRoutes(
      context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
    );
    await result.kitLifecycleReady;
    return {
      app,
      result,
      device,
      delegation,
      readOnly,
      pairing,
      currentPairing,
      homeDir,
      featurePreviews: context.featurePreviews,
      errors,
    };
  }

  async function firstRecord(response: Response): Promise<LiveSurfaceRecord> {
    const reader = response.body!.getReader();
    const decoder = new LiveSurfaceRecordDecoder();
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error('stream ended');
        const [record] = decoder.push(chunk.value);
        if (record) return record;
      }
    } finally {
      // Not awaited: the stream's pull is parked until its next record, and
      // disposing the registry at the end of the test closes it.
      void reader.cancel().catch(() => {});
    }
  }

  test('only an operator-owned device can view Browser and cannot drive, including after rebinding during publication', async () => {
    const h = await setup();
    const sessionId = 'bs_00000000-0000-4000-8000-000000000001';
    const registry = h.result.browserService!.registry;
    const view = {
      browserSessionId: sessionId,
      projectId: 'alpha',
      principalKey: 'operator',
      state: 'live',
      generation: 1,
    };
    vi.spyOn(registry, 'getSession').mockReturnValue(view as never);
    await h.featurePreviews.setEnabled('browser-experience', true);
    h.result.liveSurfaceRegistry!.register(
      new SyntheticLiveSurfaceProducer(SURFACE),
      {
        authorize: (principal, _surface, action, context) =>
          authorizeBrowserSurfaceAction(
            h.result.browserProjectAuthorizer!,
            view,
            principal,
            action,
            context,
          ),
      },
    );
    const headers = (credential: string) => ({
      Authorization: `Bearer ${credential}`,
      'Content-Type': 'application/json',
    });
    const access = '/api/browser/projects/alpha/access';
    try {
      const ownResponse = await h.app.request(
        access,
        { headers: headers(h.device.credential) },
        REMOTE,
      );
      expect(ownResponse.status, JSON.stringify(h.errors.mock.calls)).toBe(200);
      expect(await ownResponse.json()).toMatchObject({
        data: { role: 'operator-device', canDrive: false },
      });
      expect(
        (
          await h.app.request(
            '/api/browser/projects/alpha/settings',
            { headers: headers(h.device.credential) },
            REMOTE,
          )
        ).status,
      ).toBe(200);
      const frames = await h.app.request(
        `/api/live-surfaces/${encodeURIComponent(SURFACE)}/frames`,
        { headers: headers(h.device.credential) },
        REMOTE,
      );
      expect(frames.status).toBe(200);
      expect((await firstRecord(frames)).kind).toBe('state');
      const asStation = () =>
        h.app.request(
          access,
          { headers: headers(h.delegation.credential) },
          REMOTE,
        );
      const stoppedAtGate = await asStation();
      expect(stoppedAtGate.status).toBe(403);
      expect(await stoppedAtGate.json()).toMatchObject({
        code: STATION_CONNECTION_REFUSED_CODE,
      });
      stationGate.open = true;
      const refusedByRoute = await asStation();
      stationGate.open = false;
      expect(refusedByRoute.status).toBe(403);
      // The route's own rule: no standing in this Project.
      expect(await refusedByRoute.json()).toEqual({
        success: false,
        code: 'access-denied',
      });
      for (const [path, body] of [
        [
          `/api/live-surfaces/${encodeURIComponent(SURFACE)}/input`,
          { epoch: 0, events: [{ kind: 'pointer', type: 'move', x: 1, y: 1 }] },
        ],
        [
          `/api/browser/sessions/${sessionId}/zoom`,
          { factor: 1.25, generation: 1 },
        ],
        [
          `/api/browser/sessions/${sessionId}/appearance`,
          { scheme: 'dark', generation: 1 },
        ],
      ] as const) {
        expect(
          (
            await h.app.request(
              path,
              {
                method: 'POST',
                headers: headers(h.device.credential),
                body: JSON.stringify(body),
              },
              REMOTE,
            )
          ).status,
        ).toBe(403);
      }
      const offer = h.pairing.createOffer({
        endpoint: 'https://station.example.test',
      });
      const request = h.pairing.requestPairing({
        requesterPosition: 'off-box',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'bound',
        source: 'tailnet',
        requester: {
          provider: 'tailscale-serve',
          login: 'person@example.test',
        },
      });
      h.pairing.confirmRequest(
        request.requestId,
        { kind: 'presented-credential' },
        { kind: 'verified-ingress', principalId: 'human:deployment:person' },
        { matchNumber: request.matchNumber, mayDeny: true },
      );
      const bound = h.pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
      });
      expect(h.pairing.verifyCredential(bound.credential)).toBe(true);
      const boundResponse = await h.app.request(
        access,
        { headers: headers(bound.credential) },
        REMOTE,
      );
      expect(
        boundResponse.status,
        `${await boundResponse.text()} ${JSON.stringify(h.errors.mock.calls)}`,
      ).toBe(403);
      const revoked = pair(h.pairing, 'device');
      h.pairing.revokeDevice(revoked.device.id, 'operator-credential');
      expect(
        (
          await h.app.request(
            access,
            { headers: headers(revoked.credential) },
            REMOTE,
          )
        ).status,
      ).toBe(401);
      const status = h.result.browserService!.acquisition.status();
      vi.spyOn(
        h.result.browserService!.acquisition,
        'status',
      ).mockImplementation(() => {
        const file = join(h.homeDir, 'security', 'paired-devices.json');
        const data = JSON.parse(readFileSync(file, 'utf8'));
        const row = data.devices.find(
          (item: { id: string }) => item.id === h.device.device.id,
        );
        row.source = 'tailnet';
        row.requester = bound.device.requester;
        row.principalBinding = bound.device.principalBinding;
        writeFileSync(file, JSON.stringify(data));
        h.currentPairing.value = new DevicePairingService({
          homeDir: h.homeDir,
          environmentId: '33333333-3333-4333-8333-333333333333',
        });
        return status;
      });
      const rebound = await h.app.request(
        access,
        { headers: headers(h.device.credential) },
        REMOTE,
      );
      expect(
        rebound.status,
        `${await rebound.text()} ${JSON.stringify(h.errors.mock.calls)}`,
      ).toBe(403);
    } finally {
      await h.result.liveSurfaceRegistry!.dispose();
      await h.result.browserService?.shutdown();
      await h.result.deviceHosts?.dispose();
      await h.result.deviceToolchainService?.shutdown();
    }
  });

  test('a pane’s size is a person’s to tell: it reaches the fit as them and their device, and never from an agent or another Station', async () => {
    const h = await setup();
    const browserService = h.result.browserService!;
    const id = 'bs_00000000-0000-4000-8000-000000000004';
    const session = {
      browserSessionId: id,
      projectId: 'alpha',
      projectSlug: 'alpha',
      principalKey: 'operator',
      state: 'live',
      generation: 1,
      url: 'https://example.com/',
      history: { entries: [], total: 0 },
    };
    vi.spyOn(browserService.registry, 'getSession').mockReturnValue(
      session as never,
    );
    const report = vi.spyOn(browserService.fit!, 'report').mockResolvedValue();
    const fitNow = vi.spyOn(browserService.fit!, 'fitNow').mockResolvedValue();
    const fitOpened = vi
      .spyOn(browserService.fit!, 'fitOpened')
      .mockResolvedValue();
    const choose = vi.spyOn(browserService.fit!, 'choose').mockResolvedValue();
    const preset = (extra: Record<string, string> = {}) =>
      h.app.request(
        `/api/browser/sessions/${id}/viewport`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${OPERATOR_SECRET}`,
            'Content-Type': 'application/json',
            ...extra,
          },
          body: JSON.stringify({ viewport, generation: 1 }),
        },
        LOOPBACK,
      );
    const viewport = { width: 390, height: 640, deviceScaleFactor: 2 };
    const put = (
      extra: Record<string, string> = {},
      credential = OPERATOR_SECRET,
      intent?: 'fit' | 'opened' | 'using',
    ) =>
      h.app.request(
        `/api/browser/sessions/${id}/pane`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${credential}`,
            'Content-Type': 'application/json',
            ...extra,
          },
          body: JSON.stringify({
            pane: 'a-pane-id',
            viewport,
            ...(intent ? { intent } : {}),
          }),
        },
        credential === OPERATOR_SECRET ? LOOPBACK : REMOTE,
      );
    try {
      const told = await put();
      expect(told.status, JSON.stringify(h.errors.mock.calls)).toBe(200);
      const viewer = {
        principal: 'human:local:operator',
        device: expect.any(String),
        pane: 'a-pane-id',
      };
      expect(report).toHaveBeenCalledExactlyOnceWith(
        id,
        expect.objectContaining(viewer),
        viewport,
        { kind: 'operator' },
        expect.any(Function),
        false,
      );
      expect(fitNow).not.toHaveBeenCalled();
      expect((await put({}, OPERATOR_SECRET, 'using')).status).toBe(200);
      expect(report.mock.calls.at(-1)?.[5]).toBe(true);
      expect(fitNow).not.toHaveBeenCalled();
      expect((await put({}, OPERATOR_SECRET, 'opened')).status).toBe(200);
      expect(fitOpened).toHaveBeenCalledExactlyOnceWith(
        id,
        expect.objectContaining(viewer),
        { kind: 'operator' },
        expect.any(Function),
      );
      expect(fitNow).not.toHaveBeenCalled();
      expect((await put({}, OPERATOR_SECRET, 'fit')).status).toBe(200);
      expect(fitNow).toHaveBeenCalledExactlyOnceWith(
        id,
        expect.objectContaining(viewer),
        { kind: 'operator' },
        expect.any(Function),
      );
      // A preset goes the same way: control first, as this person.
      expect((await preset()).status).toBe(200);
      expect(choose).toHaveBeenCalledExactlyOnceWith(
        id,
        expect.objectContaining({
          principal: viewer.principal,
          device: viewer.device,
        }),
        viewport,
        { kind: 'operator' },
        expect.any(Function),
        1,
      );
      report.mockClear();
      fitNow.mockClear();
      choose.mockClear();
      const marked = {
        [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL,
      };
      expect(
        (await put(marked, OPERATOR_SECRET, 'fit')).status,
      ).toBeGreaterThan(399);
      expect((await preset(marked)).status).toBeGreaterThan(399);
      stationGate.open = true;
      const station = await put({}, h.delegation.credential, 'fit');
      stationGate.open = false;
      expect(station.status).toBe(403);
      expect(report).not.toHaveBeenCalled();
      expect(fitNow).not.toHaveBeenCalled();
      expect(choose).not.toHaveBeenCalled();
    } finally {
      await h.result.liveSurfaceRegistry!.dispose();
      await browserService.shutdown();
    }
  });

  test('which chat may use a Browser: a person decides, only for a chat they can read, and an agent sees none of these addresses', async () => {
    const h = await setup({ chats: { 'run-1': 'conv-1' } });
    const registry = h.result.browserService!.registry;
    const session = {
      browserSessionId: 'bs_00000000-0000-4000-8000-000000000003',
      projectId: 'alpha',
      projectSlug: 'alpha',
      principalKey: 'operator',
      state: 'live',
      generation: 1,
      url: 'https://example.com/',
      history: { entries: [], total: 0 },
    };
    vi.spyOn(registry, 'getSession').mockReturnValue(session as never);
    vi.spyOn(registry, 'listSessions').mockReturnValue([session] as never);
    const setChat = vi
      .spyOn(registry, 'setSessionChat')
      .mockReturnValue(session as never);
    const ask = async (
      method: string,
      path: string,
      extra: Record<string, string> = {},
      body?: unknown,
      credential = OPERATOR_SECRET,
    ) => {
      const response = await h.app.request(
        `/api/browser${path}`,
        {
          method,
          headers: {
            Authorization: `Bearer ${credential}`,
            'Content-Type': 'application/json',
            ...extra,
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
        credential === OPERATOR_SECRET ? LOOPBACK : REMOTE,
      );
      return { status: response.status, text: await response.text() };
    };
    const chat = `/sessions/${session.browserSessionId}/chat`;
    const marked = {
      [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL,
    };
    try {
      // A person's request.
      const list = await ask('GET', '/sessions');
      expect(list.status, JSON.stringify(h.errors.mock.calls)).toBe(200);
      expect(list.text).toContain(session.browserSessionId);
      // An agent tool's request, and one from another Station, let past the
      // gate it meets first so that these routes answer it themselves.
      for (const [extra, credential] of [
        [marked, OPERATOR_SECRET],
        [{}, h.delegation.credential],
      ] as const) {
        stationGate.open = credential !== OPERATOR_SECRET;
        const refused = await ask(
          'GET',
          '/sessions',
          extra,
          undefined,
          credential,
        );
        const decided = await ask(
          'PUT',
          chat,
          extra,
          { conversationId: 'conv-1' },
          credential,
        );
        stationGate.open = false;
        for (const answer of [refused, decided]) {
          expect(answer.status).toBe(403);
          expect(JSON.parse(answer.text)).toEqual({
            success: false,
            code: 'access-denied',
          });
        }
      }
      expect(setChat).not.toHaveBeenCalled();

      // A chat the person cannot read, or that does not exist.
      const unknown = await ask('PUT', chat, {}, { conversationId: 'conv-9' });
      expect(unknown.status).toBe(404);
      expect(unknown.text).toContain('chat-not-found');
      expect(setChat).not.toHaveBeenCalled();

      // One they can, named by the session running in it.
      const given = await ask('PUT', chat, {}, { conversationId: 'run-1' });
      expect(given.status, JSON.stringify(h.errors.mock.calls)).toBe(200);
      expect(setChat).toHaveBeenCalledExactlyOnceWith(
        session.browserSessionId,
        'conv-1',
        { kind: 'operator' },
      );
    } finally {
      await h.result.liveSurfaceRegistry!.dispose();
      await h.result.browserService?.shutdown();
    }
  });

  test('the composed Browser experience switch gates operator zoom off, on and off again, and turning it off mid-operation interrupts control', async () => {
    const h = await setup();
    const sessionId = 'bs_00000000-0000-4000-8000-000000000002';
    const browserService = h.result.browserService!;
    const registry = browserService.registry;
    const view = {
      browserSessionId: sessionId,
      projectId: 'alpha',
      principalKey: 'operator',
      state: 'live',
      generation: 1,
    };
    vi.spyOn(registry, 'getSession').mockReturnValue(view as never);
    vi.spyOn(browserService, 'surfaceIdFor').mockReturnValue(SURFACE);
    let turnOffDuringZoom = false;
    const setZoom = vi
      .spyOn(registry, 'setZoom')
      .mockImplementation(async (_id, factor, options) => {
        if (turnOffDuringZoom) {
          await h.featurePreviews.setEnabled('browser-experience', false);
          options?.guard?.();
        }
        return { ...view, zoomFactor: factor } as never;
      });
    h.result.liveSurfaceRegistry!.register(
      new SyntheticLiveSurfaceProducer(SURFACE),
      {
        authorize: (principal, _surface, action, context) =>
          authorizeBrowserSurfaceAction(
            h.result.browserProjectAuthorizer!,
            view,
            principal,
            action,
            context,
          ),
      },
    );
    const operator = {
      Authorization: `Bearer ${OPERATOR_SECRET}`,
      'Content-Type': 'application/json',
    };
    const zoom = () =>
      h.app.request(
        `/api/browser/sessions/${sessionId}/zoom`,
        {
          method: 'POST',
          headers: operator,
          body: JSON.stringify({ factor: 1.25, generation: 1 }),
        },
        LOOPBACK,
      );
    const access = async () => {
      const response = await h.app.request(
        '/api/browser/projects/alpha/access',
        { headers: operator },
        LOOPBACK,
      );
      expect(response.status, JSON.stringify(h.errors.mock.calls)).toBe(200);
      return ((await response.json()) as { data: Record<string, unknown> })
        .data;
    };
    const expectDisabled = async () => {
      const refused = await zoom();
      expect(refused.status).toBe(404);
      expect(await refused.json()).toMatchObject({
        code: 'feature_preview_disabled',
        previewId: 'browser-experience',
      });
      expect(await access()).toMatchObject({
        role: 'operator',
        experiencePreviewEnabled: false,
      });
    };
    try {
      // Off by default: refused before any effect.
      await expectDisabled();
      expect(setZoom).not.toHaveBeenCalled();

      // On: the same caller reaches the registry under human control.
      await h.featurePreviews.setEnabled('browser-experience', true);
      expect(await access()).toMatchObject({ experiencePreviewEnabled: true });
      const allowed = await zoom();
      expect(allowed.status, JSON.stringify(h.errors.mock.calls)).toBe(200);
      expect(await allowed.json()).toMatchObject({
        success: true,
        data: { browserSessionId: sessionId },
      });
      expect(setZoom).toHaveBeenCalledTimes(1);
      expect(setZoom.mock.calls[0]?.[1]).toBe(1.25);

      // Access loss mid-operation: the guard fails closed.
      turnOffDuringZoom = true;
      const interrupted = await zoom();
      expect(interrupted.status).toBe(409);
      expect(await interrupted.json()).toMatchObject({
        code: 'control-interrupted',
      });
      turnOffDuringZoom = false;
      expect(setZoom).toHaveBeenCalledTimes(2);

      // Off again: refused before any effect, with no further registry call.
      await expectDisabled();
      expect(setZoom).toHaveBeenCalledTimes(2);
    } finally {
      await h.result.liveSurfaceRegistry!.dispose();
      await browserService.shutdown();
    }
  });

  test('a human operator and a paired device are admitted; each is told who it is', async () => {
    const { app, result, device } = await setup();
    const registry = result.liveSurfaceRegistry!;
    expect(registry).toBeDefined();
    registry.register(new SyntheticLiveSurfaceProducer(SURFACE), {
      authorize: () => true,
    });
    const frames = `/api/live-surfaces/${encodeURIComponent(SURFACE)}/frames`;

    const operator = await app.request(
      frames,
      { headers: { Authorization: `Bearer ${OPERATOR_SECRET}` } },
      REMOTE,
    );
    expect(operator.status).toBe(200);
    const operatorState = await firstRecord(operator);
    expect(operatorState).toMatchObject({
      kind: 'state',
      state: { viewer: { principal: 'human:local:operator' } },
    });

    // N-b: a non-device credential's id is a per-boot HMAC, stable within
    // this boot, and not a plain digest of the credential anyone could
    // check a guessed secret against.
    const operatorDevice =
      operatorState.kind === 'state' ? operatorState.state.viewer?.device : '';
    expect(operatorDevice).toMatch(/^credential:[A-Za-z0-9_-]{22}$/);
    const digest = createHash('sha256')
      .update(OPERATOR_SECRET)
      .digest('base64url');
    expect(operatorDevice).not.toContain(digest.slice(0, 16));
    const again = await firstRecord(
      await app.request(
        frames,
        { headers: { Authorization: `Bearer ${OPERATOR_SECRET}` } },
        REMOTE,
      ),
    );
    expect(again.kind === 'state' && again.state.viewer?.device).toBe(
      operatorDevice,
    );

    const phone = await app.request(
      frames,
      { headers: { Authorization: `Bearer ${device.credential}` } },
      REMOTE,
    );
    expect(phone.status).toBe(200);
    const phoneState = await firstRecord(phone);
    expect(phoneState).toMatchObject({
      kind: 'state',
      state: { viewer: { device: `device:${device.device.id}` } },
    });
    // Two clients are two devices, so "you" is decided per client.
    expect(
      phoneState.kind === 'state' &&
        operatorState.kind === 'state' &&
        phoneState.state.viewer?.device !== operatorState.state.viewer?.device,
    ).toBe(true);
    await registry.dispose();
  });

  test('the internal MCP token and a delegation-kind device are refused (S1)', async () => {
    const { app, result, delegation } = await setup();
    const registry = result.liveSurfaceRegistry!;
    const producer = new SyntheticLiveSurfaceProducer(SURFACE);
    registry.register(producer, { authorize: () => true });
    const base = `/api/live-surfaces/${encodeURIComponent(SURFACE)}`;
    const input = JSON.stringify({
      epoch: 0,
      events: [{ kind: 'pointer', type: 'move', x: 1, y: 1 }],
    });

    const internal = await app.request(
      `${base}/input`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_PROXY_CALLER_HEADER]: 'local',
        },
        body: input,
      },
      LOOPBACK,
    );
    // #2377 slice A: no station-control tool reaches this route, so the
    // station-control authority guard refuses the internal token before the
    // route's own `principal-unresolved` refusal can run.
    expect(internal.status).toBe(403);
    expect(await internal.json()).toMatchObject({
      success: false,
      code: 'station_control_route_unmapped',
    });

    const asStation = () =>
      app.request(
        `${base}/input`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${delegation.credential}`,
          },
          body: input,
        },
        REMOTE,
      );
    const stoppedAtGate = await asStation();
    expect(stoppedAtGate.status).toBe(403);
    expect(await stoppedAtGate.json()).toMatchObject({
      code: STATION_CONNECTION_REFUSED_CODE,
    });
    expect(producer.dispatched).toEqual([]);
    stationGate.open = true;
    const delegated = await asStation();
    expect(delegated.status).toBe(403);
    expect(await delegated.json()).toEqual({
      success: false,
      code: 'principal-unresolved',
    });
    expect(producer.dispatched).toEqual([]);
    expect(registry.get(SURFACE)!.lease.snapshot()).toMatchObject({
      holder: null,
    });
    await registry.dispose();
  });

  test("a keep-alive from the internal MCP token or a delegation device is refused, and the person's hold is untouched", async () => {
    const { app, result, delegation } = await setup();
    const registry = result.liveSurfaceRegistry!;
    registry.register(new SyntheticLiveSurfaceProducer(SURFACE), {
      authorize: () => true,
    });
    const lease = `/api/live-surfaces/${encodeURIComponent(SURFACE)}/lease`;
    const claimed = await app.request(
      lease,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${OPERATOR_SECRET}`,
        },
        body: JSON.stringify({ action: 'claim' }),
      },
      REMOTE,
    );
    expect(claimed.status).toBe(200);
    const held = registry.get(SURFACE)!.lease.snapshot();
    const keepAlive = JSON.stringify({
      action: 'keep-alive',
      epoch: held.epoch,
    });

    const internal = await app.request(
      lease,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_PROXY_CALLER_HEADER]: 'local',
        },
        body: keepAlive,
      },
      LOOPBACK,
    );
    expect(internal.status).toBe(403);
    const asStation = () =>
      app.request(
        lease,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${delegation.credential}`,
          },
          body: keepAlive,
        },
        REMOTE,
      );
    const stoppedAtGate = await asStation();
    expect(stoppedAtGate.status).toBe(403);
    expect(await stoppedAtGate.json()).toMatchObject({
      code: STATION_CONNECTION_REFUSED_CODE,
    });
    stationGate.open = true;
    const delegated = await asStation();
    expect(delegated.status).toBe(403);
    expect(await delegated.json()).toEqual({
      success: false,
      code: 'principal-unresolved',
    });
    // Neither moved the person's hold.
    expect(registry.get(SURFACE)!.lease.snapshot()).toMatchObject({
      holder: held.holder,
      expiresAt: held.expiresAt,
    });
    await registry.dispose();
  });

  test('a browser surface judges the REQUEST: operator by credential, a paired admin by membership through the captured principal (#90)', async () => {
    // Membership that, like the real service, first resolves the caller from
    // the request (`authority.current()`), which reads the request principal
    // the /api/live-surfaces middleware captured. Whoever it resolves is an
    // admin of `alpha` here; what is under test is whether it CAN resolve.
    const resolved: string[] = [];
    const projectMembership = deepStub({
      readableProjectAdmissions: async (authority: {
        current(): Promise<{ principal: { id: string } }>;
      }) => {
        const actor = await authority.current();
        resolved.push(actor.principal.id);
        return [
          {
            scope: { localProjectId: 'alpha' },
            member: {
              status: 'active',
              role: 'admin',
              principal: { id: actor.principal.id },
            },
          },
        ];
      },
    });
    const { app, result, device } = await setup({ projectMembership });
    const authorizeProject = result.browserProjectAuthorizer!;
    expect(authorizeProject).toBeDefined();
    const actors: Array<{ kind: string } | undefined> = [];
    const recordingAuthorizer: typeof authorizeProject = async (...args) => {
      const actor = await authorizeProject(args[0], args[1], args[2]);
      actors.push(actor);
      return actor;
    };
    result.liveSurfaceRegistry!.register(
      new SyntheticLiveSurfaceProducer(SURFACE),
      {
        // The browser binder's REAL decision over the composition's REAL
        // Project authorizer. The session is in the caller's own profile
        // (keyed by the live-surface principal), so what decides is whether
        // the caller has Project standing at all.
        authorize: (principal, _surface, action, context) =>
          authorizeBrowserSurfaceAction(
            recordingAuthorizer,
            { projectId: 'alpha', principalKey: `principal:${principal}` },
            principal,
            action,
            context,
          ),
      },
    );
    const lease = `/api/live-surfaces/${encodeURIComponent(SURFACE)}/lease`;
    const operator = await app.request(
      lease,
      { headers: { Authorization: `Bearer ${OPERATOR_SECRET}` } },
      REMOTE,
    );
    expect(operator.status).toBe(200);
    expect(actors.at(-1)).toEqual({ kind: 'operator' });
    // A paired device is NOT the operator (no operator credential, not home
    // possession), but resolves through membership — which needs the
    // principal the middleware captured for this request.
    const phone = await app.request(
      lease,
      { headers: { Authorization: `Bearer ${device.credential}` } },
      REMOTE,
    );
    expect(phone.status).toBe(200);
    expect(actors.at(-1)).toMatchObject({ kind: 'project-admin' });
    expect(resolved).toHaveLength(1);
    await result.liveSurfaceRegistry!.dispose();
    await result.browserService?.shutdown();
  });

  test('a read-only paired credential is refused by the pairing scope', async () => {
    const { app, result, readOnly } = await setup();
    result.liveSurfaceRegistry!.register(
      new SyntheticLiveSurfaceProducer(SURFACE),
      { authorize: () => true },
    );
    // Sanity: the family requires more than the read-only preset grants.
    expect(pairingScopePresetString('read-only')).not.toContain(
      'terminal:operate',
    );
    const response = await app.request(
      `/api/live-surfaces/${encodeURIComponent(SURFACE)}/lease`,
      { headers: { Authorization: `Bearer ${readOnly.credential}` } },
      REMOTE,
    );
    expect(response.status).toBe(403);
  });

  test('on a hosted tenant runtime the routes are not mounted at all', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'station-live-surface-hosted-'));
    directories.push(homeDir);
    const registryPath = join(homeDir, 'tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
      }),
    );
    process.env[REGISTRY_ENV] = registryPath;
    const { app, result } = await setup();
    expect(result.liveSurfaceRegistry).toBeUndefined();
    expect(
      app.routes.filter((route) => route.path.startsWith('/api/live-surfaces')),
    ).toEqual([]);
  });
});
