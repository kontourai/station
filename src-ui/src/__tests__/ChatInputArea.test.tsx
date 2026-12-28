// @vitest-environment jsdom

import { engineId } from '@kontourai/station-contracts/agent-identity';
import { APPEARANCE_HOOKS } from '@kontourai/station-contracts/custom-appearance';
import { CHAT_INPUT_MAX_CHARS } from '@shared/chat-input-limits';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type React from 'react';
import { createRef, useCallback, useRef, useState } from 'react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import {
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from '../app-shell/chat-workspace-preview';
import { ChatInputArea } from '../components/chat/ChatInputArea';
import {
  mentionToken,
  parseComposerSessionReferences,
} from '../components/chat/composer-mentions';
import {
  CONVERSATION_REFERENCE_DRAG_TYPE,
  endConversationReferenceDrag,
  startConversationReferenceDrag,
} from '../components/chat/conversationReferenceDrag';
import {
  openChatPermissionCommand,
  useChatPermissionCommand,
} from '../components/command-palette-chat';
import { ChatStatusPill } from '../components/status/ChatStatusPill';
import { AccountPreferencesContext } from '../contexts/AccountPreferencesContext';
import {
  ActiveChatsProvider,
  useActiveChatSelector,
} from '../contexts/ActiveChatsContext';
import { activeChatsStore } from '../contexts/active-chats-store';
import { handleTextDeltaEvent } from '../hooks/orchestration/streamHandlers';
import { useAutocompleteState } from '../hooks/useAutocompleteState';
import { useComposerAttachments } from '../hooks/useComposerAttachments';
import { MOBILE_MEDIA_QUERY } from '../hooks/useIsMobile';
import { useStreamingContent } from '../hooks/useStreamingContent';
import { deviceSettingsStore } from '../lib/device-settings-store';

/** A custom-appearance hook selector, from the contract (APPEARANCE_HOOKS). */
const appearanceHook = (id: string) =>
  APPEARANCE_HOOKS.find((hook) => hook.id === id)!.selector;

vi.mock('../hooks/orchestration/chatForeground', async (original) => ({
  ...(await original<typeof import('../hooks/orchestration/chatForeground')>()),
  isChatInForeground: ({ chatKey }: { chatKey?: string }) =>
    chatKey === 'permission-picker-chat',
}));

const fetchConversationInventory = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  fetchConversationInventory,
}));

vi.mock('../components/conversation-stats/ConversationStats', () => ({
  ContextPercentage: () => null,
}));

vi.mock('../components/chat/FileAttachmentInput', () => ({
  FileAttachmentInput: () => null,
}));

vi.mock('@kontourai/station-sdk/coding-file-mentions-query', () => ({
  useCodingFileMentionCandidatesQuery: () => ({
    data: {
      entries: [
        { name: 'alpha.ts', path: 'src/alpha.ts', type: 'file' },
        { name: 'folder (odd)', path: 'src/folder (odd)', type: 'directory' },
      ],
      partial: false,
    },
    isLoading: false,
    isError: false,
  }),
}));

vi.mock('../components/voice/VoiceOrb', () => ({
  VoiceOrb: () => null,
}));

/** The loaded Agent & model dialog, past the first-open loading surface. */
async function loadedPicker() {
  const search = await screen.findByRole('searchbox', {
    name: 'Search models',
  });
  return search.closest<HTMLElement>('[role="dialog"]')!;
}

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      media: '',
      onchange: null,
    })),
  });
});

function chatInputAreaProps(overrides: Record<string, unknown> = {}) {
  return {
    agentSlug: 'station',
    conversationId: undefined,
    messageCount: 0,
    input: 'hello',
    attachments: [],
    textareaRef: { current: null },
    disabled: false,
    turnInFlight: false,
    modelSupportsAttachments: true,
    fontSize: 14,
    dockHeight: 600,
    apiBase: 'http://localhost:3242',
    currentModel: undefined,
    canModelSelect: true,
    agentDefaultModel: 'claude-sonnet',
    availableModels: [{ id: 'claude-sonnet', name: 'Claude Sonnet' }],
    modelQuery: null,
    commandQuery: null,
    slashCommands: [],
    onInputChange: vi.fn(),
    onSend: vi.fn(async () => {}),
    onCancel: vi.fn(),
    onClearInput: vi.fn(),
    selectAttachmentFiles: vi.fn(async () => {}),
    attachmentError: null,
    onRemoveAttachment: vi.fn(),
    onAttachUnavailable: vi.fn(),
    onClearAttachments: vi.fn(),
    onModelSelect: vi.fn(),
    onModelReset: vi.fn(),
    onModelClose: vi.fn(),
    onModelOpen: vi.fn(),
    onModelRuntimeOptionChange: vi.fn(),
    onApprovalModeChange: vi.fn(),
    onCommandSelect: vi.fn(async () => {}),
    onCommandClose: vi.fn(),
    onHistoryUp: vi.fn(),
    onHistoryDown: vi.fn(),
    onShowStats: vi.fn(),
    updateFromInput: vi.fn(),
    closeAll: vi.fn(),
    ...overrides,
  } as React.ComponentProps<typeof ChatInputArea>;
}

function ComposerWithCommands({
  onCommandSelect,
}: {
  onCommandSelect: (command: { cmd: string }) => Promise<void>;
}) {
  const [input, setInput] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const { commandQuery, modelQuery, updateFromInput, closeCommand, closeAll } =
    useAutocompleteState();
  return (
    <ChatInputArea
      {...chatInputAreaProps()}
      input={input}
      textareaRef={textareaRef}
      onInputChange={setInput}
      commandQuery={commandQuery}
      modelQuery={modelQuery}
      updateFromInput={updateFromInput}
      onCommandClose={closeCommand}
      onCommandSelect={onCommandSelect}
      closeAll={closeAll}
      slashCommands={[
        { cmd: '/help', description: 'List available commands' },
        { cmd: '/commands', description: 'List the commands in this chat' },
        { cmd: '/compact', description: 'Compact this conversation' },
      ]}
    />
  );
}

function ComposerWithSuggestions({
  onKeyDown,
  promptSuggestion,
  slashCommands = [
    { cmd: '/compact', description: 'Compact this conversation' },
  ],
}: {
  onKeyDown: () => void;
  promptSuggestion?: React.ComponentProps<
    typeof ChatInputArea
  >['promptSuggestion'];
  slashCommands?: { cmd: string; description: string }[];
}) {
  const [input, setInput] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const { commandQuery, modelQuery, updateFromInput, closeCommand, closeAll } =
    useAutocompleteState();

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Observe whether the composer consumes Escape.
    <div onKeyDown={onKeyDown}>
      <button type="button">Outside composer</button>
      <ChatInputArea
        {...chatInputAreaProps()}
        input={input}
        textareaRef={textareaRef}
        onInputChange={setInput}
        commandQuery={commandQuery}
        modelQuery={modelQuery}
        updateFromInput={updateFromInput}
        onCommandClose={closeCommand}
        closeAll={closeAll}
        slashCommands={slashCommands}
        promptSuggestion={promptSuggestion}
      />
    </div>
  );
}

function queryClientWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

function renderChatInputArea(overrides: Record<string, unknown> = {}) {
  const props = chatInputAreaProps(overrides);

  render(<ChatInputArea {...props} />);
  return props;
}

function ReplyComposerWithDocumentRefusal({
  onAddAttachments,
}: {
  onAddAttachments: Parameters<
    typeof useComposerAttachments
  >[0]['onAddAttachments'];
}) {
  const uploads = useComposerAttachments({
    apiBase: 'http://localhost:3242',
    attachments: [],
    stages: [],
    capabilities: { images: true, files: false },
    onAddAttachments,
    onStagesChange: vi.fn(),
  });
  return (
    <ChatInputArea
      {...chatInputAreaProps({ fileAttachmentsSupported: false })}
      selectAttachmentFiles={uploads.selectFiles}
      attachmentError={uploads.error}
      refusedAttachments={uploads.refusedAttachments}
      onDismissRefusedAttachment={uploads.dismissRefusedAttachment}
    />
  );
}

function accountSendMode(
  mode?: 'steer' | 'queue',
  status: React.ContextType<
    typeof AccountPreferencesContext
  >['status'] = 'account',
): React.ContextType<typeof AccountPreferencesContext> {
  return {
    status,
    data: { schemaVersion: 1, values: { chatDefaultSendMode: mode } },
    saving: false,
    retrying: false,
    waitingForConnection: false,
    error: false,
    conflict: false,
    save: vi.fn(),
    retry: vi.fn(),
  };
}

const current = {
  id: 'fast',
  name: 'Fast',
  engineName: 'Station',
  capabilities: {
    supportsEffort: true,
    supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
    serviceTiers: [{ id: 'standard', name: 'Standard' }],
  },
};
const alternative = {
  id: 'large',
  name: 'Large',
  engineName: 'Station',
  capabilities: {
    serviceTiers: [
      { id: 'standard', name: 'Standard' },
      { id: 'fast', name: 'Fast' },
    ],
    defaultServiceTier: 'standard',
  },
};
const other = {
  id: 'external',
  name: 'External',
  engineName: 'Codex',
  executionAgentId: 'codex',
};

function PreviewComposer({
  onModelSelect,
  agentLabel,
  preview = true,
}: {
  onModelSelect: (model: string) => void;
  agentLabel?: string;
  preview?: boolean;
}) {
  const [query, setQuery] = useState<string | null>(null);
  const [selected, setSelected] = useState(current.id);
  return (
    <ChatWorkspacePreviewContext.Provider
      value={{
        enabled: preview,
        foldLeft: false,
        foldRight: false,
        foldSidebar: false,
        spanDock: false,
        workspaceWidth: 1000,
      }}
    >
      <ChatInputArea
        {...chatInputAreaProps()}
        availableModels={[current, alternative, other]}
        agentLabel={agentLabel}
        currentModel={selected}
        executionEngineLabel="Station"
        modelQuery={query}
        onModelOpen={() => setQuery('')}
        onModelClose={() => setQuery(null)}
        onModelSelect={(model) => {
          onModelSelect(model.id);
          setSelected(model.id);
        }}
      />
    </ChatWorkspacePreviewContext.Provider>
  );
}

