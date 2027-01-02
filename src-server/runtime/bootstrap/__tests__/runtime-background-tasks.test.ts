import { normalize } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  mergeRuntimeACPConnections,
  scheduleRuntimePluginUpdateCheck,
  startRuntimeACPConnections,
} from '../runtime-background-tasks.js';
import { initializeRuntimeBackgroundTasks } from '../runtime-initialize.js';

const { loadOrCreateAgentRegistry } = vi.hoisted(() => ({
  loadOrCreateAgentRegistry: vi.fn(),
}));

vi.mock('../../../domain/agent-registry.js', () => ({
  loadOrCreateAgentRegistry,
  reconcilePluginEngineConnections: vi.fn(),
}));

const { reapEngineSpawnTmpDir } = vi.hoisted(() => ({
  reapEngineSpawnTmpDir: vi.fn(),
}));

vi.mock('../../../services/infra/engine-spawn-tmpdir.js', () => ({
  engineSpawnTmpDirPath: vi.fn(() => '/tmp/station-engine-spawn'),
  reapEngineSpawnTmpDir,
}));

describe('mergeRuntimeACPConnections', () => {
  test('merges provider ACP connections without duplicating configured ids', () => {
    const merged = mergeRuntimeACPConnections(
      [
        { id: 'configured-1', name: 'Configured One' },
        { id: 'shared', name: 'Configured Shared' },
      ],
      [
        {
          provider: {
            getConnections: () => [
              { id: 'provider-1', name: 'Provider One' },
              { id: 'shared', name: 'Provider Shared' },
            ],
          },
        },
      ],
    );

    expect(merged).toEqual([
      { id: 'configured-1', name: 'Configured One' },
      { id: 'shared', name: 'Configured Shared' },
      { id: 'provider-1', name: 'Provider One' },
    ]);
  });
});

