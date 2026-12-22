/**
 * #6862: a job's check script, run by the real scheduler over a real ledger
 * and a real shell. Work, nothing to do and failure are three recorded
 * outcomes, and only work reaches the agent.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AUTOMATION_RUN_POLICY,
  SCHEDULER_CHECK_LIMITS,
} from '@kontourai/station-contracts/scheduler';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { projectSchedulerLogToRun } from '../../orchestration/run-projection.js';
import {
  BuiltinScheduler,
  type BuiltinSchedulerOptions,
} from '../builtin-scheduler.js';
import { checkScriptsSupported, runCheckScript } from '../check-script.js';
import { createSchedulerLedger } from '../scheduler-ledger.js';

const makeTempDir = trackTempDirs();
const schedulers: BuiltinScheduler[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const scheduler of schedulers.splice(0)) await scheduler.stop();
});

function setup(options: Partial<BuiltinSchedulerOptions> = {}) {
  const home = makeTempDir('station-check-');
  const cwd = makeTempDir('station-check-cwd-');
  const state = { enabled: true };
  const invoke = vi.fn(async (_input: unknown) => ({
    kind: 'completed' as const,
    output: 'agent answer',
  }));
  const schedule = vi.fn(async (..._args: unknown[]) => undefined);
  const scheduler = new BuiltinScheduler({
    ledger: createSchedulerLedger({ directory: join(home, 'scheduler') }),
    turnAdapter: { invoke },
    checkScripts: {
      supported: true,
      enabled: () => state.enabled,
      folderFor: async () => cwd,
    },
    notificationService: {
      dispatch: (_name: string, work: () => Promise<unknown>) => {
        void work();
        return true;
      },
      schedule,
    } as never,
    ...options,
  });
  schedulers.push(scheduler);
  const add = (script: string, extra: Record<string, unknown> = {}) =>
    scheduler.addJob({
      name: 'digest',
      prompt: 'Summarize',
      cron: '0 9 * * *',
      check: { script },
      ...extra,
    });
  const job = async () => (await scheduler.listJobs())[0]!;
  return { home, scheduler, invoke, schedule, state, cwd, add, job };
}

async function ranCheck(...args: Parameters<typeof runCheckScript>) {
  const result = await runCheckScript(...args);
  if ('held' in result) throw new Error(`held: ${result.held}`);
  return result;
}

const gone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

describe.skipIf(process.platform === 'win32')('the three outcomes', () => {
  test('exit 0 is work: the agent runs, after the script, in the job folder', async () => {
    const { scheduler, invoke, cwd, add, job } = setup();
    invoke.mockImplementation(async () => {
      expect(existsSync(join(cwd, 'checked'))).toBe(true);
      return { kind: 'completed', output: 'agent answer' };
    });
    await add('pwd > checked');
    const receipt = await scheduler.runJob('digest');
    expect(receipt.outcome).toBe('completed');
    expect(receipt).not.toHaveProperty('skipped');
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(cwd, 'checked'), 'utf8')).toContain(
      cwd.split('/').at(-1)!,
    );
    const [log] = await scheduler.getJobLogs('digest');
    expect(log).toMatchObject({
      success: true,
      check: { outcome: 'work', exitCode: 0 },
    });
    expect((await job()).recentOutcomes?.outcomes).toEqual(['worked']);
  });

  test('exit 42 is nothing to do: no agent, no failure, no success of the agent', async () => {
    const { scheduler, invoke, schedule, add, job } = setup();
    await add('exit 42');
    const receipt = await scheduler.runJob('digest');
    expect(receipt).toMatchObject({
      outcome: 'completed',
      skipped: 'nothing-to-do',
    });
    expect(invoke).not.toHaveBeenCalled();
    expect(schedule).not.toHaveBeenCalled();
    const [log] = await scheduler.getJobLogs('digest');
    expect(log).toMatchObject({
      success: true,
      skipped: 'nothing-to-do',
      check: { outcome: 'nothing-to-do', exitCode: 42 },
    });
    expect(projectSchedulerLogToRun('built-in', log!)).toMatchObject({
      status: 'completed',
      metadata: { skipped: 'nothing-to-do' },
    });
    const view = await job();
    expect(view.recentOutcomes?.outcomes).toEqual(['nothing-to-do']);
    // The framed prompt says "cover what changed since" this time.
    expect(view.lastSuccessAt).toBeUndefined();
  });

  test.each([
    ['exit 1', 'exit', 'exit code 1'],
    ['exit 10', 'exit', 'exit code 10'],
    ['no-such-command-here', 'exit', 'exit code 127'],
    ['kill -9 $$', 'signal', 'SIGKILL'],
  ])('%s is a visible failure, never quiet', async (script, reason, words) => {
    const { scheduler, invoke, schedule, add, job } = setup();
    await add(script);
    const receipt = await scheduler.runJob('digest');
    expect(receipt.outcome).toBe('failed');
    expect(invoke).not.toHaveBeenCalled();
    const [log] = await scheduler.getJobLogs('digest');
    expect(log).toMatchObject({
      success: false,
      state: 'failed',
      check: { outcome: 'failed', reason },
    });
    expect(log).not.toHaveProperty('skipped');
    expect(log!.error).toContain(words);
    expect((await job()).recentOutcomes?.outcomes).toEqual(['failed']);
    expect(schedule).toHaveBeenCalledWith(
      'scheduler',
      expect.objectContaining({ category: 'job-failure' }),
    );
  });
});

describe.skipIf(process.platform === 'win32')('bounds', () => {
  test('a timeout is a failure and ends every process the script started', async () => {
    const { scheduler, invoke, cwd, add } = setup();
    await add('sleep 60 & echo $! > child; echo $$ > leader; wait', {
      check: {
        script: 'sleep 60 & echo $! > child; echo $$ > leader; wait',
        timeoutSecs: 1,
      },
    });
    await scheduler.runJob('digest');
    expect(invoke).not.toHaveBeenCalled();
    const [log] = await scheduler.getJobLogs('digest');
    expect(log).toMatchObject({
      success: false,
      check: { outcome: 'failed', reason: 'timeout' },
    });
    expect(log!.error).toContain('stopped after 1 second.');
    for (const name of ['child', 'leader'])
      expect(gone(Number(readFileSync(join(cwd, name), 'utf8')))).toBe(true);
  }, 20_000);

  test('too much output is a failure and stops the script', async () => {
    const result = await ranCheck(
      { script: 'while :; do echo 0123456789012345678901234567890; done' },
      makeTempDir('station-check-cwd-'),
    );
    expect(result.record).toMatchObject({
      outcome: 'failed',
      reason: 'output-limit',
    });
    expect(result.error).toContain(
      `${SCHEDULER_CHECK_LIMITS.maxOutputBytes / 1024} KB`,
    );
  }, 20_000);

  test('its output is not kept, and Station credentials are not passed on', async () => {
    vi.stubEnv('STATION_INTERNAL_API_TOKEN', 'boot-secret');
    const { scheduler, cwd, add } = setup();
    await add(
      'env > seen; echo private-output; echo private-error >&2; exit 3',
    );
    await scheduler.runJob('digest');
    vi.unstubAllEnvs();
    expect(readFileSync(join(cwd, 'seen'), 'utf8')).not.toContain(
      'boot-secret',
    );
    expect(JSON.stringify(await scheduler.getJobLogs('digest'))).not.toMatch(
      /private-(output|error)/,
    );
  });

  test('a script that reads gets end of file, and a missing folder is named', async () => {
    const cwd = makeTempDir('station-check-cwd-');
    expect(
      (await ranCheck({ script: 'cat; exit 42' }, cwd)).record.outcome,
    ).toBe('nothing-to-do');
    const missing = await ranCheck({ script: 'exit 0' }, join(cwd, 'missing'));
    expect(missing.record).toMatchObject({
      outcome: 'failed',
      reason: 'could-not-start',
    });
    expect(missing.error).toContain('folder does not exist');
  });
});

describe.skipIf(process.platform === 'win32')('with the scheduler', () => {
  test('the setting turned off holds the job and refuses Run now; it never runs without its check', async () => {
    const { scheduler, invoke, state, add } = setup();
    await add('exit 0', { cron: '* * * * *' });
    state.enabled = false;
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 120_000 });
    scheduler.start();
    await expect(scheduler.runJob('digest')).rejects.toMatchObject({
      hold: 'setting-off',
    });
    expect(await scheduler.getJobLogs('digest')).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
  });

  test('a due run is checked too', async () => {
    const { scheduler, invoke, add } = setup();
    await add('exit 42', { cron: '* * * * *' });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 120_000 });
    scheduler.start();
    await vi.waitFor(async () =>
      expect((await scheduler.getJobLogs('digest'))[0]).toMatchObject({
        manual: false,
        skipped: 'nothing-to-do',
      }),
    );
    expect(invoke).not.toHaveBeenCalled();
  });

  test('repeated check failures pause the job; a check that works again clears them', async () => {
    const { scheduler, cwd, add, job } = setup();
    await add('exit "$(cat code)"');
    const run = async (code: number) => {
      writeFileSync(join(cwd, 'code'), String(code));
      await scheduler.runJob('digest');
    };
    const threshold = AUTOMATION_RUN_POLICY.fatigueFailureThreshold;
    for (let index = 1; index < threshold; index += 1) await run(1);
    expect((await job()).consecutiveFailures).toBe(threshold - 1);
    await run(42);
    expect((await job()).consecutiveFailures).toBe(0);
    for (let index = 0; index < threshold; index += 1) await run(1);
    const paused = await job();
    expect(paused.enabled).toBe(false);
    expect(paused.pausedItself?.reason).toContain('exit code 1');
  });

  test('a quiet run does not clear failures of the agent', async () => {
    const { scheduler, invoke, cwd, add, job } = setup();
    invoke.mockResolvedValue({
      kind: 'definitely-not-invoked',
      error: 'engine missing',
    } as never);
    await add('exit "$(cat code)"');
    writeFileSync(join(cwd, 'code'), '0');
    await scheduler.runJob('digest');
    writeFileSync(join(cwd, 'code'), '42');
    await scheduler.runJob('digest');
    expect((await job()).consecutiveFailures).toBe(1);
  });

  test('a retry after the check found work does not ask again and lose it', async () => {
    const { scheduler, invoke, add } = setup();
    invoke
      .mockResolvedValueOnce({
        kind: 'definitely-not-invoked',
        error: 'busy',
      } as never)
      .mockResolvedValueOnce({ kind: 'completed', output: 'done' });
    // Finds work once, then nothing: a script that records what it has seen.
    await add('[ -f seen ] && exit 42; touch seen', { retryCount: 1 });
    const receipt = await scheduler.runJob('digest');
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(receipt).not.toHaveProperty('skipped');
  });

  test('a check cannot join a monitor, and an edit can remove it', async () => {
    const { scheduler, invoke, add, job } = setup();
    await add('exit 42');
    await scheduler.editJob('digest', { check: null });
    expect(await job()).not.toHaveProperty('check');
    await scheduler.runJob('digest');
    expect(invoke).toHaveBeenCalledTimes(1);
    await expect(
      scheduler.addJob({
        name: 'watch',
        prompt: 'x',
        check: { script: 'exit 0' },
        monitor: {
          kind: 'github-pull-request',
          objective: 'review-ready',
          target: 'https://github.com/example/repo/pull/1',
          projectId: 'p',
          agentId: 'a',
        },
      }),
    ).rejects.toThrow(/check script/);
  });
});

describe.skipIf(process.platform === 'win32')(
  'no process is left behind',
  () => {
    test('a script that exits early takes the child it started with it, before the run settles', async () => {
      const { scheduler, cwd, add } = setup();
      await add('sleep 60 > /dev/null 2>&1 & echo $! > child; exit 42');
      const receipt = await scheduler.runJob('digest');
      expect(receipt.skipped).toBe('nothing-to-do');
      expect(gone(Number(readFileSync(join(cwd, 'child'), 'utf8')))).toBe(true);
    }, 20_000);

    test('the time limit still runs while a child refuses to stop, and it is killed', async () => {
      const cwd = makeTempDir('station-check-cwd-');
      const result = await ranCheck(
        {
          script:
            '/bin/sh -c \'trap "" TERM; echo $$ > child; while :; do sleep 1; done\' > /dev/null 2>&1 & while [ ! -s child ]; do sleep 0.05; done; exit 42',
          timeoutSecs: 1,
        },
        cwd,
      );
      expect(result.record).toMatchObject({
        outcome: 'failed',
        reason: 'timeout',
      });
      expect(gone(Number(readFileSync(join(cwd, 'child'), 'utf8')))).toBe(true);
    }, 20_000);

    // Each leaves the script's process group for a session of its own. The
    // case names what still ties it to the script.
    const detach = (then: string, forks = 'exit if fork; ') =>
      `perl -MPOSIX -e '${forks}POSIX::setsid(); ${forks}open F, ">child"; print F $$; close F; ${then}' > /dev/null 2>&1`;
    const written = 'while [ ! -s child ]; do sleep 0.02; done';
    test.each([
      [
        'its open file',
        `${detach('exec "/usr/bin/env", "-i", "/bin/sleep", "60"')}; ${written}; exit 42`,
      ],
      [
        'its environment',
        `${detach(`POSIX::close(3); exec "${process.execPath}", "-e", "setTimeout(() => {}, 60000)"`)}; ${written}; exit 42`,
      ],
      [
        'its parent, seen while the script ran',
        `${detach('POSIX::close(3); exec "/usr/bin/env", "-i", "/bin/sleep", "60"', '')} & ${written}; sleep 2; exit 42`,
      ],
      [
        'its open file, refusing SIGTERM',
        `${detach('$SIG{TERM} = "IGNORE"; sleep 1 while 1')}; ${written}; exit 42`,
      ],
    ])(
      'a process in a session of its own is ended, known by %s',
      async (_case, script) => {
        const cwd = makeTempDir('station-check-cwd-');
        const bystander = spawn('/bin/sleep', ['60'], {
          detached: true,
          windowsHide: true,
        });
        try {
          const result = await runCheckScript({ script }, cwd);
          expect(result).toMatchObject({
            record: { outcome: 'nothing-to-do' },
          });
          const pid = Number(readFileSync(join(cwd, 'child'), 'utf8'));
          expect(pid).toBeGreaterThan(1);
          expect(gone(pid)).toBe(true);
          expect(gone(bystander.pid!)).toBe(false);
        } finally {
          bystander.kill('SIGKILL');
        }
      },
      30_000,
    );

    // `ps` runs apart from Station and prints times without a zone.
    test.each(['UTC', 'Asia/Tokyo', 'Pacific/Honolulu'])(
      'it is found when Station runs in the time zone %s',
      async (zone) => {
        const original = process.env.TZ;
        process.env.TZ = zone;
        try {
          expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone);
          const cwd = makeTempDir('station-check-cwd-');
          await ranCheck(
            {
              script: `${detach('exec "/usr/bin/env", "-i", "/bin/sleep", "60"')}; ${written}; exit 42`,
            },
            cwd,
          );
          const pid = Number(readFileSync(join(cwd, 'child'), 'utf8'));
          expect(pid).toBeGreaterThan(1);
          expect(gone(pid)).toBe(true);
        } finally {
          if (original === undefined) delete process.env.TZ;
          else process.env.TZ = original;
        }
      },
      30_000,
    );
  },
);

describe.skipIf(process.platform === 'win32')('retries', () => {
  const notStarted = {
    kind: 'definitely-not-invoked',
    error: 'busy',
  } as never;

  test.each([
    ['failed', 'exit 7', undefined],
    ['timed out', 'sleep 30', 1],
  ])(
    'a check that %s ends the occurrence: a quiet second try cannot hide it',
    async (_case, first, timeoutSecs) => {
      const { scheduler, invoke, add, job } = setup();
      const script = `[ -f seen ] && exit 42; touch seen; ${first}`;
      await add(script, {
        retryCount: 3,
        check: { script, ...(timeoutSecs ? { timeoutSecs } : {}) },
      });
      const receipt = await scheduler.runJob('digest');
      expect(receipt.outcome).toBe('failed');
      expect(receipt).not.toHaveProperty('skipped');
      expect(invoke).not.toHaveBeenCalled();
      const logs = await scheduler.getJobLogs('digest');
      expect(logs).toHaveLength(1);
      expect((await job()).recentOutcomes?.outcomes).toEqual(['failed']);
      expect(projectSchedulerLogToRun('built-in', logs[0]!).retryEligible).toBe(
        false,
      );
    },
    20_000,
  );

  test('the setting turned off after the check found work stops the agent', async () => {
    const cwd = makeTempDir('station-check-cwd-');
    const { scheduler, invoke, add } = setup({
      checkScripts: {
        supported: true,
        enabled: () => !existsSync(join(cwd, 'off')),
        folderFor: async () => cwd,
      },
    });
    await add('touch off; exit 0');
    expect((await scheduler.runJob('digest')).outcome).toBe('refused');
    expect(invoke).not.toHaveBeenCalled();
  });

  test('a scheduled run with no tries left is recorded as skipped for the setting, not as failed', async () => {
    const cwd = makeTempDir('station-check-cwd-');
    const { scheduler, invoke, schedule, add, job } = setup({
      checkScripts: {
        supported: true,
        enabled: () => !existsSync(join(cwd, 'off')),
        folderFor: async () => cwd,
      },
    });
    await add('touch off; exit 0', { cron: '* * * * *' });
    const events: unknown[] = [];
    scheduler.subscribe((event) => events.push(JSON.parse(event)));
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 120_000 });
    scheduler.start();
    await vi.waitFor(async () =>
      expect((await scheduler.getJobLogs('digest'))[0]?.state).toBe('failed'),
    );
    const [log] = await scheduler.getJobLogs('digest');
    expect(log).toMatchObject({
      manual: false,
      skipped: 'held',
      check: { outcome: 'work' },
      error: expect.stringMatching(/^The Check scripts setting is off/),
    });
    const run = projectSchedulerLogToRun('built-in', log!);
    expect(run.failureKind).toBeUndefined();
    expect(run.retryEligible).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
    expect((await job()).recentOutcomes?.outcomes).toEqual(['skipped']);
    expect((await job()).consecutiveFailures).toBe(0);
    expect((await scheduler.getStats()).jobs[0]).toMatchObject({
      total: 0,
      failures: 0,
      held: 1,
    });
    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({
          event: 'job.deferred',
          disposition: 'released',
        }),
      ),
    );
    expect(events).not.toContainEqual(
      expect.objectContaining({ event: 'job.failed' }),
    );
    expect(schedule).not.toHaveBeenCalled();
  });

  test('the setting turned off between tries: a manual run ends without reusing the answer', async () => {
    const { scheduler, invoke, state, add, job } = setup();
    invoke.mockImplementationOnce(async () => {
      state.enabled = false;
      return notStarted;
    });
    // More tries than are used: someone is waiting, so it ends here.
    await add('exit 0', { retryCount: 3 });
    expect(await scheduler.runJob('digest')).toMatchObject({
      outcome: 'refused',
      message: expect.stringMatching(/^The Check scripts setting is off/),
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    const logs = await scheduler.getJobLogs('digest');
    expect(logs).toHaveLength(2);
    expect(logs[1]).toMatchObject({ attempt: 2, skipped: 'held' });
    // Its newest try decides the run, so the earlier one is no failure of it.
    expect((await job()).consecutiveFailures).toBe(0);
  });

  test('the setting turned off while the folder is found stops the script itself', async () => {
    const cwd = makeTempDir('station-check-cwd-');
    let on = true;
    const { scheduler, add } = setup({
      checkScripts: {
        supported: true,
        enabled: () => on,
        folderFor: async () => {
          on = false;
          return cwd;
        },
      },
    });
    await add('touch ran; exit 0');
    await scheduler.runJob('digest');
    expect(existsSync(join(cwd, 'ran'))).toBe(false);
  });

  test('a job changed while its retry was held ends that run as skipped, not failed', async () => {
    const { scheduler, invoke, schedule, state, add, job } = setup();
    let found = false;
    invoke.mockImplementationOnce(async () => {
      state.enabled = false;
      found = true;
      return { kind: 'definitely-not-invoked', error: 'busy' } as never;
    });
    await add('exit 0', { cron: '* * * * *', retryCount: 3 });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 120_000 });
    scheduler.start();
    await vi.waitFor(() => expect(found).toBe(true));
    await vi.waitFor(async () =>
      expect((await scheduler.getJobLogs('digest')).at(-1)?.waitingFor).toEqual(
        expect.any(String),
      ),
    );
    schedule.mockClear();
    await scheduler.editJob('digest', { check: { script: 'exit 42' } });
    state.enabled = true;
    await vi.waitFor(
      async () =>
        expect((await scheduler.getJobLogs('digest'))[1]).toMatchObject({
          skipped: 'held',
          error: 'The automation was changed or paused before its retry.',
        }),
      { timeout: 10_000 },
    );
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(schedule).not.toHaveBeenCalled();
    expect((await job()).consecutiveFailures).toBe(0);
  }, 20_000);

  test('a scheduled retry is held while off, across a restart, and runs once it is on', async () => {
    const first = setup();
    first.invoke.mockImplementationOnce(async () => {
      first.state.enabled = false;
      return notStarted;
    });
    await first.add('exit 0', { cron: '* * * * *', retryCount: 1 });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 120_000 });
    first.scheduler.start();
    await vi.waitFor(() => expect(first.invoke).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () =>
      // The failed try, and its retry: claimed, and not started.
      expect(
        (await first.scheduler.getJobLogs('digest')).map((run) => run.state),
      ).toEqual(['failed', 'running']),
    );
    // It has not started, and says so with the reason, also as a run.
    const waiting = (await first.scheduler.getJobLogs('digest')).at(-1)!;
    expect(waiting.waitingFor).toContain('The Check scripts setting is off');
    expect(projectSchedulerLogToRun('built-in', waiting)).toMatchObject({
      status: 'queued',
      metadata: { waitingFor: waiting.waitingFor },
    });
    expect((await first.scheduler.listRunLogs()).at(-1)).toMatchObject({
      waitingFor: waiting.waitingFor,
    });
    await first.scheduler.stop();
    expect(first.invoke).toHaveBeenCalledTimes(1);

    // Another owner over the same ledger: a closed one's claims are dead.
    const state = { enabled: false };
    const invoke = vi.fn(async (_input: unknown) => ({
      kind: 'completed' as const,
      output: 'agent answer',
    }));
    const next = new BuiltinScheduler({
      ledger: createSchedulerLedger({
        directory: join(first.home, 'scheduler'),
      }),
      turnAdapter: { invoke },
      checkScripts: {
        supported: true,
        enabled: () => state.enabled,
        folderFor: async () => first.cwd,
      },
    });
    schedulers.push(next);
    const tick = () => (next as unknown as { tick(): void }).tick();
    next.start();
    tick();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(invoke).not.toHaveBeenCalled();
    expect((await next.getJobLogs('digest')).map((run) => run.state)).toEqual([
      'failed',
      'running',
    ]);
    state.enabled = true;
    tick();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () =>
      expect((await next.getJobLogs('digest')).at(-1)).toMatchObject({
        attempt: 2,
        success: true,
        check: { outcome: 'work' },
      }),
    );
  }, 20_000);
});

describe.skipIf(process.platform === 'win32')(
  'a held retry whose job no longer wants it',
  () => {
    const change = {
      'its check removed': (scheduler: BuiltinScheduler) =>
        scheduler.editJob('digest', { check: null }),
      paused: (scheduler: BuiltinScheduler) => scheduler.disableJob('digest'),
      deleted: (scheduler: BuiltinScheduler) => scheduler.removeJob('digest'),
    } as const;
    const running = async (scheduler: BuiltinScheduler) =>
      (await scheduler.listRunLogs()).filter((run) => run.state === 'running');

    /** A scheduled retry, held, with check scripts off from then on. */
    async function heldRetry(manualRetry = false) {
      const first = setup();
      first.invoke.mockImplementationOnce(async () => {
        if (!manualRetry) first.state.enabled = false;
        return { kind: 'definitely-not-invoked', error: 'busy' } as never;
      });
      await first.add('exit 0', {
        cron: manualRetry ? '0 9 1 1 *' : '* * * * *',
        retryCount: 2,
        ...(manualRetry ? { retryDelaySecs: 60 } : {}),
      });
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 120_000 });
      if (manualRetry) void first.scheduler.runJob('digest').catch(() => {});
      else first.scheduler.start();
      await vi.waitFor(async () =>
        expect(await running(first.scheduler)).toMatchObject([
          { attempt: 2, waitingFor: expect.any(String) },
        ]),
      );
      return first;
    }

    /** The scheduler after a restart, with check scripts still off. */
    const restarted = async (first: Awaited<ReturnType<typeof heldRetry>>) => {
      await first.scheduler.stop();
      return setup({
        ledger: createSchedulerLedger({
          directory: join(first.home, 'scheduler'),
        }),
        checkScripts: {
          supported: true,
          enabled: () => false,
          folderFor: async () => first.cwd,
        },
      });
    };

    const expectFree = async (
      scheduler: BuiltinScheduler,
      invoke: ReturnType<typeof setup>['invoke'],
      act: keyof typeof change,
    ) => {
      await vi.waitFor(
        async () => expect(await running(scheduler)).toEqual([]),
        { timeout: 3_000 },
      );
      if (act === 'deleted') {
        expect(await scheduler.listJobs()).toEqual([]);
        return;
      }
      expect((await scheduler.getJobLogs('digest')).at(-1)).toMatchObject({
        attempt: 2,
        skipped: 'held',
        error: 'The automation was changed or paused before its retry.',
      });
      // The job runs again although check scripts are still off.
      await scheduler.editJob('digest', { check: null });
      invoke.mockClear();
      expect((await scheduler.runJob('digest')).outcome).toBe('completed');
      expect(invoke).toHaveBeenCalledTimes(1);
    };

    test.each(Object.keys(change) as Array<keyof typeof change>)(
      '%s while Station runs: it ends at once and frees the job',
      async (act) => {
        const { scheduler, invoke, schedule } = await heldRetry();
        schedule.mockClear();
        await change[act](scheduler);
        await expectFree(scheduler, invoke, act);
        expect(schedule).not.toHaveBeenCalled();
      },
      20_000,
    );

    test.each(Object.keys(change) as Array<keyof typeof change>)(
      '%s, then found after a restart: the first look frees the job',
      async (act) => {
        const next = await restarted(await heldRetry());
        await change[act](next.scheduler);
        next.scheduler.start();
        (next.scheduler as unknown as { tick(): void }).tick();
        await expectFree(next.scheduler, next.invoke, act);
        expect(next.schedule).not.toHaveBeenCalled();
      },
      20_000,
    );

    test.each([
      ['a scheduled', false],
      ['a manual', true],
    ])(
      'Run now after a restart is not refused for %s retry left behind',
      async (_case, manualRetry) => {
        const next = await restarted(await heldRetry(manualRetry));
        await change['its check removed'](next.scheduler);
        // No tick has run: the press itself finds the retry.
        expect((await next.scheduler.runJob('digest')).outcome).toBe(
          'completed',
        );
        expect(next.invoke).toHaveBeenCalledTimes(1);
        expect(await running(next.scheduler)).toEqual([]);
      },
      20_000,
    );

    test('one its job still wants stays held after a restart', async () => {
      const next = await restarted(await heldRetry());
      await next.scheduler.editJob('digest', { prompt: 'Other words' });
      next.scheduler.start();
      (next.scheduler as unknown as { tick(): void }).tick();
      expect(await running(next.scheduler)).toMatchObject([{ attempt: 2 }]);
      expect(next.invoke).not.toHaveBeenCalled();
    }, 20_000);
  },
);

