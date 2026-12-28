/**
 * The Bottom region sits in the centre column only. The Left and Right
 * regions run the full height of the dock area, so a bottom dock no longer
 * runs under them (the left panel used to show behind it).
 *
 * jsdom lays nothing out, so the desktop grid is measured in Chromium against
 * the real cascade (`index.css`), with the region shells' real classes and the
 * same size variables `region-clearance.ts` publishes.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { resolveChatWorkspaceGeometry } from '../app-shell/ChatWorkspaceGeometrySource';
import { DEFAULT_DEVICE_REGION_ARRANGEMENT } from '../regions/region-model';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
const css = [
  resolveCssImports(resolve(HERE, '../index.css')),
  resolveCssImports(
    resolve(HERE, '../components/project-sidebar/ProjectSidebar.css'),
  ),
  resolveCssImports(resolve(HERE, '../views/IntegrationsView.css')),
].join('\n');

type Shell = '' | 'is-collapsed' | 'is-maximized' | 'closed-button';

function frame(
  input: {
    left?: Shell | null;
    right?: Shell | null;
    bottom?: Shell | null;
    preview?: boolean;
  },
  width: number,
): string {
  const preview = input.preview !== false;
  const geometry = resolveChatWorkspaceGeometry(
    width,
    {
      left: {
        ...DEFAULT_DEVICE_REGION_ARRANGEMENT.left,
        visible: input.left === '',
      },
      right: {
        ...DEFAULT_DEVICE_REGION_ARRANGEMENT.right,
        visible: input.right === '',
      },
    },
    { projectSidebarWidth: null, projectSidebarCollapsed: false },
  );
  const shell = (region: string, state: Shell | null | undefined) =>
    state === null || state === undefined
      ? ''
      : state === 'closed-button'
        ? `<section class="chat-dock chat-dock--${region} is-collapsed" data-region="${region}" data-closed-dock><button style="height:24px">Chats</button></section>`
        : `<section class="chat-dock chat-dock--${region} ${state}" data-region="${region}" data-testid="${region}" ${preview && (region === 'left' ? geometry.foldLeft : region === 'right' && geometry.foldRight) ? 'data-region-rail' : ''}><div class="dock-slot__body">${region} pane</div></section>`;
  return `<div class="app app--with-sidebar" ${preview ? 'data-chat-workspace' : ''} style="height:900px">
    <nav class="sidebar" aria-label="Project sidebar">Projects</nav>
    <div class="app__main" style="height:900px;--region-left-size:${preview ? Math.min(400, geometry.leftWidthLimit ?? 400) : 400}px;--region-right-size:${preview ? Math.min(400, geometry.rightWidthLimit ?? 400) : 400}px;--region-bottom-size:300px">
      <header class="app-toolbar" style="height:48px">Toolbar</header>
      <main class="main-content"><div class="content-view">Page</div></main>
      ${shell('left', input.left)}
      ${shell('right', input.right)}
      ${shell('bottom', input.bottom)}
    </div>
  </div>`;
}

interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
  shown: boolean;
}

function overlaps(a: Box, b: Box): boolean {
  const horizontal = a.left < b.right - 0.5 && b.left < a.right - 0.5;
  const vertical = a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  return horizontal && vertical;
}

describe.skipIf(!chromiumAvailable)(
  'the Bottom region occupies the centre column only',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      assertNoImportsSurvive(css);
      browser = await chromium.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });

    async function measure(
      input: Parameters<typeof frame>[0],
      width = 1440,
    ): Promise<{
      main: Box;
      content: Box;
      left: Box;
      right: Box;
      bottom: Box;
    }> {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await page.setContent(`<style>${css}</style>${frame(input, width)}`);
        const read = (selector: string) =>
          page.evaluate((target) => {
            const node = document.querySelector(target);
            if (!node)
              return { top: 0, bottom: 0, left: 0, right: 0, shown: false };
            const r = node.getBoundingClientRect();
            return {
              top: r.top,
              bottom: r.bottom,
              left: r.left,
              right: r.right,
              shown: getComputedStyle(node).display !== 'none',
            };
          }, selector);
        return {
          main: await read('.app__main'),
          content: await read('.main-content'),
          left: await read('[data-region="left"]'),
          right: await read('[data-region="right"]'),
          bottom: await read('[data-region="bottom"]'),
        };
      } finally {
        await page.close();
      }
    }

    for (const width of [1024, 1280, 1440, 1920]) {
      test(`with Left, Right and Bottom open at ${width}px nothing overlaps and the sides run full height`, async () => {
        const { main, content, left, right, bottom } = await measure(
          { left: '', right: '', bottom: '' },
          width,
        );
        // The bottom dock is the centre column: it starts where the left
        // region ends and stops where the right region begins.
        expect(bottom.left).toBeGreaterThanOrEqual(left.right - 0.5);
        expect(bottom.right).toBeLessThanOrEqual(right.left + 0.5);
        expect(bottom.left).toBeLessThanOrEqual(left.right + 0.5);
        expect(bottom.right).toBeGreaterThanOrEqual(right.left - 0.5);
        expect(bottom.right - bottom.left).toBeGreaterThanOrEqual(479.5);
        // The sides run from the content row to the bottom of the dock area.
        expect(left.top).toBeCloseTo(content.top, 0);
        expect(right.top).toBeCloseTo(content.top, 0);
        expect(left.bottom).toBeGreaterThanOrEqual(main.bottom - 0.5);
        expect(right.bottom).toBeGreaterThanOrEqual(main.bottom - 0.5);
        expect(bottom.bottom).toBeGreaterThanOrEqual(main.bottom - 0.5);
        // Nothing paints under anything else.
        expect(overlaps(left, bottom)).toBe(false);
        expect(overlaps(right, bottom)).toBe(false);
        expect(overlaps(left, right)).toBe(false);
        expect(overlaps(content, bottom)).toBe(false);
        expect(overlaps(content, left)).toBe(false);
        expect(overlaps(content, right)).toBe(false);
      });
    }

    test('with the preview off the bottom dock spans the whole workspace', async () => {
      const { main, bottom, content } = await measure(
        { left: '', right: '', bottom: '', preview: false },
        1024,
      );
      expect(bottom.left).toBeCloseTo(main.left, 0);
      expect(bottom.right).toBeCloseTo(main.right, 0);
      expect(content.right - content.left).toBeLessThan(480);
    });

    test('with only Bottom open it still spans the page width', async () => {
      const { main, bottom } = await measure({ bottom: '' });
      expect(bottom.left).toBeLessThanOrEqual(main.left + 0.5);
      expect(bottom.right).toBeGreaterThanOrEqual(main.right - 0.5);
    });

    test('a collapsed Left region gives its column back to the bottom dock', async () => {
      const { main, bottom, right } = await measure({
        left: 'is-collapsed',
        right: '',
        bottom: '',
      });
      expect(bottom.left).toBeLessThanOrEqual(main.left + 0.5);
      expect(bottom.right).toBeLessThanOrEqual(right.left + 0.5);
    });

    test('a collapsed Bottom bar sits in the centre column, between the sides', async () => {
      const { left, right, bottom } = await measure({
        left: '',
        right: '',
        bottom: 'is-collapsed',
      });
      expect(bottom.left).toBeGreaterThanOrEqual(left.right - 0.5);
      expect(bottom.right).toBeLessThanOrEqual(right.left + 0.5);
      expect(overlaps(left, bottom)).toBe(false);
      expect(overlaps(right, bottom)).toBe(false);
    });

    test('the closed dock’s button stands in the centre column’s corner and takes none of the page', async () => {
      const { left, right, bottom, content } = await measure({
        left: '',
        right: '',
        bottom: 'closed-button',
      });
      expect(overlaps(left, bottom)).toBe(false);
      expect(overlaps(right, bottom)).toBe(false);
      expect(right.left - bottom.right).toBeGreaterThan(0);
      expect(right.left - bottom.right).toBeLessThan(40);
      // As wide as its words, over a page that keeps its whole height.
      expect(bottom.right - bottom.left).toBeLessThan(200);
      expect(content.bottom).toBeGreaterThanOrEqual(bottom.bottom);
      expect(content.bottom).toBeGreaterThanOrEqual(right.bottom - 1);
    });

    // The page's own Save bar stays at its end, right where the button is.
    test('the closed dock’s button leaves a page’s Save bar free, at both ends of the page', async () => {
      for (const width of [1440, 900]) {
        const page = await browser.newPage({
          viewport: { width, height: 900 },
        });
        try {
          await page.setContent(
            `<style>${css}</style>${frame({ bottom: 'closed-button' }, width)}`,
          );
          for (const end of [false, true]) {
            const { bar, button } = await page.evaluate((toEnd) => {
              const view = document.querySelector('.content-view')!;
              view.innerHTML =
                '<div style="height:2000px">Page</div><div class="tool-server-save-bar"><button style="height:32px">Save</button></div>';
              view.scrollTop = toEnd ? view.scrollHeight : 0;
              const box = (selector: string) => {
                const { top, bottom } = document
                  .querySelector(selector)!
                  .getBoundingClientRect();
                return { top, bottom };
              };
              return {
                bar: box('.tool-server-save-bar'),
                button: box('[data-closed-dock] button'),
              };
            }, end);
            expect(bar.bottom).toBeLessThanOrEqual(button.top);
            // In view all the while: it is the bar that must not be covered.
            expect(bar.bottom).toBeGreaterThan(800);
          }
        } finally {
          await page.close();
        }
      }
    });

    test('a maximized bottom dock still takes the whole dock area', async () => {
      const { main, content, bottom, left, right } = await measure({
        left: '',
        right: '',
        bottom: 'is-maximized',
      });
      expect(bottom.left).toBeLessThanOrEqual(main.left + 0.5);
      expect(bottom.right).toBeGreaterThanOrEqual(main.right - 0.5);
      expect(bottom.top).toBeLessThanOrEqual(content.top + 0.5);
      expect(bottom.bottom).toBeGreaterThanOrEqual(main.bottom - 0.5);
      expect(left.shown).toBe(false);
      expect(right.shown).toBe(false);
    });
  },
);

/**
 * A geometry check that silently skips is indistinguishable from one that
 * passes, so the missing precondition fails loudly instead.
 */
test.skipIf(chromiumAvailable)(
  'bottom dock centre-column geometry — Chromium not installed, cannot verify',
  () => {
    throw new Error(
      'Playwright Chromium is not installed in this worktree, so the bottom ' +
        'dock placement could not be measured — a missing precondition, not a ' +
        'passing check.',
    );
  },
);
