/**
 * #5868: the milestone feed's leaf at its own route seam, for what the
 * runtime-composition suite cannot reach with the operator credential:
 *
 * - who is admitted, and that everyone else is refused as a credential
 *   without the scope is;
 * - authority that changes between a request's arrival and its response,
 *   with the real authority capture and the real owner-standing check as
 *   well as stand-ins for them;
 * - the poll slots, taken on arrival, and the one deadline over the request;
 * - the SDK fetchers against the real route over HTTP.
 *
 * The route, the feed and the preview follower are the real ones; only the
 * records behind them are stubs. The composed suite
 * (`runtime-routes-station-control-project-activity.test.ts`) proves the
 * same leaf with real session records.
 */
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import type { PairedDevice } from '@kontourai/station-contracts/environment-security';
import type { Milestone } from '@kontourai/station-contracts/milestone-feed';
import {
  MilestoneFeedUnsupportedError,
  pollMilestones,
  readMilestones,
} from '@kontourai/station-sdk/client';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  bindRuntimeLocalOperator,
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import type { ResolvedDeploymentAuthentication } from '../../../services/identity/deployment-authentication-service.js';
import {
  type MilestoneFact,
  MilestoneFeed,
  runMilestoneFeed,
} from '../../../services/orchestration/milestone-feed.js';
import {
  STATION_CONTROL_OPERATOR_PRINCIPAL_ID,
  type StationControlScope,
} from '../../../tools/station-control-policy.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
  stationControlCallerPrincipal,
} from '../../../tools/station-control-shared.js';
import {
  createMilestoneFeedPersonRoutes,
  type MilestoneAuthorityRefusal,
  type MilestoneReaderAuthority,
} from '../milestone-feed.js';
import {
  createMilestoneReaderAuthority,
  createOperatorStanding,
  milestoneCredentialKey,
} from '../milestone-feed-authority.js';
import { personSessionScope } from '../session-project-activity.js';

const OPERATOR = STATION_CONTROL_OPERATOR_PRINCIPAL_ID;
const DANA = 'human:deployment:dana';
/** Sessions the operator does not own: nothing of theirs is ever published. */
const OWNERS: Record<string, string> = {
  'not-owned': 'human:deployment:someone-else',
  'dana:chat': DANA,
};
const SCOPES: Record<string, StationControlScope> = {
  'in-alpha': { kind: 'project', id: 'p-alpha' },
  'in-alpha-2': { kind: 'project', id: 'p-alpha' },
  'in-beta': { kind: 'project', id: 'p-beta' },
  global: { kind: 'global' },
  'global-2': { kind: 'global' },
  unreadable: { kind: 'unreadable' },
  'not-owned': { kind: 'global' },
  'dana:chat': { kind: 'project', id: 'p-alpha' },
};
/** One finished turn is published in each of these, oldest first. */
const SESSIONS = ['in-alpha', 'in-beta', 'global', 'unreadable', 'not-owned'];
const TURN = (n: number) => `turn:${String(n).padStart(64, '0')}`;

/** What the real authority capture and standing check read. */
const CREDENTIAL = 'u'.repeat(43);
const OWNER_SCOPE =
  'orchestration:read orchestration:operate terminal:operate access:manage';
interface Credential {
  authorized: boolean;
  scope: string | undefined;
  device: PairedDevice | null;
  /** Whether the pairing owner says, now, that this is the owner's device. */
  ownerStanding: boolean;
  /** The deployment account's session, as its provider would answer now. */
  account: 'authenticated' | 'absent' | 'invalid' | 'unavailable';
  /** Whether a signed-in session backed the request when it arrived. */
  accountAtArrival: boolean;
  /** The session's own witness: false once signed out or disabled. */
  sessionCurrent: boolean;
}

interface Harness {
  root: Hono;
  feed: MilestoneFeed;
  /** What the records say now; a test changes them mid-flight. */
  world: {
    /** Whether the request has the Station owner's standing now. */
    standing: boolean;
    /** The refusal a request arriving now would get; `undefined` while good. */
    gone: MilestoneAuthorityRefusal | undefined;
    /** Runs after the fresh check answered, before the assembly. */
    afterRevalidate?: () => void;
    /** Held open by the authority capture and by every fresh check. */
    captureGate?: Promise<void>;
    revalidateGate?: Promise<void>;
    captureThrows?: Error;
    /** Conversations of which the reader may not read every Session. */
    closedConversations: Set<string>;
    /** The conversation a Session belongs to now, when not its own. */
    conversations: Record<string, string>;
    /** Where a Session is now, when not where `SCOPES` says. */
    sessionScopes: Record<string, StationControlScope | undefined>;
    /** Sessions the owner read refuses, though the operator owns them. */
    lostSessions: Set<string>;
    credential: Credential;
  };
  /** How often each was asked. */
  asked: { capture: number; guarded: number[] };
  /** Change the preview as the registry does: the choice, then its listeners. */
  setPreview(on: boolean): void;
  publish(fact: MilestoneFact): void;
  /** One finished turn in each Session, oldest first. */
  publishAll(): void;
}

