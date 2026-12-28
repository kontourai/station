import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileAttentionCountingStore } from '../attention-counting-store.js';

const makeTempDir = trackTempDirs();
const first = Date.parse('2026-12-23T12:00:00.000Z');

test('the counting starts once, and a restart does not move it', () => {
  const dir = makeTempDir('attention-counting-');
  const recorded = '2026-12-23T12:00:00.000Z';
  const store = new FileAttentionCountingStore(dir, () => first);
  expect(store.failuresSince()).toBe(recorded);
  expect(store.failuresSince()).toBe(recorded);
  expect(
    new FileAttentionCountingStore(
      dir,
      () => first + 86_400_000,
    ).failuresSince(),
  ).toBe(recorded);
});
