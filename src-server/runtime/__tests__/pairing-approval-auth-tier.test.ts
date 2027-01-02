import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type HttpBindings } from '@hono/node-server';
import type {
  DevicePairingOffer,
  DevicePairingRequest,
  PairedDevice,
} from '@kontourai/station-contracts';
import type { CredentialRecoveryGroupProjection } from '@kontourai/station-contracts/connection-recovery';
import type { DevicePairingCodeRequestResponse } from '@kontourai/station-contracts/environment-security';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import {
  HOST_DEVICE_PROOF_HEADER,
  signHostDeviceProof,
} from '@kontourai/station-shared/host-device-proof';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { agentConnectionFixture } from '../../../tests/helpers/connection-fixtures.js';
import { DEVICE_WITHOUT_HOST_SHELL } from '../../__test-utils__/owner-standing.js';
import { credentialProfileAppHomeDir } from '../../providers/app-home/credential-profile-registry.js';
import { createPersonalTokenRoutes } from '../../routes/access/personal-token-routes.js';
import {
  createAppHomeRoutes,
  credentialNamespaceName,
  defaultAccountTarget,
} from '../../routes/connections/app-home.js';
import { createAttentionRoutes } from '../../routes/orchestration/attention.js';
import {
  HostDeviceProofNonces,
  hostDeviceProofVerifier,
} from '../../security/host-device-proof.js';
import {
  markPinnedHostRequest,
  runInPinnedHostScope,
} from '../../security/pinned-host-scope.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  isRuntimeRequestPrincipalCurrent,
  runtimeRequestPrincipalMayAccessHttpRoute,
} from '../../security/runtime-request-security.js';
import { PERSONAL_TOKENS_FILE } from '../../services/access/personal-token-store.js';
import { DeviceCodeLoginManager } from '../../services/connections/device-code-login.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import { AttentionProjectionService } from '../../services/projects/attention-projection.js';
import { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../tools/station-control-shared.js';
import type { Logger } from '../../utils/logger.js';
import {
  configureRuntimeHttp,
  LOOPBACK_DEVICE_SESSION_COOKIE,
} from '../bootstrap/runtime-http.js';
import {
  runtimeAttentionRouteOptions,
  runtimePairingDecisionFor,
} from '../routes/runtime-attention-route-options.js';
import {
  configureDevicePairingHostRoutes,
  configureDevicePairingPublicRoutes,
} from '../routes/runtime-routes.js';

/**
 * #765 D5, the auth path the attention card's tests mocked away.
 *
 * PR #796 gave the Needs-attention card Approve/Deny wired to
 * `POST /api/pairing/requests/:id/confirm` / `DELETE /api/pairing/requests/:id`
 * through the SDK — with every test stubbing `fetch`, so nothing ever asked
 * whether the session tier that SEES the card can PASS those routes. It
 * cannot: `EnvironmentSecurityService.authorizeCredential` admits the pairing
 * family only for the operator credential or an `access:approve`-promoted
 * device, `access:approve` is operator-promotion-only (no preset, not in the
 * default grant), and the middleware reports that refusal as 401
 * `authentication_required`. Live verification reproduced exactly that from a
 * paired browser session.
 *
 * This suite therefore runs the REAL boundary — real
 * `EnvironmentSecurityService` (not a synthetic `verifyCredential`), real
 * middleware, real pairing routes — wired the same way
 * `configureRuntimeRoutes` wires production, and pins:
 *  - the browser tier (device-session cookie AND device bearer) is refused
 *    with the exact live status/code, on confirm and on the deny twin;
 *  - `GET /api/attention` tells that same session `viewerCanDecide: false`
 *    up front, so the UI never renders the doomed buttons;
 *  - the operator and a promoted device both decide, and their attention
 *    reads say `viewerCanDecide: true`.
 */
const ORIGIN = 'https://station.example.test';
const OPERATOR_PEER = '203.0.113.10';
const homes: string[] = [];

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
  configure?: (
    app: Hono<{ Bindings: TestBindings }>,
    security: EnvironmentSecurityService,
  ) => void,
  /** Credentials that stand for the person at the host (the launcher's session). */
  homePossession: ReadonlySet<string> = new Set(),
  /** As production: the owner's own devices with a host shell act as the owner. */
  ownerDevices = false,
) {
  const homeDir = mkdtempSync(join(tmpdir(), 'station-pairing-auth-tier-'));
  homes.push(homeDir);
  const security = new EnvironmentSecurityService({ homeDir });
  const { credential: operatorCredential } = await security.initialize();

  const nonces = new HostDeviceProofNonces();
  const app = new Hono<{ Bindings: TestBindings }>();
  configureDevicePairingPublicRoutes(app as never, security.devicePairing, {
    allowedOrigins: [ORIGIN],
    localGrant: { secretPath: join(homeDir, 'runtime', 'local-grant.secret') },
  });
  configureRuntimeHttp({
    app: app as never,
    logger,
    eventBus: { emit: vi.fn() } as unknown as EventBus,
    // The production wiring, not a test double: `configureRuntimeRoutes`
    // routes path-aware verification through `authorizeCredential` and scope
    // resolution through the same service. A synthetic `verifyCredential`
    // here is exactly how the pairing family's tier rule escapes coverage.
    security: {
      verifyHostDeviceProof: hostDeviceProofVerifier({
        binding: (credential) =>
          security.devicePairing.hostEnrollmentFor(credential),
        nonces: () => nonces,
      }),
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
        homePossession.has(credential)
          ? ('home-possession' as const)
          : security.credentialLocality(credential),
      resolveCredentialMintKind: (credential) =>
        security.credentialMintKind(credential),
      ...(ownerDevices
        ? {
            resolveCredentialOwnerStanding: (credential: string) =>
              security.credentialHasOwnerStanding(credential),
          }
        : {}),
      allowedOrigins: [ORIGIN],
    },
  });
  const audits: Array<{ event: string; approver: string }> = [];
  configureDevicePairingHostRoutes(app as never, security.devicePairing, {
    groups: {
      groupOf: (principalId) => security.groupOf(principalId),
      assignments: () => security.groupAssignments(),
      assign: (principalId, group) => security.assignGroup(principalId, group),
    },
    audit: (record) => audits.push(record),
    verifyOperatorCredential: (credential) =>
      security.verifyOperatorCredential(credential),
    isApprovalCurrent: (request) =>
      isRuntimeRequestPrincipalCurrent(request, security),
    mayDenyPairingRequest: (request, id) =>
      runtimeRequestPrincipalMayAccessHttpRoute(request, security, {
        method: 'DELETE',
        path: `/api/pairing/requests/${encodeURIComponent(id)}`,
      }),
    pairingDecisionFor: (request, pending) =>
      runtimePairingDecisionFor(request, pending, security),
    isRequestPrincipalCurrent: (request) =>
      isRuntimeRequestPrincipalCurrent(request, security),
  });

  // The attention projection over the SAME pairing service, mounted with the
  // SAME viewer predicate `configureRuntimeRoutes` installs — so the item the
  // UI renders and the boundary that answers its buttons are read together.
  const attention = new AttentionProjectionService(
    { list: () => [] } as never,
    {
      listSessionReadModel: async () => [],
      readSessionFlowRun: async () => null,
      readSession: async () => ({ session: {} as never, events: [] }),
    } as never,
    {
      getRunConsole: async () => ({ gates: [] }),
    } as never,
    undefined,
    undefined,
    undefined,
    () => security.devicePairing,
  );
  app.route(
    '/api/access/tokens',
    createPersonalTokenRoutes(security.devicePairing),
  );
  const { viewerPairingDecisionFor, viewerMayDecidePairingRequests } =
    runtimeAttentionRouteOptions({
      security,
      readableProjectSlugs: async () => new Set(),
      isProjectMemberCaller: async () => false,
      readAuthorityForRequest: () =>
        sessionReadAuthorityFromRequest('default', undefined, undefined),
      resolvePrincipal: () => ({ id: 'human:local:operator' }),
      stationControlDispatchScope: undefined,
    });
  app.route(
    '/api/attention',
    createAttentionRoutes(attention, {
      viewerPairingDecisionFor,
      viewerMayDecidePairingRequests,
    }),
  );

  const request = (
    path: string,
    init: RequestInit = {},
    peer = OPERATOR_PEER,
  ) =>
    app.request(path, init, {
      incoming: { socket: { remoteAddress: peer } },
    } as TestBindings);

  const json = (body: unknown, credential?: string): RequestInit => ({
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
    },
    body: JSON.stringify(body),
  });

  /** Mint a paired device over the real routes (operator-approved). */
  const pairDevice = async (
    name: string,
    /** Omitted: the default grant, which carries a host shell (owner standing). */
    scope?: string,
  ): Promise<{ device: PairedDevice; credential: string }> => {
    const offerResponse = await request(
      '/api/pairing/offers',
      json(
        { endpoint: ORIGIN, ...(scope !== undefined ? { scope } : {}) },
        operatorCredential,
      ),
    );
    expect(offerResponse.status).toBe(201);
    const offer = (await offerResponse.json()) as DevicePairingOffer;
    const requestResponse = await request(
      '/.well-known/station/v1/pairing/request',
      json({
        deviceName: name,
        showsMatchNumber: true,
        offerId: offer.offerId,
        proof: offer.challenge,
      }),
    );
    expect(requestResponse.status).toBe(202);
    const pending =
      (await requestResponse.json()) as DevicePairingCodeRequestResponse;
    const confirm = await request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      json({ matchNumber: pending.matchNumber }, operatorCredential),
    );
    expect(confirm.status).toBe(200);
    const exchange = await request(
      '/.well-known/station/v1/pairing/exchange',
      json({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
      }),
    );
    expect(exchange.status).toBe(200);
    return exchange.json() as Promise<{
      device: PairedDevice;
      credential: string;
    }>;
  };

  /** A pending inbound request awaiting an approve/deny decision. */
  const createPendingRequest = async (
    name: string,
    scope?: string,
  ): Promise<DevicePairingCodeRequestResponse & { proof: string }> => {
    const offerResponse = await request(
      '/api/pairing/offers',
      json(
        { endpoint: ORIGIN, ...(scope ? { scope } : {}) },
        operatorCredential,
      ),
    );
    expect(offerResponse.status).toBe(201);
    const offer = (await offerResponse.json()) as DevicePairingOffer;
    const requestResponse = await request(
      '/.well-known/station/v1/pairing/request',
      json({
        deviceName: name,
        showsMatchNumber: true,
        offerId: offer.offerId,
        proof: offer.challenge,
      }),
    );
    expect(requestResponse.status).toBe(202);
    const receipt =
      (await requestResponse.json()) as DevicePairingCodeRequestResponse;
    return { ...receipt, proof: offer.challenge };
  };

  /** A device's own access request, as the Station app sends it. */
  const deviceAccessRequest = async (
    name: string,
    scope: string,
  ): Promise<DevicePairingRequest & { matchNumber: string }> => {
    const response = await request(
      '/.well-known/station/v1/pairing/access-request',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          deviceName: name,
          scope,
          showsMatchNumber: true,
        }),
      },
    );
    expect(response.status).toBe(202);
    const { requestId, matchNumber } = (await response.json()) as {
      requestId: string;
      matchNumber: string;
    };
    const pending = security.devicePairing
      .listRequests()
      .find((candidate) => candidate.requestId === requestId)!;
    return { ...pending, matchNumber };
  };

  configure?.(app, security);
  return {
    app,
    audits,
    nonces,
    deviceAccessRequest,
    homeDir,
    security,
    operatorCredential,
    localGrantSecret: () =>
      readFileSync(
        join(homeDir, 'runtime', 'local-grant.secret'),
        'utf8',
      ).trim(),
    request,
    json,
    pairDevice,
    createPendingRequest,
  };
}

