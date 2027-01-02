import { join } from 'node:path';
import {
  type AttentionItem,
  type AttentionProjection,
  isNeedsYouAttentionItem,
} from '@kontourai/station-contracts/attention';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  pairingScopePresetString,
} from '@kontourai/station-contracts/environment-security';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Context } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { peerChatRuntime } from '../../../__test-utils__/peer-chat-runtime.js';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { createAttentionRoutes } from '../../../routes/orchestration/attention.js';
import { createOrchestrationRoutes } from '../../../routes/orchestration/orchestration.js';
import {
  isRuntimeRequestPrincipalCurrent,
  runtimeRequestPrincipalMayAccessHttpRoute,
} from '../../../security/runtime-request-security.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { AttentionProjectionService } from '../../../services/projects/attention-projection.js';
import { credentialPrincipal } from '../../bootstrap/orchestration-request-principal.js';
import { runtimeAttentionRouteOptions } from '../runtime-attention-route-options.js';

/**
 * "Needs you" counts only for whoever can do what an entry asks for. Three
 * devices with real credentials read the same chats: the owner's, one of a
 * person who may write in them, and one that may only read. Each answer is
 * held against what the route behind the button does for that device.
 */
const AT = '2026-12-28T04:00:00.000Z';
const TURN = 'turn-1';
const QUESTION = 'chat-question';
const APPROVAL = 'chat-approval';
const FAILED = 'chat-failed';
const CUT_OFF = 'chat-cut-off';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function station() {
  const runtime = await peerChatRuntime();
  const { app, security } = runtime;
  const devices = {
    owner: runtime.pair(DEFAULT_GRANT_PAIRING_SCOPE).credential,
    writer: runtime.pair(DEFAULT_GRANT_PAIRING_SCOPE).credential,
    reader: runtime.pair(pairingScopePresetString('read-only')).credential,
  };
  const idOf = (credential: string) =>
    credentialPrincipal(credential, security)!.id;
  const ownerId = idOf(devices.owner);
  const people = new Set(Object.values(devices).map(idOf));
  const eventBus = new EventBus();
  const path = join(runtime.homeDir, 'chats.sqlite');
  // The Station before the restart that cuts one chat off.
  const before = new EventStore(path);
  const chat = (threadId: string, ...more: Record<string, unknown>[]) => {
    before.upsertSession({
      threadId,
      provider: 'claude',
      status: 'ready',
      createdAt: AT,
      updatedAt: AT,
    });
    const events = [
      {
        eventId: `${threadId}-configured`,
        method: 'session.configured',
        sessionId: threadId,
        metadata: { userId: ownerId, conversationId: threadId },
      },
      ...more.map((event, index) => ({
        eventId: `${threadId}-${index}`,
        ...event,
      })),
    ];
    for (const event of events)
      before.appendEvent({
        provider: 'claude',
        threadId,
        createdAt: AT,
        ...event,
      } as unknown as CanonicalRuntimeEvent);
  };
  const started = {
    method: 'turn.started',
    turnId: TURN,
    prompt: 'Compare the two price tables',
  };
  chat(QUESTION, started, {
    method: 'request.opened',
    turnId: TURN,
    requestId: 'ask',
    requestType: 'input',
    title: 'Which table is newer?',
  });
  chat(APPROVAL, started, {
    method: 'request.opened',
    turnId: TURN,
    requestId: 'ask',
    requestType: 'approval',
    title: 'Run a command',
  });
  chat(FAILED, started, {
    method: 'runtime.error',
    turnId: TURN,
    severity: 'error',
    message: 'The engine stopped.',
  });
  chat(CUT_OFF);
  const hold = before.sessionTurnBoundaryAuthority().claim(CUT_OFF, AT);
  if (hold.kind !== 'owner') throw new Error('expected to own the turn');
  hold.claim.beginInvocation(AT);
  before.appendEvent({
    ...started,
    eventId: `${CUT_OFF}-started`,
    provider: 'claude',
    threadId: CUT_OFF,
    createdAt: AT,
  } as CanonicalRuntimeEvent);
  hold.claim.accepted(TURN, AT);
  before.close();

  const store = new EventStore(path);
  const adapter = new GateTestAdapter();
  vi.spyOn(adapter, 'hasSession').mockImplementation(
    async (threadId) => threadId !== CUT_OFF,
  );
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventBus,
    eventStore: store,
    logger: { debug() {}, warn() {} },
    personalConversationAccess: {
      canRead: (callerId, sessionOwnerId) =>
        people.has(callerId) && sessionOwnerId === ownerId,
      ownerIds: (callerId) => (people.has(callerId) ? [ownerId] : undefined),
    },
  });
  cleanups.push(async () => {
    await service.shutdown();
    store.close();
  });
  service.initialize();
  await awaitSessionAttachmentSettled(service);

  app.route(
    '/api/orchestration',
    createOrchestrationRoutes(service, {
      eventBus,
      logger: { debug() {} },
      resolvePrincipal: runtime.principal,
      isRequestPrincipalCurrent: (request) =>
        isRuntimeRequestPrincipalCurrent(request, security),
      mayRespondToInputRequest: (request) =>
        runtimeRequestPrincipalMayAccessHttpRoute(request, security, {
          method: 'POST',
          path: '/api/orchestration/commands',
        }),
    }),
  );
  const projection = new AttentionProjectionService(
    { list: async () => [] } as never,
    service,
    { getRunConsole: async () => ({ gates: [] }) } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      list: () => [
        {
          id: 'change-1',
          path: 'docs/ferry.md',
          changeType: 'edit',
          sourceRuntime: 'claude',
          contentKind: 'text',
          projectId: 'harbour',
          createdAt: AT,
          updatedAt: AT,
        },
      ],
    } as never,
    async () =>
      ({
        items: [
          {
            reviewSessionRef: 'review-1',
            sessionName: 'Ferry times',
            workflowSubjectRef: 'ferry',
            projectSlug: 'harbour',
            pendingDecisions: 1,
            updatedAt: AT,
          },
        ],
        unavailableProjects: [],
      }) as never,
  );
  app.onError((error, c) => c.text(String(error.stack), 500));
  app.route(
    '/api/attention',
    createAttentionRoutes(
      projection,
      runtimeAttentionRouteOptions({
        readAuthorityForRequest: (request) =>
          sessionReadAuthorityFromRequest(
            runtime.principal(new Context(request)).id,
            undefined,
            undefined,
          ),
        readableProjectSlugs: async () => new Set(['harbour']),
        isProjectMemberCaller: async () => false,
        resolvePrincipal: runtime.principal,
        security,
        stationControlDispatchScope: undefined,
        chats: service,
      }),
    ),
  );
  const read = async (who: keyof typeof devices) => {
    const response = await runtime.call('/api/attention', devices[who], {});
    if (response.status !== 200) throw new Error(await response.text());
    return ((await response.json()) as { data: AttentionProjection }).data;
  };
  /** What the route behind Allow and Send says to this device. */
  const answers = async (who: keyof typeof devices, threadId: string) => {
    const response = await runtime.call(
      '/api/orchestration/commands',
      devices[who],
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'respondToRequest',
          threadId,
          requestId: 'ask',
          decision: 'accept',
        }),
      },
    );
    return response.status;
  };
  return { devices, read, answers };
}

