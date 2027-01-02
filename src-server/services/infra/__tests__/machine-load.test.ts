import { describe, expect, test, vi } from 'vitest';
import {
  cpuLevel,
  createMachineLoadProbe,
  darwinAvailableBytes,
  type MachineLoadReaders,
  memoryLevel,
  pressureAverage,
  storageLevel,
} from '../machine-load.js';

const GIB = 1024 ** 3;

describe('a level says a machine is struggling, not that it is busy', () => {
  test('every CPU in use with nothing waiting is fine', () => {
    expect(cpuLevel('fine', { busyPercent: 100, waitPercent: 3 })).toBe('fine');
    expect(cpuLevel('fine', { busyPercent: 100, queuePerCpu: 1 })).toBe('fine');
  });

  test('waiting work raises it, and a queue behind an idle CPU does not', () => {
    expect(cpuLevel('fine', { busyPercent: 98, waitPercent: 30 })).toBe(
      'elevated',
    );
    expect(cpuLevel('fine', { busyPercent: 98, queuePerCpu: 4 })).toBe(
      'severe',
    );
    // A load average also counts tasks waiting on a disk.
    expect(cpuLevel('fine', { busyPercent: 20, queuePerCpu: 9 })).toBe('fine');
  });

  test('without any signal of waiting, a busy CPU is not called struggling', () => {
    expect(cpuLevel('fine', { busyPercent: 100 })).toBe('fine');
  });

  test('a level holds until well clear of where it began', () => {
    const sample = { busyPercent: 95, waitPercent: 20 };
    expect(cpuLevel('fine', sample)).toBe('fine');
    expect(cpuLevel('elevated', sample)).toBe('elevated');
    expect(cpuLevel('elevated', { busyPercent: 95, waitPercent: 10 })).toBe(
      'fine',
    );
  });

  test('short memory matters on Linux only while something waits for it', () => {
    const short = { availableShare: 0.04 };
    expect(
      memoryLevel('fine', { ...short, someWaitPercent: 0, fullWaitPercent: 0 }),
    ).toBe('fine');
    expect(
      memoryLevel('fine', {
        ...short,
        someWaitPercent: 20,
        fullWaitPercent: 1,
      }),
    ).toBe('elevated');
    expect(
      memoryLevel('fine', {
        ...short,
        someWaitPercent: 40,
        fullWaitPercent: 15,
      }),
    ).toBe('severe');
    // No pressure file: the share is all there is to go on.
    expect(memoryLevel('fine', short)).toBe('severe');
  });

  test.each([
    [1, 'fine'],
    [2, 'elevated'],
    [4, 'severe'],
  ] as const)(
    'macOS pressure level %i reads as %s',
    (darwinPressure, level) => {
      expect(
        memoryLevel('fine', { availableShare: 0.01, darwinPressure }),
      ).toBe(level);
    },
  );

  test('disk space is judged by what is left, scaled to the volume', () => {
    const volume = (availableBytes: number, totalBytes = 1000 * GIB) =>
      storageLevel('fine', { availableBytes, totalBytes });
    expect(volume(100 * GIB)).toBe('fine');
    expect(volume(15 * GIB)).toBe('elevated');
    expect(volume(4 * GIB)).toBe('severe');
    // 15 GiB is plenty on a small disk.
    expect(volume(15 * GIB, 60 * GIB)).toBe('fine');
  });
});

test('reads Linux pressure averages and refuses anything else', () => {
  const text =
    'some avg10=1.50 avg60=2.25 avg300=0.10 total=1\nfull avg10=0.75 avg60=0.00 avg300=0.00 total=1\n';
  expect(pressureAverage(text, 'some', 'avg60')).toBe(2.25);
  expect(pressureAverage(text, 'full', 'avg10')).toBe(0.75);
  expect(pressureAverage('not a pressure file', 'some', 'avg10')).toBe(
    undefined,
  );
  expect(pressureAverage(undefined, 'some', 'avg10')).toBe(undefined);
});

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               10000.
Pages active:                            900000.
Pages inactive:                          800000.
Pages speculative:                        90000.
Pages throttled:                              0.
`;

test('macOS memory counts what the system can hand out, not only free pages', () => {
  expect(darwinAvailableBytes(VM_STAT)).toBe(900_000 * 16_384);
  expect(darwinAvailableBytes('unexpected')).toBe(undefined);
});

function probe(readers: Partial<MachineLoadReaders> = {}) {
  let now = 1_000;
  const observe = vi.fn(async () => ({
    kind: 'healthy' as const,
    busyPercent: 40,
    cpuCount: 8,
    sampledAt: now,
    sampleMs: 500,
    thresholdPercent: 85,
    criticalThresholdPercent: 95,
    source: 'test',
  }));
  const storage = vi.fn(
    async (): Promise<
      { totalBytes: number; availableBytes: number } | undefined
    > => ({ totalBytes: 1000 * GIB, availableBytes: 18 * GIB }),
  );
  return {
    observe,
    storage,
    tick: (ms: number) => {
      now += ms;
    },
    load: createMachineLoadProbe({
      posture: { observe },
      storage,
      now: () => now,
      readers: {
        platform: 'darwin',
        readText: async () => undefined,
        run: async (file) => (file.endsWith('vm_stat') ? VM_STAT : '1\n'),
        loadAverage: () => 2,
        memory: () => ({ totalBytes: 48 * GIB, availableBytes: 1 * GIB }),
        ...readers,
      },
    }),
  };
}

test('one reading carries all three resources, and viewers share a sample', async () => {
  const p = probe();
  const [first, second] = await Promise.all([
    p.load.observe(),
    p.load.observe(),
  ]);
  expect(first).toEqual({
    sampledAt: 1_000,
    cpu: { level: 'fine', busyPercent: 40, cpuCount: 8 },
    memory: {
      level: 'fine',
      totalBytes: 48 * GIB,
      availableBytes: 900_000 * 16_384,
    },
    storage: {
      level: 'elevated',
      totalBytes: 1000 * GIB,
      availableBytes: 18 * GIB,
    },
  });
  expect(second).toBe(first);
  await p.load.observe();
  expect(p.observe).toHaveBeenCalledTimes(1);
  p.tick(2_001);
  await p.load.observe();
  expect(p.observe).toHaveBeenCalledTimes(2);
});

test('an unreadable resource is left out, never reported as zero', async () => {
  const p = probe({ run: async () => undefined });
  p.storage.mockRejectedValueOnce(new Error('gone'));
  const reading = await p.load.observe();
  expect(reading).toEqual({
    sampledAt: 1_000,
    cpu: { level: 'fine', busyPercent: 40, cpuCount: 8 },
  });
});

test('an earlier level is forgotten after a gap', async () => {
  const p = probe();
  expect((await p.load.observe()).storage?.level).toBe('elevated');
  p.storage.mockResolvedValue({
    totalBytes: 1000 * GIB,
    availableBytes: 22 * GIB,
  });
  p.tick(5_000);
  expect((await p.load.observe()).storage?.level).toBe('elevated');
  p.tick(61_000);
  expect((await p.load.observe()).storage?.level).toBe('fine');
});
