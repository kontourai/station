import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  engineSpawnTmpDirPath,
  ensureEngineSpawnTmpDir,
  reapEngineSpawnTmpDir,
} from '../engine-spawn-tmpdir.js';

describe('engine-spawn-tmpdir (station#1908)', () => {
  const scratchDirs: string[] = [];

  afterEach(() => {
    for (const dir of scratchDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeHome(): string {
    const home = mkdtempSync(join(tmpdir(), 'station-engine-tmp-home-'));
    scratchDirs.push(home);
    return home;
  }

  test('ensureEngineSpawnTmpDir creates the fixed dir the reaper scans, idempotently', () => {
    const home = makeHome();
    const dir = ensureEngineSpawnTmpDir(home);
    expect(dir).toBe(join(home, 'tmp', 'engine-spawn'));
    // The reaper resolves the same directory the spawners create.
    expect(engineSpawnTmpDirPath(home)).toBe(dir);
    expect(existsSync(dir)).toBe(true);
    expect(statSync(dir).isDirectory()).toBe(true);

    // Calling again on an already-created dir must not throw.
    expect(() => ensureEngineSpawnTmpDir(home)).not.toThrow();
  });

  test('reapEngineSpawnTmpDir deletes only entries at or past maxAgeMs, keeping fresher ones', () => {
    const home = makeHome();
    const dir = ensureEngineSpawnTmpDir(home);

    const oldFile = join(dir, '.3af87ffefe1fdffa-00000000.so');
    const freshFile = join(dir, '.9911aa22bb33cc44-00000000.so');
    writeFileSync(oldFile, Buffer.alloc(1024));
    writeFileSync(freshFile, Buffer.alloc(1024));

    const now = Date.now();
    const tenMinutesMs = 10 * 60_000;
    // Backdate only the "old" file's mtime -- reproduces the exact leak
    // pattern from archive#1908 (orphaned, unmapped, never reclaimed
    // extracted `.so` files sitting for hours).
    const oldStat = statSync(oldFile);
    utimesSync(oldFile, oldStat.atime, new Date(now - tenMinutesMs - 1));

    const reaped = reapEngineSpawnTmpDir(dir, tenMinutesMs, now);

    expect(reaped).toBe(1);
    expect(existsSync(oldFile)).toBe(false);
    expect(existsSync(freshFile)).toBe(true);
    // The root directory itself persists for reuse by the next spawn.
    expect(existsSync(dir)).toBe(true);
  });

  test('reapEngineSpawnTmpDir clears dead downloads from a folder that keeps receiving new ones', () => {
    const home = makeHome();
    const dir = ensureEngineSpawnTmpDir(home);
    const now = Date.now();
    const maxAge = 30 * 60_000;
    const write = (path: string, ageMs: number) => {
      writeFileSync(path, 'x');
      utimesSync(path, new Date(now - ageMs), new Date(now - ageMs));
      return path;
    };
    const updates = join(dir, 'kiro-cli-updates-501');
    const outside = join(home, 'outside');
    mkdirSync(updates);
    mkdirSync(outside);
    const staged = 'kiro-installer-staged.tar.gz';
    const dead = [1, 2, 3].map((n) =>
      write(join(updates, `${staged}.${n}.part`), maxAge + n),
    );
    const kept = [
      // Still downloading.
      write(join(updates, `${staged}.4.part`), 1_000),
      // An old file a running engine may still read.
      write(join(updates, 'session.output'), maxAge * 10),
      // Reached only through a link, so not Station's to delete.
      write(join(outside, 'mine.part'), maxAge * 10),
    ];
    const canLink = process.platform !== 'win32';
    if (canLink) symlinkSync(outside, join(dir, 'linked'));
    for (const folder of [updates, outside])
      utimesSync(folder, new Date(now), new Date(now));

    expect(reapEngineSpawnTmpDir(dir, maxAge, now)).toBe(dead.length);
    expect(dead.filter((path) => existsSync(path))).toEqual([]);
    expect(kept.filter((path) => !existsSync(path))).toEqual([]);
  });

  test('reapEngineSpawnTmpDir on a missing directory is a safe no-op', () => {
    const home = makeHome();
    const dir = engineSpawnTmpDirPath(home);
    expect(existsSync(dir)).toBe(false);
    expect(reapEngineSpawnTmpDir(dir, 60_000)).toBe(0);
  });

  test('the spawn directory and its tmp parent are owner-only even under a permissive umask', () => {
    const home = makeHome();
    let previous: number | undefined;
    try {
      previous = process.umask(0o002);
    } catch {
      previous = undefined; // a worker without umask control: created dirs keep the default
    }
    try {
      const dir = ensureEngineSpawnTmpDir(home);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(join(home, 'tmp')).mode & 0o777).toBe(0o700);
    } finally {
      if (previous !== undefined) process.umask(previous);
    }
  });

  test('an existing group-writable spawn directory is tightened', () => {
    const home = makeHome();
    const dir = engineSpawnTmpDirPath(home);
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o775);
    chmodSync(join(home, 'tmp'), 0o775);
    ensureEngineSpawnTmpDir(home);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(home, 'tmp')).mode & 0o777).toBe(0o700);
  });
});
