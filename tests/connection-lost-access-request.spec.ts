import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import type { BrowserContext, Page } from '@playwright/test';
import {
  type AuthenticatedE2ERequest,
  expect,
  test,
} from './helpers/authenticated-request';
import { contrastRatio, paintLuminance } from './helpers/color-contrast';
import { withOfferedPreviews } from './helpers/offered-previews';

/**
 * The per-row `Request access to <name>` affordance, on the device it is FOR
 * (archive#3850).
 *
 * `device-pairing-mobile.spec.ts` covers the other scenario and says so in its
 * own docblock: an UNPAIRED device never reaches the shell, so its request,
 * its wait and the refusal all belong to the onboarding gate. This row is for
 * a device that IS paired, HAS the shell, and whose connection LOST access —
 * the owner revoked it from another machine, mid-session. Nothing covered it.
 *
 * THE PREMISE IS THE HARD PART, and it is asserted rather than trusted
 * (archive#3753's lesson, one scenario over). `connectionNeedsAccessRequest`
 * withholds this button for a connection whose credential still works, and
 * `recordAuthenticatedSuccess` clears `credentialState: 'required'` on the
 * very next accepted response — so a fixture that can authenticate by ANY
 * route makes the product correctly render nothing, and the spec waits forever
 * for a button that should not be there. Three premises are therefore measured
 * in order: this device reaches the shell WITH access (no affordance), the
 * revoke really lands (a 401 from a route that was 200 a moment ago), and only
 * then is the affordance a fact about lost access rather than about a device
 * that never had any.
 *
 * `storageState: { cookies: [], origins: [] }` is explicit, not omitted: an
 * omitted option inherits `playwright.config.ts`'s suite-wide state, whose
 * operator bearer would authenticate every request no matter what this test
 * revokes.
 */

const DEVICE_NAME = 'E2E Lost Access Device';
const CONNECTION_ID = 'e2e-lost-access';
const CONNECTION_LABEL = 'Revoked Station';
const REQUEST_ACCESS_ROW = `Request access to ${CONNECTION_LABEL}`;

/**
 * Pairs this browser context for real, over the public endpoints, so the
 * device session it ends up holding is one the SERVER issued rather than one
 * the fixture invented.
 *
 * `/pairing/exchange` returns the credential in its body — the browser-cookie
 * delivery belongs to the launcher's `/pairing/ui-bootstrap` route, not to
 * this one — so the cookie is installed here explicitly, the same way
 * `tests/project-task-room-collaboration.spec.ts` installs its peer's.
 */
async function pairContext(
  context: BrowserContext,
  baseURL: string,
  authenticatedRequest: AuthenticatedE2ERequest,
  deviceName: string,
): Promise<{ deviceId: string }> {
  const origin = new URL(baseURL).origin;
  const publicHeaders = {
    'Content-Type': 'application/json',
    Origin: origin,
    'Sec-Fetch-Site': 'same-origin',
  };
  const requested = await context.request.post(
    '/.well-known/station/v1/pairing/access-request',
    { headers: publicHeaders, data: { deviceName, showsMatchNumber: true } },
  );
  expect(
    requested.status(),
    'the public access-request endpoint must accept this device',
  ).toBe(202);
  const session = (await requested.json()) as {
    offerId: string;
    proof: string;
    requestId: string;
    matchNumber: string;
  };
  // Approved with the operator credential: since archive#1490 an approval
  // presenting nothing is refused when the request also arrived on the
  // loopback compatibility floor, which every context of a local E2E does.
  const confirmed = await authenticatedRequest.post(
    `/api/pairing/requests/${session.requestId}/confirm`,
    { data: { matchNumber: session.matchNumber } },
  );
  expect(confirmed.status(), 'the operator must be able to approve').toBe(200);
  const exchanged = await context.request.post(
    '/.well-known/station/v1/pairing/exchange',
    {
      headers: publicHeaders,
      data: {
        offerId: session.offerId,
        proof: session.proof,
        requestId: session.requestId,
      },
    },
  );
  expect(exchanged.status(), 'the approved request must exchange').toBe(200);
  const issued = (await exchanged.json()) as {
    credential: string;
    device: { id: string };
  };
  await context.addCookies([
    {
      name: 'station-device',
      value: issued.credential,
      url: origin,
      httpOnly: true,
      sameSite: 'Strict',
    },
  ]);
  return { deviceId: issued.device.id };
}