describe('approval over the pinned listener', () => {
  test.each(['desktop-host', 'cli-host', 'withdrawn'] as const)(
    '%s must still be allowed when the approval body has been read',
    async (surface) => {
      const h = await createHarness();
      const pairing = h.security.devicePairing;
      const pin = 'p'.repeat(43);
      const { privateKey, publicKey } = generateKeyPairSync('ec', {
        namedCurve: 'prime256v1',
      });
      const point = publicKey.export({ format: 'jwk' });
      const deviceKey = Buffer.concat([
        Buffer.from([4]),
        Buffer.from(point.x!, 'base64url'),
        Buffer.from(point.y!, 'base64url'),
      ]).toString('base64url');
      const app = pairing.mintDeviceSession({
        endpoint: ORIGIN,
        deviceName: surface,
        clientInstanceId: randomUUID(),
        locality: 'home-possession',
        mintKind: surface === 'cli-host' ? surface : 'desktop-host',
        hostEnrollment: { pin, deviceKey },
      });
      const offer = pairing.createOffer({
        endpoint: ORIGIN,
        scope: 'orchestration:read',
      });
      const pending = pairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        requesterPosition: 'off-box',
        deviceName: 'Watch',
        source: 'tailnet',
        requester: { provider: 'tailscale-serve', login: 'watch@example.test' },
      });
      const path = `/api/pairing/requests/${pending.requestId}/confirm`;
      const init = h.json(
        { matchNumber: pending.matchNumber, bindVerifiedIdentity: true },
        app.credential,
      );
      for (const body of [undefined, init.body]) {
        const plain = await h.request(path, { ...init, body }, '127.0.0.1');
        expect(plain.status).toBe(401);
      }
      const incoming = new Request(ORIGIN + path, init);
      if (surface !== 'cli-host') {
        const deviceId = app.device.id;
        const { nonce } = h.nonces.issue(deviceId)!;
        incoming.headers.set(
          HOST_DEVICE_PROOF_HEADER,
          signHostDeviceProof(
            {
              pin,
              deviceId,
              method: incoming.method,
              target: path,
              nonce,
              body: new Uint8Array(await incoming.clone().arrayBuffer()),
            },
            privateKey,
          ),
        );
      }
      markPinnedHostRequest(incoming, pin);
      const getBody = Object.getOwnPropertyDescriptor(
        Request.prototype,
        'body',
      )!.get!;
      let withdrew = false;
      const read = vi
        .spyOn(Request.prototype, 'body', 'get')
        .mockImplementation(function (this: Request) {
          const body = getBody.call(this);
          if (
            surface === 'withdrawn' &&
            !withdrew &&
            this !== incoming &&
            this.url === incoming.url &&
            getRuntimeAuthenticatedRequestPrincipal(this)?.credential ===
              app.credential
          ) {
            withdrew = true;
            pairing.revokeDevice(app.device.id, 'operator-credential');
          }
          return body;
        });
      try {
        const response = await runInPinnedHostScope(pin, () =>
          h.app.fetch(incoming, {
            incoming: { socket: { remoteAddress: '127.0.0.1' } },
          } as TestBindings),
        );
        expect(withdrew).toBe(surface === 'withdrawn');
        if (surface === 'desktop-host') {
          expect(response.status, await response.text()).toBe(200);
          expect(pairing.whoseLogin('watch@example.test')).toBe('anothers');
        } else {
          expect([401, 403]).toContain(response.status);
          expect(pairing.whoseLogin('watch@example.test')).toBe('open');
          expect(pairing.listRequests()[0]?.status).toBe('pending');
        }
      } finally {
        read.mockRestore();
      }
    },
  );
});

/** The browser shape: HttpOnly device-session cookie, no Authorization. */
function cookieInit(
  credential: string,
  method: 'GET' | 'POST' | 'DELETE',
): RequestInit {
  return {
    method,
    headers: {
      Cookie: `${LOOPBACK_DEVICE_SESSION_COOKIE}=${credential}`,
      // Browsers send Origin on mutations; the middleware requires it for
      // cookie-authenticated unsafe methods.
      ...(method === 'GET' ? {} : { Origin: ORIGIN }),
    },
  };
}

async function attentionPairingItems(
  harness: Awaited<ReturnType<typeof createHarness>>,
  init: RequestInit,
  peer: string,
): Promise<
  Array<{
    viewerCanDecide: boolean;
    source: { requestId: string };
    deviceName: string;
    requestedScope?: string;
  }>
> {
  const response = await harness.request('/api/attention', init, peer);
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    success: boolean;
    data: {
      items: Array<{
        kind: string;
        viewerCanDecide: boolean;
        source: { requestId: string };
        deviceName: string;
        requestedScope?: string;
      }>;
    };
  };
  expect(body.success).toBe(true);
  return body.data.items.filter((item) => item.kind === 'device-pairing');
}

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

