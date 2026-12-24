import { rmSync } from 'node:fs';
import {
  type BrowserContext,
  test as base,
  expect,
  type Locator,
  type Page,
} from '@playwright/test';
import {
  seedE2EFirstRunDecision,
  seedE2EUsageTelemetryDisclosure,
} from '../scripts/run-e2e-suite.mjs';
import { readE2EOperatorCredential } from './helpers/e2e-operator-credential';
import {
  allocateLiveStation,
  type LiveStation,
  startStation,
  stationRootForLiveHome,
  stopStation,
} from './helpers/live-station-task';
import {
  openStationsDialog,
  STATION_CHIP_NAME,
} from './helpers/station-chrome';

let isolatedStation: LiveStation | undefined;
let isolatedCredential: string | undefined;
const test = base.extend({
  baseURL: async ({ baseURL }, use) => {
    await use(isolatedStation?.ui ?? baseURL);
  },
});

test.beforeAll(async () => {
  // Container runs already own their Station. The shared product runner does
  // not: earlier files can spend this peer's real access-request quota.
  if (process.env.STATION_E2E_RUNNER !== '1') return;
  test.setTimeout(150_000);
  isolatedStation = await allocateLiveStation(
    'station-pairing-',
    'pairing-proof',
  );
  await startStation(isolatedStation, true, {
    logFile: test.info().outputPath(`${isolatedStation.instance}.log`),
  });
  isolatedCredential = readE2EOperatorCredential(isolatedStation.home);
  await seedE2EFirstRunDecision(isolatedStation.api, isolatedCredential);
  await seedE2EUsageTelemetryDisclosure(
    isolatedStation.api,
    isolatedCredential,
  );
});

test.afterAll(async () => {
  if (!isolatedStation) return;
  await stopStation(isolatedStation);
  rmSync(stationRootForLiveHome(isolatedStation.home), {
    recursive: true,
    force: true,
  });
});

const CONNECTION_ENTRY_TIMEOUT_MS = 15_000;

/**
 * A deterministic camera, so the scan option's presence never depends on the
 * machine running the test: a media API that reports one camera and never
 * delivers a picture. Without it the scan option is absent, which the
 * "no camera" variant below pins separately.
 */
async function withFixtureCamera(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () =>
          Promise.reject(new DOMException('fixture', 'NotAllowedError')),
        enumerateDevices: async () => [
          { kind: 'videoinput', deviceId: 'fixture', label: '', groupId: '' },
        ],
      },
    });
  });
}

async function withoutCamera(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: undefined,
    });
  });
}

function isDeviceSessionCookie({ name }: { name: string }): boolean {
  return /^(?:__Host-)?station-device(?:-[a-f0-9]{16})?$/.test(name);
}

async function openConnections(
  page: Page,
  via: 'overflow' | 'event' = 'event',
): Promise<Locator> {
  // These contexts have a saved Station. Wait for its switcher to mount:
  // the setup reminder can render first, and All connections opens Models.
  const stationSwitcher = page
    .getByTestId('app-toolbar-connection')
    .and(page.getByRole('button', { name: STATION_CHIP_NAME }));
  await expect(stationSwitcher).toBeVisible({
    timeout: CONNECTION_ENTRY_TIMEOUT_MS,
  });
  if (via === 'overflow') {
    // The way a person opens it on a phone: the toolbar's More actions. A
    // desktop has no such entry (the Station page and its saved list replace
    // it), so its journeys open the dialog by the app event, which is a seam
    // for what the dialog does once open.
    await page.getByRole('button', { name: 'More actions' }).click();
    await page
      .getByRole('button', { name: 'Connections', exact: true })
      .click();
  } else {
    await openStationsDialog(page);
  }

  const dialog = page.getByRole('dialog');
  await expect(
    dialog.getByRole('button', { name: 'Enter a pairing code', exact: true }),
  ).toBeVisible({
    timeout: CONNECTION_ENTRY_TIMEOUT_MS,
  });
  return dialog;
}

