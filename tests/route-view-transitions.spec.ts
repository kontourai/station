import type { AccountPreferencesView } from '@kontourai/station-contracts/account-preferences';
import { expect, type Page } from '@playwright/test';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { installMockOrchestrationSse } from './helpers/orchestration';
import { json, mockTaskFirstHome } from './helpers/task-first-home';

/**
 * Opt-in page transitions (Appearance > Layout and motion > Page and component
 * transitions; `src-ui/src/app-shell/route-view-transition.ts`). Every
 * `document.startViewTransition` the page makes is recorded by wrapping the
 * native method, so a test reads what the browser was actually asked to do:
 * the direction the root carried, which pseudo-elements animated, and where
 * the chrome stood while it ran.
 */

interface TransitionRecord {
  direction: string | null;
  /** The departing page's heading in the frame the browser captures. */
  capturedHeading: string | null;
  startedAt: number;
  readyAt: number | null;
  finishedAt: number | null;
  skipped: boolean;
  animated: string[];
  rootName: string | null;
  routeName: string | null;
  sidebarName: string | null;
  sidebar: { x: number; y: number; width: number; height: number } | null;
  dock: { x: number; y: number; width: number; height: number } | null;
}

declare global {
  interface Window {
    __routeTransitions?: TransitionRecord[];
  }
}

const SIDEBAR = 'nav[aria-label="Primary navigation"]';

async function recordViewTransitions(page: Page) {
  await page.addInitScript((sidebarSelector) => {
    const records: TransitionRecord[] = [];
    window.__routeTransitions = records;
    const native = Document.prototype.startViewTransition;
    if (typeof native !== 'function') return;
    const box = (element: Element | null) => {
      if (!element) return null;
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    Document.prototype.startViewTransition = function (
      this: Document,
      ...args: Parameters<Document['startViewTransition']>
    ) {
      const record: TransitionRecord = {
        direction: this.documentElement.getAttribute('data-route-transition'),
        capturedHeading: null,
        startedAt: performance.now(),
        readyAt: null,
        finishedAt: null,
        skipped: false,
        animated: [],
        rootName: null,
        routeName: null,
        sidebarName: null,
        sidebar: null,
        dock: null,
      };
      records.push(record);
      // Animation-frame callbacks run before the browser captures the old
      // state in that frame, so this reads what the outgoing snapshot shows.
      requestAnimationFrame(() => {
        record.capturedHeading =
          this.querySelector('main h1')?.textContent ?? null;
      });
      const transition = native.apply(this, args);
      transition.ready.then(
        () => {
          record.readyAt = performance.now();
          // What the browser is animating, read once the pseudo-elements
          // exist: a chrome name here would mean chrome is in a snapshot.
          record.animated = this.getAnimations()
            .map(
              (animation) =>
                (animation.effect as KeyframeEffect | null)?.pseudoElement ??
                '',
            )
            .filter((pseudo) => pseudo.startsWith('::view-transition'));
          record.rootName = getComputedStyle(
            this.documentElement,
          ).viewTransitionName;
          const main = this.getElementById('station-main');
          record.routeName = main
            ? getComputedStyle(main).viewTransitionName
            : null;
          const sidebar = this.querySelector(sidebarSelector);
          record.sidebarName = sidebar
            ? getComputedStyle(sidebar).viewTransitionName
            : null;
          record.sidebar = box(sidebar);
          record.dock = box(this.getElementById('chat-dock'));
        },
        () => {
          record.skipped = true;
        },
      );
      transition.finished.then(
        () => {
          record.finishedAt = performance.now();
        },
        () => {
          record.finishedAt = performance.now();
        },
      );
      return transition;
    };
  }, SIDEBAR);
}

const transitions = (page: Page) =>
  page.evaluate(() => window.__routeTransitions ?? []);

/** The destinations' own reads, as the navigation profile models them. */
async function mockDestinations(page: Page) {
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET') return route.fallback();
    if (path === '/api/runs') return route.fulfill(json([]));
    if (path === '/api/plugins/visibility')
      return route.fulfill(json({ principals: [] }));
    return route.fallback();
  });
  await page.route('**/scheduler/jobs', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill(json([]))
      : rejectUnexpectedFixtureRequest(route),
  );
  await page.route('**/scheduler/status', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill(
          json({
            providers: {
              'built-in': {
                id: 'built-in',
                displayName: 'Built-in Scheduler',
                running: true,
                healthy: true,
                lastTickAt: '2026-12-04T11:59:00.000Z',
              },
            },
          }),
        )
      : rejectUnexpectedFixtureRequest(route),
  );
  await page.route('**/scheduler/events', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          contentType: 'text/event-stream',
          body: ': no scheduler events in this fixture\n\n',
        })
      : rejectUnexpectedFixtureRequest(route),
  );
}

