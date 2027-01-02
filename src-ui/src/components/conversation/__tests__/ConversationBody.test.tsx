// @vitest-environment jsdom
import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import {
  AUTHORITY_OBSERVATION_SCHEMA_VERSION,
  type AuthorityObservation,
} from '@kontourai/station-contracts/authority-observation';
import { EXECUTION_MODE } from '@kontourai/station-contracts/tool';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { ChatWorkspacePreviewContext } from '../../../app-shell/chat-workspace-preview';
import { ActiveChatsProvider } from '../../../contexts/ActiveChatsContext';
import type { AgentData } from '../../../contexts/AgentsContext';
import { AuthorityPersistenceContext } from '../../../contexts/AuthorityPersistenceContext';
import { activeChatsStore } from '../../../contexts/active-chats-store';
import { PreviewProvider } from '../../../contexts/PreviewContext';
import { useChatInput } from '../../../hooks/useChatInput';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import type { ChatSession } from '../../../types';
import type { SelectableModel } from '../../../utils/modelCapabilities';
import {
  type CompanionChat,
  ConversationCompanionContext,
} from '../../chat/ChatInteractionContexts';
import { useLiveChat } from '../../visual-assistance/LiveChatPort';
import { ConversationBody } from '../ConversationBody';
import { ConversationConnectionProvider } from '../ConversationConnectionContext';
import { createConversationTransport } from '../conversation-transport';
import { conversationConnection } from './fixtures';

vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    activeConnection: { id: 'source', name: 'Source' },
    captureCredentialEvidence: () => undefined,
  }),
}));
vi.mock('../../../contexts/AgentsContext', () => ({
  useAgents: () => [unavailableAgent ?? agent],
  useAgent: () => unavailableAgent ?? agent,
  useAgentsLoaded: () => true,
}));
const hostAuthority = vi.hoisted(() => ({
  current: undefined as
    | { apiBase: string; authorityKey: string; isCurrent: () => boolean }
    | undefined,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://source.test' }),
  useHostRequestAuthorityScope: () => hostAuthority.current,
}));
vi.mock('../../../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn(), dismissToast: vi.fn() }),
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  navigationStore: {
    getSnapshot: () => ({ activeChat: 'tab-host' }),
    subscribe: () => () => {},
  },
  useNavigationActions: () => ({ navigate: vi.fn() }),
  useNavigation: () => ({ navigate: vi.fn() }),
  useNavigationOptional: () => null,
}));
vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: null }),
}));
vi.mock('../../../contexts/MessageContextContext', () => ({
  useMessageContextContext: () => ({ getComposedContext: () => '' }),
}));
vi.mock('../../../hooks/useACPConnections', () => ({
  useACPConnections: () => ({ data: [] }),
}));
vi.mock('../../../hooks/useShareReceiver', () => ({
  useShareReceiver: () => {},
}));
vi.mock('../../../hooks/useSTT', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../hooks/useSTT')>();
  const none = {
    supported: false,
    state: 'idle',
    transcript: '',
    startListening: vi.fn(),
    stopListening: vi.fn(),
  };
  return {
    // The real hook, over the test's speech services, once a test turns
    // them on; no microphone otherwise.
    useSTT: (token?: symbol) => {
      const live = real.useSTT(token);
      return voice.on ? live : none;
    },
  };
});
const speak = vi.hoisted(() => vi.fn());
vi.mock('../../../hooks/useTTS', () => ({
  useTTS: () => ({
    supported: true,
    speaking: false,
    speak,
    cancel: vi.fn(),
  }),
}));
// The person's Open and Settled inbox record, as the shared provider answers
// it. Unsupported (preview off) unless a test settles the conversation.
const workState = vi.hoisted(() => ({
  current: {
    supported: false,
    settled: {} as Record<string, string>,
    autoSettled: {} as Record<string, string>,
    query: { isError: false, refetch: vi.fn() },
    change: { isPending: false, mutate: vi.fn() },
  },
}));
vi.mock('../../chat-dock/useConversationWorkState', () => ({
  useConversationWorkState: () => workState.current,
}));
const flags = vi.hoisted(() => new Set<string>());
// Speech services this device can use, once a test turns them on.
const voice = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const input = {
    id: 'input',
    name: 'Input',
    isSupported: true,
    state: 'idle',
    transcript: '',
    subscribe,
    startListening: () => {
      input.transcript = '';
      input.state = 'listening';
      emit();
    },
    stopListening: () => {
      input.state = 'idle';
      emit();
    },
    cancelListening: () => {
      input.state = 'idle';
      input.transcript = '';
      emit();
    },
  };
  const output = {
    id: 'output',
    name: 'Output',
    isSupported: true,
    speaking: false,
    subscribe,
    speak: () => {},
    cancel: () => {},
  };
  return { on: false, input, output, spoken: vi.fn(async () => true) };
});
vi.mock('../../../contexts/VoiceProviderContext', () => ({
  useOptionalVoiceProviderContext: () => null,
  useVoiceProviderContext: () =>
    voice.on
      ? { activeSTT: voice.input, activeTTS: voice.output }
      : { activeSTT: null, activeTTS: null },
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => flags,
}));
// What the body hands the browser activity owner, recorded per render; the
// owner itself is covered by its mounted-caller tests.
const browserActivity = vi.hoisted(() => ({
  props: [] as { enabled: boolean; experienceEnabled?: boolean }[],
}));
vi.mock('../../../float-over-chat/BoundBrowserActivityProvider', () => ({
  BoundBrowserActivityProvider: ({
    children,
    enabled,
    experienceEnabled,
  }: {
    children: React.ReactNode;
    enabled: boolean;
    experienceEnabled?: boolean;
  }) => {
    browserActivity.props.push({ enabled, experienceEnabled });
    return children;
  },
}));
vi.mock('../../../hooks/useActiveChatSessions', () => ({
  useSendMessage: () => vi.fn(),
  useCancelMessage: () => vi.fn(),
}));
vi.mock('../../../lib/outboundQueue', () => ({
  outboundDispatch: {
    discard: vi.fn(async () => {}),
    retiredKeys: vi.fn(async () => ({ accepted: [] })),
  },
}));
vi.mock('../../../contexts/ActiveChatsContext', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../contexts/ActiveChatsContext')
    >();
  return {
    ...actual,
    useActiveChatActions: () => ({
      updateChat: actual.activeChatsStore.updateChat.bind(
        actual.activeChatsStore,
      ),
      clearEphemeralMessages: vi.fn(),
      addEphemeralMessage: vi.fn(),
    }),
  };
});

const agent: AgentData = {
  slug: agentId('codex'),
  name: 'Codex',
  available: true,
};
let unavailableAgent: AgentData | undefined;
const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  unavailableAgent = undefined;
  flags.clear();
  browserActivity.props = [];
  workState.current = {
    supported: false,
    settled: {},
    autoSettled: {},
    query: { isError: false, refetch: vi.fn() },
    change: { isPending: false, mutate: vi.fn() },
  };
  for (const client of clients.splice(0)) client.clear();
  setClientCredentialResolver(undefined);
  hostAuthority.current = undefined;
  vi.unstubAllGlobals();
  for (const id of Object.keys(activeChatsStore.getSnapshot()))
    activeChatsStore.removeChat(id);
});

