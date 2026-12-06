/**
 * #5868: the milestone feed's leaf at its own route seam, for what the
 * runtime-composition suite cannot reach with the operator credential:
 *
 * - an account principal is held to the Projects it may `view` (the operator
 *   holds every Project, so the composed suite cannot show that refusal);
 * - authority that changes between a request's arrival and its response,
 *   with the real authority capture as well as a stand-in for it;
 * - the SDK fetchers against the real route over HTTP.
 *
 * The route, the feed and the preview follower are the real ones; only the
 * records behind them are stubs. The composed suite
 * (`runtime-routes-station-control-project-activity.test.ts`) proves the
 * same leaf with real session records and the real scheduler rule.
 */
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import type { PairedDevice } from '@kontourai/station-contracts/environment-security';
import type { Milestone } from '@kontourai/station-contracts/milestone-feed';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import {
  MilestoneFeedUnsupportedError,
  pollMilestones,
  readMilestones,
} from '@kontourai/station-sdk/client';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import type { ResolvedDeploymentAuthentication } from '../../../services/identity/deployment-authentication-service.js';
import {
  type MilestoneFact,
  MilestoneFeed,
  type MilestoneRunRecord,
  runMilestoneFeed,
} from '../../../services/orchestration/milestone-feed.js';
import {
  STATION_CONTROL_OPERATOR_PRINCIPAL_ID,
  type StationControlScope,
} from '../../../tools/station-control-policy.js';
import { stationControlCallerPrincipal } from '../../../tools/station-control-shared.js';
import {
  createMilestoneFeedPersonRoutes,
  type MilestoneAuthorityRefusal,
  type MilestoneReaderAuthority,
} from '../milestone-feed.js';
import { createMilestoneReaderAuthority } from '../milestone-feed-authority.js';
import { personSessionScope } from '../session-project-activity.js';

const DANA = 'human:deployment:dana';
const OPERATOR = STATION_CONTROL_OPERATOR_PRINCIPAL_ID;
const SOMEONE = 'human:deployment:someone-else';
const SCOPES: Record<string, StationControlScope> = {
  'in-viewable': { kind: 'project', id: 'p-viewable' },
  'in-viewable-2': { kind: 'project', id: 'p-viewable' },
  'in-hidden': { kind: 'project', id: 'p-hidden' },
  global: { kind: 'global' },
  'global-2': { kind: 'global' },
  unreadable: { kind: 'unreadable' },
  'not-owned': { kind: 'global' },
  'device:chat': { kind: 'global' },
};
/** One finished turn is published in each of these, oldest first. */
const SESSIONS = [
  'in-viewable',
  'in-hidden',
  'global',
  'unreadable',
  'not-owned',
];
const TURN = (n: number) => `turn:${String(n).padStart(64, '0')}`;
/** A scheduled job as the scheduler lists it. */
const JOB: SchedulerJob = {
  name: 'nightly',
  provider: 'built-in',
  prompt: 'p',
  enabled: true,
  unattendedPrincipal: { kind: 'scheduled-job', jobId: 'job-1' },
};
const RUN: MilestoneRunRecord = {
  providerId: 'built-in',
  jobName: 'nightly',
  jobId: 'job-1',
  runTarget: null,
};

/** As in production: only the deployment account (Dana) is held to memberships. */
const personMayView = (userId: string, projectId: string) =>
  userId !== DANA || projectId === 'p-viewable';
const personViewsEveryProject = (userId: string) => userId !== DANA;

/** What the real authority capture reads, for the tests that use it. */
const CREDENTIAL = 'u'.repeat(43);
const READ_SCOPE = 'orchestration:read orchestration:operate';
interface Credential {
  authorized: boolean;
  scope: string | undefined;
  device: PairedDevice | null;
  /** The deployment account's session, as its provider would answer now. */
  account: 'authenticated' | 'absent' | 'invalid';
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
    /** The refusal a request arriving now would get; `undefined` while good. */
    gone: MilestoneAuthorityRefusal | undefined;
    /** Runs after the fresh check answered, before the assembly. */
    afterRevalidate?: () => void;
    /** Runs while the scheduler's jobs are read, just before the assembly. */
    whileJobsAreRead?: () => void;
    /** Conversations of which the reader may not read every Session. */
    closedConversations: Set<string>;
    /** Where a conversation is now, when not where its id says. */
    conversationScopes: Record<string, StationControlScope>;
    /** Sessions the reader's owner read now refuses. */
    lostSessions: Set<string>;
    /** The scheduler's jobs as they stand now. */
    jobs: SchedulerJob[];
    credential: Credential;
  };
  /** How often each was asked. */
  asked: { capture: number; jobs: number };
  /** Change the preview as the registry does: the choice, then its listeners. */
  setPreview(on: boolean): void;
  publish(fact: MilestoneFact): void;
  /** One finished turn in each Session, oldest first. */
  publishAll(): void;
}

