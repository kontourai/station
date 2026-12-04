/**
 * @vitest-environment jsdom
 *
 * The phone drawer is modal, so the page behind it is `inert` while it is
 * open (`ProjectSidebar` sets it on `.app__main`). In a real engine that takes
 * the page's controls out of hit-testing, so none is a second touch target
 * under a drawer row: the Gallery's `Home / Project: No project` and `Open
 * <project> workspace / Attach files` overlaps on every open-drawer screen.
 *
 * jsdom computes no layout and has no hit-testing, so this puts a drawer row
 * over page controls in Chromium with the cascade-resolved stylesheets, and
 * runs the Gallery's own hit-target audit with and without `inert`.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import {
  HIT_TARGET_AUDIT,
  type HitTargetAudit,
} from '../../../tests/helpers/hit-target-audit';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const css = ['../index.css', '../components/project-sidebar/ProjectSidebar.css']
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

const PAGE = `
  <div id="root">
    <nav class="sidebar sidebar--expanded" aria-label="Mobile navigation">
      <div class="sidebar__body">
        <button type="button" class="sidebar__project-btn" aria-label="Home">
          <span class="sidebar__project-name">Home</span>
        </button>
      </div>
    </nav>
    <div class="app__main">
      <main class="main-content" style="padding: 0 0 0 100px">
        <button type="button" class="editor-btn">Project: No project</button>
      </main>
    </div>
  </div>`;

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

describe.skipIf(!chromiumAvailable)(
  'the phone drawer over the page, in a real engine',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });

    async function overlaps(inert: boolean) {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
      });
      try {
        const page = await context.newPage();
        await page.setContent(`<style>${css}</style>${PAGE}`);
        // The drawer's Home row and the page's control share the screen.
        const home = (await page
          .locator('.sidebar__project-btn')
          .boundingBox())!;
        const control = (await page
          .locator('.main-content .editor-btn')
          .boundingBox())!;
        expect(control.x).toBeLessThan(home.x + home.width);
        expect(control.y + control.height).toBeGreaterThan(home.y);
        if (inert)
          await page.evaluate(() =>
            document.querySelector('.app__main')?.setAttribute('inert', ''),
          );
        const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
        return audit.overlapPairs.filter(
          (pair) => pair.checkable && !pair.layered,
        );
      } finally {
        await context.close();
      }
    }

    test('an open drawer over a live page is the overlap the Gallery found', async () => {
      const found = await overlaps(false);
      expect(found.map((pair) => `${pair.first} / ${pair.second}`)).toContain(
        'Home / Project: No project',
      );
    }, 120_000);

    test('with the page behind it inert there is no such overlap', async () => {
      expect(await overlaps(true)).toEqual([]);
    }, 120_000);
  },
);