const forkDraft = vi.fn();
function Harness({
  route,
  denyContinue = false,
  sessionFacts = {},
}: {
  route: 'host' | 'direct' | 'relay';
  denyContinue?: boolean;
  sessionFacts?: Partial<ChatSession>;
}) {
  const connection = useMemo(() => {
    const value = conversationConnection(route);
    return denyContinue
      ? {
          ...value,
          capabilities: {
            ...value.capabilities,
            continue: {
              state: 'denied' as const,
              reason: 'permission-required' as const,
            },
          },
        }
      : value;
  }, [route, denyContinue]);
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const [messages, setMessages] = useState<ChatSession['messages']>([]);
  const stored = useSyncExternalStore(
    activeChatsStore.subscribe,
    () => activeChatsStore.getSnapshot()[`tab-${route}`],
  );
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const session: ChatSession = {
    id: `tab-${route}`,
    agentSlug: agent.slug,
    agentName: agent.name,
    title: 'Shared chat',
    source: 'manual',
    messages: stored?.messages ?? messages,
    input: stored?.input ?? input,
    attachments: [],
    queuedMessages: [],
    inputHistory: [],
    status: running ? 'sending' : 'idle',
    error: null,
    createdAt: 0,
    updatedAt: 0,
    stationBinding: connection.binding,
    orchestrationTurnOpen: running,
    ...sessionFacts,
  };
  const transport = createConversationTransport(connection);
  const chatInput: ReturnType<typeof useChatInput> = {
    textareaRef,
    askParent: async () => ({ kind: 'queued' }),
    canSendLiveImages: flags.has('visual-assistance'),
    quotes: [],
    quotedDraftText: input,
    removeQuote: () => {},
    insertCitation: async () => {},
    updateCitation: () => {},
    prepareOutgoingText: async () => ({
      text: stored?.input ?? input,
      draft: stored?.input ?? input,
      quotes: [],
    }),
    input: stored?.input ?? input,
    attachments: session.attachments,
    attachmentError: null,
    refusedAttachments: [],
    dismissRefusedAttachment: () => {},
    attachmentStages: [],
    sendBlockedReason: undefined,
    attachmentNotice: undefined,
    textFromBefore: false,
    textHasNoRoom: false,
    attachUnavailableReason: undefined,
    removalUnblocksSend: false,
    currentModel: undefined,
    canModelSelect: false,
    modelSelectionReason: undefined,
    modelsStale: false,
    commandNotice: undefined,
    modelNotice: undefined,
    modelQuery: null,
    commandQuery: null,
    slashCommands: [],
    handleInputChange: setInput,
    handleSend: async (overrideText) => {
      const sent = overrideText ?? input;
      await transport.send(
        {
          target: { environment: { kind: 'current' }, agent: agent.slug },
          message: sent,
          clientTurnId: 'shared-turn',
        },
        async () => {
          throw new Error('No visual skill in this fixture');
        },
      );
      setMessages([
        {
          id: 'sent',
          role: 'user',
          content: sent,
          timestamp: 0,
          clientId: 'shared-turn',
          turnId: 'turn',
        },
      ]);
      setInput('');
      setRunning(true);
    },
    sendComposedMessage: async () => false,
    sendSpokenMessage: voice.spoken,
    handleCancel: async () => {
      await transport.stop({ threadId: 'child', turnId: 'turn' });
      setRunning(false);
    },
    handleClearInput: () => setInput(''),
    handleAddAttachments: () => {},
    selectAttachmentFiles: async () => {},
    replaceAttachmentFile: async () => {},
    setAttachmentError: () => {},
    retryAttachmentStage: async () => {},
    cancelAttachmentStage: async () => {},
    handleRemoveAttachment: () => {},
    handleClearAttachments: () => {},
    handleModelSelect: () => {},
    handleModelReset: () => {},
    handleModelRuntimeOptionChange: () => {},
    handleApprovalModeChange: () => {},
    handleAcpSessionModeChange: async () => {},
    handleModelOpen: () => {},
    openModelForExecution: () => {},
    handleModelClose: () => {},
    handleCommandSelect: async () => {},
    handleCommandClose: () => {},
    handleHistoryUp: () => {},
    handleHistoryDown: () => {},
    handleRestorePortableDraft: () => {},
    updateFromInput: () => {},
    closeAll: () => {},
  };
  return (
    <ConversationConnectionProvider
      value={{
        apiBase: connection.targetApiBase,
        requestScope: {
          ...connection.requestScope,
          isCurrent: connection.isCurrent,
        },
        station: connection,
      }}
    >
      <ConversationBody
        activeSession={session}
        onResendFromMessage={forkDraft}
        chatFontSize={14}
        dockHeight={600}
        modelSupportsAttachments={false}
        fileAttachmentsSupported={false}
        availableModels={[]}
        chatInput={chatInput}
      />
    </ConversationConnectionProvider>
  );
}

const modelCommandModels: SelectableModel[] = [
  { id: 'small', name: 'Small', providerId: 'same-provider' },
  { id: 'large', name: 'Large', providerId: 'same-provider' },
];

function ModelCommandChat({ session }: { session: ChatSession }) {
  const chatInput = useChatInput({
    apiBase: 'http://source.test',
    sessionId: session.id,
    agentSlug: session.agentSlug,
    conversationId: session.conversationId,
    availableModels: modelCommandModels,
  });
  return (
    <ConversationConnectionProvider value={{ apiBase: 'http://source.test' }}>
      <ConversationBody
        activeSession={session}
        chatFontSize={14}
        dockHeight={600}
        modelSupportsAttachments={false}
        fileAttachmentsSupported={false}
        availableModels={modelCommandModels}
        executionModels={[
          ...modelCommandModels,
          {
            id: 'external',
            name: 'External',
            executionAgentId: 'external-agent',
          },
        ]}
        chatInput={chatInput}
      />
    </ConversationConnectionProvider>
  );
}

function renderCommandChat(id: string, facts: Partial<ChatSession> = {}) {
  const session: ChatSession = {
    id,
    title: 'Model choices',
    agentSlug: agent.slug,
    agentName: agent.name,
    conversationId: 'conversation-model-command',
    source: 'manual',
    messages: [],
    input: '',
    attachments: [],
    queuedMessages: [],
    inputHistory: [],
    status: 'idle',
    error: null,
    createdAt: 0,
    updatedAt: 0,
    executionMode: EXECUTION_MODE.STATION,
    ...facts,
  };
  activeChatsStore.initChat(session.id, {
    agentSlug: session.agentSlug,
    agentName: session.agentName,
    title: session.title,
    conversationId: session.conversationId,
    executionMode: EXECUTION_MODE.STATION,
    providerId: 'same-provider',
    model: 'small',
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <PreviewProvider>
        <ActiveChatsProvider>
          <ChatWorkspacePreviewContext.Provider
            value={{
              enabled: true,
              foldLeft: false,
              foldRight: false,
              foldSidebar: false,
              spanDock: false,
              workspaceWidth: 1200,
            }}
          >
            <ModelCommandChat session={session} />
          </ChatWorkspacePreviewContext.Provider>
        </ActiveChatsProvider>
      </PreviewProvider>
    </QueryClientProvider>,
  );
  return session;
}

test('a command that was not sent says why on the box, once, until the line changes or it is dismissed', async () => {
  const session = renderCommandChat('command-notice');
  const user = userEvent.setup();
  const box = await screen.findByRole('textbox');
  const line = '/help "x';
  const text = 'Nothing was sent. A quote (") is opened and never closed.';
  const refused = (attempt: number) =>
    act(() =>
      activeChatsStore.updateChat(session.id, {
        input: line,
        commandNotice: { line, text, attempt },
      }),
    );
  refused(1);
  refused(2);
  expect(screen.getAllByText(text)).toHaveLength(1);
  expect(screen.queryByText(/Tried/)).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByText(text)).toBeNull();
  refused(1);
  expect(screen.getByText(text)).toBeTruthy();
  await user.type(box, '"');
  expect(screen.queryByText(text)).toBeNull();
});

