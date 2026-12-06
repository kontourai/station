/**
 * #5868: the milestone feed's two leaves at their own route seam, for what
 * the runtime-composition suite cannot reach with the operator credential:
 *
 * - an account principal is held to the Projects it may `view` (the operator
 *   holds every Project, so the composed suite cannot show that refusal);
 * - authority that changes while a poll or a stream is open;
 * - the stream's frames, its `missed` close, its resume and a slow client;
 * - the SDK fetchers against the real routes over HTTP.
 *
 * The routes, the feed and the preview follower are the real ones; only the
 * records behind them are stubs. The composed suite
 * (`runtime-routes-station-control-project-activity.test.ts`) proves the
 * same leaves with real session records, the real guard and a real agent.
 */
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import type { Milestone } from '@kontourai/station-contracts/milestone-feed';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import {
  MilestoneFeedUnsupportedError,
  readMilestones,
  streamMilestones,
} from '@kontourai/station-sdk/client';
import { Hono } from 'hono';
import { afterEach, describe, expect, test } from 'vitest';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import {
  type MilestoneFact,
  MilestoneFeed,
  type MilestoneRunRecord,
  runMilestoneFeed,
} from '../../../services/orchestration/milestone-feed.js';
import { orchestrationStreamPresenceSubjectForSession } from '../../../services/orchestration/orchestration-stream-presence.js';
import {
  STATION_CONTROL_OPERATOR_PRINCIPAL_ID,
  type StationControlScope,
} from '../../../tools/station-control-policy.js';
import { stationControlCallerPrincipal } from '../../../tools/station-control-shared.js';
import {
  createMilestoneFeedAgentRoutes,
  createMilestoneFeedPersonRoutes,
} from '../milestone-feed.js';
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
  'in-viewable-host': { kind: 'project', id: 'p-viewable' },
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
const HOST = new Set(['in-viewable-host']);
const TURN = (n: number) => `turn:${String(n).padStart(64, '0')}`;
/** A scheduled job as the scheduler lists it. */
const JOB: SchedulerJob = {
  name: 'nightly',
  provider: 'built-in',
  prompt: 'p',
  enabled: true,
};

/** As in production: only the deployment account (Dana) is held to memberships. */
const personMayView = (userId: string, projectId: string) =>
  userId !== DANA || projectId === 'p-viewable';
const personViewsEveryProject = (userId: string) => userId !== DANA;

/** An agent's verified caller: its Session, credential and recorded Project. */
interface AgentCaller {
  sessionId: string;
  conversationId?: string;
  assurance: 'bound' | 'bearer-exposed';
  localProjectId?: string;
}

interface Harness {
  root: Hono;
  feed: MilestoneFeed;
  /** What the records say now; a test changes them mid-flight. */
  world: {
    current: boolean;
    /** Conversations the reader may not read as a whole. */
    closedConversations: Set<string>;
    /** Sessions the reader's owner read now refuses. */
    lostSessions: Set<string>;
    runRule: (run: MilestoneRunRecord, agent?: AgentCaller) => boolean;
  };
  /** Change the preview as the registry does: the choice, then its listeners. */
  setPreview(on: boolean): void;
  tick(ms?: number): void;
  publish(fact: MilestoneFact): void;
  /** One finished turn in each Session, oldest first. */
  publishAll(): void;
}

