/**
 * The daily server log on Windows, where a file has no mode: its folder and
 * the file itself each carry a list of who may use them. Both are Station's
 * own user's alone here, or the file is not opened.
 */
import { lstatSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  closeToOthers,
  createPrivateDirectorySync,
} from '@kontourai/station-shared/station-home-folder';
import {
  openWindowsPrivateFile,
  windowsPathAccess,
} from '@kontourai/station-shared/windows-file-security';

export interface PrivateLogFile {
  fd: number;
  close(): void;
}

/** What the log store needs of a system without file modes. */
export interface PrivateLogFiles {
  /** Makes the folder, or makes one from before the user's alone. Throws. */
  prepare(directory: string): void;
  /** Opens a file to append to, the user's alone from then on. Throws. */
  open(path: string): PrivateLogFile;
}

export const windowsLogFiles: PrivateLogFiles = {
  prepare(directory) {
    // Behind a linked `logs` it isn't Station's to change: nothing is made
    // there either, it is only looked at.
    const parent = lstatSync(dirname(directory), { throwIfNoEntry: false });
    if (!parent?.isSymbolicLink()) {
      createPrivateDirectorySync(directory);
      closeToOthers(directory, { locked: true });
    }
    // It can belong to the administrators, when Station once ran as one.
    const { others, ownList } = windowsPathAccess(directory);
    if (others || !ownList || lstatSync(directory).isSymbolicLink())
      throw new Error('The log folder is not private');
  },
  open(path) {
    const file = openWindowsPrivateFile(path, 'log', true);
    try {
      return { fd: file.fileDescriptor(), close: () => file.close() };
    } catch (error) {
      file.close();
      throw error;
    }
  },
};
