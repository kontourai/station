/**
 * #5868: the milestone feed's route, at its own seam: who is admitted, what
 * is refused and in what order, the headers of every answer, the preview and
 * hosted refusals, and the SDK over real HTTP.
 *
 * The route is the real one. The principal is resolved by the real canonical
 * resolver (`createOrchestrationRequestPrincipalResolver`) and the owner
 * standing is read by the real check (`createOperatorStanding`); only the
 * pairing records and the account provider behind them are stubs. The events
 * are written to a real `EventStore`. The composed suite
 * (`runtime-routes-station-control-project-activity.test.ts`) proves the same
 * leaf mounted, with real Session records and the real auth boundary.
 */
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import {
  followMilestones,
  listMilestones,
  MilestoneFeedUnsupportedError,
} from '@kontourai/station-sdk/client';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createOrchestrationRequestPrincipalResolver } from '../../../runtime/bootstrap/orchestration-request-principal.js';
import {
  bindRuntimeLocalOperator,
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { stationControlCallerPrincipal } from '../../../tools/station-control-shared.js';
import { createMilestoneFeedPersonRoutes } from '../milestone-feed.js';
import { createOperatorStanding } from '../milestone-feed-authority.js';

const OPERATOR = LOCAL_OPERATOR_PRINCIPAL_ID;
const DANA: PrincipalRef = {
  id: 'human:deployment:dana',
  kind: 'human',
  display: 'Dana',
};
const OPERATOR_CREDENTIAL = 'o'.repeat(43);
const DEVICE_CREDENTIAL = 'd'.repeat(43);
const FEED = '/api/orchestration/milestones';

/** Who a request is, as the auth boundary would have bound it. */
type Who =
  | 'operator-credential'
  | 'operator-device'
  | 'operator-device-and-account'
  | 'paired-device'
  | 'account'
  | 'agent-tool'
  | 'internal-without-caller'
  | 'nobody';

const makeTempDir = trackTempDirs();
const stores: EventStore[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const store of stores.splice(0))
    await expect
      .poll(() => store.close().kind, { timeout: 15_000 })
      .toBe('closed');
});