describe('pairing approve/deny auth tier over the real boundary (#765 D5)', () => {
  test('a paired browser session is refused as insufficient scope, and its attention read says viewerCanDecide: false up front', async () => {
    const harness = await createHarness();
    const paired = await harness.pairDevice(
      'Paired browser',
      DEVICE_WITHOUT_HOST_SHELL,
    );
    // The session cookie carries the paired-device credential verbatim; the
    // cookie parser only admits this exact shape.
    expect(paired.credential).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const pending = await harness.createPendingRequest('New phone');

    // Device-session cookie on the confirm route. The credential is live;
    // route admission still refuses it. That answer is 403, not 401: a 401
    // is what the browser treats as a dead device session.
    const cookieConfirm = await harness.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      cookieInit(paired.credential, 'POST'),
      '203.0.113.21',
    );
    expect(cookieConfirm.status).toBe(403);
    expect(await cookieConfirm.json()).toEqual({
      error: { code: 'insufficient_scope' },
    });

    // Same tier as a bearer, and the deny twin: same refusal.
    const bearerConfirm = await harness.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      harness.json({ matchNumber: pending.matchNumber }, paired.credential),
      '203.0.113.22',
    );
    expect(bearerConfirm.status).toBe(403);
    expect(await bearerConfirm.json()).toEqual({
      error: { code: 'insufficient_scope' },
    });
    const cookieDeny = await harness.request(
      `/api/pairing/requests/${pending.requestId}`,
      cookieInit(paired.credential, 'DELETE'),
      '203.0.113.23',
    );
    expect(cookieDeny.status).toBe(403);
    expect(await cookieDeny.json()).toEqual({
      error: { code: 'insufficient_scope' },
    });

    // The projection tells this session it cannot decide, so the UI renders
    // the remedy instead of buttons the boundary will refuse.
    const deviceItems = await attentionPairingItems(
      harness,
      cookieInit(paired.credential, 'GET'),
      '203.0.113.21',
    );
    expect(deviceItems).toEqual([
      expect.objectContaining({
        source: expect.objectContaining({ requestId: pending.requestId }),
        viewerCanDecide: false,
      }),
    ]);

    expect(deviceItems[0]).not.toHaveProperty('numberEntry');

    // The operator sees the same item as decidable...
    const operatorItems = await attentionPairingItems(
      harness,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${harness.operatorCredential}` },
      },
      OPERATOR_PEER,
    );
    expect(operatorItems).toEqual([
      expect.objectContaining({ viewerCanDecide: true }),
    ]);

    // ...and the refused attempts did not consume the request: the operator
    // still makes the explicit decision.
    const operatorConfirm = await harness.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      harness.json(
        { matchNumber: pending.matchNumber },
        harness.operatorCredential,
      ),
    );
    expect(operatorConfirm.status).toBe(200);
  });

  test('approval readers never see the number in the list or attention', async () => {
    const harness = await createHarness();
    const promoted = await harness.pairDevice('Review tablet');
    harness.security.devicePairing.setDeviceApprovalAuthority(
      promoted.device.id,
      true,
      { kind: 'presented-credential' },
    );
    const pending = await harness.createPendingRequest(
      'Waiting phone',
      DEVICE_WITHOUT_HOST_SHELL,
    );
    if (pending.status !== 'pending')
      throw new Error('Expected a waiting pairing receipt');
    const hash = createHash('sha256').update(pending.matchNumber).digest('hex');
    for (const init of [
      cookieInit(promoted.credential, 'GET'),
      { headers: { Authorization: `Bearer ${promoted.credential}` } },
      { headers: { Authorization: `Bearer ${harness.operatorCredential}` } },
    ]) {
      const list = await harness.request('/api/pairing/requests', init);
      expect(list.status).toBe(200);
      const listBody: unknown = await list.json();
      expect(listBody).toMatchObject({
        requests: [
          expect.objectContaining({
            requestId: pending.requestId,
            numberEntry: 'here',
          }),
        ],
      });
      const items = await attentionPairingItems(harness, init, OPERATOR_PEER);
      expect(items).toEqual([
        expect.objectContaining({
          source: expect.objectContaining({ requestId: pending.requestId }),
          viewerCanDecide: true,
          numberEntry: 'here',
        }),
      ]);
      for (const read of [listBody, items]) {
        const wire = JSON.stringify(read);
        expect(wire).not.toContain(JSON.stringify(pending.matchNumber));
        expect(wire).not.toContain(hash);
        expect(wire).not.toContain('"matchNumber"');
        expect(wire).not.toContain('"matchChoices"');
      }
    }
  });

  // The real scope editor cannot grant legacy access:manage. Explicit approval
  // must still reach only pending-request decisions, through the actual boundary.
  test('a scope-route promotion lists, confirms and denies pending requests without management authority', async () => {
    const harness = await createHarness();
    const paired = await harness.pairDevice('Scope-route promoted');
    const scopeChange = await harness.request(
      `/api/pairing/devices/${paired.device.id}/scope`,
      harness.json(
        {
          // No host shell: access:approve alone, not owner standing.
          scope: [
            'orchestration:read',
            'orchestration:operate',
            'access:approve',
          ],
          expectedScope: paired.device.scope,
        },
        harness.operatorCredential,
      ),
    );
    expect(scopeChange.status).toBe(200);
    const pending = await harness.createPendingRequest('New watch');
    const listed = await harness.request(
      '/api/pairing/requests',
      cookieInit(paired.credential, 'GET'),
      '203.0.113.41',
    );
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({
      requests: [expect.objectContaining({ requestId: pending.requestId })],
    });

    const items = await attentionPairingItems(
      harness,
      cookieInit(paired.credential, 'GET'),
      '203.0.113.41',
    );
    expect(items).toEqual([expect.objectContaining({ viewerCanDecide: true })]);
    const confirmWith = (scope?: string) =>
      harness.request(
        `/api/pairing/requests/${pending.requestId}/confirm`,
        {
          ...cookieInit(paired.credential, 'POST'),
          headers: {
            ...cookieInit(paired.credential, 'POST').headers,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            matchNumber: pending.matchNumber,
            ...(scope ? { scope } : {}),
          }),
        },
        '203.0.113.41',
      );
    // A device can't hand out what it doesn't hold, so it approves within
    // its own scope.
    const whole = await confirmWith();
    expect(whole.status).toBe(403);
    await expect(whole.json()).resolves.toMatchObject({
      error: 'approval_requires_operator',
    });
    const confirm = await confirmWith(
      'orchestration:read orchestration:operate',
    );
    expect(confirm.status, await confirm.clone().text()).toBe(200);

    const deniedRequest = await harness.createPendingRequest('Other phone');
    const denied = await harness.request(
      `/api/pairing/requests/${deniedRequest.requestId}`,
      cookieInit(paired.credential, 'DELETE'),
      '203.0.113.41',
    );
    expect(denied.status).toBe(200);
    const management = await harness.request(
      '/api/pairing/devices',
      cookieInit(paired.credential, 'GET'),
      '203.0.113.41',
    );
    expect(management.status).toBe(403);
    expect(await management.json()).toEqual({
      error: { code: 'insufficient_scope' },
    });
  });

  test('an access:approve-promoted device session decides, and its attention read says so', async () => {
    const harness = await createHarness();
    const paired = await harness.pairDevice('Promoted tablet');
    harness.security.devicePairing.setDeviceApprovalAuthority(
      paired.device.id,
      true,
      { kind: 'presented-credential' },
    );
    // RD-1: a device without owner standing never approves a host shell, so
    // the request asks for none.
    const pending = await harness.createPendingRequest(
      'New laptop',
      DEVICE_WITHOUT_HOST_SHELL,
    );

    const items = await attentionPairingItems(
      harness,
      cookieInit(paired.credential, 'GET'),
      '203.0.113.31',
    );
    expect(items).toEqual([
      expect.objectContaining({
        source: expect.objectContaining({ requestId: pending.requestId }),
        viewerCanDecide: true,
      }),
    ]);

    // And the claim is honest end-to-end: the same session's approve passes
    // the same middleware that refused the unpromoted tier above.
    const confirm = await harness.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      {
        ...cookieInit(paired.credential, 'POST'),
        headers: {
          ...cookieInit(paired.credential, 'POST').headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ matchNumber: pending.matchNumber }),
      },
      '203.0.113.31',
    );
    expect(confirm.status).toBe(200);
  });
});

describe('a request that asks for an elevated grant', () => {
  // Literal: Standard plus full access, as the Station app asks for it.
  const WITH_FULL_ACCESS =
    'orchestration:read orchestration:operate terminal:operate approval:full-access';

  test('lists what it asks for, and an access:approve device may approve it only with the elevated grant left out', async () => {
    const harness = await createHarness();
    const promoted = await harness.pairDevice('Promoted tablet');
    harness.security.devicePairing.setDeviceApprovalAuthority(
      promoted.device.id,
      true,
      { kind: 'presented-credential' },
    );
    const pending = await harness.deviceAccessRequest(
      'New phone',
      WITH_FULL_ACCESS,
    );

    const items = await attentionPairingItems(
      harness,
      cookieInit(promoted.credential, 'GET'),
      '203.0.113.51',
    );
    expect(items).toEqual([
      expect.objectContaining({
        requestedScope: WITH_FULL_ACCESS,
        unchosenScope:
          'orchestration:read orchestration:operate terminal:operate',
        ownDeviceActsAsOwner: true,
      }),
    ]);

    // Keeping full access is the operator's call, not the promoted device's.
    const kept = await harness.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      { ...cookieInit(promoted.credential, 'POST'), body: '{}' },
      '203.0.113.51',
    );
    expect(kept.status).toBe(403);
    expect(await kept.json()).toEqual({
      error: 'approval_requires_operator',
      operatorCli: 'station',
    });
    // Refused and recorded as a refusal, like the service's own refusals.
    expect(harness.audits).toContainEqual(
      expect.objectContaining({ event: 'station.pairing.refused' }),
    );

    const trimmed = await harness.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      {
        ...cookieInit(promoted.credential, 'POST'),
        headers: {
          ...(cookieInit(promoted.credential, 'POST').headers as Record<
            string,
            string
          >),
          'Content-Type': 'application/json',
        },
        // A device without owner standing never approves a host shell, so
        // it leaves that out too.
        body: JSON.stringify({
          scope: DEVICE_WITHOUT_HOST_SHELL,
          matchNumber: pending.matchNumber,
        }),
      },
      '203.0.113.51',
    );
    expect(trimmed.status, await trimmed.clone().text()).toBe(200);
    expect(await trimmed.json()).toMatchObject({
      scope: DEVICE_WITHOUT_HOST_SHELL,
    });
  });

  test('a peer Station delegation is listed without a scope to trim', async () => {
    const harness = await createHarness();
    const response = await harness.request(
      '/.well-known/station/v1/pairing/access-request',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          deviceName: 'Peer Station',
          kind: 'delegation',
          showsMatchNumber: true,
        }),
      },
    );
    expect(response.status).toBe(202);
    await harness.deviceAccessRequest('Phone', WITH_FULL_ACCESS);
    const items = await attentionPairingItems(
      harness,
      { headers: { Authorization: `Bearer ${harness.operatorCredential}` } },
      '203.0.113.53',
    );
    const byName = new Map(items.map((item) => [item.deviceName, item]));
    // A delegation is shown with what it asks for and marked as one, so the
    // approver sees what it grants and is given nothing to trim.
    expect(byName.get('Peer Station')).toMatchObject({
      requestKind: 'delegation',
    });
    expect(byName.get('Phone')?.requestedScope).toBe(WITH_FULL_ACCESS);
  });

  test("an operator's own offer carrying an elevated grant is held to the same rule", async () => {
    const harness = await createHarness();
    const promoted = await harness.pairDevice('Promoted tablet');
    harness.security.devicePairing.setDeviceApprovalAuthority(
      promoted.device.id,
      true,
      { kind: 'presented-credential' },
    );
    const pending = await harness.createPendingRequest(
      'Scanned phone',
      WITH_FULL_ACCESS,
    );
    const kept = await harness.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      { ...cookieInit(promoted.credential, 'POST'), body: '{}' },
      '203.0.113.52',
    );
    expect(kept.status).toBe(403);
  });

  test('the operator keeps it only by naming it, may keep less, and never adds to it', async () => {
    const harness = await createHarness();
    const confirm = (requestId: string, body: unknown) =>
      harness.request(
        `/api/pairing/requests/${requestId}/confirm`,
        harness.json(body, harness.operatorCredential),
      );

    const asked = await harness.deviceAccessRequest('Phone', WITH_FULL_ACCESS);
    const unchosen = await confirm(asked.requestId, {
      matchNumber: asked.matchNumber,
    });
    expect(unchosen.status).toBe(200);
    expect(await unchosen.json()).toMatchObject({
      scope: 'orchestration:read orchestration:operate terminal:operate',
    });

    const named = await harness.deviceAccessRequest('Laptop', WITH_FULL_ACCESS);
    const keptAll = await confirm(named.requestId, {
      matchNumber: named.matchNumber,
      scope: WITH_FULL_ACCESS,
    });
    expect(keptAll.status).toBe(200);
    expect(await keptAll.json()).toMatchObject({ scope: WITH_FULL_ACCESS });

    const trimmedRequest = await harness.deviceAccessRequest(
      'Tablet',
      WITH_FULL_ACCESS,
    );
    const trimmed = await confirm(trimmedRequest.requestId, {
      matchNumber: trimmedRequest.matchNumber,
      scope: 'orchestration:read',
    });
    expect(trimmed.status).toBe(200);
    expect(await trimmed.json()).toMatchObject({ scope: 'orchestration:read' });

    const narrow = await harness.deviceAccessRequest(
      'Watch',
      'orchestration:read',
    );
    const widened = await confirm(narrow.requestId, {
      matchNumber: narrow.matchNumber,
      scope: 'orchestration:read coding:exec',
    });
    expect(widened.status).toBe(400);
    expect(
      harness.security.devicePairing
        .listRequests()
        .find((candidate) => candidate.requestId === narrow.requestId)?.status,
    ).toBe('pending');
  });
});

test("the desktop home-proven local grant can invite and approve a phone, which becomes one of the owner's own devices", async () => {
  const h = await createHarness();
  const mint = await h.request(
    '/.well-known/station/v1/pairing/local-grant',
    h.json({ secret: h.localGrantSecret(), deviceName: 'Desktop' }),
    '127.0.0.1',
  );
  expect(mint.status).toBe(200);
  const desktop = (await mint.json()) as {
    credential: string;
    device: PairedDevice;
  };
  expect(
    h.security.devicePairing.isLocalGrantMintedCredential(desktop.credential),
  ).toBe(true);
  const offerResponse = await h.request(
    '/api/pairing/offers',
    h.json({ endpoint: ORIGIN }, desktop.credential),
  );
  expect(offerResponse.status).toBe(201);
  const offer = (await offerResponse.json()) as DevicePairingOffer;
  const pendingResponse = await h.request(
    '/.well-known/station/v1/pairing/request',
    h.json({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Phone',
      showsMatchNumber: true,
    }),
  );
  expect(pendingResponse.status).toBe(202);
  const pending =
    (await pendingResponse.json()) as DevicePairingCodeRequestResponse;
  const authorization = { Authorization: `Bearer ${desktop.credential}` };
  expect(
    (await h.request('/api/pairing/requests', { headers: authorization }))
      .status,
  ).toBe(200);
  expect(
    (await h.request('/api/pairing/devices', { headers: authorization }))
      .status,
  ).toBe(200);
  expect(
    h.security.credentialMayDecidePairingRequests(desktop.credential),
  ).toBe(true);
  expect(
    (
      await h.request(
        `/api/pairing/requests/${pending.requestId}/confirm`,
        h.json({ matchNumber: pending.matchNumber }, desktop.credential),
      )
    ).status,
  ).toBe(200);
  const exchange = await h.request(
    '/.well-known/station/v1/pairing/exchange',
    h.json({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    }),
  );
  expect(exchange.status).toBe(200);
  const phone = (await exchange.json()) as {
    credential: string;
    device: PairedDevice;
  };
  // Owner-device standing: the phone's default grant carries a
  // host shell, so it is one of the owner's own devices and may pair the
  // next one, with the host browser's limits (no delegation, no protected
  // scope) and without its stored grant changing.
  expect(
    (
      await h.request(
        '/api/pairing/offers',
        h.json({ endpoint: ORIGIN }, phone.credential),
      )
    ).status,
  ).toBe(201);
  expect(
    (
      await h.request(
        '/api/pairing/offers',
        h.json({ endpoint: ORIGIN, kind: 'delegation' }, phone.credential),
      )
    ).status,
  ).toBe(403);
  expect(h.security.credentialMayDecidePairingRequests(phone.credential)).toBe(
    true,
  );
  expect(h.security.devicePairing.identifyDevice(phone.credential)?.scope).toBe(
    phone.device.scope,
  );
  // The host-issued browser session can invite devices without acquiring
  // the native desktop grant used by the consent broker.
  const launcher = await h.request(
    '/.well-known/station/v1/pairing/mint-ui-bootstrap',
    h.json({ secret: h.localGrantSecret() }),
    '127.0.0.1',
  );
  expect(launcher.status).toBe(200);
  const { token } = (await launcher.json()) as { token: string };
  const browser = await h.request(
    '/.well-known/station/v1/pairing/ui-bootstrap',
    {
      ...h.json({ token }),
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Cookie: `${LOOPBACK_DEVICE_SESSION_COOKIE}=${phone.credential}`,
      },
    },
    '127.0.0.1',
  );
  expect(browser.status).toBe(200);
  const browserCookie = browser.headers.get('set-cookie')!.split(';')[0];
  const browserCredential = browserCookie.slice(browserCookie.indexOf('=') + 1);
  expect(
    h.security.devicePairing.isLocalGrantMintedCredential(browserCredential),
  ).toBe(false);
  expect(h.security.credentialMayDecidePairingRequests(browserCredential)).toBe(
    true,
  );
  const browserHeaders = { Origin: ORIGIN, Cookie: browserCookie };
  expect(
    (await h.request('/api/pairing/devices', { headers: browserHeaders }))
      .status,
  ).toBe(200);
  expect(
    (await h.request('/api/pairing/people', { headers: browserHeaders }))
      .status,
  ).toBe(403);
  const requestedFullAccess = await h.deviceAccessRequest(
    'Another browser',
    'orchestration:read orchestration:operate terminal:operate coding:exec approval:full-access',
  );
  const approvedFullAccess = await h.request(
    `/api/pairing/requests/${requestedFullAccess.requestId}/confirm`,
    {
      ...h.json({ matchNumber: requestedFullAccess.matchNumber }),
      headers: { ...browserHeaders, 'Content-Type': 'application/json' },
    },
  );
  expect(approvedFullAccess.status).toBe(200);
  const changed = await h.request(
    `/api/pairing/devices/${phone.device.id}/scope`,
    {
      ...h.json({
        scope: ['orchestration:read'],
        expectedScope: phone.device.scope,
      }),
      headers: { ...browserHeaders, 'Content-Type': 'application/json' },
    },
  );
  expect(changed.status).toBe(200);
  expect(((await changed.json()) as PairedDevice).scope).toBe(
    'orchestration:read',
  );
  expect(
    (
      await h.request(`/api/pairing/devices/${phone.device.id}`, {
        method: 'DELETE',
        headers: browserHeaders,
      })
    ).status,
  ).toBe(200);

  expect(
    (
      await h.request(
        '/api/pairing/offers',
        {
          ...h.json({ endpoint: ORIGIN }),
          headers: {
            'Content-Type': 'application/json',
            Origin: ORIGIN,
            Cookie: browserCookie,
          },
        },
        '127.0.0.1',
      )
    ).status,
  ).toBe(201);
  h.security.devicePairing.revokeDevice(
    desktop.device.id,
    'operator-credential',
  );
  expect(
    (
      await h.request(
        '/api/pairing/offers',
        h.json({ endpoint: ORIGIN }, desktop.credential),
      )
    ).status,
  ).toBe(401);
});

describe('host browser cannot transfer protected promotion authority', () => {
  async function browserHarness() {
    const h = await createHarness();
    const minted = await h.request(
      '/.well-known/station/v1/pairing/mint-ui-bootstrap',
      h.json({ secret: h.localGrantSecret() }),
      '127.0.0.1',
    );
    expect(minted.status).toBe(200);
    const { token } = (await minted.json()) as { token: string };
    const browser = await h.request(
      '/.well-known/station/v1/pairing/ui-bootstrap',
      {
        ...h.json({ token }),
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      },
      '127.0.0.1',
    );
    expect(browser.status).toBe(200);
    const headers = {
      'Content-Type': 'application/json',
      Origin: ORIGIN,
      Cookie: browser.headers.get('set-cookie')!.split(';')[0],
    };
    return {
      ...h,
      browserPost: (path: string, body?: unknown) =>
        h.request(path, {
          method: 'POST',
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
    };
  }

  test.each(['relay:manage', 'access:approve', 'consent:decide'] as const)(
    'refuses %s in browser invitations, final approval and scope introductions',
    async (token) => {
      const h = await browserHarness();
      const scope = `orchestration:read ${token}`;
      for (const approval of ['on-create', 'on-request'] as const) {
        const created = await h.browserPost('/api/pairing/offers', {
          endpoint: ORIGIN,
          scope,
          approval,
        });
        expect(created.status).toBe(403);
        expect(await created.json()).toMatchObject({
          error: 'approval_requires_operator',
        });
      }
      // An operator-created or older browser offer can already be pending.
      const pending = await h.createPendingRequest(
        'Pending protected offer',
        scope,
      );
      const confirmPath = `/api/pairing/requests/${pending.requestId}/confirm`;
      for (const body of [undefined, { scope }]) {
        const confirmed = await h.browserPost(confirmPath, body);
        expect(confirmed.status).toBe(403);
        expect(await confirmed.json()).toMatchObject({
          error: 'approval_requires_operator',
        });
        expect(
          h.security.devicePairing
            .listRequests()
            .find((request) => request.requestId === pending.requestId)?.status,
        ).toBe('pending');
      }
      const narrowed = await h.browserPost(confirmPath, {
        matchNumber: pending.matchNumber,
        scope: 'orchestration:read',
      });
      expect(narrowed.status).toBe(200);
      expect(await narrowed.json()).toMatchObject({
        scope: 'orchestration:read',
      });

      const target = await h.pairDevice('Ordinary Device');
      const changed = await h.browserPost(
        `/api/pairing/devices/${target.device.id}/scope`,
        {
          scope: ['orchestration:read', token],
          expectedScope: target.device.scope,
        },
      );
      expect(changed.status).toBe(403);
      expect(await changed.json()).toMatchObject({
        error: 'approval_requires_operator',
      });
      expect(h.security.resolveGrantedScope(target.credential)).toBe(
        target.device.scope,
      );
    },
  );

  test.each(['relay:manage', 'access:approve', 'consent:decide'] as const)(
    'keeps deliberate operator and explicit device administrator grants of %s',
    async (token) => {
      const h = await browserHarness();
      const scope = `orchestration:read ${token}`;
      const preapproved = await h.request(
        '/api/pairing/offers',
        h.json(
          {
            endpoint: ORIGIN,
            scope,
            approval: 'on-create',
          },
          h.operatorCredential,
        ),
      );
      expect(preapproved.status).toBe(400);
      expect(await preapproved.json()).toEqual({ error: 'invalid_request' });
      const pending = await h.createPendingRequest(
        'Operator approved Device',
        scope,
      );
      const confirmed = await h.request(
        `/api/pairing/requests/${pending.requestId}/confirm`,
        h.json({ matchNumber: pending.matchNumber }, h.operatorCredential),
      );
      expect(confirmed.status).toBe(200);
      expect(await confirmed.json()).toMatchObject({ scope });

      const admin = await h.pairDevice('Explicit access administrator');
      const promoted = await h.request(
        `/api/pairing/devices/${admin.device.id}/scope`,
        h.json(
          { scope: ['orchestration:read', 'access:devices'] },
          h.operatorCredential,
        ),
      );
      expect(promoted.status).toBe(200);
      const target = await h.pairDevice('Managed Device');
      const path = `/api/pairing/devices/${target.device.id}/scope`;
      const granted = await h.request(
        path,
        h.json({ scope: ['orchestration:read', token] }, admin.credential),
      );
      expect(granted.status).toBe(200);
      expect(h.security.resolveGrantedScope(target.credential)).toBe(scope);
      const retained = await h.browserPost(path, {
        scope: ['orchestration:read', 'orchestration:operate', token],
      });
      expect(retained.status).toBe(200);
      const removed = await h.browserPost(path, {
        scope: ['orchestration:read'],
      });
      expect(removed.status).toBe(200);
      expect(h.security.resolveGrantedScope(target.credential)).toBe(
        'orchestration:read',
      );
    },
  );
});

test.each([
  'offer',
  'cancel',
  'request',
  'deny',
  'scope',
  'revoke',
  'remove',
] as const)(
  'host browser device administration cannot manage a peer delegation through %s',
  async (operation) => {
    const h = await createHarness();
    const launcher = await h.request(
      '/.well-known/station/v1/pairing/mint-ui-bootstrap',
      h.json({ secret: h.localGrantSecret() }),
      '127.0.0.1',
    );
    expect(launcher.status).toBe(200);
    const { token } = (await launcher.json()) as { token: string };
    const browser = await h.request(
      '/.well-known/station/v1/pairing/ui-bootstrap',
      {
        ...h.json({ token }),
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      },
      '127.0.0.1',
    );
    expect(browser.status).toBe(200);
    const headers = {
      Origin: ORIGIN,
      Cookie: browser.headers.get('set-cookie')!.split(';')[0],
    };
    if (operation === 'offer' || operation === 'cancel') {
      const response = await h.request('/api/pairing/offers', {
        ...h.json(
          {
            endpoint: ORIGIN,
            kind: 'delegation',
            scope: 'orchestration:read orchestration:operate',
          },
          operation === 'cancel' ? h.operatorCredential : undefined,
        ),
        ...(operation === 'offer'
          ? { headers: { ...headers, 'Content-Type': 'application/json' } }
          : {}),
      });
      if (operation === 'offer') {
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({
          error: 'approval_requires_operator',
        });
      } else {
        expect(response.status).toBe(201);
        const offer = (await response.json()) as DevicePairingOffer;
        const cancelled = await h.request(
          `/api/pairing/offers/${offer.offerId}`,
          { method: 'DELETE', headers },
        );
        expect(cancelled.status).toBe(403);
        expect(await cancelled.json()).toMatchObject({
          error: 'approval_requires_operator',
        });
      }
      return;
    }
    const requested = await h.request(
      '/.well-known/station/v1/pairing/access-request',
      {
        ...h.json({
          deviceName: 'Peer Station',
          kind: 'delegation',
          showsMatchNumber: true,
        }),
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      },
    );
    expect(requested.status).toBe(202);
    const { matchNumber, ...pending } = (await requested.json()) as {
      requestId: string;
      offerId: string;
      proof: string;
      matchNumber: string;
    };
    const confirmPath = `/api/pairing/requests/${pending.requestId}/confirm`;
    if (operation === 'request' || operation === 'deny') {
      // Exercise the bodyless approval path as well as the JSON offer path.
      const response = await h.request(
        operation === 'request'
          ? confirmPath
          : `/api/pairing/requests/${pending.requestId}`,
        { method: operation === 'request' ? 'POST' : 'DELETE', headers },
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: 'approval_requires_operator',
      });
    }
    expect(
      (
        await h.request(
          confirmPath,
          h.json({ matchNumber }, h.operatorCredential),
        )
      ).status,
    ).toBe(200);
    const exchanged = await h.request(
      '/.well-known/station/v1/pairing/exchange',
      h.json(pending),
    );
    expect(exchanged.status).toBe(200);
    const { device } = (await exchanged.json()) as { device: PairedDevice };
    expect(device.kind).toBe('delegation');
    if (operation === 'request' || operation === 'deny') return;
    const devicePath = `/api/pairing/devices/${device.id}`;
    if (operation === 'remove') {
      expect(
        (
          await h.request(devicePath, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${h.operatorCredential}` },
          })
        ).status,
      ).toBe(200);
    }
    const response = await h.request(
      operation === 'scope'
        ? `${devicePath}/scope`
        : operation === 'remove'
          ? `${devicePath}/record`
          : devicePath,
      operation === 'scope'
        ? {
            ...h.json({ scope: ['orchestration:read'] }),
            headers: { ...headers, 'Content-Type': 'application/json' },
          }
        : { method: 'DELETE', headers },
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: 'approval_requires_operator',
    });
  },
);

