import type { BigIntStats } from 'node:fs';
import * as nodeFs from 'node:fs/promises';
import { join } from 'node:path';
import type {
  ProjectWorktreeSize,
  ProjectWorktreeSizesRead,
} from '@kontourai/station-contracts/project-worktree-sizes';
import { withinDeadline } from '../../utils/bounded-async.js';

const FOLDER_MS = 2_000;
const ENTRY_LIMIT = 100_000;
const CACHE_MS = 15 * 60_000;
const CACHE_LIMIT = 512;
const MAX_OUTSTANDING_WALKS = 2;

type MeasuredSize = Exclude<ProjectWorktreeSize, { state: 'not-measured' }>;
type StopReason = Extract<MeasuredSize, { state: 'partial' }>['stoppedBy'];
type Worktree = {
  conversationId: string;
  path: string;
  lastActivityAt: string;
  turnRunning: boolean;
};
type WalkOptions = {
  fs: Pick<typeof nodeFs, 'opendir' | 'realpath'> & {
    lstat(path: string, options: { bigint: true }): Promise<BigIntStats>;
  };
  clock: () => number;
  entryLimit: number;
  windows: boolean;
};

function startWalk(
  path: string,
  measuredAt: number,
  stopAt: number,
  timeResult: 'time' | undefined,
  { fs, clock, entryLimit, windows }: WalkOptions,
) {
  let bytes = 0n;
  let entries = 0;
  let crossedDevice = false;
  let stopped = false;
  const links = new Map<
    bigint,
    { expected: bigint; seen: bigint; bytes: bigint }
  >();
  const total = () => {
    let sum = bytes;
    for (const group of links.values()) {
      if (group.seen === group.expected) sum += group.bytes;
    }
    return Number(sum);
  };
  const partial = (stoppedBy: StopReason): MeasuredSize => ({
    state: 'partial',
    atLeastBytes: total(),
    stoppedBy,
  });
  const stop = () => {
    stopped = true;
    return timeResult && partial(timeResult);
  };
  const pastDeadline = () => stopped || clock() >= stopAt;
  const unreadable = { state: 'unreadable' } as const;
  const allocated = (stats: BigIntStats) =>
    windows ? stats.size : stats.blocks * 512n;

  async function walk(): Promise<MeasuredSize | undefined> {
    try {
      const root = await fs.lstat(path, { bigint: true });
      if (pastDeadline()) return stop();
      if (!root.isDirectory()) return unreadable;
      bytes += allocated(root);
      const directories = [path];
      while (directories.length) {
        if (pastDeadline()) return stop();
        const directory = directories.pop()!;
        // Recheck queued directories before opening them, since a chat may
        // have replaced one with a link since it was encountered.
        if ((await fs.realpath(directory)) !== directory) return unreadable;
        if (pastDeadline()) return stop();
        const stats = await fs.lstat(directory, { bigint: true });
        if (pastDeadline()) return stop();
        if (!stats.isDirectory()) return unreadable;
        if (stats.dev !== root.dev) {
          crossedDevice = true;
          continue;
        }
        const handle = await fs.opendir(directory);
        try {
          if (pastDeadline()) return stop();
          if ((await fs.realpath(directory)) !== directory) return unreadable;
          while (!pastDeadline()) {
            const entry = await handle.read();
            if (pastDeadline()) return stop();
            if (!entry) break;
            if (entries === entryLimit) return partial('entries');
            entries++;
            const child = join(directory, entry.name);
            const stats = await fs.lstat(child, { bigint: true });
            if (pastDeadline()) return stop();
            if (stats.dev !== root.dev) {
              crossedDevice = true;
              continue;
            }
            if (stats.isDirectory()) directories.push(child);
            const size = allocated(stats);
            if (stats.isDirectory() || stats.nlink === 1n || size === 0n) {
              bytes += size;
            } else {
              // A volume that cannot identify a linked file cannot prove
              // that every link lies inside this folder.
              if (!stats.nlink || !stats.ino) return unreadable;
              const group = links.get(stats.ino);
              if (!group) {
                links.set(stats.ino, {
                  expected: stats.nlink,
                  seen: 1n,
                  bytes: size,
                });
              } else {
                if (group.expected !== stats.nlink || group.bytes !== size)
                  return unreadable;
                group.seen++;
              }
            }
          }
          if (pastDeadline()) return stop();
        } finally {
          await handle.close();
        }
      }
      return crossedDevice
        ? partial('other-device')
        : {
            state: 'measured',
            bytes: total(),
            measuredAt: new Date(measuredAt).toISOString(),
          };
    } catch {
      return pastDeadline() ? stop() : unreadable;
    }
  }

  return { settled: walk(), stop };
}

/** One active walk and at most two outstanding file-system calls per Station. */
export function createProjectWorktreeSizer(options: Partial<WalkOptions> = {}) {
  const walkOptions: WalkOptions = {
    fs: nodeFs,
    clock: () => performance.now(),
    entryLimit: ENTRY_LIMIT,
    windows: process.platform === 'win32',
    ...options,
  };
  const cache = new Map<string, { size: MeasuredSize; measuredAt: number }>();
  const outstanding = new Set<string>();
  let active = false;

  async function sizeOf(
    row: Worktree,
    deadline: number,
  ): Promise<ProjectWorktreeSize> {
    const measuredAt = Date.now();
    const cached = cache.get(row.path);
    if (
      cached &&
      !row.turnRunning &&
      measuredAt - cached.measuredAt < CACHE_MS &&
      Date.parse(row.lastActivityAt) <= cached.measuredAt
    )
      return cached.size;
    cache.delete(row.path);

    const started = walkOptions.clock();
    const stopAt = Math.min(deadline, started + FOLDER_MS);
    if (
      row.turnRunning ||
      active ||
      outstanding.has(row.path) ||
      outstanding.size >= MAX_OUTSTANDING_WALKS ||
      stopAt <= started
    )
      return { state: 'not-measured' };

    active = true;
    outstanding.add(row.path);
    const work = startWalk(
      row.path,
      measuredAt,
      stopAt,
      stopAt === started + FOLDER_MS ? 'time' : undefined,
      walkOptions,
    );
    try {
      const settled = work.settled.finally(() => outstanding.delete(row.path));
      const size = await withinDeadline(settled, stopAt - started, work.stop);
      if (!size) return { state: 'not-measured' };
      cache.set(row.path, { size, measuredAt });
      if (cache.size > CACHE_LIMIT) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      return size;
    } finally {
      active = false;
    }
  }

  return async (
    rows: readonly Worktree[],
    budgetMs: number,
  ): Promise<ProjectWorktreeSizesRead> => {
    const deadline = walkOptions.clock() + budgetMs;
    const sizes: ProjectWorktreeSizesRead['sizes'] = [];
    for (const row of rows) {
      sizes.push({
        conversationId: row.conversationId,
        size: await sizeOf(row, deadline),
      });
    }
    return {
      sizes,
      complete: sizes.every(({ size }) => size.state !== 'not-measured'),
    };
  };
}
