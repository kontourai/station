import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  PAIRING_SCOPE_PRESETS,
  pairingScopePresetString,
} from '@kontourai/station-contracts/environment-security';
import { INPUT_REQUEST_SCHEMA } from '@kontourai/station-contracts/input-request';
import {
  type CanonicalRuntimeEvent,
  type EngineMcpStatusEvent,
  type RequestOpenedEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import { afterEach, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { peerChatRuntime } from '../../../__test-utils__/peer-chat-runtime.js';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { readStreamUntil } from '../../../__test-utils__/sse-helpers.js';
import { credentialPrincipal } from '../../../runtime/bootstrap/orchestration-request-principal.js';
import {
  isBoundRuntimeOwner,
  isRuntimeRequestPrincipalCurrent,
  runtimeRequestPrincipalMayAccessHttpRoute,
} from '../../../security/runtime-request-security.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { PeerCredentialStore } from '../../../services/peers/peer-credential-store.js';
import { createRemoteStationForwarder } from '../../../services/remote-stations/remote-station-forwarder.js';
import { createPeerChatRoutes } from '../../environments/peer-chat-routes.js';
import { createOrchestrationRoutes } from '../orchestration.js';

const root = '/api/orchestration';
const threadId = 'session-fixture';
const turnId = 'turn-fixture';
const session = `${root}/sessions/${threadId}`;
const streamPath = `${root}/events?threadId=${threadId}`;
const when = '2026-09-04T00:00:00.000Z';
const requester = 'Fixture tool server';
const message = 'Open the fixture sign-in page';
const signInUrl = 'https://sign-in.example.test/consent';
const elicitationUrl = `https://elicitation.example.test/${'e'.repeat(1_500)}`;
const spillableDescription = 'Fixture details. '.repeat(1_100);
const authUrl = 'https://status.example.test/consent';

const opened: RequestOpenedEvent = {
  eventId: 'request-opened',
  threadId,
  turnId,
  provider: 'claude',
  createdAt: when,
  method: 'request.opened',
  requestId: 'sign-in',
  requestType: 'approval',
  title: message,
  payload: {
    inputRequest: {
      schema: INPUT_REQUEST_SCHEMA,
      source: 'harness:fixture',
      requester,
      message,
      body: { kind: 'url', url: signInUrl, purpose: 'mcp-sign-in' },
    },
  },
};
const status: EngineMcpStatusEvent = {
  eventId: 'mcp-status',
  threadId,
  turnId,
  provider: opened.provider,
  createdAt: when,
  method: 'engine-mcp.status',
  complete: true,
  servers: [
    {
      name: 'fixture-server',
      state: 'needs-auth',
      scope: 'engine-config',
      authUrl,
    },
  ],
};
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture(controlMode?: 'read-only-attached') {
  const runtime = await peerChatRuntime();
  const { app, security } = runtime;
  const reader = runtime.pair(pairingScopePresetString('read-only'));
  const owner = runtime.pair(DEFAULT_GRANT_PAIRING_SCOPE);
  const peer = runtime.pair(
    pairingScopePresetString('read-only'),
    'delegation',
  );
  const ownerId = credentialPrincipal(owner.credential, security)!.id;
  const readers = new Set(
    [owner, reader, peer].map(
      (grant) => credentialPrincipal(grant.credential, security)!.id,
    ),
  );
  const eventBus = new EventBus();
  const store = new EventStore(join(runtime.homeDir, 'events.sqlite'));
  const adapter = new GateTestAdapter();
  const answer = vi.spyOn(adapter, 'respondToRequest');
  vi.spyOn(adapter, 'hasSession').mockResolvedValue(true);
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventBus,
    eventStore: store,
    logger: { debug() {}, warn() {} },
    personalConversationAccess: {
      canRead: (callerId, sessionOwnerId) =>
        readers.has(callerId) && sessionOwnerId === ownerId,
      ownerIds: (callerId) => (readers.has(callerId) ? [ownerId] : undefined),
    },
  });
  cleanups.push(async () => {
    await service.shutdown();
    store.close();
  });
  store.upsertSession({
    threadId,
    provider: opened.provider,
    status: 'ready',
    ...(controlMode ? { controlMode } : {}),
    createdAt: when,
    updatedAt: when,
  });
  store.appendEvent({
    eventId: 'session-configured',
    threadId,
    sessionId: threadId,
    provider: opened.provider,
    createdAt: when,
    method: 'session.configured',
    metadata: {
      userId: ownerId,
      agentSlug: agentId('fixture-agent'),
      conversationId: threadId,
    },
  });
  store.appendEvent({
    eventId: 'turn-started',
    threadId,
    turnId,
    provider: opened.provider,
    createdAt: when,
    method: 'turn.started',
    prompt: 'Fixture prompt',
  });
  store.appendEvent(opened);
  store.appendEvent(status);
  store.appendEvent({
    ...opened,
    eventId: 'elicitation-opened',
    requestId: 'elicitation',
    description: spillableDescription,
    payload: {
      inputRequest: {
        schema: INPUT_REQUEST_SCHEMA,
        source: 'harness:fixture',
        requester,
        message,
        body: { kind: 'url', url: elicitationUrl, purpose: 'elicitation' },
      },
    },
  });
  service.initialize();
  await awaitSessionAttachmentSettled(service);

  app.route(
    root,
    createOrchestrationRoutes(service, {
      eventBus,
      logger: { debug() {} },
      resolvePrincipal: runtime.principal,
      isRequestPrincipalCurrent: (request) =>
        isRuntimeRequestPrincipalCurrent(request, security),
      mayRespondToInputRequest: (request) =>
        runtimeRequestPrincipalMayAccessHttpRoute(request, security, {
          method: 'POST',
          path: `${root}/commands`,
        }),
    }),
  );
  const sendLive = (event: CanonicalRuntimeEvent) => {
    store.appendEvent(event);
    eventBus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, { event });
  };
  const respond = (credential: string) =>
    runtime.call(`${root}/commands`, credential, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'respondToRequest',
        threadId,
        requestId: opened.requestId,
        expectedRequestEventId: opened.eventId,
        decision: 'accept',
      }),
    });
  return {
    ...runtime,
    reader,
    owner,
    peer,
    answer,
    respond,
    sendLive,
    service,
  };
}

