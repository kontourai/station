import { describe, expect, test } from 'vitest';
import {
  detectComposerTrigger,
  MAX_TRIGGER_TOKEN_LENGTH,
} from '../composerTrigger';

/** The caret is where `|` is; it is removed from the text. */
function at(marked: string) {
  const cursor = marked.indexOf('|');
  const text = marked.replace('|', '');
  return detectComposerTrigger(text, cursor);
}

describe('detectComposerTrigger', () => {
  test('detects each trigger kind with its query and replaceable range', () => {
    expect(at('/comp|')).toEqual({
      kind: 'slash',
      query: 'comp',
      range: { start: 0, end: 5 },
      atMessageStart: true,
    });
    expect(at('ask @src/com|')).toEqual({
      kind: 'mention',
      query: 'src/com',
      range: { start: 4, end: 12 },
      atMessageStart: false,
    });
    expect(at('see #12|')).toEqual({
      kind: 'pr',
      query: '12',
      range: { start: 4, end: 7 },
      atMessageStart: false,
    });
    expect(at('@|')).toMatchObject({ kind: 'mention', query: '' });
  });

  test('follows the caret mid-message, not only at the end of the draft', () => {
    expect(at('please review @Chat| before merging')).toEqual({
      kind: 'mention',
      query: 'Chat',
      range: { start: 14, end: 19 },
      atMessageStart: false,
    });
    // The query is what precedes the caret inside the word.
    expect(at('/rev|iew this change')).toMatchObject({
      kind: 'slash',
      query: 'rev',
      range: { start: 0, end: 4 },
    });
    expect(at('line one\n@fi|')).toMatchObject({
      kind: 'mention',
      query: 'fi',
      range: { start: 9, end: 12 },
    });
  });

  test('reports a slash later in the message as not at the start, for callers to gate', () => {
    expect(at('then /compact|')).toEqual({
      kind: 'slash',
      query: 'compact',
      range: { start: 5, end: 13 },
      atMessageStart: false,
    });
    expect(at(' /help|')).toMatchObject({ atMessageStart: false });
  });

  test('accepts opening punctuation before a mention or reference, not before a command', () => {
    expect(at('(@src|')).toMatchObject({
      kind: 'mention',
      query: 'src',
      range: { start: 1, end: 5 },
    });
    expect(at('fixes "#42|')).toMatchObject({
      kind: 'pr',
      query: '42',
      range: { start: 7, end: 10 },
    });
    expect(at('("/help|')).toBeNull();
    expect(at('(|')).toBeNull();
  });

  test('ignores triggers inside ordinary words, paths and repeated markers', () => {
    expect(at('email@example.com|')).toBeNull();
    expect(at('see src/components|')).toBeNull();
    expect(at('/usr/bin|')).toBeNull();
    expect(at('@a@b|')).toBeNull();
    expect(at('## Heading|')).toBeNull();
    expect(at('done, ok|')).toBeNull();
    // Punctuation that is not an opener does not start a trigger either.
    expect(at('done,@x|')).toBeNull();
  });

  test('closes once the caret leaves the trigger word', () => {
    expect(at('@src |')).toBeNull();
    expect(at('|@src')).toBeNull();
    expect(at('# |')).toBeNull();
  });

  test('picks the trigger the caret is in when a message holds several', () => {
    const text = '/plan with @alpha and #7';
    expect(detectComposerTrigger(text, 5)).toMatchObject({
      kind: 'slash',
      query: 'plan',
    });
    expect(detectComposerTrigger(text, 17)).toMatchObject({
      kind: 'mention',
      query: 'alpha',
      range: { start: 11, end: 17 },
    });
    expect(detectComposerTrigger(text, text.length)).toMatchObject({
      kind: 'pr',
      query: '7',
    });
    expect(detectComposerTrigger(text, 9)).toBeNull();
  });

  test('stays bounded on long pasted text', () => {
    const pasted = 'x'.repeat(200_000);
    expect(detectComposerTrigger(`@${pasted}`, pasted.length + 1)).toBeNull();
    const longQuery = 'a'.repeat(MAX_TRIGGER_TOKEN_LENGTH);
    expect(detectComposerTrigger(`@${longQuery}`, longQuery.length + 1)).toBe(
      null,
    );
    const fitting = 'a'.repeat(MAX_TRIGGER_TOKEN_LENGTH - 1);
    expect(
      detectComposerTrigger(`@${fitting}`, fitting.length + 1),
    ).toMatchObject({ query: fitting });
    // A trigger typed after a huge paste still opens.
    const afterPaste = `${pasted}\n@do`;
    expect(detectComposerTrigger(afterPaste, afterPaste.length)).toMatchObject({
      kind: 'mention',
      query: 'do',
    });
  });

  test('is IME-safe: composed characters form the query and full-width marks are text', () => {
    expect(at('@日本語|')).toMatchObject({ kind: 'mention', query: '日本語' });
    expect(at('こんにちは @ファイル|')).toMatchObject({
      kind: 'mention',
      query: 'ファイル',
      range: { start: 6, end: 11 },
    });
    // A full-width space ends a word like any other whitespace.
    expect(at('@src　|')).toBeNull();
    expect(at('＠ファイル|')).toBeNull();
    expect(at('／コマンド|')).toBeNull();
    expect(at('＃12|')).toBeNull();
  });

  test('returns nothing for a selection or an out-of-range caret', () => {
    expect(detectComposerTrigger('@src', 1, 4)).toBeNull();
    expect(detectComposerTrigger('@src', 0)).toBeNull();
    expect(detectComposerTrigger('@src', 9)).toBeNull();
    expect(detectComposerTrigger('', 0)).toBeNull();
    expect(detectComposerTrigger('@src', Number.NaN)).toBeNull();
  });
});
