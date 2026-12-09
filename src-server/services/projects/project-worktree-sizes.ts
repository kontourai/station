import type { BigIntStats } from 'node:fs';
import * as nodeFs from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import type {
  ProjectWorktreeSize,
  ProjectWorktreeSizesRead,
} from '@kontourai/station-contracts/project-worktree-sizes';
import { raceWithSignal } from '../../utils/bounded-async.js';
import { createLogger } from '../../utils/logger.js';
import { isMissingPathError } from '../../utils/path-containment.js';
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
const PARTIAL_CACHE_MS = 60 * 60_000;
const UNAVAILABLE_CACHE_MS = 30_000;
const CACHE_LIMIT = 512;
const QUEUE_LIMIT = 1024;
const defaultLogger = createLogger({ name: 'kept-worktree-sizes' });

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
  fs: Pick<typeof nodeFs, 'opendir'> & {
    realpath(path: string): Promise<string>;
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
  let skipped: 'other-device' | 'links-changed' | 'changed' | undefined;
  const links = new Map<bigint, LinkGroup | null>();
  const singles = new Map<bigint, bigint>();
  const directories = [path];
  const pathBytes = (name: string) => name.length * 2 + 64;
  let queuedBytes = pathBytes(path);
  const releaseRecords = () => {
    links.clear();
    singles.clear();
    directories.length = 0;
  };
  signal.addEventListener('abort', releaseRecords, { once: true });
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
  const read = async <T>(operation: () => Promise<T>) => {
    const result = await budget.run(operation, signal);
    signal.throwIfAborted();
    return result;
  };
  const stat = (name: string) => read(() => fs.lstat(name, { bigint: true }));
  const currentPath = (name: string) => read(() => fs.realpath(name));
  function changed() {
    skipped ??= 'changed';
  }
  function childMissing(error: unknown): undefined {
    if (!isMissingPathError(error)) throw error;
    changed();
  }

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
      // A rename or a newly created hard link can expose this inode again.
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
      skipped ??= stats.nlink === 1n ? 'changed' : 'links-changed';
    } else {
      links.set(stats.ino, { expected: stats.nlink, seen: 1n, bytes: size });
    }
  }

  async function scanDirectory(
    directory: string,
    root: BigIntStats,
  ): Promise<MeasuredSize | undefined> {
    const isRoot = directory === path;
    const pathChanged = () => {
      if (isRoot) return unreadable;
      changed();
    };
    // Node's Dir cannot be fstat'ed. Check the path on both sides of open.
    if (!isRoot && (await currentPath(directory)) !== directory)
      return pathChanged();
    const stats = isRoot ? root : await stat(directory);
    if (!stats.isDirectory()) return pathChanged();
    if (stats.dev !== root.dev) {
      skipped = 'other-device';
      return;
    }
    // Retain the handle if open returns after cancellation so it can be closed.
    const handle = await budget.run(
      () => fs.opendir(directory, { bufferSize: 128 }),
      signal,
    );
    try {
      if ((await currentPath(directory)) !== directory) return pathChanged();
      bytes += allocated(stats);
      for (;;) {
        const entry = await read(() => handle.read());
        if (!entry) return;
        if (entries === entryLimit) return partial('entries');
        entries++;
        if (entries % YIELD_EVERY_ENTRIES === 0) {
          await yieldToEventLoop(undefined, { signal });
        }
        const child = join(directory, entry.name);
        const childStats = await stat(child).catch(childMissing);
        if (!childStats) continue;
        if (childStats.dev !== root.dev) {
          skipped = 'other-device';
          continue;
        }
        if (childStats.isDirectory()) {
          const cost = pathBytes(child);
          if (queuedBytes + cost > DIRECTORY_QUEUE_BYTES)
            return partial('directory-limit');
          queuedBytes += cost;
          directories.push(child);
        } else {
          const result = countFile(childStats, allocated(childStats));
          if (result) return result;
        }
      }
    } finally {
      await budget.run(() => handle.close(), undefined, true);
    }
  }

  async function walk(): Promise<MeasuredSize | undefined> {
    try {
      if ((await currentPath(path)) !== path) return unreadable;
      const root = await stat(path);
      if (!root.isDirectory()) return unreadable;
      let result: MeasuredSize | undefined;
      while (directories.length && !result) {
        const directory = directories.pop()!;
        queuedBytes -= pathBytes(directory);
        result = await scanDirectory(directory, root).catch(
          (error: unknown) => {
            if (directory === path) throw error;
            return childMissing(error);
          },
        );
      }
      if (result?.state === 'unreadable') return result;
      if ((await currentPath(path)) !== path) return unreadable;
      const current = await stat(path);
      if (
        !current.isDirectory() ||
        current.dev !== root.dev ||
        current.ino !== root.ino
      )
        return unreadable;
      return (
        result ??
        (skipped
          ? partial(skipped)
          : {
              state: 'measured',
              bytes: total(),
              measuredAt: new Date(measuredAt).toISOString(),
            })
      );
    } catch (error) {
      return signal.aborted || error instanceof WorktreeFilesystemBusy
        ? undefined
        : unreadable;
    } finally {
      signal.removeEventListener('abort', releaseRecords);
      releaseRecords();
    }
  }

  return { settled: walk(), timeout: () => partial('time') };
}

