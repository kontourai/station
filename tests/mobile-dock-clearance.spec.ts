import { expect, type Page, test } from '@playwright/test';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

/**
 * archive#3902 — the chat dock is shell chrome (`App.tsx`), so no route can
 * reserve space for it, and every route needs the space reserved anyway.
 *
 * `/customize/providers/new` is the subject because it is the route the phone
 * first-run journey lands on with nothing between the reader and the catalogue
 * of provider rows. The route outlet and the dock share the shell's layout.
 *
 * WHY THE SAFE-AREA INSET IS SET BY HAND. The defect is that the shell
 * reserved `var(--dock-slot-size)` while the dock's rendered bar is
 * `calc(--chat-dock-header-height + --safe-bottom)` tall (`ChatDock.tsx`) —
 * so the overlap is exactly the device's bottom inset, and there is no
 * overlap at all on a device that has none. `env(safe-area-inset-bottom)` is
 * always 0 in headless Chromium and Playwright has no emulation for it, so a
 * spec that did not set it would pass on the broken build: a conditional
 * green. `--safe-bottom` (index.css) is the token whose ONLY source is that
 * env(), so writing it is the faithful stand-in for the phone this is about.
 */

const PHONE_SAFE_AREA_BOTTOM_PX = 34;

/** The catalogue's rows: each way in to a provider is one tappable row. */
const CATALOGUE_ROW = '.add-provider__choose .page-row';

async function openProviderPickerOnAPhone(page: Page) {
  await page.addInitScript((inset) => {
    const apply = () =>
      document.documentElement.style.setProperty('--safe-bottom', `${inset}px`);
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', apply, { once: true });
    } else {
      apply();
    }
  }, PHONE_SAFE_AREA_BOTTOM_PX);
  await page.goto('/customize/providers/new');
  await expect(page.locator(CATALOGUE_ROW).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.locator('.station-startup')).toBeHidden();
  // The premise: a device inset the product actually reads. Without it the
  // measurements below prove nothing.
  await expect
    .poll(() =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue('--safe-bottom')
          .trim(),
      ),
    )
    .toBe(`${PHONE_SAFE_AREA_BOTTOM_PX}px`);
}

