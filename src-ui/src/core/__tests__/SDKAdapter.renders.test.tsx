// @vitest-environment jsdom

import { engineId } from '@kontourai/station-contracts/agent-identity';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { memo, useEffect, useState, useSyncExternalStore } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

const inputs = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  agents: [],
  layouts: [],
  conversations: [
    {
      id: 'conv',
      resourceId: 'assistant',
      createdAt: '2026-10-17',
      updatedAt: '2026-10-17',
    },
  ],
  actions: {},
  auth: {},
  toast: { showToast: vi.fn() },
  send: vi.fn(),
  create: vi.fn(),
  open: vi.fn(),
  launch: vi.fn(),
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useProjectLayoutsQuery: () => ({ data: inputs.layouts }),
  useProjectLayoutQuery: () => ({ data: undefined }),
  useConversationsQuery: () => ({
    data: useSyncExternalStore(
      (listener) => {
        inputs.listeners.add(listener);
        return () => inputs.listeners.delete(listener);
      },
      () => inputs.conversations,
    ),
  }),
}));
vi.mock('../../contexts/AgentsContext', () => ({
  useAgents: () => inputs.agents,
}));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://station.test' }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => inputs.auth }));
vi.mock('../../contexts/ToastContext', () => ({
  useToast: () => inputs.toast,
}));
vi.mock('../../contexts/ActiveChatsContext', () => ({
  useActiveChatActions: () => inputs.actions,
  useActiveChatState: () => null,
}));
vi.mock('../../hooks/useActiveChatSessionMessaging', () => ({
  useSendMessage: () => inputs.send,
}));
vi.mock('../../hooks/useActiveChatSessions', async () => {
  const { useLaunchChat } = await import(
    '../../hooks/useActiveChatSessionLifecycle'
  );
  return {
    useSendMessage: () => inputs.send,
    useCreateChatSession: () => inputs.create,
    useOpenConversation: () => inputs.open,
    useLaunchChat,
  };
});
vi.mock('../../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/useIsMobile')>()),
  useIsMobile: () => false,
}));
vi.mock('../../hooks/useActiveStationName', () => ({
  useActiveStationName: () => undefined,
}));

import {
  conversationQueries,
  type OrchestrationSessionSummary,
  OrchestrationSessionsContext,
  orchestrationQueries,
  useConversations,
  useNavigation,
  useWorkLanes,
} from '@kontourai/station-sdk';
import { AuthorityPersistenceContext } from '../../contexts/AuthorityPersistenceContext';
import {
  NavigationProvider,
  navigationStore,
} from '../../contexts/NavigationContext';
import { PluginWorkLanesHost } from '../PluginWorkLanesHost';
import { SDKAdapter } from '../SDKAdapter';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
});

test('mounted plugin consumers ignore parent and non-SDK navigation changes while observing data and dock updates', () => {
  let renders = 0;
  const Probe = memo(function Probe() {
    const conversations = useConversations();
    const navigation = useNavigation();
    renders += 1;
    return (
      <output data-testid="plugin">
        {conversations.length}:{navigation.isDockOpen ? 'open' : 'closed'}
      </output>
    );
  });
  const layout = { slug: 'assistant', name: 'Assistant', tabs: [] };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  function Harness({ tick }: { tick: number }) {
    return (
      <QueryClientProvider client={client}>
        <div data-tick={tick}>
          <NavigationProvider>
            <SDKAdapter layout={layout}>
              <Probe />
            </SDKAdapter>
          </NavigationProvider>
        </div>
      </QueryClientProvider>
    );
  }
  navigationStore.updateParams({ dock: null, fontSize: null });
  const view = render(<Harness tick={0} />);
  const initial = renders;
  for (let tick = 1; tick <= 5; tick += 1)
    view.rerender(<Harness tick={tick} />);
  const afterParents = renders;
  for (let size = 12; size < 17; size += 1)
    act(() => navigationStore.updateParams({ fontSize: String(size) }));
  const afterFontChanges = renders;
  act(() => navigationStore.setDockState(true));
  const afterDock = renders;
  expect(screen.getByTestId('plugin').textContent).toBe('1:open');
  act(() => {
    inputs.conversations = [
      ...inputs.conversations,
      { ...inputs.conversations[0], id: 'conv-2' },
    ];
    for (const listener of inputs.listeners) listener();
  });
  view.rerender(<Harness tick={6} />);
  expect(screen.getByTestId('plugin').textContent).toBe('2:open');
  const afterData = renders;
  view.unmount();
  client.clear();
  expect({
    initial,
    afterParents,
    afterFontChanges,
    afterDock,
    afterData,
  }).toEqual({
    initial: 1,
    afterParents: 1,
    afterFontChanges: 1,
    afterDock: 2,
    afterData: 3,
  });
});

const DraftProbe = memo(function DraftProbe({
  onMount,
  onRender,
}: {
  onMount: () => void;
  onRender: () => void;
}) {
  useNavigation();
  onRender();
  const [draft, setDraft] = useState('');
  useEffect(onMount, [onMount]);
  return (
    <input
      aria-label="Draft"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
    />
  );
});