test('an operator-created invitation grants its assigned access once without a second approval', async () => {
  const h = await createHarness();
  const scope =
    'orchestration:read orchestration:operate terminal:operate coding:exec approval:full-access';
  const created = await h.request(
    '/api/pairing/offers',
    h.json(
      { endpoint: ORIGIN, scope, approval: 'on-create' },
      h.operatorCredential,
    ),
  );
  expect(created.status).toBe(201);
  const offer = (await created.json()) as DevicePairingOffer;
  expect(offer).not.toHaveProperty('preapproved');
  const requested = await h.request(
    '/.well-known/station/v1/pairing/request',
    h.json({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Invited browser',
    }),
  );
  expect(requested.status).toBe(202);
  const pending = (await requested.json()) as DevicePairingRequest;
  expect(pending.status).toBe('confirmed');
  const exchanged = await h.request(
    '/.well-known/station/v1/pairing/exchange',
    h.json({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    }),
  );
  expect(exchanged.status).toBe(200);
  const device = (await exchanged.json()) as {
    credential: string;
    device: PairedDevice;
  };
  expect(device.device.scope).toBe(scope);
  expect(
    h.security.devicePairing.credentialLocality(device.credential),
  ).toBeUndefined();
  // The invitation carried a host shell, so the device is one of the
  // owner's own (owner-device standing): it may invite the next
  // device, but never mint a protected promotion.
  expect(
    (
      await h.request(
        '/api/pairing/offers',
        h.json({ endpoint: ORIGIN }, device.credential),
      )
    ).status,
  ).toBe(201);
  expect(
    (
      await h.request(
        '/api/pairing/offers',
        h.json(
          { endpoint: ORIGIN, scope: 'orchestration:read access:approve' },
          device.credential,
        ),
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await h.request(
        '/.well-known/station/v1/pairing/exchange',
        h.json({
          offerId: offer.offerId,
          proof: offer.challenge,
          requestId: pending.requestId,
        }),
      )
    ).status,
  ).toBe(409);
});

test('cancelled invitations cannot grant access and unsolicited requests cannot approve themselves', async () => {
  const h = await createHarness();
  const created = await h.request(
    '/api/pairing/offers',
    h.json(
      {
        endpoint: ORIGIN,
        scope: 'orchestration:read',
        approval: 'on-create',
      },
      h.operatorCredential,
    ),
  );
  expect(created.status).toBe(201);
  const offer = (await created.json()) as DevicePairingOffer;
  expect(
    (
      await h.request(`/api/pairing/offers/${offer.offerId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${h.operatorCredential}` },
      })
    ).status,
  ).toBe(204);
  expect(
    (
      await h.request(
        '/.well-known/station/v1/pairing/request',
        h.json({
          offerId: offer.offerId,
          proof: offer.challenge,
          deviceName: 'Too late',
        }),
      )
    ).status,
  ).toBe(409);
  const unsolicited = await h.request(
    '/.well-known/station/v1/pairing/access-request',
    {
      ...h.json({
        deviceName: 'Uninvited browser',
        showsMatchNumber: true,
        scope: 'orchestration:read',
        approval: 'on-create',
      }),
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    },
  );
  expect(unsolicited.status).toBe(202);
  const pending = (await unsolicited.json()) as {
    requestId: string;
    offerId: string;
    proof: string;
  };
  const exchange = await h.request(
    '/.well-known/station/v1/pairing/exchange',
    h.json(pending),
  );
  expect(exchange.status).toBe(409);
  expect(await exchange.json()).toMatchObject({
    error: 'request_not_confirmed',
  });
});

/** The namespace the person was shown for the default Codex account. */
const SHOWN_NAMESPACE = (() => {
  const target = defaultAccountTarget('codex', {});
  if (!target.ok) throw new Error('codex has a default account target');
  return credentialNamespaceName(target.engine, target.dir, target.homeEnv);
})();