describe('startRuntimeACPConnections', () => {
  function harness() {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const acpBridge = {
      startAll: vi.fn().mockResolvedValue(undefined),
      isConnected: vi.fn().mockReturnValue(true),
    };
    return { logger, acpBridge };
  }

  test('starts configured ACP connections and reports readiness', async () => {
    const { logger, acpBridge } = harness();
    const onReady = vi.fn();

    startRuntimeACPConnections({
      loadACPConfig: async () => ({ connections: [] }),
      acpBridge: acpBridge as any,
      logger: logger as any,
      listProvidersFn: (() => []) as any,
      onReady,
    });
    // archive#3404: boot is the `'background'` probe path — nothing awaits
    // this chain, so first contact with a cold engine may take the long
    // budget. Asserted here because it is the ONE call site that opts in.
    await vi.waitFor(() =>
      expect(acpBridge.startAll).toHaveBeenCalledWith([], 'background'),
    );
    expect(logger.info).toHaveBeenCalledWith(
      '[Runtime] ACP connections established',
    );
    expect(onReady).toHaveBeenCalledOnce();
  });

  test('does not reload Agents after a start with no connected engine', async () => {
    const { logger, acpBridge } = harness();
    acpBridge.isConnected.mockReturnValue(false);
    const onReady = vi.fn();
    startRuntimeACPConnections({
      loadACPConfig: async () => ({ connections: [] }),
      acpBridge: acpBridge as any,
      logger: logger as any,
      listProvidersFn: (() => []) as any,
      onReady,
    });
    await vi.waitFor(() =>
      expect(acpBridge.isConnected).toHaveBeenCalledOnce(),
    );
    expect(acpBridge.startAll).toHaveBeenCalledWith([], 'background');
    expect(onReady).not.toHaveBeenCalled();
  });

  test('reports ACP-ready reconciliation failure without relabeling startup as failed', async () => {
    const { logger, acpBridge } = harness();
    startRuntimeACPConnections({
      loadACPConfig: async () => ({ connections: [] }),
      acpBridge: acpBridge as any,
      logger: logger as any,
      listProvidersFn: (() => []) as any,
      onReady: async () => {
        throw new Error('rebind failed');
      },
    });

    await vi.waitFor(() =>
      expect(logger.warn).toHaveBeenCalledWith(
        '[Runtime] ACP-ready reconciliation failed',
        { error: 'rebind failed' },
      ),
    );
    expect(logger.warn).not.toHaveBeenCalledWith(
      '[Runtime] ACP startup failed',
      expect.anything(),
    );
  });

  test('reports a failed ACP startup', async () => {
    const { logger, acpBridge } = harness();
    acpBridge.startAll.mockRejectedValue(new Error('bridge down'));
    startRuntimeACPConnections({
      loadACPConfig: async () => ({ connections: [] }),
      acpBridge: acpBridge as any,
      logger: logger as any,
      listProvidersFn: (() => []) as any,
    });
    await vi.waitFor(() =>
      expect(logger.warn).toHaveBeenCalledWith('[Runtime] ACP startup failed', {
        error: 'bridge down',
      }),
    );
  });

  test.each([true, false])(
    'only suppresses the owned cancellation while reading the switch (own reason %s)',
    async (ownReason) => {
      const { logger, acpBridge } = harness();
      const controller = new AbortController();
      const loadACPSwitchOn = vi.fn(async () => {
        controller.abort();
        throw ownReason
          ? controller.signal.reason
          : new Error('switch unreadable');
      });
      await startRuntimeACPConnections({
        signal: controller.signal,
        loadACPConfig: async () => ({ connections: [] }),
        loadACPSwitchOn,
        acpBridge,
        logger: { ...logger, debug: vi.fn() },
        listProvidersFn: () => [],
      });
      expect(loadACPSwitchOn).toHaveBeenCalledOnce();
      expect(acpBridge.startAll).not.toHaveBeenCalled();
      if (ownReason) expect(logger.warn).not.toHaveBeenCalled();
      else
        expect(logger.warn).toHaveBeenCalledWith(
          '[Runtime] ACP startup failed',
          {
            error: 'switch unreadable',
          },
        );
    },
  );

  test('preparation releases shutdown before a handshake and skips late readiness', async () => {
    const { logger, acpBridge } = harness();
    const controller = new AbortController();
    const onReady = vi.fn();
    let finish!: () => void;
    const handshake = new Promise<void>((resolve) => {
      finish = resolve;
    });
    acpBridge.startAll.mockReturnValue(handshake);
    try {
      await startRuntimeACPConnections({
        signal: controller.signal,
        loadACPConfig: async () => ({ connections: [] }),
        acpBridge,
        logger: { ...logger, debug: vi.fn() },
        listProvidersFn: () => [],
        onReady,
      });
      expect(acpBridge.startAll).toHaveBeenCalledOnce();
      controller.abort();
    } finally {
      finish();
      await handshake;
    }
    expect(acpBridge.isConnected).not.toHaveBeenCalled();
    expect(onReady).not.toHaveBeenCalled();
  });

  test('starts only ACP runtimes committed in the Agent registry', async () => {
    const { logger, acpBridge } = harness();
    startRuntimeACPConnections({
      loadACPConfig: async () => ({
        connections: [
          { id: 'committed', name: 'Committed' },
          { id: 'orphan', name: 'Failed CAS orphan' },
        ],
      }),
      loadRegisteredRuntimeConnectionIds: async () =>
        new Set(['committed', 'plugin-committed']),
      acpBridge: acpBridge as any,
      logger: logger as any,
      listProvidersFn: (() => [
        {
          provider: {
            getConnections: () => [
              { id: 'plugin-committed', name: 'Plugin committed' },
              { id: 'plugin-orphan', name: 'Plugin orphan' },
            ],
          },
        },
      ]) as any,
    });

    await vi.waitFor(() =>
      expect(acpBridge.startAll).toHaveBeenCalledWith(
        [
          { id: 'committed', name: 'Committed' },
          { id: 'plugin-committed', name: 'Plugin committed' },
        ],
        'background',
      ),
    );
  });
});

