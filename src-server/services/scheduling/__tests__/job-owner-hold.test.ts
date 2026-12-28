/**
 * An automation runs an Agent, and an Agent answers only its Station's owner:
 * whose automations run, what a held one says, and how the owner takes one
 * over. Real scheduler and SQLite ledger.
 */
import { join } from 'node:path';
import type { SchedulerAutomationTarget } from '@kontourai/station-contracts/scheduler';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  BuiltinScheduler,
  SchedulerJobNotFoundError,
  SchedulerJobNotOwnersError,
} from '../builtin-scheduler.js';
import {
  JOB_WONT_RUN_REASON,
  type JobOwnership,
  jobOwnerHolds,
} from '../job-owner-hold.js';
import { createSchedulerLedger } from '../scheduler-ledger.js';

const OWNER = 'human:local:operator';
const OLD_PHONE = 'human:device:old-phone';
const FORGOTTEN_PHONE = 'human:device:forgotten';
const MEMBER = 'human:tailscale-serve:sam@example.test';

const makeTempDir = trackTempDirs();
const schedulers: BuiltinScheduler[] = [];
afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) await scheduler.stop();
});

interface Seed {
  name: string;
  by?: string;
  target?: SchedulerAutomationTarget;
  enabled?: boolean;
}

/** A Station with these automations, each due since a minute ago. */
function station(seeds: readonly Seed[]) {
  const directory = join(makeTempDir('station-owner-hold-'), 'scheduler');
  const seed = createSchedulerLedger({ directory });
  for (const { name, by, target, enabled = true } of seeds)
    expect(
      seed.create({
        name,
        schedule: { kind: 'every', everyMs: 60_000 },
        prompt: `do ${name}`,
        enabled,
        createdAt: new Date(Date.now() - 90_000).toISOString(),
        ...(by ? { createdBy: { userId: by } } : {}),
        ...(target ? { target } : {}),
      }).kind,
    ).toBe('created');
  seed.close();
  const people = { others: false, before: false, unreadable: false };
  /** Whose devices the owner answered "It's mine" for. */
  const confirmed = new Set<string>();
  const ownership: JobOwnership = {
    owner: { userId: OWNER },
    isOwner: (id) => id === OWNER || id === OLD_PHONE || confirmed.has(id),
    mayBeOwners: (id) => id === FORGOTTEN_PHONE,
    othersEver: () => people.before,
    othersHere: () => {
      if (people.unreadable) throw new Error('EIO');
      return people.others;
    },
  };
  /** Starts it anew, as after an update or a restart. */
  const start = () => {
    const ran: string[] = [];
    const bells = vi.fn().mockResolvedValue(undefined);
    const ledger = createSchedulerLedger({ directory });
    const scheduler = new BuiltinScheduler({
      ledger,
      jobOwnership: ownership,
      turnAdapter: {
        invoke: async (input: { prompt: string }) => {
          ran.push(input.prompt);
          return { kind: 'completed', output: 'done' };
        },
      } as never,
      conversationRuns: {
        run: async (input) => {
          ran.push(input.prompt);
          return { kind: 'completed', output: '{}', conversationId: 'chat-1' };
        },
      },
      notificationService: {
        dispatch: (_operation: string, task: () => Promise<unknown>) => {
          void task().catch(() => undefined);
          return true;
        },
        schedule: bells,
      } as never,
    });
    schedulers.push(scheduler);
    const job = async (name: string) =>
      (await scheduler.listJobs()).find(
        (candidate) => candidate.name === name,
      )!;
    return { scheduler, ledger, ran, bells, job };
  };
  return { people, confirmed, start };
}

