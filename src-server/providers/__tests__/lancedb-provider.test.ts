import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { LanceDBProvider } from '../lancedb-provider.js';

const makeTempDir = trackTempDirs();
const text = (docId: string) => ({
  id: `${docId}:0`,
  vector: [1, 0],
  text: `about ${docId}`,
  metadata: { docId },
});

test('a write that fails halfway leaves the search as it was', async () => {
  const dataDir = makeTempDir('station-vectors-');
  const provider = new LanceDBProvider({ dataDir });
  await provider.createNamespace('ns');
  await provider.addDocuments('ns', [text('ferry')]);
  // Nothing can be written there, as on a full disk.
  mkdirSync(join(dataDir, 'ns', 'vectors.json.next'));
  await expect(
    provider.addDocuments('ns', [text('printer')]),
  ).rejects.toThrow();
  expect(
    (await provider.search('ns', [1, 0], 5)).map(({ text }) => text),
  ).toEqual(['about ferry']);
  await provider.addDocuments('ns', [text('printer')]);
  expect(await provider.count('ns')).toBe(2);
});

test('keeps only the text of the documents that still exist', async () => {
  const provider = new LanceDBProvider({
    dataDir: makeTempDir('station-vectors-'),
  });
  await provider.createNamespace('ns');
  await provider.addDocuments('ns', [text('ferry'), text('printer')]);
  await provider.keepOnly('ns', ['printer']);
  expect(
    (await provider.search('ns', [1, 0], 5)).map(({ text }) => text),
  ).toEqual(['about printer']);
});