function WorkProbe({ label }: { label: string }) {
  const work = useWorkLanes();
  return (
    <output aria-label={label}>
      {'lanes' in work ? work.lanes.idle[0]?.title : work.state}
    </output>
  );
}

test('shares live work across subscribed panes and preserves the SDK subtree through authority loss', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  let current = true;
  const scope = {
    apiBase: 'https://station.test',
    authorityKey: 'operator',
    isCurrent: () => current,
  };
  const date = '2026-12-10T12:00:00Z';
  const session: OrchestrationSessionSummary = {
    threadId: 'work-thread',
    conversationId: 'work-conversation',
    displayTitle: 'First work item',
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
  };
  const responses = new Map<string, unknown>([
    ['/api/orchestration/sessions/read-model', [session]],
    ['/api/conversations', { items: [], hasMore: false }],
    ['/api/projects', []],
    ['/api/tasks', []],
    [
      '/api/environments/ssh/sessions',
      { environments: [], unavailable: [], authenticationRequired: [] },
    ],
  ]);
  const fetch = vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.origin !== scope.apiBase || !responses.has(url.pathname)) {
      throw new Error(`Unexpected work lane read: ${url}`);
    }
    return Response.json({ success: true, data: responses.get(url.pathname) });
  });
  vi.stubGlobal('fetch', fetch);
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
  }));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const layout = {
    slug: 'ops',
    name: 'Operations',
    plugin: 'example',
    tabs: [],
  };
  const authority = {
    status: 'verified' as const,
    namespace: 'example:operator',
    observation: null,
  };
  let mounts = 0;
  let sdkRenders = 0;
  const onMount = () => {
    mounts += 1;
  };
  const onRender = () => {
    sdkRenders += 1;
  };
  function harness(subscribe: boolean) {
    return (
      <QueryClientProvider client={client}>
        <OrchestrationSessionsContext.Provider
          value={{ scope, streamLive: true }}
        >
          <AuthorityPersistenceContext.Provider value={authority}>
            <NavigationProvider>
              <PluginWorkLanesHost>
                <WorkProbe label="Unbound work" />
                <SDKAdapter layout={layout}>
                  <DraftProbe onMount={onMount} onRender={onRender} />
                  {subscribe && <WorkProbe label="Layout work" />}
                </SDKAdapter>
                <SDKAdapter layout={layout}>
                  {subscribe && <WorkProbe label="Second pane work" />}
                </SDKAdapter>
              </PluginWorkLanesHost>
            </NavigationProvider>
          </AuthorityPersistenceContext.Provider>
        </OrchestrationSessionsContext.Provider>
      </QueryClientProvider>
    );
  }
  const view = render(harness(false));
  const draft = screen.getByRole('textbox', { name: 'Draft' });
  fireEvent.change(draft, { target: { value: 'Unsent message' } });
  expect(screen.getByLabelText('Unbound work').textContent).toBe('unavailable');
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(fetch).not.toHaveBeenCalled();

  view.rerender(harness(true));
  const work = screen.getByLabelText('Layout work');
  const secondPane = screen.getByLabelText('Second pane work');
  await waitFor(() => expect(work.textContent).toBe('First work item'));
  expect(secondPane.textContent).toBe('First work item');
  const inventoryKey = conversationQueries.inventory({
    targetApiBase: scope.apiBase,
    requestScope: scope,
  }).queryKey;
  const inventory = client.getQueryCache().find({ queryKey: inventoryKey });
  expect(inventory?.getObserversCount()).toBe(1);
  fetch.mockClear();
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(
    fetch.mock.calls.filter(
      ([url]) => new URL(url).pathname === '/api/conversations',
    ),
  ).toHaveLength(1);
  const rendersBeforeSessionUpdate = sdkRenders;
  act(() => {
    client.setQueryData(orchestrationQueries.sessions(scope).queryKey, [
      { ...session, displayTitle: 'Updated work item' },
    ]);
  });
  await waitFor(() => expect(work.textContent).toBe('Updated work item'));
  expect(secondPane.textContent).toBe('Updated work item');
  expect(sdkRenders).toBe(rendersBeforeSessionUpdate);

  current = false;
  view.rerender(harness(true));
  await waitFor(() => expect(work.textContent).toBe('unavailable'));
  current = true;
  view.rerender(harness(true));
  await waitFor(() => expect(work.textContent).toBe('Updated work item'));
  expect(screen.getByRole('textbox', { name: 'Draft' })).toBe(draft);
  expect((draft as HTMLInputElement).value).toBe('Unsent message');
  expect(mounts).toBe(1);

  view.rerender(harness(false));
  expect(inventory?.getObserversCount()).toBe(0);
  const readsAfterUnsubscribe = fetch.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(fetch).toHaveBeenCalledTimes(readsAfterUnsubscribe);
  view.unmount();
  client.clear();
});
