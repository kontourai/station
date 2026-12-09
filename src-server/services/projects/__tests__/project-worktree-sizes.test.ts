import type { BigIntStats } from 'node:fs';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createProjectWorktreeSizer } from '../project-worktree-sizes.js';

const tempDir = trackTempDirs();
const windows = process.platform === 'win32';

afterEach(() => {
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
  expect(await createProjectWorktreeSizer()([row], 5_000)).toEqual({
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
    const { sizes } = await createProjectWorktreeSizer()([row], 5_000);
    expect(sizes[0]?.size).toEqual({
      state: 'measured',
      bytes: await allocated(path, ordinaryFile, link),
      measuredAt: expect.any(String),
    });
  },
);

test('returns a lower bound at the entry limit', async () => {
  const { path, row } = await fixture();
  const first = join(path, 'first');
  const second = join(path, 'second');
  await fs.writeFile(first, Buffer.alloc(8 * 1024, 1));
  await fs.writeFile(second, Buffer.alloc(8 * 1024, 1));
  const { sizes } = await createProjectWorktreeSizer({
    entryLimit: 1,
    clock: () => 0,
  })([row], 5_000);
  expect(sizes[0]?.size).toEqual({
    state: 'partial',
    atLeastBytes: await allocated(path, first),
    stoppedBy: 'entries',
  });
});

test('returns a lower bound when the clock reaches the folder deadline', async () => {
  const { path, row } = await fixture();
  const file = join(path, 'file');
  await fs.writeFile(file, Buffer.alloc(8 * 1024, 1));
  let now = 0;
  const read = createProjectWorktreeSizer({
    clock: () => now,
    fs: {
      ...fs,
      lstat: async (candidate, options) => {
        if (candidate === file) now = 2_000;
        return fs.lstat(candidate, options);
      },
    },
  });
  const { sizes } = await read([row], 5_000);
  expect(sizes[0]?.size).toEqual({
    state: 'partial',
    atLeastBytes: await allocated(path),
    stoppedBy: 'time',
  });
});

test.skipIf(windows || process.getuid?.() === 0)(
  'reports an unreadable POSIX directory',
  async () => {
    const { path, row } = await fixture();
    const child = join(path, 'blocked');
    await fs.mkdir(child);
    await fs.chmod(child, 0);
    try {
      const { sizes } = await createProjectWorktreeSizer()([row], 5_000);
      expect(sizes[0]?.size).toEqual({ state: 'unreadable' });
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
  const read = createProjectWorktreeSizer({ fs: { ...fs, lstat: stat } });
  const now = Date.parse('2026-02-01T00:00:00.000Z');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const original = await read([row], 5_000);
  expect(original.sizes[0]?.size).toMatchObject({ state: 'measured' });
  expect(stat).toHaveBeenCalled();
  stat.mockClear();
  const file = join(path, 'larger');
  await fs.writeFile(file, Buffer.alloc(32 * 1024, 1));
  expect(await read([row], 5_000)).toEqual(original);
  expect(stat).not.toHaveBeenCalled();
  clock.mockReturnValue(now + 2_000);
  const { sizes } = await read(
    [
      {
        ...row,
        lastActivityAt: new Date(now + 1_000).toISOString(),
      },
    ],
    5_000,
  );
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
  const result = await createProjectWorktreeSizer(options)([row], 5_000);
  expect(result.sizes[0]?.size).toMatchObject({
    state: 'measured',
    bytes: Number(root.size) + 5,
  });
  for (const nlink of [0n, undefined, 2n]) {
    const read = createProjectWorktreeSizer({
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
    expect((await read([row], 5_000)).sizes[0]?.size).toEqual({
      state: 'unreadable',
    });
  }
});
