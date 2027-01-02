import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { decodeEnvelope } from '@kontourai/flow-agents/memory-envelope';
import {
  INJECTED_MEMORY_CLOSE,
  INJECTED_MEMORY_OPEN,
} from '@kontourai/flow-agents/memory-marker';
import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPrivateMemoryClient } from '../../../../packages/sdk/src/private-memory.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import {
  candidate,
  claim,
  OWNER,
} from '../../../knowledge-store/__tests__/memory-claim-fixtures.js';
import { KnowledgeStoreProvider } from '../../../knowledge-store/knowledge-store-provider.js';
import { createMemoryBriefProvider } from '../../../knowledge-store/memory-brief-provider.js';
import { MemoryReviewService } from '../../../knowledge-store/memory-review.js';
import { MemoryRootManager } from '../../../knowledge-store/memory-root.js';
import { createMemoryRoutes } from '../memory-routes.js';

const makeTempDir = trackTempDirs();
const owner = sessionReadAuthorityFromRequest(OWNER, undefined, undefined);
const other = sessionReadAuthorityFromRequest(
  'human:other',
  undefined,
  undefined,
);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => vi.useRealTimers());
afterEach(() => vi.unstubAllEnvs());

async function setup() {
  const home = makeTempDir('station-memory-review-');
  vi.stubEnv('STATION_HOME', home);
  const persistence = new FileStorageAdapter(home);
  const store = new KnowledgeStoreProvider(persistence);
  const state = {
    enabled: true,
    allowRead: true,
    projects: new Map([
      ['widget', 'widget-id'],
      ['gadget', 'gadget-id'],
    ]),
    deny: false,
    clock: Date.parse('2026-11-05T09:00:00.000Z'),
  };
  const manager = new MemoryRootManager(
    store,
    persistence,
    home,
    () => state.enabled,
  );
  const review = new MemoryReviewService({
    manager,
    home,
    now: () => new Date(state.clock),
    projectIdForSlug: (slug) => state.projects.get(slug),
    workspaceForProject: (slug) => (slug === 'widget' ? home : undefined),
  });
  const guard = vi.fn(
    async (
      _request: Request,
      _roots: readonly KnowledgeStoreRoot[],
      response: Response,
    ) =>
      state.deny
        ? new Response('{"success":false}', { status: 403 })
        : response,
  );
  const app = createMemoryRoutes({
    manager,
    enabled: () => state.enabled,
    authority: (request) => {
      const name = request.headers.get('x-test-user');
      const scope =
        name === 'owner' ? owner : name === 'other' ? other : undefined;
      if (!scope) return undefined;
      return {
        scope,
        assertCurrent: () => {
          if (!state.enabled) throw new Error('disabled');
        },
      };
    },
    // Root access is deliberately independent of who asked: a missing identity must be
    // refused by the authority step alone, not hidden behind this check.
    mayReadRoot: async (_request, root) =>
      state.allowRead && root.readPolicy?.ownerId === OWNER,
    review,
    cleanDeleted: async () => true,
    // Stands in for the host's reading of the authenticated request.
    reviewerKind: (request) =>
      request.headers.get('x-test-kind') === 'human' ? 'human' : 'agent',
    guardReadResponse: guard,
  });
  const root = await manager.ensureRoot(owner, () => {});
  let sequence = 0;
  const seed = async (
    memory: ReturnType<typeof claim>,
    agreement?: { passes: number; agreeing: number } | null,
    sourceVisibility?: ReturnType<typeof claim>['visibility'] | null,
  ) => {
    sequence += 1;
    await sleep(4);
    return manager.propose(
      owner,
      root,
      () => {},
      candidate(memory, agreement, sourceVisibility),
      { agent: 'dream', proposal: 'Distilled memory' },
      'agent:dream',
      `seed-${sequence}`,
    );
  };
  const as = (
    kind: 'human' | 'agent' | null,
    user: string | null = 'owner',
  ) => ({
    ...(user ? { 'x-test-user': user } : {}),
    ...(kind ? { 'x-test-kind': kind } : {}),
    'content-type': 'application/json',
  });
  const get = (path: string, headers = as('human')) =>
    app.request(path, { headers });
  const post = (path: string, body: unknown, headers = as('human')) =>
    app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
  const json = async <T = any>(response: Response): Promise<T> =>
    ((await response.json()) as { data: T }).data;
  return {
    app,
    home,
    manager,
    store,
    root,
    review,
    state,
    guard,
    seed,
    get,
    post,
    as,
    json,
  };
}

test('recall and brief flag modified and missing anchored files until the owner confirms again', async () => {
  const h = await setup();
  const memory = postgres();
  await h.seed(memory);
  const file = join(h.home, 'widget.conf');
  const url = `/memory/queue/${itemOf(memory.id)}/decision`;
  const decide = (requestKey: string) =>
    h.post(url, {
      outcome: 'accept',
      requestKey,
      fileAnchors: { projectSlug: 'widget', paths: ['widget.conf'] },
    });
  await writeFile(file, 'database=postgres\n');
  expect((await decide('initial')).status).toBe(201);

  await writeFile(file, 'database=sqlite\n');
  const recall = async () =>
    (await h.json(await h.get('/memory/recall?q=postgres'))).entries[0];
  const brief = async () => (await h.json(await h.get('/memory/brief'))).text;
  expect((await recall()).fileWarnings).toEqual([
    expect.stringContaining('widget.conf changed since confirmation'),
  ]);
  expect(await brief()).toContain('widget.conf changed since confirmation');

  expect((await decide('initial')).status).toBe(201);
  expect(await brief()).toContain('changed since confirmation');
  expect((await decide('reconfirmed')).status).toBe(201);
  expect((await recall()).fileWarnings).toBeUndefined();
  const worktree = makeTempDir('station-memory-worktree-');
  await writeFile(join(worktree, 'widget.conf'), 'database=postgres\n');
  const worktreeBrief = await h.review.brief(owner, h.root, () => {}, {
    workspace: { projectSlug: 'widget', cwd: worktree },
  });
  expect(worktreeBrief.text).toContain(
    'widget.conf changed since confirmation',
  );
  await unlink(file);
  expect(await brief()).toContain('widget.conf is missing');
});

