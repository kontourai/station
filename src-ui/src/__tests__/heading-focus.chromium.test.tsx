/**
 * @vitest-environment jsdom
 *
 * A heading takes the focus after a jump so that a screen reader starts there.
 * Measured in a real engine on the shipped styles, as after a key press: the
 * heading shows no ring, and the controls beside it keep theirs.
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

const CSS = resolveCssImports(resolve(import.meta.dirname, '../index.css'));

test.skipIf(!chromiumAvailable)(
  'a heading with the focus shows no ring, a control does',
  async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(`<style>${CSS}</style>
        <h2 id="heading" tabindex="-1">General</h2>
        <button type="button" id="button">Save</button>
        <h3><a href="#x" id="link">A heading that is a link</a></h3>`);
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
      expect(await ring('heading')).toEqual({ shown: true, ring: false });
      expect(await ring('button')).toEqual({ shown: true, ring: true });
      expect(await ring('link')).toEqual({ shown: true, ring: true });
    } finally {
      await browser.close();
    }
  },
);