function harness(
  options: {
    principalId?: string;
    internal?: 'caller-less' | 'server' | 'agent';
    partitionCapacity?: number;
    maxPartitions?: number;
    /** The owners one self-hosted account reads as its own. */
    account?: readonly string[];
    hosted?: boolean;
    /** Use the real authority capture over `world.credential`. */
    realAuthority?: boolean;
  } = {},
): Harness {
  const principalId = options.principalId ?? DANA;
  const ownerOf = (sessionId: string) =>
    sessionId === 'not-owned'
      ? SOMEONE
      : sessionId.startsWith('device:')
        ? 'device-principal'
        : principalId;
  const feed = new MilestoneFeed({
    now: () => 1_800_000_000_000,
    ...(options.partitionCapacity
      ? { partitionCapacity: options.partitionCapacity }
      : {}),
    ...(options.maxPartitions ? { maxPartitions: options.maxPartitions } : {}),
    ownerOf,
    conversationOf: (sessionId) => `conversation-of-${sessionId}`,
  });
  const preview = { on: true };
  const enabled = () => !options.hosted && preview.on;
  const running = runMilestoneFeed(feed, enabled);
  running.sync();
  const world: Harness['world'] = {
    gone: undefined,
    closedConversations: new Set(),
    conversationScopes: {},
    lostSessions: new Set(),
    jobs: [JOB],
    credential: {
      authorized: true,
      scope: READ_SCOPE,
      device: {
        id: 'device-1',
        name: 'stub-device',
        scope: READ_SCOPE,
        kind: 'device',
        createdAt: 1,
        activityTracking: 'tracked-since-issued',
        lastSeenFrom: null,
        usageCount: null,
        lastActiveDay: null,
        revokedAt: null,
        revocation: { state: 'not-revoked' },
        principalBinding: {
          kind: 'account',
          issuer: 'urn:station:stub',
          subject: 'dana',
          displayName: 'Dana',
          approvedAt: 1,
          approvalId: 'approval-1',
          approvedBy: OPERATOR,
        },
      },
      account: 'authenticated',
      accountAtArrival: true,
      sessionCurrent: true,
    },
  };
  const asked = { capture: 0, jobs: 0 };
  const dispatchScope = {
    target: (ref: { threadId?: string; conversationId?: string }) => {
      const scope =
        ref.conversationId !== undefined
          ? (world.conversationScopes[ref.conversationId] ??
            SCOPES[ref.conversationId.replace('conversation-of-', '')])
          : SCOPES[ref.threadId ?? ''];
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
          principal: { id: principalId, kind: 'human', display: 'Dana' },
          session: {
            subject: 'dana',
            displayName: 'Dana',
            sessionId: 'non-secret-record',
            authenticatedAt: new Date(0).toISOString(),
            expiresAt: new Date(3_600_000).toISOString(),
            contacts: [],
          },
        }
      : world.credential.account === 'invalid'
        ? { kind: 'invalid', reason: 'revoked' }
        : { kind: 'absent' };
  const realAuthority = createMilestoneReaderAuthority({
    security: {
      getPublicHandshake: async () => ({ environmentId: 'env-1' }) as never,
      identifyDevice: (credential) =>
        credential === CREDENTIAL ? world.credential.device : null,
      resolveGrantedScope: (credential) =>
        credential === CREDENTIAL ? world.credential.scope : undefined,
      authorizeCredential: (credential) =>
        credential === CREDENTIAL && world.credential.authorized,
    },
    deploymentAuthentication: {
      service: {
        current: () =>
          world.credential.accountAtArrival ? account() : { kind: 'absent' },
        authenticate: async () => account(),
        captureCurrentSession: () => () => world.credential.sessionCurrent,
      },
    },
    runtimePrincipal: () => ({
      kind: 'credential',
      credential: CREDENTIAL,
      authority: 'device-credential',
      deviceId: 'device-1',
      source: 'bearer',
    }),
    resolveRequestPrincipal: () => ({
      id: principalId,
      kind: 'human',
      display: 'Dana',
    }),
  });
  const standIn = async (): Promise<
    MilestoneReaderAuthority | MilestoneAuthorityRefusal
  > =>
    world.gone ?? {
      userId: principalId,
      revalidate: async () => {
        const gone = world.gone;
        world.afterRevalidate?.();
        return gone;
      },
      refusalNow: () => world.gone,
    };

  const root = new Hono();
  root.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      kind: 'credential',
      credential: CREDENTIAL,
      authority: 'device-credential',
      deviceId: 'device-1',
      source: 'bearer',
    });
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
      orchestrationService: {
        // The owner read: a person reads what they (or their account) own.
        canUserReadSession: (
          sessionId: string,
          authority: { userId: string },
        ) =>
          !world.lostSessions.has(sessionId) &&
          (ownerOf(sessionId) === authority.userId ||
            (options.account?.includes(authority.userId) === true &&
              options.account.includes(ownerOf(sessionId)))),
        canUserReadConversation: (conversationId: string) =>
          !world.closedConversations.has(conversationId),
        readableSessionOwnerIds: (authority: { userId: string }) =>
          options.account?.includes(authority.userId)
            ? [...options.account]
            : [authority.userId],
      } as never,
      captureAuthority: (c) => {
        asked.capture += 1;
        return options.realAuthority ? realAuthority(c) : standIn();
      },
      // The rule `/api/runs` applies, over the jobs as they stand now.
      runReadRule: async () => {
        asked.jobs += 1;
        world.whileJobsAreRead?.();
        const jobs = [...world.jobs];
        return (run) =>
          jobs.some(
            (job) =>
              job.name === run.jobName &&
              job.provider === run.providerId &&
              (!run.jobId || run.jobId === job.unattendedPrincipal?.jobId),
          );
      },
      personScope: personSessionScope({
        stationControlDispatchScope: dispatchScope as never,
        personMayView,
        personViewsEveryProject,
      }),
      projectIdForSlug: (slug) =>
        ({ viewable: 'p-viewable', hidden: 'p-hidden' })[slug],
      personMayView,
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

