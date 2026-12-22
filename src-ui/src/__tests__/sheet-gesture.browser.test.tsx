import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * The phone sheet's drag handle on a real `ResponsiveDialogSurface`,
 * laid out by the production stylesheet in Chromium at phone width and driven
 * by real pointer input. jsdom has no layout, so it cannot see whether the
 * handle sits on the panel's top edge, whether the panel actually grows to
 * Full, or whether a drag down really calls the consumer's close.
 *
 * The consumer here is a plain bottom sheet: a fixed overlay with the panel
 * docked to its bottom edge, the geometry every shared phone sheet uses.
 */

const fixture = `
  import React, {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {deviceSettingsStore} from './src-ui/src/lib/device-settings-store';
  import {Dialog} from './src-ui/src/components/Dialog';
  import {ResponsiveDialogSurface} from './src-ui/src/components/ResponsiveDialogSurface';

  const css = document.createElement('style');
  css.textContent = \`
    .fixture-overlay { position: fixed; inset: 0; display: flex;
      flex-direction: column; justify-content: flex-end; }
    .fixture-panel button { width: 100%; height: 44px; }
    .fixture-panel { height: 300px; max-height: 60vh; background: #fff; }
  \`;
  document.head.append(css);

  function App() {
    const params = new URLSearchParams(location.hash.slice(1));
    const [open, setOpen] = useState(true);
    const [closes, setCloses] = useState(0);
    const refuse = params.has('refuse');
    if (params.has('details')) return open && (
      <Dialog title="Source" historyMode="none" onClose={() => setOpen(false)}>
        <details>
          <summary>Provenance</summary>
          <p>Record type</p>
          <div style={{height: '100vh'}}>Source content</div>
        </details>
      </Dialog>
    );
    return <>
      <output id="closes">{closes}</output>
      {open && <ResponsiveDialogSurface
        historyMode="none"
        layer="dialog"
        ariaLabel="Fixture sheet"
        startFull={params.has('full')}
        role={params.has('alert') ? 'alertdialog' : 'dialog'}
        sheetGesture={params.has('optout') ? false : params.has('optin') ? true : undefined}
        onClose={() => { setCloses(n => n + 1); if (!refuse) setOpen(false); }}
        overlayClassName="fixture-overlay"
        panelClassName="fixture-panel">
        <button type="button">Inside</button>
      </ResponsiveDialogSurface>}
    </>;
  }
  window.mount = (hash) => {
    location.hash = hash;
    deviceSettingsStore.set('developerToolsEnabled', !hash.includes('off'));
    deviceSettingsStore.set('experimentalSheetGesturesEnabled', !hash.includes('off'));
    const root = document.getElementById('root');
    window.fixtureRoot?.unmount();
    window.fixtureRoot = createRoot(root);
    window.fixtureRoot.render(<App/>);
  };
`;

let page: Page;
let close: () => Promise<void>;
let errors: string[];

beforeAll(async () => {
  const opened = await scrollBrowserFixture(fixture);
  page = opened.page;
  await page.addStyleTag({
    content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
  });
  errors = opened.errors;
  close = () => opened.browser.close();
}, 60_000);

afterAll(async () => {
  await close?.();
});

async function mount(hash = '') {
  await page.evaluate((value) => {
    (window as unknown as { mount: (hash: string) => void }).mount(value);
  }, hash);
  await page.getByRole('dialog').or(page.getByRole('alertdialog')).waitFor();
  // Past the shared entrance animation, which translates the panel.
  await page.locator('.responsive-surface-panel').evaluate(async (panel) => {
    await Promise.all(
      panel.getAnimations().map((animation) => animation.finished),
    );
  });
}

/**
 * Where a docked panel rests: the bottom of the overlay's content box (the
 * shared phone overlay pads its sheets), so the expectations hold for the
 * production stylesheet rather than restating its padding.
 */
async function restingBottom() {
  return page.evaluate(() => {
    const overlay = document.querySelector('.fixture-overlay')!;
    const padding = Number.parseFloat(getComputedStyle(overlay).paddingBottom);
    return overlay.getBoundingClientRect().bottom - padding;
  });
}

