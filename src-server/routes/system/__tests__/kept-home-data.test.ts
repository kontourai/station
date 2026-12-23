import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { keptHomeDataSummary } from '../kept-home-data.js';

const makeTempDir = trackTempDirs();

test('counts the copies failed updates left, and nothing once they are gone', async () => {
  const home = makeTempDir('station-kept-summary-');
  expect(await keptHomeDataSummary(home)).toBeUndefined();
  const root = join(home, 'service', 'kept-data');
  for (const [id, name] of [
    ['a', 'replaced-1'],
    ['b', 'earlier'],
  ]) {
    mkdirSync(join(root, id, name, 'deep'), { recursive: true });
    writeFileSync(join(root, id, name, 'deep', 'x'), 'x'.repeat(100));
    writeFileSync(join(root, id, 'record.json'), 'not counted');
  }
  expect(await keptHomeDataSummary(home)).toEqual({ path: root, bytes: 200 });
  rmSync(join(root, 'a'), { recursive: true });
  expect((await keptHomeDataSummary(home))?.bytes).toBe(100);
  rmSync(root, { recursive: true });
  expect(await keptHomeDataSummary(home)).toBeUndefined();
});