describe('ChatInputArea', () => {
  async function openPreviewPicker(
    agentLabel?: string,
    onModelSelect = vi.fn(),
  ) {
    render(
      <PreviewComposer agentLabel={agentLabel} onModelSelect={onModelSelect} />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: /^Agent & model:.*Fast/ }),
    );
    // A first open shows a loading surface, then the picker's own dialog.
    return within(await loadedPicker());
  }

  test('the agent rail scopes model search and direct picks keep their route', async () => {
    const onModelSelect = vi.fn();
    const picker = await openPreviewPicker('Coder', onModelSelect);
    expect(picker.getByRole('navigation', { name: 'Agents' })).toBeTruthy();
    const search = picker.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'Large' } });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    const choice = picker.getByRole('button', { name: /^Large/ });
    expect(document.activeElement).toBe(choice);
    fireEvent.click(choice);
    expect(onModelSelect).toHaveBeenCalledWith('large');
  });

  test('another engine requires confirmation even with Chat workspace off', async () => {
    const onModelSelect = vi.fn();
    render(
      <PreviewComposer
        agentLabel="Coder"
        onModelSelect={onModelSelect}
        preview={false}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Agent & model:/ }));
    const picker = within(await loadedPicker());
    fireEvent.click(picker.getByRole('button', { name: /^External/ }));
    expect(onModelSelect).not.toHaveBeenCalled();
    expect(picker.getByRole('status').textContent).toContain('switch agents');
  });

  test('agent-bound effort offers the default and all five reported levels', async () => {
    const picker = await openPreviewPicker('Coder');
    const effort = within(picker.getByRole('group', { name: 'Effort' }));
    expect(
      effort.getAllByRole('radio').map((radio) => radio.getAttribute('value')),
    ).toEqual(['', 'low', 'medium', 'high', 'xhigh', 'max']);
  });

  test('agent-bound speed appears only when the selected model reports multiple tiers', async () => {
    const picker = await openPreviewPicker('Coder');
    expect(picker.queryByRole('group', { name: 'Speed' })).toBeNull();
    fireEvent.click(picker.getByRole('button', { name: /^Large/ }));
    const speed = within(picker.getByRole('group', { name: 'Speed' }));
    expect(
      speed.getAllByRole('radio').map((radio) => radio.getAttribute('value')),
    ).toEqual(['standard', 'fast']);
  });

  test('a picker without a display label still offers model choices', async () => {
    const onModelSelect = vi.fn();
    const picker = await openPreviewPicker(undefined, onModelSelect);
    fireEvent.click(picker.getByRole('button', { name: /^Large/ }));
    expect(onModelSelect).toHaveBeenCalledWith('large');
  });

  test('follows the account default until choosing a mode for this Session', async () => {
    const props = chatInputAreaProps({
      turnInFlight: true,
      busyFollowUp: 'steer',
      onQueueFollowUp: vi.fn(),
    });
    const account = accountSendMode('steer');
    const view = (value: typeof account, sessionId = 'first') => (
      <AccountPreferencesContext.Provider value={value}>
        <ChatInputArea {...props} sessionId={sessionId} />
      </AccountPreferencesContext.Provider>
    );
    const { rerender } = render(view(accountSendMode('steer', 'loading')));
    expect(
      screen.getByRole('button', { name: 'Send mode: Queue' }),
    ).toBeTruthy();
    rerender(view(account));
    const mode = screen.getByRole('button', { name: 'Send mode: Steer' });
    const send = screen.getByRole('button', { name: /^Send$/ });
    expect(mode.nextElementSibling).toBe(send);
    expect(mode.querySelector('svg path')?.getAttribute('d')).toMatch(
      /M2\.5 4\.5.*M2\.5 11\.5/,
    );
    await act(async () => fireEvent.click(send));
    expect(props.onSend).toHaveBeenCalledWith('steer');

    rerender(view(accountSendMode('queue')));
    expect(
      screen.getByRole('button', { name: 'Send mode: Queue' }),
    ).toBeTruthy();
    rerender(view(account));
    fireEvent.click(screen.getByRole('button', { name: 'Send mode: Steer' }));
    expect(
      screen.getByRole('button', { name: 'Send mode: Queue' }),
    ).toBeTruthy();
    expect(account.save).not.toHaveBeenCalled();

    rerender(view(account, 'second'));
    expect(screen.queryByRole('dialog', { name: 'Send mode' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Send mode: Steer' }),
    ).toBeTruthy();
    rerender(view(account, 'first'));
    expect(
      screen.getByRole('button', { name: 'Send mode: Steer' }),
    ).toBeTruthy();
  });

  test.each<[string, Partial<React.ComponentProps<typeof ChatInputArea>>]>([
    ['unsupported steering', { busyFollowUp: 'queue' }],
    [
      'attached file',
      {
        attachments: [
          {
            id: 'file',
            name: 'test.txt',
            type: 'text/plain',
            size: 4,
            data: 'dGVzdA==',
          },
        ],
      },
    ],
    [
      'staged attachment',
      {
        attachmentStages: [
          {
            name: 'test.txt',
            mimeType: 'text/plain',
            clientAttachmentId: 'file',
            size: 4,
            state: 'complete',
            progress: 100,
          },
        ],
      },
    ],
  ])(
    'queues with a saved Steer default when the draft has %s',
    async (_, overrides) => {
      const props = chatInputAreaProps({
        turnInFlight: true,
        busyFollowUp: 'steer',
        busyQueueTakesFiles: true,
        onQueueFollowUp: vi.fn(),
      });
      const account = accountSendMode('steer');
      const view = (
        options: Partial<React.ComponentProps<typeof ChatInputArea>> = {},
      ) => (
        <AccountPreferencesContext.Provider value={account}>
          <ChatInputArea {...props} {...options} />
        </AccountPreferencesContext.Provider>
      );
      const { rerender } = render(view(overrides));
      expect(
        screen.getByRole('button', { name: 'Send mode: Queue' }),
      ).toBeTruthy();
      await act(async () =>
        fireEvent.click(screen.getByRole('button', { name: /^Send$/ })),
      );
      expect(props.onQueueFollowUp).toHaveBeenCalledOnce();
      expect(props.onSend).not.toHaveBeenCalled();
      expect(account.save).not.toHaveBeenCalled();
      rerender(view());
      expect(
        screen.getByRole('button', { name: 'Send mode: Steer' }),
      ).toBeTruthy();
    },
  );

  test('queues with Send on a native steering engine and keeps Stop available', () => {
    const onQueueFollowUp = vi.fn(async () => {});
    const onSend = vi.fn(async () => {});
    renderChatInputArea({
      turnInFlight: true,
      busyFollowUp: 'steer',
      onQueueFollowUp,
      onSend,
    });
    expect(screen.getByRole('textbox').getAttribute('placeholder')).toBe(
      'Queue a follow-up…',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSend).not.toHaveBeenCalled();
    expect(onQueueFollowUp).toHaveBeenCalledOnce();
    expect(
      screen.getByRole('button', { name: 'Stop the current turn' }),
    ).toBeTruthy();
  });

  test('renders the composer custom-appearance hook around its text box', () => {
    renderChatInputArea();
    const composer = document.querySelector(appearanceHook('composer'));
    expect(composer?.contains(screen.getByRole('textbox'))).toBe(true);
  });

  test('switching back to Queue clears an explicit Steer choice', () => {
    const onQueueFollowUp = vi.fn(async () => {});
    const onSend = vi.fn(async () => {});
    renderChatInputArea({
      turnInFlight: true,
      busyFollowUp: 'steer',
      onQueueFollowUp,
      onSend,
    });
    fireEvent.click(screen.getByRole('button', { name: /^Send mode:/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send mode: Steer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onQueueFollowUp).toHaveBeenCalledOnce();
    expect(onSend).not.toHaveBeenCalled();
  });

  test.each([
    {
      label: 'safe-stop steering',
      busySteeringKind: 'safe-stop' as const,
      busyFollowUp: 'steer' as const,
    },
    {
      label: 'no steering',
      busySteeringKind: 'native' as const,
      busyFollowUp: 'queue' as const,
    },
  ])('queues by default with $label', ({ busySteeringKind, busyFollowUp }) => {
    const onQueueFollowUp = vi.fn(async () => {});
    const onSend = vi.fn(async () => {});
    renderChatInputArea({
      turnInFlight: true,
      busyFollowUp,
      busySteeringKind,
      onQueueFollowUp,
      onSend,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onQueueFollowUp).toHaveBeenCalledOnce();
    expect(onSend).not.toHaveBeenCalled();
  });

  test('newline preference preserves Return and Shift+Return; Ctrl/Cmd+Return sends outside IME', async () => {
    deviceSettingsStore.set('chatReturnBehavior', 'newline');
    try {
      const props = renderChatInputArea();
      const input = screen.getByRole('textbox');
      fireEvent.keyDown(input, { key: 'Enter' });
      fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
      expect(props.onSend).not.toHaveBeenCalled();
      fireEvent.compositionStart(input);
      fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
      expect(props.onSend).not.toHaveBeenCalled();
      fireEvent.compositionEnd(input);
      fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled'),
        ).toBe(false),
      );
      fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
      expect(props.onSend).toHaveBeenCalledTimes(2);
    } finally {
      deviceSettingsStore.reset('chatReturnBehavior');
    }
  });

  // Japanese, Chinese, or an accent on a phone's keyboard. Safari ends the
  // composition before it reports the Enter that ended it; others report it
  // while composing.
  test.each([
    { browser: 'Safari', endsFirst: true },
    { browser: 'other browsers', endsFirst: false },
  ])(
    'Enter that only finishes a word does not send ($browser)',
    async ({ endsFirst }) => {
      const props = renderChatInputArea({ input: '日本' });
      const input = screen.getByRole('textbox');
      fireEvent.compositionStart(input);
      if (endsFirst) fireEvent.compositionEnd(input);
      fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
      if (!endsFirst) fireEvent.compositionEnd(input);
      expect(props.onSend).not.toHaveBeenCalled();
      expect(props.onClearInput).not.toHaveBeenCalled();
      // The next Enter is the person's own.
      fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });
      await waitFor(() => expect(props.onSend).toHaveBeenCalledOnce());
    },
  );

  // A short dock can scroll the transcript's error card out of view; the fix
  // for an attachment-only block must be on the line that states it.
  test('a send blocked only by its attachments offers their removal on the validation line', () => {
    const props = renderChatInputArea({
      sendBlockedReason: 'Grok Build reported that it cannot accept images.',
      removalUnblocksSend: true,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Remove attachments' }));
    expect(props.onClearAttachments).toHaveBeenCalledOnce();
  });

  test('a send blocked for another reason offers no removal', () => {
    renderChatInputArea({
      sendBlockedReason: "You can read this chat but can't send to it.",
    });
    expect(
      screen.queryByRole('button', { name: 'Remove attachments' }),
    ).toBeNull();
  });

  test.each([{ modifier: 'metaKey' }, { modifier: 'ctrlKey' }] as const)(
    '$modifier+S opens portable drafts; Up still recalls history',
    async ({ modifier }) => {
      const { onHistoryUp } = renderChatInputArea();
      const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
      const drafts = await screen.findByRole('button', { name: 'Drafts' });

      fireEvent.keyDown(textarea, { key: 'ArrowUp' });
      expect(onHistoryUp).toHaveBeenCalledOnce();
      fireEvent.keyDown(textarea, { key: 's' });
      expect(drafts.getAttribute('aria-expanded')).toBe('false');

      const delivered = fireEvent.keyDown(textarea, {
        key: 's',
        [modifier]: true,
      });
      expect(delivered).toBe(false);
      expect(drafts.getAttribute('aria-expanded')).toBe('true');
      expect(onHistoryUp).toHaveBeenCalledOnce();
    },
  );

  test('names a conversation that is still opening in its placeholder', () => {
    renderChatInputArea({ disabled: true, loadingConversation: true });
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(textarea.placeholder).toBe('Loading chat…');
  });

  test('a conversation still opening keeps its draft editable but unsendable', () => {
    const onInputChange = vi.fn();
    const onSend = vi.fn(async () => {});
    renderChatInputArea({
      disabled: true,
      loadingConversation: true,
      allowDraftWhileDisabled: true,
      onInputChange,
      onSend,
    });
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);
    expect(textarea.placeholder).toBe(
      'Start typing. You can send once this chat opens…',
    );
    fireEvent.change(textarea, { target: { value: 'typed while opening' } });
    expect(onInputChange).toHaveBeenCalledWith('typed while opening');
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect(
      (screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  test('Escape dismisses a follow-up without closing the dock or moving focus', () => {
    const onKeyDown = vi.fn();
    const dismiss = vi.fn();
    render(
      <ComposerWithSuggestions
        onKeyDown={onKeyDown}
        promptSuggestion={{ text: 'Check the build.', dismiss }}
      />,
    );
    const input = screen.getByRole('textbox', { name: 'Message' });
    input.focus();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(dismiss).toHaveBeenCalledOnce();
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  // #6692: the menu's own Escape listener attaches after it first renders.
  // Until then the composer handles Escape itself, and the key must still go
  // no further than the composer.
  test('Escape that the composer handles itself does not reach outer key handlers', () => {
    const onKeyDown = vi.fn();
    render(
      <ComposerWithSuggestions onKeyDown={onKeyDown} slashCommands={[]} />,
    );
    const input = screen.getByRole('textbox', { name: 'Message' });
    input.focus();
    fireEvent.change(input, { target: { value: '/' } });
    expect(screen.queryByRole('option')).toBeNull();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  test('the slash popup consumes Escape, retains input focus and closes on an outside click', async () => {
    const onKeyDown = vi.fn();
    render(<ComposerWithSuggestions onKeyDown={onKeyDown} />);
    const input = screen.getByRole('textbox', { name: 'Message' });
    const suggestions = () =>
      screen.queryByRole('listbox', { name: 'Suggestions' });

    input.focus();
    fireEvent.change(input, { target: { value: '/' } });
    expect(
      await screen.findByRole('option', { name: /compact/i }),
    ).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(suggestions()).toBeNull();
    expect(document.activeElement).toBe(input);
    expect(onKeyDown).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '/c' } });
    expect(
      await screen.findByRole('option', { name: /compact/i }),
    ).toBeTruthy();
    const outside = screen.getByRole('button', { name: 'Outside composer' });
    fireEvent.pointerDown(outside);
    act(() => outside.focus());
    fireEvent.click(outside);
    expect(suggestions()).toBeNull();
    expect(document.activeElement).toBe(outside);
  });

  test('the command list takes its keys from the composer and names the highlighted row', async () => {
    const onCommandSelect = vi.fn(async () => {});
    render(<ComposerWithCommands onCommandSelect={onCommandSelect} />);
    const input = screen.getByRole('textbox', {
      name: 'Message',
    }) as HTMLTextAreaElement;
    input.focus();
    fireEvent.change(input, { target: { value: '/co', selectionStart: 3 } });
    const listbox = await screen.findByRole('listbox', { name: 'Suggestions' });
    // Ranked: name prefixes (shorter first), then a description word.
    expect(
      screen
        .getAllByRole('option')
        .map((option) => option.textContent?.match(/^\/[a-z]+/)?.[0]),
    ).toEqual(['/compact', '/commands', '/help']);
    expect(input.getAttribute('aria-controls')).toBe(listbox.id);
    expect(input.getAttribute('aria-autocomplete')).toBe('list');
    await waitFor(() =>
      expect(input.getAttribute('aria-activedescendant')).toBe(
        screen.getAllByRole('option')[0].id,
      ),
    );

    // The list no longer listens on the window.
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(input.getAttribute('aria-activedescendant')).toBe(
      screen.getAllByRole('option')[0].id,
    );
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    await waitFor(() =>
      expect(input.getAttribute('aria-activedescendant')).toBe(
        screen.getAllByRole('option')[1].id,
      ),
    );

    // Enter that confirms an IME composition is the IME's.
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    fireEvent.compositionEnd(input);
    expect(onCommandSelect).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommandSelect).toHaveBeenCalledWith(
      expect.objectContaining({ cmd: '/commands' }),
    );
  });

  test('commands open only for the first word, follow the caret and keep text after it', async () => {
    const onCommandSelect = vi.fn(async () => {});
    render(<ComposerWithCommands onCommandSelect={onCommandSelect} />);
    const input = screen.getByRole('textbox', {
      name: 'Message',
    }) as HTMLTextAreaElement;
    const suggestions = () =>
      screen.queryByRole('listbox', { name: 'Suggestions' });
    input.focus();

    // Load the lazy list first so its later absence is not a pending chunk.
    fireEvent.change(input, { target: { value: '/', selectionStart: 1 } });
    expect(
      await screen.findByRole('listbox', { name: 'Suggestions' }),
    ).toBeTruthy();

    fireEvent.change(input, {
      target: { value: 'please /comp', selectionStart: 12 },
    });
    await act(async () => {});
    expect(suggestions()).toBeNull();
    expect(input.getAttribute('aria-controls')).toBeNull();

    fireEvent.change(input, {
      target: { value: '/comp please', selectionStart: 12 },
    });
    await act(async () => {});
    expect(suggestions()).toBeNull();

    // Moving the caret back into the command word reopens the list for it.
    act(() => input.setSelectionRange(5, 5));
    fireEvent.select(input);
    expect(
      await screen.findByRole('option', { name: /compact/i }),
    ).toBeTruthy();

    // Choosing edits the word; running it would drop "please".
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommandSelect).not.toHaveBeenCalled();
    await waitFor(() => expect(input.value).toBe('/compact please'));
    expect(suggestions()).toBeNull();
  });

  test('chat status details close on Escape and outside press', () => {
    render(
      <>
        <button type="button">Outside status</button>
        <ChatStatusPill
          status={{
            kind: 'working',
            tone: 'active',
            glyph: 'working',
            label: 'Working',
            details: [{ text: 'Reading source files' }],
            action: 'details',
          }}
        />
      </>,
    );
    const trigger = screen.getByRole('button', { name: 'Working' });
    const outside = screen.getByRole('button', { name: 'Outside status' });

    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByText('Reading source files')).toBeTruthy();
    outside.focus();
    fireEvent.keyDown(outside, { key: 'Escape' });
    expect(screen.queryByText('Reading source files')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    expect(screen.getByText('Reading source files')).toBeTruthy();
    fireEvent.pointerDown(outside);
    expect(screen.queryByText('Reading source files')).toBeNull();
  });

  // A command runs on select, so a composer that only drafts must not offer
  // the selector: Enter there would dispatch before the open read answers.
  test('a draft-only composer opens no slash-command selector', async () => {
    // The live composer first, so the lazy chunk is loaded and the absence
    // below cannot be a selector that simply has not resolved yet.
    renderChatInputArea({ commandQuery: 'comp' });
    expect(
      await screen.findByRole('listbox', { name: 'Suggestions' }),
    ).toBeTruthy();
    cleanup();
    renderChatInputArea({
      disabled: true,
      loadingConversation: true,
      allowDraftWhileDisabled: true,
      commandQuery: 'comp',
    });
    await act(async () => {});
    expect(screen.queryByRole('listbox', { name: 'Suggestions' })).toBeNull();
  });

  test('a composer whose sending the server refused invites no typing', () => {
    renderChatInputArea({
      disabled: true,
      sendRefused: true,
      sendBlockedReason: "You can read this chat but can't send to it.",
    });
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(textarea.placeholder).toBe('');
    expect(
      screen.getByText("You can read this chat but can't send to it."),
    ).toBeTruthy();
  });

  test('#4403: the composer keeps one name whatever its placeholder says', () => {
    // The placeholder varies with the turn and is empty while sending is
    // refused; a screen reader must still hear what the field is.
    renderChatInputArea();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeTruthy();
    cleanup();
    renderChatInputArea({
      disabled: true,
      sendRefused: true,
      sendBlockedReason: "You can read this chat but can't send to it.",
    });
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeTruthy();
  });

  test('keeps a busy continuation draft focusable without sending or queueing it', () => {
    const onInputChange = vi.fn();
    const onSend = vi.fn(async () => {});
    const onQueueFollowUp = vi.fn(async () => {});
    renderChatInputArea({
      disabled: true,
      allowDraftWhileDisabled: true,
      turnInFlight: true,
      busyFollowUp: 'steer',
      onInputChange,
      onSend,
      onQueueFollowUp,
    });

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);
    expect(textarea.placeholder).toBe(
      'Draft a follow-up while this turn finishes…',
    );
    textarea.focus();
    expect(document.activeElement).toBe(textarea);
    fireEvent.change(textarea, { target: { value: 'draft while waiting' } });
    expect(onInputChange).toHaveBeenCalledWith('draft while waiting');
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect(
      (
        screen.getByRole('button', {
          name: 'Send',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(onQueueFollowUp).not.toHaveBeenCalled();
  });

  test('exposes the configured composer size, scaled by the Text size, for the responsive mobile floor', () => {
    renderChatInputArea({ fontSize: 20 });

    // A calc() over the root's --st-font-scale: its resolved pixels, at 100% and
    // at other scales, are measured in Chromium (text-size-fonts.browser.test).
    expect(
      screen
        .getByRole('textbox')
        .style.getPropertyValue('--composer-font-size'),
    ).toBe('calc(20px * var(--st-font-scale, 1))');
    expect(screen.getByRole('textbox').style.fontSize).toBe('');
  });

  test('drops dragged conversation custody when the composer authority changes', () => {
    const scopeA = {
      apiBase: 'http://station-a.test',
      authorityKey: 'owner-a',
      isCurrent: () => true,
    };
    const scopeB = {
      apiBase: 'http://station-b.test',
      authorityKey: 'owner-b',
      isCurrent: () => true,
    };
    const onInputChange = vi.fn();
    const first = renderProps({
      sessionId: 'session-a',
      input: '',
      onInputChange,
      mentionAuthority: 'authority-a',
      mentionRequestScope: scopeA,
    });
    const view = render(<ChatInputArea {...first} />);
    const values = new Map<string, string>();
    const dataTransfer = {
      types: [CONVERSATION_REFERENCE_DRAG_TYPE],
      setData: (type: string, value: string) => values.set(type, value),
      getData: (type: string) => values.get(type) ?? '',
      effectAllowed: 'all',
    };
    // An inbox row of Station A starts the drag ...
    startConversationReferenceDrag(
      { dataTransfer } as unknown as React.DragEvent<HTMLElement>,
      {
        id: 'conversation-a',
        title: 'Conversation A',
        apiBase: scopeA.apiBase,
      },
    );
    // ... and the composer moves to Station B before the drop.
    view.rerender(
      <ChatInputArea
        {...first}
        sessionId="session-b"
        mentionAuthority="authority-b"
        mentionRequestScope={scopeB}
      />,
    );
    fireEvent.drop(screen.getByRole('textbox'), { dataTransfer });
    endConversationReferenceDrag();

    expect(onInputChange).not.toHaveBeenCalled();
  });

  test('#3159: a conversation row dragged from this Station becomes a reference; a forged or foreign drag does not', () => {
    const onInputChange = vi.fn();
    const scope = {
      apiBase: 'http://station.test',
      authorityKey: 'owner-a',
      isCurrent: () => true,
    };
    render(
      <ChatInputArea
        {...renderProps({
          sessionId: 'session-a',
          input: '',
          onInputChange,
          mentionAuthority: 'authority-a',
          activeConversationId: 'current-conversation',
          mentionRequestScope: scope,
        })}
      />,
    );
    const textbox = screen.getByRole('textbox');
    const transfer = () => {
      const values = new Map<string, string>();
      return {
        types: [CONVERSATION_REFERENCE_DRAG_TYPE],
        setData: (type: string, value: string) => values.set(type, value),
        getData: (type: string) => values.get(type) ?? '',
        effectAllowed: 'all',
      };
    };
    const rowDrag = (reference: { apiBase: string }) => {
      const dataTransfer = transfer();
      startConversationReferenceDrag(
        { dataTransfer } as unknown as React.DragEvent<HTMLElement>,
        { id: 'row-conversation', title: 'Row conversation', ...reference },
      );
      return dataTransfer;
    };

    // Another Station's row (same id) is not this composer's to accept.
    fireEvent.drop(textbox, {
      dataTransfer: rowDrag({ apiBase: 'http://other.test' }),
    });
    endConversationReferenceDrag();
    // A payload no row of this window started (another app, another tab).
    const forged = transfer();
    forged.setData(CONVERSATION_REFERENCE_DRAG_TYPE, 'row-conversation');
    fireEvent.drop(textbox, { dataTransfer: forged });
    expect(onInputChange).not.toHaveBeenCalled();

    fireEvent.drop(textbox, {
      dataTransfer: rowDrag({ apiBase: scope.apiBase }),
    });
    expect(onInputChange).toHaveBeenCalledTimes(1);
    const [next] = onInputChange.mock.calls[0]!;
    expect(parseComposerSessionReferences(next)).toEqual([
      expect.objectContaining({
        conversationId: 'row-conversation',
        label: 'Row conversation',
        authority: 'authority-a',
      }),
    ]);
  });

  test('returns focus to the draft after an inbox row is dropped, writing the same reference token', () => {
    const onInputChange = vi.fn();
    const scope = {
      apiBase: 'http://station.test',
      authorityKey: 'owner-a',
      isCurrent: () => true,
    };
    render(
      <ChatInputArea
        {...renderProps({
          sessionId: 'session-a',
          input: '',
          onInputChange,
          mentionAuthority: 'authority-a',
          activeConversationId: 'current-conversation',
          mentionRequestScope: scope,
        })}
      />,
    );
    const values = new Map<string, string>();
    const dataTransfer = {
      types: [CONVERSATION_REFERENCE_DRAG_TYPE],
      setData: (type: string, value: string) => values.set(type, value),
      getData: (type: string) => values.get(type) ?? '',
      effectAllowed: 'all',
    };
    startConversationReferenceDrag(
      { dataTransfer } as unknown as React.DragEvent<HTMLElement>,
      {
        id: 'conversation-a',
        title: 'Conversation A',
        apiBase: scope.apiBase,
      },
    );
    const textarea = screen
      .getByRole('group', { name: 'Message composer' })
      .querySelector('textarea')!;
    fireEvent.drop(textarea, { dataTransfer });

    // The wire format a drop writes is unchanged by #6606.
    expect(onInputChange).toHaveBeenCalledWith(
      '@[r:Conversation%20A|conversation-a||authority-a] ',
    );
    expect(document.activeElement).toBe(textarea);
  });

  test('#6606: @ mentions a chat in a chat with no project folder; the + menu offers Mention, not Reference chat', async () => {
    fetchConversationInventory.mockResolvedValue({
      items: [
        {
          id: 'conversation-a',
          title: 'Conversation A',
          projectSlug: 'station',
          referenceEligibility: {
            eligible: true,
            visibility: 'personal-private',
          },
        },
        {
          id: 'current-conversation',
          title: 'This chat',
          referenceEligibility: {
            eligible: true,
            visibility: 'personal-private',
          },
        },
      ],
      hasMore: false,
    });
    const changes: string[] = [];
    function ControlledComposer() {
      const [input, setInput] = useState('');
      return (
        <ChatInputArea
          {...renderProps({
            sessionId: 'session-a',
            input,
            onInputChange: (next: string) => {
              changes.push(next);
              setInput(next);
            },
            mentionAuthority: 'authority-a',
            activeConversationId: 'current-conversation',
            mentionRequestScope: {
              apiBase: 'http://station.test',
              authorityKey: 'owner-a',
              isCurrent: () => true,
            },
            secondaryActions: {
              triggerRef: createRef<HTMLButtonElement>(),
              commandLauncherDisabled: false,
              commandLauncherShortcut: '',
              onOpenDelegation: vi.fn(),
              onOpenCommandLauncher: vi.fn(),
            },
          })}
        />
      );
    }
    render(<ControlledComposer />, { wrapper: queryClientWrapper() });
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(textarea.getAttribute('placeholder')).toBe(
      'Write a message — @ to mention, / for commands…',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Composer actions' }));
    expect(
      screen.queryByRole('menuitem', { name: /Reference chat/ }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('menuitem', { name: 'Mention a file or chat' }),
    );
    // It types `@` at the caret, which opens the `@` menu there.
    await waitFor(() => expect(textarea.value).toBe('@'));
    const listbox = await screen.findByRole('listbox', { name: 'Chats' });
    expect(screen.queryByRole('group', { name: 'Files' })).toBeNull();

    fireEvent.change(textarea, {
      target: { value: 'See @conv', selectionStart: 9 },
    });
    const option = await within(listbox).findByRole('option', {
      name: /Conversation A/,
    });
    // The open chat is never offered as its own reference.
    expect(
      within(listbox).queryByRole('option', { name: /This chat/ }),
    ).toBeNull();
    await waitFor(() =>
      expect(textarea.getAttribute('aria-activedescendant')).toBe(option.id),
    );
    fireEvent.keyDown(textarea, { key: 'Enter' });

    // The canonical token (the wire format) is unchanged; the draft shows
    // the chat with its own glyph.
    await waitFor(() =>
      expect(changes.at(-1)).toBe(
        'See @[r:Conversation%20A|conversation-a|station|authority-a] ',
      ),
    );
    expect(textarea.value).toBe('See ↗Conversation A ');
    expect(screen.queryByRole('listbox', { name: 'Chats' })).toBeNull();
    expect(
      await screen.findByRole('link', { name: 'Open chat Conversation A' }),
    ).toBeTruthy();
  });

  test('keeps textarea focus while keyboard-selecting the second mention result', async () => {
    // No other chat to offer: the menu shows the project's files.
    fetchConversationInventory.mockResolvedValue({ items: [], hasMore: false });
    function ControlledComposer() {
      const [input, setInput] = useState('');
      return (
        <ChatInputArea
          {...renderProps({
            input,
            onInputChange: setInput,
            workingDirectory: '/repo',
            mentionProjectSlug: 'station',
            mentionRequestScope: {
              apiBase: 'http://station.test',
              authorityKey: 'owner',
              isCurrent: () => true,
            },
            mentionAuthority: 'station-stable',
          })}
        />
      );
    }
    render(<ControlledComposer />, { wrapper: queryClientWrapper() });
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    textarea.focus();
    fireEvent.change(textarea, {
      target: { value: 'Review @src', selectionStart: 11 },
    });
    expect(
      await screen.findByRole('listbox', { name: 'Mention a file or chat' }),
    ).toBeTruthy();
    const editor = screen.getByRole('textbox');
    const listbox = screen.getByRole('listbox', {
      name: 'Mention a file or chat',
    });
    await waitFor(() =>
      expect(editor.getAttribute('aria-activedescendant')).toBe(
        screen.getAllByRole('option')[0].id,
      ),
    );
    expect(editor.getAttribute('aria-autocomplete')).toBe('list');
    expect(editor.getAttribute('aria-haspopup')).toBe('listbox');
    expect(editor.getAttribute('aria-controls')).toBe(listbox.id);
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    await waitFor(() =>
      expect(editor.getAttribute('aria-activedescendant')).toBe(
        screen.getAllByRole('option')[1].id,
      ),
    );
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => expect(textarea.value).toBe('Review @folder (odd) '));
    expect(document.activeElement).toBe(textarea);
    expect(textarea.getAttribute('aria-controls')).toBeNull();
    expect(textarea.getAttribute('aria-activedescendant')).toBeNull();
    expect(textarea.getAttribute('aria-autocomplete')).toBe('list');
  });

  test('leaves active mention navigation and Enter to the IME until composition ends', async () => {
    // No other chat to offer: the menu shows the project's files.
    fetchConversationInventory.mockResolvedValue({ items: [], hasMore: false });
    const onSend = vi.fn(async () => {});
    const onHistoryUp = vi.fn();
    function ControlledComposer() {
      const [input, setInput] = useState('');
      return (
        <ChatInputArea
          {...renderProps({
            input,
            onInputChange: setInput,
            onSend,
            onHistoryUp,
            workingDirectory: '/repo',
            mentionProjectSlug: 'station',
            mentionRequestScope: {
              apiBase: 'http://station.test',
              authorityKey: 'owner',
              isCurrent: () => true,
            },
            mentionAuthority: 'station-stable',
          })}
        />
      );
    }
    render(<ControlledComposer />, { wrapper: queryClientWrapper() });
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: 'Review @src', selectionStart: 11 },
    });
    await screen.findByRole('listbox', { name: 'Mention a file or chat' });

    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    fireEvent.keyDown(textarea, { key: 'ArrowUp', isComposing: true });
    fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229 });
    expect(textarea.value).toBe('Review @src');
    expect(onSend).not.toHaveBeenCalled();
    expect(onHistoryUp).not.toHaveBeenCalled();

    fireEvent.compositionEnd(textarea);
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => expect(textarea.value).toBe('Review @folder (odd) '));
    expect(onSend).not.toHaveBeenCalled();
  });

  test('drops mention offsets when the mounted composer switches chats', async () => {
    // No other chat to offer: the menu shows the project's files.
    fetchConversationInventory.mockResolvedValue({ items: [], hasMore: false });
    const onInputChange = vi.fn();
    const first = renderProps({
      sessionId: 'one',
      input: '',
      onInputChange,
      workingDirectory: '/repo',
      mentionProjectSlug: 'station',
      mentionRequestScope: {
        apiBase: 'http://station.test',
        authorityKey: 'owner',
        isCurrent: () => true,
      },
      mentionAuthority: 'station-stable',
    });
    const view = render(<ChatInputArea {...first} />, {
      wrapper: queryClientWrapper(),
    });
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: '@src', selectionStart: 4 },
    });
    expect(
      await screen.findByRole('listbox', { name: 'Mention a file or chat' }),
    ).toBeTruthy();

    view.rerender(
      <ChatInputArea {...first} sessionId="two" input="second draft" />,
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('listbox', { name: 'Mention a file or chat' }),
      ).toBeNull(),
    );
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onInputChange).not.toHaveBeenCalledWith(
      expect.stringContaining('folder'),
    );
  });

  test('renders persisted file mentions as removable compact chips without exposing encoded metadata', async () => {
    const onInputChange = vi.fn();
    const mention = mentionToken({
      label: 'ChatInputArea.tsx',
      path: 'src-ui/src/components/chat/ChatInputArea.tsx',
      workspace: '/repo/station',
      authority: 'http://station.test',
      type: 'file',
    });
    renderChatInputArea({
      input: `Review ${mention}`,
      workingDirectory: '/repo/station',
      mentionProjectSlug: 'station',
      mentionRequestScope: {
        apiBase: 'http://station.test',
        authorityKey: 'owner',
        isCurrent: () => true,
      },
      onInputChange,
    });

    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
      'Review @ChatInputArea.tsx',
    );
    const chip = await screen.findByRole('button', {
      name: 'Remove file mention src-ui/src/components/chat/ChatInputArea.tsx',
    });
    expect(chip.textContent).toContain('ChatInputArea.tsx');
    fireEvent.click(chip);
    expect(onInputChange).toHaveBeenCalledWith('Review ');
  });

  test('backspace beside a compact mention removes the whole token', () => {
    const onInputChange = vi.fn();
    const mention = mentionToken({
      label: 'ChatInputArea.tsx',
      path: 'src-ui/src/components/chat/ChatInputArea.tsx',
      workspace: '/repo/station',
      authority: 'http://station.test',
      type: 'file',
    });
    renderChatInputArea({
      input: `Review ${mention} next`,
      workingDirectory: '/repo/station',
      mentionProjectSlug: 'station',
      mentionRequestScope: {
        apiBase: 'http://station.test',
        authorityKey: 'owner',
        isCurrent: () => true,
      },
      onInputChange,
    });
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    const cursor = 'Review @ChatInputArea.tsx'.length;
    textarea.setSelectionRange(cursor, cursor);

    fireEvent.keyDown(textarea, { key: 'Backspace' });

    expect(onInputChange).toHaveBeenCalledWith('Review  next');
  });

  test.each([
    { key: 'Backspace', cursor: 'end' as const },
    { key: 'Delete', cursor: 'start' as const },
  ])(
    'does not remove a compact mention with $key during composition',
    ({ key, cursor }) => {
      const onInputChange = vi.fn();
      const mention = mentionToken({
        label: 'ChatInputArea.tsx',
        path: 'src-ui/src/components/chat/ChatInputArea.tsx',
        workspace: '/repo/station',
        authority: 'http://station.test',
        type: 'file',
      });
      renderChatInputArea({
        input: `Review ${mention} next`,
        workingDirectory: '/repo/station',
        mentionProjectSlug: 'station',
        mentionRequestScope: {
          apiBase: 'http://station.test',
          authorityKey: 'owner',
          isCurrent: () => true,
        },
        onInputChange,
      });
      const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
      const start = 'Review '.length;
      const end = 'Review @ChatInputArea.tsx'.length;
      const position = cursor === 'start' ? start : end;
      textarea.setSelectionRange(position, position);

      fireEvent.compositionStart(textarea);
      fireEvent.keyDown(textarea, { key });
      fireEvent.compositionEnd(textarea);

      expect(onInputChange).not.toHaveBeenCalled();
    },
  );

  test('surfaces a microphone permission failure in the composer', () => {
    renderChatInputArea({
      voiceState: 'error',
      voiceSupported: true,
      voiceError:
        'Microphone permission was denied. Allow access and try again.',
      onVoiceStart: vi.fn(),
      onVoiceStop: vi.fn(),
    });

    expect(screen.getByRole('alert').textContent).toContain(
      'Microphone permission was denied',
    );
  });

  test('does not send Enter while an IME composition is active', () => {
    const onSend = vi.fn(async () => {});
    render(<ChatInputArea {...renderProps({ onSend })} />);
    const textarea = screen.getByRole('textbox');
    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.compositionEnd(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  test('honors the native isComposing key signal after composition event ordering', () => {
    const onSend = vi.fn(async () => {});
    render(<ChatInputArea {...renderProps({ onSend })} />);
    fireEvent.keyDown(screen.getByRole('textbox'), {
      key: 'Enter',
      isComposing: true,
    });
    expect(onSend).not.toHaveBeenCalled();
  });

  test('routes a workspace-refused composer to the existing new-chat flow without sending', async () => {
    const onSend = vi.fn(async () => {});
    const onStartNewChat = vi.fn(async () => {});
    renderChatInputArea({
      input: 'continue here',
      workspaceRefused: true,
      onSend,
      onStartNewChat,
    });

    const textarea = screen.getByRole('textbox');
    expect(textarea.getAttribute('placeholder')).toBe(
      'This conversation continues from its original workspace — start a new chat to work here',
    );
    fireEvent.change(textarea, { target: { value: 'typed after refusal' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    expect(onSend).not.toHaveBeenCalled();
    expect(onStartNewChat).toHaveBeenCalledWith('continue here', []);
    expect(
      screen.getByRole('button', { name: 'Start new chat' }),
    ).not.toBeNull();
  });

  test('keeps the ordinary composer send behavior when no workspace refusal exists', () => {
    const onSend = vi.fn(async () => {});
    const onStartNewChat = vi.fn(async () => {});
    renderChatInputArea({ onSend, onStartNewChat });

    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onStartNewChat).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send' })).not.toBeNull();
  });

  test('keeps an unavailable model control focusable and names the reason', () => {
    const props = renderChatInputArea({
      canModelSelect: false,
      modelSelectionReason: 'This Agent reports no selectable models.',
    });

    const model = screen.getByRole('button', {
      name: /^Agent & model:/,
    });
    expect(model.getAttribute('aria-description')).toContain(
      'This Agent reports no selectable models.',
    );
    expect((model as HTMLButtonElement).disabled).toBe(false);
    model.focus();
    fireEvent.click(model);
    expect(document.activeElement).toBe(model);
    expect(props.onModelOpen).toHaveBeenCalled();
  });

  // Stop could be pressed again while the first request was
  // still outstanding, submitting a duplicate command and a duplicate receipt.
  test('disables Stop while a stop request is outstanding and says what is pending', () => {
    const props = renderChatInputArea({
      turnInFlight: true,
      stopPending: true,
    });

    const stop = screen.getByRole('button', {
      name: 'Stop requested — waiting for the engine',
    }) as HTMLButtonElement;
    // It keeps the keyboard, so it is told to be off and takes no press.
    expect(stop.getAttribute('aria-disabled')).toBe('true');

    fireEvent.click(stop);
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  test('offers Stop normally while a turn is in flight and no stop is pending', () => {
    const props = renderChatInputArea({ turnInFlight: true });

    const stop = screen.getByRole('button', {
      name: 'Stop the current turn',
    }) as HTMLButtonElement;
    expect(stop.disabled).toBe(false);

    fireEvent.click(stop);
    expect(props.onCancel).toHaveBeenCalled();
  });

  test.each([false, true])(
    'the Send mode toggle steers with Chat workspace enabled: %s',
    (enabled) => {
      const onQueueFollowUp = vi.fn(async () => {});
      const onSend = vi.fn(async () => {});
      const props = chatInputAreaProps({
        turnInFlight: true,
        busyFollowUp: 'steer',
        onQueueFollowUp,
        onSend,
      });
      render(
        <ChatWorkspacePreviewContext.Provider
          value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled }}
        >
          <ChatInputArea {...props} />
        </ChatWorkspacePreviewContext.Provider>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Send mode: Queue' }));
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
      expect(onSend).toHaveBeenCalledExactlyOnceWith('steer');
      expect(onQueueFollowUp).not.toHaveBeenCalled();
    },
  );

  test.each([
    { input: '', visible: false },
    { input: 'A follow-up', visible: true },
  ])(
    'the desktop Steer/Queue picker takes no room until there is a draft ($visible)',
    ({ input, visible }) => {
      renderChatInputArea({
        input,
        turnInFlight: true,
        busyFollowUp: 'steer',
        onQueueFollowUp: vi.fn(),
      });
      expect(
        Boolean(screen.queryByRole('button', { name: /^Send mode:/ })),
      ).toBe(visible);
      expect(
        screen.getByRole('button', { name: 'Stop the current turn' }),
      ).toBeTruthy();
    },
  );

  test('safe stop-and-send is available through the inline toggle', () => {
    renderChatInputArea({
      turnInFlight: true,
      busyFollowUp: 'steer',
      busySteeringKind: 'safe-stop',
      onQueueFollowUp: vi.fn(),
    });
    fireEvent.click(screen.getByRole('button', { name: /^Send mode:/ }));
    expect(
      screen
        .getByRole('button', { name: 'Send mode: Steer' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(screen.queryByRole('dialog', { name: 'Send mode' })).toBeNull();
  });

  test.each([
    { input: '', hasQuotedContext: false, visible: false },
    { input: 'A follow-up', hasQuotedContext: false, visible: true },
    { input: '', hasQuotedContext: true, visible: true },
  ])(
    'mobile submit controls follow draft readiness while Stop stays available ($visible)',
    ({ input, hasQuotedContext, visible }) => {
      vi.mocked(window.matchMedia).mockImplementation((query: string) => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
        media: query,
        onchange: null,
      }));
      try {
        renderChatInputArea({
          input,
          hasQuotedContext,
          turnInFlight: true,
          onQueueFollowUp: vi.fn(),
        });
        expect(Boolean(screen.queryByRole('button', { name: 'Send' }))).toBe(
          visible,
        );
        expect(
          Boolean(screen.queryByRole('button', { name: /^Send mode:/ })),
        ).toBe(visible);
        expect(
          screen.getByRole('button', { name: 'Stop the current turn' }),
        ).toBeTruthy();
      } finally {
        vi.mocked(window.matchMedia).mockImplementation((query: string) => ({
          matches: false,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
          media: query,
          onchange: null,
        }));
      }
    },
  );

  test('the phone bar keeps one + for message actions while the conversation withholds its own', async () => {
    vi.mocked(window.matchMedia).mockImplementation((query: string) => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      media: query,
      onchange: null,
    }));
    try {
      // A chat that is opening or resolving passes no `secondaryActions`.
      renderChatInputArea({ input: 'draft', secondaryActions: undefined });
      expect(
        (
          screen.getByRole('textbox', {
            name: 'Message',
          }) as HTMLTextAreaElement
        ).placeholder,
      ).toBe('Write a message…');
      expect(
        screen.queryByRole('button', { name: 'More draft options' }),
      ).toBeNull();
      fireEvent.click(
        await screen.findByRole('button', { name: 'Composer actions' }),
      );
      const menu = await screen.findByRole('menu', {
        name: 'Composer actions',
      });
      expect(
        within(menu).getByRole('menuitem', { name: /^Attach files/ }),
      ).toBeTruthy();
      expect(
        within(menu).getByRole('menuitem', { name: 'Saved drafts' }),
      ).toBeTruthy();
      expect(
        within(menu).getByRole('menuitem', { name: 'Clear message' }),
      ).toBeTruthy();
      // Conversation actions stay out until the conversation offers them.
      expect(
        within(menu).queryByRole('menuitem', { name: 'Delegate' }),
      ).toBeNull();
      // The bar's own Attach button is folded into `+`, not shown beside it.
      expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull();

      // The bar's transient hints stay to one line too, so opening a chat
      // does not grow and shrink the empty bar as its hint changes.
      cleanup();
      renderChatInputArea({
        disabled: true,
        loadingConversation: true,
        allowDraftWhileDisabled: true,
      });
      expect(
        (
          screen.getByRole('textbox', {
            name: 'Message',
          }) as HTMLTextAreaElement
        ).placeholder,
      ).toBe('Start typing…');
      cleanup();
      renderChatInputArea({
        disabled: true,
        allowDraftWhileDisabled: true,
        turnInFlight: true,
      });
      expect(
        (
          screen.getByRole('textbox', {
            name: 'Message',
          }) as HTMLTextAreaElement
        ).placeholder,
      ).toBe('Draft a follow-up…');
    } finally {
      vi.mocked(window.matchMedia).mockImplementation((query: string) => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
        media: query,
        onchange: null,
      }));
    }
  });

  test('vertical arrows retain multiline draft editing instead of recalling message history', () => {
    const props = renderChatInputArea({ input: 'first line\nsecond line' });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowUp' });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowDown' });
    expect(props.onHistoryUp).not.toHaveBeenCalled();
    expect(props.onHistoryDown).not.toHaveBeenCalled();
  });

  test('automatic Return behavior uses touch input policy rather than narrow desktop width', () => {
    vi.mocked(window.matchMedia).mockImplementation((query: string) => ({
      matches: query === '(pointer: coarse)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      media: query,
      onchange: null,
    }));
    try {
      const props = renderChatInputArea();
      fireEvent.keyDown(screen.getByRole('textbox'), {
        key: 'Enter',
        code: 'Enter',
      });
      expect(props.onSend).not.toHaveBeenCalled();
      fireEvent.keyDown(screen.getByRole('textbox'), {
        key: 'Enter',
        ctrlKey: true,
      });
      expect(props.onSend).toHaveBeenCalledOnce();
    } finally {
      vi.mocked(window.matchMedia).mockImplementation((query: string) => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
        media: query,
        onchange: null,
      }));
    }
  });

  test('opens the model picker when model selection is available', () => {
    const props = renderChatInputArea();

    fireEvent.click(screen.getByRole('button', { name: /^Agent & model:/ }));

    expect(props.onModelOpen).toHaveBeenCalled();
    expect(props.onInputChange).not.toHaveBeenCalled();
  });

  test('one model trigger carries the agent and model and opens by keyboard activation', () => {
    const props = renderChatInputArea({
      agentLabel: 'Codex reviewer',
      currentModel: 'claude-sonnet',
    });
    const chip = screen.getByRole('button', {
      name: 'Agent & model: Codex reviewer, Claude Sonnet',
    });
    expect(chip.querySelector('.agent-model-trigger__model')?.textContent).toBe(
      'Claude Sonnet',
    );
    expect(chip.getAttribute('aria-haspopup')).toBe('dialog');
    chip.focus();
    fireEvent.click(chip, { detail: 0 });
    expect(props.onModelOpen).toHaveBeenCalledOnce();
  });

  test('opens offline with no cached catalog and explains that models are unavailable', async () => {
    function OfflineComposer() {
      const [modelQuery, setModelQuery] = useState<string | null>(null);
      return (
        <ChatInputArea
          {...renderProps({
            availableModels: [],
            canModelSelect: true,
            // Offline-no-cache: nothing has been confirmed live this
            // session, so the viewmodel derives unconfirmed/stale — the
            // discriminator between "unreachable" and "engine reported
            // no selectable models" (a REACHABLE engine's honest zero).
            modelsStale: true,
            modelQuery,
            onModelOpen: () => setModelQuery(''),
          })}
        />
      );
    }

    render(<OfflineComposer />);
    fireEvent.click(screen.getByRole('button', { name: /^Agent & model:/ }));

    const picker = within(
      await screen.findByRole('dialog', {
        name: 'Agent & model',
      }),
    );
    expect(
      await picker.findByText(
        'Models unavailable while this Station is unreachable',
      ),
    ).toBeTruthy();
  });

  test('marks hydrated last-known models stale while keeping them selectable', async () => {
    const onModelSelect = vi.fn();
    renderChatInputArea({
      modelQuery: '',
      modelsStale: true,
      onModelSelect,
    });
    await vi.dynamicImportSettled();

    expect(
      await screen.findByText('Model data could not be refreshed', undefined, {
        timeout: 5_000,
      }),
    ).toBeTruthy();
    expect(
      screen.getByText('Existing models, if shown, may be out of date.'),
    ).toBeTruthy();
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Models' })).getByRole(
        'button',
        { name: /^Claude Sonnet/ },
      ),
    );
    expect(onModelSelect).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'claude-sonnet' }),
      true,
    );
  }, 7_500);

  test('/model offers only the selected coding app’s models', async () => {
    renderChatInputArea({
      input: '/model ',
      modelQuery: '',
      modelAgentSlug: 'codex',
      modelAgents: () => [
        {
          slug: 'codex',
          name: 'Codex',
          engineDefault: true,
          models: [{ id: 'gpt', name: 'GPT-5' }],
        },
        {
          slug: 'claude',
          name: 'Claude Code',
          engineDefault: true,
          models: [{ id: 'sonnet', name: 'Sonnet' }],
        },
      ],
    });
    const list = within(await screen.findByRole('listbox'));
    expect(list.getByRole('option', { name: /GPT-5/ })).toBeTruthy();
    expect(list.queryByRole('option', { name: /Sonnet/ })).toBeNull();
  });

  test('renders the direct picker without replacing the draft with /model', async () => {
    renderChatInputArea({
      modelQuery: '',
      input: 'keep this draft',
      agentConnectionId: 'claude',
      modelRuntimeOptions: { effort: 'high' },
      availableModels: [
        {
          id: 'claude-sonnet',
          name: 'Claude Sonnet',
          capabilities: {
            supportsEffort: true,
            supportedEffortLevels: ['low', 'medium', 'high'],
          },
        },
      ],
    });

    expect(await loadedPicker()).toBeTruthy();
    // #4403: the popover is the one dialog; the picker inside is not another.
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(
      (screen.getByPlaceholderText(/Write a message/) as HTMLTextAreaElement)
        .value,
    ).toBe('keep this draft');
    expect(screen.getByRole('group', { name: 'Effort' })).toBeTruthy();
  });

  test('#1291 anchors the model popover from the start (left) edge, matching its left-edge trigger', async () => {
    renderChatInputArea({ modelQuery: '' });

    // The model chip sits at the left edge of the composer meta rail, like
    // ComposerActionsMenu and ComposerModeSheet — it must anchor with
    // `--start`, not `--end`, or the clamp saturates and pins the panel to
    // the far left of the viewport (archive#1291).
    const overlay = (await loadedPicker()).closest(
      '.responsive-surface-overlay',
    );
    expect(overlay?.className).toContain('composer-popover-overlay--start');
    expect(overlay?.className).not.toContain('composer-popover-overlay--end');
  });

  test('the accessible name carries the active model + connection, not just the control role', () => {
    renderChatInputArea({
      modelProviderLabel: 'OpenCode',
      agentDefaultModel: 'opencode/big-pickle',
      availableModels: [{ id: 'opencode/big-pickle', name: 'Big Pickle' }],
    });

    // Assistive tech reaching this control by role must be able to tell
    // which model/connection is active from the accessible name alone
    // (docs/design/chat-composer.md §3.3) — the visible identity spans are
    // aria-hidden, so the name has to carry the selection itself.
    const modelButton = screen.getByRole('button', {
      name: /^Agent & model:.*OpenCode.*Big Pickle/,
    });
    expect(modelButton.getAttribute('aria-label')).toContain('OpenCode');
    expect(modelButton.getAttribute('aria-label')).toContain('Big Pickle');
    expect(
      modelButton.querySelector('.agent-model-trigger__model')?.textContent,
    ).toBe('Big Pickle');
    expect(modelButton.querySelector('.chat-input__chip-caption')).toBeNull();
    // The source moved from a second visible line into the accessible description:
    // that subline is what made this pill two rows tall on a phone, and the
    // override state stays visible via the pill's own variant class.
    expect(modelButton.getAttribute('aria-description')).toContain(
      'agent default',
    );
  });

  // #1536 B5: the pill is an identity surface. The engine catalog publishes
  // its default alias as "Default (recommended)" — right on an option, and on
  // this pill it told the owner nothing while the dock header, Home and the
  // sidebar named the same session something else.
  test('names the engine default "Default", keeping the catalog option copy in the accessible description', () => {
    renderChatInputArea({
      modelProviderLabel: 'Claude Code',
      currentModel: 'default',
      agentDefaultModel: 'default',
      availableModels: [{ id: 'default', name: 'Default (recommended)' }],
    });

    const modelButton = screen.getByRole('button', {
      name: /^Agent & model:/,
    });
    expect(modelButton.textContent).toContain('Default');
    expect(modelButton.textContent).not.toContain('recommended');
    // Nothing is lost: the catalog's own option name still reaches assistive
    // tech through the accessible description.
    expect(modelButton.getAttribute('aria-description')).toContain(
      'Default (recommended)',
    );
  });

  test('names the Agent, model and effort once in board order', () => {
    renderChatInputArea({
      agentLabel: 'Claude Code',
      executionEngineLabel: 'Anthropic',
      modelProviderLabel: 'Claude Code',
      currentModel: 'opus',
      availableModels: [
        {
          id: 'opus',
          name: 'Opus 5.5',
          capabilities: {
            supportsEffort: true,
            supportedEffortLevels: ['high'],
          },
        },
      ],
      modelRuntimeOptions: { effort: 'high' },
    });
    expect(
      screen.getByRole('button', {
        name: 'Agent & model: Claude Code, Opus 5.5, high effort',
      }),
    ).toBeTruthy();
  });

  test('shows the concrete model an engine default resolved to', () => {
    renderChatInputArea({
      currentModel: 'default',
      agentDefaultModel: 'default',
      availableModels: [
        {
          id: 'default',
          name: 'Default (recommended)',
          resolvedModel: 'claude-opus-5',
        },
        { id: 'claude-opus-5', name: 'Opus 5', originalId: 'claude-opus-5' },
      ],
    });

    const modelButton = screen.getByRole('button', {
      name: /^Agent & model:/,
    });
    expect(modelButton.textContent).toContain('Opus 5');
  });

  test('offers the model and effort picker without exposing unknown telemetry or "runtime" vocabulary', () => {
    renderChatInputArea({
      agentDefaultModel: undefined,
      availableModels: [],
      currentModel: undefined,
    });

    const modelButton = screen.getByRole('button', { name: 'Agent & model' });
    // The phone-width pill keeps a short word; the name keeps the full one.
    expect(
      modelButton.querySelector('.agent-model-trigger__model')?.textContent,
    ).toBe('Model not reported');
    expect(modelButton.getAttribute('aria-label')).toBe('Agent & model');
    expect(screen.queryByText('unknown')).toBeNull();
    expect(screen.queryByText('Default Model')).toBeNull();
  });

  test('replaces the "runtime" source with glossary vocabulary', () => {
    renderChatInputArea({
      currentModel: 'opencode/big-pickle',
      currentModelSource: 'runtime',
      availableModels: [{ id: 'opencode/big-pickle', name: 'Big Pickle' }],
    });

    // The source is exposed through the accessible description rather than a
    // second visible line, but it still goes through modelSourceLabel — so
    // this remains a real guard against the internal "runtime" vocabulary
    // leaking to users (docs/design/chat-composer.md §2).
    const modelButton = screen.getByRole('button', {
      name: /^Agent & model:/,
    });
    const accessibleName = modelButton.getAttribute('aria-label') ?? '';
    expect(modelButton.textContent).not.toContain('runtime');
    expect(accessibleName).not.toContain('runtime');
    expect(modelButton.getAttribute('aria-description')).toContain(
      'reported by app',
    );
  });

  test('offers a session-only reset when an override is active', async () => {
    const onModelReset = vi.fn();
    renderChatInputArea({
      modelQuery: '',
      currentModel: 'override-model',
      currentModelSource: 'session override',
      onModelReset,
    });

    fireEvent.click(
      await screen.findByRole('button', { name: 'Use default model' }),
    );
    expect(onModelReset).toHaveBeenCalledOnce();
  });

  test('offers the reset for an override its source does not flag, such as the same model on another provider', async () => {
    const onModelReset = vi.fn();
    renderChatInputArea({
      modelQuery: '',
      currentModel: 'shared-model',
      currentModelSource: 'agent default',
      currentProviderId: 'bedrock-prod',
      onModelReset,
    });

    fireEvent.click(
      await screen.findByRole('button', { name: 'Use default model' }),
    );
    expect(onModelReset).toHaveBeenCalledOnce();
  });

  test('a reset waiting on the turn stays in place, unavailable, with its reason', async () => {
    const onModelReset = vi.fn();
    renderChatInputArea({
      modelQuery: '',
      currentModel: 'override-model',
      currentModelSource: 'session override',
      onModelReset,
      modelResetDisabledReason: 'Wait for the current turn to finish.',
    });

    const reset = await screen.findByRole('button', {
      name: 'Use default model',
    });
    expect((reset as HTMLButtonElement).disabled).toBe(true);
    expect(
      screen.getByText('Wait for the current turn to finish.'),
    ).toBeTruthy();
    fireEvent.click(reset);
    expect(onModelReset).not.toHaveBeenCalled();
  });

  test('a reset the conversation cannot take is not offered as a chip', () => {
    renderChatInputArea({
      modelQuery: '',
      currentModel: 'override-model',
      currentModelSource: 'session override',
      onModelReset: vi.fn(),
      modelResetDisabledReason:
        'This conversation can’t change its engine right now.',
      modelResetOffered: false,
    });

    // The picker's own reset states the reason as text
    // (SessionModelPicker "a refused reset is disabled and states why").
    expect(screen.queryByRole('button', { name: 'Use default model' })).toBe(
      null,
    );
  });

  test.each([
    ['project default', 'Use project default'],
    // 'unknown' has no user-facing label; the reset never reads a bare "Use".
    ['unknown', 'Use default model'],
  ] as const)(
    'names a %s reset after the default it restores',
    async (source, name) => {
      renderChatInputArea({
        modelQuery: '',
        currentModel: 'override-model',
        currentModelSource: 'session override',
        defaultModelSource: source,
        onModelReset: vi.fn(),
      });
      expect(await screen.findByRole('button', { name })).toBeTruthy();
    },
  );

  test('adds a pasted screenshot without changing the typed draft', async () => {
    const selectAttachmentFiles = vi.fn(async () => {});
    const onInputChange = vi.fn();
    renderChatInputArea({ selectAttachmentFiles, onInputChange });
    const textarea = screen.getByRole('textbox');

    fireEvent.paste(textarea, {
      clipboardData: {
        files: [new File(['abc'], 'screen.png', { type: 'image/png' })],
      },
    });

    await waitFor(() => expect(selectAttachmentFiles).toHaveBeenCalledOnce());
    expect(selectAttachmentFiles).toHaveBeenCalledWith([
      expect.objectContaining({ name: 'screen.png' }),
    ]);
    expect(onInputChange).not.toHaveBeenCalled();
  });

  test('leaves file drop to the full chat pane owner', () => {
    const selectAttachmentFiles = vi.fn(async () => {});
    renderChatInputArea({ selectAttachmentFiles });
    const composer = screen.getByRole('group', {
      name: 'Message composer',
    });

    const notPrevented = fireEvent.drop(composer, {
      dataTransfer: {
        files: [new File(['abc'], 'dropped.png', { type: 'image/png' })],
      },
    });

    expect(notPrevented).toBe(true);
    expect(selectAttachmentFiles).not.toHaveBeenCalled();
  });

  test('clear input is an explicit non-submit button and preserves its action', () => {
    const onClearInput = vi.fn();
    renderChatInputArea({ onClearInput });
    const clear = screen.getByRole('button', { name: 'Clear message' });

    expect(clear.getAttribute('type')).toBe('button');
    fireEvent.click(clear);
    expect(onClearInput).toHaveBeenCalledOnce();
  });

  test('adds a pasted image exposed only through clipboardData.items (getAsFile path)', async () => {
    const selectAttachmentFiles = vi.fn(async () => {});
    const onInputChange = vi.fn();
    renderChatInputArea({ selectAttachmentFiles, onInputChange });
    const textarea = screen.getByRole('textbox');

    const image = new File(['abc'], 'pasted.png', { type: 'image/png' });
    // Safari / native webviews expose a pasted screenshot only on `items`
    // (kind: 'file' + getAsFile), leaving `files` empty. Copying an image from
    // a web page also carries an accompanying kind: 'string' text entry that
    // must not leak into the textarea.
    const notPrevented = fireEvent.paste(textarea, {
      clipboardData: {
        items: [
          { kind: 'string', type: 'text/plain', getAsFile: () => null },
          { kind: 'file', type: 'image/png', getAsFile: () => image },
        ],
        files: [],
      },
    });

    // fireEvent returns false when a handler called preventDefault.
    expect(notPrevented).toBe(false);
    await waitFor(() => expect(selectAttachmentFiles).toHaveBeenCalledOnce());
    expect(selectAttachmentFiles).toHaveBeenCalledWith([
      expect.objectContaining({ name: 'pasted.png' }),
    ]);
    expect(onInputChange).not.toHaveBeenCalled();
  });

  // archive#3344.
  test('a pasted image is visible in the composer, with a remove affordance', async () => {
    const onRemoveAttachment = vi.fn();
    renderChatInputArea({
      onRemoveAttachment,
      attachments: [
        {
          id: 'att-1',
          name: 'screen.png',
          type: 'image/png',
          size: 3,
          data: 'data:image/png;base64,YWJj',
          preview: 'data:image/png;base64,YWJj',
        },
      ],
    });

    // The paperclip popover is mocked out in this file, so anything found
    // here is the composer's own strip, not the menu behind a click.
    const strip = await screen.findByRole('list', { name: 'Attached files' });
    const thumbnail = within(strip).getByRole('img', { name: 'screen.png' });
    expect(thumbnail.getAttribute('src')).toBe('data:image/png;base64,YWJj');

    fireEvent.click(
      within(strip).getByRole('button', { name: 'Remove screen.png' }),
    );
    expect(onRemoveAttachment).toHaveBeenCalledWith('att-1');
  });

  // a single-attachment fixture cannot tell "removes the one
  // I clicked" from "removes whatever is first". Two attachments, and the
  // second one's button, is what gives the assertion power.
  test('removing one chip removes that attachment, not its neighbour', async () => {
    const onRemoveAttachment = vi.fn();
    renderChatInputArea({
      onRemoveAttachment,
      attachments: [
        {
          id: 'att-first',
          name: 'first.png',
          type: 'image/png',
          size: 3,
          data: 'data:image/png;base64,YWJj',
          preview: 'data:image/png;base64,YWJj',
        },
        {
          id: 'att-second',
          name: 'second.png',
          type: 'image/png',
          size: 3,
          data: 'data:image/png;base64,ZGVm',
          preview: 'data:image/png;base64,ZGVm',
        },
      ],
    });

    const strip = await screen.findByRole('list', { name: 'Attached files' });
    expect(within(strip).getAllByRole('listitem')).toHaveLength(2);

    fireEvent.click(
      within(strip).getByRole('button', { name: 'Remove second.png' }),
    );
    expect(onRemoveAttachment).toHaveBeenCalledTimes(1);
    expect(onRemoveAttachment).toHaveBeenCalledWith('att-second');
  });

  test('shows a refused document with its reason until the file is dismissed', async () => {
    const onAddAttachments = vi.fn();

    render(
      <ReplyComposerWithDocumentRefusal onAddAttachments={onAddAttachments} />,
    );
    const file = new File(['Meeting notes'], 'notes.txt', {
      type: 'text/plain',
    });
    fireEvent.paste(screen.getByRole('textbox', { name: 'Message' }), {
      clipboardData: { files: [file] },
    });

    const list = await screen.findByRole('list', {
      name: 'Attachment selections',
    });
    expect(within(list).getByText('notes.txt')).toBeTruthy();
    expect(within(list).getByText('Not attached')).toBeTruthy();
    const reason = 'This agent does not support document attachments.';
    expect(screen.getByText(reason).closest('[role="status"]')).toBeTruthy();
    expect(onAddAttachments).not.toHaveBeenCalled();

    fireEvent.click(
      within(list).getByRole('button', { name: 'Remove notes.txt' }),
    );
    expect(screen.queryByText('notes.txt')).toBeNull();
    expect(screen.queryByText(reason)).toBeNull();
  });

  test('nothing is rendered for the strip when there are no attachments', () => {
    renderChatInputArea({ attachments: [] });
    expect(screen.queryByRole('list', { name: 'Attached files' })).toBeNull();
  });

  // The refusal copy is the caller's `attachmentError`; deciding to refuse is
  // `selectAttachmentFiles`'s job, not this component's.
  test('forwards an image paste to the attachment owner and shows the refusal it reports', async () => {
    const selectAttachmentFiles = vi.fn(async () => {});
    renderChatInputArea({
      selectAttachmentFiles,
      modelSupportsAttachments: false,
      fileAttachmentsSupported: false,
      attachmentError:
        'Muse Code runs a text-only prompt and cannot see images.',
    });
    const textarea = screen.getByRole('textbox');

    fireEvent.paste(textarea, {
      clipboardData: {
        items: [
          {
            kind: 'file',
            type: 'image/png',
            getAsFile: () =>
              new File(['abc'], 'screen.png', { type: 'image/png' }),
          },
        ],
        files: [],
      },
    });

    expect(
      screen.getByText(
        'Muse Code runs a text-only prompt and cannot see images.',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(selectAttachmentFiles).toHaveBeenCalledOnce());
    expect(screen.queryByRole('list', { name: 'Attached files' })).toBeNull();
  });

  test('does not intercept a plain-text paste', () => {
    const selectAttachmentFiles = vi.fn(async () => {});
    const onInputChange = vi.fn();
    renderChatInputArea({ selectAttachmentFiles, onInputChange });
    const textarea = screen.getByRole('textbox');

    const notPrevented = fireEvent.paste(textarea, {
      clipboardData: {
        items: [{ kind: 'string', type: 'text/plain', getAsFile: () => null }],
        files: [],
      },
    });

    // No file item present → default paste proceeds and the pipeline is idle.
    expect(notPrevented).toBe(true);
    expect(selectAttachmentFiles).not.toHaveBeenCalled();
    expect(onInputChange).not.toHaveBeenCalled();
  });

  test('#727 review round 3, item 2 (MEDIUM): a session switch resets the approval-mode chip pending confirm state instead of leaking it onto the new session', async () => {
    const onApprovalModeChange = vi.fn();
    const { rerender } = render(
      <ChatInputArea
        {...renderProps({
          modelQuery: '',
          sessionId: 'session-a',
          executionMode: 'external',
          agentConnectionId: 'codex',
          approvalModeOverride: { mode: 'ask', pending: false },
          onApprovalModeChange,
        })}
      />,
    );

    // Start an escalation on session A — opens the mode sheet and picks full
    // access, which must land on the confirm step rather than applying.
    fireEvent.click(
      await screen.findByRole('button', { name: /^Approval mode:/ }),
    );
    // The mode sheet is lazy-loaded; wait for it rather than the Suspense null.
    await screen.findByRole('radiogroup', { name: 'Approval mode' });
    fireEvent.click(screen.getByRole('radio', { name: /^Full access/ }));
    expect(
      screen.getByRole('button', { name: 'Enable full access' }),
    ).toBeTruthy();
    expect(onApprovalModeChange).not.toHaveBeenCalled();

    // The user switches to a different session before confirming.
    rerender(
      <ChatInputArea
        {...renderProps({
          modelQuery: '',
          sessionId: 'session-b',
          executionMode: 'external',
          agentConnectionId: 'codex',
          approvalModeOverride: { mode: 'ask', pending: false },
          onApprovalModeChange,
        })}
      />,
    );

    // Session B must not inherit session A's pending confirm — the sheet (and
    // its confirm step) is gone, the chip is back to showing session B's own
    // state, and the escalation was never applied to either session.
    expect(
      screen.queryByRole('button', { name: 'Enable full access' }),
    ).toBeNull();
    expect(
      await screen.findByRole('button', {
        name: /^Approval mode: Ask first\./,
      }),
    ).toBeTruthy();
    expect(onApprovalModeChange).not.toHaveBeenCalled();
  });

  test('station#1945: advertised ACP modes get their own picker, and an engine that decides offers no approval mode beside it', async () => {
    const onAcpSessionModeChange = vi.fn();
    const onApprovalModeChange = vi.fn();
    renderChatInputArea({
      modelQuery: '',
      executionMode: 'external',
      agentConnectionId: 'kiro',
      acpApproval: { control: 'engine', engineId: null, engineName: 'Kiro' },
      acpSessionModes: [
        { id: 'build', name: 'Build' },
        { id: 'plan', name: 'Plan', description: 'Read-only planning' },
      ],
      acpCurrentModeId: 'build',
      onAcpSessionModeChange,
      onApprovalModeChange,
    });

    await screen.findByRole('radiogroup', { name: 'Session mode' });
    expect(
      screen.queryByRole('button', { name: /^Approval mode:/ }),
    ).toBeNull();

    await screen.findByRole('radiogroup', { name: 'Session mode' });
    fireEvent.click(screen.getByRole('radio', { name: /Plan/ }));
    expect(onAcpSessionModeChange).toHaveBeenCalledWith('plan');
    expect(onApprovalModeChange).not.toHaveBeenCalled();
  });

  test('station#1945: an ACP chat with no advertised modes does not invent a session-mode picker', async () => {
    renderChatInputArea({
      modelQuery: '',
      executionMode: 'external',
      agentConnectionId: 'kiro',
      acpApproval: { control: 'engine', engineId: null, engineName: 'Kiro' },
      acpSessionModes: [],
      onAcpSessionModeChange: vi.fn(),
    });
    expect(screen.queryByRole('button', { name: /^Session mode:/ })).toBeNull();
    // #3290 supersedes station#1933's omission: an engine that decides for
    // itself shows who decides, and still offers no approval mode.
    expect(
      screen.queryByRole('button', { name: /^Approval mode:/ }),
    ).toBeNull();
    expect(
      await screen.findByText(/decides which of its actions ask/),
    ).toBeTruthy();
  });

  describe('#3290: who decides which ACP actions ask', () => {
    test('OpenCode, governed by Station, offers the approval modes beside its build/plan Mode', async () => {
      const onApprovalModeChange = vi.fn();
      renderChatInputArea({
        modelQuery: '',
        executionMode: 'external',
        agentConnectionId: 'my-opencode',
        acpApproval: {
          control: 'station',
          engineId: 'opencode',
          engineName: 'OpenCode',
        },
        acpSessionModes: [
          { id: 'build', name: 'build' },
          { id: 'plan', name: 'plan' },
        ],
        acpCurrentModeId: 'build',
        onAcpSessionModeChange: vi.fn(),
        lastAppliedApprovalMode: 'ask',
        onApprovalModeChange,
      });
      expect(
        await screen.findByRole('radiogroup', { name: 'Session mode' }),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: /^Approval: Set by engine/ }),
      ).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: /^Approval mode:/ }));
      await screen.findByRole('radiogroup', { name: 'Approval mode' });
      // The copy says what Station makes OpenCode do.
      expect(
        screen.getByText(/Asks before shell commands, file edits, web access/),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('radio', { name: /^Auto/ }));
      expect(onApprovalModeChange).toHaveBeenCalledWith('auto');
    });

    test('OpenCode at Default says its own settings decide until Station takes over, then Ask first', async () => {
      const props = {
        executionMode: 'external',
        agentConnectionId: 'my-opencode',
        acpApproval: {
          control: 'station' as const,
          engineId: 'opencode',
          engineName: 'OpenCode',
        },
        acpSessionModes: [],
        onApprovalModeChange: vi.fn(),
      };
      renderChatInputArea({ ...props, modelQuery: '' });
      const chip = await screen.findByRole('button', {
        name: /^Approval mode:/,
      });
      expect(chip.getAttribute('aria-label')).toMatch(
        /Default — OpenCode's own settings/,
      );
      fireEvent.click(chip);
      await screen.findByRole('radiogroup', { name: 'Approval mode' });
      expect(
        screen.getByText(
          /Uses OpenCode's own permission settings until you pick/,
        ),
      ).toBeTruthy();
      cleanup();

      renderChatInputArea({
        ...props,
        modelQuery: '',
        lastAppliedApprovalMode: 'ask',
      });
      expect(
        screen
          .getByRole('button', { name: /^Approval mode:/ })
          .getAttribute('aria-label'),
      ).toMatch(/^Approval mode: Ask — Ask first/);
    });

    test('a pick OpenCode could not be switched to is shown as not applied, never as the pick', async () => {
      renderChatInputArea({
        modelQuery: '',
        executionMode: 'external',
        agentConnectionId: 'my-opencode',
        acpApproval: {
          control: 'station' as const,
          engineId: 'opencode',
          engineName: 'OpenCode',
        },
        acpSessionModes: [],
        approvalModeOverride: { mode: 'ask', state: 'not-applied' },
        onApprovalModeChange: vi.fn(),
      });
      const chip = await screen.findByRole('button', {
        name: /^Approval mode:/,
      });
      // Visibly not the "Default" a takeover shows (finding 7).
      expect(chip.textContent).toContain('Own settings');
      expect(chip.textContent).not.toContain('Default');
      expect(chip.textContent).not.toContain('Ask');
      expect(chip.getAttribute('aria-label')).toMatch(
        /Own settings — OpenCode's own settings — Ask first was not applied/,
      );
    });

    test('the Mode picker offers only build and plan once Station governs OpenCode, and every agent before', async () => {
      const modes = [
        { id: 'build', name: 'build' },
        { id: 'plan', name: 'plan' },
        { id: 'helper', name: 'helper' },
      ];
      const props = {
        executionMode: 'external',
        agentConnectionId: 'my-opencode',
        acpApproval: {
          control: 'station' as const,
          engineId: 'opencode',
          engineName: 'OpenCode',
        },
        acpSessionModes: modes,
        acpCurrentModeId: 'build',
        onAcpSessionModeChange: vi.fn(),
        onApprovalModeChange: vi.fn(),
      };
      const optionsFor = async () => {
        await screen.findByRole('radiogroup', { name: 'Session mode' });
        return screen
          .getAllByRole('radio')
          .map((radio) => radio.getAttribute('value'));
      };
      // On OpenCode's own settings: the user's agents are offered.
      renderChatInputArea({ ...props, modelQuery: '' });
      expect(await optionsFor()).toEqual(['build', 'plan', 'helper']);
      cleanup();
      // Station runs a mode on it: only what it governs.
      renderChatInputArea({
        ...props,
        modelQuery: '',
        lastAppliedApprovalMode: 'ask',
      });
      expect(await optionsFor()).toEqual(['build', 'plan']);
    });

    test('an engine-owned approval mode is explained in the footer', async () => {
      renderChatInputArea({
        modelQuery: '',
        executionMode: 'external',
        agentConnectionId: 'kiro',
        acpApproval: { control: 'engine', engineId: null, engineName: 'Kiro' },
      });
      expect(
        await screen.findByText(
          'Kiro decides which of its actions ask before they run.',
        ),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: /^Approval mode:/ }),
      ).toBeNull();
    });

    test('a connection merely named opencode that decides for itself gets the disclosure, not the modes', async () => {
      renderChatInputArea({
        modelQuery: '',
        executionMode: 'external',
        agentConnectionId: 'opencode',
        acpApproval: { control: 'engine', engineId: null },
        acpSessionModes: [],
      });
      expect(
        screen.queryByRole('button', { name: /^Approval mode:/ }),
      ).toBeNull();
      expect(
        await screen.findByText(/decides which of its actions ask/),
      ).toBeTruthy();
    });
  });

  describe('prompt size guard (station#2807)', () => {
    test('reports the exact overage, disables send, and never clears the draft itself', () => {
      const onSend = vi.fn(async () => {});
      const onInputChange = vi.fn();
      const onClearInput = vi.fn();
      const overBy = 2431;
      renderChatInputArea({
        input: 'x'.repeat(CHAT_INPUT_MAX_CHARS + overBy),
        onSend,
        onInputChange,
        onClearInput,
      });

      // The guard itself touches nothing: the draft renders untruncated and
      // no spontaneous clear/rewrite fires on mount (a guard that auto-cleared
      // would call one of these).
      const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
      expect(textarea.value).toHaveLength(CHAT_INPUT_MAX_CHARS + overBy);
      expect(onInputChange).not.toHaveBeenCalled();
      expect(onClearInput).not.toHaveBeenCalled();

      // Exact, actionable overage — not a generic "too long".
      expect(screen.getByRole('alert').textContent).toContain(
        '2,431 characters over the limit',
      );

      // Send is disabled and Enter cannot send either.
      expect(
        (screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
      fireEvent.keyDown(textarea, { key: 'Enter' });
      expect(onSend).not.toHaveBeenCalled();

      // The one path that can clear the draft stays the user's explicit ×
      // click — available while over-limit, and not hijacked by the guard.
      fireEvent.click(screen.getByRole('button', { name: 'Clear message' }));
      expect(onClearInput).toHaveBeenCalledOnce();
      expect(onInputChange).not.toHaveBeenCalled();
    });

    test('sends normally at exactly the shared limit constant', () => {
      // The composer's boundary derives from the same exported
      // CHAT_INPUT_MAX_CHARS the server bounds are pinned against (see the
      // chatSchema shape tests and
      // orchestration/__tests__/orchestration-chat-input-limits.test.ts —
      // the seam this composer actually posts to). A hardcoded composer
      // number goes red here or there.
      const onSend = vi.fn(async () => {});
      renderChatInputArea({
        input: 'x'.repeat(CHAT_INPUT_MAX_CHARS),
        onSend,
      });

      expect(screen.queryByRole('alert')).toBeNull();
      expect(
        (screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
      expect(onSend).toHaveBeenCalledTimes(1);
    });

    test('says it on the box when the device has no room for the text', () => {
      const { rerender } = render(
        <ChatInputArea {...renderProps({ input: 'x', textHasNoRoom: true })} />,
      );
      expect(screen.getByText(/A reload would lose this text/)).toBeTruthy();
      rerender(<ChatInputArea {...renderProps({ input: 'x' })} />);
      expect(screen.queryByText(/A reload would lose/)).toBeNull();
    });

    test('send re-enables once the draft is trimmed back under the limit', () => {
      const { rerender } = render(
        <ChatInputArea
          {...renderProps({ input: 'x'.repeat(CHAT_INPUT_MAX_CHARS + 1) })}
        />,
      );
      expect(
        (screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);

      rerender(
        <ChatInputArea
          {...renderProps({ input: 'x'.repeat(CHAT_INPUT_MAX_CHARS - 1) })}
        />,
      );
      expect(
        (screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });
});

/** Reports one client rect for every element: rendered, as jsdom's are not. */
function stubRenderedElements() {
  return vi
    .spyOn(Element.prototype, 'getClientRects')
    .mockImplementation(
      () => [new DOMRect(0, 0, 1, 1)] as unknown as DOMRectList,
    );
}

function renderProps(overrides: Record<string, unknown> = {}) {
  return {
    agentSlug: 'station',
    conversationId: undefined,
    messageCount: 0,
    input: 'hello',
    attachments: [],
    textareaRef: { current: null },
    disabled: false,
    turnInFlight: false,
    modelSupportsAttachments: true,
    fontSize: 14,
    dockHeight: 600,
    apiBase: 'http://localhost:3242',
    currentModel: undefined,
    canModelSelect: true,
    agentDefaultModel: 'claude-sonnet',
    availableModels: [{ id: 'claude-sonnet', name: 'Claude Sonnet' }],
    modelQuery: null,
    commandQuery: null,
    slashCommands: [],
    onInputChange: vi.fn(),
    onSend: vi.fn(async () => {}),
    onCancel: vi.fn(),
    onClearInput: vi.fn(),
    selectAttachmentFiles: vi.fn(async () => {}),
    attachmentError: null,
    onRemoveAttachment: vi.fn(),
    onAttachUnavailable: vi.fn(),
    onClearAttachments: vi.fn(),
    onModelSelect: vi.fn(),
    onModelReset: vi.fn(),
    onModelClose: vi.fn(),
    onModelOpen: vi.fn(),
    onModelRuntimeOptionChange: vi.fn(),
    onApprovalModeChange: vi.fn(),
    onCommandSelect: vi.fn(async () => {}),
    onCommandClose: vi.fn(),
    onHistoryUp: vi.fn(),
    onHistoryDown: vi.fn(),
    onShowStats: vi.fn(),
    updateFromInput: vi.fn(),
    closeAll: vi.fn(),
    ...overrides,
  } as React.ComponentProps<typeof ChatInputArea>;
}

describe('ChatInputArea dock reservation', () => {
  // jsdom renders no boxes, so every element reports no client rects, which
  // is how a composer hidden behind a phone's Inbox looks. These tests are
  // about a composer on screen.
  let shown: ReturnType<typeof stubRenderedElements>;
  beforeEach(() => {
    shown = stubRenderedElements();
  });
  afterEach(() => shown.mockRestore());

  test('sizes a visible draft once on mount and again when the text changes', () => {
    const mirrors = new Set<HTMLTextAreaElement>();
    const measuredValues: string[] = [];
    const height = vi
      .spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        if (!(this instanceof HTMLTextAreaElement)) return 0;
        mirrors.add(this);
        measuredValues.push(this.value);
        return this.value.includes('\n') ? 76 : 42;
      });
    try {
      const props = chatInputAreaProps();
      const view = render(<ChatInputArea {...props} />);
      const field = screen.getByRole<HTMLTextAreaElement>('textbox', {
        name: 'Message',
      });
      expect(field.style.height).toBe('42px');
      expect(measuredValues).toEqual(['hello']);
      view.rerender(<ChatInputArea {...props} input={'first\nsecond'} />);
      expect(field.style.height).toBe('76px');
      expect(measuredValues).toEqual(['hello', 'first\nsecond']);
      // One measuring twin for the draft's lifetime, never the draft itself.
      expect(mirrors.size).toBe(1);
      expect(mirrors.has(field)).toBe(false);
    } finally {
      height.mockRestore();
    }
  });

  test('measures each keystroke without inserting or removing an element', () => {
    // Every element insertion or removal schedules a `:has()` invalidation on
    // each affected ancestor up to the root, a document-wide style pass. A
    // per-key measuring clone cost two of those on every keystroke.
    const height = vi
      .spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        if (!(this instanceof HTMLTextAreaElement)) return 0;
        return this.value.length > 8 ? 76 : 42;
      });
    try {
      const props = chatInputAreaProps();
      const view = render(<ChatInputArea {...props} input="a" />);
      const field = screen.getByRole<HTMLTextAreaElement>('textbox', {
        name: 'Message',
      });
      const fieldset = field.parentElement as HTMLElement;
      const changed: Node[] = [];
      const observer = new MutationObserver((records) => {
        for (const record of records)
          changed.push(...record.addedNodes, ...record.removedNodes);
      });
      observer.observe(fieldset, { childList: true });
      for (const input of ['ab', 'a wrapping draft', 'c', '']) {
        view.rerender(<ChatInputArea {...props} input={input} />);
        expect(field.style.height).toBe(input.length > 8 ? '76px' : '42px');
      }
      changed.push(
        ...observer
          .takeRecords()
          .flatMap((record) => [...record.addedNodes, ...record.removedNodes]),
      );
      observer.disconnect();
      expect(changed).toEqual([]);
      // No second textarea for document selectors or assistive technology.
      expect(fieldset.querySelectorAll('textarea')).toHaveLength(1);
    } finally {
      height.mockRestore();
    }
  });

  test('a keystroke changes the draft without replacing its text node', () => {
    // React also writes a controlled textarea's value to its default value,
    // its text content: a node removal and insertion on every key, each a
    // `:has()` invalidation up to the root.
    const props = chatInputAreaProps();
    const view = render(<ChatInputArea {...props} input="a" />);
    const field = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Message',
    });
    const observer = new MutationObserver(() => {});
    observer.observe(field, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    for (const input of ['ab', 'first\nsecond', '', 'c']) {
      view.rerender(<ChatInputArea {...props} input={input} />);
      expect(field.value).toBe(input);
    }
    const records = observer.takeRecords();
    observer.disconnect();
    expect(records).toEqual([]);
  });

  test('a draft it mounted with does not linger as text after a send clears it', () => {
    // The text node is kept across keys, so the draft the textarea mounted
    // with must not stay its content once the value moves on.
    const props = chatInputAreaProps();
    const view = render(<ChatInputArea {...props} input="then summarize" />);
    const field = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Message',
    });
    expect(field.value).toBe('then summarize');
    view.rerender(<ChatInputArea {...props} input="" />);
    expect(field.value).toBe('');
    expect(field.textContent).toBe('');
    expect(screen.queryByText('then summarize')).toBeNull();
  });

  test('measures each edit once after learning the native two-row height', () => {
    const reads: number[] = [];
    const styleReads: Element[] = [];
    const computed = window.getComputedStyle;
    const styles = vi
      .spyOn(window, 'getComputedStyle')
      .mockImplementation((element, pseudo) => {
        if (element instanceof HTMLTextAreaElement) styleReads.push(element);
        return computed.call(window, element, pseudo);
      });
    const height = vi
      .spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        if (!(this instanceof HTMLTextAreaElement)) return 0;
        reads.push(this.rows);
        return this.value.length > 8 ? 90 : this.clientHeight;
      });
    const client = vi
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this instanceof HTMLTextAreaElement ? this.rows * 20 : 0;
      });
    try {
      const props = chatInputAreaProps();
      const view = render(<ChatInputArea {...props} input="a" />);
      const draft = screen.getByRole('textbox', { name: 'Message' });
      expect(reads).toEqual([2, 1]);
      for (const input of ['ab', 'a wrapping draft', 'c']) {
        reads.length = 0;
        styleReads.length = 0;
        view.rerender(<ChatInputArea {...props} input={input} />);
        expect(reads).toEqual([1]);
        // The draft's computed style is read once per edit, all of it at once.
        expect(styleReads).toEqual([draft]);
        expect(draft.style.height).toBe(input.length > 8 ? '90px' : '40px');
      }
      draft.style.fontSize = '22px';
      reads.length = 0;
      view.rerender(<ChatInputArea {...props} input="cd" />);
      expect(reads).toEqual([2, 1]);
    } finally {
      styles.mockRestore();
      client.mockRestore();
      height.mockRestore();
    }
  });

  test('a mobile draft rests when the reader scrolls away and expands on focus', async () => {
    const desktop = window.matchMedia(MOBILE_MEDIA_QUERY);
    vi.mocked(window.matchMedia).mockImplementation((media) => ({
      ...desktop,
      media,
      matches: media === MOBILE_MEDIA_QUERY,
    }));
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockReturnValue(90);
    class QuietObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', QuietObserver);

    try {
      const props = renderProps({ input: 'One line\nTwo lines\nThree lines' });
      // The transcript beside the composer carries the list's mark that the
      // reader is away, and the list asks the composer to size itself again.
      const reservation: { current: (() => void) | null } = { current: null };
      const composer = (reading: boolean) => (
        <ChatWorkspacePreviewContext.Provider
          value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: true }}
        >
          <div>
            <div
              className="chat-messages"
              data-reader-away={reading || undefined}
            />
            <ChatInputArea {...props} layoutReservationRef={reservation} />
          </div>
        </ChatWorkspacePreviewContext.Provider>
      );
      const view = render(composer(false));
      const draft = screen.getByRole<HTMLTextAreaElement>('textbox', {
        name: 'Message',
      });
      expect(draft.style.height).toBe('90px');

      view.rerender(composer(true));
      act(() => reservation.current?.());
      await waitFor(() =>
        expect(Number.parseFloat(draft.style.height)).toBeLessThan(74),
      );
      act(() => draft.focus());
      await waitFor(() => expect(draft.style.height).toBe('90px'));
      expect(draft.value).toBe(props.input);
      view.unmount();
    } finally {
      scrollHeight.mockRestore();
      vi.unstubAllGlobals();
      vi.mocked(window.matchMedia).mockImplementation((media) => ({
        ...desktop,
        media,
      }));
    }
  });

  // jsdom has no layout: give the dock body and the composer root the sizes a
  // 375x667 half dock would, so the reservation sees a dock too short for it.
  function stubShortDock() {
    const clientHeight = vi
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('chat-dock__body') ? 50 : 0;
      });
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const height = this.classList.contains('chat-input') ? 200 : 0;
        return { height, top: 0, bottom: height } as DOMRect;
      });
    return () => {
      clientHeight.mockRestore();
      rect.mockRestore();
    };
  }

  test('unmounting the composer returns the transcript the attribute hid', () => {
    const restore = stubShortDock();
    try {
      const view = render(
        <div className="chat-dock__body">
          <ChatInputArea {...renderProps({ dockHeight: 120 })} />
        </div>,
      );
      const body = view.container.querySelector('.chat-dock__body');
      expect(body?.hasAttribute('data-composer-priority')).toBe(true);
      view.rerender(<div className="chat-dock__body" />);
      expect(body?.hasAttribute('data-composer-priority')).toBe(false);
    } finally {
      restore();
    }
  });

  test('a composer the Inbox hides keeps its reservation and redoes it in the resize that shows it', async () => {
    // A phone's Inbox covers the reader with `hidden`. Every box then reads
    // zero; reserving from those readings dropped the transcript's padding
    // and the composer's room, and the first frames back painted the
    // transcript in the wrong place.
    const callbacks: Array<() => void> = [];
    class CapturingObserver {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', CapturingObserver);
    let hidden = false;
    shown.mockImplementation(
      () => (hidden ? [] : [new DOMRect(0, 0, 1, 1)]) as unknown as DOMRectList,
    );
    const clientHeight = vi
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return !hidden && this.classList.contains('chat-dock__body') ? 50 : 0;
      });
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const height =
          !hidden && this.classList.contains('chat-input') ? 200 : 0;
        return { height, top: 0, bottom: height } as DOMRect;
      });
    const frame = () =>
      act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    try {
      const view = render(
        <div className="chat-dock__body">
          <div className="chat-messages" />
          <ChatInputArea {...renderProps({ dockHeight: 120 })} />
        </div>,
      );
      const body = view.container.querySelector('.chat-dock__body');
      const composer = view.container.querySelector<HTMLElement>('.chat-input');
      await frame();
      expect(body?.getAttribute('data-composer-priority')).toBe('');
      const reserved = composer?.style.minHeight;
      expect(reserved).toBe('50px');

      hidden = true;
      for (const run of callbacks) run();
      await frame();
      expect(body?.getAttribute('data-composer-priority')).toBe('');
      expect(composer?.style.minHeight).toBe(reserved);

      // Shown, with a different room to give: redone in this callback, not
      // a frame later.
      hidden = false;
      clientHeight.mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('chat-dock__body') ? 400 : 0;
      });
      for (const run of callbacks) run();
      expect(body?.hasAttribute('data-composer-priority')).toBe(false);
      expect(composer?.style.minHeight).toBe('200px');
    } finally {
      clientHeight.mockRestore();
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  test('a sibling that leaves the dock is re-measured, and the transcript is never removed', async () => {
    // A loading skeleton above the composer leaves no room; when it goes the
    // dock's own height does not change, so only watching the siblings sees
    // it.
    class QuietObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', QuietObserver);
    const clientHeight = vi
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('chat-dock__body') ? 300 : 0;
      });
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const height = this.classList.contains('chat-input')
          ? 200
          : this.classList.contains('skeleton-block')
            ? 150
            : 0;
        return { height, top: 0, bottom: height } as DOMRect;
      });
    try {
      const view = render(
        <div className="chat-dock__body">
          <div className="chat-messages" />
          <div className="skeleton-block" />
          <ChatInputArea {...renderProps({ dockHeight: 300 })} />
        </div>,
      );
      const body = view.container.querySelector('.chat-dock__body');
      const transcript = view.container.querySelector('.chat-messages');
      expect(body?.hasAttribute('data-composer-priority')).toBe(true);
      // Shrunk, not removed: no rule takes the transcript out of the layout.
      expect(transcript?.isConnected).toBe(true);
      expect(getComputedStyle(transcript as Element).display).not.toBe('none');

      // Let the measurement the mount itself scheduled run first, so that
      // only the sibling's removal can explain a later one.
      for (let frame = 0; frame < 3; frame += 1)
        await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(body?.hasAttribute('data-composer-priority')).toBe(true);

      view.container.querySelector('.skeleton-block')?.remove();
      await waitFor(() =>
        expect(body?.hasAttribute('data-composer-priority')).toBe(false),
      );
    } finally {
      clientHeight.mockRestore();
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  test('an out-of-flow sibling (the hidden status region) takes no room from the composer', () => {
    class QuietObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', QuietObserver);
    const clientHeight = vi
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('chat-dock__body') ? 300 : 0;
      });
    // Exaggerated so the decision flips on it: counted, the region's box
    // (150) plus the composer (200) would not fit the 300px dock.
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const height = this.classList.contains('chat-input')
          ? 200
          : this.classList.contains('sr-only')
            ? 150
            : 0;
        return { height, top: 0, bottom: height } as DOMRect;
      });
    try {
      const view = render(
        <div className="chat-dock__body">
          <div className="chat-messages" />
          <div
            className="sr-only"
            role="status"
            style={{ position: 'absolute' }}
          />
          <div className="sr-only" style={{ position: 'fixed' }} />
          <ChatInputArea {...renderProps({ dockHeight: 300 })} />
        </div>,
      );
      const body = view.container.querySelector('.chat-dock__body');
      expect(body?.hasAttribute('data-composer-priority')).toBe(false);
      expect(
        (view.container.querySelector('.chat-input') as HTMLElement).style
          .minHeight,
      ).toBe('200px');
    } finally {
      clientHeight.mockRestore();
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  test('a tall pending list yields to the draft, keeping its toggle row', () => {
    class QuietObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', QuietObserver);
    const clientHeight = vi
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('chat-dock__body') ? 300 : 0;
      });
    // Counted whole, the list (300) would leave the composer (200) nothing:
    // the draft collapsed to no height in a short dock.
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const height = this.classList.contains('chat-input')
          ? 200
          : this.classList.contains('queued-messages-presence')
            ? 300
            : this.classList.contains('queued-messages__toggle')
              ? 30
              : 0;
        return { height, top: 0, bottom: height } as DOMRect;
      });
    try {
      const view = render(
        <div className="chat-dock__body">
          <div className="chat-messages" />
          <div className="queued-messages-presence">
            <div className="queued-presence__clip">
              <section className="queued-messages queued-messages--pending">
                <button type="button" className="queued-messages__toggle">
                  3 pending
                </button>
              </section>
            </div>
          </div>
          <ChatInputArea {...renderProps({ dockHeight: 300 })} />
        </div>,
      );
      const body = view.container.querySelector('.chat-dock__body');
      expect(body?.hasAttribute('data-composer-priority')).toBe(false);
      expect(
        (view.container.querySelector('.chat-input') as HTMLElement).style
          .minHeight,
      ).toBe('200px');
    } finally {
      clientHeight.mockRestore();
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  test('typing does not rebuild the observers', () => {
    const constructed = vi.fn();
    class CountingObserver {
      constructor() {
        constructed();
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', CountingObserver);
    try {
      const textareaRef = createRef<HTMLTextAreaElement>();
      const view = render(
        <ChatInputArea {...renderProps({ input: '', textareaRef })} />,
      );
      const afterMount = constructed.mock.calls.length;
      expect(afterMount).toBe(1);
      let typed = '';
      for (const character of 'a longer draft typed key by key') {
        typed += character;
        view.rerender(
          <ChatInputArea {...renderProps({ input: typed, textareaRef })} />,
        );
      }
      expect(constructed.mock.calls.length).toBe(afterMount);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('a burst of observer callbacks measures the composer once per frame', async () => {
    const callbacks: Array<() => void> = [];
    class CapturingObserver {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', CapturingObserver);
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
    try {
      render(<ChatInputArea {...renderProps()} />);
      await new Promise((resolve) => requestAnimationFrame(resolve));
      rect.mockClear();
      for (let i = 0; i < 10; i += 1) for (const run of callbacks) run();
      expect(rect).not.toHaveBeenCalled();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(rect.mock.calls.length).toBeGreaterThan(0);
      const once = rect.mock.calls.length;
      rect.mockClear();
      for (let i = 0; i < 10; i += 1) for (const run of callbacks) run();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(rect.mock.calls.length).toBe(once);
    } finally {
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('ChatInputArea send-failure notice', () => {
  test('repeats the notice as a status line above the draft', () => {
    renderChatInputArea({ sendFailureNotice: 'The engine is offline' });
    const line = document.querySelector('.chat-input__send-failure');
    expect(line?.textContent).toBe('The engine is offline');
    expect(line?.getAttribute('role')).toBe('status');
  });

  test('renders nothing without a notice', () => {
    renderChatInputArea({ sendFailureNotice: undefined });
    expect(document.querySelector('.chat-input__send-failure')).toBeNull();
  });
});

describe('ChatInputArea queued-retry Discard', () => {
  test('a Discard that may withdraw a message Station has asks first, with the risk stated', () => {
    const onDiscard = vi.fn();
    renderChatInputArea({
      queuedRetryNotice: {
        text: "Send wasn't confirmed — queued to retry automatically",
        onDiscard,
        confirm: true,
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Discard…' }));
    const confirm = screen.getByRole('group', {
      name: 'Discard this message?',
    });
    expect(confirm.textContent).toContain(
      'It may already have reached the agent.',
    );
    expect(onDiscard).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: 'I checked, discard it' }),
    );
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });

  test('the question follows its Discard… and takes focus; Keep it gives focus back', () => {
    renderChatInputArea({
      queuedRetryNotice: {
        text: "Send wasn't confirmed — queued to retry automatically",
        onDiscard: vi.fn(),
        confirm: true,
      },
    });
    const discard = screen.getByRole('button', { name: 'Discard…' });
    discard.focus();
    fireEvent.click(discard);
    const confirm = screen.getByRole('group', {
      name: 'Discard this message?',
    });
    // Its own popover (the composer clips what overflows it), after the
    // button in reading and tab order, and named by it.
    expect(
      screen
        .getByRole('alertdialog', { name: 'Discard this message?' })
        .contains(confirm),
    ).toBe(true);
    expect(
      discard.compareDocumentPosition(confirm) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(discard.getAttribute('aria-controls')).toBe(confirm.id);
    expect(discard.getAttribute('aria-expanded')).toBe('true');
    const keep = screen.getByRole('button', { name: 'Keep it' });
    expect(document.activeElement).toBe(keep);
    fireEvent.click(keep);
    expect(
      screen.queryByRole('group', { name: 'Discard this message?' }),
    ).toBeNull();
    expect(document.activeElement).toBe(discard);
  });

  test.each([
    [
      'Escape',
      (dialog: HTMLElement) =>
        fireEvent.keyDown(
          dialog.contains(document.activeElement)
            ? (document.activeElement as HTMLElement)
            : dialog,
          { key: 'Escape' },
        ),
    ],
    [
      'a tap outside',
      (dialog: HTMLElement) => fireEvent.pointerDown(dialog.parentElement!),
    ],
  ] as const)(
    '%s keeps the message and gives focus back to Discard…',
    async (_how, dismiss) => {
      const onDiscard = vi.fn();
      renderChatInputArea({
        queuedRetryNotice: {
          text: "Send wasn't confirmed — queued to retry automatically",
          onDiscard,
          confirm: true,
        },
      });
      const discard = screen.getByRole('button', { name: 'Discard…' });
      discard.focus();
      fireEvent.click(discard);
      const dialog = screen.getByRole('alertdialog', {
        name: 'Discard this message?',
      });
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Keep it' }),
      );
      dismiss(dialog);
      await waitFor(() =>
        expect(
          screen.queryByRole('alertdialog', { name: 'Discard this message?' }),
        ).toBeNull(),
      );
      await waitFor(() => expect(document.activeElement).toBe(discard));
      expect(discard.getAttribute('aria-expanded')).toBe('false');
      expect(onDiscard).not.toHaveBeenCalled();
    },
  );
});

test('an unnamed selection uses the Agent and model label', () => {
  renderChatInputArea({
    agentSlug: '',
    agentLabel: undefined,
    currentModel: undefined,
    agentDefaultModel: undefined,
    availableModels: [],
  });
  expect(screen.getByRole('button', { name: 'Agent & model' })).toBeTruthy();
});

test.each(['ask', 'never'] as const)(
  'a reply on an unmarked engine keeps the agent and describes %s without a bolt',
  (mode) => {
    renderChatInputArea({
      executionMode: 'external',
      agentConnectionId: 'codex',
      executionEngineId: 'acp',
      executionEngineLabel: 'Local engine',
      agentLabel: 'Release notes',
      agentIcon: <span>Agent mark</span>,
      lastAppliedApprovalMode: mode,
      onApprovalModeChange: vi.fn(),
    });
    const trigger = screen.getByRole('button', { name: /^Agent & model/ });
    const marks = trigger.querySelector('.agent-model-trigger__marks')!;
    expect(marks.textContent).toContain('Agent mark');
    expect(marks.querySelector('.brand-icon')).toBeNull();
    expect(trigger.getAttribute('aria-description')).toContain('Local engine');
    expect(Boolean(marks.querySelector('.agent-model-trigger__safety'))).toBe(
      mode === 'never',
    );
    if (mode === 'never')
      expect(trigger.getAttribute('aria-description')).toContain('Full access');
  },
);

test.each([undefined, 'claude'])(
  'reply setup uses provider identity %s without connection initials',
  async (executionEngineId) => {
    renderChatInputArea({
      agentConnectionId: 'my-saved-connection',
      executionEngineId,
      executionEngineLabel: 'Engine',
      agentLabel: 'Writer',
      agentIcon: <span>Agent mark</span>,
    });
    const trigger = screen.getByRole('button', { name: /^Agent & model/ });
    await waitFor(() =>
      expect(trigger.querySelector('[data-brand-key="claude"]') !== null).toBe(
        executionEngineId === 'claude',
      ),
    );
    expect(trigger.textContent).not.toContain('EN');
    // The Agent mark names the Agent; the visible text is the Model's.
    expect(trigger.textContent).not.toContain('Writer');
    expect(trigger.getAttribute('aria-label')).toMatch(
      /^Agent & model: Writer/,
    );
  },
);

test.each([
  ['station-agent', false],
  ['claude', true],
] as const)(
  "beside Station's own mark, the engine %s is drawn only when it is another one",
  async (executionEngineId, drawn) => {
    renderChatInputArea({
      executionEngineId,
      agentLabel: 'Station',
      agentIcon: <span>Agent mark</span>,
      agentIconEngine: engineId('station'),
    });
    const marks = screen
      .getByRole('button', { name: /^Agent & model/ })
      .querySelector('.agent-model-trigger__marks');
    // The Agent's mark, and the engine's only where it says something new.
    await waitFor(() => expect(marks?.childElementCount).toBe(drawn ? 2 : 1));
  },
);

test.each([
  { currentExecutionAgentId: 'other-engine' },
  { currentModelSource: 'session override', currentModel: 'claude-sonnet' },
])(
  'reply setup exposes a conversation override independently of approval state: %j',
  (override) => {
    renderChatInputArea(override);
    const trigger = screen.getByRole('button', { name: /^Agent & model/ });
    expect(trigger.textContent).not.toContain('⚠');
    expect(trigger.getAttribute('aria-description')).toMatch(
      /changed for this conversation/i,
    );
  },
);

test('reply setup omits an unresolved model instead of naming Model', () => {
  renderChatInputArea({
    agentLabel: 'Writer',
    currentModel: undefined,
    agentDefaultModel: undefined,
    availableModels: [],
  });
  expect(
    screen
      .getByRole('button', { name: /^Agent & model/ })
      .querySelector('.agent-model-trigger__model')?.textContent,
  ).toBe('Writer');
});

test('ACP reply setup uses the connection engine mark', async () => {
  renderChatInputArea({
    executionEngineId: 'acp',
    acpApproval: {
      engineId: 'opencode',
      engineName: 'OpenCode',
      control: 'station',
    },
  });
  await waitFor(() =>
    expect(
      screen
        .getByRole('button', { name: /^Agent & model/ })
        .querySelector('[data-brand-key="opencode"]'),
    ).not.toBeNull(),
  );
});

test('on a phone, another engine requires confirmation while a same-engine pick keeps the picker open', async () => {
  const mobile = (query: string) => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
    media: query,
    onchange: null,
  });
  vi.mocked(window.matchMedia).mockImplementation(mobile);
  try {
    const onModelSelect = vi.fn();
    const models = [
      { id: 'claude-sonnet', name: 'Claude Sonnet' },
      { id: 'claude-opus', name: 'Claude Opus' },
      { id: 'gpt-6', name: 'GPT Six', executionAgentId: 'codex' },
    ];
    renderChatInputArea({
      modelQuery: '',
      availableModels: models,
      pickerModels: models,
      onModelSelect,
    });
    expect(await loadedPicker()).toBeTruthy();
    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: /^Claude Opus/ },
        { timeout: 5_000 },
      ),
    );
    expect(screen.getByRole('dialog', { name: 'Agent & model' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^GPT Six/ }));
    expect(onModelSelect).toHaveBeenCalledTimes(1);
    const picker = screen.getByRole('dialog', { name: 'Agent & model' });
    expect(within(picker).getByRole('status').textContent).toContain(
      'switch agents',
    );
  } finally {
    vi.mocked(window.matchMedia).mockImplementation((query: string) => ({
      ...mobile(query),
      matches: false,
    }));
  }
}, 7_500);

test('a draft sized while hidden is measured again once it shows, not pinned at zero height', async () => {
  let measured = 0;
  const scrollHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'scrollHeight',
  );
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get() {
      return this instanceof HTMLTextAreaElement ? measured : 0;
    },
  });
  const callbacks: Array<() => void> = [];
  let shown: ReturnType<typeof stubRenderedElements> | undefined;
  const previousObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback: () => void) {
      callbacks.push(callback);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never;
  try {
    renderChatInputArea({ input: '' });
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    // Hidden at mount: nothing measurable, so nothing is pinned.
    expect(textarea.style.height).not.toBe('0px');
    // Shown: the next resize measures it.
    measured = 46;
    shown = stubRenderedElements();
    await act(async () => {
      for (const callback of callbacks) callback();
      await new Promise((resolve) =>
        requestAnimationFrame(() => resolve(null)),
      );
    });
    expect(textarea.style.height).toBe('46px');
  } finally {
    shown?.mockRestore();
    globalThis.ResizeObserver = previousObserver;
    if (scrollHeight)
      Object.defineProperty(
        HTMLElement.prototype,
        'scrollHeight',
        scrollHeight,
      );
    else
      delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
  }
});

test('reply setup names a requested effort after the model, never a guessed one', () => {
  const models = [
    {
      id: 'claude-opus',
      name: 'Opus',
      capabilities: {
        supportsEffort: true,
        supportedEffortLevels: ['low', 'medium', 'high'],
      },
    },
  ];
  renderChatInputArea({
    agentLabel: 'Claude Code',
    agentIcon: <span>Agent mark</span>,
    agentDefaultModel: 'claude-opus',
    availableModels: models,
    modelRuntimeOptions: { effort: 'high' },
  });
  const trigger = screen.getByRole('button', { name: /^Agent & model/ });
  expect(
    trigger.querySelector('.agent-model-trigger__model')?.textContent,
  ).toBe('Opus');
  expect(trigger.getAttribute('aria-label')).toMatch(
    /^Agent & model: Claude Code, Opus, high effort/,
  );
  cleanup();

  // Nothing requested: the engine default applies, so no level is named.
  renderChatInputArea({
    agentLabel: 'Claude Code',
    agentIcon: <span>Agent mark</span>,
    agentDefaultModel: 'claude-opus',
    availableModels: models,
    modelRuntimeOptions: {},
  });
  expect(
    screen
      .getByRole('button', { name: /^Agent & model/ })
      .querySelector('.agent-model-trigger__model')?.textContent,
  ).toBe('Opus');
});

describe('ChatInputArea: Send while a file is uploading', () => {
  const FILE = {
    id: 'f1',
    name: 'shot.png',
    type: 'image/png',
    size: 10,
    data: 'data:image/png;base64,AAAA',
    preview: 'data:image/png;base64,AAAA',
  };
  const stage = (
    state: 'uploading' | 'complete' | 'retryable',
    extra: Record<string, unknown> = {},
  ) => ({
    clientAttachmentId: 'f1',
    name: 'shot.png',
    mimeType: 'image/png',
    size: 10,
    state,
    progress: state === 'uploading' ? 0.4 : 1,
    delivery: 'staged',
    ...extra,
  });

  function renderUploading(overrides: Record<string, unknown> = {}) {
    const onSend = vi.fn(async () => {});
    const base = {
      input: 'look at this',
      attachments: [FILE],
      attachmentStages: [stage('uploading')],
      onSend,
      ...overrides,
    };
    const view = render(<ChatInputArea {...chatInputAreaProps(base)} />);
    return {
      onSend,
      rerender: (next: Record<string, unknown>) =>
        view.rerender(
          <ChatInputArea {...chatInputAreaProps({ ...base, ...next })} />,
        ),
    };
  }

  test('an upload in progress shows its progress, not an error', async () => {
    renderUploading();
    expect(await screen.findByText('Uploading 40%')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.querySelector('.chat-input__attachment-error')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled'),
    ).toBe(false);
  });

  test('Send waits for the upload and then sends by itself, with the file', async () => {
    const { onSend, rerender } = renderUploading();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    // Held, not refused: no error line, and nothing sent without the file.
    expect(await screen.findByText('Sends when uploads finish')).toBeTruthy();
    expect(document.querySelector('.chat-input__attachment-error')).toBeNull();
    expect(onSend).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled'),
    ).toBe(true);

    rerender({ attachmentStages: [stage('complete')] });
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    expect(screen.queryByText('Sends when uploads finish')).toBeNull();
  });

  test('Return during an upload waits the same way', async () => {
    const { onSend, rerender } = renderUploading();
    fireEvent.keyDown(screen.getByRole('textbox'), {
      key: 'Enter',
      ctrlKey: true,
    });
    expect(await screen.findByText('Sends when uploads finish')).toBeTruthy();
    expect(onSend).not.toHaveBeenCalled();
    rerender({ attachmentStages: [stage('complete')] });
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
  });

  test('a failed upload drops the waiting send and says why', async () => {
    const { onSend, rerender } = renderUploading();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Sends when uploads finish')).toBeTruthy();

    rerender({
      attachmentStages: [stage('retryable', { error: 'network' })],
      sendBlockedReason:
        'An upload did not finish. Retry it or remove it before sending.',
    });
    expect(
      await screen.findByText(
        'An upload did not finish. Retry it or remove it before sending.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('Sends when uploads finish')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry shot.png' })).toBeTruthy();

    // A later successful retry does not send on the earlier click's behalf.
    rerender({
      attachmentStages: [stage('complete')],
      sendBlockedReason: undefined,
    });
    await act(async () => {});
    expect(onSend).not.toHaveBeenCalled();
  });

  test("Don't send cancels the wait", async () => {
    const { onSend, rerender } = renderUploading();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    fireEvent.click(await screen.findByRole('button', { name: "Don't send" }));
    expect(screen.queryByText('Sends when uploads finish')).toBeNull();
    rerender({ attachmentStages: [stage('complete')] });
    await act(async () => {});
    expect(onSend).not.toHaveBeenCalled();
  });

  test('removing a file cancels the wait instead of sending without it', async () => {
    const onRemoveAttachment = vi.fn();
    const { onSend, rerender } = renderUploading({ onRemoveAttachment });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove shot.png' }),
    );
    expect(onRemoveAttachment).toHaveBeenCalledWith('f1');
    rerender({ attachments: [], attachmentStages: [] });
    await act(async () => {});
    expect(onSend).not.toHaveBeenCalled();
  });

  test('a send the host already holds for the uploads is not offered twice', async () => {
    const { onSend } = renderUploading({ sendQueuedForUploads: true });
    expect(await screen.findByText('Sends when uploads finish')).toBeTruthy();
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send.hasAttribute('disabled')).toBe(true);
    fireEvent.keyDown(screen.getByRole('textbox'), {
      key: 'Enter',
      ctrlKey: true,
    });
    await act(async () => {});
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: "Don't send" })).toBeNull();
  });
});