async function body(response: Response) {
  const value = await response.text();
  expect(response.status, value).toBe(200);
  return value;
}

function expectRequestContext(value: string) {
  expect(value).toContain(requester);
  expect(value).toContain(message);
  expect(value).toContain('mcp-sign-in');
}

function expectRedacted(value: string) {
  expect(value).not.toContain(signInUrl);
  expect(value).not.toContain(elicitationUrl);
  expect(value).not.toContain(authUrl);
  expectRequestContext(value);
}

test.each([
  ['Session events', `${session}/events`],
  ['Session event page', `${session}/event-page`],
  ['Session event window', `${session}/event-window`],
  ['Session detail', session],
  ['Session detail window view', `${session}?view=window-v1`],
  [
    'conversation event window',
    `${root}/conversations/${threadId}/event-window`,
  ],
])('%s includes links only for an answerer', async (_label, path) => {
  const f = await fixture();
  expectRedacted(await body(await f.call(path, f.reader.credential)));
  const authorized = await body(await f.call(path, f.owner.credential));
  expectRequestContext(authorized);
  expect(authorized).toContain(signInUrl);
  expect(authorized).toContain(elicitationUrl);
  expect(authorized).toContain(authUrl);
});

test.each([
  [
    'input-request inspection',
    `${session}/input-requests/sign-in?eventId=${opened.eventId}`,
  ],
  ['approval content binding', `${session}/requests/sign-in/content-binding`],
])(
  '%s exposes request context to both readers and the link to the answerer',
  async (_label, path) => {
    const f = await fixture();
    expectRedacted(await body(await f.call(path, f.reader.credential)));
    const authorized = await body(await f.call(path, f.owner.credential));
    expectRequestContext(authorized);
    expect(authorized).toContain(signInUrl);
  },
);

test('exact approval inspection directs a sign-in request to its chat card', async () => {
  const f = await fixture();
  const path = `${session}/requests/sign-in?eventId=${opened.eventId}`;
  for (const grant of [f.reader, f.owner]) {
    const value = await body(await f.call(path, grant.credential));
    expect(value).not.toContain(signInUrl);
    const inspection: unknown = JSON.parse(value);
    expect(inspection).toMatchObject({
      success: true,
      data: { state: 'open', requiresAnswers: true },
    });
    expect(inspection).not.toHaveProperty('data.decisionBody');
  }
});

test('a URL-mode input request cannot be fetched as a spilled content body', async () => {
  const f = await fixture();
  const contentPath = (value: string) => {
    const digest = createHash('sha256')
      .update('string\0')
      .update(value)
      .digest('hex');
    return `${session}/content/sha256-${digest}`;
  };
  for (const grant of [f.reader, f.owner]) {
    const spilled = await f.call(
      contentPath(spillableDescription),
      grant.credential,
    );
    expect(await body(spilled)).toBe(spillableDescription);
    for (const value of [signInUrl, authUrl, elicitationUrl]) {
      const response = await f.call(contentPath(value), grant.credential);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain(value);
    }
  }
});

test('the answerer can acknowledge the exact URL request through the command route', async () => {
  const f = await fixture();
  const denied = await f.respond(f.reader.credential);
  expect(denied.status).toBe(403);
  expect(f.answer).not.toHaveBeenCalled();
  const response = await f.respond(f.owner.credential);
  await body(response);
  expect(f.answer).toHaveBeenCalledOnce();
  expect(f.answer.mock.calls[0]?.slice(0, 3)).toEqual([
    threadId,
    opened.requestId,
    'accept',
  ]);
});

