import {
  parseHostedTenantRegistry,
  sessionReadAuthorityFromRequest,
  tenantId,
} from '@kontourai/station-contracts/tenancy';
import { describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { SSE_KEEPALIVE_INTERVAL_MS } from '../../../constants.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import {
  SchedulerJobConflictError,
  SchedulerJobRunningError,
} from '../../../services/scheduling/builtin-scheduler.js';
import {
  SchedulerStorageCorruptError,
  SchedulerStorageUnavailableError,
} from '../../../services/scheduling/scheduler-ledger.js';
import {
  SchedulerScheduleInvalidError,
  SchedulerService,
} from '../../../services/scheduling/scheduler-service.js';

const metricMocks = vi.hoisted(() => ({ schedulerJobRunsAdd: vi.fn() }));

vi.mock('../../../telemetry/metrics.js', () => ({
  schedulerJobRuns: { add: metricMocks.schedulerJobRunsAdd },
}));

const { createSchedulerRoutes } = await import('../scheduler.js');

// Realistic shapes matching what the UI reads
// The built-in scheduler's job shape: `target` is an automation target
// object when present, never the route's `:target` name.
const mockJob = {
  name: 'daily-report',
  cron: '0 9 * * *',
  prompt: 'Generate daily report',
  agent: 'station',
  enabled: true,
  lastRun: '2026-03-26T09:00:00Z',
  nextRun: '2026-03-27T09:00:00Z',
  provider: 'builtin',
};

const mockStats = {
  providers: {
    builtin: {
      jobs: [
        {
          name: 'daily-report',
          total: 10,
          successes: 9,
          failures: 1,
          success_rate: 90,
        },
      ],
    },
  },
  summary: { totalJobs: 2, totalRuns: 10, successRate: 0.9 },
};

const mockStatus = {
  providers: {
    builtin: {
      id: 'builtin',
      displayName: 'Built-in',
      running: true,
      lastTick: '2026-03-27T07:00:00Z',
    },
  },
};

const mockProvider = {
  id: 'builtin',
  displayName: 'Built-in Scheduler',
  capabilities: ['cron', 'manual'],
};

function createMockService() {
  const addJob = vi.fn().mockResolvedValue('created');
  return {
    listProviders: vi.fn().mockReturnValue([mockProvider]),
    listJobs: vi.fn().mockResolvedValue([mockJob]),
    getStats: vi.fn().mockResolvedValue(mockStats),
    listRunSummaries: vi.fn().mockResolvedValue([]),
    getStatus: vi.fn().mockResolvedValue(mockStatus),
    previewSchedule: vi
      .fn()
      .mockResolvedValue(['2026-03-28T09:00:00Z', '2026-03-29T09:00:00Z']),
    getJobLogs: vi.fn().mockResolvedValue([
      {
        timestamp: '2026-03-27T09:00:00Z',
        status: 'success',
        output: '/path/to/output.md',
      },
    ]),
    addJob,
    // The route creates through `createJob`; it answers what `addJob` does.
    createJob: vi.fn(async (opts: { name?: string }) => ({
      output: await addJob(opts),
      name: opts.name ?? 'derived-slug',
    })),
    editJob: vi.fn().mockResolvedValue('updated'),
    runJob: vi
      .fn()
      .mockResolvedValue({ outcome: 'completed', message: 'started' }),
    enableJob: vi.fn().mockResolvedValue(undefined),
    disableJob: vi.fn().mockResolvedValue(undefined),
    removeJob: vi.fn().mockResolvedValue(undefined),
    takeOverJob: vi.fn().mockResolvedValue(undefined),
    restartMonitor: vi.fn().mockResolvedValue('restarted'),
    resolveIndeterminateMonitor: vi.fn().mockResolvedValue('resolved'),
    subscribe: vi.fn().mockReturnValue(() => {}),
    broadcast: vi.fn(),
  };
}

const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() };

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

function setup(hosted = false) {
  const svc = createMockService();
  const app = createSchedulerRoutes(
    svc as any,
    logger as any,
    hosted
      ? { readAuthorityForRequest: () => hostedAuthority('alpha') }
      : undefined,
  );
  return { app, svc };
}

