/**
 * @vitest-environment jsdom
 *
 * archive#1827. `ChatDockBody`'s `[SYSTEM_EVENT] [CHAT_ERROR:code]` marker
 * rendering is the "small UI slice" this ticket asks for: a plain-language
 * headline, the raw engine text behind a disclosure, and a "start fresh
 * session" affordance — reusing the existing `SystemEventMessage` marker +
 * `translateChatError` pattern (archive#191, archive#797) rather than inventing a
 * parallel one. This mounts the REAL `SystemEventMessage` (unlike the
 * sibling render-gate test, which mocks it out) so the rendered action
 * button and disclosure text are asserted for real.
 */

import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import { SIGNED_IN_AGAIN_CONTINUE_PROMPT } from '@kontourai/station-shared/runtime-event-projection';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../components/engine-sign-in/EngineAccountSignInSheet', () => ({
  EngineAccountSignInSheet: ({
    engineId,
    onSignedIn,
  }: {
    engineId: string;
    onSignedIn: () => void;
  }) => (
    <button type="button" onClick={onSignedIn}>
      Finish the sign-in of {engineId}
    </button>
  ),
}));
const mayNotSignIn = vi.hoisted(() => ({ current: false }));
vi.mock('../components/engine-sign-in/EngineSignInPanel', () => ({
  EngineSignInPanel: () => null,
}));
vi.mock('../components/engine-sign-in/useMayNotSignIn', () => ({
  useMayNotSignIn: () => mayNotSignIn.current,
}));
beforeEach(() => {
  mayNotSignIn.current = false;
  navigateSpy.mockClear();
});
vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    activeConnection: { id: 'test', name: 'Test Station' },
    captureCredentialEvidence: () => undefined,
  }),
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
  // archive#3764: the empty-transcript filler renders `ChatEmptyState`.
  useAgentsLoaded: () => true,
}));

const sdk = vi.hoisted(() => ({
  continueAfterMemoryExhaustion: vi.fn(),
  MemoryContinuationUnsupportedError: class extends Error {},
  // #4266: the stored events a reopened orchestration chat reads.
  fetchWindow: vi.fn(),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  continueAfterMemoryExhaustion: sdk.continueAfterMemoryExhaustion,
  MemoryContinuationUnsupportedError: sdk.MemoryContinuationUnsupportedError,
  fetchSessionEventWindowCapability: async () => true,
  fetchOrchestrationSessionEventWindow: (...args: unknown[]) =>
    sdk.fetchWindow(...args),
  fetchOrchestrationConversationEventWindow: (...args: unknown[]) =>
    sdk.fetchWindow(...args),
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://localhost:3242' }),
  useHostRequestAuthorityScope: () => undefined,
}));

vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

const navigateSpy = vi.hoisted(() => vi.fn());
vi.mock('../contexts/NavigationContext', () => {
  // NavigationContext publishes two read hooks: `useNavigation` (subscribes to
  // the store, optionally through a selector) and `useNavigationActions` (the
  // memoized actions, no subscription). This mock answers both from one value.
  const navigation = () => ({ navigate: navigateSpy });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { alias: 'operator' } }),
}));

vi.mock('../hooks/useToolApproval', () => ({
  useToolApproval: () => vi.fn(),
}));

vi.mock('../hooks/useActiveChatSessions', () => ({
  useSendMessage: () => vi.fn(),
}));

vi.mock('../components/chat/StreamingMessage', () => ({
  StreamingMessage: () => <div data-testid="streaming-message">Streaming</div>,
}));

vi.mock('../components/icons/UserIcon', () => ({
  UserIcon: () => <span aria-hidden="true">U</span>,
}));

const updateChatSpy = vi.hoisted(() => vi.fn());
const clearEphemeralSpy = vi.hoisted(() => vi.fn());
const addEphemeralSpy = vi.hoisted(() => vi.fn());
vi.mock('../contexts/ActiveChatsContext', () => ({
  useActiveChatActions: () => ({
    updateChat: updateChatSpy,
    clearEphemeralMessages: clearEphemeralSpy,
    addEphemeralMessage: addEphemeralSpy,
  }),
}));

vi.mock('../contexts/MessageContextContext', () => ({
  useMessageContextContext: () => ({ getComposedContext: () => '' }),
}));

vi.mock('../hooks/useACPConnections', () => ({
  useACPConnections: () => ({ data: [] }),
}));
vi.mock('../hooks/useShareReceiver', () => ({
  useShareReceiver: () => {},
}));

vi.mock('../hooks/useSTT', () => ({
  useSTT: () => ({
    supported: false,
    state: 'idle',
    transcript: '',
    startListening: vi.fn(),
    stopListening: vi.fn(),
  }),
}));

vi.mock('../hooks/useTTS', () => ({
  useTTS: () => ({
    supported: false,
    speaking: false,
    speak: vi.fn(),
    cancel: vi.fn(),
  }),
}));

vi.mock('../components/chat/ChatInputArea', () => ({
  ChatInputArea: () => <div data-testid="chat-input-area" />,
}));

vi.mock('../components/chat/QueuedMessages', () => ({
  QueuedMessages: () => null,
}));

import { ChatDockBody } from '../components/chat-dock/ChatDockBody';
import { captureTroubleshootSeeds } from '../components/troubleshoot/__tests__/captureTroubleshootSeeds';
import { PreviewProvider } from '../contexts/PreviewContext';
import type { ChatSession } from '../types';

function buildChatInput() {
  return {
    quotes: [],
    quotedDraftText: '',
    removeQuote: vi.fn(),
    input: '',
    attachments: [],
    attachmentStages: [],
    textareaRef: { current: null },
    currentModel: undefined,
    canModelSelect: false,
    modelQuery: null,
    commandQuery: null,
    slashCommands: [],
    handleInputChange: vi.fn(),
    handleSend: vi.fn(async () => {}),
    sendComposedMessage: vi.fn(async () => true),
    handleCancel: vi.fn(),
    handleClearInput: vi.fn(),
    handleAddAttachments: vi.fn(),
    handleRemoveAttachment: vi.fn(),
    handleClearAttachments: vi.fn(),
    handleModelSelect: vi.fn(),
    handleModelReset: vi.fn(),
    handleModelClose: vi.fn(),
    handleModelOpen: vi.fn(),
    handleModelRuntimeOptionChange: vi.fn(),
    handleApprovalModeChange: vi.fn(),
    handleCommandSelect: vi.fn(async () => {}),
    handleCommandClose: vi.fn(),
    handleHistoryUp: vi.fn(),
    handleHistoryDown: vi.fn(),
    updateFromInput: vi.fn(),
    closeAll: vi.fn(),
  };
}

