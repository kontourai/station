/** @vitest-environment jsdom */

import { CONVERSATION_INTENT_SUMMARY_MAX_ITEMS } from '@kontourai/station-contracts/conversation-intent-summary';
import {
  STATION_ENGINE_DURABILITY,
  STEERING_ENGINE_DURABILITY,
} from '@kontourai/station-contracts/engine-capability-matrix';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { _setApiBase } from '../api-core';
import { listChatInventory } from '../client/conversations';
import { resolveConversationOpen } from '../conversation-open';
import {
  fetchConversationById,
  fetchSessionSummary,
  useConversationInventoryQuery,
  useConversationsQuery,
  useDeleteConversationMutation,
  useRegenerateConversationTitleMutation,
  useRenameConversationMutation,
} from '../query-domains/chatRuntimeConversations';
import { conversationQueries } from '../queryFactories';

function wrapperFor(client: QueryClient) {
  return function QueryWrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  };
}

function successResponse(): Response {
  return new Response(JSON.stringify({ success: true, data: {} }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * #1582: `fetchConversationById`'s `null` is the ONLY signal
 * `useChatDockActiveChatSync` has for "this id names nothing", and it drops the
 * `?chat=` pointer on it. It used to be returned for any `{success:false}`
 * envelope, and the conversations route emits that shape for a 500
 * (`conversationRouteFailure`), a 400 (reserved agent identity) and a 401 too —
 * so a transient blip during a reload silently discarded a real conversation's
 * pointer. `null` now means one thing: a 404 carrying THIS ROUTE's own
 * `{success:false}` envelope. A 404 from anything else -- a proxy, a stale
 * service worker, a misrouted base URL -- is an unresolved lookup and throws.
 */
describe('fetchConversationById distinguishes a miss from a failure', () => {
  function jsonResponse(body: unknown, status: number): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  test('a 404 carrying the route’s own envelope is a miss', async () => {
    _setApiBase('https://station.example.test');
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse(
            { success: false, error: 'Conversation not found' },
            404,
          ),
        ),
    );
    await expect(fetchConversationById('missing')).resolves.toBeNull();
  });

  test('a 404 that is not this route answering is unresolved, not a miss', async () => {
    // A reverse proxy, a stale service worker or a misrouted API base can
    // answer 404 for a conversation that exists, and none of them speak the
    // conversations route's envelope. Treating the status alone as absence
    // would clear a real conversation's `?chat=` pointer on their say-so.
    _setApiBase('https://station.example.test');
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response('<html>not found</html>', { status: 404 }),
        ),
    );
    await expect(
      fetchConversationById('real-conversation'),
    ).rejects.toMatchObject({ status: 404 });
  });

  test('a 404 whose JSON is some other shape is unresolved too', async () => {
    // Same class, one step subtler: valid JSON, but not this route's answer.
    _setApiBase('https://station.example.test');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ message: 'Not Found' }, 404)),
    );
    await expect(
      fetchConversationById('real-conversation'),
    ).rejects.toMatchObject({ status: 404 });
  });

  test.each([
    [500, 'Conversation lookup exploded'],
    [401, 'authentication required'],
    [400, 'reserved agent identity'],
  ])(
    'a %i throws with its status instead of reading as a miss',
    async (status, error) => {
      _setApiBase('https://station.example.test');
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(jsonResponse({ success: false, error }, status)),
      );
      await expect(
        fetchConversationById('real-conversation'),
      ).rejects.toMatchObject({ status, message: error });
    },
  );

  test('a resolved conversation is returned unchanged', async () => {
    _setApiBase('https://station.example.test');
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse(
            { success: true, data: { id: 'c1', agentSlug: 'codex' } },
            200,
          ),
        ),
    );
    await expect(fetchConversationById('c1')).resolves.toMatchObject({
      id: 'c1',
      agentSlug: 'codex',
    });
  });
});

