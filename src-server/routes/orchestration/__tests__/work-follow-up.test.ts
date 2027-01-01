import { randomUUID } from 'node:crypto';
import type {
  ProjectWorkFacts,
  WorkSnapshot,
} from '@kontourai/station-contracts/work-follow-up';
import type { WorkReviewDraftState } from '@kontourai/station-contracts/work-review';
import { Hono } from 'hono';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { assertRuntimeHttpRouteCoverage } from '../../../security/pairing-route-scopes.js';
import { WorkFollowUp } from '../../../services/projects/work-follow-up.js';
import { createWorkFollowUpRoutes } from '../work-follow-up.js';

async function data(response: Response) {
  expect(response.status).toBe(200);
  const result: { data: WorkSnapshot & { revision: string } } = JSON.parse(
    await response.text(),
  );
  return result.data;
}
const temp = trackTempDirs();
const at = '2026-11-01T00:00:00.000Z';
function fixture(canRead?: () => boolean) {
  const home = temp('map-');
  const flags = { enabled: true, owner: true, read: true };
  const open = () =>
    createWorkFollowUpRoutes(
      new WorkFollowUp({
        home,
        enabled: () => flags.enabled,
        owner: () => flags.owner,
        hasTurn: (_, t) => t === 'turn',
        inputs: () => ({
          projects: [{ id: '1', slug: 'app' }],
          canReadTask: canRead ?? (() => flags.read),
          waits: [],
          links: [],
          graph: {
            tasks: [
              {
                id: 'a',
                projectId: '1',
                title: 'Feature',
                description: '',
                priority: 'normal',
                status: 'ready',
                createdBy: 'me',
                createdAt: at,
                updatedAt: at,
              },
            ],
            links: [],
            keeps: [],
            dispatches: [],
            chats: [],
          },
          sessions: () => new Map(),
        }),
      }),
    );
  const post = (body: unknown) =>
    open().request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const read = async (since = '') =>
    data(await open().request(`/?since=${since}`));
  return { open, post, flags, read };
}
const fields = { next: 'Check release', owner: 'Me', resume: 'After review' };
const create = {
  kind: 'create',
  id: randomUUID(),
  source: { task: { taskId: 'a', taskCreatedAt: at } },
  fields,
};
test('mounted Work map routes pass the Station startup guard', () => {
  const app = new Hono();
  app.route('/api/pull-request-feedback/work-map', fixture().open());
  assertRuntimeHttpRouteCoverage(app.routes);
});