describe('whose automations run', () => {
  test('the owner’s, also one an older device of theirs set up', async () => {
    const { people, start } = station([
      { name: 'mine', by: OWNER },
      { name: 'from-my-old-phone', by: OLD_PHONE },
    ]);
    people.others = true;
    const { scheduler, ran, job } = start();
    scheduler.start();
    await vi.waitFor(() =>
      expect([...ran].sort()).toEqual(['do from-my-old-phone', 'do mine']),
    );
    for (const name of ['mine', 'from-my-old-phone'])
      expect(await job(name)).not.toHaveProperty('wontRun');
  });

  test('somebody else’s starts nothing, says so, and is left as it was', async () => {
    const { start } = station([
      { name: 'theirs', by: MEMBER },
      { name: 'mine', by: OWNER },
    ]);
    const { scheduler, ledger, ran, bells, job } = start();
    scheduler.start();
    await vi.waitFor(() => expect(ran).toEqual(['do mine']));
    const theirs = await job('theirs');
    expect(theirs).toMatchObject({
      wontRun: 'another-person',
      enabled: true,
      nextRun: undefined,
      createdBy: { userId: MEMBER },
    });
    await expect(
      scheduler.runJob('theirs', theirs.unattendedPrincipal!.jobId),
    ).rejects.toThrow(JOB_WONT_RUN_REASON['another-person']);
    // It didn't fail: there is no run, and nobody is rung about one.
    expect(ledger.logs('theirs')).toEqual({ kind: 'available', value: [] });
    expect(bells).not.toHaveBeenCalled();
  });

  test('one that failed or paused itself before asks for one thing, not two', async () => {
    const { start } = station([
      { name: 'theirs', by: MEMBER },
      { name: 'mine', by: OWNER },
    ]);
    const { scheduler, ledger, job } = start();
    const views = ledger.listViews.bind(ledger);
    // Both as a list read has them after failed runs.
    vi.spyOn(ledger, 'listViews').mockImplementation(() => {
      const read = views();
      return read.kind === 'available'
        ? {
            ...read,
            value: read.value.map((view) => ({
              ...view,
              consecutiveFailures: 5,
              pausedItself: { failures: 5, at: '2026-12-24T00:00:00.000Z' },
            })),
          }
        : read;
    });
    expect(await scheduler.listJobs()).toHaveLength(2);
    // What an inbox counts by itself.
    const theirs = await job('theirs');
    expect(theirs).toMatchObject({ wontRun: 'another-person' });
    expect(theirs).not.toHaveProperty('consecutiveFailures');
    expect(theirs).not.toHaveProperty('pausedItself');
    expect(await job('mine')).toMatchObject({
      consecutiveFailures: 5,
      pausedItself: { failures: 5 },
    });
  });

  test('one “It’s mine” settles every automation under that login at once', async () => {
    const { confirmed, start } = station([
      { name: 'first', by: MEMBER },
      { name: 'second', by: MEMBER },
      { name: 'third', by: MEMBER },
    ]);
    const { scheduler } = start();
    const held = async () =>
      (await scheduler.listJobs()).map(({ wontRun }) => wontRun);
    expect(await held()).toEqual(Array(3).fill('another-person'));
    confirmed.add(MEMBER);
    // Without a restart, and nothing to press for each.
    expect(await held()).toEqual(Array(3).fill(undefined));
    await scheduler.runJob('second');
  });

  test('none is stored that would not run', async () => {
    const { start } = station([]);
    const { scheduler } = start();
    for (const createdBy of [undefined, { userId: MEMBER }])
      await expect(
        scheduler.createJob({
          name: 'digest',
          cron: '0 9 * * *',
          prompt: 'x',
          ...(createdBy ? { createdBy } : {}),
        }),
      ).rejects.toThrow(SchedulerJobNotOwnersError);
    expect(await scheduler.listJobs()).toEqual([]);
    await scheduler.createJob({
      name: 'digest',
      cron: '0 9 * * *',
      prompt: 'x',
      createdBy: { userId: OWNER },
    });
    expect(await scheduler.listJobs()).toHaveLength(1);
  });

  test('an event from outside starts none either', async () => {
    const tokenId = 'a'.repeat(32);
    const { start } = station([]);
    const { scheduler, ledger } = start();
    ledger.create({
      name: 'on-event',
      eventTrigger: { kind: 'inbound-webhook', tokenId } as never,
      prompt: 'x',
      enabled: true,
      createdAt: new Date().toISOString(),
      createdBy: { userId: MEMBER },
      target: { kind: 'conversation', conversationId: 'chat-1' },
    });
    expect(
      scheduler.startWebhookEvent('on-event', { tokenId, allows: () => true }),
    ).toBeUndefined();
    expect(ledger.logs('on-event')).toEqual({ kind: 'available', value: [] });
  });
});

