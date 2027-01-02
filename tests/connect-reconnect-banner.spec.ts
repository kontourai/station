import { join } from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { E2E_STATION_COMPATIBILITY } from './helpers/current-station-contract';
import { e2eOperatorAuthorizationHeaders } from './helpers/e2e-operator-credential';
import { test } from './helpers/fixture-audit';
import { expectNothingMoves } from './helpers/no-movement';
import {
  openStationDetailsDialog,
  STATION_CHIP_CONNECTED_NAME,
} from './helpers/station-chrome';
import { mockTaskFirstHome } from './helpers/task-first-home';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

const ENVIRONMENT_ID = '11111111-1111-4111-8111-111111111111';
const RECOVERED_URL = 'https://recovered.example.test';

const STATUS_READY = JSON.stringify({
  ready: true,
  acp: { connected: false, connections: [] },
  clis: {},
  prerequisites: [],
  providers: {
    configuredChatReady: true,
    configured: [],
    detected: { ollama: false, bedrock: false },
  },
});

// Cold navigation can outlast the normal action timeout. Keep the outage
// and recovery assertions on their own deadlines.
const INITIAL_VIEW_TIMEOUT_MS = 15_000;
const BACKGROUND_FAILURE =
  /Couldn't load this part of Station|This part comes back with Station/;

async function openHome(page: Page): Promise<Locator> {
  await page.goto('/');
  const home = page.getByRole('form', { name: 'Start work' });
  await expect(home).toBeVisible({ timeout: INITIAL_VIEW_TIMEOUT_MS });
  return home;
}

async function seedConnection(
  page: Page,
  recovered: boolean | string = false,
  environmentId: string | null = null,
) {
  const credential = process.env.STATION_E2E_HOST_CREDENTIAL;
  if (!credential) {
    throw new Error('Reconnect coverage requires the runner host credential');
  }
  await page.addInitScript(
    ({ hostCredential, recoveredUrl, environmentId }) => {
      const now = Date.now();
      window.localStorage.setItem(
        'station-connect-connections',
        JSON.stringify([
          {
            profileVersion: 4,
            id: 'c1',
            name: 'Dev Server',
            url: window.location.origin,
            environmentId,
            credentialRef: {
              credentialVersion: 1,
              kind: 'connection',
              id: 'c1',
            },
            credentialState: 'saved',
            lastConnected: now,
            lastSuccessAt: now,
          },
          ...(recoveredUrl
            ? [
                {
                  profileVersion: 4,
                  id: 'c2',
                  name: 'Recovered Station',
                  url: recoveredUrl,
                  credentialRef: {
                    credentialVersion: 1,
                    kind: 'connection',
                    id: 'c2',
                  },
                  credentialState: 'saved',
                  lastConnected: now,
                  lastSuccessAt: now,
                },
              ]
            : []),
        ]),
      );
      window.localStorage.setItem('station-connect-connections-active', 'c1');
      window.localStorage.setItem(
        'station-connect-connections-credentials',
        JSON.stringify({
          'connection:c1': hostCredential,
          ...(recoveredUrl ? { 'connection:c2': hostCredential } : {}),
        }),
      );
      window.localStorage.setItem('station:onboarding-setup-dismissed', '1');
    },
    {
      hostCredential: credential,
      environmentId,
      recoveredUrl:
        typeof recovered === 'string'
          ? recovered
          : recovered
            ? RECOVERED_URL
            : undefined,
    },
  );
}

async function installTransport(
  page: Page,
  state: {
    healthy: boolean;
    bootId: string;
    inFlight: number;
    maxInFlight: number;
    /** Counts the reachability reads, for a spec that attributes recovery. */
    identityRequests?: number;
    /** Holds each reachability read until it settles, once a spec sets it. */
    gate?: Promise<void>;
  },
) {
  await page.route('**/.well-known/station/v1', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        schemaVersion: 1,
        environmentId: ENVIRONMENT_ID,
        authentication: { scheme: 'bearer', protocolVersion: 1 },
        transports: { http: 1, sse: 1, websocket: 1 },
        capabilities: { accessRequestMatchNumberV1: true },
        compatibility: E2E_STATION_COMPATIBILITY,
      }),
    }),
  );
  // `OnboardingGate` gates first paint on its own `/api/system/status` query
  // (react-query, `retry: 2` with up to a ~2s+4s exponential backoff) —
  // separate from the compatibility-aware reachability probe this suite
  // drives through `/api/system/identity` below. Leaving it unmocked meant
  // this test depended on the REAL live Station instance answering
  // `/api/system/status` fast and without a transient failure. Isolated,
  // against an idle server, it always did; run in parallel with the rest of
  // the e2e suite hammering the same one live instance, an occasional slow
  // or dropped first response pushed the retry backoff past this test's
  // fixed assertion timeouts — the actual "passes isolated, fails in
  // parallel" cause (archive#985), not a leaked-state race. The status this gate
  // needs is always "ready" for every scenario this file drives (the
  // backend really is up throughout; only the compatibility probe below
  // simulates unreachability), so mock it the same way every other e2e spec
  // in this suite already does instead of depending on real server timing.
  await page.route('**/api/system/status', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: STATUS_READY,
    }),
  );
  await page.route('**/api/system/identity', async (route) => {
    state.identityRequests = (state.identityRequests ?? 0) + 1;
    await state.gate;
    state.inFlight += 1;
    state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
    await new Promise((resolve) => setTimeout(resolve, 40));
    state.inFlight -= 1;
    if (!state.healthy) {
      await route.abort('connectionrefused');
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ bootId: state.bootId }),
    });
  });
}

/**
 * Opens the Station details dialog by the app event the Review Station
 * actions use. It is a seam for specs about what happens once the dialog is
 * open; the journey that proves a person can reach it clicks the visible
 * notice row or Review Station link instead (`reviewStationNoticeFromChip`,
 * `reviewStationFromStationPage`).
 */
async function openStationDetails(page: Page) {
  await openStationDetailsDialog(page);
  const details = page.getByRole('dialog', {
    name: 'Station details',
    exact: true,
  });
  await expect(details).toBeVisible();
  return details;
}

/**
 * Opens the Station details dialog the way a person does with a Station
 * notice standing: the chip's menu, then its "Review N Station notices" row.
 * It returns the dialog once it is visible.
 */
async function reviewStationNoticeFromChip(page: Page) {
  await page.getByTestId('app-toolbar-connection').tap();
  await page
    .getByRole('button', { name: /^Review \d+ Station notices?$/ })
    .tap();
  const details = page.getByRole('dialog', {
    name: 'Station details',
    exact: true,
  });
  await expect(details).toBeVisible();
  return details;
}

/**
 * The same dialog from the Station page's own Review Station link, which sits
 * beside the Station's name while it has a notice: chip menu, Manage Station,
 * then that link.
 */
async function reviewStationFromStationPage(page: Page) {
  await page.getByTestId('app-toolbar-connection').tap();
  await page.getByRole('menuitem', { name: 'Manage Station' }).tap();
  await page.getByRole('button', { name: 'Review Station', exact: true }).tap();
  const details = page.getByRole('dialog', {
    name: 'Station details',
    exact: true,
  });
  await expect(details).toBeVisible();
  return details;
}

