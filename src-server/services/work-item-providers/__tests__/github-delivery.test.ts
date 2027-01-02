import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createTaskWriteBackRoutes } from '../../../routes/orchestration/task-write-back.js';
import { EventStore } from '../../orchestration/event-store.js';
import { TaskGraphService } from '../../projects/task-graph-service.js';
import { githubDelivery } from '../github-delivery.js';

const temp = trackTempDirs();
const events: EventStore[] = [];
afterEach(async () => {
  for (const store of events.splice(0)) await store.close();
});
async function fixture() {
  const dir = temp('station-github-write-');
  const database = new EventStore(join(dir, 'events.sqlite'));
  events.push(database);
  const store = database.taskWriteBackStore();
  const graph = new TaskGraphService(dir, {
    resolveProjectWorkspace: () => dir,
  });
  const { task } = await graph.createTaskForWorkItem(
    {
      projectId: 'demo',
      title: 'Review',
      workItemRef: 'github:acme/demo#4',
      createdBy: 'user',
      sourceProvider: 'github',
    },
    new Date().toISOString(),
  );
  const request = {
    taskId: task.id,
    projectId: task.projectId,
    taskCreatedAt: task.createdAt,
  };
  const state = {
    account: 'sam',
    push: true,
    enabled: true,
    visible: true,
    canRead: true,
    project: 'demo',
    lost: false,
    stable: true,
    hasTarget: true,
    receiptAuthor: 0,
    summary: '',
    gates: false,
    label: 'status:ready',
    node: 'NODE_4',
    afterCheck: false,
  };
  const writes: string[][] = [];
  let reads = 0;
  const run = vi.fn(async (_cmd: string, args: string[]) => {
    expect(state.enabled && state.visible).toBe(true);
    if (args[0] === 'api') {
      reads++;
      const path = args.at(-1);
      if (path?.startsWith('repos/acme/demo/labels/')) {
        return {
          stdout: JSON.stringify({
            name: state.hasTarget
              ? decodeURIComponent(path.split('/').at(-1)!)
              : 'blocked',
          }),
          stderr: '',
        };
      }
      if (path === 'repos/acme/demo/issues/4/comments?per_page=100') {
        return {
          stdout: JSON.stringify([
            { user: { id: state.receiptAuthor }, body: writes[0]?.[6] },
          ]),
          stderr: '',
        };
      }
      const data =
        path === 'user'
          ? { login: state.account, id: 9 }
          : path === 'repos/acme/demo'
            ? {
                full_name: 'acme/demo',
                archived: false,
                has_issues: true,
                permissions: { push: state.push },
              }
            : path === 'repos/acme/demo/issues/4'
              ? {
                  number: 4,
                  node_id: state.node,
                  html_url: 'https://github.com/acme/demo/issues/4',
                  title: 'Test issue',
                  body: 'Private',
                  state: 'open',
                  labels: [{ name: state.label }],
                }
              : undefined;
      if (!data) throw new Error(`Unexpected read: ${path}`);
      if (path === 'repos/acme/demo/issues/4' && state.afterCheck)
        state.account = 'other';
      return { stdout: JSON.stringify(data), stderr: '' };
    }
    writes.push(args);
    if (state.lost)
      throw new Error('Lost reply. No private detail should leak.');
    if (args[1] === 'edit' && state.stable) state.label = 'status:todo';
    return {
      stdout: 'https://github.com/acme/demo/issues/4#issuecomment-321',
      stderr: '',
    };
  });
  const app = createTaskWriteBackRoutes({
    runtime: {
      personTaskReviewAccess: async () => ({
        kind: 'granted',
        staleOutcome: { kind: 'not-found' },
        write: {
          ...request,
          author: { kind: 'person', principalId: 'owner' },
          beforeCommit: () => state.visible,
        },
      }),
    },
    store,
    logger: { warn() {} },
    delivery: {
      graph,
      enabled: () => state.enabled,
      authority: (c, project) => ({
        project,
        person: 'owner',
        current: () => state.enabled && state.visible,
        signal: c.req.raw.signal,
      }),
      github: (scope, ref, repo) => githubDelivery(scope, ref, repo, run),
      repository: async () => ({ owner: 'acme', name: state.project }),
      canRead: () => state.canRead,
      summary: () => state.summary || undefined,
      providers: () => [],
      gatesPassed: async () => state.gates,
    },
  });
  const post = async (
    revision?: string,
    comment = 'A reviewed note',
    action = comment ? 'comment' : 'status',
  ) => {
    const response = await app.request(`/${task.id}/write-back`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskCreatedAt: task.createdAt,
        comment,
        action,
        revision,
      }),
    });
    const body = (await response.json()) as {
      data?: {
        revision: string;
        actor: string;
        content: string;
        blocked?: string;
      };
      error?: string;
      code?: string;
    };
    return { status: response.status, ...body };
  };
  return {
    post,
    history: () => store.list(request),
    state,
    writes,
    reads: () => reads,
    task,
    graph,
  };
}

