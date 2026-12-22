/**
 * #6861, owner decision: only the Station's owner allows a project's Claude
 * settings file. Paired devices go through the production auth boundary, the
 * command route and the real orchestration service; the engine adapter alone
 * is a stand-in, and what reaches it is what was decided.
 */
import { join } from 'node:path';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  CLIENT_ORIGIN_HEADER,
  type ClientOriginSurface,
  serializeClientReportedOrigin,
} from '@kontourai/station-contracts/client-origin';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  pairingScopePresetString,
} from '@kontourai/station-contracts/environment-security';
import type { RequestOpenedEvent } from '@kontourai/station-contracts/runtime-events';
import { afterEach, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { peerChatRuntime } from '../../../__test-utils__/peer-chat-runtime.js';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { credentialPrincipal } from '../../../runtime/bootstrap/orchestration-request-principal.js';
import { isRuntimeRequestPrincipalCurrent } from '../../../security/runtime-request-security.js';
import { publishApprovalDecisions } from '../../../services/orchestration/approval-choices.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { createOrchestrationRoutes } from '../orchestration.js';

const root = '/api/orchestration';
const threadId = 'rules-session';
const createdAt = new Date().toISOString();
const base = { threadId, provider: 'claude' as const, createdAt };
const request = (requestId: string, payload: Record<string, unknown>) =>
  publishApprovalDecisions({
    ...base,
    eventId: `${requestId}-opened`,
    turnId: 'turn',
    requestId,
    method: 'request.opened',
    requestType: 'approval',
    title: requestId,
    payload,
  } satisfies RequestOpenedEvent) as RequestOpenedEvent;
const file = request('file', {
  toolName: 'Claude settings file',
  toolInput: { file: '/repo/.claude/settings.json', allow: ['Bash(touch:*)'] },
  singleCallApproval: true,
  claudeWorkspaceRules: true,
});
const call = request('call', {
  toolName: 'Bash',
  toolInput: { command: 'touch a' },
  claudeAsk: { decisionReasonType: 'rule' },
});

const log = publishApprovalDecisions({
  ...request('log', { toolName: 'server_log' }),
  approvalOrigin: 'server-log',
  allowedDecisions: undefined,
} as RequestOpenedEvent) as RequestOpenedEvent;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture() {
  const runtime = await peerChatRuntime();
  const { app, security } = runtime;
  const devices = {
    owner: runtime.pair(DEFAULT_GRANT_PAIRING_SCOPE),
    // The owner's own phone: tied to nobody else and with a host shell, so it
    // acts as the owner (operator-device-access.md, D14).
    phone: runtime.pair(pairingScopePresetString('standard')),
    // Paired for chat alone: not an owner device.
    chatOnly: runtime.pair('orchestration:read orchestration:operate'),
    member: runtime.pair(
      DEFAULT_GRANT_PAIRING_SCOPE,
      'device',
      'member@example.com',
    ),
    station: runtime.pair(DEFAULT_GRANT_PAIRING_SCOPE, 'delegation'),
  };
  const id = (credential: string) =>
    credentialPrincipal(credential, security)!.id;
  const ownerId = id(devices.owner.credential);
  // Every one of them may work in this chat.
  const allowed = new Set(
    Object.values(devices).map((device) => id(device.credential)),
  );
  const store = new EventStore(join(runtime.homeDir, 'events.sqlite'));
  const adapter = new GateTestAdapter();
  const answered = vi.spyOn(adapter, 'respondToRequest');
  vi.spyOn(adapter, 'hasSession').mockResolvedValue(true);
  const eventBus = new EventBus();
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventBus,
    eventStore: store,
    logger: { debug() {}, warn() {} },
    personalConversationAccess: {
      canRead: (caller, owner) => allowed.has(caller) && owner === ownerId,
      ownerIds: (caller) => (allowed.has(caller) ? [ownerId] : undefined),
    },
  });
  cleanups.push(async () => {
    await service.shutdown();
    store.close();
  });
  store.upsertSession({
    threadId,
    provider: 'claude',
    status: 'ready',
    createdAt,
    updatedAt: createdAt,
  });
  store.appendEvent({
    ...base,
    eventId: 'configured',
    sessionId: threadId,
    method: 'session.configured',
    metadata: {
      userId: ownerId,
      agentSlug: agentId('lab'),
      conversationId: threadId,
    },
  });
  store.appendEvent({
    ...base,
    eventId: 'turn-started',
    turnId: 'turn',
    method: 'turn.started',
    prompt: 'go',
  });
  store.appendEvent(file);
  store.appendEvent(call);
  store.appendEvent(log);
  service.initialize();
  await awaitSessionAttachmentSettled(service);
  app.route(
    root,
    createOrchestrationRoutes(service, {
      eventBus,
      logger: { debug() {} },
      resolvePrincipal: runtime.principal,
      isRequestPrincipalCurrent: (incoming) =>
        isRuntimeRequestPrincipalCurrent(incoming, security),
    }),
  );
  const answer = async (
    who: keyof typeof devices,
    event: RequestOpenedEvent,
    decision: 'accept' | 'decline',
    surface: ClientOriginSurface = 'web',
  ) => {
    const response = await runtime.call(
      `${root}/commands`,
      devices[who].credential,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [CLIENT_ORIGIN_HEADER]: serializeClientReportedOrigin({
            version: 1,
            surface,
            build: null,
          }),
        },
        body: JSON.stringify({
          type: 'respondToRequest',
          threadId,
          requestId: event.requestId,
          expectedRequestEventId: event.eventId,
          decision,
        }),
      },
    );
    return { ok: response.ok, text: await response.text() };
  };
  const offered = async (who: keyof typeof devices) => {
    const response = await runtime.call(
      `${root}/sessions/${threadId}/events`,
      devices[who].credential,
    );
    const text = await response.text();
    expect(response.status, text).toBe(200);
    return text.includes('Allow this file');
  };
  const binding = async (who: keyof typeof devices, requestId: string) => {
    const response = await runtime.call(
      `${root}/sessions/${threadId}/requests/${requestId}/content-binding`,
      devices[who].credential,
    );
    return { status: response.status, text: await response.text() };
  };
  return { answer, binding, offered, answered };
}