describe('scheduleRuntimeEngineSpawnTmpReaping', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    loadOrCreateAgentRegistry.mockReset();
    reapEngineSpawnTmpDir.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test.each([
    {
      failure: 'ACP config loading',
      loadACPConfig: async () => {
        throw new Error('corrupt ACP config');
      },
      setRegistryFailure: () => undefined,
      error: 'corrupt ACP config',
    },
    {
      failure: 'Agent registry loading',
      loadACPConfig: async () => ({ connections: [] }),
      setRegistryFailure: () =>
        loadOrCreateAgentRegistry.mockRejectedValueOnce(
          new Error('corrupt Agent registry'),
        ),
      error: 'corrupt Agent registry',
    },
  ])(
    'arms the reaper through runtime initialization when $failure rejects',
    async ({ loadACPConfig, setRegistryFailure, error }) => {
      const timers: NodeJS.Timeout[] = [];
      const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
      const acpBridge = {
        startAll: vi.fn(),
        isConnected: vi.fn(),
      };

      setRegistryFailure();
      // Exercise the production runtime-initialize wiring rather than manually
      // imposing the desired helper-call order. If reaping moves behind ACP
      // startup again, either rejection leaves no interval or initial sweep.
      initializeRuntimeBackgroundTasks({
        timers,
        logger: logger as any,
        configLoader: { loadACPConfig } as any,
        acpBridge: acpBridge as any,
      });

      await vi.waitFor(() =>
        expect(logger.warn).toHaveBeenCalledWith(
          '[Runtime] ACP startup failed',
          {
            error,
          },
        ),
      );
      await vi.waitFor(() =>
        expect(reapEngineSpawnTmpDir).toHaveBeenCalledTimes(1),
      );
      expect(timers).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(reapEngineSpawnTmpDir).toHaveBeenCalledTimes(2);
      expect(acpBridge.startAll).not.toHaveBeenCalled();
    },
  );
});

describe('scheduleRuntimePluginUpdateCheck', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('runs the update scan in-process and emits an event when updates are available', async () => {
    const timers: NodeJS.Timeout[] = [];
    const eventBus = { emit: vi.fn() };
    const logger = {
      info: vi.fn(),
      warn: vi.fn(),
      debug: vi.fn(),
    };
    // station#2236: the scan is injected — the previous shape HTTP
    // self-fetched the operator-only route headerless and 401'd every boot.
    // No fetch happens here by construction: there is no fetch to inject.
    const checkForUpdates = vi.fn(async (_pluginsDir: string) => ({
      updates: [{ name: 'plugin-1' }],
    }));

    scheduleRuntimePluginUpdateCheck({
      timers,
      projectHomeDir: '/fake/home',
      checkForUpdates,
      eventBus,
      logger,
    });

    expect(timers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);

    expect(checkForUpdates).toHaveBeenCalledWith(
      normalize('/fake/home/plugins'),
    );
    expect(eventBus.emit).toHaveBeenCalledWith('plugins:updates-available', {
      count: 1,
      updates: [{ name: 'plugin-1' }],
    });
    expect(logger.info).toHaveBeenCalledWith('Plugin updates available', {
      count: 1,
    });
  });

  test('stays silent when the scan finds no updates, and degrades to debug when the scan throws', async () => {
    const timers: NodeJS.Timeout[] = [];
    const eventBus = { emit: vi.fn() };
    const logger = {
      info: vi.fn(),
      warn: vi.fn(),
      debug: vi.fn(),
    };
    const checkForUpdates = vi.fn(async (_pluginsDir: string) => ({
      updates: [],
    }));

    scheduleRuntimePluginUpdateCheck({
      timers,
      projectHomeDir: '/fake/home',
      checkForUpdates,
      eventBus,
      logger,
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(eventBus.emit).not.toHaveBeenCalled();

    checkForUpdates.mockRejectedValueOnce(new Error('scan blew up'));
    const timers2: NodeJS.Timeout[] = [];
    scheduleRuntimePluginUpdateCheck({
      timers: timers2,
      projectHomeDir: '/fake/home',
      checkForUpdates,
      eventBus,
      logger,
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(eventBus.emit).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(
      'Failed to check for plugin updates',
      { error: 'scan blew up' },
    );
  });
});