async function geometry() {
  return page.evaluate(() => {
    const panel = document.querySelector('.fixture-panel');
    const handle = document.querySelector('[data-sheet-handle]');
    const overlay = document.querySelector('.fixture-overlay');
    const rect = (element: Element | null) => {
      if (!element) return null;
      const { top, bottom, left, width, height } =
        element.getBoundingClientRect();
      return { top, bottom, left, width, height };
    };
    return {
      panel: rect(panel),
      handle: rect(handle),
      expanded: overlay?.hasAttribute('data-sheet-expanded') ?? false,
      closes: Number(document.getElementById('closes')?.textContent),
    };
  });
}

/** Press the grip, travel `deltaY` in slow steps, release. */
async function drag(deltaY: number) {
  const { handle } = await geometry();
  if (!handle) throw new Error('no handle');
  const x = handle.left + handle.width / 2;
  const y = handle.top + handle.height - 8;
  await page.mouse.move(x, y);
  await page.mouse.down();
  const steps = 20;
  for (let step = 1; step <= steps; step += 1) {
    await page.mouse.move(x, y + (deltaY * step) / steps);
    await page.waitForTimeout(16);
  }
  // Hold still before lifting so the release is not a fling.
  await page.waitForTimeout(150);
  await page.mouse.up();
  // Past the settle animation (--motion-base) and its two-frame check.
  await page.waitForTimeout(400);
}