test.each(['engine_starting', 'engine_removed'])(
  'the chat explains %s using its own engine and live queue',
  async (reasonCode) => {
    const scope = {
      ...conversationConnection('host').requestScope,
      isCurrent: () => true,
    };
    hostAuthority.current = scope;
    setClientCredentialResolver(() => ({
      origin: scope.apiBase,
      credential: 'fixture-token',
      requestAuthority: scope,
    }));
    unavailableAgent = {
      ...agent,
      available: false,
      unavailableReason: 'Reconnect the engine.',
      unavailableFix: { kind: 'connection-broken', target: agent.slug },
    };
    const waiting = reasonCode === 'engine_starting';
    const message = {
      conversationId: 'conversation-model-command',
      kind: 'follow-up',
      state: waiting ? 'queued' : 'refused',
      clientTurnId: 'map',
      ownedByCaller: true,
      reasonCode,
      reason: waiting
        ? 'Waiting for Harbor to start'
        : 'This engine was removed.',
      message: 'Check the ferry schedule',
      createdAt: '2026-12-27T01:00:00Z',
      updatedAt: '2026-12-27T01:00:00Z',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const path = new URL(String(input), scope.apiBase).pathname;
        if (path.endsWith('/inbox'))
          return Response.json({
            success: true,
            data: { queueControls: true, entries: [message] },
          });
        if (path === '/api/terminal/runs')
          return Response.json({ success: true, data: { runs: [] } });
        if (path.endsWith('/agent-schedule/conversation-model-command'))
          return Response.json({
            success: true,
            data: { wakeUps: [], jobProposals: [], jobs: [] },
          });
        if (path === '/api/agents')
          return Response.json({ success: true, data: [unavailableAgent] });
        throw new Error('Unexpected request ' + path);
      }),
    );
    renderCommandChat('model-command', {
      agentName: 'Harbor',
      agentConnectionId: engineConnectionId(agent.slug),
      provider: 'acp',
    });
    if (waiting) {
      expect(
        await screen.findByText('Waiting for Harbor to start'),
      ).toBeTruthy();
      expect(screen.queryByText('This agent is unavailable.')).toBeNull();
      expect(screen.queryByText('Open engine settings')).toBeNull();
    } else {
      await userEvent
        .setup()
        .click(await screen.findByRole('button', { name: 'Not sent · 1' }));
      expect(await screen.findByText(/^Harbor was removed\./)).toBeTruthy();
    }
  },
);

test('Edit copies a refused message with a missing file into an empty draft and keeps the original', async () => {
  const scope = {
    ...conversationConnection('host').requestScope,
    isCurrent: () => true,
  };
  hostAuthority.current = scope;
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    credential: 'fixture-token',
    requestAuthority: scope,
  }));
  const writes = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method && init.method !== 'GET') writes(init.method);
      const path = new URL(String(input), scope.apiBase).pathname;
      if (path === '/api/terminal/runs')
        return Response.json({ success: true, data: { runs: [] } });
      if (
        path === '/api/orchestration/agent-schedule/conversation-model-command'
      )
        return Response.json({
          success: true,
          data: { wakeUps: [], jobProposals: [], jobs: [] },
        });
      return Response.json({
        success: true,
        data: path.endsWith('/inbox')
          ? {
              queueControls: true,
              entries: [
                {
                  conversationId: 'conversation-model-command',
                  kind: 'follow-up',
                  state: 'refused',
                  clientTurnId: 'old',
                  ownedByCaller: true,
                  canResend: true,
                  reasonCode: 'attachment_unavailable',
                  reason: 'A file is missing.',
                  message: 'Check the route',
                  attachments: [
                    {
                      kind: 'file',
                      name: 'routes.txt',
                      mimeType: 'text/plain',
                      size: 2,
                    },
                  ],
                  createdAt: '2026-12-27T01:00:00Z',
                  updatedAt: '2026-12-27T01:00:00Z',
                },
              ],
            }
          : [],
      });
    }),
  );
  const session = renderCommandChat('model-command');
  const user = userEvent.setup();
  const field = await screen.findByRole<HTMLTextAreaElement>('textbox');
  await user.type(field, 'An earlier draft');
  const open = () => screen.findByRole('button', { name: 'Not sent · 1' });
  await user.click(await open());
  const warning =
    'Your message box already has text. Send or clear it, then edit this one.';
  await user.click(await screen.findByRole('button', { name: 'Edit' }));
  expect(await screen.findByText(warning)).toBeTruthy();
  expect(activeChatsStore.getSnapshot()[session.id]?.input).toBe(
    'An earlier draft',
  );
  await user.keyboard('{Escape}');
  expect(field.value).toBe('An earlier draft');
  await user.clear(field);
  await user.click(await open());
  expect(screen.queryByText(warning)).toBeNull();
  await user.click(await screen.findByRole('button', { name: 'Edit' }));
  await waitFor(() => expect(field.value).toBe('Check the route'));
  expect(activeChatsStore.getSnapshot()[session.id]?.input).toBe(
    'Check the route',
  );
  expect(await open()).toBeTruthy();
  expect(writes).not.toHaveBeenCalled();
  await user.clear(field);
});

test('the Chats slash model picker excludes other engines and closes after a local choice', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ success: true, data: [] })),
  );
  const session = renderCommandChat('model-command');
  const user = userEvent.setup();
  await user.type(await screen.findByRole('textbox'), '/model ');
  await screen.findByRole('option', { name: /Large/ });
  expect(screen.queryByRole('option', { name: /External/ })).toBeNull();
  expect(
    activeChatsStore.getSnapshot()[session.id]?.requestedModel,
  ).toBeUndefined();
  await user.click(screen.getByRole('option', { name: /Large/ }));
  expect(activeChatsStore.getSnapshot()[session.id]?.requestedModel).toBe(
    'large',
  );
  expect(screen.queryByRole('listbox', { name: 'Suggestions' })).toBeNull();
});

