import { dirname, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * Mark done in the bell keeps the bell open: the row collapses in place into
 * "Marking done… · Undo", and that Undo is the notice's own entry (one entry, one
 * write, two buttons onto it). The notice sits below the bell's layer, so an
 * open bell covers it at desktop width (its tabs) and at phone width (its sheet
 * overlay); the row's Undo is the one that stays reachable. jsdom has no hit
 * testing, so this composes the real bell, the real notice stack and the real
 * stylesheet in Chromium and presses the way a person does: Playwright refuses
 * a click whose target another element intercepts.
 */
const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {ConnectionsProvider} from '@kontourai/station-connect';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {ToastProvider} from './src-ui/src/contexts/ToastContext';
  import {NotificationContainer} from './src-ui/src/components/notifications/NotificationContainer';
  import NotificationHistory from './src-ui/src/components/notifications/NotificationHistory';
  const stamp = new Date().toISOString();
  const failed = (slug, title) => ({
    id: 'session-failed:' + slug,
    kind: 'session-failed',
    title,
    body: 'Command execution failed',
    engine: 'claude',
    createdAt: stamp,
    updatedAt: stamp,
    openHref: '/?surface=activity&session=' + slug,
    source: { threadId: slug },
  });
  window.bell = { attention: { pendingCount: 0, items: [] }, writes: [] };
  function Bell() {
    const [open, setOpen] = React.useState(true);
    const [, again] = React.useState(0);
    window.openBell = () => setOpen(true);
    window.arrive = () => {
      const items = [failed('thread-new', 'Port the login screen'), ...window.bell.attention.items];
      window.bell.attention = { pendingCount: items.length, items };
      again((n) => n + 1);
    };
    return <NotificationHistory isOpen={open} onClose={() => setOpen(false)} onViewAll={() => {}} />;
  }
  let root;
  window.mount = () => {
    root?.unmount();
    window.bell.writes = [];
    window.bell.attention = {
      pendingCount: 2,
      items: [
        failed('thread-boom', 'Upgrade the test runner'),
        failed('thread-two', 'Rotate the signing keys'),
      ],
    };
    document.body.dataset.theme = document.documentElement.dataset.theme;
    root = createRoot(document.getElementById('root'));
    root.render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
      <ConnectionsProvider defaultUrl={location.origin}><NavigationProvider><ToastProvider>
        <NotificationContainer/>
        <Bell/>
      </ToastProvider></NavigationProvider></ConnectionsProvider>
    </QueryClientProvider>);
  };
`;

/** Re-exports a real module with a few names replaced by fixture-owned ones. */
function override(filter: RegExp, namespace: string, source: string): Plugin {
  return {
    name: namespace,
    setup(build) {
      build.onResolve({ filter }, async (args) => {
        if (args.pluginData?.real) return;
        const real = await build.resolve(args.path, {
          resolveDir: args.resolveDir,
          kind: args.kind,
          pluginData: { real: true },
        });
        return { path: real.path, namespace };
      });
      build.onLoad({ filter: /.*/, namespace }, (args) => ({
        contents: `export * from ${JSON.stringify(args.path)}; ${source}`,
        loader: 'tsx',
        resolveDir: dirname(args.path),
      }));
    },
  };
}

// A write takes the row out of the server's list, as the real one does.
const sdk = override(
  /^@kontourai\/station-sdk$/,
  'bell-sdk',
  `
  export const useAttentionQuery = () => ({ data: window.bell.attention, error: undefined, isLoading: false, refetch: async () => ({}) });
  export const useNotificationsQuery = () => ({ data: [], error: undefined, isLoading: false, refetch: async () => ({}) });
  export const completeInboxUpdate = async ({ id }) => {
    window.bell.writes.push(['acknowledge', id]);
    const items = window.bell.attention.items.filter((item) => item.id !== id);
    window.bell.attention = { pendingCount: items.length, items };
    return true;
  };
  export const dismissNotification = async (id) => { window.bell.writes.push(['dismiss', id]); };