function harness(
  options: {
    /** The person the request resolves to. */
    principalId?: string;
    internal?: 'caller-less' | 'server' | 'agent';
    capacity?: number;
    hosted?: boolean;
    /** Use the real authority capture and standing check. */
    realAuthority?: boolean;
    /** The transport principal the real checks read. */
    principal?: Partial<RuntimeAuthenticatedRequestPrincipal>;
    assemblyBudgetMs?: number;
  } = {},
): Harness {
  const principalId = options.principalId ?? OPERATOR;
  const ownerOf = (sessionId: string) => OWNERS[sessionId] ?? OPERATOR;
  const feed = new MilestoneFeed({
    now: () => 1_800_000_000_000,
    ...(options.capacity ? { capacity: options.capacity } : {}),
    isOperatorSession: (sessionId) => ownerOf(sessionId) === OPERATOR,
  });
  const preview = { on: true };
  const running = runMilestoneFeed(feed, () => !options.hosted && preview.on);
  running.sync();
  const world: Harness['world'] = {
    standing: true,
    gone: undefined,
    closedConversations: new Set(),
    conversations: {},
    sessionScopes: {},
    lostSessions: new Set(),
    credential: {
      authorized: true,
      scope: OWNER_SCOPE,
      device: {
        id: 'device-1',
        name: 'stub-device',
        scope: OWNER_SCOPE,
        kind: 'device',
        createdAt: 1,
        activityTracking: 'tracked-since-issued',
        lastSeenFrom: null,
        usageCount: null,
        lastActiveDay: null,
        revokedAt: null,
        revocation: { state: 'not-revoked' },
      },
      ownerStanding: true,
      account: 'absent',
      accountAtArrival: false,
      sessionCurrent: false,
    },
  };
  const asked = { capture: 0, guarded: [] as number[] };
  const dispatchScope = {
    target: (ref: { threadId?: string }) => {
      const id = ref.threadId ?? '';
      const scope =
        id in world.sessionScopes ? world.sessionScopes[id] : SCOPES[id];
      return { scope, host: false, remote: false } as never;
    },
    conversationExists: () => true,
    ownProjectSlug: () => undefined,
  };
  const account = (): ResolvedDeploymentAuthentication =>
    world.credential.account === 'authenticated'
      ? {
          kind: 'authenticated',
          issuer: 'urn:station:stub',
          principal: { id: principalId, kind: 'human', display: 'Operator' },
          session: {
            subject: 'operator',
            displayName: 'Operator',
            sessionId: 'non-secret-record',
            authenticatedAt: new Date(0).toISOString(),
            expiresAt: new Date(3_600_000).toISOString(),
            contacts: [],
          },
        }
      : world.credential.account === 'invalid'
        ? { kind: 'invalid', reason: 'revoked' }
        : world.credential.account === 'unavailable'
          ? { kind: 'unavailable' }
          : { kind: 'absent' };
  const transport: RuntimeAuthenticatedRequestPrincipal = {
    kind: 'credential',
    credential: CREDENTIAL,
    authority: 'device-credential',
    deviceId: 'device-1',
    deviceKind: 'device',
    source: 'bearer',
    standing: 'owner-device',
    ...options.principal,
  };
  const security = {
    getPublicHandshake: async () => ({ environmentId: 'env-1' }) as never,
    identifyDevice: (credential: string) =>
      credential === CREDENTIAL ? world.credential.device : null,
    resolveGrantedScope: (credential: string) =>
      credential === CREDENTIAL ? world.credential.scope : undefined,
    authorizeCredential: (credential: string) =>
      credential === CREDENTIAL && world.credential.authorized,
    verifyOperatorCredential: () => false,
    credentialLocality: () => undefined,
    credentialHasOwnerStanding: (credential: string) =>
      credential === CREDENTIAL && world.credential.ownerStanding,
  };
  const realAuthority = createMilestoneReaderAuthority({
    security,
    deploymentAuthentication: {
      service: {
        current: () =>
          world.credential.accountAtArrival ? account() : { kind: 'absent' },
        authenticate: async () => account(),
        captureCurrentSession: () => () => world.credential.sessionCurrent,
      },
    },
    runtimePrincipal: () => transport,
    resolveRequestPrincipal: () => ({
      id: principalId,
      kind: 'human',
      display: 'Operator',
    }),
  });
  const realStanding = createOperatorStanding(security);
  const standIn = async (): Promise<
    MilestoneReaderAuthority | MilestoneAuthorityRefusal
  > => {
    await world.captureGate;
    if (world.captureThrows) throw world.captureThrows;
    return (
      world.gone ?? {
        userId: principalId,
        revalidate: async () => {
          await world.revalidateGate;
          const gone = world.gone;
          world.afterRevalidate?.();
          return gone;
        },
        refusalNow: () => world.gone,
      }
    );
  };

  const root = new Hono();
  root.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, transport);
    bindRuntimeLocalOperator(c.req.raw);
    if (options.internal === 'agent')
      bindStationControlRequestAuthority(c.req.raw, {
        kind: 'caller',
        boundOperator: true,
        caller: {
          sessionId: 'global',
          assurance: 'bound',
          principal: stationControlCallerPrincipal(OPERATOR, 'session-owner'),
        },
      });
    else if (options.internal)
      bindStationControlRequestAuthority(c.req.raw, { kind: options.internal });
    await next();
  });
  root.route(
    '/api/orchestration/milestones',
    createMilestoneFeedPersonRoutes({
      feed,
      sync: running.sync,
      preview: {
        select: <T>(branches: { enabled: () => T; disabled: () => T }) =>
          preview.on ? branches.enabled() : branches.disabled(),
      },
      ...(options.hosted ? { hosted: true } : {}),
      ...(options.assemblyBudgetMs !== undefined
        ? { assemblyBudgetMs: options.assemblyBudgetMs }
        : {}),
      operatorId: OPERATOR,
      operatorStanding: (request) =>
        options.realAuthority ? realStanding(request) : world.standing,
      // One credential per test client, named by a header.
      credentialKey: (request) =>
        request.headers.get('x-test-credential') ?? 'credential-1',
      orchestrationService: {
        // The owner read: the operator reads what the operator owns.
        canUserReadSession: (
          sessionId: string,
          authority: { userId: string },
        ) =>
          !world.lostSessions.has(sessionId) &&
          ownerOf(sessionId) === authority.userId,
        canUserReadConversation: (conversationId: string) =>
          !world.closedConversations.has(conversationId),
      } as never,
      captureAuthority: (c) => {
        asked.capture += 1;
        return options.realAuthority ? realAuthority(c) : standIn();
      },
      personScope: personSessionScope({
        stationControlDispatchScope: dispatchScope as never,
        personMayView: () => true,
        personViewsEveryProject: (userId) => userId === OPERATOR,
      }),
      conversationOf: (sessionId) =>
        world.conversations[sessionId] ?? `conversation-of-${sessionId}`,
      projectIdForSlug: (slug) => ({ alpha: 'p-alpha', beta: 'p-beta' })[slug],
      onGuardedRow: (count) => asked.guarded.push(count),
    }),
  );
  const publish = (fact: MilestoneFact) => {
    feed.publish(fact);
  };
  return {
    root,
    feed,
    world,
    asked,
    setPreview: (on) => {
      preview.on = on;
      running.sync();
    },
    publish,
    publishAll: () => {
      for (const sessionId of SESSIONS)
        publish({ kind: 'turn.finished', sessionId, turnId: TURN(1) });
    },
  };
}

const FEED = '/api/orchestration/milestones';

const read = async (
  root: Hono,
  path: string = FEED,
  init: { credential?: string; signal?: AbortSignal } = {},
) => {
  const response = await root.request(path, {
    ...(init.credential
      ? { headers: { 'x-test-credential': init.credential } }
      : {}),
    ...(init.signal ? { signal: init.signal } : {}),
  });
  const text = await response.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    // An unhandled error answers plain text.
  }
  return {
    status: response.status,
    body,
    cache: response.headers.get('cache-control'),
  };
};
type Answer = Awaited<ReturnType<typeof read>>;
const sessionsOf = (body: any): string[] =>
  (body.data.milestones as Milestone[]).map((milestone) => milestone.sessionId);
const finished = (sessionId: string, n = 1): MilestoneFact => ({
  kind: 'turn.finished',
  sessionId,
  turnId: TURN(n),
});
const feedback = (sessionId: string): MilestoneFact => ({
  kind: 'pull-request.feedback-waiting',
  scope: 'conversation',
  sessionId,
  pullRequestRef: '12',
});
const settle = () => new Promise((resolve) => setImmediate(resolve));
/** Wait until `count` polls are held at the feed, waiting for a moment. */
const held = async (h: Harness, count = 1) => {
  await expect.poll(() => h.feed.waiters).toBe(count);
};
const continuing = (cursor: string) => `after=${encodeURIComponent(cursor)}`;
const answerOf = (answer: Answer) => [answer.status, answer.body, answer.cache];
const UNAUTHENTICATED = [
  401,
  { error: { code: 'authentication_required' } },
  'no-store',
];
/** What a credential that is not the operator's is answered. */
const NOT_THE_OPERATOR = [
  403,
  { error: { code: 'insufficient_scope' } },
  'no-store',
];
/** A promise a test settles when it chooses. */
const gate = () => {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
};
const NEVER = new Promise<void>(() => {});
const pending = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([
    promise,
    new Promise<'pending'>((resolve) =>
      setTimeout(() => resolve('pending'), ms),
    ),
  ]);