describe('Scheduler Routes', () => {
  test('maps the ledger unavailable outcome to stable 503 rather than an empty job list', async () => {
    const { app, svc } = setup();
    svc.listJobs.mockRejectedValueOnce(new SchedulerStorageUnavailableError());
    const response = await app.request('/jobs');
    expect(response.status).toBe(503);
    await expect(json(response)).resolves.toMatchObject({
      success: false,
      error: 'Scheduler storage is temporarily unavailable',
    });
  });

  test('a corrupt ledger is not a 503 "come back later" (station#3220)', async () => {
    const { app, svc } = setup();
    svc.listJobs.mockRejectedValueOnce(new SchedulerStorageCorruptError());
    const response = await app.request('/jobs');
    // 503 tells a client the scheduler is busy and to retry. Damaged bytes are
    // not busy, and the body has to carry the repair the operator must run.
    expect(response.status).toBe(500);
    await expect(json(response)).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining('station home restore'),
    });
  });

  test.each([
    ['/stats', 'getStats'],
    ['/status', 'getStatus'],
  ])(
    'maps scheduler storage unavailable from %s to 503',
    async (path, method) => {
      const { app, svc } = setup();
      svc[method as 'getStats' | 'getStatus'].mockRejectedValueOnce(
        new SchedulerStorageUnavailableError(),
      );
      expect((await app.request(path)).status).toBe(503);
    },
  );

  test('only broadcasts scheduler webhook objects', async () => {
    const { app, svc } = setup();
    const post = (event: unknown) =>
      app.request('/webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(event),
      });
    for (const event of [null, [], 'unstructured']) {
      expect((await post(event)).status).toBe(400);
    }
    expect(svc.broadcast).not.toHaveBeenCalled();
    const event = { type: 'job.updated', name: 'daily-report' };
    expect((await post(event)).status).toBe(200);
    expect(svc.broadcast).toHaveBeenCalledExactlyOnceWith(event);
  });

  test('hosted mode suppresses the entire unbound scheduler read, SSE, webhook, and mutation surface', async () => {
    const { app, svc } = setup(true);
    const requests = [
      ['GET', '/providers'],
      ['GET', '/events'],
      ['POST', '/webhook'],
      ['GET', '/jobs'],
      ['GET', '/stats'],
      ['GET', '/status'],
      ['GET', '/jobs/preview-schedule?cron=*+*+*+*+*'],
      ['GET', '/jobs/daily-report/logs'],
      ['POST', '/jobs'],
      ['PUT', '/jobs/daily-report'],
      ['POST', '/jobs/daily-report/run'],
      ['PUT', '/jobs/daily-report/enable'],
      ['PUT', '/jobs/daily-report/disable'],
      ['DELETE', '/jobs/daily-report'],
    ] as const;

    for (const [method, path] of requests) {
      const response = await app.request(path, { method });
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(await json(response)).toEqual({
        success: false,
        error: 'Scheduler not found',
      });
    }
    for (const dependency of Object.values(svc)) {
      if (typeof dependency === 'function') {
        expect(dependency).not.toHaveBeenCalled();
      }
    }
  });

  test("POST /jobs ignores an older client's notifyStart", async () => {
    const { app, svc } = setup();
    const response = await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'old-client',
        prompt: 'Review',
        cron: '0 8 * * 1-5',
        notifyStart: true,
      }),
    });
    expect(response.status).toBe(200);
    expect(svc.createJob.mock.calls[0]?.[0]).not.toHaveProperty('notifyStart');
  });

  test('POST /jobs refuses a Project schedule while the projectSchedules setting is off, and creates it once on', async () => {
    const svc = createMockService();
    const setting = { on: false };
    const app = createSchedulerRoutes(svc as any, logger as any, {
      maySetProjectJob: () => true,
      jobOwner: () => ({ userId: 'owner' }),
      projectJobsSetting: { enabled: () => setting.on },
    });
    const create = () =>
      app.request('/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'weekly-review',
          prompt: 'Review',
          cron: '0 8 * * 1',
          projectId: 'project-1',
        }),
      });
    const refused = await create();
    expect(refused.status).toBe(404);
    await expect(json(refused)).resolves.toMatchObject({
      code: 'setting_disabled',
      setting: 'projectSchedules',
      persisted: false,
      settingsPath: '/settings?view=agent-runs&highlight=project-schedules',
    });
    expect(svc.createJob).not.toHaveBeenCalled();
    setting.on = true;
    expect((await create()).status).toBe(200);
    expect(svc.createJob.mock.calls[0]?.[0]).toMatchObject({
      projectId: 'project-1',
    });
  });

  test('POST /jobs rejects ambiguous cron plus schedule input', async () => {
    const { app, svc } = setup();
    const response = await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'ambiguous',
        prompt: 'do not guess',
        cron: '0 9 * * *',
        schedule: { kind: 'every', everyMs: 60_000 },
      }),
    });
    expect(response.status).toBe(400);
    expect(svc.addJob).not.toHaveBeenCalled();
  });

  // ── Contract: SDK schedulerFetch expects { success: true, data: T } ──

  test('GET /providers returns { success, data } with id/displayName/capabilities', async () => {
    const { app } = setup();
    const body = await json(await app.request('/providers'));
    expect(body).toEqual({ success: true, data: [mockProvider] });
    expect(body.data[0]).toHaveProperty('id');
    expect(body.data[0]).toHaveProperty('displayName');
    expect(body.data[0]).toHaveProperty('capabilities');
  });

  test('GET /jobs returns { success, data } with job objects', async () => {
    const { app } = setup();
    const body = await json(await app.request('/jobs'));
    expect(body.success).toBe(true);
    expect(body.data[0]).toMatchObject({
      name: 'daily-report',
      cron: '0 9 * * *',
      enabled: true,
    });
  });

  test('GET /status diagnoses bad rows only for the current operator', async () => {
    const svc = {
      ...createMockService(),
      readBuiltinRowIssues: vi.fn(() => [
        { jobId: 'damaged-id', name: 'damaged', reason: 'invalid-json' },
      ]),
    };
    svc.getStatus = vi.fn().mockResolvedValue({
      providers: {
        'built-in': { ...mockStatus.providers.builtin, id: 'built-in' },
      },
    });
    const app = createSchedulerRoutes(svc as any, logger as any);
    for (const kind of ['credential', 'internal'] as const) {
      const request = new Request('http://station.test/status', {
        headers: { 'x-fixture-operator': 'yes', 'x-station-operator': 'yes' },
      });
      setRuntimeAuthenticatedRequestPrincipal(request, {
        kind,
        credential: 'synthetic',
        source: 'bearer',
        authority:
          kind === 'internal' ? 'operator-credential' : 'device-credential',
      });
      const ordinary = await json(await app.fetch(request));
      expect(ordinary.data.providers['built-in']).not.toHaveProperty(
        'rowIssues',
      );
    }
    expect(svc.readBuiltinRowIssues).not.toHaveBeenCalled();
    const operatorRequest = new Request('http://station.test/status');
    setRuntimeAuthenticatedRequestPrincipal(operatorRequest, {
      kind: 'credential',
      credential: 'synthetic-operator',
      source: 'bearer',
      authority: 'operator-credential',
    });
    const operator = await json(await app.fetch(operatorRequest));
    expect(operator.data.providers['built-in'].rowIssues).toEqual([
      { jobId: 'damaged-id', name: 'damaged', reason: 'invalid-json' },
    ]);
    expect(svc.readBuiltinRowIssues).toHaveBeenCalledOnce();
  });

  test('GET /jobs forecasts a Monday week with the stored cron zone through the DST change', async () => {
    const svc = {
      ...createMockService(),
      projectWeek: SchedulerService.prototype.projectWeek,
    };
    svc.listJobs.mockResolvedValue([
      {
        ...mockJob,
        cron: undefined,
        schedule: {
          kind: 'cron',
          expr: '0 9 * * *',
          timezone: 'America/New_York',
        },
      },
    ] as any);
    const app = createSchedulerRoutes(svc as any, logger as any);
    const response = await app.request('/jobs?weekStart=2026-03-02');
    expect(response.status).toBe(200);
    const jobs = (await json(response)).data;
    expect(jobs[0].weekOccurrences.times).toContain('2026-03-07T14:00:00.000Z');
    expect(jobs[0].weekOccurrences.times).toContain('2026-03-08T13:00:00.000Z');
    expect(jobs[0].schedule.timezone).toBe('America/New_York');
    expect((await app.request('/jobs?weekStart=2026-03-08')).status).toBe(400);
  });

  test('a frequent job keeps a bounded occurrence on each visible UTC+14 day', async () => {
    const svc = {
      ...createMockService(),
      projectWeek: SchedulerService.prototype.projectWeek,
    };
    svc.listJobs.mockResolvedValueOnce([
      { ...mockJob, cron: '* * * * *' },
      { ...mockJob, name: 'Monday only', cron: '0 12 * * 1' },
    ]);
    const app = createSchedulerRoutes(svc as any, logger as any);
    const response = await app.request(
      '/jobs?weekStart=2026-03-02&displayZone=Pacific%2FKiritimati',
    );
    expect(response.status).toBe(200);
    const jobs = (await json(response)).data;
    expect(jobs[0].weekOccurrences.truncated).toBe(true);
    expect(jobs[0].weekOccurrences.times).toHaveLength(56);
    expect(
      jobs[0].weekOccurrences.times.filter(
        (_: string, index: number) => index % 8 === 0,
      ),
    ).toEqual(
      Array.from(
        { length: 7 },
        (_, index) => `2026-03-0${index + 1}T10:00:00.000Z`,
      ),
    );
    expect(jobs[1].weekOccurrences).toEqual({
      times: ['2026-03-02T12:00:00.000Z'],
      truncated: false,
    });
  });

  test('GET /jobs returns 500 on error', async () => {
    const { app, svc } = setup();
    svc.listJobs.mockRejectedValue(new Error('fail'));
    const res = await app.request('/jobs');
    expect(res.status).toBe(500);
  });

  test('GET /stats returns { success, data } with providers + summary', async () => {
    const { app } = setup();
    const body = await json(await app.request('/stats'));
    expect(body.success).toBe(true);
    // UI reads stats.providers and stats.summary.totalRuns/successRate
    expect(body.data.providers).toBeDefined();
    expect(body.data.summary).toMatchObject({
      totalJobs: expect.any(Number),
      totalRuns: expect.any(Number),
      successRate: expect.any(Number),
    });
  });

  test('GET /status returns { success, data } with providers map', async () => {
    const { app } = setup();
    const body = await json(await app.request('/status'));
    expect(body.success).toBe(true);
    // UI reads status.providers
    expect(body.data.providers).toBeDefined();
    expect(body.data.providers.builtin).toHaveProperty('running');
  });

  test('GET /jobs/preview-schedule returns array of date strings', async () => {
    const { app } = setup();
    const body = await json(
      await app.request('/jobs/preview-schedule?cron=*/5+*+*+*+*'),
    );
    expect(body.success).toBe(true);
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data.length).toBeGreaterThan(0);
  });

  test('GET /jobs/preview-schedule forwards the timezone the expression is written in', async () => {
    // #1536 D1: without it the service evaluates the expression as UTC, so a
    // preview of a zoned job returns different instants from the ones it fires
    // at — the Add Job form showed "Tue 2:00 AM MDT" for a Mon 8:00 AM MDT job.
    const { app, svc } = setup();
    await app.request(
      '/jobs/preview-schedule?cron=0+8+*+*+1-5&count=3&timezone=Australia%2FBrisbane',
    );
    expect(svc.previewSchedule).toHaveBeenCalledWith(
      '0 8 * * 1-5',
      3,
      'Australia/Brisbane',
    );
  });

  test('GET /jobs/preview-schedule omits the timezone when none is asked for', async () => {
    // Absent stays absent rather than becoming the server's own zone: the
    // scheduler treats an unzoned schedule as UTC and the preview must agree.
    const { app, svc } = setup();
    await app.request('/jobs/preview-schedule?cron=0+8+*+*+1-5');
    expect(svc.previewSchedule).toHaveBeenCalledWith(
      '0 8 * * 1-5',
      5,
      undefined,
    );
  });

  test.each([
    ['an unknown IANA zone', 'cron=0+8+*+*+1-5&timezone=Mars%2FOlympus'],
    ['a cron field out of range', 'cron=0+99+*+*+*'],
  ])(
    'GET /jobs/preview-schedule answers 400 for %s, not 500',
    async (_label, query) => {
      // #1536 R3: `nextOccurrences` throws a RangeError on an unknown zone, and
      // the route reported it as a 500 — an operator's typo presented as a
      // server fault. The real service validates; only the mock is replaced
      // here, so the STATUS MAPPING is what this exercises.
      const { app, svc } = setup();
      svc.previewSchedule = vi
        .fn()
        .mockRejectedValue(
          new SchedulerScheduleInvalidError('Invalid schedule: bad zone'),
        );

      const res = await app.request(`/jobs/preview-schedule?${query}`);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { success: boolean; error: string };
      expect(body.success).toBe(false);
      expect(body.error).toContain('Invalid schedule');
    },
  );

  test('GET /jobs/preview-schedule returns 400 without cron', async () => {
    const { app } = setup();
    const res = await app.request('/jobs/preview-schedule');
    expect(res.status).toBe(400);
  });

  test('GET /jobs/:target/logs returns array of log entries', async () => {
    const { app } = setup();
    const body = await json(await app.request('/jobs/daily-report/logs'));
    expect(body.success).toBe(true);
    expect(body.data[0]).toHaveProperty('timestamp');
    expect(body.data[0]).toHaveProperty('status');
  });

  test.each([
    ['is not a number', 'count=abc', 5, 20],
    ['is negative', 'count=-3', 0, 1],
    ['is larger than the route serves', 'count=999999', 1000, 1000],
  ])(
    'a count that %s reaches the scheduler as a bounded integer',
    async (_label, query, previewCount, logCount) => {
      const { app, svc } = setup();

      await app.request(`/jobs/preview-schedule?cron=0+8+*+*+1-5&${query}`);
      expect(svc.previewSchedule).toHaveBeenCalledWith(
        '0 8 * * 1-5',
        previewCount,
        undefined,
      );

      await app.request(`/jobs/daily-report/logs?${query}`);
      expect(svc.getJobLogs).toHaveBeenCalledWith('daily-report', logCount);
    },
  );

  test('POST /jobs creates a job and returns { success, data }', async () => {
    const { app, svc } = setup();
    const body = await json(
      await app.request('/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'test-job', prompt: 'do stuff' }),
      }),
    );
    expect(body.success).toBe(true);
    expect(body.data).toBeDefined();
    expect(svc.addJob).toHaveBeenCalled();
  });

  test('POST /jobs returns a rendered conflict contract for a duplicate name', async () => {
    const { app, svc } = setup();
    svc.addJob.mockRejectedValueOnce(new SchedulerJobConflictError('test-job'));

    const response = await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'test-job', prompt: 'do stuff' }),
    });

    expect(response.status).toBe(409);
    await expect(json(response)).resolves.toEqual({
      success: false,
      error: "Job 'test-job' already exists",
      code: 'job_name_taken',
      persisted: false,
    });
  });

  test('POST /jobs answers a request key sent for another request with a marked, structured 409', async () => {
    const { app, svc } = setup();
    const { SchedulerRequestKeyReusedError } = await import(
      '../../../services/scheduling/builtin-scheduler.js'
    );
    svc.createJob.mockRejectedValueOnce(new SchedulerRequestKeyReusedError());
    const response = await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'test-job',
        prompt: 'do stuff',
        requestKey: 'key-intent-0001',
      }),
    });
    expect(response.status).toBe(409);
    await expect(json(response)).resolves.toMatchObject({
      success: false,
      code: 'request_key_reused',
      persisted: false,
    });
  });

  test.each([
    { kind: 'cron', expr: '0 9 * * *', timezone: 'America/Denver' },
    { kind: 'every', everyMs: 300_000 },
    { kind: 'at', timeMs: 1_800_000_000_000, deleteAfterRun: true },
  ])('POST /jobs accepts the canonical $kind schedule', async (schedule) => {
    const { app, svc } = setup();
    const response = await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: `test-${schedule.kind}`,
        prompt: 'wake and inspect',
        schedule,
      }),
    });
    expect(response.status).toBe(200);
    expect(svc.addJob).toHaveBeenCalledWith(
      expect.objectContaining({ schedule }),
    );
  });

  test('PUT /jobs updates a canonical schedule without reducing it to cron', async () => {
    const { app, svc } = setup();
    const schedule = { kind: 'every', everyMs: 60_000 } as const;
    const response = await app.request('/jobs/daily-report', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schedule }),
    });
    expect(response.status).toBe(200);
    expect(svc.editJob).toHaveBeenCalledWith(
      'daily-report',
      { schedule },
      mockJob,
    );
  });

  test('POST /jobs/:target/run preserves an indeterminate manual receipt instead of reporting success', async () => {
    const { app, svc } = setup();
    svc.runJob.mockResolvedValueOnce({
      outcome: 'indeterminate',
      message: 'provider invocation may have started',
      runId: 'schedule:built-in:daily-report:run-1',
    });
    const response = await app.request('/jobs/daily-report/run', {
      method: 'POST',
    });
    expect(response.status).toBe(409);
    await expect(json(response)).resolves.toMatchObject({
      success: false,
      data: {
        output:
          'Scheduler job may have started. Inspect the associated run before acting again.',
        receipt: {
          outcome: 'indeterminate',
          runId: 'schedule:built-in:daily-report:run-1',
        },
      },
    });
  });

  test('POST /jobs/:target/run reports a provider refusal truthfully', async () => {
    const { app, svc } = setup();
    svc.runJob.mockResolvedValueOnce({
      outcome: 'refused',
      message: 'Provider policy refused this explicit run',
      runId: 'provider:daily-report:refused-1',
    });

    const response = await app.request('/jobs/daily-report/run', {
      method: 'POST',
    });

    expect(response.status).toBe(422);
    await expect(json(response)).resolves.toEqual({
      success: false,
      code: 'scheduler_run_refused',
      outcome: 'refused',
      error: 'Provider policy refused this explicit run',
      data: {
        output: 'Provider policy refused this explicit run',
        receipt: {
          outcome: 'refused',
          message: 'Scheduler job refused. Inspect the run for its reason.',
          runId: 'provider:daily-report:refused-1',
        },
      },
    });
  });

  test('POST /jobs/:target/run reports a provider deferral without inventing a run', async () => {
    const { app, svc } = setup();
    svc.runJob.mockResolvedValueOnce({
      outcome: 'deferred',
      message: 'Provider retained the occurrence for later delivery',
    });

    const response = await app.request('/jobs/daily-report/run', {
      method: 'POST',
    });

    expect(response.status).toBe(409);
    await expect(json(response)).resolves.toEqual({
      success: false,
      code: 'scheduler_run_deferred',
      outcome: 'deferred',
      error: 'Provider retained the occurrence for later delivery',
      data: { output: 'Provider retained the occurrence for later delivery' },
    });
  });

  test('POST /jobs/:target/run projects hostile provider detail instead of serializing it outward', async () => {
    const { app, svc } = setup();
    svc.runJob.mockResolvedValueOnce({
      outcome: 'failed',
      message: 'provider token=secret and /private/path',
      runId: 'schedule:built-in:daily-report:run-1',
    });

    const response = await app.request('/jobs/daily-report/run', {
      method: 'POST',
    });
    expect(response.status).toBe(422);
    await expect(json(response)).resolves.toEqual({
      success: false,
      data: {
        output: 'Scheduler job failed. Inspect the associated run for details.',
        receipt: {
          outcome: 'failed',
          message:
            'Scheduler job failed. Inspect the associated run for details.',
          runId: 'schedule:built-in:daily-report:run-1',
        },
      },
      error: 'Scheduler job failed. Inspect the associated run for details.',
    });
  });

  test('PUT /jobs/:target edits a job', async () => {
    const { app, svc } = setup();
    const body = await json(
      await app.request('/jobs/daily-report', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'updated prompt' }),
      }),
    );
    expect(body.success).toBe(true);
    expect(svc.editJob).toHaveBeenCalledWith(
      'daily-report',
      expect.any(Object),
      mockJob,
    );
  });

  test('DELETE /jobs/:target rejects stale job IDs and protects current Standing Agent routines', async () => {
    const { app, svc } = setup();
    const name =
      'standing-agent-0a111111-1111-4111-8111-111111111111-0a222222-2222-4222-8222-222222222222';
    const routine = {
      ...mockJob,
      name,
      provider: 'built-in',
      unattendedPrincipal: { kind: 'scheduled-job', jobId: 'current-job' },
    };
    svc.listJobs.mockResolvedValue([routine]);

    const stale = await app.request(`/jobs/${name}?jobId=previous-job`, {
      method: 'DELETE',
    });
    expect(stale.status).toBe(404);
    const current = await app.request(`/jobs/${name}?jobId=current-job`, {
      method: 'DELETE',
    });
    expect(current.status).toBe(403);
    await expect(json(current)).resolves.toMatchObject({
      code: 'standing_agent_routine',
    });
    expect(svc.removeJob).not.toHaveBeenCalled();
  });

  test.each([
    ['restart', undefined],
    ['resolve', { triggerId: 'trigger-1', action: 'resolve' }],
  ])(
    'POST /jobs/:target/monitor/%s answers a Project job exactly like an absent one',
    async (action, sent) => {
      const svc = createMockService();
      const admitAutomationJob = vi.fn(() => ({
        ok: false as const,
        status: 404 as const,
        code: 'automation_not_found',
        error: 'Automation not found.',
      }));
      svc.listJobs.mockResolvedValue([
        {
          ...mockJob,
          projectId: 'project-1',
          createdBy: { userId: 'human:local:person-a' },
        },
      ]);
      const app = createSchedulerRoutes(svc as any, logger as any, {
        admitAutomationJob,
      });
      for (const name of ['daily-report', 'absent']) {
        const response = await app.request(`/jobs/${name}/monitor/${action}`, {
          method: 'POST',
          ...(sent ? { body: JSON.stringify(sent) } : {}),
        });
        expect(response.status).toBe(404);
        expect(await json(response)).toEqual({
          success: false,
          error: 'Job not found',
        });
      }
      expect(admitAutomationJob).not.toHaveBeenCalled();
      expect(svc.restartMonitor).not.toHaveBeenCalled();
      expect(svc.resolveIndeterminateMonitor).not.toHaveBeenCalled();
    },
  );

  test('POST /jobs/:target/run triggers a run', async () => {
    const { app, svc } = setup();
    const body = await json(
      await app.request('/jobs/daily-report/run', { method: 'POST' }),
    );
    expect(body.success).toBe(true);
    expect(body.data).toEqual({ output: 'Scheduler job completed.' });
    expect(svc.runJob).toHaveBeenCalledWith('daily-report', mockJob, undefined);
  });

  test('POST /jobs/:target/run passes a request key on, and ignores one that is not a key', async () => {
    const { app, svc } = setup();
    for (const requestKey of ['run-key-000001', 'x']) {
      await app.request('/jobs/daily-report/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestKey }),
      });
    }
    expect(svc.runJob).toHaveBeenNthCalledWith(
      1,
      'daily-report',
      mockJob,
      'run-key-000001',
    );
    expect(svc.runJob).toHaveBeenNthCalledWith(
      2,
      'daily-report',
      mockJob,
      undefined,
    );
  });

  test('POST /jobs/:target/run adds a receipt without changing the legacy output field', async () => {
    const { app, svc } = setup();
    svc.runJob.mockResolvedValueOnce({
      outcome: 'completed',
      message: 'private provider detail',
      runId: 'schedule:built-in:daily-report:run-1',
    });

    const body = await json(
      await app.request('/jobs/daily-report/run', { method: 'POST' }),
    );
    expect(body).toEqual({
      success: true,
      data: {
        output: 'Scheduler job completed.',
        receipt: {
          outcome: 'completed',
          message: 'Scheduler job completed.',
          runId: 'schedule:built-in:daily-report:run-1',
        },
      },
    });
  });

  test('POST /jobs/:target/run preserves a completed result when its metric observer throws', async () => {
    const { app, svc } = setup();
    metricMocks.schedulerJobRunsAdd.mockImplementationOnce(() => {
      throw new Error('metrics unavailable');
    });
    svc.runJob.mockResolvedValueOnce({
      outcome: 'completed',
      message: 'private provider detail',
      runId: 'schedule:built-in:daily-report:run-1',
    });

    const response = await app.request('/jobs/daily-report/run', {
      method: 'POST',
    });
    expect(response.status).toBe(200);
    await expect(json(response)).resolves.toMatchObject({
      success: true,
      data: { receipt: { outcome: 'completed' } },
    });
  });

  // SDK schedulerMutate returns json.data — these return { success: true } with no data field.
  // That's fine (mutations don't use the return value), but verify the shape is stable.

  test('PUT /jobs/:target/enable returns { success: true }', async () => {
    const { app, svc } = setup();
    const body = await json(
      await app.request('/jobs/daily-report/enable', { method: 'PUT' }),
    );
    expect(body).toEqual({ success: true });
    expect(svc.enableJob).toHaveBeenCalledWith('daily-report', mockJob);
  });

  test('PUT /jobs/:target/disable returns { success: true }', async () => {
    const { app, svc } = setup();
    const body = await json(
      await app.request('/jobs/daily-report/disable', { method: 'PUT' }),
    );
    expect(body).toEqual({ success: true });
    expect(svc.disableJob).toHaveBeenCalledWith('daily-report', mockJob);
  });

  test.each([
    ['PUT', '/jobs/daily-report/disable', 'disableJob'],
    ['DELETE', '/jobs/daily-report', 'removeJob'],
  ] as const)(
    '%s %s puts away what a restart cut off in its chats, once it is done',
    async (method, path, done) => {
      const svc = createMockService();
      const job = {
        ...mockJob,
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'job-1' },
      };
      svc.listJobs.mockResolvedValue([job] as never);
      const chatsCutOffBy = vi.fn(() => ['chat-1']);
      const order: string[] = [];
      svc[done].mockImplementation(async () => void order.push(done));
      const putAwayCutOffChats = vi.fn(
        async (_c: unknown, chats: readonly string[]) => {
          order.push(...chats);
        },
      );
      const app = createSchedulerRoutes(
        { ...svc, chatsCutOffBy } as never,
        logger as never,
        { putAwayCutOffChats },
      );
      expect((await app.request(path, { method })).status).toBe(200);
      expect(chatsCutOffBy).toHaveBeenCalledWith('job-1');
      expect(order).toEqual([done, 'chat-1']);

      // Nothing cut off: nobody's list is read. A list that can't be written
      // doesn't make a done pause or deletion fail.
      chatsCutOffBy.mockReturnValueOnce([]);
      expect((await app.request(path, { method })).status).toBe(200);
      expect(putAwayCutOffChats).toHaveBeenCalledOnce();
      putAwayCutOffChats.mockRejectedValueOnce(new Error('list is damaged'));
      expect((await app.request(path, { method })).status).toBe(200);
      // One that was not paused or deleted puts nothing away.
      svc[done].mockRejectedValueOnce(new Error('no'));
      putAwayCutOffChats.mockClear();
      expect((await app.request(path, { method })).status).not.toBe(200);
      expect(putAwayCutOffChats).not.toHaveBeenCalled();
    },
  );

  test('DELETE /jobs/:target returns { success: true }', async () => {
    const { app, svc } = setup();
    const body = await json(
      await app.request('/jobs/daily-report', { method: 'DELETE' }),
    );
    expect(body).toEqual({ success: true });
    expect(svc.removeJob).toHaveBeenCalledWith('daily-report', mockJob);
  });

  /**
   * THE WIRE VALUE, end to end. `sseKeepalive` and `SSE_KEEPALIVE_FRAME`
   * (`routes/sse-response.ts`) are unit-tested against the frame OBJECT, which
   * cannot notice the event name changing — renaming it leaves this suite and
   * `orchestration.routes.test.ts` green while breaking live consumers:
   * `packages/sdk/src/client/project-task-rooms.ts` dispatches on
   * `message.event === 'ping'`, and the CLI's `consumeSseFrames`
   * (`packages/cli/src/commands/session-client.ts`) tolerates the frame only
   * because its `data` line is EMPTY — a non-empty payload would reach its
   * `JSON.parse` and be handed to `onFrame` as a chat event.
   *
   * So both fields are asserted, against the bytes Hono actually emits.
   */
  test('the /events keepalive is exactly an `event: ping` frame with an empty data line', async () => {
    vi.useFakeTimers();
    try {
      const { app } = setup();
      const response = await app.request('/events');
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain(
        'text/event-stream',
      );

      const reader = response.body!.getReader();
      // Nothing is written until a full interval elapses: the subscription is
      // a no-op mock, so the first bytes on this stream are the keepalive.
      await vi.advanceTimersByTimeAsync(SSE_KEEPALIVE_INTERVAL_MS);
      const { value } = await reader.read();

      expect(new TextDecoder().decode(value)).toBe('event: ping\ndata: \n\n');
      await reader.cancel();
    } finally {
      vi.useRealTimers();
    }
  });

  test.each(['keepalive', 'pending event'])(
    'stale /events closes at the next %s and unsubscribes',
    async (boundary) => {
      vi.useFakeTimers();
      const svc = createMockService();
      const unsubscribe = vi.fn();
      svc.subscribe.mockReturnValue(unsubscribe);
      let current = true;
      const app = createSchedulerRoutes(svc as never, logger as never, {
        isRequestPrincipalCurrent: () => current,
      });
      const reader = (await app.request('/events')).body!.getReader();
      try {
        if (boundary === 'pending event') {
          const send = svc.subscribe.mock.calls[0]![0] as (
            data: string,
          ) => void;
          send(
            JSON.stringify({ job: mockJob.name, provider: mockJob.provider }),
          );
          expect(svc.listJobs).toHaveBeenCalledOnce();
        }
        current = false;
        await vi.advanceTimersByTimeAsync(SSE_KEEPALIVE_INTERVAL_MS);
        expect((await reader.read()).done).toBe(true);
        expect(unsubscribe).toHaveBeenCalledOnce();
      } finally {
        await reader.cancel();
        vi.useRealTimers();
      }
    },
  );

  // GHSA-mw99-gmf7-9h45: Hono runs the GET handler for HEAD and must cancel
  // its body, or the handler never learns that nobody is reading.
  test('a HEAD request to /events releases its subscription', async () => {
    const { app, svc } = setup();
    const unsubscribe = vi.fn();
    svc.subscribe.mockReturnValue(unsubscribe);
    const response = await app.request('/events', { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(svc.subscribe).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
  });
});

