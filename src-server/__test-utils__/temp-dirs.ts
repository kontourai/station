import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { rmDirSyncRetrying } from '@kontourai/station-shared/fs-windows-compat';
import { afterAll, afterEach } from 'vitest';

/**
 * Temp directories that remove themselves (#2421).
 *
 * A bare `mkdtempSync(join(tmpdir(), 'x-'))` in a test is a leak unless every
 * path through the test reaches a matching `rm` — and cleanup written in the
 * test body is skipped whenever an assertion fails first. Across dozens of
 * agent worktrees that added up to ~160k stale entries (~39 GB) in the
 * per-user temp dir. This registers the cleanup when the tracker is created,
 * in a vitest hook, so it runs whether the test passed or not.
 *
 * Call it at collection time (module top level or a `describe` body), then
 * create directories from tests or `beforeEach`/`beforeAll`:
 *
 *     const makeTempDir = trackTempDirs();
 *     beforeEach(() => { home = makeTempDir('station-x-'); });
 *
 * `base` creates the directories somewhere other than `os.tmpdir()`, for a
 * suite whose paths must stay short (a Unix socket path is capped at about
 * 104 bytes, and the vitest run root alone uses most of that).
 *
 * `lifetime: 'file'` removes at `afterAll` of the enclosing scope (the
 * `describe`, or the file at top level) instead, for directories a
 * `beforeAll` shares across the tests in that scope. The directory stays in
 * `os.tmpdir()` with the caller's prefix, exactly where the raw call put it.
 *
 * Two things this does not handle:
 * - `test.concurrent`: one tracker's list is shared, so a test's afterEach
 *   would remove a sibling's directory while it still runs.
 * - Hook order: vitest runs after-hooks in reverse registration order, so a
 *   tracker created BEFORE a "close the server" hook removes its directories
 *   AFTER that hook runs. Create the tracker first when a directory must
 *   outlive something that uses it.
 *
 * `scripts/test-temp-dir-ratchet.mjs` holds raw `mkdtemp` calls in test files
 * under the scanned roots at or below a per-file baseline, so new temp dirs
 * route through here.
 */
export function trackTempDirs(
  options: { lifetime?: 'test' | 'file'; base?: string } = {},
): (prefix: string) => string {
  const created: string[] = [];
  // A Station whose home is a temp dir makes its Projects' folders beside it.
  const cleanup = () =>
    removeTempDirs(
      created
        .splice(0)
        .flatMap((directory) => [directory, `${directory}-projects`]),
    );
  if (options.lifetime === 'file') afterAll(cleanup);
  else afterEach(cleanup);
  return (prefix) => {
    const directory = mkdtempSync(join(options.base ?? tmpdir(), prefix));
    created.push(directory);
    return directory;
  };
}

/**
 * Every directory is attempted even when one fails to go, so one stuck tree
 * cannot leak its siblings; the failures are thrown together at the end.
 */
export function removeTempDirs(
  directories: readonly string[],
  remove: (directory: string) => void = removeTempDir,
): void {
  const errors: unknown[] = [];
  for (const directory of directories) {
    try {
      remove(directory);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1)
    throw new AggregateError(
      errors,
      `${errors.length} temp dirs were not removed`,
    );
}

/**
 * Every SQLite database this test file used, so that the ones a test left open
 * can be found by folder. The class is read past the module registry: a test
 * that replaces `node:sqlite` still runs its databases on this prototype.
 */
const usedDatabases = new Set<WeakRef<DatabaseSync>>();
const knownDatabases = new WeakSet<DatabaseSync>();
const { prototype } = process.getBuiltinModule('node:sqlite').DatabaseSync;
for (const method of ['exec', 'prepare'] as const) {
  const original = prototype[method] as (...args: unknown[]) => unknown;
  Reflect.set(
    prototype,
    method,
    function (this: DatabaseSync, ...args: unknown[]) {
      if (!knownDatabases.has(this)) {
        knownDatabases.add(this);
        usedDatabases.add(new WeakRef(this));
      }
      return Reflect.apply(original, this, args);
    },
  );
}

/**
 * The databases of this thread that are still open inside `directory`. A
 * database a worker thread or another process holds is not among them.
 */
export function openDatabasesIn(directory: string): DatabaseSync[] {
  let real = directory;
  try {
    real = realpathSync.native(directory);
  } catch {
    // Already gone; compare the spelling as given.
  }
  const inside = (location: string) =>
    [directory, real].some((root) => location.startsWith(root + sep));
  const open: DatabaseSync[] = [];
  for (const reference of usedDatabases) {
    const database = reference.deref();
    if (!database?.isOpen) usedDatabases.delete(reference);
    else if (inside(database.location() ?? '')) open.push(database);
  }
  return open;
}

/**
 * `force` only suppresses ENOENT. A test that made part of its tree
 * read-only (to exercise a write failure) makes the first attempt fail —
 * reported as ENOTEMPTY rather than EACCES once retries are on — and would
 * leak the directory it was meant to remove. So restore write permission and
 * try once more. Keep the original failure if recovery fails too.
 */
function removeTempDir(directory: string): void {
  // Windows deletes no folder with an open file in it, so a store a test did
  // not close would fail the test after its last assertion. That Station
  // itself closes its stores is `stop-closes-stores.test.ts`'s to prove.
  if (process.platform === 'win32')
    for (const database of openDatabasesIn(directory)) database.close();
  try {
    rmDirSyncRetrying(directory, { maxRetries: 3, retryDelay: 100 });
  } catch (error) {
    try {
      restoreWritable(directory);
      rmSync(directory, { recursive: true, force: true });
    } catch {
      throw error;
    }
  }
}

function restoreWritable(directory: string): void {
  try {
    chmodSync(directory, 0o700);
  } catch {
    return;
  }
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) restoreWritable(join(directory, entry.name));
  }
}