test.describe('The chat dock leaves room for the route beneath it on a phone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test('the last provider row is the thing a tap on it reaches', async ({
    page,
  }) => {
    await openProviderPickerOnAPhone(page);

    const measurement = await page.evaluate((rowSelector) => {
      const dock = document.querySelector('.chat-dock');
      const tiles = [...document.querySelectorAll(rowSelector)];
      if (!dock || tiles.length === 0) return null;
      // Scroll whichever ancestor actually scrolls to its end: the tile a
      // reader has to reach past the dock is the LAST one.
      let scroller: Element | null = tiles[tiles.length - 1];
      while (scroller && scroller !== document.body) {
        if (scroller.scrollHeight > scroller.clientHeight + 1) break;
        scroller = scroller.parentElement;
      }
      if (scroller && scroller !== document.body) {
        scroller.scrollTop = scroller.scrollHeight;
      }
      return new Promise<{
        dockTop: number;
        dockHeight: number;
        tile: { top: number; bottom: number; height: number };
        hit: string | null;
        tileOwnsHit: boolean;
      }>((resolve) => {
        requestAnimationFrame(() => {
          const tile = tiles[tiles.length - 1];
          const rect = tile.getBoundingClientRect();
          const dockRect = dock.getBoundingClientRect();
          const hit = document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          );
          resolve({
            dockTop: dockRect.top,
            dockHeight: dockRect.height,
            tile: { top: rect.top, bottom: rect.bottom, height: rect.height },
            hit: hit
              ? typeof hit.className === 'string' && hit.className
                ? `${hit.tagName.toLowerCase()}.${hit.className.split(' ')[0]}`
                : hit.tagName
              : null,
            tileOwnsHit: !!hit && tile.contains(hit),
          });
        });
      });
    }, CATALOGUE_ROW);

    expect(measurement, 'the catalogue must render rows').not.toBeNull();
    const found = measurement as NonNullable<typeof measurement>;
    // Named separately from the hit test: when this reddens, the failure text
    // says WHICH element took the tap, which is the whole diagnosis.
    expect(found.tileOwnsHit, JSON.stringify(found)).toBe(true);
    expect(found.tile.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    // And the tile is genuinely clear of the dock, not merely scrolled to a
    // spot where the centre happens to miss it.
    expect(found.tile.bottom, JSON.stringify(found)).toBeLessThanOrEqual(
      found.dockTop + 1,
    );
  });

  test('the last thing on the catalogue, the custom endpoint button, is clear of the dock and takes the tap', async ({
    page,
  }) => {
    await openProviderPickerOnAPhone(page);

    const custom = page.getByRole('button', {
      name: 'Add a custom endpoint',
      exact: true,
    });
    await custom.scrollIntoViewIfNeeded();
    const measurement = await custom.evaluate((button) => {
      const dock = document.querySelector('.chat-dock');
      const rect = button.getBoundingClientRect();
      const hit = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return {
        dockTop: dock?.getBoundingClientRect().top ?? Infinity,
        bottom: rect.bottom,
        height: rect.height,
        ownsHit: Boolean(hit && button.contains(hit)),
      };
    });

    expect(measurement.ownsHit, JSON.stringify(measurement)).toBe(true);
    expect(measurement.bottom, JSON.stringify(measurement)).toBeLessThanOrEqual(
      measurement.dockTop + 1,
    );
  });

  test('the key form stays above the dock and the saved provider actions scroll clear of it', async ({
    page,
  }) => {
    const saved = {
      id: 'dock-fixture',
      kind: 'model',
      type: 'openai-compat',
      name: 'Z.AI Coding Plan',
      enabled: true,
      capabilities: ['llm'],
      config: { baseUrl: 'https://api.z.ai/api/coding/paas/v4' },
      status: 'ready',
      prerequisites: [],
      lastCheckedAt: null,
    };
    const answer = (data: unknown) => ({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data }),
    });
    // The check, the save and the repeat check are the fixture's; every other
    // read is the real Station's.
    await page.route('**/api/connections/check', (route) =>
      route.fulfill(
        answer({
          status: 'passed',
          checkedAt: new Date().toISOString(),
          models: [
            { id: 'glm-5.3', name: 'GLM 5.3' },
            { id: 'glm-5.3-air', name: 'GLM 5.3 Air' },
          ],
          modelCount: 2,
          testMessage: 'not-sent',
        }),
      ),
    );
    await page.route(
      (url) => url.pathname === '/api/connections',
      (route) =>
        route.request().method() === 'POST'
          ? route.fulfill({ ...answer(saved), status: 201 })
          : route.fallback(),
    );
    await page.route('**/api/connections/dock-fixture/test', (route) =>
      route.fulfill(answer({ healthy: true, status: 'ready' })),
    );
    await openProviderPickerOnAPhone(page);
    await page.getByRole('button', { name: 'Z.AI Coding Plan' }).click();
    // A shorter phone makes the key form scroll even before submitting.
    await page.setViewportSize({ width: 390, height: 600 });
    await page.getByLabel('Plan key').fill('placeholder-key-not-real');
    const measurement = await page.evaluate(() => {
      const bar = document.querySelector('.add-provider__actions');
      const dock = document.querySelector('.chat-dock');
      if (!bar || !dock) return null;
      // The ancestor that scrolls, scrolled to the top so the bar is stuck to
      // the bottom of the scrollport rather than resting in the page's flow.
      let scroller: Element | null = bar.parentElement;
      while (scroller && scroller !== document.body) {
        if (scroller.scrollHeight > scroller.clientHeight + 1) break;
        scroller = scroller.parentElement;
      }
      const overflows = Boolean(scroller && scroller !== document.body);
      if (scroller && overflows) scroller.scrollTop = 0;
      return new Promise<{
        overflows: boolean;
        barBottom: number;
        dockTop: number;
        scrollerBottom: number;
      }>((resolve) => {
        requestAnimationFrame(() => {
          resolve({
            overflows,
            barBottom: bar.getBoundingClientRect().bottom,
            dockTop: dock.getBoundingClientRect().top,
            scrollerBottom:
              scroller?.getBoundingClientRect().bottom ?? Number.NaN,
          });
        });
      });
    });

    expect(measurement, 'the key form must render its actions').not.toBeNull();
    const found = measurement as NonNullable<typeof measurement>;
    // The premise: the step is taller than the screen, so the bar is stuck.
    expect(found.overflows, JSON.stringify(found)).toBe(true);
    if (!found.overflows) return;
    // The shell already ends the scrollport at a collapsed dock, so the bar
    // sits on the dock: its bottom edge is within a pixel of the dock's top.
    expect(
      Math.abs(found.barBottom - found.dockTop),
      JSON.stringify(found),
    ).toBeLessThanOrEqual(1);

    await page.getByRole('button', { name: 'Check and add' }).click();
    await expect(page.getByText(/Connected\. Z\.AI Coding Plan/)).toBeVisible();

    const done = page.getByRole('button', { name: 'Done', exact: true });
    await done.scrollIntoViewIfNeeded();
    await expect(done).toBeInViewport({ ratio: 1 });
    const bottom = await done.evaluate(
      (button) => button.getBoundingClientRect().bottom,
    );
    const top = await page
      .locator('.chat-dock')
      .evaluate((dock) => dock.getBoundingClientRect().top);
    expect(bottom).toBeLessThanOrEqual(top + 1);
    await done.click();
    await expect(page).toHaveURL(/\/customize\/providers$/);
  });

  test('the shell reserves the dock it renders, insets and all', async ({
    page,
  }) => {
    await openProviderPickerOnAPhone(page);

    const shell = await page.evaluate(() => {
      const view = document.querySelector('.content-view');
      const dock = document.querySelector('.chat-dock');
      if (!view || !dock) return null;
      const rect = view.getBoundingClientRect();
      const reserved = Number.parseFloat(
        getComputedStyle(view).paddingBottom || '0',
      );
      return {
        contentEndsAt: rect.bottom - reserved,
        dockTop: dock.getBoundingClientRect().top,
        dockBottom: dock.getBoundingClientRect().bottom,
        viewportBottom: window.innerHeight,
        documentScrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    });

    expect(shell, 'the shell must render its route outlet').not.toBeNull();
    const found = shell as NonNullable<typeof shell>;
    expect(found.dockBottom).toBeCloseTo(found.viewportBottom, 0);
    expect(found.dockBottom - found.dockTop).toBeGreaterThan(
      PHONE_SAFE_AREA_BOTTOM_PX,
    );
    expect(found.contentEndsAt, JSON.stringify(found)).toBeLessThanOrEqual(
      found.dockTop + 1,
    );
    expect(found.documentScrollWidth).toBeLessThanOrEqual(found.innerWidth);
  });
});
