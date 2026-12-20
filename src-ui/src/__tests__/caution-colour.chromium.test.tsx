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
  'workspace-panes/agents/ChildWorkRow.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, '..', path)))
  .join('\n');

// #5781: Home and the dock's chat list painted a caution in the legacy
// warning ink (rust) while newer surfaces used the kit's caution (gold), so
// one chip could show a gold triangle beside a rust word.
test.each(['light', 'dark'])(
  'every caution reads in the kit caution colour in the %s theme',
  async (theme) => {
    assertNoImportsSurvive(css);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><html data-theme="${theme}"><style>${css}</style>
        <body>
          <span id="kit" style="color: var(--k-caution)">kit</span>
          <div class="inbox-row__status" data-tone="caution">
            <span id="home-glyph" class="inbox-row__status-glyph">!</span>
            <span id="home-word" class="inbox-row__word">Cut off</span>
          </div>
          <span id="slim" class="inbox-row__slim-status" data-tone="caution">Cut off</span>
          <span id="flag" class="inbox-row__flag">Unconfirmed</span>
          <span id="hover" class="chat-dock-inbox-hover-card__status-word" data-tone="caution">Cut off</span>
          <span id="glyph" class="status-glyph status-glyph--warning">?</span>
          <span id="child" class="child-work-row__status" data-status="cut-off">Cut off</span>
        </body></html>`);
      const colours = await page.evaluate(() =>
        Object.fromEntries(
          [
            'kit',
            'home-glyph',
            'home-word',
            'slim',
            'flag',
            'hover',
            'glyph',
            'child',
          ].map((id) => [
            id,
            getComputedStyle(document.getElementById(id) as HTMLElement).color,
          ]),
        ),
      );
      const { kit, ...surfaces } = colours;
      expect(kit).toMatch(/^rgb/);
      for (const [surface, colour] of Object.entries(surfaces))
        expect({ surface, colour }).toEqual({ surface, colour: kit });
    } finally {
      await browser.close();
    }
  },
);
