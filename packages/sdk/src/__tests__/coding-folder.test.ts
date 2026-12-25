import { afterEach, expect, test, vi } from 'vitest';
import {
  type CodingFileEntry,
  fetchCodingFolder,
  searchCodingFiles,
} from '../query-domains/chatRuntimeCoding';

const location = { projectSlug: 'example', workingDir: '/repo' };
const read = (folder: string, limit?: number) =>
  fetchCodingFolder(location, folder, 'https://station.test', limit);
const file = (path: string): CodingFileEntry => ({
  name: path.slice(path.lastIndexOf('/') + 1),
  path,
  type: 'file',
});
const folder = (
  path: string,
  children: CodingFileEntry[] = [],
): CodingFileEntry => ({ ...file(path), type: 'directory', children });

/** Answers each read in turn and records the bounds it asked for. */
function answer(...bodies: object[]) {
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL | Request) => {
      const query = new URL(String(url instanceof Request ? url.url : url))
        .searchParams;
      asked.push(
        [query.get('path'), query.get('depth'), query.get('maxEntries')].join(
          ' ',
        ),
      );
      return Response.json({ success: true, ...bodies[asked.length - 1] });
    }),
  );
  return asked;
}

afterEach(() => vi.unstubAllGlobals());

test('one folder keeps its count, and its paths start at the workspace', async () => {
  const asked = answer({
    data: [file('a.svg')],
    total: 12_480,
    truncated: true,
  });
  await expect(read('assets/tiles')).resolves.toEqual({
    entries: [{ ...file('a.svg'), path: 'assets/tiles/a.svg' }],
    truncated: true,
    total: 12_480,
  });
  await read('assets/tiles', 10_000).catch(() => undefined);
  expect(asked).toEqual([
    '/repo/assets/tiles 0 5000',
    '/repo/assets/tiles 0 10000',
  ]);
});

test('an older Station that stopped at its limit is asked for the top folder alone', async () => {
  // One huge folder in front of small ones: the rest never made the answer.
  const tiles = Array.from({ length: 499 }, (_, at) =>
    file(`assets/tile-${at}.svg`),
  );
  const asked = answer(
    { data: [folder('assets', tiles)] },
    { data: [folder('assets'), folder('src'), file('README.md')] },
  );
  await expect(read('')).resolves.toEqual({
    entries: [
      { ...folder('assets'), contents: 'not-loaded' },
      { ...folder('src'), contents: 'not-loaded' },
      file('README.md'),
    ],
    truncated: false,
  });
  expect(asked).toEqual(['/repo  ', '/repo 0 5000']);
});

test('an older Station never passes off a folder it did not open as empty', async () => {
  answer({ data: [folder('src', [folder('src/deep'), file('src/a.ts')])] });
  const { entries } = await read('');
  expect(entries[0]).not.toHaveProperty('contents');
  expect(entries[0]!.children![0]).toMatchObject({ contents: 'not-loaded' });
});

test('an older Station whose folder reaches the limit may hold more', async () => {
  answer({
    data: Array.from({ length: 5_000 }, (_, at) => file(`tile-${at}.svg`)),
  });
  const { truncated, total } = await read('tiles');
  expect(truncated).toBe(true);
  expect(total).toBeUndefined();
});

test('a filter keeps only what was typed, whatever an older Station adds', async () => {
  answer({
    data: [file('.env'), file('.agents/envoy.md'), file('src/.env.local')],
    scanTruncated: true,
  });
  const found = await searchCodingFiles(
    location,
    '.ENV',
    'https://station.test',
  );
  expect(found.entries.map(({ path }) => path)).toEqual([
    '.env',
    'src/.env.local',
  ]);
  expect(found.truncated).toBe(true);
});
