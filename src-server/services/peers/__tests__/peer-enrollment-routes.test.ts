import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import {
  CLIENT_PROTOCOL_HEADER,
  type DevicePairingAccessRequestResponse,
  type DevicePairingBearerExchangeResponse,
  type PeerEnrollment,
  STATION_COMPAT_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import { Hono } from 'hono';
import { afterEach, describe, expect, test } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createConsentNativeRoutes } from '../../../routes/consent/consent-native-routes.js';
import { createPeerCredentialRoutes } from '../../../routes/environments/peer-credential-routes.js';
import { PeerEnrollmentReview } from '../../../routes/environments/peer-enrollment-review.js';
import { configureRuntimeHttp } from '../../../runtime/bootstrap/runtime-http.js';
import { createConsentApp } from '../../../runtime/consent/consent-listener.js';
import {
  configureDevicePairingHostRoutes,
  configureDevicePairingPublicRoutes,
} from '../../../runtime/routes/runtime-routes.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  isRuntimeRequestPrincipalCurrent,
} from '../../../security/runtime-request-security.js';
import { createLogger } from '../../../utils/logger.js';
import { ConsentChannelService } from '../../consent/consent-channel.js';
import type { EventBus } from '../../orchestration/event-bus.js';
import { DevicePairingService } from '../../ssh/device-pairing-service.js';
import {
  EnvironmentSecurityService,
  HOST_STATION_COMPATIBILITY,
} from '../../ssh/environment-security-service.js';
import {
  PeerCredentialStore,
  type PeerCredentialStoreOptions,
} from '../peer-credential-store.js';
import { PeerEnrollmentService } from '../peer-enrollment-service.js';

const makeTempDir = trackTempDirs();
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const readEnrollment = (response: Response) =>
  readJson<{ success: true; data: PeerEnrollment }>(response);
const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

