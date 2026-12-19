import { expect, type Page, test } from '@playwright/test';
import { STATION_CHIP_NAME } from './helpers/station-chrome';
import { mockShellRecoveryStatus } from './helpers/station-shell-fixtures';

async function seedRemoteSelection(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem(
      'station-connect-connections',
      JSON.stringify([
        {
          id: 'remote',
          name: 'Remote',
          url: 'https://station.example.ts.net',
          lastSuccessAt: Date.now() - 60_000,
          credentialState: 'not-required',
          environmentId: '11111111-1111-4111-8111-111111111111',
          selectedEndpointId: 'primary',
          endpoints: [
            {
              id: 'primary',
              kind: 'https',
              httpBaseUrl: 'https://station.example.ts.net',
            },
          ],
        },
      ]),
    );
    localStorage.setItem('station-connect-connections-active', 'remote');
  });
}

async function seedUnreachable(page: Page) {
  let handshakeRequests = 0;
  await mockShellRecoveryStatus(page, 'https://station.example.ts.net');
  await seedRemoteSelection(page);
  // Readiness owns initial shell rendering; reachability has its own
  // compatibility probe below.
  await page.route('**/api/system/status', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ready: true,
        acp: { connected: false, connections: [] },
        clis: {},
        prerequisites: [],
        providers: {
          configuredChatReady: true,
          configured: [],
          detected: { ollama: false, bedrock: false },
        },
      }),
    }),
  );
  await page.route('**/.well-known/station/v1', async (route) => {
    // Only probes of the saved Station count; discovery may knock elsewhere.
    if (new URL(route.request().url()).host === 'station.example.ts.net')
      handshakeRequests += 1;
    await route.abort('connectionrefused');
  });

  return {
    handshakeRequests: () => handshakeRequests,
  };
}

test('a local management link asks before replacing a saved remote selection', async ({
  page,
}) => {
  await seedRemoteSelection(page);
  await page.addInitScript(() => {
    localStorage.setItem(
      'station-locations-v1',
      JSON.stringify({
        remote: {
          pathname: '/projects',
          search: '?view=recent',
          savedAt: Date.now(),
        },
      }),
    );
  });
  const remoteRequests: string[] = [];
  await page.route('https://station.example.ts.net/**', async (route) => {
    remoteRequests.push(route.request().url());
    await route.abort('connectionrefused');
  });
  await page.goto('/station?stationTarget=local');
  const switchLocal = page.getByRole('button', {
    name: 'Switch to local Station',
  });
  await expect(switchLocal).toBeVisible();
  await expect(
    page.getByRole('group', { name: 'Server controls' }),
  ).toHaveCount(0);
  const selection = () =>
    page.evaluate(() =>
      localStorage.getItem('station-connect-connections-active'),
    );
  expect(await selection()).toBe('remote');
  expect(remoteRequests).toEqual([]);
  await switchLocal.click();
  await expect(page).toHaveURL(/\/station$/);
  await expect(
    page.getByRole('group', { name: 'Server controls' }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const active = localStorage.getItem(
          'station-connect-connections-active',
        );
        const saved = JSON.parse(
          localStorage.getItem('station-connect-connections') ?? '[]',
        );
        return saved.find((row: { id: string }) => row.id === active)?.url;
      }),
    )
    .toBe(new URL(page.url()).origin);
  expect(
    await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem('station-locations-v1') ?? '{}').remote,
    ),
  ).toMatchObject({ pathname: '/projects', search: '?view=recent' });
  await page
    .getByRole('button', { name: 'Server updates', exact: true })
    .click();
  await expect(page.getByRole('dialog', { name: 'Updates' })).toBeVisible();
});

/**
 * A saved connection on a loopback address, from a browser that is not the
 * machine hosting it. Unreachable in a way no retry can fix, which is what
 * makes it a decision rather than a blip.
 */
async function seedUnreachableLoopback(page: Page) {
  let handshakeRequests = 0;
  await mockShellRecoveryStatus(page, 'http://localhost:59173');
  await page.addInitScript(() => {
    localStorage.setItem(
      'station-connect-connections',
      JSON.stringify([
        {
          id: 'local',
          name: 'Local',
          url: 'http://localhost:59173',
          lastSuccessAt: Date.now() - 60_000,
          credentialState: 'not-required',
          environmentId: '22222222-2222-4222-8222-222222222222',
          selectedEndpointId: 'primary',
          endpoints: [
            {
              id: 'primary',
              kind: 'https',
              httpBaseUrl: 'http://localhost:59173',
            },
          ],
        },
      ]),
    );
    localStorage.setItem('station-connect-connections-active', 'local');
  });
  await page.route('**/api/system/status', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ready: true,
        acp: { connected: false, connections: [] },
        clis: {},
        prerequisites: [],
        providers: {
          configuredChatReady: true,
          configured: [],
          detected: { ollama: false, bedrock: false },
        },
      }),
    }),
  );
  await page.route(
    'http://localhost:59173/.well-known/station/v1',
    async (route) => {
      handshakeRequests += 1;
      await route.abort('connectionrefused');
    },
  );
  return () => handshakeRequests;
}

