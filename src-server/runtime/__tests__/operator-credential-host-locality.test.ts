import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type HttpBindings } from '@hono/node-server';
import {
  type DevicePairingCodeRequestResponse,
  type DevicePairingOffer,
  type PairedDevice,
  PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
} from '@kontourai/station-contracts';
import type { DevicePairingAttentionItem } from '@kontourai/station-contracts/attention';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { DEVICE_WITHOUT_HOST_SHELL } from '../../__test-utils__/owner-standing.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { createAttentionRoutes } from '../../routes/orchestration/attention.js';
import { reportOperatorCredentialUse } from '../../security/host-operator-credential.js';
import {
  isRuntimeRequestPrincipalCurrent,
  type RuntimeAuthenticatedRequestPrincipal,
  runtimeRequestPrincipalMayAccessHttpRoute,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../security/runtime-request-security.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import { MachineLoadSharing } from '../../services/peers/machine-load-sharing.js';
import { AttentionProjectionService } from '../../services/projects/attention-projection.js';
import { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
  INTERNAL_PROXY_CLIENT_FORWARDED_HEADER,
  INTERNAL_PROXY_FORWARDED_HOST_HEADER,
  INTERNAL_PROXY_PEER_HEADER,
} from '../../utils/internal-api-token.js';
import type { Logger } from '../../utils/logger.js';
import { configureRuntimeHttp } from '../bootstrap/runtime-http.js';
import {
  runtimeAttentionRouteOptions,
  runtimePairingDecisionFor,
} from '../routes/runtime-attention-route-options.js';
import {
  configureDevicePairingHostRoutes,
  configureDevicePairingPublicRoutes,
  type DeviceAccessAuditRecord,
  type OperatorCredentialUseRecord,
} from '../routes/runtime-routes.js';

/**
 * #2894 S1 (owner decision D2, observe first). The device-admin routes will
 * accept the raw operator credential only from this Station's host. Before
 * that refusal ships, each route records every operator-credential use with
 * its host position, and still allows it.
 *
 * Runs the real boundary: a real `EnvironmentSecurityService` (so the
 * local-grant read exception in `authorizeCredential` is the production one),
 * the real middleware, and the real pairing routes, wired as
 * `configureRuntimeRoutes` wires them.
 */
const ORIGIN = 'https://station.example.test';
const LOOPBACK = '127.0.0.1';
const REMOTE_PEER = '100.96.12.7';
const LOOPBACK_HOST = '127.0.0.1:3241';
const UI_BOOTSTRAP_TOKEN = 'launcher-ui-bootstrap-token';
const makeTempDir = trackTempDirs();

type TestBindings = HttpBindings & {
  incoming: HttpBindings['incoming'] & {
    socket: HttpBindings['incoming']['socket'] & { remoteAddress?: string };
  };
};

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

async function createHarness(
  observe: (record: OperatorCredentialUseRecord) => void = () => {},
) {
  const homeDir = makeTempDir('station-operator-host-');
  const security = new EnvironmentSecurityService({ homeDir });
  const { credential: operatorCredential } = await security.initialize();
  const secretPath = join(homeDir, 'runtime', 'local-grant.secret');
  const observed: OperatorCredentialUseRecord[] = [];
  const deviceAccessAudit: DeviceAccessAuditRecord[] = [];

  const machineLoadSharing = new MachineLoadSharing(join(homeDir, 'security'));
  const app = new Hono<{ Bindings: TestBindings }>();
  configureDevicePairingPublicRoutes(app as never, security.devicePairing, {
    machineLoadSharing,
    allowedOrigins: [ORIGIN],
    localGrant: { secretPath },
    uiBootstrapToken: UI_BOOTSTRAP_TOKEN,
  });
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
      resolveCredentialAuthority: (credential) =>
        security.verifyOperatorCredential(credential)
          ? 'operator-credential'
          : security.devicePairing.identifyDevice(credential)
            ? 'device-credential'
            : undefined,
      resolveCredentialDeviceId: (credential) =>
        security.devicePairing.identifyDevice(credential)?.id,
      resolveCredentialLocality: (credential) =>
        security.devicePairing.credentialLocality(credential),
      resolveCredentialMintKind: (credential) =>
        security.devicePairing.credentialMintKind(credential),
      resolveCredentialOwnerStanding: (credential) =>
        security.credentialHasOwnerStanding(credential),
      allowedOrigins: [ORIGIN],
    },
  });
  configureDevicePairingHostRoutes(app as never, security.devicePairing, {
    verifyOperatorCredential: (credential) =>
      security.verifyOperatorCredential(credential),
    isApprovalCurrent: (request) =>
      isRuntimeRequestPrincipalCurrent(request, security),
    mayDenyPairingRequest: (request, requestId) =>
      runtimeRequestPrincipalMayAccessHttpRoute(request, security, {
        method: 'DELETE',
        path: `/api/pairing/requests/${encodeURIComponent(requestId)}`,
      }),
    pairingDecisionFor: (request, pending) =>
      runtimePairingDecisionFor(request, pending, security),
    isRequestPrincipalCurrent: (request) =>
      isRuntimeRequestPrincipalCurrent(request, security),
    auditDeviceAccess: (record) => deviceAccessAudit.push(record),
    machineLoadSharing,
    observeOperatorCredentialUse: (record) => {
      observed.push(record);
      observe(record);
    },
  });

  /** One caller position: socket peer plus the headers that hop sets. */
  const call = (
    path: string,
    init: RequestInit,
    position: { peer: string; headers?: Record<string, string> },
  ) =>
    app.request(
      path,
      {
        ...init,
        headers: {
          ...(init.headers as Record<string, string> | undefined),
          ...position.headers,
        },
      },
      {
        incoming: { socket: { remoteAddress: position.peer } },
      } as TestBindings,
    );

  const bearer = (credential: string) => ({
    Authorization: `Bearer ${credential}`,
  });

  /**
   * `scope` omitted pairs the default grant, which carries a host shell,
   * so the device is one of the owner's own (owner-device standing). Pass
   * `DEVICE_WITHOUT_HOST_SHELL` for a device that holds no administration
   * standing.
   */
  async function pairDevice(name: string, scope?: string) {
    const host = { peer: LOOPBACK, headers: { host: LOOPBACK_HOST } };
    const offer = (await (
      await call(
        '/api/pairing/offers',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...bearer(operatorCredential),
          },
          body: JSON.stringify({
            endpoint: ORIGIN,
            ...(scope !== undefined ? { scope } : {}),
          }),
        },
        host,
      )
    ).json()) as DevicePairingOffer;
    const requested = await call(
      '/.well-known/station/v1/pairing/request',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceName: name,
          offerId: offer.offerId,
          proof: offer.challenge,
          showsMatchNumber: true,
        }),
      },
      { peer: REMOTE_PEER },
    );
    expect(requested.status, await requested.clone().text()).toBe(202);
    const pending =
      (await requested.json()) as DevicePairingCodeRequestResponse;
    const confirmed = await call(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...bearer(operatorCredential),
        },
        body: JSON.stringify({ matchNumber: pending.matchNumber }),
      },
      host,
    );
    expect(confirmed.status, await confirmed.clone().text()).toBe(200);
    const exchange = await call(
      '/.well-known/station/v1/pairing/exchange',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          offerId: offer.offerId,
          proof: offer.challenge,
          requestId: pending.requestId,
        }),
      },
      { peer: REMOTE_PEER },
    );
    expect(exchange.status).toBe(200);
    return (await exchange.json()) as {
      device: PairedDevice;
      credential: string;
    };
  }

  /**
   * The desktop app's exchange, byte for byte what
   * `station_local_self_provision` POSTs (`src-desktop/src/lib.rs`): the
   * per-boot secret over a direct loopback socket. The credential it returns
   * is what the native HTTP broker then attaches as the bearer for every
   * request the desktop panel makes.
   */
  async function desktopLocalGrant() {
    const response = await call(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          secret: readFileSync(secretPath, 'utf8').trim(),
          deviceName: 'This Mac',
          // The desktop mints and reuses a UUID per local profile.
          clientInstanceId: randomUUID(),
        }),
      },
      { peer: LOOPBACK, headers: { host: LOOPBACK_HOST } },
    );
    expect(response.status).toBe(200);
    const result = (await response.json()) as {
      device: PairedDevice;
      credential: string;
    };
    expect(security.devicePairing.credentialMintKind(result.credential)).toBe(
      'local-grant',
    );
    return result;
  }

  /**
   * The operator's own browser: the launcher link opened through Station's UI
   * proxy on this machine. Its credential is the host-issued browser session
   * (`ui-bootstrap` mint, home possession, holding `access:manage`).
   */
  async function hostBrowser() {
    const response = await call(
      PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({ token: UI_BOOTSTRAP_TOKEN }),
      },
      {
        peer: LOOPBACK,
        headers: {
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_PROXY_CALLER_HEADER]: 'remote',
          [INTERNAL_PROXY_PEER_HEADER]: LOOPBACK,
          [INTERNAL_PROXY_FORWARDED_HOST_HEADER]: '127.0.0.1:5274',
        },
      },
    );
    expect(response.status).toBe(200);
    const { device } = (await response.json()) as { device: PairedDevice };
    const credential = /station-device(?:-[a-f0-9]{16})?=([^;]+)/.exec(
      response.headers.get('set-cookie') ?? '',
    )?.[1];
    expect(credential).toEqual(expect.any(String));
    expect(security.devicePairing.credentialMintKind(credential!)).toBe(
      'ui-bootstrap',
    );
    return { device, credential: credential! };
  }

  /** A delegation record, as a peer Station's grant is stored. */
  function delegation(name: string) {
    const pairing = security.devicePairing;
    const offer = pairing.createOffer({
      endpoint: ORIGIN,
      scope: DEVICE_WITHOUT_HOST_SHELL,
      kind: 'delegation',
    });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: name,
      source: 'pairing-code',
      requesterPosition: 'off-box',
    });
    pairing.confirmRequest(
      pending.requestId,
      {
        kind: 'presented-credential',
      },
      undefined,
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    const granted = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    });
    expect(granted.device.kind).toBe('delegation');
    return granted;
  }

  return {
    app,
    security,
    homeDir,
    operatorCredential,
    observed,
    deviceAccessAudit,
    machineLoadSharing,
    call,
    bearer,
    pairDevice,
    desktopLocalGrant,
    hostBrowser,
    delegation,
  };
}