function harness(options: { hosted?: boolean } = {}) {
  const store = new EventStore(
    join(makeTempDir('milestone-route-'), 'orchestration.sqlite'),
  );
  stores.push(store);
  let tick = 0;
  const at = () => new Date(Date.UTC(2027, 0, 15, 8, 0, tick++)).toISOString();
  const world = {
    preview: true,
    /** Whether the pairing owner says, now, that the device is the owner's. */
    ownerStanding: true,
    asked: { project: 0, principal: 0 },
    owners: { mine: OPERATOR, theirs: DANA.id } as Record<string, string>,
  };
  for (const threadId of Object.keys(world.owners))
    store.appendEvent({
      eventId: `${threadId}:start`,
      threadId,
      sessionId: threadId,
      provider: 'codex',
      method: 'session.started',
      createdAt: at(),
      metadata: { userId: world.owners[threadId] },
    } as never);
  for (const threadId of Object.keys(world.owners))
    store.upsertSession({
      threadId,
      provider: 'codex',
      status: 'ready',
      createdAt: at(),
      updatedAt: at(),
    } as never);
  const finish = (threadId: string, n: number) => {
    const base = {
      threadId,
      turnId: `${threadId}-turn-${n}`,
      provider: 'codex',
    } as const;
    store.appendEvent({
      ...base,
      eventId: `${base.turnId}:start`,
      method: 'turn.started',
      createdAt: at(),
    } as never);
    store.appendEvent({
      ...base,
      eventId: `${base.turnId}:end`,
      method: 'turn.completed',
      createdAt: at(),
      finishReason: 'stop',
    } as never);
  };

  const security = {
    verifyOperatorCredential: (credential: string) =>
      credential === OPERATOR_CREDENTIAL,
    credentialLocality: () => undefined,
    credentialHasOwnerStanding: (credential: string) =>
      credential === DEVICE_CREDENTIAL && world.ownerStanding,
  };
  const deployment = { account: false };
  const resolvePrincipalOf = createOrchestrationRequestPrincipalResolver({
    environmentSecurityService: {
      identifyDevice: (credential: string) =>
        credential === DEVICE_CREDENTIAL
          ? ({ id: 'device-1', name: 'a device' } as never)
          : (null as never),
    },
    deploymentAuthentication: {
      // The account provider: a signed-in account session wins.
      resolvePrincipal: () => (deployment.account ? DANA : undefined),
    },
  });

  const transport = (
    who: Who,
  ): RuntimeAuthenticatedRequestPrincipal | undefined => {
    switch (who) {
      case 'operator-credential':
        return {
          kind: 'credential',
          credential: OPERATOR_CREDENTIAL,
          authority: 'operator-credential',
          source: 'bearer',
        };
      case 'operator-device':
      case 'operator-device-and-account':
        return {
          kind: 'credential',
          credential: DEVICE_CREDENTIAL,
          authority: 'device-credential',
          deviceId: 'device-1',
          deviceKind: 'device',
          source: 'bearer',
          standing: 'owner-device',
        };
      case 'paired-device':
      case 'account':
        return {
          kind: 'credential',
          credential: DEVICE_CREDENTIAL,
          authority: 'device-credential',
          deviceId: 'device-1',
          deviceKind: 'device',
          source: 'bearer',
        };
      case 'agent-tool':
      case 'internal-without-caller':
        return {
          kind: 'internal',
          credential: 'internal-token',
          authority: undefined,
          locality: 'home-possession',
          source: 'bearer',
        };
      default:
        return undefined;
    }
  };

  const root = new Hono();
  let who: Who = 'operator-device';
  root.use('*', async (c, next) => {
    const principal = transport(who);
    if (principal)
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, principal);
    bindRuntimeLocalOperator(c.req.raw);
    deployment.account =
      who === 'operator-device-and-account' || who === 'account';
    if (who === 'agent-tool')
      bindStationControlRequestAuthority(c.req.raw, {
        kind: 'caller',
        boundOperator: true,
        caller: {
          sessionId: 'mine',
          assurance: 'bound',
          principal: stationControlCallerPrincipal(OPERATOR, 'session-owner'),
        },
      });
    else if (who === 'internal-without-caller')
      bindStationControlRequestAuthority(c.req.raw, { kind: 'caller-less' });
    await next();
  });
  const standing = createOperatorStanding(security);
  root.route(
    FEED,
    createMilestoneFeedPersonRoutes({
      preview: {
        select: <T>(branches: { enabled: () => T; disabled: () => T }) =>
          world.preview ? branches.enabled() : branches.disabled(),
      },
      ...(options.hosted ? { hosted: true } : {}),
      operatorId: OPERATOR,
      resolvePrincipal: (c) => {
        world.asked.principal += 1;
        return resolvePrincipalOf(c);
      },
      operatorStanding: standing,
      readAuthority: (principal) => ({ userId: principal.id }) as never,
      canReadConversation: () => true,
      projectIdForSlug: (slug) => {
        world.asked.project += 1;
        return slug === 'alpha' ? 'p-alpha' : undefined;
      },
      reads: {
        eventStore: store,
        sessionOwnerId: (id) => world.owners[id],
        projectIdOf: () => 'p-alpha',
      },
    }),
  );

  const get = async (path: string, as: Who = 'operator-device') => {
    who = as;
    const response = await root.request(path);
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON.
    }
    return {
      status: response.status,
      body: body as any,
      cache: response.headers.get('cache-control'),
    };
  };
  return {
    root,
    store,
    world,
    finish,
    get,
    standing,
    setWho: (w: Who) => (who = w),
  };
}

const start = async (h: ReturnType<typeof harness>) =>
  (await h.get(`${FEED}/alpha`)).body.data.cursor as string;