test('a retry waiting out its delay reads as waiting, and still runs', async () => {
  const { scheduler, invoke, add } = setup({ checkScripts: undefined });
  invoke.mockResolvedValueOnce({
    kind: 'definitely-not-invoked',
    error: 'busy',
  } as never);
  await add('', { check: undefined, retryCount: 1, retryDelaySecs: 1 });
  const run = scheduler.runJob('digest');
  await vi.waitFor(async () =>
    expect((await scheduler.getJobLogs('digest')).at(-1)).toMatchObject({
      attempt: 2,
      state: 'running',
      waitingFor: "The last try didn't start. It tries again after 1 second.",
    }),
  );
  const waiting = (await scheduler.getJobLogs('digest')).at(-1)!;
  expect(projectSchedulerLogToRun('built-in', waiting).status).toBe('queued');
  // It still holds the job: nothing else may start meanwhile.
  await expect(scheduler.runJob('digest')).rejects.toThrow(/already running/);
  let during: unknown = 'not read';
  invoke.mockImplementationOnce(async () => {
    during = (await scheduler.getJobLogs('digest')).at(-1);
    return { kind: 'completed', output: 'done' };
  });
  expect((await run).outcome).toBe('completed');
  expect(during).toMatchObject({ attempt: 2, state: 'running' });
  expect(during).not.toHaveProperty('waitingFor');
}, 20_000);

