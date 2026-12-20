import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { CDPSession, Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

declare global {
  interface Window {
    toastFixture: {
      mount: (preview?: boolean, withActions?: boolean) => void;
      raise: (message: string, tone: string) => void;
      raiseAction: () => void;
      clearToasts: () => void;
    };
  }
}

const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {ToastProvider, toastStore} from './src-ui/src/contexts/ToastContext';
  import {PageFrame, PageFrameActions} from './src-ui/src/components/page-frame/PageFrame';
  import {NotificationContainer} from './src-ui/src/components/notifications/NotificationContainer';
  let root;
  const api=window.toastFixture={};
  api.mount = (enabled, withActions) => {
    const preview=enabled?{mode:'all',projects:[],perProject:{}}:undefined;
    root?.unmount();
    document.body.dataset.theme = document.documentElement.dataset.theme;
    root = createRoot(document.getElementById('root'));
    root.render(<QueryClientProvider client={new QueryClient()}><NavigationProvider><ToastProvider>
      {withActions && <main style={{paddingTop:'48px'}}>
        <PageFrame spec={{title:'Release check'}} routeIdentity="automation">
          <PageFrameActions>
            <button className="button button--small" onClick={()=>document.body.dataset.paused='yes'}>Pause</button>
          </PageFrameActions>
        </PageFrame>
      </main>}
      <NotificationContainer preview={preview}/>
    </ToastProvider></NavigationProvider></QueryClientProvider>);
  };
  api.raise = (message, tone) => toastStore.show(message, undefined, 0, undefined, undefined, tone);
  api.raiseAction = () => toastStore.upsert({message:'Build finished',tone:'success',duration:0,
    actions:[{label:'View build',opensDestination:true,onClick:()=>document.body.dataset.opened='yes'}]});
  api.clearToasts = () => toastStore.dismissAll();
`;

async function touchDrag(
  cdp: CDPSession,
  page: Page,
  text: string,
  dx: number,
) {
  const card = page.getByTestId('toast-card').filter({ hasText: text });
  const box = await card.boundingBox();
  if (!box) throw new Error(`Toast "${text}" did not render`);
  const x = box.x + box.width / 2;
  const y = box.y + 20;
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x, y }],
  });
  for (let step = 1; step <= 6; step++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: x + (dx * step) / 6, y }],
    });
    await page.waitForTimeout(30);
  }
  return {
    card,
    end: () =>
      cdp.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
      }),
  };
}

test('a live toast leaves the page action clickable and accepts keyboard dismissal', async () => {
  const { page, browser, errors } = await scrollBrowserFixture(fixture, []);
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => {
      window.toastFixture.mount(false, true);
      window.toastFixture.raise('Release check started', 'success');
    });
    const toast = page.getByTestId('toast-card');
    const pause = page.getByRole('button', { name: 'Pause' });
    await toast.waitFor();
    await pause.waitFor();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 800 });
      const actionBox = await pause.boundingBox();
      const toastBox = await toast.boundingBox();
      if (!toastBox || !actionBox)
        throw new Error('Missing toast or page action');
      expect(toastBox.y).toBeGreaterThanOrEqual(actionBox.y + actionBox.height);
      expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(800);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await pause.click({ timeout: 3000 });
    expect(await page.locator('body').getAttribute('data-paused')).toBe('yes');
    await toast
      .getByRole('button', { name: 'Dismiss notification' })
      .press('Enter');
    await toast.waitFor({ state: 'detached', timeout: 3000 });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('a touch swipe dismisses a toast, a short drag springs back, and the stack renders at phone and desktop widths', async () => {
  const { page, browser, errors } = await scrollBrowserFixture(fixture, [], {
    hasTouch: true,
  });
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      const w = window.toastFixture;
      w.mount();
      // A phone shows one toast, the newest; the older one waits beneath it.
      w.raise('Couldn’t reach the engine', 'error');
      w.raise('Build finished', 'success');
    });
    await page.getByTestId('toast-card').first().waitFor();

    const short = await touchDrag(cdp, page, 'Build finished', -30);
    await short.end();
    await page.waitForTimeout(300);
    await expect(short.card.count()).resolves.toBe(1);

    const artifacts = resolve('.surface/toast-swipe');
    await mkdir(artifacts, { recursive: true });
    for (const theme of ['dark', 'light']) {
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
        document.body.dataset.theme = theme;
      }, theme);
      const mid = await touchDrag(cdp, page, 'Build finished', -120);
      await page.screenshot({
        path: resolve(artifacts, `390-${theme}-mid-swipe.png`),
        animations: 'disabled',
      });
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchCancel',
        touchPoints: [],
      });
      await page.waitForTimeout(250);
      expect(await mid.card.count()).toBe(1);
    }

    const swipe = await touchDrag(cdp, page, 'Build finished', -200);
    await swipe.end();
    await expect.poll(() => swipe.card.count(), { timeout: 2_000 }).toBe(0);
    // Dismissing the newest brings the one beneath it into the phone's slot.
    await expect
      .poll(
        () =>
          page.getByTestId('toast-card').filter({ hasText: 'engine' }).count(),
        { timeout: 2_000 },
      )
      .toBe(1);

    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const theme of ['dark', 'light']) {
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
        document.body.dataset.theme = theme;
      }, theme);
      await page.screenshot({
        path: resolve(artifacts, `1440-${theme}.png`),
        animations: 'disabled',
      });
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('alerts follow Appearance and device motion preferences, and swiping never opens a destination', async () => {
  const { page, browser, errors } = await scrollBrowserFixture(fixture, [], {
    hasTouch: true,
  });
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    const artifacts = resolve('.surface/toast-swipe');
    await mkdir(artifacts, { recursive: true });
    const card = page.getByTestId('toast-card');
    for (const [motion, reduceDevice, expected] of [
      ['system', false, ['toast-arrive', 'toast-check', 'none']],
      ['system', true, ['none', 'none', 'none']],
      ['reduce', false, ['none', 'none', 'none']],
      ['expressive', true, ['none', 'none', 'none']],
      ['expressive', false, ['toast-spring', 'toast-pop', 'toast-ripple']],
    ] as const) {
      await page.emulateMedia({
        reducedMotion: reduceDevice ? 'reduce' : 'no-preference',
      });
      await page.evaluate((motion) => {
        const root = document.documentElement;
        if (motion === 'system') delete root.dataset.motion;
        else root.dataset.motion = motion;
        const w = window.toastFixture;
        w.clearToasts();
        w.mount(true);
        w.raiseAction();
      }, motion);
      await card.waitFor();
      const animations = await card.evaluate((el) => {
        const icon = el.querySelector('.toast-card__icon')!;
        return [
          getComputedStyle(el.parentElement!).animationName,
          getComputedStyle(icon).animationName,
          getComputedStyle(icon, '::after').animationName,
        ];
      });
      expect(animations, motion).toEqual(expected);
    }
    const body = card.getByRole('button', { name: 'Open Build finished' });
    await body.focus();
    expect(
      await body.evaluate((el) =>
        Number.parseFloat(getComputedStyle(el).outlineOffset),
      ),
    ).toBeLessThan(0);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      for (const theme of ['dark', 'light']) {
        await page.evaluate((theme) => {
          document.documentElement.dataset.theme = theme;
          document.body.dataset.theme = theme;
        }, theme);
        await page.screenshot({
          path: resolve(artifacts, `preview-${width}-${theme}.png`),
          animations: 'disabled',
        });
        expect(
          await card.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        for (const button of await card.getByRole('button').all()) {
          expect(
            await button.evaluate((el) => {
              const box = el.getBoundingClientRect();
              return el.contains(
                document.elementFromPoint(
                  box.x +
                    (el.classList.contains('toast-card__body')
                      ? 20
                      : box.width / 2),
                  box.y + box.height / 2,
                ),
              );
            }),
            await button.evaluate((el) => el.outerHTML),
          ).toBe(true);
        }
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const swipe = await touchDrag(cdp, page, 'Build finished', -210);
    await swipe.end();
    await card.waitFor({ state: 'detached', timeout: 3000 });
    expect(await page.locator('body').getAttribute('data-opened')).toBeNull();
    await page.evaluate(() => window.toastFixture.raiseAction());
    await body.press('Enter');
    expect(await page.locator('body').getAttribute('data-opened')).toBe('yes');
    await card.waitFor({ state: 'detached' });
    await page.evaluate(() => {
      const { raise } = window.toastFixture;
      raise('Couldn’t sync the release notes', 'error');
      for (let i = 1; i <= 8; i++) raise(`Build ${i} finished`, 'success');
    });
    const summary = page.getByRole('button', { name: 'Review 8 updates' });
    await summary.waitFor();
    expect(await card.textContent()).toContain('Couldn’t sync');
    await page.screenshot({
      path: resolve(artifacts, 'group-phone.png'),
      animations: 'disabled',
    });
    await summary.tap();
    const review = page.getByRole('dialog');
    await review.waitFor();
    expect(await review.getByTestId('toast-card').count()).toBe(8);
    expect(
      await review.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await page.screenshot({
      path: resolve(artifacts, 'review-phone.png'),
      animations: 'disabled',
    });
    await review.getByRole('button', { name: 'Close updates' }).tap();
    await review.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Dismiss updates' }).tap();
    expect(await summary.count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60000);
