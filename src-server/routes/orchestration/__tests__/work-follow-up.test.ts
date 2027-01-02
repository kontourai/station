import { randomUUID } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { DistributionProfile } from '@kontourai/station-contracts/distribution';
import type {
  ProjectWorkFacts,
  WorkSnapshot,
} from '@kontourai/station-contracts/work-follow-up';
import {
  compareWorkReview,
  type WorkReviewDraftState,
  type WorkReviewSelection,
} from '@kontourai/station-contracts/work-review';
import { inspectPluginReview } from '@kontourai/station-shared/agent-plugin-review';
import { computePluginTreeDigest } from '@kontourai/station-shared/plugin-tree-digest';
import { Hono } from 'hono';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { assertRuntimeHttpRouteCoverage } from '../../../security/pairing-route-scopes.js';
import { resolveDistributionProfile } from '../../../services/plugins/distribution-profile-service.js';
import { readDistributionReview } from '../../../services/plugins/distribution-review.js';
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
function fixture(
  canRead?: () => boolean,
  selection?: () => WorkReviewSelection | null,
) {
  const home = temp('map-');
  const flags = { enabled: true, owner: true, read: true };
  const open = () =>
    createWorkFollowUpRoutes(
      new WorkFollowUp({
        home,
        reviewSelection: selection,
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

const selectionPath = '/?projection=review-selection';
const bundled = 'examples/registry/reviews/unblock';
const independent = 'examples/unblock-review/oldest-first';

test('only an explicit owner read inside Work map inspects the distribution', async () => {
  const pin = resolveDistributionProfile(undefined).review;
  const selection = vi.fn(() =>
    readDistributionReview(pin, temp('review-home-')),
  );
  const { open, flags } = fixture(undefined, selection);
  const app = open();
  flags.enabled = false;
  expect((await app.request(selectionPath)).status).toBe(404);
  flags.enabled = true;
  flags.owner = false;
  expect((await app.request(selectionPath)).status).toBe(403);
  flags.owner = true;
  expect((await app.request('/')).status).toBe(200);
  expect(
    (await app.request('/?projection=work-facts&projectId=1')).status,
  ).toBe(200);
  expect(selection).not.toHaveBeenCalled();
  const result = await app.request(selectionPath);
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  expect(await result.json()).toEqual({
    success: true,
    data: {
      name: 'unblock',
      author: 'Kontour',
      question: 'What can I unblock?',
      version: '1.0.0',
      packageDigest: computePluginTreeDigest(bundled),
      order: 'downstream-impact',
    },
  });
  expect(selection).toHaveBeenCalledOnce();
  selection.mockImplementation(() => {
    flags.owner = false;
    return readDistributionReview(pin, temp('revoked-'));
  });
  expect((await app.request(selectionPath)).status).toBe(403);
});

test('offline replacement, removal and restart preserve work and never substitute an order', async () => {
  const home = temp('review-home-');
  const appRoot = temp('review-app-');
  const standard = resolveDistributionProfile('standard');
  let pin = standard.review;
  const dir = join(appRoot, bundled);
  const copy = join(home, 'config', 'reviews', 'oldest-first');
  const { open } = fixture(undefined, () =>
    readDistributionReview(pin, home, appRoot),
  );
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('offline'));
  try {
    const read = async () => {
      const response = await open().request(selectionPath);
      expect(response.status).toBe(200);
      return ((await response.json()) as { data: WorkReviewSelection | null })
        .data;
    };
    const facts = async () => {
      const response = await open().request(
        '/?projection=work-facts&projectId=1',
      );
      expect(response.status).toBe(200);
      return ((await response.json()) as { data: ProjectWorkFacts }).data;
    };
    const before = await facts();
    expect(before.tasks[0].taskId).toBe('a');
    expect(await read()).toBeNull();
    cpSync(bundled, dir, { recursive: true });
    expect((await read())?.order).toBe('downstream-impact');
    pin = resolveDistributionProfile('minimal').review;
    expect(await read()).toBeNull();
    pin = standard.review;
    const file = join(dir, 'plugin.json');
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, original.replace('downstream-impact', 'oldest-first'));
    expect(await read()).toBeNull();
    pin = { ...standard.review!, packageDigest: computePluginTreeDigest(dir)! };
    expect((await read())?.order).toBe('oldest-first');
    pin = standard.review;
    writeFileSync(file, original);
    expect((await read())?.order).toBe('downstream-impact');
    expect(readdirSync(home)).toEqual([]);

    cpSync(independent, copy, { recursive: true });
    const { source } = inspectPluginReview(copy);
    const profile: DistributionProfile = {
      ...standard,
      id: 'research',
      review: {
        name: source.name,
        source: 'local',
        packageDigest: source.packageDigest,
      },
    };
    pin = resolveDistributionProfile(profile).review;
    rmSync(dir, { recursive: true });
    expect(await read()).toEqual({
      name: 'oldest-first',
      author: 'Example research team',
      version: '1.0.0',
      packageDigest: source.packageDigest,
      question: 'Which Task has waited longest?',
      order: 'oldest-first',
    });
    const local = join(copy, 'plugin.json');
    const text = readFileSync(local, 'utf8');
    const author = randomUUID();
    writeFileSync(local, text.replace('Example research team', author));
    pin = { ...profile.review!, packageDigest: computePluginTreeDigest(copy)! };
    expect(await read()).toMatchObject({ author, order: 'oldest-first' });
    for (const invalid of [
      text.replace('oldest-first"', 'other"'),
      JSON.stringify({ ...JSON.parse(text), extensions: {} }),
      text.replace('"order": "oldest-first"', '"order": "unknown"'),
      text.replace('"schemaVersion": "1.0"', '"schemaVersion": "2.0"'),
      text.replace('"reviewer": null', '"reviewer": "inherit"'),
      text.replace(
        '"schemaVersion": "1.0"',
        '"schemaVersion": "1.0", "permissions": ["network"]',
      ),
    ]) {
      writeFileSync(local, invalid);
      pin = {
        ...profile.review!,
        packageDigest: computePluginTreeDigest(copy)!,
      };
      expect(await read()).toBeNull();
    }
    writeFileSync(local, text);
    const extra = join(copy, 'entry.js');
    writeFileSync(extra, "throw new Error('do not run')");
    pin = { ...profile.review!, packageDigest: computePluginTreeDigest(copy)! };
    expect(await read()).toBeNull();
    rmSync(extra);
    pin = profile.review;
    expect((await read())?.order).toBe('oldest-first');
    rmSync(copy, { recursive: true });
    expect(await read()).toBeNull();
    expect(await read()).toBeNull();
    const after = await facts();
    expect(after.revision).toBe(before.revision);
    expect(after.tasks).toEqual(before.tasks);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

test('two manifest-only authors change priority over the same evidence with no runtime imports', () => {
  const home = temp('review-authors-');
  const facts: ProjectWorkFacts = {
    audience: 'private',
    projectId: 'p',
    projectSlug: 'notes',
    revision: 'r',
    coverage: 'complete',
    taskDependencies: 'unknown',
    observedAt: at,
    claims: null,
    coordinatorSlots: null,
    tasks: ['old', 'recent'].map((taskId, index) => {
      const pullRequest = {
        host: 'forge.test',
        provider: 'github',
        repository: { owner: 'team', name: 'notes' },
        ref: taskId,
      };
      return {
        taskId,
        title: taskId,
        status: 'blocked',
        taskCreatedAt: '2026-01-01T00:00:00Z',
        evidence: `/api/tasks/${taskId}`,
        blocker: {
          kind: 'pull-request-checks',
          pullRequest,
          at: `2026-10-0${index + 1}T00:00:00Z`,
        },
        pulls: [
          {
            ...pullRequest,
            origin: 'task-declared',
            observedAt: at,
            availability: 'observed',
            head: 'abc',
            state: 'OPEN',
            waits: Array.from({ length: index + 1 }, (_, i) => ({
              chat: String(i),
              since: at,
              until: 'merged' as const,
            })),
          },
        ],
      };
    }),
  };
  const snapshot = structuredClone(facts);
  const [impact, oldest] = [bundled, independent].map((path) => {
    const { source, skills, manifest } = inspectPluginReview(path);
    expect(skills).toEqual([]);
    expect(Object.keys(manifest.extensions!)).toEqual(['io.kontourai.station']);
    const directory = join(home, 'config', 'reviews', source.name);
    mkdirSync(directory, { recursive: true });
    cpSync(path, directory, { recursive: true });
    expect(readdirSync(directory)).toEqual(['plugin.json']);
    expect(readFileSync(join(directory, 'plugin.json'), 'utf8')).not.toMatch(
      /src-(ui|server)|@kontourai\/station-|import\s*\(/,
    );
    const policy = readDistributionReview(
      {
        source: 'local',
        name: source.name,
        packageDigest: source.packageDigest,
      },
      home,
    );
    if (!policy) throw new Error('Author package was not available');
    const result = compareWorkReview(facts, policy);
    expect(result.packageDigest).toBe(source.packageDigest);
    expect(result.selected.ranked.map((row) => row.evidence).sort()).toEqual(
      facts.tasks.map((task) => task.evidence),
    );
    return result;
  });
  expect(impact.selected.proposed).toBe('recent');
  expect(oldest.selected.proposed).toBe('old');
  expect(oldest.selected).toEqual(impact.alternative);
  expect(facts).toEqual(snapshot);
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
