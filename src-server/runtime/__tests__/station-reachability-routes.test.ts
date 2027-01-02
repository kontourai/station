/**
 * #6048 slice 3: the reachability routes through the real pairing host
 * routes and HTTP boundary — who may make this Station reachable on the
 * tailnet, the Feature Preview gate, the managed-policy refusal, and that a
 * refused request never runs Tailscale.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { HttpBindings } from '@hono/node-server';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  type DevicePairingCodeRequestResponse,
  type DevicePairingOffer,
  PAIRING_SCOPE_ORCHESTRATION_READ,
  PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
  PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
} from '@kontourai/station-contracts';
import {
  STATION_ENDPOINT_CHECK_PATH,
  STATION_REACHABILITY_PATH,
  STATION_TAILNET_PUBLISH_PATH,
  STATION_TAILNET_UNPUBLISH_PATH,
} from '@kontourai/station-contracts/station-routes';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  runtimeRequestPrincipalMayAccessHttpRoute,
} from '../../security/runtime-request-security.js';
import type {
  StationEndpointProbe,
  TailscaleRunResult,
} from '../../services/connections/tailscale-serve-exposure.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import { invitationRoutes } from '../../services/identity/account-sharing-origins.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import { DevicePairingService } from '../../services/ssh/device-pairing-service.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
  INTERNAL_PROXY_FORWARDED_HOST_HEADER,
  INTERNAL_PROXY_PEER_HEADER,
} from '../../utils/internal-api-token.js';
import type { Logger } from '../../utils/logger.js';
import { configureRuntimeHttp } from '../bootstrap/runtime-http.js';
import {
  configureDevicePairingHostRoutes,
  configureDevicePairingPublicRoutes,
  isRuntimeRequestPrincipalCurrent,
} from '../routes/runtime-routes.js';

const MASTER_CREDENTIAL = 'master-credential';

const ENVIRONMENT_ID = '22222222-2222-4222-8222-222222222222';
const REMOTE_PEER = '198.51.100.42';
const API_PORT = 3481;
const HOST = 'studio.example.ts.net';
const BOOTSTRAP_TOKEN = 'reachability-launcher-token';

/** The operator's real `tailscale status --json`, trimmed to what is read. */
const STATUS_JSON = JSON.stringify({
  BackendState: 'Running',
  Self: { DNSName: `${HOST}.`, Online: true },
  CurrentTailnet: {
    MagicDNSEnabled: true,
    MagicDNSSuffix: 'example.ts.net',
  },
  CertDomains: [HOST],
});
/** The operator's real `tailscale serve status --json`: two other apps. */
const SERVE_JSON = JSON.stringify({
  TCP: { '443': { HTTPS: true }, '8443': { HTTPS: true } },
  Web: {
    [`${HOST}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3773' } } },
    [`${HOST}:8443`]: {
      Handlers: { '/': { Proxy: 'http://127.0.0.1:38141' } },
    },
  },
});

type TestBindings = HttpBindings & {
  incoming: HttpBindings['incoming'] & {
    socket: HttpBindings['incoming']['socket'] & { remoteAddress?: string };
  };
};

const makeTempDir = trackTempDirs();

function preview(enabled: () => boolean): FeaturePreviewSelector {
  return {
    select: ({ enabled: on, disabled: off }) => (enabled() ? on() : off()),
  } as FeaturePreviewSelector;
}

function fakeTailscale(options: { offFails?: boolean; status?: string } = {}) {
  let serveJson = SERVE_JSON;
  const calls: string[][] = [];
  const runner = vi.fn(
    async (args: readonly string[]): Promise<TailscaleRunResult> => {
      calls.push([...args]);
      const ok = (stdout = '') => ({ stdout, stderr: '', exitCode: 0 });
      if (args[0] === 'status') return ok(options.status ?? STATUS_JSON);
      if (args[0] === 'serve' && args[1] === 'status') return ok(serveJson);
      if (args[0] === 'serve' && args[1] === '--bg') {
        const port = args[2]!.replace('--https=', '');
        const parsed = JSON.parse(serveJson);
        parsed.TCP[port] = { HTTPS: true };
        parsed.Web[`${HOST}:${port}`] = {
          Handlers: { '/': { Proxy: args[3] } },
        };
        serveJson = JSON.stringify(parsed);
        return ok();
      }
      if (args[0] === 'serve' && args[2] === 'off') {
        if (options.offFails)
          return { stdout: '', stderr: 'busy', exitCode: 1 };
        const port = args[1]!.replace('--https=', '');
        const parsed = JSON.parse(serveJson);
        delete parsed.TCP[port];
        delete parsed.Web[`${HOST}:${port}`];
        serveJson = JSON.stringify(parsed);
        return ok();
      }
      return { stdout: '', stderr: 'unexpected', exitCode: 1 };
    },
  );
  return { runner, calls, serveJson: () => serveJson };
}

function createHarness(
  options: {
    previewEnabled?: () => boolean;
    localClientsOnly?: boolean;
    offFails?: boolean;
    probe?: (
      origin: string,
      environmentId: string,
    ) => Promise<'same-station' | 'different-station' | 'unreachable'>;
    /** The typed-address check's probe; omitted, the check is not mounted. */
    checkProbe?: StationEndpointProbe;
    invitationProbe?: StationEndpointProbe;
    invitationAllowed?: (origin: string) => Promise<boolean>;
    status?: string;
  } = {},
) {
  const homeDir = makeTempDir('station-reachability-routes-');
  mkdirSync(join(homeDir, 'security'), { mode: 0o700 });
  const pairing = new DevicePairingService({
    homeDir,
    environmentId: ENVIRONMENT_ID,
  });
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn().mockReturnThis(),
    setLevel: vi.fn(),
    getLevel: vi.fn(() => 'info' as const),
  } as unknown as Logger;
  const app = new Hono<{ Bindings: TestBindings }>();
  configureDevicePairingPublicRoutes(app as never, pairing, {
    allowedOrigins: ['https://station.example.test'],
    startupIdentity: () => ({ instanceId: 'reachability', bootId: 'boot' }),
    uiBootstrapToken: BOOTSTRAP_TOKEN,
  });
  configureRuntimeHttp({
    app: app as never,
    logger,
    eventBus: { emit: vi.fn() } as unknown as EventBus,
    security: {
      verifyCredential: (credential) =>
        credential === MASTER_CREDENTIAL ||
        pairing.verifyCredential(credential),
      recognizeCredential: (credential) =>
        credential === MASTER_CREDENTIAL ||
        pairing.verifyCredential(credential),
      resolveGrantedScope: (credential) =>
        credential === MASTER_CREDENTIAL
          ? DEFAULT_GRANT_PAIRING_SCOPE
          : pairing.identifyDevice(credential)?.scope,
      resolveCredentialAuthority: (credential) =>
        credential === MASTER_CREDENTIAL
          ? 'operator-credential'
          : pairing.identifyDevice(credential)
            ? 'device-credential'
            : undefined,
      resolveCredentialLocality: (credential) =>
        pairing.credentialLocality(credential),
      allowedOrigins: ['https://station.example.test'],
    },
  });
  const tailscale = fakeTailscale({
    offFails: options.offFails,
    status: options.status,
  });
  const invalidate = vi.fn();
  const security = {
    authorizeCredential: (credential: string) =>
      credential === MASTER_CREDENTIAL || pairing.verifyCredential(credential),
    verifyOperatorCredential: (credential: string) =>
      credential === MASTER_CREDENTIAL,
    resolveGrantedScope: (credential: string) =>
      credential === MASTER_CREDENTIAL
        ? DEFAULT_GRANT_PAIRING_SCOPE
        : pairing.identifyDevice(credential)?.scope,
  };
  configureDevicePairingHostRoutes(app as never, pairing, {
    verifyOperatorCredential: (credential) => credential === MASTER_CREDENTIAL,
    isApprovalCurrent: (request) =>
      isRuntimeRequestPrincipalCurrent(request, security),
    mayDenyPairingRequest: (request, requestId) =>
      runtimeRequestPrincipalMayAccessHttpRoute(request, security, {
        method: 'DELETE',
        path: `/api/pairing/requests/${encodeURIComponent(requestId)}`,
      }),
    isRequestPrincipalCurrent: (request) => {
      const principal = getRuntimeAuthenticatedRequestPrincipal(request);
      return principal?.authority === 'operator-credential'
        ? principal.credential === MASTER_CREDENTIAL
        : isRuntimeRequestPrincipalCurrent(request, security);
    },
    reachability: {
      preview: preview(options.previewEnabled ?? (() => true)),
      localClientsOnly: () => options.localClientsOnly === true,
      apiPort: API_PORT,
      routes: async () => [],
      loopbackOnly: () => true,
      environmentId: async () => ENVIRONMENT_ID,
      runner: tailscale.runner,
      invalidate,
      probe: options.probe ?? (async () => 'same-station'),
      probeDeadlineMs: 0,
      probeIntervalMs: 0,
    },
    ...(options.checkProbe
      ? {
          endpointCheck: {
            environmentId: async () => ENVIRONMENT_ID,
            runner: tailscale.runner,
            probe: options.checkProbe,
            mayCheckInvitation: async (_request: Request, origin: string) =>
              (await options.invitationAllowed?.(origin)) === true,
            invitationProbe: options.invitationProbe,
          },
        }
      : {}),
  });
  const request = (path: string, init: RequestInit = {}, peer = REMOTE_PEER) =>
    app.request(path, init, {
      incoming: { socket: { remoteAddress: peer } },
    } as TestBindings);
  const post = (path: string, credential: string | undefined, body = {}) =>
    request(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
      },
      body: JSON.stringify(body),
    });
  return { pairing, request, post, tailscale, invalidate };
}

/** A paired phone that holds device-access management. */
async function pairRemoteManager(h: ReturnType<typeof createHarness>) {
  const offer = (await (
    await h.post('/api/pairing/offers', MASTER_CREDENTIAL, {
      endpoint: 'https://station.example.test',
    })
  ).json()) as DevicePairingOffer;
  const claim = await h.post(PUBLIC_DEVICE_PAIRING_REQUEST_PATH, undefined, {
    deviceName: 'Phone',
    offerId: offer.offerId,
    proof: offer.challenge,
    showsMatchNumber: true,
  });
  expect(claim.status).toBe(202);
  const pending = (await claim.json()) as DevicePairingCodeRequestResponse;
  expect(pending.status).toBe('pending');
  expect(
    (
      await h.post(
        `/api/pairing/requests/${pending.requestId}/confirm`,
        MASTER_CREDENTIAL,
        { matchNumber: pending.matchNumber },
      )
    ).status,
  ).toBe(200);
  const exchange = (await (
    await h.post(PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH, undefined, {
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    })
  ).json()) as { credential: string; device: { id: string } };
  return exchange.credential;
}

/** The browser a `station open` link signs in on this computer. */
async function hostBrowser(h: ReturnType<typeof createHarness>) {
  const response = await h.request(
    PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://station.example.test',
        [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        [INTERNAL_PROXY_CALLER_HEADER]: 'remote',
        [INTERNAL_PROXY_PEER_HEADER]: '127.0.0.1',
        [INTERNAL_PROXY_FORWARDED_HOST_HEADER]: '127.0.0.1:5501',
      },
      body: JSON.stringify({ token: BOOTSTRAP_TOKEN }),
    },
    '127.0.0.9',
  );
  expect(response.status).toBe(200);
  const credential =
    /(?:__Host-)?station-device(?:-[a-f0-9]{16})?=([^;]+)/.exec(
      response.headers.get('set-cookie') ?? '',
    )?.[1];
  expect(h.pairing.credentialLocality(credential!)).toBe('home-possession');
  return credential!;
}

const mutations = (calls: string[][]) =>
  calls.filter((args) => args[0] === 'serve' && args[1] !== 'status');

describe('reachability routes', () => {
  test('an invitation on the published address issues access only after the exact matching number', async () => {
    const h = createHarness();
    const published = await h.post(
      STATION_TAILNET_PUBLISH_PATH,
      MASTER_CREDENTIAL,
    );
    expect(published.status).toBe(201);
    const { origin } = (await published.json()) as { origin: string };

    const createOffer = async () => {
      const response = await h.post('/api/pairing/offers', MASTER_CREDENTIAL, {
        endpoint: origin,
        scope: PAIRING_SCOPE_ORCHESTRATION_READ,
        approval: 'on-request',
      });
      expect(response.status).toBe(201);
      return (await response.json()) as DevicePairingOffer;
    };
    const claim = (offer: DevicePairingOffer, showsMatchNumber?: true) =>
      h.post(`${origin}${PUBLIC_DEVICE_PAIRING_REQUEST_PATH}`, undefined, {
        deviceName: 'Phone',
        offerId: offer.offerId,
        proof: offer.challenge,
        showsMatchNumber,
      });
    const pending = async (offer: DevicePairingOffer) => {
      const response = await claim(offer, true);
      expect(response.status).toBe(202);
      const receipt =
        (await response.json()) as DevicePairingCodeRequestResponse;
      expect(receipt.status).toBe('pending');
      expect(receipt.matchNumber).toMatch(/^[0-9]{6}$/);
      return receipt;
    };
    const decide = (requestId: string, matchNumber?: string) =>
      h.post(`/api/pairing/requests/${requestId}/confirm`, MASTER_CREDENTIAL, {
        matchNumber,
      });
    const exchange = (offer: DevicePairingOffer, requestId: string) =>
      h.post(`${origin}${PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH}`, undefined, {
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId,
      });

    const offer = await createOffer();
    const oldClient = await claim(offer);
    expect(oldClient.status).toBe(400);
    expect(await oldClient.json()).toMatchObject({ error: 'update_required' });
    const first = await pending(offer);
    const listed = await h.request('/api/pairing/requests', {
      headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
    });
    expect(listed.status).toBe(200);
    const listedBody = await listed.json();
    expect(listedBody).toMatchObject({
      requests: [{ requestId: first.requestId }],
    });
    expect(listedBody).not.toHaveProperty('requests.0.matchNumber');
    const early = await exchange(offer, first.requestId);
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({ error: 'request_not_confirmed' });
    const blank = await decide(first.requestId);
    expect(blank.status).toBe(400);
    expect(await blank.json()).toMatchObject({
      error: 'match_number_required',
    });
    const wrong = first.matchNumber === '000000' ? '000001' : '000000';
    const mismatch = await decide(first.requestId, wrong);
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toEqual({ error: 'match_number_mismatch' });
    expect((await decide(first.requestId, first.matchNumber)).status).toBe(409);
    const denied = await exchange(offer, first.requestId);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({
      error: 'request_denied',
      reason: 'match_mismatch',
    });

    const nextOffer = await createOffer();
    const second = await pending(nextOffer);
    expect((await decide(second.requestId, second.matchNumber)).status).toBe(
      200,
    );
    const paired = await exchange(nextOffer, second.requestId);
    expect(paired.status).toBe(200);
    expect(await paired.json()).toMatchObject({
      device: { name: 'Phone', scope: PAIRING_SCOPE_ORCHESTRATION_READ },
    });
  });

  test('the operator credential publishes on the first free port and never touches the other apps', async () => {
    const h = createHarness();
    const reply = await h.post(STATION_TAILNET_PUBLISH_PATH, MASTER_CREDENTIAL);
    expect(reply.status).toBe(201);
    expect(await reply.json()).toEqual({
      origin: `https://${HOST}:8444`,
      configured: true,
    });
    expect(mutations(h.tailscale.calls)).toEqual([
      ['serve', '--bg', '--https=8444', `http://127.0.0.1:${API_PORT}`],
    ]);
    const serve = JSON.parse(h.tailscale.serveJson());
    expect(serve.Web[`${HOST}:443`]).toEqual(
      JSON.parse(SERVE_JSON).Web[`${HOST}:443`],
    );
    expect(serve.Web[`${HOST}:8443`]).toEqual(
      JSON.parse(SERVE_JSON).Web[`${HOST}:8443`],
    );
    expect(h.invalidate).toHaveBeenCalled();

    const read = await h.request(STATION_REACHABILITY_PATH, {
      headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
    });
    expect(await read.json()).toMatchObject({
      code: 'reachable',
      published: [`https://${HOST}:8444`],
      canPublish: true,
    });

    const removed = await h.post(
      STATION_TAILNET_UNPUBLISH_PATH,
      MASTER_CREDENTIAL,
      { origin: `https://${HOST}:8444` },
    );
    expect(removed.status).toBe(200);
    expect(JSON.parse(h.tailscale.serveJson())).toEqual(JSON.parse(SERVE_JSON));
  });

  test('removal refuses a listener another app owns and leaves it in place', async () => {
    const h = createHarness();
    const reply = await h.post(
      STATION_TAILNET_UNPUBLISH_PATH,
      MASTER_CREDENTIAL,
      {
        origin: `https://${HOST}`,
      },
    );
    expect(reply.status).toBe(409);
    expect(await reply.json()).toEqual({ error: 'not_owned' });
    expect(mutations(h.tailscale.calls)).toEqual([]);
  });

  test('the browser a `station open` link signed in on this computer may publish', async () => {
    const h = createHarness();
    const credential = await hostBrowser(h);
    const read = await h.request(
      STATION_REACHABILITY_PATH,
      { headers: { Authorization: `Bearer ${credential}` } },
      '127.0.0.9',
    );
    expect(await read.json()).toMatchObject({
      code: 'serve-elsewhere',
      listener: 'loopback',
      canPublish: true,
    });
    const reply = await h.post(STATION_TAILNET_PUBLISH_PATH, credential);
    expect(reply.status).toBe(201);
  });

  test('a paired phone that manages device access is refused and runs nothing', async () => {
    const h = createHarness();
    const phone = await pairRemoteManager(h);
    h.tailscale.calls.length = 0;
    const reply = await h.post(STATION_TAILNET_PUBLISH_PATH, phone);
    expect([401, 403]).toContain(reply.status);
    expect(h.tailscale.calls).toEqual([]);
  });

  test('an unauthenticated caller is refused before Tailscale runs', async () => {
    const h = createHarness();
    expect((await h.post(STATION_TAILNET_PUBLISH_PATH, undefined)).status).toBe(
      401,
    );
    expect((await h.request(STATION_REACHABILITY_PATH)).status).toBe(401);
    expect(h.tailscale.calls).toEqual([]);
  });

  test('with the preview off, reading and publishing answer the typed refusal and run nothing', async () => {
    let enabled = false;
    const h = createHarness({ previewEnabled: () => enabled });
    for (const reply of [
      await h.request(STATION_REACHABILITY_PATH, {
        headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
      }),
      await h.post(STATION_TAILNET_PUBLISH_PATH, MASTER_CREDENTIAL),
    ]) {
      expect(reply.status).toBe(404);
      expect(await reply.json()).toMatchObject({
        success: false,
        code: 'feature_preview_disabled',
        previewId: 'host-reachability',
      });
    }
    expect(h.tailscale.calls).toEqual([]);
    // A choice change after composition applies to the next request.
    enabled = true;
    expect(
      (await h.post(STATION_TAILNET_PUBLISH_PATH, MASTER_CREDENTIAL)).status,
    ).toBe(201);
  });

  test('turning the preview off still lets the operator undo a mapping, and no one else', async () => {
    let enabled = true;
    const h = createHarness({ previewEnabled: () => enabled });
    const phone = await pairRemoteManager(h);
    expect(
      (await h.post(STATION_TAILNET_PUBLISH_PATH, MASTER_CREDENTIAL)).status,
    ).toBe(201);
    enabled = false;
    const origin = `https://${HOST}:8444`;

    h.tailscale.calls.length = 0;
    const refused = await h.post(STATION_TAILNET_UNPUBLISH_PATH, phone, {
      origin,
    });
    expect([401, 403]).toContain(refused.status);
    expect(h.tailscale.calls).toEqual([]);

    const removed = await h.post(
      STATION_TAILNET_UNPUBLISH_PATH,
      MASTER_CREDENTIAL,
      { origin },
    );
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ status: 'removed', origin });
    expect(JSON.parse(h.tailscale.serveJson())).toEqual(JSON.parse(SERVE_JSON));
  });

  test('a mapping Tailscale will not remove is reported with the address and the command', async () => {
    const h = createHarness({
      offFails: true,
      probe: async () => 'different-station',
    });
    const reply = await h.post(STATION_TAILNET_PUBLISH_PATH, MASTER_CREDENTIAL);
    expect(reply.status).toBe(502);
    expect(await reply.json()).toEqual({
      error: 'remove_failed',
      origin: `https://${HOST}:8444`,
      teardown: 'tailscale serve --https=8444 off',
    });
  });

  test('a managed policy without remote clients refuses publishing and reports itself', async () => {
    const h = createHarness({ localClientsOnly: true });
    const reply = await h.post(STATION_TAILNET_PUBLISH_PATH, MASTER_CREDENTIAL);
    expect(reply.status).toBe(403);
    expect(await reply.json()).toEqual({ error: 'managed_policy' });
    const read = await h.request(STATION_REACHABILITY_PATH, {
      headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
    });
    expect(await read.json()).toMatchObject({
      managedPolicy: true,
      canPublish: false,
    });
    expect(h.tailscale.calls).toEqual([]);
  });

  test('an address that answers as another Station is removed again and refused', async () => {
    const h = createHarness({ probe: async () => 'different-station' });
    const reply = await h.post(STATION_TAILNET_PUBLISH_PATH, MASTER_CREDENTIAL);
    expect(reply.status).toBe(409);
    expect(await reply.json()).toEqual({ error: 'probe_mismatch' });
    expect(mutations(h.tailscale.calls)).toEqual([
      ['serve', '--bg', '--https=8444', `http://127.0.0.1:${API_PORT}`],
      ['serve', '--https=8444', 'off'],
    ]);
    expect(JSON.parse(h.tailscale.serveJson())).toEqual(JSON.parse(SERVE_JSON));
  });
});

