/**
 * @vitest-environment jsdom
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { render } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { Dialog } from '../components/Dialog';
import { ResponsiveDialogSurface } from '../components/ResponsiveDialogSurface';

/**
 * One bottom sheet, declared once (`.responsive-sheet`, index.css). A surface
 * that is on its phone presentation (`data-sheet`) and whose consumer adds the
 * class docks to the bottom edge, edge to edge, with a rounded top. The
 * consumers (the first-run sign-in sheets, the reaction picker, the channel
 * switcher) used to restate that in each stylesheet. It is a layout claim, so
 * it is measured in Chromium under the real cascade, with a consumer's own
 * stylesheet where one is named.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../');
const css = [
  '../index.css',
  '../components/engine-sign-in/EngineAccountSignInSheet.css',
  '../components/room/RoomReactions.css',
  '../views/project-page/ProjectRoomChannels.css',
]
  .map((path) => resolveCssImports(resolve(HERE, path)))
  .join('\n');
assertNoImportsSurvive(css);

function dialogMarkup(overlayClassName: string): string {
  const { unmount } = render(
    <Dialog
      title="A sheet"
      closeLabel="Close the sheet"
      onClose={vi.fn()}
      overlayClassName={overlayClassName}
      footer={<button type="button">Cancel</button>}
    >
      <p>Content</p>
    </Dialog>,
  );
  const markup = document.body.innerHTML;
  unmount();
  return markup;
}

function popoverMarkup(overlayClassName: string, panelClassName: string) {
  const { unmount } = render(
    <ResponsiveDialogSurface
      layer="popover"
      ariaLabelledBy="t"
      onClose={vi.fn()}
      overlayClassName={overlayClassName}
      panelClassName={panelClassName}
    >
      <h2 id="t">A sheet</h2>
    </ResponsiveDialogSurface>,
  );
  const markup = document.body.innerHTML;
  unmount();
  return markup;
}

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

describe.skipIf(!chromiumAvailable)(
  'the shared bottom sheet, in a real engine',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });

    async function measure(
      markup: string,
      overlay: string,
      {
        sheet = true,
        viewport = { width: 390, height: 844 },
        after = '',
        touch = false,
      }: {
        sheet?: boolean;
        viewport?: { width: number; height: number };
        /** CSS added after the stylesheets, as a device's safe areas are. */
        after?: string;
        /** A coarse pointer, which a landscape phone has. */
        touch?: boolean;
      } = {},
    ) {
      const page = await browser.newPage({ viewport, hasTouch: touch });
      try {
        await page.setContent(`<!doctype html>
<html>
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <style>${css}</style>
    <style>.responsive-surface-panel { animation: none !important; }</style>
    <style>${after}</style>
  </head>
  <body style="margin:0">${markup}</body>
</html>`);
        // The surface decides its phone presentation at run time; the static
        // markup carries it.
        if (sheet)
          await page.evaluate((selector) => {
            document.querySelector(selector)?.setAttribute('data-sheet', '');
          }, overlay);
        return await page.evaluate((selector) => {
          const panel = document.querySelector(
            `${selector} > .responsive-surface-panel`,
          );
          if (!panel) throw new Error('the sheet did not render');
          const box = panel.getBoundingClientRect();
          const style = getComputedStyle(panel);
          return {
            left: box.left,
            right: box.right,
            top: box.top,
            bottom: box.bottom,
            overlayBottom:
              panel.parentElement?.getBoundingClientRect().bottom ?? 0,
            width: box.width,
            topLeft: Number.parseFloat(style.borderTopLeftRadius),
            bottomLeft: Number.parseFloat(style.borderBottomLeftRadius),
          };
        }, overlay);
      } finally {
        await page.close();
      }
    }

    test.each([
      [
        'the first-run sign-in sheet',
        'engine-sign-in-sheet__overlay',
        () => dialogMarkup('engine-sign-in-sheet__overlay responsive-sheet'),
      ],
      [
        'the reaction picker',
        'room-sheet-overlay',
        () =>
          popoverMarkup(
            'room-sheet-overlay responsive-sheet',
            'room-sheet-panel',
          ),
      ],
      [
        'the channel switcher',
        'room-channel-overlay',
        () =>
          popoverMarkup(
            'room-channel-overlay responsive-sheet',
            'room-channel-panel',
          ),
      ],
    ])(
      '%s docks to the bottom edge, edge to edge, with a rounded top',
      async (_name, overlay, markup) => {
        const result = await measure(markup(), `.${overlay}`);
        expect(result.left).toBe(0);
        expect(result.right).toBe(390);
        expect(result.bottom).toBe(result.overlayBottom);
        expect(result.topLeft).toBeGreaterThan(0);
        expect(result.bottomLeft).toBe(0);
      },
      120_000,
    );

    test('a surface that does not ask for the sheet is not docked by it', async () => {
      const result = await measure(
        popoverMarkup('plain-overlay', 'plain-panel'),
        '.plain-overlay',
      );
      expect(result.bottom).toBeLessThan(result.overlayBottom);
    }, 120_000);

    // The shared phone panel is `min(100%, 720px) !important`: a sheet shown
    // between 721 and 768px, or on a landscape phone, would otherwise stand 720px
    // wide with strips of page beside it.
    test.each([
      ['a 768px tablet', { width: 768, height: 1024 }, false],
      ['a landscape phone', { width: 844, height: 390 }, true],
    ])(
      'the first-run sign-in sheet is edge to edge on %s',
      async (_name, viewport, touch) => {
        const result = await measure(
          dialogMarkup('engine-sign-in-sheet__overlay responsive-sheet'),
          '.engine-sign-in-sheet__overlay',
          { viewport, touch },
        );
        expect(result.left).toBe(0);
        expect(result.right).toBe(viewport.width);
      },
      120_000,
    );

    // A notch or a cutout: the sheet stays inside the side safe areas, and a
    // tall one stays under the top one.
    test.each([
      [
        'the first-run sign-in sheet',
        'engine-sign-in-sheet__overlay',
        () => dialogMarkup('engine-sign-in-sheet__overlay responsive-sheet'),
      ],
      [
        'the channel switcher',
        'room-channel-overlay',
        () =>
          popoverMarkup(
            'room-channel-overlay responsive-sheet',
            'room-channel-panel',
          ),
      ],
    ])(
      '%s stays inside the side and top safe areas',
      async (_name, overlay, markup) => {
        const result = await measure(markup(), `.${overlay}`, {
          after:
            ':root { --safe-left: 44px; --safe-right: 44px; --safe-top: 47px; }',
        });
        expect(result.left).toBe(44);
        expect(result.right).toBe(346);
        expect(result.top).toBeGreaterThanOrEqual(47);
      },
      120_000,
    );
  },
);

test.skipIf(chromiumAvailable)(
  'shared bottom sheet geometry — Chromium not installed, cannot verify',
  () => {
    throw new Error(
      'Playwright Chromium is not installed in this worktree, so the shared ' +
        'bottom sheet could not be measured. This is a missing precondition, ' +
        'not a passing check. Install it with `npm run install:playwright` ' +
        'and re-run.',
    );
  },
);
