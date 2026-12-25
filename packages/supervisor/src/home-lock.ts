/**
 * One data folder, one running Station.
 *
 * The process that keeps a Station alive holds a lock of the operating system
 * on `<home>/station.lock`: the supervisor, or a server started without one.
 * It ends with that process, however that ends, and it holds across all
 * containers of one computer. Whoever gets it is alone, so every other lock
 * file still lying in the home is a leftover. Whoever doesn't, starts nothing.
 *
 * The lock is SQLite's own, which Node brings: `fcntl` on macOS and Linux,
 * `LockFileEx` on Windows. A child process inherits neither. The file is
 * empty and stays; only the lock on it means something.
 *
 * Not supported: one home used by two computers, or by a computer and the
 * virtual machine its containers run in. Both can get the lock there.
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const HOME_LOCK_FILE = 'station.lock';

export interface HomeLock {
  /** False after the home was replaced as a whole, as an update can do. */
  intact(): boolean;
  release(): void;
}

const SQLITE_BUSY = 5;
/**
 * A start waits this long: a Station that is just ending still holds the lock,
 * and one that only looks holds it for an instant.
 */
const PATIENCE_MS = 2_000;

/**
 * Takes the lock, or answers null while another Station holds it.
 *
 * On macOS and Linux a process loses all its locks on a file when it closes
 * that file once, however it had opened it. So whoever holds this one must
 * never open the file again; asking for its status is harmless.
 */
export function lockHome(
  home: string,
  patienceMs = PATIENCE_MS,
): HomeLock | null {
  const path = join(resolve(home), HOME_LOCK_FILE);
  // A first start holds the home before anybody has made it.
  mkdirSync(resolve(home), { recursive: true, mode: 0o700 });
  try {
    // Not SQLite's to create: it would be readable by others.
    writeFileSync(path, '', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const file = () => {
    const { dev, ino } = statSync(path);
    return `${dev}:${ino}`;
  };
  const locked = file();
  const database = new DatabaseSync(path, { timeout: patienceMs });
  try {
    // Nothing is ever written, so no journal either: one file, no more.
    database.exec('PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE');
  } catch (error) {
    database.close();
    if ((error as { errcode?: number }).errcode === SQLITE_BUSY) return null;
    throw new Error(
      `Station can't lock its data folder (${path}), so it can't tell whether another Station uses it.`,
      { cause: error },
    );
  }
  return {
    intact: () => {
      try {
        return file() === locked;
      } catch {
        return false;
      }
    },
    release: () => {
      if (database.isOpen) database.close();
    },
  };
}

/** Whether a Station runs on this home now. Leaves nothing in the home. */
export function homeIsLocked(home: string): boolean {
  if (!existsSync(join(resolve(home), HOME_LOCK_FILE))) return false;
  const lock = lockHome(home, 0);
  lock?.release();
  return lock === null;
}

/** `home` as the reader knows it. */
export function homeInUse(home: string): string {
  return `Station is already running with this data (${home}).`;
}