async function stations(storeOptions?: PeerCredentialStoreOptions) {
  const localHome = makeTempDir('station-peer-local-');
  const remoteHome = makeTempDir('station-peer-receiver-');
  mkdirSync(join(remoteHome, 'security'), { mode: 0o700 });
  const environmentId = randomUUID();
  let receiverNow = Date.now();
  const pairing = new DevicePairingService({
    homeDir: remoteHome,
    environmentId,
    now: () => receiverNow,
  });
  const [
    { createVoltAgentApp },
    { AgentRegistry, WorkflowRegistry, TriggerRegistry },
  ] = await Promise.all([
    import('@voltagent/server-hono'),
    import('@voltagent/core'),
  ]);
  const { app: receiver } = await createVoltAgentApp(
    {
      agentRegistry: AgentRegistry.getInstance(),
      workflowRegistry: WorkflowRegistry.getInstance(),
      triggerRegistry: TriggerRegistry.getInstance(),
    },
    { cors: false, configureFullApp: () => {} },
  );
  let exchangeMode: 'normal' | 'lost-response' | 'wrong-kind' | 'wrong-scope' =
    'normal';
  let redirectHandshake = false;
  let oversizedProof = false;
  let afterHandshake: (() => void) | undefined;
  let redirectFollowed = false;
  let exchangeCount = 0;
  let accessRequestRefusal: { status: number; body: unknown } | undefined;
  const observedProtocols: Array<{
    path: string;
    protocol: string | undefined;
  }> = [];
  receiver.use('*', async (c, next) => {
    if (c.req.path.startsWith('/.well-known/station/v1/pairing/'))
      observedProtocols.push({
        path: c.req.path,
        protocol: c.req.header(CLIENT_PROTOCOL_HEADER),
      });
    if (redirectHandshake && c.req.path === '/.well-known/station/v1')
      return c.redirect('/redirect-target', 302);
    if (c.req.path === '/redirect-target') {
      redirectFollowed = true;
      return c.json({});
    }
    const accessRequest =
      c.req.path === '/.well-known/station/v1/pairing/access-request';
    const exchange = c.req.path === '/.well-known/station/v1/pairing/exchange';
    if (accessRequest && accessRequestRefusal)
      return Response.json(accessRequestRefusal.body, {
        status: accessRequestRefusal.status,
      });
    if (exchange) exchangeCount += 1;
    await next();
    if (c.req.path === '/.well-known/station/v1') afterHandshake?.();
    if (accessRequest && oversizedProof && c.res.status === 202) {
      const body = await readJson<DevicePairingAccessRequestResponse>(c.res);
      body.proof = '';
      const baseBytes = Buffer.byteLength(JSON.stringify(body));
      body.proof = 'P'.repeat(16_384 - baseBytes - 1);
      c.res = Response.json(body, { status: 202 });
    }
    if (!exchange || exchangeMode === 'normal' || c.res.status !== 200) return;
    if (exchangeMode === 'lost-response') {
      c.res = new Response('truncated', { status: 200 });
      return;
    }
    const body = await readJson<DevicePairingBearerExchangeResponse>(c.res);
    if (exchangeMode === 'wrong-kind') body.device.kind = 'device';
    if (exchangeMode === 'wrong-scope')
      body.device.scope += ' terminal:operate';
    c.res = Response.json(body);
  });
  receiver.get('/.well-known/station/v1', (c) =>
    c.json({
      schemaVersion: 1,
      environmentId,
      authentication: { scheme: 'bearer', protocolVersion: 1 },
      transports: { http: 1, sse: 1, websocket: 1 },
      compatibility: HOST_STATION_COMPATIBILITY,
      capabilities: { accessRequestMatchNumberV1: true },
    }),
  );
  configureDevicePairingPublicRoutes(receiver, pairing);
  const verifyOperator = (credential: string) => credential === 'operator';
  configureRuntimeHttp({
    app: receiver as never,
    logger: createLogger({ name: 'peer-enrollment-fixture' }),
    eventBus: { emit() {} } as unknown as EventBus,
    security: {
      verifyCredential: verifyOperator,
      recognizeCredential: verifyOperator,
      resolveCredentialAuthority: (credential) =>
        verifyOperator(credential) ? 'operator-credential' : undefined,
      resolveGrantedScope: (credential) =>
        verifyOperator(credential) ? 'access:manage' : undefined,
    },
  });
  const operatorCurrent = (request: Request) => {
    const actor = getRuntimeAuthenticatedRequestPrincipal(request);
    return (
      actor?.authority === 'operator-credential' &&
      verifyOperator(actor.credential)
    );
  };
  configureDevicePairingHostRoutes(receiver, pairing, {
    isRequestPrincipalCurrent: operatorCurrent,
    isApprovalCurrent: operatorCurrent,
    verifyOperatorCredential: verifyOperator,
    mayDenyPairingRequest: operatorCurrent,
  });
  const server = serve({
    fetch: receiver.fetch,
    hostname: '127.0.0.1',
    port: 0,
  });
  cleanups.push(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  await new Promise<void>((resolve) =>
    server.listening ? resolve() : server.once('listening', resolve),
  );
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing receiver port');
  const apiBase = `http://127.0.0.1:${address.port}`;
  const store = new PeerCredentialStore(localHome, storeOptions);
  let authorized = true;
  const service = new PeerEnrollmentService(store, 'Kontour', localHome);
  const local = createPeerCredentialRoutes(
    store,
    undefined,
    () => authorized,
    service,
  );
  const input = { id: randomUUID(), apiBase, environmentId, label: 'Receiver' };
  const start = () => local.request('/enrollments', json(input));
  const complete = () =>
    local.request(`/enrollments/${input.id}/complete`, { method: 'POST' });
  const confirm = (body: { matchNumber?: string }) =>
    receiver.request(
      `/api/pairing/requests/${pairing.listRequests()[0].requestId}/confirm`,
      {
        ...json(body),
        headers: {
          'Content-Type': 'application/json',
          authorization: 'Bearer operator',
        },
      },
    );
  const approve = async () => {
    const { data } = await readEnrollment(
      await local.request(`/enrollments/${input.id}`),
    );
    return confirm({ matchNumber: data.matchNumber });
  };
  return {
    local,
    receiver,
    pairing,
    store,
    service,
    localHome,
    input,
    start,
    complete,
    confirm,
    approve,
    refuseAccessRequest: (status: number, body: unknown) => {
      accessRequestRefusal = { status, body };
    },
    setExchangeMode: (mode: typeof exchangeMode) => {
      exchangeMode = mode;
    },
    expireReceiver: () => {
      receiverNow += 20 * 60_000;
    },
    afterHandshake: (callback: () => void) => {
      afterHandshake = callback;
    },
    returnOversizedProof: () => {
      oversizedProof = true;
    },
    redirectReceiver: () => {
      redirectHandshake = true;
    },
    redirectWasFollowed: () => redirectFollowed,
    exchangeCount: () => exchangeCount,
    observedProtocols: () => observedProtocols,
    revokeLocal: () => {
      authorized = false;
    },
    restoreLocal: () => {
      authorized = true;
    },
  };
}

async function localSender(
  mintKind: 'ui-bootstrap' | 'local-grant' = 'ui-bootstrap',
) {
  const h = await stations();
  const security = new EnvironmentSecurityService({ homeDir: h.localHome });
  await security.initialize();
  const mint = (kind?: typeof mintKind) =>
    security.devicePairing.mintDeviceSession({
      endpoint: 'http://localhost:48101',
      deviceName: randomUUID(),
      ...(kind
        ? ({ locality: 'home-possession', mintKind: kind } as const)
        : {}),
    });
  const owner = mint(mintKind);
  const channel = new ConsentChannelService();
  channel.markListening(48102);
  let enabled = true;
  const review = new PeerEnrollmentReview(
    {
      select: (branches) =>
        enabled ? branches.enabled() : branches.disabled(),
    },
    channel,
    security,
    'Studio',
  );
  const app = new Hono();
  configureRuntimeHttp({
    app: app as never,
    logger: createLogger({ name: 'sender-review' }),
    eventBus: { emit() {} } as unknown as EventBus,
    security: {
      verifyCredential: (credential, request) =>
        request
          ? security.authorizeCredential(credential, request)
          : security.verifyCredential(credential),
      recognizeCredential: (credential) =>
        security.verifyCredential(credential),
      resolveGrantedScope: (credential) =>
        security.resolveGrantedScope(credential),
      resolveCredentialAuthority: (credential) =>
        security.identifyDevice(credential) ? 'device-credential' : undefined,
      resolveCredentialDeviceId: (credential) =>
        security.identifyDevice(credential)?.id,
      resolveCredentialDeviceKind: (credential) =>
        security.identifyDevice(credential)?.kind === 'device'
          ? 'device'
          : undefined,
      resolveCredentialLocality: (credential) =>
        security.credentialLocality(credential),
      resolveCredentialMintKind: (credential) =>
        security.credentialMintKind(credential),
    },
  });
  app.route(
    '/api/environments/peers',
    createPeerCredentialRoutes(
      h.store,
      undefined,
      (request) => isRuntimeRequestPrincipalCurrent(request, security),
      h.service,
      undefined,
      review,
    ),
  );
  app.route(
    '/api/consent',
    createConsentNativeRoutes({ consentChannel: channel }),
  );
  const consent = createConsentApp({ channel, credentials: security });
  const nativeEligibility = () =>
    app.request('http://localhost:48101/api/consent/native-eligibility', {
      headers: {
        host: 'localhost:48101',
        authorization: `Bearer ${owner.credential}`,
      },
    });
  const native = (path: string, body: unknown) =>
    app.request(`http://localhost:48101/api/consent/requests/${path}`, {
      ...json(body),
      headers: {
        'content-type': 'application/json',
        host: 'localhost:48101',
        authorization: `Bearer ${owner.credential}`,
      },
    });
  const send = (
    path: string,
    init: RequestInit = {},
    credential = owner.credential,
  ) =>
    app.request(`http://localhost:48101/api/environments/peers${path}`, {
      ...init,
      headers: {
        ...init.headers,
        host: 'localhost:48101',
        authorization: `Bearer ${credential}`,
      },
    });
  const start = () => send('/enrollments', json(h.input));
  const path = `/enrollments/${h.input.id}`;
  return {
    ...h,
    send,
    consent,
    native,
    nativeEligibility,
    path,
    mint,
    start,
    channel,
    owner,
    disable: () => {
      enabled = false;
    },
    revoke: () =>
      security.devicePairing.revokeDevice(
        owner.device.id,
        'operator-credential',
      ),
  };
}

const reviewHeaders = {
  host: 'localhost:48102',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-dest': 'document',
};

async function readReviewNonce(page: Response, expected: string) {
  expect(page.status).toBe(200);
  const html = await page.text();
  expect(html).toContain(expected);
  const match = html.match(/name="nonce" value="([^"]+)"/);
  if (!match) throw new Error('Missing review nonce');
  return match[1];
}

