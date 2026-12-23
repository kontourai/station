import { afterEach, describe, expect, test, vi } from 'vitest';

const parts = [
  '../../components/chat-dock/DockStartComposer',
  '../../components/chat-dock/ChatDockWorkspaceControls',
  '../../components/chat-dock/ChatWorkspaceHeader',
  '../../components/chat-dock/ChatDockMobileHeader',
  '../../components/chat-dock/ChatWorkspaceLists',
  '../../components/chat-dock/ChatDockModalStack',
  '../../components/chat-dock/SessionContextSheet',
  '../../components/chat-dock/severalModelStart',
  '../../components/chat-dock/reportDraftStart',
  '../../components/status/ChatStatusPillView',
  '../../lib/outboundQueue',
  '../../components/chat-dock/ChatDockBody',
  '../../components/chat/ChatInputArea',
  '../../components/chat/ChatMessageList',
  '../../components/chat/MarkdownRenderer',
  '../../components/chat/OutboundQueuedMessages',
  '../../components/chat/UnsentMessages',
  '../../components/chat-dock/ChatsSplit',
  '../../components/chat-dock/ChatDockInboxPanel',
  '../../components/chat-dock/MobileInboxPanel',
  '../../components/chat-dock/SessionContextCard',
  '../../components/chat-dock/conversationOpenController',
  '../../components/chat-dock/ConversationOpenRevalidator',
];

async function warm(missing?: string) {
  vi.resetModules();
  for (const part of parts)
    vi.doMock(part, () => {
      if (part === missing) throw new Error('Failed to fetch');
      return {};
    });
  const { chatCode } = await import('../after-home-paint');
  const { warmChat } = await import('../chat-preload');
  expect(chatCode.ready).toBe(false);
  await warmChat();
  return chatCode.ready;
}

describe('warmChat', () => {
  afterEach(() => {
    for (const part of parts) vi.doUnmock(part);
  });

  test('is ready once every part of the chat is here', async () => {
    expect(await warm()).toBe(true);
  });

  test('is not ready when one part could not be fetched', async () => {
    expect(await warm('../../components/chat/OutboundQueuedMessages')).toBe(
      false,
    );
  });
});
