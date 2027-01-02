// @vitest-environment node

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';

/**
 * The host's one engine discovery, as the registry re-check uses it. A caller
 * that changed what discovery would find (an installer ran, the shell PATH was
 * read again) asks it to look and is told what that look saw, or that it saw
 * nothing: a look that ran out of its budget, failed, or began before the
 * caller asked is never reported as an engine that is missing.
 */
const probes = vi.hoisted(() => ({
  /** Scans' presence probes begun, by command. */
  started: [] as string[],
  active: 0,
  peak: 0,
  /** How a probe behaves: settle with a value, or hold until aborted. */
  mode: 'answer' as 'answer' | 'hold',
  holdOpen: undefined as undefined | Promise<void>,
  signals: [] as Array<AbortSignal | undefined>,
}));
vi.mock('../../../utils/cli-detection.js', () => ({
  observeCliOnPath: (
    command: string,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ) => {
    probes.started.push(command);
    probes.active += 1;
    probes.peak = Math.max(probes.peak, probes.active);
    return new Promise<boolean>((resolve, reject) => {
      const end = () => {
        probes.active -= 1;
      };
      if (probes.mode === 'answer' && !probes.holdOpen) {
        end();
        resolve(false);
        return;
      }
      const release = probes.holdOpen;
      void release?.then(() => {
        end();
        resolve(false);
      });
      options?.signal?.addEventListener(
        'abort',
        () => {
          end();
          reject(new Error('aborted'));
        },
        { once: true },
      );
    });
  },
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
  getAllPrerequisites: (options?: { signal?: AbortSignal }) => {
    probes.signals.push(options?.signal);
    return Promise.resolve([]);
  },
  getProviderAdapters: () => [],
}));
vi.mock('../../../telemetry/metrics.js', () => ({
  onboardingRecommendations: { add: vi.fn() },
  systemOps: { add: vi.fn() },
  adapterReadiness: { add: vi.fn() },
}));
vi.mock('../../../providers/llm/aws-traces.js', () => ({
  hasLocalAwsCredentials: vi.fn().mockResolvedValue(false),
}));
vi.mock('../../../providers/llm/bedrock.js', () => ({
  checkBedrockCredentials: vi.fn().mockResolvedValue(false),
}));
vi.mock('../../../services/agents/skill-service.js', () => ({
  SkillService: vi.fn(),
}));

const { createStatusDiscoveryCache, createSystemStatusRoutes } = await import(
  '../system-status-routes.js'
);

/** What the host finds for a registry engine the person has not added. */
const registry = { detected: false };
function deps() {
  return {
    getACPStatus: () => ({ connected: false, connections: [] }),
    listProviderConnections: () => [],
    checkOllamaAvailability: async () => false,
    getAppConfig: () => ({
      region: 'us-east-1',
      defaultModel: 'claude-3',
      runtime: 'voltagent',
    }),
    appConfig: { runtime: 'voltagent' },
    port: 3141,
    skillService: { listSkills: () => [] },
    listUnconnectedACPRegistryEntries: async () => [
      { id: 'kiro', name: 'Kiro CLI', detected: registry.detected },
    ],
  } as never;
}

beforeEach(() => {
  probes.started.length = 0;
  probes.signals.length = 0;
  probes.active = 0;
  probes.peak = 0;
  probes.mode = 'answer';
  probes.holdOpen = undefined;
  registry.detected = false;
});
afterEach(() => vi.useRealTimers());

