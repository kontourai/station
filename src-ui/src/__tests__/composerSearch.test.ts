import { describe, expect, test } from 'vitest';
import {
  matchField,
  rankSearchResults,
  SEARCH_TIER,
  type SearchField,
} from '../components/AutocompleteSelector';

interface Row {
  name: string;
  aliases?: string[];
  description?: string;
}

const fields = (row: Row): SearchField[] => [
  { text: row.name, kind: 'name' },
  ...(row.aliases ?? []).map((alias) => ({
    text: alias,
    kind: 'alias' as const,
  })),
  { text: row.description, kind: 'description' },
];

const names = (rows: Row[]) => rows.map((row) => row.name);

describe('rankSearchResults', () => {
  test('orders exact, prefix, word boundary, contains, fuzzy, then description matches', () => {
    const rows: Row[] = [
      { name: 'describe', description: 'Explain the plan in detail' },
      { name: 'xplxaxn' },
      { name: 'replan' },
      { name: 'deep-plan' },
      { name: 'planner' },
      { name: 'plan' },
      { name: 'unrelated', description: 'Nothing to see' },
    ];
    expect(names(rankSearchResults(rows, 'plan', fields))).toEqual([
      'plan',
      'planner',
      'deep-plan',
      'replan',
      'describe',
    ]);
    expect(names(rankSearchResults(rows, 'pln', fields))).toEqual([
      'plan',
      'planner',
      'deep-plan',
    ]);
  });

  test('ranks an alias match as a name match, above any description', () => {
    const rows: Row[] = [
      { name: 'help', description: 'Resume reading the help' },
      { name: 'resume', aliases: ['chat'] },
    ];
    expect(names(rankSearchResults(rows, 'chat', fields))).toEqual(['resume']);
    expect(names(rankSearchResults(rows, 'resume', fields))).toEqual([
      'resume',
      'help',
    ]);
  });

  test('breaks ties by match position, then length, then label, then input order', () => {
    const rows: Row[] = [
      { name: 'zeta-compact' },
      { name: 'compact-long' },
      { name: 'alpha-compact' },
      { name: 'compact' },
      { name: 'compacts' },
    ];
    expect(names(rankSearchResults(rows, 'comp', fields))).toEqual([
      'compact',
      'compacts',
      'compact-long',
      'zeta-compact',
      'alpha-compact',
    ]);
    const duplicates: Row[] = [
      { name: 'same', description: 'first' },
      { name: 'same', description: 'second' },
    ];
    expect(
      rankSearchResults(duplicates, 'same', fields).map(
        (row) => row.description,
      ),
    ).toEqual(['first', 'second']);
  });

  test('is deterministic for any input order with distinct labels', () => {
    const rows: Row[] = [
      { name: 'model' },
      { name: 'mcp' },
      { name: 'commands', description: 'List the commands' },
      { name: 'compact' },
      { name: 'my-compact-mode' },
    ];
    const forward = names(rankSearchResults(rows, 'c', fields));
    const reversed = names(rankSearchResults([...rows].reverse(), 'c', fields));
    expect(reversed).toEqual(forward);
    expect(forward.slice(0, 2)).toEqual(['compact', 'commands']);
  });

  test('keeps input order for an empty or blank query', () => {
    const rows: Row[] = [{ name: 'b' }, { name: 'a' }];
    expect(names(rankSearchResults(rows, '', fields))).toEqual(['b', 'a']);
    expect(names(rankSearchResults(rows, '   ', fields))).toEqual(['b', 'a']);
  });

  test('matches case-insensitively and finds camelCase and path words', () => {
    const files: Row[] = [
      { name: 'useChatInput.ts' },
      { name: 'ChatInputArea.tsx' },
      { name: 'chat-input.css' },
    ];
    // All three start a word with `input`; the earlier word wins.
    expect(names(rankSearchResults(files, 'input', fields))).toEqual([
      'ChatInputArea.tsx',
      'chat-input.css',
      'useChatInput.ts',
    ]);
    expect(names(rankSearchResults(files, 'CIA', fields))).toEqual([
      'ChatInputArea.tsx',
    ]);
  });
});

describe('matchField', () => {
  test('does not fuzzy match single characters, mid-word starts or opted-out fields', () => {
    expect(matchField({ text: 'alpha', kind: 'name' }, 'x')).toBeNull();
    // `lp` appears in order but starts mid-word.
    expect(matchField({ text: 'alpha', kind: 'name' }, 'lh')).toBeNull();
    expect(
      matchField({ text: 'gpt-4o', kind: 'name', fuzzy: false }, 'g4'),
    ).toBeNull();
    expect(matchField({ text: 'gpt-4o', kind: 'name' }, 'g4')).toEqual({
      tier: SEARCH_TIER.fuzzy,
      position: 5,
      length: 6,
    });
  });

  test('matches descriptions at word starts, and inside words for 3+ characters', () => {
    const field: SearchField = {
      text: 'Summarize a topic',
      kind: 'description',
    };
    expect(matchField(field, 'top')?.tier).toBe(SEARCH_TIER.description);
    expect(matchField(field, 'opic')?.tier).toBe(
      SEARCH_TIER.descriptionContains,
    );
    expect(matchField(field, 'op')).toBeNull();
    // Descriptions never match out-of-order or scattered characters.
    expect(matchField(field, 'stp')).toBeNull();
  });

  test('ignores empty text and empty needles', () => {
    expect(matchField({ text: undefined, kind: 'name' }, 'a')).toBeNull();
    expect(matchField({ text: 'a', kind: 'name' }, '')).toBeNull();
  });
});
