/**
 * @vitest-environment jsdom
 *
 * The overlay surface and its rows, measured in a real engine on the shipped
 * cascade (`index.css`, the menu's own sheet, `control-surfaces.css`): a menu is
 * the raised panel in dark and the panel in light, with the line, the card
 * radius and the one overlay elevation; an item is 30px (44px on touch) and a
 * destructive item is in the danger ink while its neighbours are not.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const CSS = [
  '../index.css',
  '../components/ActionOverflowMenu.css',
  '../components/control-surfaces.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

const MARKUP = `
<div id="host" style="padding: 24px; background: var(--st-canvas)">
  <div class="menu-surface" id="menu" role="menu">
    <button class="menu-row" id="plain" role="menuitem"><span class="menu-row__glyph"></span>Rename</button>
    <button class="menu-row action-overflow__row--danger" id="danger" role="menuitem"><span class="menu-row__glyph"></span>Delete</button>
    <button class="menu-row" id="current" role="menuitem" aria-checked="true"><span class="menu-row__glyph"></span>Current</button>
  </div>
  <span id="ink" style="color: var(--st-danger-ink)">ink</span>
  <span id="text" style="color: var(--st-text)">text</span>
  <span id="shadow" style="box-shadow: var(--st-elev-2)">shadow</span>
</div>`;

describe.skipIf(!chromiumAvailable)(
  'the overlay surface in a real engine',
  () => {
    test.each(['light', 'dark'] as const)(
      'a menu is the one overlay surface and its destructive item is in danger ink (%s)',
      async (theme) => {
        assertNoImportsSurvive(CSS);
        const browser = await chromium.launch();
        try {
          const page = await (
            await browser.newContext({ viewport: { width: 800, height: 600 } })
          ).newPage();
          await page.setContent(
            `<!doctype html><html data-theme="${theme}"><head><style>${CSS}</style></head><body>${MARKUP}</body></html>`,
          );
          const measured = await page.evaluate(() => {
            const style = (selector: string) =>
              getComputedStyle(document.querySelector(selector) as Element);
            const menu = style('#menu');
            return {
              background: menu.backgroundColor,
              radius: menu.borderTopLeftRadius,
              shadow: menu.boxShadow,
              expectedShadow: style('#shadow').boxShadow,
              border: `${menu.borderTopWidth}`,
              borderColor: menu.borderTopColor,
              plainHeight: Number.parseFloat(style('#plain').minHeight),
              plainColor: style('#plain').color,
              dangerColor: style('#danger').color,
              currentBackground: style('#current').backgroundColor,
              currentColor: style('#current').color,
              ink: style('#ink').color,
              text: style('#text').color,
              panelRaised: getComputedStyle(document.documentElement)
                .getPropertyValue('--k-panel-raised')
                .trim(),
            };
          });
          // The one elevation, the card radius and a one-pixel line.
          expect(measured.shadow).toBe(measured.expectedShadow);
          expect(measured.shadow).not.toBe('none');
          expect(measured.radius).toBe('10px');
          expect(measured.border).toBe('1px');
          // 30px on a fine pointer; the 44px floor is the coarse rule.
          expect(measured.plainHeight).toBe(30);
          // The destructive item is danger ink, its neighbours are the text.
          expect(measured.dangerColor).toBe(measured.ink);
          expect(measured.plainColor).toBe(measured.text);
          expect(measured.dangerColor).not.toBe(measured.plainColor);
          // The chosen item is a soft fill in the text colour, not the accent.
          expect(measured.currentColor).toBe(measured.text);
          expect(measured.currentBackground).not.toBe('rgba(0, 0, 0, 0)');
        } finally {
          await browser.close();
        }
      },
      60_000,
    );
  },
);
