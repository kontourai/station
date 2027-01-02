import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import { installMockOrchestrationSse } from './helpers/orchestration';
import { mockTaskFirstHome } from './helpers/task-first-home';

// Boot paints the shell before its data and later chunks arrive. What it
// paints first holds the place of what replaces it: Home's column while the
// projects read is out, the Projects list and the sidebar rows. Hold the
// read to measure the swap. Block the worker so the palette request can
// also be held while measuring its shortcut.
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

  for (const width of [1440, 768, 390, 320]) {
    test(`boot placeholders hold the sidebar and Home column at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await mockTaskFirstHome(page, { historyCount: 8 });
      await installMockOrchestrationSse(page);
      let releaseProjects = () => {};
      const projectsGate = new Promise<void>((resolve) => {
        releaseProjects = resolve;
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
        const skeletonWork = await box(skeleton.locator(':scope > *').nth(1));
        const loadingRow = desktop
          ? await box(
              nav
                .getByRole('status', { name: 'Loading projects' })
                .locator('.skeleton-list__item')
                .first(),
            )
          : null;
        // The quiet rows come with the page and hold their places from here on.
        const rows = [
          nav.getByRole('button', { name: 'Home', exact: true }),
          nav.getByRole('button', { name: /^Chats/ }),
          nav.getByRole('button', { name: 'Automations', exact: true }),
          nav.getByText('Projects', { exact: true }),
        ];
        const tops = async () =>
          Promise.all(rows.map(async (row) => (await box(row)).y));
        const topsBefore = desktop ? await tops() : [];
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
        const work = await box(page.locator('.home-view__dash'));
        expect(Math.abs(work.y - skeletonWork.y)).toBeLessThanOrEqual(8);
        if (!loadingRow) return;
        // A loading project row is a project row's height.
        const projectRow = nav.getByRole('button', {
          name: 'Station',
          exact: true,
        });
        await expect(projectRow).toBeVisible();
        expect(loadingRow.height).toBe((await box(projectRow)).height);
        expect(await tops()).toEqual(topsBefore);
      } finally {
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
  // They come in these two packs (`scripts/vite-start-packs.ts`).
  for (const part of ['start-shell', 'start-chat']) {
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

// Everything beyond the start is asked for when it is needed. Search stands for
// all of it here: a person presses, and what they wrote meanwhile must stay.
test.describe('a part whose file does not arrive', () => {
  test.use({ serviceWorkers: 'block' });
  test.setTimeout(90_000);
  const WORDS = 'Words that must stay';
  type Answer = 'here' | 'cut off' | 'gone' | 'a page instead';

  async function openHome(page: Page) {
    await mockTaskFirstHome(page, { historyCount: 2 });
    await installMockOrchestrationSse(page);
    const file = { answer: 'here' as Answer, cuts: 0, asked: 0 };
    // Only Station's own entry page tells an update from a stranger's answer.
    const station = { updated: false };
    await page.route(
      (url) => url.pathname === '/' && url.search === '?current',
      async (route) => {
        const response = await route.fetch();
        const entry = await response.text();
        await route.fulfill({
          response,
          body: station.updated
            ? entry.replace(/(\/assets\/index-)[\w-]{8}/, '$1ZZZZZZZZ')
            : entry,
        });
      },
    );
    await page.route(/\/assets\/CommandPalette-[^/]*\.js/, async (route) => {
      file.asked += 1;
      if (file.cuts > 0 || file.answer === 'cut off') {
        file.cuts -= 1;
        return route.abort('connectionreset');
      }
      if (file.answer === 'gone') return route.fulfill({ status: 404 });
      if (file.answer === 'a page instead')
        return route.fulfill({
          // As such pages say; a browser would keep it for this address.
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
          },
          body: '<!doctype html><title>Station</title>',
        });
      return route.continue();
    });
    await page.goto('/');
    const box = page.locator('.home-view__start').getByRole('textbox').first();
    await expect(box).toBeVisible({ timeout: 30_000 });
    await box.fill(WORDS);
    const press = () =>
      page
        .getByRole('banner')
        .getByRole('button', { name: /^Search or run a command/ })
        .click();
    const search = page.getByRole('dialog', { name: 'Command palette' });
    const failed = page.getByText("Couldn't load search");
    // In the window itself: the page's own notice lies behind it.
    const reload = page
      .getByRole('dialog')
      .getByRole('button', { name: 'Reload Station' });
    return { box, failed, file, press, reload, search, station };
  }

  test('two broken tries: the press is answered, and nobody notices', async ({
    page,
  }) => {
    const { box, failed, file, press, search } = await openHome(page);
    file.cuts = 2;
    await press();
    await expect(search).toBeVisible();
    await expect(failed).toHaveCount(0);
    expect(file.asked).toBeGreaterThan(2);
    await page.keyboard.press('Escape');
    await expect(box).toHaveValue(WORDS);
  });

  test('away for longer: says so, and is there again without a press', async ({
    page,
  }) => {
    const { box, failed, file, press, reload, search } = await openHome(page);
    file.answer = 'cut off';
    await press();
    await expect(failed).toBeVisible({ timeout: 30_000 });
    await expect(reload).toHaveCount(0);
    file.answer = 'here';
    await expect(search).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Escape');
    await expect(box).toHaveValue(WORDS);
  });

  for (const answer of ['gone', 'a page instead'] as const)
    test(`updated meanwhile (${answer}): the reload is offered and helps`, async ({
      page,
    }) => {
      // The last pack of the start is missing as well: what asks before a
      // reload must not be in it.
      let withoutLast = true;
      await page.route(/\/assets\/start-rest-[^/]*\.js/, (route) =>
        withoutLast
          ? route.abort('connectionreset')
          : route.continue().catch(() => {}),
      );
      const { box, file, press, reload, search, station } =
        await openHome(page);
      station.updated = true;
      file.answer = answer;
      await press();
      await expect(reload).toBeVisible({ timeout: 30_000 });
      // The reason stands in the window: the page's own notice lies behind it.
      await expect(
        page
          .getByRole('dialog')
          .getByText('Station was updated. Reload to go on.'),
      ).toBeVisible();
      // Nothing reloads by itself under what somebody is writing.
      await expect(box).toHaveValue(WORDS);
      // The page that the reload brings is the new build, and says so. WebKit
      // may still hold the stranger's page under the file's address.
      file.answer = 'here';
      station.updated = false;
      withoutLast = false;
      await reload.click();
      const question = page.getByRole('alertdialog');
      await question.getByRole('button', { name: 'Cancel' }).click();
      await expect(question).toHaveCount(0);
      await expect(box).toHaveValue(WORDS);
      await reload.click();
      const loaded = page.waitForEvent('load');
      await question
        .getByRole('button', { name: 'Reload', exact: true })
        .click();
      await loaded;
      await expect(box).toBeVisible({ timeout: 30_000 });
      await press();
      await expect(search).toBeVisible();
    });

  // A sign-in page of the network, a proxy: not an update, and not for ever.
  for (const answer of ['gone', 'a page instead'] as const)
    test(`somebody else answers (${answer}): Retry, no word of an update`, async ({
      page,
    }) => {
      const { box, failed, file, press, reload, search } = await openHome(page);
      file.answer = answer;
      await press();
      await expect(failed).toBeVisible({ timeout: 30_000 });
      await expect(reload).toHaveCount(0);
      await expect(page.getByText(/Station was updated/)).toHaveCount(0);
      file.answer = 'here';
      // It may also come by itself just now.
      await page
        .getByRole('button', { name: 'Retry' })
        .click({ timeout: 2_000 })
        .catch(() => {});
      await expect(search).toBeVisible({ timeout: 30_000 });
      await page.keyboard.press('Escape');
      await expect(box).toHaveValue(WORDS);
    });

  test('away, then updated: the promise to try again ends in a reload', async ({
    page,
  }) => {
    const { failed, file, press, reload, station } = await openHome(page);
    file.answer = 'cut off';
    await press();
    await expect(failed).toBeVisible({ timeout: 30_000 });
    station.updated = true;
    file.answer = 'gone';
    await expect(reload).toBeVisible({ timeout: 30_000 });
  });
});
