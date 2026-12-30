import { join } from 'node:path';
import { pullRequestFeedbackKey } from '@kontourai/station-contracts/pull-request-feedback';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { NotificationService } from '../../notifications/notification-service.js';
import { EventBus } from '../../orchestration/event-bus.js';
import { EventStore } from '../../orchestration/event-store.js';
import { WorkFollowUp } from '../work-follow-up.js';
import { projectWork, type WorkInputs } from '../work-map.js';

const temp = trackTempDirs();
const at = '2026-12-12T15:00:00.000Z';
const link = {
  provider: 'github',
  host: 'github.com',
  repository: { owner: 'org', name: 'app' },
  ref: '27',
  source: 'explicit' as const,
};
function inputs(): WorkInputs {
  return {
    projects: [{ slug: 'app', id: 'project' }],
    links: [
      ['one', [link]],
      ['two', [link]],
    ],
    canReadTask: () => true,
    graph: {
      tasks: ['one', 'two'].map((id) => ({
        id,
        title: `Fix ${id}`,
        projectId: 'project',
        description: '',
        status: 'blocked',
        priority: 'normal',
        createdBy: 'me',
        sessionId: id,
        createdAt: at,
        updatedAt: at,
      })),
      chats: [],
      dispatches: [],
      keeps: [],
      links: [],
    },
    sessions: (ids) =>
      new Map(
        ids
          .filter((id) => id !== 'hidden')
          .map((id) => [id, { id, sessionId: id, state: 'idle' }]),
      ),
    waits: [
      {
        chat: 'hidden',
        source: 'one',
        since: at,
        until: 'merged',
        key: pullRequestFeedbackKey(link),
      },
    ],
  };
}
test('one local batch for shared PRs without exposing a private watch recipient', () => {
  const input = inputs();
  const batch = vi.fn(
    () =>
      new Map([
        [
          pullRequestFeedbackKey(link),
          { title: 'Build', pullRequestState: 'OPEN' },
        ],
      ]),
  );
  input.feedback = {
    workLinks: () => [],
    activeFeedback: () => [],
    workSnapshots: batch,
    linkedSnapshotsEnabled: () => true,
  };
  const { items } = projectWork(input, []);
  expect(items.map((i) => i.pulls[0]?.snapshot?.title)).toEqual([
    'Build',
    'Build',
  ]);
  expect(items[0].pulls[0].waits).toEqual([]);
  expect(batch).toHaveBeenCalledOnce();
  expect(batch.mock.calls[0]).toMatchObject([
    [expect.objectContaining({ ref: '27' })],
  ]);
});
test('SQLite session batch excludes ephemeral sessions and checks exact turn ownership', () => {
  const store = new EventStore(join(temp('session-map-'), 'events.sqlite'));
  try {
    for (const threadId of ['one', 'scratch'])
      store.upsertSession({
        provider: 'codex',
        threadId,
        createdAt: at,
        updatedAt: at,
        status: 'closed',
        ephemeral: threadId === 'scratch' ? true : undefined,
      });
    const rows = store.workMapSessions(['one', 'scratch', 'missing']);
    expect([...rows.keys()]).toEqual(['one']);
    expect(rows.get('one')).toMatchObject({
      sessionId: 'one',
      status: 'closed',
      at,
    });
    expect(store.hasWorkSourceTurn('one', 'missing')).toBe(false);
  } finally {
    store.close();
  }
});
test('daily summary and new blockers are opt-in and deduplicated across restarts', async () => {
  const home = temp('digest-');
  const notify = new NotificationService(new EventBus(), home);
  const load = vi.fn(inputs);
  const create = () =>
    new WorkFollowUp({
      home,
      inputs: load,
      enabled: () => true,
      owner: () => true,
      hasTurn: () => true,
    });
  const work = create(),
    request = new Request('http://station.test');
  const tick = (minutes: number) =>
    create().tick(Date.parse(at) + minutes * 60000, request.signal, notify);
  await tick(0);
  expect(load).not.toHaveBeenCalled();
  await work.save(request, {
    kind: 'settings',
    revision: 0,
    alerts: true,
    digestHour: 16,
  });
  await tick(1);
  await tick(3);
  expect(await notify.list()).toHaveLength(1);
  await tick(61);
  await tick(90);
  const alerts = await notify.list();
  expect(alerts).toHaveLength(2);
  expect(JSON.stringify(alerts)).not.toContain('Fix one');
  expect(alerts.map((a) => a.title)).toContain('Daily work summary');
});