/** Caller positions, each the exact header set its real hop produces. */
const positions = {
  /** `station environment access ...` on the host (`openLocalOperatorChannel`). */
  hostCli: { peer: LOOPBACK, headers: { host: LOOPBACK_HOST } },
  /** A browser on this machine through Station's own UI proxy. */
  hostBrowserViaUiProxy: () => ({
    peer: LOOPBACK,
    headers: {
      host: LOOPBACK_HOST,
      [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
      [INTERNAL_PROXY_CALLER_HEADER]: 'remote',
      [INTERNAL_PROXY_PEER_HEADER]: LOOPBACK,
      [INTERNAL_PROXY_FORWARDED_HOST_HEADER]: 'localhost:3000',
    },
  }),
  /** A paired phone through the same UI proxy. */
  remoteBrowserViaUiProxy: () => ({
    peer: LOOPBACK,
    headers: {
      host: LOOPBACK_HOST,
      [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
      [INTERNAL_PROXY_CALLER_HEADER]: 'remote',
      [INTERNAL_PROXY_PEER_HEADER]: REMOTE_PEER,
      [INTERNAL_PROXY_FORWARDED_HOST_HEADER]: 'station.example.ts.net',
    },
  }),
  /** A tailnet or LAN peer dialling the API port directly. */
  remotePeer: {
    peer: REMOTE_PEER,
    headers: { host: 'station.example.ts.net:3241' },
  },
  /**
   * `tailscale serve` pointed straight at the API port, with no trusted
   * origin configured: loopback socket, no proxy headers, tailnet Host.
   */
  tailscaleServeDirect: {
    peer: LOOPBACK,
    headers: { host: 'station.example.ts.net' },
  },
  /** A direct loopback socket carrying a proxy token this host never issued. */
  forgedProxyToken: {
    peer: LOOPBACK,
    headers: {
      host: LOOPBACK_HOST,
      [INTERNAL_API_TOKEN_HEADER]: 'not-the-per-boot-token',
    },
  },
  /**
   * A remote client re-dialled onto loopback by a same-host forwarder that
   * keeps a loopback Host but adds its forwarding header (#2894 review).
   */
  forwardedFor: (name: string, value: string) => ({
    peer: LOOPBACK,
    headers: { host: LOOPBACK_HOST, [name]: value },
  }),
  /**
   * The UI proxy's client was itself a forwarder (for example Tailscale
   * Serve on the UI port, whose `tailscale-*` headers the proxy strips), and
   * the client chose a loopback Host: the proxy's marker decides.
   */
  remoteBehindUiProxyWithLoopbackHost: () => ({
    peer: LOOPBACK,
    headers: {
      host: LOOPBACK_HOST,
      [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
      [INTERNAL_PROXY_CALLER_HEADER]: 'remote',
      [INTERNAL_PROXY_PEER_HEADER]: LOOPBACK,
      [INTERNAL_PROXY_FORWARDED_HOST_HEADER]: 'localhost:3000',
      [INTERNAL_PROXY_CLIENT_FORWARDED_HEADER]: '1',
    },
  }),
};

describe('device-admin routes observe raw operator-credential position (#2894 S1)', () => {
  /**
   * The residual, pinned so nobody reads S1's position as authority: a
   * same-host forwarder that strips forwarding headers and keeps a loopback
   * Host is byte-identical to the host CLI. S1b must refuse on proof of a
   * host-only secret, never on this position.
   */
  test('a forwarder that strips forwarding headers is indistinguishable from the host CLI', async () => {
    const harness = await createHarness();
    const target = await harness.pairDevice('Phone');
    harness.observed.length = 0;
    const remoteRedialledByStrippingProxy = {
      peer: LOOPBACK,
      headers: { host: LOOPBACK_HOST },
    };

    const response = await harness.call(
      `/api/pairing/devices/${target.device.id}/scope`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...harness.bearer(harness.operatorCredential),
        },
        body: JSON.stringify({ scope: ['orchestration:read'] }),
      },
      remoteRedialledByStrippingProxy,
    );

    expect(response.status).toBe(200);
    expect(harness.observed.map(({ position }) => position)).toEqual([
      'host-direct',
    ]);
  });

  test('an observer that throws neither fails the request nor blocks the change', async () => {
    const harness = await createHarness(() => {
      throw new Error('telemetry sink down');
    });
    const target = await harness.pairDevice('Phone');

    const response = await harness.call(
      `/api/pairing/devices/${target.device.id}/scope`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...harness.bearer(harness.operatorCredential),
        },
        body: JSON.stringify({ scope: ['orchestration:read'] }),
      },
      positions.remotePeer,
    );

    expect(response.status).toBe(200);
    expect(
      harness.security.devicePairing.identifyDevice(target.credential)?.scope,
    ).toBe('orchestration:read');
    // The observer was reached, so the throw came from inside it.
    expect(harness.observed).toHaveLength(1);
  });

  test.each([
    ['the host CLI', 'host-direct', positions.hostCli, true],
    [
      'a host browser through the UI proxy',
      'host-ui-proxy',
      positions.hostBrowserViaUiProxy(),
      true,
    ],
    ['a remote peer', 'off-host', positions.remotePeer, false],
    [
      'a remote browser through the UI proxy',
      'off-host',
      positions.remoteBrowserViaUiProxy(),
      false,
    ],
    [
      'tailscale serve straight at the API',
      'off-host',
      positions.tailscaleServeDirect,
      false,
    ],
    ['a forged proxy token', 'off-host', positions.forgedProxyToken, false],
    [
      'a loopback re-dial carrying x-forwarded-for',
      'off-host',
      positions.forwardedFor('x-forwarded-for', REMOTE_PEER),
      false,
    ],
    [
      'a loopback re-dial carrying forwarded',
      'off-host',
      positions.forwardedFor('forwarded', `for=${REMOTE_PEER}`),
      false,
    ],
    [
      'a loopback re-dial carrying x-forwarded-host',
      'off-host',
      positions.forwardedFor('x-forwarded-host', 'station.example.ts.net'),
      false,
    ],
    [
      'a loopback re-dial carrying x-real-ip',
      'off-host',
      positions.forwardedFor('x-real-ip', REMOTE_PEER),
      false,
    ],
    [
      'a loopback re-dial carrying a tailscale header',
      'off-host',
      positions.forwardedFor('tailscale-user-login', 'someone@example.test'),
      false,
    ],
    [
      'a forwarder in front of the UI proxy with a loopback Host',
      'off-host',
      positions.remoteBehindUiProxyWithLoopbackHost(),
      false,
    ],
  ] as const)(
    '%s: the scope change applies and is recorded as %s',
    async (_label, expected, position, hostLocal) => {
      const harness = await createHarness();
      const target = await harness.pairDevice('Phone');
      harness.observed.length = 0;

      const response = await harness.call(
        `/api/pairing/devices/${target.device.id}/scope`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...harness.bearer(harness.operatorCredential),
          },
          body: JSON.stringify({ scope: ['orchestration:read'] }),
        },
        position,
      );

      // Observe, do not refuse: an off-host use still applies in S1.
      expect(response.status).toBe(200);
      expect(
        harness.security.devicePairing.identifyDevice(target.credential)?.scope,
      ).toBe('orchestration:read');
      expect(harness.observed).toEqual([
        {
          event: 'station.pairing.operator_credential_used',
          route: 'POST /api/pairing/devices/:deviceId/scope',
          position: expected,
          hostLocal,
          offHostUses: hostLocal ? 0 : 1,
          timestamp: expect.any(Number),
        },
      ]);
    },
  );

  test('every device-admin route records an off-host use, and the count accumulates', async () => {
    const harness = await createHarness();
    const target = await harness.pairDevice('Laptop');
    harness.observed.length = 0;
    const operator = harness.bearer(harness.operatorCredential);

    const list = await harness.call(
      '/api/pairing/devices',
      { headers: operator },
      positions.remotePeer,
    );
    expect(list.status).toBe(200);
    const revoke = await harness.call(
      `/api/pairing/devices/${target.device.id}`,
      { method: 'DELETE', headers: operator },
      positions.remotePeer,
    );
    expect(revoke.status).toBe(200);
    const remove = await harness.call(
      `/api/pairing/devices/${target.device.id}/record`,
      { method: 'DELETE', headers: operator },
      positions.remotePeer,
    );
    expect(remove.status).toBe(200);
    // A host use in between is recorded but does not advance the count.
    const hostList = await harness.call(
      '/api/pairing/devices',
      { headers: operator },
      positions.hostCli,
    );
    expect(hostList.status).toBe(200);

    expect(
      harness.observed.map(({ route, hostLocal, offHostUses }) => ({
        route,
        hostLocal,
        offHostUses,
      })),
    ).toEqual([
      { route: 'GET /api/pairing/devices', hostLocal: false, offHostUses: 1 },
      {
        route: 'DELETE /api/pairing/devices/:deviceId',
        hostLocal: false,
        offHostUses: 2,
      },
      {
        route: 'DELETE /api/pairing/devices/:deviceId/record',
        hostLocal: false,
        offHostUses: 3,
      },
      { route: 'GET /api/pairing/devices', hostLocal: true, offHostUses: 3 },
    ]);
  });

  /**
   * The draft's open question (section 1): which credential does the host
   * desktop app present to these routes? `station_local_self_provision`
   * stores the local-grant-minted DEVICE credential in the keychain, and the
   * native HTTP broker attaches the active profile's keychain credential as
   * the bearer on every request (`src-desktop/src/lib.rs`). The desktop
   * never reads the operator credential. That credential resolves to
   * `device-credential` authority, so today the desktop app can LIST
   * devices (the local-grant read exception in `authorizeCredential`) but
   * cannot change a scope, revoke, or remove a record. This pins that
   * truth, and that none of it is counted as an operator-credential use.
   */
  test('the desktop local-grant credential lists devices but cannot administer them, and is never an operator-credential use', async () => {
    const harness = await createHarness();
    const target = await harness.pairDevice('Tablet');
    const desktop = await harness.desktopLocalGrant();
    harness.observed.length = 0;
    const asDesktop = harness.bearer(desktop.credential);

    const list = await harness.call(
      '/api/pairing/devices',
      { headers: asDesktop },
      positions.hostCli,
    );
    expect(list.status).toBe(200);
    const scope = await harness.call(
      `/api/pairing/devices/${target.device.id}/scope`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...asDesktop },
        body: JSON.stringify({ scope: ['orchestration:read'] }),
      },
      positions.hostCli,
    );
    expect(scope.status).toBe(401);
    expect(await scope.json()).toEqual({ error: 'authentication_required' });
    const revoke = await harness.call(
      `/api/pairing/devices/${target.device.id}`,
      { method: 'DELETE', headers: asDesktop },
      positions.hostCli,
    );
    expect(revoke.status).toBe(401);
    expect(
      harness.security.devicePairing.identifyDevice(target.credential)?.scope,
    ).toBe(target.device.scope);
    expect(harness.observed).toEqual([]);
  });

  test.each([
    ['from the host', positions.hostCli],
    ['from a remote peer', positions.remotePeer],
  ] as const)(
    'a paired device without a host shell is refused on every device-admin route %s',
    async (_label, position) => {
      const harness = await createHarness();
      const target = await harness.pairDevice('Phone');
      const other = await harness.pairDevice(
        'Other phone',
        DEVICE_WITHOUT_HOST_SHELL,
      );
      harness.observed.length = 0;
      const asDevice = harness.bearer(other.credential);

      const answers = [
        await harness.call(
          '/api/pairing/devices',
          { headers: asDevice },
          position,
        ),
        await harness.call(
          `/api/pairing/devices/${target.device.id}/scope`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...asDevice },
            body: JSON.stringify({ scope: ['orchestration:read'] }),
          },
          position,
        ),
        await harness.call(
          `/api/pairing/devices/${target.device.id}`,
          { method: 'DELETE', headers: asDevice },
          position,
        ),
        await harness.call(
          `/api/pairing/devices/${target.device.id}/record`,
          { method: 'DELETE', headers: asDevice },
          position,
        ),
      ];
      // A recognized device credential refused admission on the pairing
      // family is 403, not 401 (the draft's NOT VERIFIED status question).
      expect(answers.map((answer) => answer.status)).toEqual([
        403, 403, 403, 403,
      ]);
      expect(
        harness.security.devicePairing.identifyDevice(target.credential)?.scope,
      ).toBe(target.device.scope);
      expect(harness.observed).toEqual([]);
    },
  );

  test("the owner's own device administers ordinary devices from a remote peer, as the host browser does (owner-device standing)", async () => {
    const harness = await createHarness();
    const target = await harness.pairDevice('Tablet');
    const owner = await harness.pairDevice('Laptop');
    harness.observed.length = 0;
    const asOwner = harness.bearer(owner.credential);

    const list = await harness.call(
      '/api/pairing/devices',
      { headers: asOwner },
      positions.remotePeer,
    );
    expect(list.status).toBe(200);
    const scope = await harness.call(
      `/api/pairing/devices/${target.device.id}/scope`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...asOwner },
        body: JSON.stringify({ scope: ['orchestration:read'] }),
      },
      positions.remotePeer,
    );
    expect(scope.status).toBe(200);
    expect(
      harness.security.devicePairing.identifyDevice(target.credential)?.scope,
    ).toBe('orchestration:read');
    // Narrowed to read-only, the tablet no longer holds the standing.
    expect(harness.security.credentialHasOwnerStanding(target.credential)).toBe(
      false,
    );
    // No raw operator credential was used anywhere.
    expect(harness.observed).toEqual([]);
  });
});

