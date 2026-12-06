/**
 * @vitest-environment jsdom
 *
 * A button whose own stylesheet sets a touch floor keeps the control height on
 * a desktop. The floor is `var(--touch-target-min, …)`, and that variable is
 * defined only inside the phone media query; a fallback of `0px` therefore
 * beat the button's own `min-height` and collapsed it to its content (26px)
 * everywhere but a phone. Two pages set one: the add-provider flow's action row
 * and the inline create action. jsdom resolves neither media queries nor the
 * cascade, so the real stylesheets and the real button markup are put into
 * Chromium at both widths.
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
  '../views/providers/AddProviderPage.css',
  '../components/PageCreateAction.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

/** The markup `Button` renders, inside the two wrappers whose CSS sets a floor. */
const MARKUP = `
<div class="add-provider__actions">
  <button class="button button--primary" id="check-and-add">Check and add</button>
  <button class="button button--secondary" id="back">Back</button>
  <button class="button button--primary" id="done">Done</button>
  <button class="button button--secondary" id="open-provider">Open provider page</button>
</div>
<div class="page-create-action--inline">
  <button class="button button--primary" id="create">New provider</button>
</div>`;

const BUTTONS = [
  ['Check and add', 'check-and-add'],
  ['Back', 'back'],
  ['Done', 'done'],
  ['Open provider page', 'open-provider'],
  ['the inline create action', 'create'],
] as const;

async function heights(
  width: number,
  density?: 'compact',
): Promise<Record<string, number>> {
  assertNoImportsSurvive(CSS);
  const browser = await chromium.launch();
  try {
    const page = await (
      await browser.newContext({ viewport: { width, height: 800 } })
    ).newPage();
    await page.setContent(
      `<!doctype html><html data-theme="light"${
        density ? ` data-density="${density}"` : ''
      }><head><style>${CSS}</style></head><body>${MARKUP}</body></html>`,
    );
    return await page.evaluate(() =>
      Object.fromEntries(
        Array.from(document.querySelectorAll('button')).map((button) => [
          button.id,
          button.getBoundingClientRect().height,
        ]),
      ),
    );
  } finally {
    await browser.close();
  }
}

describe.skipIf(!chromiumAvailable)(
  'a button under a touch floor keeps the control height',
  () => {
    test.each(BUTTONS)(
      'on a desktop, %s is at least the 32px control height',
      async (_label, id) => {
        const measured = await heights(1440);
        expect(measured[id]).toBeGreaterThanOrEqual(32);
      },
      60_000,
    );

    test.each(BUTTONS)(
      'at phone width, %s is at least the 44px touch target',
      async (_label, id) => {
        const measured = await heights(390);
        expect(measured[id]).toBeGreaterThanOrEqual(44);
      },
      60_000,
    );

    test('at Compact density a desktop button is the 28px control height, never less', async () => {
      const measured = await heights(1440, 'compact');
      for (const [, id] of BUTTONS)
        expect(measured[id]).toBeGreaterThanOrEqual(28);
    }, 60_000);
  },
);