test('off, missing authority and a changed origin cannot read the GitHub issue', async () => {
  const f = await fixture();
  f.state.enabled = false;
  expect(await f.post()).toMatchObject({
    status: 404,
    code: 'feature_preview_disabled',
  });
  f.state.enabled = true;
  f.state.visible = false;
  expect((await f.post()).status).toBe(404);
  f.state.visible = true;
  f.state.project = 'other';
  expect((await f.post()).status).toBe(422);
  expect(f.reads()).toBe(0);
  expect(f.history()).toEqual([]);
});

test('an account with read access alone cannot apply a status change, even with the preview revision', async () => {
  const f = await fixture();
  f.state.push = false;
  const preview = await f.post(undefined, '');
  expect(preview.data?.blocked).toContain('lacks repository triage access');
  expect(f.history()).toEqual([]);
  expect((await f.post(preview.data!.revision, '')).status).toBe(200);
  expect(f.history()).toMatchObject([{ state: 'failed' }]);
  expect(f.writes).toEqual([]);
});

test('the reviewed actor, issue identity and text must still match before sending', async () => {
  const f = await fixture();
  const preview = await f.post();
  expect(preview).toMatchObject({
    status: 200,
    data: { actor: '@sam', content: 'A reviewed note' },
  });
  expect(f.writes).toEqual([]);
  expect(f.history()).toEqual([]);
  const revision = preview.data!.revision;
  expect((await f.post(revision, 'changed')).status).toBe(409);
  f.state.account = 'other';
  expect((await f.post(revision)).status).toBe(409);
  f.state.account = 'sam';
  f.state.node = 'different';
  expect((await f.post(revision)).status).toBe(409);
  expect(f.writes).toEqual([]);
  f.state.node = 'NODE_4';
  const replies = await Promise.all([f.post(revision), f.post(revision)]);
  expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(f.writes).toEqual([
    [
      'issue',
      'comment',
      '4',
      '--repo',
      'acme/demo',
      '--body',
      expect.stringContaining('A reviewed note'),
    ],
  ]);
  expect(f.history()).toMatchObject([
    {
      state: 'succeeded',
      initiatedBy: { id: 'owner' },
      target: { destination: 'github:acme/demo#4' },
    },
  ]);
});

test('a lost response blocks replay and does not change the local Task', async () => {
  const f = await fixture();
  const revision = (await f.post()).data!.revision;
  f.state.lost = true;
  expect((await f.post(revision)).error).toContain('unconfirmed');
  expect((await f.post(revision)).status).toBe(409);
  expect(f.writes).toHaveLength(1);
  expect(f.history()).toMatchObject([
    { state: 'failed', failureReason: expect.stringContaining('unconfirmed') },
  ]);
  expect(f.graph.readTask(f.task.id)).toEqual(f.task);
});

test('a switch before dispatch refuses the write and a fresh review links the retry', async () => {
  const f = await fixture();
  const revision = (await f.post()).data!.revision;
  f.state.afterCheck = true;
  expect((await f.post(revision)).status).toBe(409);
  expect(f.writes).toHaveLength(0);
  f.state.afterCheck = false;
  f.state.account = 'sam';
  expect((await f.post(revision)).status).toBe(409);
  const again = await f.post();
  expect(again.data!.revision).not.toBe(revision);
  expect((await f.post(again.data!.revision)).status).toBe(200);
  expect(f.history()).toMatchObject([
    { state: 'failed' },
    { state: 'succeeded', retryOf: f.history()[0].id },
  ]);
});

test('unmapped labels can only record a skip, even when confirmed', async () => {
  const f = await fixture();
  f.state.label = 'bug';
  const preview = await f.post(undefined, '');
  expect(preview.data?.blocked).toContain('mapping');
  expect((await f.post(preview.data!.revision, '')).status).toBe(200);
  expect(f.history()[0].failureReason).toContain('mapping');
  expect(f.writes).toEqual([]);
});

test('one label swap uses the provider plan and verifies the resulting label', async () => {
  const f = await fixture();
  const preview = await f.post(undefined, '');
  expect(preview.data?.content).toBe('ready → todo');
  expect((await f.post(preview.data!.revision, '')).status).toBe(200);
  expect(f.writes).toEqual([
    [
      'issue',
      'edit',
      '4',
      '--repo',
      'acme/demo',
      '--remove-label',
      'status:ready',
      '--add-label',
      'status:todo',
    ],
  ]);
  expect(f.history()[0].state).toBe('succeeded');
});

test('reconciles a lost reply only with the exact marked body from the verified account', async () => {
  const f = await fixture();
  f.state.lost = true;
  f.state.receiptAuthor = 9;
  const revision = (await f.post()).data!.revision;
  expect((await f.post(revision)).status).toBe(200);
  expect(f.history()[0].state).toBe('succeeded');
  expect((await f.post(revision)).status).toBe(409);
  expect(f.writes).toHaveLength(1);
});

