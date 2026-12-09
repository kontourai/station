/** @vitest-environment jsdom */
import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { ForegroundMessageInput } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChatWorkspacePane } from '../components/chat-dock/ChatDock';
import { DockShell } from '../components/chat-dock/DockShell';
import { ActiveChatsProvider } from '../contexts/ActiveChatsContext';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { activeChatsStore } from '../contexts/active-chats-store';
import { ConversationsProvider } from '../contexts/ConversationsContext';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { MessageContextContext } from '../contexts/MessageContextContext';
import { NavigationProvider } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import { ToastProvider, toastStore } from '../contexts/ToastContext';
import { resetStartChoicesForTests } from '../hooks/useStartSelection';
import { dispatchNewChatIntent } from '../lib/newChatIntent';

const fixture = vi.hoisted(() => ({
  preview: true,
  project: {
    slug: 'sample',
    name: 'Sample',
    workingDirectory: '/work/sample',
    defaultWorkspaceIsolation: 'worktree',
  },
  scope: {
    apiBase: 'http://station.test',
    authorityKey: 'test-start-authority',
    isCurrent: () => true,
    requiresEnrolledCredential: false,
  },
}));
const agents = [
  {
    slug: agentId('sample-agent'),
    name: 'Sample Agent',
    available: true,
    definitionFingerprint: 'sample-profile',
    execution: {
      agentConnectionId: engineConnectionId('muse'),
      modelId: 'model-a',
    },
    modelOptions: [{ id: 'model-a', name: 'Model A' }],
  },
  {
    slug: agentId('second-engine'),
    name: 'Second Engine',
    available: true,
    executionDefault: true,
    engineConnectionType: 'acp',
    execution: {
      agentConnectionId: engineConnectionId('second-engine'),
      modelId: 'model-b',
    },
    modelOptions: [{ id: 'model-b', name: 'Model B' }],
  },
];
const agentConnections = [
  {
    id: 'muse',
    name: 'First Engine',
    kind: 'agent',
    type: 'muse',
    enabled: true,
    status: 'ready',
    config: {},
    capabilities: ['agent-runtime'],
  },
  {
    id: 'second-engine',
    name: 'Second Engine',
    kind: 'agent',
    type: 'acp',
    enabled: true,
    status: 'ready',
    config: {},
    capabilities: ['agent-runtime'],
  },
];

vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    activeConnection: { id: 'test', name: 'Test Station' },
    captureCredentialEvidence: () => undefined,
  }),
}));
vi.mock('../contexts/VoiceProviderContext', () => ({
  useVoiceProviderContext: () => ({ activeSTT: null, activeTTS: null }),
  useOptionalVoiceProviderContext: () => null,
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => () => {},
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: fixture.scope.apiBase }),
  useHostRequestAuthorityScope: () => fixture.scope,
}));
vi.mock('../contexts/ConfigContext', () => ({
  useConfig: () => ({ defaultChatFontSize: 14 }),
  CONFIG_DEFAULTS: { defaultChatFontSize: 14 },
}));
vi.mock('../contexts/ModelsContext', () => ({
  useModelsCatalog: () => ({
    models: [],
    isLiveConfirmed: true,
    modelsLoading: false,
  }),
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [fixture.project] }),
  useScopedProjectsQuery: () => ({ data: [fixture.project], isSuccess: true }),
  useScopedProjectQuery: (slug: string) => ({
    data: slug ? fixture.project : undefined,
    isSuccess: true,
  }),
  useScopedProjectChatDefaultsQuery: () => ({ data: null, isPending: false }),
  useScopedProjectRunLocationsQuery: () => ({ data: {} }),
  useProject: () => ({ project: fixture.project, isLoading: false }),
}));
vi.mock('../hooks/useExitTransition', () => ({
  useExitTransition: (open: boolean) => ({ mounted: open, exiting: false }),
}));
vi.mock('../hooks/orchestration/ensureOrchestrationEventStream', () => ({
  ensureOrchestrationEventStream: () => {},
}));
vi.mock('../components/chat/ShareIntakeController', () => ({
  ShareIntakeController: () => null,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  telemetry: { track: () => {} },
  useAgentsQuery: () => ({ data: agents, isSuccess: true }),
  useModelPickerCatalogQuery: () => ({
    data: { agentConnections, modelConnections: [] },
  }),
  useEngineConnectionsQuery: () => ({ data: agentConnections }),
  useACPConnectionsQuery: () => ({ data: [] }),
  useConversationInventoryQuery: () => ({ data: [] }),
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'several-model-start', enabled: fixture.preview }],
  }),
  useTasksQuery: () => ({
    data: [],
    status: 'success',
    isPending: false,
    isError: false,
    refetch: () => {},
  }),
  useRemoteSessionsQuery: () => ({
    data: { environments: [] },
    status: 'success',
    isPending: false,
    isError: false,
    refetch: () => {},
  }),
  useOrchestrationSessionsQuery: () => ({
    data: [],
    status: 'success',
    refetch: () => {},
  }),
}));

const message = 'Describe the sample project.';
const starts: ForegroundMessageInput[] = [];
const replies: Array<(response: Response) => void> = [];

