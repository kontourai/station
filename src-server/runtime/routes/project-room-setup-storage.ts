import { hash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { openWindowsPrivateFile } from '@kontourai/station-shared/windows-file-security';
import {
  assertContinuityDirectory,
  prepareContinuityDirectory,
} from '../../security/continuity-storage.js';
import { readMirrorDeployment } from './project-room-mirror-transport.js';

function refuse(): never {
  throw new Error('Cannot install private Project room mirror configuration');
}

/** Resolve aliases of the Station home once. A managed directory must itself
 * be a real, private sibling, including when rediscovered at startup. */
export function mirrorSetupPath(home: string): string {
  const root = realpathSync.native(home);
  if (dirname(root) === root || !lstatSync(root).isDirectory()) refuse();
  const directory = join(
    dirname(root),
    `.station-project-room-${hash('sha256', basename(root))}`,
  );
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (stat) {
    assertContinuityDirectory(directory);
    if (process.platform !== 'win32' && (stat.mode & 0o7777) !== 0o700)
      refuse();
    if (realpathSync.native(directory) !== directory) refuse();
  }
  return join(directory, 'mirror.json');
}

function openDirectory(path: string) {
  return openSync(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
}

function sameFile(path: string, fd: number) {
  const named = lstatSync(path, { throwIfNoEntry: false });
  const opened = fstatSync(fd);
  return named?.dev === opened.dev && named.ino === opened.ino;
}

/** A second setup, including a concurrent installer, must never replace a key.
 * Validate the complete staged file with the same reader used on restart. */
export function installMirrorSetup(
  home: string,
  config: unknown,
  current: () => boolean,
): string {
  try {
    if (!current()) refuse();
    const bytes = JSON.stringify(config);
    if (!bytes || Buffer.byteLength(bytes) > 8192) refuse();
    const path = mirrorSetupPath(home);
    const directory = dirname(path);
    prepareContinuityDirectory(directory);
    const temporary = join(directory, `.${randomUUID()}.tmp`);
    const verify = () => {
      if (!current() || mirrorSetupPath(home) !== path) refuse();
      const staged = readMirrorDeployment(home, temporary);
      if (!('slug' in staged) || staged.witness) refuse();
    };
    if (process.platform === 'win32') {
      const file = openWindowsPrivateFile(temporary, 'create');
      try {
        file.write(Buffer.from(bytes));
        verify();
        file.publishNew(path);
      } finally {
        try {
          file.discard(temporary);
        } finally {
          file.close();
        }
      }
      return path;
    }
    // Persist the directory entry even if another installer just created it.
    const parent = openDirectory(dirname(directory));
    try {
      fsyncSync(parent);
    } finally {
      closeSync(parent);
    }
    const dir = openDirectory(directory);
    try {
      if (mirrorSetupPath(home) !== path || !sameFile(directory, dir)) refuse();
      const fd = openSync(temporary, 'wx', 0o600);
      try {
        fchmodSync(fd, 0o600);
        writeFileSync(fd, bytes);
        fsyncSync(fd);
        verify();
        if (!sameFile(directory, dir) || !sameFile(temporary, fd)) refuse();
        // link is atomic and fails if the final name exists, even a broken symlink.
        linkSync(temporary, path);
      } finally {
        try {
          if (sameFile(directory, dir) && sameFile(temporary, fd))
            unlinkSync(temporary);
          fsyncSync(dir);
        } finally {
          closeSync(fd);
        }
      }
    } finally {
      closeSync(dir);
    }
    return path;
  } catch {
    // Neither a filesystem path nor configuration data belongs in a response.
    refuse();
  }
}
