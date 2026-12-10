import { describe, expect, test } from 'vitest';
import { HTML_REPLY_LIMITS, isHtmlReplyChoices } from '../html-reply.js';

describe('HTML reply choice declaration', () => {
  const choice = { id: 'layout-a', label: '日本語', summary: 'A side panel' };

  test('accepts plain localized text and optional summaries', () => {
    expect(isHtmlReplyChoices([choice, { id: 'b', label: 'B' }])).toBe(true);
  });

  test.each([
    ['duplicate ID', [choice, { ...choice, label: 'Different' }]],
    ['unexpected data', [{ ...choice, message: 'Send this' }]],
    ['invalid ID', [{ ...choice, id: 'bad id' }]],
    ['empty label', [{ ...choice, label: ' ' }]],
    ['direction control', [{ ...choice, label: 'A\u202eB' }]],
    ['UTF-8 byte limit', [{ ...choice, label: 'é'.repeat(61) }]],
    [
      'count limit',
      Array.from({ length: HTML_REPLY_LIMITS.choices + 1 }, (_, id) => ({
        ...choice,
        id: String(id),
      })),
    ],
    [
      'serialized byte limit',
      Array.from({ length: HTML_REPLY_LIMITS.choices }, (_, id) => ({
        ...choice,
        id: String(id),
        summary: 'é'.repeat(160),
      })),
    ],
  ])('refuses %s', (_name, choices) => {
    expect(isHtmlReplyChoices(choices)).toBe(false);
  });
});
