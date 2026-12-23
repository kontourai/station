import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { expect as expectBrowser } from '@playwright/test';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const scope: Plugin = {
  name: 'history-without-third-party-archive',
  setup(builder) {
    builder.onResolve({ filter: /ApiBaseContext$/ }, async (args) => {
      if (args.pluginData?.real) return;
      const real = await builder.resolve(args.path, {
        resolveDir: args.resolveDir,
        kind: args.kind,
        pluginData: { real: true },
      });
      return { path: real.path, namespace: 'history-scope' };
    });
    builder.onLoad({ filter: /.*/, namespace: 'history-scope' }, (args) => ({
      contents: `export * from ${JSON.stringify(args.path)}; export const useHostRequestAuthorityScope = () => null;`,
      loader: 'tsx',
      resolveDir: dirname(args.path),
    }));
  },
};

const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {_setApiBase} from '@kontourai/station-sdk';
  import {ToastProvider} from './src-ui/src/contexts/ToastContext';
  import {ConversationHistory} from './src-ui/src/components/chat/ConversationHistory';
  _setApiBase('http://station.test');
  function History() {
    const [closed, setClosed] = React.useState(0);
    return <><output aria-label="History closed">{closed}</output>
      <div style={{height:360,display:'flex',maxWidth:700}}><div className="chat-dock__content-area">
      <ConversationHistory sessions={[]} activeSessionId={null}
        agents={[{slug:'station',name:'Station'}]} projects={[]}
        onTitleUpdate={()=>{}} onDelete={()=>{}} onSelect={()=>{}}
        onOpenConversation={()=>{}} onClose={()=>setClosed(value=>value+1)} />
      </div></div></>;
  }
  let root;
  window.mountHistory = () => {
    root?.unmount();
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    root = createRoot(document.getElementById('root'));
    root.render(<QueryClientProvider client={client}><ToastProvider><History /></ToastProvider></QueryClientProvider>);
  };
  window.mountHistory();