test('preview, owner and exact source are required to read and write', async () => {
  const { flags, open, post } = fixture();
  flags.enabled = false;
  expect((await open().request('/')).status).toBe(404);
  expect((await post(create)).status).toBe(404);
  flags.enabled = true;
  flags.owner = false;
  expect((await open().request('/')).status).toBe(403);
  expect((await post(create)).status).toBe(403);
  flags.owner = true;
  expect(
    (
      await post({
        ...create,
        source: { sessionId: 'unreadable', turnId: 'turn' },
      })
    ).status,
  ).toBe(409);
  expect(
    (await post({ ...create, fields: { ...fields, next: ' ' } })).status,
  ).toBe(400);
  expect(
    (
      await post({
        ...create,
        source: {
          task: { taskId: 'a', taskCreatedAt: '2020-01-01T00:00:00Z' },
        },
      })
    ).status,
  ).toBe(409);
});
test('restart preserves one create, conflicts reject stale edits and lost sources stay private', async () => {
  const { post, read, flags } = fixture();
  expect((await post(create)).status).toBe(200);
  expect((await post(create)).status).toBe(200);
  const update = {
    kind: 'update',
    id: create.id,
    revision: 1,
    fields,
    complete: true,
  };
  const results = await Promise.all([post(update), post(update)]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  const saved = await read();
  expect(saved.items[0].commitments).toHaveLength(1);
  expect(
    saved.items[0].commitments[0].history.map(
      (v: { complete: boolean }) => v.complete,
    ),
  ).toEqual([false, true]);
  flags.read = false;
  const detached = await read();
  expect(detached.items[0].missingSource).toBe(true);
  expect(detached.items[0].commitments[0].source).toEqual({});
  expect(JSON.stringify(detached)).not.toContain('Feature');
});
test('only recognized conflicts have a specific public message', async () => {
  const { post } = fixture();
  const response = await post({
    ...create,
    source: { sessionId: 'unreadable', turnId: 'turn' },
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({
    success: false,
    error: 'Chat changed. Reopen the source.',
  });
  const { open } = fixture(() => {
    throw new Error('private storage detail');
  });
  const failure = await open().request('/');
  expect(failure.status).toBe(503);
  expect(await failure.json()).toEqual({
    success: false,
    error: 'Work map unavailable. Check Station storage and retry.',
  });
});

test('delta keys evict revoked work even with no changed rows', async () => {
  const { open, flags } = fixture();
  const app = open();
  const first = await app.request('/');
  expect(first.headers.get('cache-control')).toContain('no-store');
  const { revision, items } = await data(first);
  expect(items.length).toBe(1);
  const delta = async () => data(await app.request(`/?since=${revision}`));
  expect(await delta()).toMatchObject({ items: [], keys: [items[0].key] });
  flags.read = false;
  expect(await delta()).toMatchObject({ items: [], keys: [] });
});

test('Work map facts preserve preview, owner and Task filters without exposing excluded counts', async () => {
  const { open, flags } = fixture();
  const app = open();
  const path = '/?projection=work-facts&projectId=1';
  const read = async () =>
    ((await (await app.request(path)).json()) as { data: ProjectWorkFacts })
      .data;
  const first = await read();
  expect(first).toMatchObject({
    audience: 'private',
    projectId: '1',
    claims: null,
    coverage: 'complete',
    tasks: [{ taskId: 'a', status: 'ready', evidence: '/api/tasks/a' }],
  });
  expect((await app.request(`${path}&limit=51`)).status).toBe(400);
  expect((await app.request(`${path}&cursor=invalid`)).status).toBe(400);
  flags.read = false;
  const denied = await read();
  expect(denied.tasks).toEqual([]);
  expect(denied.revision).not.toBe(first.revision);
  expect(denied.nextCursor).toBeUndefined();
  expect(JSON.stringify(denied)).not.toMatch(/Feature|total|excluded/i);
  flags.owner = false;
  expect((await app.request(path)).status).toBe(403);
  flags.enabled = false;
  expect((await app.request(path)).status).toBe(404);
});

test('review drafts stay private, inactive and independent of work reads across restarts and competing saves', async () => {
  const home = temp('review-');
  let owner = true;
  let enabled = true;
  const open = () =>
    createWorkFollowUpRoutes(
      new WorkFollowUp({
        home,
        enabled: () => enabled,
        owner: () => owner,
        inputs: () => {
          throw new Error('Unexpected live work read');
        },
        hasTurn: () => false,
      }),
    );
  const path = '/review-draft';
  const draft = {
    order: 'customer-impact',
    scope: 'exclude-tooling',
    trigger: 'monday',
    coordinator: 'none',
    reviewer: 'release-review',
    destination: 'chat',
    presentation: 'compact',
  };
  const post = (value: unknown, expectedRevision: string | null = null) =>
    open().request(path, {
      method: 'POST',
      body: JSON.stringify({ draft: value, expectedRevision }),
    });
  const read = async () => {
    const response = await open().request(path);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    return ((await response.json()) as { data: WorkReviewDraftState }).data;
  };
  expect(await read()).toEqual({
    current: null,
    previous: null,
    revision: null,
  });
  for (const extra of [
    { enabled: true },
    { schedule: '*' },
    { grants: ['write'] },
    { message: 'secret' },
    { reviewer: 'unknown' },
  ])
    expect((await post({ ...draft, ...extra })).status).toBe(400);
  expect((await post(draft)).status).toBe(200);
  const first = await read();
  expect(first).toEqual({
    current: draft,
    revision: expect.any(String),
    previous: null,
  });
  const alternatives = ['grouped', 'compact'].map((presentation) => ({
    ...draft,
    presentation,
    order: 'oldest-first',
  }));
  const responses = await Promise.all(
    alternatives.map((value) => post(value, first.revision)),
  );
  expect(responses.map((response) => response.status).sort()).toEqual([
    200, 409,
  ]);
  const winner = alternatives[responses.findIndex((response) => response.ok)];
  const second = await read();
  expect(second.current).toEqual(winner);
  expect(second.previous).toEqual(draft);
  expect((await post(winner, first.revision)).status).toBe(200);
  expect(await read()).toEqual(second);
  expect((await post(second.previous, second.revision)).status).toBe(200);
  const restored = await read();
  expect(restored.current).toEqual(draft);
  expect(restored.revision).not.toEqual(first.revision);
  expect((await post(winner, first.revision)).status).toBe(409);
  owner = false;
  expect((await open().request(path)).status).toBe(403);
  expect((await post(winner, restored.revision)).status).toBe(403);
  owner = true;
  enabled = false;
  expect((await open().request(path)).status).toBe(404);
  expect((await post(winner, restored.revision)).status).toBe(404);
  enabled = true;
  expect(await read()).toEqual(restored);
});
