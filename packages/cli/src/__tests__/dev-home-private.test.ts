import { join } from 'node:path';
import { inspectStationHomeFolder } from '@kontourai/station-shared/station-home-folder';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { ensurePrivateDevHome } from '../commands/dev-command.js';

const makeTempDir = trackTempDirs();

test('a data folder that `station dev` makes is private', () => {
  const home = join(makeTempDir('station-dev-home-'), 'dev', 'home');
  ensurePrivateDevHome(home);
  expect(inspectStationHomeFolder(home)).toBe('private');
});