`;

for (const width of [320, 390, 1024, 1440]) {
  for (const state of ['empty', 'load-more', 'retry'] as const) {
    test(`History ${state} at ${width}px keeps a reachable 44px action in a short dock`, async () => {
      let olderReads = 0;
      let successfulOlderReads = 0;
      let allowOlder = false;
      const unexpected: string[] = [];
      const { browser, page, errors } = await scrollBrowserFixture(
        fixture,
        [scope],
        {
          viewport: { width, height: 900 },
          hasTouch: width < 1440,
          isMobile: width < 768,
        },
        async (page) => {
          await page.route('http://station.test/api/**', async (route) => {
            const request = route.request();
            const url = new URL(request.url());
            if (
              request.method() !== 'GET' ||
              url.pathname !== '/api/conversations'
            ) {
              unexpected.push(`${request.method()} ${url.pathname}`);
              await route.abort();
              return;
            }
            const older = url.searchParams.has('cursor');
            if (older) olderReads++;
            if (older && !allowOlder) {
              await route.fulfill({
                status: 503,
                json: { success: false, error: 'Offline' },
              });
              return;
            }
            if (older) successfulOlderReads++;
            await route.fulfill({
              json: {
                success: true,
                data: {
                  items:
                    state === 'empty'
                      ? []
                      : Array.from({ length: older ? 1 : 12 }, (_, index) => ({
                          id: older ? 'older' : `newest-${index}`,
                          source: 'runtime',
                          title: older
                            ? 'Older conversation'
                            : `Newest conversation ${index}`,
                          agentSlug: 'station',
                          mutable: false,
                          canRename: true,
                          messageCount: 2,
                          createdAt: '2026-11-01T12:00:00Z',
                          updatedAt: older
                            ? '2026-10-01T12:00:00Z'
                            : '2026-11-01T12:00:00Z',
                        })),
                  hasMore: state !== 'empty' && !older,
                  ...(state !== 'empty' && !older
                    ? { nextCursor: 'older' }
                    : {}),
                },
              },
            });
          });
        },
      );
      try {
        const artifacts = resolve('.surface/conversation-history-controls');
        await mkdir(artifacts, { recursive: true });
        const css = resolveCssImports(resolve('src-ui/src/index.css'));
        for (const theme of ['dark', 'light']) {
          olderReads = 0;
          successfulOlderReads = 0;
          allowOlder = false;
          if (theme === 'dark') await page.addStyleTag({ content: css });
          await page.evaluate((theme) => {
            document.documentElement.dataset.theme = theme;
          }, theme);
          await page.evaluate('window.mountHistory()');
          if (state === 'retry') {
            await page
              .getByRole('button', { name: 'Load more', exact: true })
              .click();
            await expectBrowser(page.getByRole('alert')).toHaveText(
              "Couldn't load older conversations. Try again.",
              { timeout: 15_000 },
            );
          }
          const label =
            state === 'empty'
              ? 'Start a chat'
              : state === 'retry'
                ? 'Retry'
                : 'Load more';
          const action = page.getByRole('button', { name: label, exact: true });
          await action.waitFor();
          await action.scrollIntoViewIfNeeded();
          if (state !== 'empty') {
            expect(
              await page
                .locator('.conversation-history__list')
                .evaluate(
                  (element) => element.scrollHeight > element.clientHeight,
                ),
            ).toBe(true);
          }
          const box = await action.boundingBox();
          expect(box).not.toBeNull();
          expect(box!.width).toBeGreaterThanOrEqual(43.5);
          expect(box!.height).toBeGreaterThanOrEqual(43.5);
          expect(
            await page
              .locator('.conversation-history')
              .evaluate(
                (element) => element.scrollWidth <= element.clientWidth,
              ),
          ).toBe(true);
          expect(
            await action.evaluate((element) => {
              const box = element.getBoundingClientRect();
              return [
                [-18, -18],
                [18, -18],
                [-18, 18],
                [18, 18],
              ].every(([horizontal, vertical]) => {
                const hit = document.elementFromPoint(
                  box.x + box.width / 2 + horizontal,
                  box.y + box.height / 2 + vertical,
                );
                return (
                  hit !== null && (hit === element || element.contains(hit))
                );
              });
            }),
          ).toBe(true);
          await page
            .getByRole('button', { name: 'Close history', exact: true })
            .focus();
          for (let step = 0; step < 64; step++) {
            await page.keyboard.press('Tab');
            if (
              await action.evaluate(
                (element) => element === document.activeElement,
              )
            )
              break;
          }
          await expectBrowser(action).toBeFocused();
          expect(
            await action.evaluate((element) =>
              element.matches(':focus-visible'),
            ),
          ).toBe(true);
          expect(
            await action.evaluate(
              (element) => getComputedStyle(element).outlineStyle,
            ),
          ).not.toBe('none');
          expect(
            await action.evaluate((element) => {
              const outline = getComputedStyle(element);
              return (
                Number.parseFloat(outline.outlineWidth) > 0 &&
                outline.outlineColor !== 'rgba(0, 0, 0, 0)'
              );
            }),
          ).toBe(true);
          await page.screenshot({
            path: resolve(artifacts, `${state}-${width}-${theme}.png`),
            fullPage: true,
          });
          const position = { x: box!.width / 2, y: box!.height / 2 + 18 };
          if (state === 'retry') allowOlder = true;
          if (width < 1440) await action.tap({ position });
          else await page.keyboard.press('Enter');
          if (state === 'empty')
            await expectBrowser(
              page.getByRole('status', { name: 'History closed' }),
            ).toHaveText('1');
          else if (state === 'load-more')
            await expectBrowser(
              page.getByRole('button', { name: 'Retry', exact: true }),
            ).toBeVisible({ timeout: 15_000 });
          else {
            // The row's buttons have their own room, never its text's.
            const overlap = await page.evaluate(() =>
              [...document.querySelectorAll('.session-item')].some((row) => {
                const text = row
                  .querySelector('.session-item__content')!
                  .getBoundingClientRect();
                const buttons = row
                  .querySelector('.session-item__actions')!
                  .getBoundingClientRect();
                return buttons.width === 0 || text.right > buttons.left + 0.5;
              }),
            );
            expect(overlap).toBe(false);
            const older = page
              .locator('.session-item__title-row')
              .filter({ hasText: 'Older conversation' });
            await older.waitFor({ state: 'attached' });
            await older.scrollIntoViewIfNeeded();
            await expectBrowser(older).toBeVisible();
            await page
              .getByText('No more conversations', { exact: true })
              .scrollIntoViewIfNeeded();
            await expectBrowser(
              page.getByText('No more conversations', { exact: true }),
            ).toBeVisible();
            expect(olderReads).toBeGreaterThanOrEqual(2);
            expect(successfulOlderReads).toBe(1);
          }
        }
        expect(unexpected).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    }, 90_000);
  }
}