describe('only the Station’s operator is admitted', () => {
  test('the operator’s credential and the operator’s own device read the feed', async () => {
    for (const who of ['operator-credential', 'operator-device'] as const) {
      const h = harness();
      const cursor = await start(h);
      h.finish('mine', 1);
      const page = await h.get(`${FEED}/alpha?after=${cursor}`, who);
      expect([who, page.status, page.body.data.milestones]).toEqual([
        who,
        200,
        [expect.objectContaining({ kind: 'turn.finished', sessionId: 'mine' })],
      ]);
    }
  });

  test.each<[string, Who]>([
    ['a paired device without owner standing', 'paired-device'],
    ['a deployment account', 'account'],
    ['an agent credential and its Station Control tool call', 'agent-tool'],
    [
      'an internal request without a calling Session',
      'internal-without-caller',
    ],
    ['no credential', 'nobody'],
    [
      'an owner-standing device credential presented with a deployment account’s session',
      'operator-device-and-account',
    ],
  ])(
    '%s is refused alike, whatever the Project, the cursor or the limit',
    async (_name, who) => {
      const h = harness();
      const cursor = await start(h);
      h.finish('mine', 1);
      h.world.asked.project = 0;
      const answers = [];
      for (const path of [
        `${FEED}/alpha?after=${cursor}`,
        `${FEED}/alpha`,
        `${FEED}/no-such-project`,
        `${FEED}/no-such-project?after=not-a-cursor&limit=0&other=1`,
        `${FEED}/alpha?limit=100000`,
      ])
        answers.push(await h.get(path, who));
      // One status, one body, one header, nothing about the Project or cursor.
      expect(answers.map((a) => [a.status, a.body, a.cache])).toEqual(
        Array(answers.length).fill([
          403,
          { error: { code: 'insufficient_scope' } },
          'no-store',
        ]),
      );
      // And before anything about the Project was looked up.
      expect(h.world.asked.project).toBe(0);
      expect(JSON.stringify(answers)).not.toContain('mine');
    },
  );

  test('owner standing from one credential never admits a request that resolves to someone else', async () => {
    const h = harness();
    // The standing check alone is satisfied by the device credential...
    const request = new Request('http://station.test/x');
    setRuntimeAuthenticatedRequestPrincipal(request, {
      kind: 'credential',
      credential: DEVICE_CREDENTIAL,
      authority: 'device-credential',
      deviceId: 'device-1',
      deviceKind: 'device',
      source: 'bearer',
      standing: 'owner-device',
    });
    bindRuntimeLocalOperator(request);
    expect(h.standing(request)).toBe(true);
    // ...and the route still refuses it, because it resolves to the account.
    expect(
      (await h.get(`${FEED}/alpha`, 'operator-device-and-account')).status,
    ).toBe(403);
  });

  test('standing is read from the pairing records on every request: a device that lost it is refused at once', async () => {
    const h = harness();
    expect((await h.get(`${FEED}/alpha`)).status).toBe(200);
    h.world.ownerStanding = false;
    expect((await h.get(`${FEED}/alpha`)).status).toBe(403);
    h.world.ownerStanding = true;
    expect((await h.get(`${FEED}/alpha`)).status).toBe(200);
  });

  test('the principal is resolved once per request', async () => {
    const h = harness();
    await h.get(`${FEED}/alpha`);
    expect(h.world.asked.principal).toBe(1);
  });
});

describe('the answer, and its headers on every status', () => {
  test('a read answers at once from the record, and every answer is no-store', async () => {
    const h = harness();
    const cursor = await start(h);
    h.finish('mine', 1);
    h.finish('theirs', 1);
    const answers = {
      page: await h.get(`${FEED}/alpha?after=${cursor}&limit=5`),
      noProject: await h.get(`${FEED}/beta`),
      badLimit: await h.get(`${FEED}/alpha?limit=101`),
      zeroLimit: await h.get(`${FEED}/alpha?limit=0`),
      garbage: await h.get(`${FEED}/alpha?after=garbage`),
      twice: await h.get(`${FEED}/alpha?after=${cursor}&after=${cursor}`),
      unknown: await h.get(`${FEED}/alpha?waitMs=1000`),
      refused: await h.get(`${FEED}/alpha`, 'paired-device'),
    };
    expect(
      Object.fromEntries(
        Object.entries(answers).map(([name, a]) => [name, [a.status, a.cache]]),
      ),
    ).toEqual({
      page: [200, 'no-store'],
      noProject: [404, 'no-store'],
      badLimit: [400, 'no-store'],
      zeroLimit: [400, 'no-store'],
      garbage: [400, 'no-store'],
      twice: [400, 'no-store'],
      unknown: [400, 'no-store'],
      refused: [403, 'no-store'],
    });
    expect(answers.page.body.data.milestones).toEqual([
      {
        kind: 'turn.finished',
        sessionId: 'mine',
        conversationId: expect.any(String),
        at: expect.any(String),
      },
    ]);
    expect(answers.noProject.body.code).toBe('project_not_found');
    expect(answers.badLimit.body.code).toBe('milestone_limit_out_of_range');
    expect(answers.garbage.body.code).toBe('invalid_cursor');
    expect(answers.twice.body.code).toBe('invalid_cursor');
    expect(answers.unknown.body.code).toBe('milestone_query_unknown');
  });

  test('another person’s Session in the Project never appears', async () => {
    const h = harness();
    const cursor = await start(h);
    h.finish('theirs', 1);
    const page = await h.get(`${FEED}/alpha?after=${cursor}`);
    expect(page.body.data).toMatchObject({ milestones: [], more: false });
  });
});