`,
);
const apiBase = override(
  /ApiBaseContext$/,
  'bell-api-base',
  `export const useHostRequestAuthorityScope = () => ({apiBase: 'http://station.test', authorityKey: 'bell-fixture', isCurrent: () => true});
  export const useApiBase = () => ({ apiBase: 'http://station.test', connectionId: 'bell-fixture' });`,
);

const FIRST = 'Upgrade the test runner';
const SECOND = 'Rotate the signing keys';
const SECOND_ID = 'session-failed:thread-two';

type Bell = { writes: unknown[] };
const writes = (page: Page) =>
  page.evaluate(() => (window as unknown as { bell: Bell }).bell.writes);
const reopen = (page: Page) =>
  page.evaluate(() => (window as unknown as { openBell(): void }).openBell());
/** The collapsed rows, in the bell's list. */
const collapsed = (page: Page) => page.locator('.need-row__undone');
const rowCount = (page: Page, title: string) => page.getByText(title).count();
/** Mark done is housekeeping: it lives in the first row's menu. */
const markFirstDone = async (page: Page) => {
  const row = page.locator('.need-row:not(.need-row__undone)').first();
  // A held finger opens the menu on a phone, which shows no button for it.
  if (await page.evaluate(() => matchMedia('(hover: none)').matches))
    await row.dispatchEvent('contextmenu', { button: 2 });
  else await row.getByRole('button', { name: /^Actions for / }).click();
  await page.getByRole('menuitem', { name: 'Mark done' }).click();
};

for (const [label, width, height] of [
  ['desktop', 1440, 900],
  ['phone', 390, 844],
] as const) {
  for (const theme of ['light', 'dark']) {
    const start = async () => {
      const { page, browser, errors } = await scrollBrowserFixture(
        fixture,
        [sdk, apiBase],
        { hasTouch: label === 'phone' },
      );
      await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await page.setViewportSize({ width, height });
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
        (window as unknown as { mount: () => void }).mount();
      }, theme);
      await page.getByText(FIRST).waitFor();
      return { page, browser, errors };
    };

    test(`${label} ${theme}: two rows marked done collapse in place and the bell stays open; the row Undo restores one with no write, the other commits when its window ends`, async () => {
      const { page, browser, errors } = await start();
      try {
        // Each marked row collapses in place, so the next "Mark done" is the
        // next row's.
        for (let marked = 1; marked <= 2; marked += 1) {
          await markFirstDone(page);
          await expect.poll(() => collapsed(page).count()).toBe(marked);
        }

        // Both rows are collapsed where they were, and the bell is still open.
        await expect.poll(() => collapsed(page).count()).toBe(2);
        expect(await rowCount(page, FIRST)).toBe(0);
        expect(await rowCount(page, SECOND)).toBe(0);
        await page.locator('#notification-history-title').waitFor();
        expect(await writes(page)).toEqual([]);

        // The window is the notice's 12 seconds, not the bell's own 4 second
        // fade: a held row stays fully readable, and its Undo is a full target.
        const held = await collapsed(page)
          .first()
          .evaluate((row) => ({
            animation: getComputedStyle(row).animationName,
            undo: row.querySelector('button')?.getBoundingClientRect(),
          }));
        expect(held.animation).toBe('none');
        expect(held.undo?.width).toBeGreaterThanOrEqual(44);
        expect(held.undo?.height).toBeGreaterThanOrEqual(44);

        // A real press on the first row's own Undo: it is not covered, and it
        // takes the row back without any write. The bell stays open.
        await collapsed(page)
          .first()
          .getByRole('button', { name: 'Undo' })
          .click({ timeout: 3_000 });
        await page.getByText(FIRST).waitFor();
        await expect.poll(() => collapsed(page).count()).toBe(1);
        await page.locator('#notification-history-title').waitFor();
        expect(await writes(page)).toEqual([]);

        // A collapsed row's label starts where a normal row's content starts,
        // so the text does not jump sideways when a row collapses.
        const insets = await page.evaluate((title) => {
          const label = document.querySelector('.need-row__undone > span');
          const titleNode = [
            ...document.querySelectorAll('.need-row__title'),
          ].find((node) => node.textContent?.trim() === title);
          const item = titleNode?.closest('.need-row');
          const firstChild = titleNode;
          const left = (node: Element | null | undefined) =>
            node?.getBoundingClientRect().left ?? Number.NaN;
          return {
            collapsed: left(label) - left(label?.closest('.need-row__undone')),
            normal: left(firstChild) - left(item),
          };
        }, FIRST);
        expect(insets.normal).toBeGreaterThan(0);
        expect(insets.collapsed).toBeCloseTo(insets.normal, 0);

        // The second row was not undone: its write happens when the window ends.
        await expect
          .poll(() => writes(page), { timeout: 25_000 })
          .toEqual([['acknowledge', SECOND_ID]]);
        // Saved, and still in its place: nothing moves up under a finger.
        expect(await rowCount(page, FIRST)).toBe(1);
        expect(await collapsed(page).count()).toBe(1);
        expect(await collapsed(page).getByRole('button').count()).toBe(0);

        // What arrives meanwhile is offered, not put above the others.
        const top = () =>
          page
            .getByText(FIRST)
            .evaluate((node) => node.getBoundingClientRect().top);
        const before = await top();
        await page.evaluate(() =>
          (window as unknown as { arrive(): void }).arrive(),
        );
        const show = page.getByRole('button', { name: 'Show 1 new' });
        await show.waitFor();
        expect(await top()).toBe(before);
        await show.click();
        await page.getByText('Port the login screen').waitFor();
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    }, 90_000);

    test(`${label} ${theme}: closing the bell inside the window leaves the notice Undo working on the same entry`, async () => {
      const { page, browser, errors } = await start();
      try {
        await page.screenshot({
          path: `test-results/notification-history/${label}-${theme}.png`,
        });
        if (label === 'phone') {
          const sheet = page.getByRole('dialog', { name: 'Needs you · 2' });
          await page.addStyleTag({
            content:
              ':root { --safe-top: 24px; --safe-left: 32px; --safe-right: 12px; --safe-bottom: 18px; }',
          });
          const handle = page.locator('[data-sheet-handle]');
          await handle.click();
          await page.locator('[data-sheet-expanded]').waitFor();
          await page.setViewportSize({ width: 896, height: 390 });
          await expect
            .poll(() =>
              sheet.evaluate((el) => {
                const rect = el.getBoundingClientRect();
                return (
                  rect.top >= 24 &&
                  Math.abs(rect.left - 32) < 1 &&
                  Math.abs(rect.right - (innerWidth - 12)) < 1 &&
                  rect.bottom <= innerHeight
                );
              }),
            )
            .toBe(true);
          await page.screenshot({
            path: `test-results/notification-history/landscape-${theme}.png`,
          });
          await handle.click();
          await page
            .locator('[data-sheet-expanded]')
            .waitFor({ state: 'detached' });
        }
        await markFirstDone(page);
        await expect.poll(() => collapsed(page).count()).toBe(1);

        await page
          .getByRole('button', { name: 'Close inbox' })
          .click({ timeout: 3000 });
        await page.locator('#notification-history-title').waitFor({
          state: 'detached',
        });
        await page
          .getByTestId('toast-card')
          .getByRole('button', { name: 'Undo' })
          .click({ timeout: 3_000 });
        await page.getByText('Reopened').first().waitFor();

        await reopen(page);
        await page.getByText(FIRST).waitFor();
        await page.getByText(SECOND).waitFor();
        expect(await collapsed(page).count()).toBe(0);
        expect(await writes(page)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    }, 60_000);
  }
}

for (const theme of ['light', 'dark']) {
  test(`phone ${theme}: the bell sheet is modal, so Tab wraps from its last control to its first and Shift+Tab from its first to its last`, async () => {
    const { page, browser, errors } = await scrollBrowserFixture(fixture, [
      sdk,
      apiBase,
    ]);
    try {
      await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
        (window as unknown as { mount: () => void }).mount();
      }, theme);
      await page.getByText(FIRST).waitFor();
      const sheet = page.locator('.notification-history--sheet');
      await sheet.waitFor();
      // Let the surface take focus and register its trap.
      await page.waitForTimeout(400);

      const stops = await sheet.evaluate((panel) =>
        [
          ...panel.querySelectorAll<HTMLElement>(
            'button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ),
        ]
          .filter((el) => el.getClientRects().length > 0)
          .map((el, index) => {
            el.setAttribute('data-stop', String(index));
            return el.textContent?.trim() || el.getAttribute('aria-label');
          }),
      );
      expect(stops.length).toBeGreaterThan(2);
      const last = stops.length - 1;
      const where = () =>
        page.evaluate(() => {
          const el = document.activeElement;
          return {
            inside: Boolean(el?.closest('.notification-history--sheet')),
            stop: el?.getAttribute('data-stop') ?? null,
          };
        });

      // Last control: Tab lands on the first, and focus never leaves the sheet.
      await page.locator(`[data-stop="${last}"]`).focus();
      await page.keyboard.press('Tab');
      expect(await where()).toEqual({ inside: true, stop: '0' });

      // First control: Shift+Tab lands on the last.
      await page.keyboard.press('Shift+Tab');
      expect(await where()).toEqual({ inside: true, stop: String(last) });

      // And a full lap in each direction never leaves it.
      for (let press = 0; press < stops.length + 2; press += 1) {
        await page.keyboard.press('Tab');
        expect((await where()).inside).toBe(true);
      }
      for (let press = 0; press < stops.length + 2; press += 1) {
        await page.keyboard.press('Shift+Tab');
        expect((await where()).inside).toBe(true);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);
}