/** Connect's own profile for this Station, holding the session cookie alone. */
async function seedConnection(context: BrowserContext, baseURL: string) {
  await context.addInitScript(
    (profile) => {
      if (sessionStorage.getItem(profile.id)) return;
      sessionStorage.setItem(profile.id, 'seeded');
      localStorage.setItem(
        'station-connect-connections',
        JSON.stringify([
          {
            profileVersion: 4,
            id: profile.id,
            name: profile.name,
            url: profile.url,
            credentialState: 'device-session',
          },
        ]),
      );
      localStorage.setItem('station-connect-connections-active', profile.id);
      // Past first run: the launcher is modal and its backdrop swallows clicks.
      localStorage.setItem('station:onboarding-setup-dismissed', '1');
    },
    { id: CONNECTION_ID, name: CONNECTION_LABEL, url: new URL(baseURL).origin },
  );
}

/** A protected route's status, read with whatever credential the PAGE holds. */
function protectedRouteStatus(page: Page) {
  return page.evaluate(() =>
    fetch('/api/projects').then((response) => response.status),
  );
}

async function expectLimitedSession(page: Page, revokedId: string) {
  const response = await page.request.get('/api/auth/authority');
  expect(response.status()).toBe(200);
  const { grant }: AuthorityObservation = await response.json();
  if (grant.kind !== 'device') throw new Error('Expected a Device grant');
  expect(grant.deviceId).not.toBe(revokedId);
  expect(grant.grantedScopes).toContain('orchestration:read');
  expect(grant.grantedScopes).not.toContain('access:manage');
  expect(grant.grantedScopes).not.toContain('terminal:operate');
  expect(await protectedRouteStatus(page)).toBe(200);
  expect((await page.request.get('/api/terminal/history')).status()).toBe(403);
  return grant.deviceId;
}

/**
 * Reach the saved Station row through the workspace's notice. The original
 * browser session stays mounted while the real application requests discover
 * that its Device access has been revoked.
 */
