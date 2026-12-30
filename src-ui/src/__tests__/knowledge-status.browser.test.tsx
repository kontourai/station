import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  captureSettledScreenshot,
  fixtureRequestScope,
  scrollBrowserFixture,
  serveStationFonts,
} from './scroll-browser-fixture';

// Mount the actual Customize page body and SDK readers. Only the surrounding
// shell and HTTP replies are fixtures. A real touch keeps its original point
// even if the status arrives between pointerdown and the synthesized click.
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
  import { _setApiBase } from '@kontourai/station-sdk';
  import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
  import { NavigationProvider } from '@/contexts/NavigationContext';
  import { KeyboardShortcutsProvider } from '@/contexts/KeyboardShortcutsContext';
  import { DialogHistoryHostBoundary } from '@/components/DialogHistoryHost';
  import { KnowledgeConnectionView } from '@/views/KnowledgeConnectionView';
  _setApiBase(location.origin);
  window.scope = { apiBase: location.origin, authorityKey: 'fixture', isCurrent: () => true };
  setClientCredentialResolver(() => ({ origin: location.origin, requestAuthority: window.scope }));
  const root = createRoot(document.getElementById('root'));
  let run = 0;
  window.mount = () => {
    root.render(
      <QueryClientProvider key={++run} client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
        <NavigationProvider><KeyboardShortcutsProvider><DialogHistoryHostBoundary>
          <main className="page page--narrow"><KnowledgeConnectionView /></main>
        </DialogHistoryHostBoundary></KeyboardShortcutsProvider></NavigationProvider>
      </QueryClientProvider>
    );
  };
