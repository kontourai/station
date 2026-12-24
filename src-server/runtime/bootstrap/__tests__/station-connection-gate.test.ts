/**
 * Another Station's connection at the door: real pairing, real sign-in and a
 * real web server, in front of a route that would answer anybody.
 */
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAdaptorServer } from '@hono/node-server';
import {
  STATION_CALLER_HEADER,
  STATION_CONNECTION_REFUSED_CODE,
} from '@kontourai/station-contracts/environment-security';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { refusedOnWebSocket } from '../../../security/pairing-route-scopes.js';
import {
  resolveInboundDeviceKindForRequest,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { SecurityAuditLog } from '../../../security/security-audit-log.js';
import { StationRefusals } from '../../../security/station-refusals.js';
import type { EventBus } from '../../../services/orchestration/event-bus.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import type { Logger } from '../../../utils/logger.js';
import { configureRuntimeHttp } from '../runtime-http.js';
import { stationConnectionGate } from '../station-connection-gate.js';

const makeTempDir = trackTempDirs();
const quiet = () => {};
const logger = {
  info: quiet,
  warn: quiet,
  error: quiet,
  debug: quiet,
} as unknown as Logger;
const DELEGATION = 'orchestration:read orchestration:operate';

let security: EnvironmentSecurityService;
let operator: string;
let port: number;
let close: () => Promise<void>;
/** What a handler was reached with, and what the owner is told of. */
let reached: string[];
let refused: Array<{ deviceId: string; address: string }>;
/** What a rule further in takes the caller for, asked while its request runs. */
let takenFor: Array<string | undefined>;
/** Runs in the handler, before a rule further in asks who is calling. */
let whileRunning: () => void;
/** What the owner's open windows are told to load again. */
let reloads: unknown[];

beforeEach(async () => {
  security = new EnvironmentSecurityService({
    homeDir: makeTempDir('station-connection-gate-'),
    environment: {},
  });
  operator = (await security.initialize()).credential;
  reached = [];
  refused = [];
  takenFor = [];
  whileRunning = () => {};
  reloads = [];
  const app = new Hono();
  configureRuntimeHttp({
    app: app as never,
    logger,
    eventBus: {
      emit: (_event: string, data: unknown) => reloads.push(data),
    } as unknown as EventBus,
    security: {
      allowedOrigins: [],
      verifyCredential: (credential, request) =>
        request
          ? security.authorizeCredential(credential, request)
          : security.verifyCredential(credential),
      resolveGrantedScope: (credential) =>
        security.resolveGrantedScope(credential),
      resolveCredentialAuthority: (credential) =>
        security.verifyOperatorCredential(credential)
          ? 'operator-credential'
          : 'device-credential',
      resolveCredentialDeviceId: (credential) =>
        security.identifyDevice(credential)?.id,
      resolveCredentialDeviceKind: (credential) =>
        security.identifyDevice(credential)?.kind,
    },
  });
  app.use(
    '*',
    stationConnectionGate({
      identifyDevice: (credential) => security.identifyDevice(credential),
      refused: (attempt) => refused.push(attempt),
    }),
  );
  for (const path of [
    '/api/attention',
    '/agents/:slug',
    '/api/agents/:slug',
    '/api/agents/unattended-grants',
    '/api/orchestration/sessions/read-model',
    '/api/inference/manifest',
    '/api/projects/:slug',
  ])
    app.on(['GET', 'PUT', 'DELETE'], path, (c) => {
      reached.push(`${c.req.method} ${path}`);
      whileRunning();
      takenFor.push(
        resolveInboundDeviceKindForRequest(c.req.raw, (credential) =>
          security.identifyDevice(credential),
        ),
      );
      return c.json({ secret: 'owner data' });
    });
  const server = createAdaptorServer({ fetch: app.fetch });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as AddressInfo).port;
  close = () => new Promise((done) => server.close(() => done()));
});
afterEach(() => close());

