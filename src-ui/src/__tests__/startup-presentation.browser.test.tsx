import { readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { chromium, type Locator, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';

const ROOT = resolve(import.meta.dirname, '../../..');
const ORIGIN = 'http://station.test';

declare global {
  interface Window {
    startupFixture: {
      ready(): void;
      wait(message?: string): void;
      showActions(): void;
      fail(): void;
      admit(): void;
      motion(value: 'reduce' | 'system'): void;
      nativeReads: number;
      glyphs: number[];
    };
  }
}

describe('cold-launch presentation in the browser', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let javascript: string;
  let css: string;
  beforeAll(async () => {
    browser = await chromium.launch();
    const bundled = await build({
      stdin: {
        resolveDir: ROOT,
        loader: 'tsx',
        contents: `
          import React, {StrictMode, useState} from 'react';
          import {createRoot} from 'react-dom/client';
          import {createPortal} from 'react-dom';
          import {flushSync} from 'react-dom';
          import AccessDoubtCheck from './src-ui/src/components/AccessDoubtCheck';
          import {StartupHandoff} from './src-ui/src/components/StartupHandoff';
          import {StartupScreen} from './src-ui/src/components/StartupScreen';
          import {SplitPaneLayout} from './src-ui/src/components/SplitPaneLayout';
          import {applyMotion} from './src-ui/src/lib/display-preferences';
          import {observeInitialStartupVisibility} from './src-ui/src/platform/native/startupPresentation';
          let admitted = new URL(location.href).searchParams.get('native') !== 'covered';
          const fixture = window.startupFixture = {nativeReads: 0, glyphs: [], admit(){admitted = true}};
          fixture.motion = value => applyMotion(document.documentElement, value);
          window.fixtureAdapter = {
            platform: new URL(location.href).searchParams.has('native') ? 'tauri' : 'web',
            async getCapabilityReport(){return {status:'ok',value:{platform:'macos'}}},
            async isStartupWindowAdmitted(){fixture.nativeReads++; return {status:'ok',value:admitted}}
          };
          observeInitialStartupVisibility();
          const paint = CanvasRenderingContext2D.prototype.fillText;
          CanvasRenderingContext2D.prototype.fillText = function(...args){
            if(args[0] === 'tation') fixture.glyphs.push(this.globalAlpha);
            return paint.apply(this,args);
          };
          function App(){
            const [phase,setPhase] = useState(new URL(location.href).searchParams.has('fast') ? 'ready' : 'waiting');
            const [message,setMessage] = useState(new URL(location.href).searchParams.get('message') ?? 'Preparing this device');
            fixture.ready = () => flushSync(() => setPhase('ready'));
            fixture.wait = text => flushSync(() => {
              if (typeof text === 'string') setMessage(text);
              setPhase('waiting');
            });
            fixture.showActions = () => flushSync(() => setPhase('actions'));
            fixture.fail = () => flushSync(() => setPhase('failed'));
            if (phase === 'actions') return <div className="access-doubt" data-access-checking><AccessDoubtCheck connectionId="fixture" signedOut /></div>;
            if (phase === 'waiting') return <><StartupHandoff/><StartupScreen message={message}/></>;
            return <><StartupHandoff/>{phase === 'failed' ? <div role="alert"><button>Reload Station</button></div> : new URL(location.href).searchParams.has('sheet') ? <SplitPaneLayout label="agents" title="Agents" items={[]} selectedId="new" onSelect={()=>{}} onSearch={()=>{}} onDeselect={fixture.wait} unselectedDetailOpen><h3>New agent</h3></SplitPaneLayout> : <><button onClick={fixture.wait}>Ready workspace</button>{createPortal(<button id="portal-action" style={{position:'fixed',inset:0,zIndex:10000}} onClick={fixture.wait}>Portal action</button>,document.body)}</>}</>;
          }
          const mount = () => flushSync(() => createRoot(document.getElementById('root')).render(<StrictMode><App/></StrictMode>));
          if (new URL(location.href).searchParams.has('late')) fixture.ready = mount;
          else mount();
        `,
      },
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      write: false,
      outdir: '/virtual',
      define: { 'process.env.NODE_ENV': '"development"' },
      plugins: [
        {
          name: 'native-host-fixture',
          setup(builder) {
            builder.onResolve(
              { filter: /\/contexts\/ApiBaseContext$/ },
              () => ({
                path: 'scope',
                namespace: 'fixture',
              }),
            );
            builder.onLoad({ filter: /^scope$/, namespace: 'fixture' }, () => ({
              contents:
                'const scope = {apiBase: location.origin}; export const useHostRequestAuthorityScope = () => scope;',
            }));
            builder.onResolve(
              { filter: /\/contexts\/NavigationContext$/ },
              () => ({
                path: 'navigation',
                namespace: 'fixture',
              }),
            );
            builder.onResolve({ filter: /^\.\/index$/ }, (args) =>
              args.importer
                .replaceAll('\\', '/')
                .endsWith('/native/startupPresentation.ts')
                ? { path: 'native-host', namespace: 'fixture' }
                : undefined,
            );
            builder.onLoad(
              { filter: /^navigation$/, namespace: 'fixture' },
              () => ({
                contents:
                  'export const useNavigationActions = () => ({navigate(){}});',
              }),
            );
            builder.onLoad(
              { filter: /^native-host$/, namespace: 'fixture' },
              () => ({
                contents:
                  'export const nativePlatformPromise = Promise.resolve().then(() => window.fixtureAdapter);',
              }),
            );
          },
        },
      ],
    });
    javascript = bundled.outputFiles.find((file) =>
      file.path.endsWith('.js'),
    )!.text;
    css =
      resolveCssImports(
        resolve(ROOT, 'src-ui/src/components/startup-screen.css'),
      ) +
      (bundled.outputFiles.find((file) => file.path.endsWith('.css'))?.text ??
        '') +
      '#root {display:flex;height:100vh;}';
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function open({
    query = '',
    reduced = false,
    viewport = { width: 1280, height: 720 },
    largeText = false,
    withAppStyles = false,
    dark = false,
    stationReduced = false,
    missingDisplayFont = false,
    lostMark = false,
    refuseDisplayFont = false,
  } = {}) {
    const page = await browser.newPage({
      colorScheme: dark ? 'dark' : 'light',
      reducedMotion: reduced ? 'reduce' : 'no-preference',
      viewport,
    });
    const epoch = new Date('2026-10-15T00:00:00Z');
    await page.clock.install({ time: epoch });
    await page.clock.pauseAt(epoch);
    if (stationReduced || largeText)
      await page.addInitScript(
        (values) => {
          localStorage.setItem(
            'station-device-settings-v1',
            JSON.stringify({ version: 1, values }),
          );
        },
        {
          motion: stationReduced ? 'reduce' : undefined,
          textSize: largeText ? 130 : undefined,
        },
      );
    const appStyles = withAppStyles
      ? resolveCssImports(resolve(ROOT, 'src-ui/src/index.css')) +
        resolveCssImports(
          resolve(ROOT, 'src-ui/src/components/AccessDoubtGate.css'),
        )
      : '';
    const html = readFileSync(
      resolve(ROOT, 'src-ui/index.html'),
      'utf8',
    ).replace('/src/boot.ts', '/fixture.js');
    const fontErrors: string[] = [];
    await page.route(`${ORIGIN}/**`, async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/')
        return route.fulfill({ contentType: 'text/html', body: html });
      if (path === '/fixture.js')
        return route.fulfill({
          contentType: 'text/javascript',
          body: javascript,
        });
      if (path.endsWith('.css'))
        return route.fulfill({
          contentType: 'text/css',
          body: missingDisplayFont
            ? `${css}.station-startup { --k-font-display: initial; }`
            : css + appStyles,
        });
      if (path.endsWith('.woff2')) {
        if (refuseDisplayFont && basename(path).startsWith('fraunces-'))
          return route.abort('failed');
        const fontPath = path.startsWith('/fonts/')
          ? resolve(ROOT, 'src-ui/public', path.slice(1))
          : resolve(
              ROOT,
              'node_modules/@kontourai/ui/tokens/fonts',
              basename(path),
            );
        let body: Buffer;
        try {
          body = readFileSync(fontPath);
        } catch (error) {
          fontErrors.push(
            `Cannot load startup fixture font ${route.request().url()} from ${fontPath}: ${error}`,
          );
          return route.abort('failed');
        }
        return route.fulfill({ contentType: 'font/woff2', body });
      }
      if (lostMark && path.startsWith('/favicon')) return route.abort('failed');
      if (path === '/startup-theme.js' || path.startsWith('/favicon'))
        return route.fulfill({
          body: readFileSync(resolve(ROOT, 'src-ui/public', path.slice(1))),
        });
      throw new Error(`Unexpected startup fixture resource: ${path}`);
    });
    await page.goto(`${ORIGIN}/${query}`);
    await page.waitForFunction(
      () => window.startupFixture?.ready !== undefined,
    );
    await page.evaluate(() => document.fonts.ready);
    if (fontErrors.length > 0) {
      await page.close();
      throw new Error(fontErrors.join('\n'));
    }
    return page;
  }

  const intro = (page: Page) =>
    page.locator('.station-startup-frame[open] > .station-startup');

  test('the shared presentation imports without browser globals', async () => {
    expect(typeof globalThis.document).toBe('undefined');
    const presentation = await import('../lib/startup-presentation');
    expect(presentation.initialStartupIsActive()).toBe(false);
  });

  test.each([false, true])(
    'the startup message keeps its type when the app styles arrive, large text=%s',
    async (largeText) => {
      const page = await open({ largeText });
      try {
        const message = page.locator('.station-startup__message');
        const type = () =>
          message.evaluate((node) => {
            const { fontFamily, fontSize } = getComputedStyle(node);
            return { family: fontFamily, size: Number.parseFloat(fontSize) };
          });
        const initial = await type();
        expect(initial.family.split(',')[0]).toBe('"DM Sans"');
        expect(initial.size).toBeCloseTo(largeText ? 18.2 : 14);
        expect(
          await page.evaluate(() =>
            Array.from(document.fonts).some(
              (face) =>
                /^"?DM Sans"?$/.test(face.family) && face.status === 'loaded',
            ),
          ),
        ).toBe(true);

        await page.addStyleTag({
          content: resolveCssImports(resolve(ROOT, 'src-ui/src/index.css')),
        });
        expect(await type()).toEqual(initial);
      } finally {
        await page.close();
      }
    },
  );

  test.each(['missing display token', 'refused font download'])(
    'paints the wordmark despite a %s',
    async (reason) => {
      const refuseDisplayFont = reason === 'refused font download';
      const page = await open({
        missingDisplayFont: !refuseDisplayFont,
        refuseDisplayFont,
      });
      try {
        await page.clock.runFor(1200);
        if (refuseDisplayFont) {
          expect(
            await page.evaluate(() =>
              Array.from(document.fonts).some(
                (face) => face.status === 'error',
              ),
            ),
          ).toBe(true);
        }
        expect(
          await page.evaluate(() => window.startupFixture.glyphs.length),
        ).toBeGreaterThan(0);
        expect(await page.pageErrors()).toEqual([]);
      } finally {
        await page.close();
      }
    },
  );

  test.each([
    [390, 844, false],
    [320, 568, true],
    [844, 390, true],
    [844, 280, false],
    [1440, 900, false],
    [1440, 900, true],
  ] as const)(
    'loading text stays put at %i × %i, dark=%s',
    async (width, height, dark) => {
      const page = await open({ dark });
      try {
        await page.setViewportSize({ width, height });
        for (const selector of [
          '.station-startup__message',
          '.station-preparing__message',
        ]) {
          const message = page.locator(selector);
          const canvas = page.locator('.station-startup__canvas');
          expect(await canvas.getAttribute('data-ready')).toBeNull();
          const first = await message.evaluate((node) => {
            for (const animation of node.getAnimations()) {
              animation.pause();
              animation.currentTime = 0;
            }
            return node.getBoundingClientRect().top;
          });
          // The track's top-right corner starts its downward edge. The
          // label sits four track heights below it, even on short windows.
          await canvas.evaluate((node) => {
            const context = (node as HTMLCanvasElement).getContext('2d')!;
            const arcTo = context.arcTo.bind(context);
            context.arcTo = (x, y, endX, endY, radius) => {
              if (endY > y)
                node.setAttribute('data-label-y', String(y + 8 * radius));
              arcTo(x, y, endX, endY, radius);
            };
          });
          await page.clock.runFor(1300);
          expect(await canvas.getAttribute('data-ready')).toBe('true');
          const last = await message.evaluate((node) => {
            for (const animation of node.getAnimations()) animation.finish();
            return node.getBoundingClientRect().top;
          });
          expect.soft(last, selector).toBe(first);
          const target = await canvas.getAttribute('data-label-y');
          expect(target).not.toBeNull();
          expect.soft(last, selector).toBeCloseTo(Number(target), 1);
          if (selector === '.station-startup__message') {
            await page.evaluate(() => window.startupFixture.ready());
            await page.clock.runFor(170);
            await page.evaluate(() => window.startupFixture.wait());
          }
        }
      } finally {
        await page.close();
      }
    },
  );

  test.each([
    [320, 568],
    [390, 844],
    [1440, 900],
  ] as const)(
    'long waits and actions stay in reach with large text at %i × %i',
    async (width, height) => {
      const message =
        'Starting took longer than expected. Station is still trying.';
      const page = await open({
        query: `?message=${encodeURIComponent(message)}`,
        viewport: { width, height },
        largeText: true,
        withAppStyles: true,
      });
      try {
        const canvas = page.locator('.station-startup__canvas');
        const steady = async (duration: number, ...items: Locator[]) => {
          await page.evaluate(() => document.fonts.ready);
          const boxes = () =>
            Promise.all(
              items.map((item) =>
                item.evaluate((node) => {
                  const { top, right, bottom, left } =
                    node.getBoundingClientRect();
                  return { top, right, bottom, left };
                }),
              ),
            );
          expect(await canvas.getAttribute('data-ready')).toBeNull();
          const before = await boxes();
          await page.clock.runFor(duration);
          expect(await canvas.getAttribute('data-ready')).toBe('true');
          expect(await boxes()).toEqual(before);
          for (const box of before) {
            expect(box.left).toBeGreaterThanOrEqual(0);
            expect(box.right).toBeLessThanOrEqual(width);
            expect(box.top).toBeGreaterThan(height / 2);
            expect(box.bottom).toBeLessThanOrEqual(height);
          }
          return before;
        };
        const wait = page.locator('.station-startup__message');
        expect(await wait.textContent()).toBe(message);
        expect(
          await wait.evaluate((node) =>
            Number.parseFloat(getComputedStyle(node).fontSize),
          ),
        ).toBeCloseTo(14 * 1.3);
        const [first] = await steady(1300, wait);
        await page.evaluate(() => window.startupFixture.ready());
        await page.clock.runFor(170);
        const connection =
          'Waiting for the connection. Station opens by itself.';
        await page.evaluate(
          (text) => window.startupFixture.wait(text),
          connection,
        );
        const status = page.locator('.station-preparing__message');
        expect(await status.textContent()).toBe(connection);
        const [later] = await steady(500, status);
        expect(later.top).toBe(first.top);

        await page.evaluate(() => window.startupFixture.showActions());
        const title = page.getByRole('heading', { name: 'Sign in again' });
        const link = page.getByRole('link', { name: /^Sign in/ });
        const retry = page.getByRole('button', { name: 'Try again' });
        // Paint the mark before the first automatic recheck (at least 750 ms).
        const [heading, description, primary, secondary] = await steady(
          500,
          title,
          status,
          link,
          retry,
        );
        expect(heading.top).toBe(first.top);
        expect(heading.bottom).toBeLessThanOrEqual(description.top);
        expect(description.bottom).toBeLessThanOrEqual(
          Math.min(primary.top, secondary.top),
        );
        expect(
          primary.right <= secondary.left || primary.bottom <= secondary.top,
        ).toBe(true);
        for (const control of [link, retry]) {
          expect(
            await control.evaluate((node) => {
              const { x, y, width, height } = node.getBoundingClientRect();
              return node.contains(
                document.elementFromPoint(x + width / 2, y + height / 2),
              );
            }),
          ).toBe(true);
        }
        expect(await page.pageErrors()).toEqual([]);
      } finally {
        await page.close();
      }
    },
  );

  test('a mobile detail opened behind the intro receives its initial keyboard focus after handoff', async () => {
    const page = await open({
      query: '?sheet',
      viewport: { width: 390, height: 844 },
    });
    try {
      await page.clock.runFor(100);
      await page.evaluate(() => window.startupFixture.ready());
      await page.clock.runFor(1100);
      expect(await intro(page).count()).toBe(0);
      expect(
        await page.getByRole('heading', { name: 'New agent' }).count(),
      ).toBe(1);
      const back = page.getByRole('button', { name: '← Back to list' });
      expect(await back.count()).toBe(1);
      expect(
        await back.evaluate((button) => button === document.activeElement),
      ).toBe(true);
      await page.keyboard.press('Enter');
      expect(
        await page
          .getByRole('status', { name: 'Preparing this device' })
          .count(),
      ).toBe(1);
    } finally {
      await page.close();
    }
  });

  test('a visible intro completes the word before a brief fade, without waiting for loading effects', async () => {
    const page = await open();
    try {
      await page.clock.runFor(100);
      expect(
        await intro(page).locator('canvas').getAttribute('data-ready'),
      ).toBe('true');
      await page.evaluate(() => window.startupFixture.ready());
      await page.clock.runFor(700);
      expect(await intro(page).count()).toBe(1);
      expect(
        await page.evaluate(
          () =>
            document
              .elementFromPoint(innerWidth / 2, innerHeight / 2)
              ?.closest('.station-startup') !== null,
        ),
      ).toBe(true);
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.id)).not.toBe(
        'portal-action',
      );
      expect(
        await page
          .locator('#root')
          .evaluate((root) => root instanceof HTMLElement && root.inert),
      ).toBe(true);
      await page.clock.runFor(250);
      expect(await intro(page).getAttribute('class')).toContain(
        'station-startup--leaving',
      );
      expect(
        await page.evaluate(() => window.startupFixture.glyphs.slice(-6)),
      ).toEqual([1, 1, 1, 1, 1, 1]);
      await page.clock.runFor(170);
      expect(await intro(page).count()).toBe(0);
      expect(
        await page
          .locator('#root')
          .evaluate((root) => root instanceof HTMLElement && root.inert),
      ).toBe(false);
      await page.getByRole('button', { name: 'Portal action' }).click();
      expect(await intro(page).count()).toBe(0);
      expect(
        await page
          .getByRole('status', { name: 'Preparing this device' })
          .count(),
      ).toBe(1);
    } finally {
      await page.close();
    }
  });

  test.each([false, true])(
    'a ready app skips an unseen intro, reduced motion=%s',
    async (reduced) => {
      const page = await open({ query: '?fast', reduced });
      try {
        expect(await intro(page).count()).toBe(0);
        expect(
          await page.getByRole('button', { name: 'Ready workspace' }).count(),
        ).toBe(1);
        expect(
          await page
            .locator('#root')
            .evaluate((root) => root instanceof HTMLElement && root.inert),
        ).toBe(false);
      } finally {
        await page.close();
      }
    },
  );

  test('slow loading can continue indefinitely, but readiness after the intro exits immediately', async () => {
    const page = await open();
    try {
      await page.clock.runFor(3500);
      expect(await intro(page).count()).toBe(1);
      await page.evaluate(() => window.startupFixture.ready());
      await page.clock.runFor(170);
      expect(await intro(page).count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  test('a mark that did not arrive never leaves an empty page: the splash stays until the App is ready', async () => {
    const page = await open({ lostMark: true });
    try {
      await page.clock.runFor(3500);
      expect(await intro(page).textContent()).toContain(
        'Preparing this device',
      );
      await page.evaluate(() => window.startupFixture.ready());
      await page.clock.runFor(1);
      expect(await intro(page).count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  test('reduced motion and startup recovery do not wait for a running intro', async () => {
    for (const failure of [false, true]) {
      const page = await open({ reduced: !failure });
      try {
        await page.clock.runFor(100);
        await page.evaluate(
          (failed) =>
            failed
              ? window.startupFixture.fail()
              : window.startupFixture.ready(),
          failure,
        );
        expect(await intro(page).count()).toBe(0);
        expect(
          await page
            .locator('#root')
            .evaluate((root) => root instanceof HTMLElement && root.inert),
        ).toBe(false);
        if (failure)
          expect(
            await page.getByRole('button', { name: 'Reload Station' }).count(),
          ).toBe(1);
      } finally {
        await page.close();
      }
    }
  });

  test('cached Station Reduced paints a static lockup and hands off immediately when ready', async () => {
    const page = await open({ stationReduced: true });
    try {
      expect(await page.locator('html').getAttribute('data-motion')).toBe(
        'reduce',
      );
      expect(
        await page.evaluate(
          () => matchMedia('(prefers-reduced-motion: reduce)').matches,
        ),
      ).toBe(false);
      await page.clock.runFor(100);
      expect(
        await intro(page).locator('canvas').getAttribute('data-ready'),
      ).toBe('true');
      const glyphs = await page.evaluate(() => window.startupFixture.glyphs);
      expect(glyphs.length).toBeGreaterThan(0);
      expect.soft(glyphs.slice(-6)).toEqual([1, 1, 1, 1, 1, 1]);
      await page.clock.runFor(100);
      expect
        .soft(await page.evaluate(() => window.startupFixture.glyphs.length))
        .toBe(glyphs.length);
      expect(await intro(page).count()).toBe(1);
      await page.evaluate(() => window.startupFixture.ready());
      expect(await intro(page).count()).toBe(0);
      expect(
        await page
          .locator('#root')
          .evaluate((root) => root instanceof HTMLElement && root.inert),
      ).toBe(false);
    } finally {
      await page.close();
    }
  });

  test.each(['waiting', 'ready', 'fading'] as const)(
    'live Station Reduced respects pending work and immediately releases a %s intro',
    async (phase) => {
      const page = await open();
      try {
        await page.clock.runFor(100);
        expect(
          await intro(page).locator('canvas').getAttribute('data-ready'),
        ).toBe('true');
        expect(
          await page.evaluate(() => window.startupFixture.glyphs.length),
        ).toBeGreaterThan(0);
        if (phase !== 'waiting')
          await page.evaluate(() => window.startupFixture.ready());
        if (phase === 'fading') {
          await page.clock.runFor(950);
          expect(await intro(page).getAttribute('class')).toContain(
            'station-startup--leaving',
          );
        }
        await page.evaluate(() => window.startupFixture.motion('reduce'));
        expect(await page.locator('html').getAttribute('data-motion')).toBe(
          'reduce',
        );
        if (phase === 'waiting') {
          await page.clock.runFor(100);
          expect(await intro(page).count()).toBe(1);
          expect(await intro(page).getAttribute('aria-label')).toBe(
            'Preparing this device',
          );
          const glyphs = await page.evaluate(
            () => window.startupFixture.glyphs,
          );
          expect.soft(glyphs.slice(-6)).toEqual([1, 1, 1, 1, 1, 1]);
          await page.clock.runFor(100);
          expect
            .soft(
              await page.evaluate(() => window.startupFixture.glyphs.length),
            )
            .toBe(glyphs.length);
          await page.evaluate(() => window.startupFixture.motion('system'));
          expect(
            await page.locator('html').getAttribute('data-motion'),
          ).toBeNull();
          await page.clock.runFor(100);
          expect(
            await page.evaluate(() => window.startupFixture.glyphs.length),
          ).toBeGreaterThan(glyphs.length);
          await page.evaluate(() => window.startupFixture.motion('reduce'));
          await page.evaluate(() => window.startupFixture.ready());
        }
        expect(await intro(page).count()).toBe(0);
        expect(
          await page
            .locator('#root')
            .evaluate((root) => root instanceof HTMLElement && root.inert),
        ).toBe(false);
      } finally {
        await page.close();
      }
    },
  );

  test('Escape shows nothing sooner than there is something to show', async () => {
    const page = await open({ query: '?late' });
    try {
      await page.clock.runFor(300);
      // A browser asks once, and closes the dialog at the second press.
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.clock.runFor(100);
      expect(await intro(page).count()).toBe(1);
      expect(
        await page
          .locator('#root')
          .evaluate((root) => root instanceof HTMLElement && root.inert),
      ).toBe(true);
      await page.evaluate(() => window.startupFixture.ready());
      await page.clock.runFor(100);
      await page.keyboard.press('Escape');
      await page.clock.runFor(100);
      expect(await intro(page).count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  test('time behind the native startup cover does not consume the visible intro', async () => {
    const page = await open({ query: '?native=covered' });
    try {
      await page.clock.runFor(5000);
      expect(
        await intro(page).locator('canvas').getAttribute('data-ready'),
      ).toBeNull();
      expect(
        await page.evaluate(() => window.startupFixture.nativeReads),
      ).toBeGreaterThan(1);
      await page.evaluate(() => window.startupFixture.admit());
      await page.clock.runFor(150);
      await page.evaluate(() => window.startupFixture.ready());
      await page.clock.runFor(700);
      expect(await intro(page).count()).toBe(1);
      await page.clock.runFor(450);
      expect(await intro(page).count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  test('cached Station Reduced paints after native admission while readiness is pending', async () => {
    const page = await open({ query: '?native=covered', stationReduced: true });
    try {
      await page.waitForFunction(() => {
        const logo = document.querySelector<HTMLImageElement>(
          '.station-startup__logo',
        );
        return logo?.complete && logo.naturalWidth > 0;
      });
      await page.clock.runFor(200);
      expect(await page.locator('html').getAttribute('data-motion')).toBe(
        'reduce',
      );
      expect(
        await page.evaluate(
          () => matchMedia('(prefers-reduced-motion: reduce)').matches,
        ),
      ).toBe(false);
      expect(
        await intro(page).locator('canvas').getAttribute('data-ready'),
      ).toBeNull();
      expect(await page.evaluate(() => window.startupFixture.glyphs)).toEqual(
        [],
      );
      expect(
        await page.evaluate(() => window.startupFixture.nativeReads),
      ).toBeGreaterThan(1);
      await page.evaluate(() => window.startupFixture.admit());
      await page.clock.runFor(150);
      expect(
        await intro(page).locator('canvas').getAttribute('data-ready'),
      ).toBe('true');
      const glyphs = await page.evaluate(() => window.startupFixture.glyphs);
      expect(glyphs.slice(-6)).toEqual([1, 1, 1, 1, 1, 1]);
      expect(await intro(page).getAttribute('aria-label')).toBe(
        'Preparing this device',
      );
      await page.clock.runFor(100);
      expect(
        await page.evaluate(() => window.startupFixture.glyphs.length),
      ).toBe(glyphs.length);
      await page.evaluate(() => window.startupFixture.ready());
      expect(await intro(page).count()).toBe(0);
      expect(
        await page
          .locator('#root')
          .evaluate((root) => root instanceof HTMLElement && root.inert),
      ).toBe(false);
    } finally {
      await page.close();
    }
  });

  test('a ready native window skips the unseen intro and stops checking admission', async () => {
    const page = await open({ query: '?native=covered&fast' });
    try {
      expect(await intro(page).count()).toBe(0);
      const reads = await page.evaluate(
        () => window.startupFixture.nativeReads,
      );
      await page.clock.runFor(5000);
      expect(await page.evaluate(() => window.startupFixture.nativeReads)).toBe(
        reads,
      );
    } finally {
      await page.close();
    }
  });
});
