import type { BigIntStats } from 'node:fs';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as nextTick } from 'node:timers/promises';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createWorktreeFilesystemBudget } from '../../../utils/worktree-fs-budget.js';
import { createProjectWorktreeSizer } from '../project-worktree-sizes.js';

const tempDir = trackTempDirs();
const windows = process.platform === 'win32';
const workers: Array<ReturnType<typeof createProjectWorktreeSizer>> = [];

function worker(
  options?: Parameters<typeof createProjectWorktreeSizer>[2],
  isRunning: Parameters<typeof createProjectWorktreeSizer>[1] = () => false,
  budget = createWorktreeFilesystemBudget(),
) {
  const size = createProjectWorktreeSizer(budget, isRunning, options);
  workers.push(size);
  return size;
}

async function measured(
  size: ReturnType<typeof worker>,
  row: Awaited<ReturnType<typeof fixture>>['row'],
) {
  return vi.waitFor(() => {
    const result = size.read('project', [row]);
    expect(result.complete).toBe(true);
    return result;
  });
}

function hold() {
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { wait, finish };
}

afterEach(() => {
  for (const size of workers.splice(0)) size.stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function fixture() {
  const parent = await fs.realpath(tempDir('worktree-size-'));
  const path = join(parent, 'worktree');
  await fs.mkdir(path);
  const row = {
    path,
    conversationId: 'chat',
    lastActivityAt: '2026-01-01T00:00:00.000Z',
    turnRunning: false,
  };
  return { parent, path, row };
}

async function allocated(...paths: string[]) {
  const stats = await Promise.all(
    paths.map((path) => fs.lstat(path, { bigint: true })),
  );
  return stats.reduce(
    (sum, entry) => sum + Number(windows ? entry.size : entry.blocks * 512n),
    0,
  );
}

test('excludes a file with a hard link outside and counts internal links once', async () => {
  const { parent, path, row } = await fixture();
  const outside = join(parent, 'shared');
  const inside = join(path, 'private');
  await fs.writeFile(outside, Buffer.alloc(128 * 1024, 1));
  await fs.link(outside, join(path, 'shared'));
  await fs.writeFile(inside, Buffer.alloc(8 * 1024, 1));
  await fs.link(inside, join(path, 'private-link'));
  expect(await measured(worker(), row)).toEqual({
    complete: true,
    sizes: [
      {
        conversationId: 'chat',
        size: {
          state: 'measured',
          bytes: await allocated(path, inside),
          measuredAt: expect.any(String),
        },
      },
    ],
  });
});

test.skipIf(windows)(
  'measures the symbolic link itself without following it',
  async () => {
    const { parent, path, row } = await fixture();
    const outside = join(parent, 'large');
    const link = join(path, 'link');
    const ordinaryFile = join(path, 'ordinary');
    await fs.writeFile(outside, Buffer.alloc(512 * 1024, 1));
    await fs.writeFile(ordinaryFile, Buffer.alloc(8 * 1024, 1));
    await fs.symlink(outside, link);
    const { sizes } = await measured(worker(), row);
    expect(sizes[0]?.size).toEqual({
      state: 'measured',
      bytes: await allocated(path, ordinaryFile, link),
      measuredAt: expect.any(String),
    });
  },
);

test('caches the lower bound reached at the entry limit', async () => {
  const { path, row } = await fixture();
  const first = join(path, 'first');
  const second = join(path, 'second');
  await fs.writeFile(first, Buffer.alloc(8 * 1024, 1));
  await fs.writeFile(second, Buffer.alloc(8 * 1024, 1));
  const stat = vi.fn((path: string, options: { bigint: true }) =>
    fs.lstat(path, options),
  );
  const size = worker({ entryLimit: 1, fs: { ...fs, lstat: stat } });
  const result = await measured(size, row);
  expect(result.sizes[0]?.size).toEqual({
    state: 'partial',
    atLeastBytes: await allocated(path, first),
    stoppedBy: 'entries',
  });
  stat.mockClear();
  expect(size.read('project', [row])).toEqual(result);
  expect(stat).not.toHaveBeenCalled();
});

test('measures a second folder after the first times out while its lstat remains hung', async () => {
  const { parent, path, row } = await fixture();
  const other = {
    ...row,
    conversationId: 'other',
    path: join(parent, 'other'),
  };
  await fs.mkdir(other.path);
  const file = join(path, 'file');
  await fs.writeFile(file, Buffer.alloc(8 * 1024, 1));
  const entered = hold();
  const blocked = hold();
  const opendir = vi.fn(fs.opendir);
  const size = worker({
    fs: {
      ...fs,
      opendir,
      lstat: async (candidate, options) => {
        if (candidate === file) {
          entered.finish();
          await blocked.wait;
        }
        return fs.lstat(candidate, options);
      },
    },
  });
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const rows = [row, other];
  expect(size.read('project', rows).complete).toBe(false);
  try {
    await entered.wait;
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => {
      expect(size.read('project', rows).sizes[1]?.size).toMatchObject({
        state: 'measured',
      });
    });
    const results = size.read('project', rows);
    expect(results.sizes[0]?.size).toEqual({
      state: 'partial',
      atLeastBytes: await allocated(path),
      stoppedBy: 'time',
    });
    expect(size.read('project', rows)).toEqual(results);
    expect(size.read('project', rows, { retry: true })).toEqual(results);
    expect(opendir.mock.calls.map(([dir]) => dir)).toEqual([path, other.path]);
  } finally {
    blocked.finish();
  }
});

test('keeps both hung slots occupied after two cutoffs and resumes queued folders when the calls return', async () => {
  const { parent, row } = await fixture();
  const rows = ['first', 'second', 'next'].map((name) => ({
    ...row,
    conversationId: name,
    path: join(parent, name),
  }));
  for (const job of rows) await fs.mkdir(job.path);
  const hung = rows.slice(0, 2).map(({ path }) => ({
    file: join(path, 'file'),
    entered: hold(),
    release: hold(),
  }));
  for (const { file } of hung) await fs.writeFile(file, 'held');
  const opendir = vi.fn(fs.opendir);
  const budget = createWorktreeFilesystemBudget();
  const size = worker(
    {
      fs: {
        ...fs,
        opendir,
        lstat: async (candidate, options) => {
          const job = hung.find(({ file }) => file === candidate);
          if (job) {
            job.entered.finish();
            await job.release.wait;
          }
          return fs.lstat(candidate, options);
        },
      },
    },
    () => false,
    budget,
  );
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  size.read('project', rows);
  try {
    for (const job of hung) {
      await job.entered.wait;
      await vi.advanceTimersByTimeAsync(60_000);
    }
    const results = size.read('project', rows);
    expect(results.sizes.map(({ size }) => size)).toEqual([
      expect.objectContaining({ state: 'partial', stoppedBy: 'time' }),
      expect.objectContaining({ state: 'partial', stoppedBy: 'time' }),
      { state: 'not-measured', reason: 'busy' },
    ]);
    expect(size.read('project', rows)).toEqual(results);
    expect(budget.busy()).toBe(true);
    expect(opendir.mock.calls.map(([dir]) => dir)).toEqual(
      rows.slice(0, 2).map(({ path }) => path),
    );
    hung[0]!.release.finish();
    await vi.waitFor(() =>
      expect(opendir).toHaveBeenCalledWith(rows[2]!.path, expect.any(Object)),
    );
    await vi.waitFor(() => {
      expect(size.read('project', rows).sizes[2]?.size).toMatchObject({
        state: 'measured',
      });
    });
    expect(size.read('project', rows).sizes.slice(0, 2)).toEqual(
      results.sizes.slice(0, 2),
    );
    expect(opendir).toHaveBeenCalledTimes(3);
  } finally {
    for (const { release } of hung) release.finish();
  }
});

test.skipIf(windows || process.getuid?.() === 0)(
  'reports an unreadable POSIX directory and checks it again on explicit retry',
  async () => {
    const { path, row } = await fixture();
    const child = join(path, 'blocked');
    await fs.mkdir(child);
    await fs.chmod(child, 0);
    try {
      const size = worker();
      expect((await measured(size, row)).sizes[0]?.size).toEqual({
        state: 'unreadable',
      });
      await fs.chmod(child, 0o700);
      expect(size.read('project', [row]).sizes[0]?.size).toEqual({
        state: 'unreadable',
      });
      expect(size.read('project', [row], { retry: true }).complete).toBe(false);
      expect((await measured(size, row)).sizes[0]?.size).toMatchObject({
        state: 'measured',
      });
    } finally {
      await fs.chmod(child, 0o700);
    }
  },
);

test('reuses a cached size without another lstat and remeasures after new activity', async () => {
  const { path, row } = await fixture();
  const stat = vi.fn((candidate: string, options: { bigint: true }) =>
    fs.lstat(candidate, options),
  );
  const size = worker({ fs: { ...fs, lstat: stat } });
  const now = Date.parse('2026-02-01T00:00:00.000Z');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const original = await measured(size, row);
  expect(original.sizes[0]?.size).toMatchObject({ state: 'measured' });
  expect(stat).toHaveBeenCalled();
  stat.mockClear();
  const file = join(path, 'larger');
  await fs.writeFile(file, Buffer.alloc(32 * 1024, 1));
  expect(size.read('project', [row])).toEqual(original);
  expect(stat).not.toHaveBeenCalled();
  clock.mockReturnValue(now + 2_000);
  const { sizes } = await measured(size, {
    ...row,
    lastActivityAt: new Date(now + 1_000).toISOString(),
  });
  expect(sizes[0]?.size).toEqual({
    state: 'measured',
    bytes: await allocated(path, file),
    measuredAt: new Date(now + 2_000).toISOString(),
  });
  expect(stat).toHaveBeenCalledWith(file, { bigint: true });
});

test('uses logical Windows bytes and reports unknown when hard-link metadata cannot prove the count', async () => {
  const { path, row } = await fixture();
  const file = join(path, 'file');
  await fs.writeFile(file, 'hello');
  const stats = await fs.lstat(file, { bigint: true });
  const root = await fs.lstat(path, { bigint: true });
  const lstat = async (candidate: string): Promise<BigIntStats> =>
    Object.assign(Object.create(candidate === path ? root : stats), {
      blocks: 0n,
      ino: 0n,
    });
  const options = { windows: true, fs: { ...fs, lstat } };
  const result = await measured(worker(options), row);
  expect(result.sizes[0]?.size).toMatchObject({
    state: 'measured',
    bytes: Number(root.size) + 5,
  });
  for (const nlink of [0n, undefined, 2n]) {
    const size = worker({
      ...options,
      fs: {
        ...options.fs,
        lstat: async (candidate) => {
          const entry = await lstat(candidate);
          if (candidate === file) Object.assign(entry, { nlink });
          return entry;
        },
      },
    });
    expect((await measured(size, row)).sizes[0]?.size).toEqual({
      state: 'unreadable',
    });
  }
});

test('closes the active directory and leaves no timers after shutdown', async () => {
  const { path, row } = await fixture();
  await fs.writeFile(join(path, 'file'), 'data');
  const entered = hold();
  const blocked = hold();
  const closed = hold();
  const stat = vi.fn((path: string, options: { bigint: true }) =>
    fs.lstat(path, options),
  );
  const size = worker({
    fs: {
      ...fs,
      lstat: stat,
      opendir: async (...args) => {
        const dir = await fs.opendir(...args);
        const read = dir.read.bind(dir);
        const close = dir.close.bind(dir);
        const realRead = vi.spyOn(dir, 'read');
        realRead.mockImplementationOnce(async () => {
          entered.finish();
          await blocked.wait;
          return read();
        });
        vi.spyOn(dir, 'close').mockImplementationOnce(async () => {
          await close();
          closed.finish();
        });
        return dir;
      },
    },
  });
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  expect(size.read('project', [row]).complete).toBe(false);
  try {
    await entered.wait;
    stat.mockClear();
    size.stop();
  } finally {
    blocked.finish();
  }
  await closed.wait;
  await nextTick();
  expect(stat).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  const result = size.read('project', [row]);
  expect(result.sizes[0]?.size).toEqual({
    state: 'not-measured',
    reason: 'busy',
  });
});

test('skips a foreign device and keeps counting on the root device', async () => {
  const { path, row } = await fixture();
  const mount = join(path, 'mount');
  const file = join(path, 'ordinary');
  await fs.mkdir(mount);
  await fs.writeFile(join(mount, 'large'), Buffer.alloc(512 * 1024, 1));
  await fs.writeFile(file, Buffer.alloc(8 * 1024, 1));
  const size = worker({
    fs: {
      ...fs,
      lstat: async (name, options) => {
        const stats = await fs.lstat(name, options);
        return name === mount
          ? Object.assign(stats, { dev: stats.dev + 1n })
          : stats;
      },
    },
  });
  const result = await measured(size, row);
  expect(result.sizes[0]?.size).toEqual({
    state: 'partial',
    stoppedBy: 'other-device',
    atLeastBytes: await allocated(path, file),
  });
});

test('drops a changing hard-link group and keeps counting ordinary files', async () => {
  const { path, row } = await fixture();
  const first = join(path, 'one');
  const second = join(path, 'two');
  const ordinary = join(path, 'ordinary');
  await fs.writeFile(first, Buffer.alloc(32 * 1024, 1));
  await fs.link(first, second);
  await fs.writeFile(ordinary, Buffer.alloc(8 * 1024, 1));
  const size = worker({
    fs: {
      ...fs,
      lstat: async (name, options) => {
        const stats = await fs.lstat(name, options);
        return name === second ? Object.assign(stats, { nlink: 1n }) : stats;
      },
    },
  });
  expect((await measured(size, row)).sizes[0]?.size).toEqual({
    state: 'partial',
    stoppedBy: 'links-changed',
    atLeastBytes: await allocated(path, ordinary),
  });
});

test('does not count a singly linked inode again after a rename into another directory', async () => {
  const { path, row } = await fixture();
  const directories = ['one', 'two'].map((name) => join(path, name));
  const files = directories.map((dir) => join(dir, 'file'));
  for (const dir of directories) await fs.mkdir(dir);
  for (const file of files) await fs.writeFile(file, Buffer.alloc(8192, 1));
  let moved = false;
  const size = worker({
    fs: {
      ...fs,
      lstat: async (candidate, options) => {
        const stats = await fs.lstat(candidate, options);
        const other = files.find((file) => file !== candidate);
        if (!moved && other && files.includes(candidate)) {
          moved = true;
          await fs.unlink(other);
          await fs.rename(candidate, other);
        }
        return stats;
      },
    },
  });
  expect((await measured(size, row)).sizes[0]?.size).toEqual({
    state: 'partial',
    stoppedBy: 'changed',
    atLeastBytes: await allocated(path, ...directories),
  });
});

test('measures the least recent eligible folder first and drops rows removed from the queue', async () => {
  const { parent, row } = await fixture();
  const older = {
    ...row,
    conversationId: 'older',
    path: join(parent, 'older'),
    lastActivityAt: '2025-01-01T00:00:00.000Z',
  };
  const removed = {
    ...row,
    conversationId: 'removed',
    path: join(parent, 'removed'),
    lastActivityAt: '2025-06-01T00:00:00.000Z',
  };
  const running = {
    ...row,
    conversationId: 'running',
    path: join(parent, 'running'),
    lastActivityAt: '2024-01-01T00:00:00.000Z',
    turnRunning: true,
  };
  for (const entry of [older, removed, running]) await fs.mkdir(entry.path);
  const entered = hold();
  const resume = hold();
  const opened: string[] = [];
  const size = worker({
    fs: {
      ...fs,
      opendir: async (path, options) => {
        opened.push(String(path));
        if (path === older.path) {
          entered.finish();
          await resume.wait;
        }
        return fs.opendir(path, options);
      },
    },
  });
  try {
    const first = size.read('project', [row, removed, older, running]);
    expect(
      first.sizes.find((entry) => entry.conversationId === 'running')?.size,
    ).toEqual({ state: 'not-measured', reason: 'turn-running' });
    // The worker has opened one folder. Observe which one without waiting for
    // the expected path, so a reversed sort fails at the assertion.
    await vi.waitFor(() => expect(opened.length).toBeGreaterThan(0));
    expect(opened).toEqual([older.path]);
    await entered.wait;
    size.read('project', [row, older, running]);
  } finally {
    resume.finish();
  }
  await vi.waitFor(() => {
    const layout = size.read('project', [row, older, running]);
    expect(layout.complete).toBe(true);
  });
  expect(opened).toEqual([older.path, row.path]);
});

test('drops the last queued folder when a refresh arrives before the worker starts', async () => {
  const { row } = await fixture();
  const opendir = vi.fn(fs.opendir);
  const size = worker({ fs: { ...fs, opendir } });
  expect(size.read('project', [row]).complete).toBe(false);
  expect(size.read('project', []).sizes).toEqual([]);
  await nextTick();
  expect(opendir).not.toHaveBeenCalled();
  expect((await measured(size, row)).sizes[0]?.size).toMatchObject({
    state: 'measured',
  });
});

test('polling does not extend the idle timer and a person can restart the cancelled folder', async () => {
  const { parent, row } = await fixture();
  const rows = Array.from({ length: 7 }, (_, index) => ({
    ...row,
    conversationId: String(index),
    path: join(parent, `job-${index}`),
  }));
  for (const item of rows) await fs.mkdir(item.path);
  const jobs = rows.map(() => ({
    entered: hold(),
    release: hold(),
    closed: hold(),
  }));
  const stat = vi.fn((path: string, options: { bigint: true }) =>
    fs.lstat(path, options),
  );
  const opened: string[] = [];
  const size = worker({
    fs: {
      ...fs,
      lstat: stat,
      opendir: async (path, options) => {
        const dir = await fs.opendir(path, options);
        const job = jobs[opened.length]!;
        opened.push(String(path));
        const close = dir.close.bind(dir);
        vi.spyOn(dir, 'close').mockImplementationOnce(async () => {
          await close();
          job.closed.finish();
        });
        job.entered.finish();
        await job.release.wait;
        return dir;
      },
    },
  });
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  size.read('project', rows);
  try {
    for (const job of jobs.slice(0, 5)) {
      await job.entered.wait;
      await vi.advanceTimersByTimeAsync(55_000);
      size.read('project', rows);
      job.release.finish();
      await job.closed.wait;
    }
    await jobs[5]!.entered.wait;
    stat.mockClear();
    await vi.advanceTimersByTimeAsync(25_000);
    jobs[5]!.release.finish();
    await jobs[5]!.closed.wait;
    await nextTick();
    expect(stat).not.toHaveBeenCalled();
    expect(opened).toEqual(rows.slice(0, 6).map(({ path }) => path));
    expect(vi.getTimerCount()).toBe(0);
    expect(size.read('project', [rows[5]!]).sizes[0]?.size).toEqual({
      state: 'not-measured',
      reason: 'busy',
    });
    expect(
      size.read('project', [rows[5]!], { retry: true }).sizes[0]?.size,
    ).toEqual({ state: 'not-measured', reason: 'queued' });
  } finally {
    for (const job of jobs) job.release.finish();
  }
});

test('keeps a partial lower bound when a child vanishes before lstat', async () => {
  const { path, row } = await fixture();
  const gone = join(path, 'gone');
  const kept = join(path, 'kept');
  await fs.writeFile(gone, Buffer.alloc(4096, 1));
  await fs.writeFile(kept, Buffer.alloc(8192, 1));
  const size = worker({
    fs: {
      ...fs,
      lstat: async (candidate, options) => {
        if (candidate === gone) await fs.unlink(gone);
        return fs.lstat(candidate, options);
      },
    },
  });
  expect((await measured(size, row)).sizes[0]?.size).toEqual({
    state: 'partial',
    stoppedBy: 'changed',
    atLeastBytes: await allocated(path, kept),
  });
});

test.skipIf(windows)(
  'skips a child directory that becomes a symlink before opening it',
  async () => {
    const { parent, path, row } = await fixture();
    const child = join(path, 'folder');
    const elsewhere = join(parent, 'elsewhere');
    await fs.mkdir(child);
    await fs.mkdir(elsewhere);
    await fs.writeFile(
      join(elsewhere, 'private'),
      Buffer.alloc(1024 * 1024, 1),
    );
    const opendir = vi.fn(fs.opendir);
    const size = worker({
      fs: {
        ...fs,
        opendir,
        realpath: async (candidate) => {
          if (candidate === child) {
            await fs.rmdir(child);
            await fs.symlink(elsewhere, child);
          }
          return fs.realpath(candidate);
        },
      },
    });
    expect((await measured(size, row)).sizes[0]?.size).toEqual({
      state: 'partial',
      stoppedBy: 'changed',
      atLeastBytes: await allocated(path),
    });
    expect(opendir.mock.calls.map(([dir]) => dir)).toEqual([path]);
  },
);

test('continues with the next folder when the worker turn check throws', async () => {
  const { parent, row } = await fixture();
  const next = { ...row, conversationId: 'next', path: join(parent, 'next') };
  await fs.mkdir(next.path);
  const warn = vi.fn();
  const size = worker({ logger: { warn } }, (id) => {
    if (id === row.conversationId)
      throw new Error(`Failed to check ${row.path}`);
    return false;
  });
  const rows = [row, next];
  size.read('project', rows);
  await vi.waitFor(() => {
    expect(size.read('project', rows).sizes[1]?.size).toMatchObject({
      state: 'measured',
    });
  });
  expect(size.read('project', rows).sizes[0]?.size).toEqual({
    state: 'not-measured',
    reason: 'busy',
  });
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    'A kept worktree measurement could not run.',
  );
});

test('rotates across Projects while taking the oldest eligible folder within each', async () => {
  const { parent, row } = await fixture();
  const projects = ['one', 'two', 'three'];
  const folders = projects.map((project, index) =>
    [true, false].map((newer) => ({
      ...row,
      path: join(parent, `${project}-${newer}`),
      conversationId: `${project}-${newer}`,
      lastActivityAt: `202${index + 2}-01-0${newer ? 2 : 1}T00:00:00.000Z`,
    })),
  );
  for (const job of folders.flat()) await fs.mkdir(job.path);
  const opendir = vi.fn(fs.opendir);
  const size = worker({ fs: { ...fs, opendir } });
  function read() {
    return projects.map((project, index) =>
      size.read(`${project}:owner`, folders[index]!, { projectId: project }),
    );
  }
  read();
  await vi.waitFor(() =>
    expect(read().every(({ complete }) => complete)).toBe(true),
  );
  expect(opendir.mock.calls.map(([dir]) => dir)).toEqual([
    ...folders.map((project) => project[1]!.path),
    ...folders.map((project) => project[0]!.path),
  ]);
});