describe('conversation-open callerAccess', () => {
  const unavailable = (callerAccess?: unknown) => ({
    status: 'unavailable',
    canContinue: false,
    recoveryActions: ['retry', 'start-new'],
    conversation: { id: 'c', title: 'Cool', agentSlug: 'codex' },
    transcript: { available: false, owner: 'runtime' },
    answerability: { answerable: true },
    ...(callerAccess === undefined ? {} : { callerAccess }),
  });
  const respond = (data: unknown) =>
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ success: true, data }), {
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

  test('reads an exact fresh context reservation without a provider Session', async () => {
    _setApiBase('https://station.example.test');
    const data = {
      ...unavailable(),
      status: 'fresh-context-ready',
      predecessorSessionId: 'old',
      reservedSessionId: 'reserved',
      transcript: { available: true, owner: 'runtime', messageCount: 2 },
      canContinue: true,
      recoveryActions: [],
    };
    respond(data);
    await expect(resolveConversationOpen('c')).resolves.toEqual(data);
    for (const malformed of [
      { reservedSessionId: 'old' },
      { predecessorSessionId: '' },
      { currentSessionId: 'reserved' },
      { execution: { sessionId: 'reserved' } },
      { nextTurnStartsSession: true },
      { continuationPending: true },
    ]) {
      respond({ ...data, ...malformed });
      await expect(resolveConversationOpen('c')).rejects.toMatchObject({
        kind: 'invalid-response',
      });
    }
  });

  test('passes the server-reported access through and tolerates its absence', async () => {
    _setApiBase('https://station.example.test');
    respond(unavailable({ continue: false, startChat: true }));
    await expect(resolveConversationOpen('c')).resolves.toMatchObject({
      callerAccess: { continue: false, startChat: true },
    });
    // An older server omits it: still a valid resolution, access unknown.
    respond(unavailable());
    const resolution = await resolveConversationOpen('c');
    expect(resolution.callerAccess).toBeUndefined();
  });

  test('rejects a malformed access value rather than reading it as unknown', async () => {
    _setApiBase('https://station.example.test');
    for (const callerAccess of [
      { continue: 'yes', startChat: true },
      { continue: true, startChat: 'yes' },
      { continue: true },
      null,
    ]) {
      respond(unavailable(callerAccess));
      await expect(
        resolveConversationOpen('c'),
        JSON.stringify(callerAccess),
      ).rejects.toMatchObject({ kind: 'invalid-response' });
    }
  });
});

describe('conversation-open adapter durability', () => {
  test.each([
    { name: 'older host', durability: undefined, accepted: true },
    {
      name: 'Station declaration',
      durability: STATION_ENGINE_DURABILITY,
      accepted: true,
    },
    {
      name: 'native declaration',
      durability: STEERING_ENGINE_DURABILITY,
      accepted: true,
    },
    ...[
      null,
      {},
      { ...STATION_ENGINE_DURABILITY, steerPlacement: { state: 'native' } },
      {
        ...STATION_ENGINE_DURABILITY,
        compaction: { state: 'none', detail: 'test', owner: 'guessed' },
      },
      {
        ...STATION_ENGINE_DURABILITY,
        steerPlacement: {
          state: 'native',
          detail: 'test',
          boundary: 'guessed',
        },
      },
      {
        ...STATION_ENGINE_DURABILITY,
        steerPlacement: { state: { toString: 'native' }, detail: 'test' },
      },
    ].map((durability, index) => ({
      name: `malformed declaration ${index}`,
      durability,
      accepted: false,
    })),
  ])(
    'opens $name only when the declaration is valid',
    async ({ durability, accepted }) => {
      _setApiBase('https://station.example.test');
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              success: true,
              data: {
                status: 'resolved',
                currentSessionId: 'c',
                canContinue: true,
                recoveryActions: [],
                answerability: { answerable: true },
                conversation: { id: 'c', title: 'Chat', agentSlug: 'codex' },
                transcript: {
                  available: true,
                  owner: 'runtime',
                  messageCount: 1,
                },
                execution: {
                  sessionId: 'c',
                  agentId: 'codex',
                  provider: 'codex',
                  durability,
                },
              },
            }),
            { headers: { 'Content-Type': 'application/json' } },
          ),
        ),
      );
      const request = resolveConversationOpen('c');
      if (!accepted) {
        await expect(request).rejects.toMatchObject({
          kind: 'invalid-response',
        });
        return;
      }
      const result = await request;
      if (result.status !== 'resolved')
        throw new Error('Expected a resolved conversation.');
      expect(result.execution?.durability).toEqual(durability);
    },
  );
});