/** The account's saved appearance, as the server returns it. */
async function seedAccountPreferences(
  page: Page,
  values: AccountPreferencesView['values'],
) {
  await page.route('**/api/me/preferences', (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    const preferences: AccountPreferencesView = {
      schemaVersion: 1,
      values,
      revision: 'route-transition-fixture',
    };
    return route.fulfill(json(preferences));
  });
}

async function openHome(
  page: Page,
  {
    width = 1440,
    preferences,
    reducedMotion = 'no-preference',
  }: {
    width?: number;
    preferences?: AccountPreferencesView['values'];
    reducedMotion?: 'reduce' | 'no-preference';
  } = {},
) {
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ reducedMotion });
  await recordViewTransitions(page);
  await installMockOrchestrationSse(page);
  await mockTaskFirstHome(page, { historyCount: 4 });
  await mockDestinations(page);
  if (preferences) await seedAccountPreferences(page, preferences);
  await page.goto('/');
  // Boot, not the behavior under test: allow a loaded host its cold start.
  await expect(
    page.getByRole('heading', { level: 1, name: 'Mission Control' }),
  ).toBeVisible({ timeout: 30_000 });
  if (preferences?.motionTransitions)
    await expect(page.locator('html')).toHaveAttribute(
      'data-motion-transitions',
      'on',
    );
}

const rail = (page: Page, name = 'Primary navigation') =>
  page.getByRole('navigation', { name });

async function goTo(
  page: Page,
  name: string,
  heading = name,
  navigation = rail(page),
) {
  await navigation.getByRole('button', { name, exact: true }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: heading }),
  ).toBeVisible();
}

async function settled(page: Page, count: number) {
  await expect
    .poll(async () => {
      const records = await transitions(page);
      return (
        records.length === count &&
        records.every((record) => record.finishedAt !== null)
      );
    })
    .toBe(true);
  await expect(page.locator('html')).not.toHaveAttribute(
    'data-route-transition',
  );
}