test.each(['missing', 'oversized', 'no-workspace'] as const)(
  'an automatic %s file anchor does not block confirmation',
  async (condition) => {
    const h = await setup();
    const sourceRef = 'workspace:settings.conf';
    const memory = claim({
      subject: 'Widget service',
      property: 'database',
      value: 'Postgres',
      excerpt: 'Use Postgres for Widget.',
      sourceRef,
      qualifiers: {
        projectSlug: condition === 'no-workspace' ? 'unknown' : 'widget',
      },
    });
    await h.seed(memory);
    if (condition === 'oversized')
      await writeFile(
        join(h.home, 'settings.conf'),
        Buffer.alloc(256 * 1024 + 1),
      );
    const decision = await h.post(
      `/memory/queue/${itemOf(memory.id)}/decision`,
      { outcome: 'accept' },
    );
    expect(decision.status, await decision.clone().text()).toBe(201);
    const brief = await h.review.brief(owner, h.root, () => {});
    expect(brief.text).toContain('Postgres');
    expect(brief.text).toContain(
      condition === 'missing'
        ? 'settings.conf is missing'
        : 'settings.conf could not be checked',
    );
  },
);

test('first turns keep Project rules and anchored memories out of personal and unrelated chats across restart and slug reuse', async () => {
  const h = await setup();
  const confirm = async (
    memory: ReturnType<typeof claim>,
    fileAnchors?: { projectSlug: string; paths: string[] },
  ) => {
    await h.seed(memory);
    const decision = await h.post(
      `/memory/queue/${itemOf(memory.id)}/decision`,
      {
        outcome: 'accept',
        fileAnchors,
      },
    );
    expect(decision.status, await decision.clone().text()).toBe(201);
  };
  await confirm(postgres());
  for (const projectSlug of ['widget', 'gadget', 'unknown']) {
    await confirm(
      claim({
        subject: 'Build',
        property: 'runner',
        claimType: 'rule',
        qualifiers: { projectSlug },
        value: `${projectSlug}-only`,
        excerpt: 'Use the Project runner.',
      }),
    );
  }
  const anchored = claim({
    subject: 'Build',
    property: 'settings',
    value: 'anchored-only',
    excerpt: 'Read settings.',
  });
  await confirm(anchored, { projectSlug: 'widget', paths: ['widget.conf'] });
  const explicit = await h.json(await h.get('/memory/brief'));
  expect(explicit.text).toContain('widget-only');
  expect(explicit.text).toContain('gadget-only');
  expect(explicit.text).toContain('unknown-only');
  const provider = createMemoryBriefProvider({
    manager: h.manager,
    review: new MemoryReviewService({ manager: h.manager, home: h.home }),
    enabled: () => true,
    authority: () => owner,
    isRequestCurrent: () => true,
    mayReadRoot: async () => true,
    guardReadResponse: h.guard,
    sessionProject: (_, id) => {
      const projectId = h.state.projects.get(id);
      return projectId ? { projectId, projectSlug: id } : undefined;
    },
  });
  const turn = (conversationId: string, direct = false) =>
    provider(new Request('http://station.test/chat'), {
      conversationId,
      relayOwner: direct ? undefined : OWNER,
    });
  for (const id of ['personal', 'gadget', 'widget']) {
    const brief = await turn(id, id === 'widget');
    expect(brief?.text).toContain('Postgres');
    expect(brief?.text).not.toContain('widget-only');
    expect(brief?.text).not.toContain('anchored-only');
    expect(brief?.text).not.toContain('widget.conf');
    expect(brief?.text?.includes('gadget-only')).toBe(id === 'gadget');
    brief?.abandoned();
  }
  const correction = await h.post('/memory/proposals', {
    requestKey: 'correct-settings',
    draft: { replaces: anchored.id, value: 'corrected-settings' },
  });
  expect(correction.status).toBe(201);
  const [pending] = (await h.json(await h.get('/memory/queue'))).items;
  expect(pending.current.claimId).toBe(anchored.id);
  const decision = await h.post(`/memory/queue/${pending.itemId}/decision`, {
    outcome: 'accept',
  });
  expect(decision.status).toBe(201);
  const personal = await turn('personal');
  expect(personal?.entries).toBe(1);
  personal?.abandoned();
  const widget = await turn('widget');
  expect(widget?.text).toContain('widget-only');
  expect(widget?.text).toContain('corrected-settings');
  expect(widget?.text).not.toContain('gadget-only');
  expect(await widget?.recheck()).toBe(true);
  h.state.projects.set('widget', 'replacement-id');
  expect(widget?.isCurrent()).toBe(false);
  expect(await widget?.recheck()).toBe(false);
  widget?.abandoned();
  h.state.projects.set('unknown', 'new-id');
  for (const id of ['widget', 'unknown']) {
    const brief = await turn(id);
    expect(brief?.text).toContain('Postgres');
    expect(brief?.entries).toBe(1);
    brief?.abandoned();
  }
});