describe('delegated engine sign-in HTTP admission', () => {
  test('the person at the host reaches the default account login; a device without engine:login and an agent do not', async () => {
    const hostCredentials = new Set<string>();
    const starts = vi.fn();
    const connection = agentConnectionFixture({ id: 'codex', type: 'codex' });
    const harness = await createHarness(
      (app, security) =>
        app.route(
          '/api/connections',
          createAppHomeRoutes({
            connectionService: {
              getConnection: async () => connection,
              getCredentialRecovery: async () => ({
                profiles: [],
                group: { profileRefs: [], enrolledProfileRefs: [] },
                policy: { automatic: false },
                application: { capability: 'restart_resume' },
              }),
            } as never,
            loginCapabilities: async () => ({
              engine: 'codex' as const,
              observedAt: '2026-11-29T00:00:00Z',
              evidence: [],
            }),
            deviceCodeLogins: {
              status: () => undefined,
              cancel: () => undefined,
              start: async () => {
                starts();
                return { kind: 'unsupported', reason: 'fake' };
              },
            } as never,
            accountAuth: async () => ({ state: 'unauthenticated' }),
            isLoginReadCurrent: (request) =>
              isRuntimeRequestPrincipalCurrent(request, security),
          }),
        ),
      hostCredentials,
    );
    const { credential } = await harness.pairDevice('Launcher session');
    const path = '/api/connections/agent/codex/account-login';
    const get = (peer: string) =>
      harness.request(path, cookieInit(credential, 'GET'), peer);

    // The paired session holds no engine:login grant: refused at the boundary.
    expect((await get('203.0.113.42')).status).toBe(403);
    expect(starts).not.toHaveBeenCalled();

    // The same session as the person at the host (home possession): admitted on
    // exactly the account-login and accounts leaves.
    hostCredentials.add(credential);
    const read = await get('203.0.113.42');
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ success: true, data: { login: null } });
    const accounts = await harness.request(
      '/api/connections/agent/codex/accounts?fields=sign-in',
      cookieInit(credential, 'GET'),
      '203.0.113.42',
    );
    expect(accounts.status).toBe(200);
    // The accounts read tells the screen the same thing the route will do.
    expect(
      ((await accounts.json()) as { data: { allowed?: { signIn: boolean } } })
        .data.allowed,
    ).toEqual({ signIn: true });
    const start = await harness.request(
      path,
      { ...cookieInit(credential, 'POST'), body: '{}' },
      '203.0.113.42',
    );
    expect(start.status).not.toBe(403);
    // The host exception is the default account only: a saved profile's
    // sign-in is refused by the handler for the same person, on every method.
    const startsBefore = starts.mock.calls.length;
    for (const method of ['GET', 'POST', 'DELETE'] as const) {
      const profile = await harness.request(
        `${path}?profileRef=work`,
        method === 'POST'
          ? { ...cookieInit(credential, method), body: '{}' }
          : cookieInit(credential, method),
        '203.0.113.42',
      );
      expect(profile.status, `saved profile ${method}`).toBe(403);
    }
    expect(starts.mock.calls.length).toBe(startsBefore);
    // It does not widen to the profile management leaves.
    const profiles = await harness.request(
      '/api/connections/agent/codex/device-code-profiles',
      cookieInit(credential, 'GET'),
      '203.0.113.42',
    );
    expect(profiles.status).toBe(403);
  });

  test('a promoted device reads safe profiles without gaining management access', async () => {
    const recovery: CredentialRecoveryGroupProjection = {
      profiles: [{ ref: 'http-login-read-smoke', label: 'Smoke profile' }],
      group: {
        profileRefs: ['http-login-read-smoke'],
        enrolledProfileRefs: [],
      },
      policy: { automatic: false },
      application: { capability: 'restart_resume' },
    };
    let holdRead = false;
    let releaseRead: (() => void) | undefined;
    const profileReads = vi.fn(async () => {
      if (holdRead)
        await new Promise<void>((resolve) => {
          releaseRead = resolve;
        });
      return recovery;
    });
    const capabilities = vi.fn(async () => ({
      engine: 'codex' as const,
      observedAt: '2026-09-30T00:00:00Z',
      evidence: [
        {
          mechanism: 'device-code' as const,
          observedCommand: ['/private/CLI_ARGUMENT_CANARY', 'login', '--help'],
          observedMatch: '--device-auth',
          argument: '--device-auth',
        },
      ],
    }));
    const mutations = vi.fn(async () => recovery);
    const closedLogins = new DeviceCodeLoginManager();
    closedLogins.cancelAll();
    homes.push(credentialProfileAppHomeDir('codex', 'http-login-read-smoke'));
    const harness = await createHarness((app, security) =>
      app.route(
        '/api/connections',
        createAppHomeRoutes({
          connectionService: {
            getConnection: async () =>
              agentConnectionFixture({ id: 'codex', type: 'codex' }),
            getCredentialRecovery: profileReads,
            upsertCredentialProfile: mutations,
            deleteCredentialProfile: mutations,
            setCredentialProfileEnrollment: mutations,
            setCredentialProfileEnv: mutations,
            setCredentialRecoveryAutomaticPolicy: mutations,
            applyCredentialProfile: async () => ({
              capability: 'unsupported',
              outcome: 'unsupported',
            }),
          },
          loginCapabilities: capabilities,
          deviceCodeLogins: closedLogins,
          accountAuth: async () => ({ state: 'unauthenticated' }),
          accountUsage: async () => ({
            status: 'ok',
            fetchedAt: '2026-10-01T00:00:00Z',
            exhausted: false,
            windows: [{ id: 'five-hour', label: '5 hour', usedPercent: 20 }],
          }),
          isLoginReadCurrent: (request) =>
            isRuntimeRequestPrincipalCurrent(request, security),
        }),
      ),
    );
    const { device, credential } = await harness.pairDevice('Login reader');
    const path = '/api/connections/agent/codex/device-code-profiles';
    const before = await harness.request(
      path,
      cookieInit(credential, 'GET'),
      '203.0.113.42',
    );
    expect(before.status).toBe(403);
    expect(profileReads).not.toHaveBeenCalled();
    // Without engine:login the default account's login is refused at the
    // authority layer, before any manager is reached.
    for (const method of ['GET', 'POST', 'DELETE']) {
      const refused = await harness.request(
        '/api/connections/agent/codex/account-login',
        {
          method,
          headers: {
            Authorization: `Bearer ${credential}`,
            'Content-Type': 'application/json',
          },
          ...(method === 'POST' ? { body: '{}' } : {}),
        },
        '203.0.113.42',
      );
      expect(refused.status, `default account login ${method}`).toBe(403);
    }
    const scopeChange = await harness.request(
      `/api/pairing/devices/${device.id}/scope`,
      harness.json(
        {
          scope: [
            'orchestration:read',
            'orchestration:operate',
            'engine:login',
          ],
          expectedScope: device.scope,
        },
        harness.operatorCredential,
      ),
    );
    expect(scopeChange.status).toBe(200);
    const allowed = await harness.request(
      path,
      cookieInit(credential, 'GET'),
      '203.0.113.42',
    );
    expect(allowed.status).toBe(200);
    const body = await allowed.json();
    expect(body).toEqual({
      success: true,
      data: {
        profiles: [
          {
            ref: 'http-login-read-smoke',
            label: 'Smoke profile',
            authState: 'unauthenticated',
            mechanisms: ['device-code'],
          },
        ],
      },
    });
    expect(JSON.stringify(body)).not.toContain('CLI_ARGUMENT_CANARY');
    const accounts = await harness.request(
      '/api/connections/agent/codex/accounts',
      cookieInit(credential, 'GET'),
      '203.0.113.42',
    );
    expect(accounts.status).toBe(200);
    expect(await accounts.json()).toMatchObject({
      success: true,
      data: {
        engine: 'codex',
        accounts: [
          { ref: null, label: 'Default account' },
          { ref: 'http-login-read-smoke', label: 'Smoke profile' },
        ],
      },
    });
    const usage = await harness.request(
      '/api/connections/agent/codex/account-usage?profileRef=http-login-read-smoke',
      cookieInit(credential, 'GET'),
      '203.0.113.42',
    );
    expect(usage.status).toBe(403);
    const operatorUsage = await harness.request(
      '/api/connections/agent/codex/account-usage?profileRef=http-login-read-smoke',
      { headers: { Authorization: `Bearer ${harness.operatorCredential}` } },
    );
    expect(operatorUsage.status).toBe(200);
    expect(JSON.stringify(await operatorUsage.json())).not.toContain(
      'CLI_ARGUMENT_CANARY',
    );
    const globalLogin = await harness.request(
      '/api/connections/agent/codex/account-login',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${credential}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          attemptId: 'attempt-admission-1',
          namespace: SHOWN_NAMESPACE,
        }),
      },
      '203.0.113.42',
    );
    // With engine:login the default account is admitted like a saved one. The
    // manager here is closed, so the answer is its refusal (409), not a scope
    // failure (403): this proves admission, not a provider login.
    expect(globalLogin.status).toBe(409);
    expect(await globalLogin.json()).toMatchObject({
      data: { outcome: 'closed' },
    });
    const missingAccount = await harness.request(
      '/api/connections/agent/codex/account-usage?profileRef=unregistered',
      cookieInit(harness.operatorCredential, 'GET'),
      '203.0.113.42',
    );
    expect(missingAccount.status).toBe(404);
    for (const [method, suffix] of [
      ['GET', 'credential-recovery'],
      ['GET', 'enrolment/http-login-read-smoke'],
      ['POST', 'credential-recovery/profiles'],
      ['POST', 'credential-recovery/profiles/http-login-read-smoke/import'],
      ['POST', 'credential-recovery/profiles/http-login-read-smoke/apply'],
      ['PUT', 'credential-recovery/policy'],
    ]) {
      const denied = await harness.request(
        `/api/connections/agent/codex/${suffix}`,
        { method, headers: { Authorization: `Bearer ${credential}` } },
        '203.0.113.42',
      );
      expect(denied.status, `${method} ${suffix}`).toBe(403);
    }
    expect(mutations).not.toHaveBeenCalled();
    const operator = await harness.request(path, {
      headers: { Authorization: `Bearer ${harness.operatorCredential}` },
    });
    expect(operator.status).toBe(200);
    expect(
      harness.security.resolveGrantedScope(harness.operatorCredential),
    ).toBe(
      'orchestration:read orchestration:operate terminal:operate access:manage',
    );
    const inference = await harness.request('/api/inference/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${harness.operatorCredential}` },
    });
    expect(inference.status).toBe(403);
    // A closed manager refuses execution; these statuses prove auth admission,
    // not a successful provider login. Scope failure would be 403 instead.
    const loginPath =
      '/api/connections/agent/codex/enrolment/http-login-read-smoke/device-code';
    for (const [loginCredential, peer] of [
      [harness.operatorCredential, OPERATOR_PEER],
      [credential, '203.0.113.42'],
    ]) {
      const start = await harness.request(
        loginPath,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${loginCredential}` },
        },
        peer,
      );
      expect(start.status).toBe(503);
      expect(await start.json()).toMatchObject({ data: { outcome: 'closed' } });
      for (const method of ['GET', 'DELETE']) {
        const status = await harness.request(
          loginPath,
          { method, headers: { Authorization: `Bearer ${loginCredential}` } },
          peer,
        );
        expect(status.status).toBe(404);
      }
    }
    holdRead = true;
    profileReads.mockClear();
    capabilities.mockClear();
    const reading = harness.request(
      path,
      cookieInit(credential, 'GET'),
      '203.0.113.42',
    );
    await vi.waitFor(() => expect(releaseRead).toBeTypeOf('function'));
    const revoke = await harness.request(`/api/pairing/devices/${device.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${harness.operatorCredential}` },
    });
    expect(revoke.status).toBe(200);
    releaseRead?.();
    expect((await reading).status).toBe(403);
    expect(capabilities).not.toHaveBeenCalled();
    profileReads.mockClear();
    const revoked = await harness.request(
      path,
      cookieInit(credential, 'GET'),
      '203.0.113.42',
    );
    expect(revoked.status).toBe(401);
    expect(profileReads).not.toHaveBeenCalled();
  });
});

describe('#3557 Station groups at the HTTP boundary', () => {
  const ELEVATED =
    'orchestration:read orchestration:operate terminal:operate access:approve';

  /** A device tied to a verified Tailscale person, with `scope`. */
  const pairPerson = async (
    harness: Awaited<ReturnType<typeof createHarness>>,
    login: string,
    scope: string,
  ) => {
    const pairing = harness.security.devicePairing;
    const offer = pairing.createOffer({ endpoint: ORIGIN, scope });
    const request = pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: `${login} phone`,
      source: 'tailnet',
      requester: { provider: 'tailscale-serve', login },
    });
    const principalId = `human:tailscale-serve:${login}`;
    pairing.confirmRequest(
      request.requestId,
      { kind: 'presented-credential' },
      { principalId, kind: 'verified-ingress' },
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    return {
      principalId,
      ...pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
      }),
    };
  };

  test("a Member's device holding access:approve is refused an approval; promoting the person admits a device bound to its person, never an unbound one", async () => {
    const harness = await createHarness();
    const casey = await pairPerson(harness, 'casey', ELEVATED);
    const pending = await harness.createPendingRequest(
      'New watch',
      DEVICE_WITHOUT_HOST_SHELL,
    );
    const confirm = (
      receipt: { requestId: string; matchNumber?: string } = pending,
      extra: Record<string, unknown> = {},
    ) =>
      harness.request(
        `/api/pairing/requests/${receipt.requestId}/confirm`,
        {
          ...cookieInit(casey.credential, 'POST'),
          headers: {
            ...cookieInit(casey.credential, 'POST').headers,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            ...extra,
            matchNumber: receipt.matchNumber,
            scope: DEVICE_WITHOUT_HOST_SHELL,
          }),
        },
        '203.0.113.61',
      );
    expect([401, 403]).toContain((await confirm()).status);

    const promoted = await harness.request(
      `/api/pairing/people/${encodeURIComponent(casey.principalId)}/group`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${harness.operatorCredential}`,
        },
        body: JSON.stringify({ group: 'admin' }),
      },
    );
    expect(promoted.status).toBe(200);
    expect(await promoted.json()).toMatchObject({
      person: {
        principalId: casey.principalId,
        group: 'admin',
        assigned: true,
      },
    });
    // Approving a device without naming a person says it
    // is the operator's ("This is my device"), which only the operator
    // answers, so an Admin is still refused an unbound one.
    const unbound = await confirm();
    expect(unbound.status).toBe(403);
    expect(await unbound.json()).toMatchObject({
      error: 'approval_requires_operator',
    });
    // Casey's own new device, asked for from Casey's tailnet login and bound
    // to Casey, is admitted without re-pairing Casey's phone.
    const pairing = harness.security.devicePairing;
    const offer = pairing.createOffer({
      endpoint: ORIGIN,
      scope: DEVICE_WITHOUT_HOST_SHELL,
    });
    const own = pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Casey watch',
      source: 'tailnet',
      requester: { provider: 'tailscale-serve', login: 'casey' },
    });
    const listing = await harness.request(
      '/api/pairing/requests',
      cookieInit(casey.credential, 'GET'),
      '203.0.113.61',
    );
    expect(listing.status).toBe(200);
    expect(await listing.json()).toMatchObject({
      requests: expect.arrayContaining([
        expect.objectContaining({
          requestId: own.requestId,
          deviceOwner: 'person',
        }),
      ]),
    });
    expect((await confirm(own, { bindVerifiedIdentity: false })).status).toBe(
      403,
    );
    const bound = await confirm(own, { bindVerifiedIdentity: true });
    expect(pairing.whoseLogin('casey')).toBe('open');
    expect(bound.status, await bound.clone().text()).toBe(200);
    const watch = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: own.requestId,
    });
    expect(watch.device.principalBinding).toMatchObject({ subject: 'casey' });
  });

  test('a group change the record cannot take is 503, and a non-person is 400; neither changes anyone', async () => {
    const harness = await createHarness();
    const casey = await pairPerson(harness, 'casey', ELEVATED);
    const put = (principalId: string) =>
      harness.request(
        `/api/pairing/people/${encodeURIComponent(principalId)}/group`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${harness.operatorCredential}`,
          },
          body: JSON.stringify({ group: 'admin' }),
        },
      );
    const invalid = await put('device:not-a-person');
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: 'invalid_principal' });

    // The record path is unusable (a directory sits there).
    const recordPath = join(harness.homeDir, 'security', 'station-groups.json');
    rmSync(recordPath, { force: true });
    mkdirSync(recordPath);
    const unavailable = await put(casey.principalId);
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: 'groups_unavailable' });
    expect(harness.security.groupOf(casey.principalId)).toBe('member');
  });

  test("the desktop's local grant lists people but cannot change a group: that needs the operator credential", async () => {
    const harness = await createHarness();
    const casey = await pairPerson(harness, 'casey', ELEVATED);
    const mint = await harness.request(
      '/.well-known/station/v1/pairing/local-grant',
      harness.json({
        secret: harness.localGrantSecret(),
        deviceName: 'Desktop',
      }),
      '127.0.0.1',
    );
    const desktop = (await mint.json()) as { credential: string };
    const authorization = { Authorization: `Bearer ${desktop.credential}` };
    expect(
      (await harness.request('/api/pairing/people', { headers: authorization }))
        .status,
    ).toBe(200);
    const change = await harness.request(
      `/api/pairing/people/${encodeURIComponent(casey.principalId)}/group`,
      {
        method: 'PUT',
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ group: 'admin' }),
      },
    );
    expect(change.status).toBe(403);
    expect(await change.json()).toMatchObject({
      error: { code: 'operator_credential_required' },
    });
    expect(harness.security.groupOf(casey.principalId)).toBe('member');
  });

  test("a person's own device neither lists people nor changes a group", async () => {
    const harness = await createHarness();
    const casey = await pairPerson(harness, 'casey', ELEVATED);
    await harness.security.assignGroup(casey.principalId, 'admin');
    const listed = await harness.request('/api/pairing/people', {
      headers: { Authorization: `Bearer ${harness.operatorCredential}` },
    });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({
      people: [
        {
          principalId: casey.principalId,
          group: 'admin',
          devices: [{ id: casey.device.id, effectiveScope: ELEVATED }],
          canHoldTokens: true,
        },
      ],
    });

    await harness.security.assignGroup(casey.principalId, 'member');
    const devices = await harness.request('/api/pairing/devices', {
      headers: { Authorization: `Bearer ${harness.operatorCredential}` },
    });
    expect(
      ((await devices.json()) as { devices: PairedDevice[] }).devices.find(
        (device) => device.id === casey.device.id,
      ),
    ).toMatchObject({
      scope: ELEVATED,
      effectiveScope:
        'orchestration:read orchestration:operate terminal:operate',
    });
    await harness.security.assignGroup(casey.principalId, 'admin');

    // Casey's own Admin device may approve pairing requests, but never
    // change anyone's group: that is the operator's alone.
    for (const [method, path, body] of [
      ['GET', '/api/pairing/people', undefined],
      [
        'PUT',
        `/api/pairing/people/${encodeURIComponent(casey.principalId)}/group`,
        JSON.stringify({ group: 'admin' }),
      ],
    ] as const) {
      const refused = await harness.request(
        path,
        {
          ...cookieInit(casey.credential, method === 'GET' ? 'GET' : 'POST'),
          method,
          ...(body ? { body } : {}),
        },
        '203.0.113.62',
      );
      expect([401, 403], `${method} ${path}`).toContain(refused.status);
    }
    expect(harness.security.groupOf(casey.principalId)).toBe('admin');
  });
});

describe('#3557 personal access tokens at the HTTP boundary', () => {
  const STANDARD = 'orchestration:read orchestration:operate terminal:operate';
  const pairPerson = async (
    harness: Awaited<ReturnType<typeof createHarness>>,
    login: string,
    scope: string,
  ) => {
    const pairing = harness.security.devicePairing;
    const offer = pairing.createOffer({ endpoint: ORIGIN, scope });
    const request = pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: `${login} phone`,
      source: 'tailnet',
      requester: { provider: 'tailscale-serve', login },
    });
    const principalId = `human:tailscale-serve:${login}`;
    pairing.confirmRequest(
      request.requestId,
      { kind: 'presented-credential' },
      { principalId, kind: 'verified-ingress' },
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    return {
      principalId,
      ...pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
      }),
    };
  };
  const bearer = (credential: string, body?: unknown): RequestInit => ({
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${credential}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  test('a person mints a token from their own device; it reads as them and can do nothing more', async () => {
    const harness = await createHarness();
    const casey = await pairPerson(harness, 'casey', STANDARD);
    const minted = await harness.request(
      '/api/access/tokens',
      bearer(casey.credential, {
        name: 'CI',
        scope: 'orchestration:read orchestration:operate',
      }),
    );
    expect(minted.status).toBe(201);
    const { secret, token } = (await minted.json()) as {
      secret: string;
      token: { id: string; ownerPrincipalId: string };
    };
    expect(token.ownerPrincipalId).toBe(casey.principalId);

    expect(
      (await harness.request('/api/attention', bearer(secret))).status,
    ).toBe(200);
    // A token neither manages tokens nor reaches device management.
    expect(
      (await harness.request('/api/access/tokens', bearer(secret))).status,
    ).toBe(403);
    expect(
      [401, 403].includes(
        (await harness.request('/api/pairing/devices', bearer(secret))).status,
      ),
    ).toBe(true);

    // Never a Project's member administration, whatever its scope.
    const administer = await harness.request(
      '/api/projects/demo/access/invitations',
      bearer(secret, {}),
    );
    expect(administer.status).toBe(403);
    // The same person's device passes the boundary (the harness mounts no
    // Project routes behind it), so the 403 is the token's alone.
    expect(
      (
        await harness.request(
          '/api/projects/demo/access/invitations',
          bearer(casey.credential, {}),
        )
      ).status,
    ).not.toBe(403);

    const listed = await harness.request(
      '/api/access/tokens',
      bearer(casey.credential),
    );
    expect(await listed.json()).toMatchObject({
      tokens: [{ id: token.id, name: 'CI' }],
    });
    const revoked = await harness.request(`/api/access/tokens/${token.id}`, {
      ...bearer(casey.credential),
      method: 'DELETE',
    });
    expect(revoked.status).toBe(200);
    expect(
      (await harness.request('/api/attention', bearer(secret))).status,
    ).toBe(401);
  });

  test('a token never exceeds what the minting device may use, and nothing but a device mints one', async () => {
    const harness = await createHarness();
    // A read-only device cannot reach the mint at all (it needs Operate);
    // a device that operates but cannot read cannot mint a reading token.
    const readOnly = await pairPerson(harness, 'erin', 'orchestration:read');
    expect(
      (
        await harness.request(
          '/api/access/tokens',
          bearer(readOnly.credential, {
            name: 'x',
            scope: 'orchestration:read',
          }),
        )
      ).status,
    ).toBe(403);
    const operateOnly = await pairPerson(
      harness,
      'dana',
      'orchestration:operate',
    );
    const exceeded = await harness.request(
      '/api/access/tokens',
      bearer(operateOnly.credential, {
        name: 'too much',
        scope: 'orchestration:read',
      }),
    );
    expect(exceeded.status).toBe(400);
    expect(await exceeded.json()).toEqual({
      error: { code: 'scope_exceeds_access' },
    });

    const refused = await harness.request(
      '/api/access/tokens',
      bearer(harness.operatorCredential, {
        name: 'x',
        scope: 'orchestration:read',
      }),
    );
    expect(refused.status).toBe(403);
  });

  test('a read-only person revokes a token the operator made for them', async () => {
    const harness = await createHarness();
    const erin = await pairPerson(harness, 'erin', 'orchestration:read');
    const minted = await harness.request(
      `/api/pairing/people/${encodeURIComponent(erin.principalId)}/tokens`,
      bearer(harness.operatorCredential, {
        name: 'Ops',
        scope: 'orchestration:read',
      }),
    );
    expect(minted.status).toBe(201);
    const { secret, token } = (await minted.json()) as {
      secret: string;
      token: { id: string };
    };
    const revoked = await harness.request(`/api/access/tokens/${token.id}`, {
      ...bearer(erin.credential),
      method: 'DELETE',
    });
    expect(revoked.status).toBe(200);
    expect(harness.security.verifyCredential(secret)).toBe(false);
  });

  test('the operator mints for a person; the desktop local grant cannot', async () => {
    const harness = await createHarness();
    const casey = await pairPerson(harness, 'casey', STANDARD);
    const path = `/api/pairing/people/${encodeURIComponent(casey.principalId)}/tokens`;
    const minted = await harness.request(
      path,
      bearer(harness.operatorCredential, {
        name: 'Ops',
        scope: 'orchestration:read orchestration:operate',
        expiresInDays: 30,
      }),
    );
    expect(minted.status).toBe(201);
    const { secret } = (await minted.json()) as { secret: string };
    expect(harness.security.identifyDevice(secret)?.principalBinding).toEqual(
      casey.device.principalBinding,
    );

    // The token outlives Casey's last device; Casey stays listed with it.
    const operator = { Authorization: `Bearer ${harness.operatorCredential}` };
    expect(
      (
        await harness.request(`/api/pairing/devices/${casey.device.id}`, {
          method: 'DELETE',
          headers: operator,
        })
      ).status,
    ).toBe(200);
    expect(harness.security.verifyCredential(secret)).toBe(true);
    const people = (await (
      await harness.request('/api/pairing/people', { headers: operator })
    ).json()) as {
      people: { principalId: string; tokens: { name: string }[] }[];
    };
    expect(
      people.people.find((person) => person.principalId === casey.principalId),
    ).toMatchObject({ tokens: [{ name: 'Ops' }], canHoldTokens: false });

    // Keeping one is the operator's too, and only for one that waits for it.
    const [{ id }] = harness.security.devicePairing.listPersonalTokens(
      casey.principalId,
    );
    const keep = (credential: string) =>
      harness.request(`${path}/${id}/keep`, bearer(credential, {}));
    expect((await keep(harness.operatorCredential)).status).toBe(404);
    expect((await keep(secret)).status).toBe(403);

    const mint = await harness.request(
      '/.well-known/station/v1/pairing/local-grant',
      harness.json({
        secret: harness.localGrantSecret(),
        deviceName: 'Desktop',
      }),
      '127.0.0.1',
    );
    const desktop = (await mint.json()) as { credential: string };
    const refused = await harness.request(
      path,
      bearer(desktop.credential, {
        name: 'x',
        scope: 'orchestration:read',
      }),
    );
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      error: { code: 'operator_credential_required' },
    });
  });
});

describe('the owner’s own access tokens', () => {
  const body = { name: 'Backup', scope: 'orchestration:read' };

  test('are made on their phone, and are one entry in People without a group', async () => {
    const harness = await createHarness();
    const operator = { Authorization: `Bearer ${harness.operatorCredential}` };
    const phone = await harness.pairDevice('Phone');
    const send = (credential: string, extra: Record<string, string> = {}) =>
      harness.request('/api/access/tokens', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${credential}`,
          'Content-Type': 'application/json',
          ...extra,
        },
        body: JSON.stringify(body),
      });

    // Not by an agent, whatever credential it holds.
    expect(
      (
        await send(phone.credential, {
          [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL,
        })
      ).status,
    ).toBe(403);
    // Nor by the app on this computer: any program here can have its credential.
    const desktop = (await (
      await harness.request(
        '/.well-known/station/v1/pairing/local-grant',
        harness.json({
          secret: harness.localGrantSecret(),
          deviceName: 'Desktop',
        }),
        '127.0.0.1',
      )
    ).json()) as { credential: string };
    expect((await send(desktop.credential)).status).toBe(403);
    expect(harness.security.devicePairing.listPersonalTokens()).toEqual([]);

    const made = await send(phone.credential);
    expect(made.status).toBe(201);
    const { token, secret } = (await made.json()) as {
      token: { id: string };
      secret: string;
    };
    expect(harness.security.identifyDevice(secret)?.principalBinding).toBe(
      undefined,
    );
    expect(harness.security.credentialHasOwnerStanding(secret)).toBe(false);

    const listed = await harness.request('/api/pairing/people', {
      headers: operator,
    });
    const { people } = (await listed.json()) as {
      people: { principalId: string }[];
    };
    expect(people).toEqual([
      expect.objectContaining({
        stationOwner: true,
        devices: [],
        canHoldTokens: false,
        tokens: [expect.objectContaining({ id: token.id, name: 'Backup' })],
      }),
    ]);

    const path = `/api/pairing/people/${encodeURIComponent(people[0]!.principalId)}`;
    const group = await harness.request(`${path}/group`, {
      method: 'PUT',
      headers: { ...operator, 'Content-Type': 'application/json' },
      body: JSON.stringify({ group: 'member' }),
    });
    expect(group.status).toBe(400);
    const revoked = await harness.request(`${path}/tokens/${token.id}`, {
      method: 'DELETE',
      headers: operator,
    });
    expect(revoked.status).toBe(200);
    expect(harness.security.verifyCredential(secret)).toBe(false);
  });
});