async function pairedApiStatus(page: import('@playwright/test').Page) {
  return page.evaluate(() =>
    fetch('/api/projects').then((response) => response.status),
  );
}

/**
 * The host context speaks for the operator, and since archive#1490 that means
 * it presents the operator credential: approving a pairing request with no
 * credential at all is refused when the REQUEST also arrived on the loopback
 * compatibility floor, which both contexts of a two-browser E2E do. A real
 * phone on the LAN is still approved with nothing presented (pinned by
 * `src-server/runtime/__tests__/device-pairing-routes.test.ts`); a second
 * browser on the host itself is indistinguishable from the SSH-forward
 * adversary and now needs what `station environment access approve` presents.
 *
 * `STATION_E2E_HOST_CREDENTIAL` is published by `scripts/run-e2e-suite.mjs`
 * from the started instance's own security record;
 * `STATION_CONTAINER_HOST_CREDENTIAL` is the container suite's equivalent.
 */
function hostCredential() {
  return (
    isolatedCredential ||
    process.env.STATION_E2E_HOST_CREDENTIAL ||
    process.env.STATION_CONTAINER_HOST_CREDENTIAL
  );
}

function hostCredentialHeaders() {
  const credential = hostCredential();
  return credential ? { Authorization: `Bearer ${credential}` } : undefined;
}

async function seedBrowserConnection(
  context: BrowserContext,
  input: {
    id: string;
    url: string;
    credentialState: 'required' | 'saved';
    credential?: string;
  },
) {
  await context.addInitScript((profile) => {
    localStorage.setItem(
      'station-connect-connections',
      JSON.stringify([
        {
          id: profile.id,
          name: 'Default',
          url: profile.url,
          credentialState: profile.credentialState,
        },
      ]),
    );
    localStorage.setItem('station-connect-connections-active', profile.id);
    if (profile.credential) {
      sessionStorage.setItem(
        'station-connect-connections-credentials',
        JSON.stringify({ [`connection:${profile.id}`]: profile.credential }),
      );
    }
  }, input);
}

test('keeps direct pairing methods usable at 390px without an advanced detour', async ({
  browser,
  browserName,
  baseURL,
}) => {
  // The container smoke runs against a freshly started image on shared-host
  // storage. Keep its scenario bounded, but allow the same startup budget as
  // the longer pairing scenario below instead of the unit-sized default.
  test.setTimeout(60_000);
  // This test's premise is an ESTABLISHED browser: `LocalUiSessionGate`
  // keeps the whole shell unmounted for an anonymous one, which renders
  // GuidedConnect — a surface with none of the affordances `openConnections`
  // polls. The e2e runner supplies that premise through the suite storage
  // state (`STATION_E2E_RUNNER`); the container harness cannot (the browser
  // bootstrap mint is e2e-runner-only), so present the operator bearer and
  // seed the saved connection — the exact recipe the pairing scenario's host
  // context below already proves green in the container (#917).
  const operatorCredential = hostCredential();
  if (!operatorCredential) {
    throw new Error(
      'STATION_E2E_HOST_CREDENTIAL or STATION_CONTAINER_HOST_CREDENTIAL is required',
    );
  }
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    extraHTTPHeaders: hostCredentialHeaders(),
  });
  await withFixtureCamera(context);
  if (!baseURL) throw new Error('Playwright baseURL is required');
  await seedBrowserConnection(context, {
    id: 'e2e-mobile-established',
    url: baseURL,
    credentialState: 'saved',
    credential: operatorCredential,
  });
  const page = await context.newPage();

  await page.goto(baseURL);
  const connections = await openConnections(page, 'overflow');
  await expect(
    connections.getByRole('button', {
      name: 'Advanced connection options',
      exact: true,
    }),
  ).toHaveCount(0);
  for (const name of [
    'Connect a Station',
    'Add your phone',
    'Scan a QR code',
    'Enter a pairing code',
  ]) {
    const method = connections.getByRole('button', { name, exact: true });
    await expect(method).toBeVisible();
    const box = await method.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
  await connections
    .getByRole('button', { name: 'Enter a pairing code', exact: true })
    .click();

  // The device's name follows the address: it shows once the Station has said
  // it takes this page (the page's own address is taken without asking).
  await expect(page.getByLabel('Name this device')).toHaveCount(0);
  await page.getByLabel('Station server address').fill(baseURL);
  await expect(page.getByText(/Found a Station/)).toBeVisible();
  const deviceName = page.getByLabel('Name this device');
  await expect(deviceName).toHaveValue(
    browserName === 'webkit'
      ? /^[^·]+ · Safari$/
      : /^[^·]+ · (?:HeadlessChrome|Chrome)$/,
  );
  await expect(
    page.getByRole('button', { name: 'Scan a QR code' }),
  ).toHaveAttribute('aria-pressed', 'false');
  await expect(
    page.getByRole('button', { name: 'Enter a pairing code' }),
  ).toHaveAttribute('aria-pressed', 'true');

  await deviceName.fill('Laptop browser');
  await page.setViewportSize({ width: 390, height: 520 });
  await expect(
    page.getByRole('button', { name: 'Enter a pairing code' }),
  ).toBeVisible();
  const cancel = page.getByRole('button', { name: 'Back' });
  await cancel.scrollIntoViewIfNeeded();
  const cancelBox = await cancel.boundingBox();
  expect(cancelBox).not.toBeNull();
  expect(cancelBox!.y + cancelBox!.height).toBeLessThanOrEqual(520);
  await cancel.click();
  await expect(
    connections.getByRole('button', {
      name: 'Enter a pairing code',
      exact: true,
    }),
  ).toBeFocused();
  await context.close();
});