function answer(index: number, mode: 'worktree' | 'shared' | 'refused') {
  const { conversationId } = starts[index];
  replies[index](
    mode === 'refused'
      ? Response.json(
          {
            success: false,
            code: 'worktree_unavailable',
            error: 'Unable to prepare a worktree.',
          },
          { status: 409 },
        )
      : Response.json({
          success: true,
          data: {
            sessionId: `execution-${index}`,
            conversationId: `accepted-${conversationId}`,
            providerTurnId: `turn-${index}`,
            resolution: {
              workspace: { kind: 'project', workspaceIsolation: { mode } },
            },
          },
        }),
  );
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  }));
  fixture.preview = true;
  fixture.project.defaultWorkspaceIsolation = 'worktree';
  window.localStorage.clear();
  resetStartChoicesForTests();
  starts.length = 0;
  replies.length = 0;
  navigationStore.navigate('/', { dock: 'open', maximize: null, chat: null });
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, options?: RequestInit) => {
      if (
        String(input) === 'http://station.test/api/orchestration/chat' &&
        options?.method === 'POST'
      ) {
        starts.push(JSON.parse(String(options.body)));
        return new Promise<Response>((resolve) => replies.push(resolve));
      }
      throw new Error(`Unmodeled Station request: ${String(input)}`);
    },
  );
});

afterEach(() => {
  cleanup();
  for (const id of Object.keys(activeChatsStore.getSnapshot()))
    activeChatsStore.removeChat(id);
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  navigationStore.navigate('/', { dock: null, maximize: null, chat: null });
  vi.unstubAllGlobals();
});

async function openDraft() {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'sample-operator',
          observation: null,
        }}
      >
        <ActiveChatsProvider>
          <ConversationsProvider>
            <ToastProvider>
              <KeyboardShortcutsProvider>
                <MessageContextContext>
                  <NavigationProvider>
                    <DockShell>
                      {(shellChrome) => (
                        <ChatWorkspacePane
                          placement="dock"
                          shellChrome={shellChrome}
                        />
                      )}
                    </DockShell>
                  </NavigationProvider>
                </MessageContextContext>
              </KeyboardShortcutsProvider>
            </ToastProvider>
          </ConversationsProvider>
        </ActiveChatsProvider>
      </AuthorityPersistenceContext.Provider>
    </QueryClientProvider>,
  );
  act(() => {
    expect(
      dispatchNewChatIntent({
        initialPrompt: message,
        selection: {
          context: 'sample',
          agentSlug: 'sample-agent',
          model: { modelId: 'model-a', providerOptions: {} },
        },
      }),
    ).toBe(true);
  });
  fireEvent.click(await screen.findByTestId('run-setup-trigger'));
}

async function startSeveral() {
  await openDraft();
  fireEvent.click(screen.getByRole('button', { name: /^Permissions:/ }));
  fireEvent.click(await screen.findByRole('radio', { name: /^Ask first/ }));
  if (!screen.queryByRole('button', { name: 'Add model' })) {
    fireEvent.click(screen.getByTestId('run-setup-trigger'));
  }
  fireEvent.click(screen.getByRole('button', { name: 'Add model' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Model B/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Start 2 chats' }));
  await waitFor(() => expect(starts).toHaveLength(1));
}

test('starts two chats in order and keeps the first chat open', async () => {
  await startSeveral();
  expect(Object.keys(activeChatsStore.getSnapshot())).toHaveLength(1);
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(2));
  await act(async () => answer(1, 'worktree'));
  expect(starts.map((start) => start.message)).toEqual([message, message]);
  expect(starts[0].target.model?.override).toBe('model-a');
  expect(starts[1].target.model?.override).toBe('model-b');
  expect(starts.map((start) => start.setApprovalMode)).toEqual(['ask', 'ask']);
  expect(starts[1].target.agent).toMatchObject({
    executionAgent: 'second-engine',
  });
  expect(starts[0].conversationId).not.toBe(starts[1].conversationId);
  expect(starts[0].clientTurnId).not.toBe(starts[1].clientTurnId);
  expect(Object.keys(activeChatsStore.getSnapshot())).toHaveLength(2);
  await waitFor(() =>
    expect(navigationStore.getSnapshot().activeChat).toBe(
      `accepted-${starts[0].conversationId}`,
    ),
  );
});

test('keeps a later refusal in its own chat', async () => {
  await startSeveral();
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(2));
  await act(async () => answer(1, 'refused'));
  await waitFor(() =>
    expect(
      activeChatsStore.getSnapshot()[starts[1].conversationId!]?.input,
    ).toBe(message),
  );
  expect(toastStore.getSnapshot()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        message: expect.stringMatching(/Started 1 of 2 chats.*Model B/),
      }),
    ]),
  );

  expect(navigationStore.getSnapshot().activeChat).toBe(
    `accepted-${starts[0].conversationId}`,
  );
});

test.each(['shared', 'refused'] as const)(
  'stops after the first chat when its result is %s',
  async (mode) => {
    await startSeveral();
    await act(async () => answer(0, mode));
    expect(await screen.findByText(/Model B.*did not start/i)).toBeTruthy();
    expect(starts).toHaveLength(1);
    expect(Object.keys(activeChatsStore.getSnapshot())).toHaveLength(1);
  },
);

test('preview off offers only the normal single start', async () => {
  fixture.preview = false;
  await openDraft();
  expect(screen.queryByRole('button', { name: 'Add model' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /^Start$/ }));
  await waitFor(() => expect(starts).toHaveLength(1));
  await act(async () => answer(0, 'worktree'));
  expect(starts).toHaveLength(1);
});
