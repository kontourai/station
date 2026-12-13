import { expect, test } from 'vitest';
import {
  pullSignal,
  type WorkItem,
  type WorkPull,
  workSignal,
} from '../work-follow-up.js';

const at = '2026-12-12T15:00:00Z';
const now = Date.parse(at);
const pr: WorkPull = {
  provider: 'github',
  host: 'github.com',
  repository: { owner: 'org', name: 'app' },
  ref: '22',
  origin: 'explicit',
  waits: [{ chat: 'a', since: at, until: 'merged' }],
  snapshot: {
    title: 'PR',
    pullRequestState: 'OPEN',
    observedAt: at,
    checks: 'pending',
  },
};
const item: WorkItem = {
  key: 'task',
  task: {
    taskId: '1',
    taskCreatedAt: at,
    status: 'verification',
    updatedAt: at,
    title: 'Feature',
    references: [],
  },
  chats: [],
  pulls: [pr],
  commitments: [],
};
test('an active watch stays distinct from missing, stale and actionable evidence', () => {
  expect(pullSignal(pr, now).state).toBe('watching');
  expect(pullSignal({ ...pr, waits: [] }, now).reason).toBe('No active watch');
  expect(pullSignal({ ...pr, snapshot: undefined }, now).state).toBe(
    'attention',
  );
  expect(pullSignal(pr, now + 16 * 60000).reason).toBe('Check status again');
  expect(
    pullSignal({ ...pr, snapshot: { ...pr.snapshot!, checks: 'failing' } }, now)
      .urgent,
  ).toBe(true);
  expect(
    pullSignal(
      {
        ...pr,
        snapshot: {
          ...pr.snapshot!,
          checks: 'passing',
          mergeability: 'mergeable',
          isDraft: false,
          reviewGateSatisfied: true,
          landing: { state: 'not-queued' },
        },
      },
      now,
    ).reason,
  ).toContain('Ready');
});
test('merge is separate from Task completion and a private follow-up', () => {
  const merged = {
    ...item,
    pulls: [
      { ...pr, snapshot: { ...pr.snapshot!, pullRequestState: 'MERGED' } },
    ],
  };
  expect(workSignal(merged, now).reason).toBe('Merged · confirm Task');
  const done = { ...merged, task: { ...item.task!, status: 'done' as const } };
  expect(workSignal(done, now).state).toBe('done');
  const note = {
    id: '1',
    source: { task: done.task },
    history: [
      {
        owner: 'Me',
        next: 'Verify rollout',
        resume: 'Monday',
        at,
        complete: false,
      },
    ],
  };
  expect(workSignal({ ...done, commitments: [note] }, now).reason).toBe(
    'Merged · follow-up open',
  );
  expect(
    workSignal(
      {
        ...item,
        chats: [{ id: 'a', sessionId: 'a', state: 'settled' }],
        pulls: [],
      },
      now,
    ).state,
  ).toBe('attention');
});