const entries = [
  ['a question', (item: AttentionItem) => item.sessionId === QUESTION],
  ['an approval', (item: AttentionItem) => item.sessionId === APPROVAL],
  ['a chat that failed', (item: AttentionItem) => item.sessionId === FAILED],
  [
    'work that was cut off',
    (item: AttentionItem) => item.sessionId === CUT_OFF,
  ],
  [
    'a proposed change',
    (item: AttentionItem) => item.kind === 'proposed-change',
  ],
  ['a paused review', (item: AttentionItem) => item.kind === 'gate-review'],
] as const;

test('an entry counts for the owner and a writer, and only stands open for a reader', async () => {
  const { read } = await station();
  const seen = {
    owner: await read('owner'),
    writer: await read('writer'),
    reader: await read('reader'),
  };
  for (const [name, isIt] of entries) {
    const counts = Object.fromEntries(
      Object.entries(seen).map(([who, { items }]) => {
        const found = items.filter(isIt);
        expect({ name, who, listed: found.length }).toEqual({
          name,
          who,
          listed: 1,
        });
        return [who, isNeedsYouAttentionItem(found[0]!)];
      }),
    );
    expect({ name, ...counts }).toEqual({
      name,
      owner: true,
      writer: true,
      reader: false,
    });
  }
  expect(seen.owner.needsYouCount).toBe(entries.length);
  expect(seen.writer.needsYouCount).toBe(entries.length);
  expect(seen.reader.needsYouCount).toBe(0);
  expect(seen.reader.needsYouCountByProject).toEqual({});
});

test.each([QUESTION, APPROVAL])(
  '%s counts for exactly those whom its route admits',
  async (threadId) => {
    const { read, answers } = await station();
    for (const who of ['reader', 'writer'] as const) {
      const item = (await read(who)).items.find(
        ({ sessionId }) => sessionId === threadId,
      )!;
      const status = await answers(who, threadId);
      expect({ who, admitted: status !== 403 }).toEqual({
        who,
        admitted: isNeedsYouAttentionItem(item),
      });
    }
  },
);