describe('the Station’s operator reads the milestones of their own chats', () => {
  test('a finished turn in every Project and in the global space, each with the Project and conversation it is in now', async () => {
    const { root, publishAll } = harness();
    publishAll();
    const page = await read(root);
    expect(page.status).toBe(200);
    expect(page.body.data.milestones).toEqual([
      {
        kind: 'turn.finished',
        sessionId: 'in-alpha',
        conversationId: 'conversation-of-in-alpha',
        projectId: 'p-alpha',
        occurredAt: '2027-01-15T08:00:00.000Z',
      },
      {
        kind: 'turn.finished',
        sessionId: 'in-beta',
        conversationId: 'conversation-of-in-beta',
        projectId: 'p-beta',
        occurredAt: '2027-01-15T08:00:00.000Z',
      },
      {
        kind: 'turn.finished',
        sessionId: 'global',
        conversationId: 'conversation-of-global',
        occurredAt: '2027-01-15T08:00:00.000Z',
      },
      // A Session whose Project cannot be read names none.
      {
        kind: 'turn.finished',
        sessionId: 'unreadable',
        conversationId: 'conversation-of-unreadable',
        occurredAt: '2027-01-15T08:00:00.000Z',
      },
    ]);
    expect(page.body.data.missed).toBeUndefined();
  });

  test('--project narrows to one Project; a slug that names none is not found', async () => {
    const { root, publishAll } = harness();
    publishAll();
    expect(
      sessionsOf((await read(root, `${FEED}?projectSlug=alpha`)).body),
    ).toEqual(['in-alpha']);
    const refused = await read(root, `${FEED}?projectSlug=missing`);
    expect([refused.status, refused.body.code]).toEqual([
      404,
      'project_not_found',
    ]);
  });

  test('the cursor continues; a limit or wait out of range is refused', async () => {
    const h = harness();
    h.publishAll();
    const first = await read(h.root, `${FEED}?limit=1`);
    expect(sessionsOf(first.body)).toEqual(['in-alpha']);
    const rest = await read(
      h.root,
      `${FEED}?${continuing(first.body.data.cursor)}`,
    );
    expect(sessionsOf(rest.body)).toEqual(['in-beta', 'global', 'unreadable']);
    const none = await read(
      h.root,
      `${FEED}?${continuing(rest.body.data.cursor)}`,
    );
    expect([none.body.data.milestones, none.body.data.missed]).toEqual([
      [],
      undefined,
    ]);
    for (const [query, code] of [
      ['limit=0', 'milestone_limit_out_of_range'],
      ['limit=501', 'milestone_limit_out_of_range'],
      ['limit=ten', 'milestone_limit_out_of_range'],
      ['waitMs=50001', 'milestone_wait_out_of_range'],
      ['waitMs=-1', 'milestone_wait_out_of_range'],
    ] as const) {
      const refused = await read(h.root, `${FEED}?${query}`);
      expect([query, refused.status, refused.body.code]).toEqual([
        query,
        400,
        code,
      ]);
    }
    expect(h.feed.activePolls).toBe(0);
  });

  test.each([
    ['not a cursor', 'not-a-cursor'],
    ['an empty value', ''],
    ['the right shape, never issued', `m3.${'A'.repeat(48)}`],
    ['twenty thousand characters', 'A'.repeat(20_000)],
  ])(
    'a cursor that is %s is answered `missed` with what is held and a fresh cursor, never 400',
    async (_name, cursor) => {
      const h = harness();
      h.publishAll();
      const answer = await read(h.root, `${FEED}?${continuing(cursor)}`);
      expect(answer.status).toBe(200);
      expect(answer.body.data.missed).toEqual({ reason: 'restarted' });
      expect(sessionsOf(answer.body)).toHaveLength(4);
      const next = await read(
        h.root,
        `${FEED}?${continuing(answer.body.data.cursor)}`,
      );
      expect([next.body.data.milestones, next.body.data.missed]).toEqual([
        [],
        undefined,
      ]);
    },
  );

  test('a cursor issued for one filter is answered `missed` under another, never continued', async () => {
    const h = harness();
    h.publishAll();
    const all = (await read(h.root)).body.data.cursor;
    h.publish(finished('in-alpha-2', 2));
    const narrowed = await read(
      h.root,
      `${FEED}?projectSlug=alpha&${continuing(all)}`,
    );
    expect(narrowed.body.data.missed).toEqual({ reason: 'restarted' });
    expect(sessionsOf(narrowed.body)).toEqual(['in-alpha', 'in-alpha-2']);
    // The same cursor, with the filter it was issued for, continues.
    const continued = await read(h.root, `${FEED}?${continuing(all)}`);
    expect([sessionsOf(continued.body), continued.body.data.missed]).toEqual([
      ['in-alpha-2'],
      undefined,
    ]);
  });

  test('a poll that holds open answers when one of the operator’s turns finishes', async () => {
    const h = harness();
    const waiting = read(h.root, `${FEED}?waitMs=20000`);
    await held(h);
    h.publish(finished('global', 2));
    expect(sessionsOf((await waiting).body)).toEqual(['global']);
    expect([h.feed.activePolls, h.feed.waiters]).toEqual([0, 0]);
  });

  test('a poll that holds open gives up with an empty page when its wait runs out', async () => {
    const h = harness();
    const page = await read(h.root, `${FEED}?waitMs=30`);
    expect([page.status, page.body.data.milestones]).toEqual([200, []]);
    expect(h.feed.activePolls).toBe(0);
  });

  test('a reader that fell behind is told, and the page starts from the earliest still held', async () => {
    const h = harness({ capacity: 3 });
    h.publish(finished('global', 1));
    const first = await read(h.root);
    for (let n = 2; n <= 6; n += 1) h.publish(finished('global', n));
    const page = await read(
      h.root,
      `${FEED}?${continuing(first.body.data.cursor)}`,
    );
    expect(page.body.data.missed).toEqual({ reason: 'behind' });
    expect(page.body.data.milestones).toHaveLength(3);
  });

  test('another person’s Session never enters the buffer, never wakes a held poll and never changes a response', async () => {
    const h = harness({ capacity: 3 });
    h.publish(finished('global', 1));
    const first = await read(h.root);
    const waiting = read(
      h.root,
      `${FEED}?waitMs=20000&${continuing(first.body.data.cursor)}`,
    );
    await held(h);
    // Far more than the buffer holds, in a Project and in the global space.
    for (let n = 1; n <= 300; n += 1) {
      h.publish(finished('not-owned', n));
      h.publish(finished('dana:chat', n));
    }
    await settle();
    expect([h.feed.size, h.feed.waiters]).toEqual([1, 1]);
    // A second reader sees exactly what the first read saw, and nothing
    // says anything was missed.
    const again = await read(h.root);
    expect(again.body.data.milestones).toEqual(first.body.data.milestones);
    const next = await read(
      h.root,
      `${FEED}?${continuing(first.body.data.cursor)}`,
    );
    expect([next.body.data.milestones, next.body.data.missed]).toEqual([
      [],
      undefined,
    ]);
    // The held poll is still held, and is answered by the operator's next.
    h.publish(finished('global', 2));
    const answered = (await waiting).body.data;
    expect([sessionsOf({ data: answered }), answered.missed]).toEqual([
      ['global'],
      undefined,
    ]);
  });

  test.each(['caller-less', 'server', 'agent'] as const)(
    'a %s internal request is refused: no agent reads the feed',
    async (internal) => {
      const h = harness({ internal });
      h.publishAll();
      const refused = await read(h.root);
      expect([refused.status, refused.body.code]).toEqual([
        403,
        'person_credential_required',
      ]);
      expect([h.asked.capture, h.feed.activePolls]).toEqual([0, 0]);
    },
  );
});

