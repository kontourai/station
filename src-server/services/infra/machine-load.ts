import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { freemem, loadavg, totalmem } from 'node:os';
import { promisify } from 'node:util';
import type {
  HostResourceSnapshot,
  MachineLoad,
  MachineLoadLevel,
} from '@kontourai/station-contracts/system-status';
import type { RuntimeResourcePostureProbe } from './resource-posture.js';

/**
 * How this machine is coping, for people to look at.
 *
 * Display only, like `resource-posture.ts`: product behavior must never
 * refuse, defer, prioritize or place work from this module's output.
 *
 * A level rises when work waits or space is short. Being busy is not enough:
 * a build using every CPU with nothing queued behind it is a machine doing
 * its job.
 */

const GIB = 1024 ** 3;
const CACHE_MS = 2_000;
const COMMAND_TIMEOUT_MS = 1_000;
/** After a longer gap, an earlier level says nothing about now. */
const LEVEL_MEMORY_MS = 60_000;

/** CPU counts as contended only while nearly all of it is in use. */
const CPU_BUSY_PERCENT = 90;
/** Share of the last minute some task waited for a CPU (Linux PSI), percent. */
const CPU_WAIT = { elevated: 25, severe: 60 };
/** Runnable tasks per CPU over the last minute, where PSI is missing. */
const CPU_QUEUE = { elevated: 1.5, severe: 3 };
/** Share of recent time tasks waited for memory (Linux PSI), percent. */
const MEMORY_SOME_WAIT_ELEVATED = 10;
const MEMORY_FULL_WAIT_SEVERE = 10;
/** Share of memory still available. */
const MEMORY_SHORT = { elevated: 0.1, severe: 0.05 };
/** Below either limit, whichever is smaller for the volume. */
const STORAGE_SHORT = {
  elevated: { bytes: 20 * GIB, share: 0.15 },
  severe: { bytes: 5 * GIB, share: 0.05 },
};
/** A level is left only well clear of where it began, so it does not flicker. */
const RELEASE_ABOVE = 0.6;
const RELEASE_BELOW = 1.25;

const RANK: Record<MachineLoadLevel, number> = {
  fine: 0,
  elevated: 1,
  severe: 2,
};

type Limits = { elevated: number; severe: number };
type Levels = Record<'cpu' | 'memory' | 'storage', MachineLoadLevel>;
const CALM: Levels = { cpu: 'fine', memory: 'fine', storage: 'fine' };

function graded(
  previous: MachineLoadLevel,
  reached: (level: 'elevated' | 'severe', held: boolean) => boolean,
): MachineLoadLevel {
  const at = (level: 'elevated' | 'severe') =>
    reached(level, RANK[previous] >= RANK[level]);
  return at('severe') ? 'severe' : at('elevated') ? 'elevated' : 'fine';
}

const above = (previous: MachineLoadLevel, value: number, limits: Limits) =>
  graded(
    previous,
    (level, held) => value >= limits[level] * (held ? RELEASE_ABOVE : 1),
  );

const below = (previous: MachineLoadLevel, value: number, limits: Limits) =>
  graded(
    previous,
    (level, held) => value < limits[level] * (held ? RELEASE_BELOW : 1),
  );

export function cpuLevel(
  previous: MachineLoadLevel,
  sample: {
    busyPercent: number;
    /** Linux PSI `some avg60` for CPU. */
    waitPercent?: number;
    /** One-minute load average per CPU. */
    queuePerCpu?: number;
  },
): MachineLoadLevel {
  const waiting =
    sample.waitPercent !== undefined
      ? above(previous, sample.waitPercent, CPU_WAIT)
      : sample.queuePerCpu !== undefined
        ? above(previous, sample.queuePerCpu, CPU_QUEUE)
        : 'fine';
  // A load average also counts tasks waiting on disks, so a queue is about
  // the CPUs only while they are nearly all in use.
  const busy =
    sample.busyPercent >=
    (previous === 'fine' ? CPU_BUSY_PERCENT : CPU_BUSY_PERCENT * 0.85);
  return busy ? waiting : 'fine';
}

