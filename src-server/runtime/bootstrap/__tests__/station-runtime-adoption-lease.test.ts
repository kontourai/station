// @vitest-environment node

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import {
  acquireStationHomeMaintenanceLease,
  acquireStationHomeRuntimeLease,
  StationHomeActiveError,
} from '@kontourai/station-shared/station-home-lifecycle';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { loadOrCreateAgentRegistry } from '../../../domain/agent-registry.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { adoptDetectedNativeEngines } from '../native-engine-adoption.js';
import {
  NATIVE_ENGINE_ADOPTION_SHUTDOWN_BUDGET_MS,
  StationRuntime,
} from '../station-runtime.js';

const makeTempDir = trackTempDirs();

const repoRoot = join(import.meta.dirname, '../../../..');
const source = (path: string) => readFileSync(join(repoRoot, path), 'utf-8');

/**
 * One Rust function's body, bounded at its closing brace.
 *
 * Slicing to end-of-file instead — which this helper did until a later
 * #1815 fix — makes "the first millisecond literal after the name" match
 * whatever comes next once the real one moves. Executing the likeliest
 * refactor, hoisting the poll interval to a named constant above the
 * function, made the extractor silently read a 3 s literal from an
 * unrelated function ninety-five lines further down while the test stayed
 * green: a self-checking mechanism certifying a number its own docblock
 * contradicts.
 */
function rustFunctionBody(text: string, name: string): string {
  const start = text.indexOf(`fn ${name}`);
  const open = text.indexOf('{', start);
  if (start < 0 || open < 0) {
    throw new Error(`${name}: no longer present in its source.`);
  }
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1;
    else if (text[index] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(open, index + 1);
    }
  }
  throw new Error(`${name}: unbalanced braces; the extractor cannot bound it.`);
}

/**
 * Every shutdown grace Station actually runs under, READ from its own source
 * rather than transcribed (station#1815).
 *
 * The budget's docblock used to derive itself from "the time this process
 * has", citing the 5 s Unix stop — a quantity that does not exist, and whose
 * assertion was wrong by 5x for the primary desktop product. Transcribing the
 * real numbers into a comment would have the same failure mode one revision
 * later, so they are extracted here and the relationship is what gets pinned.
 */