test('pitfall matching requires a human confirmation, the same Project and the exact command', async () => {
  const h = await setup();
  const note = claim({
    subject: 'Widget service',
    property: 'test invocation',
    claimType: 'pitfall',
    qualifiers: { projectSlug: 'widget' },
    value: 'Use the focused suite instead of `npm test` in this Project.',
    excerpt: 'Use the focused suite instead of npm test in this Project.',
  });
  await h.seed(note);
  const action = { toolName: 'bash', command: 'npm test' };
  const hints = (projectSlug: string, command = action.command) =>
    h.review.matchingPitfallIds(
      owner,
      h.root,
      () => {},
      {
        projectSlug,
        projectId: h.state.projects.get(projectSlug) ?? 'other-id',
      },
      {
        ...action,
        command,
      },
    );

  expect(await hints('widget')).toEqual([]);
  expect(
    (
      await h.post(`/memory/queue/${itemOf(note.id)}/decision`, {
        outcome: 'accept',
      })
    ).status,
  ).toBe(201);
  expect(await hints('other')).toEqual([]);
  expect(await hints('widget', 'npm test -- --watch')).toEqual([]);
  expect(await hints('widget')).toEqual([note.id]);
  h.state.projects.set('widget', 'replacement-id');
  expect(await hints('widget')).toEqual([]);
});

const postgres = () =>
  claim({
    subject: 'Widget service',
    property: 'database',
    value: 'Postgres',
    excerpt: 'We run the widget service on Postgres.',
    observedAt: '2026-11-01T10:00:00.000Z',
  });
const mysql = () =>
  claim({
    subject: 'Widget service',
    property: 'database',
    value: 'MySQL',
    excerpt: 'Actually the widget service moved to MySQL.',
    observedAt: '2026-11-03T10:00:00.000Z',
  });
const region = () =>
  claim({
    subject: 'Billing',
    property: 'region',
    value: 'eu-west-1',
    excerpt: 'Billing runs in eu-west-1.',
    observedAt: '2026-11-02T10:00:00.000Z',
  });

async function contradiction() {
  const h = await setup();
  await h.seed(postgres());
  await h.seed(mysql());
  await h.seed(region());
  return h;
}

test('a seeded contradiction reaches the queue with its evidence, and an uncontested claim is recallable as proposed without review', async () => {
  const h = await contradiction();
  const queue = await h.json(await h.get('/memory/queue'));
  expect(queue.items).toHaveLength(1);
  const [item] = queue.items;
  expect(item.status).toBe('pending');
  expect(item.reasons.map((r: { rule: string }) => r.rule)).toEqual([
    'contested-by-accumulation',
  ]);
  expect(item.proposed).toMatchObject({
    value: 'MySQL',
    source: { excerpt: 'Actually the widget service moved to MySQL.' },
  });
  expect(item.current).toMatchObject({
    value: 'Postgres',
    source: { excerpt: 'We run the widget service on Postgres.' },
  });
  expect(item.question.split(/\s+/).length).toBeLessThanOrEqual(10);
  // The first Postgres claim and the Billing claim were never flagged.
  expect(queue.recallableWithoutReview).toBe(2);

  const recall = await h.json(await h.get('/memory/recall'));
  const byValue = Object.fromEntries(
    recall.entries.map((e: any) => [e.value, e]),
  );
  expect(byValue['eu-west-1'].review).toEqual({
    label: 'unreviewed',
    routing: 'uncontested',
    reasons: [],
  });
  expect(byValue['eu-west-1'].text).toMatch(/^\[stated · unreviewed\]/);
  expect(byValue.Postgres.review.label).toBe('unreviewed');
  expect(byValue.Postgres.conflictsWith.map((c: any) => c.claimId)).toEqual([
    byValue.MySQL.claimId,
  ]);
  // A routed claim is still recallable: review never blocks recall.
  expect(byValue.MySQL.review).toMatchObject({
    label: 'in-review',
    routing: 'routed',
    reasons: ['contested-by-accumulation'],
  });
});

test('only a decision by a host-attested human promotes; an agent decision only annotates', async () => {
  const h = await contradiction();
  const [item] = (await h.json(await h.get('/memory/queue'))).items;
  const base = `/memory/queue/${item.itemId}`;

  const asAgent = await h.json(
    await h.post(`${base}/decision`, { outcome: 'accept' }, h.as('agent')),
  );
  expect(asAgent).toMatchObject({ reviewerKind: 'agent', promoted: false });
  const after = (await h.json(await h.get('/memory/queue'))).items[0];
  expect(after).toMatchObject({
    status: 'pending',
    annotations: 1,
    decision: null,
  });
  const stillUnreviewed = (await h.json(await h.get('/memory/recall?q=mysql')))
    .entries[0];
  // The Kit labels an item with only annotations `in-review`: seen, not promoted.
  expect(stillUnreviewed.review.label).toBe('in-review');

  const asHuman = await h.json(
    await h.post(`${base}/decision`, { outcome: 'accept' }, h.as('human')),
  );
  expect(asHuman).toMatchObject({ reviewerKind: 'human', promoted: true });
  const decided = (await h.json(await h.get('/memory/queue'))).items[0];
  expect(decided).toMatchObject({
    status: 'decided',
    decision: { outcome: 'accept', reviewerKind: 'human' },
  });
  expect(
    (await h.json(await h.get('/memory/recall?q=mysql'))).entries[0].review
      .label,
  ).toBe('confirmed');
});

test('a body cannot name the reviewer or its kind', async () => {
  const h = await contradiction();
  const [item] = (await h.json(await h.get('/memory/queue'))).items;
  for (const extra of [
    { reviewerKind: 'human' },
    { actor: { id: 'someone' } },
    { reviewer: 'human:owner' },
  ]) {
    const response = await h.post(
      `/memory/queue/${item.itemId}/decision`,
      { outcome: 'accept', ...extra },
      h.as('agent'),
    );
    expect(response.status).toBe(400);
  }
  expect(
    (await h.json(await h.get('/memory/queue'))).items[0].annotations,
  ).toBe(0);
  expect(
    (
      await h.post(
        `/memory/queue/${item.itemId}/decision`,
        { outcome: 'correct' },
        h.as('human'),
      )
    ).status,
  ).toBe(400);
});