export function memoryLevel(
  previous: MachineLoadLevel,
  sample: {
    availableShare: number;
    /** Linux PSI `some avg10` and `full avg10` for memory. */
    someWaitPercent?: number;
    fullWaitPercent?: number;
    /** macOS memory pressure: 1 normal, 2 warning, 4 critical. */
    darwinPressure?: number;
  },
): MachineLoadLevel {
  // macOS keeps little memory free on purpose and says itself when it is short.
  if (sample.darwinPressure !== undefined)
    return sample.darwinPressure >= 4
      ? 'severe'
      : sample.darwinPressure >= 2
        ? 'elevated'
        : 'fine';
  const share = below(previous, sample.availableShare, MEMORY_SHORT);
  if (
    sample.someWaitPercent === undefined ||
    sample.fullWaitPercent === undefined
  )
    return share;
  // With PSI, short memory that nothing waits for is a full cache, not trouble.
  if (share === 'fine') return 'fine';
  return above(previous, sample.fullWaitPercent, {
    elevated: Number.POSITIVE_INFINITY,
    severe: MEMORY_FULL_WAIT_SEVERE,
  }) === 'severe'
    ? 'severe'
    : above(previous, sample.someWaitPercent, {
        elevated: MEMORY_SOME_WAIT_ELEVATED,
        severe: Number.POSITIVE_INFINITY,
      });
}

export function storageLevel(
  previous: MachineLoadLevel,
  sample: { availableBytes: number; totalBytes: number },
): MachineLoadLevel {
  const limit = ({ bytes, share }: { bytes: number; share: number }) =>
    Math.min(bytes, sample.totalBytes * share);
  return below(previous, sample.availableBytes, {
    elevated: limit(STORAGE_SHORT.elevated),
    severe: limit(STORAGE_SHORT.severe),
  });
}

/** One average from a Linux pressure file, in percent. */
export function pressureAverage(
  text: string | undefined,
  kind: 'some' | 'full',
  window: 'avg10' | 'avg60',
): number | undefined {
  const line = text?.split('\n').find((entry) => entry.startsWith(`${kind} `));
  const value = Number(
    line
      ?.split(' ')
      .find((field) => field.startsWith(`${window}=`))
      ?.slice(window.length + 1),
  );
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Memory macOS can hand out without swapping: free, speculative and inactive
 * pages. The free count alone reads close to zero on a healthy Mac.
 */
export function darwinAvailableBytes(vmStat: string): number | undefined {
  const pageSize = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1]);
  const pages = ['free', 'speculative', 'inactive'].map((name) =>
    Number(new RegExp(`^Pages ${name}:\\s+(\\d+)`, 'm').exec(vmStat)?.[1]),
  );
  const bytes = pages.reduce((sum, count) => sum + count, 0) * pageSize;
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : undefined;
}

export interface MachineLoadReaders {
  platform: NodeJS.Platform;
  readText(path: string): Promise<string | undefined>;
  run(file: string, args: readonly string[]): Promise<string | undefined>;
  loadAverage(): number;
  /** Total and available memory, inside a container's limit when it has one. */
  memory(): { totalBytes: number; availableBytes: number };
}

const execFileAsync = promisify(execFile);

export const hostMachineLoadReaders: MachineLoadReaders = {
  platform: process.platform,
  readText: (path) => readFile(path, 'utf8').catch(() => undefined),
  run: (file, args) =>
    execFileAsync(file, [...args], {
      encoding: 'utf8',
      timeout: COMMAND_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    }).then(
      ({ stdout }) => stdout,
      () => undefined,
    ),
  loadAverage: () => loadavg()[0] ?? 0,
  memory: () => {
    const total = totalmem();
    const limit = process.constrainedMemory();
    const totalBytes = limit > 0 && limit < total ? limit : total;
    return {
      totalBytes,
      availableBytes: Math.min(
        totalBytes,
        limit > 0 && limit < total ? process.availableMemory() : freemem(),
      ),
    };
  },
};

export interface MachineLoadProbe {
  observe(): Promise<MachineLoad>;
}