function harness(
  options: {
    principalId?: string;
    internal?: 'caller-less' | 'server';
    agent?: AgentCaller;
    partitionCapacity?: number;
    /** The owners one self-hosted account reads as its own. */
    account?: readonly string[];
  } = {},
): Harness {
  const principalId = options.principalId ?? DANA;
  const ownerOf = (sessionId: string) =>
    sessionId === 'not-owned'
      ? SOMEONE
      : sessionId.startsWith('device:')
        ? 'device-principal'
        : principalId;
  let now = 1_800_000_000_000;
  const feed = new MilestoneFeed({
    now: () => now,
    ...(options.partitionCapacity
      ? { partitionCapacity: options.partitionCapacity }
      : {}),
    partitionOf: (sessionId) =>
      orchestrationStreamPresenceSubjectForSession(ownerOf(sessionId)),
    conversationOf: (sessionId) => `conversation-of-${sessionId}`,
  });
  const preview = { on: true };
  const running = runMilestoneFeed(feed, () => preview.on);
  running.sync();
  const world: Harness['world'] = {
    current: true,
    closedConversations: new Set(),
    lostSessions: new Set(),
    runRule: () => true,
  };
  const dispatchScope = {
    target: (ref: { threadId?: string; conversationId?: string }) => {
      const id =
        ref.threadId ??
        ref.conversationId?.replace('conversation-of-', '') ??
        '';
      return {
        ownerId: ownerOf(id),
        scope: SCOPES[id],
        host: HOST.has(id),
        remote: false,
        ownerHoldsAction: true,
      } as never;
    },
    conversationExists: () => true,
    ownProjectSlug: () => undefined,
  };
  const root = new Hono();
  root.use('*', async (c, next) => {
    if (options.internal)
      bindStationControlRequestAuthority(c.req.raw, { kind: options.internal });
    if (options.agent)
      bindStationControlRequestAuthority(c.req.raw, {
        kind: 'caller',
        boundOperator: options.agent.assurance === 'bound',
        caller: {
          sessionId: options.agent.sessionId,
          assurance: options.agent.assurance,
          ...(options.agent.conversationId
            ? { conversationId: options.agent.conversationId }
            : {}),
          // The session acts for the Station operator, as its record says.
          principal: stationControlCallerPrincipal(OPERATOR, 'session-owner'),
          ...(options.agent.localProjectId
            ? {
                localProjectId: options.agent.localProjectId,
                projectIdSource: 'session-record' as const,
              }
            : {}),
        },
      });
    await next();
  });
  const shared = {
    feed,
    sync: running.sync,
    preview: {
      select: <T>(branches: { enabled: () => T; disabled: () => T }) =>
        preview.on ? branches.enabled() : branches.disabled(),
    },
    orchestrationService: {
      // The owner read: a person reads what they (or their account) own.
      canUserReadSession: (sessionId: string, authority: { userId: string }) =>
        !world.lostSessions.has(sessionId) &&
        (ownerOf(sessionId) === authority.userId ||
          (options.account?.includes(authority.userId) === true &&
            options.account.includes(ownerOf(sessionId)))),
      canUserReadConversation: (conversationId: string) =>
        !world.closedConversations.has(conversationId),
    } as never,
    resolvePrincipal: () =>
      ({ id: principalId, kind: 'human', display: 'Person' }) as never,
    isRequestCurrent: () => world.current,
    personalOwnerIds: (userId: string) =>
      options.account?.includes(userId) ? options.account : undefined,
    mayReadRun: (_c: unknown, run: MilestoneRunRecord) =>
      world.runRule(run, options.agent),
  };
  root.route(
    '/api/orchestration/milestones',
    createMilestoneFeedPersonRoutes({
      ...shared,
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
  root.route(
    '/api/orchestration/session-activity',
    createMilestoneFeedAgentRoutes({
      ...shared,
      stationControlDispatchScope: dispatchScope as never,
    }),
  );
  const tick = (ms = 1) => {
    now += ms;
  };
  const publish = (fact: MilestoneFact) => {
    feed.publish(fact);
    tick();
  };
  return {
    root,
    feed,
    world,
    setPreview: (on) => {
      preview.on = on;
      running.sync();
    },
    tick,
    publish,
    publishAll: () => {
      for (const sessionId of SESSIONS)
        publish({ kind: 'turn.finished', sessionId, turnId: TURN(1) });
    },
  };
}

const PERSON = '/api/orchestration/milestones';
const AGENT = '/api/orchestration/session-activity/milestones';

const read = async (root: Hono, path: string) => {
  const response = await root.request(path);
  return { status: response.status, body: (await response.json()) as any };
};
const sessionsOf = (body: any): string[] =>
  (body.data.milestones as Milestone[]).map((milestone) => milestone.sessionId);
const finished = (sessionId: string, n = 1): MilestoneFact => ({
  kind: 'turn.finished',
  sessionId,
  turnId: TURN(n),
});
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('a person reads the milestones of the chats they may read', () => {
  test('an account principal receives a finished turn in a Project it may view and the global space, and none it may not view or does not own', async () => {
    const { root, publishAll } = harness();
    publishAll();
    const page = await read(root, PERSON);
    expect(page.status).toBe(200);
    expect(sessionsOf(page.body)).toEqual(['in-viewable', 'global']);
    // Ids and a time: no position.
    expect(page.body.data.milestones[0]).toEqual({
      kind: 'turn.finished',
      sessionId: 'in-viewable',
      conversationId: 'conversation-of-in-viewable',
      turnId: TURN(1),
      occurredAt: '2027-01-15T08:00:00.000Z',
    });
    expect(page.body.data.missed).toBeUndefined();
  });

  test('a person who may view every Project also receives the ones Dana may not, and still none they do not own', async () => {
    const { root, publishAll } = harness({ principalId: OPERATOR });
    publishAll();
    expect(sessionsOf((await read(root, PERSON)).body)).toEqual([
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
    expect(sessionsOf((await read(h.root, PERSON)).body)).toEqual([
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

  test('the cursor continues, and a cursor the feed never wrote is refused', async () => {
    const h = harness();
    h.publishAll();
    const first = await read(h.root, `${PERSON}?limit=1`);
    expect(sessionsOf(first.body)).toEqual(['in-viewable']);
    const second = await read(
      h.root,
      `${PERSON}?after=${first.body.data.cursor}`,
    );
    expect(sessionsOf(second.body)).toEqual(['global']);
    h.publish({ kind: 'turn.failed', sessionId: 'global', turnId: TURN(2) });
    const third = await read(
      h.root,
      `${PERSON}?after=${second.body.data.cursor}`,
    );
    expect(third.body.data.milestones).toMatchObject([
      { kind: 'turn.failed', sessionId: 'global', turnId: TURN(2) },
    ]);
    for (const [query, code] of [
      ['after=nonsense', 'milestone_cursor_invalid'],
      [
        `after=${first.body.data.cursor.slice(0, -6)}AAAAAA`,
        'milestone_cursor_invalid',
      ],
      ['limit=0', 'milestone_limit_out_of_range'],
      ['limit=501', 'milestone_limit_out_of_range'],
      ['waitMs=50001', 'milestone_wait_out_of_range'],
    ] as const) {
      const refused = await read(h.root, `${PERSON}?${query}`);
      expect([query.slice(0, 14), refused.status, refused.body.code]).toEqual([
        query.slice(0, 14),
        400,
        code,
      ]);
    }
  });

  test('a poll that holds open answers when a readable turn finishes, not when a hidden one does', async () => {
    const h = harness();
    const waiting = read(h.root, `${PERSON}?waitMs=5000`);
    await settle();
    h.publish(finished('in-hidden'));
    h.publish(finished('global'));
    expect(sessionsOf((await waiting).body)).toEqual(['global']);
  });

  test('a reader that fell behind in its own chats is told, and the page starts from the earliest it may still read', async () => {
    const h = harness({ partitionCapacity: 2 });
    const start = await read(h.root, PERSON);
    for (const [n, sessionId] of [
      'global',
      'in-hidden',
      'global',
      'in-hidden',
      'global',
    ].entries())
      h.publish(finished(sessionId, n + 1));
    const page = await read(
      h.root,
      `${PERSON}?after=${start.body.data.cursor}`,
    );
    expect(sessionsOf(page.body)).toEqual(['global']);
    expect(page.body.data.missed).toEqual({ reason: 'behind' });
  });

  test('another owner’s burst never tells an idle reader it missed anything', async () => {
    const h = harness({ partitionCapacity: 3 });
    const start = (await read(h.root, PERSON)).body.data.cursor;
    for (let n = 1; n <= 20; n += 1) h.publish(finished('not-owned', n));
    const page = await read(h.root, `${PERSON}?after=${start}`);
    expect(page.body.data).toEqual({
      milestones: [],
      cursor: expect.any(String),
    });
  });

  test.each(['caller-less', 'server'] as const)(
    'the person leaves refuse a %s internal request themselves',
    async (internal) => {
      const { root, publishAll } = harness({ internal });
      publishAll();
      for (const path of [PERSON, `${PERSON}/stream`]) {
        const refused = await read(root, path);
        expect([path, refused.status, refused.body.code]).toEqual([
          path,
          403,
          'person_credential_required',
        ]);
      }
    },
  );
});

describe('a conversation the reader cannot read as a whole', () => {
  test('a Session’s milestone is delivered without the conversation id', async () => {
    const h = harness();
    h.world.closedConversations.add('conversation-of-global');
    h.publish(finished('global'));
    h.publish(finished('in-viewable'));
    expect((await read(h.root, PERSON)).body.data.milestones).toEqual([
      {
        kind: 'turn.finished',
        sessionId: 'global',
        turnId: TURN(1),
        occurredAt: expect.any(String),
      },
      expect.objectContaining({
        sessionId: 'in-viewable',
        conversationId: 'conversation-of-in-viewable',
      }),
    ]);
  });

  test('what belongs to the conversation (pull request feedback, a scheduled run) is not delivered', async () => {
    const h = harness();
    const feedback = (sessionId: string): MilestoneFact => ({
      kind: 'pull-request.feedback-waiting',
      scope: 'conversation',
      sessionId,
      conversationId: `conversation-of-${sessionId}`,
      pullRequestRef: '42',
    });
    h.world.closedConversations.add('conversation-of-global');
    h.publish(feedback('global'));
    h.publish(feedback('in-viewable'));
    h.publish({
      kind: 'run.finished',
      scope: 'conversation',
      sessionId: 'global',
      conversationId: 'conversation-of-global',
      runId: 'run-1',
      run: { job: JOB },
    });
    expect((await read(h.root, PERSON)).body.data.milestones).toEqual([
      {
        kind: 'pull-request.feedback-waiting',
        sessionId: 'in-viewable',
        conversationId: 'conversation-of-in-viewable',
        pullRequest: { ref: '42' },
        occurredAt: expect.any(String),
      },
    ]);
  });
});

describe('a scheduled run is held to the scheduler’s own read rule as well', () => {
  const run = (sessionId: string, runId: string): MilestoneFact => ({
    kind: 'run.finished',
    scope: 'conversation',
    sessionId,
    conversationId: `conversation-of-${sessionId}`,
    runId,
    run: {
      job: JOB,
      jobId: 'job-1',
      runTarget: {
        kind: 'conversation',
        conversationId: `conversation-of-${sessionId}`,
      },
    },
  });
  /** The scheduler's rule for an agent: its own conversation only. */
  const ownConversationOnly = (
    record: MilestoneRunRecord,
    agent?: AgentCaller,
  ) =>
    !agent ||
    (record.runTarget as { conversationId?: string } | null | undefined)
      ?.conversationId === (agent.conversationId ?? agent.sessionId);

  test('an agent in one chat does not receive a run for another chat of the same Project', async () => {
    const h = harness({
      principalId: OPERATOR,
      agent: {
        sessionId: 'in-viewable',
        conversationId: 'conversation-of-in-viewable',
        assurance: 'bearer-exposed',
        localProjectId: 'p-viewable',
      },
    });
    h.world.runRule = ownConversationOnly;
    h.publish(run('in-viewable', 'run-own'));
    h.publish(run('in-viewable-2', 'run-other-chat'));
    // The chat rule alone would admit both: same Project, same owner.
    h.publish(finished('in-viewable-2'));
    const page = await read(h.root, AGENT);
    expect(
      page.body.data.milestones.map((milestone: Milestone) => [
        milestone.kind,
        milestone.sessionId,
        milestone.runId,
      ]),
    ).toEqual([
      ['run.finished', 'in-viewable', 'run-own'],
      ['turn.finished', 'in-viewable-2', undefined],
    ]);
  });

  test('a person receives a run only while the scheduler’s rule admits them, and never its job', async () => {
    const h = harness();
    const asked: MilestoneRunRecord[] = [];
    h.world.runRule = (record) => {
      asked.push(record);
      return record.jobId === 'job-1';
    };
    h.publish(run('global', 'run-1'));
    h.publish({
      ...run('global', 'run-2'),
      run: { ...run('global', 'x').run!, jobId: 'job-2' },
    });
    const page = await read(h.root, PERSON);
    expect(page.body.data.milestones).toEqual([
      {
        kind: 'run.finished',
        sessionId: 'global',
        conversationId: 'conversation-of-global',
        runId: 'run-1',
        occurredAt: expect.any(String),
      },
    ]);
    expect(asked.map((record) => record.jobId)).toEqual(['job-1', 'job-2']);
    expect(JSON.stringify(page.body)).not.toContain('nightly');
  });
});

describe('authority is the request’s as it stands at delivery', () => {
  test('a poll held open answers `authorization_expired`, with no milestone, once its credential or scope has gone', async () => {
    const h = harness();
    const waiting = read(h.root, `${PERSON}?waitMs=4000`);
    await settle();
    h.world.current = false;
    h.publish(finished('global'));
    const answer = await waiting;
    expect([answer.status, answer.body]).toEqual([
      403,
      {
        success: false,
        code: 'authorization_expired',
        error: 'This credential can no longer read milestones.',
      },
    ]);
    expect(h.feed.activeReaders).toBe(0);
  });

  test('an idle stream whose credential is revoked is closed within the check interval, having written nothing', async () => {
    const h = harness();
    const response = await h.root.request(`${PERSON}/stream`);
    await settle();
    expect(h.feed.activeReaders).toBe(1);
    h.world.current = false;
    const text = await Promise.race([
      response.text(),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve('STILL OPEN'), 4000),
      ),
    ]);
    expect(text).toBe('');
    expect(h.feed.activeReaders).toBe(0);
    // A milestone published after the revocation is never written.
    h.publish(finished('global'));
  });

  test('a stream writes nothing once its credential is revoked, though a milestone it could have read arrives first', async () => {
    const h = harness();
    const response = await h.root.request(`${PERSON}/stream`);
    await settle();
    h.world.current = false;
    h.publish(finished('global'));
    expect(await response.text()).toBe('');
    expect(h.feed.activeReaders).toBe(0);
  });

  test('each frame is authorized when it is written: a row whose access went after the batch was formed is not written', async () => {
    const h = harness();
    // One batch: the row whose access will go is the last of it.
    h.publish(finished('global', 1));
    h.publish(finished('in-viewable', 1));
    h.publish(finished('global', 2));
    h.publish(finished('in-viewable', 2));
    h.publish(finished('global-2', 1));
    const response = await h.root.request(`${PERSON}/stream`);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    // The first frame is read; the batch of three was formed before it.
    const first = decoder.decode((await reader.read()).value);
    expect(first).toContain('"sessionId":"global"');
    h.world.lostSessions.add('global-2');
    let rest = '';
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<undefined>((resolve) =>
          setTimeout(() => resolve(undefined), 300),
        ),
      ]);
      if (!chunk || chunk.done) break;
      rest += decoder.decode(chunk.value);
    }
    await reader.cancel().catch(() => undefined);
    expect(rest).toContain(
      `"sessionId":"in-viewable","conversationId":"conversation-of-in-viewable","turnId":"${TURN(2)}"`,
    );
    expect(rest).not.toContain('global-2');
  });
});

describe('with the preview off the feed does not exist', () => {
  test('every leaf answers the typed 404 before reading the caller or the query', async () => {
    for (const internal of [undefined, 'caller-less'] as const) {
      const h = harness(internal ? { internal } : {});
      h.publishAll();
      h.setPreview(false);
      for (const path of [
        PERSON,
        `${PERSON}?after=nonsense`,
        `${PERSON}?projectSlug=missing`,
        `${PERSON}/stream`,
        AGENT,
      ]) {
        const refused = await read(h.root, path);
        expect([path, refused.status, refused.body]).toEqual([
          path,
          404,
          {
            success: false,
            error:
              'Enable Milestone feed in Settings → Advanced → Feature previews.',
            code: 'feature_preview_disabled',
            previewId: 'milestone-feed',
            settingsPath:
              '/settings?view=feature-previews&highlight=feature-previews',
          },
        ]);
      }
    }
  });

  test('turned off and on again while idle, what it held is gone', async () => {
    const h = harness();
    h.publishAll();
    const before = (await read(h.root, PERSON)).body.data.cursor;
    h.setPreview(false);
    expect([h.feed.active, h.feed.size]).toEqual([false, 0]);
    h.setPreview(true);
    const page = await read(h.root, PERSON);
    expect(page.body.data.milestones).toEqual([]);
    // A reader that was following is told the feed started over.
    expect(
      (await read(h.root, `${PERSON}?after=${before}`)).body.data.missed,
    ).toEqual({ reason: 'restarted' });
  });

  test('a change made without telling the feed is caught by the next request', async () => {
    // The choice changes behind the feed's back: no listener runs.
    const root = new Hono();
    let on = true;
    const feed = new MilestoneFeed({
      partitionOf: () => orchestrationStreamPresenceSubjectForSession(DANA),
    });
    const running = runMilestoneFeed(feed, () => on);
    running.sync();
    root.route(
      PERSON,
      createMilestoneFeedPersonRoutes({
        feed,
        sync: running.sync,
        preview: {
          select: (branches) => (on ? branches.enabled() : branches.disabled()),
        },
        orchestrationService: {
          canUserReadSession: () => true,
          canUserReadConversation: () => true,
        } as never,
        resolvePrincipal: () => ({ id: DANA, kind: 'human' }) as never,
        isRequestCurrent: () => true,
        personScope: {
          admits: () => true,
          ofThread: () => ({ kind: 'global' }),
        },
        projectIdForSlug: () => undefined,
        personMayView: () => true,
      }),
    );
    feed.publish(finished('global'));
    on = false;
    expect((await read(root, PERSON)).status).toBe(404);
    expect([feed.active, feed.size]).toEqual([false, 0]);
    on = true;
    expect((await read(root, PERSON)).body.data.milestones).toEqual([]);
  });

  test('a poll that was waiting ends with the answer a fresh request would get', async () => {
    const h = harness();
    const waiting = read(h.root, `${PERSON}?waitMs=30000`);
    await settle();
    expect(h.feed.activeReaders).toBe(1);
    h.setPreview(false);
    const answer = await waiting;
    expect([answer.status, answer.body.code, answer.body.previewId]).toEqual([
      404,
      'feature_preview_disabled',
      'milestone-feed',
    ]);
    expect(h.feed.activeReaders).toBe(0);
  });

  test('an idle stream ends when the preview is turned off, with no event needed', async () => {
    const h = harness();
    const response = await h.root.request(`${PERSON}/stream`);
    await settle();
    expect(h.feed.activeReaders).toBe(1);
    h.setPreview(false);
    expect(await response.text()).toBe('');
    expect(h.feed.activeReaders).toBe(0);
  });

  test('a request with no verified agent caller is refused by the agent leaf while it is on', async () => {
    const { root, publishAll } = harness();
    publishAll();
    const refused = await read(root, AGENT);
    expect([refused.status, refused.body.code]).toEqual([
      403,
      'station_control_caller_required',
    ]);
  });
});

describe('an agent reads the milestones of the chats in its scope', () => {
  const publishWithHost = (h: Harness) => {
    h.publishAll();
    h.publish(finished('in-viewable-host'));
  };

  test('a caller in a Project receives a finished turn there, and none in another Project, the global space, a host Session or another person’s', async () => {
    const h = harness({
      principalId: OPERATOR,
      agent: {
        sessionId: 'caller',
        assurance: 'bearer-exposed',
        localProjectId: 'p-viewable',
      },
    });
    publishWithHost(h);
    const page = await read(h.root, AGENT);
    expect(page.status).toBe(200);
    expect(sessionsOf(page.body)).toEqual(['in-viewable']);
  });

  test('a caller in the global space receives the global space only', async () => {
    const h = harness({
      principalId: OPERATOR,
      agent: { sessionId: 'caller', assurance: 'bearer-exposed' },
    });
    publishWithHost(h);
    expect(sessionsOf((await read(h.root, AGENT)).body)).toEqual(['global']);
  });

  test('a bound operator caller keeps the operator’s reach, but never a host Session or another person’s', async () => {
    const h = harness({
      principalId: OPERATOR,
      agent: {
        sessionId: 'caller',
        assurance: 'bound',
        localProjectId: 'p-viewable',
      },
    });
    publishWithHost(h);
    expect(sessionsOf((await read(h.root, AGENT)).body)).toEqual([
      'in-viewable',
      'in-hidden',
      'global',
      'unreadable',
    ]);
  });

  test('a conversation outside the caller’s scope is not named, and what belongs to it is not delivered', async () => {
    const h = harness({
      principalId: OPERATOR,
      agent: {
        sessionId: 'caller',
        assurance: 'bearer-exposed',
        localProjectId: 'p-viewable',
      },
    });
    // The conversation rule refuses this one as a whole.
    h.world.closedConversations.add('conversation-of-in-viewable');
    h.publish(finished('in-viewable'));
    h.publish({
      kind: 'pull-request.feedback-waiting',
      scope: 'conversation',
      sessionId: 'in-viewable',
      conversationId: 'conversation-of-in-viewable',
      pullRequestRef: '7',
    });
    expect((await read(h.root, AGENT)).body.data.milestones).toEqual([
      {
        kind: 'turn.finished',
        sessionId: 'in-viewable',
        turnId: TURN(1),
        occurredAt: expect.any(String),
      },
    ]);
  });

  test('the person leaves refuse an agent caller', async () => {
    const h = harness({
      agent: { sessionId: 'caller', assurance: 'bound' },
    });
    const refused = await read(h.root, PERSON);
    expect([refused.status, refused.body.code]).toEqual([
      403,
      'person_credential_required',
    ]);
  });
});

/** The frames of a stream response, read until it closes or `until` holds. */
async function frames(
  response: Response,
  until: (seen: Array<Record<string, string>>) => boolean = () => false,
): Promise<Array<Record<string, string>>> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const seen: Array<Record<string, string>> = [];
  let buffer = '';
  while (!until(seen)) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let end = buffer.indexOf('\n\n');
    while (end !== -1) {
      const frame: Record<string, string> = {};
      for (const line of buffer.slice(0, end).split('\n')) {
        const colon = line.indexOf(':');
        if (colon > 0)
          frame[line.slice(0, colon)] = line.slice(colon + 1).trim();
      }
      seen.push(frame);
      buffer = buffer.slice(end + 2);
      end = buffer.indexOf('\n\n');
    }
  }
  await reader.cancel().catch(() => undefined);
  return seen;
}

describe('the stream', () => {
  test('writes what the reader may see, each frame resumable, then what happens next', async () => {
    const h = harness();
    h.publishAll();
    const response = await h.root.request(`${PERSON}/stream`);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const first = await frames(response, (seen) => seen.length >= 2);
    expect(first.map((frame) => frame.event)).toEqual([
      'milestone',
      'milestone',
    ]);
    expect(
      first.map((frame) => (JSON.parse(frame.data!) as Milestone).sessionId),
    ).toEqual(['in-viewable', 'global']);
    // Resuming from the first frame's id yields exactly what followed it.
    const resumed = await h.root.request(`${PERSON}/stream`, {
      headers: { 'Last-Event-ID': first[0]!.id! },
    });
    h.publish({ kind: 'turn.failed', sessionId: 'in-hidden', turnId: TURN(2) });
    h.publish({ kind: 'turn.stopped', sessionId: 'global', turnId: TURN(2) });
    const next = await frames(resumed, (seen) => seen.length >= 2);
    expect(
      next.map((frame) => {
        const milestone = JSON.parse(frame.data!) as Milestone;
        return [milestone.kind, milestone.sessionId];
      }),
    ).toEqual([
      ['turn.finished', 'global'],
      ['turn.stopped', 'global'],
    ]);
  });

  test('a reader that fell behind is written `missed` and the stream closes; its id resumes from the earliest milestone still held', async () => {
    const h = harness({ partitionCapacity: 2 });
    const stale = (await read(h.root, PERSON)).body.data.cursor as string;
    for (const [n, sessionId] of [
      'global',
      'in-hidden',
      'in-hidden',
      'global',
    ].entries())
      h.publish(finished(sessionId, n + 1));
    // Reads to the end: the stream closed by itself.
    const closed = await frames(
      await h.root.request(`${PERSON}/stream?after=${stale}`),
    );
    expect(closed).toHaveLength(1);
    expect(closed[0]!.event).toBe('missed');
    expect(JSON.parse(closed[0]!.data!)).toEqual({ reason: 'behind' });
    expect(h.feed.activeReaders).toBe(0);
    const resumed = await frames(
      await h.root.request(`${PERSON}/stream`, {
        headers: { 'Last-Event-ID': closed[0]!.id! },
      }),
      (seen) => seen.length >= 1,
    );
    expect(resumed[0]!.event).toBe('milestone');
    expect(JSON.parse(resumed[0]!.data!)).toMatchObject({
      sessionId: 'global',
      turnId: TURN(4),
    });
  });

  test('a client that is not reading holds at most a handful of rows, and never delays an ending', async () => {
    const h = harness({ partitionCapacity: 50 });
    for (let n = 1; n <= 40; n += 1) h.publish(finished('global', n));
    // Opened and never read: its first write blocks.
    const projected: string[] = [];
    const original = h.feed.read.bind(h.feed);
    h.feed.read = (request) => {
      const page = original(request);
      projected.push(`${page.entries.length}`);
      return page;
    };
    await h.root.request(`${PERSON}/stream`);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.feed.activeReaders).toBe(1);
    // One batch of eight rows, and no more, however long it stays blocked.
    expect(projected).toEqual(['8']);
    h.setPreview(false);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.feed.activeReaders).toBe(0);
  });

  test('a blocked client that then falls behind is given up at once', async () => {
    const h = harness({ partitionCapacity: 3 });
    for (let n = 1; n <= 3; n += 1) h.publish(finished('global', n));
    await h.root.request(
      `${PERSON}/stream?after=${
        (await read(h.root, `${PERSON}?limit=1`)).body.data.cursor
      }`,
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.feed.activeReaders).toBe(1);
    for (let n = 4; n <= 12; n += 1) h.publish(finished('global', n));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.feed.activeReaders).toBe(0);
  });
});

