/**
 * #6862: a job's check script, run by the real scheduler over a real ledger
 * and a real shell. Work, nothing to do and failure are three recorded
 * outcomes, and only work reaches the agent.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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
import { runCheckScript } from '../check-script.js';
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
  return { scheduler, invoke, schedule, state, cwd, add, job };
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
    expect(log!.error).toContain('stopped after 1 seconds');
    for (const name of ['child', 'leader'])
      expect(gone(Number(readFileSync(join(cwd, name), 'utf8')))).toBe(true);
  }, 20_000);

  test('too much output is a failure and stops the script', async () => {
    const result = await runCheckScript(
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
      (await runCheckScript({ script: 'cat; exit 42' }, cwd)).record.outcome,
    ).toBe('nothing-to-do');
    const missing = await runCheckScript(
      { script: 'exit 0' },
      join(cwd, 'missing'),
    );
    expect(missing.record).toMatchObject({
      outcome: 'failed',
      reason: 'could-not-start',
    });
    expect(missing.error).toContain('folder does not exist');
  });
});

describe.skipIf(process.platform === 'win32')('with the scheduler', () => {
  test('the preview turned off holds the job and refuses Run now; it never runs without its check', async () => {
    const { scheduler, invoke, state, add } = setup();
    await add('exit 0', { cron: '* * * * *' });
    state.enabled = false;
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 120_000 });
    scheduler.start();
    await expect(scheduler.runJob('digest')).rejects.toThrow(/Check scripts/);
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
