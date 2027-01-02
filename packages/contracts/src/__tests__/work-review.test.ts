import { expect, test } from 'vitest';
import type { ProjectWorkFacts, ProjectWorkTask } from '../work-follow-up.js';
import { compareWorkReview } from '../work-review.js';

const impact = { packageDigest: 'first', order: 'downstream-impact' } as const;
const observedAt = '2026-12-30T12:00:00Z';

function blocked(taskId: string, at: string, chats: string[]): ProjectWorkTask {
  const pullRequest = {
    host: 'forge.test',
    provider: 'github',
    repository: { owner: 'team', name: 'release' },
    ref: taskId,
  };
  return {
    taskId,
    title: taskId,
    taskCreatedAt: '2026-10-18T07:00:00Z',
    status: 'blocked',
    evidence: `/api/tasks/${taskId}`,
    blocker: { kind: 'pull-request-checks', pullRequest, at },
    pulls: [
      {
        ...pullRequest,
        origin: 'task-declared',
        observedAt,
        head: 'current',
        availability: 'observed',
        state: 'OPEN',
        waits: chats.map((chat) => ({ chat, since: at, until: 'merged' })),
      },
    ],
  };
}

function page(...tasks: ProjectWorkTask[]): ProjectWorkFacts {
  return {
    projectId: 'p',
    projectSlug: 'release',
    audience: 'private',
    revision: 'same',
    observedAt,
    coverage: 'complete',
    tasks,
    claims: null,
    coordinatorSlots: null,
    taskDependencies: 'unknown',
  };
}

test('one observation yields two choices, deduplicating chats and preserving the supplied revision', () => {
  const old = blocked('old', '2026-12-10T11:00:00Z', [
    'private-a',
    'private-a',
  ]);
  const recent = blocked('recent', '2026-12-19T10:00:00Z', [
    'private-b',
    'private-c',
  ]);
  const facts = page(old, recent);
  const before = structuredClone(facts);
  const result = compareWorkReview(facts, impact);
  expect(result.selected.proposed).toBe('recent');
  expect(
    result.selected.ranked.map((row) => row.linkedPullWaits?.count),
  ).toEqual([2, 1]);
  expect(result.alternative.proposed).toBe('old');
  expect(result.revision).toBe('same');
  expect(result.packageDigest).toBe('first');
  expect(result.selected.ranked[0]).toMatchObject({
    evidence: '/api/tasks/recent',
    linkedPullWaits: { change: { ref: 'recent', head: 'current', observedAt } },
  });
  expect(JSON.stringify(result)).not.toContain('private-');
  const swapped = compareWorkReview(facts, {
    ...impact,
    order: 'oldest-first',
  });
  expect(swapped.selected).toEqual(result.alternative);
  expect(swapped.alternative).toEqual(result.selected);
  expect(facts).toEqual(before);
});

test('unknown, stale, derived and unrelated waits stay separate from a recorded zero on a partial page', () => {
  const task = blocked('a', '2026-12-20T00:00:00Z', []);
  const pull = task.pulls![0];
  const facts = page(
    task,
    ...[
      { ...pull, waits: null },
      { ...pull, availability: 'stale' as const },
      { ...pull, state: 'MERGED' },
      { ...pull, origin: 'branch-derived' as const },
      { ...pull, host: 'other.test' },
    ].map((value, i) => ({ ...task, taskId: String(i), pulls: [value] })),
  );
  facts.coverage = 'page';
  const result = compareWorkReview(facts, impact);
  expect(result.coverage).toBe('page');
  expect(result.selected.proposed).toBeNull();
  expect(result.selected.deferred.map((row) => row.reason)).toEqual([
    'no-observed-waits',
    ...Array(5).fill('unknown-impact'),
  ]);
  expect(result.taskDependencies).toBe('unknown');
});

test('missing or impossible wait times and completed work never become recommendations', () => {
  const task = blocked('a', '2027-01-14T10:00:00Z', []);
  const { selected, alternative } = compareWorkReview(
    page(
      task,
      { ...task, taskId: 'b', blocker: undefined },
      { ...task, taskId: 'c', status: 'done' },
    ),
    impact,
  );
  expect(selected.proposed).toBeNull();
  expect(alternative.proposed).toBeNull();
  expect(alternative.deferred.map((row) => row.reason)).toEqual([
    'unknown-block-time',
    'unknown-block-time',
  ]);
  expect(compareWorkReview(page(), impact).selected).toEqual({
    order: 'downstream-impact',
    proposed: null,
    ranked: [],
    deferred: [],
  });
});