describe('one nobody is recorded for', () => {
  test('is the owner’s while they are alone, and stays so when somebody joins', async () => {
    const { people, start } = station([{ name: 'old' }]);
    const first = start();
    first.scheduler.start();
    await vi.waitFor(() => expect(first.ran).toEqual(['do old']));
    expect(await first.job('old')).toMatchObject({
      createdBy: { userId: OWNER },
      // So that it can be explained later.
      ownerSince: { how: 'alone', at: expect.any(String) },
    });
    await first.scheduler.stop();

    people.others = true;
    const second = start();
    second.scheduler.start();
    const job = await second.job('old');
    expect(job).not.toHaveProperty('wontRun');
    expect(job.nextRun).toBeTruthy();
  });

  test('a phone Station has forgotten counts the same: the owner’s while they are alone', async () => {
    const { people, start } = station([
      { name: 'from-it', by: FORGOTTEN_PHONE },
      { name: 'theirs', by: MEMBER },
    ]);
    const first = start();
    first.scheduler.start();
    await vi.waitFor(() => expect(first.ran).toEqual(['do from-it']));
    expect(await first.job('from-it')).toMatchObject({
      createdBy: { userId: OWNER },
      ownerSince: { how: 'alone', from: FORGOTTEN_PHONE },
    });
    // Somebody Station does know stays somebody else, also when they are gone.
    expect(await first.job('theirs')).toMatchObject({
      createdBy: { userId: MEMBER },
      wontRun: 'another-person',
    });
    await first.scheduler.stop();
    people.others = true;
    expect(await start().job('from-it')).not.toHaveProperty('wontRun');
  });

  test('one from a forgotten phone asks when somebody else was here before; one without a creator does not', async () => {
    const { people, start } = station([
      { name: 'from-it', by: FORGOTTEN_PHONE },
      { name: 'old' },
    ]);
    people.before = true;
    const { scheduler, ran, job } = start();
    scheduler.start();
    await vi.waitFor(() => expect(ran).toEqual(['do old']));
    expect(await job('from-it')).toMatchObject({
      createdBy: { userId: FORGOTTEN_PHONE },
      wontRun: 'no-creator',
    });
  });

  test('with other people here, one from a forgotten phone says that nobody is known for it', async () => {
    const { people, start } = station([
      { name: 'from-it', by: FORGOTTEN_PHONE },
    ]);
    people.others = true;
    const { scheduler, ran, job } = start();
    scheduler.start();
    expect(await job('from-it')).toMatchObject({ wontRun: 'no-creator' });
    expect(ran).toEqual([]);
  });

  test('starts nothing while other people are here, and runs again once they are gone', async () => {
    const { people, start } = station([{ name: 'old' }]);
    people.others = true;
    const first = start();
    first.scheduler.start();
    expect(await first.job('old')).toMatchObject({
      wontRun: 'no-creator',
      enabled: true,
    });
    expect(first.ran).toEqual([]);
    await first.scheduler.stop();

    people.others = false;
    const second = start();
    second.scheduler.start();
    await vi.waitFor(() => expect(second.ran).toEqual(['do old']));
  });

  test('waits, and says so, while Station cannot read who is here', async () => {
    const { people, start } = station([{ name: 'old' }]);
    people.unreadable = true;
    const first = start();
    first.scheduler.start();
    expect(await first.job('old')).toMatchObject({ wontRun: 'no-creator' });
    expect(first.ran).toEqual([]);
    await first.scheduler.stop();

    people.unreadable = false;
    const second = start();
    second.scheduler.start();
    await vi.waitFor(() => expect(second.ran).toEqual(['do old']));
  });
});