describe('only the Station’s operator is admitted', () => {
  test('a credential without the owner’s standing is refused as one without the scope is, before anything is waited for or taken', async () => {
    const h = harness();
    h.publishAll();
    h.world.standing = false;
    for (const query of ['', '?waitMs=20000', '?limit=0', '?projectSlug=x'])
      expect(answerOf(await read(h.root, `${FEED}${query}`))).toEqual(
        NOT_THE_OPERATOR,
      );
    expect([h.asked.capture, h.feed.activePolls]).toEqual([0, 0]);
  });

  test('a request that resolves to anyone but the operator is refused the same way, whatever its standing', async () => {
    const h = harness({ principalId: DANA });
    h.publishAll();
    expect(answerOf(await read(h.root))).toEqual(NOT_THE_OPERATOR);
    expect(h.feed.activePolls).toBe(0);
  });

  test('a held poll is refused, with no milestone, when its standing went while it waited', async () => {
    const h = harness();
    const waiting = read(h.root, `${FEED}?waitMs=20000`);
    await held(h);
    h.world.standing = false;
    h.publish(finished('global'));
    expect(answerOf(await waiting)).toEqual(NOT_THE_OPERATOR);
    expect(h.feed.activePolls).toBe(0);
  });

  test('standing is asked again at the assembly: lost after the fresh check and before the response, it is a refusal', async () => {
    const h = harness();
    h.publishAll();
    h.world.afterRevalidate = () => {
      h.world.standing = false;
    };
    expect(answerOf(await read(h.root))).toEqual(NOT_THE_OPERATOR);
  });

  describe('with the real standing check and authority capture', () => {
    test('one of the owner’s own devices reads', async () => {
      const h = harness({ realAuthority: true });
      h.publishAll();
      expect(sessionsOf((await read(h.root)).body)).toHaveLength(4);
    });

    test.each([
      [
        'a device the boundary did not bind as the owner’s (a narrower grant)',
        { standing: undefined },
        (_credential: Credential) => {},
      ],
      [
        'a device the pairing owner no longer calls the owner’s',
        {},
        (credential: Credential) => {
          credential.ownerStanding = false;
        },
      ],
      [
        'another Station’s delegation',
        { deviceKind: 'delegation' as const, standing: undefined },
        (_credential: Credential) => {},
      ],
      [
        'an operator session, which is not a credential',
        { authority: 'operator-session' as never, standing: undefined },
        (_credential: Credential) => {},
      ],
    ])('%s is refused', async (_name, principal, change) => {
      const h = harness({ realAuthority: true, principal });
      h.publishAll();
      change(h.world.credential);
      expect(answerOf(await read(h.root))).toEqual(NOT_THE_OPERATOR);
      expect([h.asked.capture, h.feed.activePolls]).toEqual([0, 0]);
    });

    test('a held poll is refused when the pairing owner withdraws the device’s standing', async () => {
      const h = harness({ realAuthority: true });
      const waiting = read(h.root, `${FEED}?waitMs=20000`);
      await held(h);
      h.world.credential.ownerStanding = false;
      h.publish(finished('global'));
      expect(answerOf(await waiting)).toEqual(NOT_THE_OPERATOR);
    });
  });

  describe('the standing check itself', () => {
    const request = (
      principal: Partial<RuntimeAuthenticatedRequestPrincipal> | undefined,
      agent = false,
    ) => {
      const made = new Request(
        'https://station.test/api/orchestration/milestones',
        agent
          ? {
              headers: {
                [STATION_CONTROL_ORIGIN_HEADER]:
                  STATION_CONTROL_ORIGIN_AGENT_TOOL,
              },
            }
          : {},
      );
      if (principal)
        setRuntimeAuthenticatedRequestPrincipal(made, {
          kind: 'credential',
          credential: CREDENTIAL,
          authority: 'device-credential',
          source: 'bearer',
          ...principal,
        });
      bindRuntimeLocalOperator(made);
      return made;
    };
    const live = {
      operator: true,
      locality: true,
      owner: true,
      throws: false,
    };
    const standing = createOperatorStanding({
      verifyOperatorCredential: () => {
        if (live.throws) throw new Error('records unavailable');
        return live.operator;
      },
      credentialLocality: () => (live.locality ? 'home-possession' : undefined),
      credentialHasOwnerStanding: () => live.owner,
    });
    afterEach(() => {
      Object.assign(live, {
        operator: true,
        locality: true,
        owner: true,
        throws: false,
      });
    });

    test.each([
      [
        'the operator’s own credential',
        { authority: 'operator-credential' },
        'operator',
      ],
      [
        'a credential minted by home possession',
        { locality: 'home-possession' },
        'locality',
      ],
      ['one of the owner’s own devices', { standing: 'owner-device' }, 'owner'],
    ] as const)(
      '%s has it while the records say so, and loses it when they stop',
      (_name, principal, fact) => {
        const made = request(principal as never);
        expect(standing(made)).toBe(true);
        live[fact] = false;
        expect(standing(made)).toBe(false);
      },
    );

    test('nothing else has it, whatever the records say', () => {
      for (const made of [
        request(undefined),
        request({}),
        request({ deviceKind: 'delegation' }),
        request({ kind: 'internal', locality: 'home-possession' }),
        request({ authority: 'operator-credential' }, true),
        request({ standing: 'owner-device' }, true),
      ])
        expect(standing(made)).toBe(false);
    });

    test('records that cannot be read refuse', () => {
      live.throws = true;
      expect(standing(request({ authority: 'operator-credential' }))).toBe(
        false,
      );
    });

    test('a credential is named by a digest: the same name for the same credential, never the credential', () => {
      const one = request({ credential: 'a'.repeat(43) });
      const same = request({ credential: 'a'.repeat(43) });
      const other = request({ credential: 'b'.repeat(43) });
      const key = milestoneCredentialKey(one);
      expect(key).toBe(milestoneCredentialKey(same));
      expect(key).not.toBe(milestoneCredentialKey(other));
      expect(key).not.toContain('aaaa');
      expect(milestoneCredentialKey(request(undefined))).toBeUndefined();
    });
  });
});

