/**
 * #5869: a held automation chat's own Agent starts no work outside its chat
 * and delegates (`add_job`, `update_job`, `enable_job`, `run_job` and
 * `run_independent_review`). A job with no target starts a new Session on each run, and
 * a targeted job runs in the conversation it names, so adding, editing,
 * enabling or running one is refused unless every run lands in the caller's
 * own chat. A person, Station's own server code, and an ordinary chat's
 * Agent keep the routes as before. The rule is the same helper the runtime
 * passes these routes (`automationChatCallerStartsOutside`) over the real
 * hold reader; the runtime composition is not composed here.
 */
import { AUTOMATION_CHAT_HELD_CODE } from '@kontourai/station-contracts/automation';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import {
  bindStationControlRequestAuthority,
  type StationControlRequestAuthority,
} from '../../../security/station-control-request-authority.js';
import { createAutomationChatHold } from '../../../services/automation/automation-chat-hold.js';
import type { StationControlCaller } from '../../../tools/station-control-shared.js';
import {
  automationChatCallerStartsOutside,
  automationChatHeldStartRefusal,
} from '../../automation-chat-held-refusal.js';
import { createReviewEvidenceRoutes } from '../../evidence/reviews.js';
import { createSchedulerRoutes } from '../scheduler.js';

/** `held` runs a rule's Task; `other` is an ordinary chat. */
const SESSIONS: Record<string, string> = {
  'rule-session': 'held',
  'other-session': 'other',
};
const hold = createAutomationChatHold({
  conversationForSession: (id) =>
    SESSIONS[id] ? { conversationId: SESSIONS[id] } : undefined,
  conversationSessions: (id) =>
    Object.entries(SESSIONS)
      .filter(([, conversation]) => conversation === id)
      .map(([sessionId]) => ({ sessionId })),
  ruleStartFor: (id) =>
    id === 'rule-session' ? { taskId: 'rule-task' } : undefined,
});
/** The operator's own bound Agent: the scope rule admits it everywhere. */
const agent = (sessionId: string, conversationId: string) =>
  ({
    kind: 'caller',
    boundOperator: true,
    caller: {
      sessionId,
      conversationId,
      assurance: 'bound',
      principal: {
        id: 'local-operator',
        source: 'session-owner',
        elevationEligible: true,
      },
    } satisfies StationControlCaller,
  }) satisfies StationControlRequestAuthority;

const JOBS = [
  { name: 'untargeted', cron: '0 9 * * *', prompt: 'p', agent: 'station' },
  {
    name: 'into-held',
    cron: '0 9 * * *',
    prompt: 'p',
    agent: 'station',
    target: { kind: 'conversation', conversationId: 'held' },
  },
  {
    name: 'into-other',
    cron: '0 9 * * *',
    prompt: 'p',
    agent: 'station',
    target: { kind: 'conversation', conversationId: 'other' },
  },
];

function app(authority: StationControlRequestAuthority | undefined) {
  const service = {
    listJobs: vi.fn(async () => JOBS),
    createJob: vi.fn(async (opts: { name?: string }) => ({
      output: 'created',
      name: opts.name ?? 'derived',
    })),
    editJob: vi.fn(async () => 'updated'),
    runJob: vi.fn(async () => ({ outcome: 'completed', message: 'started' })),
    enableJob: vi.fn(async () => undefined),
  };
  const routes = createSchedulerRoutes(
    service as never,
    { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } as never,
    {
      admitAutomationTarget: () => ({
        ok: true,
        createdBy: { userId: 'local-operator' } as never,
      }),
      admitAutomationJob: () => ({ ok: true }),
      heldCallerStartsOutside: (c, target) =>
        automationChatCallerStartsOutside(hold, c.req.raw, target),
      heldStartRefusal: automationChatHeldStartRefusal,
    },
  );
  const host = new Hono();
  host.use('*', async (c, next) => {
    if (authority) bindStationControlRequestAuthority(c.req.raw, authority);
    await next();
  });
  host.route('/', routes);
  const send = (method: string, path: string, body?: unknown) =>
    host.request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return {
    service,
    add: (target?: unknown) =>
      send('POST', '/jobs', {
        name: 'new-job',
        prompt: 'Check',
        cron: '0 9 * * *',
        ...(target === undefined ? {} : { target }),
      }),
    edit: (name: string, body: Record<string, unknown> = { prompt: 'New' }) =>
      send('PUT', `/jobs/${name}`, body),
    run: (name: string) => send('POST', `/jobs/${name}/run`, {}),
    enable: (name: string) => send('PUT', `/jobs/${name}/enable`),
  };
}