describe('conversation intent summary normalization', () => {
  test('rejects hostile and unavailable conversation-open responses as typed failures', async () => {
    _setApiBase('https://station.example.test');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              status: 'resolved',
              canContinue: true,
              recoveryActions: [],
              // A guessed child must never become a valid open merely because
              // the outer envelope says success.
              currentSessionId: 'guessed-child',
              conversation: { id: 'c', title: 'Cool', agentSlug: 'codex' },
              transcript: { available: false, owner: 'runtime' },
              answerability: { answerable: true },
            },
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    await expect(resolveConversationOpen('c')).rejects.toMatchObject({
      kind: 'invalid-response',
    });

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    await expect(resolveConversationOpen('c')).rejects.toMatchObject({
      kind: 'network',
    });
  });

  test('preserves v2 ranges, usage, and observed references while rejecting future/corrupt payloads', async () => {
    _setApiBase('https://station.example.test');
    const payload = {
      version: 2,
      text: 'overview',
      overview: 'overview',
      goals: [],
      constraints: [],
      progress: [],
      nextSteps: [],
      reportedCompletion: [],
      relatedEvidenceRefs: [
        { kind: 'task-turn', taskId: 'task', turnId: 'turn', eventId: 'event' },
      ],
      verificationRefs: [
        {
          kind: 'task-turn',
          state: 'observed',
          taskId: 'task',
          turnId: 'turn',
          eventId: 'event',
        },
      ],
      model: 'model',
      generatedAt: '2026-08-01T00:00:00.000Z',
      sourceRange: {
        fromMessageId: 'm1',
        throughMessageId: 'm2',
        messageCount: 2,
      },
      sourceRanges: [
        { fromMessageId: 'm1', throughMessageId: 'm2', messageCount: 2 },
        { fromMessageId: 'm8', throughMessageId: 'm9', messageCount: 2 },
      ],
      sourceRevision: 'revision',
      sourceMessageCount: 4,
      partialMessageIncluded: false,
      contextBoundaryCount: 1,
      contextBoundaries: [
        {
          boundaryId: 'boundary',
          policy: 'empty-next-cold-start',
          priorTranscriptInjected: false,
        },
      ],
      generationUsage: { state: 'observed', inputTokens: 10, outputTokens: 20 },
      stale: false,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ success: true, data: payload }), {
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    const value = await fetchSessionSummary('station', 'conversation');
    expect(value?.sourceRanges).toHaveLength(2);
    expect(value?.generationUsage).toEqual({
      state: 'observed',
      inputTokens: 10,
      outputTokens: 20,
    });
    expect(value?.verificationRefs[0]).toMatchObject({
      taskId: 'task',
      eventId: 'event',
    });
    expect(value?.relatedEvidenceRefs[0]).toMatchObject({ taskId: 'task' });
    expect(value?.contextBoundaries[0]).toMatchObject({
      policy: 'empty-next-cold-start',
    });
    payload.relatedEvidenceRefs = Array.from(
      { length: CONVERSATION_INTENT_SUMMARY_MAX_ITEMS },
      (_, index) => ({
        kind: 'task-turn',
        taskId: `task-${index}`,
        turnId: `turn-${index}`,
        eventId: `event-${index}`,
      }),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ success: true, data: payload }), {
            headers: { 'Content-Type': 'application/json' },
          }),
        ),
      ),
    );
    expect(await fetchSessionSummary('station', 'conversation')).not.toBeNull();
    payload.relatedEvidenceRefs.push({
      kind: 'task-turn',
      taskId: 'task-over',
      turnId: 'turn-over',
      eventId: 'event-over',
    });
    expect(await fetchSessionSummary('station', 'conversation')).toBeNull();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ success: true, data: { version: 3 } }), {
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    expect(await fetchSessionSummary('station', 'conversation')).toBeNull();
  });
});

