// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { createDefaultChatState } from '../../../contexts/active-chats-state';
import { surfaceDraftTarget } from '../draft-target';

test('live pictures can reach only the unique host chat in the displayed Project', () => {
  const chat = {
    ...createDefaultChatState(undefined, 1),
    projectSlug: 'other',
    conversationId: 'conversation',
  };
  expect(surfaceDraftTarget({ chat }, 'chat', 'displayed')).toBeUndefined();
  expect(
    surfaceDraftTarget({ chat }, 'conversation', 'displayed'),
  ).toBeUndefined();
  expect(surfaceDraftTarget({ chat }, 'chat', 'other')).toBe('chat');
  expect(surfaceDraftTarget({ chat }, 'conversation', 'other')).toBe('chat');
  expect(
    surfaceDraftTarget({ chat, duplicate: chat }, 'conversation', 'other'),
  ).toBeUndefined();
  expect(
    surfaceDraftTarget(
      { chat: { ...chat, peerChatInvalid: true } },
      'chat',
      'other',
    ),
  ).toBeUndefined();
  expect(
    surfaceDraftTarget(
      { chat: { ...chat, stationBindingInvalid: true } },
      'chat',
      'other',
    ),
  ).toBeUndefined();
});
