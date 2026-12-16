import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { isAbsolute, parse } from 'node:path';
import {
  isWindowsFixedDrive,
  openWindowsPrivateFile,
  verifyWindowsPrivateTree,
} from '@kontourai/station-shared/windows-file-security';

function refuse(): never {
  throw new Error('Continuity storage must be private and local');
}

export function assertContinuityPath(path: string): void {
  if (!isAbsolute(path)) refuse();
  if (process.platform !== 'win32') return;
  // Avoid UNC, device paths, drive-relative paths, streams and components
  // Win32 could silently normalize to a different name.
  const root = parse(path).root;
  if (!/^[a-z]:[\\/]$/i.test(root) || !isWindowsFixedDrive(root)) refuse();
  for (const part of path.slice(root.length).split(/[\\/]/)) {
    if (
      !part ||
      /[:<>|"*?]|[. ]$/u.test(part) ||
      /^(?:con|prn|aux|nul|(?:com|lpt)[1-9\u00b9\u00b2\u00b3])(?:\.|$)/i.test(
        part,
      )
    )
      refuse();
  }
}

export function assertContinuityDirectory(path: string): void {
  assertContinuityPath(path);
  if (process.platform === 'win32') {
    verifyWindowsPrivateTree(path);
    return;
  }
  const stat = lstatSync(path);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o077) !== 0
  )
    refuse();
}

export function prepareContinuityDirectory(path: string): void {
  assertContinuityPath(path);
  if (process.platform === 'win32') {
    verifyWindowsPrivateTree(path, true);
    return;
  }
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  assertContinuityDirectory(path);
}

function checkFile(path: string) {
  assertContinuityPath(path);
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    (process.platform !== 'win32' &&
      (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))
  )
    refuse();
  return stat;
}

export function assertContinuityFiles(paths: readonly string[]): void {
  for (const path of paths) {
    checkFile(path);
    if (process.platform === 'win32') {
      // SQLite may already hold read/write handles for the WAL and SHM.
      openWindowsPrivateFile(path, 'continuity', true).close();
    }
  }
}

export function readContinuityFile(path: string, limit: number): string {
  if (checkFile(path).size > limit) refuse();
  if (process.platform !== 'win32') return readFileSync(path, 'utf8');
  const file = openWindowsPrivateFile(path, 'continuity', true);
  try {
    return file.read(limit).toString('utf8');
  } finally {
    file.close();
  }
}