function supervisorGraceMs(): Record<string, number> {
  const platform = source('packages/cli/src/commands/platform.ts');
  const desktopTerminate = rustFunctionBody(
    source('src-desktop/src/lib.rs'),
    'terminate_desktop_child',
  );
  const serviceCommand = source('packages/cli/src/commands/service-command.ts');
  const read = (label: string, pattern: RegExp, text: string): number => {
    const match = pattern.exec(text);
    if (!match?.[1]) {
      throw new Error(
        `${label}: '${pattern}' no longer matches its source. The grace moved, ` +
          'or the code did — either way this table has stopped being true.',
      );
    }
    return Number(match[1].replaceAll('_', ''));
  };

  return {
    // `taskkill /F` is the forced form: no graceful phase at all.
    'station-stop-windows': /'taskkill',\s*\[\s*'\/F'/.test(platform) ? 0 : NaN,
    'desktop-quit':
      read('desktop-quit attempts', /for _ in 0\.\.(\d+)/, desktopTerminate) *
      read(
        'desktop-quit interval',
        /Duration::from_millis\((\d+)\)/,
        desktopTerminate,
      ),
    'station-stop-unix': read(
      'station-stop-unix',
      /const deadline = Date\.now\(\) \+ (\d+);/,
      platform,
    ),
    // The unit renders TimeoutStopSec from SYSTEMD_STOP_TIMEOUT_SECONDS: the
    // longer of `service run`'s own shutdown deadline and the fixed
    // launcher's stop budget (#2675 D), plus a margin. All three are read.
    systemd: (() => {
      const deadlineMs = read(
        'systemd shutdown deadline',
        /SERVICE_SHUTDOWN_DEADLINE_MS = ([\d_]+);/,
        serviceCommand,
      );
      const budget = /LAUNCHER_STOP_BUDGET_MS = ([\d_]+(?: \+ [\d_]+)*);/.exec(
        serviceCommand,
      )?.[1];
      if (!budget) {
        throw new Error(
          'systemd launcher stop budget: LAUNCHER_STOP_BUDGET_MS no longer matches its source.',
        );
      }
      const launcherMs = budget
        .split(' + ')
        .reduce((total, term) => total + Number(term.replaceAll('_', '')), 0);
      const marginSeconds = read(
        'systemd stop margin',
        /SYSTEMD_STOP_TIMEOUT_SECONDS =\s*Math\.ceil\(\s*Math\.max\(SERVICE_SHUTDOWN_DEADLINE_MS, LAUNCHER_STOP_BUDGET_MS\) \/ 1_000,?\s*\) \+ (\d+);/,
        serviceCommand,
      );
      return (
        (Math.ceil(Math.max(deadlineMs, launcherMs) / 1000) + marginSeconds) *
        1000
      );
    })(),
    launchd:
      read(
        'launchd',
        /LAUNCHD_EXIT_TIMEOUT_SECONDS = (\d+)/,
        source('packages/cli/src/commands/service-launchd.ts'),
      ) * 1000,
    // A bare SIGTERM has no supervisor and no deadline.
    'bare-sigterm': Number.POSITIVE_INFINITY,
  };
}

/**
 * station#1815. The runtime holds this home's runtime lease from construction
 * until shutdown releases it, and boot fires a native-engine adoption window
 * that probes the host PATH and then WRITES the agent registry. Aborting that
 * window ends its retry schedule; it does not end a probe or a write already
 * running. Releasing the lease on the abort alone therefore handed the home
 * away — to a maintenance holder in production, to `rm -rf` in a test — with a
 * writer still live, observed as `STATION_HOME_RESET_REQUIRED` and `ENOENT:
 * rename` attributed to whichever case happened to be running (#1791).
 *
 * What these cases have to hold is an ORDER, and it has two halves. The wait
 * comes AFTER every teardown step the window cannot affect — a stop SIGKILLs
 * 5 s after SIGTERM, so a wait at the front of teardown means none of it runs
 * — and BEFORE the only two steps that depend on the window: the loader
 * dispose and the lease release.
 */

interface ShutdownDouble {
  runtime: any;
  log: string[];
  release: ReturnType<typeof vi.fn>;
}

/**
 * The teardown steps `shutdownAfterConfigurationDrain` walks, reduced to the
 * ones it cannot skip. Everything here settles synchronously or in
 * microtasks, which is what makes the adoption window the ONLY outstanding
 * work in these cases — see `letShutdownRunToQuiescence`.
 *
 * `orchestrationEventStore.close`, `configLoader.dispose` and the lease
 * release all record into one array, so the order between them is the
 * observable. The event-store close is the marker for "teardown that does not
 * depend on the window": it is the last such step before the wait.
 */
function shutdownDouble(): ShutdownDouble {
  const log: string[] = [];
  const runtime = Object.create(StationRuntime.prototype) as any;
  const release = vi.fn(() => {
    log.push('lease-released');
  });

  runtime.logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
  runtime.timers = [];
  runtime.nativeEngineAdoptionAbort = new AbortController();
  runtime.enginePrerequisitePrimingAbort = new AbortController();
  runtime.agentConfigurationPersistenceQueue = Promise.resolve();
  runtime.agentConfigurationMutationQueue = Promise.resolve();
  runtime.configurationSourceUnsubscribers = [];
  runtime.mcpConfigs = new Map();
  runtime.activeAgents = new Map();
  runtime.acpBridge = { shutdown: vi.fn(async () => {}) };
  runtime.feedbackService = { stop: vi.fn() };
  runtime.voiceService = { stop: vi.fn(async () => {}) };
  runtime.scopedTerminals = {};
  runtime.configLoader = {
    getProjectHomeDir: () => '/tmp/station-home-under-test',
    dispose: vi.fn(async () => {
      log.push('loader-disposed');
    }),
  };
  runtime.stationEnvironmentId = 'env-under-test';
  // Set because `stationEnvironmentId` is: `recordRuntimeLifecycle` returns
  // early without one, and a double that carries an identity but cannot
  // record its own lifecycle is not a shape the runtime ever has.
  runtime.operationalEventPublisher = {
    append: vi.fn(() => ({ kind: 'appended' as const })),
  };
  runtime.pluginOperationalEventSubscriptions = {
    close: vi.fn(async () => ({ kind: 'closed' as const })),
  };
  runtime.orchestrationEventStore = {
    close: vi.fn(() => {
      log.push('event-store-closed');
      return { kind: 'closed' as const };
    }),
  };
  runtime.stationHomeRuntimeLease = { ownerId: 'test-owner', release };
  return { runtime, log, release };
}

/**
 * Let the whole teardown run out.
 *
 * Deliberately not a budget on the behaviour under test: the adoption window
 * is the only thing in this double that has not settled, so a shutdown that
 * is NOT waiting for it has nothing left to do and has already released the
 * lease. The slack only ever helps the defect show itself — a slower host
 * gives an unfixed shutdown more time to release early, never less — so this
 * cannot pass by luck the way a deadline polled against the fixed behaviour
 * could.
 */
async function letShutdownRunToQuiescence(): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('shutdown and the native-engine adoption window (station#1815)', () => {
  test('cancels a contended registry write before releasing the home lease', async () => {
    const directory = makeTempDir('station-adoption-contention-');
    const { runtime } = shutdownDouble();
    const loader = new ConfigLoader({ projectHomeDir: directory });
    const config = join(directory, 'config');
    const registry = join(config, 'agent-registry.json');
    const lock = `${registry}.mutation`;
    await loadOrCreateAgentRegistry(loader);
    const registryBefore = readFileSync(registry, 'utf8');
    const lease = acquireStationHomeRuntimeLease(directory);
    runtime.stationHomeRuntimeLease = lease;
    runtime.configLoader = loader;
    const release = await acquireFileMutationLockAsync(lock);
    const holder = readFileSync(lock, 'utf8');
    const registryFiles = () =>
      readdirSync(config)
        .filter((file) => file.startsWith('agent-registry.json'))
        .sort();
    const filesBefore = registryFiles();
    const claudeConfigDir = join(directory, 'claude');
    mkdirSync(claudeConfigDir);
    writeFileSync(
      join(claudeConfigDir, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'fixture' } }),
    );
    const adoption = adoptDetectedNativeEngines({
      configLoader: loader,
      logger: runtime.logger,
      env: { CLAUDE_CONFIG_DIR: claudeConfigDir },
      detect: async (command) => command === 'claude',
      delaysMs: [0],
      signal: runtime.nativeEngineAdoptionAbort.signal,
    });
    runtime.nativeEngineAdoptionSettled = adoption;
    runtime.nativeEngineAdoptionSettleBudgetMs = () => 1_000;

    try {
      await vi.waitFor(
        () => {
          expect(
            readdirSync(config).some((file) =>
              /^agent-registry\.json\.mutation\..+\.tmp$/.test(file),
            ),
          ).toBe(true);
        },
        { timeout: 2_000 },
      );
      expect(() => acquireStationHomeMaintenanceLease(directory)).toThrow(
        StationHomeActiveError,
      );

      await runtime.shutdown();
      const maintenance = acquireStationHomeMaintenanceLease(directory);
      maintenance.release();
      expect(readFileSync(lock, 'utf8')).toBe(holder);
      expect(readFileSync(registry, 'utf8')).toBe(registryBefore);
      expect(registryFiles()).toEqual(filesBefore);
      expect((await adoption).outcomes.claude).toBe('interrupted');
    } finally {
      await release();
      await adoption;
      await loader.dispose();
      lease.release();
    }
  });

  test('tears down everything else first, then waits, then disposes and releases', async () => {
    const { runtime, log, release } = shutdownDouble();
    let landWrite!: () => void;
    // Stands in for the exact thing the abort cannot stop: an
    // `adoptNativeEngineConnection` call that was already running when
    // shutdown began. Its resolution IS the write.
    runtime.nativeEngineAdoptionSettled = new Promise<void>((resolve) => {
      landWrite = () => {
        log.push('registry-write');
        resolve();
      };
    });
    runtime.nativeEngineAdoptionSettleBudgetMs = () => 60_000;

    let shutdownResolved = false;
    const shutdown = runtime.shutdown().then(() => {
      shutdownResolved = true;
    });

    await letShutdownRunToQuiescence();
    // The half that catches a wait-first teardown: with the wait at the front of
    // teardown this array is still EMPTY here, and a stop that SIGKILLs at 5 s
    // would have taken the event-store close, the service shutdown and the
    // plugin subscription close down with it.
    expect(log).toEqual(['event-store-closed']);
    expect(shutdownResolved).toBe(false);
    expect(runtime.configLoader.dispose).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();

    landWrite();
    await shutdown;
    expect(log).toEqual([
      'event-store-closed',
      'registry-write',
      'loader-disposed',
      'lease-released',
    ]);
  });

  test('aborts the window before waiting on it', async () => {
    const { runtime } = shutdownDouble();
    let abortedWhenObserved: boolean | undefined;
    runtime.nativeEngineAdoptionSettled = Promise.resolve().then(() => {
      abortedWhenObserved = runtime.nativeEngineAdoptionAbort.signal.aborted;
    });
    runtime.nativeEngineAdoptionSettleBudgetMs = () => 60_000;

    await runtime.shutdown();

    // A wait that did not cancel first would wait out the window's whole
    // ~2.2 minute retry schedule.
    expect(abortedWhenObserved).toBe(true);
  });

  test('discloses a window it ran out of time for without failing the shutdown', async () => {
    const { runtime, log, release } = shutdownDouble();
    // A writer that never settles. This is NOT only the wedged case: the
    // registry write takes two file mutation locks at a 10 s admission
    // deadline each and retries up to 8 times, so ordinary contention reaches
    // here too — which is why expiry must not report a wedge, and must not
    // make an otherwise clean shutdown reject.
    runtime.nativeEngineAdoptionSettled = new Promise<void>(() => {});
    runtime.nativeEngineAdoptionSettleBudgetMs = () => 25;

    // Fake timers so the ONE thing this case cannot observe any other way —
    // that the wait ends at the budget it was given — is settled by advancing
    // exactly that far, not by out-waiting it. Nothing else on this double's
    // teardown path depends on a timer firing. Under a real clock a budget
    // widened by a defect is indistinguishable from a slow host until the
    // runner's own deadline expires, which reports a timeout rather than the
    // condition.
    vi.useFakeTimers();
    try {
      let outcome: unknown = 'still waiting on the adoption window';
      void runtime.shutdown().then(
        (value: unknown) => {
          outcome = value ?? 'resolved';
        },
        (error: unknown) => {
          outcome = error;
        },
      );
      // Exactly the budget. A budget that has been widened leaves `outcome`
      // untouched and this case names that, rather than expiring on the
      // runner's deadline with a timeout that says nothing.
      await vi.advanceTimersByTimeAsync(25);
      await vi.advanceTimersByTimeAsync(0);

      expect(outcome).toBe('resolved');
    } finally {
      vi.useRealTimers();
    }

    const [message, fields] = runtime.logger.warn.mock.calls.at(-1) ?? [];
    expect(message).toMatch(/still running when shutdown ran out of time/);
    // The claim has to stay the one that is derivable. Naming only a wedge
    // here would be #1814's mistake with a different subject.
    expect(message).toMatch(/contention or a wedge/);
    expect(message).toMatch(
      /reaped by the next lease scan after this process is gone/,
    );
    // Which home, on a host running several instances.
    expect(fields).toEqual({
      budgetMs: 25,
      homeDir: '/tmp/station-home-under-test',
      environmentId: 'env-under-test',
      leaseOwnerId: 'test-owner',
    });

    // Neither claim the runtime can no longer make is made.
    expect(release).not.toHaveBeenCalled();
    expect(runtime.configLoader.dispose).not.toHaveBeenCalled();
    // Everything that does not depend on the writer still ran.
    expect(log).toEqual(['event-store-closed']);
    expect(runtime.orchestrationEventStore.close).toHaveBeenCalledTimes(1);
  });

  test('waits the shipped budget when nothing overrides it', async () => {
    const { runtime, release } = shutdownDouble();
    runtime.nativeEngineAdoptionSettled = new Promise<void>(() => {});
    // No override: this case reads whatever the runtime itself would use.

    vi.useFakeTimers();
    try {
      let resolved = false;
      void runtime.shutdown().then(() => {
        resolved = true;
      });
      await vi.advanceTimersByTimeAsync(
        NATIVE_ENGINE_ADOPTION_SHUTDOWN_BUDGET_MS - 1,
      );
      expect(resolved).toBe(false);
      expect(runtime.logger.warn).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(resolved).toBe(true);
      expect(runtime.logger.warn.mock.calls.at(-1)?.[1]).toMatchObject({
        budgetMs: NATIVE_ENGINE_ADOPTION_SHUTDOWN_BUDGET_MS,
      });
    } finally {
      vi.useRealTimers();
    }
    expect(release).not.toHaveBeenCalled();
  });

  test('kills the wait before its disclosure under exactly three supervisors', () => {
    const graces = supervisorGraceMs();
    // A misread regex must red as a missing grace, never pass as a NaN that
    // silently drops out of the comparisons below.
    for (const [supervisor, ms] of Object.entries(graces)) {
      expect(`${supervisor}=${ms}`).not.toMatch(/NaN/);
    }

    // The relation the docblock's operative sentence asserts, computed.
    //
    // The grace starts at SIGTERM and the settle is deliberately LAST, so the
    // wait begins somewhere after zero and ends at that offset plus the
    // budget. Reaching the warning therefore requires `grace > budget`
    // STRICTLY. The previous version of this case filtered on `<` and so
    // discarded the one boundary that mattered: `station stop` on Unix gives
    // exactly the budget, the kill always lands inside the wait, and the
    // docblock claimed that supervisor as one that reaches the disclosure.
    const cannotReachDisclosure = Object.entries(graces)
      .filter(([, ms]) => ms <= NATIVE_ENGINE_ADOPTION_SHUTDOWN_BUDGET_MS)
      .map(([supervisor]) => supervisor)
      .sort();
    expect(cannotReachDisclosure).toEqual([
      'desktop-quit',
      'station-stop-unix',
      'station-stop-windows',
    ]);
    // And the boundary itself, named: equality is the case the strict
    // comparison exists for, and a `<` here would pass while it held.
    expect(graces['station-stop-unix']).toBe(
      NATIVE_ENGINE_ADOPTION_SHUTDOWN_BUDGET_MS,
    );

    // The literal, beside the computed case for the reason my own notes give:
    // a test written only against the constant follows the constant anywhere.
    expect(NATIVE_ENGINE_ADOPTION_SHUTDOWN_BUDGET_MS).toBe(5_000);
    // systemd's grace as the unit renders it (#2675 D): 135 s of launcher
    // stop budget plus a 30 s margin.
    expect(graces.systemd).toBe(165_000);
  });

  test('a window that already settled costs shutdown nothing', async () => {
    const { runtime, log, release } = shutdownDouble();
    runtime.nativeEngineAdoptionSettled = Promise.resolve();
    runtime.nativeEngineAdoptionSettleBudgetMs = () => 25;

    await runtime.shutdown();

    expect(release).toHaveBeenCalledTimes(1);
    expect(runtime.logger.warn).not.toHaveBeenCalled();
    expect(log).toEqual([
      'event-store-closed',
      'loader-disposed',
      'lease-released',
    ]);
  });

  test('disposes the terminal sessions the routes composed', async () => {
    const { runtime } = shutdownDouble();
    runtime.nativeEngineAdoptionSettled = Promise.resolve();
    runtime.nativeEngineAdoptionSettleBudgetMs = () => 25;
    const dispose = vi.fn(async () => {});
    runtime.scopedTerminals.sessions = { dispose };

    await runtime.shutdown();

    expect(dispose).toHaveBeenCalledTimes(1);
  });
});

