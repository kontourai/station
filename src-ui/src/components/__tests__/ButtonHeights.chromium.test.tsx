/**
 * @vitest-environment jsdom
 *
 * One button height on a desktop screen, and the 44px touch floor on a phone,
 * from the real stylesheets. Two page-level rules once held their own buttons
 * at 44px on desktop (the Project page's operator actions and an empty state's
 * action), so one view showed three heights; the phone floor on `.button`
 * already covers touch, so those rules are gone.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../../tests/helpers/css-cascade-fixture';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

// index.css imports the control sheet first, as the app does.
const CSS = ['../../index.css', '../../views/ProjectPage.css']
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

const MARKUP = `
<div class="project-page__operator-actions">
  <button class="button button--primary" id="operator">New task</button>
  <button class="button button--secondary" id="operator-secondary">Add files</button>
</div>
<div class="empty__action"><button class="button button--secondary" id="empty">Open room</button></div>
<button class="button button--secondary" id="plain">Settings</button>`;

const IDS = ['operator', 'operator-secondary', 'empty', 'plain'] as const;

describe.skipIf(!chromiumAvailable)('Button heights in a real engine', () => {
  test('a desktop view shows one button height and a phone holds the 44px floor', async () => {
    assertNoImportsSurvive(CSS);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      await page.setContent(
        `<!doctype html><html data-theme="light"><head><style>${CSS}</style></head><body>${MARKUP}</body></html>`,
      );
      const heights = () =>
        page.evaluate(
          (ids) =>
            Object.fromEntries(
              ids.map((id) => [
                id,
                document.getElementById(id)!.getBoundingClientRect().height,
              ]),
            ),
          IDS,
        );
      const desktop = await heights();
      expect(
        new Set(Object.values(desktop)).size,
        JSON.stringify(desktop),
      ).toBe(1);
      expect(desktop.plain).toBeLessThan(44);
      await page.setViewportSize({ width: 390, height: 844 });
      const phone = await heights();
      for (const id of IDS)
        expect(phone[id], `${id} on a phone`).toBeGreaterThanOrEqual(44);
    } finally {
      await browser.close();
    }
  }, 60_000);
});
