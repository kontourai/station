import { dirname, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * Mark done in the bell offers the Notifications page's Undo, and that Undo has
 * to be reachable by a real press. The notice sits below the bell's own layer
 * (a passive notice never covers an open dialog), so a bell left open covers it
 * at desktop width (its tabs) and at phone width (its sheet overlay). jsdom has
 * no hit testing, so this composes the real bell, the real notice stack and the
 * real stylesheet in Chromium and presses Undo the way a person does: Playwright
 * refuses a click whose target another element intercepts.
 */
const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {ConnectionsProvider} from '@kontourai/station-connect';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {ToastProvider} from './src-ui/src/contexts/ToastContext';
  import {NotificationContainer} from './src-ui/src/components/notifications/NotificationContainer';
  import {NotificationHistory} from './src-ui/src/components/notifications/NotificationHistory';
  const stamp = new Date().toISOString();
  window.bell = {
    attention: {
      pendingCount: 1,
      items: [{
        id: 'session-failed:thread-boom',
        kind: 'session-failed',
        title: 'Upgrade the test runner',
        createdAt: stamp,
        updatedAt: stamp,
        openHref: '/?surface=activity&session=thread-boom',
        source: { threadId: 'thread-boom' },
      }],
    },
    writes: [],
  };
  function Bell() {
    const [open, setOpen] = React.useState(true);
    window.openBell = () => setOpen(true);
    return <NotificationHistory isOpen={open} onClose={() => setOpen(false)} onViewAll={() => {}} />;
  }
  let root;
  window.mount = () => {
    root?.unmount();
    window.bell.writes = [];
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

const sdk = override(
  /^@kontourai\/station-sdk$/,
  'bell-sdk',
  `
  export const useAttentionQuery = () => ({ data: window.bell.attention, error: undefined, isLoading: false, refetch: async () => ({}) });
  export const useNotificationsQuery = () => ({ data: [], error: undefined, isLoading: false, refetch: async () => ({}) });
  export const acknowledgeAttentionItem = async (id) => { window.bell.writes.push(['acknowledge', id]); };
  export const dismissNotification = async (id) => { window.bell.writes.push(['dismiss', id]); };
`,
);
const apiBase = override(
  /ApiBaseContext$/,
  'bell-api-base',
  `export const useApiBase = () => ({ apiBase: 'http://station.test', connectionId: 'bell-fixture' });`,
);

async function rowVisible(page: Page) {
  return page.getByText('Upgrade the test runner').count();
}

for (const [label, width, height] of [
  ['desktop', 1440, 900],
  ['phone', 390, 844],
] as const) {
  test(`${label}: Undo on a row marked done in the bell takes a real press and writes nothing`, async () => {
    const { page, browser, errors } = await scrollBrowserFixture(fixture, [
      sdk,
      apiBase,
    ]);
    try {
      await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await page.setViewportSize({ width, height });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((theme) => {
          document.documentElement.dataset.theme = theme;
          (window as unknown as { mount: () => void }).mount();
        }, theme);
        await page.getByText('Upgrade the test runner').waitFor();

        await page.getByRole('button', { name: 'Mark done' }).click();
        // The row is gone at once, and the write waits behind the notice.
        await expect.poll(() => rowVisible(page)).toBe(0);

        // A real press: Playwright refuses it when another element intercepts.
        await page
          .getByRole('button', { name: 'Undo' })
          .click({ timeout: 3_000 });
        await page.getByText('Reopened').first().waitFor();

        // The bell lists the row again, and no acknowledgment was written.
        await page.evaluate(() =>
          (window as unknown as { openBell: () => void }).openBell(),
        );
        await page.getByText('Upgrade the test runner').waitFor();
        const writes = await page.evaluate(
          () =>
            (window as unknown as { bell: { writes: unknown[] } }).bell.writes,
        );
        expect(writes).toEqual([]);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);
}
