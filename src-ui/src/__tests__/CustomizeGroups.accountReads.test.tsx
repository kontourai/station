/**
 * @vitest-environment jsdom
 *
 * Who pays for the account reads. A proxied engine's accounts are read only by
 * a view that draws the Providers subscriptions or their count; pinned
 * rows use the groups without requesting provider counts.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const accountReads: string[] = [];

const engine = {
  id: 'codex',
  kind: 'agent',
  type: 'codex',
  name: 'Codex',
  enabled: true,
  status: 'ready',
  capabilities: ['agent-runtime'],
  config: { proxyConnectionId: 'cliproxy' },
  prerequisites: [{ id: 'codex-auth', name: 'Proxy key', status: 'installed' }],
  setup: { state: 'ready', detected: true, configured: true },
};

vi.mock('@kontourai/station-sdk', () => ({
  useAgentsQuery: () => ({ data: [] }),
  useSkillsQuery: () => ({ data: [] }),
  useModelConnectionsQuery: () => ({ data: [], isError: false }),
  useEngineConnectionsQuery: () => ({ data: [engine], isError: false }),
  useIntegrationsQuery: () => ({ data: [] }),
  useGlobalKnowledgeStatusQuery: () => ({ data: undefined }),
}));
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  engineAccountsQueryOptions: (
    id: string,
    _scope: unknown,
    enabled: boolean,
  ) => ({
    queryKey: ['accounts', id],
    queryFn: async () => {
      accountReads.push(`/api/connections/agent/${id}/accounts`);
      return { engine: id, accounts: [{ authState: 'authenticated' }] };
    },
    enabled,
    retry: false,
  }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'test',
  }),
}));
vi.mock('../hooks/useManagedEngines', () => ({
  useManagedEngineStateFor: () => () => null,
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set<string>(),
}));

import { useCustomizeGroups } from '../views/customize/useCustomizeGroups';

/** Pinned rows use the groups for their dots. */
function PinnedRowsProbe() {
  useCustomizeGroups();
  return null;
}

let seen: boolean | undefined;

/** Pinned rows can still find Providers in the groups. */
function AttentionProbe() {
  seen = useCustomizeGroups().some((group) =>
    group.items.some((item) => item.id === 'providers'),
  );
  return null;
}

/** What the Customize list does: the groups, with their counts. */
function ListProbe() {
  const providers = useCustomizeGroups({ withCounts: true })
    .flatMap((group) => group.items)
    .find((item) => item.id === 'providers');
  return <span data-testid="count">{String(providers?.count)}</span>;
}

function mount(node: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      {node}
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  accountReads.length = 0;
});

describe('who reads a proxied engine’s accounts (review round 3, item 2)', () => {
  test('groups for pinned rows make no accounts request', async () => {
    mount(<PinnedRowsProbe />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(accountReads).toEqual([]);
  });

  test('the Customize list reads them, because its Providers count needs them', async () => {
    const view = mount(<ListProbe />);
    await waitFor(() =>
      expect(accountReads).toEqual(['/api/connections/agent/codex/accounts']),
    );
    await waitFor(() =>
      expect(view.getByTestId('count').textContent).toBe('1'),
    );
  });

  test('groups for pinned rows still include Providers', async () => {
    seen = undefined;
    mount(<AttentionProbe />);
    expect(seen).toBe(true);
    expect(accountReads).toEqual([]);
  });
});
