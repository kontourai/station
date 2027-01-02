/** @vitest-environment jsdom */
import {
  type AttentionItem,
  readAttentionItem,
} from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { expect, test } from 'vitest';
import { inboxColumns } from '../../../pages/inbox/useInboxColumns';
import {
  countNeeds,
  groupByChat,
  inboxLists,
  linkedRequest,
} from '../inbox-lists';

const at = (minute: number) =>
  `2026-12-23T10:${String(minute).padStart(2, '0')}:00.000Z`;

const approval = (id: string, extra: Partial<AttentionItem> = {}) =>
  ({
    id: `approval:${id}`,
    kind: 'approval',
    title: 'Run a command',
    createdAt: at(1),
    updatedAt: at(1),
    source: { notificationId: id, notificationSource: 'approval-inbox' },
    actions: [],
    ...extra,
  }) as AttentionItem;

const failedChat = {
  id: 'session-failed:t1',
  kind: 'session-failed',
  title: 'Compare the drafts',
  createdAt: at(2),
  updatedAt: at(2),
  source: { threadId: 't1' },
  openHref: '/?chat=t1',
} as AttentionItem;

const update = (
  id: string,
  category: string,
  extra: Partial<Notification> = {},
): Notification => ({
  id,
  source: 'turn-completion',
  category,
  title: id,
  priority: 'normal',
  status: 'delivered',
  createdAt: at(3),
  updatedAt: at(3),
  ...extra,
});

const needs = (lists: ReturnType<typeof inboxLists>) =>
  lists.needsYou.map(({ key, item }) => {
    if (item.kind === 'request') return item.item.id;
    return item.kind === 'update' ? item.update.id : key;
  });

test('requests lead, then what failed; finished work is apart', () => {
  const lists = inboxLists(
    [failedChat, approval('a1')],
    [
      update('done', 'turn-completed'),
      update('job', 'job-failure', { source: 'scheduler' }),
      update('stopped', 'turn-stopped'),
    ],
    false,
  );
  expect(needs(lists)).toEqual(['approval:a1', 'session-failed:t1']);
  // A stored notice is of its time; whether it still holds, nobody knows.
  expect(lists.finished.map(({ item }) => item.id)).toEqual([
    'done',
    'job',
    'stopped',
  ]);
});

test('an automation with an entry of its own is not listed a second time', () => {
  const job = (name: string) =>
    ({
      id: name,
      name,
      provider: 'builtin',
      enabled: true,
      lastRun: at(1),
      consecutiveFailures: 1,
    }) as unknown as SchedulerJob;
  const stopped = {
    ...failedChat,
    id: 'automation-stopped:1',
    kind: 'automation-stopped',
    source: { jobName: 'nightly', jobId: '1' },
  } as AttentionItem;
  const lists = inboxLists([stopped], [], true, [
    job('nightly'),
    job('weekly'),
  ]);
  expect(needs(lists)).toEqual([
    'automation-stopped:1',
    'automation:builtin:weekly',
  ]);
  expect(countNeeds(lists.needsYou)).toBe(2);
});

test("a failed run is finished work once its automation works, and its entry's until then", () => {
  const run = (id: string, link: string) =>
    update(id, 'job-failure', { source: 'scheduler', metadata: { link } });
  const failing = {
    id: 'weekly',
    name: 'weekly',
    provider: 'builtin',
    enabled: true,
    consecutiveFailures: 1,
  } as unknown as SchedulerJob;
  const lists = inboxLists(
    [],
    [
      run('over', '/automations?job=nightly&run=1'),
      run('still', '/automations?job=weekly&run=2'),
      run('nameless', '/automations'),
    ],
    true,
    [failing],
  );
  expect(needs(lists)).toEqual(['automation:builtin:weekly']);
  expect(lists.finished.map(({ item }) => item.id)).toEqual(['over']);
});

test('one chat is one thing and one card, however much is open in it', () => {
  const inChat = (item: AttentionItem, sessionId: string) =>
    ({ ...item, sessionId }) as AttentionItem;
  const lists = inboxLists(
    [
      inChat(approval('a1'), 't1'),
      approval('elsewhere'),
      inChat(approval('a2'), 't1'),
      inChat(failedChat, 't1'),
      // The engine's sign-in names the chat it was found in, and isn't its.
      {
        ...inChat(failedChat, 't1'),
        id: 'sign-in',
        signInNeeded: true,
        engine: 'codex',
      } as AttentionItem,
    ],
    [],
    true,
    undefined,
    // Not sent from this device, in the same chat: it adds nothing.
    [{ id: 'm1', text: 'Hello', why: 'Not sent', at: 1, sessionId: 't1' }],
  );
  expect(
    groupByChat(lists.needsYou).map(({ rows }) => rows.map(({ key }) => key)),
  ).toEqual([
    expect.arrayContaining(['unsent:m1', 'attention:session-failed:t1']),
    [expect.stringContaining('elsewhere')],
    ['attention:sign-in'],
  ]);
  expect(groupByChat(lists.needsYou)[0]?.rows).toHaveLength(4);
  expect(countNeeds(lists.needsYou)).toBe(3);
});