async function openConnectionsFromLostAccessBanner(page: Page) {
  await expect(
    page.locator('main#station-main'),
    'the shell must survive losing access — this row belongs to a live session',
  ).toBeAttached({ timeout: 15_000 });
  const notice = page.getByRole('status').filter({ hasText: CONNECTION_LABEL });
  await notice
    .getByRole('button', { name: 'Connect again', exact: true })
    .click({
      timeout: 120_000,
    });
  const details = page.getByRole('dialog', { name: 'Station details' });
  await expect(
    details.getByText(CONNECTION_LABEL, { exact: true }).first(),
  ).toBeVisible();
  await details
    .getByRole('button', { name: 'Manage Stations', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Stations', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Record response codes and read families only. Never retain credentials. */
function observeLoss(page: Page) {
  const refusals: number[] = [];
  const automaticReads: string[] = [];
  page.on('response', (response) => {
    if ([401, 429].includes(response.status()))
      refusals.push(response.status());
  });
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (
      refusals.includes(401) &&
      [
        '/api/boot',
        '/api/settings/managed-policy',
        '/api/system/status',
      ].includes(path)
    ) {
      automaticReads.push(path);
    }
  });
  return { refusals, automaticReads };
}

test.describe('a paired connection that lost access (station#3850)', () => {
  for (const [label, viewport, mobile] of [
    ['desktop', { width: 1440, height: 900 }, false],
    ['390', { width: 390, height: 844 }, true],
  ] as const) {
    const journey = !mobile;
    test(`offers the row's own request affordance at ${label}${journey ? ', and honours the deny and the approve' : ''}`, async ({
      browser,
      baseURL,
      authenticatedRequest,
      page: approvingPage,
    }, testInfo) => {
      // Pair, revoke, deny, request again, approve — one stateful scenario
      // against the shared instance, well past Playwright's unit-sized default.
      test.setTimeout(240_000);
      if (!baseURL) throw new Error('Playwright baseURL is required');
      const deviceName = `${DEVICE_NAME} ${label}`;
      const context = await browser.newContext({
        viewport,
        isMobile: mobile,
        hasTouch: mobile,
        // Explicit, not omitted — see the note at the top of this file.
        storageState: { cookies: [], origins: [] },
      });
      try {
        await seedConnection(context, baseURL);
        const { deviceId } = await pairContext(
          context,
          baseURL,
          authenticatedRequest,
          deviceName,
        );
        const page = await context.newPage();
        await page.goto(baseURL);

        // PREMISE 1 — this device has the shell AND access. The affordance
        // must be absent here, or its presence later proves nothing. Asserted
        // once before any poll, so a fixture that never paired reports THAT
        // rather than the auth limiter's 429 thirty seconds later.
        await expect(
          page.locator('main#station-main'),
          'the paired browser must mount the shell before its session is revoked',
        ).toBeAttached({ timeout: 15_000 });
        expect(
          await protectedRouteStatus(page),
          'the paired fixture must reach a protected route — this device holds a real issued session',
        ).toBe(200);
        await expect(
          page.getByRole('button', { name: REQUEST_ACCESS_ROW }),
          'a connection whose credential still works must not be offered a request',
        ).toHaveCount(0);

        // A toolbar can appear while the protected Home is still loading.
        const composer = page.getByRole('form', {
          name: 'Start work',
          includeHidden: true,
        });
        await expect(page.getByTestId('app-toolbar-connection')).toBeVisible();
        await expect(composer).toBeVisible();
        const prompt = composer.getByRole('textbox', {
          name: 'What would you like done?',
        });
        await expect(prompt).toBeEditable();
        await prompt.click();
        await expect(prompt).toBeFocused();

        // PREMISE 2 — the revoke lands, read from the SERVER's own record.
        // Deliberately not by polling a protected route until it 401s: the
        // auth-failure limiter answers 429 after a handful of refusals, and
        // the budget it spends is the same budget the APP needs to learn it
        // lost access (only a 401 reaches `reportUnauthorized`). Measured: a
        // 30s poll here turned every later refusal into 429 and the banner
        // never appeared.
        const { refusals, automaticReads } = observeLoss(page);
        const revoked = await authenticatedRequest.delete(
          `/api/pairing/devices/${deviceId}`,
        );
        expect(revoked.status(), 'the owner must be able to revoke').toBe(200);
        const devices = await authenticatedRequest.get('/api/pairing/devices');
        expect(devices.status()).toBe(200);
        const listed = (
          (await devices.json()) as {
            devices?: Array<{ id: string; revokedAt?: number | null }>;
          }
        ).devices;
        expect(
          listed?.find((entry) => entry.id === deviceId)?.revokedAt,
          'the revoked device must be recorded as revoked, not merely forgotten',
        ).toEqual(expect.any(Number));

        // Keep recovery mounted, but stop the protected workspace after refusal.
        await expect(
          page.getByRole('heading', {
            name: 'This browser no longer has access',
          }),
        ).toBeVisible({ timeout: 120_000 });
        await expect(page.getByTestId('app-toolbar-connection')).toHaveCount(0);
        await expect(composer).toHaveCount(0);
        expect(automaticReads).toEqual([]);
        expect(await protectedRouteStatus(page)).toBe(401);
        const notice = page
          .getByRole('status')
          .filter({ hasText: CONNECTION_LABEL });
        const reviewStation = notice.getByRole('button', {
          name: 'Connect again',
        });
        await expect(reviewStation).toBeVisible();
        // The refused workspace has no account appearance. Exercise the
        // device palette without writing anything to the refused account.
        for (const theme of ['dark', 'light'] as const) {
          await page.emulateMedia({ colorScheme: theme });
          await page.evaluate((value) => {
            document.documentElement.dataset.theme = value;
          }, theme);
          const name = `lost-access-${viewport.width}-${theme}.png`;
          const directory = process.env.STATION_UI_REVIEW_SCREENSHOT_DIR;
          await page.screenshot({
            path: testInfo.outputPath(name),
            animations: 'disabled',
          });
          if (directory) {
            mkdirSync(directory, { recursive: true });
            copyFileSync(testInfo.outputPath(name), join(directory, name));
          }
          expect((await paintLuminance(notice)) > 0.5).toBe(theme === 'light');
          expect(await contrastRatio(notice)).toBeGreaterThanOrEqual(4.5);
          expect(await contrastRatio(reviewStation)).toBeGreaterThanOrEqual(
            4.5,
          );
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(viewport.width);
        }
        const dialog = await openConnectionsFromLostAccessBanner(page);
        const rowRequest = dialog.getByRole('button', {
          name: REQUEST_ACCESS_ROW,
        });
        await expect(
          rowRequest,
          'a paired connection that lost access must offer its own row a way back',
        ).toBeVisible({ timeout: 15_000 });
        await expect(dialog.getByText('Current · Needs access')).toBeVisible();
        await expect(
          dialog.getByRole('img', { name: 'needs pairing' }),
        ).toBeVisible();
        if (mobile) {
          // Changing only the type scale on this revoked session avoids
          // spending another live pairing request for the layout comparison.
          const labels = [
            rowRequest,
            dialog.getByRole('button', { name: 'Connect a Station' }),
            dialog.getByRole('heading', { name: 'Stations', exact: true }),
          ];
          const measure = async (scale: string) => {
            await page.evaluate((value) => {
              const root = document.documentElement;
              root.dataset.density = 'compact';
              root.style.setProperty('--st-font-scale', value);
            }, scale);
            return Promise.all(
              labels.map((label) =>
                label.evaluate((el) =>
                  parseFloat(getComputedStyle(el).fontSize),
                ),
              ),
            );
          };
          const small = await measure('0.9');
          const large = await measure('1.25');
          for (const [index, size] of large.entries()) {
            expect(size).toBeGreaterThan(small[index]! * 1.3);
          }
          for (const width of [320, 390]) {
            await page.setViewportSize({
              width,
              height: width === 320 ? 568 : 844,
            });
            await expect(rowRequest).toBeInViewport({ ratio: 0.99 });
            for (const [name, count] of [
              ['Connect to another Station', 3],
              ['Manage access to this Station', 2],
            ] as const) {
              const actions = dialog
                .getByRole('region', { name })
                .getByRole('button');
              await expect(actions).toHaveCount(count);
              const bounds = await actions.evaluateAll((buttons) =>
                buttons.map((button) => {
                  const { x, y, width, height } =
                    button.getBoundingClientRect();
                  return {
                    x,
                    y,
                    width,
                    height,
                    overflow: button.scrollWidth - button.clientWidth,
                  };
                }),
              );
              for (const [index, button] of bounds.entries()) {
                expect(button.y).toBe(bounds[0]!.y);
                expect(button.x).toBeGreaterThanOrEqual(
                  index ? bounds[index - 1]!.x + bounds[index - 1]!.width : 0,
                );
                expect(button.x + button.width).toBeLessThanOrEqual(width);
                expect(
                  Math.min(button.width, button.height),
                ).toBeGreaterThanOrEqual(44);
                expect(button.overflow).toBe(0);
              }
            }
            expect(
              await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
            ).toBe(0);
          }
          // The touch floor applies where there is touch. Measured on the same
          // control at 1280: 32px, which is a mouse target and correct there.
          const rowBox = await rowRequest.boundingBox();
          expect(
            rowBox?.height ?? 0,
            'the row affordance must clear the touch floor on a phone',
          ).toBeGreaterThanOrEqual(44);
        }
        await page.screenshot({
          path: testInfo.outputPath(`lost-access-row-${label}.png`),
        });

        expect(refusals).not.toContain(429);
        if (!journey) {
          // The 390 variant proves the SURFACE, not the state machine again.
          // That is not timidity about mobile: the public access-request
          // endpoint admits 5 attempts per 60s PER PEER, and every context of a
          // local run is the same peer — running the full deny/retry/approve
          // journey twice spends 6 and the second viewport's retry is refused
          // with no request id (measured). The desktop variant below owns the
          // outcomes; this one owns that the row is there and tappable.
          return;
        }

        // DENY. The request is made FROM THE ROW, and the owner refuses it.
        // The open dialog shows the requester number. Denial settles the
        // pending request and the workspace notice reports the outcome.
        await rowRequest.click();
        const denied = await requestAccessFromPanel(page, deviceName);
        const deniedResponse = await authenticatedRequest.delete(
          `/api/pairing/requests/${denied.requestId}`,
        );
        expect(deniedResponse.status(), 'the owner must be able to deny').toBe(
          200,
        );
        await expect(
          page.getByRole('dialog', { name: 'Request Access' }),
        ).toBeHidden({
          timeout: 45_000,
        });
        await page
          .getByRole('status')
          .filter({ hasText: CONNECTION_LABEL })
          .getByRole('button', { name: 'Connect again', exact: true })
          .click();
        const details = page.getByRole('dialog', { name: 'Station details' });
        await expect(
          details.getByText(
            new RegExp(`${CONNECTION_LABEL} declined this device`),
          ),
          'a refusal must be reported to the device that asked, naming the Station that refused it',
        ).toBeVisible();
        await page.screenshot({
          path: testInfo.outputPath(`lost-access-denied-${label}.png`),
        });

        // ASK AGAIN. The refusal's own action reopens the connection list, and
        // the row is offered a second time — the affordance has to survive its
        // own refusal, or a declined device has no way back at all.
        await details
          .getByRole('button', { name: 'Request access again', exact: true })
          .click();
        await expect(
          rowRequest,
          'a declined connection must still be offered its row',
        ).toBeVisible({ timeout: 15_000 });
        await rowRequest.click();
        const retried = await requestAccessFromPanel(page, deviceName);

        // APPROVE a smaller grant. The new session must honor the owner's
        // choice on the next protected requests and across a real reload.
        await approvingPage.goto(
          new URL(
            `/station/devices?request=${encodeURIComponent(retried.requestId)}`,
            baseURL,
          ).href,
        );
        const review = approvingPage.getByRole('dialog', {
          name: `${deviceName} is asking to connect`,
        });
        const entry = review.getByRole('textbox', {
          name: 'Number shown on the device',
        });
        await expect(entry).toBeVisible();
        await expect(
          approvingPage.getByRole('dialog', { name: 'Starting Station' }),
        ).toBeHidden();
        await review.getByText('Limit access', { exact: true }).click();
        const terminal = review.getByRole('checkbox', { name: /^Terminal\b/ });
        await expect(terminal).toBeChecked();
        await terminal.uncheck();
        await entry.fill(retried.matchNumber);
        await expect(entry).toHaveValue(retried.matchNumber);
        await review
          .getByRole('button', { name: 'Approve', exact: true })
          .click();
        await expect
          .poll(
            () =>
              page.evaluate(() => {
                const profiles = JSON.parse(
                  localStorage.getItem('station-connect-connections') ?? '[]',
                ) as Array<{ credentialState?: string }>;
                return profiles[0]?.credentialState ?? 'absent';
              }),
            {
              timeout: 45_000,
              message:
                'an approved request must leave the connection holding a device session again',
            },
          )
          .toBe('device-session');
        await expect(page.getByTestId('app-toolbar-connection')).toBeVisible({
          timeout: 30_000,
        });
        expect(refusals).not.toContain(429);
        await expect(
          page.getByTestId('app-toolbar-connection'),
          'the toolbar must stop reporting lost access after approval',
        ).not.toHaveAccessibleName(/Needs access/, { timeout: 30_000 });
        await page.screenshot({
          path: testInfo.outputPath(`lost-access-restored-${label}.png`),
        });
        const replacement = await expectLimitedSession(page, deviceId);
        await page.reload();
        await expect(composer).toBeVisible();
        expect(await expectLimitedSession(page, deviceId)).toBe(replacement);
        expect(refusals).not.toContain(429);
        await test.step('previews leave reduced access in force and cancelling setup keeps sharing off', async () => {
          await checkSharingAccess(authenticatedRequest, approvingPage, page);
          expect(await expectLimitedSession(page, deviceId)).toBe(replacement);
        });
      } finally {
        await context.close();
      }
    });
  }

  // The two mounted journeys use four of the five public requests per
  // minute. This last lease covers revocation during startup, before Home
  // is ready. Requests already in flight can exhaust the same host budget.
  test('loses access during initial load without restarting protected reads', async ({
    browser,
    baseURL,
    authenticatedRequest,
  }) => {
    if (!baseURL) throw new Error('Playwright baseURL is required');
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      storageState: { cookies: [], origins: [] },
    });
    try {
      await seedConnection(context, baseURL);
      const { deviceId } = await pairContext(
        context,
        baseURL,
        authenticatedRequest,
        'Starting browser',
      );
      const page = await context.newPage();
      const observed = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/auth/authority' &&
          response.status() === 200,
      );
      await page.goto(baseURL, { waitUntil: 'commit' });
      await observed;
      const composer = page.getByRole('form', {
        name: 'Start work',
        includeHidden: true,
      });
      expect(
        await composer.count(),
        'revoke during startup, before the composer mounts',
      ).toBe(0);
      const { refusals, automaticReads } = observeLoss(page);
      const revoked = await authenticatedRequest.delete(
        `/api/pairing/devices/${deviceId}`,
      );
      expect(revoked.status()).toBe(200);
      await expect(
        page.getByRole('heading', {
          name: 'This browser no longer has access',
        }),
      ).toBeVisible({ timeout: 30_000 });
      expect(refusals).toContain(401);
      await expect(composer).toHaveCount(0);
      await expect(page.getByTestId('app-toolbar-connection')).toHaveCount(0);
      const dialog = await openConnectionsFromLostAccessBanner(page);
      await expect(
        dialog.getByRole('button', { name: REQUEST_ACCESS_ROW }),
      ).toBeVisible();
      // Recovery must stay usable without another speculative boot. A 429
      // from a concurrent startup read is never proof of revocation.
      expect(automaticReads).toEqual([]);
      console.log('Initial-load responses', {
        refused: refusals.filter((status) => status === 401).length,
        throttled: refusals.filter((status) => status === 429).length,
        automaticReads: automaticReads.length,
      });
    } finally {
      await context.close();
    }
  });
});

