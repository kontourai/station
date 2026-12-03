// @vitest-environment node

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';

/**
 * station#1815 (review LOW-3). `/api/system/status`'s discovery refresh owns
 * an `AbortController` and threads it into every probe it makes except the
 * three CLI-presence ones, which it abandoned through `raceWithSignal` while
 * their `which` children kept running. The wiring is one argument per call
 * and exactly the kind of thing that regresses silently, so this file asserts
 * the binding rather than the mechanism: `detectCliOnPath`'s own handling of
 * a signal is proven in `src-server/utils/__tests__/cli-detection.test.ts`.
 *
 * NO ceiling is passed, deliberately, and that is asserted too — bounding how
 * long this cache waits and declaring a CLI absent are different decisions,
 * and only the first belongs to the refresh.
 */
const cliDetection = vi.hoisted(() => ({
  calls: [] as Array<[string, { signal?: AbortSignal; timeoutMs?: number }?]>,
  plan: new Map<string, () => Promise<boolean | undefined>>(),
}));
vi.mock('../../../utils/cli-detection.js', () => ({
  observeCliOnPath: (
    command: string,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ) => {
    cliDetection.calls.push([command, options]);
    return cliDetection.plan.get(command)?.() ?? Promise.resolve(false);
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

const prerequisites = vi.hoisted(() => ({
  signals: [] as Array<AbortSignal | undefined>,
}));
vi.mock('../../../providers/registries/registry.js', () => ({
  getAllPrerequisites: (options?: { signal?: AbortSignal }) => {
    prerequisites.signals.push(options?.signal);
    return Promise.resolve([]);
  },
  getProviderAdapters: () => [],
}));
vi.mock('../../../telemetry/metrics.js', () => ({
  onboardingRecommendations: { add: vi.fn() },
  systemOps: { add: vi.fn() },
  adapterReadiness: { add: vi.fn() },
}));
vi.mock('../../../providers/llm/bedrock.js', () => ({
  checkBedrockCredentials: vi.fn().mockResolvedValue(false),
}));
vi.mock('../../../services/agents/skill-service.js', () => ({
  SkillService: vi.fn(),
}));

const { createSystemStatusRoutes, STATUS_PREREQUISITES_CACHE_TTL_MS } =
  await import('../system-status-routes.js');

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
  } as never;
}

describe('/status CLI-presence probes (station#1815)', () => {
  beforeEach(() => {
    cliDetection.calls.length = 0;
    cliDetection.plan.clear();
    prerequisites.signals.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  test('a timed-out check preserves the prior observation without renewing freshness', async () => {
    vi.useFakeTimers();
    cliDetection.plan.set('codex', async () => true);
    const app = createSystemStatusRoutes(deps());
    const read = async () => json(await app.request('/status'));
    await read();
    await vi.advanceTimersByTimeAsync(0);
    const observed = await read();
    expect(observed.prerequisitesState).toBe('ready');
    expect(observed.cliPresence.codex).toMatchObject({
      state: 'present',
      freshness: 'observed',
      source: 'path',
    });
    expect(observed.cliPresence.claude.state).toBe('absent');
    const measuredAt = observed.cliPresence.codex.observedAt;

    vi.setSystemTime(Date.now() + STATUS_PREREQUISITES_CACHE_TTL_MS + 1);
    cliDetection.plan.set('codex', () => new Promise(() => {}));
    await read();
    await vi.advanceTimersByTimeAsync(2_000);
    const timedOut = await read();
    expect(timedOut.prerequisitesState).toBe('stale');
    expect(timedOut.clis.codex).toBe(true);
    expect(timedOut.cliPresence.codex).toEqual({
      state: 'present',
      freshness: 'retained',
      source: 'path',
      observedAt: measuredAt,
    });
    expect(prerequisites.signals.at(-1)?.aborted).toBe(true);
    const callsAfterDeadline = cliDetection.calls.length;
    await read();
    expect(cliDetection.calls).toHaveLength(callsAfterDeadline);

    cliDetection.plan.set('codex', async () => false);
    await vi.advanceTimersByTimeAsync(2_000);
    await read();
    await vi.advanceTimersByTimeAsync(0);
    const recovered = await read();
    expect(recovered.prerequisitesState).toBe('ready');
    expect(recovered.clis.codex).toBe(false);
    expect(recovered.cliPresence.codex).toMatchObject({
      state: 'absent',
      freshness: 'observed',
    });
    expect(recovered.cliPresence.codex.observedAt).not.toBe(measuredAt);
  });

  test('a first failed locator has unknown presence and no observation time', async () => {
    vi.useFakeTimers();
    cliDetection.plan.set('codex', async () => {
      throw new Error('locator unavailable');
    });
    const app = createSystemStatusRoutes(deps());
    await app.request('/status');
    await vi.advanceTimersByTimeAsync(0);
    const body = await json(await app.request('/status'));
    expect(body.prerequisitesState).toBe('stale');
    expect(body.cliPresence.codex).toEqual({
      state: 'unknown',
      freshness: 'unknown',
      source: null,
      observedAt: null,
    });
  });

  test('a fresh read answers from a discovery that began after the request, where a plain read inside the cache window answers from before', async () => {
    cliDetection.plan.set('codex', async () => false);
    const app = createSystemStatusRoutes(deps());
    await vi.waitFor(
      async () => {
        const body: any = await json(await app.request('/status'));
        expect(body.prerequisitesState).toBe('ready');
        expect(body.clis.codex).toBe(false);
      },
      { timeout: 3_000, interval: 5 },
    );

    // An installer has run since: the host's shell finds Codex now.
    cliDetection.plan.set('codex', async () => true);
    const plain: any = await json(await app.request('/status'));
    expect(plain.prerequisitesState).toBe('ready');
    expect(plain.clis.codex).toBe(false);
    const fresh: any = await json(await app.request('/status?fresh=1'));
    expect(fresh.prerequisitesState).toBe('ready');
    expect(fresh.clis.codex).toBe(true);
    // The new observation is what the cache keeps, so later plain reads agree.
    const after: any = await json(await app.request('/status'));
    expect(after.clis.codex).toBe(true);
  });

  test('a fresh read waits out a discovery already running, which began before the change, and then runs its own', async () => {
    let finishEarlier: () => void = () => undefined;
    cliDetection.plan.set(
      'codex',
      () =>
        new Promise<boolean>((resolve) => {
          finishEarlier = () => resolve(false);
        }),
    );
    const app = createSystemStatusRoutes(deps());
    await app.request('/status');
    await vi.waitFor(() =>
      expect(cliDetection.calls.some(([command]) => command === 'codex')).toBe(
        true,
      ),
    );
    // The running discovery asked before the install finished; the next asks after.
    cliDetection.plan.set('codex', async () => true);
    const fresh = Promise.resolve(app.request('/status?fresh=1')).then(json);
    finishEarlier();
    const body: any = await fresh;
    expect(body.clis.codex).toBe(true);
    expect(body.prerequisitesState).toBe('ready');
  });

  test('carries the refresh controller into every probe, and no ceiling', async () => {
    const app = createSystemStatusRoutes(deps());
    // The refresh is fired by the request and reported through the body, so
    // the discovery having COMPLETED is the observable, not a delay.
    await vi.waitFor(
      async () => {
        const body: any = await json(await app.request('/status'));
        expect(body.prerequisitesState).toBe('ready');
      },
      { timeout: 3_000, interval: 5 },
    );

    expect(cliDetection.calls.map(([command]) => command)).toEqual([
      'kiro-cli',
      'codex',
      'claude',
    ]);
    // The refresh's OWN controller, not a detached one: the same instance
    // `getAllPrerequisites` beside it was given. That equality is what makes
    // this a binding to the refresh rather than to some signal.
    const refreshSignal = prerequisites.signals.at(0);
    expect(refreshSignal).toBeInstanceOf(AbortSignal);
    for (const [, options] of cliDetection.calls) {
      expect(options?.signal).toBe(refreshSignal);
      expect(options?.timeoutMs).toBeUndefined();
    }
  });
});