describe('with the preview off, or on a hosted Station, the route does not exist', () => {
  test('it answers the typed 404 before reading the caller, the Project or the query', async () => {
    const h = harness();
    h.world.preview = false;
    h.world.asked.principal = 0;
    const answer = await h.get(
      `${FEED}/alpha?after=garbage&limit=0`,
      'paired-device',
    );
    expect([answer.status, answer.cache]).toEqual([404, 'no-store']);
    expect(answer.body).toMatchObject({
      code: 'feature_preview_disabled',
      previewId: 'milestone-feed',
    });
    expect(h.world.asked).toEqual({ project: 0, principal: 0 });
  });

  test('a hosted Station answers the same, and reads nothing', async () => {
    const h = harness({ hosted: true });
    h.world.asked.principal = 0;
    const answer = await h.get(`${FEED}/alpha`);
    expect([answer.status, answer.cache, answer.body.code]).toEqual([
      404,
      'no-store',
      'feature_preview_disabled',
    ]);
    expect(h.world.asked).toEqual({ project: 0, principal: 0 });
  });
});

describe('the SDK over the real route', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });
  async function listen(root: Hono): Promise<string> {
    let resolvePort!: (port: number) => void;
    const listening = new Promise<number>((resolve) => {
      resolvePort = resolve;
    });
    const server = serve(
      { fetch: root.fetch, hostname: '127.0.0.1', port: 0 },
      (info) => resolvePort((info as AddressInfo).port),
    );
    closers.push(
      () =>
        new Promise<void>((resolve) => {
          (
            server as { closeAllConnections?: () => void }
          ).closeAllConnections?.();
          server.close(() => resolve());
        }),
    );
    return `http://127.0.0.1:${await listening}`;
  }

  test('listMilestones pages through the record and keeps a refusal’s status and code', async () => {
    const h = harness();
    const origin = await listen(h.root);
    const first = await listMilestones(origin, { projectSlug: 'alpha' });
    expect(first).toMatchObject({ milestones: [], more: false });
    for (let n = 1; n <= 3; n += 1) h.finish('mine', n);
    const one = await listMilestones(origin, {
      projectSlug: 'alpha',
      after: first.cursor,
      limit: 1,
    });
    expect([one.milestones.length, one.more]).toEqual([1, true]);
    const rest = await listMilestones(origin, {
      projectSlug: 'alpha',
      after: one.cursor,
    });
    expect([rest.milestones.length, rest.more]).toEqual([2, false]);
    await expect(
      listMilestones(origin, { projectSlug: 'nope' }),
    ).rejects.toMatchObject({ status: 404, code: 'project_not_found' });
    await expect(
      listMilestones(origin, { projectSlug: 'alpha', after: 'garbage' }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_cursor' });
    h.world.preview = false;
    await expect(
      listMilestones(origin, { projectSlug: 'alpha' }),
    ).rejects.toMatchObject({
      status: 404,
      code: 'feature_preview_disabled',
      previewId: 'milestone-feed',
    });
  });

  test('a host with no such route is reported as too old, not as an empty feed', async () => {
    const origin = await listen(new Hono());
    await expect(
      listMilestones(origin, { projectSlug: 'alpha' }),
    ).rejects.toBeInstanceOf(MilestoneFeedUnsupportedError);
  });

  test('followMilestones yields what happened after its cursor, once each, and the read after a page with more is at once', async () => {
    const h = harness();
    const origin = await listen(h.root);
    const { cursor } = await listMilestones(origin, { projectSlug: 'alpha' });
    for (let n = 1; n <= 3; n += 1) h.finish('mine', n);
    const controller = new AbortController();
    const following = followMilestones(
      origin,
      { projectSlug: 'alpha', limit: 1, after: cursor },
      { intervalMs: 1000, signal: controller.signal },
    );
    const began = Date.now();
    const seen: string[] = [];
    for (let n = 0; n < 3; n += 1)
      seen.push(
        ...((await following.next()).value?.milestones.map(
          (m) => m.sessionId,
        ) ?? []),
      );
    expect(seen).toEqual(['mine', 'mine', 'mine']);
    // Pages of one with more after them: no interval was waited.
    expect(Date.now() - began).toBeLessThan(900);
    controller.abort();
    expect(await following.next()).toEqual({ done: true, value: undefined });
  });
});