function cacheLifetime(size: ProjectWorktreeSize): number {
  if (size.state === 'not-measured') return UNAVAILABLE_CACHE_MS;
  return size.state === 'partial' ? PARTIAL_CACHE_MS : CACHE_MS;
}

/** The runtime owns one reader and its cancellation for the life of the Station. */
export function createProjectWorktreeSizer(
  budget: WorktreeFilesystemBudget,
  isRunning: (conversationId: string) => boolean,
  {
    logger = defaultLogger,
    ...options
  }: Partial<WalkOptions> & {
    logger?: Pick<typeof defaultLogger, 'warn'>;
  } = {},
) {
  const walkOptions: WalkOptions = {
    fs: nodeFs,
    entryLimit: ENTRY_LIMIT,
    windows: process.platform === 'win32',
    ...options,
  };
  type Job = Worktree & { scope: string };
  type Result = { size: ProjectWorktreeSize; activity: string; at: number };
  const cache = new Map<string, Result>();
  const projects = new Map<string, Map<string, Job>>();
  const settling = new Set<string>();
  const paused = new Map<string, string>();
  let queuedCount = 0;
  let active:
    | { job: Job; controller: AbortController; deadline: NodeJS.Timeout }
    | undefined;
  let idle: NodeJS.Timeout | undefined;
  let next: NodeJS.Immediate | undefined;
  let stopped = false;

  function remember(job: Job, size: ProjectWorktreeSize) {
    cache.delete(job.path);
    cache.set(job.path, { size, activity: job.lastActivityAt, at: Date.now() });
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  }

  function cancelActive() {
    if (!active) return;
    clearTimeout(active.deadline);
    active.controller.abort();
  }

  function clearPending() {
    clearTimeout(idle);
    if (next) clearImmediate(next);
    idle = undefined;
    next = undefined;
    projects.clear();
    queuedCount = 0;
    cancelActive();
  }

  function clear() {
    clearPending();
    paused.clear();
  }

  function refreshIdle() {
    clearTimeout(idle);
    idle = setTimeout(() => {
      const pause = (job: Job) => {
        paused.set(job.path, job.lastActivityAt);
        if (paused.size > QUEUE_LIMIT)
          paused.delete(paused.keys().next().value!);
      };
      for (const jobs of projects.values()) {
        for (const job of jobs.values()) pause(job);
      }
      if (active) pause(active.job);
      clearPending();
    }, IDLE_MS);
    idle.unref();
  }

  function takeJob(): Job | undefined {
    const item = projects.entries().next().value;
    if (!item) return;
    const [projectId, jobs] = item;
    const job = [...jobs.values()].reduce((earliest, row) =>
      row.lastActivityAt < earliest.lastActivityAt ? row : earliest,
    );
    jobs.delete(job.path);
    queuedCount--;
    projects.delete(projectId);
    if (jobs.size) projects.set(projectId, jobs);
    return job;
  }

  async function measure(job: Job) {
    const controller = new AbortController();
    let deadline: NodeJS.Timeout | undefined;
    let cutoff: MeasuredSize | undefined;
    try {
      if (settling.has(job.path) || isRunning(job.conversationId)) return;
      const walk = startWalk(
        job.path,
        Date.now(),
        walkOptions,
        budget,
        controller.signal,
      );
      settling.add(job.path);
      const settled = walk.settled.finally(() => {
        settling.delete(job.path);
        schedule();
      });
      deadline = setTimeout(() => {
        cutoff = walk.timeout();
        controller.abort();
      }, FOLDER_MS);
      deadline.unref();
      active = { job, controller, deadline };
      const size = await raceWithSignal(settled, controller.signal).catch(
        (error: unknown) => {
          if (!controller.signal.aborted) throw error;
          return cutoff;
        },
      );
      if (size && !stopped && !isRunning(job.conversationId))
        remember(job, size);
    } catch {
      if (!controller.signal.aborted || cutoff) {
        remember(job, wait('busy'));
        logger.warn('A kept worktree measurement could not run.');
      }
    } finally {
      clearTimeout(deadline);
      if (active?.controller === controller) active = undefined;
      schedule();
    }
  }

  function schedule() {
    if (active || next || stopped || !queuedCount || budget.busy()) return;
    next = setImmediate(() => {
      next = undefined;
      if (budget.busy()) return;
      const job = takeJob();
      if (job) void measure(job);
    });
  }
  const unsubscribeBudget = budget.onAvailable(schedule);

  function prune(projectId: string, remove: (job: Job) => boolean) {
    const jobs = projects.get(projectId);
    if (!jobs) return;
    for (const [path, job] of jobs) {
      if (!remove(job)) continue;
      jobs.delete(path);
      queuedCount--;
    }
    if (!jobs.size) projects.delete(projectId);
  }

  function read(
    scope: string,
    rows: readonly Worktree[],
    {
      projectId = scope,
      retry = false,
      unread = [],
    }: {
      projectId?: string;
      retry?: boolean;
      unread?: readonly string[];
    } = {},
  ): ProjectWorktreeSizesRead {
    if (retry && !stopped) refreshIdle();
    const paths = new Set(rows.map(({ path }) => path));
    const blocked = new Set(budget.busy() ? unread : []);
    prune(
      projectId,
      (job) =>
        job.scope === scope &&
        !paths.has(job.path) &&
        !blocked.has(job.conversationId),
    );
    const sizes = rows.map((row) => ({
      conversationId: row.conversationId,
      size: sizeFor(projectId, scope, row, retry),
    }));
    const pending = new Set<string>();
    if (blocked.size) {
      for (const job of projects.get(projectId)?.values() ?? []) {
        if (job.scope === scope) pending.add(job.conversationId);
      }
      if (active?.job.scope === scope && !active.controller.signal.aborted)
        pending.add(active.job.conversationId);
    }
    for (const conversationId of unread) {
      sizes.push({
        conversationId,
        size: wait(pending.has(conversationId) ? 'queued' : 'busy'),
      });
    }
    schedule();
    return {
      sizes,
      complete: sizes.every(
        ({ size }) => size.state !== 'not-measured' || size.reason !== 'queued',
      ),
    };
  }

  function sizeFor(
    projectId: string,
    scope: string,
    row: Worktree,
    retry: boolean,
  ): ProjectWorktreeSize {
    const { path, lastActivityAt, conversationId } = row;
    if (row.turnRunning) {
      cancelConversation(conversationId);
      if (cache.get(path)?.size.state !== 'unreadable') cache.delete(path);
      return wait('turn-running');
    }
    const cached = cache.get(path);
    if (!retry && cached?.size.state === 'unreadable') return cached.size;
    if (
      cached?.activity === lastActivityAt &&
      Date.now() - cached.at < cacheLifetime(cached.size) &&
      (!retry || cached.size.state === 'measured')
    )
      return cached.size;
    cache.delete(path);
    if (stopped) return wait('busy');
    if (active?.job.path === path) {
      if (
        !active.controller.signal.aborted &&
        active.job.lastActivityAt === lastActivityAt
      )
        return wait('queued');
      cancelActive();
    }
    if (settling.has(path)) return wait('settling');
    const jobs = projects.get(projectId) ?? new Map<string, Job>();
    const existing = jobs.get(path);
    if (
      !existing &&
      (budget.busy() ||
        queuedCount >= QUEUE_LIMIT ||
        (!retry && paused.get(path) === lastActivityAt))
    )
      return wait('busy');
    paused.delete(path);
    if (existing?.lastActivityAt !== lastActivityAt) refreshIdle();
    if (!existing) queuedCount++;
    jobs.set(path, { ...row, scope });
    projects.set(projectId, jobs);
    return wait('queued');
  }

  function cancelConversation(conversationId: string) {
    for (const projectId of projects.keys()) {
      prune(projectId, (job) => job.conversationId === conversationId);
    }
    if (active?.job.conversationId === conversationId) cancelActive();
  }

  return {
    read,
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
      unsubscribeBudget();
      clear();
      cache.clear();
    },
  };
}