describe('what a milestone names is resolved when the response is assembled', () => {
  test('the Project is the one the Session is in now, not the one it was in when its milestone was published', async () => {
    const h = harness();
    // Published while the Session resolved inside `p-beta`.
    h.world.sessionScopes.global = { kind: 'project', id: 'p-beta' };
    h.publish(finished('global'));
    // It resolves inside `p-alpha` now.
    h.world.sessionScopes.global = { kind: 'project', id: 'p-alpha' };
    const page = await read(h.root);
    expect(page.body.data.milestones).toEqual([
      {
        kind: 'turn.finished',
        sessionId: 'global',
        conversationId: 'conversation-of-global',
        projectId: 'p-alpha',
        occurredAt: expect.any(String),
      },
    ]);
    expect(JSON.stringify(page.body)).not.toContain('p-beta');
    // In no Project now: none is named.
    h.world.sessionScopes.global = { kind: 'global' };
    expect((await read(h.root)).body.data.milestones[0].projectId).toBe(
      undefined,
    );
    // The filter follows the same resolution.
    h.world.sessionScopes.global = { kind: 'project', id: 'p-alpha' };
    expect(
      sessionsOf((await read(h.root, `${FEED}?projectSlug=alpha`)).body),
    ).toEqual(['global']);
    expect(
      sessionsOf((await read(h.root, `${FEED}?projectSlug=beta`)).body),
    ).toEqual([]);
  });

  test('the conversation is the one the Session belongs to now, and is left out when the reader may not read all of it', async () => {
    const h = harness();
    h.publish(finished('global'));
    h.world.conversations.global = 'conversation-moved';
    expect((await read(h.root)).body.data.milestones[0].conversationId).toBe(
      'conversation-moved',
    );
    h.world.closedConversations.add('conversation-moved');
    expect((await read(h.root)).body.data.milestones).toEqual([
      {
        kind: 'turn.finished',
        sessionId: 'global',
        occurredAt: expect.any(String),
      },
    ]);
    // A conversation id that is not an id is left out, not passed on.
    h.world.conversations.global = '../../not an id';
    h.world.closedConversations.clear();
    expect(
      (await read(h.root)).body.data.milestones[0].conversationId,
    ).toBeUndefined();
    // None of these is a defect.
    expect(h.asked.guarded).toEqual([]);
  });

  test('pull request feedback carries the number and the conversation as it is now', async () => {
    const h = harness();
    h.publish(feedback('in-alpha'));
    expect((await read(h.root)).body.data.milestones).toEqual([
      {
        kind: 'pull-request.feedback-waiting',
        sessionId: 'in-alpha',
        conversationId: 'conversation-of-in-alpha',
        projectId: 'p-alpha',
        pullRequest: { ref: '12' },
        occurredAt: expect.any(String),
      },
    ]);
  });
});

describe('a row that fails its own read check is left out, counted, and to the client never published', () => {
  /** The pages a reader gets walking the feed two at a time, and `missed`. */
  const walk = async (h: Harness) => {
    const pages: unknown[] = [];
    let cursor: string | undefined;
    for (let n = 0; n < 4; n += 1) {
      const page = await read(
        h.root,
        `${FEED}?limit=2${cursor ? `&${continuing(cursor)}` : ''}`,
      );
      pages.push([
        page.status,
        page.body.data.milestones,
        page.body.data.missed,
      ]);
      cursor = page.body.data.cursor;
    }
    return pages;
  };

  test.each([
    [
      'a Session the owner read refuses',
      (h: Harness) => {
        h.world.lostSessions.add('global-2');
        h.publish(finished('global-2'));
      },
    ],
    [
      'a Session with no scope in Station’s records',
      (h: Harness) => {
        h.world.sessionScopes['global-2'] = undefined;
        h.publish(finished('global-2'));
      },
    ],
    [
      'a conversation’s own moment whose conversation cannot be read whole',
      (h: Harness) => {
        h.world.closedConversations.add('conversation-of-global-2');
        h.publish(feedback('global-2'));
      },
    ],
  ])('%s', async (_name, publishBad) => {
    const plain = harness();
    const guarded = harness();
    for (const h of [plain, guarded]) h.publish(finished('global', 1));
    publishBad(guarded);
    for (const h of [plain, guarded]) {
      h.publish(finished('in-alpha', 2));
      h.publish(finished('in-beta', 3));
    }
    // To the client the two feeds are the same: the same pages, the same
    // `missed`, the same place each page ends.
    expect(await walk(guarded)).toEqual(await walk(plain));
    // The server counted it, once for each time a response left it out.
    expect(plain.asked.guarded).toEqual([]);
    expect(guarded.asked.guarded.length).toBeGreaterThan(0);
    expect(guarded.asked.guarded).toEqual(
      guarded.asked.guarded.map((_count, index) => index + 1),
    );
    expect(guarded.feed.guardedRows).toBe(guarded.asked.guarded.length);
  });

  test('it does not answer a held poll: the poll stays held and is answered by the next row', async () => {
    const h = harness();
    h.world.lostSessions.add('global-2');
    const waiting = read(h.root, `${FEED}?waitMs=20000`);
    await held(h);
    h.publish(finished('global-2'));
    // Woken, it found nothing it may deliver, and is waiting again.
    await expect.poll(() => h.asked.guarded.length).toBe(1);
    await held(h);
    expect(await pending(waiting, 50)).toBe('pending');
    h.publish(finished('global'));
    const page = (await waiting).body.data;
    expect([sessionsOf({ data: page }), page.missed]).toEqual([
      ['global'],
      undefined,
    ]);
  });
});

