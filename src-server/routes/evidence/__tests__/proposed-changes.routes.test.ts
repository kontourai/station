import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';

const makeTempDir = trackTempDirs();

vi.mock('../../../telemetry/metrics.js', () => ({
  reviewDecisions: { add: vi.fn() },
  reviewProposals: { add: vi.fn() },
  reviewQueueDepthSamples: { add: vi.fn() },
  reviewTimeToDecision: { record: vi.fn() },
}));

const { createProposedChangeRoutes } = await import('../proposed-changes.js');
const { ProposedChangeService } = await import(
  '../../../services/projects/proposed-change-service.js'
);

describe('ProposedChange Routes', () => {
  let dir: string;
  let service: InstanceType<typeof ProposedChangeService>;
  let app: ReturnType<typeof createProposedChangeRoutes>;

  beforeEach(() => {
    dir = makeTempDir('proposed-change-routes-test-');
    service = new ProposedChangeService(dir);
    // Every caller may read and change every chat here; the access rule has
    // its own tests below.
    app = createProposedChangeRoutes(service, {
      canRead: () => true,
      canChange: () => true,
    });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('POST / creates and GET / filters proposed changes', async () => {
    const created = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'session-1',
        projectId: 'project-a',
        path: 'README.md',
        changeType: 'modify',
        contentKind: 'markdown',
        baseSnapshot: { content: '# Old' },
        proposedSnapshot: { content: '# New' },
        sourceRuntime: 'claude',
      }),
    });

    expect(created.status).toBe(201);
    const createdBody = await json(created);
    expect(createdBody.success).toBe(true);

    const listBody = await json(
      await app.request('/?status=pending&projectId=project-a'),
    );
    expect(listBody.data).toEqual([
      expect.objectContaining({
        id: createdBody.data.id,
        path: 'README.md',
      }),
    ]);
  });

  test('approve, reject, and bulk decision routes update statuses', async () => {
    const first = await service.create({
      sessionId: 'session-1',
      projectId: 'project-a',
      path: 'a.ts',
      changeType: 'modify',
      contentKind: 'code',
      baseSnapshot: { content: 'a' },
      proposedSnapshot: { content: 'b' },
      sourceRuntime: 'codex',
    });
    const second = await service.create({
      sessionId: 'session-1',
      projectId: 'project-a',
      path: 'b.ts',
      changeType: 'modify',
      contentKind: 'code',
      baseSnapshot: { content: 'a' },
      proposedSnapshot: { content: 'b' },
      sourceRuntime: 'codex',
    });
    const third = await service.create({
      sessionId: 'session-1',
      projectId: 'project-a',
      path: 'c.ts',
      changeType: 'modify',
      contentKind: 'code',
      baseSnapshot: { content: 'a' },
      proposedSnapshot: { content: 'b' },
      sourceRuntime: 'codex',
    });

    const approveBody = await json(
      await app.request(`/${first.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'ship it' }),
      }),
    );
    expect(approveBody.data.status).toBe('approved');

    const rejectBody = await json(
      await app.request(`/${second.id}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'not safe' }),
      }),
    );
    expect(rejectBody.data.status).toBe('rejected');

    const bulkBody = await json(
      await app.request('/bulk/reject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [third.id], reason: 'batch' }),
      }),
    );
    expect(bulkBody.data).toEqual([
      expect.objectContaining({ id: third.id, status: 'rejected' }),
    ]);
  });

  test.each(['human', 'agent'])(
    'has no address that approves several changes at once (%s)',
    async (actorType) => {
      const change = await service.create({
        sessionId: 'session-1',
        projectId: 'project-a',
        path: 'a.ts',
        changeType: 'modify',
        contentKind: 'code',
        baseSnapshot: { content: 'a' },
        proposedSnapshot: { content: 'b' },
        sourceRuntime: 'codex',
      });
      const response = await app.request('/bulk/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [change.id], actorType }),
      });
      expect(response.status).toBe(404);
      expect(service.get(change.id)?.status).toBe('pending');
    },
  );

  test('returns 409 when deciding an already-decided change', async () => {
    const change = await service.create({
      sessionId: 'session-1',
      projectId: 'project-a',
      path: 'a.ts',
      changeType: 'modify',
      contentKind: 'code',
      baseSnapshot: { content: 'a' },
      proposedSnapshot: { content: 'b' },
      sourceRuntime: 'codex',
    });

    await app.request(`/${change.id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const res = await app.request(`/${change.id}/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(409);
  });

  test('returns 409 and preserves the existing record for a duplicate caller id', async () => {
    const body = {
      id: 'caller-provided-change',
      sessionId: 'session-1',
      projectId: 'project-a',
      path: 'a.ts',
      changeType: 'modify',
      contentKind: 'code',
      baseSnapshot: { content: 'a' },
      proposedSnapshot: { content: 'b' },
      sourceRuntime: 'codex',
    };
    expect(
      (
        await app.request('/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).status,
    ).toBe(201);
    const duplicate = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, path: 'replacement.ts' }),
    });

    expect(duplicate.status).toBe(409);
    expect(service.get(body.id)?.path).toBe('a.ts');
  });
});

