import { expect, type Locator } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import { installMockOrchestrationSse } from './helpers/orchestration';
import { mockTaskFirstHome } from './helpers/task-first-home';

// Boot paints the shell before its data and later chunks arrive. What it
// paints first holds the place of what replaces it: Home's column while the
// projects read is out, the Projects list, and the quiet sidebar rows, whose
// chunk loads after that read. Holding the read and the chunk lets each swap
// be measured on its own. The service worker would serve the chunk past
// the route that holds it.
test.describe('boot placeholders', () => {
  test.use({ serviceWorkers: 'block' });
  // The shell itself names the pill's shortcut. The palette's code loads only
  // when search opens, and neither that wait nor the palette moves the pill.
  test('boot placeholders hold the command palette pill width', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockTaskFirstHome(page, { historyCount: 2 });
    await installMockOrchestrationSse(page);
    let releasePalette = () => {};
    const paletteGate = new Promise<void>((resolve) => {
      releasePalette = resolve;
    });
    let paletteRequests = 0;
    await page.route(/\/CommandPalette[^/]*\.(js|tsx)(\?|$)/, async (route) => {
      paletteRequests += 1;
      await paletteGate;
      await route.continue();
    });
    try {
      await page.goto('/');
      const pill = page
        .getByRole('banner')
        .getByRole('button', { name: /^Search or run a command/ });
      await expect(pill).toHaveAccessibleName(/^Search or run a command \S/);
      const before = await pill.boundingBox();
      expect(before).not.toBeNull();
      expect(paletteRequests).toBe(0);
      await pill.click();
      await expect(
        page.getByRole('status', { name: 'Opening search' }),
      ).toBeVisible();
      expect(paletteRequests).toBeGreaterThan(0);
      expect(await pill.boundingBox()).toEqual(before);
      releasePalette();
      const palette = page.getByRole('dialog', { name: 'Command palette' });
      await expect(palette).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(palette).toBeHidden();
      expect(await pill.boundingBox()).toEqual(before);
    } finally {
      releasePalette();
    }
  });

  for (const width of [1440, 390, 320]) {
    test(`boot placeholders hold the sidebar and Home column at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await mockTaskFirstHome(page, { historyCount: 8 });
      await installMockOrchestrationSse(page);
      let releaseQuietRows = () => {};
      const quietRowsGate = new Promise<void>((resolve) => {
        releaseQuietRows = resolve;
      });
      let releaseProjects = () => {};
      const projectsGate = new Promise<void>((resolve) => {
        releaseProjects = resolve;
      });
      let quietRequests = 0;
      await page.route(/\/QuietSidebar[^/]*\.(js|tsx)(\?|$)/, async (route) => {
        quietRequests += 1;
        await quietRowsGate;
        await route.continue();
      });
      await page.route('**/api/projects', async (route) => {
        await projectsGate;
        await route.fallback();
      });
      const box = async (locator: Locator) => {
        const bounds = await locator.boundingBox();
        if (!bounds) throw new Error('Placeholder geometry is missing');
        return bounds;
      };
      const desktop = width >= 1024;
      const nav = page.getByRole('navigation', { name: 'Primary navigation' });
      try {
        await page.goto('/');
        const skeleton = page.getByRole('status', {
          name: 'Loading your workspace',
        });
        await expect(skeleton).toBeVisible();
        // What the placeholder draws first stands where the composer will.
        const skeletonStart = await box(skeleton.locator(':scope > *').first());
        const loadingRow = desktop
          ? await box(
              nav
                .getByRole('status', { name: 'Loading projects' })
                .locator('.skeleton-list__item')
                .first(),
            )
          : null;
        releaseProjects();
        const start = page.locator('.home-view__start');
        await expect(start).toBeVisible();
        await expect(skeleton).toHaveCount(0);
        const composer = await box(start);
        // Home's composer lands in the column the placeholder held.
        expect(Math.abs(composer.x - skeletonStart.x)).toBeLessThan(1);
        expect(Math.abs(composer.width - skeletonStart.width)).toBeLessThan(1);
        expect(Math.abs(composer.y - skeletonStart.y)).toBeLessThan(2);
        expect(
          Math.abs(composer.height - skeletonStart.height),
        ).toBeLessThanOrEqual(8);
        if (!loadingRow) return;
        // A loading project row is a project row's height.
        const projectRow = nav.getByRole('button', {
          name: 'Station',
          exact: true,
        });
        await expect(projectRow).toBeVisible();
        expect(loadingRow.height).toBe((await box(projectRow)).height);
        // The quiet rows' places are held until their chunk arrives.
        await expect.poll(() => quietRequests).toBeGreaterThan(0);
        const homeRow = nav.getByRole('button', { name: 'Home', exact: true });
        const projectsLabel = nav.getByText('Projects', { exact: true });
        const homeBefore = await box(homeRow);
        const labelBefore = await box(projectsLabel);
        releaseQuietRows();
        await expect(
          nav.getByRole('button', { name: /^New chat/ }),
        ).toBeVisible();
        await expect(
          nav.getByRole('button', { name: 'Automations', exact: true }),
        ).toBeVisible();
        expect((await box(homeRow)).y).toBe(homeBefore.y);
        expect((await box(projectsLabel)).y).toBe(labelBefore.y);
      } finally {
        releaseQuietRows();
        releaseProjects();
      }
    });
  }
});

// Collapsing the sidebar is a frequent action: it snaps (docs/design/motion.md),
// so no frame lays the app out at a width between the two.
test('the sidebar collapses and expands without intermediate widths', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await mockTaskFirstHome(page, { historyCount: 2 });
  await installMockOrchestrationSse(page);
  await page.goto('/');
  const sidebar = page.getByRole('navigation', { name: 'Primary navigation' });
  // The first page of a run also waits for a cold server.
  await expect(
    sidebar.getByRole('button', { name: 'Home', exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  for (const name of ['Collapse workspace map', 'Expand workspace map']) {
    const toggle = page.getByRole('button', { name, exact: true });
    // Every sidebar width from the press until it has held still for 20
    // frames. The sampler starts before the real press so the first frame
    // after it is seen.
    await page.evaluate(() => {
      const nav = document.querySelector<HTMLElement>(
        'nav[aria-label="Primary navigation"]',
      );
      const probe = {
        widths: [nav?.getBoundingClientRect().width ?? 0],
        done: false,
      };
      (window as unknown as { __sidebarWidths: typeof probe }).__sidebarWidths =
        probe;
      let still = 0;
      let pressed = false;
      addEventListener('pointerdown', () => (pressed = true), {
        capture: true,
        once: true,
      });
      const sample = () => {
        const width = nav?.getBoundingClientRect().width ?? 0;
        if (width === probe.widths.at(-1)) still += pressed ? 1 : 0;
        else {
          probe.widths.push(width);
          still = 0;
        }
        if (still >= 20) probe.done = true;
        else requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await toggle.click();
    await page.waitForFunction(
      () =>
        (window as unknown as { __sidebarWidths: { done: boolean } })
          .__sidebarWidths.done,
    );
    const widths = await page.evaluate(
      () =>
        (window as unknown as { __sidebarWidths: { widths: number[] } })
          .__sidebarWidths.widths,
    );
    expect(widths, `${name} snaps`).toHaveLength(2);
  }
});

// A file that does not arrive must never leave an empty page or end the start:
// Station opens by itself. The build's import helper marks such a file, so this
// runs against a build.
test.describe('a start whose files are late', () => {
  test.use({ serviceWorkers: 'block' });

  test('says so in one sentence when nothing at all arrives, and then opens', async ({
    page,
  }) => {
    await mockTaskFirstHome(page, { historyCount: 2 });
    await installMockOrchestrationSse(page);
    let away = true;
    let lost = 0;
    await page.route(/\/assets\/main-[^/]*\.js(\?|$)/, async (route) => {
      if (!away) return route.continue();
      lost += 1;
      await route.abort('connectionfailed');
    });
    await page.goto('/');
    const waiting = page
      .getByText('Waiting for the connection. Station opens by itself.')
      .first();
    await expect(waiting).toBeVisible({ timeout: 30_000 });
    expect(lost).toBeGreaterThan(0);
    away = false;
    await expect(page.locator('.home-view__start')).toBeVisible({
      timeout: 30_000,
    });
    await expect(waiting).toHaveCount(0);
  });

  // The boot checks Home's and Chat's own code before it admits plugins. A
  // network that changes in that moment is no broken part and no plugin's
  // doing, so it must never end in Safe mode.
  for (const part of ['HomeView', 'ChatDock']) {
    test(`two seconds without a network as ${part} loads never open Safe mode`, async ({
      page,
    }) => {
      await mockTaskFirstHome(page, { historyCount: 2 });
      await installMockOrchestrationSse(page);
      let backAt: number | undefined;
      await page.route('**/assets/**', async (route) => {
        if (new URL(route.request().url()).pathname.includes(`/${part}-`))
          backAt ??= Date.now() + 2_000;
        if (backAt !== undefined && Date.now() < backAt)
          await route.abort('connectionreset');
        else await route.continue();
      });
      await page.addInitScript(() => {
        const seen = window as unknown as { __safeMode?: boolean };
        new MutationObserver(() => {
          if (document.body?.textContent?.includes('Safe mode'))
            seen.__safeMode = true;
        }).observe(document, { childList: true, subtree: true });
      });
      await page.goto('/');
      await expect(page.locator('.home-view__start')).toBeVisible({
        timeout: 30_000,
      });
      expect(backAt, `${part} was asked for`).toBeDefined();
      expect(
        await page.evaluate(
          () => (window as unknown as { __safeMode?: boolean }).__safeMode,
        ),
      ).toBeUndefined();
      await expect(page.getByText(/couldn't load/i)).toHaveCount(0);
    });
  }
});
