import type { TaskListRecord } from '@kontourai/station-sdk';
import { expect, test } from 'vitest';
import { homeTaskStatus } from '../views/home/home-task-status';
import { buildHomeWorkItems } from '../views/home/home-view-model';
import { buildWorkFacts } from '../views/home/work-facts';
import { sessionSummary } from './helpers/session-summary';

const sessions = [
  sessionSummary({ threadId: 'parent' }),
  sessionSummary({
    threadId: 'first',
    conversationId: 'review',
    delegation: { taskId: 'helper', parentTaskId: 'parent' },
  }),
  sessionSummary({
    threadId: 'current',
    conversationId: 'review',
    updatedAt: '2026-12-20T01:00:00.000Z',
  }),
];
const remoteEnvironments = [
  { environmentId: 'away', environmentName: 'Away', sessions: [sessions[1]] },
];

function task(
  id: string,
  sessionId: string,
  ...workChatConversationIds: string[]
): TaskListRecord {
  return {
    id,
    sessionId,
    workChatConversationIds,
    title: id,
    projectId: 'project',
    description: '',
    createdBy: 'user',
    priority: 'normal',
    status: 'done',
    createdAt: sessions[0].createdAt,
    updatedAt: sessions[0].updatedAt,
  };
}

function homeItems(tasks: TaskListRecord[]) {
  return buildHomeWorkItems({
    tasks,
    sessions,
    remoteEnvironments,
    taskStatus: homeTaskStatus,
    retainTaskChildren: true,
    chats: {},
    agents: [],
  });
}

test.each([
  { match: 'no claim', tasks: [task('a', 'other')], root: 'parent' },
  { match: 'predecessor only', tasks: [task('a', 'first')], root: 'a' },
  {
    match: 'repeated links',
    tasks: [task('a', 'current', 'review', 'review')],
    root: 'a',
  },
  {
    match: 'shared conversation',
    tasks: [task('a', 'current', 'review'), task('b', 'other', 'review')],
    root: undefined,
  },
  {
    match: 'different executions',
    tasks: [task('a', 'first'), task('b', 'current')],
    root: undefined,
  },
])(
  'resolves the delegated handoff with $match and leaves the remote copy alone',
  ({ tasks, root }) => {
    const items = homeItems(tasks);
    const facts = buildWorkFacts({
      items,
      sessions,
      tasks,
      remoteEnvironments,
    });
    expect(facts.get('review')).toMatchObject({ hostDetails: true });
    expect(facts.get('review')?.runRootId).toBe(root);
    const remote = facts.get('remote:away:first');
    expect(remote?.hostDetails).toBe(false);
    expect(remote).not.toHaveProperty('runRootId');
  },
);

test('two occurrences of the same Task row make ownership ambiguous', () => {
  const tasks = [task('a', 'first', 'review')];
  const items = homeItems(tasks);
  const owner = items.find((item) => item.kind === 'task')!;
  const facts = buildWorkFacts({ items: [...items, owner], sessions, tasks });
  expect(facts.get('review')).toBeDefined();
  expect(facts.get('review')).not.toHaveProperty('runRootId');
});
