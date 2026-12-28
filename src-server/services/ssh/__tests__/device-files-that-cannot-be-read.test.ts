import { lstatSync, readdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { DeviceOwnerReviewStore } from '../device-owner-review.js';
import { DeviceProvenanceStore } from '../device-provenance.js';

const makeTempDir = trackTempDirs();

/**
 * A link that leads to itself is there and can't be read, for every account and
 * without changing any rights. `existsSync` calls it missing. Windows lets only
 * some accounts make links.
 */
test.skipIf(process.platform === 'win32').each([
  [
    'device-owner-review.json',
    (folder: string) => new DeviceOwnerReviewStore(folder, () => ['a-device']),
  ],
  [
    'device-provenance.json',
    (folder: string) => new DeviceProvenanceStore(folder),
  ],
])('%s: one that cannot be read is not a missing one', (name, open) => {
  const folder = makeTempDir('station-device-files-');
  const file = join(folder, name);
  symlinkSync(name, file);
  expect(() => open(folder)).toThrow('ELOOP');
  // Nothing was made anew in its place.
  expect(readdirSync(folder)).toEqual([name]);
  expect(lstatSync(file).isSymbolicLink()).toBe(true);
});
