import { expect, test } from 'vitest';
import {
  type AttentionItem,
  attentionCountForProject,
  attentionProjectCounts,
  isNeedsYouAttentionItem,
  isTaskWaiting,
  needsYou,
} from '../attention';
import type { TaskStatus } from '../task-graph';

const classified = {
  approval: true,
  'automation-stopped': true,
  'device-pairing': true,
  'gate-blocked': false,
  'gate-exception': true,
  'gate-review': true,
  'gate-route-back': false,
  needs_input: true,
  'plugin-lifecycle-proposal': true,
  'proposed-change': true,
  'pull-request-feedback': false,
  review_pending: true,
  'session-failed': false,
  'setup-incomplete': false,
  'task-question': true,
  'tool-request': true,
} satisfies Record<AttentionItem['kind'], boolean>;

test('every attention kind is classified once as Needs you or an update', () => {
  for (const kind of Object.keys(classified) as AttentionItem['kind'][]) {
    expect(isNeedsYouAttentionItem({ kind }), kind).toBe(classified[kind]);
    expect(
      isNeedsYouAttentionItem({ kind, acknowledgedAt: '2026-12-08T00:00:00Z' }),
      kind,
    ).toBe(false);
    expect(
      isNeedsYouAttentionItem({ kind, snoozedUntil: '2026-12-09T00:00:00Z' }),
      kind,
    ).toBe(false);
  }
});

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

/** One chat asks three things, a second asks one, and a device wants in. */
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

test('requests, chats and one chat are answered from the same open requests', () => {
  const needs = needsYou({ items });

  expect(needs.requests).toBe(5);
  expect(needs.chats).toBe(2);
  expect([...needs.requestsByProject]).toEqual([['ferry', 2]]);
  expect(needs.requestsOf(['first'])).toBe(3);
  expect(needs.requestsOf(['later'])).toBe(1);
  expect(needs.requestsOf(['second'])).toBe(1);
  expect(needs.requestsOf(['third'])).toBe(0);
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
  expect(needs.chatsOf(['first', 'third'])).toBe(1);
  expect(needs.chatsOf(['first', 'later', 'second', 'task', 'run'])).toBe(
    needs.chats,
  );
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
  const onTask = question('q', {
    kind: 'task-question',
    sessionId: 'run',
    source: { taskId: 'task', key: 'tier', version: 1 },
  });
  const needs = needsYou({ items: [onTask] });

  expect(needs).toMatchObject({ requests: 1, chats: 1 });
  expect(needs.requestsOf(['task'])).toBe(1);
  expect(needs.requestsOf(['run'])).toBe(0);
  expect(
    needsYou({ items: [onTask, question('a', { sessionId: 'run' })] }),
  ).toMatchObject({ requests: 2, chats: 1 });
  expect(needsYou({ items: [{ ...onTask, sessionId: undefined }] }).chats).toBe(
    1,
  );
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
