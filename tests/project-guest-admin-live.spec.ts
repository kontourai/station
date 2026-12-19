import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createProject } from '@kontourai/station-sdk/client';
import {
  changeProjectAccess,
  getProjectAccess,
} from '@kontourai/station-sdk/project-access-client';
import { expect, type Page } from '@playwright/test';
import { localLabEnvironment } from '../scripts/lib/local-collaboration-process.mjs';
import { createStationInvitationProbe } from '../src-server/services/connections/tailscale-serve-exposure.js';
import { readE2EOperatorCredential } from './helpers/e2e-operator-credential';
import { test } from './helpers/fixture-audit';
import { guestHttps } from './helpers/guest-https';
import {
  allocateLiveStation,
  approveGuestBrowserOnHost,
  prepareLiveStationBuild,
  requestGuestBrowserAccess,
  startStation,
  stationRootForLiveHome,
  stopStation,
} from './helpers/live-station-task';
import { pairBrowser } from './live/helpers/station-instance.mjs';

async function registerInvitee(
  page: Page,
  username: string,
  width: 390 | 1440,
) {
  await page.setViewportSize({ width, height: 844 });
  const create = page.getByRole('button', { name: 'Create an account' });
  await create.click();
  const bodySize = await create.evaluate(
    (button) => getComputedStyle(button).fontSize,
  );
  const name = page.getByLabel('Username');
  const password = page.getByLabel('Password');
  for (const field of [name, password]) {
    const label = await field.evaluate(
      (input) => getComputedStyle(input.closest('label')!).fontSize,
    );
    expect(label).toBe(bodySize);
    if (width === 390) {
      const size = await field.evaluate((input) =>
        Number.parseFloat(getComputedStyle(input).fontSize),
      );
      expect(size).toBeGreaterThanOrEqual(16);
    } else await expect(field).toHaveCSS('font-size', bodySize);
  }
  await name.fill(username);
  await password.fill('Guest-admin-Aa1!234567');
  await page
    .getByRole('button', { name: 'Create account and sign in' })
    .click();
  await expect(page.getByText('Signed in as')).toHaveText(
    `Signed in as ${username}`,
  );
  await expect(
    page.getByRole('button', { name: 'Accept invitation' }),
  ).toBeEnabled();
}