test('an authorized continuation keeps the answer under its root Task and a disconnected feedback claim stays inactive', () => {
  const input = inputs();
  input.sessions = (ids) =>
    new Map(
      ids.map((sessionId) => [
        sessionId,
        {
          id: sessionId === 'successor' ? 'one' : sessionId,
          sessionId,
          state: 'idle',
        },
      ]),
    );
  input.feedback = {
    workLinks: () => [],
    activeFeedback: () => [
      {
        key: pullRequestFeedbackKey(link),
        chat: 'other',
        state: 'watching',
        since: at,
      },
    ],
    workSnapshots: () => new Map(),
    linkedSnapshotsEnabled: () => true,
  };
  const source = {
    sessionId: 'successor',
    turnId: 'turn',
    messageId: 'answer',
  };
  const result = projectWork(input, [
    {
      id: 'note',
      source,
      history: [
        {
          at,
          complete: false,
          owner: 'Me',
          next: 'Check the answer',
          resume: 'Morning',
        },
      ],
    },
  ]);
  expect(result.items).toHaveLength(2);
  expect(result.items[0].commitments[0].source).toEqual(source);
  expect(result.items[0].pulls[0].feedback).toBeUndefined();
});
test('a resolved blocker can alert again after dismissal and restart', async () => {
  const home = temp('recurrence-');
  const notify = new NotificationService(new EventBus(), home);
  const input = inputs();
  const create = () =>
    new WorkFollowUp({
      home,
      inputs: () => input,
      enabled: () => true,
      owner: () => true,
      hasTurn: () => true,
    });
  const request = new Request('http://station.test');
  const tick = (minutes: number) =>
    create().tick(Date.parse(at) + minutes * 60000, request.signal, notify);
  await create().save(request, {
    kind: 'settings',
    revision: 0,
    alerts: true,
    digestHour: null,
  });
  await tick(1);
  const [first] = await notify.list();
  await notify.dismiss(first.id);
  for (const task of input.graph.tasks) task.status = 'in_progress';
  await tick(2);
  for (const task of input.graph.tasks) task.status = 'blocked';
  await tick(3);
  expect((await notify.list()).some((r) => r.id !== first.id)).toBe(true);
});

test('a follow-up is due from its time until it is done or moved, for its owner only', async () => {
  let enabled = true;
  const work = new WorkFollowUp({
    home: temp('due-follow-ups-'),
    inputs: () => inputs(),
    enabled: () => enabled,
    owner: (request) => request.headers.get('x-person') === 'owner',
    hasTurn: () => true,
  });
  const owner = new Request('http://station.test', {
    headers: { 'x-person': 'owner' },
  });
  const now = Date.parse(at);
  const minutes = (count: number) =>
    new Date(now + count * 60_000).toISOString();
  const id = '00000000-0000-4000-8000-000000000001';
  const fields = { next: 'Ship it', owner: 'Sam', resume: 'Open the Task' };
  const source = { task: { taskId: 'one', taskCreatedAt: at } };
  const due = (request = owner) => work.due(request, now).map((d) => d.id);

  await work.save(owner, {
    kind: 'create',
    id,
    source,
    fields: { ...fields, due: minutes(1) },
  });
  expect(due()).toEqual([]);
  const update = (revision: number, dueAt: string, complete = false) =>
    work.save(owner, {
      kind: 'update',
      id,
      revision,
      fields: { ...fields, due: dueAt },
      complete,
    });

  await update(1, minutes(0));
  expect(due()).toEqual([id]);
  expect(work.due(owner, now)[0]).toMatchObject({
    next: 'Ship it',
    about: 'Fix one',
    taskId: 'one',
    due: minutes(0),
  });
  // Reading it again, as opening the Inbox does, changes nothing.
  expect(due()).toEqual([id]);
  expect(due(new Request('http://station.test'))).toEqual([]);
  enabled = false;
  expect(due()).toEqual([]);
  enabled = true;

  await update(2, minutes(60));
  expect(due()).toEqual([]);
  await update(3, minutes(-60));
  expect(due()).toEqual([id]);
  await update(4, minutes(-60), true);
  expect(due()).toEqual([]);
});

