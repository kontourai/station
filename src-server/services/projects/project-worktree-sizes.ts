import type { BigIntStats } from 'node:fs';
import * as nodeFs from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import type {
  ProjectWorktreeSize,
  ProjectWorktreeSizesRead,
} from '@kontourai/station-contracts/project-worktree-sizes';
import {
  type WorktreeFilesystemBudget,
  WorktreeFilesystemBusy,
} from '../../utils/worktree-fs-budget.js';

const FOLDER_MS = 60_000;
const ENTRY_LIMIT = 1_000_000;
const HARD_LINK_GROUP_LIMIT = 250_000;
const DIRECTORY_QUEUE_BYTES = 16 * 1024 * 1024;
const YIELD_EVERY_ENTRIES = 256;
const IDLE_MS = 5 * 60_000;
const CACHE_MS = 24 * 60 * 60_000;
const CACHE_LIMIT = 512;
const QUEUE_LIMIT = 1024;

type MeasuredSize = Exclude<ProjectWorktreeSize, { state: 'not-measured' }>;
type StopReason = Extract<MeasuredSize, { state: 'partial' }>['stoppedBy'];
type WaitReason = Extract<
  ProjectWorktreeSize,
  { state: 'not-measured' }
>['reason'];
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
  entryLimit: number;
  windows: boolean;
};
type LinkGroup = { expected: bigint; seen: bigint; bytes: bigint };
const wait = (reason: WaitReason): ProjectWorktreeSize => ({
  state: 'not-measured',
  reason,
});

function startWalk(
  path: string,
  measuredAt: number,
  { fs, entryLimit, windows }: WalkOptions,
  budget: WorktreeFilesystemBudget,
  signal: AbortSignal,
) {
  let bytes = 0n;
  let entries = 0;
  let skipped: 'other-device' | 'links-changed' | undefined;
  const links = new Map<bigint, LinkGroup | null>();
  const singles = new Map<bigint, bigint>();
  const total = () => {
    let sum = bytes;
    for (const group of links.values()) {
      if (group && group.seen === group.expected) sum += group.bytes;
    }
    return Number(sum);
  };
  const partial = (stoppedBy: StopReason): MeasuredSize => ({
    state: 'partial',
    atLeastBytes: total(),
    stoppedBy,
  });
  const unreadable = { state: 'unreadable' } as const;
  const allocated = (stats: BigIntStats) =>
    windows ? stats.size : stats.blocks * 512n;
  const read = <T>(operation: () => Promise<T>) =>
    budget.run(operation, signal);
  const stat = (name: string) => read(() => fs.lstat(name, { bigint: true }));
  const currentPath = (name: string) => read(() => fs.realpath(name));
  const pathBytes = (name: string) => name.length * 2 + 64;

  function countFile(
    stats: BigIntStats,
    size: bigint,
  ): MeasuredSize | undefined {
    const group = links.get(stats.ino);
    if (group === null) return;
    if (group) {
      if (group.expected !== stats.nlink || group.bytes !== size) {
        links.set(stats.ino, null);
        skipped ??= 'links-changed';
      } else group.seen++;
      return;
    }
    const single = singles.get(stats.ino);
    if (stats.nlink === 1n && single === undefined) {
      if (stats.ino) singles.set(stats.ino, size);
      bytes += size;
      return;
    }
    if (size === 0n && single === undefined) return;
    if (!stats.nlink || !stats.ino) return unreadable;
    if (links.size >= HARD_LINK_GROUP_LIMIT) return partial('link-limit');
    if (single !== undefined) {
      bytes -= single;
      singles.delete(stats.ino);
      links.set(stats.ino, null);
      skipped ??= 'links-changed';
    } else {
      links.set(stats.ino, { expected: stats.nlink, seen: 1n, bytes: size });
    }
  }

  async function walk(): Promise<MeasuredSize | undefined> {
    try {
      if ((await currentPath(path)) !== path) return unreadable;
      const root = await stat(path);
      if (!root.isDirectory()) return unreadable;
      bytes += allocated(root);
      const directories = [path];
      let queuedBytes = pathBytes(path);
      while (directories.length) {
        const directory = directories.pop()!;
        queuedBytes -= pathBytes(directory);
        if (directory !== path) {
          // Node's Dir cannot be fstat'ed. Check the path on both sides of open.
          if ((await currentPath(directory)) !== directory) return unreadable;
          const stats = await stat(directory);
          if (!stats.isDirectory()) return unreadable;
          if (stats.dev !== root.dev) {
            skipped = 'other-device';
            continue;
          }
        }
        const handle = await read(() =>
          fs.opendir(directory, { bufferSize: 128 }),
        );
        try {
          if ((await currentPath(directory)) !== directory) return unreadable;
          for (;;) {
            const entry = await read(() => handle.read());
            if (!entry) break;
            if (entries === entryLimit) return partial('entries');
            entries++;
            if (entries % YIELD_EVERY_ENTRIES === 0) {
              await yieldToEventLoop(undefined, { signal });
            }
            const child = join(directory, entry.name);
            const stats = await stat(child);
            if (stats.dev !== root.dev) {
              skipped = 'other-device';
              continue;
            }
            const size = allocated(stats);
            if (stats.isDirectory()) {
              const cost = pathBytes(child);
              if (queuedBytes + cost > DIRECTORY_QUEUE_BYTES)
                return partial('directory-limit');
              queuedBytes += cost;
              directories.push(child);
              bytes += size;
            } else {
              const result = countFile(stats, size);
              if (result) return result;
            }
          }
        } finally {
          // Even a cancelled opendir/read can leave a handle to close.
          await budget.run(() => handle.close(), undefined, true);
        }
      }
      return skipped
        ? partial(skipped)
        : {
            state: 'measured',
            bytes: total(),
            measuredAt: new Date(measuredAt).toISOString(),
          };
    } catch (error) {
      return signal.aborted || error instanceof WorktreeFilesystemBusy
        ? undefined
        : unreadable;
    }
  }

  return { settled: walk(), timeout: () => partial('time') };
}

