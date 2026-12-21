import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { expect } from '@playwright/test';
import {
  UI_MIME_TYPES,
  UI_PROXY_BACKEND_PREFIXES,
  uiRequestHandler,
} from '../packages/cli/src/commands/lifecycle';
import { monitorBrowserHealth } from './helpers/browser-health';
import { E2E_STATION_COMPATIBILITY } from './helpers/current-station-contract';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { openStationsDialog } from './helpers/station-chrome';
import {
  fulfillStationShellRead,
  SHELL_FIXTURE_ENVIRONMENT_ID,
} from './helpers/station-shell-fixtures';

let uiServer: http.Server;
let upstream: http.Server;
let uiOrigin: string;

test.beforeAll(async () => {
  upstream = http.createServer((_req, res) => {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, '127.0.0.1', resolve),
  );
  const upstreamAddress = upstream.address();
  const upstreamPort =
    typeof upstreamAddress === 'object' && upstreamAddress
      ? upstreamAddress.port
      : 0;
  const handler = uiRequestHandler({
    http,
    crypto,
    fs,
    path,
    dir: process.env.STATION_E2E_UI_DIR || path.resolve('dist-ui'),
    mime: UI_MIME_TYPES,
    inject: '<script>window.__API_BASE__=window.location.origin</script>',
    upstreamPort,
    backendPrefixes: UI_PROXY_BACKEND_PREFIXES,
    internalApiToken: 'playwright-only-internal-token',
  });
  uiServer = http.createServer(handler);
  await new Promise<void>((resolve) =>
    uiServer.listen(0, '127.0.0.1', resolve),
  );
  const address = uiServer.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  uiOrigin = `http://127.0.0.1:${port}`;
});

test.afterAll(async () => {
  await Promise.all(
    [uiServer, upstream]
      .filter((server): server is http.Server => Boolean(server))
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
});

test('boots the built shell under CSP and opens its connection recovery UI', async ({
  page,
}) => {
  const browserHealth = await monitorBrowserHealth(page);
  await page.addInitScript((environmentId) => {
    window.localStorage.setItem(
      'station-connect-connections',
      JSON.stringify([
        {
          id: 'csp-local',
          name: 'CSP Station',
          url: window.location.origin,
          environmentId,
          lastConnected: Date.now(),
        },
      ]),
    );
    window.localStorage.setItem(
      'station-connect-connections-active',
      'csp-local',
    );
  }, SHELL_FIXTURE_ENVIRONMENT_ID);
  await page.route('**/.well-known/station/v1', (route) =>
    route.fulfill({
      json: {
        schemaVersion: 1,
        environmentId: SHELL_FIXTURE_ENVIRONMENT_ID,
        authentication: { scheme: 'bearer', protocolVersion: 1 },
        transports: { http: 1, sse: 1, websocket: 1 },
        compatibility: E2E_STATION_COMPATIBILITY,
        capabilities: {},
      },
    }),
  );
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    if (request.method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/system/identity') {
      return route.fulfill({
        json: {
          environmentId: SHELL_FIXTURE_ENVIRONMENT_ID,
          instanceId: 'csp-fixture',
          bootId: 'csp-fixture-boot',
          sha: '1111111111111111111111111111111111111111',
        },
      });
    }
    if (pathname === '/api/system/status') {
      await route.fulfill({
        json: {
          ready: true,
          acp: { connected: false, connections: [] },
          clis: {},
          prerequisites: [],
          providers: {
            configuredChatReady: true,
            configured: [],
            detected: { ollama: false, bedrock: false },
          },
        },
      });
      return;
    }
    if (pathname === '/api/projects') {
      await route.fulfill({
        json: {
          success: true,
          data: [
            {
              id: 'p-csp',
              slug: 'csp',
              name: 'CSP Project',
              type: 'coding',
            },
          ],
        },
      });
      return;
    }
    if (pathname === '/api/pairing/endpoint-suggestions') {
      return route.fulfill({
        json: { endpoints: [], source: 'tailscale-serve' },
      });
    }
    if (
      [
        '/api/environments/peers',
        '/api/environments/ssh',
        '/api/projects/csp/layouts',
      ].includes(pathname)
    ) {
      return route.fulfill({ json: { success: true, data: [] } });
    }
    if (await fulfillStationShellRead(route)) return;
    await rejectUnexpectedFixtureRequest(route);
  });
  await page.route('**/config/app', (route) =>
    route.fulfill({ json: { success: true, data: {} } }),
  );
  await page.route('**/notifications?**', (route) =>
    route.fulfill({ json: { success: true, data: [] } }),
  );
  await page.route('**/acp/connections', (route) =>
    route.fulfill({ json: { success: true, data: [] } }),
  );
  await page.route('**/events', (route) =>
    route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: 'data: {"event":"connected"}\n\n',
    }),
  );

  const response = await page.goto(uiOrigin);
  expect(response?.headers()['content-security-policy']).toContain(
    "script-src 'self' 'nonce-",
  );
  const connectionControl = page.getByTestId('app-toolbar-connection');
  await expect(connectionControl).toBeVisible({ timeout: 15_000 });
  // The chip shows the name once, beside a chevron.
  await expect(
    connectionControl.getByText('CSP Station').filter({ visible: true }),
  ).toBeVisible();
  await connectionControl.click();
  await expect(
    page.getByRole('menu', { name: 'Choose Station', exact: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await openStationsDialog(page);
  await expect(page.getByRole('heading', { name: 'Stations' })).toBeVisible();
  browserHealth.assertHealthy();
});