describe('authority is asked again as the response is assembled', () => {
  const GONE: MilestoneAuthorityRefusal = {
    status: 401,
    code: 'authentication_required',
  };

  test('a poll that answers at once is refused, not paged, when the credential went after it arrived', async () => {
    const h = harness();
    h.publishAll();
    // Good when captured; gone by the time the response is assembled.
    h.world.afterRevalidate = () => {
      h.world.gone = GONE;
    };
    expect(answerOf(await read(h.root))).toEqual(UNAUTHENTICATED);
  });

  test('a request that arrives without authority is refused as the boundary refuses it', async () => {
    const h = harness();
    h.publishAll();
    h.world.gone = { status: 403, code: 'authority_changed' };
    expect(answerOf(await read(h.root))).toEqual([
      403,
      { error: { code: 'authority_changed' } },
      'no-store',
    ]);
    expect(h.feed.activePolls).toBe(0);
  });

  test('a poll held open is refused, with no milestone, when its credential went while it waited', async () => {
    const h = harness();
    const waiting = read(h.root, `${FEED}?waitMs=20000`);
    await held(h);
    h.world.gone = GONE;
    h.publish(finished('global'));
    expect(answerOf(await waiting)).toEqual(UNAUTHENTICATED);
    expect(h.feed.activePolls).toBe(0);
  });

  test('a poll held open is refused when the revocation lands after its fresh check and before its response', async () => {
    const h = harness();
    const waiting = read(h.root, `${FEED}?waitMs=20000`);
    await held(h);
    let checks = 0;
    h.world.afterRevalidate = () => {
      checks += 1;
      h.world.gone = GONE;
    };
    h.publish(finished('global'));
    expect(answerOf(await waiting)).toEqual(UNAUTHENTICATED);
    expect(checks).toBe(1);
  });

  test('a poll whose wait runs out after its credential went is refused, not answered with an empty page', async () => {
    const h = harness();
    const waiting = read(h.root, `${FEED}?waitMs=900`);
    await held(h);
    h.world.gone = GONE;
    expect(answerOf(await waiting)).toEqual(UNAUTHENTICATED);
  });

  test('every row is decided when the response is assembled, not when the poll first looked', async () => {
    const h = harness();
    // Held from before the poll, and outside its filter: the poll's first
    // look reads `global` and its conversation, and leaves the row out.
    h.publish(finished('global', 1));
    const waiting = read(h.root, `${FEED}?waitMs=20000&projectSlug=alpha`);
    await held(h);
    // While it waits, the Session moves into the Project and the reader
    // loses the rest of its conversation.
    h.world.sessionScopes.global = { kind: 'project', id: 'p-alpha' };
    h.world.closedConversations.add('conversation-of-global');
    h.publish(finished('global', 2));
    expect((await waiting).body.data.milestones).toEqual([
      {
        kind: 'turn.finished',
        sessionId: 'global',
        projectId: 'p-alpha',
        occurredAt: expect.any(String),
      },
    ]);
  });

  describe('with the real authority capture', () => {
    test.each([
      [
        'the pairing credential was revoked',
        UNAUTHENTICATED,
        (credential: Credential) => {
          credential.authorized = false;
        },
      ],
      [
        'its scope was narrowed',
        [403, { error: { code: 'authority_changed' } }, 'no-store'],
        (credential: Credential) => {
          credential.scope = 'orchestration:read';
        },
      ],
      [
        'its device was tied to a person',
        [403, { error: { code: 'authority_changed' } }, 'no-store'],
        (credential: Credential) => {
          credential.device = {
            ...credential.device!,
            principalBinding: {
              kind: 'account',
              issuer: 'urn:station:stub',
              subject: 'someone',
              displayName: 'Someone',
              approvedAt: 2,
              approvalId: 'approval-2',
              approvedBy: OPERATOR,
            },
          };
        },
      ],
    ])('a held poll is refused when %s', async (_name, refusal, change) => {
      const h = harness({ realAuthority: true });
      const waiting = read(h.root, `${FEED}?waitMs=20000`);
      await held(h);
      change(h.world.credential);
      h.publish(finished('global'));
      expect(answerOf(await waiting)).toEqual(refusal);
    });

    test.each([
      [
        'the account signed out',
        UNAUTHENTICATED,
        (credential: Credential) => {
          credential.sessionCurrent = false;
          credential.account = 'absent';
        },
      ],
      [
        'only the account provider, asked afresh, says it is no longer valid',
        UNAUTHENTICATED,
        (credential: Credential) => {
          credential.account = 'invalid';
        },
      ],
      [
        'only the session’s own witness says it ended',
        UNAUTHENTICATED,
        (credential: Credential) => {
          credential.sessionCurrent = false;
        },
      ],
      [
        'the account provider cannot be reached',
        [503, { error: { code: 'authentication_unavailable' } }, 'no-store'],
        (credential: Credential) => {
          credential.account = 'unavailable';
        },
      ],
    ])(
      'a held poll that an account session backed is refused when %s',
      async (_name, refusal, revoke) => {
        const h = harness({ realAuthority: true });
        Object.assign(h.world.credential, {
          account: 'authenticated',
          accountAtArrival: true,
          sessionCurrent: true,
        });
        const waiting = read(h.root, `${FEED}?waitMs=20000`);
        await held(h);
        revoke(h.world.credential);
        h.publish(finished('global'));
        expect(answerOf(await waiting)).toEqual(refusal);
      },
    );

    test('a request whose pairing credential is already revoked is refused before anything is read', async () => {
      const h = harness({ realAuthority: true });
      h.publishAll();
      h.world.credential.authorized = false;
      expect(answerOf(await read(h.root))).toEqual(UNAUTHENTICATED);
      expect(h.feed.activePolls).toBe(0);
    });
  });
});

