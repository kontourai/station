import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// The probe is the thing that runs the engine's program: every probe created
// here is a program started.
const probeInstances: Array<{
  id: string;
  probe: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
}> = [];

vi.mock('../acp-probe.js', () => ({
  ACPProbe: vi.fn().mockImplementation(function MockACPProbe(config: {
    id: string;
  }) {
    const instance = {
      id: config.id,
      lastProbeAt: 0,
      isAvailable: () => true,
      dispose: vi.fn().mockResolvedValue(undefined),
      probe: vi.fn(async () => {
        instance.lastProbeAt = Date.now();
        return true;
      }),
    };
    probeInstances.push(instance);
    return instance;
  }),
}));

import {
  admitBackgroundACPConnections,
  startRuntimeACPConnections,
} from '../../../runtime/bootstrap/runtime-background-tasks.js';
import { ACPManager } from '../acp-manager.js';

const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
const saved = (id: string, enabled: boolean) => ({
  id,
  name: id,
  command: 'engine',
  enabled,
});

describe('background ACP probing admits only a registered, turned-on engine', () => {
  beforeEach(() => {
    probeInstances.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  /** Boot, through the real boot task and the real manager. */
  async function boot(input: {
    connections: ReturnType<typeof saved>[];
    registered: string[];
    acpSwitchOn?: boolean;
  }) {
    const manager = new ACPManager(logger, '/tmp');
    startRuntimeACPConnections({
      loadACPConfig: async () => ({ connections: input.connections }),
      loadRegisteredRuntimeConnectionIds: async () => new Set(input.registered),
      loadACPSwitchOn: async () => input.acpSwitchOn ?? true,
      acpBridge: manager,
      logger: logger as never,
      listProvidersFn: (() => []) as never,
    });
    await vi.advanceTimersByTimeAsync(10);
    return manager;
  }

  test('boot with a registered, turned-off engine starts nothing, now or on the sweep', async () => {
    const manager = await boot({
      connections: [saved('cursor', false)],
      registered: ['cursor'],
    });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await manager.sweep();
    expect(probeInstances).toEqual([]);
    await manager.shutdown();
  });

  test('boot with the ACP switch off starts nothing for a turned-on engine', async () => {
    const manager = await boot({
      connections: [saved('cursor', true)],
      registered: ['cursor'],
      acpSwitchOn: false,
    });
    expect(probeInstances).toEqual([]);
    await manager.shutdown();
  });

  test('boot never probes an engine that was saved but not registered', async () => {
    const manager = await boot({
      connections: [saved('orphan', true)],
      registered: [],
    });
    expect(probeInstances).toEqual([]);
    await manager.shutdown();
  });

  test('a turned-on, registered engine is still probed at boot, as a background probe', async () => {
    const manager = await boot({
      connections: [saved('cursor', true), saved('cursor-off', false)],
      registered: ['cursor', 'cursor-off'],
    });
    expect(probeInstances.map((p) => p.id)).toEqual(['cursor']);
    expect(probeInstances[0]?.probe).toHaveBeenCalledWith('background');
    await manager.shutdown();
  });

  test('a registry reload with a registered, turned-off engine starts nothing', async () => {
    const manager = new ACPManager(logger, '/tmp');
    // What the reload callback hands the manager.
    await manager.startAll(
      admitBackgroundACPConnections(
        [saved('cursor', false), saved('orphan', true)],
        { registeredIds: new Set(['cursor']), acpSwitchOn: true },
      ),
    );
    expect(probeInstances).toEqual([]);
    await manager.shutdown();
  });

  test('a reload retires the probe of an engine turned off since it was added', async () => {
    const manager = new ACPManager(logger, '/tmp');
    await manager.startAll([saved('cursor', true)], 'background');
    const timers = vi.getTimerCount();
    expect(probeInstances).toHaveLength(1);
    await manager.startAll(
      admitBackgroundACPConnections([saved('cursor', true)], {
        registeredIds: new Set(['cursor']),
        acpSwitchOn: false,
      }),
    );
    expect(probeInstances[0]?.dispose).toHaveBeenCalledOnce();
    // Its periodic sweep stops with it.
    expect(vi.getTimerCount()).toBe(timers - 1);
    probeInstances[0]!.probe.mockClear();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(probeInstances[0]?.probe).not.toHaveBeenCalled();
    await manager.shutdown();
  });

  test('the running sweep follows the live ACP switch: off spawns nothing, on probes again', async () => {
    // The persisted switch, read on every tick: flipping it needs no restart.
    let switchOn = true;
    const manager = new ACPManager(logger, '/tmp');
    manager.setSwitchReader(async () => switchOn);
    await manager.startAll([saved('cursor', true)], 'background');
    const [probe] = probeInstances;
    expect(probe?.probe).toHaveBeenCalledTimes(1);

    switchOn = false;
    probe!.probe.mockClear();
    // Past several 60 s ticks and the five-minute staleness: the probe is due
    // on each of them and none runs.
    await vi.advanceTimersByTimeAsync(12 * 60_000);
    expect(probe?.probe).not.toHaveBeenCalled();
    expect(probeInstances).toHaveLength(1);

    switchOn = true;
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(probe?.probe).toHaveBeenCalledWith('background');
    await manager.shutdown();
  });

  test('a switch that cannot be read counts as off', async () => {
    const manager = new ACPManager(logger, '/tmp');
    manager.setSwitchReader(async () => {
      throw new Error('config unreadable');
    });
    await manager.startAll([saved('cursor', true)], 'background');
    probeInstances[0]!.probe.mockClear();
    await vi.advanceTimersByTimeAsync(12 * 60_000);
    expect(probeInstances[0]?.probe).not.toHaveBeenCalled();
    await manager.shutdown();
  });

  test('turning the switch off retires the periodic probe', async () => {
    const manager = new ACPManager(logger, '/tmp');
    await manager.startAll([saved('cursor', true)], 'background');
    const first = probeInstances.at(-1);
    expect(probeInstances).toHaveLength(1);
    first!.probe.mockClear();
    // The edit route removes the probe and re-adds the saved config.
    await manager.addConnection(saved('cursor', false));
    expect(first?.dispose).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(first?.probe).not.toHaveBeenCalled();
    expect(probeInstances).toHaveLength(1);
    await manager.shutdown();
  });
});
