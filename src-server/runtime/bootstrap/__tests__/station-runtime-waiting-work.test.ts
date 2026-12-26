import { expect, test, vi } from 'vitest';
import { StationRuntime } from '../station-runtime.js';

/**
 * Due automations and what a restart left waiting may ask Station for
 * something over its own address, and a refusal is final. So they begin once,
 * as the last step of a startup, and never when it failed. The whole journey,
 * with real restarts, is in `waiting-work.real.test.ts`.
 */
function runtimeDouble(runInitialize: () => Promise<void>) {
  // Prototype-built double, the established runtime lifecycle-test shape.
  const runtime = Object.create(StationRuntime.prototype) as any;
  runtime.logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
  runtime.virtualApplicationLifetime = new AbortController();
  runtime.runInitialize = runInitialize;
  runtime.recordRuntimeLifecycle = vi.fn();
  runtime.beginWaitingWork = vi.fn();
  return runtime;
}

test('waiting work begins once, after the startup is recorded as ready', async () => {
  let answers!: () => void;
  const runtime = runtimeDouble(
    () =>
      new Promise((resolve) => {
        answers = resolve;
      }),
  );
  const starting = runtime.initialize();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(runtime.beginWaitingWork).not.toHaveBeenCalled();
  answers();
  await starting;
  expect(runtime.beginWaitingWork).toHaveBeenCalledTimes(1);
  expect(
    runtime.recordRuntimeLifecycle.mock.invocationCallOrder[0],
  ).toBeLessThan(runtime.beginWaitingWork.mock.invocationCallOrder[0]);
});

test('waiting work stays due when the startup fails', async () => {
  const runtime = runtimeDouble(async () => {
    throw new Error('the port is taken');
  });
  await expect(runtime.initialize()).rejects.toBeDefined();
  expect(runtime.beginWaitingWork).not.toHaveBeenCalled();
});
