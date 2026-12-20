/** @vitest-environment jsdom */

/**
 * The context ring's popover shows an Account row only for a host chat whose
 * reader the host grants access:manage; without the scope, and for a relay
 * chat, the row is omitted and no account read is made (lane O, O-SQ1 item 3
 * and the 4.5 popover row).
 */

import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, expect, type Mock, test, vi } from 'vitest';
import {
  conversationCapabilitiesFromAuthority,
  type StationConnection,
} from '../../../connections/station-connection';
import { SharedChatUsage } from '../ContextPercentage';
import { ContextUsagePopover } from '../ContextUsagePopover';

const station = 'https://station.example.test';
const host = vi.hoisted(() => ({ grant: 'operator' as 'operator' | 'reader' }));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.example.test',
    authorityKey: host.grant,
    isCurrent: () => true,
  }),
}));
vi.mock('../../../contexts/StatsContext', () => ({
  useStats: () => ({
    stats: null,
    loading: false,
    error: null,
    refetch: async () => undefined,
  }),
}));

let transport: Mock<
  (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>
>;
beforeEach(() => {
  host.grant = 'operator';
  transport = vi.fn(async (input: URL | RequestInfo) => {
    const path = new URL(String(input)).pathname;
    if (path === '/api/auth/authority')
      return Response.json({
        schemaVersion: 'station.authority-observation/v1',
        environmentId: 'test',
        principal: { kind: 'human', id: 'human:local:operator' },
        grant:
          host.grant === 'operator'
            ? { kind: 'operator' }
            : {
                kind: 'device',
                deviceId: 'reader',
                grantedScopes: ['orchestration:read'],
              },
      });
    if (path === '/api/connections/agent/claude/account-usage')
      return Response.json({
        success: true,
        data: {
          status: 'ok',
          fetchedAt: '2026-12-20T12:00:00Z',
          planLabel: 'Personal Max',
          windows: [
            {
              id: 'weekly',
              label: '7-day limit',
              usedPercent: 38,
              resetsAt: '2026-12-24T09:00:00Z',
            },
          ],
          exhausted: false,
        },
      });
    if (path.endsWith('/usage-tree'))
      return new Response(null, { status: 404 });
    throw new Error(`Unexpected request: ${path}`);
  });
  setClientCredentialResolver(() => ({
    origin: station,
    requestAuthority: {
      apiBase: station,
      authorityKey: host.grant,
      isCurrent: () => true,
    },
    transport,
  }));
});
afterEach(() => setClientCredentialResolver(undefined));

const requested = () =>
  transport.mock.calls.map(([url]) => new URL(String(url)).pathname);
const accountReads = () =>
  requested().filter((path) =>
    /\/(account-usage|accounts|quota|credential-usage)$/.test(path),
  );

const relayScope = {
  apiBase: station,
  authorityKey: 'viewer',
  isCurrent: () => true,
};
const relay: StationConnection = {
  routeKind: 'relay',
  environmentId: 'build',
  stationName: 'Build Box',
  stationKey: 'build',
  targetApiBase: station,
  requestScope: relayScope,
  authorityNamespace: 'viewer',
  runtimeKey: 'build-runtime',
  binding: {
    version: 1,
    environmentId: 'build',
    stationName: 'Build Box',
    affinity: {
      kind: 'peer',
      sourceEnvironmentId: 'local',
      sourceConnectionId: 'local',
      principalNamespace: 'viewer',
    },
  },
  capabilities: conversationCapabilitiesFromAuthority(
    {
      schemaVersion: 'station.authority-observation/v1',
      environmentId: 'build',
      principal: { kind: 'human', id: 'human:local:operator' },
      grant: { kind: 'operator' },
    },
    { remote: true, mutationAllowed: false },
  ),
  isCurrent: () => true,
};

function mount(readTarget: StationConnection | null = null) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <SharedChatUsage
        source={{
          agentSlug: 'agent',
          apiBase: station,
          conversationId: 'chat',
          scope: { apiBase: station, authorityKey: host.grant },
          account: { kind: 'subscription', id: 'claude', name: 'Claude' },
        }}
        readTarget={readTarget}
      >
        <ContextUsagePopover
          stats={null}
          percentage={25}
          anchorRef={createRef<HTMLButtonElement>()}
          onClose={vi.fn()}
          onDetails={vi.fn()}
        />
      </SharedChatUsage>
    </QueryClientProvider>,
  );
  return client;
}

test('an admin sees the account row from one account-usage read', async () => {
  mount();
  expect(
    await screen.findByText('Personal Max · 7-day limit · 62% left', {
      exact: false,
    }),
  ).toBeTruthy();
  expect(accountReads()).toEqual([
    '/api/connections/agent/claude/account-usage',
  ]);
});

test('without access:manage the account row is omitted and no account read is made', async () => {
  host.grant = 'reader';
  const client = mount();
  await vi.waitFor(() =>
    expect(
      client.getQueryState(['engine-account-authority', station, 'reader'])
        ?.status,
    ).toBe('success'),
  );
  await act(async () => {});
  expect(screen.queryByRole('region', { name: 'Account limits' })).toBeNull();
  expect(
    client.getQueryCache().findAll({ queryKey: ['engine-accounts'] }),
  ).toEqual([]);
  expect(accountReads()).toEqual([]);
});

test('a relay chat omits the account row and asks the host nothing about accounts', async () => {
  const client = mount(relay);
  expect(await screen.findByText('25%')).toBeTruthy();
  await act(async () => {});
  // The host's grant is never even asked: the relay withholds the read.
  const authority = client.getQueryState([
    'engine-account-authority',
    station,
    'operator',
  ]);
  expect(authority?.fetchStatus ?? 'idle').toBe('idle');
  expect(authority?.dataUpdatedAt ?? 0).toBe(0);
  expect(screen.queryByRole('region', { name: 'Account limits' })).toBeNull();
  expect(requested()).not.toContain('/api/auth/authority');
  expect(accountReads()).toEqual([]);
});
