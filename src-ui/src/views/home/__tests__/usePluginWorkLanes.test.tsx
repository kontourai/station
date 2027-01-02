// @vitest-environment jsdom

import { engineId } from '@kontourai/station-contracts/agent-identity';
import {
  AUTHORITY_OBSERVATION_SCHEMA_VERSION,
  type AuthorityObservation,
} from '@kontourai/station-contracts/authority-observation';
import type {
  MemberProjectView,
  ProjectMetadata,
} from '@kontourai/station-contracts/project';
import {
  _setApiBase,
  type OrchestrationSessionSummary,
  OrchestrationSessionsContext,
  type TaskListRecord,
} from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { markHomeStartPainted } from '../../../app-shell/after-home-paint';
import { ConversationWorkStateProvider } from '../../../components/chat-dock/useConversationWorkState';
import { AuthorityPersistenceContext } from '../../../contexts/AuthorityPersistenceContext';
import { clearSnooze, writeSnooze } from '../../../utils/activity-snooze-store';
import { usePluginWorkLanes } from '../usePluginWorkLanes';

const host = vi.hoisted(() => ({
  settled: {} as Record<string, string>,
  scope: {
    apiBase: 'https://station.test',
    authorityKey: 'operator',
    isCurrent: () => true,
  },
}));

vi.mock('../../../contexts/ApiBaseContext', async (original) => ({
  ...(await original<typeof import('../../../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => host.scope,
}));
vi.mock('../../../contexts/AgentsContext', () => ({ useAgents: () => [] }));
vi.mock('../../../hooks/useActiveStationName', () => ({
  useActiveStationName: () => undefined,
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set(),
}));

const scope = { ...host.scope };
const namespace = 'test-station:operator';
const date = '2026-12-10T12:00:00Z';
const routes = {
  sessions: '/api/orchestration/sessions/read-model',
  inventory: '/api/conversations',
  tasks: '/api/tasks',
  remote: '/api/environments/ssh/sessions',
  projects: '/api/projects',
  settlement: '/api/conversations/work-state',
} as const;

function session(
  id: string,
  overrides: Partial<OrchestrationSessionSummary> = {},
): OrchestrationSessionSummary {
  return {
    threadId: `thread-${id}`,
    conversationId: id,
    displayTitle: id,
    projectSlug: 'alpha',
    provider: engineId('codex'),
    status: 'ready',
    controlMode: 'station-owned',
    answerability: { answerable: true },
    isLoaded: true,
    isPersisted: true,
    eventCount: 1,
    createdAt: date,
    updatedAt: date,
    ...overrides,
  };
}

const localProject: ProjectMetadata = {
  id: 'alpha',
  slug: 'alpha',
  name: 'Alpha',
  hasWorkingDirectory: true,
  hasKnowledge: false,
  layoutCount: 1,
  repositoryDisplay: 'kontourai/alpha',
};
const memberProject: MemberProjectView = {
  version: 'station.member-project/v1',
  kind: 'member-project',
  id: 'shared',
  slug: 'shared',
  name: 'Shared',
  actions: [],
};
const task: TaskListRecord = {
  id: 'task',
  projectId: 'alpha',
  title: 'Durable Task',
  description: '',
  priority: 'normal',
  status: 'in_progress',
  createdBy: 'operator',
  createdAt: date,
  updatedAt: date,
};

beforeEach(() => {
  markHomeStartPainted();
  host.scope = scope;
  host.settled = {};
  _setApiBase(scope.apiBase);
  setClientCredentialResolver((selector) => {
    const requested = selector?.requestScope?.authorityKey;
    const active = requested === scope.authorityKey ? scope : host.scope;
    return {
      origin: active.apiBase,
      requestAuthority: active,
    };
  });
});

afterEach(() => {
  cleanup();
  clearSnooze('snoozed', Date.now(), namespace);
  _setApiBase('');
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

function mount(
  sessions: OrchestrationSessionSummary[],
  projectSlug?: string,
  authority: { observation: AuthorityObservation | null } = {
    observation: null,
  },
) {
  const bodies = {
    [routes.sessions]: sessions,
    [routes.inventory]: { items: [], hasMore: false },
    [routes.projects]: [localProject, memberProject],
    [routes.tasks]: [task],
    [routes.remote]: {
      environments: [
        {
          environmentId: 'build',
          environmentName: 'Build host',
          sessions: [
            session('remote', {
              hasActiveTurn: true,
              lifecycleState: 'running',
            }),
          ],
        },
      ],
      unavailable: [],
      authenticationRequired: [],
    },
    [routes.settlement]: { settled: host.settled, hidden: {} },
  };
  const responses = new Map(Object.entries(bodies));
  const failures = new Map<string, number>();
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== scope.apiBase || !responses.has(url.pathname))
      throw new Error(`Unexpected inventory request ${url}`);
    requests.push(url.pathname);
    const status = failures.get(url.pathname);
    return status
      ? Response.json(
          { success: false, error: 'Inventory read failed' },
          { status },
        )
      : Response.json({ success: true, data: responses.get(url.pathname) });
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = renderHook(({ slug }) => usePluginWorkLanes()(slug), {
    initialProps: { slug: projectSlug },
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace,
            observation: authority.observation,
          }}
        >
          <OrchestrationSessionsContext.Provider
            value={{ scope, streamLive: false }}
          >
            <ConversationWorkStateProvider>
              {children}
            </ConversationWorkStateProvider>
          </OrchestrationSessionsContext.Provider>
        </AuthorityPersistenceContext.Provider>
      </QueryClientProvider>
    ),
  });
  return { ...view, client, failures, requests };
}