describe('the SDK reads the real routes', () => {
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
        turnId: TURN(1),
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
  });

  test('streamMilestones follows the feed and carries on after `missed` without repeating or losing a milestone', async () => {
    const h = harness({ partitionCapacity: 3 });
    const origin = await listen(h.root);
    const stale = (await readMilestones(origin)).cursor;
    for (let n = 1; n <= 5; n += 1) h.publish(finished('global', n));
    const seen: (string | undefined)[] = [];
    const missed: unknown[] = [];
    const connection = streamMilestones(
      origin,
      { after: stale },
      {
        onMilestone: (milestone) =>
          seen.push(milestone.turnId ?? milestone.requestId),
        onMissed: (notice) => missed.push(notice),
      },
      { retryDelayMs: 5 },
    );
    closers.unshift(async () => {
      connection.close();
      await connection.completed;
    });
    await expect
      .poll(() => seen, { timeout: 10_000 })
      .toEqual([TURN(3), TURN(4), TURN(5)]);
    expect(missed).toEqual([{ reason: 'behind' }]);
    h.publish({ kind: 'person.needed', sessionId: 'global', requestId: 'r' });
    h.publish(finished('in-hidden', 9));
    h.publish(finished('global', 6));
    await expect
      .poll(() => seen, { timeout: 10_000 })
      .toEqual([TURN(3), TURN(4), TURN(5), 'r', TURN(6)]);
  });

  test('streamMilestones stops, and reports why, when the preview is off or the host predates the feed', async () => {
    const h = harness();
    h.setPreview(false);
    const reasons: unknown[] = [];
    for (const origin of [await listen(h.root), await listen(new Hono())]) {
      const stream = streamMilestones(
        origin,
        {},
        {
          onMilestone: () => {},
          onRefused: (error) => reasons.push(error),
        },
      );
      await stream.completed;
    }
    expect(reasons).toHaveLength(2);
    expect(reasons[0]).toMatchObject({
      status: 404,
      code: 'feature_preview_disabled',
      previewId: 'milestone-feed',
    });
    expect(reasons[1]).toBeInstanceOf(MilestoneFeedUnsupportedError);
  });
});