// A proposed change belongs to the chat it names. The caller here is the
// `x-test-caller` header; Alice may read and change chat-a, Bob may read it
// but change nothing, and nobody else may read it.
describe('a proposed change follows the rules of its chat', () => {
  let dir: string;
  let service: InstanceType<typeof ProposedChangeService>;
  let app: ReturnType<typeof createProposedChangeRoutes>;
  const readers: Record<string, string[]> = { 'chat-a': ['alice', 'bob'] };
  const changers: Record<string, string[]> = { 'chat-a': ['alice'] };
  /** Who may only reject; else whoever may change. */
  const rejecters: Record<string, string[]> = {};
  const caller = (c: { req: { header(name: string): string | undefined } }) =>
    c.req.header('x-test-caller') ?? '';
  const as = (who: string, init: RequestInit = {}) => ({
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'x-test-caller': who,
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  const proposal = (sessionId: string, path = 'a.ts') => ({
    sessionId,
    projectId: 'project-a',
    path,
    changeType: 'modify' as const,
    contentKind: 'code' as const,
    baseSnapshot: { content: 'a' },
    proposedSnapshot: { content: 'b' },
    sourceRuntime: 'codex',
  });

  beforeEach(() => {
    dir = makeTempDir('proposed-change-access-test-');
    service = new ProposedChangeService(dir);
    app = createProposedChangeRoutes(service, {
      canRead: (c, sessionId) =>
        readers[sessionId]?.includes(caller(c)) === true,
      canChange: (c, sessionId) =>
        changers[sessionId]?.includes(caller(c)) === true,
      canReject: (c, sessionId) =>
        (rejecters[sessionId] ?? changers[sessionId])?.includes(caller(c)) ===
        true,
    });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('the list and a single read show only changes of chats the caller may read', async () => {
    const change = await service.create(proposal('chat-a'));
    for (const who of ['alice', 'bob']) {
      expect((await json(await app.request('/', as(who)))).data).toEqual([
        expect.objectContaining({ id: change.id }),
      ]);
      expect((await app.request(`/${change.id}`, as(who))).status).toBe(200);
    }
    expect((await json(await app.request('/', as('mallory')))).data).toEqual(
      [],
    );
    const hidden = await app.request(`/${change.id}`, as('mallory'));
    expect(hidden.status).toBe(404);
    expect(await json(hidden)).toEqual({
      success: false,
      error: 'Proposed change not found',
    });
  });

  test('only a caller who may change the chat proposes into it', async () => {
    for (const who of ['bob', 'mallory']) {
      const refused = await app.request(
        '/',
        as(who, { method: 'POST', body: JSON.stringify(proposal('chat-a')) }),
      );
      expect(refused.status, who).toBe(404);
    }
    expect(service.list()).toEqual([]);
    const created = await app.request(
      '/',
      as('alice', { method: 'POST', body: JSON.stringify(proposal('chat-a')) }),
    );
    expect(created.status).toBe(201);
  });

  test('approving and rejecting need the right to change the chat; a reader decides nothing', async () => {
    const change = await service.create(proposal('chat-a'));
    for (const who of ['bob', 'mallory'])
      for (const decision of ['approve', 'reject']) {
        const refused = await app.request(
          `/${change.id}/${decision}`,
          as(who, { method: 'POST', body: '{}' }),
        );
        expect(refused.status, `${who} ${decision}`).toBe(404);
      }
    expect(service.get(change.id)?.status).toBe('pending');
    const approved = await app.request(
      `/${change.id}/approve`,
      as('alice', { method: 'POST', body: '{}' }),
    );
    expect((await json(approved)).data.status).toBe('approved');
  });

  test('who may only end things there rejects a change, alone or with others, and approves none', async () => {
    readers['chat-c'] = ['alice'];
    rejecters['chat-c'] = ['alice'];
    const one = await service.create(proposal('chat-c', 'one.ts'));
    const two = await service.create(proposal('chat-c', 'two.ts'));
    const decide = (path: string, body: unknown = {}) =>
      app.request(
        path,
        as('alice', { method: 'POST', body: JSON.stringify(body) }),
      );
    expect((await decide(`/${one.id}/approve`)).status).toBe(404);
    expect((await decide(`/${one.id}/reject`)).status).toBe(200);
    expect((await decide('/bulk/reject', { ids: [two.id] })).status).toBe(200);
    expect(service.get(two.id)?.status).toBe('rejected');
    delete readers['chat-c'];
    delete rejecters['chat-c'];
  });

  test('a bulk rejection naming one change the caller may not decide rejects none', async () => {
    readers['chat-b'] = ['bob'];
    changers['chat-b'] = ['bob'];
    const mine = await service.create(proposal('chat-a', 'mine.ts'));
    const theirs = await service.create(proposal('chat-b', 'theirs.ts'));
    const refused = await app.request(
      '/bulk/reject',
      as('alice', {
        method: 'POST',
        body: JSON.stringify({ ids: [mine.id, theirs.id] }),
      }),
    );
    expect(refused.status).toBe(404);
    expect(await json(refused)).toEqual({
      success: false,
      error: 'Proposed change not found',
    });
    expect(service.get(mine.id)?.status).toBe('pending');
    expect(service.get(theirs.id)?.status).toBe('pending');
    delete readers['chat-b'];
    delete changers['chat-b'];
  });
});