describe('a poll takes its slot when it arrives, and one deadline covers everything it waits for', () => {
  test('requests still capturing their authority count against the caps: four for one credential, sixteen in all, the rest refused at once', async () => {
    const h = harness();
    const capture = gate();
    h.world.captureGate = capture.wait;
    const inFlight: Promise<Answer>[] = [];
    for (let n = 0; n < 4; n += 1) inFlight.push(read(h.root));
    await expect.poll(() => h.feed.activePolls).toBe(4);
    // Nothing has been waited for yet, and the fifth is already refused.
    const fifth = await read(h.root);
    expect([fifth.status, fifth.body.code]).toEqual([
      429,
      'milestone_readers_capacity',
    ]);
    expect(fifth.body.error).toMatch(/This credential/);
    for (const credential of ['credential-2', 'credential-3', 'credential-4'])
      for (let n = 0; n < 4; n += 1)
        inFlight.push(read(h.root, FEED, { credential }));
    await expect.poll(() => h.feed.activePolls).toBe(16);
    const seventeenth = await read(h.root, FEED, {
      credential: 'credential-5',
    });
    expect([seventeenth.status, seventeenth.body.error]).toEqual([
      429,
      expect.stringMatching(/Station is serving/),
    ]);
    // None of the refused took a slot or asked for anything.
    expect([h.feed.activePolls, h.asked.capture]).toEqual([16, 16]);
    capture.open();
    for (const answer of await Promise.all(inFlight))
      expect(answer.status).toBe(200);
    expect(h.feed.activePolls).toBe(0);
  });

  test('a request whose authority capture never answers ends at its deadline with an empty page and a cursor to start from', async () => {
    const h = harness({ assemblyBudgetMs: 60 });
    h.publish(finished('global', 1));
    h.world.captureGate = NEVER;
    const answer = await pending(read(h.root, `${FEED}?waitMs=20`), 5_000);
    expect(answer).not.toBe('pending');
    const ended = answer as Answer;
    expect([ended.status, ended.body.data.milestones]).toEqual([200, []]);
    expect(h.feed.activePolls).toBe(0);
    // The cursor is a place to start: what was held is still to be read.
    h.world.captureGate = undefined;
    const next = await read(
      h.root,
      `${FEED}?${continuing(ended.body.data.cursor)}`,
    );
    expect([sessionsOf(next.body), next.body.data.missed]).toEqual([
      ['global'],
      undefined,
    ]);
  });

  test('a held poll whose fresh check never answers ends at its deadline where it stood', async () => {
    const h = harness({ assemblyBudgetMs: 60 });
    h.publish(finished('global', 1));
    const first = await read(h.root);
    h.world.revalidateGate = NEVER;
    const ended = (await pending(
      read(h.root, `${FEED}?waitMs=20&${continuing(first.body.data.cursor)}`),
      5_000,
    )) as Answer;
    expect([ended.status, ended.body.data]).toEqual([
      200,
      { milestones: [], cursor: first.body.data.cursor },
    ]);
    expect(h.feed.activePolls).toBe(0);
  });

  test('at the deadline a request that may no longer read is refused, not answered', async () => {
    const lost = harness({ assemblyBudgetMs: 60 });
    lost.world.revalidateGate = NEVER;
    const refused = read(lost.root, `${FEED}?waitMs=20`);
    await expect.poll(() => lost.feed.activePolls).toBe(1);
    lost.world.standing = false;
    expect(answerOf(await refused)).toEqual(NOT_THE_OPERATOR);

    const revoked = harness({ assemblyBudgetMs: 60 });
    revoked.world.revalidateGate = NEVER;
    const gone = read(revoked.root, `${FEED}?waitMs=20`);
    await expect.poll(() => revoked.feed.activePolls).toBe(1);
    revoked.world.gone = { status: 401, code: 'authentication_required' };
    expect(answerOf(await gone)).toEqual(UNAUTHENTICATED);

    const off = harness({ assemblyBudgetMs: 60 });
    off.world.captureGate = NEVER;
    const disabled = read(off.root, `${FEED}?waitMs=20`);
    await expect.poll(() => off.feed.activePolls).toBe(1);
    off.setPreview(false);
    expect((await disabled).body.code).toBe('feature_preview_disabled');
    for (const h of [lost, revoked, off]) expect(h.feed.activePolls).toBe(0);
  });

  test('the slot is given back on every way a request ends', async () => {
    const h = harness({ assemblyBudgetMs: 60 });
    const endsBy = async (name: string, run: () => Promise<unknown>) => {
      await run();
      expect([name, h.feed.activePolls, h.feed.waiters]).toEqual([name, 0, 0]);
    };
    await endsBy('a page', () => read(h.root));
    await endsBy('an empty page at the end of a wait', () =>
      read(h.root, `${FEED}?waitMs=20`),
    );
    await endsBy('a refusal before the slot', () =>
      read(h.root, `${FEED}?limit=0`),
    );
    await endsBy('a refusal from the authority capture', async () => {
      h.world.gone = { status: 401, code: 'authentication_required' };
      await read(h.root);
      h.world.gone = undefined;
    });
    await endsBy('a refusal at the assembly', async () => {
      h.world.afterRevalidate = () => {
        h.world.standing = false;
      };
      await read(h.root);
      h.world.afterRevalidate = undefined;
      h.world.standing = true;
    });
    await endsBy('the client going away while the poll is held', async () => {
      const client = new AbortController();
      const waiting = read(h.root, `${FEED}?waitMs=20000`, {
        signal: client.signal,
      });
      await held(h);
      client.abort();
      expect((await waiting).body.code).toBe('milestone_read_aborted');
    });
    await endsBy('the client going away during the capture', async () => {
      const client = new AbortController();
      h.world.captureGate = NEVER;
      const waiting = read(h.root, `${FEED}?waitMs=20000`, {
        signal: client.signal,
      });
      await expect.poll(() => h.feed.activePolls).toBe(1);
      client.abort();
      expect((await waiting).status).toBe(408);
      h.world.captureGate = undefined;
    });
    await endsBy('the deadline', async () => {
      h.world.revalidateGate = NEVER;
      await read(h.root, `${FEED}?waitMs=20`);
      h.world.revalidateGate = undefined;
    });
    await endsBy('an error', async () => {
      h.world.captureThrows = new Error('records unavailable');
      expect((await read(h.root)).status).toBe(500);
      h.world.captureThrows = undefined;
    });
    await endsBy('the feed turned off under a held poll', async () => {
      const waiting = read(h.root, `${FEED}?waitMs=20000`);
      await held(h);
      h.setPreview(false);
      await waiting;
      h.setPreview(true);
    });
    // And the feed still serves.
    h.publish(finished('global'));
    expect(sessionsOf((await read(h.root)).body)).toEqual(['global']);
  });
});

describe('with the preview off, or on a hosted Station, the feed does not exist', () => {
  const DISABLED = {
    status: 404,
    code: 'feature_preview_disabled',
    previewId: 'milestone-feed',
  };
  const refusedAsOff = (answer: Answer) => ({
    status: answer.status,
    code: answer.body.code,
    previewId: answer.body.previewId,
  });

  test('the leaf answers the typed 404 before reading the caller or the query', async () => {
    const h = harness();
    h.publishAll();
    h.setPreview(false);
    h.world.standing = false;
    for (const query of ['', '?limit=0', '?projectSlug=missing', '?after=x'])
      expect(refusedAsOff(await read(h.root, `${FEED}${query}`))).toEqual(
        DISABLED,
      );
    expect([h.asked.capture, h.feed.activePolls]).toEqual([0, 0]);
    // An agent is told the same, not that it is the wrong kind of caller.
    const agent = harness({ internal: 'agent' });
    agent.setPreview(false);
    expect(refusedAsOff(await read(agent.root))).toEqual(DISABLED);
  });

  test('on a hosted Station it answers as with the preview off, and nothing is subscribed or held', async () => {
    const h = harness({ hosted: true });
    expect(h.feed.active).toBe(false);
    h.publishAll();
    expect(h.feed.size).toBe(0);
    expect(refusedAsOff(await read(h.root))).toEqual(DISABLED);
    expect(refusedAsOff(await read(h.root, `${FEED}?waitMs=20000`))).toEqual(
      DISABLED,
    );
    expect([h.asked.capture, h.feed.active, h.feed.activePolls]).toEqual([
      0,
      false,
      0,
    ]);
  });

  test('turned off and on again while idle, what it held is gone', async () => {
    const h = harness();
    h.publishAll();
    const before = (await read(h.root)).body.data.cursor;
    h.setPreview(false);
    expect([h.feed.active, h.feed.size]).toEqual([false, 0]);
    h.setPreview(true);
    const page = await read(h.root, `${FEED}?${continuing(before)}`);
    expect([page.body.data.milestones, page.body.data.missed]).toEqual([
      [],
      { reason: 'restarted' },
    ]);
  });

  test('a poll that was waiting ends with the answer a fresh request would get', async () => {
    const h = harness();
    const waiting = read(h.root, `${FEED}?waitMs=20000`);
    await held(h);
    h.setPreview(false);
    expect(refusedAsOff(await waiting)).toEqual(DISABLED);
    expect(h.feed.activePolls).toBe(0);
  });

  test('a poll that was waiting when the feed was turned off and on again does not answer from the next run', async () => {
    const h = harness();
    const waiting = read(h.root, `${FEED}?waitMs=20000`);
    await held(h);
    h.setPreview(false);
    h.setPreview(true);
    h.publish(finished('global'));
    expect(refusedAsOff(await waiting)).toEqual(DISABLED);
  });
});

