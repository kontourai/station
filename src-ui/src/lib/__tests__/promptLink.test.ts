import { describe, expect, test } from 'vitest';
import {
  PROMPT_LINK_MAX_LENGTH,
  promptLinkRefusal,
  promptLinkUrl,
  readPromptLink,
  withoutPromptLink,
} from '../promptLink';

/** Characters named by number, so this file holds no invisible text. */
const at = (codePoint: number) => String.fromCodePoint(codePoint);
const RLO = at(0x202e);
const ZWSP = at(0x200b);
const ZWNJ = at(0x200c);
const ZWJ = at(0x200d);
const NBSP = at(0x00a0);
const IDEOGRAPHIC_SPACE = at(0x3000);
const LINE_SEPARATOR = at(0x2028);

const fragment = (prompt: string, rest = '') =>
  `#prompt=${encodeURIComponent(prompt)}${rest}`;
const draft = (prompt: string, cleaned: boolean) => ({
  kind: 'draft',
  draft: { prompt, cleaned },
});

describe('reading a prompt link', () => {
  test('a fragment without the key holds no link', () => {
    expect(readPromptLink('')).toBeNull();
    expect(readPromptLink('#station-message=abc')).toBeNull();
  });

  test('reads the text and the Project', () => {
    expect(readPromptLink('#prompt=Fix%20the%20build&project=api')).toEqual({
      kind: 'draft',
      draft: { prompt: 'Fix the build', cleaned: false, projectSlug: 'api' },
    });
  });

  test('a link cannot name an Agent, a permission mode or a start', () => {
    expect(
      readPromptLink(
        '#prompt=hello&agent=reviewer&approvalMode=full&startWithDefault=true',
      ),
    ).toEqual(draft('hello', false));
  });

  test('keeps line breaks and tabs, and writes every line ending as one', () => {
    expect(
      readPromptLink(fragment(`one\r\n\ttwo\rthree${LINE_SEPARATOR}four`)),
    ).toEqual(draft('one\n\ttwo\nthree\nfour', false));
  });

  test('space around the text is not part of it, and is not a change', () => {
    expect(readPromptLink(fragment('  hello\n\n\n\n\n'))).toEqual(
      draft('hello', false),
    );
  });

  test('removes characters that hide or reorder text, and says so', () => {
    const hidden = [
      RLO,
      at(0x2066), // left-to-right isolate
      ZWSP,
      at(0xe0041), // tag character
      at(0x0007), // control
    ];
    for (const character of hidden)
      expect(
        readPromptLink(fragment(`run${character} tests`)),
        character.codePointAt(0)?.toString(16),
      ).toEqual(draft('run tests', true));
  });

  test('keeps a joiner between letters, which Persian text needs, and inside an emoji', () => {
    const persian = `می${ZWNJ}خواهم`;
    const family = `\u{1F468}${ZWJ}\u{1F469}${ZWJ}\u{1F467}`;
    expect(readPromptLink(fragment(`${persian} ${family}`))).toEqual(
      draft(`${persian} ${family}`, false),
    );
  });

  test('removes a joiner that joins nothing', () => {
    expect(readPromptLink(fragment(ZWNJ))).toEqual({ kind: 'empty' });
    expect(readPromptLink(fragment(`a ${ZWNJ} b${ZWJ}`))).toEqual(
      draft('a  b', true),
    );
  });

  test('shortens gaps that would push the rest of a request out of sight', () => {
    const cases: Array<[string, string]> = [
      ['\n'.repeat(200), '\n\n\n'],
      // The last line keeps its own leading spacing.
      [`\n${NBSP}`.repeat(200), `\n\n\n${NBSP}`],
      [
        `\n${IDEOGRAPHIC_SPACE}\t `.repeat(200),
        `\n\n\n${IDEOGRAPHIC_SPACE}\t `,
      ],
      [`\n${ZWNJ}`.repeat(200), '\n\n\n'],
      [LINE_SEPARATOR.repeat(200), '\n\n\n'],
      [' '.repeat(500), ' '],
      [`${' '.repeat(80)}${ZWNJ}`.repeat(10), ' '],
      [NBSP.repeat(500), ' '],
    ];
    for (const [gap, shortened] of cases)
      expect(
        readPromptLink(fragment(`Fix the typo${gap}then do this`)),
        JSON.stringify(gap.slice(0, 6)),
      ).toEqual(draft(`Fix the typo${shortened}then do this`, true));
  });

  test('leaves ordinary spacing alone: two blank lines and indentation', () => {
    const code = `def a():\n${' '.repeat(8)}return 1\n\n\ndef b():\n\treturn 2`;
    expect(readPromptLink(fragment(code))).toEqual(draft(code, false));
  });

  test('text made only of hidden characters is empty', () => {
    expect(readPromptLink(fragment(`${ZWSP} ${RLO}`))).toEqual({
      kind: 'empty',
    });
    expect(readPromptLink('#prompt=')).toEqual({ kind: 'empty' });
  });

  test('refuses text over the limit instead of cutting it', () => {
    const atLimit = 'a'.repeat(PROMPT_LINK_MAX_LENGTH);
    expect(readPromptLink(`#prompt=${atLimit}`)).toMatchObject({
      kind: 'draft',
    });
    expect(readPromptLink(`#prompt=${atLimit}a`)).toEqual({
      kind: 'too-long',
    });
  });

  test('refuses a huge link at once, whatever it is made of', () => {
    // Spaces and line breaks would all be shortened away: the text is refused
    // for its size before any of that work is done.
    for (const filler of ['+', '%0A', '%20%0A']) {
      const started = performance.now();
      expect(
        readPromptLink(`#prompt=a${filler.repeat(400_000)}b`),
        filler,
      ).toEqual({ kind: 'too-long' });
      expect(performance.now() - started).toBeLessThan(2000);
    }
  });

  test('a Project name that hides characters or is too long is not used, and is reported', () => {
    for (const name of [`api${RLO}gnp`, 'a'.repeat(129), ' api'])
      expect(
        readPromptLink(
          fragment('hello', `&project=${encodeURIComponent(name)}`),
        ),
        name,
      ).toEqual({
        kind: 'draft',
        draft: { prompt: 'hello', cleaned: false, projectUnreadable: true },
      });
  });
});