function connect(
  scope = DELEGATION,
  kind: 'device' | 'delegation' = 'delegation',
) {
  const pairing = security.devicePairing;
  const offer = pairing.createOffer({
    endpoint: `http://127.0.0.1:${port}`,
    kind,
    scope,
  });
  const request = pairing.requestPairing({
    requesterPosition: 'off-box',
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: 'Office',
    source: 'pairing-code',
  });
  pairing.confirmRequest(
    request.requestId,
    { kind: 'presented-credential' },
    undefined,
    { matchNumber: request.matchNumber, mayDeny: true },
  );
  return pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: request.requestId,
  });
}

/** Sends the path as written: `fetch` would tidy it first. */
function call(
  path: string,
  credential: string,
  method = 'GET',
  headers: Record<string, string> = {},
) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const sent = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: { Authorization: `Bearer ${credential}`, ...headers },
      },
      (response) => {
        let body = '';
        response.on('data', (chunk) => {
          body += chunk;
        });
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, body }),
        );
      },
    );
    sent.on('error', reject);
    sent.end();
  });
}

test('a listed call goes through, and one that is not is refused before its handler, with one fixed answer', async () => {
  const office = connect();
  expect(
    (await call('/api/orchestration/sessions/read-model', office.credential))
      .status,
  ).toBe(200);
  const answer = await call('/api/attention', office.credential);
  expect([answer.status, JSON.parse(answer.body)]).toEqual([
    403,
    {
      success: false,
      code: STATION_CONNECTION_REFUSED_CODE,
      error: "This Station doesn't let another Station do that.",
    },
  ]);
  expect(reached).toEqual(['GET /api/orchestration/sessions/read-model']);
});

test('what is written down is the address pattern, never the id or the query', async () => {
  const office = connect();
  await call('/agents/secret-agent-name?view=abc', office.credential, 'PUT');
  await call('/api/attention', office.credential);
  expect(refused).toEqual([
    { deviceId: office.device.id, address: 'PUT agents/:slug' },
    { deviceId: office.device.id, address: 'GET api/attention' },
  ]);
});

test('the owner can read in the security record which Station tried what', async () => {
  const office = connect();
  await call('/api/agents/secret-agent-name', office.credential, 'PUT');
  const audit = new SecurityAuditLog(makeTempDir('station-refusal-record-'));
  const written: Promise<unknown>[] = [];
  const refusals = new StationRefusals(({ deviceId, address }) => {
    written.push(
      audit.recordBestEffort({
        category: 'policy',
        action: 'station-connection-refused',
        severity: 'warn',
        actor: `station-connection:${deviceId}`,
        subject: address,
      }),
    );
  });
  for (const attempt of refused) refusals.add(attempt);
  expect(await Promise.all(written)).toEqual([
    expect.objectContaining({
      actor: `station-connection:${office.device.id}`,
      subject: 'PUT api/agents/:slug',
    }),
  ]);
});

test.each([
  '//api/attention',
  '/api//attention',
  '/api/attention/',
  '/API/attention',
  '/api/Attention',
  '/api%2Fattention',
  '/%61pi/attention',
  '/api/./attention',
  '/api/orchestration/../attention',
  '/api/orchestration/%2e%2e/attention',
  '/api/orchestration/sessions/read-model/../../../attention',
  '/api/agents/x/..%2f..%2fattention',
  '/api/attention?threadId=a',
  '/api/attention;x=1',
  '/api/agents/unattended%2Dgrants',
  '/api/agents/%75nattended-grants',
])('%s is no way around', async (path) => {
  const office = connect();
  const { status, body } = await call(path, office.credential);
  expect(status).toBeGreaterThanOrEqual(400);
  expect(body).not.toContain('owner data');
  expect(reached).toEqual([]);
});

test.each([
  ['HEAD', '/api/attention', {}],
  ['OPTIONS', '/api/attention', {}],
  ['PROPFIND', '/api/attention', {}],
  ['GET', '/api/attention', { 'X-HTTP-Method-Override': 'POST' }],
  ['PUT', '/api/agents/a', { 'X-HTTP-Method-Override': 'GET' }],
  ['PUT', '/api/agents/a', { 'X-Method-Override': 'GET' }],
  ['PUT', '/api/agents/a?_method=GET', {}],
])('%s %s %o reaches no handler', async (method, path, headers) => {
  const office = connect();
  const { body } = await call(
    path,
    office.credential,
    method,
    headers as Record<string, string>,
  );
  expect(body).not.toContain('owner data');
  expect(reached).toEqual([]);
});

