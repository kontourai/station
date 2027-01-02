import { expect, test } from 'vitest';
import {
  type AttentionItem,
  attentionCountForProject,
  attentionProjectCounts,
  automationsNeedingPerson,
  canMarkAttentionItemDone,
  isAttentionRequest,
  isNeedsYouAttentionItem,
  isTaskWaiting,
  needsYou,
  needsYouKey,
  readAttentionItem,
} from '../attention';
import type { TaskStatus } from '../task-graph';

test('an engine that needs a sign-in counts for the person, not for a Project', () => {
  const item = {
    id: 'session-failed:t',
    kind: 'session-failed',
    title: 'Fix the login redirect',
    createdAt: '2026-12-08T00:00:00Z',
    updatedAt: '2026-12-08T00:00:00Z',
    projectSlug: 'alpha',
    openHref: '/',
    source: { threadId: 't' },
    signInNeeded: true,
  } as AttentionItem;
  expect(isNeedsYouAttentionItem(item)).toBe(true);
  expect(
    isNeedsYouAttentionItem({
      ...item,
      acknowledgedAt: '2026-12-09T00:00:00Z',
    }),
  ).toBe(false);
  expect(attentionCountForProject([item], 'alpha')).toBe(0);
  expect(attentionProjectCounts([item]).size).toBe(0);
  // The row stands for the engine, so the chat it was found in isn't asking.
  const needs = needsYou({ items: [{ ...item, sessionId: 't' }] });
  expect(needs).toMatchObject({ requests: 1, chats: 0 });
  expect(needs.requestsOf(['t'])).toBe(0);
  expect(needs.chatsOf(['t'])).toBe(0);
  expect(needs.requestsByProject.size).toBe(0);
});

const at = '2026-12-26T00:00:00Z';
const question = (
  id: string,
  extra: Partial<AttentionItem> = {},
): AttentionItem =>
  ({
    id,
    kind: 'needs_input',
    title: id,
    createdAt: at,
    updatedAt: at,
    openHref: '/',
    source: { threadId: id },
    ...extra,
  }) as AttentionItem;

/** One chat asks three things, a second asks one, a third failed, and a device wants in. */
const items = [
  question('a1', { sessionId: 'first', projectSlug: 'ferry' }),
  question('a2', { sessionId: 'first', projectSlug: 'ferry' }),
  question('a3', { sessionId: 'later', conversationId: 'first' }),
  question('b1', { sessionId: 'second' }),
  question('device', { kind: 'device-pairing' }),
  question('done', { sessionId: 'third', acknowledgedAt: at }),
  question('later', { sessionId: 'third', snoozedUntil: at }),
  question('failed', { kind: 'session-failed', sessionId: 'third' }),
];

test('a chat counts once, however much is open in it', () => {
  const needs = needsYou({ items });

  // Three chats, and the device that wants in.
  expect(needs.requests).toBe(4);
  expect(needs.chats).toBe(3);
  expect([...needs.requestsByProject]).toEqual([['ferry', 1]]);
  expect(needs.requestsOf(['first'])).toBe(3);
  expect(needs.requestsOf(['later'])).toBe(1);
  expect(needs.requestsOf(['second'])).toBe(1);
  expect(needs.requestsOf(['third'])).toBe(1);
});

test('aliases match each entry once, even when the same request appears twice', () => {
  const request = question('one', { conversationId: 'chat', sessionId: 'run' });
  const read = {
    items: [request, request, question('two', { sessionId: 'run' })],
  };
  const needs = needsYou(read);
  const ids = ['run', undefined, 'chat', 'run'];
  expect(needs.requestsOf(ids.values())).toBe(3);
  expect(needs.chatsOf(ids.values())).toBe(2);

  read.items.splice(0, 2);
  const next = needsYou(read);
  expect(next.requestsOf(ids.values())).toBe(1);
  expect(next.requestsOf(['chat'])).toBe(0);
  expect(needs.requestsOf(['chat'])).toBe(2);
});