function PermissionPickerHarness() {
  const [query, setQuery] = useState<string | null>(null);
  const command = useChatPermissionCommand(true);
  const open = useCallback(() => setQuery(''), []);
  return (
    <>
      {command && (
        <button
          type="button"
          onClick={() => openChatPermissionCommand(command)}
        >
          Open permissions command
        </button>
      )}
      <ChatInputArea
        {...chatInputAreaProps({
          sessionId: 'permission-picker-chat',
          executionEngineId: 'claude',
          executionMode: 'external',
          agentConnectionId: 'claude',
          modelQuery: query,
          onModelOpen: open,
          onModelClose: () => setQuery(null),
        })}
      />
    </>
  );
}

test('the closed picker registers the palette permission command and opens focused on approvals', async () => {
  render(<PermissionPickerHarness />);
  expect(screen.queryByRole('dialog', { name: 'Agent & model' })).toBeNull();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Open permissions command' }),
  );
  const picker = await loadedPicker();
  expect(document.activeElement).toBe(
    within(picker).getByRole('button', { name: /^Approval mode:/ }),
  );
});

function StreamedReply({ id }: { id: string }) {
  const { streamingText } = useStreamingContent(id);
  return <p>{streamingText}</p>;
}

function StreamingComposer({ draftId }: { draftId: string }) {
  const input = useActiveChatSelector(draftId, (chat) => chat?.input ?? '');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  return (
    <ChatInputArea
      {...chatInputAreaProps()}
      input={input}
      textareaRef={textareaRef}
      turnInFlight
      onInputChange={(value) =>
        activeChatsStore.updateChat(draftId, { input: value })
      }
    />
  );
}