function buildSession(overrides: Partial<ChatSession>): ChatSession {
  return {
    id: 'terminal-session-marker-session',
    agentSlug: agentId('dev-agent'),
    agentName: 'Dev Agent',
    title: 'Terminal session chat',
    source: 'manual',
    input: '',
    attachments: [],
    queuedMessages: [],
    inputHistory: [],
    status: 'error',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: [],
    ...overrides,
  };
}

// These cases assert transcript actions, not cold module loading.
beforeAll(async () => {
  await import('../components/chat/ChatMessageList');
});

const RAW_MESSAGE =
  'No conversation found with session ID: d434e194-cc2e-4edc-8733-d8645c512fab';
const LAZY_TRANSCRIPT_TIMEOUT_MS = 5_000;
// A token-shaped value for the redaction assertion below, built at runtime so
// the secret scanner never sees a credential-shaped literal.
const FAKE_GITHUB_TOKEN = `ghp_${'A1b2C3d4E5'.repeat(4)}`;

function renderDock(
  session: ChatSession,
  onNewChat: () => void,
  chatInput: ReturnType<typeof buildChatInput> = buildChatInput(),
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // The transcript renders a turn's file parts, which open in the app's
  // preview surface.
  return render(
    <QueryClientProvider client={queryClient}>
      <PreviewProvider>
        <ChatDockBody
          activeSession={session}
          chatFontSize={14}
          dockHeight={400}
          modelSupportsAttachments={false}
          fileAttachmentsSupported={false}
          availableModels={[]}
          chatInput={chatInput as any}
          onNewChat={onNewChat}
        />
      </PreviewProvider>
    </QueryClientProvider>,
  );
}