test('one connection with several permissions keeps each family it was given', async () => {
  const plain = connect();
  const both = connect(`${DELEGATION} inference:invoke`);
  const inference = '/api/inference/manifest';
  expect((await call(inference, both.credential)).status).toBe(200);
  expect((await call(inference, plain.credential)).status).toBe(403);
  expect((await call('/api/attention', both.credential)).status).toBe(403);
});

test('a phone, the operator and a stranger are not held to the list', async () => {
  const phone = connect(DELEGATION, 'device');
  for (const credential of [phone.credential, operator])
    expect((await call('/api/attention', credential)).status).toBe(200);
  expect((await call('/api/attention', 'nobody')).status).toBe(401);
  expect(refused).toEqual([]);
});

test('a Station connected as a device is held to the list by each call that names it', async () => {
  const office = connect(DELEGATION, 'device');
  const named = { [STATION_CALLER_HEADER]: 'station' };
  expect(
    (await call('/api/attention', office.credential, 'GET', named)).status,
  ).toBe(403);
  expect(
    (
      await call(
        '/api/orchestration/sessions/read-model',
        office.credential,
        'GET',
        named,
      )
    ).status,
  ).toBe(200);
});

test.each([
  ['a Station', 'delegation', {}, 'delegation'],
  [
    'a Station connected as a device',
    'device',
    { [STATION_CALLER_HEADER]: 'station' },
    'delegation',
  ],
  ['a phone', 'device', {}, 'device'],
] as const)(
  'every rule further in takes %s for what the gate did, also when it is removed meanwhile',
  async (_who, kind, headers, expected) => {
    const read = '/api/orchestration/sessions/read-model';
    const { device, credential } = connect(DELEGATION, kind);
    expect((await call(read, credential, 'GET', headers)).status).toBe(200);
    whileRunning = () =>
      security.devicePairing.revokeDevice(device.id, 'operator-credential');
    await call(read, credential, 'GET', headers);
    // A removed phone is nobody's device any more, but never a Station.
    expect(takenFor).toEqual([
      expected,
      expected === 'device' ? undefined : expected,
    ]);
  },
);

describe('whatever else the request carries', () => {
  const app = new Hono();
  const handler = vi.fn();
  app.use('*', async (c, next) => {
    // Sign-in settled on something other than the connection.
    const as = c.req.header('x-signed-in-as');
    if (as === 'operator')
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'credential',
        credential: operator,
        authority: 'operator-credential',
        source: 'session',
        locality: 'home-possession',
      });
    if (as === 'internal')
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'internal',
        credential: 'internal',
        authority: undefined,
        source: 'bearer',
        locality: 'home-possession',
      });
    await next();
  });
  app.use(
    '*',
    stationConnectionGate({
      identifyDevice: (credential) => security.identifyDevice(credential),
    }),
  );
  app.get('/api/attention', (c) => {
    handler();
    return c.text('owner data');
  });

  test.each([
    ['nothing else', {}],
    ['the operator’s own session', { 'x-signed-in-as': 'operator' }],
    ['a request passed on by this computer', { 'x-signed-in-as': 'internal' }],
    ['a Tailscale identity', { 'Tailscale-User-Login': 'owner@github' }],
    ['a cookie', { Cookie: 'station-device=another' }],
    [
      'a page on this computer',
      { Origin: 'http://localhost:3000', 'Sec-Fetch-Site': 'same-origin' },
    ],
  ])('%s', async (_name, headers) => {
    handler.mockClear();
    const office = connect();
    const answer = await app.request('/api/attention', {
      headers: {
        ...(headers as Record<string, string>),
        Authorization: `Bearer ${office.credential}`,
      },
    });
    expect(answer.status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });
});

