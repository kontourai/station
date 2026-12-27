/**
 * Who a log file belongs to on Windows. What an administrator's program
 * writes belongs to the Administrators, and Station may run as one.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import {
  openWindowsPrivateFile,
  verifyWindowsPrivateTree,
} from '../windows-file-security.js';

const makeTempDir = trackTempDirs();

describe.runIf(process.platform === 'win32')('a log file on Windows', () => {
  const logs = () => {
    const directory = join(makeTempDir('station-log-owner-'), 'logs');
    verifyWindowsPrivateTree(directory, true);
    return directory;
  };

  test('that Station makes is opened again by the next start', () => {
    const file = join(logs(), 'station.log');
    for (const line of ['first\n', 'second\n']) {
      // As a start does: Station's own output goes to this descriptor.
      const log = openWindowsPrivateFile(file, 'log', true);
      writeSync(log.fileDescriptor(), line);
      log.close();
    }
    expect(readFileSync(file, 'utf8')).toBe('first\nsecond\n');
  });

  test('that belongs to the Administrators is refused, and says what helps', ({
    skip,
  }) => {
    const file = join(logs(), 'station.log');
    writeFileSync(file, 'not from Station\n');
    const given = spawnSync('icacls', [file, '/setowner', '*S-1-5-32-544'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (given.status !== 0)
      skip('Only an administrator can give a file to the Administrators.');
    expect(() => openWindowsPrivateFile(file, 'log')).toThrow(
      `Station can't write its log to ${file}`,
    );
    expect(() => openWindowsPrivateFile(file, 'log')).toThrow(
      'Rename or delete it, then start Station again.',
    );
    expect(readFileSync(file, 'utf8')).toBe('not from Station\n');
  });
});