test.each(['operator', 'promoted device', 'local grant'] as const)(
  'a %s can approve only with the right number',
  async (role) => {
    const h = await createHarness();
    let credential = h.operatorCredential;
    if (role === 'promoted device') {
      const paired = await h.pairDevice('Approver');
      h.security.devicePairing.setDeviceApprovalAuthority(
        paired.device.id,
        true,
        { kind: 'presented-credential' },
      );
      credential = paired.credential;
    } else if (role === 'local grant') {
      const minted = await h.request(
        '/.well-known/station/v1/pairing/local-grant',
        h.json({ secret: h.localGrantSecret(), deviceName: 'Approver' }),
        '127.0.0.1',
      );
      expect(minted.status).toBe(200);
      credential = ((await minted.json()) as { credential: string }).credential;
    }
    // RD-1: no host shell asked for, which only an owner device approves.
    const kept = await h.createPendingRequest(
      'Matching device',
      DEVICE_WITHOUT_HOST_SHELL,
    );
    const turnedDown = await h.createPendingRequest(
      'Other device',
      DEVICE_WITHOUT_HOST_SHELL,
    );
    expect(kept.matchNumber).toMatch(/^[0-9]{6}$/);
    expect(turnedDown.matchNumber).toMatch(/^[0-9]{6}$/);
    expect(kept.matchNumber).not.toBe(turnedDown.matchNumber);
    const confirm = (requestId: string, body: Record<string, unknown>) =>
      h.request(
        `/api/pairing/requests/${requestId}/confirm`,
        h.json(body, credential),
      );
    const exchange = (receipt: typeof kept, proof = receipt.proof) =>
      h.request(
        '/.well-known/station/v1/pairing/exchange',
        h.json({
          requestId: receipt.requestId,
          offerId: receipt.offerId,
          proof,
        }),
      );
    for (const { body, error } of [
      { body: {}, error: 'match_number_required' },
      { body: { matchNumber: '12345' }, error: 'match_number_invalid' },
    ]) {
      const refused = await confirm(kept.requestId, body);
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ error });
      const pending = await exchange(kept);
      expect(pending.status).toBe(409);
      expect(await pending.json()).toEqual({ error: 'request_not_confirmed' });
    }
    const mismatch = await confirm(turnedDown.requestId, {
      matchNumber: kept.matchNumber,
    });
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toMatchObject({
      error: 'match_number_mismatch',
    });
    const wrongProof = await exchange(turnedDown, 'another-proof');
    expect(await wrongProof.json()).not.toHaveProperty('reason');
    const denial = await exchange(turnedDown);
    expect(denial.status).toBe(403);
    expect(await denial.json()).toEqual({
      error: 'request_denied',
      reason: 'match_mismatch',
    });
    expect(
      (
        await confirm(turnedDown.requestId, {
          matchNumber: turnedDown.matchNumber,
        })
      ).status,
    ).toBe(409);
    const records = h.audits.filter(
      (audit) => audit.event === 'station.pairing.match_mismatch',
    );
    expect(records).toHaveLength(1);
    expect(Object.keys(records[0]!).sort()).toEqual([
      'approver',
      'event',
      'source',
      'timestamp',
    ]);
    expect(
      (await confirm(kept.requestId, { matchNumber: kept.matchNumber })).status,
    ).toBe(200);
    expect((await exchange(kept)).status).toBe(200);
  },
);