test('a heading counts the chats of its own rows as the total does', () => {
  const needs = needsYou({
    items: [
      ...items,
      question('q', {
        kind: 'task-question',
        sessionId: 'run',
        source: { taskId: 'task', key: 'tier', version: 1 },
      }),
      question('approval', { sessionId: 'run' }),
    ],
  });

  // A Task and its own chat are one. Two chats folded into a row stay two.
  expect(needs.chatsOf(['task', 'run'])).toBe(1);
  expect(needs.chatsOf(['first', 'second'])).toBe(2);
  expect(needs.chatsOf(['first', 'third'])).toBe(2);
  expect(
    needs.chatsOf(['first', 'later', 'second', 'third', 'task', 'run']),
  ).toBe(needs.chats);
});

test('a chat without a known id is never given the requests that have no chat', () => {
  expect(needsYou({ items }).requestsOf([undefined])).toBe(0);
  expect(needsYou({ items }).requestsOf([])).toBe(0);
});

test('the Station’s own numbers win over a recount of the rows it sent', () => {
  const needs = needsYou({
    items,
    needsYouCount: 9,
    needsYouCountByProject: { harbour: 4 },
  });

  expect(needs.requests).toBe(9);
  expect([...needs.requestsByProject]).toEqual([['harbour', 4]]);
});

test('a question left on a Task belongs to the Task, and is one chat with its run', () => {
  const withoutRun = question('q', {
    kind: 'task-question',
    source: { taskId: 'task', key: 'tier', version: 1 },
  });
  const onTask = { ...withoutRun, sessionId: 'run' };
  const needs = needsYou({ items: [onTask] });

  expect(needs).toMatchObject({ requests: 1, chats: 1 });
  expect(needs.requestsOf(['task'])).toBe(1);
  expect(needs.requestsOf(['run'])).toBe(0);
  expect(
    needsYou({ items: [onTask, question('a', { sessionId: 'run' })] }),
  ).toMatchObject({ requests: 1, chats: 1 });
  expect(needsYou({ items: [withoutRun] }).chats).toBe(1);
});

test('before the first read nothing is known, which is not the same as nothing', () => {
  expect(needsYou(undefined)).toMatchObject({
    known: false,
    requests: 0,
    chats: 0,
  });
  expect(needsYou({ items: [] })).toMatchObject({ known: true, requests: 0 });
});

test('a Task waits when blocked or ready for review, unless it asks or its agent runs', () => {
  const waiting = {
    triage: false,
    todo: false,
    ready: false,
    in_progress: false,
    blocked: true,
    review: true,
    verification: true,
    done: false,
    canceled: false,
  } satisfies Record<TaskStatus, boolean>;
  for (const status of Object.keys(waiting) as TaskStatus[]) {
    const quiet = { requests: 0, running: false };
    expect(isTaskWaiting(status, quiet), status).toBe(waiting[status]);
    expect(isTaskWaiting(status, { ...quiet, requests: 1 }), status).toBe(
      false,
    );
    expect(isTaskWaiting(status, { ...quiet, running: true }), status).toBe(
      false,
    );
  }
});

/** Whether each kind counts, and whether it asks for an answer. */
const rules = {
  'access-tokens-waiting': { counts: true, asks: true },
  approval: { counts: true, asks: true },
  'automation-stopped': { counts: true, asks: true },
  'automations-held': { counts: true, asks: true },
  'device-pairing': { counts: true, asks: true },
  // Counts until it is done or moved; opening it is not enough.
  'follow-up-due': { counts: true, asks: false },
  'gate-blocked': { counts: true, asks: false },
  'gate-exception': { counts: true, asks: true },
  'task-question': { counts: true, asks: true },
  'gate-review': { counts: true, asks: true },
  'gate-route-back': { counts: true, asks: false },
  'login-owner': { counts: true, asks: true },
  'device-owner': { counts: true, asks: true },
  // Counts until it was sent again, edited or removed.
  'message-delivery': { counts: true, asks: false },
  needs_input: { counts: true, asks: true },
  notice: { counts: true, asks: false },
  'plugin-lifecycle-proposal': { counts: true, asks: true },
  'proposed-change': { counts: true, asks: true },
  'pull-request-feedback': { counts: true, asks: false },
  review_pending: { counts: true, asks: true },
  'session-failed': { counts: true, asks: false },
  // Still true after any press here, so it would never leave the number.
  'setup-incomplete': { counts: false, asks: false },
  // Counts until the Task is answered, moved on or finished.
  'tool-request': { counts: true, asks: true },
} satisfies Record<AttentionItem['kind'], { counts: boolean; asks: boolean }>;

