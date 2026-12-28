/** @vitest-environment jsdom */

/**
 * Whether a chat may read account limits is the HOST's answer: the hook reads
 * the host authority observation, never the scope of the conversation's own
 * connection, which for a chat on another Station may be an operator there
 * (lane O, O-SQ1 item 1; lane N, N-SQ1 item 1).
 */

import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, type Mock, test, vi } from 'vitest';
import { ConversationConnectionProvider } from '../../components/conversation/ConversationConnectionContext';
import { useCanManageAccess } from '../useCanManageAccess';

const hostBase = 'https://host.example.test';
const peerBase = 'https://peer.example.test';
const host = vi.hoisted(() => ({ grant: 'reader' as 'operator' | 'reader' }));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://host.example.test',
    authorityKey: `host-${host.grant}`,
    isCurrent: () => true,
  }),
}));

let transport: Mock<
  (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>
>;
beforeEach(() => {
  host.grant = 'reader';
  transport = vi.fn(async (input: URL | RequestInfo) => {
    const url = new URL(String(input));
    if (url.pathname !== '/api/auth/authority')
      throw new Error(`Unexpected request: ${url.href}`);
    const operator = url.origin === peerBase || host.grant === 'operator';
    return Response.json({
      schemaVersion: 'station.authority-observation/v1',
      environmentId: url.origin === peerBase ? 'peer' : 'host',
      principal: { kind: 'human', id: 'human:local:person' },
      grant: operator
        ? { kind: 'operator' }
        : {
            kind: 'device',
            deviceId: 'reader',
            grantedScopes: ['orchestration:read'],
          },
    });
  });
  setClientCredentialResolver((selector) => {
    const origin = selector ? new URL(selector.url).origin : hostBase;
    return {
      origin,
      requestAuthority: {
        apiBase: origin,
        authorityKey: selector?.requestScope?.authorityKey ?? origin,
        isCurrent: () => true,
      },
      transport,
    };
  });
});
afterEach(() => setClientCredentialResolver(undefined));

function renderInPeerChat() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const peerScope = {
    apiBase: peerBase,
    authorityKey: 'peer-operator',
    isCurrent: () => true,
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <ConversationConnectionProvider
        value={{ apiBase: peerBase, requestScope: peerScope }}
      >
        {children}
      </ConversationConnectionProvider>
    </QueryClientProvider>
  );
  const view = renderHook(() => useCanManageAccess(), { wrapper });
  return { ...view, client };
}

const asked = () =>
  transport.mock.calls.map(([input]) => new URL(String(input)).origin);

test('reads the host authority, not a conversation connection scope', async () => {
  const { result, client } = renderInPeerChat();
  await waitFor(() =>
    expect(
      client.getQueryState([
        'engine-account-authority',
        hostBase,
        'host-reader',
      ])?.status,
    ).toBe('success'),
  );
  expect(result.current).toBe(false);
  expect(asked()).toEqual([hostBase]);
});

test('the host operator grant admits, whatever the conversation connection', async () => {
  host.grant = 'operator';
  const { result } = renderInPeerChat();
  await waitFor(() => expect(result.current).toBe(true));
  expect(asked()).toEqual([hostBase]);
});