const PERSON = '/api/orchestration/milestones';

const read = async (root: Hono, path: string = PERSON) => {
  const response = await root.request(path);
  return {
    status: response.status,
    body: (await response.json()) as any,
    cache: response.headers.get('cache-control'),
  };
};
const sessionsOf = (body: any): string[] =>
  (body.data.milestones as Milestone[]).map((milestone) => milestone.sessionId);
const finished = (sessionId: string, n = 1): MilestoneFact => ({
  kind: 'turn.finished',
  sessionId,
  turnId: TURN(n),
});
const feedback = (
  sessionId: string,
  conversationId?: string,
): MilestoneFact => ({
  kind: 'pull-request.feedback-waiting',
  scope: 'conversation',
  sessionId,
  pullRequestRef: '12',
  ...(conversationId ? { conversationId } : {}),
});
const settle = () => new Promise((resolve) => setImmediate(resolve));
/** Let a held poll reach its wait. */
const held = async (h: Harness) => {
  await expect.poll(() => h.feed.activeReaders).toBe(1);
};
const continuing = (cursor: string) => `after=${encodeURIComponent(cursor)}`;
const UNAUTHENTICATED = [
  401,
  { error: { code: 'authentication_required' } },
  'no-store',
];

describe('a person reads the milestones of the chats they may read', () => {
  test('an account principal receives a finished turn in a Project it may view and the global space, and none it may not view or does not own', async () => {
    const { root, publishAll } = harness();
    publishAll();
    const page = await read(root);
    expect(page.status).toBe(200);
    expect(sessionsOf(page.body)).toEqual(['in-viewable', 'global']);
    // Ids and a time: no position and no turn id.
    expect(page.body.data.milestones[0]).toEqual({
      kind: 'turn.finished',
      sessionId: 'in-viewable',
      conversationId: 'conversation-of-in-viewable',
      occurredAt: '2027-01-15T08:00:00.000Z',
    });
    expect(page.body.data.missed).toBeUndefined();
  });

  test('a person who may view every Project also receives the ones Dana may not, and still none they do not own', async () => {
    const { root, publishAll } = harness({ principalId: OPERATOR });
    publishAll();
    expect(sessionsOf((await read(root)).body)).toEqual([
      'in-viewable',
      'in-hidden',
      'global',
      'unreadable',
    ]);
  });

  test('on a self-hosted Station, the devices of one account read each other’s chats, and nobody else’s', async () => {
    const h = harness({
      principalId: OPERATOR,
      account: [OPERATOR, 'device-principal'],
    });
    h.publish(finished('global'));
    h.publish(finished('device:chat'));
    h.publish(finished('not-owned'));
    expect(sessionsOf((await read(h.root)).body)).toEqual([
      'global',
      'device:chat',
    ]);
  });

  test('--project narrows to one Project; one the person may not view reads like one that does not exist', async () => {
    const { root, publishAll } = harness();
    publishAll();
    expect(
      sessionsOf((await read(root, `${PERSON}?projectSlug=viewable`)).body),
    ).toEqual(['in-viewable']);
    for (const slug of ['hidden', 'missing']) {
      const refused = await read(root, `${PERSON}?projectSlug=${slug}`);
      expect([slug, refused.status, refused.body.code]).toEqual([
        slug,
        404,
        'project_not_found',
      ]);
    }
  });

  test('the cursor continues; a limit or wait out of range is refused', async () => {
    const h = harness();
    h.publishAll();
    const first = await read(h.root, `${PERSON}?limit=1`);
    expect(sessionsOf(first.body)).toEqual(['in-viewable']);
    const rest = await read(
      h.root,
      `${PERSON}?${continuing(first.body.data.cursor)}`,
    );
    expect(sessionsOf(rest.body)).toEqual(['global']);
    const none = await read(
      h.root,
      `${PERSON}?${continuing(rest.body.data.cursor)}`,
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
      const refused = await read(h.root, `${PERSON}?${query}`);
      expect([query, refused.status, refused.body.code]).toEqual([
        query,
        400,
        code,
      ]);
    }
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
      const answer = await read(h.root, `${PERSON}?${continuing(cursor)}`);
      expect(answer.status).toBe(200);
      expect(answer.body.data.missed).toEqual({ reason: 'restarted' });
      expect(sessionsOf(answer.body)).toEqual(['in-viewable', 'global']);
      const next = await read(
        h.root,
        `${PERSON}?${continuing(answer.body.data.cursor)}`,
      );
      expect([next.body.data.milestones, next.body.data.missed]).toEqual([
        [],
        undefined,
      ]);
    },
  );

  test('a cursor issued for one filter, or to another person, is answered `missed`, never continued', async () => {
    const dana = harness();
    dana.publishAll();
    const all = (await read(dana.root)).body.data.cursor;
    dana.publish(finished('in-viewable-2', 2));
    const narrowed = await read(
      dana.root,
      `${PERSON}?projectSlug=viewable&${continuing(all)}`,
    );
    expect(narrowed.body.data.missed).toEqual({ reason: 'restarted' });
    expect(sessionsOf(narrowed.body)).toEqual(['in-viewable', 'in-viewable-2']);
    // The same cursor, with the filter it was issued for, continues.
    const continued = await read(dana.root, `${PERSON}?${continuing(all)}`);
    expect([sessionsOf(continued.body), continued.body.data.missed]).toEqual([
      ['in-viewable-2'],
      undefined,
    ]);
  });

  test('a poll that holds open answers when a readable turn finishes, not when a hidden one does', async () => {
    const h = harness();
    const waiting = read(h.root, `${PERSON}?waitMs=20000`);
    await held(h);
    h.publish(finished('in-hidden'));
    h.publish(finished('not-owned'));
    await settle();
    expect(h.feed.activeReaders).toBe(1);
    h.publish(finished('global', 2));
    const page = await waiting;
    expect(sessionsOf(page.body)).toEqual(['global']);
    expect(h.feed.activeReaders).toBe(0);
  });

  test('a poll that holds open gives up with an empty page when its wait runs out', async () => {
    const h = harness();
    const page = await read(h.root, `${PERSON}?waitMs=30`);
    expect([page.status, page.body.data.milestones]).toEqual([200, []]);
    expect(h.feed.activeReaders).toBe(0);
  });

  test('one person holds at most four polls open; the fifth is refused without a slot', async () => {
    const h = harness();
    const waiting = Array.from({ length: 4 }, () =>
      read(h.root, `${PERSON}?waitMs=20000`),
    );
    await expect.poll(() => h.feed.activeReaders).toBe(4);
    const refused = await read(h.root, `${PERSON}?waitMs=20000`);
    expect([refused.status, refused.body.code]).toEqual([
      429,
      'milestone_readers_capacity',
    ]);
    h.publish(finished('global'));
    for (const page of await Promise.all(waiting))
      expect(sessionsOf(page.body)).toEqual(['global']);
    expect(h.feed.activeReaders).toBe(0);
  });

  test('a reader that fell behind in its own chats is told, and the page starts from the earliest it may still read', async () => {
    const h = harness({ partitionCapacity: 3 });
    h.publish(finished('global', 1));
    const first = await read(h.root);
    for (let n = 2; n <= 6; n += 1) h.publish(finished('global', n));
    const page = await read(
      h.root,
      `${PERSON}?${continuing(first.body.data.cursor)}`,
    );
    expect(page.body.data.missed).toEqual({ reason: 'behind' });
    expect(page.body.data.milestones).toHaveLength(3);
  });

  test('another owner’s burst never tells an idle reader it missed anything', async () => {
    const h = harness({ partitionCapacity: 3 });
    h.publish(finished('global', 1));
    const first = await read(h.root);
    for (let n = 1; n <= 40; n += 1) h.publish(finished('not-owned', n));
    const page = await read(
      h.root,
      `${PERSON}?${continuing(first.body.data.cursor)}`,
    );
    expect([page.body.data.milestones, page.body.data.missed]).toEqual([
      [],
      undefined,
    ]);
  });

  test('past the partition cap, a new owner’s reader is told nothing of theirs is held', async () => {
    const h = harness({ maxPartitions: 1 });
    h.publish(finished('not-owned'));
    h.publish(finished('global'));
    const page = await read(h.root);
    expect([
      page.status,
      page.body.data.milestones,
      page.body.data.missed,
    ]).toEqual([200, [], { reason: 'behind' }]);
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
      expect(h.asked.capture).toBe(0);
    },
  );
});