describe('observing the engines', () => {
  test('a look that began after the call reports the engines it saw with the time of the look, and a later look reports what changed', async () => {
    const discovery = createStatusDiscoveryCache(deps());
    const first = await discovery.observeAfter(discovery.scansBegun());
    expect(first).toMatchObject({
      status: 'observed',
      engines: [{ engineId: 'kiro', detected: false }],
    });
    expect(
      Number.isNaN(Date.parse((first as { observedAt: string }).observedAt)),
    ).toBe(false);

    registry.detected = true;
    const second = await discovery.observeAfter(discovery.scansBegun());
    expect(second).toMatchObject({
      status: 'observed',
      engines: [{ engineId: 'kiro', detected: true }],
    });
  });

  test('what a look saw is what the status route reads from then on: the next plain read starts no scan', async () => {
    const discovery = createStatusDiscoveryCache(deps());
    const app = createSystemStatusRoutes({
      ...(deps() as object),
      discovery,
    } as never);
    await discovery.observeAfter(discovery.scansBegun());
    registry.detected = true;
    await discovery.observeAfter(discovery.scansBegun());
    const started = probes.started.length;
    const body: any = await json(await app.request('/status'));
    expect(body.prerequisitesState).toBe('ready');
    expect(body.externalEngines).toMatchObject([
      { engineId: 'kiro', detected: true },
    ]);
    expect(probes.started).toHaveLength(started);
  });

  test('a look already running when the call began is joined, never followed by a second, and says it began too early to report', async () => {
    probes.mode = 'hold';
    let release: () => void = () => undefined;
    probes.holdOpen = new Promise<void>((resolve) => {
      release = resolve;
    });
    const discovery = createStatusDiscoveryCache(deps());
    // A status read starts a scan, as an ordinary poll does.
    discovery.read();
    await vi.waitFor(() => expect(probes.started).toHaveLength(3));
    const began = discovery.scansBegun();
    const joined = discovery.observeAfter(began);
    const alsoJoined = discovery.observeAfter(began);
    release();
    await expect(joined).resolves.toEqual({
      status: 'unobserved',
      reason: 'earlier_scan',
    });
    await expect(alsoJoined).resolves.toEqual({
      status: 'unobserved',
      reason: 'earlier_scan',
    });
    // Three presence probes, once: neither caller started a scan of its own.
    expect(probes.started).toHaveLength(3);
    expect(probes.peak).toBe(3);
    // And the next call, with nothing running, gets a look of its own.
    probes.holdOpen = undefined;
    probes.mode = 'answer';
    await expect(
      discovery.observeAfter(discovery.scansBegun()),
    ).resolves.toMatchObject({ status: 'observed' });
  });

  test('callers who arrive together while nothing is running share one look', async () => {
    const discovery = createStatusDiscoveryCache(deps());
    const began = discovery.scansBegun();
    const results = await Promise.all([
      discovery.observeAfter(began),
      discovery.observeAfter(began),
      discovery.observeAfter(began),
    ]);
    expect(results.map((result) => result.status)).toEqual([
      'observed',
      'observed',
      'observed',
    ]);
    expect(probes.started).toHaveLength(3);
  });

  test('a look that runs out of its budget is cancelled and reports nothing, whatever an earlier look kept', async () => {
    vi.useFakeTimers();
    const discovery = createStatusDiscoveryCache(deps());
    // An earlier look completed, so the host holds an answer to retain.
    await expect(
      discovery.observeAfter(discovery.scansBegun()),
    ).resolves.toMatchObject({ status: 'observed' });

    probes.mode = 'hold';
    probes.holdOpen = new Promise<void>(() => undefined);
    const pending = discovery.observeAfter(discovery.scansBegun());
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(pending).resolves.toEqual({
      status: 'unobserved',
      reason: 'timed_out',
    });
    // The budget stopped the work itself, not only the wait for it.
    expect(probes.signals.at(-1)?.aborted).toBe(true);
    expect(probes.active).toBe(0);
  });

  test('two looks one after the other, each out of time, never leave the first one’s work running beside the second', async () => {
    vi.useFakeTimers();
    probes.mode = 'hold';
    probes.holdOpen = new Promise<void>(() => undefined);
    const discovery = createStatusDiscoveryCache(deps());
    for (let round = 0; round < 2; round += 1) {
      const pending = discovery.observeAfter(discovery.scansBegun());
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(pending).resolves.toMatchObject({ status: 'unobserved' });
    }
    expect(probes.started).toHaveLength(6);
    // Three probes per look, never six: the first look's were over before the
    // second began.
    expect(probes.peak).toBe(3);
    expect(probes.active).toBe(0);
  });

  test('a look that throws reports nothing', async () => {
    const broken = {
      ...(deps() as object),
      listUnconnectedACPRegistryEntries: async () => {
        throw new Error('registry unreadable');
      },
    } as never;
    const discovery = createStatusDiscoveryCache(broken);
    // The registry read failing is a look with no engines to report, not a miss.
    const result = await discovery.observeAfter(discovery.scansBegun());
    expect(result.status === 'observed' ? result.engines : []).toEqual([]);
  });
});
