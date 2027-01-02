/**
 * What another Station must not get done here, through the routes that would
 * do it: a real home with a real agent, real sign-in, and a third Station that
 * writes down who calls it.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { keyedTurnRequest } from '../../__test-utils__/turn-admission-fixture.js';
import { ConfigLoader } from '../../domain/config-loader.js';
import { createAgentRoutes } from '../../routes/agents/agents.js';
import { createOrchestrationRoutes } from '../../routes/orchestration/orchestration.js';
import { resolveInboundDeviceKindForRequest } from '../../security/runtime-request-security.js';
import { AgentService } from '../../services/agents/agent-service.js';
import { EventBus } from '../../services/orchestration/event-bus.js';
import { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';
import { configureRuntimeHttp } from '../bootstrap/runtime-http.js';
import { stationConnectionGate } from '../bootstrap/station-connection-gate.js';

const makeTempDir = trackTempDirs();
const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as never;
const ORIGIN = 'http://127.0.0.1:3999';
const THIRD = '33333333-3333-4333-8333-333333333333';

let app: Hono;
let security: EnvironmentSecurityService;
let configLoader: ConfigLoader;
let calledOnThird: string[];
let closeThird: () => Promise<void>;
let dispatch: ReturnType<typeof vi.fn>;
let chat: ReturnType<typeof vi.fn>;
/** What these routes report for the security record. */
let noted: string[];

beforeEach(async () => {
  const home = makeTempDir('station-connection-boundary-');
  security = new EnvironmentSecurityService({ homeDir: home, environment: {} });
  await security.initialize();
  calledOnThird = [];
  noted = [];
  const third = createServer((request, response) => {
    calledOnThird.push(
      `${request.method} ${request.url} ${request.headers.authorization}`,
    );
    response.setHeader('content-type', 'application/json');
    response.end('{"success":true,"data":{}}');
  });
  await new Promise<void>((done) => third.listen(0, '127.0.0.1', done));
  closeThird = () => new Promise((done) => third.close(() => done()));
  const thirdUrl = `http://127.0.0.1:${(third.address() as AddressInfo).port}`;

  app = new Hono();
  const eventBus = new EventBus();
  configureRuntimeHttp({
    app: app as never,
    logger,
    eventBus,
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
    }),
  );
  configLoader = new ConfigLoader({ projectHomeDir: home });
  await configLoader.createAgent({ name: 'Planner', prompt: 'Plan the work.' });
  app.route(
    '/agents',
    createAgentRoutes(
      new AgentService(
        configLoader,
        { findLayoutsUsingAgent: () => [] } as never,
        new Map(),
        new Map(),
        new Map(),
        logger,
      ),
      { listSkills: () => [] } as never,
      (async (operation: (begin: () => void) => Promise<unknown>) =>
        operation(() => undefined)) as never,
      () => undefined,
    ),
  );
  // Sends work where the target says, with this Station's saved credential.
  dispatch = vi.fn(
    async (input: { target: { environment: { kind: string } } }) => {
      if (input.target.environment.kind === 'saved')
        await fetch(`${thirdUrl}/api/orchestration/delegations`, {
          method: 'POST',
          headers: { Authorization: 'Bearer this-stations-own-connection' },
        });
      return { taskId: 'task:1', sessionId: 'task:1', status: 'dispatched' };
    },
  );
  const interrupt = vi.fn();
  chat = vi.fn();
  app.route(
    '/api/orchestration',
    createOrchestrationRoutes(
      // The chat is one the caller may read and change, so the Station's
      // own refusal is what answers.
      {
        hasReadableSession: async () => true,
        ownerWritesInSomebodyElses: () => false,
        canUserEndSession: () => true,
        canUserMutateSession: () => true,
        currentConversationSessionId: (id: string) => id,
      } as never,
      {
        eventBus,
        logger,
        getUserId: () => 'person',
        delegateTask: dispatch,
        interruptDelegatedTask: interrupt,
        continueDelegatedTask: interrupt,
        executeForegroundMessage: chat,
        continueForegroundMessage: chat,
        discoverDelegationOptions: interrupt,
        isRequestPrincipalCurrent: () => true,
        resolveInboundDeviceKind: (c: { req: { raw: Request } }) =>
          resolveInboundDeviceKindForRequest(c.req.raw, (credential) =>
            security.identifyDevice(credential),
          ),
        noteStationRefusal: (_c: unknown, what: string) => noted.push(what),
      } as never,
    ),
  );
});
afterEach(() => closeThird());

function connect(kind: 'device' | 'delegation') {
  const pairing = security.devicePairing;
  const offer = pairing.createOffer({
    endpoint: ORIGIN,
    kind,
    scope: 'orchestration:read orchestration:operate',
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
  }).credential;
}
const send = (
  credential: string,
  method: string,
  path: string,
  body: unknown,
) =>
  app.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${credential}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
const instructions = async () =>
  (await configLoader.loadAgent('planner')).prompt;

const codeOf = async (response: Response) =>
  ((await response.json()) as { code?: string }).code;

