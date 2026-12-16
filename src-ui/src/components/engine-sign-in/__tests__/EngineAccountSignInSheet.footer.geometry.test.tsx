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
} from '../../../../../tests/helpers/css-cascade-fixture';
import { minimumMeasuredSize } from '../../../../../tests/helpers/touch-target';
import { Button } from '../../Button';
import { Dialog } from '../../Dialog';

/**
 * The first-run sign-in sheets end in "Your message is kept." and Cancel
 * (`first-run-03`, `first-run-04`). The shared dialog footer stretches its
 * children, so the line sat at the top of the 44px row beside Cancel instead of
 * level with it. That is a layout claim, so it is measured in Chromium under
 * the real cascade: the shared stylesheet and the sheet's own.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../../');
const css = [
  resolve(HERE, '../../../index.css'),
  resolve(HERE, '../EngineAccountSignInSheet.css'),
]
  .map((path) => resolveCssImports(path))
  .join('\n');
assertNoImportsSurvive(css);

/** The footer both sheets share: the line, then Cancel. */
function footerMarkup(): string {
  const { unmount } = render(
    <Dialog
      title="Sign in to Claude Code"
      closeLabel="Close sign in to Claude Code"
      onClose={vi.fn()}
      overlayClassName="engine-sign-in-sheet__overlay"
      footer={
        <>
          <span className="engine-sign-in-sheet__kept">
            Your message is kept.
          </span>
          <Button>Cancel</Button>
        </>
      }
    >
      <p>Waiting for sign-in</p>
    </Dialog>,
  );
  const markup = document.body.innerHTML;
  unmount();
  return markup;
}

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

describe.skipIf(!chromiumAvailable)(
  'the first-run sign-in sheet footer, in a real engine',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });

    async function measure(width: number, sheet: boolean) {
      const page = await browser.newPage({
        viewport: { width, height: 844 },
      });
      try {
        await page.setContent(`<!doctype html>
<html>
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <style>${css}</style>
  </head>
  <body style="margin:0">${footerMarkup()}</body>
</html>`);
        // The surface decides this at run time; the static markup carries it.
        if (sheet)
          await page.evaluate(() =>
            document
              .querySelector('.engine-sign-in-sheet__overlay')
              ?.setAttribute('data-sheet', ''),
          );
        return await page.evaluate(() => {
          const footer = document.querySelector('.station-dialog__footer');
          const kept = document.querySelector('.engine-sign-in-sheet__kept');
          const cancel = footer?.querySelector('button');
          if (!footer || !kept || !cancel)
            throw new Error('the sheet footer did not render');
          const f = footer.getBoundingClientRect();
          // The words, not the box: the footer stretches the box to the row's height.
          const range = document.createRange();
          range.selectNodeContents(kept);
          const k = range.getBoundingClientRect();
          const c = cancel.getBoundingClientRect();
          return {
            keptMiddle: k.top + k.height / 2,
            cancelMiddle: c.top + c.height / 2,
            cancelHeight: c.height,
            keptBottom: k.bottom,
            cancelTop: c.top,
            keptRight: k.right,
            cancelLeft: c.left,
            keptLeft: k.left,
            footerLeft: f.left,
            keptWidth: k.width,
            cancelWidth: c.width,
          };
        });
      } finally {
        await page.close();
      }
    }

    test('on a desktop the line is level with the middle of Cancel, at the footer’s start', async () => {
      const result = await measure(1024, false);
      expect(result.cancelHeight).toBeGreaterThanOrEqual(
        minimumMeasuredSize(32),
      );
      expect(Math.abs(result.keptMiddle - result.cancelMiddle)).toBeLessThan(1);
      expect(result.keptRight).toBeLessThanOrEqual(result.cancelLeft);
      expect(result.keptLeft - result.footerLeft).toBeLessThan(40);
    }, 120_000);

    test('as a phone sheet the line stands above a full-width Cancel, at the footer’s start', async () => {
      const result = await measure(390, true);
      expect(result.keptBottom).toBeLessThanOrEqual(result.cancelTop);
      expect(result.keptLeft).toBeLessThan(result.footerLeft + 40);
      expect(result.cancelWidth).toBeGreaterThan(300);
    }, 120_000);
  },
);

test.skipIf(chromiumAvailable)(
  'first-run sign-in sheet footer geometry — Chromium not installed, cannot verify',
  () => {
    throw new Error(
      'Playwright Chromium is not installed in this worktree, so the sign-in ' +
        'sheet footer could not be measured. This is a missing precondition, ' +
        'not a passing check. Install it with `npm run install:playwright` ' +
        'and re-run.',
    );
  },
);
