import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { TASK_ROOM_SHARED_RESULT_VERSION } from '@kontourai/station-contracts/task-room-work';
import { expect, onTestFinished, test, vi } from 'vitest';
import { TASK_REVIEW_MIGRATION } from '../../../domain/migrations/023-task-review.js';
import { createSqliteTaskReviewStore } from '../../orchestration/task-review-store.js';
import {
  inspectSharedAnswerReviewSelection,
  selectSharedAnswerReviewText,
} from '../shared-answer-review-selection.js';
import {
  type SharedAnswerReviewAccess,
  TaskReviewModule,
} from '../task-review-module.js';

const markdown = 'Answer and hidden context';
const reference = {
  version: TASK_ROOM_SHARED_RESULT_VERSION,
  projectId: 'project',
  taskId: 'task',
  taskCreatedAt: '2026-12-12T12:00:00.000Z',
  conversationId: 'conversation',
  originSessionId: 'origin',
  sessionId: 'session',
  turnId: 'turn',
  sequence: 1,
  proposalDigest: 'a'.repeat(64),
  contentDigest: createHash('sha256').update(markdown).digest('hex'),
} as const;
const access: SharedAnswerReviewAccess = {
  reference,
  actorId: 'alice',
  shareId: '9276e367-1429-4418-b845-53b1239d9308',
  current: () => true,
  read: async () => ({ reference, markdown }),
};

function fixture() {
  const db = new DatabaseSync(':memory:');
  onTestFinished(() => db.close());
  db.exec(TASK_REVIEW_MIGRATION);
  const store = createSqliteTaskReviewStore(db);
  const unexpected = (): never => {
    throw new Error('Unexpected access outside the selected answer');
  };
  const reviews = new TaskReviewModule({
    store,
    logger: { warn: unexpected },
    memory: { readSummary: unexpected },
    outputs: { list: unexpected, read: unexpected, readContent: unexpected },
    readPlan: unexpected,
    freezePlan: unexpected,
    readAnswers: unexpected,
  });
  const create = async (operationId: string, body: string) => {
    const { threadId } = await reviews.createSharedAnswer(access, {
      operationId,
      body,
      anchor: {
        kind: 'text-quote',
        start: 0,
        end: 6,
        exact: 'Answer',
        prefix: '',
        suffix: ' and',
      },
    });
    return { threadId, ordinal: 1, body };
  };
  const select = (
    selection: Parameters<typeof selectSharedAnswerReviewText>[2],
    viewer = access,
  ) => selectSharedAnswerReviewText(reviews, viewer, selection);
  return { reviews, create, select };
}

test('returns only the consented comments in order, keeping line breaks and quotes inside each item', async () => {
  const { reviews, create, select } = fixture();
  const first = await create('first', 'One.');
  const second = await create('second', 'Do not send this.');
  const body = 'Add "why"\n3. quoted text';
  await reviews.appendSharedAnswer(
    { ...access, actorId: 'bob' },
    second.threadId,
    { kind: 'reply', operationId: 'reply', body },
  );
  const before = await reviews.readSharedAnswer(access);
  const read = vi.spyOn(reviews, 'readSharedAnswer');
  const selected = [{ ...second, ordinal: 2, body }, first];
  expect(await select(selected)).toBe(
    'Selected review comments:\n1. "Add \\"why\\"\\n3. quoted text"\n2. "One."',
  );
  expect(read).toHaveBeenCalledOnce();
  expect(await reviews.readSharedAnswer(access)).toEqual(before);
});