describe('reportOperatorCredentialUse, the production sink (#2894 S1)', () => {
  const record = (
    position: OperatorCredentialUseRecord['position'],
    hostLocal: boolean,
  ): OperatorCredentialUseRecord => ({
    event: 'station.pairing.operator_credential_used',
    route: 'POST /api/pairing/devices/:deviceId/scope',
    position,
    hostLocal,
    offHostUses: hostLocal ? 0 : 4,
    timestamp: 1_700_000_000_000,
  });

  test('counts every use by route and position, and warns only on an off-host use', () => {
    const add = vi.fn();
    const warn = vi.fn();
    const sinks = { counter: { add }, logger: { warn } };

    reportOperatorCredentialUse(record('host-direct', true), sinks);
    reportOperatorCredentialUse(record('host-ui-proxy', true), sinks);
    reportOperatorCredentialUse(record('off-host', false), sinks);

    expect(add.mock.calls).toEqual([
      [
        1,
        {
          route: 'POST /api/pairing/devices/:deviceId/scope',
          position: 'host-direct',
        },
      ],
      [
        1,
        {
          route: 'POST /api/pairing/devices/:deviceId/scope',
          position: 'host-ui-proxy',
        },
      ],
      [
        1,
        {
          route: 'POST /api/pairing/devices/:deviceId/scope',
          position: 'off-host',
        },
      ],
    ]);
    expect(warn.mock.calls).toEqual([
      [
        'Operator credential used off-host for device administration',
        record('off-host', false),
      ],
    ]);
  });
});

