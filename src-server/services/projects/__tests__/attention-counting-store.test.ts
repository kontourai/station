import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { FileAttentionCountingStore } from '../attention-counting-store.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'attention-counting-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const first = Date.parse('2026-12-23T12:00:00.000Z');

test('the counting starts once, and a restart does not move it', () => {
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