test('resolution blocks selection, reopening preserves ordinals and never turns a reason into feedback', async () => {
  const { reviews, create, select } = fixture();
  const first = await create('first', 'First.');
  const other = await create('other', 'Second.');
  const { threadId } = other;
  await reviews.appendSharedAnswer(access, threadId, {
    kind: 'resolved',
    operationId: 'done',
    reason: other.body,
  });
  expect(await select([first, other])).toBeUndefined();
  expect(
    await inspectSharedAnswerReviewSelection(reviews, access, [other, first]),
  ).toEqual({ kind: 'resolved' });
  expect(
    await inspectSharedAnswerReviewSelection(reviews, access, [
      other,
      { ...first, body: 'Wrong text' },
    ]),
  ).toBeUndefined();
  await reviews.appendSharedAnswer(access, threadId, {
    kind: 'reopened',
    operationId: 'back',
    reason: other.body,
  });
  await reviews.appendSharedAnswer(access, threadId, {
    kind: 'reply',
    operationId: 'again',
    body: 'New text',
  });
  for (const ordinal of [2, 3, 4, 5])
    expect(await select([first, { ...other, ordinal }])).toBeUndefined();
  expect(
    await select([other, { ...other, ordinal: 4, body: 'New text' }]),
  ).toBe('Selected review comments:\n1. "Second."\n2. "New text"');
});

test('no partial output on text drift, an unrelated thread or a changed publication, result or answer', async () => {
  const { create, select } = fixture();
  const first = await create('first', 'First.');
  const second = await create('second', 'Second.');
  for (const change of [
    { body: 'Second. ' },
    { threadId: '39f05e19-ef30-4960-ae69-f2a97273ee07' },
  ])
    expect(await select([first, { ...second, ...change }])).toBeUndefined();
  expect(
    await select([first], {
      ...access,
      shareId: 'ad8a423e-372e-4f08-a9fa-96142d0e365a',
    }),
  ).toBeUndefined();
  const newer = { ...reference, sequence: 2 };
  expect(
    await select([first], {
      ...access,
      reference: newer,
      read: async () => ({ reference: newer, markdown }),
    }),
  ).toBeUndefined();
  expect(
    await select([first], {
      ...access,
      read: async () => ({ reference, markdown: `${markdown}!` }),
    }),
  ).toBeUndefined();
});

test('rejects malformed, duplicate or excess selections before loading any history', async () => {
  const { create, select, reviews } = fixture();
  const one = await create('first', 'A');
  const read = vi.spyOn(reviews, 'readSharedAnswer');
  for (const invalid of [
    [],
    [one, one],
    [{ ...one, actorId: 'spoof' }],
    [{ ...one, body: ' ' }],
    [{ ...one, body: 'a'.repeat(4001) }],
    [{ ...one, ordinal: 0 }],
    [{ ...one, ordinal: 1.25 }],
    [{ ...one, ordinal: 201 }],
    Array.from({ length: 9 }, (_, i) => ({ ...one, ordinal: i + 1 })),
  ])
    expect(await select(invalid)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  const eight = await Promise.all(
    Array.from({ length: 8 }, (_, i) => create(`more-${i}`, 'ok')),
  );
  expect((await select(eight))?.split('\n')).toHaveLength(9);
});

test('the formatted UTF-8 byte limit includes labels, numbering and JSON escaping without truncating a comment', async () => {
  const { create, select } = fixture();
  const empty = 'Selected review comments:\n1. ""';
  const budget = 8192 - Buffer.byteLength(empty);
  const prefix = `${'海'.repeat(Math.floor(budget / 3) - 1)}\n`;
  const body = prefix + 'a'.repeat(budget - Buffer.byteLength(prefix) - 1);
  const exact = await create('exact', body);
  expect(await select([exact])).toBe(
    `Selected review comments:\n1. ${JSON.stringify(body)}`,
  );
  const over = await create('over', `${body}b`);
  expect(await select([over])).toBeUndefined();
});

test('captures the selection before awaiting review and withholds it if authority expires at release', async () => {
  const { reviews, create, select } = fixture();
  const one = await create('first', 'One.');
  const two = await create('second', 'Two.');
  const selection = [one];
  const result = select(selection);
  selection[0] = two;
  expect(await result).toBe('Selected review comments:\n1. "One."');
  const read = reviews.readSharedAnswer.bind(reviews);
  let current = true;
  vi.spyOn(reviews, 'readSharedAnswer').mockImplementationOnce(
    async (viewer) => {
      const threads = await read(viewer);
      current = false;
      return threads;
    },
  );
  expect(
    await select([one], { ...access, current: () => current }),
  ).toBeUndefined();
  expect(current).toBe(false);
});