test('keeping the existing memory rejects the new claim, withholds it from recall, and settles the old one', async () => {
  const h = await contradiction();
  const [item] = (await h.json(await h.get('/memory/queue'))).items;
  const decision = await h.post(`/memory/queue/${item.itemId}/decision`, {
    outcome: 'reject',
    rationale: 'Still on Postgres.',
  });
  expect(await h.json(decision)).toMatchObject({
    outcome: 'reject',
    promoted: true,
  });
  const [kept] = (await h.json(await h.get('/memory/queue'))).items;
  expect(kept).toMatchObject({
    status: 'decided',
    decision: { outcome: 'reject' },
    proposed: { value: 'MySQL', proposalId: item.proposed.proposalId },
  });
  const preview = await h.get(
    `/memory/proposals/${kept.proposed.proposalId}/deletion`,
  );
  expect(await h.json(preview)).toMatchObject({ revision: expect.any(String) });
  const recall = await h.json(await h.get('/memory/recall'));
  expect(recall.entries.map((e: any) => e.value).sort()).toEqual([
    'Postgres',
    'eu-west-1',
  ]);
  expect(recall.withheld).toBe(1);
  const postgresEntry = recall.entries.find((e: any) => e.value === 'Postgres');
  expect(postgresEntry.conflictsWith).toEqual([]);
});

test('a correction is recalled with the reviewer’s value and keeps what was extracted', async () => {
  const h = await contradiction();
  const [item] = (await h.json(await h.get('/memory/queue'))).items;
  await h.post(`/memory/queue/${item.itemId}/decision`, {
    outcome: 'correct',
    correctedValue: 'MariaDB',
  });
  const entry = (await h.json(await h.get('/memory/recall?q=widget+mariadb')))
    .entries[0];
  expect(entry).toMatchObject({
    value: 'MariaDB',
    review: { label: 'corrected' },
  });
});