test.describe('compatibility-aware reconnect', () => {
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'wait' });
  });

  test('deduplicates probes and recovers without reloading', async ({
    page,
  }) => {
    await seedConnection(page);
    const state = {
      healthy: true,
      bootId: 'boot-1',
      inFlight: 0,
      maxInFlight: 0,
    };
    await installTransport(page, state);
    await openHome(page);

    await page.evaluate(() => {
      (
        window as typeof window & { __reconnectSentinel?: true }
      ).__reconnectSentinel = true;
    });

    state.healthy = false;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    const connection = page.getByTestId('app-toolbar-connection');
    await expect(connection).toHaveAttribute('aria-label', /Offline/);
    expect(state.maxInFlight).toBe(1);

    state.healthy = true;
    state.bootId = 'boot-2';
    await test.step('Daily · Reconnect to verified new boot', async () => {
      await page.evaluate(() => window.dispatchEvent(new Event('online')));

      // Connected again: the name alone, with no state word before "Station
      // menu". Every chip state ends in "Station menu", so only the whole name
      // says the Station recovered.
      await expect(
        page.getByRole('button', { name: STATION_CHIP_CONNECTED_NAME }),
      ).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const profiles = JSON.parse(
              localStorage.getItem('station-connect-connections') ?? '[]',
            ) as Array<{ lastBootId?: string }>;
            return profiles[0]?.lastBootId;
          }),
        )
        .toBe('boot-2');
      // Recovered in place: the same document, not a reload.
      expect(
        await page.evaluate(
          () =>
            (window as typeof window & { __reconnectSentinel?: true })
              .__reconnectSentinel,
        ),
      ).toBe(true);
    });
  });

  test.describe('with nothing saved for offline use', () => {
    // The service worker serves code it has saved, so an outage would not
    // reach these parts and the routes below would not see the requests.
    test.use({ serviceWorkers: 'block' });

    test('fills in parts that could not load while the Station was away', async ({
      page,
    }, testInfo) => {
      await seedConnection(page);
      const state = {
        healthy: true,
        bootId: 'boot-1',
        inFlight: 0,
        maxInFlight: 0,
      };
      await installTransport(page, state);
      // The Station serves its own code and styles, so an outage takes those
      // away too.
      let inboxMissing = true;
      let inboxRequests = 0;
      await page.route('**/assets/**', (route) => {
        const inbox = /\/NotificationHistory-[^/]+\.js/.test(
          route.request().url(),
        );
        if (inbox) inboxRequests += 1;
        return !state.healthy || (inbox && inboxMissing)
          ? route.abort('connectionrefused')
          : route.continue();
      });
      const connection = page.getByTestId('app-toolbar-connection');
      const setStation = async (healthy: boolean) => {
        state.healthy = healthy;
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        if (healthy)
          await expect(
            page.getByRole('button', { name: STATION_CHIP_CONNECTED_NAME }),
          ).toBeVisible();
        else await expect(connection).toHaveAttribute('aria-label', /Offline/);
      };
      const start = await openHome(page);

      await setStation(false);
      const inbox = page.getByRole('button', { name: /^Inbox/ });
      await inbox.click();
      const inboxFailure = page.getByText("Couldn't load the inbox.");
      const noticesFailure = page.getByText("Couldn't load notifications.");
      const waiting = page.getByRole('status').filter({
        hasText: "Couldn't load the inbox. Comes back with Station.",
      });
      await expect(waiting).toBeVisible({ timeout: 15_000 });
      // The notices also failed, and leave the outage to the connection state.
      await expect(noticesFailure).toHaveCount(0);
      const retry = (failure: Locator) =>
        page
          .getByRole('alert')
          .filter({ has: failure })
          .getByRole('button', { name: 'Retry', exact: true });
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(waiting).toBeVisible();
        await expect(waiting.getByRole('button')).toHaveCount(0);
        await expect(retry(inboxFailure)).toHaveCount(0);
        await page.screenshot({
          path: testInfo.outputPath(`inbox-failed-${width}.png`),
        });
      }

      // Retry becomes useful once Station answers but the inbox still cannot load.
      const before = inboxRequests;
      await page.setViewportSize({ width: 390, height: 844 });
      await setStation(true);
      await expect(noticesFailure).toHaveCount(0);
      await expect.poll(() => inboxRequests).toBeGreaterThan(before);
      await expect(waiting).toHaveCount(0);
      await retry(inboxFailure).click({ trial: true });
      await expect(inboxFailure).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath('inbox-failed-twice.png'),
      });
      await page.setViewportSize({ width: 1440, height: 900 });

      // Typing elsewhere puts the failed panel away. The next reconnect loads
      // it again without a press, and without opening it over the text.
      const message = start.getByRole('textbox');
      await message.click();
      await expect(inboxFailure).toHaveCount(0);
      await message.pressSequentially('Half a thought');
      await setStation(false);
      const away = inboxRequests;
      inboxMissing = false;
      await setStation(true);
      await expect.poll(() => inboxRequests).toBeGreaterThan(away);
      const opened = page.getByRole('link', { name: 'Open inbox' });
      await expect(opened).toHaveCount(0);
      await expect(message).toBeFocused();
      await expect(message).toHaveValue('Half a thought');
      await inbox.click();
      await expect(opened).toBeVisible();
      // With its styles: the build does not ask for a failed stylesheet twice.
      await expect(page.locator('.notification-history')).toHaveCSS(
        'position',
        'fixed',
      );
      // It is here now: opening it again asks for nothing.
      const here = inboxRequests;
      await page.keyboard.press('Escape');
      await expect(opened).toHaveCount(0);
      await inbox.click();
      await expect(opened).toBeVisible();
      expect(inboxRequests).toBe(here);
    });

    test('a failed header menu closes without Retry or Reload', async ({
      page,
    }, testInfo) => {
      await seedConnection(page);
      await installTransport(page, {
        healthy: true,
        bootId: 'boot-1',
        inFlight: 0,
        maxInFlight: 0,
      });
      let requests = 0;
      let firstLoad = 0;
      await page.route('**/assets/NotificationHistory-*.js*', (route) => {
        requests += 1;
        return route.abort('failed');
      });
      const start = await openHome(page);
      const inbox = page.getByRole('button', { name: /^Inbox/ });
      const failure = page.getByRole('alert').filter({
        hasText: "Couldn't load the inbox.",
      });
      const close = page.getByRole('button', { name: 'Close', exact: true });
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        for (const way of ['button', 'Escape', 'outside']) {
          await inbox.click();
          await expect(failure).toBeVisible({ timeout: 15_000 });
          firstLoad ||= requests;
          if (way === 'button') {
            const boxes = await Promise.all(
              ['Retry', 'Reload Station'].map((name) =>
                failure
                  .getByRole('button', { name, exact: true })
                  .boundingBox(),
              ),
            );
            expect(boxes[0]!.y).toBe(boxes[1]!.y);
            const target = await close.boundingBox();
            expect(target!.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
            expect(target!.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
            await page.screenshot({
              path: testInfo.outputPath(`failed-panel-${width}.png`),
            });
            await close.click();
          } else if (way === 'Escape') await page.keyboard.press('Escape');
          else await start.getByRole('textbox').click();
          await expect(failure).toHaveCount(0);
        }
      }
      // Closing is not a retry.
      expect(requests).toBeLessThanOrEqual(2 * firstLoad);
    });

    test('one outage has one message, and the page stays where it was', async ({
      page,
    }, testInfo) => {
      await seedConnection(page);
      const state = {
        healthy: true,
        bootId: 'boot-1',
        inFlight: 0,
        maxInFlight: 0,
      };
      await installTransport(page, state);
      await page.route('**/assets/**', (route) =>
        state.healthy ? route.continue() : route.abort('connectionrefused'),
      );
      // The sidebar's own reads end with the Station too.
      await page.route('**/api/me/layouts**', (route) =>
        state.healthy ? route.fallback() : route.abort('connectionrefused'),
      );
      const check = () =>
        page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.goto('/automations');
      const heading = page.getByRole('heading', {
        name: 'Automations',
        level: 1,
      });
      await expect(heading).toBeVisible({ timeout: INITIAL_VIEW_TIMEOUT_MS });
      const place = () => heading.boundingBox();
      const before = await place();

      state.healthy = false;
      await check();
      await expect(page.getByTestId('app-toolbar-connection')).toHaveAttribute(
        'aria-label',
        /Offline/,
      );
      // Longer than a part waits before it speaks for itself.
      await expect
        .poll(() => page.evaluate(() => performance.now()), { timeout: 15_000 })
        .toBeGreaterThan(
          (await page.evaluate(() => performance.now())) + 5_000,
        );
      await expect(page.getByText(/^Couldn't load/)).toHaveCount(0);
      expect(await place()).toEqual(before);
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await page.screenshot({
          path: testInfo.outputPath(`one-message-${width}.png`),
        });
      }

      // Back: nothing is left to say, and the page is where it was.
      state.healthy = true;
      await check();
      await expect(
        page.getByTestId('app-toolbar-connection'),
      ).not.toHaveAttribute('aria-label', /Offline/, { timeout: 15_000 });
      await expect(page.getByText(/^Couldn't load/)).toHaveCount(0);
      await expect(page.locator('.toast-card')).toHaveCount(0);
      expect(await place()).toEqual(before);
    });

    for (const width of [390, 1280]) {
      test(`Start during an outage waits in sight and starts once by itself at ${width}px`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 844 });
        const commands: Array<Record<string, unknown>> = [];
        await mockTaskFirstHome(page, { commands });
        await seedConnection(page);
        const state = {
          healthy: true,
          bootId: 'boot-1',
          inFlight: 0,
          maxInFlight: 0,
        };
        await installTransport(page, state);
        for (const part of ['**/api/**', '**/assets/**'])
          await page.route(part, (route) =>
            state.healthy ? route.fallback() : route.abort('connectionrefused'),
          );
        const sent = () =>
          commands
            .filter((one) => one.type === 'sendExecutionMessage')
            .map((one) => (one.input as { message?: string }).message);
        const message = 'Summarise the release notes';
        const home = await openHome(page);
        const field = home.getByRole('textbox', {
          name: 'What would you like done?',
        });
        await field.fill(message);
        const start = home.getByRole('button', { name: 'Start', exact: true });
        await expect(start).toBeEnabled();

        state.healthy = false;
        const check = () =>
          page.evaluate(() => window.dispatchEvent(new Event('online')));
        await check();
        await expect(
          page.getByTestId('app-toolbar-connection'),
        ).toHaveAttribute('aria-label', /Offline/);
        const kept = home.getByText('Starts when Station is ready');
        await expectNothingMoves(page, {
          control: home.locator('.start-composer__box'),
          action: () => start.click(),
          message: kept,
        });
        await expect(field).toHaveValue(message);
        await expect(page.getByText(BACKGROUND_FAILURE)).toHaveCount(0);
        await page.screenshot({
          path: testInfo.outputPath(`start-in-outage-${width}.png`),
        });
        // The button says it, and the box; nothing else does.
        await expect(page.locator('.toast-card')).toHaveCount(0);
        await page.screenshot({
          path: testInfo.outputPath(`start-waits-${width}.png`),
        });

        // Back: it goes by itself, once.
        expect(sent()).toEqual([]);
        state.healthy = true;
        await check();
        await expect.poll(sent).toEqual([message]);
        await expect(kept).toHaveCount(0);
        // Longer than a second start would take to follow.
        const settled = (await page.evaluate(() => performance.now())) + 1_500;
        await expect
          .poll(() => page.evaluate(() => performance.now()))
          .toBeGreaterThan(settled);
        expect(sent()).toEqual([message]);
        // And in one chat: a second one would have an id of its own.
        const chats = commands
          .filter((one) => one.type === 'sendExecutionMessage')
          .map((one) => (one.input as { threadId?: string }).threadId);
        expect(new Set(chats).size).toBe(1);
      });
    }

    test('opens a page that could not load once the Station is back', async ({
      page,
    }, testInfo) => {
      await seedConnection(page);
      const state = {
        healthy: true,
        bootId: 'boot-1',
        inFlight: 0,
        maxInFlight: 0,
      };
      await installTransport(page, state);
      let missing = true;
      // Launch checks share the last startup file. Only the requested page
      // should report a failure while both files are missing.
      const background = /\/assets\/start-rest-[^/?]+\.js(?:\?|$)/;
      let missedBackground = false;
      await page.route(background, (route) => {
        if (!missing) return route.continue();
        missedBackground = true;
        return route.abort('failed');
      });
      await page.route('**/assets/DeveloperView-*', (route) =>
        missing ? route.abort('failed') : route.continue(),
      );
      await openHome(page);
      await expect.poll(() => missedBackground).toBe(true);
      await page.evaluate(() => {
        Object.assign(window, { __sameDocument: true });
      });
      const probe = () =>
        page.evaluate(() => window.dispatchEvent(new Event('online')));
      state.healthy = false;
      await probe();
      await expect(page.getByTestId('app-toolbar-connection')).toHaveAttribute(
        'aria-label',
        /Offline/,
      );
      await page.evaluate(() => {
        window.history.pushState({}, '', '/developer');
        window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
      });
      const failure = page.getByRole('alert').filter({
        hasText: "Couldn't load this page.",
      });
      await expect(failure).toContainText('Station may be restarting.', {
        timeout: 15_000,
      });
      await expect(
        failure.getByRole('button', { name: 'Reload Station' }),
      ).toBeVisible();
      await expect(
        failure.getByRole('button', { name: 'Retry', exact: true }),
      ).toBeVisible();
      await expect(page.getByText(BACKGROUND_FAILURE)).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath('page-failed.png') });

      missing = false;
      state.healthy = true;
      const [restored] = await Promise.all([
        page.waitForResponse(background, { timeout: 5_000 }),
        probe().then(() => expect(failure).toHaveCount(0)),
      ]);
      expect(restored.ok()).toBe(true);
      await expect(
        page.getByRole('heading', { name: 'Logs', level: 1 }),
      ).toBeVisible();
      await expect(page.getByText(BACKGROUND_FAILURE)).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath('page-back.png') });
      expect(await page.evaluate(() => '__sameDocument' in window)).toBe(true);
    });
  });

  test('keeps the toolbar chip and its Retry usable on a phone viewport', async ({
    page,
  }) => {
    await seedConnection(page);
    await page.setViewportSize({ width: 390, height: 844 });
    const state: Parameters<typeof installTransport>[1] = {
      healthy: true,
      bootId: 'boot-mobile',
      inFlight: 0,
      maxInFlight: 0,
    };
    await installTransport(page, state);
    // The page's timers are the automatic retry ladder. Install the fake clock
    // before the page loads so it can be paused once the menu shows, as the
    // standalone Retry spec does.
    await page.clock.install();
    await openHome(page);
    state.healthy = false;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    const connection = page.getByTestId('app-toolbar-connection');
    await expect(connection).toHaveAttribute('aria-label', /Offline/);
    const actionBox = await connection.boundingBox();
    expect(actionBox).not.toBeNull();
    expect(actionBox!.x).toBeGreaterThanOrEqual(0);
    expect(actionBox!.x + actionBox!.width).toBeLessThanOrEqual(390);
    expect(actionBox!.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect(actionBox!.y + actionBox!.height).toBeLessThanOrEqual(844);
    // The chip opens the Station menu, which leads with Retry while the
    // Station cannot connect. This fixture has no notice, so there is no
    // "Review N Station notices" row to look for.
    const requestsBeforeOpening = state.identityRequests ?? 0;
    await connection.click();
    // The menu's own Retry: the page has other Retry buttons.
    const menu = page.locator('.app-toolbar__station-switcher');
    const retry = menu.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible();
    await expect(
      menu.getByRole('button', { name: /^Review \d+ Station notices?$/ }),
    ).toHaveCount(0);
    // Opening a failed Station's menu checks it again. Finish that probe
    // before attributing a later probe to the menu's Retry.
    await expect
      .poll(() => state.identityRequests ?? 0)
      .toBeGreaterThan(requestsBeforeOpening);
    await expect.poll(() => state.inFlight).toBe(0);
    await expect(connection).toHaveAttribute('aria-label', /Offline/);
    await expect(retry).toBeVisible();
    // Pause the automatic ladder without fast-forwarding a transport deadline.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 250);
    // The click's own read is held, so it is seen to be the one that recovers.
    const requestsBeforeRetry = state.identityRequests ?? 0;
    let release!: () => void;
    state.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await retry.click();
      await expect
        .poll(() => state.identityRequests ?? 0)
        .toBeGreaterThan(requestsBeforeRetry);
      state.healthy = true;
    } finally {
      // A failed assertion must not leave the held read pending: the route
      // handler would otherwise outlive the test.
      state.gate = undefined;
      release();
    }
    // The held read has gone out as the click's own. Let the page's timers run
    // again so the connected state can settle.
    await page.clock.resume();
    await expect(connection).toHaveAttribute(
      'aria-label',
      STATION_CHIP_CONNECTED_NAME,
    );
  });

  test('selects another saved healthy Station after connection failure on mobile', async ({
    page,
    baseURL,
  }) => {
    await seedConnection(page, true);
    await page.setViewportSize({ width: 390, height: 844 });
    let recoveredStatusRequests = 0;
    let primaryHealthy = true;

    if (!baseURL || !process.env.STATION_E2E_HOST_CREDENTIAL) {
      throw new Error(
        'Station switching requires the runner backend and credential',
      );
    }
    const backend = baseURL;
    const credential = process.env.STATION_E2E_HOST_CREDENTIAL;
    // The recovered address aliases the real runner backend. Only the health
    // probes below are modeled; inventory reads retain their real contracts.
    await page.route(`${RECOVERED_URL}/**`, async (route) => {
      const requested = new URL(route.request().url());
      if (route.request().headers().accept?.includes('text/event-stream')) {
        await route.abort('connectionrefused');
        return;
      }
      // Provider catalogs and release discovery can wait on external hosts;
      // this connection-selection fixture explicitly leaves them unavailable.
      if (
        [
          '/api/models',
          '/api/agents',
          '/api/models/capabilities',
          '/api/system/core-update',
        ].includes(requested.pathname)
      ) {
        await route.fulfill({
          status: 503,
          json: {
            success: false,
            error: 'Catalog and release discovery unavailable in this fixture',
          },
        });
        return;
      }
      const response = await route.fetch({
        url: new URL(requested.pathname + requested.search, backend).href,
        headers: {
          ...route.request().headers(),
          authorization: `Bearer ${credential}`,
        },
      });
      await route.fulfill({ response });
    });
    await page.route('**/.well-known/station/v1', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          schemaVersion: 1,
          environmentId: ENVIRONMENT_ID,
          authentication: { scheme: 'bearer', protocolVersion: 1 },
          transports: { http: 1, sse: 1, websocket: 1 },
          capabilities: { accessRequestMatchNumberV1: true },
          compatibility: E2E_STATION_COMPATIBILITY,
        }),
      }),
    );
    await page.route('**/api/system/status', async (route) => {
      if (new URL(route.request().url()).origin === RECOVERED_URL) {
        recoveredStatusRequests += 1;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: STATUS_READY,
      });
    });
    // Readiness keeps the shell usable; compatibility identity is the
    // connection-health probe that owns the toolbar indicator.
    await page.route('**/api/system/identity', async (route) => {
      if (
        new URL(route.request().url()).origin !== RECOVERED_URL &&
        !primaryHealthy
      ) {
        await route.abort('connectionrefused');
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ bootId: 'recovered-boot' }),
      });
    });

    await openHome(page);
    primaryHealthy = false;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByTestId('app-toolbar-connection')).toHaveAttribute(
      'aria-label',
      /Offline/,
    );
    const details = await openStationDetails(page);
    await details
      .getByRole('button', { name: 'Manage Stations', exact: true })
      .click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'View details for Recovered Station' })
      .click();
    await page
      .getByRole('button', { name: 'Switch to Recovered Station', exact: true })
      .click();
    await expect.poll(() => recoveredStatusRequests).toBeGreaterThanOrEqual(1);
    await page.getByRole('button', { name: 'Close Station manager' }).click();

    await expect(page.getByRole('button', { name: 'Toggle menu' })).toBeVisible(
      {
        timeout: 10_000,
      },
    );
    await expect(page.getByTestId('app-toolbar-connection')).toContainText(
      'Recovered Station',
    );
    await expect(page.getByTestId('app-toolbar-connection')).toHaveAttribute(
      'aria-label',
      STATION_CHIP_CONNECTED_NAME,
    );
    await expect(page.getByRole('form', { name: 'Start work' })).toBeVisible();
    expect(recoveredStatusRequests).toBeGreaterThanOrEqual(2);
  });
  test.describe('390px Connections', () => {
    test.use({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });

    for (const identityMismatch of [false, true]) {
      test.describe(
        identityMismatch ? 'with a Station notice' : 'without a Station notice',
        () => {
          test.beforeEach(async ({ page, baseURL }) => {
            if (!baseURL)
              throw new Error(
                'The Connections matrix requires an isolated Station URL',
              );
            const secondStation = new URL(baseURL);
            secondStation.hostname =
              secondStation.hostname === 'localhost'
                ? '127.0.0.1'
                : 'localhost';
            await seedConnection(page, secondStation.origin, ENVIRONMENT_ID);
            await installTransport(page, {
              healthy: true,
              bootId: 'connections-mobile-boot',
              inFlight: 0,
              maxInFlight: 0,
            });
            await page.route(
              new URL('/.well-known/station/v1', secondStation).href,
              (route) =>
                route.fulfill({
                  json: {
                    schemaVersion: 1,
                    environmentId: '22222222-2222-4222-8222-222222222222',
                    authentication: { scheme: 'bearer', protocolVersion: 1 },
                    transports: { http: 1, sse: 1, websocket: 1 },
                    capabilities: { accessRequestMatchNumberV1: true },
                    compatibility: E2E_STATION_COMPATIBILITY,
                  },
                }),
            );
            if (identityMismatch) {
              await page.route(`${baseURL}/.well-known/station/v1`, (route) =>
                route.fulfill({
                  json: {
                    schemaVersion: 1,
                    environmentId: '33333333-3333-4333-8333-333333333333',
                    authentication: { scheme: 'bearer', protocolVersion: 1 },
                    transports: { http: 1, sse: 1, websocket: 1 },
                    capabilities: { accessRequestMatchNumberV1: true },
                    compatibility: E2E_STATION_COMPATIBILITY,
                  },
                }),
              );
            }
          });

          test('Connections navigation, setup and writable details', async ({
            page,
            baseURL,
          }) => {
            test.slow();
            if (!baseURL)
              throw new Error(
                'The Connections matrix requires the isolated Station URL',
              );
            const headers = e2eOperatorAuthorizationHeaders(
              process.env.STATION_E2E_HOST_CREDENTIAL,
            );
            const suffix = identityMismatch ? 'notice' : 'healthy';
            const toolId = `phone-tool-${suffix}`;
            // The identity mismatch is a transient Station notice, not a
            // condition that blocks work, so Home's workspace offers no
            // Review Station action for it. The notice is reached from the
            // chip's menu and from the Station page, which the unit tests
            // pin to the same dialog.
            await page.goto('/');
            const toolbar = page.getByTestId('app-toolbar-connection');
            await expect(toolbar).toHaveAttribute(
              'aria-label',
              identityMismatch
                ? /Station changed/
                : STATION_CHIP_CONNECTED_NAME,
            );
            if (identityMismatch) {
              for (const reach of [
                reviewStationNoticeFromChip,
                reviewStationFromStationPage,
              ]) {
                const details = await reach(page);
                await expect(
                  details.getByText(/isn't the one this device paired with/),
                ).toBeVisible();
                await details
                  .getByRole('button', { name: 'Close Station details' })
                  .tap();
                await expect(details).toBeHidden();
                await page.goto('/');
              }
            } else {
              await toolbar.tap();
              // The menu is a lazy chunk: wait for its surface, or an absent
              // notice row would be a count taken before anything mounted.
              await expect(
                page.getByRole('menu', { name: 'Choose Station' }),
              ).toBeVisible();
              await expect(
                page.getByRole('button', {
                  name: /^Review \d+ Station notices?$/,
                }),
              ).toHaveCount(0);
              await page.keyboard.press('Escape');
            }
            await page.goto('/connections/computers');
            await expect(toolbar).toHaveAttribute(
              'aria-label',
              identityMismatch
                ? /Station changed/
                : STATION_CHIP_CONNECTED_NAME,
            );

            // Computers is a retained route for relay invites and sits outside
            // Customize, so it has no Customize eyebrow. A person on it goes
            // the way the app offers on a phone: the drawer's Customize entry.
            await page.getByRole('button', { name: 'Toggle menu' }).tap();
            await page
              .getByRole('button', {
                name: /^Customize(?:, needs attention)?$/,
              })
              .tap();
            await expect(page).toHaveURL(
              (url) => url.pathname === '/customize',
            );
            await expect(toolbar).toHaveAttribute(
              'aria-label',
              identityMismatch
                ? /Station changed/
                : STATION_CHIP_CONNECTED_NAME,
            );

            // Connections is not a destination: its parts are Customize
            // items. On a phone the Customize list is hidden, so an item is
            // reached the way a person does it there — up to the Customize
            // landing (the page eyebrow, when there is one), then the item.
            const openCustomizeItem = async (title: string) => {
              // Every Customize item page this walk starts from carries the
              // eyebrow, and Computers is reached by the drawer; a missing
              // eyebrow fails here rather than being papered over with a
              // reload.
              if (new URL(page.url()).pathname !== '/customize') {
                if (new URL(page.url()).pathname.startsWith('/connections/')) {
                  // Computers sits outside Customize and has no eyebrow: take
                  // the drawer's Customize entry, as a person on it would.
                  await page.getByRole('button', { name: 'Toggle menu' }).tap();
                  await page
                    .getByRole('button', {
                      name: /^Customize(?:, needs attention)?$/,
                    })
                    .tap();
                } else {
                  await page
                    .locator('.page__label')
                    .getByRole('link', { name: 'Customize', exact: true })
                    .tap();
                }
              }
              await expect(page).toHaveURL(
                (url) => url.pathname === '/customize',
              );
              await page
                .locator('.customize-landing')
                .getByRole('link', { name: new RegExp(`^${title}\\b`) })
                .tap();
            };

            const sections = [
              {
                title: 'Providers',
                path: '/customize/providers',
                add: 'Add provider',
                target: '/customize/providers/new',
              },
              {
                title: 'Engines',
                path: '/customize/engines',
                add: 'Add engine',
                target: '/customize/engines/new',
              },
              {
                title: 'Tools',
                heading: 'Tool servers',
                path: '/customize/tools',
                add: 'Add tool server',
                target: '/customize/tools/new',
              },
              {
                // A status page: there is nothing to add.
                title: 'Knowledge',
                path: '/customize/knowledge',
              },
            ];
            for (const section of sections) {
              await test.step(section.title, async () => {
                // Same walk for each: up to the landing, then in.
                await openCustomizeItem(section.title);
                await expect(page).toHaveURL(
                  (url) => url.pathname === section.path,
                );
                await expect(
                  page.getByRole('heading', {
                    name: section.heading ?? section.title,
                    level: 1,
                    exact: true,
                  }),
                ).toBeVisible();
                if (identityMismatch) {
                  await expect(
                    toolbar.getByRole('img', { name: /Station notices/ }),
                  ).toBeVisible();
                }
                if (!section.add) {
                  await expect(
                    page.getByRole('button', { name: /^Add\b/ }),
                  ).toHaveCount(0);
                  return;
                }
                await page
                  .getByRole('button', { name: section.add, exact: true })
                  .tap();
                if (section.target) {
                  await expect(page).toHaveURL(
                    (url) => url.pathname + url.search === section.target,
                  );
                  await page.goBack();
                  await expect(page).toHaveURL(
                    (url) => url.pathname === section.path,
                  );
                } else {
                  const chooser = page.getByRole('dialog', {
                    name: 'What do you want to do?',
                  });
                  await expect(chooser).toBeVisible();
                  await chooser
                    .getByRole('button', { name: 'Close add a computer' })
                    .tap();
                  await expect(chooser).toBeHidden();
                }
              });
            }

            await test.step('Saved model and tool details', async () => {
              await openCustomizeItem('Providers');
              await page
                .getByRole('button', {
                  name: 'Add provider',
                  exact: true,
                })
                .tap();
              await page
                .getByRole('button', {
                  name: 'Add a custom endpoint',
                  exact: true,
                })
                .tap();
              // The check is answered by the fixture, never by a provider; the
              // save that follows it is the Station's own, so what it persists
              // is still asserted below.
              await page.route('**/api/connections/check', async (route) => {
                expect(route.request().method()).toBe('POST');
                await route.fulfill({
                  json: {
                    success: true,
                    data: {
                      status: 'passed',
                      checkedAt: new Date().toISOString(),
                      models: [{ id: 'fixture-model', name: 'fixture-model' }],
                      modelCount: 1,
                      testMessage: 'not-sent',
                    },
                  },
                });
              });
              await page
                .getByRole('textbox', { name: 'Address', exact: true })
                .fill(new URL(`/__e2e_phone/model-${suffix}/v1`, baseURL).href);
              await page
                .getByRole('textbox', { name: 'Key', exact: true })
                .fill('fixture-not-a-real-key');
              await page
                .getByRole('button', { name: 'Advanced', exact: true })
                .tap();
              await page
                .getByRole('textbox', { name: 'Name', exact: true })
                .fill(`Phone model ${suffix}`);
              await page
                .getByRole('textbox', { name: 'Default model', exact: true })
                .fill('fixture-model');
              const createModel = page.waitForResponse(
                (response) =>
                  response.request().method() === 'POST' &&
                  new URL(response.url()).pathname === '/api/connections',
              );
              await page
                .getByRole('button', { name: 'Check and add', exact: true })
                .tap();
              const created = await createModel;
              expect(created.ok()).toBe(true);
              const {
                data: { id: modelId },
              } = (await created.json()) as { data: { id: string } };
              // The saved address points at a missing local endpoint. The
              // second check cannot confirm it, but it is still editable.
              await expect(
                page.getByRole('alert', {
                  name: 'Provider saved, not confirmed',
                }),
              ).toContainText('Open the provider and choose Retry check.');
              await page
                .getByRole('button', {
                  name: 'Open provider',
                  exact: true,
                })
                .tap();
              await expect(page).toHaveURL(
                (url) => url.pathname === `/customize/providers/${modelId}`,
              );
              // The saved provider's settings sit under the page's Advanced.
              await page
                .getByRole('button', { name: 'Advanced', exact: true })
                .first()
                .tap();

              await page.route(
                `**/api/connections/${modelId}/test`,
                async (route) => {
                  expect(route.request().method()).toBe('POST');
                  await route.fulfill({
                    json: {
                      success: true,
                      data: {
                        healthy: false,
                        reason: 'The fixture provider rejected the API key.',
                      },
                    },
                  });
                },
              );
              await expect(
                page.getByRole('button', { name: 'Load models', exact: true }),
              ).toHaveCount(0);
              const hideAll = page.getByRole('button', {
                name: 'Hide all (1)',
                exact: true,
              });
              const showAll = page.getByRole('button', {
                name: 'Show all (1)',
                exact: true,
              });
              await expect(showAll).toBeDisabled();
              await expect(
                page.getByRole('button', {
                  name: 'Move Fixture Model up',
                  exact: true,
                }),
              ).toBeDisabled();
              await expect(
                page.getByRole('button', {
                  name: 'Move Fixture Model down',
                  exact: true,
                }),
              ).toBeDisabled();
              await hideAll.tap();
              await expect(
                page.getByText('0 of 1 visible', { exact: true }),
              ).toBeVisible();
              await expect(hideAll).toBeDisabled();
              await showAll.tap();
              await expect(
                page.getByText('1 of 1 visible', { exact: true }),
              ).toBeVisible();
              await page
                .getByRole('button', {
                  name: 'Add Fixture Model to favorites',
                  exact: true,
                })
                .tap();
              await page
                .getByRole('button', {
                  name: 'Remove Fixture Model from favorites',
                  exact: true,
                })
                .tap();
              await page
                .getByRole('button', {
                  name: 'Hide Fixture Model',
                  exact: true,
                })
                .tap();
              await expect(
                page.getByText('0 of 1 visible', { exact: true }),
              ).toBeVisible();
              await page
                .getByRole('button', {
                  name: 'Show Fixture Model',
                  exact: true,
                })
                .tap();
              await expect(
                page.getByText('1 of 1 visible', { exact: true }),
              ).toBeVisible();
              const defaultModel = page.getByRole('combobox', {
                name: 'Default model',
                exact: true,
              });
              await defaultModel.selectOption('');
              await expect(defaultModel).toHaveValue('');
              await defaultModel.selectOption('fixture-model');
              const enabled = page.getByRole('checkbox', {
                name: 'Enabled',
                exact: true,
              });
              await enabled.uncheck();
              await expect(enabled).not.toBeChecked();
              await enabled.check();
              const modelAdvanced = page.getByRole('button', {
                name: 'Advanced',
                exact: true,
              });
              const connectionType = page.getByRole('combobox', {
                name: 'Connection type',
                exact: true,
              });
              await expect(modelAdvanced).toHaveAttribute(
                'aria-expanded',
                'true',
              );
              await expect(connectionType).toBeVisible();
              await modelAdvanced.tap();
              await expect(connectionType).toBeHidden();
              await modelAdvanced.tap();
              await expect(connectionType).toBeVisible();
              const modelPath = `/api/connections/${modelId}`;
              // The Providers overview lists each saved provider as a link
              // row (2.11); only its editor is a split pane.
              const updatedModel = page.getByRole('link', {
                name: new RegExp(`^Renamed model ${suffix}`),
              });
              const retried = page.waitForRequest(
                (request) =>
                  request.method() === 'POST' &&
                  new URL(request.url()).pathname ===
                    `/api/connections/${modelId}/test`,
              );
              await page
                .getByRole('button', { name: 'Retry check', exact: true })
                .tap();
              await retried;
              await page
                .getByRole('button', {
                  name: 'More provider actions',
                  exact: true,
                })
                .tap();
              await page
                .getByRole('menuitem', { name: 'Delete provider', exact: true })
                .tap();
              const deleteModel = page.getByRole('alertdialog');
              await expect(deleteModel).toContainText(`Phone model ${suffix}`);
              await deleteModel.getByRole('button', { name: 'Cancel' }).tap();
              await page
                .getByRole('textbox', { name: 'Name', exact: true })
                .fill(`Renamed model ${suffix}`);
              const modelSaved = page.waitForResponse(
                (response) =>
                  response.request().method() === 'PUT' &&
                  new URL(response.url()).pathname === modelPath,
              );
              await page
                .getByRole('button', { name: 'Save', exact: true })
                .tap();
              expect((await modelSaved).ok()).toBe(true);
              const savedModel = await page.request.get(modelPath, { headers });
              expect(await savedModel.json()).toMatchObject({
                data: { name: `Renamed model ${suffix}` },
              });
              await openCustomizeItem('Providers');
              // The Providers overview is a page of rows with no search box.
              await expect(updatedModel).toBeVisible();
              await updatedModel.tap();
              await page
                .getByRole('button', {
                  name: 'More provider actions',
                  exact: true,
                })
                .tap();
              await page
                .getByRole('menuitem', { name: 'Delete provider', exact: true })
                .tap();
              const modelDeleted = page.waitForResponse(
                (response) =>
                  response.request().method() === 'DELETE' &&
                  new URL(response.url()).pathname === modelPath,
              );
              await deleteModel
                .getByRole('button', { name: 'Delete', exact: true })
                .tap();
              expect((await modelDeleted).ok()).toBe(true);
              expect(
                (await page.request.get(modelPath, { headers })).status(),
              ).toBe(404);
              await expect(page).toHaveURL(/\/customize\/providers$/);
              await expect(updatedModel).toHaveCount(0);

              await openCustomizeItem('Tools');
              await expect(
                page.getByRole('button', { name: /^Station Docs\b/ }),
              ).toBeVisible();
              const toolPath = `/integrations/${toolId}`;
              const toolResponse = (method: string, path: string) =>
                page.waitForResponse(
                  (response) =>
                    response.request().method() === method &&
                    new URL(response.url()).pathname === path,
                );
              await page
                .getByRole('button', { name: 'Add tool server', exact: true })
                .tap();
              const add = page.getByRole('dialog', { name: 'Add tool server' });
              await add.getByRole('tab', { name: 'Your own' }).tap();
              await add.getByRole('button', { name: 'Fill in a form' }).tap();
              await add
                .getByRole('textbox', { name: 'Name', exact: true })
                .fill(toolId);
              await add
                .getByRole('combobox', { name: 'Where it runs' })
                .selectOption('streamable-http');
              await add
                .getByRole('textbox', { name: 'Address', exact: true })
                .fill(new URL(`/${toolId}/mcp`, baseURL).href);
              const createdTool = toolResponse(
                'POST',
                '/integrations/reviewed',
              );
              const initialCheck = toolResponse(
                'POST',
                `${toolPath}/reconnect`,
              );
              await add.getByRole('button', { name: 'Add and check' }).tap();
              expect((await createdTool).status()).toBe(201);
              expect((await initialCheck).ok()).toBe(true);
              await add.getByRole('button', { name: 'Not now' }).tap();
              await page
                .getByRole('button', { name: toolId, exact: true })
                .tap();
              const updatedTool = page.getByRole('button', {
                name: new RegExp(`^Renamed tool server ${suffix}`),
              });
              await expect(page).toHaveURL(
                (url) => url.pathname === `/customize/tools/${toolId}`,
              );
              const bindings = page.getByRole('region', {
                name: 'Secret bindings',
              });
              const bindingsDisclosure = bindings.getByText('Secret bindings', {
                exact: true,
              });
              await bindingsDisclosure.tap();
              await expect(
                bindings.getByRole('textbox', {
                  name: 'Reference',
                  exact: true,
                }),
              ).toBeVisible();
              await expect(
                bindings.getByRole('button', {
                  name: 'Create binding',
                  exact: true,
                }),
              ).toBeDisabled();
              await bindingsDisclosure.tap();
              await expect(
                bindings.getByRole('textbox', {
                  name: 'Reference',
                  exact: true,
                }),
              ).toBeHidden();
              const moreToolActions = page.getByRole('button', {
                name: 'More tool server actions',
                exact: true,
              });
              const toolActions = page.getByRole('menu', {
                name: 'More tool server actions',
                exact: true,
              });
              const deleteAction = toolActions.getByRole('menuitem', {
                name: 'Remove',
                exact: true,
              });
              await moreToolActions.tap();
              await deleteAction.tap();
              const deleteTool = page.getByRole('alertdialog', {
                name: 'Remove tool server',
              });
              await deleteTool.getByRole('button', { name: 'Cancel' }).tap();
              const advancedTool = page.getByRole('button', {
                name: 'Advanced',
                exact: true,
              });
              await advancedTool.tap();
              await page
                .getByRole('textbox', { name: 'Display name', exact: true })
                .fill(`Renamed tool server ${suffix}`);
              const toolSaved = toolResponse('PUT', toolPath);
              await page
                .getByRole('button', { name: 'Save', exact: true })
                .tap();
              expect((await toolSaved).ok()).toBe(true);
              const savedTool = await page.request.get(toolPath, { headers });
              expect(await savedTool.json()).toMatchObject({
                data: { displayName: `Renamed tool server ${suffix}` },
              });
              await page
                .getByRole('link', { name: 'Tool servers', exact: true })
                .tap();
              const toolSearch = page.getByRole('searchbox', {
                name: 'Search tool servers',
              });
              await expect(updatedTool).toBeVisible();
              await toolSearch.fill('nothing-matches-this-tool');
              await expect(updatedTool).toHaveCount(0);
              await toolSearch.clear();
              await updatedTool.tap();
              const turnOn = page.getByRole('button', {
                name: 'Turn on',
                exact: true,
              });
              for (const enabled of [true, false]) {
                const lifecycle = toolResponse('POST', `${toolPath}/enabled`);
                if (enabled) await turnOn.tap();
                else {
                  await moreToolActions.tap();
                  await toolActions
                    .getByRole('menuitem', { name: 'Turn off', exact: true })
                    .tap();
                }
                expect((await lifecycle).ok()).toBe(true);
                const state = await page.request.get(toolPath, { headers });
                expect(await state.json()).toMatchObject({ data: { enabled } });
                await expect(turnOn).toHaveCount(enabled ? 0 : 1);
              }

              const account = page.getByRole('region', {
                name: 'Your connected account',
              });
              const authorize = toolResponse(
                'POST',
                `${toolPath}/oauth/authorize`,
              );
              await account
                .getByRole('button', {
                  name: /^(Sign in|Connect your account)$/,
                })
                .tap();
              expect((await authorize).status()).toBe(400);
              await expect(
                account.getByText('Account action failed', { exact: true }),
              ).toBeVisible();
              await expect(
                account.getByRole('button', {
                  name: 'Open sign-in page',
                  exact: true,
                }),
              ).toHaveCount(0);
              const checkedAt = page
                .getByRole('region', { name: 'Details', exact: true })
                .locator('time');
              await expect(checkedAt).toBeVisible();
              const previousCheck = await checkedAt.getAttribute('datetime');
              await moreToolActions.tap();
              const toolChecked = toolResponse('POST', `${toolPath}/reconnect`);
              await toolActions
                .getByRole('menuitem', { name: 'Check now' })
                .tap();
              const checked = await toolChecked;
              expect(checked.ok()).toBe(true);
              const newCheck = (await checked.json()).data.probe.checkedAt;
              expect(newCheck).toEqual(expect.stringMatching(/\S/));
              expect(newCheck).not.toBe(previousCheck);
              await expect(checkedAt).toHaveAttribute('datetime', newCheck);
              await advancedTool.tap();
              await page
                .getByRole('button', { name: 'Raw JSON', exact: true })
                .tap();
              await expect(
                page.getByRole('heading', {
                  name: 'Raw configuration',
                  exact: true,
                }),
              ).toBeVisible();
              await page
                .getByRole('button', { name: 'Form', exact: true })
                .tap();
              await expect(
                page.getByRole('textbox', {
                  name: 'Display name',
                  exact: true,
                }),
              ).toHaveValue(`Renamed tool server ${suffix}`);
              await moreToolActions.tap();
              await deleteAction.tap();
              const toolDeleted = toolResponse('DELETE', toolPath);
              await deleteTool
                .getByRole('button', { name: 'Remove', exact: true })
                .tap();
              expect((await toolDeleted).ok()).toBe(true);
              expect(
                (await page.request.get(toolPath, { headers })).status(),
              ).toBe(404);
              await expect(page).toHaveURL(/\/customize\/tools$/);
              await expect(updatedTool).toHaveCount(0);
              await page.goto('/connections/computers');
            });

            await test.step('Engine setup and Knowledge navigation', async () => {
              await openCustomizeItem('Engines');
              await page
                .getByRole('button', { name: 'Add engine', exact: true })
                .tap();
              const custom = page.getByRole('button', {
                name: 'Custom engine',
                exact: true,
              });
              await custom.tap();
              const engineSetup = page.getByRole('region', {
                name: 'Engine setup',
              });
              await expect(
                page.getByRole('heading', {
                  name: 'Custom engine',
                  exact: true,
                }),
              ).toBeVisible();
              await expect(
                engineSetup.getByRole('button', { name: 'Check engine' }),
              ).toBeDisabled();
              await engineSetup
                .getByRole('button', { name: 'Back', exact: true })
                .tap();
              await expect(custom).toBeVisible();
              await page.route('**/acp/connections', (route) =>
                route.request().method() === 'POST'
                  ? route.fulfill({
                      json: {
                        success: false,
                        error: 'The fixture engine command is unavailable.',
                      },
                    })
                  : route.fallback(),
              );
              await custom.tap();
              await engineSetup
                .getByLabel('Name', { exact: true })
                .fill('Phone fixture engine');
              await engineSetup
                .getByRole('textbox', { name: 'Command', exact: true })
                .fill('station-e2e-unavailable');
              await engineSetup
                .getByRole('button', { name: 'Check engine', exact: true })
                .tap();
              await expect(engineSetup.getByRole('alert')).toContainText(
                'Unavailable',
              );
              const retry = page.waitForRequest(
                (request) =>
                  request.method() === 'POST' &&
                  new URL(request.url()).pathname === '/acp/connections',
              );
              await engineSetup
                .getByRole('button', { name: 'Retry', exact: true })
                .tap();
              await retry;
              await expect(engineSetup.getByRole('alert')).toContainText(
                'Unavailable',
              );
              await engineSetup
                .getByRole('button', { name: 'Edit setup', exact: true })
                .tap();
              await expect(
                engineSetup.getByRole('textbox', {
                  name: 'Command',
                  exact: true,
                }),
              ).toHaveValue('station-e2e-unavailable');
              await engineSetup
                .getByRole('button', { name: 'Back', exact: true })
                .tap();
              await expect(custom).toBeVisible();

              await page.goBack();
              await expect(page).toHaveURL(/\/customize\/engines$/);

              await openCustomizeItem('Knowledge');
              await expect(
                page.getByRole('heading', {
                  name: 'Agents can search your files',
                }),
              ).toBeVisible();
              await page
                .getByRole('link', { name: 'Open in Settings', exact: true })
                .tap();
              await expect(page).toHaveURL(
                (url) =>
                  url.pathname === '/settings' &&
                  url.searchParams.get('view') === 'knowledge',
              );
              await page.goBack();
              await expect(page).toHaveURL(
                (url) => url.pathname === '/customize/knowledge',
              );
              await page.goto('/connections/computers');
            });

            await test.step('Computer chooser branches', async () => {
              await page.evaluate(() => {
                Object.defineProperty(navigator, 'mediaDevices', {
                  configurable: true,
                  value: {
                    getUserMedia: () =>
                      Promise.reject(
                        new DOMException('No camera', 'NotFoundError'),
                      ),
                  },
                });
              });
              const add = page.getByRole('button', {
                name: 'Add computer',
                exact: true,
              });
              const chooser = page.getByRole('dialog', {
                name: 'What do you want to do?',
              });
              await add.tap();
              await chooser
                .getByRole('button', { name: /^Connect a Station/ })
                .tap();
              const setup = page.getByRole('dialog', {
                name: 'Connect a Station',
                exact: true,
              });
              await expect(chooser).toBeHidden();
              await expect(
                setup.getByRole('button', { name: 'Continue' }),
              ).toBeDisabled();
              await setup
                .getByRole('button', { name: 'Pairing code', exact: true })
                .tap();
              await expect(
                setup.getByRole('textbox', {
                  name: 'Pairing code',
                  exact: true,
                }),
              ).toBeVisible();
              await setup
                .getByRole('button', { name: 'Scan QR', exact: true })
                .tap();
              await expect(
                setup.getByRole('status').filter({
                  hasText: /^No camera here\. Type the code instead\.$/,
                }),
              ).toBeVisible();
              await expect(
                setup.getByRole('button', { name: 'Scan QR', exact: true }),
              ).toHaveCount(0);
              await expect(
                setup.getByRole('button', {
                  name: 'Pairing code',
                  exact: true,
                }),
              ).toHaveAttribute('aria-pressed', 'true');
              await expect(setup.getByText(/Camera error/)).toHaveCount(0);
              await setup
                .getByRole('button', { name: 'Station address', exact: true })
                .tap();
              await expect(
                setup.getByRole('textbox', {
                  name: 'Station address',
                  exact: true,
                }),
              ).toBeVisible();
              await expect(
                setup.getByRole('button', {
                  name: 'Station address',
                  exact: true,
                }),
              ).toHaveAttribute('aria-pressed', 'true');
              await setup
                .getByRole('button', {
                  name: 'Close Station setup',
                  exact: true,
                })
                .tap();
              await expect(setup).toBeHidden();
              await page.evaluate(() =>
                Reflect.deleteProperty(navigator, 'mediaDevices'),
              );

              await add.tap();
              await chooser
                .getByRole('button', {
                  name: /^Run work on another computer over SSH/,
                })
                .tap();
              const ssh = page.getByRole('dialog', {
                name: 'Add SSH computer',
              });
              await expect(
                ssh.getByRole('button', { name: 'Save computer' }),
              ).toBeDisabled();
              await expect(
                ssh.getByRole('button', { name: 'Test connection' }),
              ).toBeDisabled();
              await ssh
                .getByRole('button', { name: 'Close SSH computer setup' })
                .tap();
              await expect(ssh).toBeHidden();

              await add.tap();
              const guide = chooser.getByRole('link', {
                name: 'How device pairing and remote computers differ',
              });
              await expect(guide).toHaveAttribute(
                'href',
                /machine-relationships\.md$/,
              );
              const guideURL =
                'https://github.com/kontourai/station/blob/main/docs/guides/machine-relationships.md';
              await page
                .context()
                .route(guideURL, (route) =>
                  route.fulfill({ body: 'Machine relationships' }),
                );
              const guideTab = page.context().waitForEvent('page');
              await guide.tap();
              const openedGuide = await guideTab;
              await expect(openedGuide).toHaveURL(guideURL);
              await openedGuide.close();

              await chooser
                .getByRole('button', {
                  name: 'Connect a device',
                })
                .tap();
              await expect(
                page.getByRole('heading', {
                  name: 'Connect a device',
                  exact: true,
                }),
              ).toBeVisible();
              await page
                .getByRole('button', { name: 'Close Station manager' })
                .tap();
              await expect(chooser).toBeHidden();
            });
          });

          test('saves and restores the isolated Knowledge data directory', async ({
            page,
          }) => {
            const home = process.env.STATION_E2E_HOME;
            if (!home)
              throw new Error(
                'Knowledge writes require the runner-owned Station home',
              );
            const headers = e2eOperatorAuthorizationHeaders(
              process.env.STATION_E2E_HOST_CREDENTIAL,
            );
            const recordPath = '/api/connections/lancedb-builtin';
            const readDataDirectory = async () => {
              const response = await page.request.get(recordPath, { headers });
              expect(response.ok()).toBe(true);
              const record = (await response.json()) as {
                data: { config: { dataDir?: string } };
              };
              return record.data.config.dataDir ?? '';
            };
            const originalDirectory = await readDataDirectory();
            await page.goto('/customize/knowledge');
            const toolbar = page.getByTestId('app-toolbar-connection');
            await expect(toolbar).toHaveAttribute(
              'aria-label',
              identityMismatch
                ? /Station changed/
                : STATION_CHIP_CONNECTED_NAME,
            );
            // The store sits behind Advanced, which is closed on every load.
            // The field is found by its label, not by an id the page generates.
            const advanced = page.getByRole('button', { name: /^Advanced\b/ });
            const openAdvanced = async () => {
              await expect(advanced).toBeVisible();
              if ((await advanced.getAttribute('aria-expanded')) !== 'true')
                await advanced.tap();
              await expect(advanced).toHaveAttribute('aria-expanded', 'true');
            };
            const directory = page.getByRole('textbox', {
              name: 'Data directory',
              exact: true,
            });
            const save = page.getByRole('button', {
              name: 'Save',
              exact: true,
            });
            await openAdvanced();
            await expect(directory).toHaveValue(originalDirectory);
            await expect(save).toBeDisabled();
            const newDirectory = join(
              home,
              identityMismatch
                ? 'phone-notice-knowledge'
                : 'phone-healthy-knowledge',
            );
            for (const nextDirectory of [newDirectory, originalDirectory]) {
              await directory.fill(nextDirectory);
              const saved = page.waitForResponse(
                (response) =>
                  response.request().method() === 'PUT' &&
                  new URL(response.url()).pathname === recordPath,
              );
              await save.tap();
              expect((await saved).ok()).toBe(true);
              expect(await readDataDirectory()).toBe(nextDirectory);
              await page.reload();
              await openAdvanced();
              await expect(directory).toHaveValue(nextDirectory);
              await expect(save).toBeDisabled();
            }
            const tested = page.waitForResponse(
              (response) =>
                response.request().method() === 'POST' &&
                new URL(response.url()).pathname ===
                  '/api/providers/lancedb-builtin/test-vectordb',
            );
            await page
              .getByRole('button', { name: 'Test connection', exact: true })
              .tap();
            expect((await tested).ok()).toBe(true);
            await expect(
              page.getByText('Healthy', { exact: true }),
            ).toBeVisible();
          });

          test('saves, checks and removes the selected engine setup', async ({
            page,
          }) => {
            const initialName = 'Phone fixture engine';
            const updatedName = 'Renamed phone fixture engine';
            const engineFixture = {
              id: 'codex',
              kind: 'agent',
              type: 'codex',
              name: initialName,
              enabled: true,
              capabilities: ['agent-runtime'],
              config: {
                executionClass: 'connected',
                defaultModel: 'codex-mini',
              },
              status: 'ready',
              prerequisites: [],
              setup: { state: 'ready', detected: true, configured: true },
            };
            const failedCheck = {
              evidenceVersion: 1,
              level: 'configured',
              observedAt: '2026-11-18T14:00:00.000Z',
              freshness: 'fresh',
              summary: 'The fixture engine did not authorize this check.',
              smoke: {
                status: 'failed',
                testedAt: '2026-11-18T14:00:00.000Z',
                provider: 'codex',
                reason: 'The fixture engine did not authorize this check.',
                freshness: 'fresh',
                turnLimit: 1,
              },
            };
            let engine:
              | (typeof engineFixture & {
                  readinessEvidence?: typeof failedCheck;
                })
              | null = engineFixture;
            await page.route('**/api/connections/agents', (route) =>
              route.fulfill({
                json: { success: true, data: engine ? [engine] : [] },
              }),
            );
            await page.route(
              '**/api/connections/agent/codex/accounts?fields=sign-in&expired',
              (route) =>
                route.request().method() === 'GET'
                  ? route.fulfill({
                      json: {
                        success: true,
                        data: {
                          engine: 'codex',
                          activeProfileRef: null,
                          allowed: { signIn: true },
                          accounts: [
                            {
                              ref: null,
                              label: 'Default account',
                              authState: 'unauthenticated',
                              login: 'device-code',
                              signInAllowed: true,
                            },
                          ],
                        },
                      },
                    })
                  : route.fallback(),
            );
            await page.route(
              '**/api/connections/agent/codex/account-login',
              (route) =>
                route.request().method() === 'GET'
                  ? route.fulfill({
                      json: { success: true, data: { login: null } },
                    })
                  : route.fallback(),
            );
            await page.route('**/api/connections/codex', async (route) => {
              const method = route.request().method();
              if (method === 'PUT') {
                const request = route.request().postDataJSON() as {
                  name: string;
                };
                if (!engine)
                  throw new Error(
                    'The fixture engine cannot be updated after removal',
                  );
                engine = { ...engine, name: request.name };
                await route.fulfill({ json: { success: true, data: engine } });
              } else if (method === 'DELETE') {
                engine = null;
                await route.fulfill({ json: { success: true } });
              } else if (method === 'GET') {
                if (engine)
                  await route.fulfill({
                    json: { success: true, data: engine },
                  });
                else
                  await route.fulfill({
                    status: 404,
                    json: { success: false, error: 'Engine not found' },
                  });
              } else {
                await route.fallback();
              }
            });
            await page.route(
              '**/api/connections/codex/smoke',
              async (route) => {
                if (!engine)
                  throw new Error(
                    'The fixture engine cannot be checked after removal',
                  );
                engine = { ...engine, readinessEvidence: failedCheck };
                await route.fulfill({
                  json: { success: true, data: failedCheck },
                });
              },
            );
            await page.route('**/api/connections/codex/test', (route) =>
              route.fulfill({
                status: 503,
                json: {
                  success: false,
                  error: 'The fixture catalog is temporarily unavailable.',
                },
              }),
            );
            await page.goto('/customize/engines');
            await expect(
              page.getByTestId('app-toolbar-connection'),
            ).toHaveAttribute(
              'aria-label',
              identityMismatch
                ? /Station changed/
                : STATION_CHIP_CONNECTED_NAME,
            );
            // #5862 replaced the searchable rail with readiness groups.
            const initialRow = page
              .getByRole('region', {
                name: "Installed, sign-in not checked Station can start these but can't see whether they're signed in",
                exact: true,
              })
              .getByRole('link', { name: initialName, exact: true });
            await expect(initialRow).toHaveAttribute(
              'href',
              '/customize/engines/codex',
            );
            await initialRow.tap();
            const engineSection = (title: string) =>
              page.locator('[data-page-section]').filter({
                has: page.getByRole('heading', { name: title, exact: true }),
              });
            const account = engineSection('Default account');
            await expect(
              account.getByText('Signed out', { exact: true }),
            ).toBeVisible();
            // The default account signs in from here too.
            await expect(
              account.getByRole('button', { name: 'Sign in', exact: true }),
            ).toBeVisible();
            await account
              .getByRole('button', { name: 'Add account', exact: true })
              .tap();
            await expect(
              account.getByRole('textbox', { name: 'Account name' }),
            ).toBeVisible();
            await account
              .getByRole('button', { name: 'Cancel', exact: true })
              .tap();
            await expect(
              account.getByRole('textbox', { name: 'Account name' }),
            ).toHaveCount(0);
            const accountsRead = page.waitForResponse(
              (response) =>
                response.request().method() === 'GET' &&
                new URL(response.url()).pathname ===
                  '/api/connections/agent/codex/accounts',
            );
            await account
              .getByRole('button', { name: 'Refresh', exact: true })
              .tap();
            expect((await accountsRead).ok()).toBe(true);
            const activitySection = engineSection('Activity');
            const month = activitySection.getByRole('button', {
              name: '30 days',
              exact: true,
            });
            await month.tap();
            await expect(month).toHaveAttribute('aria-pressed', 'true');
            const week = activitySection.getByRole('button', {
              name: '7 days',
              exact: true,
            });
            await week.tap();
            await expect(week).toHaveAttribute('aria-pressed', 'true');
            // Station's own menu: its button names the choice in force.
            const activityFor = (choice: string) =>
              activitySection.getByRole('button', {
                name: `Activity for, ${choice}`,
                exact: true,
              });
            const chooseActivity = async (from: string, to: string) => {
              await activityFor(from).tap();
              const menu = page.getByRole('menu', { name: 'Activity for' });
              await expect(
                menu.getByRole('menuitemradio', { name: from, exact: true }),
              ).toBeChecked();
              await menu
                .getByRole('menuitemradio', { name: to, exact: true })
                .tap();
              await expect(menu).toHaveCount(0);
              await expect(activityFor(to)).toBeVisible();
              await expect(activityFor(from)).toHaveCount(0);
            };
            const accountScope = activitySection.getByText(
              'This Station · selected account · attributed runs',
            );
            const engineScope = activitySection.getByText(
              'This Station · this engine · all accounts',
            );
            await expect(engineScope).toBeVisible();
            await chooseActivity('All engine accounts', 'Selected account');
            await expect(accountScope).toBeVisible();
            await expect(engineScope).toHaveCount(0);
            await chooseActivity('Selected account', 'All engine accounts');
            await expect(engineScope).toBeVisible();
            await expect(accountScope).toHaveCount(0);
            await page
              .getByRole('link', {
                name: 'Manage proxies in Providers',
                exact: true,
              })
              .tap();
            await expect(page).toHaveURL(/\/customize\/providers$/);
            await page.goBack();
            await expect(page).toHaveURL(/\/customize\/engines\/codex$/);
            const refreshed = page.waitForResponse(
              (response) =>
                response.request().method() === 'POST' &&
                new URL(response.url()).pathname ===
                  '/api/connections/codex/test',
            );
            await engineSection('Models')
              .getByRole('button', { name: 'Refresh', exact: true })
              .tap();
            expect((await refreshed).status()).toBe(503);
            await expect(
              page.getByText('Couldn’t refresh models.', { exact: false }),
            ).toBeVisible();
            await page.getByText('Advanced', { exact: true }).tap();
            const name = page.getByRole('textbox', {
              name: 'Name',
              exact: true,
            });
            await name.fill(updatedName);
            const saved = page.waitForResponse(
              (response) =>
                response.request().method() === 'PUT' &&
                new URL(response.url()).pathname === '/api/connections/codex',
            );
            await name.press('Enter');
            expect((await saved).ok()).toBe(true);
            expect(engine?.name).toBe(updatedName);
            await page
              .getByRole('link', { name: 'Engines', exact: true })
              .tap();
            const updated = page.getByRole('link', {
              name: updatedName,
              exact: true,
            });
            await updated.tap();
            await page
              .getByRole('button', { name: 'Check connection', exact: true })
              .tap();
            const checkDialog = page.getByRole('dialog', {
              name: `Check ${updatedName}'s connection`,
              exact: true,
            });
            await expect(checkDialog).toBeVisible();
            const check = page.waitForRequest(
              (request) =>
                request.method() === 'POST' &&
                new URL(request.url()).pathname ===
                  '/api/connections/codex/smoke',
            );
            await checkDialog
              .getByRole('button', { name: 'Check', exact: true })
              .tap();
            expect((await check).postDataJSON()).toEqual({ confirmed: true });
            const readiness = page.getByRole('region', {
              name: `${updatedName} readiness`,
              exact: true,
            });
            await expect(
              readiness.getByRole('heading', {
                name: 'Check failed',
                exact: true,
              }),
            ).toBeVisible();
            await expect(readiness).toContainText(failedCheck.smoke.reason);
            await expect(
              page.getByRole('button', { name: 'Check again', exact: true }),
            ).toBeEnabled();

            const manage = page.getByRole('button', {
              name: `Manage ${updatedName}`,
              exact: true,
            });
            const remove = page.getByRole('menuitem', {
              name: 'Remove engine',
              exact: true,
            });
            await manage.tap();
            await remove.tap();
            const confirmation = page.getByRole('alertdialog', {
              name: `Remove ${updatedName}?`,
              exact: true,
            });
            await confirmation
              .getByRole('button', { name: 'Cancel', exact: true })
              .tap();
            expect(engine?.name).toBe(updatedName);
            await manage.tap();
            await remove.tap();
            const deleted = page.waitForResponse(
              (response) =>
                response.request().method() === 'DELETE' &&
                new URL(response.url()).pathname === '/api/connections/codex',
            );
            await confirmation
              .getByRole('button', { name: 'Remove', exact: true })
              .tap();
            expect((await deleted).ok()).toBe(true);
            expect(engine).toBeNull();
            await expect(confirmation).toBeHidden();
            await expect(page).toHaveURL(/\/customize\/engines$/);
            await expect(updated).toHaveCount(0);
          });

          test('saves a probed SSH computer and confirms removal', async ({
            page,
          }) => {
            const id = 'phone-ssh-computer';
            const hostAlias = 'phone-fixture-ssh';
            const name = 'Phone fixture computer';
            let stored: {
              profile: Record<string, unknown>;
              state: { phase: string } & Record<string, unknown>;
            } | null = null;
            let probePassed = false;
            await page.route('**/api/environments/ssh/probe', async (route) => {
              expect(route.request().method()).toBe('POST');
              expect(route.request().postDataJSON()).toMatchObject({
                hostAlias,
              });
              probePassed = true;
              await route.fulfill({
                json: {
                  success: true,
                  data: {
                    evidenceVersion: 1,
                    level: 'discovered',
                    freshness: 'fresh',
                    observedAt: '2026-11-18T14:00:00.000Z',
                    reachable: true,
                    summary: 'The fixture verified the SSH destination.',
                    resolved: {
                      hostname: '127.0.0.1',
                      user: 'fixture',
                      port: 2222,
                      identityAgent: 'default',
                    },
                  },
                },
              });
            });
            await page.route('**/api/environments/ssh', async (route) => {
              switch (route.request().method()) {
                case 'GET':
                  await route.fulfill({
                    json: { success: true, data: stored ? [stored] : [] },
                  });
                  return;
                case 'POST': {
                  expect(probePassed).toBe(true);
                  const input = route.request().postDataJSON() as {
                    name: string;
                    hostAlias: string;
                    remoteProjectPath: string;
                    remotePort: number;
                  };
                  expect(input).toMatchObject({ name, hostAlias });
                  const timestamp = '2026-11-18T14:00:00.000Z';
                  stored = {
                    profile: {
                      schemaVersion: 1,
                      ...input,
                      id,
                      environmentId: null,
                      hostIdentity: null,
                      verifiedProjectPath: null,
                      workerProtocolVersion: null,
                      createdAt: timestamp,
                      updatedAt: timestamp,
                      lastConnectedAt: null,
                    },
                    state: { phase: 'idle' },
                  };
                  await route.fulfill({
                    status: 201,
                    json: { success: true, data: stored },
                  });
                  return;
                }
                default:
                  await route.fallback();
              }
            });
            await page.route(`**/api/environments/ssh/${id}`, async (route) => {
              expect(route.request().method()).toBe('DELETE');
              stored = null;
              await route.fulfill({ json: { success: true } });
            });

            await page.route(
              new RegExp(`/api/environments/ssh/${id}/(connect|disconnect)$`),
              async (route) => {
                expect(route.request().method()).toBe('POST');
                if (!stored)
                  throw new Error(
                    'The fixture SSH computer must be saved before connecting',
                  );
                const connect = new URL(
                  route.request().url(),
                ).pathname.endsWith('/connect');
                if (connect)
                  stored.profile.lastConnectedAt = '2026-11-18T14:00:05.000Z';
                stored.state = connect
                  ? {
                      phase: 'connected',
                      localUrl: page.url(),
                      instanceId: 'phone-ssh-fixture',
                      sha: '1234567',
                      bootId: 'phone-ssh-boot',
                      connectedAt: '2026-11-18T14:00:05.000Z',
                    }
                  : { phase: 'disconnected', reason: 'stopped' };
                await route.fulfill({ json: { success: true, data: stored } });
              },
            );

            await page.addInitScript(() => {
              const clipboard = navigator.clipboard;
              if (clipboard) {
                Object.defineProperty(clipboard, 'writeText', {
                  configurable: true,
                  value: async () => {
                    throw new DOMException(
                      'Clipboard not allowed',
                      'NotAllowedError',
                    );
                  },
                });
              }
              const execCommand = document.execCommand.bind(document);
              document.execCommand = (command, ...args) =>
                command === 'copy' ? false : execCommand(command, ...args);
            });
            await page.goto('/connections/computers');
            await expect(
              page.getByTestId('app-toolbar-connection'),
            ).toHaveAttribute(
              'aria-label',
              identityMismatch
                ? /Station changed/
                : STATION_CHIP_CONNECTED_NAME,
            );
            const delegation = page.getByText(
              'Advanced: delegate to another Station',
              { exact: true },
            );
            await delegation.tap();
            const copy = page.getByRole('button', {
              name: 'Copy command',
              exact: true,
            });
            await copy.tap();
            await expect(
              page.getByRole('button', { name: "Can't copy", exact: true }),
            ).toBeVisible();
            await delegation.tap();
            await expect(copy).toBeHidden();
            await page
              .getByRole('button', { name: 'Add computer', exact: true })
              .tap();
            await page
              .getByRole('button', {
                name: /^Run work on another computer over SSH/,
              })
              .tap();
            const ssh = page.getByRole('dialog', {
              name: 'Add SSH computer',
            });
            const save = ssh.getByRole('button', { name: 'Save computer' });
            await expect(save).toBeDisabled();
            await ssh
              .getByPlaceholder('box-b, or 192.168.1.20')
              .fill(hostAlias);
            await ssh
              .getByRole('button', { name: 'Name and Station port' })
              .tap();
            await ssh.getByPlaceholder('Build box').fill(name);
            await ssh
              .getByRole('button', { name: 'Test connection', exact: true })
              .tap();
            await expect(
              ssh.getByText('The fixture verified the SSH destination.'),
            ).toBeVisible();
            await expect(save).toBeEnabled();
            await save.tap();
            await expect(ssh).toBeHidden();
            expect(stored).toMatchObject({ profile: { id, name, hostAlias } });

            const row = page
              .locator('.connections-computers__row')
              .filter({ hasText: name });
            await expect(row).toContainText('Not connected');
            await row
              .getByRole('button', { name: 'Connect', exact: true })
              .tap();
            await row.getByRole('button', { name: 'Stop', exact: true }).tap();
            await row
              .getByRole('button', { name: 'Resume', exact: true })
              .tap();
            await row.getByRole('button', { name: 'Stop', exact: true }).tap();
            await expect(
              row.getByRole('button', { name: 'Resume', exact: true }),
            ).toBeVisible();
            await row.getByText('Manage computer', { exact: true }).tap();
            await row
              .getByRole('button', { name: 'Remove this computer' })
              .tap();
            const confirmation = page.getByRole('alertdialog', {
              name: 'Remove computer?',
            });
            await confirmation
              .getByRole('button', { name: 'Cancel', exact: true })
              .tap();
            await expect(row).toBeVisible();
            await row
              .getByRole('button', { name: 'Remove this computer' })
              .tap();
            await confirmation
              .getByRole('button', { name: 'Remove', exact: true })
              .tap();
            await expect(row).toHaveCount(0);
            expect(stored).toBeNull();
          });

          test('Station manager actions and writable profiles', async ({
            page,
          }) => {
            await page.addInitScript(() => {
              Object.defineProperty(navigator, 'mediaDevices', {
                configurable: true,
                value: {
                  getUserMedia: () =>
                    Promise.reject(
                      new DOMException('fixture', 'NotAllowedError'),
                    ),
                },
              });
            });
            await page.goto('/connections/computers');
            const toolbar = page.getByTestId('app-toolbar-connection');
            const details = page.getByRole('dialog', {
              name: 'Station details',
            });
            await expect(toolbar).toHaveAttribute(
              'aria-label',
              identityMismatch
                ? /Station changed/
                : STATION_CHIP_CONNECTED_NAME,
            );
            await openStationDetailsDialog(page);
            if (identityMismatch) {
              const remove = details.getByRole('button', {
                name: 'Remove connection',
                exact: true,
              });
              await remove.tap();
              await expect(
                details.getByRole('button', {
                  name: 'Confirm removing this connection',
                }),
              ).toBeVisible();
              await details
                .getByRole('button', { name: 'Cancel', exact: true })
                .tap();
              await expect(remove).toBeVisible();
            }
            await details
              .getByRole('button', {
                name: identityMismatch ? 'Connect again' : 'Manage Stations',
              })
              .tap();
            await expect(details).toBeHidden();
            const managerClose = page.getByRole('button', {
              name: 'Close Station manager',
            });
            await expect(managerClose).toBeVisible();
            if (identityMismatch) {
              await expect(
                page.getByRole('button', {
                  name: 'Request access',
                  exact: true,
                }),
              ).toBeVisible();
              const access = page.getByRole('dialog', {
                name: 'Request Access',
                exact: true,
              });
              await page.route(
                '**/.well-known/station/v1/pairing/access-request',
                (route) => route.abort('connectionrefused'),
              );
              const request = page.waitForRequest(
                (request) =>
                  request.method() === 'POST' &&
                  new URL(request.url()).pathname.endsWith(
                    '/pairing/access-request',
                  ),
              );
              await access
                .getByRole('button', { name: 'Request access', exact: true })
                .tap();
              expect((await request).postDataJSON()).toMatchObject({
                showsMatchNumber: true,
              });
              await expect(
                access.getByText(
                  'Could not reach the Station at that address. Check that it is running and that this device can reach it.',
                ),
              ).toBeVisible();
              const retry = page.waitForRequest(
                (request) =>
                  request.method() === 'POST' &&
                  new URL(request.url()).pathname.endsWith(
                    '/pairing/access-request',
                  ),
              );
              await access
                .getByRole('button', { name: 'Retry', exact: true })
                .tap();
              expect((await retry).postDataJSON()).toMatchObject({
                showsMatchNumber: true,
              });
              await expect(access.getByRole('alert')).toContainText(
                'Connection request failed',
              );
              await access
                .getByRole('button', { name: 'Back', exact: true })
                .tap();
            }
            const stations = page.getByRole('dialog', {
              name: 'Stations',
              exact: true,
            });
            await expect(stations).toBeVisible();

            await test.step('Saved Station controls', async () => {
              const disclosure = stations.getByRole('button', {
                name: 'View details for Dev Server',
              });
              await disclosure.tap();
              await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
              await expect(
                stations.getByRole('button', { name: 'Switch to Dev Server' }),
              ).toBeDisabled();
              const rowActions = stations.getByRole('button', {
                name: 'More actions for Dev Server',
              });
              await rowActions.tap();
              const reachability = page.waitForRequest(
                (request) =>
                  new URL(request.url()).pathname === '/.well-known/station/v1',
              );
              await stations
                .getByRole('menuitem', { name: 'Check reachability' })
                .tap();
              await reachability;
              await expect(rowActions).toHaveAttribute(
                'aria-expanded',
                'false',
              );

              await rowActions.tap();
              await stations
                .getByRole('menuitem', { name: 'Copy address' })
                .tap();
              await expect(
                stations.getByText(
                  'Could not copy. The full address is shown above.',
                  { exact: true },
                ),
              ).toBeVisible();

              await rowActions.tap();
              await stations
                .getByRole('menuitem', { name: 'Edit Station' })
                .tap();
              const name = stations.getByRole('textbox', {
                name: 'Station name',
                exact: true,
              });
              await expect(name).toHaveValue('Dev Server');
              await name.fill('Mobile Station');
              await stations
                .getByRole('button', { name: 'Cancel', exact: true })
                .tap();
              await expect(
                stations.getByRole('button', {
                  name: 'View details for Dev Server',
                }),
              ).toBeVisible();

              await rowActions.tap();
              await stations
                .getByRole('menuitem', { name: 'Forget Station' })
                .tap();
              await expect(
                stations.getByRole('button', {
                  name: 'Confirm forgetting Dev Server',
                }),
              ).toBeVisible();
              await stations
                .getByRole('button', { name: 'Cancel', exact: true })
                .tap();
              await expect(rowActions).toBeVisible();

              await rowActions.tap();
              await stations
                .getByRole('menuitem', { name: 'Reconnect', exact: true })
                .tap();
              const reconnect = page.getByRole('dialog', {
                name: 'Request Access',
              });
              await expect(reconnect).toBeVisible();
              await reconnect
                .getByRole('button', { name: 'Back', exact: true })
                .tap();
              await expect(stations).toBeVisible();
            });

            await test.step('Renaming and forgetting the other saved Station', async () => {
              const label = 'Recovered Station';
              const renamed = 'Renamed recovery Station';
              const row = stations.getByRole('button', {
                name: `View details for ${label}`,
              });
              await row.tap();
              const activeId = () =>
                page.evaluate(() =>
                  localStorage.getItem('station-connect-connections-active'),
                );
              await stations
                .getByRole('button', {
                  name: `Switch to ${label}`,
                  exact: true,
                })
                .tap();
              await expect.poll(activeId).toBe('c2');
              await stations
                .getByRole('button', {
                  name: 'View details for Dev Server',
                  exact: true,
                })
                .tap();
              await stations
                .getByRole('button', {
                  name: 'Switch to Dev Server',
                  exact: true,
                })
                .tap();
              await expect.poll(activeId).toBe('c1');
              await expect(row).toHaveAttribute('aria-expanded', 'true');
              await row.tap({ position: { x: 20, y: 14 } });
              await expect(row).toHaveAttribute('aria-expanded', 'false');
              await row.tap();
              const rowDetails = stations
                .locator('.station-connect-row')
                .filter({
                  has: page.getByRole('button', {
                    name: `View details for ${label}`,
                  }),
                });
              await rowDetails
                .getByRole('button', { name: 'Edit Station', exact: true })
                .tap();
              await stations
                .getByRole('textbox', { name: 'Station name', exact: true })
                .fill(renamed);
              await stations
                .getByRole('button', { name: 'Save', exact: true })
                .tap();
              const updated = stations.getByRole('button', {
                name: `View details for ${renamed}`,
              });
              await expect(updated).toBeVisible();

              const persisted = () =>
                page.evaluate(() => {
                  const records = JSON.parse(
                    localStorage.getItem('station-connect-connections') ?? '[]',
                  ) as { id: string; name: string }[];
                  return (
                    records.find((record) => record.id === 'c2')?.name ?? null
                  );
                });
              await expect.poll(persisted).toBe(renamed);
              await stations
                .getByRole('button', { name: `More actions for ${renamed}` })
                .tap();
              await stations
                .getByRole('menuitem', { name: 'Forget Station' })
                .tap();
              await stations
                .getByRole('button', { name: `Confirm forgetting ${renamed}` })
                .tap();
              await expect(updated).toHaveCount(0);
              await expect.poll(persisted).toBeNull();
            });

            await test.step('Station manager pairing entry points', async () => {
              await stations
                .getByRole('button', {
                  name: 'Enter a pairing code',
                  exact: true,
                })
                .tap();
              const enter = page.getByRole('dialog', {
                name: 'Enter a pairing code',
              });
              await expect(
                enter.getByRole('button', { name: 'Enter a pairing code' }),
              ).toHaveAttribute('aria-pressed', 'true');
              await expect(
                enter.getByRole('button', { name: 'Connect', exact: true }),
              ).toBeDisabled();
              await page.evaluate(() => {
                Object.defineProperty(navigator.clipboard, 'readText', {
                  configurable: true,
                  value: () =>
                    Promise.reject(
                      new DOMException(
                        'Clipboard not allowed',
                        'NotAllowedError',
                      ),
                    ),
                });
              });
              await enter
                .getByRole('button', {
                  name: 'Paste pairing code',
                  exact: true,
                })
                .tap();
              await expect(enter.getByRole('alert')).toContainText(
                'Clipboard paste is unavailable.',
              );
              await enter
                .getByRole('button', { name: 'Back', exact: true })
                .tap();

              await page.evaluate(() => {
                Object.defineProperty(navigator, 'mediaDevices', {
                  configurable: true,
                  value: undefined,
                });
              });
              await stations
                .getByRole('button', { name: 'Scan a QR code', exact: true })
                .tap();
              const fallback = page.getByRole('dialog', {
                name: 'Enter a pairing code',
                exact: true,
              });
              await expect(fallback.getByLabel('Pairing code')).toBeVisible();
              await expect(
                fallback.getByRole('button', {
                  name: 'Scan a QR code',
                  exact: true,
                }),
              ).toHaveCount(0);
              await expect(fallback.getByText(/Camera error/)).toHaveCount(0);
              await fallback
                .getByRole('button', { name: 'Back', exact: true })
                .tap();

              await page.evaluate(() => {
                Object.defineProperty(navigator, 'mediaDevices', {
                  configurable: true,
                  value: {
                    getUserMedia: () =>
                      Promise.reject(
                        new DOMException('No camera', 'NotFoundError'),
                      ),
                  },
                });
              });
              await stations
                .getByRole('button', { name: 'Scan a QR code', exact: true })
                .tap();
              await expect(
                fallback.getByRole('status').filter({
                  hasText: /^No camera here\. Type the code instead\.$/,
                }),
              ).toBeVisible();
              await expect(fallback.getByLabel('Pairing code')).toBeVisible();
              await fallback
                .getByRole('button', { name: 'Back', exact: true })
                .tap();
              await page.evaluate(() =>
                Reflect.deleteProperty(navigator, 'mediaDevices'),
              );

              await stations
                .getByRole('button', {
                  name: 'Devices with access',
                  exact: true,
                })
                .tap();
              const devices = page.getByRole('dialog', {
                name: 'Devices with access',
              });
              await expect(devices).toBeVisible();
              await devices
                .getByRole('button', { name: 'Back', exact: true })
                .tap();

              await stations
                .getByRole('button', {
                  name: 'Connect a device',
                  exact: true,
                })
                .tap();
              const invite = page.getByRole('dialog', {
                name: 'Connect a device',
              });
              await expect(invite).toBeVisible();
              await invite
                .getByRole('textbox', { name: 'Pairing endpoint', exact: true })
                .fill(new URL(page.url()).origin);
              await invite
                .getByRole('button', {
                  name: 'Create pairing code',
                  exact: true,
                })
                .tap();
              await expect(
                invite.getByText(/This address only works on this computer/),
              ).toBeVisible();

              await invite
                .getByRole('button', { name: 'Done', exact: true })
                .tap();
              await expect(stations).toBeVisible();

              await stations
                .getByRole('button', { name: 'Connect a Station', exact: true })
                .tap();
              const setup = page.getByRole('dialog', {
                name: 'Connect a Station',
                exact: true,
              });
              await expect(setup).toBeVisible();
              await setup
                .getByRole('button', {
                  name: 'Close Station setup',
                  exact: true,
                })
                .tap();
              await expect(setup).toBeHidden();
              await expect(managerClose).toBeHidden();
            });

            if (identityMismatch) {
              await page.reload();
              await expect(toolbar).toHaveAccessibleName(/Station changed/);
              await openStationDetailsDialog(page);
              await page.clock.install();
              await details
                .getByRole('button', { name: 'Remove connection', exact: true })
                .tap();
              await page.clock.runFor(350);
              await details
                .getByRole('button', {
                  name: 'Confirm removing this connection',
                })
                .tap();
              await expect
                .poll(() =>
                  page.evaluate(() => {
                    const records = JSON.parse(
                      localStorage.getItem('station-connect-connections') ??
                        '[]',
                    ) as { id: string }[];
                    return records.some((record) => record.id === 'c1');
                  }),
                )
                .toBe(false);
            }
          });
        },
      );
    }
  });
});