test('keeps local lanes usable without probing refused SSH work and resumes for an eligible device', async () => {
  const observation: AuthorityObservation = {
    schemaVersion: AUTHORITY_OBSERVATION_SCHEMA_VERSION,
    environmentId: 'local',
    principal: { kind: 'human', id: 'owner' },
    grant: { kind: 'operator' },
  };
  const authority = { observation };
  const { result, requests, rerender } = mount(
    [session('idle')],
    undefined,
    authority,
  );
  await waitFor(() =>
    expect(result.current).toMatchObject({
      state: 'last-known',
      lanes: { idle: [{ id: 'idle' }, { id: 'task' }], running: [] },
    }),
  );
  expect(requests).not.toContain(routes.remote);
  const device = {
    kind: 'device' as const,
    deviceId: 'phone',
    grantedScopes: ['orchestration:read'],
  };
  authority.observation = { ...observation, grant: device };
  rerender({ slug: undefined });
  expect(requests).not.toContain(routes.remote);
  authority.observation = {
    ...observation,
    grant: { ...device, grantedScopes: ['orchestration:operate'] },
  };
  rerender({ slug: undefined });
  await waitFor(() =>
    expect(result.current).toMatchObject({
      state: 'current',
      lanes: { running: [{ id: 'remote:build:thread-remote' }] },
    }),
  );
  expect(requests.filter((url) => url === routes.remote)).toHaveLength(1);
  authority.observation = observation;
  rerender({ slug: undefined });
  expect(result.current).toMatchObject({
    state: 'last-known',
    lanes: { running: [] },
  });
});

test('projects five lanes from sessions, durable Tasks and SSH environments', async () => {
  const now = Date.now();
  writeSnooze('snoozed', now + 60_000, now, namespace);
  const { result, rerender } = mount([
    session('approval', { lifecycleState: 'review_pending' }),
    session('idle', { projectSlug: 'shared' }),
    session('snoozed'),
    session('done', {
      lifecycleState: 'completed',
      lifecycleChangedAt: new Date(now).toISOString(),
    }),
    session('failed', { lifecycleState: 'failed' }),
    session('stopped', { lifecycleState: 'canceled' }),
    session('draft', { draft: true }),
    session('third-party', { controlMode: 'read-only-attached' }),
  ]);
  await waitFor(() =>
    expect(result.current).toMatchObject({
      state: 'current',
      settlementAvailable: true,
    }),
  );
  expect(result.current).toMatchObject({
    lanes: {
      needsYou: [
        {
          id: 'approval',
          status: 'Needs approval',
          repository: 'kontourai/alpha',
        },
      ],
      running: [
        {
          id: 'remote:build:thread-remote',
          station: { id: 'build', label: 'Build host' },
        },
      ],
      idle: [
        { id: 'idle', status: 'Idle' },
        {
          id: 'task',
          status: 'Task · In progress',
          title: 'Durable Task',
          repository: 'kontourai/alpha',
        },
      ],
      snoozed: [{ id: 'snoozed' }],
      settled: expect.arrayContaining([
        expect.objectContaining({ id: 'done', status: 'Idle' }),
        expect.objectContaining({ id: 'failed', status: 'Failed' }),
        expect.objectContaining({ id: 'stopped', status: 'Canceled' }),
      ]),
    },
  });
  if (!('lanes' in result.current)) throw new Error('Missing inventory');
  expect(result.current.lanes.settled).toHaveLength(3);
  const [remote] = result.current.lanes.running;
  expect(remote).not.toHaveProperty('repository');
  const [member] = result.current.lanes.idle;
  for (const field of ['repository', 'diffStat', 'station'])
    expect(member).not.toHaveProperty(field);

  rerender({ slug: 'shared' });
  expect(result.current).toMatchObject({
    lanes: {
      needsYou: [],
      running: [],
      idle: [{ id: 'idle' }],
      snoozed: [],
      settled: [],
    },
  });
});

