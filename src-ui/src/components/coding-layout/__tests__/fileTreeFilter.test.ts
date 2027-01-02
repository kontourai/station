import type { CodingFileEntry } from '@kontourai/station-sdk';
import { describe, expect, test } from 'vitest';
import { listedMatches, treeOfMatches } from '../fileTreeFilter';

const tree: CodingFileEntry[] = [
  {
    name: 'src',
    path: 'src',
    type: 'directory',
    children: [
      { name: 'app.ts', path: 'src/app.ts', type: 'file' },
      {
        name: 'components',
        path: 'src/components',
        type: 'directory',
        children: [
          {
            name: 'Button.tsx',
            path: 'src/components/Button.tsx',
            type: 'file',
          },
        ],
      },
    ],
  },
  { name: 'README.md', path: 'README.md', type: 'file' },
];

describe('listedMatches', () => {
  test('finds by name at any depth, in any case, folders included', () => {
    const paths = (query: string) =>
      listedMatches(tree, query).map(({ path }) => path);
    expect(paths('button')).toEqual(['src/components/Button.tsx']);
    expect(paths('README')).toEqual(['README.md']);
    expect(paths('components')).toEqual(['src/components']);
    expect(paths('src/app')).toEqual(['src/app.ts']);
    expect(paths('zzz-nope')).toEqual([]);
  });
});

describe('treeOfMatches', () => {
  test('puts each found file under its folders, and leaves a found folder to be read', () => {
    const { tree: out, expanded } = treeOfMatches([
      { name: 'tides.ts', path: 'src/api/tides.ts', type: 'file' },
      { name: 'tide-tables', path: 'data/tide-tables', type: 'directory' },
      { name: 'src', path: 'src', type: 'directory' },
      { name: 'tide.md', path: 'tide.md', type: 'file' },
    ]);
    expect(out.map(({ path }) => path)).toEqual(['data', 'src', 'tide.md']);
    expect(out[0].children).toMatchObject([
      { path: 'data/tide-tables', contents: 'not-loaded' },
    ]);
    // Found itself, but it shows the match inside it.
    expect(out[1]).not.toHaveProperty('contents');
    expect(out[1].children?.[0].children?.[0].path).toBe('src/api/tides.ts');
    expect(expanded).toEqual(new Set(['data', 'src', 'src/api']));
  });

  test('orders names numerically and keeps tied paths in match order', () => {
    const names = ['file10', 'filé2', 'File2', 'file2', 'file02'];
    const { tree: out } = treeOfMatches(
      names.map((name) => ({ name, path: name, type: 'file' })),
    );
    expect(out.map(({ name }) => name)).toEqual([
      'file2',
      'file02',
      'File2',
      'filé2',
      'file10',
    ]);
  });

  test('a match both listed and found by the search stands once', () => {
    const env = { name: '.env', path: '.env', type: 'file' as const };
    expect(treeOfMatches([env, { ...env }]).tree).toEqual([env]);
  });
});
