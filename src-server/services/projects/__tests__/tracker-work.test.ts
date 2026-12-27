import { join } from 'node:path';
import type {
  TrackerKind,
  TrackerReply,
} from '@kontourai/station-contracts/work-item-provider';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { TEST_AUTHOR } from '../../../__test-utils__/task-change-author.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createWorkItemRoutes } from '../../../routes/orchestration/work-items.js';
import { requiredPairingScope } from '../../../security/pairing-route-scopes.js';
import { EventStore } from '../../orchestration/event-store.js';
import { TaskGraphService } from '../task-graph-service.js';
import { createTrackerWork } from '../tracker-work.js';

const temp = trackTempDirs();
const events: EventStore[] = [];
afterEach(async () => {
  for (const e of events.splice(0)) await e.close();
});
const at = '2026-12-10T00:00:00.000Z';
function setup(provider: TrackerKind) {
  const home = temp('station-tracker-');
  const project = () => ({
    id: 'project',
    slug: 'demo',
    name: 'Demo',
    workingDirectory: home,
    createdAt: at,
    updatedAt: at,
  });
  const tasks = new TaskGraphService(home, {
    projectService: { getProject: project },
  });
  const db = new EventStore(join(home, 'history.sqlite'));
  events.push(db);
  const history = db.taskWriteBackStore();
  const state = {
    enabled: true,
    readable: true,
    person: 'operator',
    actorId: 'owner',
    native: '10020',
    status: '1',
    mode: 'ok',
    saved: null as string | null,
    stale: false,
  };
  const states = [
    { id: '1', name: 'Backlog' },
    { id: '2', name: 'Started' },
  ];
  const linear = provider === 'linear';
  const owner = linear ? 'acme' : 'acme.atlassian.net';
  const login = {
    op: 'connect',
    owner,
    board: 'ENG',
    token: 'private-test-key',
    email: linear ? undefined : 'user@example.org',
  };
  const writes: unknown[] = [];
  const seed = vi.fn(async () => true);
  const send: typeof fetch = async (input, init) => {
    expect(init?.redirect).toBe('error');
    expect(new Headers(init?.headers).get('Authorization')).toBe(
      linear
        ? login.token
        : 'Basic ' +
            Buffer.from(`${login.email}:${login.token}`).toString('base64'),
    );
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}'));
    const graph = (data: object) =>
      Response.json({ data: { organization: { urlKey: 'acme' }, ...data } });
    const current = states.find((s) => s.id === state.status)!;
    const issue = linear
      ? {
          id: state.native,
          identifier: 'ENG-1',
          url: 'https://linear.app/acme/issue/ENG-1/some-title',
          title: 'Some title',
          createdAt: at,
          updatedAt: at,
          description: 'Brief',
          team: { key: 'ENG' },
          assignee: null,
          state: { ...current, type: 'unstarted' },
          labels: { nodes: [], pageInfo: { hasNextPage: false } },
        }
      : {
          id: state.native,
          self: `https://acme.atlassian.net/rest/api/3/issue/${state.native}`,
          key: 'ENG-1',
          fields: {
            summary: 'Some title',
            created: at,
            updated: at,
            assignee: null,
            project: { key: 'ENG' },
            labels: [],
            description: {
              type: 'doc',
              version: 1,
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'Brief' }],
                },
              ],
            },
            status: { ...current, statusCategory: { key: 'new' } },
          },
        };
    if (linear) {
      expect(url).toBe('https://api.linear.app/graphql');
      if (body.query.startsWith('query StationAccount'))
        return graph({
          viewer: { id: state.actorId, name: 'Ada' },
          teams: {
            nodes: [
              {
                id: 'team',
                key: 'ENG',
                states: { nodes: states, pageInfo: { hasNextPage: false } },
              },
            ],
          },
        });
      if (body.query.startsWith('query TrackerIssues'))
        return graph({
          issues: { nodes: [issue], pageInfo: { hasNextPage: false } },
        });
      if (body.query.startsWith('query TrackerIssue(')) return graph({ issue });
      if (body.query.startsWith('query TrackerState'))
        return graph({ workflowState: { id: '2', team: { key: 'ENG' } } });
    } else {
      expect(url).toMatch(/^https:\/\/acme\.atlassian\.net\/rest\/api\/3\//);
      if (url.endsWith('/myself'))
        return Response.json({
          accountId: state.actorId,
          displayName: 'Ada',
          active: true,
        });
      if (url.endsWith('/project/ENG'))
        return Response.json({ key: 'ENG', id: '123' });
      if (url.endsWith('/statuses'))
        return Response.json([{ statuses: states }]);
      if (url.endsWith('/search/jql'))
        return Response.json({ issues: [issue], isLast: true });
      if (url.includes('/issue/ENG-1?')) return Response.json(issue);
      if (init?.method === 'GET' && url.endsWith('/transitions'))
        return Response.json({ transitions: [{ id: '17', to: { id: '2' } }] });
    }
    writes.push(body);
    if (state.mode === 'deny') return new Response(null, { status: 403 });
    if (state.mode === 'lost') throw Error('lost');
    if (state.mode === 'graphql-error')
      return Response.json({ errors: [{ message: 'rejected' }] });
    if (body.transition || body.variables?.input?.stateId) {
      state.status = '2';
      return linear
        ? graph({
            issueUpdate: {
              success: true,
              issue: { id: state.native, state: { id: '2' } },
            },
          })
        : new Response(null, { status: 204 });
    }
    return linear
      ? graph({ commentCreate: { success: true, comment: { id: '123' } } })
      : Response.json({ id: '123' }, { status: 201 });
  };
  const allowed = () => state.enabled;
  const run = createTrackerWork({
    home,
    project,
    operator: allowed,
    person: () => state.person,
    canRead: () => state.readable,
    history,
    send,
    tasks,
    origin: () => undefined,
    author: () => TEST_AUTHOR,
    providers: () => [],
    summary: () => 'Fixed',
    key: async () => ({
      read: async () => state.saved,
      write: async (s) => {
        state.saved = s;
      },
      remove: async () => {
        state.saved = null;
        return true;
      },
    }),
    room: {
      seedProposalBrief: seed,
      personTaskReviewAccess: async ({ taskId }) => ({
        kind: 'granted',
        staleOutcome: { kind: 'not-found' },
        write: {
          taskId,
          taskCreatedAt: tasks.readTask(taskId)!.createdAt,
          author: { kind: 'person', principalId: 'operator' },
          beforeCommit: () => !state.stale,
          projectId: 'demo',
        },
      }),
    },
  });
  const app = new Hono().route(
    '/api/projects/:slug/work-items',
    createWorkItemRoutes(
      { listWorkItems: async () => ({ providers: [] }) },
      { getWorkspacePath: () => home, tracker: { allowed, run } },
    ),
  );
  async function call(cmd: object, status = 200): Promise<TrackerReply> {
    const response = await app.request(
      `/api/projects/demo/work-items/tracker${'op' in cmd && ['connect', 'configure', 'disconnect'].includes(String(cmd.op)) ? '/account' : ''}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider, ...cmd }),
      },
    );
    const payload = await response.text();
    expect(payload).not.toContain(login.token);
    expect(response.status, payload).toBe(status);
    return status === 200 ? JSON.parse(payload).data : {};
  }
  async function start() {
    const { account } = await call(login);
    expect(account).toMatchObject({
      actor: 'Ada',
      board: 'ENG',
      comments: false,
    });
    const page = await call({ op: 'search', query: 'title' });
    const issue = page.issues![0]!;
    expect(issue.ref).toBe(`${provider}:${owner}/ENG-1`);
    const { review } = await call({ op: 'preview', issue: issue.url });
    const cmd = { op: 'import', issue: issue.ref, review };
    const task = (await call(cmd)).task!;
    expect(task).toMatchObject({ briefSaved: true, existing: false });
    expect((await call(cmd)).task).toMatchObject({
      existing: true,
      id: task.id,
    });
    expect(tasks.readTask(task.id)).toMatchObject({
      workItemNativeId: '10020',
      workItemProvenance: 'project-board',
      workItemRef: issue.ref,
    });
    expect(seed).toHaveBeenCalledTimes(1);
    expect(seed).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('Brief') }),
    );
    const taskId = task.id;
    const inspect = () => call({ op: 'task', taskId });
    expect((await inspect()).actions).toEqual([]);
    await call({
      op: 'configure',
      account: account!.account,
      comments: true,
      stationOrigin: 'https://station.example.org',
      statuses: { todo: '1', in_progress: '2' },
    });
    const log = () =>
      history.list({
        taskId,
        projectId: 'demo',
        taskCreatedAt: tasks.readTask(taskId)!.createdAt,
      });
    return { taskId, inspect, log };
  }
  return { app, call, start, writes, state, login, tasks };
}
for (const provider of ['linear', 'jira'] as const) {
  test(
    provider +
      ' imports once, confirms a comment, links an explicit retry and maps a status',
    async () => {
      const { call, start, writes, state, tasks } = setup(provider);
      const { taskId, inspect, log } = await start();
      expect(writes).toEqual([]);
      const send = {
        op: 'send',
        taskId,
        action: 'link',
        review: (await inspect()).review,
      };
      state.mode = 'deny';
      await call(send);
      expect(log()[0]?.state).toBe('failed');
      await call(send, 422);
      state.mode = 'ok';
      await call({ ...send, review: (await inspect()).review });
      expect(log()[1]).toMatchObject({
        state: 'succeeded',
        retryOf: log()[0]!.id,
      });
      expect(JSON.stringify(writes[1])).toContain(
        `https://station.example.org/tasks/${taskId}`,
      );
      await tasks.updateTaskStatus(taskId, 'in_progress');
      const plan = await inspect();
      expect(plan.actions).toContainEqual(
        expect.objectContaining({ id: 'status', text: 'Started' }),
      );
      await call({ ...send, action: 'status', review: plan.review });
      expect(log()[2]?.state).toBe('succeeded');
      expect(writes[2]).toMatchObject(
        provider === 'jira'
          ? { transition: { id: '17' } }
          : { variables: { id: '10020', input: { stateId: '2' } } },
      );
      expect((await inspect()).statusReason).toBe('Status matches Station.');
      await call({ op: 'disconnect' });
      expect(state.saved).toBeNull();
      await call({ op: 'task', taskId }, 422);
    },
  );
  test(
    provider +
      ' refuses a different board, stale identity, revoked access, replacement issue and ambiguous replay',
    async () => {
      const { call, start, writes, state, login } = setup(provider);
      state.enabled = false;
      await call(login, 404);
      state.enabled = true;
      await call({ ...login, owner: 'attacker.example' }, 422);
      const { taskId, inspect, log } = await start();
      await call({ op: 'preview', issue: 'OTHER-1' }, 422);
      const send = {
        op: 'send',
        taskId,
        action: 'link',
        review: (await inspect()).review,
      };
      state.actorId = 'someone-else';
      await call(send, 422);
      state.actorId = 'owner';
      state.stale = true;
      await call(send, 422);
      state.stale = false;
      state.native = '10021';
      await call(send, 422);
      state.native = '10020';
      expect(writes.length).toBe(0);
      state.mode = provider === 'jira' ? 'lost' : 'graphql-error';
      await call(send);
      expect(log()[0]?.failureReason).toContain('uncertain');
      await call({ ...send, review: (await inspect()).review }, 422);
      expect(writes.length).toBe(1);
    },
  );
}