describe('a conversation the reader cannot read as a whole', () => {
  test('a Session’s milestone is delivered without the conversation id', async () => {
    const h = harness();
    h.world.closedConversations.add('conversation-of-global');
    h.publish(finished('global'));
    h.publish(finished('global-2'));
    expect((await read(h.root)).body.data.milestones).toEqual([
      {
        kind: 'turn.finished',
        sessionId: 'global',
        occurredAt: expect.any(String),
      },
      {
        kind: 'turn.finished',
        sessionId: 'global-2',
        conversationId: 'conversation-of-global-2',
        occurredAt: expect.any(String),
      },
    ]);
  });

  test('what belongs to the conversation (pull request feedback, a scheduled run) is not delivered', async () => {
    const h = harness();
    h.world.closedConversations.add('conversation-of-global');
    h.publish(feedback('global'));
    h.publish({
      kind: 'run.finished',
      scope: 'conversation',
      sessionId: 'global',
      runId: 'run-1',
      run: RUN,
    });
    h.publish(feedback('global-2'));
    expect((await read(h.root)).body.data.milestones).toEqual([
      {
        kind: 'pull-request.feedback-waiting',
        sessionId: 'global-2',
        conversationId: 'conversation-of-global-2',
        pullRequest: { ref: '12' },
        occurredAt: expect.any(String),
      },
    ]);
  });

  test('a readable predecessor Session does not name a conversation that is now in a Project the person may not view', async () => {
    const h = harness();
    // Dana owns every Session of the conversation; its newest is in a
    // Project she no longer views.
    h.world.conversationScopes['conversation-moved'] = {
      kind: 'project',
      id: 'p-hidden',
    };
    h.publish({ ...finished('global'), conversationId: 'conversation-moved' });
    h.publish(feedback('global', 'conversation-moved'));
    h.publish({
      kind: 'run.finished',
      scope: 'conversation',
      sessionId: 'global',
      conversationId: 'conversation-moved',
      runId: 'run-1',
      run: RUN,
    });
    const page = await read(h.root);
    expect(page.body.data.milestones).toEqual([
      {
        kind: 'turn.finished',
        sessionId: 'global',
        occurredAt: expect.any(String),
      },
    ]);
    expect(JSON.stringify(page.body)).not.toContain('conversation-moved');
    // A person who views every Project is given all three, named.
    const operator = harness({ principalId: OPERATOR });
    operator.world.conversationScopes['conversation-moved'] = {
      kind: 'project',
      id: 'p-hidden',
    };
    operator.publish({
      ...finished('global'),
      conversationId: 'conversation-moved',
    });
    operator.publish(feedback('global', 'conversation-moved'));
    expect(
      (await read(operator.root)).body.data.milestones.map(
        (milestone: Milestone) => milestone.conversationId,
      ),
    ).toEqual(['conversation-moved', 'conversation-moved']);
  });

  test('narrowed to one Project, a conversation that is elsewhere now is not named', async () => {
    const h = harness();
    h.world.conversationScopes['conversation-elsewhere'] = { kind: 'global' };
    h.publish({
      ...finished('in-viewable'),
      conversationId: 'conversation-elsewhere',
    });
    h.publish(feedback('in-viewable', 'conversation-elsewhere'));
    expect(
      (await read(h.root, `${PERSON}?projectSlug=viewable`)).body.data
        .milestones,
    ).toEqual([
      {
        kind: 'turn.finished',
        sessionId: 'in-viewable',
        occurredAt: expect.any(String),
      },
    ]);
  });
});