const kinds = Object.keys(rules) as AttentionItem['kind'][];
const item = (
  kind: AttentionItem['kind'],
  extra: Record<string, unknown> = {},
) => ({ kind, ...extra }) as AttentionItem;

test.each(kinds)('%s counts and asks as listed', (kind) => {
  expect(isNeedsYouAttentionItem(item(kind))).toBe(rules[kind].counts);
  expect(isAttentionRequest(item(kind))).toBe(rules[kind].asks);
});

test.each([
  { acknowledgedAt: '2026-12-08T00:00:00Z' },
  { snoozedUntil: '2026-12-09T00:00:00Z' },
])('nothing counts or asks once it is dealt with: %j', (state) => {
  for (const kind of kinds) {
    expect(isNeedsYouAttentionItem(item(kind, state)), kind).toBe(false);
    expect(isAttentionRequest(item(kind, state)), kind).toBe(false);
  }
});

test('a failure from before the counting began is listed but not counted', () => {
  const earlier = item('session-failed', { earlier: true });
  expect(isNeedsYouAttentionItem(earlier)).toBe(false);
  expect(canMarkAttentionItemDone(earlier)).toBe(true);
});

test('what failed or was cut off can be marked done; a request cannot', () => {
  const cutOff = item('needs_input', { interrupted: { conversationId: 'c' } });
  expect(isNeedsYouAttentionItem(cutOff)).toBe(true);
  expect(isAttentionRequest(cutOff)).toBe(false);
  expect(canMarkAttentionItemDone(cutOff)).toBe(true);
  expect(canMarkAttentionItemDone(item('session-failed'))).toBe(true);
  for (const kind of kinds.filter((kind) => rules[kind].asks))
    expect(canMarkAttentionItemDone(item(kind)), kind).toBe(false);
});

test('a due follow-up or a waiting Task cannot be marked done from a list', () => {
  expect(canMarkAttentionItemDone(item('follow-up-due'))).toBe(false);
  expect(canMarkAttentionItemDone(item('message-delivery'))).toBe(false);
});

const fromNewerStation = (extra: Record<string, unknown> = {}) =>
  readAttentionItem({
    id: 'later:1',
    kind: 'from-a-newer-station',
    title: 'Three automations are held',
    body: 'They run again once you decide.',
    createdAt: '2026-12-23T10:00:00.000Z',
    updatedAt: '2026-12-23T11:00:00.000Z',
    projectSlug: 'web',
    source: { secret: 'not shown' },
    openHref: '/automations',
    ...extra,
  } as never);

test('a kind this build does not know is a notice that counts', () => {
  const notice = fromNewerStation();
  expect(notice).toEqual({
    id: 'later:1',
    kind: 'notice',
    title: 'Three automations are held',
    body: 'They run again once you decide.',
    createdAt: '2026-12-23T10:00:00.000Z',
    updatedAt: '2026-12-23T11:00:00.000Z',
    projectSlug: 'web',
    source: { kind: 'from-a-newer-station' },
    openHref: '/automations',
  });
  expect(isNeedsYouAttentionItem(notice)).toBe(true);
  expect([...attentionProjectCounts([notice])]).toEqual([['web', 1]]);
  // Nobody here knows what finishing it means, so no list offers it.
  expect(canMarkAttentionItemDone(notice)).toBe(false);
  expect(
    isNeedsYouAttentionItem(
      fromNewerStation({ snoozedUntil: '2099-01-01T00:00:00.000Z' }),
    ),
  ).toBe(false);
});

test.each(['toString', '__proto__', 7, undefined])(
  'an unreadable kind (%s) still becomes a notice',
  (kind) => {
    expect(fromNewerStation({ kind }).kind).toBe('notice');
  },
);

