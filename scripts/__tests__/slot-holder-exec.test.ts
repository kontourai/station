import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, test, vi } from 'vitest';

/**
 * On Windows the slot holder waits for the owned launcher's result. Under
 * load that result could still be pending after every handle went idle, and
 * Node exited mid-await ("unsettled top-level await"), losing a check that
 * had passed. The holder now keeps the loop alive until the result settles,
 * and if the launcher has exited and no result follows within the bound, the
 * check fails: it never passes on a missing result.
 */
const owned = vi.hoisted(() => ({
  completion: undefined as undefined | Promise<unknown>,
  child: undefined as undefined | EventEmitter,
}));

vi.mock('../lib/owned-process.mjs', () => ({
  executeOwnedCommand: () => ({
    child: owned.child,
    completion: owned.completion,
    isAlive: () => false,
  }),
  terminateSuiteExecution: async () => ({ settled: true, errors: [] }),
  waitForSuiteSettlement: async () => ({ settled: true, errors: [] }),
}));

/** The holder attaches its listener after loading the owned runner. */
async function untilListening(child: EventEmitter) {
  for (let i = 0; i < 1_000 && child.listenerCount('exit') === 0; i += 1)
    await Promise.resolve();
  expect(child.listenerCount('exit')).toBeGreaterThan(0);
}

afterEach(() => {
  vi.useRealTimers();
  process.exitCode = undefined;
});

describe.skipIf(process.platform !== 'win32')(
  'the Windows slot holder waits for its result',
  () => {
    test('a result that arrives after the launcher exits is still the check result', async () => {
      vi.useFakeTimers();
      const { execAsSlotHolder } = await import('../lib/slot-holder-exec.mjs');
      let resolve!: (value: unknown) => void;
      owned.completion = new Promise((done) => {
        resolve = done;
      });
      owned.child = new EventEmitter();
      const run = execAsSlotHolder({
        file: 'node',
        args: [],
        label: 'late-result',
      });
      await untilListening(owned.child);
      owned.child.emit('exit', 0);
      await vi.advanceTimersByTimeAsync(5_000);
      resolve({ status: 0, signal: null });
      await run;
      expect(process.exitCode).toBe(0);
      // Nothing is left holding the loop open once the result settled.
      expect(vi.getTimerCount()).toBe(0);
    });

    test('a launcher that exits with no result fails the check, within a bound', async () => {
      vi.useFakeTimers();
      const { execAsSlotHolder, RESULT_AFTER_LAUNCHER_EXIT_MS } = await import(
        '../lib/slot-holder-exec.mjs'
      );
      owned.completion = new Promise(() => {});
      owned.child = new EventEmitter();
      const run = execAsSlotHolder({
        file: 'node',
        args: [],
        label: 'no-result',
      });
      const failed = expect(run).rejects.toThrow(
        /no-result: the owned launcher exited and its result never arrived/,
      );
      await untilListening(owned.child);
      owned.child.emit('exit', 0);
      await vi.advanceTimersByTimeAsync(RESULT_AFTER_LAUNCHER_EXIT_MS);
      await failed;
      expect(process.exitCode).not.toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });
  },
);