describe('the SDK reads the real route', () => {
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

  test('readMilestones pages, and keeps a refusal’s status and code', async () => {
    const h = harness();
    h.publishAll();
    const origin = await listen(h.root);
    const page = await readMilestones(origin, { limit: 1 });
    expect(page.milestones).toEqual([
      {
        kind: 'turn.finished',
        sessionId: 'in-alpha',
        conversationId: 'conversation-of-in-alpha',
        projectId: 'p-alpha',
        occurredAt: expect.any(String),
      },
    ]);
    const rest = await readMilestones(origin, { after: page.cursor });
    expect(rest.milestones.map((milestone) => milestone.sessionId)).toEqual([
      'in-beta',
      'global',
      'unreadable',
    ]);
    await expect(
      readMilestones(origin, { projectSlug: 'missing' }),
    ).rejects.toMatchObject({ status: 404, code: 'project_not_found' });
    h.world.standing = false;
    await expect(readMilestones(origin)).rejects.toMatchObject({
      status: 403,
      code: 'insufficient_scope',
    });
    h.world.standing = true;
    h.setPreview(false);
    await expect(readMilestones(origin)).rejects.toMatchObject({
      status: 404,
      code: 'feature_preview_disabled',
      previewId: 'milestone-feed',
    });
  });

  test('a Station that predates the feed is reported as unsupported, not as an empty feed', async () => {
    const origin = await listen(new Hono());
    await expect(readMilestones(origin)).rejects.toBeInstanceOf(
      MilestoneFeedUnsupportedError,
    );
    await expect(pollMilestones(origin).next()).rejects.toBeInstanceOf(
      MilestoneFeedUnsupportedError,
    );
  });

  test('pollMilestones follows by polling: each page continues from the last, and none is repeated or lost', async () => {
    const h = harness();
    const origin = await listen(h.root);
    h.publish(finished('global', 1));
    const controller = new AbortController();
    const pages = pollMilestones(
      origin,
      {},
      { signal: controller.signal, waitMs: 20_000 },
    );
    const first = await pages.next();
    expect(sessionsOf({ data: first.value })).toEqual(['global']);
    // Nothing yet: the next poll is held open by Station.
    const pending2 = pages.next();
    await held(h);
    h.publish(finished('not-owned', 2));
    h.publish(finished('global-2', 3));
    expect(sessionsOf({ data: (await pending2).value })).toEqual(['global-2']);
    // Aborting ends it without an error.
    const last = pages.next();
    await held(h);
    controller.abort();
    expect(await last).toEqual({ done: true, value: undefined });
  });

  test('pollMilestones yields the page that says `missed` and ends there; the caller carries on from its cursor', async () => {
    const h = harness({ capacity: 3 });
    const origin = await listen(h.root);
    const stale = (await readMilestones(origin)).cursor;
    for (let n = 1; n <= 5; n += 1)
      h.publish({
        kind: 'person.needed',
        sessionId: 'global',
        requestId: `r${n}`,
      });
    const seen: unknown[] = [];
    for await (const page of pollMilestones(origin, { after: stale }))
      seen.push([page.missed, page.milestones.map((m) => m.requestId)]);
    expect(seen).toEqual([[{ reason: 'behind' }, ['r3', 'r4', 'r5']]]);
    // Carrying on from that page's cursor loses and repeats nothing.
    const page = await readMilestones(origin, { after: stale });
    h.publish({ kind: 'person.needed', sessionId: 'global', requestId: 'r6' });
    const next = await pollMilestones(origin, { after: page.cursor }).next();
    expect(next.value?.milestones.map((m) => m.requestId)).toEqual(['r6']);
    expect(next.value?.missed).toBeUndefined();
  });

  test.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'pollMilestones refuses a wait of %s at the call, before any request',
    async (waitMs) => {
      let requests = 0;
      const root = new Hono();
      root.all('*', (c) => {
        requests += 1;
        return c.json({});
      });
      const origin = await listen(root);
      expect(() => pollMilestones(origin, {}, { waitMs })).toThrow(RangeError);
      await settle();
      expect(requests).toBe(0);
    },
  );

  test.each([
    [401, 'authentication_required'],
    [403, 'authority_changed'],
    [403, 'insufficient_scope'],
    [503, 'authentication_unavailable'],
  ] as const)(
    'pollMilestones ends with the refusal on %s `%s`, and does not ask again',
    async (status, code) => {
      const h = harness();
      h.world.gone = { status, code };
      const origin = await listen(h.root);
      const retried = vi.fn();
      const outcome = await pending(
        pollMilestones(origin, {}, { onRetry: retried })
          .next()
          .then(
            () => 'answered',
            (error: { status?: number; code?: string }) => [
              error.status,
              error.code,
            ],
          ),
        4_000,
      );
      expect(outcome).toEqual([status, code]);
      expect([retried.mock.calls.length, h.asked.capture]).toEqual([0, 1]);
    },
  );

  test('pollMilestones retries a poll that failed in transit: a refusal for capacity is tried again, and then answered', async () => {
    const h = harness();
    const origin = await listen(h.root);
    h.setPreview(false);
    await expect(pollMilestones(origin).next()).rejects.toMatchObject({
      status: 404,
      code: 'feature_preview_disabled',
    });
    h.setPreview(true);
    const holders = Array.from({ length: 4 }, () =>
      read(h.root, `${FEED}?waitMs=20000`),
    );
    await held(h, 4);
    const retried = vi.fn();
    const next = pollMilestones(origin, {}, { onRetry: retried }).next();
    await expect.poll(() => retried.mock.calls.length).toBe(1);
    expect(retried.mock.calls[0]![0]).toMatchObject({
      status: 429,
      code: 'milestone_readers_capacity',
    });
    h.publish(finished('global'));
    await Promise.all(holders);
    expect(sessionsOf({ data: (await next).value })).toEqual(['global']);
  });

  test('pollMilestones paces a Station that answers empty at once: it is asked about once a second, not in a spin', async () => {
    let requests = 0;
    const root = new Hono();
    root.get(FEED, (c) => {
      requests += 1;
      return c.json({ success: true, data: { milestones: [], cursor: 'c' } });
    });
    const origin = await listen(root);
    const controller = new AbortController();
    const began = Date.now();
    const next = pollMilestones(
      origin,
      {},
      { signal: controller.signal },
    ).next();
    await expect.poll(() => requests, { timeout: 15_000 }).toBe(2);
    // The second was not asked until a second after the first began.
    expect(Date.now() - began).toBeGreaterThanOrEqual(950);
    controller.abort();
    expect(await next).toEqual({ done: true, value: undefined });
    expect(requests).toBe(2);
  });
});