describe('the typed-address check (#6048)', () => {
  const answering = (
    answer: 'same-station' | 'different-station' | 'unreachable',
  ) => vi.fn<StationEndpointProbe>(async () => answer);

  test('invitation checks require explicit admission and never fall back to the pairing probe', async () => {
    const checkProbe = answering('same-station');
    const invitationProbe = answering('unreachable');
    const endpoint = 'https://design.team.example';
    let enabled = false;
    const h = createHarness({
      checkProbe,
      invitationProbe,
      invitationAllowed: async (origin) =>
        (
          await invitationRoutes(
            {
              publicOrigin: 'https://station.example',
              allowedBrowserOrigins: [endpoint],
            },
            { admits: async () => true },
            5443,
            () => enabled,
          )
        )?.passwordOrigins.includes(origin) === true,
    });
    const check = () =>
      h.post(STATION_ENDPOINT_CHECK_PATH, MASTER_CREDENTIAL, {
        endpoint,
        purpose: 'invitation',
      });
    expect((await check()).status).toBe(403);
    enabled = true;
    const result = await h.post(
      STATION_ENDPOINT_CHECK_PATH,
      MASTER_CREDENTIAL,
      { endpoint: 'https://other.example', purpose: 'invitation' },
    );
    expect(result.status).toBe(403);
    expect(invitationProbe).not.toHaveBeenCalled();
    const approved = await h.post(
      STATION_ENDPOINT_CHECK_PATH,
      MASTER_CREDENTIAL,
      { endpoint, purpose: 'invitation' },
    );
    expect(await approved.json()).toEqual({
      endpoint,
      purpose: 'invitation',
      result: 'unreachable',
    });
    expect(invitationProbe).toHaveBeenCalledWith(endpoint, ENVIRONMENT_ID, []);
    invitationProbe.mockImplementationOnce(async () => {
      enabled = false;
      return 'same-station';
    });
    expect((await check()).status).toBe(403);
    expect(checkProbe).not.toHaveBeenCalled();
  });

  test.each(['same-station', 'different-station', 'unreachable'] as const)(
    'reports %s for the origin the operator typed',
    async (answer) => {
      const probe = answering(answer);
      const h = createHarness({ checkProbe: probe });
      const reply = await h.post(
        STATION_ENDPOINT_CHECK_PATH,
        MASTER_CREDENTIAL,
        {
          endpoint: 'https://station.example.com:8443/some/path',
        },
      );
      expect(reply.status).toBe(200);
      expect(reply.headers.get('cache-control')).toBe('no-store');
      expect(await reply.json()).toEqual({
        endpoint: 'https://station.example.com:8443',
        result: answer,
      });
      // Only the origin is probed, against this Station's own id, and a
      // name that is not this node's resolves normally.
      expect(probe).toHaveBeenCalledWith(
        'https://station.example.com:8443',
        ENVIRONMENT_ID,
        [],
      );
    },
  );

  test("dials this node's own MagicDNS name on its Tailscale address", async () => {
    const probe = answering('same-station');
    const h = createHarness({
      checkProbe: probe,
      status: JSON.stringify({
        ...JSON.parse(STATUS_JSON),
        Self: {
          ...JSON.parse(STATUS_JSON).Self,
          TailscaleIPs: ['fd7a:115c:a1e0::1', '100.101.102.103'],
        },
      }),
    });
    const reply = await h.post(STATION_ENDPOINT_CHECK_PATH, MASTER_CREDENTIAL, {
      endpoint: `https://${HOST}:8444`,
    });
    expect(reply.status).toBe(200);
    expect(probe).toHaveBeenCalledWith(`https://${HOST}:8444`, ENVIRONMENT_ID, [
      'fd7a:115c:a1e0::1',
      '100.101.102.103',
    ]);
  });

  test.each([
    ['plain HTTP', 'http://192.168.1.20:3141'],
    ['a loopback address', 'https://127.0.0.1:3141'],
    ['another 127/8 address', 'https://127.0.0.2'],
    ['localhost', 'https://localhost'],
    ['a *.localhost name', 'https://station.localhost'],
    ['IPv6 loopback', 'https://[::1]:8443'],
    ['the IPv4 unspecified address', 'https://0.0.0.0:3141'],
    ['the IPv6 unspecified address', 'https://[::]'],
    ['IPv4-mapped loopback', 'https://[::ffff:7f00:1]'],
    ['IPv4-mapped unspecified', 'https://[::ffff:0.0.0.0]'],
    ['credentials in the address', 'https://user:pw@station.example.com'],
    ['not an address', 'station.example.com'],
  ])('refuses %s without probing', async (_name, endpoint) => {
    const probe = answering('same-station');
    const h = createHarness({ checkProbe: probe });
    const reply = await h.post(STATION_ENDPOINT_CHECK_PATH, MASTER_CREDENTIAL, {
      endpoint,
    });
    expect(reply.status).toBe(400);
    expect(probe).not.toHaveBeenCalled();
  });

  test('the browser a `station open` link signed in on this computer may check', async () => {
    const probe = answering('same-station');
    const h = createHarness({ checkProbe: probe });
    const credential = await hostBrowser(h);
    const reply = await h.request(STATION_ENDPOINT_CHECK_PATH, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://station.example.test',
        Cookie: `station-device=${credential}`,
      },
      body: JSON.stringify({ endpoint: 'https://station.example.com' }),
    });
    expect(reply.status, await reply.clone().text()).toBe(200);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  test('an unauthenticated caller is refused and nothing is fetched', async () => {
    const probe = answering('same-station');
    const h = createHarness({ checkProbe: probe });
    const reply = await h.post(STATION_ENDPOINT_CHECK_PATH, undefined, {
      endpoint: 'https://station.example.com',
    });
    expect(reply.status).toBe(401);
    expect(probe).not.toHaveBeenCalled();
  });

  test('a host without the check answers 404, which the panel reads as unchecked', async () => {
    const h = createHarness();
    const reply = await h.post(STATION_ENDPOINT_CHECK_PATH, MASTER_CREDENTIAL, {
      endpoint: 'https://station.example.com',
    });
    expect(reply.status).toBe(404);
  });
});
