import type { WorkItem } from '@kontourai/station-contracts/work-follow-up';
import { expect, test } from 'vitest';
import { buildWorkGroups, trackerUrl } from '../work-follow-up-model';

const at = '2026-11-01T00:00:00.000Z';
const app: WorkItem = {
  key: 'feature',
  task: {
    title: 'Mobile sign-in',
    taskId: 'a',
    taskCreatedAt: at,
    updatedAt: at,
    status: 'in_progress',
    references: [],
    tracker: 'github:Team/App#22',
  },
  pulls: [],
  chats: [],
  commitments: [],
};
const child: WorkItem = {
  ...app,
  key: 'child',
  task: {
    ...app.task!,
    taskId: 'b',
    title: 'Repair iOS',
    tracker: 'https://github.com/team/app/issues/22',
    parent: { taskId: 'a', taskCreatedAt: at },
    agent: 'Builder',
    status: 'blocked',
  },
};
test('one feature can be traced by parent, source, agent and blocker', () => {
  const items = [app, child];
  expect(buildWorkGroups(items, [], 'task', 'all', '', 0)[0].rows).toHaveLength(
    2,
  );
  expect(buildWorkGroups(items, [], 'tracker', 'all', '', 0)).toHaveLength(1);
  expect(
    buildWorkGroups(items, [], 'agent', 'attention', 'builder', 0)[0].rows[0]
      .item,
  ).toBe(child);
  expect(trackerUrl('https://me:private@example.com/i')).toBeUndefined();
  expect(trackerUrl('javascript:alert(1)')).toBeUndefined();
});
test('the project board shows only namespaced unstarted items and never merges equal numbers across repos', () => {
  const issue = {
    id: '22',
    title: 'Another fix',
    status: 'ready' as const,
    provider: {
      kind: 'flow-agents-github' as const,
      id: 'external',
      label: 'GitHub',
    },
  };
  const groups = buildWorkGroups(
    [app],
    [
      { ...issue, workItemRef: 'github:team/other#22' },
      { ...issue, workItemRef: '22' },
    ],
    'tracker',
    'all',
    '',
    0,
  );
  expect(groups).toHaveLength(2);
  expect(groups.find((g) => g.issue)?.rows).toHaveLength(0);
});