function Destination({
  scope,
}: {
  scope: NonNullable<typeof hostAuthority.current>;
}) {
  const port = useLiveChat(scope, null);
  return <output>{port?.current.agent ?? 'No live chat'}</output>;
}
test('a writable host composer withdraws live pictures on access loss', async () => {
  const connection = conversationConnection('host');
  const scope = { ...connection.requestScope, isCurrent: connection.isCurrent };
  hostAuthority.current = scope;
  flags.add('visual-assistance');
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    credential: 'fixture-token',
    requestAuthority: scope,
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const path = new URL(String(input), scope.apiBase).pathname;
      if (path === '/api/terminal/runs')
        return Response.json({ success: true, data: { runs: [] } });
      if (path === '/api/orchestration/agent-schedule/thread')
        return Response.json({
          success: true,
          data: { wakeUps: [], jobProposals: [], jobs: [] },
        });
      return Response.json({
        success: true,
        data: path === '/api/agents' ? [agent] : [],
      });
    }),
  );
  activeChatsStore.initChat('tab-host', {
    agentSlug: agent.slug,
    agentName: agent.name,
    title: 'Shared chat',
    conversationId: 'thread',
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  const tree = (denied: boolean) => (
    <QueryClientProvider client={client}>
      <PreviewProvider>
        <Harness
          route="host"
          denyContinue={denied}
          sessionFacts={{ conversationId: 'thread' }}
        />
        <Destination scope={scope} />
      </PreviewProvider>
    </QueryClientProvider>
  );
  const view = render(tree(false));
  await waitFor(() =>
    expect(view.container.querySelector('output')?.textContent).toBe('Codex'),
  );
  view.rerender(tree(true));
  await waitFor(() =>
    expect(view.container.querySelector('output')?.textContent).toBe(
      'No live chat',
    ),
  );
});

test('Continue in a new chat takes the current text to a fork without sending it', async () => {
  const connection = conversationConnection('host');
  setClientCredentialResolver(() => ({
    origin: connection.requestScope.apiBase,
    credential: 'fixture-token',
    requestAuthority: { ...connection.requestScope, isCurrent: () => true },
  }));
  const sent = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === 'POST' && String(input).endsWith('/chat')) sent();
      return Response.json({
        success: true,
        data: String(input).endsWith('/api/agents') ? [agent] : [],
      });
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  const notice =
    "Station can't tell if this chat is still starting. Your new message wasn't sent.";
  render(
    <QueryClientProvider client={client}>
      <PreviewProvider>
        <Harness
          route="host"
          sessionFacts={{
            conversationId: 'chat',
            attachments: [
              {
                id: 'note',
                name: 'routes.txt',
                type: 'text/plain',
                size: 2,
                data: 'data:text/plain;base64,aGk=',
              },
              {
                id: 'staged',
                name: 'harbor.pdf',
                type: 'application/pdf',
                size: 10,
                data: '',
              },
            ],
            messages: [
              {
                role: 'assistant',
                content: 'Done',
                timestamp: 1,
                turnId: 'last',
                agentSlug: agent.slug,
                answerEligible: true,
              },
              {
                id: 'notice',
                role: 'system',
                content: notice,
                timestamp: 2,
                ephemeral: true,
                sendFailure: true,
                continueInNewChat: { targetAgent: 'agent-b' },
              },
            ],
          }}
        />
      </PreviewProvider>
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  const composer = await screen.findByRole<HTMLTextAreaElement>('textbox');
  await waitFor(() => expect(composer.disabled).toBe(false));
  await user.type(composer, 'Check the route');
  expect(composer.value).toBe('Check the route');
  expect(screen.getAllByText(notice)).toHaveLength(1);
  // Only the file whose bytes this browser doesn't have is left behind.
  expect(
    screen.getByText(
      'harbor.pdf stays in this chat. Attach it again in the new one.',
    ),
  ).toBeTruthy();
  expect(
    screen
      .getByRole('button', { name: 'Send' })
      .classList.contains('chat-input__send-btn--active'),
  ).toBe(false);
  expect(forkDraft).not.toHaveBeenCalled();
  await user.click(
    screen.getByRole('button', { name: 'Continue in a new chat' }),
  );
  expect(sent).not.toHaveBeenCalled();
  expect(forkDraft).toHaveBeenCalledWith(
    expect.objectContaining({
      fork: expect.objectContaining({ turnId: 'last' }),
      mode: 'continue',
      parts: [
        {
          type: 'file',
          name: 'routes.txt',
          mediaType: 'text/plain',
          url: 'data:text/plain;base64,aGk=',
        },
      ],
      targetAgent: 'agent-b',
      text: 'Check the route',
    }),
  );
});

test('the real composer applies a narrowed connection ceiling and retains its draft without an open caller-access response', async () => {
  const connection = conversationConnection('relay');
  setClientCredentialResolver(() => ({
    origin: connection.requestScope.apiBase,
    credential: 'fixture-token',
    requestAuthority: { ...connection.requestScope, isCurrent: () => true },
  }));
  const request = vi.fn<typeof fetch>(async (input) =>
    Response.json({
      success: true,
      data: String(input).endsWith('/api/agents') ? [agent] : [],
    }),
  );
  vi.stubGlobal('fetch', request);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  const tree = (denied: boolean) => (
    <QueryClientProvider client={client}>
      <PreviewProvider>
        <Harness route="relay" denyContinue={denied} />
      </PreviewProvider>
    </QueryClientProvider>
  );
  const view = render(tree(false));
  const composer = await screen.findByRole('textbox');
  await waitFor(() => expect(composer.hasAttribute('disabled')).toBe(false));
  await userEvent.setup().type(composer, 'A retained answer');
  expect(
    screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled'),
  ).toBe(false);
  view.rerender(tree(true));
  await waitFor(() => expect(composer.hasAttribute('disabled')).toBe(true));
  expect((composer as HTMLTextAreaElement).value).toBe('A retained answer');
  expect(
    screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled'),
  ).toBe(true);
  expect(
    request.mock.calls.filter(([, options]) => options?.method === 'POST'),
  ).toEqual([]);
});

