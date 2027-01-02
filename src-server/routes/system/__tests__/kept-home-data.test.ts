import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { keptHomeDataFor, keptHomeDataSummary } from '../kept-home-data.js';

const makeTempDir = trackTempDirs();
const owner = new Request('http://station.test/');
setRuntimeAuthenticatedRequestPrincipal(owner, {
  source: 'bearer',
  credential: 'fixture-operator',
  authority: 'operator-credential',
});

test('counts the copies failed updates left, and nothing once they are gone', async () => {
  const home = makeTempDir('station-kept-summary-');
  expect(await keptHomeDataSummary(owner, home)).toBeUndefined();
  const root = join(home, 'service', 'kept-data');
  for (const [id, name] of [
    ['a', 'replaced-1'],
    ['b', 'earlier'],
  ]) {
    mkdirSync(join(root, id, name, 'deep'), { recursive: true });
    writeFileSync(join(root, id, name, 'deep', 'x'), 'x'.repeat(100));
    writeFileSync(join(root, id, 'record.json'), 'not counted');
  }
  expect(await keptHomeDataSummary(owner, home)).toEqual({
    path: root,
    bytes: 200,
  });
  // It names a folder on the owner's computer.
  const other = new Request('http://station.test/');
  expect(await keptHomeDataSummary(other, home)).toBeUndefined();
  // Before a deletion anybody learns that they are there, and no more.
  expect(await keptHomeDataFor(other, home)).toBe('somewhere');
  expect(await keptHomeDataFor(owner, home)).toBe('in-updates');
  rmSync(join(root, 'a'), { recursive: true });
  expect((await keptHomeDataSummary(owner, home))?.bytes).toBe(100);
  rmSync(root, { recursive: true });
  expect(await keptHomeDataFor(owner, home)).toBe(false);
  expect(await keptHomeDataSummary(owner, home)).toBeUndefined();
});