test('a notice shows even without the usual fields', () => {
  expect(
    fromNewerStation({
      title: ' ',
      body: { a: 1 },
      createdAt: undefined,
      updatedAt: 'soon',
      projectSlug: 7,
    }),
  ).toEqual({
    id: 'later:1',
    kind: 'notice',
    title: 'Something needs you',
    createdAt: '1970-01-01T00:00:00.000Z',
    updatedAt: '1970-01-01T00:00:00.000Z',
    source: { kind: 'from-a-newer-station' },
    openHref: '/automations',
  });
});

test.each([
  'https://elsewhere.test',
  '//elsewhere.test',
  '/\\elsewhere.test',
  'javascript:alert(1)',
])('a notice never leads out of the app (%s)', (openHref) => {
  expect(fromNewerStation({ openHref })).not.toHaveProperty('openHref');
});

test('a known kind is passed on as it is', () => {
  const known = item('session-failed', { title: 'Export' });
  expect(readAttentionItem(known)).toBe(known);
});

test('what a number counts, a list can group by', () => {
  const open = items.filter(isNeedsYouAttentionItem);
  expect(open.map(needsYouKey)).toEqual([
    'first',
    'first',
    'first',
    'second',
    'device',
    'third',
  ]);
  expect(new Set(open.map(needsYouKey)).size).toBe(
    needsYou({ items }).requests,
  );
});

test('a Project counts its failures with its requests', () => {
  const counts = attentionProjectCounts([
    item('approval', { id: 'a', projectSlug: 'web' }),
    item('session-failed', { id: 'b', projectSlug: 'web' }),
    item('session-failed', { id: 'c', projectSlug: 'web' }),
    item('session-failed', { id: 'd', projectSlug: 'web', earlier: true }),
    item('session-failed', { id: 'e', projectSlug: 'docs' }),
  ]);
  expect([...counts]).toEqual([
    ['web', 3],
    ['docs', 1],
  ]);
});

test('each chat one restart cut off counts, though a list shows them as one row', () => {
  const cut = (id: string, restart: string, projectSlug?: string) =>
    question(id, {
      sessionId: id,
      restart,
      projectSlug,
      interrupted: { conversationId: id },
    } as Partial<AttentionItem>);
  const needs = needsYou({
    items: [
      cut('one', 'first', 'web'),
      cut('two', 'first', 'web'),
      cut('three', 'second', 'docs'),
      question('asks', { sessionId: 'four' }),
    ],
  });
  expect(needs).toMatchObject({ requests: 4, chats: 4 });
  expect(needs.requestsOf(['two'])).toBe(1);
  expect([...needs.requestsByProject]).toEqual([
    ['web', 2],
    ['docs', 1],
  ]);
});

test('automations that failed are in the one number, beside no other', () => {
  expect(needsYou({ items, automationsNeedingYou: 2 }).requests).toBe(6);
  expect(
    needsYou({ items, needsYouCount: 9, automationsNeedingYou: 2 }).requests,
  ).toBe(11);
});

test("an automation that won't run counts in its own entry, never again as a failed one", () => {
  const job = { enabled: true, consecutiveFailures: 2 };
  const jobs = [
    { ...job, name: 'held', wontRun: 'no-creator' as const },
    { ...job, name: 'failed' },
  ];
  const names = (items: AttentionItem[]) =>
    automationsNeedingPerson(jobs, items).map(({ name }) => name);
  expect(names([item('automations-held')])).toEqual(['failed']);
  // Without that entry, which only the owner has, nothing else counts it.
  expect(names([])).toEqual(['held', 'failed']);
});

test('the messages of one chat that were not sent are one request, and say how many', () => {
  const needs = needsYou({
    items: [
      question('run', { conversationId: 'chat' }),
      question('unsent', {
        kind: 'message-delivery',
        sessionId: 'run',
        conversationId: 'chat',
        count: 2,
        notSent: 2,
        source: { threadId: 'run', clientTurnIds: ['one', 'two'] },
      } as Partial<AttentionItem>),
    ],
  });
  expect(needs.requestsOf(['chat'])).toBe(2);
  expect(needs.chatsOf(['chat'])).toBe(1);
  expect(needs.notSentOf(['chat'])).toBe(2);
  expect(needs.notSentOf(['other'])).toBe(0);
});
