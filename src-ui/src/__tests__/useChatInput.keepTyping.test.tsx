/**
 * @vitest-environment jsdom
 *
 * Text typed while the message before it is still leaving. Enter used to empty
 * the box only once the send had been prepared, so what was typed in between
 * was cut ("Bravo note" became "vo note") or sent together with the message
 * before it ("Alpha noteBravo note").
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

type SendOptions = {
  onAccepted?: (receipt: { providerTurnId: string }) => void;
  onQueued?: () => void;
  preserveComposer?: boolean;
  queueOnBusy?: boolean;
  onDurable?: () => void;
  takenText?: { left(): void; giveBack(): void };
};
/** A send as Station makes it: each step happens when the test says so. */
interface Leaving {
  files: unknown;
  options: SendOptions;
  text: string;
  leave(): void;
  refuse(): void;
  store(): void;
  settle(result: boolean | undefined): void;
}
const sends = vi.hoisted(() => [] as unknown[]) as Leaving[];

vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
  useAgent: () => ({ slug: 'codex', name: 'Codex' }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useSkillsQuery: () => ({ data: [] }),
  useFeaturePreviewsQuery: () => ({ data: [] }),
  useProviderCommandsQuery: () => ({ data: [], refetch: async () => {} }),
  useRunSkill: () => ({ mutateAsync: vi.fn() }),
  useSkillDetailReader: () => vi.fn(),
  agentMcpPromptsQueryKey: (slug: string) => ['agent-mcp-prompts', slug],
  runAgentMcpPrompt: vi.fn(),
  useAgentMcpPromptsQuery: () => ({ data: undefined }),
}));
vi.mock('../contexts/ActiveChatsContext', async () => {
  const { activeChatsStore } = await import('../contexts/active-chats-store');
  const { chatDraftsStore } = await import('../contexts/chat-drafts-store');
  const actions = {
    updateChat: activeChatsStore.updateChat.bind(activeChatsStore),
    clearInput: activeChatsStore.clearInput.bind(activeChatsStore),
    addToInputHistory:
      activeChatsStore.addToInputHistory.bind(activeChatsStore),
    setDraft: chatDraftsStore.set.bind(chatDraftsStore),
    getDraft: chatDraftsStore.get.bind(chatDraftsStore),
    clearDraft: chatDraftsStore.clear.bind(chatDraftsStore),
  };
  return {
    useActiveChatActions: () => actions,
    useActiveChatSelector: (
      sessionId: string,
      selector: (s: unknown) => unknown,
    ) => selector(activeChatsStore.getSnapshot()[sessionId] || null),
  };
});
vi.mock('../hooks/useActiveChatSessions', () => ({
  useSendMessage:
    () =>
    (
      _session: string,
      _agent: string,
      _conversation: string,
      text: string,
      files: unknown,
      _context: unknown,
      _turn: unknown,
      options: SendOptions,
    ) =>
      new Promise((settle) => {
        sends.push({
          files,
          options,
          text,
          leave: () => options.takenText?.left(),
          refuse: () => options.takenText?.giveBack(),
          store: () => options.onDurable?.(),
          settle,
        });
      }),
  useCancelMessage: () => vi.fn(),
}));

import { activeChatsStore } from '../contexts/active-chats-store';
import { chatDraftsStore } from '../contexts/chat-drafts-store';
import { useChatInput } from '../hooks/useChatInput';

const CHAT = 'codex:keep-typing';
const box = () => activeChatsStore.getSnapshot()[CHAT]?.input;
const saved = () => chatDraftsStore.get(CHAT);

