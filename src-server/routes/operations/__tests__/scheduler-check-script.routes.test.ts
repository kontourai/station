/**
 * #6862: a check script is a command on Station's computer, so the routes
 * ask for the authority to run commands there on top of the job's own.
 */

import { join } from 'node:path';
import { PAIRING_SCOPE_CODING_EXEC } from '@kontourai/station-contracts/environment-security';
import type { SchedulerManualRunReceipt } from '@kontourai/station-contracts/scheduler';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { setGrantedPairingScope } from '../../../security/pairing-route-scopes.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { CheckScriptHeldError } from '../../../services/scheduling/check-script.js';
import { createSchedulerLedger } from '../../../services/scheduling/scheduler-ledger.js';
import { SchedulerService } from '../../../services/scheduling/scheduler-service.js';
import { createSchedulerRoutes } from '../scheduler.js';

const makeTempDir = trackTempDirs();

type Caller = 'operator' | 'device' | 'device-with-exec' | 'agent';

function setup(
  caller: Caller,
  { on = true, supported = true, stored = {} } = {},
) {
  const createJob = vi.fn(async (_opts: unknown) => ({
    output: 'created',
    name: 'digest',
  }));
  const editJob = vi.fn(async (..._args: unknown[]) => 'updated');
  const runJob = vi.fn(
    async (..._args: unknown[]): Promise<SchedulerManualRunReceipt> => ({
      outcome: 'completed',
      message: 'done',
    }),
  );
  const enableJob = vi.fn(async (..._args: unknown[]) => undefined);
  const disableJob = vi.fn(async (..._args: unknown[]) => undefined);
  const removeJob = vi.fn(async (..._args: unknown[]) => undefined);
  const app = new Hono();
  app.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      kind: caller === 'agent' ? 'internal' : 'credential',
      credential: 'synthetic',
      source: 'bearer',
      authority:
        caller === 'operator' || caller === 'agent'
          ? 'operator-credential'
          : 'device-credential',
    });
    setGrantedPairingScope(
      c as never,
      caller === 'device-with-exec'
        ? `orchestration:operate ${PAIRING_SCOPE_CODING_EXEC}`
        : 'orchestration:operate',
    );
    await next();
  });
  app.route(
    '/',
    createSchedulerRoutes(
      {
        createJob,
        editJob,
        runJob,
        enableJob,
        disableJob,
        removeJob,
        listJobs: async () => [
          { name: 'digest', provider: 'built-in', prompt: 'x', ...stored },
        ],
      } as never,
      { error: vi.fn(), info: vi.fn(), debug: vi.fn() } as never,
      {
        checkScripts: { supported, enabled: () => on },
        admitAutomationTarget: () => ({
          ok: true,
          createdBy: { userId: 'person' },
        }),
      },
    ),
  );
  const send = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return {
    send,
    createJob,
    editJob,
    runJob,
    enableJob,
    disableJob,
    removeJob,
  };
}

const check = { script: 'exit 42', timeoutSecs: 30 };
const create = { name: 'digest', prompt: 'x', cron: '0 9 * * *' };
const target = { kind: 'dedicated', agent: 'helper' };

describe('who may set a check script', () => {
  test.each([
    ['operator', 200],
    ['device-with-exec', 200],
    ['device', 403],
    ['agent', 403],
  ] as const)('%s: %s on create and edit', async (caller, status) => {
    const { send, createJob, editJob } = setup(caller);
    const created = await send('POST', '/jobs', { ...create, check });
    const edited = await send('PUT', '/jobs/digest', { check });
    expect([created.status, edited.status]).toEqual([status, status]);
    expect(createJob).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
    expect(editJob).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
    if (status === 200)
      expect(createJob.mock.calls[0]![0]).toMatchObject({ check });
    else
      expect(await created.json()).toMatchObject({
        code: 'command-not-granted',
        persisted: false,
      });
  });

  test.each(['device', 'agent'] as const)(
    '%s: nothing that starts or changes a job that has one, judged on the stored job',
    async (caller) => {
      const { send, editJob, runJob, enableJob, disableJob, removeJob } = setup(
        caller,
        { stored: { check } },
      );
      const refused = [
        await send('POST', '/jobs/digest/run', {}),
        await send('PUT', '/jobs/digest/enable'),
        await send('PUT', '/jobs/digest', { enabled: true }),
        await send('PUT', '/jobs/digest', { prompt: 'y' }),
        await send('PUT', '/jobs/digest', { cron: '* * * * *' }),
        await send('PUT', '/jobs/digest', { retryCount: 3 }),
        await send('PUT', '/jobs/digest', { target }),
        await send('PUT', '/jobs/digest', { check: null }),
        await send('PUT', '/jobs/digest', { enabled: false, prompt: 'y' }),
      ];
      for (const response of refused) {
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({
          code: 'command-not-granted',
          persisted: false,
        });
      }
      expect(runJob).not.toHaveBeenCalled();
      expect(enableJob).not.toHaveBeenCalled();
      expect(editJob).not.toHaveBeenCalled();
      // Stopping one stays as open as it was.
      expect((await send('PUT', '/jobs/digest/disable')).status).toBe(200);
      expect(
        (await send('PUT', '/jobs/digest', { enabled: false })).status,
      ).toBe(200);
      expect((await send('DELETE', '/jobs/digest')).status).toBe(200);
      expect(disableJob).toHaveBeenCalledTimes(1);
      expect(editJob).toHaveBeenCalledTimes(1);
      expect(removeJob).toHaveBeenCalledTimes(1);
    },
  );

  test.each(['operator', 'device-with-exec'] as const)(
    '%s may run, resume and edit it, and remove its check with check scripts off',
    async (caller) => {
      const { send, editJob } = setup(caller, { stored: { check } });
      for (const response of [
        await send('POST', '/jobs/digest/run', {}),
        await send('PUT', '/jobs/digest/enable'),
        await send('PUT', '/jobs/digest', { prompt: 'y', target }),
      ])
        expect(response.status).toBe(200);
      expect(editJob).toHaveBeenCalledTimes(1);
      const off = setup(caller, { on: false, stored: { check } });
      expect(
        (await off.send('PUT', '/jobs/digest', { check: null })).status,
      ).toBe(200);
    },
  );

  test('a device without it still manages a job that has none', async () => {
    const { send } = setup('device');
    for (const response of [
      await send('POST', '/jobs', create),
      await send('POST', '/jobs/digest/run', {}),
      await send('PUT', '/jobs/digest/enable'),
      await send('PUT', '/jobs/digest', { prompt: 'y', target }),
    ])
      expect(response.status).toBe(200);
  });
});

