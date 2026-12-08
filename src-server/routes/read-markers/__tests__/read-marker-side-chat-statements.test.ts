/**
 * #5865 (the Side chats preview): a read-marker summary for an agent
 * conversation builds its versions from an inventory page, and a version uses no
 * fork fact. It must not look at side chats, whatever the preview says, while
 * the conversation inventory itself looks at them only with the preview on.
 *
 * Real seam: a real event store and orchestration service behind the real
 * `/api/read-markers/summary` and `/api/conversations` routes, with a statement
 * recorder on the database.
 */
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  type SessionReadAuthority,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileConversationAcknowledgementStore } from '../../../services/orchestration/conversation-acknowledgement-store.js';
import { createConversationForkContext } from '../../../services/orchestration/conversation-fork-context.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import {
  ReadMarkerService,
  readMarkerPersonKey,
} from '../../../services/read-markers/read-marker-service.js';
import { FileReadMarkerStore } from '../../../services/read-markers/read-marker-store.js';
import { upgradeReadMarkerStore } from '../../../services/read-markers/read-marker-upgrade.js';
import {
  createAgentConversationVersionSource,
  createGlobalConversationRoutes,
} from '../../chat/conversations.js';
import { createReadMarkerRoutes } from '../read-marker-routes.js';

const OWNER = 'owner-alpha';
const THREAD = 'thread-1';
const SIDE = 'side-1';
const SIDE_STATEMENT = "relation = 'side-chat'";
const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn(),
  fatal: vi.fn(),
  child: vi.fn(),
} as never;

let dir: string;
const makeTempDir = trackTempDirs();
beforeEach(() => {
  dir = makeTempDir('read-marker-side-chat-');
});

function boot(previewOn: boolean) {
  const eventStore = new EventStore(join(dir, 'orchestration.sqlite'));
  const service = new OrchestrationService({
    adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
    eventBus: new EventBus(),
    eventStore,
    logger: { debug: vi.fn(), warn: vi.fn() },
  } as never);
  const authorityFor = (): SessionReadAuthority =>
    sessionReadAuthorityFromRequest(OWNER, undefined, undefined);
  const acknowledgements = new FileConversationAcknowledgementStore(dir);
  const store = new FileReadMarkerStore(dir);
  upgradeReadMarkerStore({
    store,
    events: eventStore,
    hosted: false,
    now: new Date('2026-11-12T00:00:00.000Z'),
  });
  const readMarkers = new ReadMarkerService({
    store,
    conversations: acknowledgements,
    personKeyFor: () =>
      readMarkerPersonKey({
        authority: authorityFor(),
        principal: () => ({ id: OWNER, kind: 'human', display: OWNER }),
      }),
    // As the runtime wires it: the orchestration service is the fork fact
    // reader, with no preview gate in front of it.
    agentConversations: createAgentConversationVersionSource({
      memoryAdapters: new Map(),
      sessionConversationReader: service,
      eventStore: service,
      authorityFor,
      conversationContent: eventStore,
    }),
    now: () => new Date('2026-11-12T00:00:00.000Z'),
  });
  const app = new Hono();
  app.route(
    '/api/read-markers',
    createReadMarkerRoutes({ service: readMarkers }),
  );
  app.route(
    '/api/conversations',
    createGlobalConversationRoutes(
      new Map(),
      { getConversation: () => null },
      logger,
      undefined,
      service as never,
      () => 'unused',
      acknowledgements,
      authorityFor,
      // The fork fact reader, behind the preview gate the route applies.
      service as never,
      undefined,
      undefined,
      readMarkers,
      undefined,
      undefined,
      {
        select: ({ enabled, disabled }) => (previewOn ? enabled() : disabled()),
      },
    ),
  );
  return { eventStore, app, service };
}

function seedParentAndSideChat(eventStore: EventStore) {
  eventStore.upsertSession({
    provider: 'claude',
    threadId: THREAD,
    status: 'ready',
    createdAt: '2026-11-11T10:00:00.000Z',
    updatedAt: '2026-11-11T10:00:00.000Z',
  });
  const at = (eventId: string, createdAt: string) => ({
    eventId,
    provider: 'claude' as const,
    threadId: THREAD,
    createdAt,
  });
  eventStore.appendEvent({
    ...at('started', '2026-11-11T10:00:00.000Z'),
    method: 'session.started',
    sessionId: THREAD,
    metadata: { userId: OWNER, agentSlug: 'claude' },
  } as never);
  eventStore.appendEvent({
    ...at('turn', '2026-11-11T10:00:01.000Z'),
    method: 'turn.started',
    turnId: 'turn-1',
    prompt: 'Explain it',
  } as never);
  eventStore.appendEvent({
    ...at('done', '2026-11-11T10:00:05.000Z'),
    method: 'turn.completed',
    turnId: 'turn-1',
  } as never);
  const snapshot = createConversationForkContext({
    forkEventId: `conversation-fork:${SIDE}`,
    sourceConversationId: THREAD,
    sourceAgent: 'claude',
    targetConversationId: SIDE,
    targetAgent: 'claude',
    ownerUserId: OWNER,
    createdAt: '2026-11-11T11:00:00.000Z',
    sourceTitle: 'Parent chat',
    branchPointTurnId: 'turn-1',
    messages: [
      { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Explain it' }] },
      {
        id: 'm2',
        role: 'assistant',
        parts: [{ type: 'text', text: 'Done.' }],
        metadata: { turnId: 'turn-1', answerEligible: true },
      },
    ],
    relation: 'side-chat',
  });
  eventStore.reserveConversationForkContext(snapshot);
  eventStore.publishConversationForkContext(
    {
      eventId: snapshot.forkEventId,
      provider: 'station',
      threadId: THREAD,
      method: 'conversation.forked',
      sourceConversationId: THREAD,
      targetConversationId: SIDE,
      targetAgent: 'claude',
      forkedAt: snapshot.createdAt,
      branchPointTurnId: 'turn-1',
      continuation: 'replay-seed',
      contextDigest: snapshot.digest,
      createdAt: snapshot.createdAt,
      relation: 'side-chat',
    } as never,
    snapshot.digest,
  );
}

describe.each([false, true])('with the Side chats preview %s', (previewOn) => {
  test('a read-marker summary for an agent conversation prepares no side chat statement; the inventory prepares one only with the preview on', async () => {
    const station = boot(previewOn);
    seedParentAndSideChat(station.eventStore);
    const statements: string[] = [];
    const original = DatabaseSync.prototype.prepare;
    const record = vi
      .spyOn(DatabaseSync.prototype, 'prepare')
      .mockImplementation(function (this: DatabaseSync, sql: string) {
        statements.push(sql);
        return original.call(this, sql);
      });
    try {
      const summary = await station.app.request('/api/read-markers/summary', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          targets: [{ kind: 'agent-conversation', conversationId: THREAD }],
        }),
      });
      expect(summary.status).toBe(200);
      // The read reached the conversation: it answered about it.
      expect(JSON.stringify(await json(summary))).toContain(THREAD);
      expect(
        statements.filter((sql) => sql.includes(SIDE_STATEMENT)),
        'the summary prepared a statement about side chats',
      ).toEqual([]);

      statements.length = 0;
      const inventory = await station.app.request('/api/conversations');
      expect(inventory.status).toBe(200);
      // The inventory itself looks at side chats exactly when the preview is on.
      expect(
        statements.some((sql) => sql.includes(SIDE_STATEMENT)),
        'the inventory read of side chats',
      ).toBe(previewOn);
    } finally {
      record.mockRestore();
      await station.service.shutdown();
      station.eventStore.close();
    }
  }, 60_000);
});
