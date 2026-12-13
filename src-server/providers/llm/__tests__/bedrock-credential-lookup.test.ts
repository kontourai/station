import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * Each credential check runs its own provider chain. A chain that stalls and is
 * given up on by one check (the status scan's) never decides what a later check
 * sees, so orchestration's readiness, which asks the Bedrock adapter, reports
 * the credentials as they are when it asks.
 */
const chains = vi.hoisted(() => ({
  started: 0,
  /** How the next chains behave, in the order they start. */
  behaviours: [] as Array<'stall' | 'credentials'>,
}));

vi.mock('@aws-sdk/credential-providers', () => ({
  fromIni: vi.fn(),
  fromNodeProviderChain: () => () => {
    const behaviour = chains.behaviours[chains.started] ?? 'credentials';
    chains.started += 1;
    return behaviour === 'stall'
      ? new Promise(() => undefined)
      : Promise.resolve({ accessKeyId: 'fixture', secretAccessKey: 'fixture' });
  },
}));

const { checkBedrockCredentials } = await import('../bedrock.js');
const { BedrockAdapter } = await import('../../adapters/bedrock-adapter.js');

beforeEach(() => {
  vi.useFakeTimers();
  chains.started = 0;
  chains.behaviours = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the Bedrock credential check', () => {
  test('a lookup that stalled and was given up on does not make the adapter report the credentials missing to a later lookup', async () => {
    chains.behaviours = ['stall', 'credentials'];

    const stalled = checkBedrockCredentials();
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(stalled).resolves.toBe(false);

    const prerequisites = await new BedrockAdapter().getPrerequisites();
    expect(prerequisites[0]).toMatchObject({
      id: 'bedrock-credentials',
      status: 'installed',
    });
    // The later lookup ran a chain of its own.
    expect(chains.started).toBe(2);
  });

  test('a lookup with no credentials still gives up at its own two-second ceiling', async () => {
    chains.behaviours = ['stall'];
    const check = checkBedrockCredentials();
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(check).resolves.toBe(false);
  });
});