test('a suggested follow-up waits for a writable empty composer, inserts for editing or sends once', async () => {
  const connection = conversationConnection('host');
  setClientCredentialResolver(() => ({
    origin: connection.requestScope.apiBase,
    credential: 'fixture-token',
    requestAuthority: { ...connection.requestScope, isCurrent: () => true },
  }));
  const sent: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/chat') && init?.method === 'POST') {
        sent.push(JSON.parse(String(init.body)).message);
        return Response.json({
          success: true,
          data: {
            conversationId: 'one',
            sessionId: 'tab-host',
            providerTurnId: 'next',
          },
        });
      }
      return Response.json({
        success: true,
        data: url.endsWith('/agents') ? [agent] : [],
      });
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(client);
  client.setQueryData(['config'], { promptSuggestions: false });
  const tree = (turnId: string, denyContinue = false) => (
    <QueryClientProvider client={client}>
      <PreviewProvider>
        <Harness
          route="host"
          denyContinue={denyContinue}
          sessionFacts={{
            messages: [
              {
                id: turnId,
                role: 'assistant',
                content:
                  turnId === 'native'
                    ? 'Ready.'
                    : turnId === 'second'
                      ? 'Would you like me to run the tests?'
                      : turnId === 'assistant-voice'
                        ? 'Fixed.\n\nNext step: I can add a test for slow searches.'
                        : 'Fixed.\n\nNext step: Run the tests.',
                sessionId: 'tab-host',
                turnId,
                answerEligible: true,
                timestamp: 1,
              },
            ],
          }}
        />
      </PreviewProvider>
    </QueryClientProvider>
  );
  const user = userEvent.setup();
  const view = render(tree('first'));
  const field = await screen.findByRole<HTMLTextAreaElement>('textbox', {
    name: 'Message',
  });
  const suggestion = () =>
    screen.queryByRole('button', { name: 'Send suggestion' });
  expect(suggestion()).toBeNull();
  act(() => {
    client.setQueryData(['config'], { promptSuggestions: true });
  });
  await user.click(
    await screen.findByRole('button', {
      name: 'Insert suggestion: Run the tests.',
    }),
  );
  expect(field.value).toBe('Run the tests.');
  expect(document.activeElement).toBe(field);
  await user.clear(field);
  expect(suggestion()).toBeNull();
  view.rerender(tree('second'));
  await user.keyboard('{Tab}');
  expect(field.value).toBe('Run the tests.');
  await user.clear(field);
  view.rerender(tree('third'));
  await user.keyboard('{Escape}');
  expect(suggestion()).toBeNull();
  expect(sent).toEqual([]);
  const key = (turnId: string) => [
    'prompt-suggestion',
    connection.targetApiBase,
    connection.requestScope.authorityKey,
    'tab-host',
    turnId,
  ];
  // Sending the assistant's own words would put them in the person's mouth.
  view.rerender(tree('assistant-voice'));
  expect(suggestion()).toBeNull();
  act(() => {
    client.setQueryData(key('assistant-voice'), 'Add that test.');
  });
  await screen.findByRole('button', {
    name: 'Insert suggestion: Add that test.',
  });
  view.rerender(tree('native', true));
  act(() => {
    client.setQueryData(key('native'), 'Review the patch.');
  });
  expect(suggestion()).toBeNull();
  view.rerender(tree('native'));
  await user.type(field, 'My draft');
  expect(suggestion()).toBeNull();
  expect(field.value).toBe('My draft');
  await user.clear(field);
  await user.click(
    await screen.findByRole('button', { name: 'Send suggestion' }),
  );
  await waitFor(() => expect(sent).toEqual(['Review the patch.']));
  expect(suggestion()).toBeNull();
});

test('a trusted visual reply choice appends to this conversation’s draft and waits for Send', async () => {
  const connection = conversationConnection('host');
  const reference = {
    version: 1 as const,
    sessionId: 'tab-host',
    pageId: '3eb7cd0b-b201-460f-9999-7f6452c78aa9',
  };
  setClientCredentialResolver(() => ({
    origin: connection.requestScope.apiBase,
    credential: 'fixture-token',
    requestAuthority: { ...connection.requestScope, isCurrent: () => true },
  }));
  const request = vi.fn<typeof fetch>(async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === `/api/html-replies/${reference.sessionId}/${reference.pageId}`)
      return Response.json({
        success: true,
        interactive: true,
        frameOrigin: 'http://sandbox.test',
        data: {
          ...reference,
          reference,
          conversationId: 'conversation-1',
          html: '<h1>Layout</h1>',
          height: 320,
          choices: [{ id: 'side', label: 'Side panel' }],
        },
      });
    return Response.json({
      success: true,
      data: path === '/api/agents' ? [agent] : [],
    });
  });
  vi.stubGlobal('fetch', request);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <PreviewProvider>
        <Harness
          route="host"
          sessionFacts={{
            conversationId: 'conversation-1',
            messages: [
              {
                id: 'visual',
                role: 'assistant',
                content: '',
                timestamp: 0,
                contentParts: [
                  {
                    type: 'tool-invocation',
                    state: 'result',
                    toolCallId: `html-reply:${reference.pageId}`,
                    toolName: 'station-control/html_render',
                    htmlReply: reference,
                  },
                ],
              },
            ],
          }}
        />
      </PreviewProvider>
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  const composer = await screen.findByRole<HTMLTextAreaElement>('textbox');
  await user.type(composer, 'Keep my notes.');
  await user.click(
    await screen.findByRole('button', { name: 'Choose Side panel' }),
  );
  expect(composer.value).toBe('Keep my notes.\n\nI choose Side panel (side).');
  expect(document.activeElement).toBe(composer);
  expect(
    request.mock.calls.some(([, options]) => options?.method === 'POST'),
  ).toBe(false);
});