describe('a scheduled run is held to the rule /api/runs applies, against the job as it stands now', () => {
  const run = (
    runId: string,
    record: MilestoneRunRecord = RUN,
  ): MilestoneFact => ({
    kind: 'run.finished',
    scope: 'conversation',
    sessionId: 'global',
    runId,
    run: record,
  });

  test('a person receives a run while its job exists, and never the job’s facts', async () => {
    const h = harness();
    h.publish(run('run-1'));
    const page = await read(h.root);
    expect(page.body.data.milestones).toEqual([
      {
        kind: 'run.finished',
        sessionId: 'global',
        conversationId: 'conversation-of-global',
        runId: 'run-1',
        occurredAt: expect.any(String),
      },
    ]);
    for (const text of ['nightly', 'job-1', 'built-in'])
      expect(JSON.stringify(page.body)).not.toContain(text);
  });

  test('a run whose job was deleted is not delivered, though the feed still holds it', async () => {
    const h = harness();
    h.publish(run('run-1'));
    h.publish(finished('global'));
    h.world.jobs = [];
    const page = await read(h.root);
    expect(page.body.data.milestones.map((m: Milestone) => m.kind)).toEqual([
      'turn.finished',
    ]);
    expect(h.feed.size).toBe(2);
  });

  test('a run whose job was deleted and made again under the same name is not delivered', async () => {
    const h = harness();
    h.publish(run('run-1'));
    h.world.jobs = [
      {
        ...JOB,
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'job-2' },
      },
    ];
    expect((await read(h.root)).body.data.milestones).toEqual([]);
  });

  test('a job deleted while a poll was held is not delivered when the poll answers', async () => {
    const h = harness();
    const waiting = read(h.root, `${PERSON}?waitMs=20000`);
    await held(h);
    h.world.jobs = [];
    h.publish(run('run-1'));
    h.publish(finished('global-2'));
    expect(sessionsOf((await waiting).body)).toEqual(['global-2']);
  });

  test('the scheduler is asked only when the reader’s own partitions hold a run', async () => {
    const h = harness();
    h.publish(finished('global'));
    h.publish({ ...run('run-9'), sessionId: 'not-owned' });
    await read(h.root);
    expect(h.asked.jobs).toBe(0);
    h.publish(run('run-1'));
    await read(h.root);
    expect(h.asked.jobs).toBe(1);
  });
});

