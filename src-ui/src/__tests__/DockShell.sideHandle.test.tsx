/**
 * @vitest-environment jsdom
 *
 * A docked side panel (Agents, Home, Activity) has a resize strip on its inner
 * edge, a touch target of its own. The panel's content used to start under it,
 * so a tab or row at the edge was a second target beneath the strip: the
 * Gallery's `Resize Agents / This chat` and `Resize Agents / Open <agent>`
 * overlaps. `DockShell.css` starts the content past the strip.
 *
 * jsdom computes no layout, so this puts the panel's shape into Chromium with
 * the cascade-resolved stylesheets, with and without `DockShell.css`, and runs
 * the Gallery's own hit-target audit.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const sheet = (path: string) =>
  resolveCssImports(resolve(import.meta.dirname, path));
const base = sheet('../index.css');
const dockShell = sheet('../components/chat-dock/DockShell.css');
assertNoImportsSurvive(base);
assertNoImportsSurvive(dockShell);

/** The right panel as `DockShell` renders it: the strip, then its content. */
const PAGE = `
  <div id="root">
    <div class="app__main" style="height: 700px">
      <header class="app-toolbar"></header>
      <main class="main-content"></main>
      <section data-region="right" class="chat-dock chat-dock--right" aria-label="Agents">
        <div role="separator" tabindex="0" aria-label="Resize Agents"
          class="resize-edge resize-edge--start chat-dock__resize-handle chat-dock__resize-handle--horizontal">
          <span class="chat-dock__resize-grip chat-dock__resize-grip--vertical"></span>
        </div>
        <div role="tablist" style="display: flex">
          <button type="button" role="tab" class="page__tab" style="min-height: 44px">This chat</button>
          <button type="button" role="tab" class="page__tab" style="min-height: 44px">All chats</button>
        </div>
      </section>
    </div>
  </div>`;

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

describe.skipIf(!chromiumAvailable)(
  'a docked side panel’s resize strip, in a real engine',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });

    async function stripOverlaps(css: string) {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      try {
        const page = await context.newPage();
        await page.setContent(`<style>${css}</style>${PAGE}`);
        // The anti-inert guard: the strip is drawn, 6px wide, beside the tabs.
        const strip = (await page
          .getByRole('separator', { name: 'Resize Agents' })
          .boundingBox())!;
        expect(strip.width).toBe(6);
        // The Gallery's hit-target audit judges buttons and links; the strip is
        // a keyboard-operable separator now, so the overlap is measured here:
        // the strip's box against the first tab's.
        return await page.evaluate(() => {
          const strip = document
            .querySelector('[role="separator"]')!
            .getBoundingClientRect();
          return Array.from(document.querySelectorAll('[role="tab"]'))
            .filter((tab) => {
              const box = tab.getBoundingClientRect();
              return (
                box.left < strip.right - 0.5 &&
                strip.left < box.right - 0.5 &&
                box.top < strip.bottom - 0.5 &&
                strip.top < box.bottom - 0.5
              );
            })
            .map((tab) => `Resize Agents / ${tab.textContent}`);
        });
      } finally {
        await context.close();
      }
    }

    test('without DockShell.css the first tab sits under the strip', async () => {
      expect(await stripOverlaps(base)).toContain('Resize Agents / This chat');
    }, 120_000);

    test('with DockShell.css nothing sits under the strip', async () => {
      expect(await stripOverlaps(`${base}\n${dockShell}`)).toEqual([]);
    }, 120_000);
  },
);
