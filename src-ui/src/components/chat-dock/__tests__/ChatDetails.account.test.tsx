/** @vitest-environment jsdom */

import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  ChatDetailsSetupSummary,
  ChatDetailsUsageSummary,
} from '../../coding-layout/ChatDetailsInspectorBlocks';
import { ChatDetailsUsage } from '../../conversation-stats/ChatDetailsUsage';
import { SharedChatUsage } from '../../conversation-stats/ContextPercentage';
import { ChatDetailsSetup } from '../ChatDetailsSetup';

const station = 'https://station.example.test';
const email = 'private-operator@example.test';
const accountId = 'private-account-observation';
const auth = vi.hoisted(() => ({ key: 'operator' }));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => {
    const authorityKey = auth.key;
    return {
      apiBase: station,
      authorityKey,
      isCurrent: () => authorityKey === auth.key,
    };
  },
}));
vi.mock('../../../contexts/StatsContext', () => ({
  useStats: () => ({
    stats: null,
    loading: false,
    error: null,
    refetch: async () => undefined,
  }),
}));
vi.mock('../../../contexts/NavigationContext', async (load) => ({
  ...(await load<typeof import('../../../contexts/NavigationContext')>()),
  useNavigation: () => ({ navigate: vi.fn() }),
}));

afterEach(() => {
  setClientCredentialResolver(undefined);
  auth.key = 'operator';
});

function mount({
  refuse = false,
  remote = false,
  readOnly = false,
  unbound = false,
  view = 'details' as 'details' | 'closed' | 'folded' | 'unfolded',
} = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const read = vi.fn(async (url: URL | RequestInfo) => {
    const path = new URL(String(url)).pathname;
    if (path === '/api/auth/authority')
      return Response.json({
        schemaVersion: 'station.authority-observation/v1',
        environmentId: 'test',
        principal: { kind: 'human', id: 'human:local:operator' },
        grant:
          auth.key === 'operator'
            ? { kind: 'operator' }
            : {
                kind: 'device',
                deviceId: 'reader',
                grantedScopes: ['orchestration:read'],
              },
      });
    if (path === '/api/connections/agent/claude/account-usage')
      return refuse
        ? Response.json(
            { error: { code: 'insufficient_scope' } },
            { status: 403 },
          )
        : Response.json({
            success: true,
            data: {
              status: 'ok',
              fetchedAt: '2026-12-20T12:00:00Z',
              planLabel: 'Personal Max',
              windows: [
                {
                  scope: 'account',
                  id: 'weekly',
                  label: '7-day limit',
                  durationSeconds: 604_800,
                  usedPercent: 38,
                  resetsAt: '2026-12-24T09:00:00Z',
                },
              ],
              exhausted: false,
              metadata: {
                identity: { email, accountId },
                capture: {
                  source: 'claude-oauth-usage',
                  unhandledFields: [],
                  excludedFields: [],
                  truncated: false,
                },
              },
            },
          });
    if (path.includes('usage-tree')) return new Response(null, { status: 404 });
    throw new Error(`Unexpected request: ${path}`);
  });
  setClientCredentialResolver(() => ({
    origin: station,
    requestAuthority: {
      apiBase: station,
      authorityKey: auth.key,
      isCurrent: () => true,
    },
    transport: read,
  }));
  const root = () => (
    <QueryClientProvider client={client}>
      <SharedChatUsage
        source={{
          agentSlug: 'agent',
          apiBase: station,
          conversationId: 'chat',
          scope: { apiBase: station, authorityKey: auth.key },
          ...(unbound
            ? {}
            : {
                account: {
                  kind: 'subscription',
                  id: 'claude',
                  name: 'Claude',
                },
              }),
        }}
        readTarget={null}
      >
        {view !== 'details' ? (
          <>
            {/* Details closed mounts none of its blocks; folded, only the
                section lines; unfolded, Usage's own block too. */}
            {view !== 'closed' && (
              <>
                <span>
                  <ChatDetailsSetupSummary />
                </span>
                <span>
                  <ChatDetailsUsageSummary />
                </span>
              </>
            )}
            {view === 'unfolded' && <ChatDetailsUsage />}
          </>
        ) : (
          <>
            <ChatDetailsSetup
              agent="Assistant"
              engine="Claude Code"
              model="Sonnet"
              modelBlockedReason={undefined}
              showNewSession={false}
              conversationCanMutate={!readOnly}
              stationName={remote ? 'Build Station' : undefined}
              toolServers={[
                {
                  name: 'Test tools',
                  scope: 'engine-config',
                  state: 'needs-auth',
                  error: 'Open https://tools.example.test/sign-in',
                },
              ]}
              toolServersReconnect
              // As ChatDock passes them: only a chat on this Station.
              manageToolServers={!remote}
              engineConnectionId={remote ? undefined : 'claude'}
            />
            {!remote && <ChatDetailsUsage />}
          </>
        )}
      </SharedChatUsage>
    </QueryClientProvider>
  );
  const rendered = render(root());
  const accountRequests = () =>
    read.mock.calls
      .map(([url]) => new URL(String(url)).pathname)
      .filter((path) =>
        /\/(account-usage|accounts|quota|credential-usage)$/.test(path),
      );
  return {
    ...rendered,
    accountRequests,
    client,
    read,
    rerenderGrant: () => rendered.rerender(root()),
  };
}

