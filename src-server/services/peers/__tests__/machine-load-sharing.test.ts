import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { MachineLoadSharing } from '../machine-load-sharing.js';

const temp = trackTempDirs();
const file = (directory: string) =>
  join(directory, 'machine-load-sharing.json');

test('nothing is shared until the owner says so, and the choice survives a restart', () => {
  const directory = temp('station-load-sharing-');
  const sharing = new MachineLoadSharing(directory);
  expect(sharing.isShared('studio')).toBe(false);
  sharing.set('studio', true);
  expect(new MachineLoadSharing(directory).isShared('studio')).toBe(true);
  expect(new MachineLoadSharing(directory).isShared('laptop')).toBe(false);
  if (process.platform !== 'win32')
    expect(statSync(file(directory)).mode & 0o077).toBe(0);
  sharing.set('studio', false);
  expect(new MachineLoadSharing(directory).isShared('studio')).toBe(false);
});

test.each([
  '{',
  '{"schemaVersion":2,"deviceIds":["studio"]}',
  '{"schemaVersion":1,"deviceIds":["studio",7]}',
  '[]',
])('an unreadable file shares nothing: %s', (contents) => {
  const directory = temp('station-load-sharing-');
  writeFileSync(file(directory), contents);
  expect(new MachineLoadSharing(directory).isShared('studio')).toBe(false);
});

test('an approval applies to the grant it produced, once, and only while fresh', () => {
  const directory = temp('station-load-sharing-');
  let now = 0;
  const sharing = new MachineLoadSharing(directory, () => now);
  sharing.approve('request-a');
  sharing.issued('request-b', 'other');
  expect(sharing.isShared('other')).toBe(false);
  sharing.issued('request-a', 'studio');
  expect(sharing.isShared('studio')).toBe(true);
  sharing.issued('request-a', 'replayed');
  expect(sharing.isShared('replayed')).toBe(false);
  sharing.approve('request-c');
  now = 31 * 60_000;
  sharing.issued('request-c', 'late');
  expect(sharing.isShared('late')).toBe(false);
});

test('a failed write changes nothing in memory', () => {
  const directory = temp('station-load-sharing-');
  // A directory where the file belongs makes the final rename fail.
  mkdirSync(file(directory));
  const sharing = new MachineLoadSharing(directory);
  expect(() => sharing.set('studio', true)).toThrow();
  expect(sharing.isShared('studio')).toBe(false);
  expect(() => readFileSync(file(directory), 'utf8')).toThrow();
});
