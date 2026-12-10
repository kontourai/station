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

describe('a side chat entry in History', () => {
  it('takes a line of its own, so two entries cannot share a line or overlap', () => {
    const [rule] = ruleBodies('.session-item__side-chat');
    expect(rule, 'missing .session-item__side-chat rule').toBeDefined();
    expect(rule).toMatch(/flex:\s*1\s+1\s+100%/);
  });

  it('gives its Delete the shared touch floor, with no negative margin to let a neighbour overlap it', () => {
    const [target] = ruleBodies(
      '.session-item__side-chat .session-item__action-btn',
    );
    expect(target, 'no rule for the Delete target').toBeDefined();
    // The floor is the token the mobile block sets to 44px, not a page-local
    // media query of this entry's own.
    expect(target).toMatch(/min-width:\s*var\(--touch-target-min/);
    expect(target).toMatch(/min-height:\s*var\(--touch-target-min/);
    // A negative margin makes the 44 px target count for less in the line,
    // which is how a neighbour's target came to overlap it.
    expect(target).not.toMatch(/margin[^:]*:\s*[^;]*-\d/);
  });
});
