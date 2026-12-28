/** @vitest-environment jsdom */
import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const station = vi.hoisted(() => ({ items: [] as unknown[] }));
const connections = vi.hoisted(() => ({
  resolve: () => new Promise<never>(() => {}),
}));
vi.mock('../../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({
    status: 'verified',
    namespace: 'owner',
    observation: { environmentId: 'here' },
  }),
}));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../../connections/StationConnectionsContext', () => ({
  // No connection comes up: nothing is sent while this is looked at.
  useStationConnections: () => connections,
}));
vi.mock('../useScopedAttention', () => ({
  useScopedAttention: () => ({ attention: { items: station.items } }),
}));
vi.mock('../useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set<string>(),
}));
vi.mock('../useOutboundQueueFlush', () => ({
  useOutboundQueueFlush: () => {},
}));

import { unsentHere } from '../../components/notifications/unsent-here';
import {
  _resetOutboundQueueStorage,
  _setOutboundQueueStorage,
  outboundDispatch,
} from '../../lib/outboundQueue';
import { OutboundQueueFlushMount } from '../OutboundQueueFlushMount';

const failed = (clientTurnId: string) => ({
  clientTurnId,
  sessionId: 'menu',
  conversationId: 'menu',
  agentSlug: 'codex',
  content: 'And a second soup',
  station: {
    apiBase: 'https://here.test',
    environmentId: 'here',
    authorityNamespace: 'owner',
  },
  status: 'failed',
  attempts: 1,
  createdAt: Date.now(),
});
let stored: unknown;
beforeEach(() => {
  station.items = [];
  stored = [failed('known'), failed('only-here')];
  _setOutboundQueueStorage({
    getItem: async () => stored,
    setItem: async (_key, next) => {
      stored = next;
    },
  } as Parameters<typeof _setOutboundQueueStorage>[0]);
});
afterEach(() => {
  cleanup();
  _resetOutboundQueueStorage();
});
const page = () => (
  <QueryClientProvider client={new QueryClient()}>
    <OutboundQueueFlushMount apiBase="https://here.test" />
  </QueryClientProvider>
);
const here = () => unsentHere.get().map(({ id }) => id);

test('a message Station told about does not come back here once it was dealt with there', async () => {
  const view = render(page());
  await waitFor(() => expect(here()).toEqual(['known', 'only-here']));
  station.items = [
    {
      id: 'message-delivery:menu',
      kind: 'message-delivery',
      source: { threadId: 'menu', clientTurnIds: ['known'] },
    } as unknown as AttentionItem,
  ];
  view.rerender(page());
  await waitFor(async () =>
    expect(
      (await outboundDispatch.snapshot()).map(
        ({ clientTurnId }) => clientTurnId,
      ),
    ).toEqual(['only-here']),
  );
  // Sent again, edited or removed at Station.
  station.items = [];
  view.rerender(page());
  await waitFor(() => expect(here()).toEqual(['only-here']));
});
