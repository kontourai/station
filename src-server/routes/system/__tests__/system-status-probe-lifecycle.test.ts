// @vitest-environment node

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * The engine discovery's budget ends the Ollama probe too. A scan that ran out
 * of time leaves no Ollama request behind to run beside the next scan's, with
 * the real Ollama check on a controlled transport. The credential chain is a
 * stub that never answers so no test reaches a real provider.
 */
const probes = vi.hoisted(() => ({
  fetchActive: 0,
  fetchPeak: 0,
  fetchStarted: 0,
  credentialChainsStarted: 0,
}));

vi.mock('../../../utils/cli-detection.js', () => ({
  observeCliOnPath: () => Promise.resolve(false),
}));
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: (
    _command: string,
    _args: string[],
    _options: unknown,
    callback: (error: null) => void,
  ) => callback(null),
}));
vi.mock('../../../providers/registries/registry.js', () => ({
  getAllPrerequisites: () => Promise.resolve([]),
  getProviderAdapters: () => [],
}));
vi.mock('../../../telemetry/metrics.js', () => ({
  onboardingRecommendations: { add: vi.fn() },
  systemOps: { add: vi.fn() },
  adapterReadiness: { add: vi.fn() },
}));
vi.mock('../../../services/agents/skill-service.js', () => ({
  SkillService: vi.fn(),
}));
// A credential chain that never answers, as one stalled on a metadata probe.
// The check gives up at its own ceiling.
vi.mock('@aws-sdk/credential-providers', () => ({
  fromIni: vi.fn(),
  fromNodeProviderChain: () => () => {
    probes.credentialChainsStarted += 1;
    return new Promise(() => undefined);
  },
}));

const { createStatusDiscoveryCache } = await import(
  '../system-status-routes.js'
);
const { checkOllamaAvailability } = await import(
  '../../../runtime/bootstrap/runtime-startup.js'
);

function deps() {
  return {
    getACPStatus: () => ({ connected: false, connections: [] }),
    // Credentials are looked for only where somebody added Bedrock.
    listProviderConnections: () => [
      { id: 'aws', type: 'bedrock', enabled: true, capabilities: ['llm'] },
    ],
    checkOllamaAvailability,
    getAppConfig: () => ({
      region: 'us-east-1',
      defaultModel: 'claude-3',
      runtime: 'voltagent',
    }),
    appConfig: { runtime: 'voltagent' },
    port: 3141,
    skillService: { listSkills: () => [] },
    listUnconnectedACPRegistryEntries: async () => [],
  } as never;
}

beforeEach(() => {
  probes.fetchActive = 0;
  probes.fetchPeak = 0;
  probes.fetchStarted = 0;
  probes.credentialChainsStarted = 0;
  // A local model server that accepts the connection and never answers, so
  // only an abort ends the request, as the transport ends it.
  vi.stubGlobal(
    'fetch',
    (_url: unknown, init?: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        probes.fetchStarted += 1;
        probes.fetchActive += 1;
        probes.fetchPeak = Math.max(probes.fetchPeak, probes.fetchActive);
        init?.signal?.addEventListener(
          'abort',
          () => {
            probes.fetchActive -= 1;
            reject(new Error('aborted'));
          },
          { once: true },
        );
      }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the probes beside the engine lookups', () => {
  test('a stalled credential lookup does not erase a completed install check', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const discovery = createStatusDiscoveryCache({
      ...(deps() as object),
      checkOllamaAvailability: async () => false,
      listUnconnectedACPRegistryEntries: async () => [
        { id: 'kiro', name: 'Kiro CLI', detected: true },
      ],
    } as never);
    const pending = discovery.observeAfter(discovery.scansBegun());
    await vi.advanceTimersByTimeAsync(2_000);
    expect(probes.credentialChainsStarted).toBe(1);
    await expect(pending).resolves.toMatchObject({
      status: 'observed',
      engines: [{ engineId: 'kiro', detected: true }],
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('two looks that each run out of time never have two Ollama requests open at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const discovery = createStatusDiscoveryCache(deps());
    for (let round = 0; round < 2; round += 1) {
      const pending = discovery.observeAfter(discovery.scansBegun());
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(pending).resolves.toEqual({
        status: 'unobserved',
        reason: 'timed_out',
      });
      // The first look's request ended with its budget.
      expect(probes.fetchActive).toBe(0);
    }
    expect(probes.fetchStarted).toBe(2);
    expect(probes.fetchPeak).toBe(1);
  });

  test('a look that runs out of time leaves no credential-lookup timer behind', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const discovery = createStatusDiscoveryCache(deps());
    const pending = discovery.observeAfter(discovery.scansBegun());
    // Let the scan reach its probes: the credential chain is in flight, and
    // the budget timer and the lookup's own ceiling are both armed.
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(0);
      expect(probes.credentialChainsStarted).toBe(1);
    });
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(2);

    // Fire only the scan's budget timer (armed first, so it fires first).
    await vi.advanceTimersToNextTimerAsync();
    await expect(pending).resolves.toEqual({
      status: 'unobserved',
      reason: 'timed_out',
    });
    await vi.advanceTimersByTimeAsync(0);
    // The credential lookup stopped waiting with the budget, so its ceiling
    // timer no longer runs beside the next scan.
    expect(vi.getTimerCount()).toBe(0);
  });
});