test('rejects oversized tracker requests before parsing the command', async () => {
  const { app, state } = setup('linear');
  const response = await app.request('/api/projects/demo/work-items/tracker', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: 'linear',
      op: 'account',
      padding: 'x'.repeat(16384),
    }),
  });
  expect(response.status).toBe(413);
  expect(state.saved).toBeNull();
});

test('an owner device cannot submit credentials through the issue route', async () => {
  const { app, login, state } = setup('jira');
  const path = '/api/projects/demo/work-items/tracker';
  expect(requiredPairingScope('POST', path)).toBe('orchestration:operate');
  expect(requiredPairingScope('POST', path + '/account')).toBe('access:manage');
  const response = await app.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...login, provider: 'jira' }),
  });
  expect(response.status).toBe(404);
  expect(state.saved).toBeNull();
});
test('a done Task requires explicit result approval and refuses inaccessible or unmerged keeps', async () => {
  const { call, start, tasks, writes, state } = setup('linear');
  const { taskId, inspect, log } = await start();
  await tasks.updateTaskStatus(taskId, 'in_progress');
  expect((await inspect()).actions?.some((a) => a.id === 'result')).toBe(false);
  await tasks.updateTaskStatus(taskId, 'done');
  const plan = await inspect();
  expect(plan.actions).toContainEqual(
    expect.objectContaining({ id: 'result', text: 'Fixed' }),
  );
  const keep = vi.spyOn(tasks, 'listKeptDeclaredPullRequests').mockReturnValue([
    {
      schemaVersion: 1,
      taskId,
      provider: 'github',
      host: 'github.com',
      repository: { owner: 'acme', name: 'repo' },
      ref: '42',
      nativeId: 'pr-42',
      keptAt: at,
      provenance: {
        sessionId: 'secret',
        turnId: 'turn',
        toolCallId: 'tool',
        declarationId: 'decl',
        eventId: 'event',
      },
    },
  ]);
  const gated = await inspect();
  expect(gated.statusReason).toContain('verified merged');
  expect(gated.actions?.some((a) => a.id === 'result')).toBe(false);
  const pr = gated.actions!.find((a) => a.label === 'PR #42')!;
  const send = { op: 'send', taskId, action: pr.id, review: gated.review };
  state.readable = false;
  await call(send, 422);
  state.readable = true;
  expect(writes).toHaveLength(0);
  await call(send);
  expect(JSON.stringify(writes[0])).toContain(
    'https://github.com/acme/repo/pull/42',
  );
  keep.mockRestore();
  await call({ ...send, review: (await inspect()).review, action: 'result' });
  expect(JSON.stringify(writes[1])).toContain('Fixed');
  expect(log().map((e) => e.state)).toEqual(['succeeded', 'succeeded']);
});
