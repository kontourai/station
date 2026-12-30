import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  Notification,
  NotificationEnvelopeV1,
} from '@kontourai/station-contracts/notification';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import {
  parseHostedTenantRegistry,
  sessionReadAuthorityFromRequest,
  tenantId,
} from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { memberApprovalGuard } from '../../../runtime/bootstrap/agent-audience-gate.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import {
  ApprovalInboxNotificationProvider,
  wireApprovalInboxNotifications,
} from '../../../services/approvals/approval-inbox.js';
import { ApprovalRegistry } from '../../../services/approvals/approval-registry.js';

vi.mock('../../../telemetry/metrics.js', () => ({
  notificationOps: { add: vi.fn() },
  jsonFileStoreWriteBytes: { record: vi.fn() },
  approvalDuration: { record: vi.fn() },
  approvalInboxOps: { add: vi.fn() },
  approvalOps: { add: vi.fn() },
}));

const { createNotificationRoutes } = await import('../notifications.js');
const { NotificationService } = await import(
  '../../../services/notifications/notification-service.js'
);
const { EventBus } = await import(
  '../../../services/orchestration/event-bus.js'
);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const hostedRegistry = parseHostedTenantRegistry({
  schemaVersion: 1,
  tenants: [
    { id: 'alpha', authority: 'alpha.example.test' },
    { id: 'bravo', authority: 'bravo.example.test' },
  ],
});

function hostedAuthority(tenant: 'alpha' | 'bravo') {
  return sessionReadAuthorityFromRequest(
    `${tenant}-user`,
    { tenantId: tenantId(tenant) },
    hostedRegistry,
  );
}

