import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import {
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * Where a finished-turn notice stands over a page, in Chromium with the real
 * container and stylesheet: under the app toolbar on a desktop, over it on a
 * phone and clear of the page's first control, the same distance from both side
 * edges. It is one row at every width, with its action and close beside the
 * text on the same centre line. It floats over the page and is not a decision,
 * so a custom appearance stays on while it shows.
 * Set STATION_UI_EVIDENCE_DIR to keep the PNGs.
 */

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const EVIDENCE = process.env.STATION_UI_EVIDENCE_DIR;

const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {ConnectionsProvider} from '@kontourai/station-connect';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {ToastProvider, toastStore} from './src-ui/src/contexts/ToastContext';
  import {NotificationContainer} from './src-ui/src/components/notifications/NotificationContainer';
  import {mountedDecisionSurfaces} from './src-ui/src/lib/custom-appearance/decision-surfaces';
  window.opened = 0;
  window.decisions = () => mountedDecisionSurfaces();
  window.finish = () => toastStore.showTurnActivity({
    sessionId: 'thread-1',
    message: 'OpenCode finished',
    conversationTitle: 'New chat',
    failed: false,
    onNavigate: () => { window.opened += 1; },
  });
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
      <ConnectionsProvider defaultUrl={location.origin}><NavigationProvider><ToastProvider>
        <header className="app-toolbar" id="toolbar">Station</header>
        <main className="fixture-page">
          {Array.from({length: 12}, (_, i) => <section key={i} className="fixture-card">Theme {i + 1}</section>)}
        </main>
        <NotificationContainer/>
      </ToastProvider></NavigationProvider></ConnectionsProvider>
    </QueryClientProvider>);
`;

const PAGE_CSS = `
  body { margin: 0; background: var(--k-bg); color: var(--k-text); font-family: var(--k-font-ui); }
  .fixture-page { display: grid; grid-template-columns: 1fr 1fr; gap: var(--k-space-3); padding: var(--k-space-3); }
  .fixture-card { padding: var(--k-space-5); border: 1px solid var(--k-line); border-radius: var(--k-radius-card); background: var(--k-panel); }
`;

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

for (const [label, width, height] of [
  ['phone', 390, 844],
  ['desktop', 1440, 900],
] as const) {
  test(`${label}: a finished-turn notice is one row ${label === 'phone' ? 'over' : 'under'} the toolbar, inside the edges, and leaves custom appearance on`, async () => {
    if (!chromiumIsInstalled(REPO_ROOT))
      throw new Error(
        'Playwright Chromium is not installed in this worktree; install it with `npm run install:playwright`.',
      );
    const phone = label === 'phone';
    const { page, browser, errors } = await scrollBrowserFixture(fixture, [], {
      viewport: { width, height },
      ...(phone ? { hasTouch: true, isMobile: true } : {}),
    });
    try {
      // The app's sheet goes first, as in the app, where a component's own
      // sheet follows it and wins a tie.
      await page.evaluate(
        (css) => {
          const style = document.createElement('style');
          style.textContent = css;
          document.head.prepend(style);
        },
        resolveCssImports(resolve(REPO_ROOT, 'src-ui/src/index.css')) +
          PAGE_CSS,
      );
      await page.evaluate(() => (window as unknown as Fixture).finish());
      const card = page.getByTestId('toast-card');
      await card.waitFor();
      // The enter motion has to finish before its box is its resting one.
      await page.waitForTimeout(600);
      for (const theme of ['dark', 'light']) {
        await page.evaluate((mode) => {
          document.documentElement.dataset.theme = mode;
        }, theme);
        if (!EVIDENCE) continue;
        mkdirSync(EVIDENCE, { recursive: true });
        await page.screenshot({
          path: resolve(EVIDENCE, `toast-${width}-${theme}.png`),
          animations: 'disabled',
        });
      }
      const box = (selector: string) =>
        page.evaluate((query) => {
          const r = document.querySelector(query)!.getBoundingClientRect();
          return {
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
            width: r.width,
            height: r.height,
          };
        }, selector) as Promise<Box>;
      const toolbar = await box('#toolbar');
      const toast = await box('[data-testid="toast-card"]');
      const open = await box('.toast-card__action');
      const close = await box('.toast-card__dismiss');
      const text = await box('.toast-card__content');
      const firstCard = await box('.fixture-card');
      const centre = (part: Box) => (part.top + part.bottom) / 2;

      // The card can fit while its scrolling stack extends past the screen.
      const stack = await box('[data-testid="toast-stack"]');
      expect(stack.left).toBeGreaterThanOrEqual(0);
      expect(stack.right).toBeLessThanOrEqual(width);

      // One row: the text, then Open, then ×, on one centre line.
      expect(toast.height).toBeLessThanOrEqual(56);
      for (const part of [text, open, close])
        expect(Math.abs(centre(part) - centre(toast))).toBeLessThanOrEqual(1);
      expect(open.left).toBeGreaterThanOrEqual(text.right);
      expect(close.left).toBeGreaterThanOrEqual(open.right);
      expect(close.right).toBeLessThanOrEqual(toast.right);

      if (phone) {
        // Over the toolbar for its few seconds, and never over the page's
        // first control.
        expect(toast.top).toBe(toolbar.top + 4);
        expect(toast.bottom).toBeLessThanOrEqual(firstCard.top);
        expect(toast.left).toBe(8);
        expect(toast.right).toBe(width - 8);
        for (const control of [open, close])
          expect(control.height).toBeGreaterThanOrEqual(44);
        expect(close.width).toBeGreaterThanOrEqual(44);
      } else {
        // Under the toolbar, never over it.
        expect(Math.round(toast.top - toolbar.bottom)).toBe(8);
        expect(toast.width).toBe(400);
        expect(toast.right).toBe(width - 20);
      }

      // Open only goes to the chat: nothing here pauses a custom appearance.
      expect(
        await page.evaluate(() => (window as unknown as Fixture).decisions()),
      ).toEqual([]);
      await page.getByRole('button', { name: 'Open', exact: true }).click();
      expect(
        await page.evaluate(() => (window as unknown as Fixture).opened),
      ).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);
}

interface Fixture {
  finish(): void;
  decisions(): string[];
  opened: number;
}
