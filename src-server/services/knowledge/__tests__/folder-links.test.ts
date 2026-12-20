import type { KitRecord } from '@kontourai/station-contracts/knowledge-store';
import { expect, test } from 'vitest';
import { folderLinks } from '../folder-links.js';

function links(records: KitRecord[], complete: boolean) {
  return [...folderLinks(records, complete)];
}

function note(id: string, title: string, body = ''): KitRecord {
  return {
    id,
    title,
    body,
    type: 'raw',
    category: 'notes',
    provenance: { agent: 'markdown-folder', note: title },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

test('maps relative Markdown paths and wiki aliases to record IDs, once per link kind', () => {
  const records = [
    note(
      'a',
      'plans/Index.markdown',
      [
        '[[Road map]] and [[project/Road map#Milestones|Timeline]]',
        '[details](../project/Road%20map.md#Milestones)',
        String.raw`[again](../project/Road\ map.md)`,
        '[[./Next]] [next](./Next.markdown) [[../Summary]]',
      ].join('\n'),
    ),
    note('b', 'project/Road map.md'),
    note('c', 'plans/Next.markdown'),
    note('d', 'Summary.md'),
  ];
  expect(links(records, true)).toEqual([
    { source: 'a', target: 'b', kind: 'wikilink' },
    { source: 'a', target: 'b', kind: 'markdown' },
    { source: 'a', target: 'c', kind: 'wikilink' },
    { source: 'a', target: 'c', kind: 'markdown' },
    { source: 'a', target: 'd', kind: 'wikilink' },
  ]);
});

test('requires complete and unambiguous results for bare wiki names', () => {
  const records = [
    note('a', 'Index.md', '[[Note]] [[other/Next#start|Read]]'),
    note('b', 'Note.md'),
    note('c', 'other/Next.md'),
  ];
  const qualified = { source: 'a', target: 'c', kind: 'wikilink' };
  expect(links(records, false)).toEqual([qualified]);
  expect(links(records, true)).toEqual([
    { source: 'a', target: 'b', kind: 'wikilink' },
    qualified,
  ]);
  expect(links([...records, note('d', 'other/Note.md')], true)).toEqual([
    qualified,
  ]);
  expect(links([...records, note('d', 'other/Next.markdown')], true)).toEqual([
    { source: 'a', target: 'b', kind: 'wikilink' },
  ]);
});

test('ignores external, escaping, unresolved, self, image and escaped links', () => {
  const body = [
    '[[Index]] [[Missing]] [[../Note]] [[/Note]] [[https://example.org/Note]]',
    '[url](https://example.org/Note.md) [absolute](/Note.md) [network](//Note.md)',
    '[traversal](../Note.md) [encoded](%2e%2e%2fNote.md) [bad](%ZZ.md)',
    String.raw`\[[Note]] \[literal](Note.md) ![image](Note.md) [windows](..\Note.md)`,
  ].join('\n');
  expect(
    links([note('a', 'Index.md', body), note('b', 'Note.md')], true),
  ).toEqual([]);
});

test('skips text sources, indented code, inline code and variable-length code fences', () => {
  const body = [
    '    [[Note]]',
    '\t[link](Note.md)',
    '`[[Note]]` `` ` [link](Note.md) ``',
    '````md',
    '```',
    '[[Note]]',
    '````',
    '  ~~~',
    '[link](Note.md)',
    '~~~',
    '> ```md',
    '> [[Note]]',
    '> ```',
    '[[Real]]',
    '```',
    '[[Note]]',
  ].join('\r\n');
  expect(
    links(
      [
        note('a', 'Index.md', body),
        note('b', 'Note.md'),
        note('c', 'Real.md'),
        note('d', 'Log.txt', '[[Note]] [link](Note.md)'),
      ],
      true,
    ),
  ).toEqual([{ source: 'a', target: 'c', kind: 'wikilink' }]);
});

test('recovers a real link after a long malformed bracket run', () => {
  expect(
    links(
      [
        note('a', 'Index.md', `${'['.repeat(60000)}[[Note]]`),
        note('b', 'Note.md'),
      ],
      true,
    ),
  ).toEqual([{ source: 'a', target: 'b', kind: 'wikilink' }]);
});

test('resolves escaped spaces on partial scans and requires exact filenames for Markdown links', () => {
  const records = [
    note(
      'a',
      'plans/Index.md',
      String.raw`[next](Next\ steps.md) [unknown](draft.v2) [other](Note.md)`,
    ),
    note('b', 'plans/Next steps.md'),
    note('c', 'plans/draft.v2.md'),
    note('d', 'Note.md'),
  ];
  expect(links(records, false)).toEqual([
    { source: 'a', target: 'b', kind: 'markdown' },
  ]);
});
