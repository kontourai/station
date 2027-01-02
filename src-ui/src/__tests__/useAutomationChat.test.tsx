/** @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, test, vi } from 'vitest';

const fetchConversationById = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  fetchConversationById,
}));

import {
  automationChatId,
  useAutomationChat,
} from '../hooks/useAutomationChat';

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
const read = (id: string | undefined) =>
  renderHook(() => useAutomationChat(id, 'http://station.test'), {
    wrapper,
  });

test("reads the chat's name and Agent, and Station's own by its public name", async () => {
  fetchConversationById.mockResolvedValueOnce({
    agentSlug: 'release-notes',
    title: ' Release notes for 2.4 ',
  });
  const first = read('chat-1');
  expect(first.result.current.pending).toBe(true);
  await waitFor(() =>
    expect(first.result.current).toEqual({
      slug: 'release-notes',
      title: 'Release notes for 2.4',
      pending: false,
    }),
  );
  fetchConversationById.mockResolvedValueOnce({ agentSlug: 'default' });
  const second = read('chat-2');
  await waitFor(() => expect(second.result.current.slug).toBe('station'));
  expect(second.result.current.title).toBeUndefined();
});

test('a chat that is gone or cannot be read holds nothing up', async () => {
  fetchConversationById.mockResolvedValueOnce(null);
  const gone = read('chat-3');
  await waitFor(() => expect(gone.result.current.pending).toBe(false));
  expect(gone.result.current.slug).toBeUndefined();
  fetchConversationById.mockRejectedValueOnce(new Error('offline'));
  const failed = read('chat-4');
  await waitFor(() => expect(failed.result.current.pending).toBe(false));
  expect(failed.result.current.slug).toBeUndefined();
});

test('without a chat nothing is asked', () => {
  fetchConversationById.mockClear();
  expect(read(undefined).result.current.pending).toBe(false);
  expect(fetchConversationById).not.toHaveBeenCalled();
  expect(
    automationChatId({ target: { kind: 'dedicated', agent: 'station' } }),
  ).toBeUndefined();
  expect(
    automationChatId({
      target: { kind: 'conversation', conversationId: 'chat-1' },
      projectId: 'project-1',
    }),
  ).toBeUndefined();
});
