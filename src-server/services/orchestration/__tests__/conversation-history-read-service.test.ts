import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  type HostedTenantRegistry,
  sessionReadAuthorityFromRequest,
  tenantId,
} from '@kontourai/station-contracts/tenancy';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { registerHistoryTitle } from '../conversation-history-query.js';
import { ConversationHistoryReadService } from '../conversation-history-read-service.js';
import { ConversationTurnActivityProjection } from '../conversation-turn-activity.js';
import { EventStore } from '../event-store.js';
import { SessionInventoryReader } from '../session-inventory-reader.js';

function readServiceOptions(eventStore: EventStore) {
  return {
    eventStore,
    canReadSession: vi.fn(() => true),
    hydratePersistedSession: (threadId: string) =>
      eventStore.readSessionByThread(threadId),
    loadedSessionForThread: () => undefined,
    observeAnswerability: () => ({
      threadAttachment: 'detached' as const,
      providerRegistered: true,
      observedBy: 'test',
      observedAt: '2026-08-08T12:00:00.000Z',
    }),
  };
}

const hostedRegistry: HostedTenantRegistry = {
  schemaVersion: 1,
  tenants: [
    { id: 'alpha' as any, authority: 'alpha.test' },
    { id: 'bravo' as any, authority: 'bravo.test' },
  ],
  authorityToTenant: {
    'alpha.test': 'alpha' as any,
    'bravo.test': 'bravo' as any,
  },
};