test('private facts distinguish PR waits from Task dependencies, omit stale verdicts and invalidate changed claims', async () => {
  const input = inputs();
  input.sessions = (ids) =>
    new Map(
      ids
        .filter((id) => id !== 'hidden')
        .map((id) => [
          id,
          {
            id,
            sessionId: id,
            project: id === 'outside' ? 'another' : 'app',
            state: 'idle',
          },
        ]),
    );
  input.waits = [
    ...input.waits,
    { ...input.waits[0]!, chat: 'two' },
    { ...input.waits[0]!, source: 'outside', chat: 'one' },
  ];
  let observedAt = new Date().toISOString();
  const snapshots = vi.fn(
    () =>
      new Map([
        [
          pullRequestFeedbackKey(link),
          {
            title: 'Private title',
            head: 'revision',
            pullRequestState: 'OPEN',
            checks: 'passing' as const,
            observedAt,
          },
        ],
      ]),
  );
  input.feedback = {
    workLinks: () => [],
    activeFeedback: () => [],
    workSnapshots: snapshots,
    linkedSnapshotsEnabled: () => true,
  };
  let active = true;
  const work = new WorkFollowUp({
    home: temp('work-facts-'),
    enabled: () => true,
    owner: () => true,
    hasTurn: () => false,
    inputs: () => input,
    claims: async () =>
      active
        ? [
            {
              sessionId: 'one',
              taskId: 'one',
              claimId: 'claim',
              renewedAt: at,
              expiresAt: '2030-01-01T00:00:00Z',
            },
          ]
        : [],
  });
  const request = new Request('https://station.test/');
  const first = await work.workFacts(request, 'project', { limit: 1 });
  expect(snapshots).toHaveBeenCalledOnce();
  expect(first).toMatchObject({
    taskDependencies: 'unknown',
    coverage: 'page',
    claims: [{ claimId: 'claim' }],
    tasks: [
      {
        taskId: 'one',
        status: 'blocked',
        pulls: [
          {
            availability: 'observed',
            checks: 'passing',
            waits: [{ chat: 'two' }],
          },
        ],
      },
    ],
  });
  expect(JSON.stringify(first)).not.toMatch(/hidden|Private title/);
  active = false;
  await expect(
    work.workFacts(request, 'project', { limit: 1, cursor: first.nextCursor }),
  ).rejects.toThrow();
  observedAt = new Date(Date.now() - 16 * 60_000).toISOString();
  const stale = await work.workFacts(request, 'project', { limit: 2 });
  expect(stale.tasks[0]?.pulls?.[0]?.availability).toBe('stale');
  expect(stale.tasks[0]?.pulls?.[0]?.checks).toBeUndefined();
  expect(stale.claims).toEqual([]);
  input.feedback.workSnapshots = () => new Map();
  const missing = await work.workFacts(request, 'project', { limit: 2 });
  expect(missing.tasks[0]?.pulls?.[0]?.availability).toBe('unknown');
  expect(missing.tasks[0]?.pulls?.[0]?.state).toBeUndefined();
  input.feedback.linkedSnapshotsEnabled = () => false;
  const off = await work.workFacts(request, 'project', { limit: 2 });
  expect(off.tasks[0]?.pulls?.[0]?.waits).toBeNull();
});

test('a recorded checks blocker needs one disclosed non-derived identity across hosts', async () => {
  const input = inputs();
  const task = input.graph.tasks[0]!;
  task.pullRequestWatchHold = {
    checks: ['private-check'],
    pullRequest: 'org/app#27',
    at,
  };
  input.sessions = (ids) =>
    new Map(
      ids.map((id) => [
        id,
        { id, sessionId: id, project: 'app', state: 'idle' },
      ]),
    );
  const { provider, host, repository, ref } = link;
  const identity = { provider, host, repository, ref };
  input.feedback = {
    workLinks: () => [
      {
        conversationId: 'one',
        taskId: task.id,
        taskCreatedAt: task.createdAt,
        identity,
        derivedAt: at,
      },
    ],
    activeFeedback: () => [],
    workSnapshots: () => new Map(),
    linkedSnapshotsEnabled: () => true,
  };
  const work = new WorkFollowUp({
    home: temp('watch-evidence-'),
    enabled: () => true,
    owner: () => true,
    hasTurn: () => false,
    inputs: () => input,
  });
  const read = async () =>
    (
      await work.workFacts(new Request('https://station.test'), 'project', {
        limit: 2,
      })
    ).tasks[0]!;
  const observed = await read();
  expect(observed.blocker).toEqual({
    kind: 'pull-request-checks',
    at,
    pullRequest: identity,
  });
  expect(observed.pulls?.[0]?.availability).toBe('unknown');
  expect(JSON.stringify(observed)).not.toContain('private-check');
  const unresolved = { kind: 'pull-request-checks', at };
  input.links = [['one', [link, { ...link, host: 'another.example' }]]];
  expect((await read()).blocker).toEqual(unresolved);
  input.links = [];
  const derived = await read();
  expect(derived.pulls).toMatchObject([{ origin: 'branch-derived' }]);
  expect(derived.blocker).toEqual(unresolved);
  input.feedback.workLinks = () => [];
  expect((await read()).blocker).toEqual(unresolved);
  const clipped = '1'.repeat(300 - 'org/app#'.length);
  task.pullRequestWatchHold.pullRequest = `org/app#${clipped}`;
  input.links = [['one', [{ ...link, ref: clipped }]]];
  expect((await read()).blocker).toEqual(unresolved);
});