describe('authority is asked again as the response is assembled', () => {
  const GONE: MilestoneAuthorityRefusal = {
    status: 401,
    code: 'authentication_required',
  };
  const answerOf = (answer: Awaited<ReturnType<typeof read>>) => [
    answer.status,
    answer.body,
    answer.cache,
  ];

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
  });

  test('a poll held open is refused, with no milestone, when its credential went while it waited', async () => {
    const h = harness();
    const waiting = read(h.root, `${PERSON}?waitMs=20000`);
    await held(h);
    h.world.gone = GONE;
    h.publish(finished('global'));
    expect(answerOf(await waiting)).toEqual(UNAUTHENTICATED);
    expect(h.feed.activeReaders).toBe(0);
  });

  test('a poll held open is refused when the revocation lands after its fresh check and before its response', async () => {
    const h = harness();
    const waiting = read(h.root, `${PERSON}?waitMs=20000`);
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
    const waiting = read(h.root, `${PERSON}?waitMs=900`);
    await held(h);
    h.world.gone = GONE;
    expect(answerOf(await waiting)).toEqual(UNAUTHENTICATED);
  });

  test('every row is decided when the response is assembled: access lost while the poll was held is not delivered', async () => {
    const h = harness();
    // Held from before the poll: a row of `global` the reader is not given
    // (its conversation is closed to them), so the poll's first look decides
    // that `global` itself is readable and that this row is not.
    h.world.closedConversations.add('conversation-of-global');
    h.publish(feedback('global'));
    const waiting = read(h.root, `${PERSON}?waitMs=20000`);
    await held(h);
    // While it waits, the reader loses `global` altogether.
    h.world.lostSessions.add('global');
    h.world.closedConversations.add('conversation-of-global-2');
    h.publish(finished('global'));
    h.publish(finished('global-2'));
    expect((await waiting).body.data.milestones).toEqual([
      {
        kind: 'turn.finished',
        sessionId: 'global-2',
        occurredAt: expect.any(String),
      },
    ]);
  });

  describe('with the real authority capture', () => {
    test('a paired reader acting through a deployment account reads while the account is signed in', async () => {
      const h = harness({ realAuthority: true });
      h.publishAll();
      expect(sessionsOf((await read(h.root)).body)).toEqual([
        'in-viewable',
        'global',
      ]);
    });

    test.each([
      [
        'the account signed out',
        (credential: Credential) => {
          credential.sessionCurrent = false;
          credential.account = 'absent';
        },
      ],
      [
        'the account was disabled',
        (credential: Credential) => {
          credential.sessionCurrent = false;
          credential.account = 'invalid';
        },
      ],
      [
        'only the account provider, asked afresh, says it is no longer valid',
        (credential: Credential) => {
          credential.account = 'invalid';
        },
      ],
      [
        'only the session’s own witness says it ended',
        (credential: Credential) => {
          credential.sessionCurrent = false;
        },
      ],
      [
        'the pairing credential was revoked',
        (credential: Credential) => {
          credential.authorized = false;
        },
      ],
    ])(
      'a held poll is refused when %s, though the pairing credential stays good otherwise',
      async (_name, revoke) => {
        const h = harness({ realAuthority: true });
        const waiting = read(h.root, `${PERSON}?waitMs=20000`);
        await held(h);
        revoke(h.world.credential);
        h.publish(finished('global'));
        expect(answerOf(await waiting)).toEqual(UNAUTHENTICATED);
      },
    );

    test('a poll that answers at once is refused when the account’s session ends after the fresh check and before the response', async () => {
      const h = harness({ realAuthority: true });
      h.publishAll();
      h.publish({
        kind: 'run.finished',
        scope: 'conversation',
        sessionId: 'global',
        runId: 'run-1',
        run: RUN,
      });
      // The provider said yes a moment ago; only the witness that can be
      // asked without waiting sees the session end.
      h.world.whileJobsAreRead = () => {
        h.world.credential.sessionCurrent = false;
      };
      expect(answerOf(await read(h.root))).toEqual(UNAUTHENTICATED);
      expect(h.asked.jobs).toBe(1);
    });

    test('a request whose pairing credential is already revoked is refused before anything is read', async () => {
      const h = harness({ realAuthority: true });
      h.publishAll();
      h.world.credential.authorized = false;
      expect(answerOf(await read(h.root))).toEqual(UNAUTHENTICATED);
    });

    test.each([
      [
        'its scope was narrowed',
        (credential: Credential) => {
          credential.scope = 'orchestration:read';
        },
      ],
      [
        'its device was bound to another person',
        (credential: Credential) => {
          credential.device = {
            ...credential.device!,
            principalBinding: {
              kind: 'account',
              issuer: 'urn:station:stub',
              subject: 'someone-else',
              displayName: 'Someone',
              approvedAt: 2,
              approvalId: 'approval-2',
              approvedBy: OPERATOR,
            },
          };
        },
      ],
    ])('a held poll is refused when %s', async (_name, change) => {
      const h = harness({ realAuthority: true });
      const waiting = read(h.root, `${PERSON}?waitMs=20000`);
      await held(h);
      change(h.world.credential);
      h.publish(finished('global'));
      expect(answerOf(await waiting)).toEqual([
        403,
        { error: { code: 'authority_changed' } },
        'no-store',
      ]);
    });

    test('an account that was never signed in is not asked for a session', async () => {
      const h = harness({ realAuthority: true });
      h.world.credential.accountAtArrival = false;
      h.world.credential.account = 'absent';
      h.world.credential.sessionCurrent = false;
      h.publishAll();
      expect((await read(h.root)).status).toBe(200);
    });
  });
});