describe('Notification Routes', () => {
  let dir: string;
  let svc: InstanceType<typeof NotificationService>;
  let app: ReturnType<typeof createNotificationRoutes>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'notif-routes-test-'));
    svc = new NotificationService(new EventBus(), dir, 999_999);
    app = createNotificationRoutes(svc);
  });

  afterEach(async () => {
    await svc.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });

  test('GET / returns empty list', async () => {
    const body = await json(await app.request('/'));
    expect(body.success).toBe(true);
    expect(body.data).toEqual([]);
  });

  test('the owner feed and mutations exclude a principal audience', async () => {
    const owner = await svc.schedule('provider', {
      category: 'test',
      title: 'owner notification',
    });
    const privateRow = await svc.schedule('provider', {
      category: 'test',
      title: 'private notification',
    });
    const path = join(dir, 'notifications.json');
    const rows = JSON.parse(readFileSync(path, 'utf8'));
    rows.find((row: { id: string }) => row.id === privateRow.id).metadata = {
      envelope: { audience: { kind: 'principal', principalId: 'member-a' } },
    };
    writeFileSync(path, JSON.stringify(rows));
    const body = await json(await app.request('/'));
    expect(body.data.map((row: { id: string }) => row.id)).toEqual([owner.id]);
    expect(
      (await app.request(`/${privateRow.id}`, { method: 'DELETE' })).status,
    ).toBe(404);
  });

  test('POST / schedules a notification', async () => {
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Test', body: 'Hello', category: 'test' }),
    });
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body.success).toBe(true);
    expect(body.data.title).toBe('Test');
  });

  test.each([
    [
      'a forged envelope',
      {
        metadata: {
          envelope: {
            v: 1,
            source: { kind: 'agent', sessionId: 'victim', assurance: 'bound' },
            audience: { kind: 'owner' },
            urgency: 'attention',
            interrupt: 'default',
          },
        },
      },
    ],
    ['an agent-* category', { category: 'agent-attention' }],
  ])(
    'POST / refuses %s with 400 and stores nothing (#2583)',
    async (_label, extra) => {
      const res = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Forged', category: 'test', ...extra }),
      });
      expect(res.status).toBe(400);
      expect(await svc.list()).toEqual([]);
    },
  );

  function post(body: Record<string, unknown>) {
    return app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  test('POST / cannot relabel a scheduler record: a foreign source is refused and the record is untouched (#2597)', async () => {
    const original = await svc.schedule('scheduler', {
      title: 'Job failed',
      category: 'job-failure',
      dedupeTag: 'scheduler:fail:nightly:1',
      metadata: { link: '/schedule?job=nightly' },
    });
    const res = await post({
      title: 'Click me',
      category: 'job-failure',
      source: 'scheduler',
      dedupeTag: 'scheduler:fail:nightly:1',
      metadata: { link: 'https://evil.example' },
    });
    expect(res.status).toBe(400);
    expect(await svc.list()).toEqual([original]);
  });

  test('POST / records every request as source api, accepting the SDK label (#2597)', async () => {
    const res = await post({
      title: 'From SDK',
      category: 'test',
      source: 'sdk',
    });
    expect(res.status).toBe(201);
    expect((await json(res)).data.source).toBe('api');
  });

  test('POST / with an internal tag is namespaced: the scheduler record is untouched (#2597)', async () => {
    const original = await svc.schedule('scheduler', {
      title: 'Job failed',
      category: 'job-failure',
      dedupeTag: 'scheduler:fail:nightly:1',
    });
    const res = await post({
      title: 'Click me',
      category: 'job-failure',
      dedupeTag: 'scheduler:fail:nightly:1',
    });
    expect(res.status).toBe(201);
    expect((await json(res)).data.metadata.dedupeTag).toBe(
      'api:scheduler:fail:nightly:1',
    );
    expect((await svc.list()).find((n) => n.id === original.id)).toEqual(
      original,
    );
  });

  test('Inbox completion no-ops when the displayed notification was replaced', async () => {
    const original = await svc.schedule('scheduler', {
      category: 'job-failure',
      title: 'First run failed',
      dedupeTag: 'scheduler:failure:report',
    });
    const {
      data: [row],
    } = await json(await app.request('/?inbox=1'));
    expect(row.completionRevision).toBeGreaterThan(0);
    const replacement = await svc.schedule('scheduler', {
      category: 'job-failure',
      title: 'Second run failed',
      dedupeTag: 'scheduler:failure:report',
    });
    expect(replacement.id).toBe(original.id);
    const complete = (revision: number) =>
      app.request(`/activity/${row.id}?revision=${revision}`, {
        method: 'DELETE',
      });
    expect(await json(await complete(row.completionRevision))).toMatchObject({
      data: { saved: false },
    });
    const {
      data: [current],
    } = await json(await app.request('/?inbox=1'));
    expect(current.status).toBe('delivered');
    expect(
      await json(await complete(current.completionRevision)),
    ).toMatchObject({ data: { saved: true } });
    expect((await svc.get(original.id))?.status).toBe('dismissed');
  });

  test.each([
    ['scheduler', 'scheduler:heartbeat-stale'],
    ['approval-inbox', 'approval:req-1'],
    ['device-pairing', 'device-pairing:r1'],
  ])(
    'a REST squat of a %s tag does not block that producer (#2597)',
    async (source, tag) => {
      expect(
        (await post({ title: 'Squat', category: 'test', dedupeTag: tag }))
          .status,
      ).toBe(201);
      const internal = await svc.schedule(source, {
        title: 'Internal',
        category: 'test',
        dedupeTag: tag,
      });
      expect(internal).toMatchObject({ source, status: 'delivered' });
      // And the producer's own dedupe still works afterwards.
      const again = await svc.schedule(source, {
        title: 'Internal 2',
        category: 'test',
        dedupeTag: tag,
      });
      expect(again).toMatchObject({ id: internal.id, title: 'Internal 2' });
    },
  );

  test('POST / with an agent: tag is namespaced and cannot squat the agent key (#2597)', async () => {
    const res = await post({
      title: 'Squat',
      category: 'test',
      dedupeTag: 'agent:victim-root:build',
    });
    expect(res.status).toBe(201);
    expect((await json(res)).data.metadata.dedupeTag).toBe(
      'api:agent:victim-root:build',
    );
  });

  test('hosted POST / namespaces REST dedupe tags by tenant', async () => {
    const hostedApp = createNotificationRoutes(svc, {
      readAuthorityForRequest: (request) =>
        hostedAuthority(
          request.headers.get('x-test-tenant') as 'alpha' | 'bravo',
        ),
      canReadSession: (sessionId, authority) =>
        sessionId === `${authority.tenantExecutionContext?.tenantId}-session`,
    });
    const postAs = (tenant: 'alpha' | 'bravo', title: string) =>
      hostedApp.request('/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-tenant': tenant,
        },
        body: JSON.stringify({
          title,
          category: 'test',
          dedupeTag: 'x',
          metadata: { sessionId: `${tenant}-session` },
        }),
      });
    const alpha = await json(await postAs('alpha', 'Alpha'));
    const bravo = await json(await postAs('bravo', 'Bravo'));
    const alphaAgain = await json(await postAs('alpha', 'Alpha 2'));

    expect(alpha.data.metadata.dedupeTag).toBe('api:alpha:x');
    expect(bravo.data.metadata.dedupeTag).toBe('api:bravo:x');
    expect(bravo.data.id).not.toBe(alpha.data.id);
    expect(alphaAgain.data).toMatchObject({
      id: alpha.data.id,
      title: 'Alpha 2',
    });
    expect((await svc.list()).find((n) => n.id === bravo.data.id)?.title).toBe(
      'Bravo',
    );
  });

  test('POST / same-tag dedupe still works for REST callers (#2597)', async () => {
    const first = await json(
      await post({ title: 'v1', category: 'test', dedupeTag: 'mine' }),
    );
    const second = await json(
      await post({ title: 'v2', category: 'test', dedupeTag: 'mine' }),
    );
    expect(second.data).toMatchObject({ id: first.data.id, title: 'v2' });
    expect(await svc.list()).toHaveLength(1);
  });

  test('POST / refuses the card mark with 400 and stores nothing (#2589)', async () => {
    // Card-alerted shape: were it stored, the phone would skip its alert.
    const res = await post({
      title: 'Silenced',
      category: 'turn-completed',
      metadata: {
        sessionId: 's1',
        sessionKind: 'runtime',
        onActivityCard: true,
      },
    });
    expect(res.status).toBe(400);
    expect((await json(res)).error).toMatch(/metadata\.onActivityCard/);
    expect(await svc.list()).toEqual([]);
  });

  test('POST / refuses a dedupe tag smuggled in metadata (#2597)', async () => {
    const res = await post({
      title: 'Squat',
      category: 'test',
      metadata: { dedupeTag: 'scheduler:heartbeat-stale' },
    });
    expect(res.status).toBe(400);
    expect(await svc.list()).toEqual([]);
  });

  test('Inbox completion and member snooze leave a live approval for the operator to resolve with request origin (#3830)', async () => {
    const eventBus = new EventBus();
    await svc.shutdown();
    svc = new NotificationService(eventBus, dir, 999_999);
    const approvalRegistry = new ApprovalRegistry(
      {
        debug: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
      },
      { eventBus },
    );
    const provider = new ApprovalInboxNotificationProvider({
      approvalRegistry,
      orchestrationService: {
        dispatch: vi.fn(),
        readRequestOutcome: vi.fn(() => ({ state: 'undetermined' })),
        resolveSessionProjectSlug: vi.fn(() => undefined),
      } as any,
    });
    svc.addProvider(provider);
    wireApprovalInboxNotifications(eventBus, provider, svc, {
      debug: vi.fn(),
      warn: vi.fn(),
    });
    await svc.start();

    const resolutions: Array<Record<string, unknown> | undefined> = [];
    eventBus.subscribe((event) => {
      if (event.event === 'approval:resolved') resolutions.push(event.data);
    });
    const pending = approvalRegistry.register('approval-route-origin', {
      metadata: {
        agentName: 'Workspace Agent',
        conversationId: 'conversation:approval-origin',
        source: 'runtime',
        title: 'fs.read',
        toolName: 'fs.read',
      },
    });
    await svc.drainAsyncDispatch();
    const [notification] = await svc.list();

    const inbox = await json(
      await createNotificationRoutes(svc).request('/?inbox=1'),
    );
    expect(inbox.data).toHaveLength(1);
    expect(inbox.data[0]).not.toHaveProperty('completionRevision');
    const completion = await createNotificationRoutes(svc).request(
      `/activity/${notification.id}?revision=1`,
      { method: 'DELETE' },
    );
    expect(completion.status).toBe(200);
    expect(await json(completion)).toEqual({
      success: true,
      data: { saved: false },
    });
    const member = createNotificationRoutes(svc, {
      approvalAnswerGuard: (c) =>
        memberApprovalGuard(
          { caller: async () => ({ kind: 'member', admissions: () => [] }) },
          c,
          provider.isLiveApproval.bind(provider),
        ),
    });
    const refused = await member.request(
      `/${notification.id}/snooze`,
      snoozeRequest(),
    );
    expect(refused.status).toBe(403);
    expect((await json(refused)).code).toBe('member_agent_turns_unavailable');
    expect(await svc.get(notification.id)).toEqual(notification);
    expect(approvalRegistry.has('approval-route-origin')).toBe(true);
    expect(resolutions).toHaveLength(0);

    const inner = createNotificationRoutes(svc);
    const app = new Hono();
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        credential: 'device-credential',
        authority: 'device-credential',
        deviceId: 'authenticated-device-42',
        source: 'bearer',
      });
      await next();
    });
    app.route('/', inner);

    // A chat with somebody else's part: the card says why, and stays open.
    let approvesNothing = true;
    approvalRegistry.setHostedAuthorization({
      isHosted: () => false,
      resolveSessionTenant: () => undefined,
      canReadSession: () => true,
      approvesNothing: () => approvesNothing,
    });
    const theirs = await app.request(`/${notification.id}/action/accept`, {
      method: 'POST',
    });
    expect(theirs.status).toBe(403);
    expect(await json(theirs)).toEqual({
      success: false,
      code: 'chat-part-somebody-elses',
      error:
        'Somebody else started all or part of this chat, so this request can’t be approved. You can still deny it.',
    });
    expect(approvalRegistry.has('approval-route-origin')).toBe(true);
    expect(resolutions).toHaveLength(0);
    approvesNothing = false;

    const response = await app.request(`/${notification.id}/action/accept`, {
      method: 'POST',
      headers: { 'X-Station-Client-Origin': '1;mobile;1.2.3' },
    });

    expect(response.status).toBe(200);
    await expect(pending).resolves.toBe(true);
    expect(resolutions).toEqual([
      expect.objectContaining({
        approvalId: 'approval-route-origin',
        clientOrigin: {
          version: 1,
          // A device without owner standing answers with a narrowed standing.
          actor: {
            kind: 'device',
            deviceId: 'authenticated-device-42',
            standing: 'narrowed',
          },
          reported: { version: 1, surface: 'mobile', build: '1.2.3' },
        },
      }),
    ]);
  });

  test.each([
    [
      'schedule',
      (_id: string): string => '/',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Awaited', category: 'test' }),
      },
    ],
    [
      'activity deletion',
      (_id: string): string => '/activity',
      { method: 'DELETE' },
    ],
    [
      'notification deletion',
      (id: string): string => `/${id}`,
      { method: 'DELETE' },
    ],
    [
      'action',
      (id: string): string => `/${id}/action/default`,
      { method: 'POST' },
    ],
    ['snooze', (id: string): string => `/${id}/snooze`, snoozeRequest],
    ['clear all', (_id: string): string => '/', { method: 'DELETE' }],
  ] as const)(
    'request %s awaits the durable mutation before responding',
    async (_name, pathFor, request) => {
      const existing = await svc.schedule('test', {
        title: 'Existing',
        category: 'test',
      });
      const entered = deferred();
      const release = deferred();
      const contended = new NotificationService(new EventBus(), dir, 999_999, {
        acquireMutationLock: async () => {
          entered.resolve();
          await release.promise;
          return () => {};
        },
      });
      const contendedApp = createNotificationRoutes(contended);

      let settled = false;
      const response = Promise.resolve(
        contendedApp.request(
          pathFor(existing.id),
          typeof request === 'function' ? request() : request,
        ),
      ).then((result) => {
        settled = true;
        return result;
      });
      await entered.promise;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(settled).toBe(false);
      release.resolve();
      expect((await response).status).toBeLessThan(400);
    },
  );

  test('DELETE /:id reads current state without cloning unrelated notifications', async () => {
    const unrelated = await svc.schedule('test', {
      title: 'Unrelated',
      category: 'test',
    });
    const n = await svc.schedule('test', {
      title: 'X',
      body: '',
      category: 'c',
    });
    const clone = vi.spyOn(globalThis, 'structuredClone');
    try {
      const body = await json(
        await app.request(`/${n.id}`, { method: 'DELETE' }),
      );
      expect(body.success).toBe(true);
      expect(clone).toHaveBeenCalledWith(expect.objectContaining({ id: n.id }));
      expect(clone).not.toHaveBeenCalledWith(
        expect.objectContaining({ id: unrelated.id }),
      );
      expect((await svc.list()).find((row) => row.id === n.id)?.status).toBe(
        'dismissed',
      );

      const writer = new NotificationService(new EventBus(), dir, 999_999);
      try {
        const later = await writer.schedule('test', {
          title: 'Written by another service',
          category: 'test',
        });
        clone.mockClear();
        expect(
          (await app.request(`/${later.id}`, { method: 'DELETE' })).status,
        ).toBe(200);
        expect(clone).toHaveBeenCalledWith(
          expect.objectContaining({ id: later.id }),
        );
        expect(clone).not.toHaveBeenCalledWith(
          expect.objectContaining({ id: unrelated.id }),
        );
        expect(
          (await writer.list()).find((row) => row.id === later.id)?.status,
        ).toBe('dismissed');
      } finally {
        await writer.shutdown();
      }
    } finally {
      clone.mockRestore();
    }
  });

  test('competing actions, dismissal and snooze report a dispatching provider operation truthfully', async () => {
    const enteredProvider = deferred();
    const releaseProvider = deferred();
    const handleDismiss = vi.fn();
    svc.addProvider({
      id: 'provider',
      displayName: 'Provider',
      categories: ['test'],
      handleAction: async () => {
        enteredProvider.resolve();
        await releaseProvider.promise;
      },
      handleDismiss,
    } as any);
    const notification = await svc.schedule('provider', {
      title: 'Action in flight',
      body: '',
      category: 'test',
    });

    const firstAction = app.request(`/${notification.id}/action/allow`, {
      method: 'POST',
    });
    await enteredProvider.promise;

    const ordinary = await svc.schedule('provider', {
      title: 'Ordinary activity',
      body: '',
      category: 'test',
    });
    const clearActivity = await app.request('/activity', { method: 'DELETE' });
    expect(clearActivity.status).toBe(409);
    const clearAll = await app.request('/', { method: 'DELETE' });
    expect(clearAll.status).toBe(409);
    expect(handleDismiss).not.toHaveBeenCalled();
    expect((await svc.list()).map((candidate) => candidate.id)).toEqual([
      notification.id,
      ordinary.id,
    ]);

    const dismiss = await app.request(`/${notification.id}`, {
      method: 'DELETE',
    });
    expect(dismiss.status).toBe(409);
    expect(await json(dismiss)).toEqual({
      success: false,
      error: 'Notification action is in progress',
    });
    const secondAction = await app.request(`/${notification.id}/action/again`, {
      method: 'POST',
    });
    expect(secondAction.status).toBe(409);

    const snooze = await app.request(
      `/${notification.id}/snooze`,
      snoozeRequest(),
    );
    releaseProvider.resolve();
    expect((await firstAction).status).toBe(200);
    expect(snooze.status).toBe(409);
  });

  test('action route reports a lost reservation after a dismissal wins before dispatch', async () => {
    const enteredDispatch = deferred();
    const releaseDispatch = deferred();
    const handleAction = vi.fn();
    svc = new NotificationService(new EventBus(), dir, 999_999, {
      beforeActionDispatch: async () => {
        enteredDispatch.resolve();
        await releaseDispatch.promise;
      },
    });
    app = createNotificationRoutes(svc);
    svc.addProvider({
      id: 'provider',
      displayName: 'Provider',
      categories: ['test'],
      handleAction,
    } as any);
    const notification = await svc.schedule('provider', {
      title: 'Dismiss wins',
      body: '',
      category: 'test',
    });

    const action = app.request(`/${notification.id}/action/allow`, {
      method: 'POST',
    });
    await enteredDispatch.promise;

    expect(
      (await app.request(`/${notification.id}`, { method: 'DELETE' })).status,
    ).toBe(200);
    releaseDispatch.resolve();
    expect((await action).status).toBe(409);
    expect(handleAction).not.toHaveBeenCalled();
    expect(await svc.list()).toEqual([
      expect.objectContaining({ id: notification.id, status: 'dismissed' }),
    ]);
  });

  test('action route reports not found when clear-all removes a reserved action', async () => {
    const enteredDispatch = deferred();
    const releaseDispatch = deferred();
    const handleAction = vi.fn();
    svc = new NotificationService(new EventBus(), dir, 999_999, {
      beforeActionDispatch: async () => {
        enteredDispatch.resolve();
        await releaseDispatch.promise;
      },
    });
    app = createNotificationRoutes(svc);
    svc.addProvider({
      id: 'provider',
      displayName: 'Provider',
      categories: ['test'],
      handleAction,
    } as any);
    const notification = await svc.schedule('provider', {
      title: 'Removal wins',
      body: '',
      category: 'test',
    });

    const action = app.request(`/${notification.id}/action/allow`, {
      method: 'POST',
    });
    await enteredDispatch.promise;

    expect((await app.request('/', { method: 'DELETE' })).status).toBe(200);
    releaseDispatch.resolve();
    expect((await action).status).toBe(404);
    expect(handleAction).not.toHaveBeenCalled();
    expect(await svc.list()).toEqual([]);
  });

  test('DELETE /activity clears activity while preserving active approvals', async () => {
    const approval = await svc.schedule('approval-inbox', {
      title: 'Approval needed',
      body: '',
      category: 'approval-request',
    });
    await svc.schedule('test', { title: 'A', body: '', category: 'c' });
    const body = await json(
      await app.request('/activity', { method: 'DELETE' }),
    );
    expect(body.success).toBe(true);
    expect(body.data).toEqual({ clearedCount: 1 });
    expect(await svc.list()).toEqual([
      expect.objectContaining({ id: approval.id }),
    ]);
  });

  test('DELETE / retains the public clear-all behavior', async () => {
    await svc.schedule('approval-inbox', {
      title: 'Approval needed',
      body: '',
      category: 'approval-request',
    });
    await svc.schedule('test', { title: 'A', body: '', category: 'c' });

    const body = await json(await app.request('/', { method: 'DELETE' }));

    expect(body.success).toBe(true);
    expect(await svc.list()).toHaveLength(0);
  });

  test('GET /providers returns provider list', async () => {
    const body = await json(await app.request('/providers'));
    expect(body.success).toBe(true);
    expect(body.data).toEqual([]);
  });

  function snoozeRequest(until = new Date(Date.now() + 60_000).toISOString()) {
    return {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ until }),
    };
  }

  test('POST /:id/snooze persists a live notification across restart', async () => {
    const n = await svc.schedule('test', {
      title: 'X',
      body: '',
      category: 'c',
    });
    const future = new Date(Date.now() + 60_000).toISOString();
    const response = await app.request(
      `/${n.id}/snooze`,
      snoozeRequest(future),
    );
    expect(response.status).toBe(200);
    await svc.shutdown();
    svc = new NotificationService(new EventBus(), dir, 999_999);
    await svc.start();
    expect(await svc.get(n.id)).toMatchObject({
      status: 'pending',
      scheduledAt: future,
      deliveredAt: null,
    });
  });

  test.each(['dismissed', 'expired', 'actioned'] as const)(
    'a late snooze leaves the notification %s',
    async (status) => {
      const n = await svc.schedule('test', {
        title: 'Review',
        category: 'test',
      });
      if (status === 'actioned') {
        expect(
          (await app.request(`/${n.id}/action/allow`, { method: 'POST' }))
            .status,
        ).toBe(200);
      } else if (status === 'dismissed') await svc.dismiss(n.id);
      else await svc.markStatus(n.id, status);
      const settled = await svc.get(n.id);
      expect(settled?.status).toBe(status);
      const result = await app.request(`/${n.id}/snooze`, snoozeRequest());
      expect(await svc.get(n.id)).toEqual(settled);
      expect(result.status).toBe(409);
    },
  );

  test.each(['not-a-date', '2000-01-01T00:00:00.000Z'])(
    'snooze rejects %s without changing delivery',
    async (until) => {
      const n = await svc.schedule('test', {
        title: 'Review',
        category: 'test',
      });
      const response = await app.request(
        `/${n.id}/snooze`,
        snoozeRequest(until),
      );
      expect(response.status).toBe(400);
      expect(await svc.get(n.id)).toEqual(n);
    },
  );

  describe('POST /:id/read (#2587)', () => {
    const CLIENT_SESSION = '3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b';
    const envelope = {
      v: 1,
      source: {
        kind: 'agent',
        sessionId: 'session-1',
        agent: 'builder',
        assurance: 'bound',
      },
      audience: { kind: 'session-readers', sessionId: 'session-1' },
      urgency: 'done',
      interrupt: 'default',
    } satisfies NotificationEnvelopeV1;

    function withDevice(deviceId: string) {
      const outer = new Hono();
      outer.use('*', async (c, next) => {
        setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
          credential: 'device-credential',
          authority: 'device-credential',
          deviceId,
          source: 'bearer',
        });
        await next();
      });
      outer.route('/', createNotificationRoutes(svc));
      return outer;
    }

    async function readMarker(id: string) {
      const stored = (await svc.list()).find((n) => n.id === id);
      return (stored?.metadata?.envelope ?? {}) as {
        readAt?: string;
        readBy?: string;
      };
    }

    test('records the local client session as the reader, ignoring a body claim', async () => {
      const n = (
        await svc.scheduleEnveloped(
          'agent',
          { title: 'Tests pass', category: 'agent-done' },
          envelope,
        )
      ).notification;
      const res = await app.request(`/${n.id}/read`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Station-Client-Session': CLIENT_SESSION.toUpperCase(),
        },
        body: JSON.stringify({ surfaceId: 'device:someone-else' }),
      });
      expect(res.status).toBe(200);
      expect((await json(res)).data).toEqual({ outcome: 'read' });
      expect((await readMarker(n.id)).readBy).toBe(`local:${CLIENT_SESSION}`);
    });

    test('a paired device reads as device:<id> from its verified credential', async () => {
      const n = (
        await svc.scheduleEnveloped(
          'agent',
          { title: 'Tests pass', category: 'agent-done' },
          envelope,
        )
      ).notification;
      const res = await withDevice('device-7').request(`/${n.id}/read`, {
        method: 'POST',
        headers: { 'X-Station-Client-Session': CLIENT_SESSION },
      });
      expect(res.status).toBe(200);
      expect((await readMarker(n.id)).readBy).toBe('device:device-7');
    });

    test('refuses a caller that names no surface, and records nothing', async () => {
      const n = (
        await svc.scheduleEnveloped(
          'agent',
          { title: 'Tests pass', category: 'agent-done' },
          envelope,
        )
      ).notification;
      for (const headers of [
        {},
        { 'X-Station-Client-Session': 'not-a-uuid' },
      ] as Record<string, string>[]) {
        const res = await app.request(`/${n.id}/read`, {
          method: 'POST',
          headers,
        });
        expect(res.status).toBe(400);
      }
      expect((await readMarker(n.id)).readAt).toBeUndefined();
    });

    test('reports first-reader-wins and legacy records truthfully', async () => {
      const n = (
        await svc.scheduleEnveloped(
          'agent',
          { title: 'Tests pass', category: 'agent-done' },
          envelope,
        )
      ).notification;
      const headers = { 'X-Station-Client-Session': CLIENT_SESSION };
      await app.request(`/${n.id}/read`, { method: 'POST', headers });
      const second = await withDevice('device-7').request(`/${n.id}/read`, {
        method: 'POST',
      });
      expect((await json(second)).data).toEqual({ outcome: 'already-read' });
      expect((await readMarker(n.id)).readBy).toBe(`local:${CLIENT_SESSION}`);

      const legacy = await svc.schedule('test', { title: 'X', category: 'c' });
      const legacyRes = await app.request(`/${legacy.id}/read`, {
        method: 'POST',
        headers,
      });
      expect((await json(legacyRes)).data).toEqual({ outcome: 'no-envelope' });

      expect(
        (await app.request('/missing/read', { method: 'POST', headers }))
          .status,
      ).toBe(404);

      const pending = (
        await svc.scheduleEnveloped(
          'agent',
          {
            title: 'Later',
            category: 'agent-done',
            scheduledAt: new Date(Date.now() + 60_000).toISOString(),
          },
          envelope,
        )
      ).notification;
      const pendingRes = await app.request(`/${pending.id}/read`, {
        method: 'POST',
        headers,
      });
      expect((await json(pendingRes)).data).toEqual({
        outcome: 'not-delivered',
      });
    });

    test("a hosted caller cannot mark another tenant's notification read", async () => {
      const alpha = (
        await svc.scheduleEnveloped(
          'agent',
          { title: 'Alpha only', category: 'agent-done' },
          {
            ...envelope,
            source: {
              kind: 'agent',
              sessionId: 'alpha-session',
              assurance: 'bound',
            },
            audience: { kind: 'session-readers', sessionId: 'alpha-session' },
          },
        )
      ).notification;
      const hostedApp = createNotificationRoutes(svc, {
        readAuthorityForRequest: (request) =>
          hostedAuthority(
            request.headers.get('x-test-tenant') as 'alpha' | 'bravo',
          ),
        canReadSession: (sessionId, authority) =>
          sessionId === `${authority.tenantExecutionContext?.tenantId}-session`,
      });
      const res = await hostedApp.request(`/${alpha.id}/read`, {
        method: 'POST',
        headers: {
          'x-test-tenant': 'bravo',
          'X-Station-Client-Session': CLIENT_SESSION,
        },
      });
      expect(res.status).toBe(404);
      expect((await readMarker(alpha.id)).readAt).toBeUndefined();
    });
  });

  test('only a session reader lists the detailed provider ambiguity notification', async () => {
    const alpha = (
      await svc.scheduleEnveloped(
        'turn-completion',
        {
          title: 'Your agent couldn’t start',
          body: 'More than one provider is turned on and Station can’t tell which one to use.',
          category: 'turn-failed',
          metadata: { failureCode: 'model_provider_ambiguous' },
        },
        {
          v: 1,
          source: { kind: 'system', subsystem: 'turn-completion' },
          audience: { kind: 'session-readers', sessionId: 'alpha-session' },
          target: { kind: 'session', sessionId: 'alpha-session' },
          urgency: 'failed',
          interrupt: 'default',
        },
      )
    ).notification;
    const hostedApp = createNotificationRoutes(svc, {
      readAuthorityForRequest: (request) =>
        hostedAuthority(
          request.headers.get('x-test-tenant') as 'alpha' | 'bravo',
        ),
      canReadSession: (sessionId, scope) =>
        sessionId === `${scope.tenantExecutionContext?.tenantId}-session`,
    });
    const list = async (tenant: 'alpha' | 'bravo') =>
      json(
        await hostedApp.request('/', { headers: { 'x-test-tenant': tenant } }),
      );
    expect((await list('alpha')).data).toEqual([
      expect.objectContaining({
        id: alpha.id,
        metadata: expect.objectContaining({
          failureCode: 'model_provider_ambiguous',
        }),
      }),
    ]);
    expect((await list('bravo')).data).toEqual([]);
  });

  test.each([
    ['job-failure', 'An automation failed'],
    ['job-interrupted', 'An automation was interrupted'],
  ])(
    'a %s notice names its automation only in the Inbox of someone who may open that run',
    async (category, generic) => {
      const bus = new EventBus();
      await svc.shutdown();
      svc = new NotificationService(bus, dir, 999_999);
      const deliveries: unknown[] = [];
      bus.subscribe((frame) => {
        if (frame.event === SERVER_EVENTS.NOTIFICATION_DELIVERED)
          deliveries.push(frame.data);
      });
      const link = '/automations?job=opening-hours&run=run-1';
      await svc.schedule('scheduler', {
        category,
        title: 'Opening hours',
        body: 'The model is overloaded.',
        actions: [{ id: 'view-scheduler', label: 'View automation' }],
        metadata: { jobName: 'opening-hours', runId: 'run-1', link },
      });
      // Ada owns the automation; Ben may use this Station, but not open it.
      app = createNotificationRoutes(svc, {
        automationRunReader: async (c) => (run) =>
          c.req.header('x-person') === 'ada' &&
          run.jobName === 'opening-hours' &&
          run.runId === 'run-1',
      });
      const read = async (path: string, person: string) =>
        (
          await json(
            await app.request(path, { headers: { 'x-person': person } }),
          )
        ).data as Notification[];
      expect(await read('/?inbox=1', 'ada')).toEqual([
        expect.objectContaining({
          title: 'Opening hours',
          body: 'The model is overloaded.',
          metadata: { link },
          completionRevision: expect.any(Number),
        }),
      ]);
      // While the scheduler can't be read, the notice stays, without a name.
      const unread = createNotificationRoutes(svc, {
        automationRunReader: async () => {
          throw new Error('scheduler storage unavailable');
        },
      });
      const listed = await unread.request('/?inbox=1', {
        headers: { 'x-person': 'ada' },
      });
      expect(listed.status).toBe(200);
      const [unnamed, ...others] = (await json(listed)).data as Notification[];
      expect(others).toEqual([]);
      expect(JSON.stringify(unnamed)).not.toContain('Opening hours');
      // One that waits for its owner's decision is under Needs you instead.
      await svc.schedule('scheduler', {
        category: 'job-failure',
        title: 'Opening hours',
        body: 'Stopped: it wanted to run a command.',
        metadata: {
          jobName: 'opening-hours',
          runId: 'run-1',
          failureCode: 'tool_not_allowed',
          link,
        },
      });
      expect(await read('/?inbox=1', 'ada')).toHaveLength(1);
      // Neither what Ben reads nor what is delivered to everybody names it.
      for (const rows of [
        await read('/?inbox=1', 'ben'),
        await read('/', 'ada'),
        deliveries,
      ]) {
        expect(rows).toEqual([
          expect.objectContaining({ title: generic }),
          expect.objectContaining({ title: 'An automation failed' }),
        ]);
        expect(JSON.stringify(rows)).not.toMatch(/opening|overloaded|run-1/i);
      }
    },
  );

  test('two runs in one chat, a before-turn refusal, and a fatigue notice stay independently redacted in list and delivery', async () => {
    const bus = new EventBus();
    await svc.shutdown();
    svc = new NotificationService(bus, dir, 999_999);
    app = createNotificationRoutes(svc);
    const deliveries: unknown[] = [];
    bus.subscribe((frame) => {
      if (frame.event === SERVER_EVENTS.NOTIFICATION_DELIVERED)
        deliveries.push(frame.data);
    });
    const notices = [
      ['run-one', 'First failure', 'shared-digest-chat'],
      ['run-two', 'Second failure', 'shared-digest-chat'],
      ['before-turn', 'Could not invoke automation', undefined],
      ['fatigue', 'Automation paused after several failures', undefined],
    ] as const;
    const records = await Promise.all(
      notices.map(([runId, body, threadId]) =>
        svc.schedule('scheduler', {
          category: 'job-failure',
          title: 'Private digest job',
          body,
          dedupeTag: `scheduler:failed:private-digest-job:${runId}`,
          metadata: {
            runId,
            jobId: 'private-digest-job',
            projectSlug: 'private-project',
            threadId,
          },
        }),
      ),
    );
    const list = (await json(await app.request('/?inbox=1')))
      .data as Notification[];
    for (const rows of [list, deliveries]) {
      expect(rows).toHaveLength(notices.length);
      expect(rows).toEqual(
        expect.arrayContaining(
          records.map(({ id }) =>
            expect.objectContaining({
              id,
              title: 'An automation failed',
              body: 'Open Automations to see the work you can access.',
              metadata: { link: '/automations' },
            }),
          ),
        ),
      );
      const publicBytes = JSON.stringify(rows);
      for (const secret of [
        'private-digest-job',
        'private-project',
        'shared-digest-chat',
        ...notices.flat().filter((value) => value !== undefined),
      ])
        expect(publicBytes).not.toContain(secret);
    }
    const hosted = createNotificationRoutes(svc, {
      readAuthorityForRequest: () => hostedAuthority('alpha'),
      canReadSession: () => true,
    });
    expect((await json(await hosted.request('/?inbox=1'))).data).toEqual([]);
    const hidden = await hosted.request(
      `/activity/${records[0].id}?revision=${list[0].completionRevision}`,
      {
        method: 'DELETE',
      },
    );
    expect(hidden.status).toBe(200);
    expect(await json(hidden)).toMatchObject({ data: { saved: false } });
    expect((await svc.list()).every((row) => row.status === 'delivered')).toBe(
      true,
    );
  });

  test('hosted list and mutations retain bravo and unbound scheduler/API rows while allowing only alpha', async () => {
    const alpha = await svc.schedule('orchestration', {
      title: 'Alpha only',
      body: '',
      category: 'job',
      metadata: { sessionId: 'alpha-session' },
    });
    const bravo = await svc.schedule('orchestration', {
      title: 'Bravo only',
      body: '',
      category: 'job',
      metadata: { threadId: 'bravo-session' },
    });
    const generic = await svc.schedule('scheduler', {
      title: 'Generic',
      body: '',
      category: 'job',
    });
    const hostedApp = createNotificationRoutes(svc, {
      readAuthorityForRequest: (request) =>
        hostedAuthority(
          request.headers.get('x-test-tenant') as 'alpha' | 'bravo',
        ),
      canReadSession: (sessionId, authority) =>
        sessionId === `${authority.tenantExecutionContext?.tenantId}-session`,
    });

    const alphaList = await json(
      await hostedApp.request('/', { headers: { 'x-test-tenant': 'alpha' } }),
    );
    expect(
      alphaList.data.map((notification: { id: string }) => notification.id),
    ).toEqual([alpha.id]);
    expect(
      alphaList.data.map((notification: { id: string }) => notification.id),
    ).not.toContain(bravo.id);
    expect(
      alphaList.data.map((notification: { id: string }) => notification.id),
    ).not.toContain(generic.id);

    const unboundMutation = await hostedApp.request(`/${generic.id}`, {
      method: 'DELETE',
      headers: { 'x-test-tenant': 'alpha' },
    });
    expect(unboundMutation.status).toBe(404);
    expect(
      (await svc.list()).find((notification) => notification.id === generic.id)
        ?.status,
    ).toBe('delivered');

    const beforeApiSchedule = (await svc.list()).length;
    const apiSchedule = await hostedApp.request('/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-tenant': 'alpha',
      },
      body: JSON.stringify({
        title: 'Unbound API notification',
        body: 'must not persist',
        category: 'job',
      }),
    });
    expect(apiSchedule.status).toBe(404);
    expect(await svc.list()).toHaveLength(beforeApiSchedule);

    const rejected = await hostedApp.request(`/${alpha.id}`, {
      method: 'DELETE',
      headers: { 'x-test-tenant': 'bravo' },
    });
    expect(rejected.status).toBe(404);
    expect(
      (await svc.list()).find((notification) => notification.id === alpha.id)
        ?.status,
    ).toBe('delivered');
    expect(
      (
        await hostedApp.request(`/${alpha.id}/action/default`, {
          method: 'POST',
          headers: { 'x-test-tenant': 'bravo' },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await hostedApp.request(`/${alpha.id}/snooze`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-test-tenant': 'bravo',
          },
          body: JSON.stringify({
            until: new Date(Date.now() + 60_000).toISOString(),
          }),
        })
      ).status,
    ).toBe(404);

    const cleared = await json(
      await hostedApp.request('/activity', {
        method: 'DELETE',
        headers: { 'x-test-tenant': 'alpha' },
      }),
    );
    expect(cleared.data).toEqual({ clearedCount: 1 });
    expect(await svc.list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: bravo.id }),
        expect.objectContaining({ id: generic.id }),
      ]),
    );

    const clearAll = await hostedApp.request('/', {
      method: 'DELETE',
      headers: { 'x-test-tenant': 'alpha' },
    });
    expect(clearAll.status).toBe(200);
    expect(await svc.list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: bravo.id }),
        expect.objectContaining({ id: generic.id }),
      ]),
    );

    const personalApp = createNotificationRoutes(svc, {
      readAuthorityForRequest: () =>
        sessionReadAuthorityFromRequest('personal', undefined, undefined),
      canReadSession: () => true,
    });
    const personalList = await json(await personalApp.request('/'));
    expect(personalList.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: bravo.id }),
        expect.objectContaining({ id: generic.id }),
      ]),
    );
  });
});
