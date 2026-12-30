/**
 * Station keeps who may use it in private files: only the owner's own user may
 * open them, and a file others may open is refused. A home copied back from a
 * backup, or a folder made without a mode, is often readable by others. Refusing
 * those would cost the owner their tokens, their sharing or the whole start, so
 * the start takes the extra rights away first, and the checks then find what
 * they expect.
 *
 * Only what is certainly this user's own: never through a link, never a file
 * others may have written. Such a file keeps its rights and is refused as before.
 */
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
} from 'node:fs';
import { join } from 'node:path';

const OTHERS = 0o077;
const OTHERS_WRITE = 0o022;

/** Takes others' rights from one entry; `false` when it was left as it is. */
function narrow(
  path: string,
  kind: 'folder' | 'file',
  evenIfWritable = false,
): boolean {
  let descriptor: number | undefined;
  try {
    const seen = lstatSync(path);
    if (kind === 'folder' ? !seen.isDirectory() : !seen.isFile()) return false;
    descriptor = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const status = fstatSync(descriptor);
    if (
      status.ino !== seen.ino ||
      status.dev !== seen.dev ||
      status.uid !== process.getuid?.() ||
      (kind === 'file' && status.nlink !== 1) ||
      (status.mode & OTHERS) === 0 ||
      (!evenIfWritable && (status.mode & OTHERS_WRITE) !== 0)
    )
      return false;
    fchmodSync(descriptor, kind === 'folder' ? 0o700 : 0o600);
    return true;
  } catch {
    // Not there, not ours, or a disk that keeps no rights: the checks decide.
    return false;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

/** Returns what was narrowed, as paths within the home. */
export function narrowPrivateHomeState(home: string): string[] {
  if (process.platform === 'win32') return [];
  const narrowed: string[] = [];
  const take = (name: string, kind: 'folder' | 'file', writable = false) => {
    if (narrow(join(home, name), kind, writable)) narrowed.push(name);
  };
  // Station itself makes this one without a mode, so a group may even write to
  // it. What must be private in there is checked for itself.
  take('config', 'folder', true);
  take('config/account-sharing.json', 'file');
  for (const folder of ['security', 'authentication']) {
    take(folder, 'folder');
    let names: string[] = [];
    try {
      if (!lstatSync(join(home, folder)).isDirectory()) continue;
      names = readdirSync(join(home, folder));
    } catch {
      continue;
    }
    for (const name of names) take(`${folder}/${name}`, 'file');
  }
  return narrowed;
}
