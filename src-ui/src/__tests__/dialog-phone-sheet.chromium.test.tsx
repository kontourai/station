/** @vitest-environment jsdom */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { cleanup, render } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';

/**
 * Every phone `Dialog` is the shared bottom sheet, not a centred card: the
 * panel rests on the bottom edge, spans the width, rounds only its top and
 * keeps a gap above. Measured with the real stylesheet, on a 390px phone,
 * through `Dialog` itself, so a dialog that stops composing the sheet fails
 * here (Add layout and the command launcher were the two that still centred).
 */
const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const css = resolveCssImports(resolve(import.meta.dirname, '../index.css'));
assertNoImportsSurvive(css);
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

/** The dialog as the app renders it, with the phone's `data-sheet` set. */
function phoneMarkup(size?: 'sm' | 'md' | 'lg') {
  render(
    <Dialog
      title="Add layout"
      closeLabel="Close add layout"
      onClose={() => {}}
      size={size}
      footer={<Button variant="primary">Add</Button>}
    >
      <p>Pick a view to add to this project.</p>
    </Dialog>,
  );
  const overlay = document.body.querySelector(
    '.responsive-surface-overlay',
  ) as HTMLElement;
  // `ResponsiveDialogSurface` sets this on a phone (`useIsMobile`).
  overlay.setAttribute('data-sheet', '');
  // The surface's inline viewport sizes are jsdom's (768px tall); Chromium
  // measures its own.
  overlay.removeAttribute('style');
  overlay.querySelector('.station-dialog')?.removeAttribute('style');
  return overlay.outerHTML;
}

describe.skipIf(!chromiumAvailable)(
  'a phone dialog is the bottom sheet',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });
    afterEach(cleanup);

    test.each([['md' as const], ['sm' as const], ['lg' as const]])(
      'a %s dialog rests on the bottom edge, edge to edge, rounded only at the top',
      async (size) => {
        const html = phoneMarkup(size);
        const page = await browser.newPage({
          viewport: { width: 390, height: 844 },
        });
        try {
          await page.setContent(
            `<!doctype html><style>${css}</style><style>*{animation:none!important;transition:none!important}</style>${html}`,
          );
          const box = await page.evaluate(() => {
            const panel = document.querySelector(
              '.station-dialog',
            ) as HTMLElement;
            const rect = panel.getBoundingClientRect();
            const style = getComputedStyle(panel);
            return {
              left: Math.round(rect.left),
              right: Math.round(rect.right),
              top: Math.round(rect.top),
              bottom: Math.round(rect.bottom),
              innerWidth: window.innerWidth,
              innerHeight: window.innerHeight,
              topRadius: parseFloat(style.borderTopLeftRadius),
              bottomRadius: parseFloat(style.borderBottomLeftRadius),
            };
          });
          expect(box.bottom, 'the panel floats above the bottom edge').toBe(
            box.innerHeight,
          );
          expect(box.left).toBe(0);
          expect(box.right).toBe(box.innerWidth);
          expect(box.topRadius).toBeGreaterThan(0);
          expect(box.bottomRadius).toBe(0);
          expect(
            box.top,
            'a short dialog does not fill the screen',
          ).toBeGreaterThan(100);
        } finally {
          await page.close();
        }
      },
    );

    test('a desktop dialog is still a centred card', async () => {
      const html = phoneMarkup().replace(' data-sheet=""', '');
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      try {
        await page.setContent(`<!doctype html><style>${css}</style>${html}`);
        const box = await page.evaluate(() => {
          const rect = (
            document.querySelector('.station-dialog') as HTMLElement
          ).getBoundingClientRect();
          return {
            bottom: Math.round(rect.bottom),
            width: Math.round(rect.width),
            innerHeight: window.innerHeight,
          };
        });
        expect(box.bottom).toBeLessThan(box.innerHeight);
        expect(box.width).toBe(560);
      } finally {
        await page.close();
      }
    });
  },
);