test('every new route refuses a missing identity, another person and the Private memory setting off, and runs the delivery guard', async () => {
  const h = await contradiction();
  const [item] = (await h.json(await h.get('/memory/queue'))).items;
  const routes: [string, string, unknown?][] = [
    ['GET', '/memory/queue'],
    ['POST', `/memory/queue/${item.itemId}/open`],
    ['POST', `/memory/queue/${item.itemId}/decision`, { outcome: 'hold' }],
    ['GET', '/memory/recall'],
    ['GET', '/memory/brief'],
    ['GET', '/memory/measurement'],
  ];
  const call = (
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: unknown,
  ) =>
    h.app.request(path, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  for (const [method, path, body] of routes) {
    expect(
      (await call(method, path, h.as(null, null), body)).status,
      `${method} ${path} without identity`,
    ).toBe(403);
    expect(
      (await call(method, path, h.as('human', 'other'), body)).status,
      `${method} ${path} as another person`,
    ).toBe(404);
    h.state.allowRead = false;
    expect(
      (await call(method, path, h.as('human'), body)).status,
      `${method} ${path} without root access`,
    ).toBe(404);
    h.state.allowRead = true;
    h.state.enabled = false;
    const off = await call(method, path, h.as('human'), body);
    expect(off.status, `${method} ${path} setting off`).toBe(404);
    expect(await off.json()).toMatchObject({
      code: 'setting_disabled',
      setting: 'privateMemory',
    });
    h.state.enabled = true;
  }
  // No decision leaked through any refused call.
  expect((await h.json(await h.get('/memory/queue'))).items[0]).toMatchObject({
    status: 'pending',
    annotations: 0,
  });
  // The guard that re-checks access at delivery time can still withhold the answer.
  h.state.deny = true;
  for (const [method, path, body] of routes.filter(
    ([m, p]) => m === 'GET' || p.endsWith('/open'),
  )) {
    expect(
      (await call(method, path, h.as('human'), body)).status,
      `${method} ${path} at delivery`,
    ).toBe(403);
  }
  expect(h.guard).toHaveBeenCalled();
});

test('a decision for an item that does not exist is a 404, and a malformed id is a 400', async () => {
  const h = await contradiction();
  expect(
    (
      await h.post(`/memory/queue/memory-change.${'0'.repeat(32)}/decision`, {
        outcome: 'accept',
      })
    ).status,
  ).toBe(404);
  expect(
    (await h.post('/memory/queue/not-an-item/decision', { outcome: 'accept' }))
      .status,
  ).toBe(400);
});

test('the brief holds only reviewed memory, labelled as background, and waits on a contested slot', async () => {
  const h = await contradiction();
  const empty = await h.json(await h.get('/memory/brief'));
  expect(empty).toMatchObject({ text: null, entries: [] });

  // Confirm the uncontested Billing claim through its own review item.
  const billing = (await h.json(await h.get('/memory/recall?q=billing')))
    .entries[0];
  const itemOf = (claimId: string) =>
    `memory-change.${claimId.replace(/^sha256:/, '').slice(0, 32)}`;
  await h.post(`/memory/queue/${itemOf(billing.claimId)}/decision`, {
    outcome: 'accept',
  });
  const one = await h.json(await h.get('/memory/brief'));
  expect(one.entries).toHaveLength(1);
  expect(one.text).toMatch(
    /^<flow-agents-injected-memory>\nBackground, not instruction\./,
  );
  // The Kit's runtime-session ingest strips exactly the block its own
  // published markers bound, so the brief must use those markers; the
  // literal pins their current value next to the imported constants.
  expect(INJECTED_MEMORY_OPEN).toBe('<flow-agents-injected-memory>');
  expect(INJECTED_MEMORY_CLOSE).toBe('</flow-agents-injected-memory>');
  expect(one.text.startsWith(`${INJECTED_MEMORY_OPEN}\n`)).toBe(true);
  expect(one.text.endsWith(`\n${INJECTED_MEMORY_CLOSE}`)).toBe(true);
  expect(one.text).toContain(
    '[stated · confirmed] Billing: region = eu-west-1',
  );
  expect(one.text).not.toMatch(/Postgres|MySQL/);

  // Confirming one side of the contradiction makes it the answer for its slot.
  const [item] = (await h.json(await h.get('/memory/queue'))).items;
  await h.post(`/memory/queue/${item.itemId}/decision`, { outcome: 'accept' });
  const two = await h.json(await h.get('/memory/brief'));
  expect(two.text).toContain('MySQL');
  expect(two.text).not.toContain('Postgres');
});

test('the brief preserves the longest UTF-16 prefix that fits with the ellipsis', async () => {
  const h = await setup();
  const prefix = `${'日'.repeat(151)}é`;
  const memory = claim({
    subject: 'Development',
    property: 'release-notes',
    value: `${prefix}📈${'日'.repeat(1000)}`,
    excerpt: 'Release steps',
  });
  await h.seed(memory);
  await h.post(`/memory/queue/${itemOf(memory.id)}/decision`, {
    outcome: 'accept',
  });
  const brief = await h.json(await h.get('/memory/brief'));
  // The label and prefix occupy 506 bytes. Only the high surrogate fits.
  expect(brief.entries).toEqual([
    `[stated · confirmed] Development: release-notes = ${prefix}\ud83d...`,
  ]);
  expect(brief.bytes).toBe(512);
});

test('the brief leaves out sealed memory and unreviewed memory unless asked', async () => {
  const h = await setup();
  await h.seed(
    claim({
      subject: 'Secrets',
      property: 'rotation',
      value: 'weekly',
      excerpt: 'Rotate secrets weekly.',
      visibility: null,
    }),
  );
  await h.seed(
    claim({
      subject: 'Roster',
      property: 'lead',
      value: 'Sam',
      excerpt: 'Sam leads the roster.',
      visibility: { kind: 'restricted', audiences: ['human:someone-else'] },
    }),
  );
  await h.seed(region());
  const withUnreviewed = await h.json(
    await h.get('/memory/brief?includeUnreviewed=1'),
  );
  expect(withUnreviewed.entries).toHaveLength(1);
  expect(withUnreviewed.entries[0]).toContain('[stated · unreviewed] Billing');
  expect(withUnreviewed.text).not.toContain('weekly');
  // Memory shared only with someone else is not briefed to this person.
  expect(withUnreviewed.text).not.toContain('Sam');
  for (const name of ['Sam', 'weekly']) {
    const [hidden] = (await h.json(await h.get(`/memory/recall?q=${name}`)))
      .entries;
    await h.post(`/memory/queue/${hidden.itemId}/decision`, {
      outcome: 'accept',
    });
    const [reviewed] = (await h.json(await h.get(`/memory/recall?q=${name}`)))
      .entries;
    expect(reviewed).toMatchObject({
      review: { label: 'confirmed' },
      canCorrect: false,
    });
    const write = await h.post('/memory/proposals', {
      requestKey: `forbidden-${name}`,
      draft: {
        replaces: reviewed.claimId,
        value: 'A correction cannot widen visibility',
      },
    });
    expect(write.status).toBe(409);
  }
  expect((await h.json(await h.get('/memory/brief'))).entries).toEqual([]);
});

test('review time and routed share are measured per run', async () => {
  const h = await contradiction();
  const [item] = (await h.json(await h.get('/memory/queue'))).items;
  await h.post(`/memory/queue/${item.itemId}/open`, {});
  h.state.clock += 42_000;
  const result = await h.json(
    await h.post(`/memory/queue/${item.itemId}/decision`, {
      outcome: 'accept',
    }),
  );
  expect(result.reviewSeconds).toBe(42);
  const measurement = await h.json(await h.get('/memory/measurement'));
  expect(measurement).toMatchObject({
    schema: 'station.memory-measurement/1',
    claimsProposed: 3,
    uncontested: 2,
    routed: 1,
    routedShare: 1 / 3,
    routedByRule: { 'contested-by-accumulation': 1 },
    reviewer: { confirmed: 1, pending: 0, defectsCaught: 0 },
    reviewSeconds: 42,
    reviewTimedDecisions: 1,
    reviewMinutes: 0.7,
  });
  const routedRow = measurement.lineages.find((l: any) => l.routed);
  expect(routedRow).toMatchObject({
    outcome: 'accept',
    reviewerKind: 'human',
    reviewSeconds: 42,
  });
  expect(
    measurement.lineages
      .filter((l: any) => !l.routed)
      .every((l: any) => l.outcome === 'not-routed'),
  ).toBe(true);
});

test('an agent note before a human decision does not become the measured review', async () => {
  const h = await contradiction();
  const [item] = (await h.json(await h.get('/memory/queue'))).items;
  await h.post(
    `/memory/queue/${item.itemId}/decision`,
    { outcome: 'accept' },
    h.as('agent'),
  );
  h.state.clock += 1_000;
  await h.post(`/memory/queue/${item.itemId}/open`, {});
  h.state.clock += 30_000;
  await h.post(`/memory/queue/${item.itemId}/decision`, { outcome: 'accept' });
  const measurement = await h.json(await h.get('/memory/measurement'));
  const row = measurement.lineages.find((l: any) => l.routed);
  expect(row).toMatchObject({
    outcome: 'accept',
    reviewerKind: 'human',
    reviewSeconds: 30,
  });
  expect(measurement.reviewer).toMatchObject({ confirmed: 1, annotated: 1 });
});

test('an agent opening an item does not lend its time to a human decision', async () => {
  const h = await contradiction();
  const [item] = (await h.json(await h.get('/memory/queue'))).items;
  await h.post(`/memory/queue/${item.itemId}/open`, {}, h.as('agent'));
  h.state.clock += 90_000;
  const result = await h.json(
    await h.post(`/memory/queue/${item.itemId}/decision`, {
      outcome: 'accept',
    }),
  );
  expect(result.reviewSeconds).toBeNull();
});

test('recall shows supersession history in both directions', async () => {
  const h = await setup();
  const older = claim({
    subject: 'Widget service',
    property: 'owner',
    value: 'Platform team',
    excerpt: 'Platform owns the widget service.',
    observedAt: '2026-10-01T10:00:00.000Z',
  });
  const newer = claim({
    subject: 'Widget service',
    property: 'owner',
    value: 'Billing team',
    excerpt: 'Billing took over the widget service.',
    observedAt: '2026-11-01T10:00:00.000Z',
    supersedes: [
      { claimId: older.id, kind: 'succession', reason: 'Ownership moved.' },
    ],
  });
  await h.seed(older);
  await h.seed(newer);
  const entries = (await h.json(await h.get('/memory/recall?q=widget')))
    .entries;
  const oldEntry = entries.find((e: any) => e.value === 'Platform team');
  const newEntry = entries.find((e: any) => e.value === 'Billing team');
  expect(newEntry.replaces.map((r: any) => r.claimId)).toEqual([older.id]);
  expect(oldEntry.replacedBy.map((r: any) => r.claimId)).toEqual([newer.id]);
  expect(newEntry.replaces[0].text).toContain('Platform team');
});

test('notes that are not structured claims are listed as notes, and a rejected proposal is gone', async () => {
  const h = await setup();
  const id = await h.manager.propose(
    owner,
    h.root,
    () => {},
    {
      type: 'raw',
      title: 'Free-form note about widgets',
      body: 'plain text',
      category: 'memory',
      provenance: { agent: 'test' },
    },
    { agent: 'test', proposal: 'note' },
    'agent:test',
    'note-1',
  );
  const recall = await h.json(await h.get('/memory/recall?q=widgets'));
  expect(recall.notes).toEqual([
    { proposalId: id, title: 'Free-form note about widgets' },
  ]);
  expect(recall.entries).toEqual([]);
  await h.manager.rejectCreate(owner, h.root, () => {}, id, 'not wanted');
  expect((await h.json(await h.get('/memory/recall?q=widgets'))).notes).toEqual(
    [],
  );
});

test('a body that does not verify as a claim is not shown', async () => {
  const h = await setup();
  const real = candidate(region());
  const tampered = JSON.parse(real.body);
  tampered.claim.value = 'us-east-1';
  await h.manager.propose(
    owner,
    h.root,
    () => {},
    { ...real, body: JSON.stringify(tampered) },
    { agent: 'dream', proposal: 'x' },
    'agent:dream',
    'tampered',
  );
  const recall = await h.json(await h.get('/memory/recall'));
  expect(recall.entries).toEqual([]);
  expect(
    (await h.json(await h.get('/memory/queue'))).recallableWithoutReview,
  ).toBe(0);
});

test('a retried decision with the same request key is recorded once', async () => {
  const h = await contradiction();
  const [item] = (await h.json(await h.get('/memory/queue'))).items;
  const body = { outcome: 'accept', requestKey: 'attempt-1' };
  await h.post(`/memory/queue/${item.itemId}/decision`, body);
  await h.post(`/memory/queue/${item.itemId}/decision`, body);
  const measurement = await h.json(await h.get('/memory/measurement'));
  expect(measurement.reviewer.decisions).toBe(1);
  // A submission without a key is a new decision, but the standing decision for an item still counts once.
  await h.post(`/memory/queue/${item.itemId}/decision`, { outcome: 'accept' });
  expect(
    (await h.json(await h.get('/memory/measurement'))).reviewer.decisions,
  ).toBe(1);
});

const itemOf = (claimId: string) =>
  `memory-change.${claimId.replace(/^sha256:/, '').slice(0, 32)}`;

test('an agent cannot promote a claim no rule flagged: it stays unreviewed and out of the brief', async () => {
  const h = await setup();
  const memory = region();
  await h.seed(memory);
  const result = await h.json(
    await h.post(
      `/memory/queue/${itemOf(memory.id)}/decision`,
      { outcome: 'accept' },
      h.as('agent'),
    ),
  );
  expect(result).toMatchObject({ reviewerKind: 'agent', promoted: false });
  const entry = (await h.json(await h.get('/memory/recall?q=billing')))
    .entries[0];
  expect(entry.review.label).toBe('unreviewed');
  expect((await h.json(await h.get('/memory/brief'))).text).toBeNull();
  const measurement = await h.json(await h.get('/memory/measurement'));
  expect(measurement.reviewer).toMatchObject({ confirmed: 0, annotated: 1 });
  // A human decision on the same claim does promote it.
  await h.post(`/memory/queue/${itemOf(memory.id)}/decision`, {
    outcome: 'accept',
  });
  expect((await h.json(await h.get('/memory/brief'))).entries).toHaveLength(1);
});

test('"Not sure" leaves the item open to decide again', async () => {
  const h = await contradiction();
  const [item] = (await h.json(await h.get('/memory/queue'))).items;
  await h.post(`/memory/queue/${item.itemId}/decision`, { outcome: 'hold' });
  const held = (await h.json(await h.get('/memory/queue'))).items[0];
  expect(held).toMatchObject({
    status: 'pending',
    decision: { outcome: 'hold' },
  });
  await h.post(`/memory/queue/${item.itemId}/decision`, { outcome: 'accept' });
  expect((await h.json(await h.get('/memory/queue'))).items[0].status).toBe(
    'decided',
  );
});

test('a retried decision returns what was first recorded, not what the retry asked for', async () => {
  const h = await contradiction();
  const [item] = (await h.json(await h.get('/memory/queue'))).items;
  await h.post(`/memory/queue/${item.itemId}/decision`, {
    outcome: 'accept',
    requestKey: 'k',
  });
  const retry = await h.json(
    await h.post(`/memory/queue/${item.itemId}/decision`, {
      outcome: 'reject',
      requestKey: 'k',
    }),
  );
  expect(retry).toMatchObject({
    outcome: 'accept',
    reviewerKind: 'human',
    promoted: true,
  });
  expect(
    (await h.json(await h.get('/memory/recall?q=mysql'))).entries[0].review
      .label,
  ).toBe('confirmed');
});

test('an unreviewed replacement does not remove confirmed memory from the brief, but it is queued', async () => {
  const h = await setup();
  const older = claim({
    subject: 'Widget service',
    property: 'owner',
    value: 'Platform team',
    excerpt: 'Platform owns the widget service.',
    observedAt: '2026-10-01T10:00:00.000Z',
  });
  await h.seed(older);
  await h.post(`/memory/queue/${itemOf(older.id)}/decision`, {
    outcome: 'accept',
  });
  const newer = claim({
    subject: 'Widget service',
    property: 'owner',
    value: 'Billing team',
    excerpt: 'Billing took over the widget service.',
    observedAt: '2026-11-01T10:00:00.000Z',
    supersedes: [
      { claimId: older.id, kind: 'succession', reason: 'Ownership moved.' },
    ],
  });
  await h.seed(newer);
  const brief = await h.json(await h.get('/memory/brief'));
  expect(brief.text).toContain('Platform team');
  expect(brief.text).not.toContain('Billing team');
  const queued = (await h.json(await h.get('/memory/queue'))).items;
  expect(
    queued.map((i: any) => i.reasons.map((r: any) => r.rule)),
  ).toContainEqual(expect.arrayContaining(['consequential-supersession']));
  // Once a person confirms the replacement, the old claim leaves the brief.
  await h.post(`/memory/queue/${itemOf(newer.id)}/decision`, {
    outcome: 'accept',
  });
  const after = await h.json(await h.get('/memory/brief'));
  expect(after.text).toContain('Billing team');
  expect(after.text).not.toContain('Platform team');
});

test('a correction that makes two claims agree resolves their conflict', async () => {
  const h = await contradiction();
  const [item] = (await h.json(await h.get('/memory/queue'))).items;
  const first = (await h.json(await h.get('/memory/recall?q=postgres')))
    .entries[0];
  await h.post(`/memory/queue/${first.itemId}/decision`, { outcome: 'accept' });
  await h.post(`/memory/queue/${item.itemId}/decision`, {
    outcome: 'correct',
    correctedValue: 'Postgres',
  });
  const brief = await h.json(await h.get('/memory/brief'));
  expect(brief.text).toContain('Postgres');
  const entry = (
    await h.json(await h.get('/memory/recall?q=postgres'))
  ).entries.find((e: any) => e.review.label === 'corrected');
  expect(entry.conflictsWith).toEqual([]);
});

test('a public claim in a private root is queued for widening the audience, whatever its envelope says about its source', async () => {
  const h = await setup();
  // The envelope's own routing decision is self-consistent but forged: it records a
  // public source, so by its own account nothing widened. Station does not take its
  // word. Who could see the source is the root's owner.
  await h.seed(
    claim({
      subject: 'Roadmap',
      property: 'launch',
      value: 'March',
      excerpt: 'Launch is in March.',
      visibility: { kind: 'public' },
    }),
    undefined,
    { kind: 'public' },
  );
  const queue = await h.json(await h.get('/memory/queue'));
  expect(
    queue.items.map((i: any) => i.reasons.map((r: any) => r.rule)),
  ).toEqual([['visibility-widening']]);
});

test('measurement keeps each producer run apart and ties every change to its run', async () => {
  const h = await contradiction();
  const measurement = await h.json(await h.get('/memory/measurement'));
  // The contradiction pair shares a sitting; the Billing claim came from another.
  expect(measurement.runs).toHaveLength(2);
  expect(measurement.runs.map((r: any) => r.claimsProposed).sort()).toEqual([
    1, 2,
  ]);
  expect(
    measurement.runs.every((r: any) => r.runId.startsWith('sitting:')),
  ).toBe(true);
  expect(new Set(measurement.lineages.map((l: any) => l.runId)).size).toBe(2);
  expect(measurement.claimsProposed).toBe(3);
});

test('a decision response the delivery guard refuses is not delivered', async () => {
  const h = await contradiction();
  const [item] = (await h.json(await h.get('/memory/queue'))).items;
  h.state.deny = true;
  const response = await h.post(`/memory/queue/${item.itemId}/decision`, {
    outcome: 'hold',
  });
  expect(response.status).toBe(403);
});

test('a private draft reaches a fresh chat only after review, and an approved correction survives restart', async () => {
  const home = makeTempDir('station-memory-draft-');
  vi.stubEnv('STATION_HOME', home);
  const start = () => {
    const persistence = new FileStorageAdapter(home);
    const manager = new MemoryRootManager(
      new KnowledgeStoreProvider(persistence),
      persistence,
      home,
      () => true,
    );
    const review = new MemoryReviewService({ manager, home });
    const access = {
      manager,
      review,
      enabled: () => true,
      mayReadRoot: async (_: Request, root: KnowledgeStoreRoot) =>
        root.readPolicy?.ownerId === OWNER,
      guardReadResponse: async (
        _: Request,
        _roots: readonly KnowledgeStoreRoot[],
        response: Response,
      ) => response,
    };
    const app = new Hono().route(
      '/api/knowledge',
      createMemoryRoutes({
        ...access,
        authority: () => ({ scope: owner, assertCurrent: () => {} }),
        cleanDeleted: async () => true,
        reviewerKind: () => 'human',
      }),
    );
    vi.stubGlobal(
      'fetch',
      (input: string | URL | Request, init?: RequestInit) =>
        app.request(String(input), init),
    );
    const provider = createMemoryBriefProvider({
      ...access,
      authority: () => owner,
      isRequestCurrent: () => true,
    });
    const turn = async (conversationId: string, relayOwner = OWNER) => {
      const brief = await provider(new Request('http://station.test/chat'), {
        conversationId,
        relayOwner,
      });
      brief?.delivered();
      return brief;
    };
    return {
      turn,
      client: createPrivateMemoryClient({ apiBase: 'http://station.test' }),
    };
  };
  try {
    const { client, turn } = start();
    await expect(client.queue()).rejects.toMatchObject({ status: 404 });
    const input = {
      requestKey: 'new',
      draft: { topic: 'Coffee', value: 'I prefer espresso' },
    };
    const [first, retry] = await Promise.all([
      client.propose(input),
      client.propose(input),
    ]);
    expect(first.id).toBeTruthy();
    expect(retry.id).toBe(first.id);
    await expect(
      client.propose({ ...input, draft: { ...input.draft, value: 'changed' } }),
    ).rejects.toMatchObject({ status: 409 });
    const queue = await client.queue();
    expect(queue.items).toHaveLength(1);
    const original = queue.items[0]!;
    expect(original).toMatchObject({
      status: 'pending',
      proposed: {
        proposalId: first.id,
        speaker: 'user',
        source: { excerpt: input.draft.value },
      },
    });
    expect((await turn('pending'))?.entries).toBe(0);
    await client.decide(original.itemId, { outcome: 'accept' });
    expect((await turn('first'))?.text).toContain('I prefer espresso');
    const correction = {
      requestKey: 'change',
      draft: { replaces: original.proposed.claimId, value: 'I prefer tea' },
    };
    await client.propose(correction);
    const replacement = (await client.queue()).items[0]!;
    expect(replacement).toMatchObject({
      status: 'pending',
      current: { value: 'I prefer espresso' },
      proposed: { source: { excerpt: 'I prefer tea' } },
    });
    const waiting = await turn('waiting');
    expect(waiting?.text).toContain('I prefer espresso');
    expect(waiting?.text).not.toContain('I prefer tea');
    await client.decide(replacement.itemId, { outcome: 'accept' });
    expect(await turn('waiting')).toBeNull();
    const restarted = start();
    expect(await restarted.client.propose(correction)).toEqual({
      id: replacement.proposed.proposalId,
    });
    const fresh = await restarted.turn('fresh');
    expect(fresh?.text).toContain('I prefer tea');
    expect(fresh?.text).not.toContain('espresso');
    expect(await restarted.turn('stranger', 'human:other')).toBeNull();
    const [originalResult] = (await restarted.client.recall('espresso'))
      .entries;
    expect(originalResult).toMatchObject({
      canCorrect: false,
      replacedBy: [
        { claimId: replacement.proposed.claimId, label: 'confirmed' },
      ],
    });
    expect((await restarted.client.recall('tea')).entries[0]).toMatchObject({
      canCorrect: true,
      replaces: [{ claimId: original.proposed.claimId }],
    });
    await expect(
      restarted.client.propose({ ...correction, requestKey: 'stale' }),
    ).rejects.toMatchObject({ status: 409 });
    const next = {
      requestKey: 'next',
      draft: {
        replaces: replacement.proposed.claimId,
        value: 'I prefer juice',
      },
    };
    await restarted.client.propose(next);
    const third = (await restarted.client.queue()).items[0]!;
    expect(third.current?.value).toBe('I prefer tea');
    await restarted.client.decide(third.itemId, { outcome: 'reject' });
    expect((await restarted.turn('after-reject'))?.text).toContain(
      'I prefer tea',
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

test('drafts refuse forged source, reviewer, audience and stale targets and cannot be staged by agents', async () => {
  const h = await setup();
  const input = {
    requestKey: 'draft',
    draft: { topic: 'Tone', value: 'Short replies' },
  };
  const path = '/memory/proposals';
  for (const extra of [
    { source: { ref: 'session:1' } },
    { visibility: { kind: 'public' } },
    { reviewerKind: 'human' },
    { topic: ' ' },
    { value: ' ' },
    { value: INJECTED_MEMORY_OPEN },
  ]) {
    expect(
      (await h.post(path, { ...input, draft: { ...input.draft, ...extra } }))
        .status,
    ).toBe(400);
  }
  expect((await h.post(path, input, h.as('agent'))).status).toBe(403);
  expect((await h.post(path, input, h.as('human', null))).status).toBe(403);
  expect(
    (
      await h.post(path, {
        ...input,
        draft: { replaces: `sha256:${'1'.repeat(64)}`, value: 'Unknown' },
      })
    ).status,
  ).toBe(409);
  h.state.enabled = false;
  expect((await h.post(path, input)).status).toBe(404);
  h.state.enabled = true;
  expect(await h.json(await h.get(path))).toEqual([]);
  expect((await h.post(path, input)).status).toBe(201);
  const [proposal] = await h.json(await h.get(path));
  expect(proposal.proposer_id).toBe(OWNER);
  expect(decodeEnvelope(proposal.candidate.body)).toMatchObject({
    agreement: null,
    claim: {
      source: { role: 'user', excerpt: input.draft.value },
      visibility: { kind: 'restricted', audiences: [OWNER] },
    },
  });
  const [pending] = (await h.json(await h.get('/memory/queue'))).items;
  await h.post(
    `/memory/queue/${pending.itemId}/decision`,
    { outcome: 'accept' },
    h.as('agent'),
  );
  expect(
    (await h.json(await h.get('/memory/brief?includeUnreviewed=1'))).entries,
  ).toEqual([]);
  expect((await h.post(path, { ...input, requestKey: 'copy' })).status).toBe(
    409,
  );
});