describe('explicit remote device administration', () => {
  test('a promoted device administers another device, and withdrawal takes effect on the next request', async () => {
    const h = await createHarness();
    // Inherited access:manage without a host shell is not owner standing, so
    // only the explicit promotion below grants administration.
    const admin = await h.pairDevice(
      'Admin laptop',
      `${DEVICE_WITHOUT_HOST_SHELL} access:manage`,
    );
    const target = await h.pairDevice('Phone');
    const json = (credential: string, scope: string[]) => ({
      method: 'POST',
      headers: { ...h.bearer(credential), 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope }),
    });
    const call = (path: string, init: RequestInit) =>
      h.call(path, init, positions.remotePeer);
    const scopePath = `/api/pairing/devices/${target.device.id}/scope`;
    // The real pairing flow gave this older-default device access:manage.
    expect(admin.device.scope).toContain('access:manage');
    expect(
      (
        await call(
          scopePath,
          json(admin.credential, [
            'orchestration:read',
            'approval:full-access',
          ]),
        )
      ).status,
    ).toBe(403);
    expect(
      h.security.devicePairing.identifyDevice(target.credential)?.scope,
    ).toBe(target.device.scope);
    const pairingPromotion = await call('/api/pairing/offers', {
      method: 'POST',
      headers: {
        ...h.bearer(h.operatorCredential),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        endpoint: ORIGIN,
        scope: 'orchestration:read access:devices',
      }),
    });
    expect(pairingPromotion.status).toBe(400);
    const adminScope = ['orchestration:read', 'access:devices'];
    const promotion = await call(
      `/api/pairing/devices/${admin.device.id}/scope`,
      json(h.operatorCredential, adminScope),
    );
    expect(promotion.status).toBe(200);
    const list = await call('/api/pairing/devices', {
      headers: h.bearer(admin.credential),
    });
    expect(list.status).toBe(200);
    const listed = (await list.json()) as { devices: PairedDevice[] };
    expect(listed.devices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: target.device.id }),
      ]),
    );
    const granted = await call(
      scopePath,
      json(admin.credential, ['orchestration:read', 'approval:full-access']),
    );
    expect(granted.status).toBe(200);
    expect(h.security.resolveGrantedScope(target.credential)).toBe(
      'orchestration:read approval:full-access',
    );
    expect(
      (
        await call(
          `/api/pairing/devices/${admin.device.id}/scope`,
          json(target.credential, [
            'orchestration:read',
            'approval:full-access',
          ]),
        )
      ).status,
    ).toBe(403);
    expect(h.deviceAccessAudit.at(-1)).toMatchObject({
      action: 'scope',
      actor: 'device-access',
      actorDeviceId: admin.device.id,
      deviceId: target.device.id,
      scope: 'orchestration:read approval:full-access',
    });
    // Administrative authority cannot propagate through its own grant.
    const delegated = await call(scopePath, json(admin.credential, adminScope));
    expect(delegated.status).toBe(403);
    expect(h.security.resolveGrantedScope(target.credential)).toBe(
      'orchestration:read approval:full-access',
    );
    const removedAdmin = await call(
      `/api/pairing/devices/${admin.device.id}/scope`,
      json(admin.credential, ['orchestration:read']),
    );
    expect(removedAdmin.status).toBe(403);
    // The grant admits only existing-device leaves, never other pairing authority.
    for (const path of [
      '/api/pairing/requests',
      '/api/pairing/people',
      '/api/pairing/operator-passkeys',
    ])
      expect(
        (await call(path, { headers: h.bearer(admin.credential) })).status,
      ).toBe(403);
    expect(
      (
        await call('/api/pairing/offers', {
          method: 'POST',
          headers: h.bearer(admin.credential),
          body: '{}',
        })
      ).status,
    ).toBe(403);
    const revoked = await call(`/api/pairing/devices/${target.device.id}`, {
      method: 'DELETE',
      headers: h.bearer(admin.credential),
    });
    expect(revoked.status).toBe(200);
    const revokedDevice = (await revoked.json()) as PairedDevice;
    expect(revokedDevice.revocation).toEqual({
      state: 'recorded',
      actor: 'device-access',
      reason: 'owner-request',
    });
    expect(h.security.verifyCredential(target.credential)).toBe(false);
    const reopened = new EnvironmentSecurityService({ homeDir: h.homeDir });
    await reopened.initialize();
    expect(
      reopened.devicePairing
        .listDevices()
        .find((device) => device.id === target.device.id)?.revocation,
    ).toMatchObject({ actor: 'device-access' });
    expect(h.deviceAccessAudit.at(-1)).toMatchObject({
      action: 'revoke',
      actorDeviceId: admin.device.id,
    });
    const removed = await call(
      `/api/pairing/devices/${target.device.id}/record`,
      { method: 'DELETE', headers: h.bearer(admin.credential) },
    );
    expect(removed.status).toBe(200);
    expect(
      h.security.devicePairing
        .listDevices()
        .some((device) => device.id === target.device.id),
    ).toBe(false);
    expect(h.deviceAccessAudit.at(-1)).toMatchObject({
      action: 'remove',
      actorDeviceId: admin.device.id,
    });
    const withdrawal = await call(
      `/api/pairing/devices/${admin.device.id}/scope`,
      json(h.operatorCredential, ['orchestration:read']),
    );
    expect(withdrawal.status).toBe(200);
    expect(
      (
        await call('/api/pairing/devices', {
          headers: h.bearer(admin.credential),
        })
      ).status,
    ).toBe(403);
    expect(JSON.stringify(h.deviceAccessAudit)).not.toContain(admin.credential);
  });

  test('naming a device is limited to the people who may change its access, and is recorded', async () => {
    const h = await createHarness();
    const admin = await h.pairDevice('Admin laptop');
    const target = await h.pairDevice('Phone');
    const bystander = await h.pairDevice(
      'Guest tablet',
      DEVICE_WITHOUT_HOST_SHELL,
    );
    h.security.devicePairing.setDeviceScope(
      admin.device.id,
      ['orchestration:read', 'access:devices'],
      { kind: 'presented-credential' },
    );
    const renameAs = (credential: string, deviceId: string, name: string) =>
      h.call(
        `/api/pairing/devices/${deviceId}/name`,
        {
          method: 'POST',
          headers: {
            ...h.bearer(credential),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ name }),
        },
        positions.remotePeer,
      );

    // A device with no administration grant is refused at the boundary.
    expect(
      (await renameAs(bystander.credential, target.device.id, 'Mine')).status,
    ).toBe(403);
    expect(
      h.security.devicePairing
        .listDevices()
        .find((device) => device.id === target.device.id)?.name,
    ).toBe('Phone');

    // A device explicitly granted access:devices may, and the record says who.
    const byAdmin = await renameAs(
      admin.credential,
      target.device.id,
      'Casey phone',
    );
    expect(byAdmin.status).toBe(200);
    expect(h.deviceAccessAudit.at(-1)).toMatchObject({
      action: 'rename',
      actor: 'device-access',
      actorDeviceId: admin.device.id,
      deviceId: target.device.id,
    });
    // The access it was renamed under did not move.
    expect(h.security.resolveGrantedScope(target.credential)).toBe(
      target.device.scope,
    );

    // The operator credential may too, and that use is observed like the rest.
    const byOperator = await renameAs(
      h.operatorCredential,
      target.device.id,
      'Casey iPhone',
    );
    expect(byOperator.status).toBe(200);
    expect(h.observed.at(-1)).toMatchObject({
      route: 'POST /api/pairing/devices/:deviceId/name',
    });
    expect(JSON.stringify(h.deviceAccessAudit)).not.toContain(admin.credential);
  });

  test('a host-issued browser keeps its standing through an edit of its base level, and the token is never added to another device', async () => {
    const h = await createHarness();
    const browser = await h.hostBrowser();
    const phone = await h.pairDevice('Phone', DEVICE_WITHOUT_HOST_SHELL);
    expect(browser.device.scope).toContain('access:manage');
    expect(
      h.security.devicePairing.isHostBrowserSessionCredential(
        browser.credential,
      ),
    ).toBe(true);
    const setScope = (deviceId: string, scope: string[]) =>
      h.call(
        `/api/pairing/devices/${deviceId}/scope`,
        {
          method: 'POST',
          headers: {
            ...h.bearer(h.operatorCredential),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ scope }),
        },
        positions.hostCli,
      );

    // The base level changes; what the editor never showed is carried across.
    const narrowed = await setScope(browser.device.id, [
      'orchestration:read',
      'access:manage',
    ]);
    expect(narrowed.status).toBe(200);
    expect(
      h.security.devicePairing.isHostBrowserSessionCredential(
        browser.credential,
      ),
      'the host browser lost its standing in the edit',
    ).toBe(true);

    // Granting it to a device that never held it stays refused.
    const added = await setScope(phone.device.id, [
      'orchestration:read',
      'access:manage',
    ]);
    expect(added.status).toBe(400);
    expect(await added.json()).toMatchObject({ error: 'scope_not_grantable' });
  });

  describe('renaming is limited to ordinary devices, whoever asks (#5774)', () => {
    /** An administrator admitted by nothing but an explicit access:devices grant. */
    async function explicitAdministrator(
      h: Awaited<ReturnType<typeof createHarness>>,
    ) {
      const admin = await h.pairDevice(
        'Admin laptop',
        DEVICE_WITHOUT_HOST_SHELL,
      );
      h.security.devicePairing.setDeviceScope(
        admin.device.id,
        ['orchestration:read', 'access:devices'],
        { kind: 'presented-credential' },
      );
      expect(
        h.security.credentialHasOwnerStanding(admin.credential),
        'the caller must hold no standing beyond the grant',
      ).toBe(false);
      expect(
        h.security.devicePairing.credentialMayManagePairing(admin.credential),
      ).toBe(false);
      return admin;
    }
    const renameAs = (
      h: Awaited<ReturnType<typeof createHarness>>,
      credential: string,
      deviceId: string,
      name: string,
    ) =>
      h.call(
        `/api/pairing/devices/${deviceId}/name`,
        {
          method: 'POST',
          headers: {
            ...h.bearer(credential),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ name }),
        },
        positions.remotePeer,
      );
    const nameOf = (
      h: Awaited<ReturnType<typeof createHarness>>,
      deviceId: string,
    ) =>
      h.security.devicePairing
        .listDevices()
        .find((device) => device.id === deviceId)?.name;

    test('an explicit administrator renames an ordinary device', async () => {
      const h = await createHarness();
      const admin = await explicitAdministrator(h);
      const target = await h.pairDevice('Tablet', DEVICE_WITHOUT_HOST_SHELL);

      const response = await renameAs(
        h,
        admin.credential,
        target.device.id,
        'Kitchen tablet',
      );

      expect(response.status).toBe(200);
      expect(nameOf(h, target.device.id)).toBe('Kitchen tablet');
    });

    test.each([
      ['a delegation record', 'delegation'],
      ['a host-issued browser', 'hostBrowser'],
      ["the operator's own desktop credential", 'desktopLocalGrant'],
    ] as const)(
      'an explicit administrator cannot rename %s',
      async (_label, make) => {
        const h = await createHarness();
        const admin = await explicitAdministrator(h);
        const target =
          make === 'delegation' ? h.delegation('Peer: box-b') : await h[make]();
        const before = nameOf(h, target.device.id);

        const response = await renameAs(
          h,
          admin.credential,
          target.device.id,
          'Relabelled',
        );

        expect(response.status).toBe(403);
        expect(nameOf(h, target.device.id)).toBe(before);
        expect(
          h.deviceAccessAudit.filter((r) => r.action === 'rename'),
        ).toEqual([]);
        // The operator's own approval is not limited by the target's standing.
        expect(
          (
            await renameAs(
              h,
              h.operatorCredential,
              target.device.id,
              'Named by the operator',
            )
          ).status,
        ).toBe(200);
      },
    );

    test('an explicit administrator cannot rename its own record', async () => {
      const h = await createHarness();
      const admin = await explicitAdministrator(h);

      const response = await renameAs(
        h,
        admin.credential,
        admin.device.id,
        'Renamed myself',
      );

      expect(response.status).toBe(403);
      expect(nameOf(h, admin.device.id)).toBe('Admin laptop');
    });

    test('a host-issued browser and an owner device are held to the same targets', async () => {
      const h = await createHarness();
      const browser = await h.hostBrowser();
      const owner = await h.pairDevice('Owner laptop');
      expect(h.security.credentialHasOwnerStanding(owner.credential)).toBe(
        true,
      );
      const peer = h.delegation('Peer: box-b');

      for (const [caller, targetId] of [
        [browser.credential, peer.device.id],
        [browser.credential, browser.device.id],
        [owner.credential, peer.device.id],
        [owner.credential, owner.device.id],
        [owner.credential, browser.device.id],
      ] as const) {
        const before = nameOf(h, targetId);
        expect((await renameAs(h, caller, targetId, 'Relabelled')).status).toBe(
          403,
        );
        expect(nameOf(h, targetId)).toBe(before);
      }
      const tablet = await h.pairDevice('Tablet', DEVICE_WITHOUT_HOST_SHELL);
      expect(
        (await renameAs(h, browser.credential, tablet.device.id, 'Hall tablet'))
          .status,
      ).toBe(200);
      expect(
        (await renameAs(h, owner.credential, tablet.device.id, 'Den tablet'))
          .status,
      ).toBe(200);
    });

    /**
     * The device list tells each reader, per device, whether Rename would go
     * through (`viewerCanRename`), so the page offers it only where the route
     * would take it. This holds the list to the route: for every caller and
     * every kind of target, the flag is true exactly when the rename that
     * follows is accepted. A rule changed on one side only fails here.
     */
    test('the list offers Rename exactly where the rename route accepts it, for every caller and target', async () => {
      const h = await createHarness();
      const admin = await explicitAdministrator(h);
      const browser = await h.hostBrowser();
      const owner = await h.pairDevice('Owner laptop');
      const desktop = await h.desktopLocalGrant();
      const peer = h.delegation('Peer: box-b');
      const tablet = await h.pairDevice('Tablet', DEVICE_WITHOUT_HOST_SHELL);
      const callers = {
        operator: { credential: h.operatorCredential, own: undefined },
        administrator: { credential: admin.credential, own: admin.device.id },
        hostBrowser: { credential: browser.credential, own: browser.device.id },
        ownerDevice: { credential: owner.credential, own: owner.device.id },
      };
      const targets = {
        ordinary: tablet.device.id,
        delegation: peer.device.id,
        hostBrowser: browser.device.id,
        desktopLocalGrant: desktop.device.id,
        itself: undefined,
      };
      const listFor = async (credential: string) => {
        const response = await h.call(
          '/api/pairing/devices',
          { headers: h.bearer(credential) },
          positions.remotePeer,
        );
        expect(response.status).toBe(200);
        return new Map(
          (
            (await response.json()) as {
              devices: { id: string; viewerCanRename?: boolean }[];
            }
          ).devices.map((device) => [device.id, device.viewerCanRename]),
        );
      };
      const seen = new Set<boolean>();
      let attempt = 0;
      for (const [who, caller] of Object.entries(callers)) {
        const flags = await listFor(caller.credential);
        for (const [what, id] of Object.entries(targets)) {
          const targetId = id ?? caller.own;
          // The operator has no record of its own to name.
          if (targetId === undefined) continue;
          attempt += 1;
          const offered = flags.get(targetId);
          const response = await renameAs(
            h,
            caller.credential,
            targetId,
            `Relabelled ${attempt}`,
          );
          expect(
            offered,
            `${who} renaming ${what}: the list said ${offered}, the route answered ${response.status}`,
          ).toBe(response.status === 200);
          seen.add(response.status === 200);
        }
      }
      // Both outcomes were exercised, so the equality above is not vacuous.
      expect([...seen].sort()).toEqual([false, true]);
    });
  });

  test('a bound administrator loses administration when their person is demoted to Member', async () => {
    const h = await createHarness();
    const pairing = h.security.devicePairing;
    const offer = pairing.createOffer({ endpoint: ORIGIN });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Person laptop',
      source: 'tailnet',
      requester: { provider: 'tailscale-serve', login: 'admin@example.test' },
      requesterPosition: 'off-box',
    });
    const person = humanPrincipal(
      'tailscale-serve',
      'admin@example.test',
      'Admin',
    );
    pairing.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      { principalId: person.id },
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    const admin = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    });
    await h.security.assignGroup(person.id, 'admin');
    pairing.setDeviceScope(
      admin.device.id,
      ['orchestration:read', 'access:devices'],
      { kind: 'presented-credential' },
    );
    expect(
      (
        await h.call(
          '/api/pairing/devices',
          { headers: h.bearer(admin.credential) },
          positions.remotePeer,
        )
      ).status,
    ).toBe(200);
    await h.security.assignGroup(person.id, 'member');
    expect(
      (
        await h.call(
          '/api/pairing/devices',
          { headers: h.bearer(admin.credential) },
          positions.remotePeer,
        )
      ).status,
    ).toBe(403);
    expect(pairing.identifyDevice(admin.credential)?.scope).toContain(
      'access:devices',
    );
    expect(h.security.resolveGrantedScope(admin.credential)).toBe(
      'orchestration:read',
    );
  });

  test('revocation while reading a scope request body prevents its commit', async () => {
    const h = await createHarness();
    const admin = await h.pairDevice('Admin laptop');
    const target = await h.pairDevice('Phone');
    h.security.devicePairing.setDeviceScope(
      admin.device.id,
      ['orchestration:read', 'access:devices'],
      { kind: 'presented-credential' },
    );
    let releaseBody!: () => void;
    let bodyRead!: () => void;
    const reading = new Promise<void>((resolve) => {
      bodyRead = resolve;
    });
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          bodyRead();
          return new Promise<void>((resolve) => {
            releaseBody = () => {
              controller.enqueue(
                new TextEncoder().encode(
                  '{"scope":["orchestration:read","approval:full-access"]}',
                ),
              );
              controller.close();
              resolve();
            };
          });
        },
      },
      { highWaterMark: 0 },
    );
    const pending = h.call(
      `/api/pairing/devices/${target.device.id}/scope`,
      {
        method: 'POST',
        headers: {
          ...h.bearer(admin.credential),
          'Content-Type': 'application/json',
        },
        body,
        duplex: 'half',
      } as RequestInit,
      positions.remotePeer,
    );
    await reading;
    try {
      h.security.devicePairing.revokeDevice(
        admin.device.id,
        'operator-credential',
      );
    } finally {
      releaseBody();
    }
    const response = await pending;
    expect(response.status).toBe(401);
    expect(h.security.resolveGrantedScope(target.credential)).toBe(
      target.device.scope,
    );
    expect(h.deviceAccessAudit).toEqual([]);
  });
});