describe('what is stored', () => {
  const legacy = (check: unknown) => {
    const home = makeTempDir('station-check-legacy-');
    const directory = join(home, 'scheduler');
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, 'jobs.json'),
      JSON.stringify([
        {
          name: 'old',
          cron: '* * * * *',
          prompt: 'x',
          enabled: true,
          createdAt: '2026-01-01T00:00:00.000Z',
          check,
        },
        {
          name: 'plain',
          cron: '0 9 * * *',
          prompt: 'x',
          enabled: true,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ]),
    );
    return setup({ ledger: createSchedulerLedger({ directory }) });
  };

  test.each([
    [{ script: 'touch ran', timeoutSecs: 601 }],
    [{ script: '' }],
    [{ script: 'touch ran', cwd: '/' }],
    ['touch ran'],
  ])(
    'an imported check outside the limits is quarantined with its job: %j',
    async (check) => {
      const { scheduler, invoke } = legacy(check);
      expect((await scheduler.listJobs()).map((job) => job.name)).toEqual([
        'plain',
      ]);
      expect(scheduler.readRowIssues()).toMatchObject([
        { name: 'old', reason: 'invalid-job' },
      ]);
      await expect(scheduler.runJob('old')).rejects.toThrow();
      scheduler.start();
      expect(invoke).not.toHaveBeenCalled();
    },
  );

  test('a valid imported check is held for review, and saving it again releases it', async () => {
    const check = { script: 'exit 42' };
    const { scheduler, invoke } = legacy(check);
    const old = async () =>
      (await scheduler.listJobs()).find((job) => job.name === 'old');
    expect(await old()).toMatchObject({ check, checkNeedsReview: true });
    await expect(scheduler.runJob('old')).rejects.toMatchObject({
      hold: 'needs-review',
    });
    scheduler.start();
    expect(await scheduler.getJobLogs('old')).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
    await scheduler.editJob('old', { check });
    expect(await old()).not.toHaveProperty('checkNeedsReview');
  });

  test('neither create nor edit stores a check outside the limits', async () => {
    const { scheduler, add } = setup();
    const check = { script: 'exit 0', timeoutSecs: 601 };
    await expect(add('exit 0', { check })).rejects.toThrow(/not valid/);
    await add('exit 0');
    await expect(scheduler.editJob('digest', { check })).rejects.toThrow(
      /not valid/,
    );
  });
});