test('applies personal settlement only when the authority matches', async () => {
  host.settled = { idle: date };
  const { result, client, rerender } = mount([
    session('idle'),
    session('done', { lifecycleState: 'completed' }),
  ]);
  await waitFor(() =>
    expect(result.current).toMatchObject({
      state: 'current',
      settlementAvailable: true,
      lanes: {
        idle: [{ id: 'task' }],
        settled: expect.arrayContaining([
          expect.objectContaining({ id: 'idle' }),
          expect.objectContaining({ id: 'done' }),
        ]),
      },
    }),
  );

  host.scope = { ...scope, authorityKey: 'other-operator' };
  rerender({ slug: undefined });
  await waitFor(() =>
    expect(
      client.getQueryState([
        'conversation-work-state',
        scope.apiBase,
        'other-operator',
      ])?.status,
    ).toBe('success'),
  );
  expect(result.current).toMatchObject({
    state: 'current',
    settlementAvailable: false,
    lanes: {
      idle: [{ id: 'idle' }, { id: 'task' }],
      settled: [{ id: 'done' }],
    },
  });
});

test('drops the projection when a previously authorized session read is refused', async () => {
  const { result, client, failures } = mount([session('idle')]);
  await waitFor(() => expect(result.current.state).toBe('current'));
  failures.set(routes.sessions, 403);
  await act(() =>
    client.refetchQueries({ queryKey: ['orchestration-sessions'] }),
  );
  await waitFor(() => expect(result.current).toEqual({ state: 'unavailable' }));
});

test('drops refused remote rows and keeps local work visible', async () => {
  host.settled = { idle: date };
  const { result, client, failures } = mount([session('idle')]);
  await waitFor(() =>
    expect(result.current).toMatchObject({
      state: 'current',
      lanes: {
        running: expect.arrayContaining([
          expect.objectContaining({ id: 'remote:build:thread-remote' }),
        ]),
      },
    }),
  );
  failures.set(routes.remote, 403);
  await act(() =>
    client.refetchQueries({
      queryKey: ['ssh-environments', 'remote-sessions'],
    }),
  );
  await waitFor(() =>
    expect(result.current).toMatchObject({
      state: 'last-known',
      // The person settled `idle` (the host's work state), so it is Settled.
      lanes: {
        idle: [{ id: 'task' }],
        running: [],
        settled: expect.arrayContaining([
          expect.objectContaining({ id: 'idle' }),
        ]),
      },
    }),
  );
});

test.each([routes.tasks, routes.remote])(
  'keeps known work and the oldest contributing observation after %s fails',
  async (route) => {
    const { result, client, failures } = mount([session('idle')]);
    await waitFor(() => expect(result.current.state).toBe('current'));
    const older = Date.parse(date);
    act(() => {
      client.setQueriesData(
        { queryKey: ['conversation-inventory'] },
        (previous) => previous,
        { updatedAt: older },
      );
    });
    failures.set(route, 503);
    await act(() =>
      client.refetchQueries({
        predicate: ({ queryKey }) => queryKey[0] !== 'conversation-inventory',
      }),
    );
    await waitFor(() =>
      expect(result.current).toMatchObject({
        state: 'last-known',
        observedAt: older,
        lanes: {
          idle: [
            { id: 'idle', status: 'Last known: Idle' },
            { id: 'task', status: 'Last known: Task · In progress' },
          ],
          running: [
            { id: 'remote:build:thread-remote', status: 'Last known: Working' },
          ],
        },
      }),
    );
  },
);
