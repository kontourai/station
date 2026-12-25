import { expect, test } from 'vitest';
import {
  answeredWhileLocked,
  retryUnanswered,
} from '../locked-commit-question.js';

const unanswered = new Promise<never>(() => {});
const work = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('work of its own does not cost a transaction its last attempt', async () => {
  let attempts = 0;
  const started = performance.now();
  await expect(
    retryUnanswered(async () => {
      attempts += 1;
      await work(50);
      return answeredWhileLocked(unanswered);
    }),
  ).resolves.toBeUndefined();
  // With whole pauses the last one would begin after the limit, and not at all.
  expect(attempts).toBe(6);
  expect(performance.now() - started).toBeLessThan(3_500);
});

test('an attempt that itself takes longer than the limit is the last one', async () => {
  let attempts = 0;
  await expect(
    retryUnanswered(async () => {
      attempts += 1;
      await work(2_000);
      return answeredWhileLocked(unanswered);
    }),
  ).resolves.toBeUndefined();
  expect(attempts).toBe(1);
});