async function openPhoneAccessRequest(page: Page): Promise<void> {
  await expect(
    page.getByRole('heading', {
      name: 'Connect to your Station',
      exact: true,
    }),
  ).toBeVisible({ timeout: CONNECTION_ENTRY_TIMEOUT_MS });
  // The connect screen offers asking for access as one quiet row, the same on
  // every device and address.
  await page
    .getByRole('button', { name: /No code\? Ask for access/ })
    .click({ timeout: CONNECTION_ENTRY_TIMEOUT_MS });
  await expect(page.getByRole('dialog')).toBeVisible();
}

async function expectPhoneAwaitingApproval(page: Page): Promise<void> {
  await expect(
    page
      .getByRole('dialog')
      .getByRole('status')
      .filter({ hasText: 'Waiting for approval on this Station' }),
  ).toBeVisible({ timeout: 10_000 });
}

async function numberShownOnPhone(page: Page): Promise<string> {
  const display = page.getByRole('dialog').locator('.match-number__value');
  await expect(display).toHaveText(/^[0-9]{3}\s[0-9]{3}$/);
  return ((await display.textContent()) ?? '').replace(/\s/g, '');
}

async function expectPhoneDeclined(page: Page): Promise<void> {
  // The device polls with backoff (to 5s, 10s when rate limited), so this is
  // bounded well above one cycle rather than at the action default.
  await expect(
    page.getByRole('dialog').getByText(/declined this access request/),
  ).toBeVisible({ timeout: 20_000 });
}

/**
 * Asks again after a refusal. The panel keeps the device name and its own
 * "Request access", so the retry is the same submit — asserted present rather
 * than assumed, because a refusal that leaves no way to ask again is the
 * failure worth catching here.
 */
async function expectPhoneCanRequestAgain(page: Page): Promise<void> {
  await expect(
    page
      .getByRole('dialog')
      .getByRole('button', { name: 'Retry', exact: true }),
  ).toBeVisible();
}

