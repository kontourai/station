import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { expect, test } from 'vitest';
import { type ReadableTask, waitingTaskItems } from '../waiting-tasks.js';

const at = '2026-12-23T10:00:00.000Z';
const task = (id: string, extra: Partial<ReadableTask> = {}): ReadableTask =>
  ({
    id,
    projectId: 'billing-api',
    projectSlug: 'billing-api',
    title: id,
    description: '',
    priority: 'normal',
    status: 'todo',
    createdBy: 'person',
    createdAt: at,
    updatedAt: at,
    ...extra,
  }) as ReadableTask;
const session = (
  threadId: string,
  lifecycleState: string,
  extra: Record<string, unknown> = {},
) =>
  ({
    threadId,
    lifecycleState,
    status: 'idle',
    controlMode: 'station-owned',
    createdAt: at,
    updatedAt: at,
    ...extra,
  }) as unknown as OrchestrationSessionSummary;
const chatEntry = (threadId: string, extra: Partial<AttentionItem> = {}) =>
  ({
    id: `session-failed:${threadId}`,
    kind: 'session-failed',
    title: 'A chat',
    createdAt: at,
    updatedAt: at,
    source: { threadId },
    openHref: '/',
    ...extra,
  }) as AttentionItem;
const listed = (
  tasks: ReadableTask[],
  items: AttentionItem[] = [],
  sessions: OrchestrationSessionSummary[] = [],
) =>
  waitingTaskItems({
    tasks,
    items,
    sessionsById: new Map(sessions.map((entry) => [entry.threadId, entry])),
  }).map(({ source, waitsFor, state }) => [source.taskId, waitsFor, state]);

test('lists Tasks that are blocked, up for review or ask something', () => {
  expect(
    listed([
      task('blocked', { status: 'blocked' }),
      task('review', { status: 'review' }),
      task('verification', { status: 'verification' }),
      task('question', { status: 'in_progress', openQuestionCount: 1 }),
      task('todo'),
      task('working', { status: 'in_progress' }),
      task('done', { status: 'done', openQuestionCount: 1 }),
      task('canceled', { status: 'canceled' }),
    ]),
  ).toEqual([
    ['blocked', 'blocked', 'Marked blocked'],
    ['review', 'review', 'Marked for review'],
    ['verification', 'review', 'Marked for review'],
    ['question', 'answer', expect.any(String)],
  ]);
});

test.each([
  ['waits', {}],
  ['is put off', { snoozedUntil: '2099-01-01T00:00:00.000Z' }],
])('a Task whose own chat %s is not listed a second time', (_, extra) => {
  const blocked = task('blocked', { status: 'blocked', sessionId: 't1' });
  expect(listed([blocked], [chatEntry('t1', extra)])).toEqual([]);
  // Another chat's entry says nothing about this Task.
  expect(listed([blocked], [chatEntry('other', extra)])).toHaveLength(1);
});

test('a chat continued in a later session is still the same chat', () => {
  const sessions = [
    session('t1', 'completed', {
      conversationId: 'c1',
      currentSessionId: 't2',
    }),
    session('t2', 'failed', { conversationId: 'c1' }),
  ];
  const review = task('review', { status: 'review', sessionId: 't1' });
  expect(listed([review], [chatEntry('t2')], sessions)).toEqual([]);
});

test.each([
  ['opened', { acknowledgedAt: at }],
  ['from before failures were counted', { earlier: true as const }],
])(
  'a broken run that is %s no longer asks; the Task itself may',
  (_, extra) => {
    const sessions = [session('t1', 'failed'), session('t2', 'failed')];
    expect(
      listed(
        [
          task('working', { status: 'in_progress', sessionId: 't1' }),
          task('blocked', { status: 'blocked', sessionId: 't2' }),
        ],
        [chatEntry('t1', extra), chatEntry('t2', extra)],
        sessions,
      ),
    ).toEqual([['blocked', 'blocked', 'Marked blocked']]);
  },
);
