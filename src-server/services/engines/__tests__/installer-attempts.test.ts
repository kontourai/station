import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createInstallerAttempts,
  type InstallerProgress,
} from '../installer-attempts.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function installer(progress: () => InstallerProgress) {
  const stop = vi.fn(async () => undefined);
  return {
    stop,
    attempt: {
      terminalId: 'fixture',
      progress: vi.fn(async () => progress()),
      stop,
    },
  };
}
const options = { quietMs: 45_000, pollMs: 3_000 };

describe('an installer nobody can answer', () => {
  test('is stopped once it has asked and stayed quiet', async () => {
    const { attempt, stop } = installer(() => ({
      lastSeq: 4,
      tail: 'Installed.\r\nStart it now? [Y/n] ',
    }));
    createInstallerAttempts(options).watch(attempt);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(stop).toHaveBeenCalledTimes(1);
    const reads = attempt.progress.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(attempt.progress).toHaveBeenCalledTimes(reads);
  });

  test('a quiet installer that asked nothing keeps its time', async () => {
    const { attempt, stop } = installer(() => ({
      lastSeq: 4,
      tail: 'Downloading fixture 1.0.0 (120 MB)\r\n',
    }));
    createInstallerAttempts(options).watch(attempt);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(stop).not.toHaveBeenCalled();
  });

  test('an installer that goes on printing is not stopped', async () => {
    let lastSeq = 0;
    const { attempt, stop } = installer(() => ({
      lastSeq: ++lastSeq,
      tail: 'Continue? [y/N]',
    }));
    createInstallerAttempts(options).watch(attempt);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(stop).not.toHaveBeenCalled();
  });

  test('is watched once however often it is read, and again after a failed read', async () => {
    let fail = false;
    const { attempt, stop } = installer(() => {
      if (fail) throw new Error('journal unavailable');
      return { lastSeq: 1, tail: 'Continue?' };
    });
    const attempts = createInstallerAttempts(options);
    attempts.watch(attempt);
    attempts.watch(attempt);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(attempt.progress).toHaveBeenCalledTimes(1);
    fail = true;
    await vi.advanceTimersByTimeAsync(3_000);
    fail = false;
    attempts.watch(attempt);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  test('the watch ends with the installer', async () => {
    const { attempt, stop } = installer(() => null);
    createInstallerAttempts(options).watch(attempt);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(attempt.progress).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
  });
});

describe('installed although the installer ended badly', () => {
  test('only for a program that was not there before, asked once', async () => {
    const attempts = createInstallerAttempts();
    const starts = vi.fn(async () => true);
    await expect(attempts.installedAnyway('update', starts)).resolves.toBe(
      false,
    );
    expect(starts).not.toHaveBeenCalled();
    attempts.startedWithoutProgram('fresh');
    await expect(attempts.installedAnyway('fresh', starts)).resolves.toBe(true);
    await expect(attempts.installedAnyway('fresh', starts)).resolves.toBe(true);
    expect(starts).toHaveBeenCalledTimes(1);
  });

  test('a program that does not start is not installed', async () => {
    const attempts = createInstallerAttempts();
    attempts.startedWithoutProgram('fresh');
    await expect(
      attempts.installedAnyway('fresh', async () => {
        throw new Error('no answer');
      }),
    ).resolves.toBe(false);
  });
});
