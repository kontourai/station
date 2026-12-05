/**
 * #5868: the milestone feed's two leaves at their own route seam, for what
 * the runtime-composition suite cannot reach with the operator credential:
 *
 * - an account principal is held to the Projects it may `view` (the operator
 *   holds every Project, so the composed suite cannot show that refusal);
 * - the stream's frames, its `missed` close and its resume;
 * - the SDK fetchers against the real routes over HTTP.
 *
 * The routes and the feed are the real ones; only the records behind them
 * are stubs. The composed suite
 * (`runtime-routes-station-control-project-activity.test.ts`) proves the
 * same leaves with real session records, the real guard and a real agent.
 */
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import type { Milestone } from '@kontourai/station-contracts/milestone-feed';
import {
  MilestoneFeedUnsupportedError,
  readMilestones,
  streamMilestones,
} from '@kontourai/station-sdk/client';
import { Hono } from 'hono';
import { afterEach, describe, expect, test } from 'vitest';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import { MilestoneFeed } from '../../../services/orchestration/milestone-feed.js';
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
const SCOPES: Record<string, StationControlScope> = {
  'in-viewable': { kind: 'project', id: 'p-viewable' },
  'in-hidden': { kind: 'project', id: 'p-hidden' },
  global: { kind: 'global' },
  unreadable: { kind: 'unreadable' },
  'not-owned': { kind: 'global' },
};
const SESSIONS = Object.keys(SCOPES);

/** Sessions that run `host`, and who owns each Session, for the agent rule. */
const HOST = new Set(['in-viewable-host']);
const OWNER_OF = (sessionId: string) =>
  sessionId === 'not-owned' ? 'someone-else' : OPERATOR;
const dispatchScope = {
  target: (ref: { threadId?: string }) =>
    ({
      ownerId: OWNER_OF(ref.threadId ?? ''),
      scope:
        SCOPES[ref.threadId ?? ''] ??
        (HOST.has(ref.threadId ?? '')
          ? { kind: 'project', id: 'p-viewable' }
          : undefined),
      host: HOST.has(ref.threadId ?? ''),
      remote: false,
      ownerHoldsAction: true,
    }) as never,
  conversationExists: () => true,
  ownProjectSlug: () => undefined,
};
/** As in production: only the deployment account (Dana) is held to memberships. */
const personMayView = (userId: string, projectId: string) =>
  userId !== DANA || projectId === 'p-viewable';
const personViewsEveryProject = (userId: string) => userId !== DANA;

interface Harness {
  root: Hono;
  feed: MilestoneFeed;
  preview: { on: boolean };
  tick(ms?: number): void;
  /** One finished turn in each Session, oldest first. */
  publishAll(): void;
}

/** An agent's verified caller: its Session, credential and recorded Project. */
interface AgentCaller {
  sessionId: string;
  assurance: 'bound' | 'bearer-exposed';
  localProjectId?: string;
}