function submitReview(
  consent: ReturnType<typeof createConsentApp>,
  path: string,
  cookie: string,
  nonce: string,
  decision: 'approve' | 'deny',
) {
  return consent.request(`${path}/decide`, {
    method: 'POST',
    headers: {
      ...reviewHeaders,
      cookie,
      origin: 'http://localhost:48102',
      'sec-fetch-site': 'same-origin',
      'sec-fetch-user': '?1',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ nonce, decision }).toString(),
  });
}

describe('one-time review on the sending Station', () => {
  test('two browser tabs review independent task requests alongside an unrelated consent', async () => {
    // @ts-expect-error The installed jsdom package has no declarations.
    const { CookieJar } = await import('jsdom');
    const jar = new CookieJar();
    const h = await localSender();
    const sender = 'http://localhost:48101/api/environments/peers/enrollments';
    const startReview = async (input: typeof h.input) => {
      const response = await h.send('/enrollments', json(input));
      expect(response.status).toBe(201);
      const { data } = await readEnrollment(response);
      const url = data.ownerReview!.reviewUrl!;
      const header = response.headers.get('set-cookie')!;
      expect(header.split('; ')).toContain(`Path=${new URL(url).pathname}`);
      jar.setCookieSync(header, sender);
      return url;
    };
    const first = await startReview(h.input);
    const secondInput = {
      ...h.input,
      id: randomUUID(),
      label: 'Other Station',
      environmentId: randomUUID(),
      apiBase: 'https://other.example.test',
    };
    const second = await startReview(secondInput);
    const otherConsent = `station-consent=${'a'.repeat(43)}`;
    jar.setCookieSync(
      `${otherConsent}; Path=/consent; HttpOnly; SameSite=Strict`,
      sender,
    );
    expect(
      jar.getCookieStringSync('http://localhost:48102/consent/unrelated'),
    ).toBe(otherConsent);
    const review = (
      url: string,
      cookie: string = jar.getCookieStringSync(url),
    ) => h.consent.request(url, { headers: { ...reviewHeaders, cookie } });
    expect((await review(first, jar.getCookieStringSync(second))).status).toBe(
      403,
    );
    const firstNonce = await readReviewNonce(
      await review(first),
      h.input.label,
    );
    const secondNonce = await readReviewNonce(
      await review(second),
      secondInput.label,
    );
    const decide = (url: string, nonce: string, decision: 'approve' | 'deny') =>
      submitReview(
        h.consent,
        url,
        jar.getCookieStringSync(`${url}/decide`),
        nonce,
        decision,
      );
    expect((await decide(second, secondNonce, 'deny')).status).toBe(200);
    expect((await decide(first, firstNonce, 'approve')).status).toBe(200);
    expect((await readEnrollment(await h.send(h.path))).data.status).toBe(
      'pending',
    );
    expect(
      (await readEnrollment(await h.send(`/enrollments/${secondInput.id}`)))
        .data.status,
    ).toBe('cancelled');
    expect(h.pairing.listRequests()).toHaveLength(1);
    expect(h.store.list()).toEqual([]);
  });

  test.each(['ui-bootstrap', 'local-grant'] as const)(
    '%s requires the matching review surface and independent receiver approval',
    async (kind) => {
      const h = await localSender(kind);
      const { store, tenantId } = h.channel;
      const browser = kind === 'ui-bootstrap';
      if (!browser) h.channel.markUnavailable('no browser listener');
      expect(await (await h.nativeEligibility()).json()).toMatchObject({
        eligible: !browser,
      });
      expect(await (await h.send('/enrollments')).json()).toMatchObject({
        data: { canEnroll: true },
      });
      const response = await h.start();
      expect(response.status).toBe(201);
      const { data } = await readEnrollment(response);
      expect(data.status).toBe('awaiting-owner');
      const id = data.ownerReview!.id;
      const via = browser ? 'consent-session' : 'native-host';
      if (browser) {
        const cookie = response.headers.get('set-cookie')!;
        expect(cookie).toContain('HttpOnly');
        expect(cookie).toContain('SameSite=Strict');
        expect(
          store.verifyDecisionSession(
            tenantId,
            id,
            cookie.split(';')[0].split('=')[1],
          ),
        ).toBe(true);
        expect(data.ownerReview?.reviewUrl).toBe(
          `http://localhost:48102/consent/${id}`,
        );
      } else {
        expect(response.headers.get('set-cookie')).toBeNull();
        expect(data.ownerReview?.reviewUrl).toBeNull();
      }
      expect(await readEnrollment(await h.start())).toEqual({
        success: true,
        data,
      });
      expect(
        (await h.send('/enrollments', json({ ...h.input, label: 'Another' })))
          .status,
      ).toBe(400);
      expect(store.renderReview(tenantId, id, 'device-consent-scope').ok).toBe(
        false,
      );
      expect(
        store.renderReview(
          tenantId,
          id,
          browser ? 'native-host' : 'consent-session',
        ).ok,
      ).toBe(false);
      expect(
        (
          await readEnrollment(
            await h.send(`${h.path}/complete`, { method: 'POST' }),
          )
        ).data,
      ).toEqual(data);
      expect(h.pairing.listRequests()).toEqual([]);
      let nonce: string;
      if (browser) {
        const headers = reviewHeaders;
        const path = `/consent/${id}`;
        expect((await h.consent.request(path, { headers })).status).toBe(403);
        const cookie = response.headers.get('set-cookie')!.split(';')[0];
        const page = await h.consent.request(path, {
          headers: { ...headers, cookie },
        });
        nonce = await readReviewNonce(page, h.input.apiBase);
        const decision = await submitReview(
          h.consent,
          path,
          cookie,
          nonce,
          'approve',
        );
        expect(decision.status).toBe(200);
      } else {
        const response = await h.native(`${id}/native-review`, {});
        expect(response.status).toBe(200);
        const { review } = await readJson<{
          review: {
            nonce: string;
            description: { items: { detail: string }[] };
          };
        }>(response);
        expect(review.description.items.map((item) => item.detail)).toContain(
          h.input.apiBase,
        );
        nonce = review.nonce;
        expect(
          (
            await h.native(`${id}/native-decide`, {
              decision: 'approve',
              nonce,
            })
          ).status,
        ).toBe(200);
      }
      expect(
        (await store.decide(tenantId, id, 'approved', nonce, via)).ok,
      ).toBe(false);
      const pending = (await readEnrollment(await h.send(h.path))).data;
      expect(pending.status).toBe('pending');
      expect(pending.matchNumber).toMatch(/^\d{6}$/);
      expect(h.store.list()).toEqual([]);
      const other = h.mint(kind);
      for (const [path, method] of [
        [h.path, 'GET'],
        [h.path, 'DELETE'],
        [`${h.path}/complete`, 'POST'],
      ])
        expect((await h.send(path, { method }, other.credential)).status).toBe(
          403,
        );
      expect(
        (await h.confirm({ matchNumber: pending.matchNumber })).status,
      ).toBe(200);
      const complete = await h.send(`${h.path}/complete`, { method: 'POST' });
      expect((await readEnrollment(complete)).data.status).toBe('connected');
      expect(h.store.list()).toHaveLength(1);
      expect(
        (await h.send(`/${h.input.environmentId}`, { method: 'DELETE' }))
          .status,
      ).toBe(403);
      expect((await h.send('', json({}))).status).toBe(403);
    },
  );

  test.each(['revoke', 'disable', 'cancel'] as const)(
    '%s stops a pending approval before the receiver is contacted',
    async (action) => {
      const h = await localSender();
      const { store, tenantId } = h.channel;
      const { data } = await readEnrollment(await h.start());
      const id = data.ownerReview!.id;
      const review = store.renderReview(tenantId, id, 'consent-session');
      if (!review.ok) throw new Error(review.reason);
      if (action === 'cancel')
        expect((await h.send(h.path, { method: 'DELETE' })).status).toBe(200);
      else h[action]();
      expect(
        (
          await store.decide(
            tenantId,
            id,
            'approved',
            review.nonce,
            'consent-session',
          )
        ).ok,
      ).toBe(false);
      expect(h.pairing.listRequests()).toEqual([]);
      expect(h.store.list()).toEqual([]);
    },
  );

  test('a browser cannot fall back to native approval when the review listener is down', async () => {
    const h = await localSender();
    h.channel.markUnavailable('no browser listener');
    expect(await (await h.send('/enrollments')).json()).toMatchObject({
      data: { canEnroll: false },
    });
    expect((await h.start()).status).toBe(400);
    expect(h.pairing.listRequests()).toEqual([]);
    expect(h.store.list()).toEqual([]);
  });

  test('refuses ordinary devices, unreviewed operator ids and disabled previews', async () => {
    const h = await localSender();
    const ordinary = h.mint();
    expect(
      (await h.send('/enrollments', json(h.input), ordinary.credential)).status,
    ).toBe(403);
    await h.service.start(h.input, () => true);
    expect((await h.send(h.path)).status).toBe(403);
    expect(
      (await h.send(`${h.path}/complete`, { method: 'POST' })).status,
    ).toBe(403);
    h.disable();
    for (const response of [await h.send('/enrollments'), await h.start()]) {
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({
        code: 'feature_preview_disabled',
      });
    }
    expect(h.store.list()).toEqual([]);
  });
});

