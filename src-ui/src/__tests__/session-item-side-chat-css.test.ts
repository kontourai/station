/**
 * @vitest-environment node
 *
 * A side chat's entry under its chat in History (#5865). The geometry that
 * keeps two entries' Delete targets from overlapping on a phone is authored in
 * the stylesheet, and jsdom does not lay it out: these are CSS-shaped
 * assertions, with the live measurement of the boxes at 390 px in the pull
 * request's evidence.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(__dirname, '..', 'index.css'), 'utf-8');

/** The declarations of every rule whose selector is exactly `selector`. */
function ruleBodies(selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [
    ...css.matchAll(
      new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g'),
    ),
  ].map((match) => match[1] ?? '');
}

/** The text of the first \`@media (pointer: coarse)\` block that holds \`selector\`. */
function coarseBlock(selector: string): string {
  const start = css.indexOf('@media (pointer: coarse) {');
  let from = start;
  while (from >= 0) {
    // The block ends where its braces balance.
    let depth = 0;
    let end = from;
    for (let index = css.indexOf('{', from); index < css.length; index += 1) {
      if (css[index] === '{') depth += 1;
      if (css[index] === '}') depth -= 1;
      if (depth === 0) {
        end = index;
        break;
      }
    }
    const block = css.slice(from, end + 1);
    if (block.includes(selector)) return block;
    from = css.indexOf('@media (pointer: coarse) {', end);
  }
  return '';
}

describe('a side chat entry in History', () => {
  it('takes a line of its own, so two entries cannot share a line or overlap', () => {
    const [rule] = ruleBodies('.session-item__side-chat');
    expect(rule, 'missing .session-item__side-chat rule').toBeDefined();
    expect(rule).toMatch(/flex:\s*1\s+1\s+100%/);
  });

  it('gives its Delete a 44 px target on a touch screen with no negative margin to let a neighbour overlap it', () => {
    const block = coarseBlock(
      '.session-item__side-chat .session-item__action-btn',
    );
    expect(block, 'no (pointer: coarse) rule for the Delete target').not.toBe(
      '',
    );
    const [target] = [
      ...block.matchAll(
        /\.session-item__side-chat\s+\.session-item__action-btn\s*\{([^}]*)\}/g,
      ),
    ].map((match) => match[1] ?? '');
    expect(target).toMatch(/min-width:\s*44px/);
    expect(target).toMatch(/min-height:\s*44px/);
    // A negative margin makes the 44 px target count for less in the line,
    // which is how a neighbour's target came to overlap it.
    expect(target).not.toMatch(/margin[^:]*:\s*[^;]*-\d/);
  });
});
