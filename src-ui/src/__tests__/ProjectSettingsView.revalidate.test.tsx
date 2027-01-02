/**
 * @vitest-environment jsdom
 */

import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { accountConflict } from '../../../tests/helpers/account-replies';

/**
 * CU-1: project Settings shows the saved default agent after a reload.
 *
 * The project read here is the SDK's real `useProjectQuery` over a real query
 * client that keeps what an earlier visit left behind (the app's own defaults:
 * fresh for minutes, no refetch on mount), and the network is a fixture API
 * whose saved project changes between visits, as when the agent is saved from
 * elsewhere. Only the unrelated sections and queries are stubbed.
 */
const fixtureApi = vi.hoisted(() => ({
  saved: { defaultAgent: undefined as string | undefined },
  reads: 0,
  scope: {
    apiBase: 'http://localhost:3141',
    authorityKey: 'project-settings-revalidate-authority',
    isCurrent: () => true,
  },
}));

vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useApiBase: () => ({ apiBase: 'http://localhost:3141' }),
  useHostRequestAuthorityScope: () => fixtureApi.scope,
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => vi.fn(),
}));
vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({
    hostName: 'Kontour',
    deviceClass: 'desktop',
  }),
}));
vi.mock('../hooks/useCloseShortcut', () => ({ useCloseShortcut: vi.fn() }));
vi.mock('../components/ModelSelector', () => ({ ModelSelector: () => null }));
vi.mock('../components/PathAutocomplete', () => ({
  PathAutocomplete: () => null,
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [
    { slug: 'claude', name: 'Claude Code' },
    { slug: 'codex', name: 'Codex' },
  ],
}));
vi.mock('../hooks/useResolvedProjectChatDefault', () => ({
  useResolvedProjectChatDefault: () => ({
    externalEngine: false,
    selection: {
      modelConnections: [],
      agentConnections: [],
      defaultSelection: {},
    },
  }),
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@kontourai/station-sdk')>();
  const idle = { data: [], isLoading: false, isError: false, isSuccess: true };
  return {
    ...actual,
    // The real `useProjectQuery` and the real Agents section stay.
    usePullRequestContextQuery: () => ({
      data: { available: false, reason: 'No repository attached.' },
      isPending: false,
      isError: false,
      isFetching: false,
      refetch: vi.fn(),
    }),
    useIntegrationsQuery: () => ({ ...idle, refetch: vi.fn() }),
    useKnowledgeRootsQuery: () => ({ ...idle, refetch: vi.fn() }),
    useConfigQuery: () => ({
      data: {},
      error: null,
      dataUpdatedAt: 1,
      refetch: vi.fn(),
    }),
    useSshEnvironmentsQuery: () => ({ ...idle }),
    usePeerCredentialsQuery: () => ({ ...idle }),
    useProjectIconCandidatesQuery: () => ({ data: [], isFetching: false }),
    useUpdateProjectMutation: () => ({
      isPending: false,
      mutateAsync: vi.fn(),
    }),
    useModelConnectionsQuery: () => ({
      data: [],
      isError: false,
      error: null,
      refetch: vi.fn(),
    }),
    useProjectChatDefaultsQuery: () => ({
      data: undefined,
      isFetching: false,
      isPending: true,
    }),
    useFeaturePreviewsQuery: () => ({ data: [] }),
    useProjectCheckoutFreshnessQuery: () => ({
      data: undefined,
      error: null,
      isFetching: false,
      refetch: vi.fn(),
    }),
    useAgentsQuery: () => ({
      data: [
        { slug: 'claude', name: 'Claude Code' },
        { slug: 'codex', name: 'Codex' },
      ],
      error: null,
      isLoading: false,
      isError: false,
    }),
    useEngineConnectionsQuery: () => ({ data: [] }),
    useDeleteProjectMutation: () => ({
      isPending: false,
      mutateAsync: vi.fn(),
    }),
    useProjectLifecycleMutation: () => ({
      isPending: false,
      error: null,
      mutateAsync: vi.fn(),
    }),
    useProjectDeletionPreviewQuery: () => ({
      data: undefined,
      error: null,
      isError: false,
      refetch: vi.fn(),
    }),
    useProjectSchedulesCapability: () => ({ data: true }),
    useSetProjectPullRequestWatchMutation: () => ({
      isPending: false,
      error: null,
      mutate: vi.fn(),
    }),
    useSchedulerJobs: () => ({
      data: [],
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    }),
  };
});

import { ProjectSettingsView } from '../views/ProjectSettingsView';

function savedProject() {
  return {
    id: 'project-demo',
    slug: 'demo',
    name: 'Demo Project',
    createdAt: '2026-07-07T12:00:00.000Z',
    updatedAt: '2026-07-07T12:00:00.000Z',
    ...(fixtureApi.saved.defaultAgent
      ? { defaultAgent: fixtureApi.saved.defaultAgent }
      : {}),
  };
}

beforeEach(() => {
  fixtureApi.saved = { defaultAgent: undefined };
  fixtureApi.reads = 0;
  window.history.replaceState(
    {},
    '',
    '/projects/demo/settings?section=chat-defaults',
  );
  // The host scope's own origin may carry a credential, as it does in the app.
  setClientCredentialResolver(() => ({
    origin: fixtureApi.scope.apiBase,
    requestAuthority: fixtureApi.scope,
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (/\/api\/projects\/demo(\?|$)/.test(url)) {
        fixtureApi.reads += 1;
        return new Response(
          JSON.stringify({ success: true, data: savedProject() }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

test('reopening Settings shows the default agent saved elsewhere since the last visit', async () => {
  // The app's own query defaults: a read stays fresh for minutes and a mount
  // does not refetch, so what an earlier visit left behind is what shows.
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 5 * 60_000, refetchOnMount: false },
    },
  });
  const open = () =>
    render(
      <QueryClientProvider client={client}>
        <ProjectSettingsView slug="demo" />
      </QueryClientProvider>,
    );
  const defaultAgent = () =>
    (screen.getByLabelText('Agent') as HTMLSelectElement).value;

  // First visit: no default agent is saved.
  const first = open();
  await waitFor(() => expect(screen.getByLabelText('Agent')).toBeTruthy());
  expect(defaultAgent()).toBe('');
  const readsAfterFirstVisit = fixtureApi.reads;
  first.unmount();

  // The agent is saved from elsewhere, then Settings is opened again.
  fixtureApi.saved = { defaultAgent: 'codex' };
  open();

  await waitFor(() => expect(defaultAgent()).toBe('codex'));
  expect(fixtureApi.reads).toBeGreaterThan(readsAfterFirstVisit);
});

test('a refused refresh replaces the saved Project settings with the account action', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const open = () =>
    render(
      <QueryClientProvider client={client}>
        <ProjectSettingsView slug="demo" />
      </QueryClientProvider>,
    );
  const initial = open();
  await screen.findByLabelText('Agent');
  initial.unmount();
  const { status, body } = accountConflict;
  vi.mocked(fetch).mockImplementation(async () =>
    Response.json(body, { status }),
  );
  open();
  expect(
    await screen.findByRole('button', { name: 'Sign out on this device' }),
  ).toBeTruthy();
  expect(screen.queryByLabelText('Agent')).toBeNull();
});
