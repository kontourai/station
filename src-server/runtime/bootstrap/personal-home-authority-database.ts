import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  realpathSync,
} from 'node:fs';
import {
  basename,
  dirname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fsyncDirectorySync } from '@kontourai/station-shared/fs-windows-compat';
import {
  assertContinuityDirectory,
  assertContinuityFiles,
  assertContinuityPath,
} from '../../security/continuity-storage.js';

export const HOME_AUTHORITY_DATABASE_ENV = 'STATION_HOME_AUTHORITY_DATABASE';

/** A single controller owns this database. It must never travel in a home copy. */
export function createPersonalHomeAuthorityDatabase(
  homeDir: string,
  configuredPath: string | undefined,
): (() => DatabaseSync) | undefined {
  if (configuredPath === undefined) return undefined;
  const invalid = () =>
    new Error(
      `${HOME_AUTHORITY_DATABASE_ENV} requires a private external database`,
    );
  assertContinuityPath(configuredPath);
  if (configuredPath !== configuredPath.trim()) throw invalid();
  const configuredParent = dirname(configuredPath);
  const home = realpathSync.native(homeDir);
  const parent = realpathSync.native(configuredParent);
  const location = relative(home, parent);
  if (
    !location ||
    (!location.startsWith(`..${sep}`) &&
      location !== '..' &&
      !isAbsolute(location))
  )
    throw invalid();
  const databasePath = resolve(parent, basename(configuredPath));
  const parentIdentity = lstatSync(parent, { bigint: true });
  const checkParent = () => {
    // Inspect the configured path itself on Windows. Resolving it first would
    // hide a junction that redirected the controller to another directory.
    assertContinuityDirectory(
      process.platform === 'win32' ? configuredParent : parent,
    );
    const info = lstatSync(parent, { bigint: true });
    if (
      info.dev !== parentIdentity.dev ||
      info.ino !== parentIdentity.ino ||
      realpathSync.native(configuredParent) !== parent
    )
      throw invalid();
  };
  const checkFiles = () => {
    const paths = [databasePath];
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const path = databasePath + suffix;
      if (lstatSync(path, { throwIfNoEntry: false })) paths.push(path);
    }
    assertContinuityFiles(paths);
    return lstatSync(databasePath, { bigint: true });
  };
  checkParent();
  return () => {
    checkParent();
    try {
      const fd = openSync(databasePath, 'wx', 0o600);
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      fsyncDirectorySync(parent);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const identity = checkFiles();
    const db = new DatabaseSync(databasePath);
    try {
      checkParent();
      const opened = checkFiles();
      if (opened.dev !== identity.dev || opened.ino !== identity.ino)
        throw invalid();
      db.exec(
        'PRAGMA busy_timeout=1000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL',
      );
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  };
}