describe('ChatDockBody terminal-session marker (station#1827)', () => {
  test('#765 A1: offers "Send again" for a dead engine binding — the conversation continues in a fresh child session', async () => {
    const onNewChat = vi.fn();
    const chatInput = buildChatInput();
    const session = buildSession({
      messages: [
        {
          role: 'user',
          content: 'are you still there?',
          contentParts: [
            { type: 'text', content: 'are you still there?' },
            {
              type: 'file',
              name: 'context.txt',
              mediaType: 'text/plain',
              url: 'data:text/plain;base64,Y29udGV4dA==',
            },
          ],
          timestamp: 1,
        } as any,
        {
          role: 'user',
          content: `[SYSTEM_EVENT] [CHAT_ERROR:engine-session-binding-dead] ${RAW_MESSAGE}`,
          timestamp: 2,
        } as any,
      ],
    });

    renderDock(session, onNewChat, chatInput);

    // Plain-language headline, not the raw prose.
    expect(
      await screen.findByText(
        /engine session was lost/i,
        {},
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    ).toBeTruthy();
    // The raw engine text is present (the disclosure) but not as a heading —
    // it renders inside the marker's own body text.
    expect(
      await screen.findByText(
        RAW_MESSAGE,
        { exact: false },
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    ).toBeTruthy();

    // #765 A1: the recovery affordance is "Send again". The server's
    // continuation seam replaces the dead binding with a fresh child session
    // (transcript carried forward), so resending into the same conversation
    // is the truthful first affordance now — station#1827's New-chat-only
    // treatment remains for translations that still claim `terminalSession`.
    const actionButton = await screen.findByRole(
      'button',
      { name: 'Send again' },
      { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
    );
    expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();

    fireEvent.click(actionButton);
    // The recovery is async since archive#3385 — it resolves any attachment
    // the failed turn carried before handing the draft on, so that a turn
    // whose bytes are gone is refused rather than migrated without them. The
    // payload it eventually delivers must still be exactly the old one,
    // including the file the failed turn carried.
    await waitFor(() =>
      expect(chatInput.handleSend).toHaveBeenCalledWith(
        'are you still there?',
        [
          expect.objectContaining({
            name: 'context.txt',
            type: 'text/plain',
            data: 'data:text/plain;base64,Y29udGV4dA==',
          }),
        ],
      ),
    );
    expect(chatInput.handleSend).toHaveBeenCalledTimes(1);
    expect(onNewChat).not.toHaveBeenCalled();
  });

  test("an engine's sign-in refusal offers Sign in, which opens right in the chat", async () => {
    const onNewChat = vi.fn();
    const session = buildSession({
      agentConnectionId: engineConnectionId('factory-droid'),
      messages: [
        { role: 'user', content: 'hello', timestamp: 1 } as any,
        {
          role: 'user',
          content:
            '[SYSTEM_EVENT] [CHAT_ERROR:engine-sign-in-required] Factory Droid needs you to sign in before it can answer.',
          timestamp: 2,
        } as any,
      ],
    });

    renderDock(session, onNewChat);

    const action = await screen.findByRole(
      'button',
      { name: 'Sign in' },
      { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
    );
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
    fireEvent.click(action);
    await screen.findByRole(
      'dialog',
      { name: /^Sign in to/ },
      { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
    );
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(onNewChat).not.toHaveBeenCalled();
  });

  test('an MCP sign-in refusal reaches the session UI and opens Tools sign-in', async () => {
    const session = buildSession({
      messages: [
        { role: 'user', content: 'use my tools', timestamp: 1 } as any,
        {
          role: 'user',
          content:
            "[SYSTEM_EVENT] [CHAT_ERROR:mcp_sign_in_required] Integration 'workspace' needs sign-in.",
          timestamp: 2,
        } as any,
      ],
    });
    renderDock(session, vi.fn());
    const action = await screen.findByRole(
      'button',
      { name: 'Sign in to tool' },
      { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
    );
    expect(screen.getByText('Tool sign-in required')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Tool sign-in required')).toBeNull();
    expect(screen.getByText(/Sign in to this tool integration/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
    fireEvent.click(action);
    expect(navigateSpy).toHaveBeenCalledWith('/customize/tools');
  });

  test('an expired login is signed in again right in the chat, and the message can then be sent again', async () => {
    const session = buildSession({
      provider: 'claude',
      agentConnectionId: engineConnectionId('claude'),
      messages: [
        { role: 'user', content: 'hello', timestamp: 1 } as any,
        {
          role: 'user',
          content:
            '[SYSTEM_EVENT] [CHAT_ERROR:engine-sign-in-required] Failed to authenticate: OAuth session expired and could not be refreshed',
          timestamp: 2,
        } as any,
      ],
    });
    renderDock(session, vi.fn());

    const signIn = await screen.findByRole(
      'button',
      { name: 'Sign in' },
      { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
    );
    expect(screen.getByText(/Claude Code’s sign-in has expired/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Switch agent' })).toBeNull();
    fireEvent.click(signIn);
    expect(navigateSpy).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Finish the sign-in of claude' },
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    );
    expect(
      await screen.findByRole('button', { name: 'Send again' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    // Nobody may read “expired” once it's signed in.
    expect(screen.getByText(/Signed in to Claude Code/)).toBeTruthy();
    expect(screen.queryByText(/has expired/)).toBeNull();
  });

  test('the refusal’s own words in the chat are not work the agent began', async () => {
    const session = buildSession({
      provider: 'claude',
      agentConnectionId: engineConnectionId('claude'),
      messages: [
        { role: 'user', content: 'hello', timestamp: 1, turnId: 't1' } as any,
        {
          role: 'assistant',
          content: '',
          contentParts: [
            {
              type: 'text',
              content: '**A new sign-in was needed**',
              failureText: true,
            },
          ],
          timestamp: 2,
          turnId: 't1',
        } as any,
        {
          role: 'user',
          content:
            '[SYSTEM_EVENT] [CHAT_ERROR:engine-sign-in-required] Failed to authenticate: OAuth session expired and could not be refreshed',
          timestamp: 3,
        } as any,
      ],
    });
    renderDock(session, vi.fn());
    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Sign in' },
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    );
    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Finish the sign-in of claude' },
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    );
    expect(
      await screen.findByRole('button', { name: 'Send again' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  test('a device that may not sign engines in reads who can, and gets no button', async () => {
    mayNotSignIn.current = true;
    const session = buildSession({
      provider: 'claude',
      agentConnectionId: engineConnectionId('claude'),
      messages: [
        { role: 'user', content: 'hello', timestamp: 1 } as any,
        {
          role: 'user',
          content:
            '[SYSTEM_EVENT] [CHAT_ERROR:engine-sign-in-required] Failed to authenticate: OAuth session expired and could not be refreshed',
          timestamp: 2,
        } as any,
      ],
    });
    renderDock(session, vi.fn());
    expect(
      await screen.findByText(
        /Whoever runs this Station can/,
        {},
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Troubleshoot this' }),
    ).toBeNull();
  });

  test('a login that expired in the middle of the work goes on instead of starting over', async () => {
    const session = buildSession({
      provider: 'claude',
      agentConnectionId: engineConnectionId('claude'),
      messages: [
        { role: 'user', content: 'hello', timestamp: 1, turnId: 't1' } as any,
        {
          role: 'assistant',
          content: 'Working on it.',
          contentParts: [{ type: 'text', content: 'Working on it.' }],
          timestamp: 2,
          turnId: 't1',
        } as any,
        {
          role: 'user',
          content:
            '[SYSTEM_EVENT] [CHAT_ERROR:engine-sign-in-required] Failed to authenticate: OAuth session expired and could not be refreshed',
          timestamp: 3,
        } as any,
      ],
    });
    const chatInput = buildChatInput();
    renderDock(session, vi.fn(), chatInput);

    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Sign in' },
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    );
    expect(screen.getByText(/The agent stopped halfway/)).toBeTruthy();
    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Finish the sign-in of claude' },
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    );
    const go = await screen.findByRole('button', { name: 'Continue' });
    expect(screen.queryByText(/Send it again/)).toBeNull();
    fireEvent.click(go);
    expect(chatInput.sendComposedMessage).toHaveBeenCalledWith(
      SIGNED_IN_AGAIN_CONTINUE_PROMPT,
      'continue-signed-in:t1',
    );
    expect(chatInput.handleSend).not.toHaveBeenCalled();
  });

  test('an expired OAuth session offers Switch agent, not Send again, and hides stderr behind Details', async () => {
    const onNewChat = vi.fn();
    const session = buildSession({
      messages: [
        {
          role: 'user',
          content: 'Reply with just the word hello.',
          timestamp: 1,
        } as any,
        {
          role: 'user',
          content:
            '[SYSTEM_EVENT] [CHAT_ERROR:engine-turn-failed] Failed to authenticate: OAuth session expired and could not be refreshed',
          timestamp: 2,
        } as any,
      ],
    });

    renderDock(session, onNewChat);

    expect(
      await screen.findByText(
        /This engine’s sign-in has expired/,
        {},
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
    expect(
      await screen.findByRole(
        'button',
        { name: 'Switch agent' },
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    ).toBeTruthy();
    expect(screen.getByText('Details')).toBeTruthy();
  });

  test('an unconfirmed session start keeps its cause but offers no blind Send again', async () => {
    const onNewChat = vi.fn();
    const session = buildSession({
      messages: [
        {
          role: 'user',
          content: 'continue',
          timestamp: 1,
        } as any,
        {
          role: 'user',
          content:
            '[SYSTEM_EVENT] [CHAT_ERROR:SESSION_START_INDETERMINATE] thread t-1 already has an active writer. Provider session creation may have completed. Inspect the session before retrying.',
          timestamp: 2,
        } as any,
      ],
    });

    renderDock(session, onNewChat);

    expect(
      await screen.findByText(
        /already has an active writer/,
        {},
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    ).toBeTruthy();
    expect(screen.getByText(/Check it before sending again\.$/)).toBeTruthy();
    // The marker is durable: nothing on this path restored the composer.
    expect(screen.queryByText(/back in the composer/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Switch agent' })).toBeNull();
  });

  test.each([
    ['Station could not resolve worktree base HEAD to a Git commit.', true],
    [
      'Cannot provision isolated worktree from a dirty repository: the Project folder has 1 uncommitted change (draft.txt).',
      false,
    ],
  ])(
    'a worktree refusal retains Details and Send again for %s',
    async (reason, needsCommit) => {
      renderDock(
        buildSession({
          messages: [
            { role: 'user', content: 'Keep the message', timestamp: 1 } as any,
            {
              role: 'user',
              content: `[SYSTEM_EVENT] [CHAT_ERROR:worktree_unavailable] worktree_unavailable: ${reason}`,
              timestamp: 2,
            } as any,
          ],
        }),
        vi.fn(),
      );
      expect(
        await screen.findByRole(
          'button',
          { name: 'Send again' },
          { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
        ),
      ).toBeTruthy();
      fireEvent.click(screen.getByText('Details'));
      expect(screen.getByText(`worktree_unavailable: ${reason}`)).toBeTruthy();
      expect(
        Boolean(screen.queryByText(/Make a commit on the current branch/)),
      ).toBe(needsCommit);
    },
  );

  test('an ordinary [CHAT_ERROR] marker (no code) still offers "Send again" exactly as before', async () => {
    const onNewChat = vi.fn();
    const session = buildSession({
      messages: [
        {
          role: 'user',
          content: 'the message that failed',
          timestamp: 1,
        } as any,
        {
          role: 'user',
          content: '[SYSTEM_EVENT] [CHAT_ERROR] Stream aborted by client',
          timestamp: 2,
        } as any,
      ],
    });

    renderDock(session, onNewChat);

    expect(
      await screen.findByRole(
        'button',
        { name: 'Send again' },
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start new chat' })).toBeNull();
  });

  // #4470: a failed turn offers "Troubleshoot this", seeded with the
  // conversation, the failed turn and the raw (redacted) error.
  test('a failed turn offers Troubleshoot this, seeded with the conversation, turn and error', async () => {
    window.history.pushState({}, '', '/chat?draft=secret');
    const capture = captureTroubleshootSeeds();
    try {
      const session = buildSession({
        conversationId: 'conversation-failed',
        messages: [
          {
            role: 'user',
            content: 'summarise the repo',
            timestamp: 1,
            turnId: 'turn-failed-1',
          } as any,
          {
            role: 'user',
            content: `[SYSTEM_EVENT] [CHAT_ERROR:engine-turn-failed] Engine exited with code 1 using token ${FAKE_GITHUB_TOKEN}`,
            timestamp: 2,
            turnId: 'turn-failed-1',
          } as any,
        ],
      });
      renderDock(session, vi.fn());
      fireEvent.click(
        await screen.findByRole(
          'button',
          { name: 'Troubleshoot this' },
          { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
        ),
      );
      expect(capture.seeds).toHaveLength(1);
      const seed = capture.seeds[0]!;
      expect(seed).toMatchObject({
        route: '/chat',
        conversationId: 'conversation-failed',
        turnId: 'turn-failed-1',
      });
      expect(seed.errorSummary).toMatch(
        /^engine-turn-failed: Engine exited with code 1 using token /,
      );
      expect(seed.errorSummary).not.toContain('A1b2C3d4E5');
    } finally {
      capture.stop();
      window.history.pushState({}, '', '/');
    }
  });

  test('a replayed conversation’s failed turn does not offer Troubleshoot this', async () => {
    const session = buildSession({
      replay: { sourceThreadId: 'thread-replayed', tapeEventCount: 1 },
      messages: [
        {
          role: 'user',
          content: '[SYSTEM_EVENT] [CHAT_ERROR] Stream aborted by client',
          timestamp: 2,
        } as any,
      ],
    } as Partial<ChatSession>);
    renderDock(session, vi.fn());
    await screen.findByText(/aborted|stopped|interrupted/i, undefined, {
      timeout: LAZY_TRANSCRIPT_TIMEOUT_MS,
    });
    expect(
      screen.queryByRole('button', { name: 'Troubleshoot this' }),
    ).toBeNull();
  });

  test('a rejected New chat surfaces safe recovery instead of dying silently', async () => {
    const { NewChatUnavailableError } = await import(
      '../components/chat-dock/newChatErrors'
    );
    updateChatSpy.mockClear();
    addEphemeralSpy.mockClear();
    const onNewChat = vi
      .fn()
      .mockRejectedValue(
        new NewChatUnavailableError(
          'agent "codex" is not available on this device',
        ),
      );
    const session = buildSession({
      messages: [
        {
          role: 'user',
          content: 'are you still there?',
          timestamp: 1,
        } as any,
        {
          role: 'user',
          // #765 A1: a code whose translation still claims `terminalSession` —
          // the dead-engine-binding code no longer does (it recovers via a
          // fresh child session), so this rejection-path test pins the
          // New-chat action through a genuinely terminal refusal instead.
          content: `[SYSTEM_EVENT] [CHAT_ERROR:continuation_workspace_worktree_gone] ${RAW_MESSAGE}`,
          timestamp: 2,
        } as any,
      ],
    });

    renderDock(session, onNewChat);
    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: 'New chat' },
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    );

    // The words alone. A notice is drawn as written (`EphemeralMessage`), so
    // a `[SYSTEM_EVENT]` tag in front of them reached the reader.
    await waitFor(() =>
      expect(addEphemeralSpy).toHaveBeenCalledWith(session.id, {
        role: 'system',
        endsWhen: 'dismissed',
        content: 'Try again in a moment.',
      }),
    );
  });

  /**
   * archive#3764: the filler keeps archive#2467's flex fill AND carries the real
   * chat empty state. It used to hold a generic `Empty label="No messages
   * yet"` — a true sentence that is not the reason nothing can be sent, and
   * which made the guided zero-provider rescue unreachable from the dock
   * because `ChatMessageList` (the only other renderer of `ChatEmptyState`)
   * is mounted only once the transcript already has a message.
   */
  test('an empty conversation renders the flex filler so the composer stays bottom-pinned', () => {
    const session = buildSession({ messages: [] });
    renderDock(session, vi.fn());
    const filler = screen
      .getByText('Start a chat')
      .closest('.chat-messages--empty');
    expect(filler).not.toBeNull();
    expect(screen.queryByText('No messages yet')).toBeNull();
  });
});

describe('ChatDockBody station-agent failure marker', () => {
  test('shows the status-derived reason the adapter published, not the generic copy', async () => {
    const reason = 'The model provider returned an error (HTTP 500).';
    renderDock(
      buildSession({
        messages: [
          { role: 'user', content: 'hello', timestamp: 1 } as any,
          {
            role: 'user',
            content: `[SYSTEM_EVENT] [CHAT_ERROR:station_agent_turn_failed] ${reason}`,
            timestamp: 2,
          } as any,
        ],
      }),
      vi.fn(),
    );

    expect(
      await screen.findByText(
        reason,
        { exact: false },
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/could not finish this turn/i)).toBeNull();
  });

  test('reads a reloaded UNCODED marker with the same classified copy', async () => {
    const reason = 'The model provider rejected the credentials (HTTP 403).';
    renderDock(
      buildSession({
        messages: [
          { role: 'user', content: 'hello', timestamp: 1 } as any,
          {
            role: 'user',
            content: `[SYSTEM_EVENT] [CHAT_ERROR] ${reason}`,
            timestamp: 2,
          } as any,
        ],
      }),
      vi.fn(),
    );

    expect(
      await screen.findByText(
        reason,
        { exact: false },
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/invalid or have expired/i)).toBeNull();
  });
});

describe('ChatDockBody memory-exhaustion marker', () => {
  const message =
    'Codex ran out of memory and was stopped, along with the commands it was running. Its workload budget is 3072 MiB (peak 3072 MiB), shared by Codex and every command it runs.';
  const killed = (extra: unknown[] = []) =>
    buildSession({
      conversationId: 'conversation-oom',
      messages: [
        {
          role: 'user',
          content: 'Regenerate the icons, lint, and run the browser check',
          timestamp: 1,
        } as any,
        {
          role: 'user',
          content: `[SYSTEM_EVENT] [CHAT_ERROR:engine-memory-exhausted] ${message}`,
          timestamp: 2,
        } as any,
        ...extra,
      ],
    } as Partial<ChatSession>);

  beforeEach(() => {
    sdk.continueAfterMemoryExhaustion.mockReset();
  });

  test('offers Continue, not Send again, and continues through Station rather than resending', async () => {
    sdk.continueAfterMemoryExhaustion.mockResolvedValue('queued');
    const chatInput = buildChatInput();
    renderDock(killed(), vi.fn(), chatInput);
    expect(
      await screen.findByText(
        /engine ran out of memory/i,
        {},
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    ).toBeTruthy();
    const action = await screen.findByRole(
      'button',
      { name: 'Continue' },
      { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
    );
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Switch agent' })).toBeNull();
    fireEvent.click(action);
    await waitFor(() =>
      expect(sdk.continueAfterMemoryExhaustion).toHaveBeenCalledWith(
        'conversation-oom',
        'http://localhost:3242',
      ),
    );
    expect(chatInput.handleSend).not.toHaveBeenCalled();
  });

  test('#4266: a memory kill stored before #4257 gets the same card, copy and Continue', async () => {
    sdk.continueAfterMemoryExhaustion.mockResolvedValue('queued');
    renderDock(
      buildSession({
        conversationId: 'conversation-oom',
        messages: [
          {
            role: 'user',
            content: 'Run the checks',
            timestamp: 1,
          } as any,
          {
            role: 'user',
            content:
              '[SYSTEM_EVENT] [CHAT_ERROR:codex-turn-orphaned] Codex was killed because memory was exhausted. Its workload budget was 3072 MiB. Commands and delegated work were interrupted. Run memory-heavy checks sequentially before continuing.',
            timestamp: 2,
          } as any,
        ],
      } as Partial<ChatSession>),
      vi.fn(),
      buildChatInput(),
    );
    expect(
      await screen.findByText(
        /engine ran out of memory/i,
        {},
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    ).toBeTruthy();
    expect(screen.getByText(/Its workload budget was 3072 MiB/)).toBeTruthy();
    expect(
      screen.queryByText(/Run memory-heavy checks sequentially/),
    ).toBeNull();
    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Continue' },
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    );
    await waitFor(() =>
      expect(sdk.continueAfterMemoryExhaustion).toHaveBeenCalledWith(
        'conversation-oom',
        'http://localhost:3242',
      ),
    );
  });

  // #4266: a reopened chat holds no live marker, only the stored events.
  describe('read back from stored events', () => {
    const LEGACY =
      'Codex was killed because memory was exhausted. Its workload budget was 3072 MiB. Commands and delegated work were interrupted. Run memory-heavy checks sequentially before continuing.';
    const at = (second: number) =>
      `2026-10-28T10:00:${String(second).padStart(2, '0')}.000Z`;
    const stored = (
      code: string,
      reason: string,
      after: Record<string, unknown>[] = [],
    ) => ({
      protocolVersion: 1,
      watermark: 10,
      hasMore: false,
      events: [
        {
          method: 'turn.started',
          turnId: 'turn-1',
          prompt: 'Run the integration suite.',
        },
        {
          method: 'runtime.error',
          turnId: 'turn-1',
          severity: 'error',
          code,
          message: reason,
        },
        ...after,
      ].map((fields, index) => ({
        sequence: index + 1,
        event: {
          eventId: `e${index + 1}`,
          provider: 'codex',
          threadId: 'thread-oom',
          createdAt: at(index + 1),
          ...fields,
        },
      })),
    });
    const reopened = () =>
      buildSession({
        id: 'thread-oom',
        conversationId: 'conversation-oom',
        status: 'idle',
        orchestrationSessionStarted: true,
        messages: [],
      } as Partial<ChatSession>);

    test.each([
      ['today’s code', 'engine-memory-exhausted', message],
      ['the code stored before #4257', 'codex-turn-orphaned', LEGACY],
    ])(
      'the newest turn’s kill (%s) gets the card, current copy and Continue',
      async (_label, code, reason) => {
        sdk.fetchWindow.mockResolvedValue({
          ...stored(code, reason),
          memoryContinuation: { eligible: true, turnId: 'turn-1' },
        });
        sdk.continueAfterMemoryExhaustion.mockResolvedValue('queued');
        renderDock(reopened(), vi.fn());
        expect(
          await screen.findByText(
            /engine ran out of memory/i,
            {},
            { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
          ),
        ).toBeTruthy();
        expect(screen.queryByText(/⚠️/)).toBeNull();
        expect(
          screen.queryByText(/Run memory-heavy checks sequentially/),
        ).toBeNull();
        fireEvent.click(
          await screen.findByRole('button', { name: 'Continue' }),
        );
        await waitFor(() =>
          expect(sdk.continueAfterMemoryExhaustion).toHaveBeenCalledWith(
            'conversation-oom',
            'http://localhost:3242',
          ),
        );
      },
    );

    test('an older server leaves the translated failure visible without Continue', async () => {
      sdk.fetchWindow.mockResolvedValue(
        stored('engine-memory-exhausted', message),
      );
      renderDock(reopened(), vi.fn());
      expect(
        await screen.findByText(
          /engine ran out of memory/i,
          {},
          { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
        ),
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    });

    test('a kill a person has moved on from reads in current copy, with no Continue', async () => {
      sdk.fetchWindow.mockResolvedValue(
        stored('codex-turn-orphaned', LEGACY, [
          {
            method: 'turn.started',
            turnId: 'turn-2',
            prompt: 'Something else.',
          },
          { method: 'turn.completed', turnId: 'turn-2' },
        ]),
      );
      renderDock(reopened(), vi.fn());
      expect(
        await screen.findByText(
          /engine ran out of memory/i,
          {},
          { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
        ),
      ).toBeTruthy();
      const diagnostic = screen.getByText(
        /Run memory-heavy checks sequentially/,
      );
      const disclosure = diagnostic.closest('details');
      expect(disclosure).not.toBeNull();
      expect(disclosure?.open).toBe(false);
      expect(screen.queryByText(/Continue picks the task up/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    });
  });

  test('an older Station without the route gets the short continuation as a message', async () => {
    sdk.continueAfterMemoryExhaustion.mockRejectedValue(
      new sdk.MemoryContinuationUnsupportedError(),
    );
    const chatInput = buildChatInput();
    renderDock(killed(), vi.fn(), chatInput);
    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Continue' },
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    );
    await waitFor(() =>
      expect(chatInput.handleSend).toHaveBeenCalledWith(
        'Continue the task from where it stopped.',
        [],
      ),
    );
    expect(chatInput.handleSend).not.toHaveBeenCalledWith(
      'Regenerate the icons, lint, and run the browser check',
      expect.anything(),
    );
  });

  test('once Station continued on its own, the card says so and offers Stop while it runs', async () => {
    const chatInput = buildChatInput();
    renderDock(
      {
        ...killed([
          {
            role: 'user',
            content: 'Continue the task from where it stopped.',
            stationMemoryContinuation: true,
            timestamp: 3,
          },
        ]),
        status: 'running',
        orchestrationTurnOpen: true,
      } as unknown as ChatSession,
      vi.fn(),
      chatInput,
    );
    expect(
      await screen.findByText(
        /restarted\. Continuing/i,
        {},
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    const stop = await screen.findByRole('button', { name: 'Stop' });
    fireEvent.click(stop);
    expect(chatInput.handleCancel).toHaveBeenCalled();
    expect(sdk.continueAfterMemoryExhaustion).not.toHaveBeenCalled();
  });
});

/*
 * The marker's action follows what THIS caller may do, as the server's open
 * read reported it (`callerAccess`). Three callers: full access (no answer,
 * so unknown shows everything), one the server refused a new chat, and a
 * read-only caller refused both. A session that cannot take another message
 * (`session_ended`, `terminalSession`) offers Send again to nobody.
 */
describe('ChatDockBody marker actions follow callerAccess', () => {
  const CALLERS = {
    full: undefined,
    noNewChat: { continue: true, startChat: false },
    noSend: { continue: false, startChat: true },
    readOnly: { continue: false, startChat: false },
  } as const;

  function sessionWith(
    marker: string,
    callerAccess: { continue: boolean; startChat: boolean } | undefined,
  ) {
    return buildSession({
      conversationId: 'conversation-access',
      status: 'idle',
      messages: [
        { role: 'user', content: 'are you still there?', timestamp: 1 } as any,
        { role: 'user', content: marker, timestamp: 2 } as any,
      ],
      ...(callerAccess
        ? {
            conversationOpenState: {
              status: 'resolved',
              conversation: {
                id: 'conversation-access',
                source: 'runtime',
                agentSlug: agentId('codex'),
                title: 'Access chat',
                createdAt: '2026-10-01T00:00:00.000Z',
                updatedAt: '2026-10-01T00:01:00.000Z',
                messageCount: 2,
                mutable: false,
                answerability: { answerable: true },
              },
              currentSessionId: 'conversation-access',
              transcript: {
                available: true,
                owner: 'runtime',
                messageCount: 2,
              },
              canContinue: true,
              answerability: { answerable: true },
              recoveryActions: [],
              callerAccess,
            },
          }
        : {}),
    } as Partial<ChatSession>);
  }

  const ACTIONS = ['New chat', 'Send again', 'Switch agent', 'Continue'];
  async function actionsFor(
    marker: string,
    caller: keyof typeof CALLERS,
    headline: RegExp,
  ) {
    renderDock(sessionWith(marker, CALLERS[caller]), vi.fn());
    await screen.findByText(
      headline,
      {},
      { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
    );
    return ACTIONS.filter((name) => screen.queryByRole('button', { name }));
  }

  // #4470: Troubleshoot this starts a new chat, so it follows startChat.
  test.each([
    ['full', true],
    ['noSend', true],
    ['noNewChat', false],
    ['readOnly', false],
  ] as const)(
    'Troubleshoot this is offered to %s caller: %s',
    async (caller, offered) => {
      renderDock(
        sessionWith(
          `[SYSTEM_EVENT] [CHAT_ERROR:engine-session-binding-dead] ${RAW_MESSAGE}`,
          CALLERS[caller],
        ),
        vi.fn(),
      );
      await screen.findByText(
        /engine session was lost/i,
        {},
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      );
      expect(
        Boolean(screen.queryByRole('button', { name: 'Troubleshoot this' })),
      ).toBe(offered);
    },
  );

  const ENDED =
    '[SYSTEM_EVENT] [CHAT_ERROR:session_ended] This session has already ended.';
  test.each([
    ['full', ['New chat']],
    ['noNewChat', []],
    ['readOnly', []],
  ] as const)(
    'an ended session offers %s caller %j, never Send again',
    async (caller, expected) => {
      expect(await actionsFor(ENDED, caller, /This chat has ended/)).toEqual(
        expected,
      );
      // The hint names a new chat only to a caller allowed one.
      expect(Boolean(screen.queryByText(/Start a new chat to continue/))).toBe(
        caller === 'full',
      );
    },
  );

  const LOST = `[SYSTEM_EVENT] [CHAT_ERROR:engine-session-binding-dead] ${RAW_MESSAGE}`;
  test.each([
    ['full', ['Send again'], true, true],
    ['noNewChat', ['Send again'], true, false],
    // No action and no hint: the card offers this caller nothing, so the hint
    // must not suggest a new chat it does not offer.
    ['noSend', [], false, false],
    ['readOnly', [], false, false],
  ] as const)(
    'a lost engine session offers %s caller %j (hint names send=%s, new chat=%s)',
    async (caller, expected, namesSend, namesNewChat) => {
      expect(
        await actionsFor(LOST, caller, /engine session was lost/i),
      ).toEqual(expected);
      const text = document.body.textContent ?? '';
      expect(text.includes('Send your message again')).toBe(namesSend);
      expect(/start a new chat/i.test(text)).toBe(namesNewChat);
    },
  );

  const OOM =
    '[SYSTEM_EVENT] [CHAT_ERROR:engine-memory-exhausted] Codex ran out of memory and was stopped.';
  test.each([
    ['full', ['Continue']],
    ['noNewChat', ['Continue']],
    ['noSend', []],
    ['readOnly', []],
  ] as const)(
    'an out-of-memory stop offers %s caller %j',
    async (caller, expected) => {
      expect(
        await actionsFor(OOM, caller, /engine ran out of memory/i),
      ).toEqual(expected);
      // The hint names Continue only beside a Continue button.
      expect(Boolean(screen.queryByText(/Continue picks the task up/))).toBe(
        expected.length > 0,
      );
    },
  );

  // The second terminal-session error: an unsafe workspace to resume in.
  const WORKSPACE = `[SYSTEM_EVENT] [CHAT_ERROR:continuation_workspace_worktree_gone] ${RAW_MESSAGE}`;
  test.each([
    ['full', ['New chat']],
    ['noNewChat', []],
    ['noSend', ['New chat']],
    ['readOnly', []],
  ] as const)(
    'an unsafe workspace offers %s caller %j, never Send again',
    async (caller, expected) => {
      expect(
        await actionsFor(WORKSPACE, caller, /This chat can’t continue/),
      ).toEqual(expected);
      // LazyMarkdown's loadingProjection can render the hint and the rest
      // of the message in one text node.
      expect(Boolean(screen.queryByText(/Start a new chat\./))).toBe(
        expected.length > 0,
      );
    },
  );

  // A reloaded reply bubble (a runtime-error part rehydrated from the
  // projection), through the dock's real message list and bubble.
  test.each([
    ['full', true],
    ['readOnly', false],
  ] as const)(
    "a reloaded reply bubble's hint follows %s caller's access (names send again: %s)",
    async (caller, namesSend) => {
      const base = sessionWith('', CALLERS[caller]);
      renderDock(
        {
          ...base,
          messages: [
            {
              role: 'user',
              content: 'are you still there?',
              timestamp: 1,
            } as any,
            {
              role: 'assistant',
              content: '',
              contentParts: [
                {
                  type: 'text',
                  content: `⚠️ ${RAW_MESSAGE}`,
                  runtimeError: true,
                  runtimeErrorCode: 'engine-session-binding-dead',
                },
              ],
              timestamp: 2,
            } as any,
          ],
        },
        vi.fn(),
      );
      await screen.findByText(
        /engine session was lost/i,
        {},
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      );
      expect(
        (document.body.textContent ?? '').includes('Send your message again'),
      ).toBe(namesSend);
    },
  );

  const UNKNOWN = '[SYSTEM_EVENT] [CHAT_ERROR] Something unexpected went wrong';
  test.each([
    ['full', true],
    ['noNewChat', true],
    ['noSend', false],
    ['readOnly', false],
  ] as const)(
    'an unclassified failure tells %s caller retrying may help: %s',
    async (caller, namesRetry) => {
      await actionsFor(UNKNOWN, caller, /Something unexpected went wrong/);
      expect(Boolean(screen.queryByText(/Retrying may help/))).toBe(namesRetry);
    },
  );
});

// A reopened chat (a reload, another device) holds no in-memory marker and no
// stored copy of one: only the stored events. The newest failed turn's card
// is rebuilt from its stored `runtime.error`, with the actions the live card
// had.
describe('a failed turn read back from stored events', () => {
  const at = (second: number) =>
    `2026-11-21T10:00:${String(second).padStart(2, '0')}.000Z`;
  const window = (fields: Record<string, unknown>[]) => ({
    protocolVersion: 1,
    watermark: 10,
    hasMore: false,
    events: fields.map((event, index) => ({
      sequence: index + 1,
      event: {
        eventId: `e${index + 1}`,
        provider: 'claude',
        threadId: 'thread-failed',
        createdAt: at(index + 1),
        ...event,
      },
    })),
  });
  const failedTurn = (turnId: string, prompt: string) => [
    { method: 'turn.started', turnId, prompt },
    {
      method: 'content.text-delta',
      turnId,
      delta: 'Starting a reply that will fail',
    },
    {
      method: 'runtime.error',
      turnId,
      severity: 'error',
      message: 'Scripted mid-stream failure',
    },
  ];
  const reopened = () =>
    buildSession({
      id: 'thread-failed',
      conversationId: 'conversation-failed',
      status: 'idle',
      orchestrationSessionStarted: true,
      messages: [],
    } as Partial<ChatSession>);

  test('reopening a cooldown preserves its failure and only retries when asked', async () => {
    sdk.fetchWindow.mockResolvedValue(
      window([
        {
          method: 'turn.started',
          provider: 'opencode',
          turnId: 'limited',
          prompt: 'hello',
        },
        {
          method: 'runtime.error',
          provider: 'opencode',
          turnId: 'limited',
          severity: 'error',
          code: 'engine-turn-failed',
          message:
            'The OpenCode turn failed: All credentials for model example are cooling down via provider codex (last error: usage_limit_reached: The usage limit has been reached)',
        },
      ]),
    );
    const chatInput = buildChatInput();
    renderDock(
      {
        ...reopened(),
        provider: 'opencode',
        model: 'codex/example',
        agentConnectionId: engineConnectionId('work'),
      },
      vi.fn(),
      chatInput,
    );
    const retry = await screen.findByRole(
      'button',
      { name: 'Send again' },
      { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
    );
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(
      screen.getByText(/Provider limit reached · codex\/example/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.getByText(/Provider limit reached/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
    expect(chatInput.handleSend).not.toHaveBeenCalled();
    fireEvent.click(retry);
    await waitFor(() =>
      expect(chatInput.handleSend).toHaveBeenCalledWith('hello', []),
    );
  });

  test('keeps Send again and Troubleshoot this, and both act on that turn', async () => {
    sdk.fetchWindow.mockResolvedValue(
      window(failedTurn('turn-1', 'Trigger the scripted failure.')),
    );
    const chatInput = buildChatInput();
    const capture = captureTroubleshootSeeds();
    try {
      renderDock(reopened(), vi.fn(), chatInput);
      fireEvent.click(
        await screen.findByRole(
          'button',
          { name: 'Send again' },
          { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
        ),
      );
      await waitFor(() =>
        expect(chatInput.handleSend).toHaveBeenCalledWith(
          'Trigger the scripted failure.',
          [],
        ),
      );
      // One card: the projected failure text is not shown a second time.
      expect(
        screen.getAllByText(/Scripted mid-stream failure/, { exact: false }),
      ).toHaveLength(1);
      fireEvent.click(
        screen.getByRole('button', { name: 'Troubleshoot this' }),
      );
      expect(capture.seeds).toHaveLength(1);
      expect(capture.seeds[0]).toMatchObject({
        conversationId: 'conversation-failed',
        turnId: 'turn-1',
      });
      expect(capture.seeds[0]!.errorSummary).toMatch(
        /Scripted mid-stream failure/,
      );
    } finally {
      capture.stop();
    }
  });

  // The engine opened the failed turn itself: it has no prompt of its own,
  // so Send again must not resend the person's earlier, unrelated message.
  test('a failed turn the engine opened offers no Send again of an earlier message', async () => {
    sdk.fetchWindow.mockResolvedValue(
      window([
        { method: 'turn.started', turnId: 'turn-1', prompt: 'Run the build.' },
        { method: 'turn.completed', turnId: 'turn-1', finishReason: 'stop' },
        {
          method: 'turn.started',
          turnId: 'turn-2',
          prompt: '',
          metadata: { trigger: 'provider' },
        },
        {
          method: 'runtime.error',
          turnId: 'turn-2',
          severity: 'error',
          message: 'Scripted mid-stream failure',
        },
      ]),
    );
    const chatInput = buildChatInput();
    renderDock(reopened(), vi.fn(), chatInput);
    expect(
      await screen.findByRole(
        'button',
        { name: 'Troubleshoot this' },
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
    expect(chatInput.handleSend).not.toHaveBeenCalled();
  });

  test('a failure the person has moved past is not offered for resending', async () => {
    sdk.fetchWindow.mockResolvedValue(
      window([
        ...failedTurn('turn-1', 'Trigger the scripted failure.'),
        { method: 'turn.started', turnId: 'turn-2', prompt: 'Something else.' },
        { method: 'turn.completed', turnId: 'turn-2', finishReason: 'stop' },
      ]),
    );
    renderDock(reopened(), vi.fn());
    expect(
      await screen.findByText(
        /Scripted mid-stream failure/,
        { exact: false },
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
  });
});

// A turn the engine ended at its output limit completed, but the reply stops
// mid-way. The transcript says so under the reply.
describe('a reply cut off at the output limit', () => {
  const stored = (finishReason: string) => ({
    protocolVersion: 1,
    watermark: 10,
    hasMore: false,
    events: [
      { method: 'turn.started', turnId: 'turn-1', prompt: 'Write a lot.' },
      {
        method: 'content.text-delta',
        turnId: 'turn-1',
        delta: 'This reply runs out of room before it can',
      },
      { method: 'turn.completed', turnId: 'turn-1', finishReason },
    ].map((fields, index) => ({
      sequence: index + 1,
      event: {
        eventId: `e${index + 1}`,
        provider: 'claude',
        threadId: 'thread-cut-off',
        createdAt: `2026-11-21T10:00:0${index + 1}.000Z`,
        ...fields,
      },
    })),
  });
  const reopened = () =>
    buildSession({
      id: 'thread-cut-off',
      conversationId: 'conversation-cut-off',
      status: 'idle',
      orchestrationSessionStarted: true,
      messages: [],
    } as Partial<ChatSession>);

  test('a max-tokens finish shows the cut-off notice under the reply', async () => {
    sdk.fetchWindow.mockResolvedValue(stored('max-tokens'));
    renderDock(reopened(), vi.fn());
    const notice = await screen.findByRole(
      'note',
      {},
      { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
    );
    expect(notice.textContent).toBe(
      'This reply was cut off at the model’s output limit.',
    );
    // The note belongs to the reply it qualifies.
    expect(notice.closest('.message')?.textContent ?? '').toContain(
      'This reply runs out of room before it can',
    );
  });

  test('an ordinary finish shows no notice', async () => {
    sdk.fetchWindow.mockResolvedValue(stored('stop'));
    renderDock(reopened(), vi.fn());
    expect(
      await screen.findByText(
        /runs out of room before it can/,
        {},
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/cut off at the model/)).toBeNull();
  });
});
