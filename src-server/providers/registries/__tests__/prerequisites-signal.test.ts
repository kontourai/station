import { afterEach, describe, expect, test } from 'vitest';
import {
  clearAll,
  getAllPrerequisites,
  registerProvider,
} from '../registry.js';

/**
 * The discovery budget cancels the work, not only the wait. `getAllPrerequisites`
 * raced each provider against the budget's signal but never handed the signal to
 * the provider, so a provider's own probes (a program started to read its
 * version, a sign-in check) ran on after the budget ended. Each next discovery
 * then started its own while the earlier ones were still running.
 */
afterEach(() => clearAll());

function slowProvider(seen: {
  signals: Array<AbortSignal | undefined>;
  active: { now: number; peak: number };
}) {
  return {
    getPrerequisites: (options?: { signal?: AbortSignal }) => {
      seen.signals.push(options?.signal);
      seen.active.now += 1;
      seen.active.peak = Math.max(seen.active.peak, seen.active.now);
      return new Promise<never>((_resolve, reject) => {
        const end = () => {
          seen.active.now -= 1;
          reject(new Error('stopped'));
        };
        if (options?.signal?.aborted) return end();
        options?.signal?.addEventListener('abort', end, { once: true });
      });
    },
  };
}

describe('getAllPrerequisites', () => {
  test('hands its signal to each provider, so the budget stops the provider’s own work', async () => {
    const seen = {
      signals: [] as Array<AbortSignal | undefined>,
      active: { now: 0, peak: 0 },
    };
    registerProvider('llm', slowProvider(seen), { source: 'slow' });
    const budget = new AbortController();
    const pending = getAllPrerequisites({ signal: budget.signal });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(seen.signals).toEqual([budget.signal]);
    expect(seen.active.now).toBe(1);

    budget.abort(new Error('budget'));
    const result = await pending;
    // The provider's work ended with the budget, and the result says it ran out.
    expect(seen.active.now).toBe(0);
    expect(result).toMatchObject([{ status: 'error', reason: 'timed_out' }]);
  });

  test('two discoveries one after the other never leave the first one’s work running beside the second', async () => {
    const seen = {
      signals: [] as Array<AbortSignal | undefined>,
      active: { now: 0, peak: 0 },
    };
    registerProvider('llm', slowProvider(seen), { source: 'slow' });
    for (let round = 0; round < 2; round += 1) {
      const budget = new AbortController();
      const pending = getAllPrerequisites({ signal: budget.signal });
      await new Promise((resolve) => setTimeout(resolve, 5));
      budget.abort(new Error('budget'));
      await pending;
    }
    expect(seen.signals).toHaveLength(2);
    expect(seen.active.peak).toBe(1);
    expect(seen.active.now).toBe(0);
  });

  test('without a signal a provider is asked as before', async () => {
    const options: unknown[] = [];
    registerProvider(
      'llm',
      {
        getPrerequisites: async (given?: unknown) => {
          options.push(given);
          return [];
        },
      },
      { source: 'plain' },
    );
    await getAllPrerequisites();
    expect(options).toEqual([undefined]);
  });
});
