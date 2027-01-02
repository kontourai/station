/**
 * An automation that stops at a tool nobody is there to allow, in Needs you:
 * read from the real scheduler, and there until its owner decides.
 */
import { isAcknowledgeableAttentionKind } from '@kontourai/station-contracts/attention';
import { SCHEDULER_TOOL_NOT_ALLOWED_CODE } from '@kontourai/station-contracts/scheduler';
import { afterEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createAttentionRoutes } from '../../../routes/orchestration/attention.js';
import { BuiltinScheduler } from '../../scheduling/builtin-scheduler.js';
import { createSchedulerLedger } from '../../scheduling/scheduler-ledger.js';
import { AttentionProjectionService } from '../attention-projection.js';

const makeTempDir = trackTempDirs();
const schedulers: BuiltinScheduler[] = [];
afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) await scheduler.stop();
});

async function station() {
  let allowed = false;
  let runs = 0;
  const scheduler = new BuiltinScheduler({
    ledger: createSchedulerLedger({
      directory: makeTempDir('station-stopped-automation-'),
    }),
    turnAdapter: {
      invoke: async () =>
        allowed
          ? { kind: 'completed' as const, output: 'Written.' }
          : {
              kind: 'failed' as const,
              error: `Stopped (${++runs}).`,
              failureCode: SCHEDULER_TOOL_NOT_ALLOWED_CODE,
            },
    },
  });
  schedulers.push(scheduler);
  await scheduler.addJob({
    name: 'opening-hours',
    displayName: 'Opening hours note',
    schedule: { kind: 'every', everyMs: 86_400_000 },
    prompt: 'Write the opening hours down.',
    agent: 'helper',
  });
  const run = async () => {
    // Two runs within one millisecond would look like one moment.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await scheduler.runJob('opening-hours').catch(() => undefined);
  };
  const stopped = async () => (await scheduler.listJobs())[0]!.stoppedAtTool;
  return {
    scheduler,
    run,
    stopped,
    allow: () => {
      allowed = true;
    },
  };
}

describe('an automation that stops at a tool', () => {
  test('keeps saying so from its first stop, with the newest reason', async () => {
    const { run, stopped, scheduler } = await station();
    expect(await stopped()).toBeUndefined();
    await run();
    const first = (await stopped())!;
    expect(first.reason).toBe('Stopped (1).');
    await run();
    expect(await stopped()).toMatchObject({
      at: first.at,
      reason: 'Stopped (2).',
    });
    // A new name or time changes nothing about what it does.
    await scheduler.editJob('opening-hours', { displayName: 'Hours' });
    expect(await stopped()).toBeDefined();
  });

  test.each([
    [
      'it runs in its own chat now',
      async ({ scheduler }: Awaited<ReturnType<typeof station>>) =>
        scheduler.editJob('opening-hours', {
          target: { kind: 'dedicated', agent: 'helper' },
          createdBy: { userId: 'ada' },
        } as never),
    ],
    [
      'it does something else now',
      async ({ scheduler }: Awaited<ReturnType<typeof station>>) =>
        scheduler.editJob('opening-hours', { prompt: 'Read them to me.' }),
    ],
    [
      'a person paused it',
      async ({ scheduler }: Awaited<ReturnType<typeof station>>) =>
        scheduler.disableJob('opening-hours'),
    ],
    [
      'a run worked',
      async (world: Awaited<ReturnType<typeof station>>) => {
        world.allow();
        await world.run();
      },
    ],
  ])('stops saying so once %s', async (_what, decide) => {
    const world = await station();
    await world.run();
    expect(await world.stopped()).toBeDefined();
    await decide(world);
    expect(await world.stopped()).toBeUndefined();
  });

  test('says so again when the change did not help', async () => {
    const { scheduler, run, stopped } = await station();
    await run();
    await scheduler.editJob('opening-hours', { prompt: 'Try it this way.' });
    await run();
    expect(await stopped()).toMatchObject({ reason: 'Stopped (2).' });
  });
});

test('is one thing that needs a person, for those who may open it only', async () => {
  const service = new AttentionProjectionService(
    { list: async () => [] },
    { listSessionReadModel: async () => [] } as never,
    {} as never,
  );
  const app = createAttentionRoutes(service, {
    viewerStoppedAutomations: async (c) =>
      c.req.header('x-person') === 'ada'
        ? [
            {
              jobName: 'opening-hours',
              jobId: 'job-1',
              label: 'Opening hours note',
              at: '2026-12-23T08:00:00.000Z',
              reason: 'Stopped: it wanted to run a command.',
              runId: 'run-2',
            },
          ]
        : [],
  });
  const read = async (person: string) =>
    (
      (await (
        await app.request('/', { headers: { 'x-person': person } })
      ).json()) as { data: { items: unknown[]; needsYouCount: number } }
    ).data;
  expect(await read('ada')).toMatchObject({
    needsYouCount: 1,
    items: [
      {
        id: 'automation-stopped:job-1',
        kind: 'automation-stopped',
        title: 'Opening hours note',
        body: 'Stopped: it wanted to run a command.',
        openHref: '/automations?job=opening-hours&run=run-2',
      },
    ],
  });
  expect(await read('ben')).toMatchObject({ needsYouCount: 0, items: [] });
  // Only its owner's decision takes it away, never "Mark done".
  expect(isAcknowledgeableAttentionKind('automation-stopped')).toBe(false);
});

test('while the scheduler cannot be read the list still answers', async () => {
  const service = new AttentionProjectionService(
    { list: async () => [] },
    { listSessionReadModel: async () => [] } as never,
    {} as never,
  );
  const app = createAttentionRoutes(service, {
    viewerStoppedAutomations: async () => {
      throw new Error('scheduler storage unavailable');
    },
  });
  const response = await app.request('/');
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: { items: [] } });
});

test('automations that stand still are one thing that needs whoever can help, while it is true', async () => {
  let since: string | undefined = '2026-12-27T08:00:00.000Z';
  const app = createAttentionRoutes(
    new AttentionProjectionService(
      { list: async () => [] },
      { listSessionReadModel: async () => [] } as never,
      {} as never,
    ),
    {
      viewerAutomationsStandStillSince: (c) =>
        c.req.header('x-person') === 'ada' ? since : undefined,
    },
  );
  const read = async (person: string) =>
    (
      (await (
        await app.request('/', { headers: { 'x-person': person } })
      ).json()) as { data: { items: unknown[]; needsYouCount: number } }
    ).data;
  expect(await read('ada')).toMatchObject({
    needsYouCount: 1,
    items: [
      {
        kind: 'notice',
        title: "Automations aren't running",
        updatedAt: since,
        openHref: '/automations',
      },
    ],
  });
  expect(await read('ben')).toMatchObject({ needsYouCount: 0, items: [] });
  since = undefined;
  expect(await read('ada')).toMatchObject({ needsYouCount: 0, items: [] });
});