test('a job that gained a check since the route read it is not started on that reading', async () => {
  const scheduler = new SchedulerService({
    logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } as never,
    builtin: {
      ledger: createSchedulerLedger({
        directory: join(makeTempDir('station-check-race-'), 'scheduler'),
      }),
      turnAdapter: { invoke: vi.fn() },
      checkScripts: {
        supported: true,
        enabled: () => true,
        folderFor: async () => '/',
      },
    },
  });
  try {
    await scheduler.addJob({ ...create });
    const [seen] = await scheduler.listJobs();
    await scheduler.editJob('digest', { check });
    for (const act of [
      () => scheduler.runJob('digest', seen),
      () => scheduler.enableJob('digest', seen),
      () => scheduler.editJob('digest', { prompt: 'y' }, seen),
    ])
      await expect(act()).rejects.toThrow(/changed since/);
    expect(await scheduler.getJobLogs('digest')).toEqual([]);
  } finally {
    await scheduler.stop();
  }
});

test('check scripts turned off refuses setting or running one, naming the setting, and stores nothing', async () => {
  const { send, createJob, editJob, runJob } = setup('operator', {
    on: false,
    stored: { check },
  });
  runJob.mockRejectedValue(new CheckScriptHeldError('setting-off'));
  for (const response of [
    await send('POST', '/jobs', { ...create, check }),
    await send('PUT', '/jobs/digest', { check }),
    await send('POST', '/jobs/digest/run', {}),
  ]) {
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'check_scripts_off',
      error: expect.stringContaining('Check scripts setting'),
      settingsPath: '/settings?view=agent-runs&highlight=check-scripts',
      persisted: false,
    });
  }
  expect(createJob).not.toHaveBeenCalled();
  expect(editJob).not.toHaveBeenCalled();
});

test.each([
  ['unsupported', 'check_scripts_unsupported'],
  ['needs-review', 'check_script_review_required'],
] as const)('a run held as %s answers 409 %s', async (hold, code) => {
  const { send, runJob } = setup('operator', { stored: { check } });
  runJob.mockRejectedValue(new CheckScriptHeldError(hold));
  const response = await send('POST', '/jobs/digest/run', {});
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code, persisted: false });
});

test('a computer that cannot run one refuses to store it', async () => {
  const { send, createJob } = setup('operator', { supported: false });
  const response = await send('POST', '/jobs', { ...create, check });
  expect(response.status).toBe(409);
  expect(createJob).not.toHaveBeenCalled();
});

test.each([
  { script: '   ' },
  { script: 'x'.repeat(8_001) },
  { script: 'exit 0', timeoutSecs: 601 },
  { script: 'exit 0', cwd: '/' },
])('an invalid check is refused: %#', async (invalid) => {
  const { send, createJob } = setup('operator');
  const response = await send('POST', '/jobs', { ...create, check: invalid });
  expect(response.status).toBe(400);
  expect(createJob).not.toHaveBeenCalled();
});

test('a manual run the setting stopped after it began answers refused, naming the setting', async () => {
  const { send, runJob } = setup('operator', { stored: { check } });
  runJob.mockResolvedValue({
    outcome: 'refused',
    message: 'The Check scripts setting is off.',
    runId: 'schedule:built-in:digest:r-1',
  });
  const response = await send('POST', '/jobs/digest/run', {});
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({
    code: 'scheduler_run_refused',
    error: expect.stringContaining('Check scripts setting'),
  });
});
