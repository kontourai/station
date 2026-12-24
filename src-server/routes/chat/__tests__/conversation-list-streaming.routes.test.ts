// #6915: the inbox must load while a session stores events without a pause.
import { join } from 'node:path';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConversationHistoryReadService } from '../../../services/orchestration/conversation-history-read-service.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { SessionInventoryReader } from '../../../services/orchestration/session-inventory-reader.js';
import { createGlobalConversationRoutes } from '../conversations.js';

const makeTempDir = trackTempDirs();
const authority = sessionReadAuthorityFromRequest(
  'owner-alpha',
  undefined,
  undefined,
);
const at = (index: number) =>
  new Date(Date.UTC(2026, 7, 8, 12, 0, 0, index)).toISOString();
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

test('#6915: GET / answers while a session stores an event during every read', async () => {
  const store = new EventStore(
    join(makeTempDir('station-list-streaming-'), 'orchestration.sqlite'),
  );
  cleanups.push(() => store.close());
  for (const [index, threadId] of ['stream', 'quiet'].entries()) {
    const base = { threadId, provider: 'claude', createdAt: at(index) };
    store.upsertSession({ ...base, status: 'ready', updatedAt: at(index) });
    store.appendEvent({
      ...base,
      eventId: `${threadId}-started`,
      sessionId: threadId,
      method: 'session.started',
      metadata: { userId: authority.userId, agentSlug: 'claude' },
    });
  }

  let stored = 0;
  const stream = () => {
    stored += 1;
    const createdAt = at(100 + stored);
    const session = store.readSessionByThread('stream');
    if (!session) throw new Error('Expected the streaming session');
    store.upsertSession({ ...session, updatedAt: createdAt });
    store.appendEvent({
      threadId: 'stream',
      provider: 'claude',
      createdAt,
      eventId: `delta-${stored}`,
      method: 'content.text-delta',
      turnId: 't',
      itemId: 'item',
      delta: 'word ',
    });
  };
  // A timer alone would let a fast host finish between two events. Storing one
  // after each worker read makes every read overlap the stream.
  const { rankHistory, historyFacts } = SessionInventoryReader.prototype;
  const rank = vi
    .spyOn(SessionInventoryReader.prototype, 'rankHistory')
    .mockImplementation(async function (this: SessionInventoryReader, ...args) {
      const result = await rankHistory.apply(this, args);
      stream();
      return result;
    });
  const facts = vi
    .spyOn(SessionInventoryReader.prototype, 'historyFacts')
    .mockImplementation(async function (this: SessionInventoryReader, ...args) {
      const result = await historyFacts.apply(this, args);
      stream();
      return result;
    });
  const timer = setInterval(stream, 20);
  cleanups.push(
    () => clearInterval(timer),
    () => rank.mockRestore(),
    () => facts.mockRestore(),
  );

  const history = new ConversationHistoryReadService({
    eventStore: store,
    canReadSession: () => true,
    hydratePersistedSession: (threadId) => store.readSessionByThread(threadId),
    loadedSessionForThread: () => undefined,
    observeAnswerability: (_threadId, _provider, observedAt) => ({
      threadAttachment: 'detached',
      providerRegistered: true,
      observedBy: 'test',
      observedAt,
    }),
  });
  const app = createGlobalConversationRoutes(
    new Map(),
    { getConversation: () => null },
    { info() {}, warn() {}, error() {}, debug() {} } as never,
    undefined,
    {
      listConversationHistoryPage: (
        caller: typeof authority,
        options: object,
      ) => history.list({ limit: 50, ...options, authority: caller }),
      successorConversationId: () => undefined,
    } as never,
    () => authority.userId,
    undefined,
    () => authority,
  );

  const response = await app.request('/');
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    data: { items: Array<{ id: string }> };
  };
  expect(body.data.items.map((item) => item.id).sort()).toEqual([
    'quiet',
    'stream',
  ]);
  expect(rank).toHaveBeenCalledOnce();
  expect(stored).toBeGreaterThanOrEqual(2);
});
