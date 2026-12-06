import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The kit's field label is 11px, under the 12px floor. Station lifts it in one
 * shared recipe, so a surface joins that selector list rather than overriding
 * the size locally.
 */
const css = readFileSync(
  join(import.meta.dirname, '..', 'control-recipes.css'),
  'utf8',
);

describe('the shared field-label recipe', () => {
  const rule = css.match(
    /((?:[.\w\s-]*\.field__label,?\s*)+)\{\s*font-size:\s*var\(--k-text-sm\);\s*\}/,
  );

  it('lifts the label to the small text size, not a local pixel size', () => {
    expect(rule).not.toBeNull();
  });

  it.each([
    '.content-stack .field__label',
    '.settings__field .field__label',
    '.engine-sign-in-sheet .field__label',
  ])('includes %s', (selector) => {
    expect(rule?.[1]).toContain(selector);
  });
});