/**
 * The Station page offers Approve and Deny from the attention read. That read
 * names, per request and per action, what the caller could do; these tests run
 * the same callers through the real approve and deny routes and require the
 * two to agree, so a button is shown only where its call succeeds (#5774).
 */
describe('the attention read agrees with the approve and deny routes', () => {
  type Harness = Awaited<ReturnType<typeof createHarness>>;
  type Caller = {
    credential: string;
    position: { peer: string; headers?: Record<string, string> };
  };
  const shapes = {
    ordinary: { kind: 'device', scope: DEVICE_WITHOUT_HOST_SHELL },
    withCommands: {
      kind: 'device',
      scope: `${DEVICE_WITHOUT_HOST_SHELL} coding:exec`,
    },
    delegation: { kind: 'delegation', scope: DEVICE_WITHOUT_HOST_SHELL },
    // A host shell gives the new device owner standing (RD-1).
    withHostShell: {
      kind: 'device',
      scope: `${DEVICE_WITHOUT_HOST_SHELL} terminal:operate`,
    },
    // More than the approver below holds, with no host shell or extras: a
    // device can't hand out what it doesn't hold.
    beyondApprover: {
      kind: 'device',
      scope: 'orchestration:read inference:invoke',
    },
  } as const;

  async function callers(h: Harness) {
    const browser = await h.hostBrowser();
    const owner = await h.pairDevice('Owner laptop');
    expect(h.security.credentialHasOwnerStanding(owner.credential)).toBe(true);
    const approver = await h.pairDevice('Approver', DEVICE_WITHOUT_HOST_SHELL);
    h.security.devicePairing.setDeviceScope(
      approver.device.id,
      ['orchestration:read', 'orchestration:operate', 'access:approve'],
      { kind: 'presented-credential' },
    );
    return {
      operator: {
        credential: h.operatorCredential,
        position: positions.hostCli,
      },
      hostBrowser: {
        credential: browser.credential,
        position: positions.hostBrowserViaUiProxy(),
      },
      ownerDevice: {
        credential: owner.credential,
        position: positions.remotePeer,
      },
      approver: {
        credential: approver.credential,
        position: positions.remotePeer,
      },
    } satisfies Record<string, Caller>;
  }

  function pending(h: Harness, shape: (typeof shapes)[keyof typeof shapes]) {
    const pairing = h.security.devicePairing;
    const offer = pairing.createOffer({
      endpoint: ORIGIN,
      scope: shape.scope,
      kind: shape.kind,
    });
    return pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Asking device',
      source: 'pairing-code',
      requesterPosition: 'off-box',
    });
  }

  /** What `GET /api/attention` offers `caller` for one pending request. */
  async function offered(h: Harness, caller: Caller, requestId: string) {
    const pairing = h.security.devicePairing;
    const projection = new AttentionProjectionService(
      { list: () => [] } as never,
      { listSessionReadModel: async () => [] } as never,
      { getRunConsole: async () => ({ gates: [] }) } as never,
      undefined,
      undefined,
      undefined,
      () => pairing,
    );
    // The principal the runtime sets from the credential the routes see.
    const principal: RuntimeAuthenticatedRequestPrincipal =
      h.security.verifyOperatorCredential(caller.credential)
        ? {
            kind: 'credential',
            credential: caller.credential,
            authority: 'operator-credential',
            source: 'bearer',
          }
        : {
            kind: 'credential',
            credential: caller.credential,
            authority: 'device-credential',
            deviceId: pairing.identifyDevice(caller.credential)!.id,
            deviceKind: 'device',
            source: 'bearer',
            ...(pairing.credentialLocality(caller.credential)
              ? { locality: 'home-possession' as const }
              : {}),
            ...(pairing.credentialHasOwnerStanding(caller.credential)
              ? { standing: 'owner-device' as const }
              : {}),
          };
    const app = new Hono();
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, principal);
      await next();
    });
    app.route(
      '/api/attention',
      createAttentionRoutes(
        projection,
        runtimeAttentionRouteOptions({
          readableProjectSlugs: async () => new Set(),
          isProjectMemberCaller: async () => false,
          readAuthorityForRequest: () =>
            sessionReadAuthorityFromRequest('default', undefined, undefined),
          resolvePrincipal: () => ({ id: LOCAL_OPERATOR_PRINCIPAL_ID }),
          security: h.security,
          stationControlDispatchScope: undefined,
        }),
      ),
    );
    const body = (await (
      await app.request('/api/attention', {
        headers: { [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken() },
      })
    ).json()) as { data: { items: DevicePairingAttentionItem[] } };
    const item = body.data.items.find(
      (entry): entry is DevicePairingAttentionItem =>
        entry.kind === 'device-pairing' && entry.source.requestId === requestId,
    );
    return {
      approve: item?.viewerCanApprove ?? false,
      deny: item?.viewerCanDeny ?? false,
      item,
    };
  }

  const expected = {
    operator: {
      ordinary: [true, true],
      withCommands: [true, true],
      delegation: [true, true],
      withHostShell: [true, true],
      beyondApprover: [true, true],
    },
    hostBrowser: {
      ordinary: [true, true],
      withCommands: [true, true],
      delegation: [false, false],
      withHostShell: [true, true],
      beyondApprover: [true, true],
    },
    ownerDevice: {
      ordinary: [true, true],
      withCommands: [true, true],
      delegation: [false, false],
      withHostShell: [true, true],
      beyondApprover: [true, true],
    },
    approver: {
      ordinary: [true, true],
      withCommands: [false, true],
      delegation: [true, true],
      withHostShell: [false, true],
      beyondApprover: [false, true],
    },
  } as const;

  test.each(
    Object.entries(expected).flatMap(([who, byShape]) =>
      Object.entries(byShape).map(([shape, flags]) => [who, shape, flags]),
    ) as [keyof typeof expected, keyof typeof shapes, [boolean, boolean]][],
  )(
    '%s asked about a %s request is offered what its call would do',
    async (who, shape, [approve, deny]) => {
      const h = await createHarness();
      const caller: Caller = (await callers(h))[who];
      const approvedRequest = pending(h, shapes[shape]);
      const { requestId: approveId, matchNumber } = approvedRequest;
      const { requestId: denyId } = pending(h, shapes[shape]);

      const shown = await offered(h, caller, approveId);
      expect(shown.approve).toBe(approve);
      // Sharing this machine's load is the owner's choice, not every approver's.
      expect(shown.item?.offersLoadSharing).toBe(
        who === 'operator' && shape === 'delegation' ? true : undefined,
      );
      expect((await offered(h, caller, denyId)).deny).toBe(deny);
      // Whose and what it asks for goes to a viewer who can act on it, and
      // to nobody else.
      if (approve || deny)
        expect(shown.item).toMatchObject({
          deviceName: 'Asking device',
          // A delegation's scope travels in its own field, never in the one an
          // older client lets the approver edit.
          ...(shapes[shape].kind === 'delegation'
            ? { delegationScope: shapes[shape].scope }
            : { requestedScope: shapes[shape].scope }),
          requestKind: shapes[shape].kind,
          viewerCanDecide: true,
        });
      else
        expect(shown.item).toMatchObject({
          deviceName: 'A device',
          viewerCanDecide: false,
        });

      const confirmed = await h.call(
        `/api/pairing/requests/${approveId}/confirm`,
        {
          method: 'POST',
          headers: {
            ...h.bearer(caller.credential),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ matchNumber }),
        },
        caller.position,
      );
      const denied = await h.call(
        `/api/pairing/requests/${denyId}`,
        { method: 'DELETE', headers: h.bearer(caller.credential) },
        caller.position,
      );
      expect(
        confirmed.status === 200,
        `confirm answered ${confirmed.status}: ${await confirmed.clone().text()}`,
      ).toBe(approve);
      expect(
        denied.status === 200,
        `deny answered ${denied.status}: ${await denied.clone().text()}`,
      ).toBe(deny);
      if (!approve) expect(confirmed.status).toBe(403);
      if (!deny) expect(denied.status).toBe(403);
    },
  );
});