describe.skipIf(process.platform === 'win32')('reporting', () => {
  test('a quiet check is no success in the statistics, and its event says so', async () => {
    const { scheduler, add } = setup();
    const events: Array<Record<string, unknown>> = [];
    scheduler.subscribe((data) => events.push(JSON.parse(data)));
    await add('[ -f seen ] && exit 42; touch seen');
    await scheduler.runJob('digest');
    await scheduler.runJob('digest');
    expect((await scheduler.getStats()).jobs[0]).toMatchObject({
      total: 1,
      successes: 1,
      failures: 0,
      nothing_to_do: 1,
    });
    expect(
      events
        .filter((event) => event.event === 'job.completed')
        .map((event) => event.skipped),
    ).toEqual([undefined, 'nothing-to-do']);
  });
});

test('a computer that cannot run them holds the job and does not offer them', async () => {
  const { scheduler, add } = setup({
    checkScripts: {
      supported: false,
      enabled: () => true,
      folderFor: async () => '/',
    },
  });
  expect(scheduler.capabilities).not.toContain('check-scripts');
  expect(setup().scheduler.capabilities).toContain('check-scripts');
  await add('exit 0');
  await expect(scheduler.runJob('digest')).rejects.toMatchObject({
    hold: 'unsupported',
  });
  expect(checkScriptsSupported('win32')).toBe(false);
  expect(checkScriptsSupported('darwin')).toBe(true);
});
