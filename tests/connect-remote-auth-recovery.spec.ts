import { createHmac } from 'node:crypto';
import type { SavedConnection } from '@kontourai/station-connect';
import { buildStationProofMessage } from '@kontourai/station-contracts';
import type { PublicStationHandshake } from '@kontourai/station-contracts/environment-security';
import { expect, type Locator, type Page } from '@playwright/test';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { openStationsDialog } from './helpers/station-chrome';
import {
  fulfillStationShellRead,
  shellAuthorityObservation,
} from './helpers/station-shell-fixtures';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

const ENVIRONMENT_ID = 'env-e2e-stable-301';
const CREDENTIAL = Buffer.alloc(32, 7).toString('base64url');
const FIRST_ENDPOINT = 'https://station-one.example.test';
const SECOND_ENDPOINT = 'https://station-two.example.test';

declare global {
  interface Window {
    /** See `holdLateAnswer`. */
    lateAnswer?: { holding: boolean; held: number; released: number };
  }
}

/**
 * Runs in the page. While `holding`, an identity answer from `from` reaches the
 * app only once `until` is saved as the Station's address: the check began
 * before the person chose, and its answer comes after.
 */
function holdLateAnswer({ from, until }: { from: string; until: string }) {
  const state = { holding: false, held: 0, released: 0 };
  window.lateAnswer = state;
  let release = () => {};
  const chosen = new Promise<void>((resolve) => {
    release = resolve;
  });
  const realFetch = window.fetch;
  window.fetch = async (input, init) => {
    const response = await realFetch(input, init);
    const url = input instanceof Request ? input.url : String(input);
    if (!state.holding || url !== `${from}/api/system/identity`)
      return response;
    state.held += 1;
    await chosen;
    state.released += 1;
    return response;
  };
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    setItem.call(this, key, value);
    if (key !== 'station-connect-connections') return;
    const saved = JSON.parse(value) as Array<{ url?: string }>;
    if (!saved.some((profile) => profile.url === until)) return;
    state.holding = false;
    release();
  };
}
const PAIRING_CODE = 'ABCDE12345';

const STATUS_READY = {
  ready: true,
  acp: { connected: false, connections: [] },
  clis: {},
  prerequisites: [],
  providers: {
    configuredChatReady: true,
    configured: [],
    detected: { ollama: false, bedrock: false },
  },
};

/**
 * Per-connection actions (Edit/Check/Forget) live behind a "More actions"
 * overflow menu, not as standalone title-attributed buttons
 * (`ConnectionListPanel.tsx` station#4512 review M6). Open it and return the
 * menu scoped to this connection so its menuitems can be clicked.
 */
async function openConnectionActionsMenu(scope: Locator, name: string) {
  await scope
    .getByRole('button', { name: `More actions for ${name}`, exact: true })
    .click();
  return scope.getByRole('menu', { name: `Actions for ${name}` });
}

/**
 * Opens the Stations dialog of an authenticated page and returns it. Its one
 * caller has reloaded with a saved, credentialed Station, so the app shell is
 * mounted and the canonical chrome helper opens the dialog.
 */
async function openConnections(page: Page) {
  await openStationsDialog(page);
  const dialog = page.getByRole('dialog', { name: 'Stations', exact: true });
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  return dialog;
}

