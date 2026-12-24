import { readdirSync, writeFileSync } from 'node:fs';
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

test('a damaged file is set aside until every document is here again', async () => {
  const dataDir = makeTempDir('station-vectors-');
  const provider = new LanceDBProvider({ dataDir });
  await provider.createNamespace('ns');
  const files = () => readdirSync(join(dataDir, 'ns')).sort();
  writeFileSync(join(dataDir, 'ns', 'vectors.json'), '[{"id":"ferry:0","te');
  expect(await provider.documentIds('ns')).toEqual([]);
  expect(files()).toEqual(['vectors.json.damaged']);
  await provider.addDocuments('ns', [text('ferry')]);
  // The other one was kept nowhere else.
  await provider.keepOnly('ns', ['ferry', 'printer']);
  expect(files()).toEqual(['vectors.json', 'vectors.json.damaged']);
  await provider.keepOnly('ns', ['ferry']);
  expect(files()).toEqual(['vectors.json']);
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