test.describe
  .serial('invited-admin People and access journey (#488)', () => {
    test.setTimeout(240_000);
    let live: Awaited<ReturnType<typeof allocateLiveStation>>;
    let https: Awaited<ReturnType<typeof guestHttps>>;
    let operatorCredential = '';

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.beforeAll(async ({}, testInfo) => {
      testInfo.setTimeout(240_000);
      live = await allocateLiveStation(
        'station-guest-admin-',
        'guest-admin-proof',
      );
      await prepareLiveStationBuild(live, localLabEnvironment());
      https = await guestHttps(live);
      // Only this Station process tree can resolve the test address and trust
      // its temporary certificate. The browser still uses the CONNECT proxy.
      const ca = join(stationRootForLiveHome(live.home), 'guest-admin-ca.pem');
      writeFileSync(ca, https.ca, { flag: 'wx' });
      await startStation(live, false, {
        logFile: testInfo.outputPath(`${live.instance}.log`),
        environment: {
          ...localLabEnvironment(),
          NODE_EXTRA_CA_CERTS: ca,
          NODE_OPTIONS: `--require="${join(process.cwd(), 'tests/helpers/guest-dns.cjs')}"`,
          STATION_LOCAL_ACCOUNTS: '1',
          STATION_PROJECT_SHARING: '1',
          STATION_AUTHENTICATION_ORIGIN: https.origin,
          STATION_AUTHENTICATION_BROWSER_ORIGINS: https.alternate,
          ALLOWED_ORIGINS: [live.ui, https.origin, https.alternate].join(','),
          STATION_LOG_LEVEL: 'error',
          OTEL_SDK_DISABLED: 'true',
          AWS_EC2_METADATA_DISABLED: 'true',
        },
      });
      operatorCredential = readE2EOperatorCredential(live.home);
    });

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.afterAll(async ({}, testInfo) => {
      testInfo.setTimeout(120_000);
      let stopError: unknown;
      try {
        if (live) await stopStation(live);
      } catch (error) {
        stopError = error;
      } finally {
        await https?.close();
      }
      if (
        live?.home &&
        !stopError &&
        testInfo.status === testInfo.expectedStatus
      )
        rmSync(stationRootForLiveHome(live.home), {
          recursive: true,
          force: true,
        });
      if (stopError)
        throw new Error(
          `Failed to stop isolated admin Station ${live.instance}; diagnostic home preserved`,
          { cause: stopError },
        );
    });

    test('operator invites an admin via a saved HTTPS route and the guest manages access through rescope and demotion', async ({
      browser,
      page: operator,
    }, testInfo) => {
      await pairBrowser(operator, {
        root: process.cwd(),
        instance: live.instance,
        serverPort: live.serverPort,
        uiOrigin: live.ui,
      });
      const operatorOptions = {
        origin: live.api,
        credential: operatorCredential,
        credentialOrigin: live.api,
        authentication: 'required' as const,
        timeoutMs: 15_000,
      };
      const shared = await createProject(
        live.api,
        { name: 'Admin acceptance', slug: 'admin-acceptance' },
        operatorOptions,
      );
      const operatorHeaders = {
        Authorization: `Bearer ${operatorCredential}`,
        'Content-Type': 'application/json',
        Origin: live.ui,
      };
      const routes = await fetch(
        `${live.api}/api/system/routes?purpose=invitation`,
        {
          headers: operatorHeaders,
        },
      );
      expect(routes.status).toBe(200);
      const report = await routes.json();
      expect(
        report.routes.map(({ url }: { url: string }) => url),
      ).not.toContain(https.alternate);
      expect(report.invitation).toEqual({
        defaultOrigin: https.origin,
        passwordOrigins: [https.alternate],
      });
      const enabled = await changeProjectAccess(
        live.api,
        shared.slug,
        { kind: 'enable', localProjectId: shared.id },
        operatorOptions,
      );
      expect(enabled.kind).toBe('enabled');
      if (enabled.kind !== 'enabled')
        throw new Error('Sharing was not enabled');
      // A valid HTTPS guest UI for another Station must still fail identity.
      const probe = createStationInvitationProbe({ ca: https.ca });
      expect(
        await probe(https.alternate, 'another-station', ['127.0.0.1']),
      ).toBe('different-station');

      const preview = await fetch(
        `${live.api}/api/feature-previews/dynamic-route-publications`,
        {
          method: 'PUT',
          headers: operatorHeaders,
          body: JSON.stringify({ enabled: true }),
        },
      );
      expect(preview.ok).toBe(true);
      await operator.goto(`${live.ui}/settings?view=devices`);
      await operator.getByRole('button', { name: 'Add route' }).click();
      const desktop = operator.viewportSize()!;
      await operator.setViewportSize({ width: 390, height: 844 });
      const routeInput = operator.getByLabel('Route address');
      await routeInput.fill(https.alternate);
      const routeLayout = await routeInput.evaluate((field) => {
        const form = field.closest('form')!;
        const add = form.querySelector('button[type="submit"]')!;
        return {
          fieldSize: Number.parseFloat(getComputedStyle(field).fontSize),
          height: add.getBoundingClientRect().height,
          endGap:
            form.getBoundingClientRect().right -
            add.getBoundingClientRect().right,
          fits: form.scrollWidth <= form.clientWidth,
        };
      });
      expect(routeLayout.fieldSize).toBeGreaterThanOrEqual(16);
      expect(routeLayout.height).toBeGreaterThanOrEqual(44);
      expect(Math.abs(routeLayout.endGap)).toBeLessThanOrEqual(1);
      expect(routeLayout.fits).toBe(true);
      await operator.setViewportSize(desktop);
      await operator.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(
        operator.getByRole('listitem').filter({ hasText: https.alternate }),
      ).toBeVisible();

      // Saving uses a Web Lock. Wait for the saved profile, not its optimistic
      // list row, before navigating away from the editor.
      await expect
        .poll(() =>
          operator.evaluate(() => {
            const saved = JSON.parse(
              localStorage.getItem('station-connect-connections') ?? '[]',
            ) as Array<{
              url: string;
              environmentId: string | null;
              endpoints: { url: string }[];
            }>;
            const profile = saved.find(({ url }) => url === location.origin);
            return {
              station: profile?.environmentId,
              routes: profile?.endpoints.map(({ url }) => url),
            };
          }),
        )
        .toMatchObject({
          station: enabled.view.scope.stationId,
          routes: expect.arrayContaining([https.alternate]),
        });
      await operator.goto(
        `${live.ui}/projects/${shared.slug}/edit?section=access`,
      );
      const address = operator.getByRole('combobox', {
        name: 'Guest sign-in address',
      });
      await expect(address).toHaveValue(https.origin);
      await address.selectOption(https.alternate);
      await operator
        .getByRole('combobox', { name: 'Project role' })
        .selectOption('admin');
      const [checked] = await Promise.all([
        operator.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname === '/api/pairing/endpoint-check',
        ),
        operator.getByRole('button', { name: 'Create link' }).click(),
      ]);
      expect(checked.status()).toBe(200);
      expect(await checked.json()).toMatchObject({
        purpose: 'invitation',
        endpoint: https.alternate,
        result: 'same-station',
      });
      await operator
        .locator('summary')
        .filter({ hasText: 'Invitation link' })
        .click();
      const invitation = await operator
        .getByRole('textbox', { name: 'Invitation link' })
        .inputValue();
      const destination = new URL(invitation);
      expect(destination.origin).toBe(https.alternate);
      expect(destination.pathname).toBe('/account/join');
      expect(destination.search).toBe('');
      expect(destination.hash).toMatch(/^#invitation=[A-Za-z0-9_-]{43}$/);

      const guestContext = await browser.newContext({
        ...https.context,
        colorScheme: 'dark',
      });
      const guest = await guestContext.newPage();
      const guestAuthorization: string[] = [];
      guest.on('request', (request) => {
        const value = request.headers().authorization;
        if (value) guestAuthorization.push(value);
      });
      try {
        await guest.goto(invitation);
        await registerInvitee(guest, 'guest.original', 1440);
        const accept = guest.getByRole('button', { name: 'Accept invitation' });
        await test.step('A different account in another tab needs fresh consent', async () => {
          const other = await guestContext.newPage();
          await other.goto(invitation);
          await expect(other.getByText('Signed in as')).toHaveText(
            'Signed in as guest.original',
          );
          await other.getByRole('button', { name: 'Sign out' }).click();
          await registerInvitee(other, 'guest.admin', 390);

          // The original tab still shows the identity that reviewed the link.
          await expect(guest.getByText('Signed in as')).toHaveText(
            'Signed in as guest.original',
          );
          const [denied] = await Promise.all([
            guest.waitForResponse(
              (response) =>
                response.request().method() === 'POST' &&
                new URL(response.url()).pathname ===
                  '/api/account-auth/accept-invitation',
            ),
            accept.click(),
          ]);
          expect(denied.status()).toBe(403);
          expect(await denied.json()).toEqual({
            error: { code: 'project_access_forbidden' },
          });
          const access = await getProjectAccess(
            live.api,
            shared.slug,
            operatorOptions,
          );
          expect(access.members).toEqual(enabled.view.members);
          expect(access.invitations.map((entry) => entry.status)).toEqual([
            'pending',
          ]);
          await expect(guest.getByText(/Your account changed/)).toBeVisible();
          await expect(guest.getByText('Signed in as')).toHaveText(
            'Signed in as guest.admin',
          );
          await other.close();
        });
        await accept.click();
        expect(new URL(guest.url()).origin).toBe(https.alternate);
        const pairingRequest = await requestGuestBrowserAccess(guest);

        const digits = guest.getByText(/^\d{3} \d{3}$/);
        await expect(digits).toBeVisible();
        const shown = (await digits.textContent())!.replaceAll(' ', '');
        expect(shown).toBe(pairingRequest.matchNumber);

        // Stay with the invitation. Station surfaces only requests the
        // current operator can review and forwards the exact request id.
        const requestPanel = operator.locator('#section-access');
        await expect(requestPanel.getByText('1 browser request')).toBeVisible({
          timeout: 20_000,
        });
        await requestPanel
          .getByRole('button', { name: 'Review', exact: true })
          .click();
        await operator
          .getByRole('radio', { name: /Use guest\.admin’s Project access/ })
          .check();
        await operator
          .getByRole('button', { name: 'Continue', exact: true })
          .click();
        await expect(
          operator.getByText(
            `station environment access approve ${pairingRequest.requestId} --bind-account`,
            { exact: true },
          ),
        ).toBeVisible();
        await approveGuestBrowserOnHost(live, pairingRequest.requestId, shown);

        await expect(
          guest.getByRole('button', { name: 'All shared Projects' }),
        ).toBeVisible({ timeout: 15_000 });

        const guestRoutes = await guest.evaluate(async () => {
          const response = await fetch('/api/system/routes?purpose=invitation');
          return { status: response.status, data: await response.json() };
        });
        expect(guestRoutes.status).toBe(403);
        expect(guestRoutes.data).toMatchObject({
          error: { code: 'account_bound_device_route_forbidden' },
        });
        expect(JSON.stringify(guestRoutes.data)).not.toContain(https.alternate);

        const listDevices = async () => {
          const response = await fetch(`${live.api}/api/pairing/devices`, {
            headers: { Authorization: `Bearer ${operatorCredential}` },
          });
          expect(response.status).toBe(200);
          return (await response.json()).devices as Array<{
            id: string;
            scope: string;
            revokedAt: number | null;
            principalBinding?: { kind?: string };
          }>;
        };
        const accountBoundDevices = (await listDevices()).filter(
          (device) =>
            device.revokedAt === null &&
            device.principalBinding?.kind === 'account',
        );
        expect(accountBoundDevices).toHaveLength(1);
        const admittedDeviceId = accountBoundDevices[0].id;

        const evidenceDir = process.env.STATION_GUEST_ACCEPTANCE_EVIDENCE_DIR;
        const retainCapture = (name: string) => {
          if (!evidenceDir) return;
          mkdirSync(evidenceDir, { recursive: true });
          cpSync(testInfo.outputPath(name), join(evidenceDir, name));
        };
        const capture = async (name: string) => {
          await guest.screenshot({
            path: testInfo.outputPath(name),
            fullPage: true,
          });
          retainCapture(name);
        };
        const readLayout = () =>
          guest.evaluate(async () => {
            const fonts = await document.fonts.load('400 16px "DM Sans"');
            await document.fonts.ready;
            const panel = document.querySelector(
              '.account-entry__access-admin',
            )!;
            const left = panel.getBoundingClientRect().left;
            const headings = [...panel.querySelectorAll('h2, h3')];
            const fields = [...panel.querySelectorAll('select')];
            const surface = document.querySelector('.account-entry');
            const targets = [
              ...document.querySelectorAll('.account-entry button'),
            ].filter((element) => {
              const box = element.getBoundingClientRect();
              return box.width > 0 && box.height > 0;
            });
            const wide = [...document.querySelectorAll('body *')]
              .filter((element) => {
                const box = element.getBoundingClientRect();
                return box.right > window.innerWidth + 1 && box.width > 0;
              })
              .slice(0, 8)
              .map(
                (element) =>
                  `${element.tagName.toLowerCase()}.${(
                    element as HTMLElement
                  ).className
                    .toString()
                    .split(' ')
                    .slice(0, 3)
                    .join('.')}`,
              );
            return {
              loadedFonts: fonts.length,
              families: [
                ...new Set(
                  [
                    ...headings,
                    ...fields,
                    ...panel.querySelectorAll('button'),
                  ].map((node) => getComputedStyle(node).fontFamily),
                ),
              ],
              headingSizes: [
                ...new Set(
                  headings.map((node) => getComputedStyle(node).fontSize),
                ),
              ],
              insets: [...headings, panel.querySelector('.invite-flow')!].map(
                (node) => Math.abs(node.getBoundingClientRect().left - left),
              ),
              // The kit draws its own chevron. A padding shorthand can put
              // it on top of the last letters even when the field still fits.
              chevronGaps: fields.map((field) => {
                const icon =
                  field.parentElement!.querySelector('.select__chevron')!;
                const style = getComputedStyle(field);
                const textEnd =
                  field.getBoundingClientRect().right -
                  Number.parseFloat(style.paddingRight) -
                  Number.parseFloat(style.borderRightWidth);
                return icon.getBoundingClientRect().left - textEnd;
              }),
              fieldSizes: fields.map((node) =>
                Number.parseFloat(getComputedStyle(node).fontSize),
              ),
              horizontalOverflow:
                document.documentElement.scrollWidth > window.innerWidth + 1,
              wide,
              palette: surface
                ? getComputedStyle(surface).backgroundColor
                : undefined,
              smallestTarget: targets.length
                ? Math.min(
                    ...targets.map((element) => {
                      const box = element.getBoundingClientRect();
                      return Math.min(box.width, box.height);
                    }),
                  )
                : null,
            };
          });

        await expect(
          guest.getByRole('heading', { name: 'People and access' }),
        ).toBeVisible({ timeout: 15_000 });
        await expect(
          guest.getByRole('note').filter({
            hasText: 'Participate in shared Projects',
          }),
        ).toBeVisible();
        // Account binding starts read-only; administration requires a
        // separate, explicit operator grant to this same browser.
        const promoted = await fetch(
          `${live.api}/api/pairing/devices/${admittedDeviceId}/scope`,
          {
            method: 'POST',
            headers: operatorHeaders,
            body: JSON.stringify({
              scope: ['orchestration:read', 'orchestration:operate'],
            }),
          },
        );
        expect(promoted.status).toBe(200);
        await guest
          .getByRole('button', { name: 'Refresh people and access' })
          .click();
        await expect(
          guest.getByRole('button', { name: 'Create link' }),
        ).toBeEnabled();
        await expect(
          guest.getByRole('heading', { name: 'Shared Tasks' }),
        ).toBeVisible();
        // The operator-only bootstrap must never render for a guest,
        // even on an error surface: the guest counterpart has no such action.
        await expect(
          guest.getByRole('button', { name: 'Enable sharing' }),
        ).toHaveCount(0);

        const darkLayout = await readLayout();
        expect(
          darkLayout.horizontalOverflow,
          `dark capture must not overflow horizontally: ${darkLayout.wide.join(', ')}`,
        ).toBe(false);
        expect(darkLayout.palette).toBeTruthy();
        // The joined Project/admin surface gets desktop width instead of
        // the 480px sign-in card; narrow layouts keep the compact card
        // (asserted on the light capture below).
        const darkCardWidth = await guest.evaluate(
          () =>
            document
              .querySelector('.account-entry__card')
              ?.getBoundingClientRect().width ?? 0,
        );
        expect(darkCardWidth).toBeGreaterThan(500);
        await capture('guest-admin-wide-dark.png');

        // The guest creates a manual single-use link (no mail service) and
        // cancels it again: the full write path through the guest UI.
        await guest.getByRole('button', { name: 'Create link' }).click();
        await guest
          .locator('summary')
          .filter({ hasText: 'Invitation link' })
          .click();
        const link = guest.getByRole('textbox', { name: 'Invitation link' });
        await expect(link).toHaveValue(/\/account\/join#invitation=/);
        await expect(
          guest.getByRole('button', { name: 'Copy link', exact: true }),
        ).toBeVisible();
        // Only the active link competes for attention. After cancellation,
        // both invitations must still be inspectable in history.
        await expect(
          guest.getByText('Single-use link', { exact: true }),
        ).toHaveCount(1);
        await expect(
          guest.getByRole('button', { name: 'Invitation history · 1' }),
        ).toHaveAttribute('aria-expanded', 'false');
        await guest.getByRole('button', { name: 'Cancel invitation' }).click();
        await expect(
          guest.getByRole('button', { name: 'Cancel invitation' }),
        ).toHaveCount(0);
        const history = guest.getByRole('button', {
          name: 'Invitation history · 2',
        });
        await history.click();
        await expect(
          guest.getByText('accepted', { exact: true }),
        ).toBeVisible();
        await expect(guest.getByText('revoked', { exact: true })).toBeVisible();
        await expect(
          guest.getByRole('button', { name: 'Copy link' }),
        ).toHaveCount(0);
        await expect(
          guest.getByRole('button', { name: 'Create link' }),
        ).toBeEnabled();

        await history.click();

        // Narrow light capture with the touch-target floor asserted.
        await guest.setViewportSize({ width: 390, height: 844 });
        await guest.evaluate(() => {
          localStorage.setItem(
            'station-device-settings-v1',
            JSON.stringify({ version: 2, values: { theme: 'light' } }),
          );
        });
        await guest.reload();
        await expect(
          guest.getByRole('button', { name: 'All shared Projects' }),
        ).toBeVisible({ timeout: 15_000 });
        await expect(
          guest.getByRole('heading', { name: 'People and access' }),
        ).toBeVisible({ timeout: 15_000 });
        const lightTheme = await guest.evaluate(() =>
          document.documentElement.getAttribute('data-theme'),
        );
        expect(lightTheme).toBe('light');
        const lightLayout = await readLayout();
        expect(lightLayout.palette).toBeTruthy();
        expect(lightLayout.palette).not.toBe(darkLayout.palette);
        expect(
          lightLayout.horizontalOverflow,
          'light capture must not overflow horizontally',
        ).toBe(false);
        expect(lightLayout.smallestTarget).toBeGreaterThanOrEqual(44);
        for (const layout of [darkLayout, lightLayout]) {
          expect(layout.loadedFonts).toBeGreaterThan(0);
          expect(layout.families).toHaveLength(1);
          expect(layout.families[0]).toContain('DM Sans');
          expect(layout.headingSizes).toHaveLength(1);
          expect(layout.insets.length).toBeGreaterThanOrEqual(4);
          expect(Math.max(...layout.insets)).toBeLessThanOrEqual(1);
          expect(layout.fieldSizes.length).toBeGreaterThanOrEqual(2);
          expect(Math.min(...layout.chevronGaps)).toBeGreaterThanOrEqual(2);
        }
        expect(Math.min(...lightLayout.fieldSizes)).toBeGreaterThanOrEqual(16);
        const lightCardWidth = await guest.evaluate(
          () =>
            document
              .querySelector('.account-entry__card')
              ?.getBoundingClientRect().width ?? 0,
        );
        expect(lightCardWidth).toBeLessThanOrEqual(500);
        await capture('guest-admin-narrow-light.png');

        // Operator narrows the SAME browser to read-only: inspection stays,
        // editing explains itself instead of failing silently.
        const narrowed = await fetch(
          `${live.api}/api/pairing/devices/${admittedDeviceId}/scope`,
          {
            method: 'POST',
            headers: operatorHeaders,
            body: JSON.stringify({ scope: ['orchestration:read'] }),
          },
        );
        expect(narrowed.status).toBe(200);
        await guest
          .getByRole('button', { name: 'Refresh people and access' })
          .click();
        await expect(
          guest.getByRole('note').filter({
            hasText: 'Participate in shared Projects',
          }),
        ).toBeVisible({ timeout: 15_000 });
        await expect(
          guest.getByRole('button', { name: 'Create link' }),
        ).toBeDisabled();

        // Operator restores the explicit read+operate grant: the guest
        // submits again with no re-pairing and no escalation.
        const restored = await fetch(
          `${live.api}/api/pairing/devices/${admittedDeviceId}/scope`,
          {
            method: 'POST',
            headers: operatorHeaders,
            body: JSON.stringify({
              scope: ['orchestration:read', 'orchestration:operate'],
            }),
          },
        );
        expect(restored.status).toBe(200);
        await guest
          .getByRole('button', { name: 'Refresh people and access' })
          .click();
        await expect(
          guest.getByRole('button', { name: 'Create link' }),
        ).toBeEnabled({ timeout: 15_000 });
        await guest.getByRole('button', { name: 'Create link' }).click();
        await guest
          .locator('summary')
          .filter({ hasText: 'Invitation link' })
          .click();
        await expect(
          guest.getByRole('textbox', { name: 'Invitation link' }),
        ).toHaveValue(/\/account\/join#invitation=/, { timeout: 15_000 });

        // Honest ending: the guest demotes itself and the UI says exactly
        // what that means instead of retrying or going blank.
        await guest.getByLabel(/Role for /).selectOption('contributor');
        await expect(
          guest.getByText(/You changed your own Project role/),
        ).toBeVisible({ timeout: 15_000 });
        await expect(
          guest.getByText(/limited to Project admins/),
        ).toBeVisible();

        // The guest browser never carried operator authority: no
        // Authorization header left the page, and no operator credential
        // reached its storage.
        expect(guestAuthorization).toEqual([]);
        const storage = await guest.evaluate(() => ({
          local: JSON.stringify(localStorage),
          session: JSON.stringify(sessionStorage),
        }));
        expect(JSON.stringify(storage)).not.toContain(operatorCredential);

        // Membership administration still answers for the operator after
        // the guest's demotion: the project inventory is unchanged apart
        // from the guest's own role.
        const access = await getProjectAccess(
          live.api,
          shared.slug,
          operatorOptions,
        );
        const session = await guest.evaluate(async () => {
          const response = await fetch('/api/account-auth/session');
          return (await response.json()).data;
        });
        const member = access.members.find(
          (entry) => entry.principal.id === session.principal.id,
        );
        expect(member?.role).toBe('contributor');
      } finally {
        await guestContext.close();
      }
    });
  });
