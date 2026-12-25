import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createSchedulerLedger } from '../scheduler-ledger.js';
import { SchedulerService } from '../scheduler-service.js';

const temp = trackTempDirs();
const logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as never;

function setup() {
  const directory = temp('scheduler-project-deletion-');
  const ledger = createSchedulerLedger({ directory });
  const scheduler = new SchedulerService({
    logger,
    builtin: { ledger, turnAdapter: { invoke: vi.fn() } },
  });
  const create = (name: string, projectId: string) =>
    ledger.create({
      name,
      prompt: 'Write the tide report',
      enabled: true,
      projectId,
      createdAt: '2026-12-01T09:00:00.000Z',
    } as never);
  const jobs = async () =>
    (await scheduler.listBuiltinJobs()).map(({ name, projectId }) => [
      name,
      projectId,
    ]);
  const idOf = async (name: string) =>
    (await scheduler.listBuiltinJobs()).find((job) => job.name === name)!
      .unattendedPrincipal!.jobId;
  /** One finished run, so there is history to keep or to lose. */
  const run = (name: string) => {
    const claimed = ledger.claimManual(name, Date.parse('2026-12-01T10:00Z'));
    if (claimed.kind !== 'claimed') throw new Error(claimed.kind);
    claimed.receipt.beginInvocation();
    claimed.receipt.settle({
      success: true,
      state: 'completed',
      completedAt: '2026-12-01T10:00:05.000Z',
      durationSecs: 5,
      terminal: true,
    });
  };
  /** Straight from the file: a removed job's history can't be asked for. */
  const runs = (name: string) => {
    const db = new DatabaseSync(join(directory, 'scheduler.sqlite'));
    try {
      return Number(
        db
          .prepare('SELECT COUNT(*) AS n FROM scheduler_logs WHERE job_name=?')
          .get(name)?.n,
      );
    } finally {
      db.close();
    }
  };
  return { ledger, scheduler, create, jobs, idOf, run, runs };
}

test('a schedule that moved to another Project survives the deletion of its old one', async () => {
  const f = setup();
  f.create('digest', 'id-pier');
  f.create('report', 'id-pier');
  f.run('digest');
  f.run('report');
  const ids = [await f.idOf('digest'), await f.idOf('report')];
  // The deletion of Pier began. Before it is finished, somebody chooses
  // another Project for one of its schedules.
  expect(f.ledger.update('digest', { projectId: 'id-atlas' }).kind).toBe(
    'updated',
  );

  expect(await f.scheduler.forgetJobs('id-pier', ids)).toBe(true);

  expect(await f.jobs()).toEqual([['digest', 'id-atlas']]);
  expect(f.runs('digest')).toBe(1);
  expect(f.runs('report')).toBe(0);
  // Safe to repeat.
  expect(await f.scheduler.forgetJobs('id-pier', ids)).toBe(true);
  expect(await f.jobs()).toEqual([['digest', 'id-atlas']]);
  f.ledger.close();
});

test('while a schedule of the deleted Project is running, the rest waits for it', async () => {
  const f = setup();
  f.create('digest', 'id-pier');
  const ids = [await f.idOf('digest')];
  const claimed = f.ledger.claimManual('digest', Date.now());
  if (claimed.kind !== 'claimed') throw new Error(claimed.kind);
  claimed.receipt.beginInvocation();
  expect(await f.scheduler.forgetJobs('id-pier', ids)).toBe(false);
  expect(await f.jobs()).toEqual([]);
  claimed.receipt.settle({
    success: true,
    state: 'completed',
    completedAt: new Date().toISOString(),
    durationSecs: 1,
    terminal: true,
  });
  expect(f.runs('digest')).toBe(1);
  expect(await f.scheduler.forgetJobs('id-pier', ids)).toBe(true);
  expect(f.runs('digest')).toBe(0);
  f.ledger.close();
});

test('one schedule that cannot be removed does not keep the others', async () => {
  const f = setup();
  f.create('digest', 'id-pier');
  f.create('report', 'id-pier');
  f.run('report');
  const ids = [await f.idOf('digest'), await f.idOf('report')];
  const remove = f.ledger.remove.bind(f.ledger);
  f.ledger.remove = (name, id) =>
    name === 'digest' ? { kind: 'busy' } : remove(name, id);
  await expect(f.scheduler.forgetJobs('id-pier', ids)).rejects.toThrow();
  expect(await f.jobs()).toEqual([['digest', 'id-pier']]);
  expect(f.runs('report')).toBe(0);
  f.ledger.remove = remove;
  expect(await f.scheduler.forgetJobs('id-pier', ids)).toBe(true);
  expect(await f.jobs()).toEqual([]);
  f.ledger.close();
});

test('the history of a schedule somebody deleted before goes with its Project', async () => {
  const f = setup();
  f.create('digest', 'id-pier');
  f.create('elsewhere', 'id-atlas');
  f.run('digest');
  f.run('elsewhere');
  await f.scheduler.removeJob('digest');
  await f.scheduler.removeJob('elsewhere');
  // Deleting a schedule keeps its history while its Project is there.
  expect(f.runs('digest')).toBe(1);

  expect(await f.scheduler.forgetJobs('id-pier', [])).toBe(true);

  expect(f.runs('digest')).toBe(0);
  expect(f.runs('elsewhere')).toBe(1);
  f.ledger.close();
});
