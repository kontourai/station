/**
 * @vitest-environment jsdom
 *
 * A quiet or link button in a row has no frame, so it is small beside the
 * others. A finger still needs 44px, on a phone and on a wide touch screen.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { describe, expect, test } from 'vitest';
import {
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

const chromiumAvailable = chromiumIsInstalled(
  resolve(import.meta.dirname, '../../../'),
);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const CSS = ['../index.css', '../views/page-layout.css']
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
const row = (kind: string) =>
  `<div class="page-row"><div class="page-row__content"><div class="page-row__label">A row</div></div><div class="page-row__aside"><div class="page-row__control"><button type="button" class="button button--${kind} button--small">Remove</button></div></div></div>`;

describe.skipIf(!chromiumAvailable)('a quiet button in a row', () => {
  test.each([
    [390, true],
    [1440, true],
    [1440, false],
  ])('at %i px, with a finger: %s', async (width, finger) => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        ...(finger ? { hasTouch: true, isMobile: true } : {}),
      });
      await page.setContent(
        `<!doctype html><html data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${CSS}</style></head><body>${row('ghost')}${row('link')}</body></html>`,
      );
      const heights = await page
        .locator('button')
        .evaluateAll((all) =>
          all.map((button) => button.getBoundingClientRect().height),
        );
      expect(heights).toHaveLength(2);
      for (const height of heights)
        if (finger) expect(height).toBeGreaterThanOrEqual(44);
        else expect(height).toBeLessThan(44);
    } finally {
      await browser.close();
    }
  });
});