const intoOwn = { kind: 'conversation', conversationId: 'held' };
const intoOther = { kind: 'conversation', conversationId: 'other' };

async function expectHeld(response: Response) {
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({
    success: false,
    code: AUTOMATION_CHAT_HELD_CODE,
  });
}

describe('scheduler routes and a held automation chat’s Agent (#5869)', () => {
  test('add_job: no job whose runs start outside its chat; one into its own chat is admitted', async () => {
    const h = app(agent('rule-session', 'held'));
    await expectHeld(await h.add());
    await expectHeld(await h.add(intoOther));
    await expectHeld(await h.add({ kind: 'dedicated', agent: 'station' }));
    expect(h.service.createJob).not.toHaveBeenCalled();
    expect((await h.add(intoOwn)).status).toBe(200);
    expect(h.service.createJob).toHaveBeenCalledOnce();
  });

  test('update_job: no edit leaves a job running outside its chat', async () => {
    const h = app(agent('rule-session', 'held'));
    await expectHeld(await h.edit('untargeted'));
    await expectHeld(await h.edit('into-other'));
    await expectHeld(await h.edit('into-held', { target: intoOther }));
    await expectHeld(await h.edit('into-held', { target: null }));
    expect(h.service.editJob).not.toHaveBeenCalled();
    expect((await h.edit('into-held')).status).toBe(200);
    expect((await h.edit('untargeted', { target: intoOwn })).status).toBe(200);
  });

  test('run_job and enable_job: only a job that runs in its own chat', async () => {
    const h = app(agent('rule-session', 'held'));
    for (const name of ['untargeted', 'into-other']) {
      await expectHeld(await h.run(name));
      await expectHeld(await h.enable(name));
    }
    expect(h.service.runJob).not.toHaveBeenCalled();
    expect(h.service.enableJob).not.toHaveBeenCalled();
    expect((await h.run('into-held')).status).toBe(200);
    expect((await h.enable('into-held')).status).toBe(200);
  });

  test.each([
    ['an ordinary chat’s Agent', agent('other-session', 'other')],
    ['a person in the app', undefined],
    ['Station’s own server code', { kind: 'server' } as const],
  ])('%s is not refused', async (_name, authority) => {
    const h = app(authority);
    expect((await h.add()).status).toBe(200);
    expect((await h.edit('untargeted')).status).toBe(200);
    expect((await h.run('untargeted')).status).toBe(200);
    expect((await h.enable('untargeted')).status).toBe(200);
  });
});

describe('run_independent_review and a held automation chat’s Agent (#5869)', () => {
  const review = {
    requestId: 'request-1',
    mode: 'initial',
    target: {
      kind: 'git-range',
      projectSlug: 'station',
      baseRevision: 'origin/main',
      headRevision: 'HEAD',
    },
    implementerAgentSlug: 'terra',
    reviewers: [
      {
        reviewerId: 'reviewer-1',
        executorAgentSlug: 'reviewer-agent',
        lens: { id: 'failure-totality', instructions: 'Review outcomes.' },
      },
    ],
  };
  function reviewApp(authority: StationControlRequestAuthority | undefined) {
    const run = vi.fn(async () => ({ state: 'running' }));
    const host = new Hono();
    host.use('*', async (c, next) => {
      if (authority) bindStationControlRequestAuthority(c.req.raw, authority);
      await next();
    });
    host.route(
      '/api/projects/:slug/reviews',
      createReviewEvidenceRoutes({ run } as never, {
        getOwner: () => ({ ownerUserId: 'local-operator' }),
        getTenantExecutionContext: () => undefined,
        reportError: vi.fn(),
        heldCallerStartsOutside: (c) =>
          automationChatCallerStartsOutside(hold, c.req.raw, undefined),
        heldStartRefusal: automationChatHeldStartRefusal,
      }),
    );
    const start = () =>
      host.request('/api/projects/station/reviews', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(review),
      });
    return { run, start };
  }

  test('a held chat’s Agent starts no reviewer Sessions; other callers do', async () => {
    const held = reviewApp(agent('rule-session', 'held'));
    await expectHeld(await held.start());
    expect(held.run).not.toHaveBeenCalled();
    for (const authority of [
      agent('other-session', 'other'),
      undefined,
      { kind: 'server' } as const,
    ]) {
      const h = reviewApp(authority);
      expect((await h.start()).status).toBe(202);
      expect(h.run).toHaveBeenCalledOnce();
    }
  });
});