test('automatic speech reads only a reply completed in the same host chat', () => {
  const previous = deviceSettingsStore.get('featureSettings');
  deviceSettingsStore.set('featureSettings', {
    ...previous,
    ttsReadbackEnabled: true,
  });
  onTestFinished(() => {
    deviceSettingsStore.set('featureSettings', previous);
    speak.mockClear();
  });
  vi.stubGlobal('fetch', async () =>
    Response.json({ success: true, data: [] }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  const refused = {
    id: 'refused',
    role: 'system',
    content: 'Could not send',
    timestamp: 1,
    ephemeral: true,
    sendFailure: true,
  } as const;
  const chat = (
    route: 'host' | 'direct' | 'relay',
    sending: boolean,
    result?: string | typeof refused,
    id = 'same-tab',
  ) => (
    <QueryClientProvider client={client}>
      <PreviewProvider>
        <Harness
          route={route}
          sessionFacts={{
            id,
            status: sending ? 'sending' : 'idle',
            orchestrationTurnOpen: sending,
            messages: [
              {
                id: 'prior',
                role: 'assistant',
                content: 'Previous answer',
                timestamp: 0,
              },
              typeof result === 'object'
                ? result
                : {
                    id: 'request',
                    role: 'user',
                    content: 'Next question',
                    timestamp: 1,
                  },
              ...(typeof result === 'string'
                ? [
                    {
                      id: 'answer',
                      role: 'assistant' as const,
                      content: result,
                      timestamp: 2,
                    },
                  ]
                : []),
            ],
          }}
        />
      </PreviewProvider>
    </QueryClientProvider>
  );
  const view = render(chat('host', true));
  view.rerender(chat('host', false, 'Local reply'));
  expect(speak).toHaveBeenCalledExactlyOnceWith('Local reply');
  speak.mockClear();
  view.rerender(chat('host', true));
  view.rerender(chat('host', false));
  view.rerender(chat('host', true));
  view.rerender(chat('host', false, refused));
  view.rerender(chat('host', true));
  view.rerender(chat('host', false, 'Another chat', 'other-tab'));
  for (const route of ['direct', 'relay'] as const) {
    view.rerender(chat(route, true));
    view.rerender(chat(route, false, 'Peer reply'));
    view.rerender(chat(route, true));
    view.rerender(chat('host', false, 'Earlier reply'));
  }
  expect(speak).not.toHaveBeenCalled();
});

test.each(['host', 'direct', 'relay'] as const)(
  '%s uses the shared composer, transcript and turn Stop',
  async (route) => {
    const connection = conversationConnection(route);
    const requests: Array<{ url: string; body: unknown }> = [];
    const projectAndContinuity: string[] = [];
    setClientCredentialResolver(() => ({
      origin: connection.requestScope.apiBase,
      credential: 'fixture-token',
      requestAuthority: { ...connection.requestScope, isCurrent: () => true },
    }));
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = String(input);
        if (url.endsWith('/continuity') || url.endsWith('/chat-defaults')) {
          projectAndContinuity.push(url);
          return new Response(null, { status: 404 });
        }
        if (url.endsWith('/api/agents'))
          return Response.json({ success: true, data: [agent] });
        if (init?.method === 'POST') {
          requests.push({ url, body: JSON.parse(String(init.body)) });
          return Response.json({
            success: true,
            data: url.endsWith('/chat')
              ? {
                  conversationId: 'conversation',
                  sessionId: 'child',
                  providerTurnId: 'turn',
                }
              : {},
          });
        }
        return Response.json({ success: true, data: [] });
      }),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.push(client);
    render(
      <QueryClientProvider client={client}>
        <PreviewProvider>
          <Harness route={route} sessionFacts={{ projectSlug: 'draft' }} />
        </PreviewProvider>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    const composer = await screen.findByRole('textbox');
    await waitFor(() => expect(composer.hasAttribute('disabled')).toBe(false));
    await user.type(composer, 'Hello from the shared composer');
    await user.keyboard('{Enter}');
    await screen.findByText('Hello from the shared composer');
    await user.click(
      await screen.findByRole('button', { name: 'Stop the current turn' }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Stop the current turn' }),
      ).toBeNull(),
    );
    expect(new Set(projectAndContinuity)).toEqual(
      new Set(
        route === 'relay'
          ? []
          : [
              `${connection.targetApiBase}/api/projects/draft/chat-defaults`,
              `${connection.targetApiBase}/api/orchestration/sessions/tab-${route}/continuity`,
            ],
      ),
    );
    expect(requests).toEqual([
      {
        url: `${connection.targetApiBase}/api/orchestration/chat`,
        body: expect.objectContaining({
          message: 'Hello from the shared composer',
          clientTurnId: 'shared-turn',
        }),
      },
      {
        url: `${connection.targetApiBase}/api/orchestration/commands`,
        body: { type: 'interruptTurn', threadId: 'child', turnId: 'turn' },
      },
    ]);
  },
);
// Keep the refusal projection and its actions identical on every route.
test.each(['host', 'direct', 'relay'] as const)(
  '%s renders a refusal inside the user bubble and Edit returns it to the composer',
  async (route) => {
    const text = 'Please continue this work.';
    const retry = vi.fn();
    const connection = conversationConnection(route);
    activeChatsStore.initChat(`tab-${route}`, {
      agentSlug: agent.slug,
      agentName: agent.name,
      title: 'Shared chat',
    });
    activeChatsStore.updateChat(`tab-${route}`, {
      messages: [
        {
          id: 'refused',
          role: 'user',
          clientId: 'refused-key',
          content: text,
          timestamp: 0,
          action: { label: 'Retry', handler: retry },
          deliveryNotice: {
            clientTurnId: 'refused-key',
            text,
            state: 'not-sent',
            description: "Receiver didn't accept this message.",
            diagnostic: 'peer_chat_target_refused: insufficient_scope',
          },
        },
        {
          id: 'reply',
          role: 'assistant',
          content: 'An earlier reply',
          timestamp: 1,
        },
      ],
      stationBinding: connection.binding,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () =>
        Response.json({ success: true, data: [] }),
      ),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.push(client);
    const { container } = render(
      <QueryClientProvider client={client}>
        <PreviewProvider>
          <Harness route={route} />
        </PreviewProvider>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    const message = await screen.findByText(text);
    const bubble = message.closest('.message');
    expect(bubble?.classList.contains('user')).toBe(true);
    expect(bubble?.classList.contains('message--delivery-not-sent')).toBe(true);
    expect(bubble?.querySelectorAll('.message-delivery')).toHaveLength(1);
    expect(
      screen.getAllByText("Receiver didn't accept this message."),
    ).toHaveLength(1);
    const diagnostic = screen.getByText(
      'peer_chat_target_refused: insufficient_scope',
    );
    expect(diagnostic.closest('details')?.open).toBe(false);
    expect(container.textContent).not.toMatch(/via Source|via Receiver/i);
    await user.click(screen.getByRole('button', { name: /^Send now$/ }));
    expect(retry).toHaveBeenCalledOnce();
    await user.click(
      within(bubble as HTMLElement).getByRole('button', {
        name: 'More message actions',
      }),
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    await waitFor(() =>
      expect(container.querySelector('.message--delivery-not-sent')).toBeNull(),
    );
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
      text,
    );
  },
);

test.each([
  { provider: 'claude' as const, connection: 'configured', expected: 'codex' },
  { provider: 'claude' as const, connection: 'previous', expected: 'claude' },
])(
  'composer mark follows configuration only while it names the session: $connection',
  async ({ provider, connection, expected }) => {
    const connectionTarget = conversationConnection('host');
    setClientCredentialResolver(() => ({
      origin: connectionTarget.requestScope.apiBase,
      credential: 'fixture',
      requestAuthority: {
        ...connectionTarget.requestScope,
        isCurrent: () => true,
      },
    }));
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) =>
        Response.json({
          success: true,
          data: String(input).endsWith('/api/agents') ? [agent] : [],
        }),
      ),
    );
    const original = { ...agent };
    Object.assign(agent, {
      engineId: 'codex',
      execution: { agentConnectionId: 'configured' },
    });
    try {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      clients.push(client);
      render(
        <QueryClientProvider client={client}>
          <PreviewProvider>
            <Harness
              route="host"
              sessionFacts={{
                orchestrationProvider: provider,
                agentConnectionId: engineConnectionId(connection),
              }}
            />
          </PreviewProvider>
        </QueryClientProvider>,
      );
      await waitFor(() => {
        const trigger = screen.getByRole('button', { name: /^Agent & model/ });
        const marks = trigger.querySelectorAll('[data-brand-key]');
        expect(
          Array.from(marks, (mark) => mark.getAttribute('data-brand-key')),
        ).toEqual(
          connection === 'configured' ? ['codex'] : ['codex', expected],
        );
      });
    } finally {
      for (const key of Object.keys(agent))
        delete (agent as unknown as Record<string, unknown>)[key];
      Object.assign(agent, original);
    }
  },
);