test.each([
  ['member', 'web'],
  ['chatOnly', 'web'],
  ['station', 'web'],
  ['owner', 'cli'],
] as const)('%s on %s cannot allow the file', async (who, surface) => {
  const f = await fixture();
  const refused = await f.answer(who, file, 'accept', surface);
  expect(refused.ok).toBe(false);
  if (who === 'member' || who === 'chatOnly')
    expect(refused.text).toContain('owner can allow');
  expect(f.answered).not.toHaveBeenCalled();
});

test.each(['owner', 'phone'] as const)(
  'the %s is offered it and can allow it',
  async (who) => {
    const f = await fixture();
    expect(await f.offered(who)).toBe(true);
    const allowed = await f.answer(who, file, 'accept');
    expect(allowed.ok, allowed.text).toBe(true);
    expect(f.answered.mock.calls[0]?.slice(0, 3)).toEqual([
      threadId,
      'file',
      'accept',
    ]);
  },
);

test.each(['member', 'chatOnly'] as const)(
  'a %s is not offered it, can keep it asking, and answers the call',
  async (who) => {
    const f = await fixture();
    expect(await f.offered(who)).toBe(false);
    const declined = await f.answer(who, file, 'decline');
    expect(declined.ok, declined.text).toBe(true);
    const answered = await f.answer(who, call, 'accept');
    expect(answered.ok, answered.text).toBe(true);
    expect(f.answered.mock.calls.map((args) => args.slice(1, 3))).toEqual([
      ['file', 'decline'],
      ['call', 'accept'],
    ]);
  },
);

test('a member can load the whole question to keep it asking, not a log request', async () => {
  const f = await fixture();
  const question = await f.binding('member', 'file');
  expect(question.status, question.text).toBe(200);
  expect(question.text).toContain('Keep asking');
  expect(question.text).not.toContain('Allow this file');
  expect((await f.binding('member', 'log')).status).toBe(404);
  expect((await f.binding('owner', 'log')).status).toBe(200);
});