describe('ConversationHistoryReadService', () => {
  let directory: string;
  let eventStore: EventStore;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'conversation-history-read-'));
    eventStore = new EventStore(join(directory, 'orchestration.sqlite'));
  });

  afterEach(() => {
    eventStore.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const authority = sessionReadAuthorityFromRequest(
    'owner-alpha',
    undefined,
    undefined,
  );
  function seed(threadId: string, store = eventStore) {
    const createdAt = '2026-08-08T12:00:00.000Z';
    const base = { threadId, provider: 'claude', createdAt };
    store.upsertSession({ ...base, status: 'ready', updatedAt: createdAt });
    store.appendEvent({
      ...base,
      eventId: `${threadId}-started`,
      sessionId: threadId,
      method: 'session.started',
      metadata: {
        userId: authority.userId,
        agentSlug: 'claude',
        environmentId: 'local',
      },
    });
    return base;
  }

  test('a second writer changing history ownership discards the stale ranking before reading event tails', async () => {
    seed('private');
    const peer = new DatabaseSync(join(directory, 'orchestration.sqlite'));
    const rank = SessionInventoryReader.prototype.rankHistory;
    const scans = vi
      .spyOn(SessionInventoryReader.prototype, 'rankHistory')
      .mockImplementationOnce(async function (
        this: SessionInventoryReader,
        query,
        signal,
      ) {
        const result = await rank.call(this, query, signal);
        expect(result.page.records.map((row) => row.threadId)).toEqual([
          'private',
        ]);
        peer.exec(
          "UPDATE orchestration_conversation_history SET owner_user_id='someone-else'",
        );
        return result;
      });
    const facts = vi.spyOn(eventStore, 'conversationHistoryFacts');
    try {
      const reader = new ConversationHistoryReadService(
        readServiceOptions(eventStore),
      );
      expect((await reader.list({ authority, limit: 10 })).items).toEqual([]);
      expect(scans).toHaveBeenCalledTimes(2);
      expect(facts).not.toHaveBeenCalled();
    } finally {
      scans.mockRestore();
      peer.close();
    }
  });

  test('a prior Session leaving the tenant during projection loses its title and counts', async () => {
    const alpha = tenantId('alpha');
    const hosted = sessionReadAuthorityFromRequest(
      authority.userId,
      { tenantId: alpha },
      hostedRegistry,
    );
    const earlier = '2026-08-08T12:00:00.000Z';
    const later = '2026-08-08T12:01:00.000Z';
    for (const [threadId, createdAt, prompt] of [
      ['root', earlier, 'Continue'],
      ['successor', later, 'Current session title'],
    ] as const) {
      if (threadId === 'successor')
        eventStore.reserveNextConversationSession({
          conversationId: 'root',
          predecessorSessionId: 'root',
          proposedSessionId: threadId,
          createdAt,
        });
      const base = { threadId, createdAt, provider: 'claude' };
      eventStore.upsertSession({
        ...base,
        updatedAt: createdAt,
        status: 'ready',
        tenantExecutionContext: { tenantId: alpha, source: 'session' },
      });
      eventStore.appendEvent({
        ...base,
        eventId: `${threadId}-started`,
        method: 'session.started',
        sessionId: threadId,
        metadata: {
          userId: authority.userId,
          agentSlug: 'claude',
          environmentId: 'local',
        },
      });
      eventStore.appendEvent({
        ...base,
        eventId: `${threadId}-turn`,
        method: 'turn.started',
        turnId: threadId,
        prompt,
      });
    }
    // Assign it after continuation so the successor has an independent title.
    expect(
      eventStore.recordGeneratedConversationTitle(
        'root',
        'Earlier session title',
      ),
    ).toBe(true);
    const root = eventStore.readSessionByThread('root');
    if (!root) throw new Error('Expected a seeded root');
    const options = readServiceOptions(eventStore);
    const peer = new EventStore(join(directory, 'orchestration.sqlite'));
    try {
      const reader = new ConversationHistoryReadService({
        ...options,
        canReadSession: (id) =>
          eventStore.readSessionByThread(id)?.tenantExecutionContext
            ?.tenantId === alpha,
        observeAnswerability: vi
          .fn(options.observeAnswerability)
          .mockImplementationOnce(() => {
            peer.upsertSession({
              ...root,
              tenantExecutionContext: {
                tenantId: tenantId('bravo'),
                source: 'session',
              },
            });
            return options.observeAnswerability();
          }),
      });
      const input = { authority: hosted, limit: 1 };
      expect(reader.readPage(input).records[0]).toMatchObject({
        threadId: 'successor',
        title: 'Earlier session title',
        messageCount: 2,
        createdAt: earlier,
      });
      expect((await reader.list(input)).items).toMatchObject([
        {
          id: 'root',
          title: 'Current session title',
          messageCount: 1,
          createdAt: later,
        },
      ]);
    } finally {
      peer.close();
    }
  });

  /** What every streamed event does: touch the session row, then append. */
  function streamEvent(threadId: string, index: number) {
    const createdAt = new Date(
      Date.UTC(2026, 7, 8, 13, 0, 0, index),
    ).toISOString();
    const session = eventStore.readSessionByThread(threadId);
    if (!session) throw new Error('Expected a seeded session');
    eventStore.upsertSession({ ...session, updatedAt: createdAt });
    eventStore.appendEvent({
      threadId,
      provider: 'claude',
      createdAt,
      eventId: `${threadId}-delta-${index}`,
      method: 'content.text-delta',
      turnId: 't',
      itemId: 'item',
      delta: 'word ',
    });
  }

  /** Run `during` after the first facts read, and stream in every worker read. */
  function streamDuringReads(during?: () => void) {
    const { rankHistory, historyFacts } = SessionInventoryReader.prototype;
    let index = 0;
    const rank = vi
      .spyOn(SessionInventoryReader.prototype, 'rankHistory')
      .mockImplementation(async function (
        this: SessionInventoryReader,
        ...args
      ) {
        const result = await rankHistory.apply(this, args);
        streamEvent('stream', index++);
        return result;
      });
    const facts = vi
      .spyOn(SessionInventoryReader.prototype, 'historyFacts')
      .mockImplementation(async function (
        this: SessionInventoryReader,
        ...args
      ) {
        const result = await historyFacts.apply(this, args);
        streamEvent('stream', index++);
        if (facts.mock.calls.length === 1) during?.();
        return result;
      });
    return {
      rank,
      restore() {
        rank.mockRestore();
        facts.mockRestore();
      },
    };
  }

  test('#6915: a session that streams through every read does not restart the page', async () => {
    seed('stream');
    seed('quiet');
    const reads = streamDuringReads();
    try {
      const reader = new ConversationHistoryReadService(
        readServiceOptions(eventStore),
      );
      const page = await reader.list({ authority, limit: 10 });
      expect(page.items.map((item) => item.id).sort()).toEqual([
        'quiet',
        'stream',
      ]);
      expect(reads.rank).toHaveBeenCalledOnce();
    } finally {
      reads.restore();
    }
  });

  test.each([
    [
      'added',
      () => {
        seed('added');
      },
      ['added', 'quiet', 'stream'],
    ],
    [
      'moved to another owner',
      (peer: DatabaseSync) => {
        peer.exec(
          "UPDATE orchestration_conversation_history SET owner_user_id='someone-else' WHERE thread_id='quiet'",
        );
      },
      ['stream'],
    ],
    [
      'removed',
      (peer: DatabaseSync) => {
        peer.exec(
          "DELETE FROM orchestration_conversation_history WHERE thread_id='quiet'",
        );
      },
      ['stream'],
    ],
    [
      'changed in status',
      (peer: DatabaseSync) => {
        peer.exec(
          "UPDATE provider_session_state SET status='closed' WHERE thread_id='quiet'",
        );
      },
      ['quiet', 'stream'],
    ],
  ] as const)(
    '#6915: a session %s during a streamed read restarts the page once',
    async (_kind, change, expected) => {
      seed('stream');
      seed('quiet');
      const peer = new DatabaseSync(join(directory, 'orchestration.sqlite'));
      const reads = streamDuringReads(() => change(peer));
      try {
        const reader = new ConversationHistoryReadService(
          readServiceOptions(eventStore),
        );
        const page = await reader.list({ authority, limit: 10 });
        expect(page.items.map((item) => item.id).sort()).toEqual(expected);
        expect(reads.rank).toHaveBeenCalledTimes(2);
      } finally {
        reads.restore();
        peer.close();
      }
    },
  );

  test('rechecks visibility after the worker read and at delivery', async () => {
    for (const id of ['first', 'second', 'hidden']) seed(id);
    const options = readServiceOptions(eventStore);
    const visible = new Set(['first', 'second']);
    const reader = new ConversationHistoryReadService({
      ...options,
      canReadSession: (id) => visible.has(id),
      observeAnswerability: (id) => {
        if (id === 'first') visible.delete('second');
        return options.observeAnswerability();
      },
    });
    const facts = vi.spyOn(eventStore, 'conversationHistoryFacts');
    const sessions = vi.spyOn(eventStore, 'readSessionByThread');
    const page = await reader.list({ authority, limit: 10 });
    expect(sessions).toHaveBeenCalledTimes(3);
    expect(facts.mock.calls[0]?.[0].records.map((row) => row.threadId)).toEqual(
      ['second', 'first'],
    );
    expect(page.items.map((item) => item.id)).toEqual(['first']);
  });

  test('a personal owner alias revoked during projection cannot contribute to a returned page', async () => {
    seed('paired');
    const aliases = [authority.userId];
    const paired = sessionReadAuthorityFromRequest(
      'other',
      undefined,
      undefined,
    );
    const read = SessionInventoryReader.prototype.historyFacts;
    const facts = vi
      .spyOn(SessionInventoryReader.prototype, 'historyFacts')
      .mockImplementationOnce(async function (
        this: SessionInventoryReader,
        selection,
        signal,
      ) {
        const result = await read.call(this, selection, signal);
        aliases.splice(0);
        return result;
      });
    try {
      const reader = new ConversationHistoryReadService({
        ...readServiceOptions(eventStore),
        ownerUserIdsFor: () => aliases,
      });
      expect(
        (await reader.list({ authority: paired, limit: 10 })).items,
      ).toEqual([]);
      expect(facts).toHaveBeenCalledOnce();
    } finally {
      facts.mockRestore();
    }
  });

  test('reads archived event tails and preserves lifecycle stamps on streamed content', async () => {
    const base = seed('archived');
    eventStore.appendEvent({
      ...base,
      eventId: 'start',
      method: 'turn.started',
      turnId: 't',
      prompt: 'Read my saved conversation',
    });
    eventStore.appendEvent({
      ...base,
      eventId: 'end',
      method: 'turn.completed',
      turnId: 't',
    });
    const at = '2026-08-08T12:01:00.000Z';
    eventStore.appendEvent({
      ...base,
      createdAt: at,
      eventId: 'stamp',
      method: 'content.text-delta',
      turnId: 't',
      itemId: 'item',
      delta: 'sensitive transcript',
      sessionState: 'completed',
    });
    const reader = new ConversationHistoryReadService(
      readServiceOptions(eventStore),
    );
    const before = await reader.list({ authority, limit: 1 });
    expect(before.items[0]).toMatchObject({
      lifecycleState: 'completed',
      lifecycleChangedAt: at,
      environmentId: 'local',
    });
    expect(
      eventStore.runConversationRetention({
        days: 30,
        now: Date.now() + 40 * 86_400_000,
        runtimeBlocked: () => false,
      }).moved,
    ).toHaveLength(1);
    expect(await reader.list({ authority, limit: 1 })).toEqual(before);
  });

  test('refreshes only a stale activity seed and never sends transcript bodies over the worker port', async () => {
    const base = seed('stream');
    seed('quiet');
    eventStore.appendEvent({
      ...base,
      eventId: 'turn',
      turnId: 't',
      method: 'turn.started',
      prompt: 'private prompt',
      invocationId: 'i',
    });
    const projection = new ConversationTurnActivityProjection({
      eventStore,
      readTurnProgress: () => undefined,
      readRunningChildWork: () => [],
      logger: { warn: vi.fn() },
    });
    const read = SessionInventoryReader.prototype.historyFacts;
    const facts = vi
      .spyOn(SessionInventoryReader.prototype, 'historyFacts')
      .mockImplementationOnce(async function (
        this: SessionInventoryReader,
        selection,
        signal,
      ) {
        const result = await read.call(this, selection, signal);
        expect(result.activity.get('stream')?.openTurnId).toBe('t');
        expect(
          JSON.stringify(result, (_key, value) =>
            value instanceof Map ? [...value] : value,
          ),
        ).not.toContain('private prompt');
        eventStore.appendEvent({
          ...base,
          eventId: 'done',
          turnId: 't',
          method: 'turn.completed',
          invocationId: 'i',
        });
        return result;
      });
    try {
      const reader = new ConversationHistoryReadService({
        ...readServiceOptions(eventStore),
        activityProjection: projection,
      });
      const page = await reader.list({ authority, limit: 10 });
      expect(
        page.items.find((item) => item.id === 'stream')?.hasActiveTurn,
      ).toBe(false);
      expect(facts).toHaveBeenCalledTimes(2);
      expect(facts.mock.calls[1]?.[0]).toEqual({
        records: [],
        cold: ['stream'],
      });
      expect(projection.threadsNeedingSeed(['stream', 'quiet'])).toEqual([]);
    } finally {
      facts.mockRestore();
      projection.dispose();
    }
  });

  test('cancels a pending read and fails closed on store shutdown', async () => {
    seed('abort');
    const reader = new ConversationHistoryReadService(
      readServiceOptions(eventStore),
    );
    const controller = new AbortController();
    const pending = reader.list({
      authority,
      limit: 10,
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect((await reader.list({ authority, limit: 10 })).items).toHaveLength(1);
    const closing = reader.list({ authority, limit: 10 });
    eventStore.close();
    await expect(closing).rejects.toThrow(/closed/);
  });

  test.each(['memory', 'transaction'])(
    'keeps %s history reads on the connection that owns the rows',
    async (kind) => {
      const store = kind === 'memory' ? new EventStore(':memory:') : eventStore;
      const rank = vi.spyOn(SessionInventoryReader.prototype, 'rankHistory');
      const facts = vi.spyOn(SessionInventoryReader.prototype, 'historyFacts');
      const db = Reflect.get(store, 'db');
      if (!(db instanceof DatabaseSync))
        throw new Error('Expected the owning SQLite connection');
      try {
        if (kind === 'transaction') db.exec('BEGIN');
        seed('local', store);
        const reader = new ConversationHistoryReadService(
          readServiceOptions(store),
        );
        expect((await reader.list({ authority, limit: 10 })).items[0]?.id).toBe(
          'local',
        );
        expect(rank).not.toHaveBeenCalled();
        expect(facts).not.toHaveBeenCalled();
      } finally {
        rank.mockRestore();
        facts.mockRestore();
        if (kind === 'transaction') db.exec('ROLLBACK');
        else store.close();
      }
    },
  );

  test('excludes pre-ownership records in hosted mode and records their durable quarantine during the completed history upgrade', () => {
    eventStore.upsertSession({
      provider: 'claude',
      threadId: 'thread-unbound',
      status: 'ready',
      tenantExecutionContext: { tenantId: 'alpha' as any, source: 'session' },
      createdAt: '2026-08-08T12:00:00.000Z',
      updatedAt: '2026-08-08T12:00:00.000Z',
    });
    eventStore.appendEvent({
      eventId: 'thread-unbound-started',
      provider: 'claude',
      threadId: 'thread-unbound',
      createdAt: '2026-08-08T12:00:00.000Z',
      method: 'session.started',
      sessionId: 'thread-unbound',
      metadata: { agentSlug: 'claude' },
    });

    const reader = new ConversationHistoryReadService(
      readServiceOptions(eventStore),
    );
    const authority = sessionReadAuthorityFromRequest(
      'owner-alpha',
      { tenantId: 'alpha' as any },
      hostedRegistry,
    );

    expect(reader.readPage({ authority, limit: 50 })).toEqual({
      records: [],
      hasMore: false,
    });
    expect(eventStore.readConversationHistoryUpgrade()).toMatchObject({
      status: 'complete',
      quarantinedCount: 1,
    });
    expect(eventStore.listConversationHistoryQuarantine()).toEqual([
      expect.objectContaining({
        threadId: 'thread-unbound',
        reason: 'unbound',
      }),
    ]);
  });

  test('includes owner-bound pre-agent records in personal mode only when the existing authority check permits them', () => {
    eventStore.upsertSession({
      provider: 'claude',
      threadId: 'thread-personal-unbound',
      status: 'ready',
      createdAt: '2026-08-08T12:00:00.000Z',
      updatedAt: '2026-08-08T12:00:00.000Z',
    });
    eventStore.appendEvent({
      eventId: 'thread-personal-unbound-started',
      provider: 'claude',
      threadId: 'thread-personal-unbound',
      createdAt: '2026-08-08T12:00:00.000Z',
      method: 'session.started',
      sessionId: 'thread-personal-unbound',
      metadata: { userId: 'owner-alpha' },
    });
    const canReadSession = vi.fn(() => true);
    const reader = new ConversationHistoryReadService({
      ...readServiceOptions(eventStore),
      canReadSession,
    });
    const authority = sessionReadAuthorityFromRequest(
      'owner-alpha',
      undefined,
      undefined,
    );

    expect(reader.readPage({ authority, limit: 1 })).toMatchObject({
      records: [
        expect.objectContaining({ threadId: 'thread-personal-unbound' }),
      ],
      hasMore: false,
    });
    expect(canReadSession).toHaveBeenCalledWith(
      'thread-personal-unbound',
      authority,
    );
  });

  test('finds personal-account owner history for a paired reader and keeps the final Session ACL', () => {
    const at = '2026-08-08T12:00:00.000Z';
    for (const [threadId, userId] of [
      ['family-run', 'human:local:operator'],
      ['refused-run', 'human:device:eligible-owner'],
      ['unrelated-run', 'human:unrelated'],
    ] as const) {
      eventStore.upsertSession({
        provider: 'claude',
        threadId,
        status: 'ready',
        createdAt: at,
        updatedAt: at,
      });
      eventStore.appendEvent({
        eventId: `${threadId}-started`,
        provider: 'claude',
        threadId,
        method: 'session.started',
        sessionId: threadId,
        createdAt: at,
        metadata: { userId, agentSlug: 'claude' },
      });
    }
    const authority = sessionReadAuthorityFromRequest(
      'human:device:paired-reader',
      undefined,
      undefined,
    );
    const ownerUserIdsFor = vi.fn(() => [
      'human:local:operator',
      'human:device:eligible-owner',
    ]);
    const canReadSession = vi.fn(
      (threadId: string) => threadId !== 'refused-run',
    );
    const reader = new ConversationHistoryReadService({
      ...readServiceOptions(eventStore),
      ownerUserIdsFor,
      canReadSession,
    });

    expect(
      reader
        .readPage({ authority, limit: 10 })
        .records.map((row) => row.threadId),
    ).toEqual(['family-run']);
    expect(ownerUserIdsFor).toHaveBeenCalledExactlyOnceWith(authority);
    expect(canReadSession).toHaveBeenCalledWith('family-run', authority);
    expect(canReadSession).toHaveBeenCalledWith('refused-run', authority);
    expect(canReadSession).not.toHaveBeenCalledWith('unrelated-run', authority);
  });

  test('a short page ranks complete lineages and skips unrelated old titles', async () => {
    const root = seed('a-root');
    const title = 'Review the release notes';
    eventStore.appendEvent({
      ...root,
      eventId: 'first-turn',
      method: 'turn.started',
      turnId: 'first',
      prompt: title,
    });
    eventStore.reserveNextConversationSession({
      conversationId: root.threadId,
      predecessorSessionId: root.threadId,
      proposedSessionId: 'z-child',
      createdAt: root.createdAt,
    });
    seed('z-child');
    // Equal timestamps order by thread id. The root lies outside the
    // candidate prefix along with this unrelated conversation.
    for (const id of ['y', 'x', 'w']) seed(id);
    const other = seed('b');
    const unrelated = 'Inspect the unrelated backlog';
    eventStore.appendEvent({
      ...other,
      eventId: 'other-turn',
      method: 'turn.started',
      turnId: 'other',
      prompt: unrelated,
    });

    const database = Reflect.get(eventStore, 'db');
    if (!(database instanceof DatabaseSync))
      throw new Error('Expected the owning SQLite connection');
    const inspected = new Set<unknown>();
    registerHistoryTitle({
      function(name, options, fn) {
        database.function(name, options, (value) => {
          inspected.add(value);
          return fn(value);
        });
      },
    });
    const reader = new ConversationHistoryReadService(
      readServiceOptions(eventStore),
    );
    const first = reader.readPage({ authority, limit: 1 });
    expect(first.records).toMatchObject([
      { threadId: 'z-child', title, messageCount: 1 },
    ]);
    expect(inspected.has(title)).toBe(true);
    expect(inspected.has(unrelated)).toBe(false);

    const rest = await reader.list({
      authority,
      limit: 4,
      cursor: first.nextCursor,
    });
    expect(rest.items.map((item) => item.id)).toEqual(['y', 'x', 'w', 'b']);
    expect(rest.hasMore).toBe(false);
  });

  test('a prefix filled by a single lineage still finds the next conversation', async () => {
    seed('older');
    const root = seed('z0');
    let predecessorSessionId = root.threadId;
    for (const child of ['z1', 'z2', 'z3', 'z4']) {
      eventStore.reserveNextConversationSession({
        conversationId: root.threadId,
        predecessorSessionId,
        proposedSessionId: child,
        createdAt: root.createdAt,
      });
      seed(child);
      predecessorSessionId = child;
    }
    const reader = new ConversationHistoryReadService(
      readServiceOptions(eventStore),
    );
    const first = await reader.list({ authority, limit: 1 });
    expect(first.items.map((item) => item.id)).toEqual(['z0']);
    expect(first.hasMore).toBe(true);
    const second = await reader.list({
      authority,
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(second.items.map((item) => item.id)).toEqual(['older']);
    expect(second.hasMore).toBe(false);
  });

  test('tied cursors preserve scoped winners across fallback and short history pages', () => {
    const createdAt = '2026-08-08T12:00:00.000Z';
    const owner = authority.userId;
    const untagged = { userId: owner, agentSlug: 'claude' };
    const local = { ...untagged, environmentId: 'local' };
    for (const [threadId, predecessorSessionId, metadata, tenant = 'alpha'] of [
      ['t', undefined, local],
      ['u', 't', local],
      ['v', 'u', local],
      ['w', 'v', untagged],
      ['x', 'w', { ...untagged, agentSlug: 'codex' }],
      ['y', 'x', untagged, 'bravo'],
      ['z', 'y', { ...untagged, userId: 'paired' }],
      ['s', undefined, local],
      ['r', undefined, local],
      ['q', undefined, local],
    ] as const) {
      if (predecessorSessionId) {
        eventStore.reserveNextConversationSession({
          conversationId: 't',
          predecessorSessionId,
          proposedSessionId: threadId,
          createdAt,
        });
      }
      const base = { threadId, provider: 'claude', createdAt };
      eventStore.upsertSession({
        ...base,
        tenantExecutionContext: {
          tenantId: tenantId(tenant),
          source: 'session',
        },
        status: 'ready',
        updatedAt: createdAt,
      });
      eventStore.appendEvent({
        ...base,
        eventId: `${threadId}-started`,
        method: 'session.started',
        sessionId: threadId,
        metadata,
      });
      eventStore.appendEvent({
        ...base,
        eventId: `${threadId}-turn`,
        method: 'turn.started',
        turnId: threadId,
        // Keep distinct child titles instead of inheriting a named root.
        prompt: threadId === 't' ? 'Continue' : `Inspect session ${threadId}`,
      });
    }
    const reader = new ConversationHistoryReadService({
      ...readServiceOptions(eventStore),
      ownerUserIdsFor: () => ['paired', owner, 'paired'],
    });
    const hosted = sessionReadAuthorityFromRequest(
      owner,
      { tenantId: tenantId('alpha') },
      hostedRegistry,
    );
    // Hosted excludes y and z before ranking. In the unnamed environment
    // x then wins over w, so the agent filter hides that whole group.
    for (const [scope, winners] of [
      [hosted, ['v', 's', 'r', 'q']],
      [authority, ['z', 'v', 's', 'r', 'q']],
    ] as const) {
      const query = { authority: scope, agentSlug: 'claude' };
      const whole = reader.readPage({ ...query, limit: 10 });
      expect(whole.records.map((row) => row.threadId)).toEqual(winners);
      expect(whole.records.find((row) => row.threadId === 'v')).toMatchObject({
        environmentId: 'local',
        messageCount: 3,
        title: 'Inspect session u',
      });
      if (scope === authority)
        expect(whole.records[0]).toMatchObject({
          messageCount: 4,
          title: 'Inspect session w',
        });

      // The first four eligible sessions are siblings. After v the
      // prefix contains two siblings and exactly two guaranteed winners.
      let cursor: string | undefined;
      for (const [index, record] of whole.records.entries()) {
        const page = reader.readPage({ ...query, limit: 1, cursor });
        expect(page.records).toEqual([record]);
        expect(page.hasMore).toBe(index + 1 < winners.length);
        cursor = page.nextCursor;
      }
      expect(cursor).toBeUndefined();
    }
  });

  test('projects child Sessions into Environment-scoped conversation rows with the newest accepted model', async () => {
    eventStore.upsertSession({
      provider: 'claude',
      threadId: 'same-conversation',
      status: 'ready',
      createdAt: '2026-08-08T12:00:00.000Z',
      updatedAt: '2026-08-08T12:00:00.000Z',
    });
    let predecessorSessionId = 'same-conversation';
    const appendChild = (input: {
      threadId: string;
      conversationId: string;
      environmentId: string;
      model: string;
      at: string;
    }) => {
      eventStore.reserveNextConversationSession({
        conversationId: input.conversationId,
        predecessorSessionId,
        proposedSessionId: input.threadId,
        createdAt: input.at,
      });
      predecessorSessionId = input.threadId;
      eventStore.upsertSession({
        provider: 'claude',
        threadId: input.threadId,
        status: 'ready',
        createdAt: input.at,
        updatedAt: input.at,
      });
      eventStore.appendEvent({
        eventId: `${input.threadId}-started`,
        provider: 'claude',
        threadId: input.threadId,
        createdAt: input.at,
        method: 'session.started',
        sessionId: input.threadId,
        metadata: {
          userId: 'owner-alpha',
          agentSlug: 'claude',
          conversationId: input.conversationId,
          environmentId: input.environmentId,
        },
      });
      eventStore.appendEvent({
        eventId: `${input.threadId}-configured`,
        provider: 'claude',
        threadId: input.threadId,
        createdAt: input.at,
        method: 'session.configured',
        sessionId: input.threadId,
        metadata: {
          conversationId: input.conversationId,
          environmentId: input.environmentId,
          modelSelectionReceipt: {
            requestedModel: input.model,
            appliedModel: input.model,
          },
        },
      });
      eventStore.appendEvent({
        eventId: `${input.threadId}-turn`,
        provider: 'claude',
        threadId: input.threadId,
        createdAt: input.at,
        method: 'turn.started',
        turnId: `${input.threadId}-turn`,
        prompt: `Work from ${input.threadId}`,
      });
    };

    appendChild({
      threadId: 'child-a-old',
      conversationId: 'same-conversation',
      environmentId: 'station-a',
      model: 'model-a-old',
      at: '2026-08-08T12:00:00.000Z',
    });
    appendChild({
      threadId: 'child-a-current',
      conversationId: 'same-conversation',
      environmentId: 'station-a',
      model: 'model-a-current',
      at: '2026-08-08T12:02:00.000Z',
    });
    appendChild({
      threadId: 'child-b-current',
      conversationId: 'same-conversation',
      environmentId: 'station-b',
      model: 'model-b-current',
      at: '2026-08-08T12:03:00.000Z',
    });

    const options = readServiceOptions(eventStore);
    const observedBeforeHeartbeat: string[] = [];
    let heartbeatRan = false;
    const reader = new ConversationHistoryReadService({
      ...options,
      observeAnswerability: (threadId) => {
        if (observedBeforeHeartbeat.length === 0) {
          setImmediate(() => {
            heartbeatRan = true;
          });
        }
        if (!heartbeatRan) observedBeforeHeartbeat.push(threadId);
        return options.observeAnswerability();
      },
    });
    const database = (eventStore as unknown as { db: DatabaseSync }).db;
    const prepare = database.prepare.bind(database);
    const modelQueries: string[] = [];
    const historyQueries: string[] = [];
    const prepared = vi.spyOn(database, 'prepare').mockImplementation((sql) => {
      if (
        String(sql).includes('AS model') &&
        String(sql).includes('appliedModel')
      )
        modelQueries.push(String(sql));
      if (String(sql).includes('AS row_rank')) historyQueries.push(String(sql));
      return prepare(sql);
    });
    const page = await reader.list({
      authority: sessionReadAuthorityFromRequest(
        'owner-alpha',
        undefined,
        undefined,
      ),
      limit: 10,
    });

    expect(historyQueries).toEqual([]);
    expect(modelQueries).toEqual([]);
    for (const [sql] of prepared.mock.calls)
      expect(sql).not.toMatch(
        /WITH RECURSIVE|ORDER BY sequence DESC\s+LIMIT (1000|\?)|COUNT\(\*\) FROM orchestration_events|ORDER BY conversationId, ordinal/i,
      );
    // Explain the same shared SQL on the reference connection.
    eventStore.listConversationHistoryPage({
      ownerUserId: 'owner-alpha',
      limit: 10,
    });
    eventStore.readLatestAcceptedConversationModel({
      conversationId: 'same-conversation',
      environmentId: 'station-a',
    });
    prepared.mockRestore();
    expect(heartbeatRan).toBe(true);
    expect(observedBeforeHeartbeat).toHaveLength(1);
    expect(historyQueries).toHaveLength(1);
    const historyPlan = database
      .prepare(`EXPLAIN QUERY PLAN ${historyQueries[0]}`)
      .all({ take: 11 }, 'owner-alpha')
      .map((row) => String(row.detail))
      .join('\n');
    expect(historyPlan).toContain(
      'USING INDEX idx_events_environment_identity',
    );
    expect(historyPlan).not.toContain('idx_events_thread (thread_id=?)');
    expect(modelQueries.length).toBeGreaterThan(0);
    for (const sql of modelQueries) {
      const plan = database
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all('same-conversation', 'station-a')
        .map((row) => String(row.detail))
        .join('\n');
      expect(plan).toContain(
        'SEARCH e USING INDEX idx_events_accepted_model (thread_id=?)',
      );
      expect(plan).toContain(
        'SEARCH environment_event USING INDEX idx_events_environment_identity',
      );
      expect(plan).not.toContain('SCAN e');
    }
    expect(page.items).toEqual([
      expect.objectContaining({
        id: 'same-conversation',
        environmentId: 'station-b',
        acceptedModel: 'model-b-current',
      }),
      expect.objectContaining({
        id: 'same-conversation',
        environmentId: 'station-a',
        acceptedModel: 'model-a-current',
        title: 'Work from child-a-old',
        messageCount: 2,
        createdAt: '2026-08-08T12:00:00.000Z',
      }),
    ]);
    expect(page.items).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ acceptedModel: 'model-a-old' }),
      ]),
    );

    const firstPage = await reader.list({
      authority: sessionReadAuthorityFromRequest(
        'owner-alpha',
        undefined,
        undefined,
      ),
      limit: 1,
    });
    expect(firstPage).toMatchObject({
      hasMore: true,
      items: [
        expect.objectContaining({
          id: 'same-conversation',
          environmentId: 'station-b',
          acceptedModel: 'model-b-current',
        }),
      ],
    });
    expect(firstPage.nextCursor).toBeTypeOf('string');
    const secondPage = await reader.list({
      authority: sessionReadAuthorityFromRequest(
        'owner-alpha',
        undefined,
        undefined,
      ),
      limit: 1,
      cursor: firstPage.nextCursor,
    });
    expect(secondPage).toMatchObject({
      hasMore: false,
      items: [
        expect.objectContaining({
          id: 'same-conversation',
          environmentId: 'station-a',
          acceptedModel: 'model-a-current',
        }),
      ],
    });
  });

  test('immutable lineage wins over corrupt metadata and owner filtering happens before grouping', async () => {
    const db = (
      eventStore as unknown as {
        db: { prepare(sql: string): { run(...values: unknown[]): void } };
      }
    ).db;
    eventStore.upsertSession({
      provider: 'claude',
      threadId: 'lineaged-child',
      status: 'ready',
      createdAt: '2026-08-08T13:00:00.000Z',
      updatedAt: '2026-08-08T13:00:00.000Z',
    });
    db.prepare(
      'DELETE FROM orchestration_conversation_sessions WHERE session_id = ?',
    ).run('lineaged-child');
    db.prepare(
      `INSERT INTO orchestration_conversation_sessions
        (conversation_id, session_id, ordinal, predecessor_session_id, created_at)
       VALUES (?, ?, 0, NULL, ?)`,
    ).run(
      'canonical-conversation',
      'lineaged-child',
      '2026-08-08T13:00:00.000Z',
    );
    eventStore.appendEvent({
      eventId: 'lineaged-child-started',
      provider: 'claude',
      threadId: 'lineaged-child',
      createdAt: '2026-08-08T13:00:00.000Z',
      method: 'session.started',
      sessionId: 'lineaged-child',
      metadata: {
        userId: 'owner-alpha',
        agentSlug: 'claude',
        conversationId: 'corrupt-metadata-conversation',
        environmentId: 'station-a',
        modelSelectionReceipt: {
          requestedModel: 'chosen',
          appliedModel: 'chosen',
        },
      },
    });
    eventStore.appendEvent({
      eventId: 'lineaged-child-turn',
      provider: 'claude',
      threadId: 'lineaged-child',
      createdAt: '2026-08-08T13:00:01.000Z',
      method: 'turn.started',
      turnId: 'lineaged-child-turn',
      prompt: 'Owner alpha work',
    });

    eventStore.upsertSession({
      provider: 'claude',
      threadId: 'other-owner-child',
      status: 'ready',
      createdAt: '2026-08-08T13:01:00.000Z',
      updatedAt: '2026-08-08T13:01:00.000Z',
    });
    eventStore.appendEvent({
      eventId: 'other-owner-started',
      provider: 'claude',
      threadId: 'other-owner-child',
      createdAt: '2026-08-08T13:01:00.000Z',
      method: 'session.started',
      sessionId: 'other-owner-child',
      metadata: {
        userId: 'owner-bravo',
        agentSlug: 'claude',
        conversationId: 'canonical-conversation',
        environmentId: 'station-a',
      },
    });

    const page = await new ConversationHistoryReadService(
      readServiceOptions(eventStore),
    ).list({
      authority: sessionReadAuthorityFromRequest(
        'owner-alpha',
        undefined,
        undefined,
      ),
      limit: 10,
    });
    expect(page.items).toEqual([
      expect.objectContaining({
        id: 'canonical-conversation',
        environmentId: 'station-a',
        title: 'Owner alpha work',
        acceptedModel: 'chosen',
      }),
    ]);
    db.prepare(
      'DELETE FROM orchestration_conversation_sessions WHERE session_id = ?',
    ).run('lineaged-child');
    expect(
      eventStore.readLatestAcceptedConversationModel({
        conversationId: 'corrupt-metadata-conversation',
        environmentId: 'station-a',
      }),
    ).toBeUndefined();
    expect(
      (
        await new ConversationHistoryReadService(
          readServiceOptions(eventStore),
        ).list({
          authority: sessionReadAuthorityFromRequest(
            'owner-alpha',
            undefined,
            undefined,
          ),
          limit: 10,
        })
      ).items,
    ).toEqual([]);
  });

  test('inherits the latest prior accepted model until a later child applies an override', async () => {
    const conversationId = 'accepted-model-lineage';
    const addSession = (input: {
      sessionId: string;
      at: string;
      appliedModel?: string;
    }) => {
      eventStore.upsertSession({
        provider: 'claude',
        threadId: input.sessionId,
        status: 'ready',
        createdAt: input.at,
        updatedAt: input.at,
      });
      eventStore.appendEvent({
        eventId: `${input.sessionId}-started`,
        provider: 'claude',
        threadId: input.sessionId,
        createdAt: input.at,
        method: 'session.started',
        sessionId: input.sessionId,
        metadata: {
          userId: 'owner-alpha',
          agentSlug: 'claude',
          conversationId,
          environmentId: 'station-a',
        },
      });
      if (input.appliedModel) {
        eventStore.appendEvent({
          eventId: `${input.sessionId}-configured`,
          provider: 'claude',
          threadId: input.sessionId,
          createdAt: input.at,
          method: 'session.configured',
          sessionId: input.sessionId,
          metadata: {
            conversationId,
            environmentId: 'station-a',
            modelSelectionReceipt: {
              requestedModel: input.appliedModel,
              appliedModel: input.appliedModel,
            },
          },
        });
      }
      eventStore.appendEvent({
        eventId: `${input.sessionId}-turn`,
        provider: 'claude',
        threadId: input.sessionId,
        createdAt: input.at,
        method: 'turn.started',
        turnId: `${input.sessionId}-turn`,
        prompt: `Turn in ${input.sessionId}`,
      });
    };
    const authority = sessionReadAuthorityFromRequest(
      'owner-alpha',
      undefined,
      undefined,
    );
    const reader = new ConversationHistoryReadService(
      readServiceOptions(eventStore),
    );

    addSession({
      sessionId: conversationId,
      at: '2026-08-08T14:00:00.000Z',
      appliedModel: 'root-model',
    });
    eventStore.reserveNextConversationSession({
      conversationId,
      predecessorSessionId: conversationId,
      proposedSessionId: 'child-without-receipt',
      createdAt: '2026-08-08T14:01:00.000Z',
    });
    addSession({
      sessionId: 'child-without-receipt',
      at: '2026-08-08T14:01:00.000Z',
    });
    expect((await reader.list({ authority, limit: 10 })).items).toEqual([
      expect.objectContaining({
        id: conversationId,
        acceptedModel: 'root-model',
        title: `Turn in ${conversationId}`,
        messageCount: 2,
      }),
    ]);

    eventStore.reserveNextConversationSession({
      conversationId,
      predecessorSessionId: 'child-without-receipt',
      proposedSessionId: 'child-with-override',
      createdAt: '2026-08-08T14:02:00.000Z',
    });
    addSession({
      sessionId: 'child-with-override',
      at: '2026-08-08T14:02:00.000Z',
      appliedModel: 'override-model',
    });
    expect((await reader.list({ authority, limit: 10 })).items).toEqual([
      expect.objectContaining({
        id: conversationId,
        acceptedModel: 'override-model',
        messageCount: 3,
      }),
    ]);
  });

  test('#2309: a turn with more than 1,000 events since it started still reads running in the inbox', async () => {
    const threadId = 'long-turn';
    const at = '2026-08-08T15:00:00.000Z';
    eventStore.upsertSession({
      provider: 'claude',
      threadId,
      status: 'running',
      createdAt: at,
      updatedAt: at,
    });
    eventStore.appendEvent({
      eventId: `${threadId}-started`,
      provider: 'claude',
      threadId,
      createdAt: at,
      method: 'session.started',
      sessionId: threadId,
      metadata: { userId: 'owner-alpha', agentSlug: 'claude' },
    });
    eventStore.appendEvent({
      eventId: `${threadId}-turn`,
      provider: 'claude',
      threadId,
      createdAt: at,
      method: 'turn.started',
      turnId: 'long',
      prompt: 'a long turn',
    });
    for (let index = 0; index < 1_001; index += 1)
      eventStore.appendEvent({
        eventId: `${threadId}-delta-${index}`,
        provider: 'claude',
        threadId,
        createdAt: at,
        turnId: 'long',
        method: 'content.text-delta',
        itemId: 'item',
        delta: 'x',
      });
    const authority = sessionReadAuthorityFromRequest(
      'owner-alpha',
      undefined,
      undefined,
    );
    // The tail fold this carrier used before: its 1,000-event window no
    // longer holds the `turn.started`, so the turn reads not running.
    expect(
      (
        await new ConversationHistoryReadService(
          readServiceOptions(eventStore),
        ).list({
          authority,
          limit: 10,
        })
      ).items[0]?.hasActiveTurn,
    ).toBe(false);

    const projection = new ConversationTurnActivityProjection({
      eventStore,
      readTurnProgress: () => undefined,
      readRunningChildWork: () => [],
      logger: { warn: vi.fn() },
    });
    try {
      const [item] = (
        await new ConversationHistoryReadService({
          ...readServiceOptions(eventStore),
          activityProjection: projection,
        }).list({ authority, limit: 10 })
      ).items;
      expect(item?.hasActiveTurn).toBe(true);
      expect(item?.activity?.openTurn).toMatchObject({
        turnId: 'long',
        threadId,
      });
    } finally {
      projection.dispose();
    }
  });

  test('#2309: a stuck open turn on a retired child does not make the conversation read running', async () => {
    const root = 'stuck-root';
    const child = `${root}:session:current`;
    const addSession = (threadId: string, at: string) => {
      eventStore.upsertSession({
        provider: 'claude',
        threadId,
        status: 'ready',
        createdAt: at,
        updatedAt: at,
      });
      eventStore.appendEvent({
        eventId: `${threadId}-started`,
        provider: 'claude',
        threadId,
        createdAt: at,
        method: 'session.started',
        sessionId: threadId,
        metadata: { userId: 'owner-alpha', agentSlug: 'claude' },
      });
    };
    addSession(root, '2026-08-08T16:00:00.000Z');
    // The root crashed mid-turn and left no boundary row: its own fold reads
    // this turn open forever.
    eventStore.appendEvent({
      eventId: 'stuck-turn',
      provider: 'claude',
      threadId: root,
      createdAt: '2026-08-08T16:00:01.000Z',
      method: 'turn.started',
      turnId: 'stuck',
      prompt: 'before the crash',
    });
    eventStore.reserveNextConversationSession({
      conversationId: root,
      predecessorSessionId: root,
      proposedSessionId: child,
      createdAt: '2026-08-08T16:01:00.000Z',
    });
    addSession(child, '2026-08-08T16:01:00.000Z');
    eventStore.appendEvent({
      eventId: 'current-turn',
      provider: 'claude',
      threadId: child,
      createdAt: '2026-08-08T16:01:01.000Z',
      method: 'turn.started',
      turnId: 'current',
      prompt: 'after',
    });
    eventStore.appendEvent({
      eventId: 'current-done',
      provider: 'claude',
      threadId: child,
      createdAt: '2026-08-08T16:01:02.000Z',
      method: 'turn.completed',
      turnId: 'current',
    });
    const projection = new ConversationTurnActivityProjection({
      eventStore,
      readTurnProgress: () => undefined,
      readRunningChildWork: () => [],
      logger: { warn: vi.fn() },
    });
    try {
      const items = (
        await new ConversationHistoryReadService({
          ...readServiceOptions(eventStore),
          activityProjection: projection,
        }).list({
          authority: sessionReadAuthorityFromRequest(
            'owner-alpha',
            undefined,
            undefined,
          ),
          limit: 10,
        })
      ).items;
      expect(items).toHaveLength(1);
      expect(items[0]?.id).toBe(root);
      expect(items[0]?.hasActiveTurn).toBe(false);
      expect(items[0]?.activity?.openTurn).toBeUndefined();
    } finally {
      projection.dispose();
    }
  });

  test('#4266: lists every engine the conversation ran on, in lineage order, and the real finish time', async () => {
    const root = 'handoff-root';
    const addSession = (threadId: string, provider: string, at: string) => {
      eventStore.upsertSession({
        provider,
        threadId,
        status: 'ready',
        createdAt: at,
        updatedAt: at,
      });
      eventStore.appendEvent({
        eventId: `${threadId}-started`,
        provider,
        threadId,
        createdAt: at,
        method: 'session.started',
        sessionId: threadId,
        metadata: { userId: 'owner-alpha', agentSlug: 'station' },
      });
    };
    const turn = (threadId: string, provider: string, at: string) => {
      eventStore.appendEvent({
        eventId: `${threadId}-turn`,
        provider,
        threadId,
        createdAt: at,
        method: 'turn.started',
        turnId: `${threadId}-turn`,
        prompt: 'work',
      });
    };
    addSession(root, 'claude', '2026-10-28T10:00:00.000Z');
    turn(root, 'claude', '2026-10-28T10:00:01.000Z');
    const children = [
      [`${root}:session:codex-1`, 'codex', '2026-10-28T10:05:00.000Z'],
      [`${root}:session:claude-2`, 'claude', '2026-10-28T10:10:00.000Z'],
      [`${root}:session:codex-3`, 'codex', '2026-10-28T10:15:00.000Z'],
    ] as const;
    let predecessor = root;
    for (const [threadId, provider, at] of children) {
      eventStore.reserveNextConversationSession({
        conversationId: root,
        predecessorSessionId: predecessor,
        proposedSessionId: threadId,
        createdAt: at,
      });
      addSession(threadId, provider, at);
      predecessor = threadId;
    }
    const [current, currentProvider] = children[2];
    turn(current, currentProvider, '2026-10-28T10:15:01.000Z');
    eventStore.appendEvent({
      eventId: 'finished',
      provider: currentProvider,
      threadId: current,
      createdAt: '2026-10-28T10:20:00.000Z',
      method: 'turn.completed',
      turnId: `${current}-turn`,
    });
    // Bookkeeping after the finish moves `updatedAt`, never the finish time.
    eventStore.appendEvent({
      eventId: 'later-note',
      provider: currentProvider,
      threadId: current,
      createdAt: '2026-10-28T11:00:00.000Z',
      method: 'runtime.warning',
      severity: 'warning',
      message: 'later',
    });

    const items = (
      await new ConversationHistoryReadService(
        readServiceOptions(eventStore),
      ).list({
        authority: sessionReadAuthorityFromRequest(
          'owner-alpha',
          undefined,
          undefined,
        ),
        limit: 10,
      })
    ).items;

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: root,
      executionProviders: ['claude', 'codex'],
      lifecycleState: 'idle',
      lifecycleChangedAt: '2026-10-28T10:20:00.000Z',
    });
    expect(
      eventStore.readConversationExecutionProviders(['unknown-conversation']),
    ).toEqual(new Map());
  });

  test('never lists a NULL-owner record, even when the authority check would permit it', () => {
    eventStore.upsertSession({
      provider: 'claude',
      threadId: 'thread-personal-ownerless',
      status: 'ready',
      createdAt: '2026-08-08T12:00:00.000Z',
      updatedAt: '2026-08-08T12:00:00.000Z',
    });
    eventStore.appendEvent({
      eventId: 'thread-personal-ownerless-started',
      provider: 'claude',
      threadId: 'thread-personal-ownerless',
      createdAt: '2026-08-08T12:00:00.000Z',
      method: 'session.started',
      sessionId: 'thread-personal-ownerless',
      metadata: { agentSlug: 'claude' },
    });
    const authority = sessionReadAuthorityFromRequest(
      'owner-alpha',
      undefined,
      undefined,
    );
    const canReadSession = vi.fn(() => true);

    const reader = new ConversationHistoryReadService({
      ...readServiceOptions(eventStore),
      canReadSession,
    });
    // The owner-narrowed query never returns the ownerless row, so the
    // permissive predicate above is never even asked about it.
    expect(reader.readPage({ authority, limit: 1 }).records).toEqual([]);
    expect(canReadSession).not.toHaveBeenCalled();
  });

  test('excludes an owner and tenant bound row that is quarantined for a missing agent in hosted mode', () => {
    eventStore.upsertSession({
      provider: 'claude',
      threadId: 'thread-hosted-pre-agent',
      status: 'ready',
      tenantExecutionContext: { tenantId: 'alpha' as any, source: 'session' },
      createdAt: '2026-08-08T12:00:00.000Z',
      updatedAt: '2026-08-08T12:00:00.000Z',
    });
    eventStore.appendEvent({
      eventId: 'thread-hosted-pre-agent-started',
      provider: 'claude',
      threadId: 'thread-hosted-pre-agent',
      createdAt: '2026-08-08T12:00:00.000Z',
      method: 'session.started',
      sessionId: 'thread-hosted-pre-agent',
      metadata: { userId: 'owner-alpha' },
    });
    const reader = new ConversationHistoryReadService(
      readServiceOptions(eventStore),
    );
    const authority = sessionReadAuthorityFromRequest(
      'owner-alpha',
      { tenantId: 'alpha' as any },
      hostedRegistry,
    );

    expect(reader.readPage({ authority, limit: 1 })).toEqual({
      records: [],
      hasMore: false,
    });
  });
});