describe('the composer of a chat with a worktree record', () => {
  test.each([
    [
      'discarded',
      { state: 'settled', outcome: 'discarded' },
      'This chat’s worktree was discarded. The chat cannot continue.',
    ],
    [
      'cleanup with confirmed removal',
      {
        state: 'settled',
        outcome: 'cleaned-up-without-decision',
        evidence: { afterCleanup: { worktree: 'absent' } },
      },
      'This chat’s worktree is gone. The chat cannot continue.',
    ],
    ['pending', { state: 'pending', outcome: 'discarded' }, null],
    ['no settlement', null, null],
  ] as const)(
    '%s controls whether the chat can continue',
    async (_label, settlement, notice) => {
      const connection = conversationConnection('host');
      hostAuthority.current = {
        ...connection.requestScope,
        isCurrent: connection.isCurrent,
      };
      setClientCredentialResolver(() => ({
        origin: connection.requestScope.apiBase,
        credential: 'fixture-token',
        requestAuthority: hostAuthority.current,
      }));
      const request = vi.fn<typeof fetch>(async (input) => {
        const { pathname } = new URL(String(input));
        if (pathname.endsWith('/worktree-settlement'))
          return Response.json({
            success: true,
            data: { settlement, worktree: null },
          });
        if (pathname.startsWith('/api/orchestration/agent-schedule/'))
          return Response.json({
            success: true,
            data: { wakeUps: [], jobProposals: [], jobs: [] },
          });
        if (pathname === '/api/terminal/runs')
          return Response.json({ success: true, data: { runs: [] } });
        return Response.json({
          success: true,
          data: pathname === '/api/agents' ? [agent] : [],
        });
      });
      vi.stubGlobal('fetch', request);
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      clients.push(client);
      render(
        <QueryClientProvider client={client}>
          <PreviewProvider>
            <Harness
              route="host"
              sessionFacts={{ conversationId: 'conversation-1' }}
            />
          </PreviewProvider>
        </QueryClientProvider>,
      );
      await waitFor(() =>
        expect(
          client.getQueryState([
            'session-worktree',
            hostAuthority.current?.apiBase,
            hostAuthority.current?.authorityKey,
            'conversation-1',
          ])?.status,
        ).toBe('success'),
      );
      const composer = await screen.findByRole<HTMLTextAreaElement>('textbox');
      if (notice) {
        await screen.findByText(notice);
      } else {
        expect(screen.queryByText(/The chat cannot continue/)).toBeNull();
        await userEvent.setup().type(composer, 'A draft');
        expect(composer.value).toBe('A draft');
      }
      expect(composer.disabled).toBe(Boolean(notice));
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Send' })
          .disabled,
      ).toBe(Boolean(notice));
      expect(
        request.mock.calls.some(([, init]) => init?.method === 'POST'),
      ).toBe(false);
    },
  );
});

describe('a conversation this person settled', () => {
  const settledAt = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
  function renderSettled(
    route: 'host' | 'relay' | 'direct',
    supported = true,
    /** When the Station settled each chat because its pull requests merged. */
    autoSettled: Record<string, string> = {},
    companion: React.ContextType<typeof ConversationCompanionContext> = null,
  ) {
    const connection = conversationConnection(route);
    workState.current = {
      supported,
      settled: supported ? { 'conversation-1': settledAt } : {},
      autoSettled,
      query: { isError: false, refetch: vi.fn() },
      change: { isPending: false, mutate: vi.fn() },
    };
    setClientCredentialResolver(() => ({
      origin: connection.requestScope.apiBase,
      credential: 'fixture-token',
      requestAuthority: { ...connection.requestScope, isCurrent: () => true },
    }));
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = String(input);
        if (url.endsWith('/api/agents'))
          return Response.json({ success: true, data: [agent] });
        return Response.json({
          success: true,
          data:
            init?.method === 'POST' && url.endsWith('/chat')
              ? {
                  conversationId: 'conversation-1',
                  sessionId: 'child',
                  providerTurnId: 'turn',
                }
              : [],
        });
      }),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.push(client);
    const tree = (tab?: string) => (
      <QueryClientProvider client={client}>
        <PreviewProvider>
          <ConversationCompanionContext.Provider value={companion}>
            <Harness
              route={route}
              sessionFacts={{
                ...(tab ? { id: tab } : {}),
                conversationId: 'conversation-1',
                messages: [
                  { id: 'ask', role: 'user', content: 'Ship it', timestamp: 0 },
                  {
                    id: 'reply',
                    role: 'assistant',
                    content: 'Shipped',
                    timestamp: 1,
                  },
                ],
              }}
            />
          </ConversationCompanionContext.Provider>
        </PreviewProvider>
      </QueryClientProvider>
    );
    const view = render(tree());
    // The same body, showing another of this device's chats.
    return { ...view, openTab: (tab: string) => view.rerender(tree(tab)) };
  }

  test('the dock shares only the host transcript and draft with its dashboard, even for matching conversation IDs', async () => {
    const companion = vi.fn((chat: CompanionChat) => (
      <button
        type="button"
        onClick={() => chat.appendDraft?.('Check progress')}
      >
        Draft follow-up
      </button>
    ));
    const local = renderSettled('host', false, {}, companion);
    const user = userEvent.setup();
    const input = await screen.findByRole<HTMLTextAreaElement>('textbox');
    await user.type(input, 'Keep this');
    await user.click(screen.getByRole('button', { name: 'Draft follow-up' }));
    expect(input.value).toBe('Keep this\n\nCheck progress');
    expect(companion).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conversation-1',
        authorityKey: conversationConnection('host').requestScope.authorityKey,
        messages: expect.arrayContaining([
          expect.objectContaining({ content: 'Shipped' }),
        ]),
      }),
    );
    local.unmount();
    companion.mockClear();
    for (const route of ['direct', 'relay'] as const) {
      const remote = renderSettled(route, false, {}, companion);
      await screen.findByText('Shipped');
      const draft = await screen.findByRole<HTMLTextAreaElement>('textbox');
      await user.type(draft, 'Private');
      expect(draft.value).toBe('Private');
      expect(companion).not.toHaveBeenCalled();
      remote.unmount();
    }
  });

  test('the host composer offers a call only with consent and available providers', async () => {
    const first = renderSettled('host', false);
    await screen.findByRole('textbox');
    expect(
      screen.queryByRole('button', { name: 'Talk with Codex' }),
    ).toBeNull();
    first.unmount();
    flags.add('station-voice');
    renderSettled('host', false);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Talk with Codex' }),
    );
    expect(
      screen
        .getByRole('button', { name: 'Start call' })
        .hasAttribute('disabled'),
    ).toBe(true);
    expect(screen.getByText(/Choose available input/)).toBeTruthy();
    expect(
      vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST'),
    ).toBe(false);
  });

  /** Start a call over `draft`, speak, and send what was heard. */
  async function speakOver(draft: string) {
    flags.add('station-voice');
    voice.on = true;
    voice.spoken.mockClear();
    onTestFinished(() => {
      voice.on = false;
      voice.input.cancelListening();
    });
    renderSettled('host', false);
    const field = await screen.findByRole<HTMLTextAreaElement>('textbox');
    if (draft) await userEvent.type(field, draft);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Talk with Codex' }),
    );
    const start = screen.getByRole('button', { name: 'Start call' });
    // A draft does not hold the call back.
    expect(start.hasAttribute('disabled')).toBe(false);
    await userEvent.click(start);
    act(() => {
      voice.input.transcript = 'Summarize the work';
      voice.input.stopListening();
    });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Send message' }),
    );
    return field;
  }
  const posted = () =>
    vi
      .mocked(fetch)
      .mock.calls.some(
        ([url, init]) =>
          init?.method === 'POST' && String(url).endsWith('/chat'),
      );

  test('a call sends spoken words beside a draft and leaves it alone', async () => {
    const field = await speakOver('Half a thought');
    await waitFor(() =>
      expect(voice.spoken).toHaveBeenCalledExactlyOnceWith(
        'Summarize the work',
        expect.objectContaining({ startSignal: expect.any(AbortSignal) }),
      ),
    );
    // The composer's own send is not used, and the draft is still there.
    expect(posted()).toBe(false);
    expect(field.value).toBe('Half a thought');
  });

  test('a call over an empty composer keeps the ordinary send', async () => {
    await speakOver('');
    await waitFor(() => expect(posted()).toBe(true));
    expect(voice.spoken).not.toHaveBeenCalled();
  });

  test('a recording ends with its chat and never lands in the next one', async () => {
    voice.on = true;
    onTestFinished(() => {
      voice.on = false;
      voice.input.cancelListening();
    });
    const view = renderSettled('host', false);
    const field = await screen.findByRole<HTMLTextAreaElement>('textbox');
    const dictate = async (words: string) => {
      await userEvent.click(
        await screen.findByRole('button', { name: 'Dictate message' }),
      );
      expect(voice.input.state).toBe('listening');
      return () =>
        act(() => {
          voice.input.transcript = words;
          voice.input.stopListening();
        });
    };
    (await dictate('Kept words'))();
    await waitFor(() => expect(field.value).toBe('Kept words'));

    const finishLate = await dictate('Meant for the other chat');
    view.openTab('tab-other');
    expect(voice.input.state).toBe('idle');
    finishLate();
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe(
      'Kept words',
    );
  });

  test('ends the transcript with when it was settled and a Reopen', async () => {
    const { container } = renderSettled('host');
    await screen.findByText('Shipped');
    const footer = await waitFor(() => {
      const found = container.querySelector('.settled-conversation-footer');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(footer.textContent).toBe('Settled 2h ago·Reopen');
    // The footer follows the transcript's last message.
    const reply = screen.getByText('Shipped');
    expect(
      reply.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Reopen' }));
    expect(workState.current.change.mutate).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      settled: false,
    });
  });

  test('a chat the Station settled because its pull requests merged says so, and reopens like any other', async () => {
    const { container } = renderSettled('host', true, {
      'conversation-1': settledAt,
    });
    await screen.findByText('Shipped');
    const footer = await waitFor(() => {
      const found = container.querySelector('.settled-conversation-footer');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(footer.textContent).toBe(
      'Settled 2h ago when its pull requests merged·Reopen',
    );
    // Reopen is the same act as for a chat the person settled.
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Reopen' }));
    expect(workState.current.change.mutate).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      settled: false,
    });
  });

  test.each([
    [
      'a chat reopened and settled again by hand',
      {
        'conversation-1': new Date(Date.now() - 9 * 60 * 60_000).toISOString(),
      },
    ],
    ['an automatic settle of another chat', { 'conversation-2': 'any' }],
    ['no automatic settle at all', {}],
  ])('%s leaves this footer as the person’s own', async (_name, marks) => {
    const { container } = renderSettled('host', true, marks);
    await screen.findByText('Shipped');
    await waitFor(() =>
      expect(
        container.querySelector('.settled-conversation-footer')?.textContent,
      ).toBe('Settled 2h ago·Reopen'),
    );
  });

  test('the composer says sending reopens it, and a send re-reads the record', async () => {
    renderSettled('host');
    expect(
      await screen.findByText('Sending reopens this conversation'),
    ).toBeTruthy();
    expect(workState.current.query.refetch).not.toHaveBeenCalled();
    const user = userEvent.setup();
    const composer = await screen.findByRole('textbox');
    await waitFor(() => expect(composer.hasAttribute('disabled')).toBe(false));
    await user.type(composer, 'One more thing');
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(workState.current.query.refetch).toHaveBeenCalledOnce(),
    );
  });

  test.each([
    ['the preview is off', 'host' as const, false],
    ["it is another Station's conversation", 'relay' as const, true],
  ])('shows neither when %s', async (_label, route, supported) => {
    const { container } = renderSettled(route, supported);
    await screen.findByText('Shipped');
    await screen.findByRole('textbox');
    expect(container.querySelector('.settled-conversation-footer')).toBeNull();
    expect(screen.queryByText('Sending reopens this conversation')).toBeNull();
  });
});