test('typing while five agents stream only reads parts for the changed reply', () => {
  const ids = Array.from({ length: 5 }, (_, i) => `stream-${i}`);
  const draftId = ids[0]!;
  const reads = new Map<string, number>();
  vi.useFakeTimers();
  try {
    for (const id of ids) {
      activeChatsStore.initChat(id, {
        agentSlug: id,
        agentName: id,
        title: id,
      });
      activeChatsStore.updateChat(id, {
        orchestrationTurnOpen: true,
        streamingMessage: {
          role: 'assistant',
          content: id,
          contentParts: [
            {
              get type() {
                reads.set(id, (reads.get(id) ?? 0) + 1);
                return 'tool-invocation' as const;
              },
              toolCallId: `call-${id}`,
              toolName: 'Read',
              state: 'completed',
            },
            { type: 'text', content: id },
          ],
        },
      });
    }
    render(
      <ActiveChatsProvider>
        <StreamingComposer draftId={draftId} />
        {ids.map((id) => (
          <StreamedReply key={id} id={id} />
        ))}
      </ActiveChatsProvider>,
    );
    const field = screen.getByRole('textbox', { name: 'Message' });
    expect(reads.size).toBe(5);
    let draft = '';
    let unrelatedReads = 0;
    for (const character of 'keep typing') {
      reads.clear();
      draft += character;
      fireEvent.change(field, { target: { value: draft } });
      for (const count of reads.values()) unrelatedReads += count;
      for (const threadId of ids) {
        reads.clear();
        act(() =>
          handleTextDeltaEvent({
            method: 'content.text-delta',
            threadId,
            provider: 'codex',
            turnId: `turn-${threadId}`,
            itemId: `text-${threadId}`,
            createdAt: '2026-07-03T00:00:10.000Z',
            delta: character,
          }),
        );
        for (const [id, count] of reads)
          if (id !== threadId) unrelatedReads += count;
      }
      act(() => {
        vi.advanceTimersByTime(20);
      });
    }
    act(() => {
      vi.advanceTimersByTime(80);
    });
    expect((field as HTMLTextAreaElement).value).toBe(draft);
    expect(activeChatsStore.getSnapshot()[draftId]?.input).toBe(draft);
    for (const id of ids) expect(screen.getByText(id + draft)).toBeTruthy();
    expect(unrelatedReads).toBe(0);
  } finally {
    cleanup();
    for (const id of ids) activeChatsStore.removeChat(id);
    vi.useRealTimers();
  }
});