for (const fixture of [
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
] as const) {
  test.describe(`${fixture.name}: clean remote browser`, () => {
    // A clean browser holds nothing: the hosted runner's local device cookie and
    // saved Station are replaced, not kept (an omitted `storageState` means "use
    // the suite's"). A phone is a touch device, so the field is measured under
    // the coarse pointer its 44px rule answers to, not a narrow desktop window.
    test.use({
      viewport: fixture.viewport,
      storageState: { cookies: [], origins: [] },
      hasTouch: fixture.name === 'phone',
      isMobile: fixture.name === 'phone',
    });
    test('reaches pairing recovery before protected bootstrap', async ({
      page,
    }) => {
      await page.setViewportSize(fixture.viewport);
      await page.addInitScript((endpoint) => {
        localStorage.clear();
        sessionStorage.clear();
        // Past first run: the launcher is modal and its backdrop swallows clicks.
        localStorage.setItem('station:onboarding-setup-dismissed', '1');
        (window as Window & { __API_BASE__?: string }).__API_BASE__ = endpoint;
      }, FIRST_ENDPOINT);

      const consoleMessages: string[] = [];
      const statusAuthorizations: Array<string | null> = [];
      const pluginAuthorizations: Array<string | null> = [];
      const authAuthorizations: Array<string | null> = [];
      const handshakeAuthorizations: Array<string | null> = [];
      const exchangeRequests: Array<{
        body: Record<string, unknown>;
        cookie: string | undefined;
      }> = [];
      /** Every request that reached the Station with a cookie of any kind. */
      const requestsWithCookies: string[] = [];
      page.on('console', (message) => consoleMessages.push(message.text()));
      await page.route('https://station-*.example.test/**', async (route) => {
        const request = route.request();
        const pathname = new URL(request.url()).pathname;
        // The complete set: `headers()` leaves out the ones a browser guards, a
        // cookie among them, and this test is about exactly that header.
        const headers = await request.allHeaders();
        const authorization = headers.authorization ?? null;
        const authorized = authorization === `Bearer ${CREDENTIAL}`;
        if (headers.cookie !== undefined)
          requestsWithCookies.push(`${request.method()} ${pathname}`);
        // A regular web page on another address cannot send Request access to
        // this Station: nothing here answers one, and the fixture audit would
        // name it if the page tried.
        if (pathname === '/.well-known/station/v1/pairing/access-request') {
          return rejectUnexpectedFixtureRequest(route);
        }
        if (pathname === '/.well-known/station/v1/pairing/address-status') {
          // The Station lists this page's address, so a code is accepted.
          return route.fulfill({ status: 200, json: { accepts: true } });
        }
        if (pathname === '/.well-known/station/v1/pairing/request') {
          expect(request.postDataJSON()).toMatchObject({
            offerId: '',
            proof: PAIRING_CODE,
            showsMatchNumber: true,
          });
          return route.fulfill({
            status: 202,
            json: {
              environmentId: ENVIRONMENT_ID,
              kind: 'device',
              requestId: 'request-clean-remote',
              offerId: 'offer-clean-remote',
              deviceName: 'Clean remote',
              source: 'pairing-code',
              status: 'pending',
              matchNumber: '482913',
              expiresAt: Date.now() + 60_000,
            },
          });
        }
        if (pathname === '/.well-known/station/v1') {
          handshakeAuthorizations.push(authorization);
          return route.fulfill({
            status: 202,
            contentType: 'application/json',
            body: JSON.stringify({
              schemaVersion: 1,
              environmentId: ENVIRONMENT_ID,
              authentication: { scheme: 'bearer', protocolVersion: 1 },
              transports: { http: 1, sse: 1, websocket: 1 },
              capabilities: { accessRequestMatchNumberV1: true },
              compatibility: {
                serverVersion: '0.4.1',
                protocolVersion: 1,
                minClientProtocol: 1,
              },
            }),
          });
        }
        if (pathname === '/.well-known/station/v1/pairing/exchange') {
          expect(request.postData()).not.toContain(CREDENTIAL);
          exchangeRequests.push({
            body: request.postDataJSON() as Record<string, unknown>,
            cookie: headers.cookie,
          });
          // Bearer delivery only: no session cookie rides on this answer.
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              environmentId: ENVIRONMENT_ID,
              credential: CREDENTIAL,
              device: {
                id: 'device-clean-remote',
                name: 'Clean remote',
                kind: 'device',
                scope:
                  'orchestration:read orchestration:operate terminal:operate',
                createdAt: Date.now(),
                lastUsedAt: Date.now(),
                revokedAt: null,
              },
            }),
          });
        }
        if (pathname === '/api/system/status') {
          statusAuthorizations.push(authorization);
          return route.fulfill({
            status: authorized ? 200 : 401,
            contentType: 'application/json',
            body: JSON.stringify(
              authorized ? STATUS_READY : { error: 'authentication_required' },
            ),
          });
        }
        if (pathname === '/api/system/identity') {
          return route.fulfill({
            status: authorized ? 200 : 401,
            contentType: 'application/json',
            body: JSON.stringify(
              authorized
                ? {
                    environmentId: ENVIRONMENT_ID,
                    instanceId: 'remote-e2e-instance',
                    bootId: 'remote-e2e-boot',
                    sha: '1111111111111111111111111111111111111111',
                  }
                : { error: 'authentication_required' },
            ),
          });
        }
        if (pathname === '/api/plugins') {
          pluginAuthorizations.push(authorization);
          return route.fulfill({
            status: authorized ? 200 : 401,
            contentType: 'application/json',
            body: JSON.stringify(
              authorized
                ? { plugins: [] }
                : { error: 'authentication_required' },
            ),
          });
        }
        if (pathname === '/api/auth/status') {
          authAuthorizations.push(authorization);
          return route.fulfill({
            status: authorized ? 200 : 401,
            contentType: 'application/json',
            body: JSON.stringify(
              authorized
                ? {
                    status: 'valid',
                    provider: 'fixture',
                    expiresAt: null,
                    user: null,
                  }
                : { error: 'authentication_required' },
            ),
          });
        }
        // Every other protected read answers the device's own bearer or nothing:
        // there is no catch-all that says yes. What a bearer may read is modeled,
        // the authority observation explicitly, the rest by the shared shell
        // reads, and anything else is a fixture defect the audit names.
        if (!pathname.startsWith('/.well-known/') && !authorized) {
          return route.fulfill({
            status: 401,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'authentication_required' }),
          });
        }
        // What the opened Station's home reads of a paired receiver with
        // nothing installed or connected. The shapes are the ones
        // `connect-modal.spec.ts` declares for the same kind of receiver.
        if (request.method() === 'GET') {
          const answer = (data: unknown) =>
            route.fulfill({ json: { success: true, data } });
          if (pathname === '/acp/connections') return answer([]);
          if (pathname === '/acp/registry') return answer([]);
          if (
            pathname === '/acp/installation' ||
            /^\/acp\/registry\/[^/]+\/install-terminal$/.test(pathname)
          ) {
            return route.fulfill({
              status: 403,
              json: {
                success: false,
                code: 'operator_only',
                error: 'Complete this step from the Station operator’s device.',
              },
            });
          }
          if (pathname === '/api/setup-imports/sources')
            return answer([{ id: 'codex-prompts', available: false }]);
          if (pathname === '/config/app')
            return answer({
              defaultModel: '',
              invokeModel: '',
              structureModel: '',
              firstRun: { status: 'completed' },
            });
          if (pathname === '/integrations') return answer([]);
          if (pathname === '/notifications') return answer([]);
          // This fixture owns no event bus, so there is no live stream to give.
          if (pathname === '/events') return route.abort();
        }
        if (pathname === '/api/auth/authority') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'Cache-Control': 'no-store' },
            body: JSON.stringify(
              shellAuthorityObservation(ENVIRONMENT_ID, 'device-clean-remote'),
            ),
          });
        }
        if (
          await fulfillStationShellRead(route, {
            environmentId: ENVIRONMENT_ID,
          })
        )
          return;
        return rejectUnexpectedFixtureRequest(route);
      });

      await page.goto('/');

      // The connect screen's inline form: the Station's address and the code
      // from its computer. The old disclosure and address button are gone.
      const accessScreen = page.getByRole('region', {
        name: 'Station access required',
      });
      await expect(
        accessScreen.getByText('Other ways to connect', { exact: true }),
      ).toHaveCount(0);
      await expect(
        accessScreen.getByRole('button', { name: 'Enter Station address' }),
      ).toHaveCount(0);
      const addressField = accessScreen.getByRole('textbox', {
        name: 'Station address',
        exact: true,
      });
      const codeField = accessScreen.getByRole('textbox', {
        name: 'Pairing code',
        exact: true,
      });
      await expect(addressField).toBeVisible({ timeout: 15_000 });
      // The access gate must not probe protected routes before a credential is
      // established; pairing begins on the credential-free public surface.
      expect(statusAuthorizations).toEqual([]);
      expect(pluginAuthorizations).toEqual([]);
      await addressField.scrollIntoViewIfNeeded();
      // The 44px floor on a field is a touch rule (`pointer: coarse`), so it is
      // asserted where the page is a touch device. A desktop pointer is held to
      // what it is meant to have: a field that fits the page.
      const isTouch = fixture.name === 'phone';
      expect(
        await page.evaluate(() => matchMedia('(pointer: coarse)').matches),
      ).toBe(isTouch);
      for (const field of isTouch
        ? [addressField, codeField]
        : [addressField]) {
        const box = await field.boundingBox();
        if (isTouch)
          expect(box?.height, 'a touch field').toBeGreaterThanOrEqual(
            MIN_TOUCH_TARGET_PX,
          );
        expect(box?.x).toBeGreaterThanOrEqual(0);
        expect(box && box.x + box.width).toBeLessThanOrEqual(
          fixture.viewport.width,
        );
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(fixture.viewport.width);
      await addressField.fill(FIRST_ENDPOINT);
      await codeField.fill(PAIRING_CODE);
      // The device name appears once the Station has said it takes this page.
      await expect(accessScreen.getByText(/Found a Station/)).toBeVisible();
      await accessScreen.getByLabel('Name this device').fill('Clean remote');
      // The action every viewport presses is a target on each of them.
      const connect = accessScreen.getByRole('button', {
        name: 'Connect',
        exact: true,
      });
      await connect.scrollIntoViewIfNeeded();
      expect((await connect.boundingBox())?.height).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX,
      );
      await connect.click();
      // Nothing protected is read until the person opens the Station.
      await expect(
        page.getByRole('heading', { name: /^Connected to / }),
      ).toBeVisible({ timeout: 15_000 });
      expect(statusAuthorizations).toEqual([]);
      expect(pluginAuthorizations).toEqual([]);
      // The exchange: this address's page gets the credential in the response,
      // never as a cookie, and spends exactly this request with this proof.
      expect(exchangeRequests).toHaveLength(1);
      expect(exchangeRequests[0].body).toMatchObject({
        offerId: 'offer-clean-remote',
        requestId: 'request-clean-remote',
        proof: PAIRING_CODE,
      });
      expect(exchangeRequests[0].body).not.toHaveProperty('delivery');
      expect(exchangeRequests[0].cookie).toBeUndefined();
      expect(
        (await page.context().cookies()).filter((cookie) =>
          /station-device/.test(cookie.name),
        ),
      ).toEqual([]);
      // Nothing this page sent to the Station carried a cookie of any kind.
      expect(requestsWithCookies).toEqual([]);
      // The handshake that follows carries the device's own bearer.
      expect(handshakeAuthorizations).toContain(`Bearer ${CREDENTIAL}`);
      await page.getByRole('button', { name: 'Open Station' }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect
        .poll(() => statusAuthorizations.includes(`Bearer ${CREDENTIAL}`))
        .toBe(true);
      expect(
        authAuthorizations.every((value) => value === `Bearer ${CREDENTIAL}`),
      ).toBe(true);
      // Remote plugin bundles are intentionally not loaded into this host
      // webview: their code would execute beside native bridge credentials.
      // Authentication still applies to remote API calls such as status/auth.
      // Once the Station is open the registry may read the inventory (in
      // isolated mode, which loads no bundle), and when it does the read
      // carries this device's bearer and nothing else.
      expect(
        pluginAuthorizations.filter(
          (value) => value !== `Bearer ${CREDENTIAL}`,
        ),
      ).toEqual([]);
      await expect(
        page.getByRole('button', { name: 'Request access to Clean remote' }),
      ).toHaveCount(0);
      expect(page.url()).not.toContain(CREDENTIAL);
      await expect(page.locator('body')).not.toContainText(CREDENTIAL);
      expect(consoleMessages.join('\n')).not.toContain(CREDENTIAL);
      const persistedProfiles = await page.evaluate(() =>
        localStorage.getItem('station-connect-connections'),
      );
      expect(persistedProfiles).not.toContain(CREDENTIAL);
    });
  });

  test(`${fixture.name}: remote recovery remains authenticated and bound to stable identity`, async ({
    page,
  }) => {
    await page.setViewportSize(fixture.viewport);
    await page.addInitScript(() => {
      if (sessionStorage.getItem('station-e2e-storage-initialized')) return;
      localStorage.clear();
      // Past first run: the launcher is modal and its backdrop swallows clicks.
      localStorage.setItem('station:onboarding-setup-dismissed', '1');
      sessionStorage.setItem('station-e2e-storage-initialized', 'true');
    });
    await page.addInitScript(holdLateAnswer, {
      from: FIRST_ENDPOINT,
      until: SECOND_ENDPOINT,
    });

    const consoleMessages: string[] = [];
    const remoteStatusAuthorizations: Array<string | null> = [];
    const pluginAuthorizations: Array<string | null> = [];
    const remotePluginBundleRequests: string[] = [];
    const codingRepoAuthorizations: Array<string | null> = [];
    const unexpectedApi401s: string[] = [];
    let assertNoApi401 = false;
    page.on('console', (message) => consoleMessages.push(message.text()));
    page.on('response', (response) => {
      if (
        assertNoApi401 &&
        response.status() === 401 &&
        new URL(response.url()).pathname.startsWith('/api/')
      ) {
        unexpectedApi401s.push(response.url());
      }
    });

    await page.route('https://station-*.example.test/**', (route) =>
      route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'fixture route not found' }),
      }),
    );
    const receiverHandshake: PublicStationHandshake = {
      schemaVersion: 1,
      environmentId: ENVIRONMENT_ID,
      authentication: { scheme: 'bearer', protocolVersion: 1 },
      transports: { http: 1, sse: 1, websocket: 1 },
      compatibility: {
        serverVersion: '0.4.1',
        protocolVersion: 1,
        minClientProtocol: 1,
        capabilities: { remoteAuth: 1, devicePairing: 1, environmentProof: 1 },
      },
    };
    for (const endpoint of [FIRST_ENDPOINT, SECOND_ENDPOINT]) {
      await page.route(`${endpoint}/.well-known/station/v1`, (route) => {
        if (route.request().method() !== 'GET')
          return rejectUnexpectedFixtureRequest(route);
        expect(route.request().headers().authorization).toBeUndefined();
        return route.fulfill({ json: receiverHandshake });
      });
    }
    await page.route('**/.well-known/station/v1/proof', (route) => {
      expect(route.request().headers().authorization).toBeUndefined();
      expect(route.request().url()).not.toContain(CREDENTIAL);
      expect(route.request().postData()).not.toContain(CREDENTIAL);
      const body = route.request().postDataJSON() as {
        nonce: string;
        protocolVersion: 1;
      };
      const signature = createHmac(
        'sha256',
        Buffer.from(CREDENTIAL, 'base64url'),
      )
        .update(buildStationProofMessage(ENVIRONMENT_ID, body.nonce))
        .digest('base64url');
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          protocolVersion: 1,
          environmentId: ENVIRONMENT_ID,
          nonce: body.nonce,
          signature,
        }),
      });
    });
    await page.route('**/api/system/status', (route) => {
      const request = route.request();
      const isRemote = new URL(request.url()).hostname.endsWith(
        '.example.test',
      );
      if (isRemote) {
        const authorization = request.headers().authorization ?? null;
        remoteStatusAuthorizations.push(authorization);
        if (authorization !== `Bearer ${CREDENTIAL}`) {
          return route.fulfill({
            status: 401,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'authentication_required' }),
          });
        }
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(STATUS_READY),
      });
    });
    await page.route('**/api/system/identity', (route) => {
      const remote = new URL(route.request().url()).hostname.endsWith(
        '.example.test',
      );
      const authorization = route.request().headers().authorization ?? null;
      return route.fulfill({
        status: !remote || authorization === `Bearer ${CREDENTIAL}` ? 200 : 401,
        contentType: 'application/json',
        body: JSON.stringify(
          !remote || authorization === `Bearer ${CREDENTIAL}`
            ? {
                environmentId: remote ? ENVIRONMENT_ID : 'env-local-ui',
                instanceId: remote
                  ? 'remote-e2e-instance'
                  : 'local-ui-instance',
                bootId: remote ? 'remote-e2e-boot' : 'local-ui-boot',
                sha: '1111111111111111111111111111111111111111',
              }
            : { error: 'authentication_required' },
        ),
      });
    });
    await page.route('**/api/plugins', (route) => {
      const isRemote = new URL(route.request().url()).hostname.endsWith(
        '.example.test',
      );
      const authorization = route.request().headers().authorization ?? null;
      if (isRemote) pluginAuthorizations.push(authorization);
      const authorized = !isRemote || authorization === `Bearer ${CREDENTIAL}`;
      return route.fulfill({
        status: authorized ? 200 : 401,
        contentType: 'application/json',
        body: JSON.stringify(
          authorized ? { plugins: [] } : { error: 'authentication_required' },
        ),
      });
    });
    // Treat unexpected plugin asset requests as leaks into this webview.
    // The recovery status read has its own authenticated route below.
    await page.route('**/api/plugins/**', (route) => {
      const url = new URL(route.request().url());
      if (url.hostname.endsWith('.example.test'))
        remotePluginBundleRequests.push(url.pathname);
      return route.fulfill({ status: 404, body: '' });
    });
    await page.route(
      'https://station-*.example.test/api/plugins/safe-mode',
      async (route) => {
        const request = route.request();
        if (request.method() !== 'GET')
          return rejectUnexpectedFixtureRequest(route);
        if (request.headers().authorization !== `Bearer ${CREDENTIAL}`) {
          return route.fulfill({
            status: 401,
            json: { error: 'authentication_required' },
          });
        }
        if (!(await fulfillStationShellRead(route)))
          return rejectUnexpectedFixtureRequest(route);
      },
    );
    await page.route('**/api/coding/repos**', (route) => {
      const authorization = route.request().headers().authorization ?? null;
      codingRepoAuthorizations.push(authorization);
      return route.fulfill({
        status: authorization === `Bearer ${CREDENTIAL}` ? 200 : 401,
        contentType: 'application/json',
        body: JSON.stringify(
          authorization === `Bearer ${CREDENTIAL}`
            ? {
                success: true,
                data: {
                  workspace: '/fixture-workspace',
                  workspaceIsRepo: true,
                  repos: [],
                },
              }
            : { error: 'authentication_required' },
        ),
      });
    });

    await page.goto('/');
    await expect(page.locator('body')).toBeVisible();
    await expect(page.getByTestId('app-toolbar-connection')).toBeVisible();
    const activeBeforeSetup = await page.evaluate(() =>
      localStorage.getItem('station-connect-connections-active'),
    );
    expect(activeBeforeSetup).not.toBeNull();
    const controllerUrl = await page.evaluate((activeId) => {
      const profiles: SavedConnection[] = JSON.parse(
        localStorage.getItem('station-connect-connections') ?? '[]',
      );
      return profiles.find((profile) => profile.id === activeId)?.url;
    }, activeBeforeSetup);
    expect(controllerUrl).toBe(new URL(page.url()).origin);
    await openStationsDialog(page);
    const setupDialog = page.getByRole('dialog');
    await setupDialog
      .getByRole('button', { name: 'Connect a Station', exact: true })
      .click();
    await setupDialog
      .getByRole('textbox', { name: 'Station address', exact: true })
      .fill(FIRST_ENDPOINT);
    await setupDialog
      .getByRole('button', { name: 'Continue', exact: true })
      .click();
    await expect(
      setupDialog.getByText(ENVIRONMENT_ID, { exact: true }),
    ).toBeVisible();
    await expect(
      setupDialog.getByRole('checkbox', {
        name: `Use ${FIRST_ENDPOINT} from this device`,
        exact: true,
      }),
    ).toBeChecked();
    await expect(
      setupDialog.getByRole('checkbox', {
        name: new RegExp(`send work to ${FIRST_ENDPOINT}$`),
      }),
    ).not.toBeChecked();
    const accessRequestPosts: string[] = [];
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        new URL(request.url()).pathname.endsWith('/pairing/access-request')
      )
        accessRequestPosts.push(request.url());
    });
    await setupDialog
      .getByRole('button', { name: 'Request selected access', exact: true })
      .click();
    // A browser page on this address cannot send Request access to a Station
    // at another one. The step says so, points at the Station's own address,
    // and sends nothing.
    await expect(
      setupDialog.getByText('No code? Ask from the Station’s own address'),
    ).toBeVisible();
    await expect(
      setupDialog.getByRole('button', { name: 'Request access', exact: true }),
    ).toHaveCount(0);
    expect(accessRequestPosts).toEqual([]);
    expect(
      await page.evaluate(() =>
        localStorage.getItem('station-connect-connections-active'),
      ),
    ).toBe(activeBeforeSetup);
    await setupDialog
      .getByRole('button', { name: 'Done', exact: true })
      .click();
    // This keeper recovers a previously held credential, not a new receiver
    // grant, so the Station it recovers is saved on this device as it would be
    // by an earlier approval, then the page restarts.
    await page.evaluate((endpoint) => {
      const profiles = JSON.parse(
        localStorage.getItem('station-connect-connections') ?? '[]',
      ) as Array<Record<string, unknown>>;
      profiles.push({
        id: 'e2e-remote-first',
        name: endpoint,
        url: endpoint,
        credentialState: 'required',
      });
      localStorage.setItem(
        'station-connect-connections',
        JSON.stringify(profiles),
      );
    }, FIRST_ENDPOINT);
    await page.reload();
    await expect(page.getByTestId('app-toolbar-connection')).toBeVisible();
    await openStationsDialog(page);
    const connectionsCard = page.getByRole('dialog');
    await (await openConnectionActionsMenu(connectionsCard, FIRST_ENDPOINT))
      .getByRole('menuitem', { name: 'Check reachability', exact: true })
      .click();

    // archive#4512 (M4): the health probe against this freshly-added,
    // not-yet-credentialed connection gets a real 401
    // (`{error:'authentication_required'}` above), which
    // `classifyHttpFailureResponse` reads as `authentication-failed` —
    // the same reason a REJECTED credential produces. The Stations sheet
    // card now names that reason distinctly ("Credential required" was the
    // generic bucket for a connection that has never had a lastError at
    // all; this one has one), restoring the archive#3903 insight ("the address is
    // fine, this device isn't authorised there") the sheet used to carry
    // and this spec used to assert away.
    await expect(
      page.getByText("This device isn't authorised on this Station", {
        exact: true,
      }),
    ).toBeVisible();
    await expect
      .poll(() => remoteStatusAuthorizations.some((value) => value === null))
      .toBe(true);

    await (await openConnectionActionsMenu(connectionsCard, FIRST_ENDPOINT))
      .getByRole('menuitem', { name: 'Edit Station', exact: true })
      .click();
    await connectionsCard
      .getByPlaceholder('Name', { exact: true })
      .fill('Phone Station');
    const credentialInput = connectionsCard.getByLabel(
      'Station access credential',
    );
    await expect(credentialInput).toHaveAttribute('type', 'password');
    await credentialInput.fill(CREDENTIAL);
    const connectionSave = connectionsCard.getByRole('button', {
      name: 'Save',
      exact: true,
    });
    await expect(connectionSave).toBeEnabled();
    await connectionSave.click();
    await expect
      .poll(() =>
        page.evaluate(
          (credential) =>
            sessionStorage
              .getItem('station-connect-connections-credentials')
              ?.includes(credential) ?? false,
          CREDENTIAL,
        ),
      )
      .toBe(true);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            localStorage.getItem('station-connect-connections-credentials') ===
            null,
        ),
      )
      .toBe(true);
    // The read this check makes is the one the row's state answers to, so it
    // is waited for, and the row (not the page: the local Station's row sits
    // beside it) is where the credential state is read.
    const phoneStatusRead = page.waitForResponse(
      async (response) =>
        new URL(response.url()).pathname === '/api/system/status' &&
        new URL(response.url()).origin === FIRST_ENDPOINT &&
        (await response.request().allHeaders()).authorization ===
          `Bearer ${CREDENTIAL}`,
    );
    await (await openConnectionActionsMenu(connectionsCard, 'Phone Station'))
      .getByRole('menuitem', { name: 'Check reachability', exact: true })
      .click();
    expect((await phoneStatusRead).status()).toBe(200);
    await expect
      .poll(() => remoteStatusAuthorizations.includes(`Bearer ${CREDENTIAL}`))
      .toBe(true);
    const phoneStationRow = connectionsCard
      .locator('.station-connect-row')
      .filter({ hasText: 'Phone Station' });
    await expect(phoneStationRow).toHaveCount(1);
    await expect(
      phoneStationRow.getByText('Credential required', { exact: true }),
    ).toHaveCount(0);
    await expect(
      phoneStationRow.getByText(
        "This device isn't authorised on this Station",
        {
          exact: true,
        },
      ),
    ).toHaveCount(0);
    await connectionsCard
      .getByRole('button', {
        name: 'View details for Phone Station',
        exact: true,
      })
      .click();
    await connectionsCard
      .getByRole('button', { name: 'Switch to Phone Station', exact: true })
      .click();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const activeId = localStorage.getItem(
            'station-connect-connections-active',
          );
          const profiles = JSON.parse(
            localStorage.getItem('station-connect-connections') ?? '[]',
          ) as Array<{ id: string; name: string }>;
          return profiles.find((profile) => profile.id === activeId)?.name;
        }),
      )
      .toBe('Phone Station');
    assertNoApi401 = true;
    const codingReposStatus = await page.evaluate(async (endpoint) => {
      // The SDK barrel is published by the on-demand half of the shared-module
      // bridge (archive#883), and this Station has no plugins installed, so
      // nothing else would ever trigger that load. Awaiting the readiness
      // handle IS the contract for a page-level caller.
      await (window as any).__station_ai_shared_ready();
      const shared = (window as any).__station_ai_shared;
      const response = await shared[
        '@kontourai/station-sdk'
      ].authenticatedFetch(
        `${endpoint}/api/coding/repos?path=${encodeURIComponent('/fixture-workspace')}`,
      );
      return response.status;
    }, FIRST_ENDPOINT);
    expect(codingReposStatus).toBe(200);
    expect(codingRepoAuthorizations).toContain(`Bearer ${CREDENTIAL}`);
    // Once the remote Station is the active connection the registry DOES read
    // its plugin inventory — in isolated mode, which is the whole point:
    // `core/PluginRegistry.ts:179-197` takes the `remoteBrowserIsolation`
    // branch in a browser, skips the early return, and registers each plugin
    // through `registerIsolatedPlugin` instead of injecting its bundle. So the
    // claim this journey can make is not "no inventory read" (the two tests
    // above own that, for the pre-credential access gate) but the guarantee the
    // comment there actually names: no remote plugin CODE is fetched into this
    // webview, and no inventory read carries a credential other than this
    // host's own.
    expect(remotePluginBundleRequests).toEqual([]);
    expect(
      pluginAuthorizations.filter(
        (value) => value !== null && value !== `Bearer ${CREDENTIAL}`,
      ),
    ).toEqual([]);

    await (await openConnectionActionsMenu(connectionsCard, 'Phone Station'))
      .getByRole('menuitem', { name: 'Edit Station', exact: true })
      .click();
    await connectionsCard.getByPlaceholder(/192\.168/).fill(SECOND_ENDPOINT);
    await connectionsCard
      .getByRole('button', { name: 'Save', exact: true })
      .click();
    await (await openConnectionActionsMenu(connectionsCard, 'Phone Station'))
      .getByRole('menuitem', { name: 'Check reachability', exact: true })
      .click();
    // The regular check of the address in use is under way when the person
    // chooses the other one, and answers just after that.
    await page.evaluate(() => {
      window.lateAnswer!.holding = true;
      window.dispatchEvent(new Event('focus'));
    });
    await expect
      .poll(() => page.evaluate(() => window.lateAnswer!.held))
      .toBeGreaterThan(0);
    const checkedAtTheChosenOne = page.waitForResponse(
      `${SECOND_ENDPOINT}/api/system/identity`,
    );
    await connectionsCard
      .getByRole('button', { name: 'Verify and use endpoint' })
      .click();
    await expect
      .poll(() => page.evaluate(() => window.lateAnswer!.released))
      .toBeGreaterThan(0);
    // From here on the app checks the chosen address, not the earlier one.
    expect((await checkedAtTheChosenOne).status()).toBe(200);

    await expect
      .poll(() =>
        page.evaluate(
          ({ environmentId, endpoint }) => {
            const profiles = JSON.parse(
              localStorage.getItem('station-connect-connections') ?? '[]',
            ) as Array<{
              environmentId?: string;
              url?: string;
            }>;
            return (
              profiles.filter(
                (profile) => profile.environmentId === environmentId,
              ).length === 1 &&
              profiles.some((profile) => profile.url === endpoint)
            );
          },
          { environmentId: ENVIRONMENT_ID, endpoint: SECOND_ENDPOINT },
        ),
      )
      .toBe(true);

    const activeBeforeReload = await page.evaluate(() => {
      const activeId = localStorage.getItem(
        'station-connect-connections-active',
      );
      const profiles = JSON.parse(
        localStorage.getItem('station-connect-connections') ?? '[]',
      ) as Array<{ id: string; name: string }>;
      return profiles.find((profile) => profile.id === activeId)?.name;
    });
    expect(activeBeforeReload).toBe('Phone Station');

    await page.reload();
    const activeAfterReload = await page.evaluate(() => {
      const activeId = localStorage.getItem(
        'station-connect-connections-active',
      );
      const profiles = JSON.parse(
        localStorage.getItem('station-connect-connections') ?? '[]',
      ) as Array<{ id: string; name: string }>;
      return {
        activeId,
        names: profiles.map((profile) => `${profile.id}:${profile.name}`),
        activeName: profiles.find((profile) => profile.id === activeId)?.name,
      };
    });
    expect(activeAfterReload.activeName).toBe('Phone Station');
    await openConnections(page);
    await expect(
      connectionsCard.getByText('Phone Station', { exact: true }),
    ).toBeVisible();
    expect(page.url()).not.toContain(CREDENTIAL);
    await expect(page.locator('body')).not.toContainText(CREDENTIAL);
    expect(consoleMessages.join('\n')).not.toContain(CREDENTIAL);
    expect(unexpectedApi401s).toEqual([]);

    const serializedProfiles = await page.evaluate(() =>
      localStorage.getItem('station-connect-connections'),
    );
    expect(serializedProfiles).not.toContain(CREDENTIAL);

    if (fixture.name === 'phone') {
      // The per-row "More actions" trigger is the direct tap target; Edit /
      // Check reachability / Forget now live as menuitems inside the menu it
      // opens (ConnectionListPanel.tsx station#4512 review M6), so both the
      // trigger and the opened menu's items must clear the minimum.
      const triggers = page.locator('[aria-label^="More actions for "]');
      for (let index = 0; index < (await triggers.count()); index += 1) {
        const box = await triggers.nth(index).boundingBox();
        expect(box?.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect(box?.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      }
      const actionsMenu = await openConnectionActionsMenu(
        connectionsCard,
        'Phone Station',
      );
      const menuItems = actionsMenu.getByRole('menuitem');
      for (let index = 0; index < (await menuItems.count()); index += 1) {
        const box = await menuItems.nth(index).boundingBox();
        expect(box?.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect(box?.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      }
      await page.keyboard.press('Escape');
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    }
  });
}

test('local same-origin startup requires an explicit credential', async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error('Product suite requires a UI base URL');
  const context = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
  });
  try {
    await context.addInitScript(() => {
      localStorage.clear();
      sessionStorage.clear();
      // Past first run: the launcher is modal and its backdrop swallows clicks.
      localStorage.setItem('station:onboarding-setup-dismissed', '1');
    });
    const page = await context.newPage();
    const protectedBootstrapRequests: string[] = [];
    const protectedBootstrapPaths = new Set([
      '/api/auth/status',
      '/api/plugins',
      '/api/system/status',
      '/config/app',
    ]);
    const identityRequests: Array<{
      authorization: string | null;
      cookie: string | null;
    }> = [];
    const identityStatuses: number[] = [];
    page.on('request', (request) => {
      const pathname = new URL(request.url()).pathname;
      if (protectedBootstrapPaths.has(pathname)) {
        protectedBootstrapRequests.push(pathname);
      }
      if (pathname === '/api/system/identity') {
        identityRequests.push({
          authorization: request.headers().authorization ?? null,
          cookie: request.headers().cookie ?? null,
        });
      }
    });
    page.on('response', (response) => {
      if (new URL(response.url()).pathname === '/api/system/identity') {
        identityStatuses.push(response.status());
      }
    });

    await page.goto('/');
    await expect(
      page.getByRole('heading', { name: 'Connect to your Station' }),
    ).toBeVisible();
    expect(await context.cookies()).toEqual([]);
    expect(identityRequests).toEqual([{ authorization: null, cookie: null }]);
    expect(identityStatuses).toEqual([401]);
    expect(protectedBootstrapRequests).toEqual([]);
  } finally {
    await context.close();
  }
});