describe('writing a prompt link', () => {
  test('a link reads back as the draft it was made from', () => {
    const drafts = [
      {
        prompt: 'Why is p95 up?\nCompare with last week & report + plot.',
        projectSlug: 'api',
      },
      { prompt: `می${ZWNJ}خواهم` },
      { prompt: '今週の要約を作って'.repeat(400) },
    ];
    for (const written of drafts) {
      const url = promptLinkUrl('https://station.example', written);
      expect(url?.startsWith('https://station.example/#prompt=')).toBe(true);
      // Nothing of the draft is in the part of the address a server receives.
      expect(new URL(url!).search).toBe('');
      expect(readPromptLink(new URL(url!).hash)).toEqual({
        kind: 'draft',
        draft: { ...written, cleaned: false },
      });
    }
  });

  test('leaves out a Project the draft has not chosen', () => {
    expect(promptLinkUrl('https://station.example', { prompt: ' hi ' })).toBe(
      'https://station.example/#prompt=hi',
    );
  });

  test('an empty or over-long draft is not a link, with the reason', () => {
    expect(promptLinkRefusal('   ')).toBe('Write the request first');
    expect(promptLinkUrl('https://station.example', { prompt: '   ' })).toBe(
      null,
    );
    const long = 'a'.repeat(PROMPT_LINK_MAX_LENGTH + 1);
    expect(promptLinkRefusal(long)).toBe('Too long for a link');
    expect(promptLinkUrl('https://station.example', { prompt: long })).toBe(
      null,
    );
    expect(promptLinkRefusal('ok')).toBeUndefined();
  });
});

describe('taking a link out of the address', () => {
  test('removes only the link, keeping anything else in the fragment', () => {
    expect(withoutPromptLink('#prompt=hello&project=api')).toBe('');
    expect(withoutPromptLink('#prompt=hello&station-message=m1')).toBe(
      '#station-message=m1',
    );
    expect(withoutPromptLink('#station-message=m1')).toBe(
      '#station-message=m1',
    );
  });
});
