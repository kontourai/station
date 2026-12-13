import { expect, test } from 'vitest';
import {
  formatMatchNumber,
  normalizeMatchNumberEntry,
} from '../pairing-copy.js';

test('formats for eyes and ears', () => {
  expect(formatMatchNumber('482913')).toEqual({
    visual: '482 913',
    spoken: '4 8 2, 9 1 3',
  });
  expect(formatMatchNumber('007120')).toEqual({
    visual: '007 120',
    spoken: '0 0 7, 1 2 0',
  });
});

test('normalises entry without dropping excess digits', () => {
  for (const value of [
    '482 913',
    '482\u00A0913',
    '482\u2009913',
    '482-913',
    '４８２９１３',
  ])
    expect(normalizeMatchNumberEntry(value)).toBe('482913');
  expect(normalizeMatchNumberEntry('482 9137')).toBe('4829137');
});