describe('followMilestones, against a Station that answers by script', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });
  async function scripted(
    answer: (n: number) => { status: number; body: unknown },
  ) {
    const times: number[] = [];
    const root = new Hono();
    root.get(`${FEED}/:slug`, (c) => {
      times.push(Date.now());
      const { status, body } = answer(times.length);
      return c.json(body as never, status as never);
    });
    let resolvePort!: (port: number) => void;
    const listening = new Promise<number>((resolve) => {
      resolvePort = resolve;
    });
    const server = serve(
      { fetch: root.fetch, hostname: '127.0.0.1', port: 0 },
      (info) => resolvePort((info as AddressInfo).port),
    );
    closers.push(
      () =>
        new Promise<void>((resolve) => {
          (
            server as { closeAllConnections?: () => void }
          ).closeAllConnections?.();
          server.close(() => resolve());
        }),
    );
    return { origin: `http://127.0.0.1:${await listening}`, times };
  }
  const page = (more: boolean, milestones: unknown[] = []) => ({
    status: 200,
    body: { success: true, data: { milestones, cursor: 'c', more } },
  });
  const row = {
    kind: 'turn.finished',
    sessionId: 's',
    at: '2027-01-15T08:00:00.000Z',
  };

  test.each([
    0,
    -1,
    999,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ])(
    'an interval of %s is a RangeError at the call, before anything is asked',
    (intervalMs) => {
      expect(() =>
        followMilestones(
          'http://127.0.0.1:1',
          { projectSlug: 'a' },
          { intervalMs },
        ),
      ).toThrow(RangeError);
    },
  );

  test('a page without more is followed by a wait of the interval; a page with more, by a read at once', async () => {
    const { origin, times } = await scripted((n) =>
      n === 1 ? page(true, [row]) : n === 2 ? page(false, [row]) : page(false),
    );
    const controller = new AbortController();
    const following = followMilestones(
      origin,
      { projectSlug: 'a' },
      { intervalMs: 1000, signal: controller.signal },
    );
    expect((await following.next()).value?.milestones).toHaveLength(1);
    expect((await following.next()).value?.milestones).toHaveLength(1);
    const third = following.next();
    await expect.poll(() => times.length, { timeout: 10_000 }).toBe(3);
    // Read 2 followed read 1 at once (it said more); read 3 waited the interval.
    expect(times[1]! - times[0]!).toBeLessThan(900);
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(950);
    controller.abort();
    expect(await third).toEqual({ done: true, value: undefined });
    expect(times).toHaveLength(3);
  });

  test.each([
    [401, { error: { code: 'authentication_required' } }],
    [403, { error: { code: 'insufficient_scope' } }],
    [503, { error: { code: 'authentication_unavailable' } }],
    [
      404,
      {
        success: false,
        code: 'feature_preview_disabled',
        error: 'Off',
        previewId: 'milestone-feed',
      },
    ],
    [404, { success: false, code: 'project_not_found', error: 'No' }],
    [400, { success: false, code: 'invalid_cursor', error: 'No' }],
  ])(
    'it ends with the refusal, and never asks again, on %s %j',
    async (status, body) => {
      const { origin, times } = await scripted((n) =>
        n === 1 ? page(true, [row]) : { status, body },
      );
      const following = followMilestones(
        origin,
        { projectSlug: 'a' },
        { intervalMs: 1000 },
      );
      expect((await following.next()).value?.milestones).toHaveLength(1);
      await expect(following.next()).rejects.toMatchObject({ status });
      expect(await following.next()).toEqual({ done: true, value: undefined });
      expect(times).toHaveLength(2);
    },
  );

  test('a read that fails in transit is tried again after the interval', async () => {
    const retries: unknown[] = [];
    const { origin, times } = await scripted((n) =>
      n === 1
        ? { status: 500, body: { success: false, error: 'oops' } }
        : page(true, [row]),
    );
    const following = followMilestones(
      origin,
      { projectSlug: 'a' },
      { intervalMs: 1000, onRetry: (error) => retries.push(error) },
    );
    expect((await following.next()).value?.milestones).toHaveLength(1);
    expect(retries).toHaveLength(1);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(950);
    await following.return(undefined);
  });
});