export function createMachineLoadProbe(options: {
  posture: RuntimeResourcePostureProbe;
  storage: () => Promise<HostResourceSnapshot['storage']>;
  readers?: MachineLoadReaders;
  now?: () => number;
}): MachineLoadProbe {
  const readers = options.readers ?? hostMachineLoadReaders;
  const now = options.now ?? Date.now;
  let levels = CALM;
  let latest: MachineLoad | undefined;
  let pending: Promise<MachineLoad> | undefined;

  async function cpu(previous: MachineLoadLevel): Promise<MachineLoad['cpu']> {
    const [posture, pressure] = await Promise.all([
      options.posture.observe(),
      readers.platform === 'linux'
        ? readers.readText('/proc/pressure/cpu')
        : undefined,
    ]);
    if (posture.kind === 'unavailable') return undefined;
    const { busyPercent, cpuCount } = posture;
    return {
      busyPercent,
      cpuCount,
      level: cpuLevel(previous, {
        busyPercent,
        waitPercent: pressureAverage(pressure, 'some', 'avg60'),
        // Windows has no load average and reports zero.
        queuePerCpu:
          readers.platform === 'win32'
            ? undefined
            : readers.loadAverage() / cpuCount,
      }),
    };
  }

  async function memory(
    previous: MachineLoadLevel,
  ): Promise<MachineLoad['memory']> {
    const host = readers.memory();
    let { availableBytes } = host;
    let darwinPressure: number | undefined;
    let pressure: string | undefined;
    if (readers.platform === 'darwin') {
      const [vmStat, level] = await Promise.all([
        readers.run('/usr/bin/vm_stat', []),
        readers.run('/usr/sbin/sysctl', [
          '-n',
          'kern.memorystatus_vm_pressure_level',
        ]),
      ]);
      const available = vmStat ? darwinAvailableBytes(vmStat) : undefined;
      // The free count would read as nearly full on a healthy Mac.
      if (available === undefined) return undefined;
      availableBytes = Math.min(available, host.totalBytes);
      const parsed = Number(level?.trim());
      if (level && Number.isSafeInteger(parsed) && parsed > 0)
        darwinPressure = parsed;
    } else if (readers.platform === 'linux') {
      pressure = await readers.readText('/proc/pressure/memory');
    }
    const { totalBytes } = host;
    if (totalBytes <= 0 || availableBytes < 0) return undefined;
    return {
      totalBytes,
      availableBytes,
      level: memoryLevel(previous, {
        availableShare: availableBytes / totalBytes,
        someWaitPercent: pressureAverage(pressure, 'some', 'avg10'),
        fullWaitPercent: pressureAverage(pressure, 'full', 'avg10'),
        darwinPressure,
      }),
    };
  }

  async function sample(): Promise<MachineLoad> {
    const previous =
      latest &&
      now() >= latest.sampledAt &&
      now() - latest.sampledAt <= LEVEL_MEMORY_MS
        ? levels
        : CALM;
    // One unreadable resource must not hide the others.
    const [cpuReading, memoryReading, volume] = await Promise.all([
      cpu(previous.cpu).catch(() => undefined),
      memory(previous.memory).catch(() => undefined),
      options.storage().catch(() => undefined),
    ]);
    const storage = volume && {
      ...volume,
      level: storageLevel(previous.storage, volume),
    };
    levels = {
      cpu: cpuReading?.level ?? 'fine',
      memory: memoryReading?.level ?? 'fine',
      storage: storage?.level ?? 'fine',
    };
    latest = {
      sampledAt: now(),
      ...(cpuReading && { cpu: cpuReading }),
      ...(memoryReading && { memory: memoryReading }),
      ...(storage && { storage }),
    };
    return latest;
  }

  return {
    async observe() {
      const age = latest ? now() - latest.sampledAt : -1;
      if (latest && age >= 0 && age <= CACHE_MS) return latest;
      // Several viewers share one sample.
      pending ??= sample().finally(() => {
        pending = undefined;
      });
      return pending;
    },
  };
}
