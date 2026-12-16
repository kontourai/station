// @vitest-environment jsdom
import { cleanup, render, renderHook } from '@testing-library/react';
import { type ComponentProps } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { foregroundMessageReceipt } from '../../../../../tests/helpers/execution-receipt';
import { createDefaultChatState } from '../../../contexts/active-chats-state';
import { activeChatsStore } from '../../../contexts/active-chats-store';
import { navigationStore } from '../../../contexts/NavigationContext';
import type { ChatMessage } from '../../../types';
import LiveChatPort, { sendToChat, useLiveChat } from '../LiveChatPort';

vi.mock('../../../utils/chatAttachments', () => ({
  readChatAttachmentFiles: async (files: File[]) => ({
    errors: [],
    attachments: files.map((file) => ({ name: file.name, type: file.type })),
  }),
}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const scope = {
  apiBase: 'http://station.test',
  authorityKey: 'host',
  isCurrent: () => true,
};
const frames = [{ url: 'data:image/jpeg;base64,/9j/2Q==', at: 0 }];
const receipt = foregroundMessageReceipt({
  conversationId: 'thread',
  sessionId: 'run',
  providerTurnId: 'turn',
});
const answer: ChatMessage = {
  sessionId: 'run',
  turnId: 'turn',
  role: 'assistant',
  answerEligible: true,
  content: 'Here',
};
function open() {
  const state = navigationStore.getSnapshot();
  vi.spyOn(navigationStore, 'getSnapshot').mockReturnValue({
    ...state,
    activeChat: 'chat',
  });
  vi.spyOn(activeChatsStore, 'getSnapshot').mockReturnValue({
    chat: {
      ...createDefaultChatState(undefined, 1),
      projectSlug: 'project',
      conversationId: 'thread',
    },
  });
  const send = vi.fn<ComponentProps<typeof LiveChatPort>['send']>(
    async (_text, _files, options) => {
      options?.onAccepted?.(receipt);
    },
  );
  const props = {
    sessionId: 'chat',
    conversationId: 'thread',
    agent: 'Station',
    agentSlug: 'station',
    scope,
    busy: false,
    blocked: false,
    getComposedContext: () => null,
    send,
  };
  const view = render(<LiveChatPort {...props} />);
  const { result } = renderHook(() => useLiveChat(scope, 'project'));
  const port = result.current;
  if (!port) throw Error('Missing live chat');
  const controller = new AbortController();
  const ask = (question = 'where?') =>
    sendToChat(port, scope, 'project', question, frames, controller.signal);
  return { ask, controller, send, props, view };
}
test('only a settled answer from the admitted session and turn reaches the live view', async () => {
  const { ask, view, props, send } = open();
  const result = ask();
  await vi.waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      'where?',
      [{ name: 'screen-1.jpg', type: 'image/jpeg' }],
      expect.objectContaining({ startSignal: expect.any(AbortSignal) }),
    ),
  );
  view.rerender(
    <LiveChatPort
      {...props}
      busy
      messages={[{ ...answer, content: 'partial' }]}
    />,
  );
  const others = [
    { ...answer, sessionId: 'other' },
    { ...answer, turnId: 'other' },
    { ...answer, ephemeral: true },
    { ...answer, answerEligible: false },
  ].map((item) => ({ ...item, content: 'wrong' }));
  view.rerender(<LiveChatPort {...props} messages={others} />);
  view.rerender(<LiveChatPort {...props} messages={[answer, ...others]} />);
  await expect(result).resolves.toBe('Here');
});
test('refuses a busy, blocked or replaced composer and cannot issue chat commands', async () => {
  const { ask, send, view, props } = open();
  await expect(ask('/clear')).rejects.toThrow(/commands/);
  view.rerender(<LiveChatPort {...props} busy />);
  await expect(ask()).rejects.toThrow(/same chat/);
  view.rerender(<LiveChatPort {...props} blocked />);
  await expect(ask()).rejects.toThrow(/same chat/);
  const reading = ask();
  view.rerender(<LiveChatPort key="new" {...props} />);
  await expect(reading).rejects.toThrow(/same chat/);
  expect(send).not.toHaveBeenCalled();
});
test('pause stops waiting for accepted work without issuing another chat action', async () => {
  const { ask, send, controller } = open();
  const result = ask();
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  controller.abort();
  await expect(result).rejects.toThrow(/Check the chat/);
  expect(send).toHaveBeenCalledOnce();
});