/**
 * archive#3297 — a remote host that is not answering is transient
 * reachability. It no longer earns a banner (the owner's "kinda getting tired
 * of the big banners for offline"); the connection indicator carries it, and
 * the indicator is where the real retry moved to.
 */
/**
 * The connection control's accessible name is the Station's name, then the
 * state word while it is not connected, then "Station menu"; the locators
 * below match by that suffix.
 */
test('an unreachable connection is carried by the indicator, not a banner', async ({
  page,
}) => {
  await seedUnreachable(page);
  await page.goto('/');

  const indicator = page.getByRole('button', {
    name: STATION_CHIP_NAME,
  });
  await expect(indicator.getByLabel('error')).toBeVisible();
  await indicator.click();
  const menu = page.locator('.app-toolbar__station-switcher');
  await expect(
    menu.getByRole('button', { name: 'Retry', exact: true }),
  ).toBeVisible();
  await expect(
    menu.getByRole('button', { name: /Review \d+ Station notices?/ }),
  ).toHaveCount(0);
});

test('the Station menu still offers a real Retry, not only navigation', async ({
  page,
}) => {
  // The banner's "Try now" went with the banner. A failing Station's menu
  // leads with Retry, or transient reachability would have no user-driven
  // retry at all between backoff intervals.
  const fixture = await seedUnreachable(page);
  await page.clock.install();
  await page.goto('/');

  const indicator = page.getByRole('button', { name: STATION_CHIP_NAME });
  await expect(indicator.getByLabel('error')).toBeVisible();

  // The chip opens the Station menu, not a dialog. The menu is a lazy chunk,
  // so open it and wait for its Retry before the clock pauses: a paused clock
  // must not be what decides whether the menu mounts. The locator is the
  // menu's own, because the page has other Retry buttons (the Apps pane's
  // "Couldn't load apps" among them).
  await indicator.click();
  const menu = page.locator('.app-toolbar__station-switcher');
  const retry = menu.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Freeze page timers once the menu shows, so the automatic retry ladder
  // (setTimeout backoff) can no longer probe on its own; let whatever the
  // jump fired finish. Opening the menu on a failed Station also checks it
  // again, so that probe finishes before Retry is judged: a probe after the
  // next click can then only be Retry's.
  await page.clock.pauseAt(Date.now() + 60_000);
  const settle = async () => {
    let lastCount = -1;
    await expect
      .poll(
        () => {
          const count = fixture.handshakeRequests();
          const settled = count === lastCount;
          lastCount = count;
          return settled;
        },
        { intervals: [500] },
      )
      .toBe(true);
  };
  await settle();
  await expect(retry).toBeVisible();

  const requestsBeforeRetry = fixture.handshakeRequests();
  await retry.click();
  await expect
    .poll(() => fixture.handshakeRequests())
    .toBeGreaterThan(requestsBeforeRetry);
});

/**
 * The reachability copy itself is unchanged and still names both the saved
 * host and the address it tried — it just renders where a decision is
 * required rather than for every blip. A loopback address reached from a
 * browser that is not the host IS such a decision: no retry can resolve it.
 */
test('a decision-worthy reachability failure still names the host and address', async ({
  page,
}) => {
  const handshakeRequests = await seedUnreachableLoopback(page);
  await page.clock.install();
  await page.goto('/');
  await expect(
    page.getByRole('button', { name: STATION_CHIP_NAME }),
  ).toBeVisible();
  await expect
    .poll(async () => {
      await page.clock.runFor(1_000);
      return handshakeRequests();
    })
    .toBeGreaterThanOrEqual(3);

  const indicator = page.getByRole('button', { name: STATION_CHIP_NAME });
  await expect(indicator.getByLabel('1 Station notices')).toBeVisible();
  const advice = "Use the host's IP address instead of localhost";
  await expect(page.getByText(advice, { exact: false })).toHaveCount(0);
  await indicator.click();
  await page
    .getByRole('button', { name: 'Review 1 Station notice', exact: true })
    .click();
  const details = page.getByRole('dialog', {
    name: 'Station details',
    exact: true,
  });
  const notice = details.getByRole('region', {
    name: 'Station status',
    exact: true,
  });
  await expect(notice).toContainText("Can't reach Local");
  await expect(notice).toContainText('http://localhost:59173');
  await expect(notice).toContainText(
    'It may be off, asleep, or on another network.',
  );
  await expect(notice).toContainText(advice);
});