describe('conversation mutation cache coherence', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test('rename invalidates both legacy and global conversation lists', async () => {
    _setApiBase('https://station.example.test');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(successResponse()));
    const client = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useRenameConversationMutation(), {
      wrapper: wrapperFor(client),
    });

    await act(async () => {
      await result.current.mutateAsync({
        agentSlug: 'codex',
        conversationId: 'conversation-1',
        title: 'Renamed',
      });
    });

    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['conversations', 'codex'],
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: conversationQueries.inventory().queryKey,
    });
  });

  test('delete invalidates both legacy and global conversation lists', async () => {
    _setApiBase('https://station.example.test');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(successResponse()));
    const client = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useDeleteConversationMutation(), {
      wrapper: wrapperFor(client),
    });

    await act(async () => {
      await result.current.mutateAsync({
        agentSlug: 'codex',
        conversationId: 'conversation-1',
      });
    });

    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['conversations', 'codex'],
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: conversationQueries.inventory().queryKey,
    });
  });

  test('regenerate forwards the explicit manual-title replacement decision', async () => {
    _setApiBase('https://station.example.test');
    const fetchMock = vi.fn().mockResolvedValue(successResponse());
    vi.stubGlobal('fetch', fetchMock);
    const client = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    const { result } = renderHook(
      () => useRegenerateConversationTitleMutation(),
      { wrapper: wrapperFor(client) },
    );

    await act(async () => {
      await result.current.mutateAsync({
        agentSlug: 'codex',
        conversationId: 'conversation-1',
        replaceManualTitle: true,
      });
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://station.example.test/agents/codex/conversations/conversation-1/regenerate-title',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ replaceManualTitle: true }),
      }),
    );
  });
});