describe('taking one over', () => {
  const take = async (
    { scheduler, job }: ReturnType<ReturnType<typeof station>['start']>,
    name: string,
    runTarget?: SchedulerAutomationTarget,
  ) =>
    scheduler.takeOverJob(name, {
      jobId: (await job(name)).unattendedPrincipal!.jobId,
      owner: { userId: OWNER },
      ...(runTarget ? { runTarget } : {}),
    });

  test('makes it the owner’s, from its next time on', async () => {
    const { start } = station([{ name: 'theirs', by: MEMBER }]);
    const held = start();
    const before = Date.now();
    await take(held, 'theirs');
    const job = await held.job('theirs');
    expect(job).toMatchObject({
      createdBy: { userId: OWNER },
      ownerSince: { how: 'taken-over', from: MEMBER },
      enabled: true,
      prompt: 'do theirs',
    });
    expect(job).not.toHaveProperty('wontRun');
    expect(Date.parse(job.ownerSince!.at)).toBeGreaterThanOrEqual(before);
    // What came due while it was held is not made up for.
    expect(Date.parse(job.nextRun!)).toBeGreaterThan(Date.now());
    held.scheduler.start();
    await held.scheduler.stop();
    expect(held.ran).toEqual([]);
    // It runs like any other from here on.
    const later = start();
    await later.scheduler.runJob('theirs');
    expect(later.ran).toEqual(['do theirs']);
  });

  test('keeps one that was off turned off, and says when nobody was recorded', async () => {
    const { people, start } = station([{ name: 'old', enabled: false }]);
    people.others = true;
    const held = start();
    await take(held, 'old');
    const job = await held.job('old');
    expect(job.enabled).toBe(false);
    expect(job.ownerSince).toEqual({
      at: expect.any(String),
      how: 'taken-over',
    });
  });

  test('sends its runs where it is told to, not to somebody else’s chat', async () => {
    const { start } = station([
      {
        name: 'theirs',
        by: MEMBER,
        target: { kind: 'conversation', conversationId: 'their-chat' },
      },
    ]);
    const held = start();
    await take(held, 'theirs', { kind: 'dedicated', agent: 'writer' });
    expect((await held.job('theirs')).target).toEqual({
      kind: 'dedicated',
      agent: 'writer',
    });
  });

  test('is for a job that won’t run, once, and for the very one that was seen', async () => {
    const { start } = station([
      { name: 'theirs', by: MEMBER },
      { name: 'mine', by: OWNER },
    ]);
    const held = start();
    await expect(take(held, 'mine')).rejects.toThrow(SchedulerJobNotFoundError);
    await expect(
      held.scheduler.takeOverJob('theirs', {
        jobId: 'another-one',
        owner: { userId: OWNER },
      }),
    ).rejects.toThrow(SchedulerJobNotFoundError);
    await take(held, 'theirs');
    await expect(take(held, 'theirs')).rejects.toThrow(
      SchedulerJobNotFoundError,
    );
  });
});

test.each([
  ['asked about', () => true],
  [
    'nobody can ask about now',
    (): boolean => {
      throw new Error('EIO');
    },
  ],
])(
  'a phone that counts as the owner’s but is one %s: its automation waits unless they were always alone here',
  (_what, isAsked) => {
    const held = (ever: boolean) =>
      jobOwnerHolds({
        owner: { userId: OWNER },
        isOwner: () => true,
        isAsked,
        othersHere: () => false,
        othersEver: () => ever,
      })({ name: 'phone', createdBy: { userId: 'human:device:phone' } });
    expect(held(true)).toBe('no-creator');
    expect(held(false)).toBeUndefined();
  },
);
