// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, test, vi } from 'vitest';

const read = vi.hoisted(() => vi.fn(async () => 'Held by its automation'));
vi.mock('../../automationChatHold', () => ({
  readAutomationChatHeldReason: read,
}));

import { useAutomationChatHold } from '../ConversationConnectionContext';

function hold(routeKind: 'host' | 'direct' | 'relay') {
  const client = new QueryClient();
  return renderHook(
    () =>
      useAutomationChatHold('session', {
        apiBase: `https://${routeKind}.test`,
        station: { routeKind },
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
}

test('a chat is asked whether an automation holds it, except on a paired Station', async () => {
  const relayed = hold('relay');
  for (const kind of ['host', 'direct'] as const) {
    const { result } = hold(kind);
    await waitFor(() => expect(result.current).toBe('Held by its automation'));
  }
  expect(relayed.result.current).toBeUndefined();
  expect(read.mock.calls.map((call: unknown[]) => call[1])).toEqual([
    'https://host.test',
    'https://direct.test',
  ]);
});
