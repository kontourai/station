/** @vitest-environment jsdom */
import {
  type AttentionItem,
  isNeedsYouAttentionItem,
  isTaskWaiting,
  needsYou,
  type SessionFailedAttentionItem,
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
/** What the Station itself could not deliver. */
const undelivered = (
  chat: string,
  clientTurnIds: string[],
  extra: object = {},
) =>
  entry('approval', chat, {
    id: `message-delivery:${chat}`,
    kind: 'message-delivery',
    conversationId: chat,
    count: clientTurnIds.length,
    notSent: clientTurnIds.length,
    source: { threadId: chat, clientTurnIds },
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
  [
    'a message Station could not deliver, one this device could not send, and a question',
    [undelivered('menu', ['a']), entry('needs_input', 'menu')],
    [unsent('menu')],
    1,
  ],
  [
    'one message both know of, whose chat this device names by its session',
    [undelivered('menu', ['m:run'])],
    [unsent('run')],
    1,
  ],
  [
    'the same, put off',
    [undelivered('menu', ['m:run'], { snoozedUntil: 'x' })],
    [unsent('run')],
    0,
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

test('an engine sign-in counts for Station alone, alongside a failed chat and a Task question', () => {
  const failed = (sessionId: string): SessionFailedAttentionItem => ({
    kind: 'session-failed',
    id: `session-failed:${sessionId}`,
    title: sessionId,
    projectSlug: 'shop',
    sessionId,
    source: { threadId: sessionId },
    createdAt: time,
    updatedAt: time,
    openHref: '/',
  });
  const items: AttentionItem[] = [
    { ...failed('first'), conversationId: 'menu' },
    entry('needs_input', 'second', {
      conversationId: 'menu',
      projectSlug: 'shop',
    }),
    { ...failed('later'), snoozedUntil: '2026-12-24T12:00:00Z' },
    { ...failed('old'), earlier: true },
    { ...failed('signin'), signInNeeded: true, engine: 'codex' },
    {
      kind: 'task-question',
      id: 'task-question:prices',
      title: 'Which prices?',
      source: { taskId: 'prices', key: 'currency', version: 1 },
      projectSlug: 'shop',
      createdAt: time,
      updatedAt: time,
      openHref: '/',
    },
  ];
  const inbox = inboxLists(items, [], true, []);
  const home = collectNeeds({
    lanes: { needsYou: [], snoozed: [], now: Date.parse(time) },
    attention: items,
    projectNames: new Map(),
  });
  const counts = needsYouOnThisDevice({ items }, []);
  expect(needsYouHere({ items }, [])).toBe(3);
  expect(countNeeds(inbox.needsYou)).toBe(3);
  expect(needsCount(home)).toBe(3);
  expect(counts.requestsByProject.get('shop')).toBe(2);
  expect(counts.chats).toBe(2);
  expect(counts.chatsOf(['menu', 'later', 'old', 'signin'])).toBe(1);
  expect(inbox.snoozedItems.map((item) => item.sessionId)).toEqual(['later']);
  expect(inbox.earlier.map((row) => row.id)).toEqual(['session-failed:old']);
  const waiting = (id: string) =>
    isTaskWaiting('blocked', {
      requests: counts.requestsOf([id]),
      running: false,
    });
  expect(waiting('prices')).toBe(false);
  expect(waiting('another')).toBe(true);
});

test('the messages of one chat are one request beside its questions, and each is told once', () => {
  const items = [
    undelivered('menu', ['a', 'm:known']),
    entry('needs_input', 'menu'),
  ];
  const messages = [unsent('menu'), unsent('known')];
  const chats = needsYouOnThisDevice({ items }, messages);
  // The question, and all the messages together.
  expect(chats.requestsOf(['menu', 'known'])).toBe(2);
  expect(chats.notSentOf(['menu', 'known'])).toBe(3);
  const lists = inboxLists(items, [], true, [], messages);
  expect(
    lists.needsYou.flatMap(({ item }) =>
      item.kind === 'unsent' ? [item.message.id] : [],
    ),
  ).toEqual(['m:menu']);
});

test('Home says once that a message was not sent, and opens its chat at it', () => {
  const [need, ...more] = collectNeeds({
    lanes: { needsYou: [], snoozed: [], now: Date.parse(time) },
    attention: [undelivered('menu', ['a'])],
    unsent: [unsent('menu')],
    projectNames: new Map(),
  });
  expect(more).toEqual([]);
  expect(need).toMatchObject({
    what: 'Not sent · only on this device',
    action: 'Open chat',
    unsentIn: 'menu',
  });
});