test.describe('page transitions', () => {
  // A held route chunk must reach the page, not a service worker's cache.
  test.use({ serviceWorkers: 'block' });

  test('without the opt-in, navigation starts no view transition', async ({
    page,
  }) => {
    await openHome(page);
    await expect(page.locator('html')).not.toHaveAttribute(
      'data-motion-transitions',
    );
    await goTo(page, 'Automations');
    await goTo(page, 'Customize');
    await page.goBack();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Automations' }),
    ).toBeVisible();
    expect(await transitions(page)).toEqual([]);
    // The ordinary entrance still runs on the arriving page.
    await expect(page.locator('.route-transition')).not.toHaveClass(
      /route-transition--view-transition/,
    );
  });

  test('with the opt-in, a page hop animates only the route outlet, Back mirrored', async ({
    page,
  }) => {
    await openHome(page, { preferences: { motionTransitions: true } });
    // Load Automations' code first, so the measured hop's page arrives inside
    // its transition rather than after it from a skeleton.
    await goTo(page, 'Automations');
    await goTo(page, 'Home', 'Mission Control');
    await settled(page, 2);
    await page.evaluate(() => {
      window.__routeTransitions!.length = 0;
    });
    const sidebarBefore = await rail(page).boundingBox();
    const dock = page.locator('#chat-dock');
    const dockBefore = (await dock.count()) ? await dock.boundingBox() : null;

    await goTo(page, 'Automations');
    await settled(page, 1);
    const [forward] = await transitions(page);
    expect(forward.direction).toBe('forward');
    // The browser captured the page being left, not the arriving one.
    expect(forward.capturedHeading).toBe('Mission Control');
    expect(forward.skipped).toBe(false);
    // The outlet is the one captured, animated element; the root — and with
    // it the sidebar, toolbar and banners — is not in any snapshot.
    expect(forward.rootName).toBe('none');
    expect(forward.routeName).toBe('station-route');
    expect(forward.sidebarName).toBe('none');
    expect(forward.animated).toContain('::view-transition-old(station-route)');
    expect(forward.animated).toContain('::view-transition-new(station-route)');
    expect(
      forward.animated.filter((pseudo) => !pseudo.endsWith('(station-route)')),
    ).toEqual([]);
    // The chrome held its box while the page changed under it.
    expect(forward.sidebar).toEqual(sidebarBefore);
    if (dockBefore) expect(forward.dock).toEqual(dockBefore);
    // Short enough not to hold input: the animation is the 200ms token.
    expect(
      (forward.finishedAt ?? 0) - (forward.readyAt ?? 0),
    ).toBeLessThanOrEqual(400);
    // The arriving page skipped the CSS entrance the transition replaces.
    await expect(page.locator('.route-transition')).toHaveClass(
      /route-transition--view-transition/,
    );
    // The opt-in names nothing outside a transition.
    expect(
      await page
        .locator('#station-main')
        .evaluate((main) => getComputedStyle(main).viewTransitionName),
    ).toBe('none');

    await goTo(page, 'Customize');
    await settled(page, 2);
    await page.goBack();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Automations' }),
    ).toBeVisible();
    await settled(page, 3);
    const records = await transitions(page);
    expect(records.map((record) => record.direction)).toEqual([
      'forward',
      'forward',
      'back',
    ]);
    expect(records.map((record) => record.capturedHeading)).toEqual([
      'Mission Control',
      'Automations',
      'Customize',
    ]);

    // Home is `main`'s occupant at `/`: the shell must not render it ahead of
    // the capture either.
    await goTo(page, 'Home', 'Mission Control');
    await settled(page, 4);
    const home = (await transitions(page))[3];
    expect(home.direction).toBe('forward');
    expect(home.capturedHeading).toBe('Automations');
  });

  test('a hop pressed during a transition is taken at once and ends the first', async ({
    page,
  }) => {
    await openHome(page, { preferences: { motionTransitions: true } });
    // Stretch the outlet's animation so the second press lands inside it.
    await page.addStyleTag({
      content:
        '::view-transition-old(station-route), ::view-transition-new(station-route) { animation-duration: 4s !important; }',
    });
    await rail(page)
      .getByRole('button', { name: 'Automations', exact: true })
      .click();
    await expect
      .poll(async () => (await transitions(page))[0]?.readyAt ?? null)
      .not.toBeNull();
    await goTo(page, 'Customize');
    expect(new URL(page.url()).pathname).toBe('/customize');
    await expect
      .poll(async () => (await transitions(page)).length)
      .toBeGreaterThanOrEqual(2);
    const [first] = await transitions(page);
    // The browser skipped the first to its end rather than queueing behind it.
    expect(first.finishedAt).not.toBeNull();
    expect((first.finishedAt ?? 0) - first.startedAt).toBeLessThan(3_000);
  });

  test('a cold page cross-fades to its skeleton instead of holding the old page', async ({
    page,
  }) => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/\/ScheduleView[^/]*\.(js|tsx)(\?|$)/, async (route) => {
      await gate;
      await route.continue();
    });
    try {
      await openHome(page, { preferences: { motionTransitions: true } });
      const row = rail(page).getByRole('button', {
        name: 'Automations',
        exact: true,
      });
      await row.click();
      // The suspended outlet's own placeholder — the fallback whose mount
      // publishes the pending route — replaces the departing page, and the
      // sidebar already marks where the person is going.
      const placeholder = page
        .getByRole('main')
        .getByRole('status', { name: 'Loading view' })
        .first();
      await expect(placeholder).toBeVisible();
      await expect(row).toHaveAttribute('aria-current', 'page');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Mission Control' }),
      ).toHaveCount(0);
      // The transition ran and finished while the chunk was still held: the
      // old page is not kept on screen waiting for the new one.
      await settled(page, 1);
      await expect(placeholder).toBeVisible();
      release();
      await expect(
        page.getByRole('heading', { level: 1, name: 'Automations' }),
      ).toBeVisible();
      await expect(placeholder).toHaveCount(0);
      // It arrived after the transition, so it enters as it always has.
      await expect(page.locator('.route-transition')).not.toHaveClass(
        /route-transition--view-transition/,
      );
    } finally {
      release();
    }
  });

  test('device reduced motion keeps navigation instant', async ({ page }) => {
    await openHome(page, {
      preferences: { motionTransitions: true },
      reducedMotion: 'reduce',
    });
    await goTo(page, 'Automations');
    await page.goBack();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Mission Control' }),
    ).toBeVisible();
    expect(await transitions(page)).toEqual([]);
  });

  test('the Reduced motion choice keeps navigation instant', async ({
    page,
  }) => {
    await openHome(page, {
      preferences: { motionTransitions: true, motion: 'reduce' },
    });
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduce');
    await goTo(page, 'Automations');
    await page.goBack();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Mission Control' }),
    ).toBeVisible();
    expect(await transitions(page)).toEqual([]);
  });

  test('on a phone the drawer swaps the page directly and Back animates', async ({
    page,
  }) => {
    await openHome(page, {
      width: 390,
      preferences: { motionTransitions: true },
    });
    await page
      .getByRole('banner')
      .getByRole('button', { name: 'Toggle menu' })
      .click();
    await goTo(
      page,
      'Automations',
      'Automations',
      rail(page, 'Mobile navigation'),
    );
    // The open drawer is modal over the outlet, so that hop swaps directly.
    expect(await transitions(page)).toEqual([]);
    await page.goBack();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Mission Control' }),
    ).toBeVisible();
    await settled(page, 1);
    const [back] = await transitions(page);
    expect(back.direction).toBe('back');
    expect(back.skipped).toBe(false);
    const overflow = await page.evaluate(
      () => document.scrollingElement!.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