/** The runtime owns one reader and its cancellation for the life of the Station. */
export function createProjectWorktreeSizer(
  budget: WorktreeFilesystemBudget,
  isRunning: (conversationId: string) => boolean,
  options: Partial<WalkOptions> = {},
) {
  const walkOptions: WalkOptions = {
    fs: nodeFs,
    entryLimit: ENTRY_LIMIT,
    windows: process.platform === 'win32',
    ...options,
  };
  type Job = Worktree & { scope: string };
  type Result = { size: MeasuredSize; activity: string; at: number };
  const cache = new Map<string, Result>();
  const cutoffs = new Map<string, Result>();
  const queued = new Map<string, Job>();
  let active:
    | { job: Job; controller: AbortController; deadline: NodeJS.Timeout }
    | undefined;
  let idle: NodeJS.Timeout | undefined;
  let next: NodeJS.Immediate | undefined;
  let stopped = false;

  function remember(
    results: Map<string, Result>,
    job: Job,
    size: MeasuredSize,
  ) {
    results.delete(job.path);
    results.set(job.path, {
      size,
      activity: job.lastActivityAt,
      at: Date.now(),
    });
    if (results.size > CACHE_LIMIT)
      results.delete(results.keys().next().value!);
  }

  function cancelActive() {
    if (!active) return;
    clearTimeout(active.deadline);
    active.controller.abort();
  }

  function clear() {
    clearTimeout(idle);
    if (next) clearImmediate(next);
    idle = undefined;
    next = undefined;
    queued.clear();
    cutoffs.clear();
    cancelActive();
  }

  function schedule() {
    if (active || next || stopped || !queued.size) return;
    next = setImmediate(() => {
      next = undefined;
      if (!queued.size) return;
      const job = [...queued.values()].reduce((earliest, row) =>
        row.lastActivityAt < earliest.lastActivityAt ? row : earliest,
      );
      queued.delete(job.path);
      if (isRunning(job.conversationId)) {
        schedule();
        return;
      }
      const controller = new AbortController();
      const walk = startWalk(
        job.path,
        Date.now(),
        walkOptions,
        budget,
        controller.signal,
      );
      const deadline = setTimeout(() => {
        remember(cutoffs, job, walk.timeout());
        controller.abort();
      }, FOLDER_MS);
      deadline.unref();
      active = { job, controller, deadline };
      void walk.settled.then((size) => {
        clearTimeout(deadline);
        if (
          size &&
          !controller.signal.aborted &&
          !isRunning(job.conversationId)
        ) {
          remember(cache, job, size);
        }
        active = undefined;
        schedule();
      });
    });
    next.unref();
  }

  function read(
    scope: string,
    rows: readonly Worktree[],
  ): ProjectWorktreeSizesRead {
    if (!stopped) {
      clearTimeout(idle);
      idle = setTimeout(clear, IDLE_MS);
      idle.unref();
    }
    for (const [path, job] of queued) {
      if (job.scope === scope) queued.delete(path);
    }
    const sizes = rows.map((row) => {
      const size = sizeFor(scope, row);
      return { conversationId: row.conversationId, size };
    });
    schedule();
    return {
      sizes,
      complete: sizes.every(
        ({ size }) => size.state !== 'not-measured' || size.reason !== 'queued',
      ),
    };
  }

  function sizeFor(scope: string, row: Worktree): ProjectWorktreeSize {
    const { path, lastActivityAt, conversationId } = row;
    if (row.turnRunning || isRunning(conversationId)) {
      cancelConversation(conversationId);
      cache.delete(path);
      cutoffs.delete(path);
      return wait('turn-running');
    }
    const cached = cache.get(path);
    if (
      cached?.activity === lastActivityAt &&
      Date.now() - cached.at < CACHE_MS
    )
      return cached.size;
    cache.delete(path);
    const cutoff = cutoffs.get(path);
    cutoffs.delete(path);
    if (cutoff?.activity === lastActivityAt) return cutoff.size;
    if (stopped || budget.busy()) return wait('busy');
    if (active?.job.path === path) {
      if (active.job.lastActivityAt === lastActivityAt) {
        return wait(active.controller.signal.aborted ? 'busy' : 'queued');
      }
      cancelActive();
    }
    if (!queued.has(path) && queued.size >= QUEUE_LIMIT) return wait('busy');
    queued.set(path, { ...row, scope });
    return wait('queued');
  }

  function cancelConversation(conversationId: string) {
    for (const [path, job] of queued) {
      if (job.conversationId === conversationId) queued.delete(path);
    }
    if (active?.job.conversationId === conversationId) cancelActive();
    if (!queued.size && next) {
      clearImmediate(next);
      next = undefined;
    }
  }

  return {
    read,
    busy: budget.busy,
    cancelActiveTurn(
      threadId: string,
      sessionId: (conversationId: string) => string,
    ) {
      if (active && sessionId(active.job.conversationId) === threadId) {
        cancelConversation(active.job.conversationId);
      }
    },
    clear,
    stop() {
      stopped = true;
      clear();
      cache.clear();
    },
  };
}
