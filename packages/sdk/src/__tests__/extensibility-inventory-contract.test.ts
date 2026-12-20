import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('the extensibility audit classifies every SDK package export exactly once', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  );
  const exports = Object.keys(manifest.exports).sort();
  const audit = readFileSync(
    new URL('../../../../docs/design/extensibility-audit.md', import.meta.url),
    'utf8',
  );
  const inventory = audit.split(/^## SDK export audit$/m)[1]?.split(/^## /m)[0];
  expect(inventory).toBeDefined();
  const count = inventory?.match(/lists (\d+) source entry points/);
  const classified = (inventory ?? '')
    .split('\n')
    .filter((row) => row.startsWith('|'))
    .flatMap((row) =>
      Array.from(row.matchAll(/`([^`]+)`/g), ([, path]) => path),
    );
  expect(classified.sort()).toEqual(exports);
  expect(Number(count?.[1])).toBe(exports.length);
});
