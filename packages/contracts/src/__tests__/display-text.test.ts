/**
 * #3417: untrusted text reads the same on every approval and label surface.
 * One matrix pins `displayText` and the bounded `sanitizeUntrustedDisplayText`
 * over it, so the two can no longer disagree.
 */
import { describe, expect, test } from 'vitest';
import { displayText, truncateDisplay } from '../display-text.js';
import {
  sanitizeRefusalDeviceName,
  sanitizeUntrustedDisplayText,
} from '../orchestration.js';

const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';

const MATRIX: ReadonlyArray<[label: string, raw: string, shown: string]> = [
  [
    'keeps the ZWJ inside an emoji sequence',
    `${FAMILY} family`,
    `${FAMILY} family`,
  ],
  [
    'keeps ZWNJ, which scripts need',
    '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645',
    '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645',
  ],
  [
    'removes a joiner at the edge of a word, where it joins nothing',
    '\u200Dops\u200D \u200C x',
    'ops x',
  ],
  [
    'turns a C1 control into a space, so words do not merge',
    'a\u0085rm',
    'a rm',
  ],
  ['turns C0 controls and DEL into spaces', 'rm\u0007-rf\u007F/', 'rm -rf /'],
  [
    'turns a terminal escape into a space and keeps its visible tail',
    '\u001b[31mRED\u001b[0m',
    '[31mRED [0m',
  ],
  [
    'removes bidi overrides and isolates without merging words',
    '\u202Edliub eht xiF\u202C \u2066ops\u2069',
    'dliub eht xiF ops',
  ],
  [
    'removes zero-width and invisible characters',
    'r\u200Bm\u2060 \uFEFF-rf\u00AD',
    'rm -rf',
  ],
  [
    'removes shorthand and musical format controls a renderer may not draw',
    'ad\u{1D173}min \u{1BCA0}root\u{1D17A}',
    'admin root',
  ],
  [
    'removes interlinear annotation marks and Arabic format signs',
    'a\uFFF9b\uFFFAc\uFFFBd \u0600e\u070Ff',
    'abcd ef',
  ],
  ['keeps VS16 after an emoji', '\u2764\uFE0F ok', '\u2764\uFE0F ok'],
  ['removes a stray variation selector', 'a\uFE0Fb', 'ab'],
  ['joins line breaks onto one line', 'one\r\ntwo\u2028three', 'one two three'],
  ['is empty when nothing visible remains', '\u200B\u2067\u2069 \t', ''],
];

describe('the one display form of untrusted text', () => {
  test.each(MATRIX)('displayText %s', (_label, raw, shown) => {
    expect(displayText(raw)).toBe(shown);
  });

  test.each(MATRIX)('sanitizeUntrustedDisplayText %s', (_label, raw, shown) => {
    expect(sanitizeUntrustedDisplayText(raw, 256)).toBe(shown);
  });

  test('bounds by code point, never splitting an emoji into a lone surrogate', () => {
    const shown = sanitizeUntrustedDisplayText(`ab${FAMILY}`, 3);
    expect(shown).toBe('ab\u{1F468}');
    // No lone surrogate (general category Cs) is left behind.
    expect(/\p{Cs}/u.test(shown)).toBe(false);
    expect(truncateDisplay(`ab${FAMILY}`, 3)).toBe('ab…');
  });

  test('a device name keeps its emoji whole and its words apart', () => {
    expect(sanitizeRefusalDeviceName(`${FAMILY}\u0085phone`)).toBe(
      `${FAMILY} phone`,
    );
  });
});
