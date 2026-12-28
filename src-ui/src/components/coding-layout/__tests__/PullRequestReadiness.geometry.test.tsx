/** @vitest-environment jsdom */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';

/**
 * The review's readiness line ("Failed · Unit tests") with the app's cascade.
 * It was pinned to the top of the scrolling review and covered the checks
 * scrolling under it; a message belongs on its own line and covers nothing.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../../');

const page = (css: string) => `<!doctype html><html><head>
<style>${css} html,body{margin:0}</style>
</head><body>
<div style="block-size:400px">
  <div id="scroller" class="pull-request-review">
    <div class="pull-request-review__readiness">
      <span class="pull-request-review__readiness-alert">Failed · Unit tests</span>
      <button type="button">View checks</button>
    </div>
    ${Array.from({ length: 40 }, (_, i) => `<p class="check">Check ${i}</p>`).join('')}
  </div>
</div>
</body></html>`;

describe.skipIf(!chromiumIsInstalled(REPO_ROOT))(
  'The pull request readiness line (real cascade)',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    let css: string;
    beforeAll(async () => {
      browser = await chromium.launch();
      css = `${resolveCssImports(resolve(HERE, '../../../index.css'))}\n${resolveCssImports(resolve(HERE, '../PullRequestReviewPanel.css'))}`;
      assertNoImportsSurvive(css);
    });
    afterAll(async () => {
      await browser?.close();
    });

    test('scrolls away with the review and covers no check under it', async () => {
      const tab = await browser.newPage({
        viewport: { width: 390, height: 844 },
      });
      try {
        await tab.setContent(page(css));
        const g = await tab.evaluate(() => {
          const scroller = document.getElementById('scroller')!;
          const line = document.querySelector<HTMLElement>(
            '.pull-request-review__readiness',
          )!;
          const before = line.getBoundingClientRect().top;
          scroller.scrollTop = 200;
          const after = line.getBoundingClientRect();
          const top = scroller.getBoundingClientRect().top;
          // What is drawn at the scroller's top edge once scrolled: a check,
          // or the 12px gap between two (where it falls depends on the
          // fonts' line height), never the readiness line pinned over them.
          const hit = document.elementFromPoint(20, top + 4);
          return {
            moved: before - after.top,
            position: getComputedStyle(line).position,
            hitIsReadiness:
              hit?.closest('.pull-request-review__readiness') != null,
            hitIsCheckOrGap:
              hit?.classList.contains('check') === true || hit === scroller,
            alertColor: getComputedStyle(
              line.querySelector('.pull-request-review__readiness-alert')!,
            ).color,
            bodyColor: getComputedStyle(document.body).color,
          };
        });
        expect(g.position).toBe('static');
        expect(g.moved).toBe(200);
        expect(g.hitIsReadiness).toBe(false);
        expect(g.hitIsCheckOrGap).toBe(true);
        // A failure reads as a notice, not as body text.
        expect(g.alertColor).not.toBe(g.bodyColor);
      } finally {
        await tab.close();
      }
    });
  },
);
