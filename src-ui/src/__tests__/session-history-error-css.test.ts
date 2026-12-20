/**
 * @vitest-environment node
 *
 * archive#3427. CSS-shaped assertions for the chat dock's boxed notice
 * (`.session-history-error`: the missing session record and the dock's
 * recovery status rows), for the same reason `mobile-chrome-safety.test.ts`'s
 * are: the wrap/clamp policy is authored in the stylesheet, and jsdom does
 * not lay it out. The failed history read no longer uses this box: it reports
 * through `ErrorState`, pinned in `ChatDockBody.historyFailureNotice.test.tsx`
 * and measured in `ChatDockFailureStack.geometry.test.tsx`.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const UI_SRC = join(__dirname, '..');

function read(relativePath: string): string {
  return readFileSync(join(UI_SRC, relativePath), 'utf-8');
}

function ruleBodies(css: string, selector: string): string[] {
  const bodies: string[] = [];
  const pattern = new RegExp(
    `${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`,
    'g',
  );
  for (const match of css.matchAll(pattern)) bodies.push(match[1]);
  return bodies;
}

describe('the chat dock boxed notice (station#3427)', () => {
  it('wraps and clamps the recorded reason instead of widening the pane (the #3203 policy)', () => {
    const css = read('index.css');
    const [rule] = ruleBodies(css, '.session-history-error__detail');
    expect(
      rule,
      'missing .session-history-error__detail rule — the span holding the recorded detail',
    ).toBeDefined();
    // An unbreakable token (ECONNREFUSED host:8443, a long path) must break
    // inside the notice rather than scroll the document sideways.
    expect(rule).toMatch(/overflow-wrap:\s*anywhere/);
    // Bounded height + scroll, not -webkit-line-clamp: the dock renders this
    // directly above the composer, so an unbounded reason must not push the
    // composer off a 390x844 screen, and the whole recorded cause must stay
    // reachable rather than hidden.
    // Pin the VALUE, not just the property's
    // presence — an injection widening `max-height: 5.6em` to `560em` (the
    // rule still present, `overflow-y: auto` still present) passed every
    // prior assertion here while the notice grew to 2548px and pushed the
    // composer to y=2598 on an 844px viewport, the exact harm this rule
    // exists to prevent. Four lines at `line-height: 1.4`.
    expect(rule).toMatch(/line-height:\s*1\.4\b/);
    expect(rule).toMatch(/max-height:\s*5\.6em\b/);
    expect(rule).toMatch(/overflow-y:\s*auto/);
  });

  it('the failed history read is not a hand-rolled alert with its own button', () => {
    const css = read('index.css');
    const body = read('components/conversation/ConversationBody.tsx');

    // The failed read's Retry belongs to `ErrorState`. A bespoke button in
    // this box matched `button:hover` on specificity and lost on source
    // order, so hover never took effect.
    expect(css).not.toMatch(/\.session-history-error\s*>?\s*button\s*\{/);
    expect(body).not.toContain('session-history-error__retry');
  });
});