describe('server-owned peer enrollment through Station routes', () => {
  test('independent receiver approval publishes a delegation credential without exposing it; exact-id retries reconcile', async () => {
    const h = await stations();
    const started = await h.start();
    expect(started.status).toBe(201);
    const startBody = await readEnrollment(started);
    expect(startBody.data.status).toBe('pending');
    expect(started.headers.get('cache-control')).toBe('no-store');
    expect(startBody.data.matchNumber).toMatch(/^[0-9]{6}$/);
    const pendingRead = await h.local.request(`/enrollments/${h.input.id}`);
    expect(pendingRead.headers.get('cache-control')).toBe('no-store');
    expect(await readEnrollment(pendingRead)).toEqual(startBody);
    expect(startBody.data).not.toHaveProperty('proof');
    expect(startBody.data).not.toHaveProperty('credential');
    const missing = await h.confirm({});
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({
      error: 'match_number_required',
    });
    expect(h.store.list()).toEqual([]);
    expect(h.pairing.listRequests()).toMatchObject([
      {
        deviceName: 'Kontour',
        kind: 'delegation',
        scope: 'orchestration:read orchestration:operate',
      },
    ]);
    expect((await readEnrollment(await h.start())).data.id).toBe(h.input.id);
    expect(h.pairing.listRequests()).toHaveLength(1);
    expect((await readEnrollment(await h.complete())).data.status).toBe(
      'pending',
    );
    expect((await h.approve()).status).toBe(200);
    const responses = await Promise.all([h.complete(), h.complete()]);
    for (const response of responses) {
      const { data } = await readEnrollment(response);
      expect(data.status).toBe('connected');
      expect(data).not.toHaveProperty('matchNumber');
    }
    expect(h.store.list()).toMatchObject([
      {
        environmentId: h.input.environmentId,
        apiBase: h.input.apiBase,
        scope: 'orchestration:read orchestration:operate',
      },
    ]);
    expect(h.observedProtocols()).toEqual(
      expect.arrayContaining([
        {
          path: '/.well-known/station/v1/pairing/access-request',
          protocol: String(STATION_COMPAT_PROTOCOL_VERSION),
        },
        {
          path: '/.well-known/station/v1/pairing/exchange',
          protocol: String(STATION_COMPAT_PROTOCOL_VERSION),
        },
      ]),
    );
    expect(h.pairing.listDevices()).toHaveLength(1);
    const credential = h.store.get(h.input.environmentId)?.credential;
    expect(credential).toBeTruthy();
    expect(h.pairing.verifyCredential(credential!)).toBe(true);
    const cancelledConnected = await h.local.request(
      `/enrollments/${h.input.id}`,
      { method: 'DELETE' },
    );
    expect(cancelledConnected.status).toBe(400);
    expect(h.store.list()).toHaveLength(1);
    expect((await h.service.get(h.input.id, () => true)).status).toBe(
      'connected',
    );
    const read = await h.local.request(`/enrollments/${h.input.id}`);
    const text = await read.text();
    expect(text).not.toContain(credential!);
    expect(text).not.toContain('proof');
    expect(text).not.toContain('offerId');
    const restarted = new PeerEnrollmentService(
      h.store,
      'Kontour',
      h.localHome,
    );
    expect((await restarted.get(h.input.id, () => true)).status).toBe(
      'connected',
    );
    expect(
      readFileSync(
        join(h.localHome, 'security', 'peer-enrollments', `${h.input.id}.json`),
        'utf8',
      ),
    ).not.toContain(credential!);
  });

  test('recognizes the sending Station by identity before requesting a grant', async () => {
    const h = await stations();
    const service = new PeerEnrollmentService(
      h.store,
      'Sender',
      h.localHome,
      undefined,
      async () => h.input.environmentId,
    );
    const result = await service.start(h.input, () => true);
    expect(result.status).toBe('failed');
    expect(result.error).toContain('sending Station');
    expect(h.pairing.listRequests()).toEqual([]);
    expect(h.store.list()).toEqual([]);
  });

  test('task setup preserves a transfer-only connection at a second address without claiming task access', async () => {
    const h = await stations();
    const original = await h.store.upsert({
      environmentId: h.input.environmentId,
      apiBase: 'https://studio.example.test',
      credential: 'existing-fixture-grant',
      scope: 'home:transfer',
    });
    const result = (await readEnrollment(await h.start())).data;
    expect(result.status).toBe('failed');
    expect(result.error).toContain('already saved');
    expect(result.error).not.toMatch(/task connection/i);
    expect((await readEnrollment(await h.start())).data).toEqual(result);
    expect(h.pairing.listRequests()).toEqual([]);
    expect(h.store.list()).toEqual([original]);
  });

  test('a concurrent save during enrollment wins without overwriting its grant or replaying exchange', async () => {
    let saveFirst: () => Promise<void>;
    const h = await stations({
      acquireMutationLock: async () => {
        await saveFirst();
        return () => {};
      },
    });
    const other = new PeerCredentialStore(h.localHome);
    saveFirst = async () => {
      await other.upsert({
        environmentId: h.input.environmentId,
        apiBase: 'https://studio.example.test',
        credential: 'concurrent-fixture-grant',
        scope: 'orchestration:read',
      });
    };
    await h.start();
    expect((await h.approve()).status).toBe(200);
    const result = (await readEnrollment(await h.complete())).data;
    expect(result.status).toBe('failed');
    expect(result.error).toContain('revoke any unused grant');
    expect(result.error).not.toMatch(/task connection/i);
    expect((await readEnrollment(await h.complete())).data).toEqual(result);
    expect(h.store.get(h.input.environmentId)?.credential).toBe(
      'concurrent-fixture-grant',
    );
    expect(h.exchangeCount()).toBe(1);
    expect(h.pairing.listDevices()).toHaveLength(1);
  });

  test('a wrong delegation number clears the sender’s receipt without issuing a grant', async () => {
    const h = await stations();
    const { data } = await readEnrollment(await h.start());
    expect(data.matchNumber).toMatch(/^[0-9]{6}$/);
    const wrong = data.matchNumber === '000000' ? '000001' : '000000';
    const mismatch = await h.confirm({ matchNumber: wrong });
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toMatchObject({
      error: 'match_number_mismatch',
    });
    const { data: result } = await readEnrollment(await h.complete());
    expect(result.status).toBe('mismatch');
    expect(result).not.toHaveProperty('matchNumber');
    expect(h.store.list()).toEqual([]);
    expect(h.pairing.listDevices()).toEqual([]);
  });

  // Names the receiver's own address (the Origin it refused) and both remedies.
  const originRefusal = (apiBase: string) =>
    `Receiver does not trust its own address ${apiBase}; on the receiver, add ${apiBase} to ALLOWED_ORIGINS (or --allowed-origin) and restart, or update it to a Station that trusts its own Tailscale Serve address (Funnel off, nothing else served there), then start a new peer request`;
  test.each<{
    name: string;
    status: number;
    body: unknown;
    guidance: string | ((apiBase: string) => string);
  }>([
    {
      name: 'nested origin refusal',
      status: 403,
      body: {
        error: { code: 'origin_forbidden', message: '/private/receiver' },
      },
      guidance: originRefusal,
    },
    {
      name: 'flat origin refusal',
      status: 403,
      body: { error: 'origin_forbidden' },
      guidance: originRefusal,
    },
    {
      name: 'rate limit',
      status: 429,
      body: { error: 'rate_limited' },
      guidance:
        'Receiver is limiting pairing requests; wait before starting a new peer request',
    },
    {
      name: 'unsupported client protocol',
      status: 426,
      body: { error: { code: 'client_protocol_unsupported' } },
      guidance:
        'Receiver requires a newer Station protocol; update this Station before starting a new peer request',
    },
    {
      name: 'unknown receiver error',
      status: 403,
      body: { error: { code: '/private/receiver', message: 'secret-proof' } },
      guidance: 'Receiver did not accept a peer request',
    },
    {
      name: 'origin code on an unrelated status',
      status: 500,
      body: { error: 'origin_forbidden' },
      guidance: 'Receiver did not accept a peer request',
    },
  ])(
    'explains $name without exposing receiver details',
    async ({ status, body, guidance }) => {
      const h = await stations();
      h.refuseAccessRequest(status, body);
      const response = await h.start();
      expect(response.status).toBe(201);
      const enrollment = (await readEnrollment(response)).data;
      const expected =
        typeof guidance === 'function' ? guidance(h.input.apiBase) : guidance;
      expect(enrollment.status).toBe('failed');
      expect(enrollment.error).toBe(expected);
      expect(h.pairing.listRequests()).toEqual([]);
      expect(h.store.list()).toEqual([]);
      expect((await h.service.get(h.input.id, () => true)).error).toBe(
        expected,
      );
    },
  );

  test('denial remains terminal and never installs a peer', async () => {
    const h = await stations();
    await h.start();
    const requestId = h.pairing.listRequests()[0].requestId;
    const denied = await h.receiver.request(
      `/api/pairing/requests/${requestId}`,
      { method: 'DELETE', headers: { authorization: 'Bearer operator' } },
    );
    expect(denied.status).toBe(200);
    expect((await readEnrollment(await h.complete())).data.status).toBe(
      'denied',
    );
    expect((await readEnrollment(await h.complete())).data.status).toBe(
      'denied',
    );
    expect(h.store.list()).toEqual([]);
  });

  test('local authority refusal performs no enrollment and mismatched identity performs no receiver request', async () => {
    const h = await stations();
    const mismatch = await h.local.request(
      '/enrollments',
      json({ ...h.input, environmentId: randomUUID() }),
    );
    expect((await readEnrollment(mismatch)).data.status).toBe(
      'identity-changed',
    );
    expect(h.pairing.listRequests()).toEqual([]);
    h.revokeLocal();
    const refused = await h.local.request(
      '/enrollments',
      json({ ...h.input, id: randomUUID() }),
    );
    expect(refused.status).toBe(403);
    expect(h.pairing.listRequests()).toEqual([]);
    expect(h.store.list()).toEqual([]);
  });

  test('lost authority under the publication lock retains the issued grant across restart without another exchange', async () => {
    let revoke: () => void = () => {};
    const h = await stations({
      acquireMutationLock: async () => {
        revoke();
        return () => {};
      },
    });
    revoke = h.revokeLocal;
    await h.start();
    expect((await h.approve()).status).toBe(200);
    expect((await h.complete()).status).toBe(403);
    expect(h.store.list()).toEqual([]);
    expect(h.pairing.listDevices()).toHaveLength(1);
    const restartedStore = new PeerCredentialStore(h.localHome);
    const restarted = new PeerEnrollmentService(
      restartedStore,
      'Kontour',
      h.localHome,
    );
    expect((await restarted.get(h.input.id, () => true)).status).toBe(
      'persistence-failed',
    );
    expect((await restarted.complete(h.input.id, () => true)).status).toBe(
      'connected',
    );
    expect(h.pairing.listDevices()).toHaveLength(1);
    expect(
      h.pairing.verifyCredential(
        restartedStore.get(h.input.environmentId)!.credential,
      ),
    ).toBe(true);
  });

  test('lost exchange response is retained as unknown across restart and never exchanges again', async () => {
    const h = await stations();
    await h.start();
    await h.approve();
    h.setExchangeMode('lost-response');
    expect((await readEnrollment(await h.complete())).data.status).toBe(
      'outcome-unknown',
    );
    expect(h.pairing.listDevices()).toHaveLength(1);
    const attempts = h.exchangeCount();
    const restarted = new PeerEnrollmentService(
      h.store,
      'Kontour',
      h.localHome,
    );
    expect((await restarted.complete(h.input.id, () => true)).status).toBe(
      'outcome-unknown',
    );
    expect(h.exchangeCount()).toBe(attempts);
    expect(h.store.list()).toEqual([]);
  });

  test.each(['wrong-kind', 'wrong-scope'] as const)(
    'refuses a receiver exchange with %s instead of the requested grant',
    async (mode) => {
      const h = await stations();
      await h.start();
      await h.approve();
      h.setExchangeMode(mode);
      expect((await readEnrollment(await h.complete())).data.status).toBe(
        'failed',
      );
      expect(h.store.list()).toEqual([]);
    },
  );

  test('remote expiry and local cancellation remain distinct and neither installs a peer', async () => {
    const expired = await stations();
    await expired.start();
    expired.expireReceiver();
    expect((await readEnrollment(await expired.complete())).data.status).toBe(
      'expired',
    );
    expect(expired.store.list()).toEqual([]);
    const cancelled = await stations();
    await cancelled.start();
    const response = await cancelled.local.request(
      `/enrollments/${cancelled.input.id}`,
      { method: 'DELETE' },
    );
    expect((await readEnrollment(response)).data.status).toBe('cancelled');
    expect((await readEnrollment(await cancelled.complete())).data.status).toBe(
      'cancelled',
    );
    expect(cancelled.pairing.listRequests()).toMatchObject([
      { status: 'pending' },
    ]);
    expect(cancelled.store.list()).toEqual([]);
  });

  test('does not follow a receiver redirect to a different route or start an access request', async () => {
    const h = await stations();
    h.redirectReceiver();
    expect((await readEnrollment(await h.start())).data.status).toBe(
      'outcome-unknown',
    );
    expect(h.redirectWasFollowed()).toBe(false);
    expect(h.pairing.listRequests()).toEqual([]);
  });

  test('a near-limit malicious proof is rejected without creating an unreadable private record', async () => {
    const h = await stations();
    h.returnOversizedProof();
    expect((await readEnrollment(await h.start())).data.status).toBe('failed');
    expect(h.pairing.listRequests()).toHaveLength(1);
    const raw = readFileSync(
      join(h.localHome, 'security', 'peer-enrollments', `${h.input.id}.json`),
      'utf8',
    );
    expect(Buffer.byteLength(raw)).toBeLessThan(16_384);
    const restarted = new PeerEnrollmentService(
      h.store,
      'Kontour',
      h.localHome,
    );
    expect((await restarted.get(h.input.id, () => true)).status).toBe('failed');
    expect((await restarted.complete(h.input.id, () => true)).status).toBe(
      'failed',
    );
    expect(h.exchangeCount()).toBe(0);
  });

  test('independent owners loading one pending record serialize the single-use remote exchange and observe terminal state', async () => {
    const h = await stations();
    await h.start();
    const other = new PeerEnrollmentService(
      new PeerCredentialStore(h.localHome),
      'Kontour',
      h.localHome,
    );
    await h.approve();
    const before = h.exchangeCount();
    const results = await Promise.all([
      h.service.complete(h.input.id, () => true),
      other.complete(h.input.id, () => true),
    ]);
    expect(results.map((result) => result.status)).toEqual([
      'connected',
      'connected',
    ]);
    expect(h.exchangeCount()).toBe(before + 1);
    expect(h.pairing.listDevices()).toHaveLength(1);
    await expect(other.cancel(h.input.id, () => true)).rejects.toThrow(
      'Remove the saved peer connection',
    );
    expect((await h.service.get(h.input.id, () => true)).status).toBe(
      'connected',
    );
    expect(h.store.list()).toHaveLength(1);
  });

  test('independent owners reserve the final capacity slot from current durable inventory', async () => {
    const h = await stations();
    for (let index = 0; index < 31; index += 1) {
      expect(
        (
          await h.service.start(
            { ...h.input, id: randomUUID(), environmentId: randomUUID() },
            () => true,
          )
        ).status,
      ).toBe('identity-changed');
    }
    const other = new PeerEnrollmentService(
      new PeerCredentialStore(h.localHome),
      'Kontour',
      h.localHome,
    );
    const intents = [
      { ...h.input, id: randomUUID() },
      { ...h.input, id: randomUUID() },
    ];
    const reserved = await Promise.allSettled([
      h.service.start(intents[0], () => true),
      other.start(intents[1], () => true),
    ]);
    expect(
      reserved.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      reserved.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    expect(h.pairing.listRequests()).toHaveLength(1);
    const restarted = new PeerEnrollmentService(
      h.store,
      'Kontour',
      h.localHome,
    );
    const accepted = reserved.find((result) => result.status === 'fulfilled');
    if (accepted?.status !== 'fulfilled')
      throw new Error('Missing successful reservation');
    expect((await restarted.get(accepted.value.id, () => true)).status).toBe(
      'pending',
    );
  });

  test('completion and cancellation from independent owners preserve one durable outcome', async () => {
    const h = await stations();
    await h.start();
    const other = new PeerEnrollmentService(
      new PeerCredentialStore(h.localHome),
      'Kontour',
      h.localHome,
    );
    await h.approve();
    const [completion, cancellation] = await Promise.allSettled([
      h.service.complete(h.input.id, () => true),
      other.cancel(h.input.id, () => true),
    ]);
    expect(completion.status).toBe('fulfilled');
    const final = await h.service.get(h.input.id, () => true);
    if (final.status === 'connected') {
      expect(cancellation.status).toBe('rejected');
      expect(h.store.list()).toHaveLength(1);
      expect(h.exchangeCount()).toBe(1);
    } else {
      expect(final.status).toBe('cancelled');
      expect(cancellation.status).toBe('fulfilled');
      expect(h.store.list()).toEqual([]);
      expect(h.exchangeCount()).toBe(0);
    }
    if (completion.status === 'fulfilled')
      expect(completion.value.status).toBe(final.status);
  });

  test('an orphaned request phase is truthful after restart and can cancel locally without replay', async () => {
    const h = await stations();
    h.afterHandshake(h.revokeLocal);
    expect((await h.start()).status).toBe(403);
    expect(h.pairing.listRequests()).toEqual([]);
    h.restoreLocal();
    const restarted = new PeerEnrollmentService(
      h.store,
      'Kontour',
      h.localHome,
    );
    expect((await restarted.get(h.input.id, () => true)).status).toBe(
      'outcome-unknown',
    );
    const cancelled = await restarted.cancel(h.input.id, () => true);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.error).toContain('revoke');
    expect(h.pairing.listRequests()).toEqual([]);
    expect(h.exchangeCount()).toBe(0);
  });

  test.skipIf(process.platform === 'win32')(
    'a committed peer survives a failed journal finish and cannot be cancelled as pending',
    async () => {
      let enrollmentDirectory = '';
      const h = await stations({
        writeOperations: {
          renameSync: (source, target) => {
            renameSync(source, target);
            chmodSync(enrollmentDirectory, 0o755);
          },
        },
      });
      enrollmentDirectory = join(h.localHome, 'security', 'peer-enrollments');
      await h.start();
      await h.approve();
      try {
        expect((await h.complete()).status).toBe(400);
        expect(h.store.list()).toHaveLength(1);
      } finally {
        chmodSync(enrollmentDirectory, 0o700);
      }
      const restarted = new PeerEnrollmentService(
        new PeerCredentialStore(h.localHome),
        'Kontour',
        h.localHome,
      );
      expect((await restarted.get(h.input.id, () => true)).status).toBe(
        'connected',
      );
      await expect(restarted.cancel(h.input.id, () => true)).rejects.toThrow(
        'Remove the saved peer connection',
      );
      expect((await restarted.get(h.input.id, () => true)).status).toBe(
        'connected',
      );
      expect(h.store.list()).toHaveLength(1);
      expect(h.pairing.listDevices()).toHaveLength(1);
      expect(h.exchangeCount()).toBe(1);
    },
  );

  test('a reserved id cannot change destination and public HTTP is refused before contacting it', async () => {
    const h = await stations();
    await h.start();
    const changed = await h.local.request(
      '/enrollments',
      json({ ...h.input, environmentId: randomUUID() }),
    );
    expect(changed.status).toBe(400);
    const insecure = await h.local.request(
      '/enrollments',
      json({
        ...h.input,
        id: randomUUID(),
        apiBase: 'http://10.attacker.example',
      }),
    );
    expect(insecure.status).toBe(400);
    expect(h.pairing.listRequests()).toHaveLength(1);
  });
});