async function checkSharingAccess(
  authenticatedRequest: AuthenticatedE2ERequest,
  page: Page,
  limited: Page,
) {
  const path = '/api/operator/account-sharing';
  const off = await authenticatedRequest.get(path);
  expect(off.status()).toBe(404);
  expect(await off.json()).toMatchObject({ code: 'feature_preview_disabled' });
  await withOfferedPreviews(authenticatedRequest, page, async () => {
    // The host launcher's cookie carries owner standing. The newly paired
    // browser has only the selected permissions, even with previews enabled.
    const device = await page.request.get('/api/auth/authority');
    expect(device.status()).toBe(200);
    expect(await device.json()).toMatchObject({ grant: { kind: 'device' } });
    expect((await page.request.get(path)).status()).toBe(200);
    expect((await limited.request.get(path)).status()).toBe(403);

    const changes: string[] = [];
    page.on('request', (request) => {
      if (
        new URL(request.url()).pathname === path &&
        request.method() !== 'GET'
      )
        changes.push(request.method());
    });
    await page.goto('/settings?view=system&highlight=local-accounts');
    const sharing = page.getByRole('switch', {
      name: 'Project sharing with local accounts',
    });
    await expect(sharing).toBeVisible();
    await expect(sharing).not.toBeChecked();
    await sharing.click();
    const addresses = page.getByRole('group', { name: 'Sign-in address' });
    await expect(addresses).toBeVisible();
    await page
      .locator('.account-sharing')
      .getByRole('button', { name: 'Cancel' })
      .click();
    await expect(addresses).toHaveCount(0);
    await expect(sharing).not.toBeChecked();
    await page.reload();
    await expect(sharing).toBeVisible();
    await expect(sharing).not.toBeChecked();
    expect(changes).toEqual([]);
    const current = await authenticatedRequest.get(path);
    expect(current.status()).toBe(200);
    expect(await current.json()).toMatchObject({
      data: { active: { localAccounts: false } },
    });
  });
}

/**
 * Submits the request from the panel the row opened, and returns the id the
 * server assigned — read from the page's OWN response, so the outcome the
 * owner then decides is the one this device is waiting on.
 */
async function requestAccessFromPanel(
  page: Page,
  deviceName: string,
): Promise<{ requestId: string; matchNumber: string }> {
  const nameField = page.getByLabel('Name this device');
  await expect(nameField).toBeVisible({ timeout: 15_000 });
  await nameField.click();
  await nameField.fill(deviceName);
  await expect(nameField).toHaveValue(deviceName);
  const response = page.waitForResponse((candidate) =>
    new URL(candidate.url()).pathname.endsWith('/pairing/access-request'),
  );
  await page
    .getByRole('button', { name: 'Request access', exact: true })
    .last()
    .click();
  const body = (await (await response).json()) as { requestId: string };
  expect(body.requestId, 'the request must reach the server').toEqual(
    expect.any(String),
  );
  const display = page.getByRole('dialog').locator('.match-number__value');
  await expect(display).toHaveText(/^[0-9]{3}\s[0-9]{3}$/);
  return {
    ...body,
    matchNumber: ((await display.textContent()) ?? '').replace(/\s/g, ''),
  };
}
