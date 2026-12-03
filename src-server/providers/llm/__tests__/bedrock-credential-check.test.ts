import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * The credential check on a provider chain that cannot be cancelled: a caller's
 * budget ends that caller's wait and timer, and callers who arrive while the
 * chain is still running share it instead of starting another.
 */
const chain = vi.hoisted(() => ({
  started: 0,
  settle: undefined as undefined | ((value: unknown) => void),
}));

vi.mock('@aws-sdk/credential-providers', () => ({
  fromIni: vi.fn(),
  fromNodeProviderChain: () => () => {
    chain.started += 1;
    return new Promise((resolve) => {
      chain.settle = resolve;
    });
  },
}));

const { checkBedrockCredentials } = await import('../bedrock.js');

beforeEach(() => {
  vi.useFakeTimers();
  chain.started = 0;
});
afterEach(async () => {
  // Let a held chain finish so the next test starts with none running.
  chain.settle?.({ accessKeyId: 'x', secretAccessKey: 'y' });
  chain.settle = undefined;
  await vi.advanceTimersByTimeAsync(0);
  vi.useRealTimers();
});

describe('checkBedrockCredentials with a budget', () => {
  test('ends when the caller’s signal aborts, long before its own ceiling, and leaves no timer behind', async () => {
    const budget = new AbortController();
    const check = checkBedrockCredentials(budget.signal);
    await vi.advanceTimersByTimeAsync(100);
    budget.abort();
    await expect(check).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a check that begins while another’s chain is still running joins it', async () => {
    const first = new AbortController();
    const firstCheck = checkBedrockCredentials(first.signal);
    first.abort();
    await expect(firstCheck).resolves.toBe(false);

    const second = checkBedrockCredentials(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(chain.started).toBe(1);

    chain.settle?.({ accessKeyId: 'x', secretAccessKey: 'y' });
    await expect(second).resolves.toBe(true);
  });

  test('without a signal it still gives up at its own two-second ceiling', async () => {
    const check = checkBedrockCredentials();
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(check).resolves.toBe(false);
  });
});