test('the Station assigns the number on both request routes even when the requester sends one', async () => {
  const harness = await createHarness();
  const offerResult = await harness.request(
    '/api/pairing/offers',
    harness.json({ endpoint: ORIGIN }, harness.operatorCredential),
  );
  expect(offerResult.status).toBe(201);
  const offer = (await offerResult.json()) as DevicePairingOffer;
  const claim = await harness.request(
    '/.well-known/station/v1/pairing/request',
    harness.json({
      deviceName: 'Code device',
      offerId: offer.offerId,
      proof: offer.challenge,
      showsMatchNumber: true,
      matchNumber: 'from-requester',
    }),
  );
  const access = await harness.request(
    '/.well-known/station/v1/pairing/access-request',
    {
      ...harness.json({
        deviceName: 'Access device',
        showsMatchNumber: true,
        matchNumber: 'from-requester',
      }),
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    },
  );
  expect(claim.status).toBe(202);
  expect(access.status).toBe(202);
  expect(claim.headers.get('cache-control')).toBe('no-store');
  expect(access.headers.get('cache-control')).toBe('no-store');
  const codeReceipt = (await claim.json()) as DevicePairingCodeRequestResponse;
  const accessReceipt = (await access.json()) as {
    offerId: string;
    proof: string;
    requestId: string;
    matchNumber: string;
  };
  expect(codeReceipt.matchNumber).toMatch(/^[0-9]{6}$/);
  expect(accessReceipt.matchNumber).toMatch(/^[0-9]{6}$/);
  expect(codeReceipt.matchNumber).not.toBe(accessReceipt.matchNumber);
  const list = await harness.request('/api/pairing/requests', {
    headers: { Authorization: `Bearer ${harness.operatorCredential}` },
  });
  expect(list.status).toBe(200);
  for (const item of (
    (await list.json()) as { requests: DevicePairingRequest[] }
  ).requests)
    expect(item).not.toHaveProperty('matchNumber');
  for (const receipt of [
    { ...codeReceipt, proof: offer.challenge },
    accessReceipt,
  ]) {
    const before = await harness.request(
      '/.well-known/station/v1/pairing/exchange',
      harness.json({
        offerId: receipt.offerId,
        proof: receipt.proof,
        requestId: receipt.requestId,
      }),
    );
    expect(before.status).toBe(409);
    expect(await before.json()).toEqual({ error: 'request_not_confirmed' });
    const confirm = await harness.request(
      `/api/pairing/requests/${receipt.requestId}/confirm`,
      harness.json(
        { matchNumber: receipt.matchNumber },
        harness.operatorCredential,
      ),
    );
    expect(confirm.status).toBe(200);
    const exchange = await harness.request(
      '/.well-known/station/v1/pairing/exchange',
      harness.json({
        offerId: receipt.offerId,
        proof: receipt.proof,
        requestId: receipt.requestId,
      }),
    );
    expect(exchange.status).toBe(200);
  }
});

test('the tray endpoint can no longer approve, and still lists and denies the request', async () => {
  const h = await createHarness();
  const pending = await h.createPendingRequest('Tray review test device');
  const tray = (action: 'list' | 'approve' | 'deny') =>
    h.request(
      '/.well-known/station/v1/pairing/local-access',
      h.json({
        secret: h.localGrantSecret(),
        action,
        ...(action === 'list' ? {} : { requestId: pending.requestId }),
      }),
      '127.0.0.1',
    );
  const refused = await tray('approve');
  expect(refused.status).toBe(400);
  expect(await refused.json()).toMatchObject({ error: 'review_in_station' });
  const list = await tray('list');
  expect(list.status).toBe(200);
  expect(await list.json()).toMatchObject({
    requests: [{ requestId: pending.requestId, status: 'pending' }],
  });
  const exchange = () =>
    h.request(
      '/.well-known/station/v1/pairing/exchange',
      h.json({
        offerId: pending.offerId,
        requestId: pending.requestId,
        proof: pending.proof,
      }),
    );
  expect((await exchange()).status).toBe(409);
  expect((await tray('deny')).status).toBe(200);
  const denied = await exchange();
  expect(denied.status).toBe(403);
  expect(await denied.json()).toEqual({ error: 'request_denied' });
});

test('only a declared requester can claim a waiting offer, and an older requester can claim a preapproved one', async () => {
  const h = await createHarness();
  const createOffer = async (approval?: 'on-create') => {
    const response = await h.request(
      '/api/pairing/offers',
      h.json(
        {
          endpoint: ORIGIN,
          ...(approval ? { approval, scope: 'orchestration:read' } : {}),
        },
        h.operatorCredential,
      ),
    );
    expect(response.status).toBe(201);
    return (await response.json()) as DevicePairingOffer;
  };
  const waiting = await createOffer();
  const claim = (
    offer: DevicePairingOffer,
    declaration: Record<string, unknown>,
  ) =>
    h.request(
      '/.well-known/station/v1/pairing/request',
      h.json({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Waiting device',
        ...declaration,
      }),
    );
  for (const declaration of [
    {},
    { showsMatchNumber: false },
    { showsMatchNumber: 'true' },
    { showsMatchNumber: 1 },
  ]) {
    const code = await claim(waiting, declaration);
    expect(code.status).toBe(400);
    expect(await code.json()).toMatchObject({ error: 'update_required' });
    const access = await h.request(
      '/.well-known/station/v1/pairing/access-request',
      {
        ...h.json({ deviceName: 'Waiting device', ...declaration }),
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      },
    );
    expect(access.status).toBe(400);
    expect(await access.json()).toMatchObject({ error: 'update_required' });
    expect(h.security.devicePairing.listRequests()).toHaveLength(0);
  }
  const current = await claim(waiting, { showsMatchNumber: true });
  expect(current.status).toBe(202);
  expect(await current.json()).toMatchObject({
    matchNumber: expect.stringMatching(/^[0-9]{6}$/),
  });
  const invitation = await createOffer('on-create');
  const older = await claim(invitation, {});
  expect(older.status).toBe(202);
  const preapproved = (await older.json()) as DevicePairingCodeRequestResponse;
  expect(preapproved).not.toHaveProperty('matchNumber');
  const exchange = () =>
    h.request(
      '/.well-known/station/v1/pairing/exchange',
      h.json({
        requestId: preapproved.requestId,
        offerId: invitation.offerId,
        proof: invitation.challenge,
      }),
    );
  expect((await exchange()).status).toBe(200);
  expect((await exchange()).status).not.toBe(200);
});