test('Details shows the plan and limits once, in Usage, from one scoped read', async () => {
  const { container, accountRequests, client, rerenderGrant, read } = mount();
  await waitFor(() => {
    const result = client.getQueryState([
      'engine-accounts',
      station,
      'operator',
      'claude',
      'limits',
      null,
    ]);
    expect(result?.error).toBeNull();
    expect(result?.status).toBe('success');
  });
  // Limits show once, in Usage; Setup no longer repeats them.
  expect(await screen.findAllByText('Personal Max')).toHaveLength(1);
  expect(await screen.findByText('7-day limit')).toBeTruthy();
  expect(accountRequests()).toEqual([
    '/api/connections/agent/claude/account-usage',
  ]);
  expect(container.innerHTML).not.toContain(email);
  expect(container.innerHTML).not.toContain(accountId);

  auth.key = 'read-only';
  rerenderGrant();
  await waitFor(() =>
    expect(
      read.mock.calls.filter(
        ([url]) => new URL(String(url)).pathname === '/api/auth/authority',
      ),
    ).toHaveLength(2),
  );
  expect(screen.queryAllByText('Personal Max')).toHaveLength(0);
  expect(screen.queryByText('7-day limit')).toBeNull();
  expect(screen.getAllByText('Visible to the Station admin')).toHaveLength(1);
  expect(accountRequests()).toHaveLength(1);
});

test('an admin whose chat has no account binding is told so, not that the limits are the admin’s', async () => {
  const { accountRequests, read } = mount({ unbound: true });
  expect(await screen.findAllByText(/No account for this chat/)).toHaveLength(
    1,
  );
  expect(screen.queryByText(/Visible to the Station admin/)).toBeNull();
  await waitFor(() => expect(read).toHaveBeenCalled());
  expect(accountRequests()).toEqual([]);
});

test('a usage refusal renders the reader’s state and makes no fallback request', async () => {
  const { accountRequests } = mount({ refuse: true });
  await waitFor(() => expect(accountRequests()).toHaveLength(1));
  await waitFor(() =>
    // Once, in Usage: Setup no longer repeats the limits.
    expect(screen.getAllByText('Visible to the Station admin')).toHaveLength(1),
  );
  expect(accountRequests()).toEqual([
    '/api/connections/agent/claude/account-usage',
  ]);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a remote Setup uses no host login or account reads, and tool-server errors are text', () => {
  const { accountRequests, client, container, read } = mount({
    remote: true,
    readOnly: true,
  });
  // The operator grant would admit a host read: the relay alone withholds
  // it, so not even the host authority is asked.
  expect(client.isFetching()).toBe(0);
  // Limits are Usage's (ChatRelayUsage names the relay); Setup has no
  // Account row of its own.
  expect(screen.queryByText('Account')).toBeNull();
  expect(screen.queryByRole('link', { name: 'Change account' })).toBeNull();
  expect(
    screen.queryByRole('link', { name: 'Manage tool servers' }),
  ).toBeNull();
  expect(screen.getByText('Sign in')).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: /sign in|reconnect/i }),
  ).toBeNull();
  expect(
    screen.getByText('Open https://tools.example.test/sign-in'),
  ).toBeTruthy();
  expect(container.querySelector('a[href*="tools.example.test"]')).toBeNull();
  expect(accountRequests()).toEqual([]);
  expect(read).not.toHaveBeenCalled();
});

