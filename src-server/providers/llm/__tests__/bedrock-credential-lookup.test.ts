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

  test('the adapter looks for no credentials where Bedrock is not set up', async () => {
    const adapter = new BedrockAdapter();
    let setUp = false;
    adapter.configureLaunchability({
      llm: {} as never,
      modelCatalog: {} as never,
      isSetUp: () => setUp,
    });
    expect((await adapter.getPrerequisites())[0]?.status).toBe('missing');
    expect(chains.started).toBe(0);

    setUp = true;
    expect((await adapter.getPrerequisites())[0]?.status).toBe('installed');
    expect(chains.started).toBe(1);
  });

  test('a lookup with no credentials still gives up at its own two-second ceiling', async () => {
    chains.behaviours = ['stall'];
    const check = checkBedrockCredentials();
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(check).resolves.toBe(false);
  });

  test('a caller that stops waiting ends its wait at once and leaves no timer armed', async () => {
    chains.behaviours = ['stall'];
    const controller = new AbortController();
    const check = checkBedrockCredentials({ signal: controller.signal });
    await vi.advanceTimersByTimeAsync(500);
    expect(vi.getTimerCount()).toBe(1);

    controller.abort();
    await expect(check).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a lookup that settles clears its timer', async () => {
    chains.behaviours = ['credentials'];
    await expect(checkBedrockCredentials()).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a caller whose budget already ended starts no chain', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      checkBedrockCredentials({ signal: controller.signal }),
    ).resolves.toBe(false);
    expect(chains.started).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