// #2377 slice D (owner decision 2026-11-16): an untargeted job records the
// owner the creating request resolves to, so its runs act as that person.
describe('untargeted job owner', () => {
  test('POST /jobs records the requester as the untargeted job owner', async () => {
    const svc = createMockService();
    const jobOwner = vi.fn().mockReturnValue({ userId: 'human:local:someone' });
    const app = createSchedulerRoutes(svc as any, logger as any, {
      jobOwner,
    });
    const response = await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'nightly',
        cron: '0 9 * * *',
        prompt: 'tidy',
      }),
    });
    expect(response.status).toBe(200);
    expect(jobOwner).toHaveBeenCalledOnce();
    expect(svc.addJob).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'nightly',
        createdBy: { userId: 'human:local:someone' },
      }),
    );
  });

  test('an unresolved requester records no owner', async () => {
    const svc = createMockService();
    const app = createSchedulerRoutes(svc as any, logger as any, {
      jobOwner: () => undefined,
    });
    await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'n', cron: '0 9 * * *', prompt: 'p' }),
    });
    expect(svc.createJob.mock.calls[0]?.[0]).not.toHaveProperty('createdBy');
  });
});

describe('only the owner’s automations run', () => {
  const HELD = {
    ...mockJob,
    wontRun: 'another-person',
    unattendedPrincipal: { kind: 'scheduled-job', jobId: 'job-1' },
  };
  function held(owner: boolean, job: object = HELD) {
    const svc = createMockService();
    svc.listJobs.mockResolvedValue([job]);
    const takeOver = vi.fn(async () =>
      owner
        ? { owner: { userId: 'human:local:operator' } }
        : { refused: 'not-the-owner' as const },
    );
    const app = createSchedulerRoutes(svc as any, logger as any, {
      actsForOwner: () => owner,
      mayReadAutomationJob: () => true,
      admitAutomationJob: () => ({ ok: true }),
      takeOver,
    });
    const send = (method: string, path: string, body?: object) =>
      app.request(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    return { svc, send, takeOver };
  }
  const STARTS = [
    ['PUT', '/jobs/daily-report', { prompt: 'x' }],
    ['POST', '/jobs/daily-report/run', undefined],
    ['PUT', '/jobs/daily-report/enable', undefined],
    ['POST', '/jobs/daily-report/monitor/restart', undefined],
  ] as const;
  const started = (svc: ReturnType<typeof createMockService>) =>
    [svc.editJob, svc.runJob, svc.enableJob, svc.restartMonitor].flatMap(
      (call) => call.mock.calls,
    );

  test('somebody else sets up none, and changes or starts none', async () => {
    const { svc, send } = held(false, mockJob);
    const refused = { success: false, code: 'automation_owner_only' };
    const create = await send('POST', '/jobs', {
      name: 'mine-too',
      cron: '0 9 * * *',
      prompt: 'x',
    });
    expect(create.status).toBe(403);
    expect(await json(create)).toMatchObject({ ...refused, persisted: false });
    expect(svc.createJob).not.toHaveBeenCalled();
    for (const [method, path, body] of STARTS) {
      const response = await send(method, path, body);
      expect(response.status, path).toBe(403);
      expect(await json(response), path).toMatchObject(refused);
    }
    expect(started(svc)).toEqual([]);
    // Stopping one starts nothing.
    expect((await send('PUT', '/jobs/daily-report/disable')).status).toBe(200);
    expect((await send('DELETE', '/jobs/daily-report')).status).toBe(200);
  });

  test('the owner takes one over before they change or start it', async () => {
    const { svc, send } = held(true);
    for (const [method, path, body] of STARTS) {
      const response = await send(method, path, body);
      expect(response.status, path).toBe(409);
      expect(await json(response), path).toMatchObject({
        code: 'automation_wont_run',
        error: expect.stringContaining('Take it over first.'),
      });
    }
    expect(started(svc)).toEqual([]);
  });

  test('taking over names the very job that was seen', async () => {
    const { svc, send } = held(true);
    for (const body of [undefined, {}, { jobId: 'another-one' }])
      expect(
        (await send('POST', '/jobs/daily-report/take-over', body)).status,
      ).toBe(404);
    expect(svc.takeOverJob).not.toHaveBeenCalled();
    const taken = await send('POST', '/jobs/daily-report/take-over', {
      jobId: 'job-1',
    });
    expect(taken.status).toBe(200);
    expect(svc.takeOverJob).toHaveBeenCalledWith('daily-report', {
      jobId: 'job-1',
      owner: { userId: 'human:local:operator' },
    });
  });

  test('one that is running says so', async () => {
    const { svc, send } = held(true);
    svc.takeOverJob.mockRejectedValueOnce(
      new SchedulerJobRunningError('daily-report'),
    );
    const refused = await send('POST', '/jobs/daily-report/take-over', {
      jobId: 'job-1',
    });
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ code: 'automation_running' });
  });

  test('somebody else is refused alike, whether there is such a job or not', async () => {
    const { svc, send } = held(false);
    const answers = await Promise.all(
      ['daily-report', 'absent'].map(async (name) => {
        const response = await send('POST', `/jobs/${name}/take-over`, {
          jobId: 'job-1',
        });
        return [response.status, await json(response)];
      }),
    );
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]![0]).toBe(403);
    expect(svc.takeOverJob).not.toHaveBeenCalled();
  });

  test('the app learns whether to offer a new one', async () => {
    for (const owner of [true, false])
      expect(
        (await json(await held(owner).send('GET', '/status'))).data.maySetUp,
      ).toBe(owner);
  });
});
