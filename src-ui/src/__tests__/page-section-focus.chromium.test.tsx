/**
 * @vitest-environment jsdom
 *
 * A section opened by its address gets the focus for a screen reader. Measured
 * in a real engine on the shipped styles: it shows no ring, a button inside does.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { expect, test } from 'vitest';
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

test.skipIf(!chromiumAvailable)(
  'a focused section has no ring, a button inside has one',
  async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(`<style>${CSS}</style>
        <section class="page-section" id="section" tabindex="-1">
          <button type="button" id="button">Save</button>
        </section>`);
      // As after a key: the browser then draws a ring on any focused element.
      await page.keyboard.press('Tab');
      const ring = (id: string) =>
        page.evaluate((target) => {
          const element = document.getElementById(target)!;
          element.focus();
          return {
            shown: element.matches(':focus-visible'),
            ring: getComputedStyle(element).outlineStyle !== 'none',
          };
        }, id);
      expect(await ring('section')).toEqual({ shown: true, ring: false });
      expect(await ring('button')).toEqual({ shown: true, ring: true });
    } finally {
      await browser.close();
    }
  },
);