describe('sheet gesture preview', () => {
  test.each([320, 390])(
    'the grip follows the first frame of a keyboard resize at %ipx',
    async (width) => {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => {
        const root = document.documentElement;
        root.dataset.density = 'compact';
        root.style.setProperty('--st-font-scale', '1.25');
      });
      try {
        await mount('details');
        const summary = page.locator('summary');
        const panel = page.getByRole('dialog');
        await page.locator('[data-sheet-handle]').waitFor();
        await summary.focus();
        for (const key of ['Enter', 'Space']) {
          // Sample once, after the surface's own resize observer and before
          // paint. A later measurement would miss a grip across the body.
          const sample = await panel.evaluateHandle((element) => ({
            firstFrame: new Promise<number>((resolve) => {
              const start = element.getBoundingClientRect().height;
              const observer = new ResizeObserver(() => {
                const rect = element.getBoundingClientRect();
                if (rect.height === start) return;
                observer.disconnect();
                const handle = document.querySelector('[data-sheet-handle]')!;
                const hit = handle.getBoundingClientRect();
                resolve(Math.min(rect.top - hit.top, hit.bottom - rect.top));
              });
              observer.observe(element);
            }),
          }));
          await page.keyboard.press(key);
          const overlap = await sample.evaluate(({ firstFrame }) => firstFrame);
          await sample.dispose();
          expect(overlap).toBeGreaterThan(0);
          expect(
            await summary.evaluate((node) => document.activeElement === node),
          ).toBe(true);
        }
        expect(errors).toEqual([]);
      } finally {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => {
          const root = document.documentElement;
          delete root.dataset.density;
          root.style.removeProperty('--st-font-scale');
        });
      }
    },
  );

  test.each(['no-preference', 'reduce'] as const)(
    'the grip clears the first button label after entry (%s)',
    async (reducedMotion) => {
      await page.emulateMedia({ reducedMotion });
      try {
        await mount();
        await expect
          .poll(async () => {
            return page
              .getByRole('button', { name: 'Inside' })
              .evaluate((button) => {
                const grip = document.querySelector(
                  '.responsive-sheet-handle__grip',
                );
                if (!grip) return null;
                const label = document.createRange();
                label.selectNodeContents(button);
                return (
                  label.getBoundingClientRect().top -
                  grip.getBoundingClientRect().bottom
                );
              });
          })
          .toBeGreaterThanOrEqual(0);
      } finally {
        await page.emulateMedia({ reducedMotion: 'no-preference' });
      }
    },
  );

  test('the handle sits centred on the docked panel’s top edge', async () => {
    await mount();
    const { panel, handle } = await geometry();
    expect(panel?.bottom).toBeCloseTo(await restingBottom(), 0);
    expect(panel?.height).toBeCloseTo(300, 0);
    expect(handle).not.toBeNull();
    // A 44px hit area reaching above the panel, its grip just inside it.
    expect(handle!.height).toBeCloseTo(44, 0);
    expect(handle!.top).toBeLessThan(panel!.top);
    expect(handle!.bottom).toBeGreaterThan(panel!.top);
    expect(handle!.left + handle!.width / 2).toBeCloseTo(
      panel!.left + panel!.width / 2,
      0,
    );
    // The handle takes its own presses: the overlay's scrim dismissal
    // (a press on the overlay itself) is not triggered by it.
    const hit = await page.evaluate(
      ([x, y]) =>
        document.elementFromPoint(x, y)?.closest('[data-sheet-handle]') !==
        null,
      [handle!.left + handle!.width / 2, handle!.top + 4],
    );
    expect(hit).toBe(true);
    expect(errors).toEqual([]);
  });

  test('only cancelling the active pointer restores the resting sheet', async () => {
    await mount();
    const { handle, panel } = await geometry();
    const x = handle!.left + handle!.width / 2;
    const y = handle!.top + handle!.height - 8;
    const grip = page.locator('[data-sheet-handle]');
    await grip.evaluate((element) => {
      element.addEventListener(
        'pointerdown',
        (event) => {
          element.setAttribute(
            'data-active-pointer',
            String((event as PointerEvent).pointerId),
          );
        },
        { once: true },
      );
    });
    await page.mouse.move(x, y);
    await page.mouse.down();
    try {
      const active = Number(await grip.getAttribute('data-active-pointer'));
      expect(active).toBeGreaterThan(0);
      const cancel = (pointerId: number) =>
        grip.dispatchEvent('pointercancel', {
          pointerId,
          bubbles: true,
        });
      await cancel(active + 1);
      await page.mouse.move(x, y - 100);
      await expect
        .poll(async () => (await geometry()).panel?.height)
        .toBeGreaterThan(panel!.height);
      await cancel(active);
      await expect
        .poll(async () => (await geometry()).panel?.height)
        .toBeCloseTo(panel!.height, 0);
    } finally {
      await page.mouse.up();
    }
    expect((await geometry()).closes).toBe(0);
    expect(errors).toEqual([]);
  });

  test('drag up expands to Full past the consumer’s max-height, drag down restores Default', async () => {
    await mount();
    const bottom = await restingBottom();
    await drag(-400);
    let state = await geometry();
    expect(state.expanded).toBe(true);
    // From its resting edge up to the 16px top gap (no safe area here), well
    // past the consumer's own 60vh max-height.
    expect(state.panel?.top).toBeCloseTo(16, 0);
    expect(state.panel?.bottom).toBeCloseTo(bottom, 0);
    expect(state.handle!.top).toBeLessThan(state.panel!.top);

    await drag(450);
    state = await geometry();
    expect(state.expanded).toBe(false);
    expect(state.panel?.height).toBeCloseTo(300, 0);
    expect(state.panel?.bottom).toBeCloseTo(bottom, 0);
    expect(state.closes).toBe(0);
  });

  test('a short drag down springs back; a long one closes through onClose', async () => {
    await mount();
    const bottom = await restingBottom();
    await drag(100);
    let state = await geometry();
    expect(state.panel?.height).toBeCloseTo(300, 0);
    expect(state.panel?.bottom).toBeCloseTo(bottom, 0);
    expect(state.closes).toBe(0);

    await drag(200);
    state = await geometry();
    expect(state.closes).toBe(1);
    expect(state.panel).toBeNull();
  });

  test('a consumer that refuses to close gets its sheet back', async () => {
    await mount('refuse');
    const bottom = await restingBottom();
    await drag(250);
    const state = await geometry();
    expect(state.closes).toBe(1);
    expect(state.panel?.height).toBeCloseTo(300, 0);
    expect(state.panel?.bottom).toBeCloseTo(bottom, 0);
    expect(state.handle).not.toBeNull();
  });

  test('a tap on the handle toggles Full and back', async () => {
    await mount();
    await drag(0);
    expect((await geometry()).expanded).toBe(true);
    await drag(0);
    const state = await geometry();
    expect(state.expanded).toBe(false);
    expect(state.panel?.height).toBeCloseTo(300, 0);
  });

  test('a sheet that opens full can still return to its default height', async () => {
    await mount('full');
    const state = await geometry();
    expect(state.expanded).toBe(true);
    expect(state.panel?.top).toBeCloseTo(16, 0);
    await drag(0);
    expect((await geometry()).panel?.height).toBeCloseTo(300, 0);
  });

  test('the handle works without the preview, defaults off for alerts and respects explicit choices', async () => {
    await mount('off');
    expect((await geometry()).handle).not.toBeNull();
    await mount('alert');
    expect((await geometry()).handle).toBeNull();
    // The approval sheet deliberately keeps its handle during confirmation.
    await mount('alert&optin');
    expect((await geometry()).handle).not.toBeNull();
    await mount('optout');
    expect((await geometry()).handle).toBeNull();
  });
});