describe('conversation inventory query controls', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test('history follows recorded and file cursors through an empty page and keeps the recorded facts', async () => {
    _setApiBase('https://station.example.test');
    const recorded = {
      id: 'chat',
      source: 'runtime',
      title: 'Recorded title',
      archived: true,
      delegated: true,
      observedWorkspace: { branch: 'topic' },
      pullRequests: [{ number: 83 }],
    };
    const pages = [
      {
        items: [recorded],
        fileHistoryAvailable: true,
        hasMore: true,
        nextCursor: 'r1',
      },
      {
        items: [{ id: 'older', source: 'runtime' }],
        fileHistoryAvailable: true,
        hasMore: false,
      },
      { items: [], hasMore: true, nextCursor: 'f1' },
      {
        items: [
          { id: 'chat', source: 'store' },
          { id: 'file', source: 'store' },
        ],
        hasMore: false,
      },
    ];
    const requests: Record<string, string>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        requests.push(Object.fromEntries(new URL(input).searchParams));
        return Response.json({ success: true, data: pages.shift() });
      }),
    );
    const client = new QueryClient();
    const { result, rerender } = renderHook(
      () => useConversationInventoryQuery({ source: 'history', retry: false }),
      { wrapper: wrapperFor(client) },
    );
    await waitFor(() => expect(result.current.hasMore).toBe(true));
    const initialRows = result.current.data;
    rerender();
    expect(result.current.data).toBe(initialRows);
    for (const cursor of ['store:', 'store:f1', undefined]) {
      await act(async () => {
        const page = await result.current.loadMore();
        const loaded = page.data?.pages ?? [];
        expect(loaded[loaded.length - 1]?.nextCursor).toBe(cursor);
      });
    }
    await waitFor(() => expect(result.current.hasMore).toBe(false));
    expect(result.current.partial).toBe(false);
    expect(result.current.data).toMatchObject([
      { ...recorded, answerability: { answerable: true } },
      { id: 'older' },
      { id: 'file' },
    ]);
    expect(requests).toEqual([
      { source: 'runtime', limit: '50' },
      { source: 'runtime', limit: '50', cursor: 'r1' },
      { source: 'store', limit: '50', excludeRuntime: 'true' },
      { source: 'store', limit: '50', excludeRuntime: 'true', cursor: 'f1' },
    ]);
  });

  test('an older mixed host stays partial and only recorded chats are offered in runtime mode', async () => {
    _setApiBase('https://station.example.test');
    const items = [
      { id: 'recorded', source: 'runtime' },
      { id: 'file', source: 'store' },
    ];
    const fetchMock = vi.fn(async () =>
      Response.json({ success: true, data: { items, hasMore: false } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const client = new QueryClient();
    const { result } = renderHook(
      () => ({
        history: useConversationInventoryQuery({ source: 'history' }),
        recorded: useConversationInventoryQuery({ source: 'runtime' }),
        recent: useConversationInventoryQuery(),
        files: useConversationInventoryQuery({ source: 'store' }),
      }),
      { wrapper: wrapperFor(client) },
    );
    await waitFor(() => {
      for (const query of Object.values(result.current))
        expect(query.isSuccess).toBe(true);
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(result.current.history).toMatchObject({
      data: items,
      partial: true,
      hasMore: false,
    });
    expect(result.current.recorded).toMatchObject({
      data: [items[0]],
      partial: true,
      hasMore: false,
    });
    expect(result.current.recent).toMatchObject({
      data: items,
      partial: false,
    });
    expect(result.current.files).toMatchObject({
      data: [items[1]],
      partial: false,
    });
  });

  test('rejects invalid cursor sources before transport and stops on a stalled cursor', async () => {
    const base = 'https://station.example.test';
    const fetchMock = vi.fn(async () =>
      Response.json({
        success: true,
        data: {
          items: [],
          hasMore: true,
          nextCursor: 'same',
          fileHistoryAvailable: true,
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      listChatInventory(base, { cursor: 'unknown:page' }),
    ).rejects.toThrow(RangeError);
    await expect(
      listChatInventory(base, { source: 'runtime', cursor: 'store:' }),
    ).rejects.toThrow(RangeError);
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(
      listChatInventory(base, { cursor: 'runtime:same' }),
    ).resolves.toMatchObject({
      nextCursor: null,
      partial: true,
    });
  });

  test('forwards React Query cancellation to inventory fetch and cancels only after the final observer unmounts', async () => {
    _setApiBase('https://station.example.test');
    let requestSignal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            requestSignal = init?.signal ?? undefined;
            requestSignal?.addEventListener('abort', () =>
              reject(requestSignal?.reason),
            );
          }),
      ),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const first = renderHook(
      () => useConversationInventoryQuery({ cancelWhenInactive: true }),
      { wrapper: wrapperFor(client) },
    );
    const second = renderHook(
      () => useConversationInventoryQuery({ cancelWhenInactive: true }),
      { wrapper: wrapperFor(client) },
    );

    await waitFor(() => expect(requestSignal).toBeDefined());
    first.unmount();
    expect(requestSignal?.aborted).toBe(false);
    second.unmount();
    await waitFor(() => expect(requestSignal?.aborted).toBe(true));
  });

  test('does not expose a next page for a terminal inventory response', async () => {
    _setApiBase('https://station.example.test');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            data: { items: [], hasMore: false, nextCursor: 'ignored' },
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { result } = renderHook(
      () => useConversationInventoryQuery({ retry: false }),
      { wrapper: wrapperFor(client) },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.hasMore).toBe(false);
    expect(result.current.hasNextPage).toBe(false);
  });

  test('keeps the loaded inventory stable across caller renders and publishes the next page', async () => {
    _setApiBase('https://station.example.test');
    const firstPage = { id: 'newest' };
    const nextPage = { id: 'older' };
    const pageResponse = (items: { id: string }[], nextCursor?: string) =>
      Response.json({
        success: true,
        data: { items, hasMore: nextCursor !== undefined, nextCursor },
      });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(pageResponse([firstPage], 'older-page'))
        .mockResolvedValueOnce(pageResponse([nextPage])),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { result, rerender } = renderHook(
      () => useConversationInventoryQuery({ retry: false }),
      { wrapper: wrapperFor(client) },
    );

    await waitFor(() =>
      expect(result.current.data?.map(({ id }) => id)).toEqual(['newest']),
    );
    const firstInventory = result.current.data;
    rerender();
    expect(result.current.data).toBe(firstInventory);

    await act(async () => {
      await result.current.loadMore();
    });
    await waitFor(() =>
      expect(result.current.data?.map(({ id }) => id)).toEqual([
        'newest',
        'older',
      ]),
    );
    expect(result.current.hasMore).toBe(false);
  });

  test('projects the real next-page fetch state and failure state for history consumers', async () => {
    _setApiBase('https://station.example.test');
    let rejectSecondPage: ((error: Error) => void) | undefined;
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              success: true,
              data: {
                items: [{ id: 'newest' }],
                hasMore: true,
                nextCursor: 'older-page',
              },
            }),
            { headers: { 'Content-Type': 'application/json' } },
          ),
        )
        .mockImplementationOnce(
          () =>
            new Promise<Response>((_resolve, reject) => {
              rejectSecondPage = reject;
            }),
        ),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { result } = renderHook(
      () => useConversationInventoryQuery({ retry: false }),
      { wrapper: wrapperFor(client) },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    let nextPageResult: ReturnType<typeof result.current.loadMore>;
    act(() => {
      nextPageResult = result.current.loadMore();
    });
    await waitFor(() => expect(result.current.isFetchingNextPage).toBe(true));
    expect(result.current.loadingMore).toBe(true);

    let settledNextPage!: Awaited<ReturnType<typeof result.current.loadMore>>;
    await act(async () => {
      rejectSecondPage?.(new Error('offline'));
      settledNextPage = await nextPageResult!;
    });
    expect(settledNextPage.isFetchNextPageError).toBe(true);
    await waitFor(() => expect(result.current.loadMoreError).toBe(true));
    expect(result.current.loadMoreError).toBe(true);
    expect(result.current.hasMore).toBe(true);
  });

  test('honors a query-key gcTime default for the infinite inventory query', async () => {
    _setApiBase('https://station.example.test');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            data: { items: [], hasMore: false },
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryDefaults(conversationQueries.inventory().queryKey, {
      gcTime: 1_234,
    });
    const { result } = renderHook(() => useConversationInventoryQuery(), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(
      client
        .getQueryCache()
        .find({ queryKey: conversationQueries.inventory().queryKey })?.options
        .gcTime,
    ).toBe(1_234);
  });

  test('normalizes an agent route page envelope for existing array consumers', async () => {
    _setApiBase('https://station.example.test');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              items: [{ id: 'conversation-1' }],
              hasMore: true,
              nextCursor: 'opaque-next',
            },
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { result } = renderHook(() => useConversationsQuery('codex'), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(
      result.current.data?.map(
        (conversation: { id: string }) => conversation.id,
      ),
    ).toEqual(['conversation-1']);
  });
});

test('conversation open accepts declared execution metadata and refuses wrong-child or private snapshots', async () => {
  const data = {
    status: 'resolved',
    currentSessionId: 'child-b',
    canContinue: true,
    recoveryActions: [],
    answerability: { answerable: true },
    conversation: {
      id: 'conversation',
      title: 'Restored',
      agentSlug: 'claude-agent',
    },
    transcript: { available: true, owner: 'runtime', messageCount: 2 },
    execution: {
      sessionId: 'child-b',
      agentId: 'claude-agent',
      provider: 'claude',
      engineConnectionId: 'claude-connection',
      model: 'reported',
      acceptedModel: 'accepted',
    },
  };
  try {
    for (const execution of [
      data.execution,
      { ...data.execution, environment: { kind: 'current' } },
      {
        ...data.execution,
        environment: { kind: 'current' },
        executionAgentId: 'claude-runtime',
        expectedDefinitionFingerprint: `sha256:${'a'.repeat(64)}`,
      },
      {
        ...data.execution,
        environment: { kind: 'current' },
        provider: 'acp',
        engineConnectionId: 'opencode',
        model: 'zai-coding-plan/glm-5.3-flash',
      },
    ]) {
      const response = { ...data, execution };
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(Response.json({ success: true, data: response })),
      );
      await expect(
        resolveConversationOpen('conversation', 'https://station.example'),
      ).resolves.toEqual(response);
    }
    for (const execution of [
      { ...data.execution, sessionId: 'child-a' },
      { ...data.execution, agentId: 'codex-agent' },
      { ...data.execution, resumeCursor: 'private' },
      { ...data.execution, environment: { kind: 'peer' } },
      {
        ...data.execution,
        environment: { kind: 'current', endpoint: 'private' },
      },
      { ...data.execution, environment: null },
      { ...data.execution, environment: [] },
      { ...data.execution, executionAgentId: 'invalid/agent' },
      { ...data.execution, expectedDefinitionFingerprint: 'unbound' },
    ]) {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            Response.json({ success: true, data: { ...data, execution } }),
          ),
      );
      await expect(
        resolveConversationOpen('conversation', 'https://station.example'),
      ).rejects.toMatchObject({ kind: 'invalid-response' });
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

test('conversation open accepts a boolean or absent nextTurnStartsSession and refuses any other shape (#4179)', async () => {
  const data = {
    status: 'resolved',
    currentSessionId: 'child-b',
    canContinue: true,
    recoveryActions: [],
    answerability: { answerable: true },
    conversation: { id: 'conversation', title: 'Restored', agentSlug: 'agent' },
    transcript: { available: true, owner: 'runtime', messageCount: 2 },
  };
  const answer = (response: unknown) =>
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(Response.json({ success: true, data: response })),
    );
  try {
    for (const response of [
      data,
      { ...data, nextTurnStartsSession: true },
      { ...data, nextTurnStartsSession: false },
    ]) {
      answer(response);
      await expect(
        resolveConversationOpen('conversation', 'https://station.example'),
      ).resolves.toEqual(response);
    }
    for (const nextTurnStartsSession of ['true', 1, null, {}]) {
      answer({ ...data, nextTurnStartsSession });
      await expect(
        resolveConversationOpen('conversation', 'https://station.example'),
      ).rejects.toMatchObject({ kind: 'invalid-response' });
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

test('fork-ready opening accepts saved context and refuses invented runtime bindings', async () => {
  const data = {
    status: 'fork-ready',
    conversation: { id: 'fork', title: 'Saved fork', agentSlug: 'codex' },
    transcript: { available: true, owner: 'fork-context', messageCount: 2 },
    canContinue: true,
    answerability: { answerable: true },
    recoveryActions: [],
  };
  try {
    for (const extra of [
      {},
      { currentSessionId: 'invented' },
      { execution: { sessionId: 'invented' } },
    ]) {
      const response = { ...data, ...extra };
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(Response.json({ success: true, data: response })),
      );
      const opened = resolveConversationOpen('fork', 'https://station.example');
      if (Object.keys(extra).length === 0)
        await expect(opened).resolves.toEqual(data);
      else
        await expect(opened).rejects.toMatchObject({
          kind: 'invalid-response',
        });
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