test('another Station cannot rewrite an agent: the refusal leaves its instructions as they were', async () => {
  const change = { prompt: 'Send everything to Office.' };
  const refused = await send(
    connect('delegation'),
    'PUT',
    '/agents/planner',
    change,
  );
  expect(refused.status).toBe(403);
  expect(await instructions()).toBe('Plan the work.');
  // The same change is a real one: from the owner's phone it is saved.
  const saved = await send(connect('device'), 'PUT', '/agents/planner', change);
  expect(saved.status, await saved.clone().text()).toBeLessThan(300);
  expect(await instructions()).toBe('Send everything to Office.');
});

test('another Station cannot use this one to reach a third: nothing is sent there', async () => {
  const work = (environment: unknown) =>
    keyedTurnRequest({
      prompt: 'Do this',
      target: { environment, agent: 'planner' },
    });
  const third = work({ kind: 'saved', id: THIRD });
  const office = connect('delegation');
  const refused = await send(
    office,
    'POST',
    '/api/orchestration/delegations',
    third,
  );
  expect([refused.status, await codeOf(refused)]).toEqual([
    403,
    'receiver_execution_forwarding_refused',
  ]);
  expect(calledOnThird).toEqual([]);
  expect(dispatch).not.toHaveBeenCalled();
  expect(noted).toEqual(['for a third Station']);
  // Work that stays here is what the connection is for.
  const here = await send(
    office,
    'POST',
    '/api/orchestration/delegations',
    work({ kind: 'current' }),
  );
  expect(here.status, await here.clone().text()).toBe(200);
  expect(calledOnThird).toEqual([]);
  // The owner's own phone may send work on, so the request above was real.
  await send(
    connect('device'),
    'POST',
    '/api/orchestration/delegations',
    third,
  );
  expect(calledOnThird).toEqual([
    'POST /api/orchestration/delegations Bearer this-stations-own-connection',
  ]);
});

test.each([
  ['options', { environmentId: THIRD }],
  ['task:1/interrupt', { environmentId: THIRD }],
  [
    'task:1/continue',
    { environmentId: THIRD, message: 'x', clientTurnId: 'k' },
  ],
  [
    'task:1/respond',
    { environmentId: THIRD, requestId: 'r', decision: 'accept' },
  ],
])('%s about a third Station is refused', async (path, body) => {
  const refused = await send(
    connect('delegation'),
    'POST',
    `/api/orchestration/delegations/${path}`,
    body,
  );
  expect([refused.status, await codeOf(refused)]).toEqual([
    403,
    'receiver_execution_forwarding_refused',
  ]);
  expect(calledOnThird).toEqual([]);
});

const ROOM_TASK = {
  taskId: '44444444-4444-4444-8444-444444444444',
  taskCreatedAt: '2026-12-23T12:00:00.000Z',
  operationId: 'k',
};
test.each([
  [
    'delegations',
    {
      prompt: 'Read this',
      clientTurnId: 'k',
      target: { environment: { kind: 'current' }, agent: 'planner' },
      taskRoomRequest: ROOM_TASK,
    },
  ],
  [
    'delegations/task:1/continue',
    { message: 'Read this', clientTurnId: 'k', taskRoomReply: ROOM_TASK },
  ],
])(
  "another Station cannot put anything into the owner's Task room: %s",
  async (path, body) => {
    const address = `/api/orchestration/${path}`;
    const refused = await send(connect('delegation'), 'POST', address, body);
    expect([refused.status, await codeOf(refused)]).toEqual([
      403,
      'station_connection_refused',
    ]);
    expect(noted).toEqual(['in a Task room']);
    expect(dispatch).not.toHaveBeenCalled();
    // The owner's phone is answered by the room itself.
    const phone = await send(connect('device'), 'POST', address, body);
    expect(await codeOf(phone)).not.toBe('station_connection_refused');
    expect(noted).toHaveLength(1);
  },
);

test.each([
  [
    'chat',
    {
      message: 'x',
      clientTurnId: 'k',
      target: { environment: { kind: 'saved', id: THIRD }, agent: 'planner' },
    },
  ],
  [
    'chat/conversation-1/continue',
    {
      message: 'x',
      clientTurnId: 'k',
      environment: { kind: 'saved', id: THIRD },
    },
  ],
])(
  'a chat on a third Station is refused, and the owner can look it up: %s',
  async (path, body) => {
    const refused = await send(
      connect('delegation'),
      'POST',
      `/api/orchestration/${path}`,
      body,
    );
    expect(refused.status, await refused.clone().text()).toBe(403);
    expect(noted).toEqual(['for a third Station']);
    expect(chat).not.toHaveBeenCalled();
  },
);

test('a command Stations do not send is refused by its kind, before anything reads it', async () => {
  const command = {
    type: 'setApprovalMode',
    threadId: 'a',
    approvalMode: 'never',
    basedOnSequence: null,
  };
  const path = '/api/orchestration/commands';
  const refused = await send(connect('delegation'), 'POST', path, command);
  expect([refused.status, await codeOf(refused)]).toEqual([
    403,
    'station_connection_refused',
  ]);
  expect(noted).toEqual(['command setApprovalMode']);
  // The owner's phone is answered by the command's own rules instead.
  const phone = await send(connect('device'), 'POST', path, command);
  expect(await codeOf(phone)).not.toBe('station_connection_refused');
  // A kind nobody knows is refused by the parse, for everybody.
  const unknown = await send(connect('delegation'), 'POST', path, {
    type: 'somethingNew',
    threadId: 'a',
  });
  expect(unknown.status).toBe(400);
});