describe('sharing this machine’s load with a connected Station (#6919)', () => {
  type Harness = Awaited<ReturnType<typeof createHarness>>;

  function ask(h: Harness, kind: 'device' | 'delegation' = 'delegation') {
    const pairing = h.security.devicePairing;
    const offer = pairing.createOffer({
      endpoint: ORIGIN,
      scope: DEVICE_WITHOUT_HOST_SHELL,
      kind,
    });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Studio',
      source: 'pairing-code',
      requesterPosition: 'off-box',
    });
    return { offer, pending };
  }

  const approve = (
    h: Harness,
    { pending }: ReturnType<typeof ask>,
    body: Record<string, unknown>,
    credential = h.operatorCredential,
  ) =>
    h.call(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...h.bearer(credential),
        },
        body: JSON.stringify({ matchNumber: pending.matchNumber, ...body }),
      },
      positions.hostCli,
    );

  async function collect(h: Harness, asked: ReturnType<typeof ask>) {
    const response = await h.call(
      '/.well-known/station/v1/pairing/exchange',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          offerId: asked.offer.offerId,
          proof: asked.offer.challenge,
          requestId: asked.pending.requestId,
        }),
      },
      { peer: REMOTE_PEER },
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { device: PairedDevice }).device;
  }

  const share = (
    h: Harness,
    deviceId: string,
    shared: unknown,
    credential = h.operatorCredential,
  ) =>
    h.call(
      `/api/pairing/devices/${deviceId}/machine-load`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...h.bearer(credential),
        },
        body: JSON.stringify({ shared }),
      },
      positions.hostCli,
    );

  test('an approval that asks for it shares, and one that never mentions it does not', async () => {
    const h = await createHarness();
    const chosen = ask(h);
    expect((await approve(h, chosen, { shareMachineLoad: true })).status).toBe(
      200,
    );
    expect(h.machineLoadSharing.isShared((await collect(h, chosen)).id)).toBe(
      true,
    );
    const older = ask(h);
    expect((await approve(h, older, {})).status).toBe(200);
    expect(h.machineLoadSharing.isShared((await collect(h, older)).id)).toBe(
      false,
    );
  });

  test('only the owner may choose it, and only for a connecting Station', async () => {
    const h = await createHarness();
    const approver = await h.pairDevice('Approver', DEVICE_WITHOUT_HOST_SHELL);
    h.security.devicePairing.setDeviceScope(
      approver.device.id,
      ['orchestration:read', 'orchestration:operate', 'access:approve'],
      { kind: 'presented-credential' },
    );
    const asked = ask(h);
    expect(
      (await approve(h, asked, { shareMachineLoad: true }, approver.credential))
        .status,
    ).toBe(403);
    // Refused outright: the request is still waiting for someone who may.
    expect(
      h.security.devicePairing
        .listRequests()
        .find((entry) => entry.requestId === asked.pending.requestId)?.status,
    ).toBe('pending');
    expect(
      (await approve(h, ask(h, 'device'), { shareMachineLoad: true })).status,
    ).toBe(403);
  });

  test('the owner turns it on and off for an existing connection, and the change is recorded', async () => {
    const h = await createHarness();
    const { device } = h.delegation('Studio');
    const listed = async () =>
      (
        (await (
          await h.call(
            '/api/pairing/devices',
            { headers: h.bearer(h.operatorCredential) },
            positions.hostCli,
          )
        ).json()) as { devices: PairedDevice[] }
      ).devices.find((entry) => entry.id === device.id)?.sharesMachineLoad;
    expect(await listed()).toBe(false);
    expect((await share(h, device.id, 'yes')).status).toBe(400);
    expect((await share(h, device.id, true)).status).toBe(200);
    expect(await listed()).toBe(true);
    expect(h.deviceAccessAudit.at(-1)).toMatchObject({
      action: 'share-load',
      deviceId: device.id,
    });
    expect((await share(h, device.id, false)).status).toBe(200);
    expect(await listed()).toBe(false);
    expect(h.deviceAccessAudit.at(-1)).toMatchObject({
      action: 'stop-sharing-load',
    });
  });

  test('the owner may do it from their own browser, and nobody else may', async () => {
    const h = await createHarness();
    const { device, credential } = h.delegation('Studio');
    const browser = await h.hostBrowser();
    const viewerCanShare = async (as: string) =>
      (
        (await (
          await h.call(
            '/api/pairing/devices',
            { headers: h.bearer(as) },
            positions.hostBrowserViaUiProxy(),
          )
        ).json()) as { devices: PairedDevice[] }
      ).devices.find((entry) => entry.id === device.id)?.viewerCanShareLoad;
    expect(await viewerCanShare(browser.credential)).toBe(true);
    expect((await share(h, device.id, true, browser.credential)).status).toBe(
      200,
    );

    // Managing devices for the owner is not being the owner.
    const admin = await h.pairDevice('Admin', DEVICE_WITHOUT_HOST_SHELL);
    h.security.devicePairing.setDeviceScope(
      admin.device.id,
      ['orchestration:read', 'orchestration:operate', 'access:devices'],
      { kind: 'presented-credential' },
    );
    expect(await viewerCanShare(admin.credential)).toBe(false);
    for (const other of [admin.credential, credential])
      expect((await share(h, device.id, false, other)).status).toBe(403);
    expect(h.machineLoadSharing.isShared(device.id)).toBe(true);
  });

  test('only a live connected Station has the choice', async () => {
    const h = await createHarness();
    const phone = await h.pairDevice('Phone', DEVICE_WITHOUT_HOST_SHELL);
    expect((await share(h, phone.device.id, true)).status).toBe(404);
    const { device } = h.delegation('Studio');
    h.security.devicePairing.revokeDevice(device.id, 'operator-credential');
    const refused = await share(h, device.id, true);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: 'device_revoked' });
    expect(h.machineLoadSharing.isShared(device.id)).toBe(false);
  });
});