test('the transcript withholds links when Session command authority refuses', async () => {
  const f = await fixture();
  // Personal sharing grants reads and commands together. Supply a separate
  // command refusal to exercise how the HTTP projection handles that verdict.
  const path = `${session}/event-window`;
  const before = await body(await f.call(path, f.owner.credential));
  expect(before).toContain(signInUrl);
  vi.spyOn(f.service, 'canUserMutateSession').mockReturnValue(false);
  expectRedacted(await body(await f.call(path, f.owner.credential)));
});

test('an operate-scoped owner can read an attached Session without its links', async () => {
  const f = await fixture('read-only-attached');
  const history = await body(
    await f.call(`${session}/event-window`, f.owner.credential),
  );
  expectRedacted(history);
  const response = await f.respond(f.owner.credential);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({
    success: false,
    error: 'Attached sessions are read-only.',
  });
  expect(f.answer).not.toHaveBeenCalled();
});

test('SSE replay sends historical links only to the answerer', async () => {
  const f = await fixture();
  const replay = async (credential: string) => {
    const response = await f.call(streamPath, credential, {
      headers: { 'Last-Event-ID': '0' },
    });
    expect(response.status).toBe(200);
    const frames = await readStreamUntil(response.body!, (text) =>
      text.includes('orchestration:caughtUp'),
    );
    expect(frames).toContain(opened.eventId);
    expect(frames).toContain(status.eventId);
    return frames;
  };
  expectRedacted(await replay(f.reader.credential));
  const authorized = await replay(f.owner.credential);
  expect(authorized).toContain(signInUrl);
  expect(authorized).toContain(elicitationUrl);
  expect(authorized).toContain(authUrl);
});

test('live subscribers get their own projection and a downgraded subscriber loses links', async () => {
  const f = await fixture();
  const streams = await Promise.all(
    [f.reader, f.owner].map(async (grant) => {
      const response = await f.call(streamPath, grant.credential);
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      return {
        close: () => reader.cancel(),
        until: async (marker: string) => {
          let frames = '';
          while (!frames.includes(marker)) {
            const next = await reader.read();
            if (next.done) throw new Error(`Stream closed before ${marker}`);
            frames += decoder.decode(next.value, { stream: true });
          }
          return frames;
        },
      };
    }),
  );
  const [readOnly, answerer] = streams;
  try {
    await Promise.all(
      streams.map((stream) => stream.until('orchestration:caughtUp')),
    );
    f.sendLive({ ...opened, eventId: 'live-request' });
    f.sendLive({ ...status, eventId: 'live-status' });
    expectRedacted(await readOnly!.until('live-status'));
    const before = await answerer!.until('live-status');
    expect(before).toContain(signInUrl);
    expect(before).toContain(authUrl);

    f.security.devicePairing.setDeviceScope(
      f.owner.device.id,
      PAIRING_SCOPE_PRESETS['read-only'],
      { kind: 'presented-credential' },
    );
    f.sendLive({ ...opened, eventId: 'downgraded-request' });
    f.sendLive({ ...status, eventId: 'downgraded-status' });
    expectRedacted(await answerer!.until('downgraded-status'));
  } finally {
    await Promise.all(streams.map((stream) => stream.close()));
  }
});

test('the peer chat handler forwards a receiver-filtered event window', async () => {
  const receiver = await fixture();
  const source = await peerChatRuntime();
  const environmentId = receiver.security.devicePairing.environmentId();
  const peers = new PeerCredentialStore(source.homeDir);
  await peers.upsert({
    environmentId,
    apiBase: await receiver.listen(),
    credential: receiver.peer.credential,
    scope: receiver.peer.device.scope,
    label: 'Fixture receiver',
  });
  source.app.route(
    '/api/environments/peers',
    createPeerChatRoutes({
      peers,
      remote: createRemoteStationForwarder({
        peers,
        ssh: { list: () => [], connect: vi.fn() },
      }),
      current: (request) =>
        isRuntimeRequestPrincipalCurrent(request, source.security),
      owner: isBoundRuntimeOwner,
      preview: { select: (branches) => branches.enabled() },
    }),
  );
  const owner = source.pair(DEFAULT_GRANT_PAIRING_SCOPE);
  const path = `${session}/event-window`;
  expectRedacted(
    await body(
      await source.call(
        `/api/environments/peers/${environmentId}/chat-api${path}`,
        owner.credential,
      ),
    ),
  );
  const authorized = await body(
    await receiver.call(path, receiver.owner.credential),
  );
  expect(authorized).toContain(signInUrl);
  expect(authorized).toContain(authUrl);
});
