/** @vitest-environment jsdom */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

const css = [
  'index.css',
  'components/inbox-row/InboxRow.css',
  'components/chat-dock/ChatInboxHoverCard.css',
  'components/status/StatusGlyph.css',
  'components/chat-dock/SessionContextChip.css',
  'components/status/live-status.css',
  'components/needs/needs.css',
  'components/notifications/inboxPresentation.css',
  'workspace-panes/agents/ChildWorkRow.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, '..', path)))
  .join('\n');

/** What needs the person, wherever it is said. */
const NEEDS_YOU = `
  <div class="inbox-row__status" data-tone="attention"><span id="row" class="inbox-row__status-glyph">!</span></div>
  <span id="slim" class="inbox-row__slim-status" data-tone="attention">!</span>
  <span class="inbox-row__flag"><span id="flag" class="inbox-row__flag-glyph">!</span></span>
  <span class="chat-dock-inbox-hover-card__status-word" data-tone="attention"><span id="hover" class="inbox-row__status-glyph">!</span></span>
  <span class="chat-status-pill" data-tone="attention"><span id="pill" class="live-status-glyph" data-kind="needs-you">!</span></span>
  <span id="glyph" class="status-glyph status-glyph--attention">!</span>
  <span id="home" class="need-row__mark" data-kind="waiting">!</span>
  <div class="needs-list"><span id="list" class="need-row__mark" data-kind="interrupted">!</span></div>
  <span id="inbox" class="inbox-mark inbox-mark--attention">!</span>`;
/** A run that is quiet, or a reply that was cut off: nobody has to act. */
const NOBODY_ACTS = `
  <div class="inbox-row__status" data-tone="caution">
    <span id="quiet-sign" class="inbox-row__status-glyph">!</span>
    <span id="quiet-word" class="inbox-row__word">Quiet</span>
  </div>
  <span id="quiet-slim" class="inbox-row__slim-status" data-tone="caution">Quiet</span>
  <span id="quiet-hover" class="chat-dock-inbox-hover-card__status-word" data-tone="caution">Quiet</span>`;

// Amber says "this needs you" and nothing else, in every colour theme: a green
// accent once made it read like "Working".
test.each(['light', 'dark'])(
  'what needs the person is amber, and a quiet run neutral, in the %s theme with a green accent',
  async (theme) => {
    assertNoImportsSurvive(css);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><html data-theme="${theme}"><style>${css}</style>
        <body style="--st-accent: rgb(0, 128, 0); --accent-primary: rgb(0, 128, 0)">
          <span id="amber" style="color: var(--st-warning)">kit</span>
          <span id="neutral" style="color: var(--k-text-muted)">kit</span>
          <div id="needs-you">${NEEDS_YOU}</div>
          <div id="nobody-acts">${NOBODY_ACTS}</div>
          <span id="child" class="child-work-row__status" data-status="cut-off">Cut off</span>
        </body></html>`);
      const seen = await page.evaluate(() => {
        const colour = (node: Element | null) =>
          getComputedStyle(node as Element).color;
        const within = (id: string) =>
          Object.fromEntries(
            [...document.querySelectorAll(`#${id} [id]`)].map((node) => [
              node.id,
              colour(node),
            ]),
          );
        return {
          amber: colour(document.querySelector('#amber')),
          neutral: colour(document.querySelector('#neutral')),
          child: colour(document.querySelector('#child')),
          needsYou: within('needs-you'),
          nobodyActs: within('nobody-acts'),
        };
      });
      expect(seen.amber).not.toBe(seen.neutral);
      expect(Object.keys(seen.needsYou)).toHaveLength(9);
      expect(Object.keys(seen.nobodyActs)).toHaveLength(4);
      for (const [place, colour] of Object.entries(seen.needsYou))
        expect({ place, colour }).toEqual({ place, colour: seen.amber });
      for (const [place, colour] of Object.entries(seen.nobodyActs))
        expect({ place, colour }).toEqual({ place, colour: seen.neutral });
      expect(seen.child).not.toBe(seen.amber);
    } finally {
      await browser.close();
    }
  },
);
