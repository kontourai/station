/** @vitest-environment jsdom */

import { _setApiBase, conversationQueries } from '@kontourai/station-sdk';
import {
  QueryClient,
  QueryClientProvider,
  useMutationState,
} from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useAcknowledgeVisibleConversation } from '../components/chat-dock/useAcknowledgeVisibleConversation';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('a refused read waits for the next visible visit and retries the same content version once', async () => {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const key = conversationQueries.inventory().queryKey;
  const readState = { version: 12, seenVersion: 8, unread: true };
  const inventory = {
    pageParams: [undefined],
    pages: [{ items: [{ id: 'c1', readState }], hasMore: false }],
  };
  client.setQueryData(key, inventory);
  const cached = () =>
    client.getQueryData<typeof inventory>(key)?.pages[0]?.items[0]?.readState;
  const item = {
    id: 'c1',
    lifecycleLabel: 'Completed' as const,
    conversationUpdatedAt: '2026-10-28T10:05:00.000Z',
    readVersion: readState.version,
    unread: true,
  };
  _setApiBase('https://station.example.test');
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const requests: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        body: JSON.parse(String(init?.body)),
      });
      return requests.length === 1
        ? Response.json(
            { success: false, error: 'Unavailable' },
            { status: 503 },
          )
        : Response.json({ success: true });
    },
  );
  const { result, rerender, unmount } = renderHook(
    (visible: boolean) => {
      useAcknowledgeVisibleConversation(item, visible);
      return useMutationState({ select: (mutation) => mutation.state.status });
    },
    {
      initialProps: true,
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  try {
    await waitFor(() => expect(result.current).toEqual(['error']));
    expect(cached()).toEqual(readState);
    rerender(true);
    rerender(false);
    expect(requests).toHaveLength(1);
    rerender(true);
    expect(client.getMutationCache().getAll()).toHaveLength(2);
    await waitFor(() => expect(result.current).toEqual(['error', 'success']));
    expect(cached()).toEqual({ version: 12, seenVersion: 12, unread: false });
    rerender(false);
    rerender(true);
    const expected = {
      url: 'https://station.example.test/api/conversations/c1/acknowledgement',
      body: { updatedAt: item.conversationUpdatedAt, readVersion: 12 },
    };
    expect(requests).toEqual([expected, expected]);
    expect(client.getMutationCache().getAll()).toHaveLength(2);
  } finally {
    unmount();
    client.clear();
  }
});