describe('EventStore closure and the Station home lease', () => {
  test('retains maintenance exclusion until an active subscription and the store close', async () => {
    const directory = makeTempDir('station-close-lease-');
    const lease = acquireStationHomeRuntimeLease(directory);
    const store = new EventStore(join(directory, 'events.sqlite'));
    const { runtime } = shutdownDouble();
    runtime.stationHomeRuntimeLease = lease;
    runtime.orchestrationEventStore = store;
    runtime.nativeEngineAdoptionSettled = Promise.resolve();
    runtime.configLoader.getProjectHomeDir = () => directory;
    let observed!: () => void;
    const started = new Promise<void>((resolve) => {
      observed = resolve;
    });
    let finish!: (value: { kind: 'accepted' }) => void;
    const observation = new Promise<{ kind: 'accepted' }>((resolve) => {
      finish = resolve;
    });
    const registry = store.createOperationalEventSubscriptionRegistry({
      authorize: () => ({
        kind: 'granted',
        consumerId: 'shutdown.lease',
        projection: 'envelope',
      }),
    });
    const opened = registry.open({
      declaration: {
        subscriber: {
          id: 'shutdown-lease',
          version: '1.0.0',
          class: 'built-in',
        },
        purpose: 'verification',
        eventTypes: ['station.runtime.lifecycle/v1'],
        requiredScopes: [],
      },
      adapter: {
        observe: () => {
          observed();
          return observation;
        },
      },
    });
    if (opened.kind !== 'opened') throw new Error('subscription did not open');
    expect(
      store.createOperationalEventPublisher().append({
        schemaVersion: 'station.operational-event/v1',
        id: 'shutdown-lease-event',
        type: 'station.runtime.lifecycle/v1',
        producer: { id: 'station-server', version: '1' },
        occurredAt: '2026-10-26T00:00:00.000Z',
        scopes: [],
        payload: {
          schema: 'station.runtime.lifecycle/v1',
          data: { phase: 'ready' },
        },
        privacy: 'private',
        delivery: 'durable',
      }),
    ).toMatchObject({ kind: 'appended' });
    const dispatch = opened.subscription.dispatchOne();
    try {
      await started;
      await expect(runtime.shutdown()).rejects.toThrow(
        'Orchestration EventStore did not close: pending',
      );
      expect(() => acquireStationHomeMaintenanceLease(directory)).toThrow(
        StationHomeActiveError,
      );
      finish({ kind: 'accepted' });
      await expect(dispatch).resolves.toEqual({ kind: 'dead-lettered' });
      await vi.waitFor(() =>
        expect(registry.close()).toEqual({ kind: 'closed' }),
      );
      await runtime.shutdown();
      const maintenance = acquireStationHomeMaintenanceLease(directory);
      maintenance.release();
    } finally {
      finish({ kind: 'accepted' });
      await dispatch;
      await vi.waitFor(() => expect(store.close()).toEqual({ kind: 'closed' }));
      lease.release();
    }
  });

  test('retains the home when the store reports unavailable and releases on a closed retry', async () => {
    const directory = makeTempDir('station-unavailable-lease-');
    const lease = acquireStationHomeRuntimeLease(directory);
    const { runtime } = shutdownDouble();
    runtime.stationHomeRuntimeLease = lease;
    runtime.nativeEngineAdoptionSettled = Promise.resolve();
    runtime.configLoader.getProjectHomeDir = () => directory;
    runtime.orchestrationEventStore.close.mockReturnValue({
      kind: 'unavailable',
    });
    try {
      await expect(runtime.shutdown()).rejects.toThrow(
        'Orchestration EventStore did not close: unavailable',
      );
      expect(() => acquireStationHomeMaintenanceLease(directory)).toThrow(
        StationHomeActiveError,
      );
      runtime.orchestrationEventStore.close.mockReturnValue({ kind: 'closed' });
      await runtime.shutdown();
      const maintenance = acquireStationHomeMaintenanceLease(directory);
      maintenance.release();
    } finally {
      lease.release();
    }
  });
});

describe('broker cleanup and the Station home lease', () => {
  test('slow broker retirement does not block ordinary cleanup or release the home early', async () => {
    const { runtime, log, release } = shutdownDouble();
    const lifetime = new AbortController();
    runtime.virtualApplicationLifetime = lifetime;
    let finish!: () => void;
    runtime.selfHostedBroker = {
      shutdown: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      ),
    };
    const stopped = runtime.shutdown();
    await letShutdownRunToQuiescence();
    expect(lifetime.signal.aborted).toBe(true);
    expect(log).toContain('event-store-closed');
    expect(release).not.toHaveBeenCalled();
    finish();
    await stopped;
    expect(release).toHaveBeenCalledOnce();
  });

  test('a broker-only cleanup failure is reported and retains home ownership', async () => {
    const { runtime, log, release } = shutdownDouble();
    const failure = new Error('broker cleanup unconfirmed');
    const broker = {
      shutdown: vi.fn(async () => {
        throw failure;
      }),
    };
    runtime.selfHostedBroker = broker;
    await expect(runtime.shutdown()).rejects.toBe(failure);
    expect(log).toContain('event-store-closed');
    expect(runtime.configLoader.dispose).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalled();
    expect(runtime.selfHostedBroker).toBe(broker);
  });
});