test('a Task link uses only a reviewed HTTPS origin and the actual Task id', async () => {
  const f = await fixture();
  expect(
    (await f.post(undefined, 'https://viewer.example/secret?key=x', 'task'))
      .status,
  ).toBe(422);
  expect(
    (await f.post(undefined, 'https://user@viewer.example/', 'task')).status,
  ).toBe(422);
  const preview = await f.post(undefined, 'https://viewer.example/', 'task');
  expect(preview.data!.content).toBe(
    `Station Task: https://viewer.example/tasks/${f.task.id}`,
  );
  expect(
    (await f.post(preview.data!.revision, 'https://viewer.example', 'task'))
      .status,
  ).toBe(200);
  expect(f.writes[0][6]).toContain(preview.data!.content);
  expect((await f.post(undefined, '', 'pull')).status).toBe(422);
});
test('only the reviewed completed summary may be published', async () => {
  const f = await fixture();
  f.state.summary = 'First result';
  expect((await f.post(undefined, '', 'result')).status).toBe(422);
  await f.graph.updateTaskStatus(f.task.id, 'in_progress');
  await f.graph.updateTaskStatus(f.task.id, 'done');
  const preview = await f.post(undefined, '', 'result');
  expect(preview.data!.content).toBe('First result');
  f.state.summary = 'Corrected result';
  expect((await f.post(preview.data!.revision, '', 'result')).status).toBe(409);
  expect(f.writes).toHaveLength(0);
  const latest = await f.post(undefined, '', 'result');
  expect((await f.post(latest.data!.revision, '', 'result')).status).toBe(200);
  expect(f.writes[0][6]).toContain('Corrected result');
});
test.each(['triage', 'canceled'] as const)(
  '%s remains local',
  async (status) => {
    const f = await fixture();
    await f.graph.updateTaskStatus(f.task.id, status);
    const preview = await f.post(undefined, '');
    expect(preview.data!.blocked).toContain('only in Station');
    expect((await f.post(preview.data!.revision, '')).status).toBe(200);
    expect(f.writes).toHaveLength(0);
  },
);
test('review requires current passing gates and a confirmed label swap', async () => {
  const f = await fixture();
  await f.graph.updateTaskStatus(f.task.id, 'in_progress');
  await f.graph.updateTaskStatus(f.task.id, 'review');
  const blocked = await f.post(undefined, '');
  expect(blocked.data!.blocked).toContain('gates');
  f.state.gates = true;
  expect((await f.post(blocked.data!.revision, '')).status).toBe(409);
  expect(f.writes).toHaveLength(0);
  f.state.stable = false;
  const review = await f.post(undefined, '');
  expect((await f.post(review.data!.revision, '')).error).toContain(
    'unconfirmed',
  );
  expect(f.writes).toHaveLength(1);
  expect(f.graph.readTask(f.task.id)?.status).toBe('review');
});

test('only readable kept PRs can be posted and an unverified merge blocks a result', async () => {
  const f = await fixture();
  await f.graph.setCloseOnMerge(f.task.id, true);
  await f.graph.keepDeclaredPullRequest(
    {
      taskId: f.task.id,
      operationId: 'keep-5',
      provider: 'github',
      host: 'github.com',
      repository: { owner: 'acme', name: 'demo' },
      ref: '5',
      nativeId: 'native-5',
      provenance: {
        sessionId: 'session-1',
        turnId: 'turn-5',
        toolCallId: 'call-5',
        declarationId: 'declaration-5',
        eventId: 'event-5',
      },
    },
    { expectedProjectId: 'demo', isAuthorized: () => true },
  );
  const preview = await f.post(undefined, '', 'pull');
  expect(preview.data?.content).toBe('https://github.com/acme/demo/pull/5');
  f.state.canRead = false;
  expect((await f.post(preview.data!.revision, '', 'pull')).status).toBe(422);
  expect(f.writes).toHaveLength(0);
  f.state.canRead = true;
  expect((await f.post(preview.data!.revision, '', 'pull')).status).toBe(200);
  expect(f.writes[0][6]).toContain('https://github.com/acme/demo/pull/5');
  await f.graph.updateTaskStatus(f.task.id, 'in_progress');
  await f.graph.updateTaskStatus(f.task.id, 'done');
  f.state.summary = 'All done';
  const result = await f.post(undefined, '', 'result');
  expect(result.data?.blocked).toContain('Verify all kept');
  expect((await f.post(result.data!.revision, '', 'result')).status).toBe(200);
  expect(f.writes).toHaveLength(1);
});

test('a missing destination label cannot authorize a swap', async () => {
  const f = await fixture();
  f.state.hasTarget = false;
  const preview = await f.post(undefined, '');
  expect(preview.data?.blocked).toContain('destination status label');
  expect((await f.post(preview.data!.revision, '')).status).toBe(200);
  expect(f.writes).toHaveLength(0);
});
