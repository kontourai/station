/**
 * @vitest-environment jsdom
 *
 * The first key in a chat nobody has written in. Such a chat has no list of
 * messages at all, and every change of the box looks through that list for
 * buttons that would send older words. The box, its hook and the store of open
 * chats are the real ones.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { type ComponentProps, useRef } from 'react';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';

vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
  useAgent: () => ({ slug: 'codex', name: 'Codex' }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn(), dismissToast: vi.fn() }),
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<object>()),
  useSkillsQuery: () => ({ data: [] }),
  useFeaturePreviewsQuery: () => ({ data: [] }),
  useProviderCommandsQuery: () => ({ data: [], refetch: async () => {} }),
  useRunSkill: () => ({ mutateAsync: vi.fn() }),
  useSkillDetailReader: () => vi.fn(),
  useAgentMcpPromptsQuery: () => ({ data: undefined }),
}));
vi.mock('../hooks/useActiveChatSessions', () => ({
  useSendMessage: () => vi.fn(),
  useCancelMessage: () => vi.fn(),
}));
vi.mock('../components/conversation-stats/ConversationStats', () => ({
  ContextPercentage: () => null,
}));
vi.mock('../components/chat/FileAttachmentInput', () => ({
  FileAttachmentInput: () => null,
}));
vi.mock('../components/ModelSelector', () => ({
  ModelSelectorAutocomplete: () => null,
}));
vi.mock('../components/voice/VoiceOrb', () => ({ VoiceOrb: () => null }));

import { ChatInputArea } from '../components/chat/ChatInputArea';
import { ActiveChatsProvider } from '../contexts/ActiveChatsContext';
import { activeChatsStore } from '../contexts/active-chats-store';
import { chatDraftsStore } from '../contexts/chat-drafts-store';
import { useChatInput } from '../hooks/useChatInput';

const CHAT = 'codex:new-chat';
const chat = () => activeChatsStore.getSnapshot()[CHAT];

function Box() {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composer = useChatInput({
    apiBase: 'http://station.test',
    sessionId: CHAT,
    agentSlug: 'codex',
    conversationId: undefined,
    availableModels: [],
    attachmentCapabilities: { images: true, files: true },
  });
  return (
    <ChatInputArea
      {...({
        ...composer,
        agentSlug: 'codex',
        sessionId: CHAT,
        messageCount: 0,
        turnInFlight: false,
        modelSupportsAttachments: true,
        fontSize: 14,
        dockHeight: 600,
        canModelSelect: true,
        availableModels: [],
        textareaRef,
        onInputChange: composer.handleInputChange,
        onSend: composer.handleSend,
      } as unknown as ComponentProps<typeof ChatInputArea>)}
    />
  );
}

/** A key in the box, as the browser reports it. */
function press(key: string) {
  const box = screen.getByRole<HTMLTextAreaElement>('textbox');
  const value = box.value + key;
  fireEvent.change(box, {
    target: { value, selectionStart: value.length, selectionEnd: value.length },
  });
}

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
});
beforeEach(() => {
  chatDraftsStore.clear(CHAT);
  activeChatsStore.initChat(CHAT, {
    agentSlug: 'codex',
    agentName: 'Codex',
    title: 'New chat',
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ActiveChatsProvider>
        <Box />
      </ActiveChatsProvider>
    </QueryClientProvider>,
  );
});
afterEach(() => {
  cleanup();
  activeChatsStore.removeChat(CHAT);
  chatDraftsStore.clear(CHAT);
});

test('the first key in a new chat stands in the box, and so does the next', () => {
  // What makes this chat new: nobody has written, so there is no list at all.
  expect(chat()?.messages).toBeUndefined();
  press('H');
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('H');
  expect(chat()?.input).toBe('H');
  press('i');
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Hi');
});

test('the first key takes a refused message’s button away, also without any messages', () => {
  act(() =>
    activeChatsStore.addEphemeralMessage(CHAT, {
      role: 'system',
      content: 'Not sent',
      endsWhen: 'dismissed',
      action: { label: 'Retry', handler: () => {}, whileInBox: 'Older words' },
    }),
  );
  expect(chat()?.messages).toBeUndefined();
  press('H');
  const [card] = chat()?.ephemeralMessages ?? [];
  expect(card?.content).toBe('Not sent');
  expect(card?.action).toBeUndefined();
});
