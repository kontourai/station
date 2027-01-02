import { generateKeyPairSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import {
  funding,
  type Packet,
  type Release,
  signer,
} from './review-exchange.js';
import { taskReviewer } from './task-review.js';

const yes = async () => true;
const selection = {
  agent: 'reviewer',
  cwd: '/private/runner',
  funding,
} as const;
const databases: DatabaseSync[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const db of databases.splice(0)) db.close();
});

async function setup() {
  const station = (environment: string) => {
    const db = new DatabaseSync(':memory:');
    databases.push(db);
    return {
      db,
      environment,
      key: generateKeyPairSync('ed25519').privateKey,
      api: `https://${environment}.test`,
      credential: `local-${environment}`,
    };
  };
  const source = station('a');
  const reviewer = station('b');
  const a = taskReviewer(source);
  const b = taskReviewer(reviewer);
  const state = {
    revision: 'rev1',
    enabled: true,
    launches: 0,
    imports: 0,
    lost: false,
    loseNextPost: false,
    posts: new Map<string, string>(),
  };
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const { hostname, pathname } = new URL(input);
    const env = hostname.split('.')[0];
    const success = (data: unknown) => Response.json({ success: true, data });
    if (pathname === '/.well-known/station/v1')
      return Response.json({ environmentId: env });
    expect(new Headers(init.headers).get('authorization')).toBe(
      `Bearer local-${env}`,
    );
    if (pathname === '/api/feature-previews')
      return success([{ id: 'task-review', enabled: state.enabled }]);
    if (env === 'a') {
      if (pathname === '/api/tasks/private')
        return success({ id: 'private', createdAt: 'original' });
      if (pathname === '/api/tasks/private/room/document')
        return success({
          kind: 'snapshot',
          revision: state.revision,
          text: 'Selected Plan',
        });
      if (pathname === '/api/tasks/private/room/messages') {
        state.imports++;
        const body = String(init.body);
        const { proposalId, expectedTaskCreatedAt } = JSON.parse(body);
        expect(expectedTaskCreatedAt).toBe('original');
        const prior = state.posts.get(proposalId);
        if (prior && prior !== body)
          return success({ kind: 'rejected', reason: 'conflict' });
        state.posts.set(proposalId, body);
        if (state.loseNextPost) {
          state.loseNextPost = false;
          throw new Error('Lost room acknowledgement');
        }
        const seq = [...state.posts.keys()].indexOf(proposalId) + 1;
        const hash = 'a'.repeat(64);
        return success({
          kind: prior ? 'duplicate' : 'committed',
          receipt: {
            schemaVersion: 'station.project-task-room-append-receipt/v1',
            proposalId,
            proposalDigest: hash,
            envelopeDigest: hash,
            coordinate: { channelId: 'room', epoch: 1, seq },
            checkpoint: {
              channelId: 'room',
              epoch: 1,
              throughSeq: seq,
              checkpointDigest: hash,
              retainedAnchorSeq: 0,
              retainedAnchorDigest: hash,
            },
            committedAt: '2026-12-15T00:00:00.000Z',
            assurance: 'L0',
          },
        });
      }
    }
    if (env === 'b' && pathname === '/api/orchestration/delegations') {
      state.launches++;
      const body = JSON.parse(String(init.body));
      expect(body.target).toEqual({
        agent: selection.agent,
        workspace: { kind: 'directory', cwd: selection.cwd },
        environment: { kind: 'current' },
      });
      if (state.lost) throw new Error('Lost acknowledgement');
      return success({
        taskId: 'local',
        sessionId: 's',
        turnId: 'initial',
        target: { id: selection.agent },
        resolution: { environmentId: 'b' },
      });
    }
    if (
      env === 'b' &&
      pathname === '/api/orchestration/delegations/local/events'
    )
      return success({
        taskId: 'local',
        sessionId: 's',
        status: 'completed',
        target: { id: selection.agent },
        events: [
          {
            method: 'turn.completed',
            turnId: 'other',
            text: 'PRIVATE FOLLOW-UP',
          },
          {
            method: 'turn.completed',
            turnId: 'initial',
            text: 'Selected answer',
          },
        ],
      });
    throw new Error(`Unexpected request ${pathname}`);
  });
  const expires = Date.now() + 60_000;
  const { id, packet: invite } = await a.invite(
    'private',
    b.identity,
    expires,
    yes,
  );
  const release: Release = (request) => a.release(id, request);
  const start = (confirm = yes) =>
    b.start(invite, a.identity, release, selection, confirm);
  return { a, b, invite, source, reviewer, id, release, start, state, expires };
}

it('requires the pinned sender, receiver, environment and reviewer funding before requesting text', async () => {
  const { a, b, invite, reviewer, state } = await setup();
  const never = vi.fn<Release>();
  const other = taskReviewer({
    ...reviewer,
    key: generateKeyPairSync('ed25519').privateKey,
  });
  await expect(
    b.start(invite, other.identity, never, selection, yes),
  ).rejects.toThrow('signature');
  await expect(
    other.start(invite, a.identity, never, selection, yes),
  ).rejects.toThrow('identity');
  await expect(
    b.start(
      invite,
      { ...a.identity, environment: 'wrong' },
      never,
      selection,
      yes,
    ),
  ).rejects.toThrow('identity');
  await expect(
    b.start(
      invite,
      a.identity,
      never,
      { ...selection, funding: JSON.parse('null') },
      yes,
    ),
  ).rejects.toThrow('funding');
  expect(never).not.toHaveBeenCalled();
  expect(state.launches).toBe(0);
});

