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
 * Details' folded lines in a narrow panel, with the app's cascade. On /chats
 * the panel cut "2 pull requests · Checks failing" mid-word with no ellipsis:
 * the words that need the reader must stay readable at that width.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../../');

const heading = (name: string, summary: string, alert: boolean) => `
  <section data-chat-details-section="${name.toLowerCase()}">
    <h3 class="session-context-card__section">
      <button type="button" class="disclosure-toggle session-context-card__section-toggle" aria-expanded="false">
        <svg class="disclosure-toggle__caret" viewBox="0 0 16 16" width="12" height="12"></svg>
        <span class="disclosure-toggle__label">${name}</span>
      </button>
      <span class="session-context-card__section-summary">${
        alert
          ? `<span class="session-context-card__summary-alert" data-tone="negative"><svg viewBox="0 0 16 16" width="13" height="13"></svg> ${summary}</span>`
          : summary
      }</span>
    </h3>
    <div class="session-context-card__section-body" hidden></div>
  </section>`;

const page = (css: string, width: number) => `<!doctype html><html><head>
<style>${css} html,body{margin:0}</style>
</head><body>
<div class="session-context-card session-context-card--sheet" style="inline-size:${width}px">
  ${heading('Setup', 'ChatGPT subscription', false)}
  ${heading('Usage', 'Codex · 38% weekly left', false)}
  ${heading('Work', '2 PRs · Checks failing', true)}
  ${heading('Work', '4 files · 2 PRs · 1 task running', false)}
  ${heading('Work', '12 pull requests · Checks failing on 3', true)}
</div>
</body></html>`;

describe.skipIf(!chromiumIsInstalled(REPO_ROOT))(
  'Details’ folded lines in a narrow panel (real cascade)',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    let css: string;
    beforeAll(async () => {
      browser = await chromium.launch();
      css = [
        resolveCssImports(resolve(HERE, '../../../index.css')),
        resolveCssImports(resolve(HERE, '../../DisclosureToggle.css')),
        resolveCssImports(resolve(HERE, '../SessionContextCard.css')),
      ].join('\n');
      assertNoImportsSurvive(css);
    });
    afterAll(async () => {
      await browser?.close();
    });

    // 300: the /chats panel beside a chat; 288: a 320px phone's sheet.
    test.each([300, 288])(
      'every folded figure is whole and inside the panel at %ipx',
      async (width) => {
        const tab = await browser.newPage({
          viewport: { width: 1000, height: 800 },
        });
        try {
          await tab.setContent(page(css, width));
          const lines = await tab.evaluate(() => {
            const card = document
              .querySelector<HTMLElement>('.session-context-card')!
              .getBoundingClientRect();
            return [
              ...document.querySelectorAll<HTMLElement>(
                '.session-context-card__section-summary',
              ),
            ].map((summary) => {
              const box = summary.getBoundingClientRect();
              return {
                text: summary.textContent?.trim(),
                cut: summary.scrollWidth > summary.clientWidth + 1,
                inside: box.right <= card.right + 0.5 && box.left >= card.left,
              };
            });
          });
          // A figure longer than the panel wraps under itself; none is cut.
          expect(lines).toHaveLength(5);
          for (const line of lines) {
            expect(line.cut, line.text).toBe(false);
            expect(line.inside, line.text).toBe(true);
          }
        } finally {
          await tab.close();
        }
      },
    );
  },
);