test('Setup says the account is the engine’s and where to change it, reading nothing for it', async () => {
  const { accountRequests } = mount();
  expect(screen.getByText('Account')).toBeTruthy();
  expect(screen.getByText('Same for every Claude Code chat')).toBeTruthy();
  expect(
    screen.getByRole('link', { name: 'Change account' }).getAttribute('href'),
  ).toBe('/customize/engines/claude');
  expect(
    screen
      .getByRole('link', { name: 'Manage tool servers' })
      .getAttribute('href'),
  ).toBe('/customize/tools');
  // The row adds no read: the plan and limits stay Usage's one scoped read.
  await waitFor(() => expect(accountRequests()).toHaveLength(1));
  expect(accountRequests()).toEqual([
    '/api/connections/agent/claude/account-usage',
  ]);
});

test('the Settings link uses the Chat page title', () => {
  mount({ readOnly: true });
  const link = screen.getByRole('link', {
    name: 'More chat options in Settings › Chat',
  });
  expect(link.getAttribute('href')).toBe('/settings?view=chat');
  fireEvent.click(link);
});

test('Details reads nothing for its folded figures until it opens', async () => {
  const { read } = mount({ view: 'closed' });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(read).not.toHaveBeenCalled();
});

test('the folded figures read the account once, and unfolding Usage reads it no more', async () => {
  const { accountRequests, read, client } = mount({ view: 'folded' });
  expect(await screen.findByText('Claude · 62% weekly left')).toBeTruthy();
  expect(screen.getByText('Claude')).toBeTruthy();
  expect(accountRequests()).toEqual([
    '/api/connections/agent/claude/account-usage',
  ]);
  // Unfolded, Usage's block answers from the same query.
  const calls = read.mock.calls.length;
  render(
    <QueryClientProvider client={client}>
      <SharedChatUsage
        source={{
          agentSlug: 'agent',
          apiBase: station,
          conversationId: 'chat',
          scope: { apiBase: station, authorityKey: auth.key },
          account: { kind: 'subscription', id: 'claude', name: 'Claude' },
        }}
        readTarget={null}
      >
        <ChatDetailsUsage />
      </SharedChatUsage>
    </QueryClientProvider>,
  );
  expect(await screen.findByText('62% left')).toBeTruthy();
  expect(accountRequests()).toHaveLength(1);
  expect(
    read.mock.calls
      .slice(calls)
      .map(([url]) => new URL(String(url)).pathname)
      // Usage's own tree is its section's read, and the access check is
      // observed afresh on mount; no account data is read again.
      .filter(
        (path) =>
          !path.includes('usage-tree') && path !== '/api/auth/authority',
      ),
  ).toEqual([]);
});

test('someone not allowed to see the account gets no figure and no account request', async () => {
  auth.key = 'reader';
  const { accountRequests, read } = mount({ view: 'folded' });
  await waitFor(() =>
    expect(
      read.mock.calls.some(
        ([url]) => new URL(String(url)).pathname === '/api/auth/authority',
      ),
    ).toBe(true),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(accountRequests()).toEqual([]);
  expect(screen.queryByText(/weekly left/)).toBeNull();
  expect(screen.queryByText('Claude')).toBeNull();
});