it('refuses a replayed signed preview in place of dispatch authorization', async () => {
  const { a, b, invite, release, state } = await setup();
  let cached: Packet | undefined;
  await expect(
    b.start(
      invite,
      a.identity,
      async (request) => (cached ??= await release(request)),
      selection,
      yes,
    ),
  ).rejects.toThrow('does not match');
  expect(state.launches).toBe(0);
});

it.each(['revision', 'disabled', 'expired', 'revoked'] as const)(
  'rechecks %s after reviewer consent',
  async (change) => {
    const { start, state, expires, a, id } = await setup();
    const run = start(async () => {
      if (change === 'revision') state.revision = 'rev2';
      if (change === 'disabled') state.enabled = false;
      if (change === 'expired') vi.spyOn(Date, 'now').mockReturnValue(expires);
      if (change === 'revoked') a.revoke(id);
      return true;
    });
    await expect(run).rejects.toThrow(
      {
        revision: 'Plan changed',
        disabled: 'Task review is unavailable',
        expired: 'expired',
        revoked: 'revoked',
      }[change],
    );
    expect(state.launches).toBe(0);
  },
);

it('keeps a lost create reserved on both sides even if the reviewer loses local state', async () => {
  const { start, state, reviewer, invite, release, a } = await setup();
  state.lost = true;
  await expect(start()).rejects.toThrow('Lost acknowledgement');
  await expect(start()).rejects.toThrow('already attempted');
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  await expect(
    taskReviewer({ ...reviewer, db }).start(
      invite,
      a.identity,
      release,
      selection,
      yes,
    ),
  ).rejects.toThrow('already released');
  expect(state.launches).toBe(1);
});

it('only signs the initial turn with valid citations and stops import on revocation during confirmation', async () => {
  const { id, a, b, start, state, reviewer } = await setup();
  await start();
  const annotation = { lines: [1], uncertainty: 'No checkout' };
  await expect(b.reply(id, { ...annotation, lines: [2] }, yes)).rejects.toThrow(
    'cite',
  );
  const answer = await b.reply(id, annotation, yes);
  if (!answer) throw new Error('No answer');
  expect(answer.body).toContain('Selected answer');
  expect(answer.body).not.toContain('PRIVATE FOLLOW-UP');
  const forged = signer(reviewer.key, 'b').seal('reply', {
    ...annotation,
    id: 'other',
    answer: 'Other answer',
    turnId: 'initial',
    agent: 'reviewer',
  });
  await expect(a.publish(id, forged, yes)).rejects.toThrow(
    'another invitation',
  );
  await expect(
    a.publish(id, answer, async () => {
      a.revoke(id);
      return true;
    }),
  ).rejects.toThrow('revoked');
  expect(state.imports).toBe(0);
});

async function returnedReview() {
  const f = await setup();
  await f.start();
  const packet = await f.b.reply(
    f.id,
    { lines: [1], uncertainty: 'No checkout' },
    yes,
  );
  if (!packet) throw new Error('No answer');
  return { ...f, packet };
}

it.each(['accept', 'reject'] as const)(
  'recovers the exact %s decision after a lost import and decision acknowledgement',
  async (verdict) => {
    const { a, source, state, id, packet } = await returnedReview();
    state.loseNextPost = true;
    await expect(a.publish(id, packet, yes)).rejects.toThrow('Lost room');
    await expect(a.decide(id, packet, verdict, yes)).rejects.toThrow(
      'Confirm import',
    );
    expect((await a.publish(id, packet, yes)).kind).toBe('duplicate');
    await expect(
      a.decide(id, packet, verdict, async () => false),
    ).rejects.toThrow('canceled');
    expect(state.posts.size).toBe(1);
    state.loseNextPost = true;
    await expect(
      a.decide(id, packet, verdict, async (preview) => {
        expect(preview.plan).toBe('Selected Plan');
        expect(preview.review.answer).toBe('Selected answer');
        expect(preview.text).not.toContain('Selected answer');
        return true;
      }),
    ).rejects.toThrow('Lost room');
    const reopened = taskReviewer(source);
    await expect(
      reopened.decide(
        id,
        packet,
        verdict === 'accept' ? 'reject' : 'accept',
        yes,
      ),
    ).rejects.toThrow('Conflicting');
    expect((await reopened.decide(id, packet, verdict, yes)).kind).toBe(
      'duplicate',
    );
    expect(state.posts.size).toBe(2);
    expect(state.launches).toBe(1);
  },
);

it.each(['revision', 'revoked', 'preview'] as const)(
  'refuses a changed %s during the decision preview',
  async (change) => {
    const { a, state, id, packet } = await returnedReview();
    await a.publish(id, packet, yes);
    await expect(
      a.decide(id, packet, 'accept', async () => {
        if (change === 'revision') state.revision = 'rev2';
        if (change === 'revoked') a.revoke(id);
        if (change === 'preview') state.enabled = false;
        return true;
      }),
    ).rejects.toThrow(
      {
        revision: 'Plan changed',
        revoked: 'revoked',
        preview: 'Task review is unavailable',
      }[change],
    );
    expect(state.posts.size).toBe(1);
  },
);

it('binds the decision to the imported signature and serializes concurrent opposite choices', async () => {
  const { a, state, id, packet, reviewer } = await returnedReview();
  await a.publish(id, packet, yes);
  const replacement = signer(reviewer.key, 'b').seal('reply', {
    ...JSON.parse(packet.body)[1],
    answer: 'Replacement',
  });
  await expect(a.decide(id, replacement, 'accept', yes)).rejects.toThrow(
    'Confirm import',
  );
  const results = await Promise.allSettled([
    a.decide(id, packet, 'accept', yes),
    a.decide(id, packet, 'reject', yes),
  ]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(results.find((r) => r.status === 'rejected')?.reason.message).toMatch(
    /Conflicting/,
  );
  expect(state.posts.size).toBe(2);
});