describe('with the preview off, or on a hosted Station, the feed does not exist', () => {
  const DISABLED = {
    status: 404,
    code: 'feature_preview_disabled',
    previewId: 'milestone-feed',
  };
  const refusedAsOff = (answer: Awaited<ReturnType<typeof read>>) => ({
    status: answer.status,
    code: answer.body.code,
    previewId: answer.body.previewId,
  });

  test('the leaf answers the typed 404 before reading the caller or the query', async () => {
    const h = harness();
    h.publishAll();
    h.setPreview(false);
    for (const query of ['', '?limit=0', '?projectSlug=hidden', '?after=x'])
      expect(refusedAsOff(await read(h.root, `${PERSON}${query}`))).toEqual(
        DISABLED,
      );
    expect(h.asked.capture).toBe(0);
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
    expect(refusedAsOff(await read(h.root, `${PERSON}?waitMs=20000`))).toEqual(
      DISABLED,
    );
    expect([h.asked.capture, h.feed.active, h.feed.activeReaders]).toEqual([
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
    const page = await read(h.root, `${PERSON}?${continuing(before)}`);
    expect([page.body.data.milestones, page.body.data.missed]).toEqual([
      [],
      { reason: 'restarted' },
    ]);
  });

  test('a poll that was waiting ends with the answer a fresh request would get', async () => {
    const h = harness();
    const waiting = read(h.root, `${PERSON}?waitMs=20000`);
    await held(h);
    h.setPreview(false);
    expect(refusedAsOff(await waiting)).toEqual(DISABLED);
    expect(h.feed.activeReaders).toBe(0);
  });

  test('a poll that was waiting when the feed was turned off and on again does not answer from the next run', async () => {
    const h = harness();
    const waiting = read(h.root, `${PERSON}?waitMs=20000`);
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
      () => new Promise<void>((resolve) => server.close(() => resolve())),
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
        sessionId: 'in-viewable',
        conversationId: 'conversation-of-in-viewable',
        occurredAt: expect.any(String),
      },
    ]);
    const rest = await readMilestones(origin, { after: page.cursor });
    expect(rest.milestones.map((milestone) => milestone.sessionId)).toEqual([
      'global',
    ]);
    await expect(
      readMilestones(origin, { projectSlug: 'hidden' }),
    ).rejects.toMatchObject({ status: 404, code: 'project_not_found' });
    h.world.gone = { status: 401, code: 'authentication_required' };
    await expect(readMilestones(origin)).rejects.toMatchObject({
      status: 401,
      code: 'authentication_required',
    });
    h.world.gone = undefined;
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
    const pending = pages.next();
    await held(h);
    h.publish(finished('in-hidden', 2));
    h.publish(finished('global-2', 3));
    expect(sessionsOf({ data: (await pending).value })).toEqual(['global-2']);
    // Aborting ends it without an error.
    const last = pages.next();
    await held(h);
    controller.abort();
    expect(await last).toEqual({ done: true, value: undefined });
  });

  test('pollMilestones yields the page that says `missed` and ends there; the caller carries on from its cursor', async () => {
    const h = harness({ partitionCapacity: 3 });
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

  test('pollMilestones throws the refusal when Station refuses, and retries a poll that failed in transit', async () => {
    const h = harness();
    const origin = await listen(h.root);
    h.setPreview(false);
    await expect(pollMilestones(origin).next()).rejects.toMatchObject({
      status: 404,
      code: 'feature_preview_disabled',
    });
    h.setPreview(true);
    // Refused for capacity (429) is tried again, and then answered.
    const holders = Array.from({ length: 4 }, () =>
      read(h.root, `${PERSON}?waitMs=20000`),
    );
    await expect.poll(() => h.feed.activeReaders).toBe(4);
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
});