test('the heading counts chats: each one a restart cut off, a stored notice is finished work', () => {
  const cutOff = (id: string) =>
    ({
      ...failedChat,
      id,
      source: { threadId: id },
      restart: 'r1',
    }) as AttentionItem;
  const lists = inboxLists(
    [cutOff('a'), cutOff('b'), approval('a1')],
    [update('old', 'turn-failed', { metadata: { threadId: 'gone' } })],
    true,
  );
  expect(lists.needsYou).toHaveLength(3);
  expect(countNeeds(lists.needsYou)).toBe(3);
  expect(lists.finished.map(({ item }) => item.id)).toEqual(['old']);
});

test('an entry of an unknown kind stands with what needs the person', () => {
  const later = readAttentionItem({
    ...failedChat,
    id: 'later:1',
    kind: 'later',
    title: 'Something new',
  } as never);
  const lists = inboxLists([later, approval('a1')], [], true);
  expect(needs(lists)).toEqual(['approval:a1', 'later:1']);
  const asleep = { ...later, snoozedUntil: '2099-01-01T00:00:00.000Z' };
  expect(inboxLists([asleep], [], true).snoozedItems).toEqual([asleep]);
});

test('finished work keeps its order when somebody opens an older entry', () => {
  const lists = inboxLists(
    [],
    [
      update('newer', 'turn-completed', { createdAt: at(8), updatedAt: at(8) }),
      update('older', 'turn-completed', {
        createdAt: at(4),
        updatedAt: at(30),
      }),
    ],
    false,
  );
  expect(lists.finished.map(({ item }) => item.id)).toEqual(['newer', 'older']);
});

test('a failed chat is listed once, not again for its stored update', () => {
  const lists = inboxLists(
    [failedChat],
    [update('copy', 'turn-failed', { metadata: { threadId: 't1' } })],
    false,
  );
  expect(needs(lists)).toEqual(['session-failed:t1']);
  expect(lists.finished).toEqual([]);
});

test('a failure from before the counting stands apart, and setup is a notice', () => {
  const lists = inboxLists(
    [
      { ...failedChat, earlier: true } as AttentionItem,
      {
        ...failedChat,
        id: 'setup-incomplete:station',
        kind: 'setup-incomplete',
        source: { agentSlug: 'station' },
      } as unknown as AttentionItem,
    ],
    [],
    false,
  );
  expect(lists.needsYou).toEqual([]);
  expect(lists.earlier.map(({ id }) => id)).toEqual(['session-failed:t1']);
  expect(lists.standing.map(({ id }) => id)).toEqual([
    'setup-incomplete:station',
  ]);
});

test('snoozed entries leave both lists and stay findable', () => {
  const later = '2099-01-01T00:00:00.000Z';
  const lists = inboxLists(
    [approval('a1', { snoozedUntil: later }), approval('a2')],
    [
      update('sleeping', 'turn-completed', {
        status: 'pending',
        scheduledAt: later,
      }),
    ],
    true,
  );
  expect(needs(lists)).toEqual(['approval:a2']);
  expect(lists.finished).toEqual([]);
  expect(lists.snoozedItems.map(({ id }) => id)).toEqual(['approval:a1']);
  expect(lists.snoozedNotifications.map(({ id }) => id)).toEqual(['sleeping']);
});

test('an exact link finds its request, or says which kind is gone', () => {
  const items = [approval('a1')];
  const link = (query: string) =>
    linkedRequest(items, new URLSearchParams(query));
  expect(link('approval=a1').item?.id).toBe('approval:a1');
  expect(link('approval=gone')).toMatchObject({
    key: 'approval:gone',
    item: undefined,
    missing: 'That approval request is no longer available.',
  });
  expect(link('pairing=gone').missing).toMatch(/pairing request/);
  // Another Station resolves its own links.
  expect(link('approval=a1&station=other')).toEqual({});
  expect(link('')).toEqual({});
});

test("a chat's request is found by the engine's id, in that chat only", () => {
  const reference = (threadId: string, requestId: string) => ({
    threadId,
    requestId,
    requestEventId: `event-${requestId}`,
  });
  const asking = (threadId: string, inputReference?: unknown) =>
    ({
      ...approval('unused'),
      id: `needs_input:${threadId}`,
      kind: 'needs_input',
      source: { threadId },
      inputReference,
    }) as unknown as AttentionItem;
  const items = [
    approval('a1', { requestReference: reference('chat-1', 'req-1') }),
    approval('a2', { requestReference: reference('chat-2', 'req-1') }),
    asking('chat-3', reference('chat-3', 'question')),
    asking('chat-4'),
  ];
  const found = (query: string) =>
    linkedRequest(items, new URLSearchParams(query)).item?.id;
  expect(found('request=req-1&thread=chat-2')).toBe('approval:a2');
  expect(found('request=question&thread=chat-3')).toBe('needs_input:chat-3');
  // The entry can't name its request, but it is that chat's.
  expect(found('request=other&thread=chat-4')).toBe('needs_input:chat-4');
  // Another request of a chat whose entry does name one is not this one.
  expect(found('request=other&thread=chat-3')).toBeUndefined();
  expect(found('request=req-1&thread=chat-9')).toBeUndefined();
});

test.each([
  [390, 1],
  [859, 1],
  [860, 2],
  [1224, 2],
  [1699, 2],
  [1700, 3],
  [1984, 3],
])('a page %i px wide shows %i columns', (width, columns) => {
  expect(inboxColumns(width)).toBe(columns);
});