test('another Station opens no voice or terminal socket; a phone may', () => {
  expect(
    refusedOnWebSocket(security.identifyDevice(connect().credential)),
  ).toBe(true);
  expect(
    refusedOnWebSocket(
      security.identifyDevice(connect(DELEGATION, 'device').credential),
    ),
  ).toBe(false);
});

test('a personal token that a Station calls with is held to the list too', async () => {
  const login = 'casey@example.test';
  const ownerPrincipalId = `human:tailscale-serve:${login}`;
  const { secret: credential } = await security.devicePairing.mintPersonalToken(
    {
      name: 'Office',
      scope: DELEGATION,
      expiresAt: null,
      ownerPrincipalId,
      binding: {
        provider: 'tailscale-serve',
        subject: login,
        approvedAt: 1,
        approvalId: '44444444-4444-4444-8444-444444444444',
        approvedBy: ownerPrincipalId,
      },
    },
  );
  const named = { 'X-Station-Caller': 'station' };
  // Without the name it is the person's own token, as before.
  expect((await call('/api/attention', credential)).status).toBe(200);
  const answer = await call('/api/attention', credential, 'GET', named);
  expect([answer.status, JSON.parse(answer.body).code]).toEqual([
    403,
    STATION_CONNECTION_REFUSED_CODE,
  ]);
  expect(
    (
      await call(
        '/api/orchestration/sessions/read-model',
        credential,
        'GET',
        named,
      )
    ).status,
  ).toBe(200);
});

test('a refused change does not make the owner’s windows load again', async () => {
  const office = connect();
  const phone = connect(DELEGATION, 'device');
  const path = '/agents/planner';
  expect((await call(path, office.credential, 'PUT')).status).toBe(403);
  expect(reloads).toEqual([]);
  expect((await call(path, phone.credential, 'PUT')).status).toBe(200);
  expect(reloads).toEqual([{ keys: expect.arrayContaining(['agents']) }]);
});

describe('a connection that is removed while its request is still arriving', () => {
  /** Sends half a body, waits for `meanwhile`, then sends the rest. */
  async function inTwoHalves(
    credential: string,
    path: string,
    meanwhile: () => void,
    headers: Record<string, string> = {},
  ) {
    const signedIn = vi.spyOn(security, 'authorizeCredential');
    try {
      return await new Promise<number>((resolve, reject) => {
        const sent = httpRequest(
          {
            host: '127.0.0.1',
            port,
            path,
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${credential}`,
              'Content-Type': 'application/json',
              ...headers,
            },
          },
          (response) => {
            response.resume();
            response.on('end', () => resolve(response.statusCode ?? 0));
          },
        );
        sent.on('error', reject);
        sent.write('{"prompt":');
        void vi
          .waitFor(() => expect(signedIn).toHaveBeenCalled())
          // Sign-in has answered; what follows it waits for the body.
          .then(() => new Promise((done) => setTimeout(done, 50)))
          .then(() => {
            expect(reached).toEqual([]);
            meanwhile();
            sent.end('"x"}');
          })
          .catch(reject);
      });
    } finally {
      signedIn.mockRestore();
    }
  }
  const remove = (deviceId: string) => () =>
    security.devicePairing.revokeDevice(deviceId, 'operator-credential');

  test.each([
    ['a Station', 'delegation', {}],
    [
      'a Station connected as a device',
      'device',
      { 'X-Station-Caller': 'station' },
    ],
    ['a phone', 'device', {}],
  ] as const)('%s reaches no handler any more', async (_who, kind, headers) => {
    const { device, credential } = connect(DELEGATION, kind);
    const status = await inTwoHalves(
      credential,
      '/agents/planner',
      remove(device.id),
      headers,
    );
    expect(status).toBe(401);
    expect(reached).toEqual([]);
  });

  test('the same request goes through when nothing is removed', async () => {
    const phone = connect(DELEGATION, 'device');
    const status = await inTwoHalves(
      phone.credential,
      '/agents/planner',
      quiet,
    );
    expect(status).toBe(200);
    expect(reached).toEqual(['PUT /agents/:slug']);
  });
});