/**
 * What a device prepared that gives access, and nobody has used yet, stops
 * working when that device is removed or loses the right to give it. It is
 * checked again when it is used, so a missed cancel is not enough to get in,
 * and it never gives more than its maker still has.
 */
describe('access a removed or narrowed device prepared', () => {
  const STANDARD = 'orchestration:read orchestration:operate terminal:operate';
  /** Exactly what the Station app asks for. */
  const APP = `${STANDARD} coding:exec approval:full-access`;
  type Harness = Awaited<ReturnType<typeof createHarness>>;
  type Paired = { device: PairedDevice; credential: string };

  const exchange = (h: Harness, proof: Record<string, string>) =>
    h.request('/.well-known/station/v1/pairing/exchange', h.json(proof));
  /** An access request as the app sends it, with the proof its device keeps. */
  const ask = async (h: Harness, name: string, scope: string) => {
    const response = await h.request(
      '/.well-known/station/v1/pairing/access-request',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          deviceName: name,
          scope,
          showsMatchNumber: true,
        }),
      },
    );
    expect(response.status).toBe(202);
    const { offerId, proof, requestId, matchNumber } =
      (await response.json()) as Record<string, string>;
    return { matchNumber, proof: { offerId, proof, requestId } };
  };
  const approve = async (
    h: Harness,
    pending: Awaited<ReturnType<typeof ask>>,
    credential: string,
  ) => {
    const response = await h.request(
      `/api/pairing/requests/${pending.proof.requestId}/confirm`,
      // The approver ticks everything the app asks for.
      h.json({ matchNumber: pending.matchNumber, scope: APP }, credential),
    );
    expect(response.status, await response.clone().text()).toBe(200);
  };
  const phone = async (h: Harness, name = 'Phone'): Promise<Paired> => {
    const pending = await ask(h, name, APP);
    await approve(h, pending, h.operatorCredential);
    const response = await exchange(h, pending.proof);
    expect(response.status).toBe(200);
    const paired = (await response.json()) as Paired;
    // Every case below starts from a phone that really holds all of it.
    expect(paired.device.scope).toBe(APP);
    return paired;
  };
  const makeCode = async (h: Harness, credential: string) => {
    const response = await h.request(
      '/api/pairing/offers',
      h.json(
        { endpoint: ORIGIN, approval: 'on-create', scope: STANDARD },
        credential,
      ),
    );
    expect(response.status, await response.clone().text()).toBe(201);
    const { offerId, challenge } =
      (await response.json()) as DevicePairingOffer;
    return { offerId, proof: challenge };
  };
  const claim = (h: Harness, code: { offerId: string; proof: string }) =>
    h.request(
      '/.well-known/station/v1/pairing/request',
      h.json({ ...code, deviceName: 'Back again', showsMatchNumber: true }),
    );
  /** Uses a code from start to finish; the new credential, or undefined. */
  const redeemCode = async (
    h: Harness,
    code: { offerId: string; proof: string },
  ) => {
    const claimed = await claim(h, code);
    if (!claimed.ok) return undefined;
    const { requestId } = (await claimed.json()) as { requestId: string };
    return collect(h, { ...code, requestId });
  };
  const collect = async (h: Harness, proof: Record<string, string>) => {
    const response = await exchange(h, proof);
    return response.ok ? ((await response.json()) as Paired) : undefined;
  };
  const remove = async (h: Harness, device: PairedDevice) => {
    const response = await h.request(`/api/pairing/devices/${device.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${h.operatorCredential}` },
    });
    expect(response.status).toBe(200);
  };
  const narrow = async (h: Harness, device: PairedDevice, scope: string) => {
    const response = await h.request(
      `/api/pairing/devices/${device.id}/scope`,
      h.json({ scope: scope.split(' ') }, h.operatorCredential),
    );
    expect(response.status, await response.clone().text()).toBe(200);
  };
  const activeNames = (h: Harness) =>
    h.security.devicePairing
      .listDevices()
      .filter((device) => device.revokedAt === null)
      .map((device) => device.name);

  const endings: Array<
    [string, (h: Harness, device: PairedDevice) => Promise<void>]
  > = [
    ['is removed', remove],
    [
      'only loses the right to manage pairing',
      (h, device) => narrow(h, device, 'orchestration:read'),
    ],
  ];

  test('control: a phone that keeps its access can add a device both ways', async () => {
    const h = await createHarness(undefined, new Set(), true);
    const maker = await phone(h);
    expect(
      await redeemCode(h, await makeCode(h, maker.credential)),
    ).toBeDefined();
    const pending = await ask(h, 'Second phone', APP);
    await approve(h, pending, maker.credential);
    expect((await collect(h, pending.proof))?.device.scope).toBe(APP);
  });

  test("control: the operator's own code keeps working when some other device is removed", async () => {
    const h = await createHarness(undefined, new Set(), true);
    const other = await phone(h);
    const code = await makeCode(h, h.operatorCredential);
    await remove(h, other.device);
    expect(await redeemCode(h, code)).toBeDefined();
  });

  describe.each(endings)('when the device %s', (_name, end) => {
    test('a code it made gives nobody access', async () => {
      const h = await createHarness(undefined, new Set(), true);
      const maker = await phone(h);
      const code = await makeCode(h, maker.credential);
      await end(h, maker.device);
      expect(await redeemCode(h, code)).toBeUndefined();
      expect(activeNames(h)).not.toContain('Back again');
    });

    test('a code it made that was claimed, but not collected, gives nobody access', async () => {
      const h = await createHarness(undefined, new Set(), true);
      const maker = await phone(h);
      const code = await makeCode(h, maker.credential);
      const claimed = await claim(h, code);
      expect(claimed.status).toBe(202);
      const { requestId } = (await claimed.json()) as { requestId: string };
      await end(h, maker.device);
      expect(await collect(h, { ...code, requestId })).toBeUndefined();
      expect(activeNames(h)).not.toContain('Back again');
    });

    test('a request it approved, not collected yet, gives nobody access', async () => {
      const h = await createHarness(undefined, new Set(), true);
      const maker = await phone(h);
      const pending = await ask(h, 'Second phone', APP);
      await approve(h, pending, maker.credential);
      await end(h, maker.device);
      expect(await collect(h, pending.proof)).toBeUndefined();
      expect(activeNames(h)).not.toContain('Second phone');
    });
  });

  test('a device it approved stays, says who approved it, and is named when it is removed', async () => {
    const h = await createHarness(undefined, new Set(), true);
    const maker = await phone(h);
    const pending = await ask(h, 'Second phone', APP);
    await approve(h, pending, maker.credential);
    const second = await collect(h, pending.proof);
    const listed = async () =>
      (
        (await (
          await h.request('/api/pairing/devices', {
            headers: { Authorization: `Bearer ${h.operatorCredential}` },
          })
        ).json()) as { devices: PairedDevice[] }
      ).devices;
    expect(
      (await listed()).find((device) => device.id === second?.device.id)
        ?.approvedBy,
    ).toEqual({
      kind: 'device',
      deviceId: maker.device.id,
      deviceName: maker.device.name,
    });
    // The operator's own approval says so; the maker itself was approved by
    // the operator.
    expect(
      (await listed()).find((device) => device.id === maker.device.id)
        ?.approvedBy,
    ).toEqual({ kind: 'operator' });
    const removed = await h.request(`/api/pairing/devices/${maker.device.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${h.operatorCredential}` },
    });
    expect(removed.status).toBe(200);
    expect(((await removed.json()) as PairedDevice).preparedAccess).toEqual({
      devices: [{ id: second!.device.id, name: 'Second phone' }],
      grants: [],
    });
    // It stays: removing the approver is the owner's choice to follow up.
    expect(activeNames(h)).toContain('Second phone');
  });

  test('a request it approved gives no more than its approver still has when collected', async () => {
    const h = await createHarness(undefined, new Set(), true);
    const maker = await phone(h);
    const pending = await ask(h, 'Second phone', APP);
    await approve(h, pending, maker.credential);
    // Still an owner device, but it may no longer run commands or skip prompts.
    await narrow(h, maker.device, STANDARD);
    const collected = await collect(h, pending.proof);
    // Refusing it and giving less both keep the rule.
    for (const extra of ['coding:exec', 'approval:full-access'])
      expect(collected?.device.scope.split(' ') ?? []).not.toContain(extra);
  });
});

describe('access a device tied to a person makes', () => {
  const STANDARD = 'orchestration:read orchestration:operate terminal:operate';
  type Harness = Awaited<ReturnType<typeof createHarness>>;
  const pairCasey = (h: Harness, scope?: string) => {
    const pairing = h.security.devicePairing;
    const offer = pairing.createOffer({
      endpoint: ORIGIN,
      ...(scope ? { scope } : {}),
    });
    const pending = pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Casey phone',
      source: 'tailnet',
      requester: { provider: 'tailscale-serve', login: 'casey' },
    });
    const principalId = 'human:tailscale-serve:casey';
    pairing.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      { principalId, kind: 'verified-ingress' },
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    return {
      principalId,
      ...pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
      }),
    };
  };
  const mint = (h: Harness, credential: string) =>
    h.request(
      '/api/access/tokens',
      h.json({ name: 'CI', scope: 'orchestration:read' }, credential),
    );
  const reads = async (h: Harness, credential: string) =>
    (
      await h.request('/api/attention', {
        headers: { Authorization: `Bearer ${credential}` },
      })
    ).status;

  test.each([
    ['standard access', STANDARD],
    ['the default grant', undefined],
  ])(
    'it can neither make a pairing code nor approve a request, with %s',
    async (_name, scope) => {
      const h = await createHarness(undefined, new Set(), true);
      const casey = pairCasey(h, scope);
      expect(await reads(h, casey.credential)).toBe(200);
      const code = await h.request(
        '/api/pairing/offers',
        h.json(
          { endpoint: ORIGIN, approval: 'on-create', scope: STANDARD },
          casey.credential,
        ),
      );
      expect([401, 403]).toContain(code.status);
      const pending = await h.createPendingRequest('Second phone', STANDARD);
      const approval = await h.request(
        `/api/pairing/requests/${pending.requestId}/confirm`,
        h.json({ matchNumber: pending.matchNumber }, casey.credential),
      );
      expect([401, 403]).toContain(approval.status);
    },
  );

  test('a personal token it made ends with it, and only with it', async () => {
    const h = await createHarness(undefined, new Set(), true);
    const first = pairCasey(h, STANDARD);
    const second = pairCasey(h, STANDARD);
    const secretOf = async (credential: string) =>
      ((await (await mint(h, credential)).json()) as { secret: string }).secret;
    const fromFirst = await secretOf(first.credential);
    const fromSecond = await secretOf(second.credential);
    expect(await reads(h, fromFirst)).toBe(200);
    h.security.devicePairing.revokeDevice(
      first.device.id,
      'operator-credential',
    );
    expect({
      madeByRemoved: await reads(h, fromFirst),
      madeByKept: await reads(h, fromSecond),
    }).toEqual({ madeByRemoved: 401, madeByKept: 200 });
  });

  test('a personal token still being made when it is removed is never created', async () => {
    const h = await createHarness(undefined, new Set(), true);
    const casey = pairCasey(h, STANDARD);
    // Control: the same request succeeds, and creates the store.
    expect((await mint(h, casey.credential)).status).toBe(201);
    const release = await acquireFileMutationLockAsync(
      `${join(h.homeDir, 'security', PERSONAL_TOKENS_FILE)}.mutation`,
    );
    const waiting = mint(h, casey.credential);
    try {
      // The request has passed its checks and waits for the store's lock.
      await new Promise((resolve) => setTimeout(resolve, 150));
      h.security.devicePairing.revokeDevice(
        casey.device.id,
        'operator-credential',
      );
    } finally {
      await release();
    }
    // Refused, so the secret never reaches anybody.
    expect((await waiting).status).not.toBe(201);
  });
});
