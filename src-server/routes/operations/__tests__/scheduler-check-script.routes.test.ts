/**
 * #6862: a check script is a command on Station's computer, so the routes
 * ask for the authority to run commands there on top of the job's own.
 */
import { PAIRING_SCOPE_CODING_EXEC } from '@kontourai/station-contracts/environment-security';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { setGrantedPairingScope } from '../../../security/pairing-route-scopes.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { createSchedulerRoutes } from '../scheduler.js';

type Caller = 'operator' | 'device' | 'device-with-exec' | 'agent';

function setup(caller: Caller, preview = true, stored = {}) {
  const createJob = vi.fn(async (_opts: unknown) => ({
    output: 'created',
    name: 'digest',
  }));
  const editJob = vi.fn(async (..._args: unknown[]) => 'updated');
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
        listJobs: async () => [
          { name: 'digest', provider: 'built-in', prompt: 'x', ...stored },
        ],
      } as never,
      { error: vi.fn(), info: vi.fn(), debug: vi.fn() } as never,
      {
        checkScriptsPreview: {
          select: (branches) =>
            preview ? branches.enabled() : branches.disabled(),
        },
        admitAutomationTarget: () => ({
          ok: true,
          createdBy: { userId: 'person' },
        }),
      },
    ),
  );
  const send = (method: string, path: string, body: unknown) =>
    app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { send, createJob, editJob };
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

  test('the same device may still create and edit a job without one, and remove one', async () => {
    const { send, editJob } = setup('device', true, { check });
    expect((await send('POST', '/jobs', create)).status).toBe(200);
    expect((await send('PUT', '/jobs/digest', { prompt: 'y' })).status).toBe(
      200,
    );
    expect((await send('PUT', '/jobs/digest', { check: null })).status).toBe(
      200,
    );
    expect(editJob).toHaveBeenCalledTimes(2);
  });

  test('moving a job moves where its script runs, so that is refused too', async () => {
    const { send, editJob } = setup('device', true, { check });
    expect((await send('PUT', '/jobs/digest', { target })).status).toBe(403);
    expect(editJob).not.toHaveBeenCalled();
    expect(
      (await send('PUT', '/jobs/digest', { target, check: null })).status,
    ).toBe(200);
  });
});

test('the preview turned off refuses a script by name, and stores nothing', async () => {
  const { send, createJob, editJob } = setup('operator', false, { check });
  for (const response of [
    await send('POST', '/jobs', { ...create, check }),
    await send('PUT', '/jobs/digest', { check }),
  ]) {
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      code: 'feature_preview_disabled',
      previewId: 'scheduled-check-scripts',
      persisted: false,
    });
  }
  expect(createJob).not.toHaveBeenCalled();
  expect(editJob).not.toHaveBeenCalled();
  expect((await send('PUT', '/jobs/digest', { check: null })).status).toBe(200);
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