test.each(['operator', 'read-only', 'unknown', 'other-station'] as const)(
  'the unavailable chat banner explains provider ambiguity for %s authority',
  async (authority) => {
    const connection = conversationConnection('host');
    setClientCredentialResolver(() => ({
      origin: connection.requestScope.apiBase,
      credential: 'fixture-token',
      requestAuthority: { ...connection.requestScope, isCurrent: () => true },
    }));
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.push(client);
    unavailableAgent = {
      ...agent,
      available: false,
      unavailableReason: 'Private provider diagnostic for the recorded agent',
      unavailableFix: {
        kind: 'model-connection',
        code: 'model_provider_ambiguous',
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) =>
        Response.json({
          success: true,
          data: String(request).endsWith('/api/agents')
            ? [unavailableAgent]
            : [],
        }),
      ),
    );
    const observation: AuthorityObservation | null =
      authority === 'unknown'
        ? null
        : {
            schemaVersion: AUTHORITY_OBSERVATION_SCHEMA_VERSION,
            environmentId:
              authority === 'other-station'
                ? 'another-station'
                : connection.environmentId,
            principal: { kind: 'human', id: 'reader' },
            grant:
              authority === 'read-only'
                ? {
                    kind: 'device',
                    deviceId: 'reader-device',
                    grantedScopes: ['orchestration:read'],
                  }
                : { kind: 'operator' },
          };
    render(
      <AuthorityPersistenceContext.Provider
        value={{
          status: observation ? 'verified' : 'unavailable',
          namespace: observation ? 'fixture-authority' : null,
          observation,
        }}
      >
        <QueryClientProvider client={client}>
          <PreviewProvider>
            <Harness route="host" />
          </PreviewProvider>
        </QueryClientProvider>
      </AuthorityPersistenceContext.Provider>,
    );
    expect(await screen.findByText('This agent can’t start:')).toBeTruthy();
    expect(
      screen.getByText(/more than one provider is turned on/),
    ).toBeTruthy();
    expect(
      screen.queryByText('Private provider diagnostic for the recorded agent'),
    ).toBeNull();
    if (authority === 'operator') {
      expect(
        (
          await screen.findByRole('link', { name: 'Open providers' })
        ).getAttribute('href'),
      ).toBe('/customize/providers');
    } else {
      expect(
        await screen.findByText('Ask the Station owner to turn one off.'),
      ).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Open providers' })).toBeNull();
    }
  },
);

test.each([
  { inline: false, experience: false },
  { inline: false, experience: true },
  { inline: true, experience: false },
  { inline: true, experience: true },
])(
  'the transcript passes the live inline ($inline) and Browser experience ($experience) switches to its browser activity',
  async ({ inline, experience }) => {
    if (inline) flags.add('inline-browser-activity');
    if (experience) flags.add('browser-experience');
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) =>
        Response.json({
          success: true,
          data: String(input).endsWith('/api/agents') ? [agent] : [],
        }),
      ),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.push(client);
    const tree = () => (
      <QueryClientProvider client={client}>
        <PreviewProvider>
          <Harness
            route="host"
            sessionFacts={{
              messages: [
                { id: 'ask', role: 'user', content: 'Look', timestamp: 0 },
              ],
            }}
          />
        </PreviewProvider>
      </QueryClientProvider>
    );
    const view = render(tree());
    await waitFor(() =>
      expect(browserActivity.props.at(-1)).toEqual({
        enabled: inline,
        experienceEnabled: experience,
      }),
    );
    // Switching Browser experience while the chat is open reaches the owner.
    if (experience) flags.delete('browser-experience');
    else flags.add('browser-experience');
    view.rerender(tree());
    expect(browserActivity.props.at(-1)).toEqual({
      enabled: inline,
      experienceEnabled: !experience,
    });
  },
);
