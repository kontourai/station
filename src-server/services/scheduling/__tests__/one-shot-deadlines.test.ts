import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { BuiltinScheduler } from '../builtin-scheduler.js';
import { createSchedulerLedger } from '../scheduler-ledger.js';

const temp = trackTempDirs();
afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  vi.useFakeTimers();
  const invoke = vi.fn(async () => ({
    kind: 'completed' as const,
    output: 'checked',
  }));
  const poll = vi.fn(async () => undefined);
  const scheduler = new BuiltinScheduler({
    ledger: createSchedulerLedger({
      directory: join(temp('station-deadline-'), 'jobs'),
    }),
    turnAdapter: { invoke },
    automationPoller: { poll, close: async () => undefined },
  });
  const at = (delay: number) => ({
    kind: 'at' as const,
    timeMs: Date.now() + delay,
    deleteAfterRun: true,
  });
  const add = (name: string, delay: number, enabled = true) =>
    scheduler.addJob({ name, enabled, prompt: 'Check', schedule: at(delay) });
  return { scheduler, invoke, poll, at, add };
}

test('dispatches adjacent one-shots at their own times without polling sources or running intervals early', async () => {
  const { scheduler, invoke, poll, add } = setup();
  try {
    await add('later', 67500);
    await scheduler.addJob({
      name: 'repeat',
      schedule: { kind: 'every', everyMs: 1000 },
      prompt: 'Repeat',
    });
    scheduler.start();
    await add('early', 2300);
    await add('also', 2300);
    await vi.advanceTimersByTimeAsync(2299);
    expect(invoke).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(poll).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(57700);
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(poll).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(7500);
    expect(invoke).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(52500);
    expect(invoke).toHaveBeenCalledTimes(5);
  } finally {
    await scheduler.stop();
  }
});

test('honors a changed deadline, pause, resume, and shutdown before dispatch', async () => {
  const { scheduler, invoke, add, at } = setup();
  try {
    await add('edit', 4500);
    await add('resume', 3800, false);
    await add('paused', 1500);
    scheduler.start();
    await scheduler.editJob('paused', { enabled: false });
    await scheduler.editJob('edit', { schedule: at(2100) });
    await scheduler.editJob('resume', { enabled: true });
    await vi.advanceTimersByTimeAsync(2099);
    expect(invoke).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(invoke).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1700);
    expect(invoke).toHaveBeenCalledTimes(2);
    await add('pending', 100);
  } finally {
    await scheduler.stop();
  }
  await vi.advanceTimersByTimeAsync(60000);
  expect(invoke).toHaveBeenCalledTimes(2);
});
