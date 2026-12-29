import { expect, test, vi } from 'vitest';
import {
  remainingStartMs,
  START_REMAINING_HEADER,
  startWaitHeaders,
  withStartDeadline,
} from '../start-deadline.js';

test('a peer can shorten a start but cannot buy another wait or transfer a clock value', async () => {
  vi.useFakeTimers();
  try {
    await withStartDeadline(async () => {
      expect(remainingStartMs()).toBe(25_000);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(startWaitHeaders()).toEqual({ [START_REMAINING_HEADER]: '5000' });
      await withStartDeadline(async () => {
        expect(remainingStartMs()).toBe(5_000);
      }, '25000');
    }, String(Date.now()));
  } finally {
    vi.useRealTimers();
  }
});

test('concurrent sends and later callbacks have independent waits', async () => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  let later!: Promise<number>;
  await withStartDeadline(async () => {
    later = promise.then(() => remainingStartMs());
    expect(remainingStartMs()).toBe(0);
  }, '0');
  release();
  expect(await later).toBe(25_000);
  await Promise.all(
    ['0', '25000'].map((ms) =>
      withStartDeadline(async () => {
        await Promise.resolve();
        if (ms === '0') expect(remainingStartMs()).toBe(0);
        else expect(remainingStartMs()).toBeGreaterThan(0);
      }, ms),
    ),
  );
});