function chat() {
  const client = new QueryClient();
  const { result, unmount } = renderHook(
    () =>
      useChatInput({
        apiBase: 'http://station.test',
        sessionId: CHAT,
        agentSlug: 'codex',
        conversationId: CHAT,
        availableModels: [],
        attachmentCapabilities: { images: true, files: true },
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  /** Key by key, as the box reports it: its text so far, and the next key. */
  const type = (text: string) => {
    for (const key of text)
      act(() => result.current.handleInputChange((box() ?? '') + key));
  };
  const enter = () =>
    act(() => {
      void result.current.handleSend();
    });
  return { type, enter, unmount, result };
}
/** Lets a send get as far as Station's own work. */
const reaches = (count: number) =>
  vi.waitFor(() => expect(sends).toHaveLength(count));
const settle = (send: Leaving, result: boolean | undefined) =>
  act(async () => {
    send.settle(result);
    await Promise.resolve();
  });

beforeEach(() => {
  sends.length = 0;
  activeChatsStore.initChat(CHAT, {
    agentSlug: 'codex',
    agentName: 'Codex',
    title: 'Notes',
    conversationId: CHAT,
  });
});
afterEach(async () => {
  for (const send of sends) await settle(send, true);
  // Unmount flushes any pending autosave. Clear the saved draft afterwards.
  cleanup();
  chatDraftsStore.clear(CHAT);
  activeChatsStore.removeChat(CHAT);
});

test.each(['sent', 'queued'])(
  'a request through the parent leaves its draft and files alone (%s)',
  async (kind) => {
    const { type, result } = chat();
    type('Unfinished notes');
    const attachment = {
      id: 'file',
      name: 'note.txt',
      type: 'text/plain',
      size: 1,
      data: 'YQ==',
    };
    act(() => activeChatsStore.updateChat(CHAT, { attachments: [attachment] }));
    const message = 'For “Review routes”: Check the ferry.';
    const pending = result.current.askParent(message);
    await reaches(1);
    const send = sends[0]!;
    expect(send.text).toBe(message);
    expect(send.files).toEqual([]);
    expect(send.options).toMatchObject({
      preserveComposer: true,
      queueOnBusy: true,
    });
    if (kind === 'sent')
      send.options.onAccepted?.({ providerTurnId: 'confirmed' });
    else send.options.onQueued?.();
    await settle(send, true);
    expect(await pending).toEqual(
      kind === 'sent' ? { kind, messageId: 'turn-input:confirmed' } : { kind },
    );
    expect(box()).toBe('Unfinished notes');
    expect(activeChatsStore.getSnapshot()[CHAT]?.attachments).toEqual([
      attachment,
    ]);
  },
);

test('Enter empties the box at once, and what is typed next stays whole', async () => {
  const { type, enter } = chat();
  type('Alpha note');
  enter();
  expect(box()).toBe('');
  type('Bravo note');
  await reaches(1);
  expect(sends[0]!.text).toBe('Alpha note');
  act(() => sends[0]!.leave());
  await settle(sends[0]!, true);
  expect(box()).toBe('Bravo note');
});

test.each([45, 110])(
  'messages typed at %i ms a key leave one by one, whole and in order',
  async (pace) => {
    const { type, enter } = chat();
    const notes = ['Alpha note', 'Bravo note', 'Charlie note'];
    const answered: string[] = [];
    // Station answers after a while, and takes one message at a time.
    const station = (async () => {
      for (const [index] of notes.entries()) {
        await vi.waitFor(() => expect(sends).toHaveLength(index + 1), 10_000);
        act(() => sends[index]!.leave());
        await new Promise((done) => setTimeout(done, 300));
        expect(sends).toHaveLength(index + 1);
        answered.push(sends[index]!.text);
        await settle(sends[index]!, true);
      }
    })();
    for (const note of notes) {
      for (const key of note) {
        type(key);
        await new Promise((done) => setTimeout(done, pace));
      }
      enter();
      expect(box()).toBe('');
    }
    await station;
    expect(answered).toEqual(notes);
    expect(box()).toBe('');
  },
  30_000,
);

// Pasted and dictated words arrive in one piece, not key by key.
test('words pasted or dictated right after Enter are the next message', async () => {
  const { type, enter, result } = chat();
  type('Alpha note');
  enter();
  act(() => result.current.handleInputChange(`${box()}the pasted words`));
  await reaches(1);
  act(() => sends[0]!.leave());
  await settle(sends[0]!, true);
  expect(box()).toBe('the pasted words');
  enter();
  await reaches(2);
  expect(sends.map((send) => send.text)).toEqual([
    'Alpha note',
    'the pasted words',
  ]);
});

test('a second Enter on the emptied box sends nothing more', async () => {
  const { type, enter } = chat();
  type('Alpha note');
  enter();
  enter();
  await reaches(1);
  act(() => sends[0]!.leave());
  await settle(sends[0]!, true);
  expect(sends).toHaveLength(1);
});

test('a refused message comes back before what was typed since, and none overtakes it', async () => {
  const { type, enter } = chat();
  type('Alpha note');
  enter();
  type('Bravo note');
  enter();
  type('Charl');
  await reaches(1);
  await settle(sends[0]!, false);
  await vi.waitFor(() => expect(box()).toBe('Alpha note\nBravo note\nCharl'));
  expect(sends).toHaveLength(1);
  expect(saved()).toBe('Alpha note\nBravo note\nCharl');
});

test('a message refused after it left comes back once, and before the later ones', async () => {
  const { type, enter } = chat();
  type('Alpha note');
  enter();
  await reaches(1);
  act(() => {
    sends[0]!.leave();
    sends[0]!.store();
  });
  type('Bravo note');
  enter();
  type('Charl');
  act(() => sends[0]!.refuse());
  await settle(sends[0]!, false);
  expect(box()).toBe('Alpha note\nBravo note\nCharl');
  expect(sends).toHaveLength(1);
});

test('a message Station may have is not offered again', async () => {
  const { type, enter } = chat();
  type('Alpha note');
  enter();
  await reaches(1);
  act(() => sends[0]!.leave());
  await settle(sends[0]!, false);
  expect(box()).toBe('');
});

test('until Station holds a message, the saved draft does; then only later typing', async () => {
  const { type, enter, unmount } = chat();
  type('Alpha note');
  enter();
  expect(saved()).toBe('Alpha note');
  type('Bra');
  await reaches(1);
  // Leaving the chat saves the box, and must not drop the message on its way.
  unmount();
  expect(saved()).toBe('Alpha note\nBra');
  act(() => {
    sends[0]!.leave();
    sends[0]!.store();
  });
  expect(saved()).toBe('Bra');
});

test('coming back to the chat does not offer a message that is on its way', async () => {
  const first = chat();
  first.type('Alpha note');
  first.enter();
  await reaches(1);
  first.unmount();
  chat();
  expect(box()).toBe('');
});

test('a command keeps its line until it has run', async () => {
  const { type, enter } = chat();
  type('/nope');
  enter();
  expect(box()).toBe('/nope');
});