`;

test('Knowledge status keeps Advanced under a finger through the whole tap', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [fixtureRequestScope],
    { isMobile: true, hasTouch: true },
    serveStationFonts,
  );
  try {
    await page.addStyleTag({
      content: ['../index.css', '../components/control-surfaces.css']
        .map((file) => resolveCssImports(resolve(import.meta.dirname, file)))
        .join('\n'),
    });
    // Font metrics determine whether a long value requires Show all.
    await page.evaluate(async () => {
      for (const font of ['400 13px "DM Sans"', '500 12px "Hanken Grotesk"'])
        if (!(await document.fonts.load(font)).length) throw Error(font);
    });
    const client = await page.context().newCDPSession(page);
    const advanced = page.getByRole('button', { name: /^Advanced\b/ });
    page.setDefaultTimeout(4000);
    await page.evaluate(() => {
      const targets: string[] = [];
      Reflect.set(window, 'takeTap', () => targets.splice(0));
      for (const type of ['pointerdown', 'pointerup', 'click']) {
        document.addEventListener(
          type,
          (event) => {
            const target = event.target as Element;
            const button = target.closest('button');
            const name =
              button?.textContent?.trim().split(' ·')[0] ?? target.tagName;
            targets.push(`${type} ${name}`);
          },
          true,
        );
      }
    });
    const store = {
      id: 'lancedb-builtin',
      name: 'Index',
      kind: 'model',
      type: 'lancedb',
      enabled: true,
      capabilities: ['vectordb'],
      config: { dataDir: '/index' },
    };
    const model = {
      id: 'embedding',
      name: 'Office',
      kind: 'model',
      type: 'ollama',
      enabled: true,
      capabilities: ['embedding'],
      config: { model: 'nomic-embed-text' },
    };
    const pictures = process.env.STATION_KNOWLEDGE_PICTURES;
    const capture = async (label: string) => {
      if (!pictures) return;
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        await captureSettledScreenshot(
          page,
          resolve(pictures, `${label}-${theme}.png`),
        );
      }
    };
    for (const [width, large] of [
      [390, false],
      [320, false],
      [320, true],
      [390, true],
      [1440, false],
    ] as const) {
      await page.evaluate((large) => {
        document.documentElement.style.setProperty(
          '--st-font-scale',
          large ? '1.25' : '1',
        );
      }, large);
      await page.setViewportSize({ width, height: 844 });
      for (const [when, outcome] of [
        ['during', 'ready'],
        ['before', 'ready'],
        ['after', 'ready'],
        ['during', 'empty'],
        ['during', 'refused'],
        ['during', 'failed'],
        ['during', 'blocked'],
        ['during', 'long'],
      ] as const) {
        const label = `${width}-${large ? 'large' : 'normal'}-${when}-${outcome}`;
        let release!: () => void;
        const pending = new Promise<void>((resolve) => {
          release = resolve;
        });
        const embedding =
          outcome === 'long'
            ? {
                ...model,
                config: {
                  model: 'mehrsprachiges-embeddings-modell-mit-langem-namen',
                },
              }
            : model;
        const blocked = outcome === 'blocked';
        const failure = outcome === 'refused' || outcome === 'failed';
        const status = {
          vectorDb: store,
          embedding: blocked ? null : embedding,
          stats:
            outcome === 'empty'
              ? { totalChunks: 0 }
              : {
                  totalChunks: 1204,
                  indexedProjectCount: 3,
                  lastIndexedAt: new Date().toISOString(),
                  lastIndexedProjectName:
                    outcome === 'long'
                      ? 'Dokumentation für internationale Forschungsprojekte'
                      : 'Acme Web',
                },
        };
        await page.route('**/api/**', async (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path === '/api/knowledge/status') {
            await pending;
            if (failure)
              return route.fulfill({
                status: outcome === 'refused' ? 403 : 500,
                json: { success: false, error: 'Unavailable' },
              });
            return route.fulfill({ json: { success: true, data: status } });
          }
          const data =
            path === '/api/connections'
              ? [
                  store,
                  blocked
                    ? {
                        ...model,
                        type: 'openai-compat',
                        config: { baseUrl: '' },
                      }
                    : embedding,
                ]
              : [];
          return route.fulfill({ json: { success: true, data } });
        });
        const requested = page.waitForRequest('**/api/knowledge/status');
        await page.evaluate(() => Reflect.get(window, 'mount')());
        await requested;
        await page.locator('.knowledge-status .skeleton').first().waitFor();
        await advanced.scrollIntoViewIfNeeded();
        const initial = await advanced.boundingBox();
        if (!initial) throw new Error(label);
        const answer = async () => {
          release();
          await page
            .getByText(
              failure
                ? "Couldn't load Knowledge."
                : blocked
                  ? 'Fix search model'
                  : outcome === 'empty'
                    ? 'Nothing yet'
                    : 'Last updated',
              { exact: true },
            )
            .waitFor();
        };
        if (when === 'during' && outcome === 'ready')
          await capture(`${width}-${large ? 'large' : 'normal'}-loading`);
        // Discard keyboard clicks from the preceding Show all check.
        await page.evaluate(() => Reflect.get(window, 'takeTap')());
        if (when === 'before') await answer();
        await client.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [
            {
              x: initial.x + initial.width / 2,
              y: initial.y + initial.height / 2,
            },
          ],
        });
        if (when === 'during') await answer();
        await client.send('Input.dispatchTouchEvent', {
          type: 'touchEnd',
          touchPoints: [],
        });
        if (when === 'after') await answer();
        const current = await advanced.boundingBox();
        const targets = await page.evaluate(() =>
          Reflect.get(window, 'takeTap')(),
        );
        const expanded = await advanced.getAttribute('aria-expanded');
        if (pictures) {
          console.log(label, targets, expanded, initial.y, current?.y);
          if (when === 'during') await capture(label);
        }
        expect
          .soft(
            {
              targets,
              expanded,
              y: current?.y,
            },
            label,
          )
          .toEqual({
            targets: [
              'pointerdown Advanced',
              'pointerup Advanced',
              'click Advanced',
            ],
            expanded: 'true',
            y: initial.y,
          });
        if (!failure) {
          const card = page.locator('.knowledge-status__result');
          const more = page.getByRole('button', {
            name: 'Show all',
            exact: true,
          });
          const needsMore = await card.evaluate(
            (element) => element.scrollHeight > element.clientHeight + 1,
          );
          expect(needsMore, label).toBe(outcome === 'long' && width < 1440);
          if (needsMore) {
            await more.waitFor();
            await card
              .getByRole('button', { name: 'Change search model' })
              .focus();
            await page.keyboard.press('Tab');
            expect(
              await more.evaluate((el) => el === document.activeElement),
              label,
            ).toBe(true);
            await page.keyboard.press('Enter');
            const less = page.getByRole('button', {
              name: 'Show less',
              exact: true,
            });
            await less.waitFor();
            expect(
              await less.evaluate((el) => el === document.activeElement),
              label,
            ).toBe(true);
            await capture(`${label}-end`);
          } else {
            expect.soft(await more.count(), label).toBe(0);
          }
          const fit = await card.evaluate((element) => {
            const button = element.querySelector(
              '.page-section__actions button',
            )!;
            const description = element.querySelector(
              '.page-section__description',
            )!;
            const sentence = document.createRange();
            sentence.selectNodeContents(description);
            const last = element.querySelector('dd:last-child')!;
            return {
              spaced:
                sentence.getBoundingClientRect().top -
                  button.getBoundingClientRect().bottom >=
                7,
              fits: element.scrollWidth <= element.clientWidth + 1,
              reachable:
                last.getBoundingClientRect().bottom <=
                element.getBoundingClientRect().bottom,
            };
          });
          expect
            .soft(fit, label)
            .toEqual({ spaced: true, fits: true, reachable: true });
          if (needsMore) {
            await page.keyboard.press('Enter');
            await more.waitFor();
            expect(
              await more.evaluate((el) => el === document.activeElement),
              label,
            ).toBe(true);
          }
        }
        await page.unroute('**/api/**');
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60000);
