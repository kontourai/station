// @vitest-environment node
/**
 * #6048: a peer on the Wi-Fi listener never becomes this Station's local
 * operator. The real pairing routes and authentication middleware are served
 * by the real API server provider on a loopback-only listener with a Wi-Fi
 * listener beside it, and each credential that needs this computer is
 * presented over real sockets: from loopback it works, from this computer's
 * private address (what a phone on the same Wi-Fi presents) it is refused.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
} from '@kontourai/station-contracts';
import type { ServerProviderDeps } from '@voltagent/core';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  LanListeners,
  privateLanInterfaces,
} from '../../services/connections/lan-listener.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
  INTERNAL_PROXY_FORWARDED_HOST_HEADER,
  INTERNAL_PROXY_PEER_HEADER,
} from '../../utils/internal-api-token.js';
import type { Logger } from '../../utils/logger.js';
import { configureRuntimeHttp } from '../bootstrap/runtime-http.js';
import { DIRECT_LISTENER_LINK } from '../bootstrap/supervisor-link.js';
import { stationHonoServer } from '../frameworks/voltagent-hono-runtime.js';
import { configureDevicePairingPublicRoutes } from '../routes/runtime-routes.js';

const ORIGIN = 'https://station.example.test';
const UI_BOOTSTRAP_TOKEN = 'launcher-ui-bootstrap-token';
const makeTempDir = trackTempDirs();
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const logger: Logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn(),
  fatal: vi.fn(),
  child: vi.fn().mockReturnThis(),
  setLevel: vi.fn(),
  getLevel: vi.fn(() => 'info' as const),
};

async function startStation() {
  const address = privateLanInterfaces()[0]?.address;
  expect(
    address,
    'a private IPv4 interface is required for this bind proof',
  ).toBeDefined();
  const homeDir = makeTempDir('station-lan-listener-locality-');
  const security = new EnvironmentSecurityService({ homeDir });
  await security.initialize();
  const secretPath = join(homeDir, 'runtime', 'local-grant.secret');
  const lan = new LanListeners({
    network: async () => ({
      kind: 'usable',
      network: {
        interface: 'en0',
        address: address as string,
        subnet: '192.168.0.0/16',
        gateway: '192.168.0.1',
        gatewayMac: '04:42:1a:91:79:90',
      },
    }),
  });
  lan.setPreview(() => true);
  await lan.configure({ lanListenerEnabled: true });
  await lan.recordNetwork();
  const provider = stationHonoServer(
    {
      port: 0,
      hostname: '127.0.0.1',
      enableWebSocket: false,
      configureFullApp: ({ app }) => {
        configureDevicePairingPublicRoutes(
          app as never,
          security.devicePairing,
          {
            allowedOrigins: [ORIGIN],
            localGrant: { secretPath },
            uiBootstrapToken: UI_BOOTSTRAP_TOKEN,
          },
        );
        configureRuntimeHttp({
          app: app as never,
          logger,
          eventBus: { emit: vi.fn() } as unknown as EventBus,
          security: {
            verifyCredential: (credential, request) =>
              request
                ? security.authorizeCredential(credential, request)
                : security.verifyCredential(credential),
            recognizeCredential: (credential) =>
              security.verifyCredential(credential),
            resolveGrantedScope: (credential) =>
              security.resolveGrantedScope(credential),
            allowedOrigins: [ORIGIN],
          },
        });
      },
    } as Parameters<typeof stationHonoServer>[0],
    () => DIRECT_LISTENER_LINK,
    undefined,
    lan,
  )({} as ServerProviderDeps);
  cleanups.push(() => provider.stop());
  const { port } = await provider.start();
  expect(lan.servers().has(address as string)).toBe(true);
  expect(lan.port()).toBe(port);
  return {
    security,
    loopback: `http://127.0.0.1:${port}`,
    wifi: `http://${address}:${port}`,
    secret: () => readFileSync(secretPath, 'utf8').trim(),
  };
}

describe('#6048 Wi-Fi listener locality', () => {
  test('the desktop local grant needs a loopback socket: refused from the Wi-Fi address', async () => {
    const station = await startStation();
    const grant = (base: string) =>
      fetch(`${base}${PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          secret: station.secret(),
          deviceName: 'This Mac',
          clientInstanceId: randomUUID(),
        }),
      });

    // The same route answers on the Wi-Fi listener, and refuses.
    const fromWifi = await grant(station.wifi);
    const fromWifiBody = await fromWifi.text();
    expect(fromWifi.status, fromWifiBody).toBe(403);
    expect(JSON.parse(fromWifiBody)).toEqual({
      error: 'local_grant_forbidden',
    });

    const fromLoopback = await grant(station.loopback);
    const fromLoopbackBody = await fromLoopback.text();
    expect(fromLoopback.status, fromLoopbackBody).toBe(200);
    expect(JSON.parse(fromLoopbackBody)).toMatchObject({
      credential: expect.any(String),
    });
  });

  test('a browser signing in from the Wi-Fi address gets no home possession, even carrying the per-boot proxy attestation', async () => {
    // What Station's own UI proxy sends for the operator's browser, with
    // the real per-boot token: only a loopback socket may carry it.
    const bootstrap = (base: string) =>
      fetch(`${base}${PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_PROXY_CALLER_HEADER]: 'remote',
          [INTERNAL_PROXY_PEER_HEADER]: '127.0.0.1',
          [INTERNAL_PROXY_FORWARDED_HOST_HEADER]: '127.0.0.1:5274',
        },
        body: JSON.stringify({ token: UI_BOOTSTRAP_TOKEN }),
      });
    const credentialOf = async (response: Response) => {
      expect(response.status, await response.clone().text()).toBe(200);
      const credential = /station-device(?:-[a-f0-9]{16})?=([^;]+)/.exec(
        response.headers.get('set-cookie') ?? '',
      )?.[1];
      expect(credential).toEqual(expect.any(String));
      return credential as string;
    };

    // Each from a fresh Station, so neither sign-in sees the other's device.
    const wifiStation = await startStation();
    const fromWifi = await credentialOf(await bootstrap(wifiStation.wifi));
    expect(
      wifiStation.security.devicePairing.credentialLocality(fromWifi),
    ).toBeUndefined();

    const loopbackStation = await startStation();
    const fromLoopback = await credentialOf(
      await bootstrap(loopbackStation.loopback),
    );
    expect(
      loopbackStation.security.devicePairing.credentialLocality(fromLoopback),
    ).toBe('home-possession');
  });
});
