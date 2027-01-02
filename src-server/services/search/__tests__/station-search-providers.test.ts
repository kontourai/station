import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { UNIFIED_SEARCH_V1 } from '@kontourai/station-contracts/unified-search';
import { describe, expect, test, vi } from 'vitest';
import {
  createPersonalTaskSearchProvider,
  createStationMessageSearchProvider,
} from '../station-search-providers.js';
import { UnifiedSearchService } from '../unified-search-service.js';

const now = () => '2026-09-03T00:00:00.000Z';

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: 'task-1',
    projectId: 'alpha',
    title: 'Repair parser receipts',
    description: 'Keep exact failure evidence.',
    priority: 'normal',
    status: 'in_progress',
    createdBy: 'user-1',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-02T00:00:00.000Z',
    ...overrides,
  };
}

describe('Station unified-search providers', () => {
  test('awaits the authority-bound asynchronous message source and passes cancellation', async () => {
    const source = vi.fn(async (_request: unknown, signal?: AbortSignal) => {
      expect(signal).toBeInstanceOf(AbortSignal);
      await Promise.resolve();
      return [
        {
          conversationId: 'session',
          messageId: 'anchor:user',
          matchedEventId: 'exact',
          role: 'user' as const,
          excerpt: 'parser',
          title: 'Parser investigation',
        },
      ];
    });
    const service = new UnifiedSearchService([
      createStationMessageSearchProvider({
        authority: { mode: 'personal', stationId: 's' },
        source: { searchAuthorizedMessages: source },
      }),
    ]);
    expect(
      await service.search({ version: UNIFIED_SEARCH_V1, query: 'parser' }),
    ).toMatchObject({
      state: 'complete',
      results: [{ id: '["session","exact"]', title: 'Parser investigation' }],
    });
    source.mockRejectedValueOnce(new Error('unavailable'));
    expect(
      await service.search({ version: UNIFIED_SEARCH_V1, query: 'parser' }),
    ).toMatchObject({ state: 'unavailable', results: [] });
  });
  test('exact indexed events sharing a navigation anchor produce distinct unified identities', async () => {
    const service = new UnifiedSearchService([
      createStationMessageSearchProvider({
        authority: { mode: 'personal', stationId: 's' },
        source: {
          searchAuthorizedMessages: () =>
            ['event-a', 'event-b'].map((matchedEventId) => ({
              conversationId: 'session',
              messageId: 'turn:assistant',
              matchedEventId,
              role: 'assistant' as const,
              excerpt: 'parser',
            })),
        },
      }),
    ]);
    const result = await service.search({
      version: UNIFIED_SEARCH_V1,
      query: 'parser',
    });
    if (result.state === 'invalid') throw new Error('invalid result');
    expect(result.results.map((row) => row.id).sort()).toEqual([
      '["session","event-a"]',
      '["session","event-b"]',
    ]);
    expect(new Set(result.results.map((row) => row.key)).size).toBe(2);
    expect(result.results[0].openIntent).toMatchObject({
      messageId: 'turn:assistant',
      matchedEventId: expect.any(String),
    });
  });
  test('normalizes multiline display text and keeps valid sibling results', async () => {
    const service = new UnifiedSearchService([
      createPersonalTaskSearchProvider({
        stationId: 's',
        source: {
          listAuthorizedTasks: () => [
            task({ description: ' First line\r\nSecond\tline ' }),
            task({ id: 't2', description: '\n\t' }),
          ],
        },
      }),
      createStationMessageSearchProvider({
        authority: { mode: 'personal', stationId: 's' },
        source: {
          searchAuthorizedMessages: () => [
            {
              conversationId: 's1',
              messageId: 'm1',
              role: 'user',
              excerpt: ' parser\nmessage\ttext ',
            },
          ],
        },
      }),
    ]);
    const result = await service.search({
      version: UNIFIED_SEARCH_V1,
      query: 'parser',
    });
    expect(result.state).toBe('complete');
    if (result.state === 'invalid') throw new Error('invalid result');
    expect(result.results).toHaveLength(3);
    expect(
      result.results.find((result) => result.id === 'task-1')?.snippet,
    ).toBe('First line Second line');
    expect(
      result.results.find((result) => result.id === 't2')?.snippet,
    ).toBeUndefined();
    expect(
      result.results.find((result) => result.kind === 'message')?.snippet,
    ).toBe('parser message text');
  });
  test('maps only authority-filtered message matches into typed open intents', async () => {
    const searchAuthorizedMessages = vi.fn(() => [
      {
        conversationId: 'session-1',
        messageId: 'message-1',
        role: 'assistant' as const,
        excerpt: 'The parser receipt is ready.',
        projectSlug: 'alpha',
        agentSlug: 'station',
      },
    ]);
    const service = new UnifiedSearchService([
      createStationMessageSearchProvider({
        authority: { mode: 'personal', stationId: 'station-home-a' },
        source: { searchAuthorizedMessages },
        now,
      }),
    ]);

    const result = await service.search({
      version: UNIFIED_SEARCH_V1,
      query: 'parser',
    });

    expect(searchAuthorizedMessages).toHaveBeenCalledWith(
      {
        query: 'parser',
        limit: 9,
      },
      expect.any(AbortSignal),
    );
    if (result.state === 'invalid')
      throw new Error('unexpected invalid result');
    expect(result.results).toEqual([
      expect.objectContaining({
        id: JSON.stringify(['session-1', 'message-1']),
        kind: 'message',
        owner: { kind: 'station', stationId: 'station-home-a' },
        title: 'Agent response',
        scope: { projectId: 'alpha', sessionId: 'session-1' },
        openIntent: {
          kind: 'session-message',
          sessionId: 'session-1',
          messageId: 'message-1',
        },
      }),
    ]);
  });

  test('binds hosted message ownership and source scope to exact tenant authority', async () => {
    const searchAuthorizedMessages = vi.fn(() =>
      Array.from({ length: 9 }, (_, index) => ({
        conversationId: 'session-1',
        messageId: `message-${index}`,
        role: 'assistant' as const,
        excerpt: `Parser result ${index}`,
        projectSlug: 'alpha',
      })),
    );
    const service = new UnifiedSearchService([
      createStationMessageSearchProvider({
        authority: {
          mode: 'hosted',
          stationId: 'station-home-a',
          tenantId: 'tenant-a',
        },
        source: { searchAuthorizedMessages },
        now,
      }),
    ]);

    const result = await service.search({
      version: UNIFIED_SEARCH_V1,
      query: 'parser',
      filters: { projectId: 'alpha' },
    });

    expect(searchAuthorizedMessages).toHaveBeenCalledWith(
      {
        query: 'parser',
        limit: 9,
        projectId: 'alpha',
      },
      expect.any(AbortSignal),
    );
    if (result.state === 'invalid')
      throw new Error('unexpected invalid result');
    expect(result.state).toBe('partial');
    expect(result.results).toHaveLength(8);
    expect(result.results[0]?.owner).toEqual({
      kind: 'station',
      stationId: 'station-home-a',
      tenantId: 'tenant-a',
    });
    expect(result.sources[0]).toMatchObject({
      state: 'partial',
      reason: 'result-window',
    });
  });

  test('says that older answers are still being added, before any other reason', async () => {
    let pending = true;
    const match = (id: number) => ({
      conversationId: `session-${id}`,
      messageId: `message-${id}`,
      role: 'assistant' as const,
      excerpt: 'found',
    });
    const provider = createStationMessageSearchProvider({
      authority: { mode: 'personal', stationId: 'station-home-a' },
      source: {
        searchAuthorizedMessages: () => [match(1), match(2)],
        olderRepliesPending: () => pending,
      },
    });
    const ask = (limit: number) =>
      provider.search(
        { version: UNIFIED_SEARCH_V1, query: 'found', limit } as never,
        new AbortController().signal,
      );
    for (const limit of [1, 5])
      expect(await ask(limit)).toMatchObject({
        state: 'partial',
        reason: 'source-partial',
      });
    pending = false;
    expect(await ask(1)).toMatchObject({ reason: 'result-window' });
    expect(await ask(5)).toMatchObject({ state: 'available' });
  });

  test('refuses hosted message composition without tenant authority', () => {
    expect(() =>
      createStationMessageSearchProvider({
        authority: { mode: 'hosted', stationId: 'station-home-a' } as never,
        source: { searchAuthorizedMessages: () => [] },
      }),
    ).toThrow('Hosted message search requires tenant authority');
  });

  test('fails closed when a Project-scoped message source returns another Project', async () => {
    const provider = createStationMessageSearchProvider({
      authority: { mode: 'personal', stationId: 'station-home-a' },
      source: {
        searchAuthorizedMessages: () => [
          {
            conversationId: 'session-1',
            messageId: 'message-1',
            role: 'user',
            excerpt: 'Parser result from the wrong Project',
            projectSlug: 'beta',
          },
        ],
      },
      now,
    });

    await expect(
      provider.search(
        {
          version: UNIFIED_SEARCH_V1,
          query: 'parser',
          limit: 8,
          filters: { projectId: 'alpha' },
        },
        new AbortController().signal,
      ),
    ).resolves.toEqual({
      version: UNIFIED_SEARCH_V1,
      state: 'unavailable',
      reason: 'source-unavailable',
    });
  });

  test.each([
    ['needle', `${'İ'.repeat(300)} needle ${'tail '.repeat(200)}`, true],
    ['parser', 'unmatched description '.repeat(100), false],
    ['parser', 'short description', false],
  ])(
    'keeps Unicode snippet offsets and truncation truthful for %s',
    async (query, description, matched) => {
      const service = new UnifiedSearchService([
        createPersonalTaskSearchProvider({
          stationId: 's',
          source: {
            listAuthorizedTasks: () => [task({ title: query, description })],
          },
        }),
      ]);
      const outcome = await service.search({
        version: UNIFIED_SEARCH_V1,
        query,
      });
      if (outcome.state === 'invalid') throw new Error('invalid query');
      const snippet = outcome.results[0].snippet!;
      if (matched) expect(snippet).toContain('needle');
      expect(Buffer.byteLength(snippet, 'utf8')).toBeLessThanOrEqual(512);
      expect(snippet.endsWith('…')).toBe(description.length > 512);
    },
  );

  test('searches the personal Task authority with exact Project and Task filters', async () => {
    const listAuthorizedTasks = vi.fn(() => [
      task(),
      task({ id: 'task-2', projectId: 'beta', title: 'Parser elsewhere' }),
    ]);
    const service = new UnifiedSearchService([
      createPersonalTaskSearchProvider({
        stationId: 'station-home-a',
        source: { listAuthorizedTasks },
        now,
      }),
    ]);

    const result = await service.search({
      version: UNIFIED_SEARCH_V1,
      query: 'parser',
      filters: { kinds: ['task'], projectId: 'alpha', taskId: 'task-1' },
    });

    if (result.state === 'invalid')
      throw new Error('unexpected invalid result');
    expect(result.results).toEqual([
      expect.objectContaining({
        id: 'task-1',
        matchedFields: ['title'],
        openIntent: { kind: 'task', projectId: 'alpha', taskId: 'task-1' },
      }),
    ]);
  });

  test('ranks the partial Task window stably and keeps each match’s observation time', async () => {
    const tasks = [
      task({ id: 'first', description: 'First finding' }),
      task({ id: 'second', description: 'Second finding' }),
      task({ id: 'last', title: 'Parser fix', description: 'Best finding' }),
    ];
    let tick = 0;
    const provider = createPersonalTaskSearchProvider({
      stationId: 'station-home-a',
      source: { listAuthorizedTasks: () => tasks },
      now: () => new Date(Date.parse(now()) + tick++).toISOString(),
    });

    const page = await provider.search(
      { version: UNIFIED_SEARCH_V1, query: 'parser', limit: 2 },
      new AbortController().signal,
    );

    expect(page).toMatchObject({
      state: 'partial',
      reason: 'result-window',
      results: [
        {
          id: 'last',
          snippet: 'Best finding',
          currentness: { observedAt: '2026-09-03T00:00:00.002Z' },
        },
        {
          id: 'first',
          snippet: 'First finding',
          currentness: { observedAt: now() },
        },
      ],
    });
  });

  test('does not call a source excluded by an explicit kind filter', async () => {
    const listAuthorizedTasks = vi.fn(() => [task()]);
    const service = new UnifiedSearchService([
      createPersonalTaskSearchProvider({
        stationId: 'station-home-a',
        source: { listAuthorizedTasks },
        now,
      }),
    ]);

    const result = await service.search({
      version: UNIFIED_SEARCH_V1,
      query: 'parser',
      filters: { kinds: ['message'] },
    });

    expect(result).toEqual({
      version: UNIFIED_SEARCH_V1,
      state: 'complete',
      results: [],
      sources: [],
    });
    expect(listAuthorizedTasks).not.toHaveBeenCalled();
  });
});
