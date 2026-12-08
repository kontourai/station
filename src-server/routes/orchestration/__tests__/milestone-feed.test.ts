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
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { MILESTONE_READ_DEADLINE_MS } from '@kontourai/station-contracts/milestone-feed';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import {
  followMilestones,
  listMilestones,
  MilestoneFeedProtocolError,
  MilestoneFeedUnsupportedError,
  StationCredentialConflictError,
  StationRequestAuthorityError,
  StationRequestTimeoutError,
  setClientCredentialResolver,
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
import {
  createMilestoneFeedPersonRoutes,
  servesMilestoneFeed,
} from '../milestone-feed.js';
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

/** What the runtime composition knows of its host, as it passes it on. */
type Host = Parameters<typeof servesMilestoneFeed>[0];
const PERSONAL_HOST: Host = {
  hostedTenantRegistry: undefined,
  hostedTenantExecutionRequired: false,
};

function harness(options: { host?: Host } = {}) {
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
  // Mounted by the decision the runtime composition makes (the same function).
  if (servesMilestoneFeed(options.host ?? PERSONAL_HOST))
    root.route(
      FEED,
      createMilestoneFeedPersonRoutes({
        preview: {
          select: <T>(branches: { enabled: () => T; disabled: () => T }) =>
            world.preview ? branches.enabled() : branches.disabled(),
        },
        operatorId: OPERATOR,
        resolvePrincipal: (c) => {
          world.asked.principal += 1;
          return resolvePrincipalOf(c);
        },
        operatorStanding: standing,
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
    const { date: _date, ...headers } = Object.fromEntries(
      response.headers.entries(),
    );
    return {
      status: response.status,
      body: body as any,
      text,
      headers,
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

describe('the answer, and the headers of every response the handler produces', () => {
  test('a read answers at once from the record, and every response the handler produces is no-store', async () => {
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
  /** What Station answers for a path nothing handles under the prefix. */
  const unknownPaths = [
    `${FEED}/alpha/no-such-leaf`,
    `${FEED}-nope/alpha`,
    '/api/orchestration/no-such-route',
  ];

  test('with the preview off it answers exactly as for an unknown path: status, body and headers, with no no-store and nothing read', async () => {
    const h = harness();
    h.world.preview = false;
    h.world.asked.principal = 0;
    const neighbours = [];
    for (const path of unknownPaths) neighbours.push(await h.get(path));
    const compared = [];
    for (const path of [
      `${FEED}/alpha`,
      `${FEED}/alpha?after=garbage&limit=0`,
      `${FEED}/no-such-project`,
    ])
      for (const who of ['operator-device', 'paired-device', 'nobody'] as const)
        compared.push(await h.get(path, who));
    expect(neighbours[0]!.status).toBe(404);
    expect(neighbours[0]!.cache).toBeNull();
    for (const answer of compared)
      expect([answer.status, answer.text, answer.headers]).toEqual([
        neighbours[0]!.status,
        neighbours[0]!.text,
        neighbours[0]!.headers,
      ]);
    // Nothing about the caller or the Project was read.
    expect(h.world.asked).toEqual({ project: 0, principal: 0 });
    // And the same route answers properly once the preview is on again.
    h.world.preview = true;
    expect((await h.get(`${FEED}/alpha`)).status).toBe(200);
  });

  test('the decision to mount is one function: a personal host mounts the route, a host with a tenant registry or one that requires hosted tenant execution does not, however the other is set', () => {
    const registry = { tenants: [] };
    expect(
      servesMilestoneFeed({
        hostedTenantRegistry: undefined,
        hostedTenantExecutionRequired: false,
      }),
    ).toBe(true);
    for (const host of [
      { hostedTenantRegistry: registry, hostedTenantExecutionRequired: false },
      { hostedTenantRegistry: undefined, hostedTenantExecutionRequired: true },
      { hostedTenantRegistry: registry, hostedTenantExecutionRequired: true },
    ])
      expect([host, servesMilestoneFeed(host)]).toEqual([host, false]);
  });

  test('the runtime composition mounts the feed behind that same function, and nothing else decides it', () => {
    const source = readFileSync(
      join(
        fileURLToPath(new URL('.', import.meta.url)),
        '../../../runtime/routes/runtime-routes.ts',
      ),
      'utf8',
    );
    expect(source).toMatch(
      /if \(\s*servesMilestoneFeed\(\{\s*hostedTenantRegistry,\s*hostedTenantExecutionRequired: isHostedTenantExecutionRequired\(\),?\s*\}\),?\s*\)\s*context\.app\.route\(\s*'\/api\/orchestration\/milestones',/u,
    );
    expect(source.match(/createMilestoneFeedPersonRoutes\(/gu)).toHaveLength(1);
  });

  test.each<[string, Host]>([
    [
      'a tenant registry is loaded',
      {
        hostedTenantRegistry: { tenants: [] },
        hostedTenantExecutionRequired: false,
      },
    ],
    [
      'hosted tenant execution is required by the environment',
      { hostedTenantRegistry: undefined, hostedTenantExecutionRequired: true },
    ],
  ])(
    'on a host where %s, every path under the prefix is an unknown path',
    async (_name, host) => {
      const h = harness({ host });
      const answers = [];
      for (const path of [`${FEED}/alpha`, ...unknownPaths])
        answers.push(await h.get(path));
      for (const answer of answers)
        expect([answer.status, answer.text, answer.headers]).toEqual([
          answers[1]!.status,
          answers[1]!.text,
          answers[1]!.headers,
        ]);
      expect(answers[0]!.status).toBe(404);
      expect(h.world.asked).toEqual({ project: 0, principal: 0 });
    },
  );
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
    // Preview off: no such route, said in one plain sentence.
    h.world.preview = false;
    const error = await listMilestones(origin, {
      projectSlug: 'alpha',
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MilestoneFeedUnsupportedError);
    expect((error as Error).message).not.toContain(String.fromCharCode(10));
  });

  test('a host with no such route is reported as having no feed, not as an empty feed', async () => {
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
    answer: (
      n: number,
      after: string | undefined,
    ) => { status: number; body: unknown } | 'never-answer',
  ) {
    const times: number[] = [];
    /** Each request's cursor, with the time it arrived. */
    const requests: Array<{ at: number; after: string | undefined }> = [];
    const root = new Hono();
    root.get(`${FEED}/:slug`, async (c) => {
      times.push(Date.now());
      requests.push({ at: Date.now(), after: c.req.query('after') });
      const reply = answer(times.length, c.req.query('after'));
      // A Station that takes the connection and never answers.
      if (reply === 'never-answer') return await new Promise<never>(() => {});
      const { status, body } = reply;
      return typeof body === 'string'
        ? c.text(body, status as never)
        : c.json(body as never, status as never);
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
    return { origin: `http://127.0.0.1:${await listening}`, times, requests };
  }
  /** The nth page: its cursor is the nth position, so every page moves on. */
  const page = (n: number, more: boolean, milestones: unknown[] = []) => ({
    status: 200,
    body: { success: true, data: { milestones, cursor: `c${n}`, more } },
  });
  /** No two requests carry the same cursor without the interval between them. */
  const expectPaced = (
    requests: Array<{ at: number; after: string | undefined }>,
    intervalMs = 1000,
  ) => {
    for (let n = 1; n < requests.length; n += 1)
      if (requests[n]!.after === requests[n - 1]!.after)
        expect(requests[n]!.at - requests[n - 1]!.at).toBeGreaterThanOrEqual(
          intervalMs - 50,
        );
  };
  const row = {
    kind: 'turn.finished',
    sessionId: 's',
    at: '2027-01-15T08:00:00.000Z',
  };

  test.each([
    0,
    -1,
    999,
    1000.5,
    3_600_001,
    // A timer this long would wrap to 1 ms.
    2_147_483_648,
    2 ** 32 + 1000,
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
    const { origin, times, requests } = await scripted((n) =>
      n === 1
        ? page(n, true, [row])
        : n === 2
          ? page(n, false, [row])
          : page(n, false),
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
    // Every page moved on, and no cursor was asked twice without a pause.
    expect(requests.map((r) => r.after)).toEqual([undefined, 'c1', 'c2']);
    expectPaced(requests);
  });

  test.each([
    [401, { error: { code: 'authentication_required' } }],
    [403, { error: { code: 'insufficient_scope' } }],
    [503, { error: { code: 'authentication_unavailable' } }],
    [404, 'Not Found'],
    [404, { success: false, code: 'project_not_found', error: 'No' }],
    [403, { success: false, code: 'station_control_route_unmapped' }],
    [200, { success: true, data: { not: 'a page' } }],
    [200, 'this is not JSON'],
    [400, { success: false, code: 'invalid_cursor', error: 'No' }],
    [409, { success: false, error: 'conflict' }],
    [418, { success: false, error: 'teapot' }],
    // An authority answer ends the follower on a 5xx too, with or without
    // the envelope's wrapper.
    [500, { error: { code: 'insufficient_scope' } }],
    [502, { success: false, code: 'authority_changed', error: 'No' }],
  ])(
    'it ends with the refusal, and never asks again, on %s %j',
    async (status, body) => {
      const { origin, times } = await scripted((n) =>
        n === 1 ? page(n, true, [row]) : { status, body },
      );
      // A follower that wrongly asks again must not outlive the test.
      const controller = new AbortController();
      const following = followMilestones(
        origin,
        { projectSlug: 'a' },
        { intervalMs: 1000, signal: controller.signal },
      );
      try {
        expect((await following.next()).value?.milestones).toHaveLength(1);
        await expect(following.next()).rejects.toThrow();
        expect(await following.next()).toEqual({
          done: true,
          value: undefined,
        });
        expect(times).toHaveLength(2);
      } finally {
        controller.abort();
      }
    },
  );

  test.each([1000, 3_600_000])(
    'an interval of %s is accepted',
    async (intervalMs) => {
      const following = followMilestones(
        'http://127.0.0.1:1',
        { projectSlug: 'a' },
        { intervalMs },
      );
      await following.return(undefined);
    },
  );

  test('a read that exceeds its deadline ends the follower, also when the caller passes a signal', async () => {
    const { origin, times } = await scripted(() => 'never-answer');
    const controller = new AbortController();
    const following = followMilestones(
      origin,
      { projectSlug: 'a' },
      { intervalMs: 1000, readTimeoutMs: 1000, signal: controller.signal },
    );
    try {
      await expect(following.next()).rejects.toBeInstanceOf(
        StationRequestTimeoutError,
      );
      expect(await following.next()).toEqual({ done: true, value: undefined });
      expect(times).toHaveLength(1);
      expect(controller.signal.aborted).toBe(false);
    } finally {
      // A follower that did not end must not outlive the test.
      controller.abort();
    }
  });

  test('every read has a deadline of 30 seconds unless told otherwise, and a bad one is a RangeError', async () => {
    expect(MILESTONE_READ_DEADLINE_MS).toBe(30_000);
    // Nothing the caller sets lengthens the deadline: 30 s is also the most.
    for (const readTimeoutMs of [
      0,
      999,
      30_001,
      300_000,
      300_001,
      1.5,
      Number.NaN,
    ])
      expect(() =>
        followMilestones(
          'http://127.0.0.1:1',
          { projectSlug: 'a' },
          { intervalMs: 1000, readTimeoutMs },
        ),
      ).toThrow(RangeError);
    // The deadline is on the request the follower sends, with a signal too.
    const deadlines: number[] = [];
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      deadlines.push(ms);
      return timeout(ms);
    });
    const { origin } = await scripted((n) => page(n, false));
    for (const readTimeoutMs of [undefined, 5_000]) {
      deadlines.length = 0;
      const controller = new AbortController();
      const following = followMilestones(
        origin,
        { projectSlug: 'a' },
        {
          intervalMs: 1000,
          signal: controller.signal,
          ...(readTimeoutMs ? { readTimeoutMs } : {}),
        },
      );
      const next = following.next();
      await expect.poll(() => deadlines.length, { timeout: 10_000 }).toBe(1);
      controller.abort();
      await next;
      expect(deadlines).toEqual([readTimeoutMs ?? 30_000]);
    }
  });

  test('a stale request scope ends the follower', async () => {
    const { origin, times } = await scripted((n) => page(n, false));
    const controller = new AbortController();
    const following = followMilestones(
      origin,
      { projectSlug: 'a' },
      {
        intervalMs: 1000,
        signal: controller.signal,
        requestScope: { apiBase: origin, authorityKey: 'stale' },
      },
    );
    try {
      await expect(following.next()).rejects.toBeInstanceOf(
        StationRequestAuthorityError,
      );
      expect(await following.next()).toEqual({ done: true, value: undefined });
      expect(times).toHaveLength(0);
    } finally {
      controller.abort();
    }
  });

  describe('the whole read is bounded, and only what is listed is asked again', () => {
    const resolvers = () => setClientCredentialResolver(undefined);
    afterEach(resolvers);

    test('a credential resolver that never settles ends the read at the deadline, the caller’s signal ends it sooner, and the follower ends or returns', async () => {
      setClientCredentialResolver(() => new Promise<never>(() => {}));
      const { origin, times } = await scripted((n) => page(n, false));
      const guard = AbortSignal.timeout(10_000);
      const began = Date.now();
      await expect(
        listMilestones(
          origin,
          { projectSlug: 'a' },
          { timeoutMs: 1000, signal: guard },
        ),
      ).rejects.toBeInstanceOf(StationRequestTimeoutError);
      expect(Date.now() - began).toBeLessThan(5000);
      // The follower ends with the same error, also with its own signal.
      const controller = new AbortController();
      const following = followMilestones(
        origin,
        { projectSlug: 'a' },
        { intervalMs: 1000, readTimeoutMs: 1000, signal: controller.signal },
      );
      try {
        await expect(following.next()).rejects.toBeInstanceOf(
          StationRequestTimeoutError,
        );
      } finally {
        controller.abort();
      }
      // A caller who stops it ends the read at once, deadline or not.
      const stopper = new AbortController();
      const stopped = listMilestones(
        origin,
        { projectSlug: 'a' },
        { signal: stopper.signal },
      ).catch((error: unknown) => error);
      setTimeout(() => stopper.abort(new Error('caller stopped')), 100);
      expect(((await stopped) as Error).message).toBe('caller stopped');
      const again = new AbortController();
      const waiting = followMilestones(
        origin,
        { projectSlug: 'a' },
        { intervalMs: 1000, signal: again.signal },
      ).next();
      setTimeout(() => again.abort(), 100);
      expect(await waiting).toEqual({ done: true, value: undefined });
      expect(times).toHaveLength(0);
    });

    test('no other option lengthens the deadline: a progress timeout does not outrank it', async () => {
      const { origin } = await scripted(() => 'never-answer');
      const began = Date.now();
      await expect(
        listMilestones(
          origin,
          { projectSlug: 'a' },
          {
            timeoutMs: 1000,
            progressTimeoutMs: 600_000,
            signal: AbortSignal.timeout(8_000),
          },
        ),
      ).rejects.toBeInstanceOf(StationRequestTimeoutError);
      expect(Date.now() - began).toBeLessThan(5000);
    });

    test('a credential conflict ends the follower: it is nothing asking again would change', async () => {
      const { origin, times } = await scripted((n) => page(n, false));
      setClientCredentialResolver(() => ({
        origin,
        credential: 'resolver-credential',
      }));
      const retries: unknown[] = [];
      const controller = new AbortController();
      const following = followMilestones(
        origin,
        { projectSlug: 'a' },
        {
          intervalMs: 1000,
          signal: controller.signal,
          headers: { Authorization: 'Bearer another' },
          onRetry: (error) => {
            retries.push(error);
            controller.abort();
          },
        },
      );
      try {
        await expect(following.next()).rejects.toBeInstanceOf(
          StationCredentialConflictError,
        );
        expect([retries, times]).toEqual([[], []]);
      } finally {
        controller.abort();
      }
    });

    test('a scope error raised while a 5xx body is read ends the follower as itself: it is not recast as an HTTP error and asked again', async () => {
      let current = true;
      const server = createServer((_request, response) => {
        // Headers and the start of a refusal's body, then the Station the
        // request was scoped to is no longer the current one.
        response.writeHead(500, { 'content-type': 'application/json' });
        response.write('{"success":false,');
        setTimeout(() => {
          current = false;
          response.end('"error":"oops"}');
        }, 150);
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      closers.push(
        () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      );
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      setClientCredentialResolver(() => ({
        origin,
        credential: 'resolver-credential',
        requestAuthority: {
          apiBase: origin,
          authorityKey: 'k',
          isCurrent: () => current,
        },
      }));
      const retries: unknown[] = [];
      const controller = new AbortController();
      const following = followMilestones(
        origin,
        { projectSlug: 'a' },
        {
          intervalMs: 1000,
          signal: controller.signal,
          requestScope: { apiBase: origin, authorityKey: 'k' },
          onRetry: (error) => {
            retries.push(error);
            controller.abort();
          },
        },
      );
      try {
        await expect(following.next()).rejects.toBeInstanceOf(
          StationRequestAuthorityError,
        );
        expect(retries).toEqual([]);
      } finally {
        controller.abort();
      }
    });

    test('a connection reset while the body is read is a transport failure and is asked again; a body that is not JSON is not', async () => {
      const received: number[] = [];
      const server = createServer((request, response) => {
        received.push(Date.now());
        if (received.length === 1) {
          // Promise 200 bytes, send a few and drop the connection.
          response.writeHead(200, {
            'content-type': 'application/json',
            'content-length': '200',
          });
          response.write('{"success":tr');
          setTimeout(() => request.socket.destroy(), 20);
          return;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            success: true,
            data: { milestones: [row], cursor: 'c2', more: true },
          }),
        );
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      closers.push(
        () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      );
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const retries: unknown[] = [];
      const following = followMilestones(
        origin,
        { projectSlug: 'a' },
        { intervalMs: 1000, onRetry: (error) => retries.push(error) },
      );
      expect((await following.next()).value?.milestones).toHaveLength(1);
      expect(retries).toHaveLength(1);
      expect(retries[0]).toBeInstanceOf(TypeError);
      expect(received[1]! - received[0]!).toBeGreaterThanOrEqual(950);
      await following.return(undefined);
    });

    test('a connection closed before the promised body is complete is a transport failure too, on a response that is not kept alive', async () => {
      const received: number[] = [];
      const server = createServer((request, response) => {
        received.push(Date.now());
        if (received.length === 1) {
          response.writeHead(200, {
            'content-type': 'application/json',
            'content-length': '200',
            connection: 'close',
          });
          response.write('{"success":tr');
          setTimeout(() => request.socket.destroy(), 20);
          return;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            success: true,
            data: { milestones: [row], cursor: 'c2', more: true },
          }),
        );
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      closers.push(
        () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      );
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const retries: unknown[] = [];
      const following = followMilestones(
        origin,
        { projectSlug: 'a' },
        { intervalMs: 1000, onRetry: (error) => retries.push(error) },
      );
      expect((await following.next()).value?.milestones).toHaveLength(1);
      expect(retries).toHaveLength(1);
      expect(retries[0]).toBeInstanceOf(TypeError);
      expect(received[1]! - received[0]!).toBeGreaterThanOrEqual(950);
      await following.return(undefined);
    });

    test('the deadline is the one validated: an option that answers differently the second time it is read does not lengthen it', async () => {
      const deadlines: number[] = [];
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
        deadlines.push(ms);
        return timeout(ms);
      });
      const { origin } = await scripted((n) => page(n, false));
      const controller = new AbortController();
      let reads = 0;
      const options = {
        intervalMs: 1000,
        signal: controller.signal,
        get readTimeoutMs() {
          reads += 1;
          return reads === 1 ? 5_000 : 60_000;
        },
      };
      const following = followMilestones(origin, { projectSlug: 'a' }, options);
      const next = following.next();
      await expect.poll(() => deadlines.length, { timeout: 10_000 }).toBe(1);
      controller.abort();
      await next;
      expect(reads).toBe(1);
      expect(deadlines).toEqual([5_000]);
    });

    test('a redirect the caller refuses is not a transport failure: the follower ends on the first one and does not ask again', async () => {
      const received: number[] = [];
      const server = createServer((_request, response) => {
        received.push(Date.now());
        response.writeHead(302, { location: 'https://station.invalid/feed' });
        response.end();
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      closers.push(
        () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      );
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const retries: unknown[] = [];
      const controller = new AbortController();
      const following = followMilestones(
        origin,
        { projectSlug: 'a' },
        {
          intervalMs: 1000,
          redirect: 'error',
          signal: controller.signal,
          onRetry: (error) => {
            retries.push(error);
            controller.abort();
          },
        },
      );
      try {
        const ended = await following.next().catch((error: unknown) => error);
        expect(ended).toBeInstanceOf(TypeError);
        expect(retries).toEqual([]);
        expect(received).toHaveLength(1);
        expect(await following.next()).toEqual({
          done: true,
          value: undefined,
        });
      } finally {
        controller.abort();
      }
    });

    test('a page that says more and returns the cursor it was asked from ends the follower with a plain line, without a second read at once', async () => {
      const { origin, requests } = await scripted((n, after) =>
        n === 1
          ? page(n, true, [row])
          : {
              status: 200,
              body: {
                success: true,
                data: { milestones: [], cursor: after, more: true },
              },
            },
      );
      const controller = new AbortController();
      const following = followMilestones(
        origin,
        { projectSlug: 'a' },
        { intervalMs: 1000, signal: controller.signal },
      );
      try {
        expect((await following.next()).value?.milestones).toHaveLength(1);
        const ended = await following.next().catch((error: unknown) => error);
        expect(ended).toBeInstanceOf(MilestoneFeedProtocolError);
        expect((ended as Error).message).not.toContain(String.fromCharCode(10));
        expect(await following.next()).toEqual({
          done: true,
          value: undefined,
        });
        // The first read, and the one that echoed: nothing after.
        expect(requests.map((r) => r.after)).toEqual([undefined, 'c1']);
      } finally {
        controller.abort();
      }
    });

    test('the options are read once, when the follower is called: a later change to the caller’s object has no effect', async () => {
      const { origin, requests } = await scripted((n) => page(n, false));
      const options = { intervalMs: 1000 } as {
        intervalMs: number;
        signal?: AbortSignal;
      };
      const controller = new AbortController();
      options.signal = controller.signal;
      const following = followMilestones(origin, { projectSlug: 'a' }, options);
      // Changed before the loop starts, and while it runs.
      options.intervalMs = 1;
      delete options.signal;
      const second = following.next();
      await expect.poll(() => requests.length, { timeout: 10_000 }).toBe(2);
      expect(requests[1]!.at - requests[0]!.at).toBeGreaterThanOrEqual(950);
      controller.abort();
      expect(await second).toEqual({ done: true, value: undefined });
      expectPaced(requests);
    });
  });

  test.each([
    [408, { success: false, error: 'slow' }],
    [429, { success: false, error: 'busy' }],
    [500, { success: false, error: 'oops' }],
    [502, 'Bad Gateway'],
  ])(
    'a %s is tried again, and only after the interval',
    async (status, body) => {
      const retries: unknown[] = [];
      const { origin, times, requests } = await scripted((n) =>
        n === 1 ? { status, body } : page(n, true, [row]),
      );
      const following = followMilestones(
        origin,
        { projectSlug: 'a' },
        { intervalMs: 1000, onRetry: (error) => retries.push(error) },
      );
      expect((await following.next()).value?.milestones).toHaveLength(1);
      expect(retries).toHaveLength(1);
      expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(950);
      expectPaced(requests);
      await following.return(undefined);
    },
  );

  test('a Station that cannot be reached is tried again, each time after the interval, until the caller stops it', async () => {
    const { origin } = await scripted((n) => page(n, false));
    // The same port, with nothing listening on it any more.
    await Promise.all(closers.splice(0).map((close) => close()));
    const retries: number[] = [];
    const controller = new AbortController();
    const following = followMilestones(
      origin,
      { projectSlug: 'a' },
      {
        intervalMs: 1000,
        signal: controller.signal,
        onRetry: () => {
          retries.push(Date.now());
          if (retries.length === 2) controller.abort();
        },
      },
    );
    expect(await following.next()).toEqual({ done: true, value: undefined });
    expect(retries).toHaveLength(2);
    expect(retries[1]! - retries[0]!).toBeGreaterThanOrEqual(950);
  });

  test('a read that fails in transit is tried again after the interval', async () => {
    const retries: unknown[] = [];
    const { origin, times } = await scripted((n) =>
      n === 1
        ? { status: 500, body: { success: false, error: 'oops' } }
        : page(n, true, [row]),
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