test('pairs once, survives a phone browser restart, and revokes independently', async ({
  browser,
  baseURL,
}) => {
  // The phone must start with NO access, and that is not automatic here:
  // `playwright.config.ts` sets a suite-wide `use.storageState` carrying a
  // REAL issued Station device-session cookie, and Playwright applies context
  // options to `browser.newContext()` too. Inheriting it made this context a
  // device that was already paired before the scenario began — its first
  // accepted response re-derived `credentialState` away from `required`, so
  // `connectionNeedsAccessRequest` correctly withheld the per-row
  // "Request access to <name>" affordance and the leg waited forever for a
  // button the product had no reason to render (archive#3753). The premise is
  // asserted below rather than trusted, so a future change to that shared
  // fixture fails here, naming itself, instead of surfacing as a missing
  // button.
  // This intentionally performs deny, approve, replay rejection, browser
  // restart, and revoke in one stateful scenario. The container fleet needs
  // more than Playwright's 30s unit-sized default without any single wait
  // becoming less strict.
  test.setTimeout(90_000);
  if (!baseURL) throw new Error('Playwright baseURL is required');
  const operatorCredential = hostCredential();
  if (!operatorCredential) {
    throw new Error('The E2E host credential is required for device pairing');
  }
  const hostContext = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: hostCredentialHeaders(),
  });
  let phoneContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    // Explicitly empty, not omitted: an omitted `storageState` means "use the
    // configured default", which is the shared device session this scenario
    // exists to not have.
    storageState: { cookies: [], origins: [] },
  });
  await seedBrowserConnection(hostContext, {
    id: 'e2e-host-default',
    url: baseURL,
    credentialState: 'saved',
    credential: operatorCredential,
  });
  await seedBrowserConnection(phoneContext, {
    id: 'e2e-phone-default',
    url: baseURL,
    credentialState: 'required',
  });
  const host = await hostContext.newPage();
  let phone = await phoneContext.newPage();

  await host.goto(baseURL);
  const hostConnections = await openConnections(host);
  // Reviewing paired devices is the front door; approving a new one is the
  // step inside it that opens the request inbox this test drives.
  const createPairingCode = hostConnections.getByRole('button', {
    name: 'Create pairing code',
  });
  if (await createPairingCode.isVisible()) {
    await hostConnections.getByRole('button', { name: 'Back' }).click();
  } else {
    await hostConnections.getByRole('button', { name: 'Your devices' }).click();
  }
  await hostConnections.getByRole('button', { name: 'Add your phone' }).click();

  await phone.goto(baseURL);
  const phoneSessionCookiesBeforeRequest = (
    await phoneContext.storageState()
  ).cookies.filter(isDeviceSessionCookie);
  expect(
    phoneSessionCookiesBeforeRequest,
    'the phone must reach this Station with no device session at all — see the note at the top of this test',
  ).toEqual([]);
  await openPhoneAccessRequest(phone);
  await phone.getByLabel('Name this device').fill('Phone E2E');
  const deniedPairingRequestResponse = phone.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('/pairing/access-request'),
  );
  await phone.getByRole('button', { name: 'Request access' }).click();
  await deniedPairingRequestResponse;
  await expectPhoneAwaitingApproval(phone);

  // The dialog goes from the way in to the number by itself, each time the
  // phone asks.
  const isThisYours = host
    .getByRole('form', { name: 'Is this yours?' })
    .filter({ hasText: 'Phone E2E' });
  const numberField = isThisYours.getByRole('textbox', {
    name: 'Type the number Phone E2E shows.',
  });
  const notMine = isThisYours.getByRole('button', { name: 'Not mine' });
  await expect(notMine).toBeVisible();
  await notMine.click();
  await expect(host.getByText('Phone E2E was turned down.')).toBeVisible();
  await expectPhoneDeclined(phone);
  expect(
    (await phoneContext.storageState()).cookies.filter(isDeviceSessionCookie),
  ).toEqual(phoneSessionCookiesBeforeRequest);

  await expectPhoneCanRequestAgain(phone);
  await phone.getByLabel('Name this device').fill('Phone E2E');
  await phone.getByRole('button', { name: 'Retry', exact: true }).click();
  await expectPhoneAwaitingApproval(phone);
  const shown = await numberShownOnPhone(phone);
  const wrong = `${(Number(shown[0]) + 1) % 10}${shown.slice(1)}`;
  await numberField.fill(wrong);
  const connect = isThisYours.getByRole('button', {
    name: 'Connect',
    exact: true,
  });
  await connect.click();
  await expect(
    phone.getByRole('dialog').getByText('Number didn’t match'),
  ).toBeVisible({ timeout: 20_000 });
  expect(
    (await phoneContext.storageState()).cookies.filter(isDeviceSessionCookie),
  ).toEqual(phoneSessionCookiesBeforeRequest);
  const pairingRequestResponse = phone.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('/pairing/access-request'),
  );
  await phone.getByRole('button', { name: 'Ask again', exact: true }).click();
  const pairingRequest = (await (await pairingRequestResponse).json()) as {
    offerId: string;
    proof: string;
    requestId: string;
  };
  await expectPhoneAwaitingApproval(phone);

  await numberField.fill(await numberShownOnPhone(phone));
  await connect.click();
  const connected = host.getByRole('form', { name: 'Phone E2E is connected' });
  await expect(connected).toBeVisible({ timeout: 20_000 });
  await connected.getByRole('button', { name: 'Done' }).click();
  await expect(
    host
      .getByRole('region', { name: 'Your devices' })
      .getByText('Phone E2E')
      .last(),
  ).toBeVisible();
  // The phone says what it connected to, and moves on only when told to.
  await expect(
    phone.getByRole('heading', { name: /^Connected to / }),
  ).toBeVisible({ timeout: 20_000 });
  await phone.getByRole('button', { name: 'Open Station' }).click();
  await expect(
    phone.getByRole('button', {
      name: 'Request access to Default',
    }),
  ).toHaveCount(0);
  await expect.poll(() => pairedApiStatus(phone)).toBe(200);
  await expect
    .poll(() =>
      phone.evaluate(() => {
        const profiles = JSON.parse(
          localStorage.getItem('station-connect-connections') ?? '[]',
        ) as Array<{ credentialState?: string }>;
        const credentialVault = JSON.parse(
          sessionStorage.getItem('station-connect-connections-credentials') ??
            '{}',
        ) as Record<string, unknown>;
        return {
          hasPhoneStoredCredential:
            typeof credentialVault['connection:e2e-phone-default'] === 'string',
          hasDeviceSession: profiles.some(
            (profile) => profile.credentialState === 'device-session',
          ),
        };
      }),
    )
    .toEqual({ hasPhoneStoredCredential: false, hasDeviceSession: true });
  const persisted = await phoneContext.storageState();
  const deviceCookies = persisted.cookies.filter(isDeviceSessionCookie);
  expect(deviceCookies).toHaveLength(1);
  const [deviceCookie] = deviceCookies;
  expect(deviceCookie).toMatchObject({
    name: expect.stringMatching(/^(?:__Host-)?station-device-[a-f0-9]{16}$/),
    httpOnly: true,
    sameSite: 'Strict',
  });
  expect(deviceCookie.expires).toBeGreaterThan(Date.now() / 1_000);
  const replayStatus = await phone.evaluate(
    async ({ offerId, requestId, proof }) =>
      fetch('/.well-known/station/v1/pairing/exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ offerId, requestId, proof }),
      }).then((response) => response.status),
    {
      offerId: pairingRequest.offerId,
      requestId: pairingRequest.requestId,
      proof: pairingRequest.proof,
    },
  );
  expect(replayStatus).toBe(409);

  await phoneContext.close();
  phoneContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    storageState: persisted,
  });
  phone = await phoneContext.newPage();
  await phone.goto(baseURL);
  await expect.poll(() => pairedApiStatus(phone)).toBe(200);

  await expect(
    host
      .getByRole('region', { name: 'Your devices' })
      .getByText('Phone E2E')
      .last(),
  ).toBeVisible();
  // Removing takes a deliberate confirmation, and the device then moves out of
  // the with-access group rather than staying in it with a suffix.
  await host
    .getByRole('region', { name: 'Your devices' })
    .getByRole('button', { name: 'Remove Phone E2E' })
    .last()
    .click();
  await host.getByRole('button', { name: 'Confirm' }).last().click();
  await expect(
    host
      .getByRole('region', { name: 'Removed devices' })
      .getByText('Phone E2E')
      .last(),
  ).toBeVisible();
  // The row left the active list, so its Remove action is gone. Not asserted
  // on the region's text: the outer region's name is shared by its active
  // list, and the removed record is listed in a region of its own beside it.
  await expect(
    host.getByRole('button', { name: 'Remove Phone E2E', exact: true }),
  ).toHaveCount(0);
  await hostContext.close();
  await phoneContext.close();
});

