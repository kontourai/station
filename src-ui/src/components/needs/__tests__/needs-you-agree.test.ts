/** @vitest-environment jsdom */
import {
  type AttentionItem,
  isNeedsYouAttentionItem,
  needsYou,
} from '@kontourai/station-contracts/attention';
import { expect, test } from 'vitest';
import { countNeeds, inboxLists } from '../../notifications/inbox-lists';
import { needsYouOnThisDevice } from '../../notifications/needs-you-here';
import { needsYouHere } from '../../notifications/unsent-here';
import type { UnsentMessage } from '../../notifications/unsent-messages';
import { collectNeeds, needsCount } from '../needs-model';

const time = '2026-12-23T12:00:00Z';
const entry = (
  kind: 'approval' | 'needs_input',
  chat: string,
  extra: object = {},
) =>
  ({
    id: `${kind}:${chat}`,
    kind,
    title: chat,
    sessionId: chat,
    source: { threadId: chat, notificationId: chat },
    createdAt: time,
    updatedAt: time,
    openHref: '/',
    ...extra,
  }) as unknown as AttentionItem;
const unsent = (sessionId: string, extra: Partial<UnsentMessage> = {}) => ({
  id: `m:${sessionId}`,
  sessionId,
  text: 'And a second soup',
  why: 'Not sent · only on this device',
  at: Date.parse(time),
  ...extra,
});
const cutOff = (chat: string) =>
  entry('needs_input', chat, {
    restart: 'r1',
    interrupted: { conversationId: chat },
  });

const both = [entry('approval', 'menu'), entry('needs_input', 'menu')];
test.each<[string, AttentionItem[], UnsentMessage[], number]>([
  ['an approval, a question and a message', both, [unsent('menu')], 1],
  ['a message in another chat', both, [unsent('menu'), unsent('bread')], 2],
  [
    'two messages of one chat, one by its conversation',
    [],
    [unsent('bread'), unsent('later', { conversationId: 'bread' })],
    1,
  ],
  [
    'a question, an approval and cut-off work of chats the person may only read',
    [
      entry('needs_input', 'menu', { viewerCanAct: false }),
      entry('approval', 'bread', { viewerCanAct: false }),
      { ...cutOff('later'), viewerCanAct: false },
    ],
    [],
    0,
  ],
  [
    'a question put off, its message not',
    [entry('needs_input', 'menu', { snoozedUntil: 'x' })],
    [unsent('menu')],
    1,
  ],
  [
    'chats one restart cut off, one with a message',
    ['one', 'two', 'three'].map(cutOff),
    [unsent('two')],
    3,
  ],
])(
  'the bell, the Inbox, Home and the chat list say the same number: %s',
  (_, items, messages, number) => {
    // The Station counts its own entries by the same rule.
    const read = {
      items,
      needsYouCount: needsYou({ items: items.filter(isNeedsYouAttentionItem) })
        .requests,
    };
    const bell = needsYouHere(read, messages);
    const inbox = countNeeds(
      inboxLists(items, [], true, [], messages).needsYou,
    );
    const home = needsCount(
      collectNeeds({
        lanes: { needsYou: [], snoozed: [], now: Date.parse(time) },
        attention: items,
        unsent: messages,
        projectNames: new Map(),
      }),
    );
    const chats = needsYouOnThisDevice(read, messages);
    const heading = chats.chatsOf([
      ...items.flatMap((item) => [item.conversationId, item.sessionId]),
      ...messages.map(({ sessionId }) => sessionId),
    ]);
    expect({ bell, inbox, home, chats: chats.chats, heading }).toEqual({
      bell: number,
      inbox: number,
      home: number,
      chats: number,
      heading: number,
    });
  },
);
