import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { LanceDBProvider, vectorsFolder } from '../lancedb-provider.js';

const makeTempDir = trackTempDirs();
afterEach(() => vi.unstubAllEnvs());
const text = (docId: string) => ({
  id: `${docId}:0`,
  vector: [1, 0],
  text: `about ${docId}`,
  metadata: { docId, inFile: true },
});

const pieces = (...ids: string[]) => new Map(ids.map((id) => [id, 1]));

test('a file that was cut off keeps what is whole, and its copy until nothing is missing', async () => {
  const dataDir = makeTempDir('station-vectors-');
  const provider = new LanceDBProvider({ dataDir });
  await provider.createNamespace('ns');
  const ferry = { ...text('ferry'), text: 'says "},{\\"id\\":" itself' };
  await provider.addDocuments('ns', [ferry, text('printer'), text('pier')]);
  const folder = join(dataDir, 'ns');
  const file = join(folder, 'vectors.json');
  writeFileSync(file, readFileSync(file, 'utf8').slice(0, -20));
  // Reading changes nothing.
  expect([...(await provider.documentPieces('ns')).keys()]).toEqual([
    'ferry',
    'printer',
  ]);
  expect(readdirSync(folder)).toEqual(['vectors.json']);

  await provider.recover('ns');
  expect(
    (await provider.search('ns', [1, 0], 5)).map(({ text }) => text),
  ).toEqual([ferry.text, 'about printer']);
  await provider.settle('ns', pieces('ferry', 'printer', 'pier'));
  expect(readdirSync(folder).sort()).toEqual([
    'vectors.json',
    'vectors.json.damaged',
  ]);
  await provider.addDocuments('ns', [text('pier')]);
  await provider.settle('ns', pieces('ferry', 'printer', 'pier'));
  expect(readdirSync(folder)).toEqual(['vectors.json']);
});

test('keeps the text of documents that still exist, and any that is in no file', async () => {
  const provider = new LanceDBProvider({
    dataDir: makeTempDir('station-vectors-'),
  });
  await provider.createNamespace('ns');
  const only = { ...text('pier'), metadata: { docId: 'pier' } };
  await provider.addDocuments('ns', [text('ferry'), text('printer'), only]);
  await provider.keepOnly('ns', pieces('printer'));
  expect(
    (await provider.search('ns', [1, 0], 5)).map(({ text }) => text),
  ).toEqual(['about printer', 'about pier']);
});

test('knows whether other Stations may use its folder too', () => {
  const home = makeTempDir('station-home-');
  vi.stubEnv('STATION_HOME', home);
  const shared = (dataDir?: string) => new LanceDBProvider({ dataDir }).shared;
  expect(shared()).toBe(false);
  expect(shared(join(home, 'elsewhere'))).toBe(false);
  expect(shared(`${home}-2`)).toBe(true);
  expect(shared(makeTempDir('station-shared-'))).toBe(true);
});

test('a category of a Project is stored, found and removed on every system', async () => {
  const dataDir = makeTempDir('station-vectors-');
  const provider = new LanceDBProvider({ dataDir });
  const [notes, files] = ['project-pier:notes', 'project-pier:project-files'];
  for (const [namespace, docId] of [
    [notes, 'ferry'],
    [files, 'printer'],
  ] as const) {
    expect(await provider.namespaceExists(namespace)).toBe(false);
    await provider.createNamespace(namespace);
    await provider.addDocuments(namespace, [text(docId)]);
  }
  // As the next start of Station finds it.
  const next = new LanceDBProvider({ dataDir });
  const found = async (namespace: string) =>
    (await next.search(namespace, [1, 0], 5)).map(({ text }) => text);
  expect(await found(notes)).toEqual(['about ferry']);
  expect(await found(files)).toEqual(['about printer']);
  await next.deleteNamespace(notes);
  expect(await next.namespaceExists(notes)).toBe(false);
  expect(await found(files)).toEqual(['about printer']);
});

test('only Windows gets another folder name, so nobody else loses an old one', () => {
  const folder = (namespace: string, platform: NodeJS.Platform) =>
    vectorsFolder('data', namespace, platform);
  for (const platform of ['darwin', 'linux'] as const)
    expect(folder('project-pier:notes', platform)).toBe(
      join('data', 'project-pier:notes'),
    );
  expect(folder('project-pier:notes', 'win32')).toBe(
    join('data', 'project-pier%3Anotes'),
  );
  // Documents of the standard category were stored there before, too.
  expect(folder('project-pier', 'win32')).toBe(join('data', 'project-pier'));
});