test('a browser offers no sample workspace, and the code form stays one tap away', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    storageState: { cookies: [], origins: [] },
  });
  try {
    const page = await context.newPage();
    await page.goto(baseURL!);
    const screen = page.getByRole('region', {
      name: 'Station access required',
    });
    // The region is a fixed-position wrapper whose child paints the screen, so
    // what is asserted is a heading the person can see inside it.
    await expect(
      screen.getByRole('heading', { name: 'Connect to your Station' }),
    ).toBeVisible();
    // The sample lives in the native phone app only: neither its entry nor its
    // workspace exists in a browser, which instead keeps the inline form.
    await expect(
      page.getByRole('button', { name: 'look around a sample' }),
    ).toHaveCount(0);
    await expect(page.getByTestId('unpaired-sample-workspace')).toHaveCount(0);
    await expect(
      screen.getByRole('textbox', { name: 'Pairing code', exact: true }),
    ).toBeVisible();
    await expect(
      screen.getByRole('textbox', { name: 'Station address', exact: true }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

test('without a camera the manager types the code instead of scanning it', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const operatorCredential = hostCredential();
  if (!operatorCredential) {
    throw new Error(
      'STATION_E2E_HOST_CREDENTIAL or STATION_CONTAINER_HOST_CREDENTIAL is required',
    );
  }
  if (!baseURL) throw new Error('Playwright baseURL is required');
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    extraHTTPHeaders: hostCredentialHeaders(),
  });
  try {
    await withoutCamera(context);
    await seedBrowserConnection(context, {
      id: 'e2e-mobile-no-camera',
      url: baseURL,
      credentialState: 'saved',
      credential: operatorCredential,
    });
    const page = await context.newPage();
    await page.goto(baseURL);
    const connections = await openConnections(page, 'overflow');
    await connections
      .getByRole('button', { name: 'Enter a pairing code', exact: true })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Enter a pairing code' }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Scan a QR code' }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('textbox', { name: 'Pairing code', exact: true }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

for (const width of [320, 1280]) {
  test(`production app entry has an honest setup fallback at ${width}px`, async ({
    browser,
    baseURL,
  }, testInfo) => {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      storageState: { cookies: [], origins: [] },
    });
    try {
      const page = await context.newPage();
      await page.goto(baseURL!);
      const screen = page.getByRole('region', {
        name: 'Station access required',
      });
      await expect(
        screen.getByRole('heading', { name: 'Connect to your Station' }),
      ).toBeVisible();
      await expect(screen.getByRole('combobox')).toHaveCount(0);
      await expect(screen).not.toContainText('Installed app');
      await expect(screen).not.toContainText('Nightly');
      // The Station's own computer cannot scan its own screen, so it gets the
      // one line that opens the app.
      const open = screen.getByRole('link', {
        name: 'Open it in the Station app.',
        exact: true,
      });
      await expect(open).toHaveAttribute(
        'href',
        'station-stable://open-browser',
      );
      await expect(
        screen.getByRole('link', { name: /Don’t have Station yet?/ }),
      ).toHaveAttribute('href', 'https://station.kontourai.io/#start');
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`connect-production-${width}.png`),
        fullPage: true,
      });
      const ask = screen.getByRole('button', {
        name: /No code\? Ask for access/,
      });
      expect((await ask.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await ask.click();
      await expect(page.getByRole('dialog')).toBeVisible();
    } finally {
      await context.close();
    }
  });
}