function harness(
  options: {
    principalId?: string;
    internal?: 'caller-less' | 'server';
    agent?: AgentCaller;
    capacity?: number;
  } = {},
): Harness {
  let now = 1_800_000_000_000;
  const feed = new MilestoneFeed({
    now: () => now,
    ...(options.capacity ? { capacity: options.capacity } : {}),
  });
  const preview = { on: true };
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
          // The session acts for the Station operator, as its record says.
          principal: stationControlCallerPrincipal(
            STATION_CONTROL_OPERATOR_PRINCIPAL_ID,
            'session-owner',
          ),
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
    preview: {
      select: <T>(branches: { enabled: () => T; disabled: () => T }) =>
        preview.on ? branches.enabled() : branches.disabled(),
    },
    orchestrationService: {
      canUserReadSession: (sessionId: string) => sessionId !== 'not-owned',
    } as never,
    resolvePrincipal: () =>
      ({
        id: options.principalId ?? DANA,
        kind: 'human',
        display: 'Person',
      }) as never,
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
  return {
    root,
    feed,
    preview,
    tick,
    publishAll: () => {
      for (const sessionId of SESSIONS) {
        feed.publish({ kind: 'turn.finished', sessionId, turnId: 'turn-1' });
        tick();
      }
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

describe('a person reads the milestones of the chats they may read', () => {
  test('an account principal receives a finished turn in a Project it may view and the global space, and none it may not view or does not own', async () => {
    const { root, publishAll } = harness();
    publishAll();
    const page = await read(root, PERSON);
    expect(page.status).toBe(200);
    expect(sessionsOf(page.body)).toEqual(['in-viewable', 'global']);
    expect(page.body.data.milestones[0]).toEqual({
      seq: expect.any(Number),
      kind: 'turn.finished',
      sessionId: 'in-viewable',
      turnId: 'turn-1',
      occurredAt: expect.any(String),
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
    const { root, feed, tick, publishAll } = harness();
    publishAll();
    const first = await read(root, `${PERSON}?limit=1`);
    expect(sessionsOf(first.body)).toEqual(['in-viewable']);
    const second = await read(
      root,
      `${PERSON}?after=${first.body.data.cursor}`,
    );
    expect(sessionsOf(second.body)).toEqual(['global']);
    tick();
    feed.publish({
      kind: 'turn.failed',
      sessionId: 'global',
      turnId: 'turn-2',
    });
    const third = await read(
      root,
      `${PERSON}?after=${second.body.data.cursor}`,
    );
    expect(third.body.data.milestones).toMatchObject([
      { kind: 'turn.failed', sessionId: 'global', turnId: 'turn-2' },
    ]);
    for (const [query, code] of [
      ['after=nonsense', 'milestone_cursor_invalid'],
      ['limit=0', 'milestone_limit_out_of_range'],
      ['limit=501', 'milestone_limit_out_of_range'],
      ['waitMs=50001', 'milestone_wait_out_of_range'],
    ] as const) {
      const refused = await read(root, `${PERSON}?${query}`);
      expect([query, refused.status, refused.body.code]).toEqual([
        query,
        400,
        code,
      ]);
    }
  });

  test('a poll that holds open answers when a readable turn finishes, not when a hidden one does', async () => {
    const { root, feed, tick } = harness();
    const waiting = read(root, `${PERSON}?waitMs=5000`);
    await new Promise((resolve) => setImmediate(resolve));
    tick();
    feed.publish({
      kind: 'turn.finished',
      sessionId: 'in-hidden',
      turnId: 't',
    });
    tick();
    feed.publish({ kind: 'turn.finished', sessionId: 'global', turnId: 't' });
    expect(sessionsOf((await waiting).body)).toEqual(['global']);
  });

  test('a reader that fell behind is told, with the earliest milestone it may still read', async () => {
    const { root, feed, tick } = harness({ capacity: 2 });
    const start = await read(root, PERSON);
    for (const sessionId of [
      'global',
      'in-hidden',
      'global',
      'in-hidden',
      'global',
    ]) {
      tick();
      feed.publish({
        kind: 'turn.finished',
        sessionId,
        turnId: `turn-${feed.epoch}-${Math.random()}`,
      });
    }
    const page = await read(root, `${PERSON}?after=${start.body.data.cursor}`);
    expect(sessionsOf(page.body)).toEqual(['global']);
    expect(page.body.data.missed).toEqual({
      reason: 'behind',
      earliestSeq: page.body.data.milestones[0].seq,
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

describe('an agent reads the milestones of the chats in its scope', () => {
  const publishWithHost = ({ feed, tick, publishAll }: Harness) => {
    publishAll();
    feed.publish({
      kind: 'turn.finished',
      sessionId: 'in-viewable-host',
      turnId: 'turn-1',
    });
    tick();
  };

  test('a caller in a Project receives a finished turn there, and none in another Project, the global space, a host Session or another person’s', async () => {
    const h = harness({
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
      agent: { sessionId: 'caller', assurance: 'bearer-exposed' },
    });
    publishWithHost(h);
    expect(sessionsOf((await read(h.root, AGENT)).body)).toEqual(['global']);
  });

  test('a bound operator caller keeps the operator’s reach, but never a host Session or another person’s', async () => {
    const h = harness({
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

describe('with the preview off the feed does not exist', () => {
  test('every leaf answers the typed 404 before reading the caller or the query', async () => {
    for (const internal of [undefined, 'caller-less'] as const) {
      const { root, preview, publishAll } = harness(
        internal ? { internal } : {},
      );
      publishAll();
      preview.on = false;
      for (const path of [
        PERSON,
        `${PERSON}?after=nonsense`,
        `${PERSON}?projectSlug=missing`,
        `${PERSON}/stream`,
        AGENT,
      ]) {
        const refused = await read(root, path);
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
    const { root, feed, tick, publishAll } = harness();
    publishAll();
    const response = await root.request(`${PERSON}/stream`);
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
    const resumed = await root.request(`${PERSON}/stream`, {
      headers: { 'Last-Event-ID': first[0]!.id! },
    });
    tick();
    feed.publish({ kind: 'turn.failed', sessionId: 'in-hidden', turnId: 't2' });
    tick();
    feed.publish({ kind: 'turn.failed', sessionId: 'global', turnId: 't2' });
    const next = await frames(resumed, (seen) => seen.length >= 2);
    expect(
      next.map((frame) => {
        const milestone = JSON.parse(frame.data!) as Milestone;
        return [milestone.kind, milestone.sessionId];
      }),
    ).toEqual([
      ['turn.finished', 'global'],
      ['turn.failed', 'global'],
    ]);
  });

  test('a reader that fell behind is written `missed` and the stream closes; its id resumes from the earliest milestone it may read', async () => {
    const { root, feed, tick } = harness({ capacity: 2 });
    const stale = (await read(root, PERSON)).body.data.cursor as string;
    for (const sessionId of ['global', 'in-hidden', 'in-hidden', 'global']) {
      tick();
      feed.publish({
        kind: 'turn.finished',
        sessionId,
        turnId: `turn-${Math.random()}`,
      });
    }
    // Reads to the end: the stream closed by itself.
    const closed = await frames(
      await root.request(`${PERSON}/stream?after=${stale}`),
    );
    expect(closed).toHaveLength(1);
    expect(closed[0]!.event).toBe('missed');
    expect(JSON.parse(closed[0]!.data!)).toEqual({
      reason: 'behind',
      earliestSeq: expect.any(Number),
    });
    expect(feed.activeReaders).toBe(0);
    const resumed = await frames(
      await root.request(`${PERSON}/stream`, {
        headers: { 'Last-Event-ID': closed[0]!.id! },
      }),
      (seen) => seen.length >= 1,
    );
    expect(resumed[0]!.event).toBe('milestone');
    expect((JSON.parse(resumed[0]!.data!) as Milestone).seq).toBe(
      JSON.parse(closed[0]!.data!).earliestSeq,
    );
  });

  test('turning the preview off ends an open stream at its next look', async () => {
    const { root, feed, preview, tick } = harness();
    const response = await root.request(`${PERSON}/stream`);
    await new Promise((resolve) => setImmediate(resolve));
    expect(feed.activeReaders).toBe(1);
    preview.on = false;
    tick();
    feed.publish({ kind: 'turn.finished', sessionId: 'global', turnId: 't' });
    expect(await frames(response)).toEqual([]);
    expect(feed.activeReaders).toBe(0);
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
    const { root, preview, publishAll } = harness();
    publishAll();
    const origin = await listen(root);
    const page = await readMilestones(origin, { limit: 1 });
    expect(page.milestones).toEqual([
      {
        seq: expect.any(Number),
        kind: 'turn.finished',
        sessionId: 'in-viewable',
        turnId: 'turn-1',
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
    preview.on = false;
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
    const { root, feed, tick } = harness({ capacity: 3 });
    const origin = await listen(root);
    const stale = (await readMilestones(origin)).cursor;
    for (const turnId of ['a', 'b', 'c', 'd', 'e']) {
      tick();
      feed.publish({ kind: 'turn.finished', sessionId: 'global', turnId });
    }
    const seen: string[] = [];
    const missed: unknown[] = [];
    const connection = streamMilestones(
      origin,
      { after: stale },
      {
        onMilestone: (milestone) => seen.push(milestone.turnId!),
        onMissed: (notice) => missed.push(notice),
      },
      { retryDelayMs: 5 },
    );
    closers.unshift(async () => {
      connection.close();
      await connection.completed;
    });
    await expect.poll(() => seen, { timeout: 10_000 }).toEqual(['c', 'd', 'e']);
    expect(missed).toEqual([
      { reason: 'behind', earliestSeq: expect.any(Number) },
    ]);
    tick();
    feed.publish({
      kind: 'person.needed',
      sessionId: 'global',
      requestId: 'r',
    });
    tick();
    feed.publish({
      kind: 'turn.finished',
      sessionId: 'in-hidden',
      turnId: 'h',
    });
    tick();
    feed.publish({ kind: 'turn.finished', sessionId: 'global', turnId: 'f' });
    await expect
      .poll(() => seen, { timeout: 10_000 })
      .toEqual(['c', 'd', 'e', undefined, 'f']);
  });

  test('streamMilestones stops, and reports why, when the preview is off or the host predates the feed', async () => {
    const { root, preview } = harness();
    preview.on = false;
    const reasons: unknown[] = [];
    for (const origin of [await listen(root), await listen(new Hono())]) {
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
