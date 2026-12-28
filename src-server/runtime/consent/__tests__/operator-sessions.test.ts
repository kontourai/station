import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import {
  type DevicePairingCodeRequestResponse,
  PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
  PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH,
  PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
  PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
} from '@kontourai/station-contracts';
import {
  WRITTEN_FOR_HEADER,
  WRITTEN_FOR_SOMEBODY_ELSE_CODE,
} from '@kontourai/station-contracts/application-session';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  DEVICE_PAIRING_BROWSER_COOKIE_DELIVERY,
  PUBLIC_STATION_HANDSHAKE_PATH,
  pairingScopePresetString,
  parsePairingScope,
} from '@kontourai/station-contracts/environment-security';
import { normalizeMatchNumberEntry } from '@kontourai/station-contracts/pairing-copy';
import * as fileLocks from '@kontourai/station-shared/lifecycle-events';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  authenticatedFetch,
  StationHttpError,
  setClientCredentialResolver,
} from '../../../../packages/sdk/src/client/http.js';
import {
  fetchAllowedAddresses,
  fetchPairedDevices,
} from '../../../../packages/sdk/src/query-domains/devicePairingRequests.js';
import { readJson } from '../../../__test-utils__/read-json.js';
import { SoftwareAuthenticator } from '../../../__test-utils__/software-authenticator.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { AllowedAddressStore } from '../../../security/allowed-addresses.js';
import * as outsideGuard from '../../../security/outside-agent-release-guard.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  isBoundRuntimeLocalOperator,
  isRuntimeRequestPrincipalCurrent,
  runtimeRequestPrincipalMayAccessHttpRoute,
} from '../../../security/runtime-request-security.js';
import {
  createStationOriginPolicy,
  isAddedAddressRequest,
} from '../../../security/station-browser-origins.js';
import { ConsentChannelService } from '../../../services/consent/consent-channel.js';
import { DeploymentAuthenticationService } from '../../../services/identity/deployment-authentication-service.js';
import { OperatorPasskeyEnrollmentService } from '../../../services/identity/operator-passkey-enrollment.js';
import { LazyOperatorPasskeyRegistry } from '../../../services/identity/operator-passkey-registry.js';
import {
  OPERATOR_SESSION_ABSOLUTE_MS,
  OPERATOR_SESSION_IDLE_MS,
  OperatorSessionService,
} from '../../../services/identity/operator-sessions.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import type { EventBus } from '../../../services/orchestration/event-bus.js';
import { DEVICE_OWNER_REVIEW_FILE } from '../../../services/ssh/device-owner-review.js';
import type { DevicePairingService } from '../../../services/ssh/device-pairing-service.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../../tools/station-control-shared.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_INGRESS_IDENTITY_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../../utils/internal-api-token.js';
import type { Logger } from '../../../utils/logger.js';
import { installAccountBoundDeviceGate } from '../../bootstrap/account-bound-device-gate.js';
import { createOrchestrationRequestPrincipalResolver } from '../../bootstrap/orchestration-request-principal.js';
import { configureRuntimeHttp } from '../../bootstrap/runtime-http.js';
import { installWrittenForGuard } from '../../bootstrap/written-for-guard.js';
import {
  configureDevicePairingHostRoutes,
  configureDevicePairingPublicRoutes,
  configurePublicDiscoveryCors,
} from '../../routes/runtime-routes.js';
import { createConsentApp } from '../consent-listener.js';

const ORIGIN = 'https://station.example.test:8443';
const APP = 'https://station.example.test';
const makeTemp = trackTempDirs();
const registries: LazyOperatorPasskeyRegistry[] = [];
afterEach(() => {
  setClientCredentialResolver(undefined);
  vi.restoreAllMocks();
  for (const registry of registries.splice(0)) registry.close();
});

/** The Station's origin policy as production composes it: start-up origins, with the stored list for pairing alone. */
function addressPolicy(store: AllowedAddressStore) {
  return createStationOriginPolicy({
    configured: [APP],
    pairingOnly: () => store.origins(),
  });
}

async function build(
  options: {
    origin?: string | null;
    hosted?: boolean;
    accountBound?: boolean;
    firstScope?: string;
    resolveOrigin?: () => string | null;
    /** Mounts the allowed-address routes over this store. */
    allowedAddresses?: AllowedAddressStore;
    /**
     * RD-2: reopen the home as an upgrade from a Station older than the
     * device owner review does, deciding as if another person exists, so the
     * paired devices await the operator's answer.
     */
    legacyOwnerReview?: boolean;
    earlierCasey?: 'mine' | 'theirs';
  } = {},
) {
  const home = makeTemp('station-operator-session-');
  const clock = { now: 1_800_000_000_000 };
  let security = new EnvironmentSecurityService({
    homeDir: home,
    now: () => clock.now,
  });
  const operator = await security.initialize();
  let pairing = security.devicePairing;
  // `authenticateCalls` counts how often account authentication actually ran.
  const account = {
    disabled: false,
    subject: 'operator',
    authenticateCalls: 0,
  };
  const issuer = 'urn:station:operator-session-test';
  pairing.setAccountDirectory({
    issuer,
    standing: () => (account.disabled ? 'disabled' : 'current'),
    list: () => [],
  });
  function pair(
    name: string,
    scope = 'orchestration:read',
    kind: 'device' | 'delegation' = 'device',
    accountBound = false,
    localGrant: boolean | 'ui-bootstrap' = false,
  ) {
    const offer = pairing.createOffer({ endpoint: APP, scope, kind });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: name,
      source: 'pairing-code',
      requesterPosition: 'unproven',
      ...(accountBound
        ? {
            accountCandidate: {
              issuer,
              subject: 'operator',
              displayName: 'Operator',
            },
            accountCandidateSessionId: 'account-session',
          }
        : {}),
    });
    pairing.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      accountBound
        ? { principalId: 'human:local:operator', kind: 'account' }
        : undefined,
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    return pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
      ...(localGrant
        ? {
            locality: 'home-possession' as const,
            mintKind:
              localGrant === 'ui-bootstrap'
                ? ('ui-bootstrap' as const)
                : ('local-grant' as const),
          }
        : {}),
    });
  }
  const first = pair(
    'Operator browser',
    options.firstScope ?? 'orchestration:read',
    'device',
    options.accountBound,
  );
  const second = pair('Other browser');
  // An earlier home kept the device binding but had no login answers.
  const earlierCasey = options.earlierCasey
    ? pairCasey(pairing, options.earlierCasey)
    : undefined;
  if (options.legacyOwnerReview || earlierCasey) {
    rmSync(join(home, 'security', DEVICE_OWNER_REVIEW_FILE));
    security = new EnvironmentSecurityService({
      homeDir: home,
      now: () => clock.now,
    });
    await security.initialize();
    pairing = security.devicePairing;
    pairing.setAccountDirectory({
      issuer,
      standing: () => (account.disabled ? 'disabled' : 'current'),
      list: () => [],
    });
    pairing.reconcileDeviceOwners({ otherPeopleExist: true });
    // The operator's own browser, already confirmed; the other one waits.
    pairing.answerDeviceOwner(first.device.id, 'owners');
  }
  const registry = new LazyOperatorPasskeyRegistry(home, () => clock.now);
  registries.push(registry);
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  const sessionService = new OperatorSessionService({
    registry,
    get origin() {
      return options.resolveOrigin ? options.resolveOrigin() : origin;
    },
    now: () => clock.now,
    identifyDevice: (credential) => security.identifyDevice(credential),
    epoch: () =>
      security.pseudonymizePairingAuditSource('operator-session-epoch.v1'),
    available: () => !options.hosted,
  });
  const enrollment = new OperatorPasskeyEnrollmentService({
    registry,
    origin,
    now: () => clock.now,
  });
  const channel = new ConsentChannelService({
    trustedOrigin: origin,
    now: () => clock.now,
  });
  channel.markListening(4321);
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
  } as unknown as Logger;
  const consent = createConsentApp({
    channel,
    logger,
    credentials: security,
    passkeys: enrollment,
    sessions: sessionService,
  });
  const api = new Hono();
  // The account provider is the fixture boundary; real HTTP admission and
  // account-device policy consume its resolved session.
  const accountAuthentication = new DeploymentAuthenticationService(
    {
      version: 'station.authentication/v1',
      issuer,
      displayName: 'Fixture account',
      sessionCookies: ['fixture_account'],
      endpoints: [{ path: '/logout', methods: ['POST'], operation: 'logout' }],
      authenticate: async () => {
        account.authenticateCalls += 1;
        return account.disabled
          ? { kind: 'invalid', reason: 'revoked' }
          : {
              kind: 'authenticated',
              session: {
                subject: account.subject,
                displayName: 'Operator',
                sessionId: 'account-session',
                authenticatedAt: new Date(clock.now - 1000).toISOString(),
                expiresAt: new Date(clock.now + 60_000).toISOString(),
                contacts: [],
              },
            };
      },
      sessionReferences: {
        verify: async (sessionId) =>
          account.disabled || sessionId !== 'account-session'
            ? { kind: 'invalid', reason: 'revoked' }
            : {
                kind: 'authenticated',
                session: {
                  subject: account.subject,
                  displayName: 'Operator',
                  sessionId,
                  authenticatedAt: new Date(clock.now - 1000).toISOString(),
                  expiresAt: new Date(clock.now + 60_000).toISOString(),
                  contacts: [],
                },
              },
        revoke: async () => {
          account.disabled = true;
        },
      },
      handle: async () => new Response(null, { status: 404 }),
    },
    () => clock.now,
  );
  const audit = vi.fn();
  configureRuntimeHttp({
    app: api as never,
    logger,
    eventBus: { emit: vi.fn() } as unknown as EventBus,
    security: {
      audit,
      now: () => clock.now,
      deploymentAuthentication: accountAuthentication,
      operatorSessions: options.hosted ? undefined : sessionService,
      allowedOrigins: [APP],
      ...(options.allowedAddresses
        ? { originPolicy: addressPolicy(options.allowedAddresses) }
        : {}),
      verifyCredential: (credential, request) =>
        request
          ? security.authorizeCredential(credential, request)
          : security.verifyCredential(credential),
      recognizeCredential: (credential) =>
        security.verifyCredential(credential),
      resolveCredentialAuthority: (credential) =>
        security.verifyOperatorCredential(credential)
          ? 'operator-credential'
          : security.identifyDevice(credential)
            ? 'device-credential'
            : undefined,
      resolveCredentialAliasId: (credential) =>
        pairing.credentialAliasId(credential),
      resolveCredentialLocality: (credential) =>
        pairing.credentialLocality(credential),
      resolveCredentialMintKind: (credential) =>
        pairing.credentialMintKind(credential),
      resolveGrantedScope: (credential) =>
        security.resolveGrantedScope(credential),
    },
  });
  if (options.allowedAddresses) {
    // Production's own composition, in production's order: the runtime gates
    // above, then the public CORS wrapper, then the public pairing routes.
    configurePublicDiscoveryCors(api as never, new Set([APP]));
    configureDevicePairingPublicRoutes(api as never, pairing, {
      accountAuthentication,
      originPolicy: addressPolicy(options.allowedAddresses),
    });
  }
  installAccountBoundDeviceGate(api as never, {
    identifyDevice: (credential) => security.identifyDevice(credential),
    identifyIngress: () => null,
    deploymentAuthentication: { service: accountAuthentication },
  });
  // As the runtime does, with the one function that also names the person.
  const resolveRequestPrincipal = createOrchestrationRequestPrincipalResolver({
    environmentSecurityService: security,
    deploymentAuthentication: accountAuthentication,
  });
  installWrittenForGuard(api as never, {
    resolveRequestPrincipal,
    accounts: accountAuthentication,
  });
  api.use('/api/*', async (c, next) => {
    await next();
    if (c.req.path === '/api/auth/authority')
      try {
        c.header('X-Fixture-Person', resolveRequestPrincipal(c).id);
      } catch {
        // Nobody to name.
      }
    c.header(
      'X-Fixture-Local-Operator',
      String(isBoundRuntimeLocalOperator(c.req.raw)),
    );
  });
  configureDevicePairingHostRoutes(api as never, pairing, {
    consentChannel: channel,
    groups: {
      groupOf: (id) => security.groupOf(id),
      assignments: () => security.groupAssignments(),
      assign: (id, group, expected, current) =>
        security.assignGroup(id, group, expected, current),
    },
    verifyOperatorCredential: (credential) =>
      security.verifyOperatorCredential(credential),
    isRequestPrincipalCurrent: (request) =>
      isRuntimeRequestPrincipalCurrent(request, security),
    isApprovalCurrent: (request) =>
      isRuntimeRequestPrincipalCurrent(request, security),
    mayDenyPairingRequest: (request, id) =>
      runtimeRequestPrincipalMayAccessHttpRoute(request, security, {
        method: 'DELETE',
        path: '/api/pairing/requests/' + encodeURIComponent(id),
      }),
    operatorPasskeys: options.hosted ? undefined : enrollment,
    operatorSessions: options.hosted ? undefined : sessionService,
    accountAuthentication,
    ...(options.allowedAddresses
      ? {
          allowedAddresses: {
            store: options.allowedAddresses,
            fixed: () => ({
              own: ['http://localhost:3141'],
              startup: ['https://start-up.example.test'],
            }),
            isStationPage: (origin) =>
              addressPolicy(options.allowedAddresses!).admits(origin),
          },
        }
      : {}),
  });
  api.get('/api/operator/accounts', (c) =>
    c.json({
      authority: getRuntimeAuthenticatedRequestPrincipal(c.req.raw)?.authority,
    }),
  );
  api.get('/api/projects', (c) =>
    c.json({
      authority: getRuntimeAuthenticatedRequestPrincipal(c.req.raw)?.authority,
      // What a handler could see of the request's cookies.
      cookie: c.req.header('cookie') ?? null,
    }),
  );
  // The two reads a device makes to finish connecting: the public handshake
  // (compatibility) and the authority read.
  api.get(PUBLIC_STATION_HANDSHAKE_PATH, (c) =>
    c.json({
      compatibility: { serverVersion: 'fixture' },
      environmentId: 'fixture-environment',
      cookie: c.req.header('cookie') ?? null,
    }),
  );
  // What the voice-port read says about the address asking, as the gate marks it.
  api.get('/api/system/voice-port', (c) =>
    c.json(
      isAddedAddressRequest(c.req.raw)
        ? { success: true, voice: false }
        : { success: true, port: 3143 },
    ),
  );
  api.get('/api/auth/authority', (c) =>
    c.json({
      authority: getRuntimeAuthenticatedRequestPrincipal(c.req.raw)?.authority,
    }),
  );
  // Dictation uploads audio here: the gate decides who may, and the body is not read.
  api.post('/api/transcription', (c) =>
    c.json({
      accepted: true,
      contentType: c.req.header('content-type') ?? null,
    }),
  );
  const headers = (
    credential = first.credential,
    extra: Record<string, string> = {},
  ) => ({
    host: new URL(ORIGIN).host,
    origin: ORIGIN,
    cookie: `__Host-station-device=${credential}`,
    'sec-fetch-site': 'same-origin',
    'content-type': 'application/json',
    ...extra,
  });
  async function enroll(authenticator = new SoftwareAuthenticator()) {
    const opened = enrollment.createRequest({
      credential: first.credential,
      deviceLabel: 'Operator browser',
      requester: {
        kind: 'paired-device',
        deviceId: first.device.id,
        pairedAt: clock.now,
        scope: first.device.scope,
      },
    });
    enrollment.confirm(opened.code, first.device.id);
    const opts = await enrollment.beginRegistration(
      opened.requestId,
      first.credential,
    );
    const passkey = await enrollment.finishRegistration(
      opened.requestId,
      first.credential,
      authenticator.register(opts, { origin: ORIGIN }),
      'Primary',
    );
    return { authenticator, passkey };
  }
  async function challenge(credential = first.credential) {
    const page = await consent.request('/operator/sign-in', {
      headers: headers(credential, {
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      }),
    });
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain(
      "frame-ancestors 'none'",
    );
    const nonce = (await page.text()).match(/data-nonce="([^"]+)"/)?.[1];
    expect(nonce).toBeTruthy();
    const options = await consent.request('/operator/sign-in/options', {
      method: 'POST',
      headers: headers(credential),
      body: JSON.stringify({ nonce }),
    });
    expect(options.status).toBe(200);
    return options.json() as Promise<{
      ceremonyId: string;
      options: { challenge: string; rpId: string };
    }>;
  }
  async function finish(
    ceremony: Awaited<ReturnType<typeof challenge>>,
    authenticator: SoftwareAuthenticator,
    input: Partial<Parameters<SoftwareAuthenticator['authenticate']>[1]> = {},
    credential = first.credential,
  ) {
    return consent.request('/operator/sign-in/complete', {
      method: 'POST',
      headers: headers(credential),
      body: JSON.stringify({
        ceremonyId: ceremony.ceremonyId,
        response: authenticator.authenticate(ceremony.options, {
          origin: ORIGIN,
          ...input,
        }),
      }),
    });
  }
  async function signIn(credential = first.credential) {
    const enrolled = await enroll();
    const ceremony = await challenge(credential);
    const result = await finish(
      ceremony,
      enrolled.authenticator,
      {},
      credential,
    );
    expect(result.status).toBe(200);
    const setCookie = result.headers.get('set-cookie')!;
    const cookie = `__Host-station-device=${credential}; ${setCookie.split(';')[0]}`;
    return { ...enrolled, cookie, setCookie, ceremony };
  }
  const read = (cookie: string, path = '/api/pairing/devices') =>
    api.request(path, { headers: { cookie, origin: APP } });
  return {
    home,
    channel,
    audit,
    logger,
    account,
    accountAuthentication,
    clock,
    security,
    operator,
    pairing,
    first,
    second,
    earlierCasey,
    pair,
    registry,
    sessionService,
    consent,
    api,
    headers,
    enroll,
    challenge,
    finish,
    signIn,
    read,
  };
}

describe('operator sign-in and device-bound reads (#3257 S3)', () => {
  test('access-change status hides outside-agent ids from every admitted authority (#4164)', async () => {
    const h = await build();
    const signed = await h.signIn();
    const session = h.sessionService.resolve(
      signed.setCookie.split(';')[0].split('=')[1],
      h.first.credential,
    );
    if (!session) throw new Error('operator session fixture');
    const target = {
      kind: 'outside-agent-grant-change',
      subject: 'private-grant',
      fingerprint: 'private-fingerprint',
    };
    const created = h.channel.store.create({
      tenantId: h.channel.tenantId,
      ceremony: 'webauthn',
      operatorSessionId: session.sessionId,
      target,
      requester: { kind: 'operator-session', id: session.sessionId },
      rateKey: session.sessionId,
      description: {
        title: 'Change outside-agent access',
        summary: 'Private outside-agent transaction',
        items: [],
        approveLabel: 'Approve',
        denyLabel: 'Deny',
      },
      revalidateTarget: async () => target,
      commitApproval: vi.fn(),
    });
    if (!created.ok) throw new Error('outside-agent transaction fixture');
    const id = created.transaction.id;
    const audit = structuredClone(h.channel.store.auditTrail('local', id));
    const desktop = h.pair(
      'Desktop operator',
      'access:manage',
      'device',
      false,
      true,
    );
    for (const [cookie, status, code] of [
      [`__Host-station-device=${h.operator.credential}`, 404, undefined],
      [
        `__Host-station-device=${desktop.credential}`,
        403,
        'operator_session_required',
      ],
      [`__Host-station-device=${h.first.credential}`, 403, undefined],
      [signed.cookie, 404, undefined],
      ['', 401, undefined],
    ] as const) {
      const unknown = await h.read(
        cookie,
        '/api/pairing/device-access-transactions/unknown-id',
      );
      const guarded = await h.read(
        cookie,
        `/api/pairing/device-access-transactions/${id}`,
      );
      expect(unknown.status).toBe(status);
      if (code)
        expect(await unknown.clone().json()).toMatchObject({ error: { code } });
      expect(guarded.status).toBe(unknown.status);
      expect(Buffer.from(await guarded.arrayBuffer())).toEqual(
        Buffer.from(await unknown.arrayBuffer()),
      );
      expect([...guarded.headers]).toEqual([...unknown.headers]);
      expect(h.channel.store.auditTrail('local', id)).toEqual(audit);
    }
    expect(h.channel.store.get('local', id)).toEqual(created.transaction);
  });

  test('consent-origin UV assertion sets a private hashed session; app-origin reads list paired devices', async () => {
    const h = await build();
    const signed = await h.signIn();
    expect(signed.setCookie).toMatch(
      /^__Host-station-operator=[A-Za-z0-9_-]{43}; Secure; HttpOnly; SameSite=Strict; Path=\/; Max-Age=43200$/,
    );
    const response = await h.read(signed.cookie);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      devices: Array<{ id: string }>;
      operatorSession: { expiresAt: number };
    };
    expect(body.devices.map((device: { id: string }) => device.id)).toContain(
      h.second.device.id,
    );
    expect(body.operatorSession.expiresAt).toBe(
      h.clock.now + OPERATOR_SESSION_ABSOLUTE_MS,
    );
    expect(
      await (await h.read(signed.cookie, '/api/operator/session')).json(),
    ).toMatchObject({ signedIn: true });
    expect(
      await (await h.read(signed.cookie, '/api/operator/passkeys')).json(),
    ).toMatchObject({ passkeys: [{ id: signed.passkey.id }] });
    const secret = signed.setCookie.split(';')[0].split('=')[1];
    expect(
      readFileSync(
        join(h.home, 'authentication/operator-passkeys.sqlite'),
      ).includes(Buffer.from(secret)),
    ).toBe(false);
    expect(
      (await h.read(signed.cookie, '/api/pairing/devices/extra')).status,
    ).toBe(403);
    expect(
      (
        (await (await h.read(signed.cookie, '/api/projects')).json()) as {
          authority: string;
        }
      ).authority,
    ).toBe('device-credential');
  });

  test('session leaves do not intercept existing operator endpoints or weaken their admission', async () => {
    const h = await build();
    const signed = await h.signIn();
    const host = await h.api.request('/api/operator/accounts', {
      headers: { authorization: `Bearer ${h.operator.credential}` },
    });
    expect(host.status).toBe(200);
    expect(await host.json()).toMatchObject({
      authority: 'operator-credential',
    });
    expect((await h.read(signed.cookie, '/api/operator/accounts')).status).toBe(
      403,
    );
    const own = await h.api.request('/api/operator/passkeys', {
      headers: { authorization: `Bearer ${h.operator.credential}` },
    });
    expect(own.status).toBe(200);
    expect(await own.json()).toMatchObject({
      passkeys: [{ id: signed.passkey.id }],
    });
  });

  test('outside review leaves prefer a current browser operator session over ordinary Device scope', async () => {
    const clients = '/api/outside-agent/clients';
    const revoke = '/api/outside-agent/grants/isolated-grant/revoke';
    const guard = outsideGuard.outsideAgentReleaseGuard;
    vi.spyOn(outsideGuard, 'outsideAgentReleaseGuard').mockImplementation(
      async (c, next) => {
        if (
          (c.req.method === 'GET' && c.req.path === clients) ||
          (c.req.method === 'POST' && c.req.path === revoke)
        ) {
          await next();
          return;
        }
        return guard(c, next);
      },
    );
    const h = await build({ firstScope: DEFAULT_GRANT_PAIRING_SCOPE });
    const authority = (request: Request) => ({
      authority: getRuntimeAuthenticatedRequestPrincipal(request)?.authority,
    });
    h.api.get(clients, (c) => c.json(authority(c.req.raw)));
    h.api.post(revoke, (c) => c.json(authority(c.req.raw)));
    const session = await h.signIn();
    const deviceCookie = session.cookie.split(';')[0];
    expect(await (await h.read(deviceCookie, clients)).json()).toEqual({
      authority: 'device-credential',
    });
    expect(await (await h.read(session.cookie, clients)).json()).toEqual({
      authority: 'operator-session',
    });
    expect(
      await (
        await h.api.request(revoke, {
          method: 'POST',
          headers: { cookie: session.cookie, origin: APP },
        })
      ).json(),
    ).toEqual({ authority: 'operator-session' });
    h.clock.now += OPERATOR_SESSION_IDLE_MS;
    expect(await (await h.read(session.cookie, clients)).json()).toEqual({
      authority: 'device-credential',
    });
  });

  test.each(['valid', 'expired'] as const)(
    'an operator bearer succeeds on read and mutation leaves with a %s operator cookie',
    async (state) => {
      const h = await build();
      const signed = await h.signIn();
      if (state === 'expired') h.clock.now += OPERATOR_SESSION_IDLE_MS;
      const headers = {
        cookie: signed.cookie,
        origin: APP,
        authorization: `Bearer ${h.operator.credential}`,
      };
      expect(
        (await h.api.request('/api/pairing/devices', { headers })).status,
      ).toBe(200);
      const revoked = await h.api.request(
        `/api/pairing/devices/${h.second.device.id}`,
        { method: 'DELETE', headers },
      );
      expect(revoked.status).toBe(200);
      expect(
        h.pairing.listDevices().find((d) => d.id === h.second.device.id)
          ?.revokedAt,
      ).not.toBeNull();
    },
  );

  test.each(['bearer', 'device-cookie'] as const)(
    'access:devices through a %s remains independent of an operator cookie on reads and mutations',
    async (transport) => {
      const h = await build();
      const signed = await h.signIn();
      const admin = h.pair('Device administrator');
      h.pairing.setDeviceScope(
        admin.device.id,
        ['orchestration:read', 'access:devices'],
        { kind: 'presented-credential' },
      );
      const headers = {
        origin: APP,
        cookie:
          transport === 'device-cookie'
            ? signed.cookie.replace(h.first.credential, admin.credential)
            : signed.cookie,
        ...(transport === 'bearer'
          ? { authorization: `Bearer ${admin.credential}` }
          : {}),
      };
      expect(
        (await h.api.request('/api/pairing/devices', { headers })).status,
      ).toBe(200);
      expect(
        (
          await h.api.request(`/api/pairing/devices/${h.second.device.id}`, {
            method: 'DELETE',
            headers,
          })
        ).status,
      ).toBe(200);
      expect(
        h.pairing.listDevices().find((d) => d.id === h.second.device.id)
          ?.revokedAt,
      ).not.toBeNull();
    },
  );

  test.each([
    ['absent', 'junk'],
    ['absent', 'absent'],
    ['junk', 'junk'],
    ['junk', 'absent'],
  ] as const)(
    'invalid bearer failures with an %s operator cookie share the ordinary limiter and audit (next request: %s cookie)',
    async (cookie, nextCookie) => {
      const h = await build();
      const withCookie = (state: 'absent' | 'junk') => ({
        origin: APP,
        authorization: 'Bearer garbage',
        ...(state === 'junk' ? { cookie: '__Host-station-operator=junk' } : {}),
      });
      const headers = withCookie(cookie);
      for (let attempt = 0; attempt < 10; attempt++) {
        expect(
          (await h.api.request('/api/pairing/devices', { headers })).status,
        ).toBe(401);
      }
      // Both a cookie-charged budget and one tripped without a cookie must
      // refuse the next request, with or without a cookie (#4104), before
      // returning a session-specific failure.
      const limited = await h.api.request('/api/pairing/devices', {
        headers: withCookie(nextCookie),
      });
      expect(limited.status).toBe(429);
      expect(limited.headers.get('Retry-After')).toBe('60');
      expect(h.audit.mock.calls.slice(0, 10).map(([record]) => record)).toEqual(
        Array.from({ length: 10 }, () =>
          expect.objectContaining({
            event: 'station.auth.failure',
            reason: 'credential_invalid',
            path: '/api/pairing/devices',
          }),
        ),
      );
      expect(h.audit).toHaveBeenLastCalledWith(
        expect.objectContaining({
          event: 'station.auth.rate_limited',
          reason: 'too_many_failures',
        }),
      );
    },
  );

  test('#4104: a stale bearer beside a live operator session is served every time, never counted as a failure', async () => {
    const h = await build();
    const signed = await h.signIn();
    const headers = {
      origin: APP,
      authorization: 'Bearer garbage',
      cookie: signed.cookie,
    };
    for (let attempt = 0; attempt < 11; attempt++) {
      expect(
        (await h.api.request('/api/pairing/devices', { headers })).status,
      ).toBe(200);
    }
    expect(
      h.audit.mock.calls.filter(
        ([record]) =>
          (record as { event?: string }).event === 'station.auth.failure' ||
          (record as { event?: string }).event === 'station.auth.rate_limited',
      ),
    ).toEqual([]);
  });

  test('#4104: a served operator-session request clears failures charged before it', async () => {
    const h = await build();
    const signed = await h.signIn();
    const invalid = { origin: APP, authorization: 'Bearer garbage' };
    for (let attempt = 0; attempt < 9; attempt++) {
      expect(
        (await h.api.request('/api/pairing/devices', { headers: invalid }))
          .status,
      ).toBe(401);
    }
    expect(
      (
        await h.api.request('/api/pairing/devices', {
          headers: { ...invalid, cookie: signed.cookie },
        })
      ).status,
    ).toBe(200);
    // A full fresh budget: ten more failures before the limiter trips.
    for (let attempt = 0; attempt < 10; attempt++) {
      expect(
        (await h.api.request('/api/pairing/devices', { headers: invalid }))
          .status,
      ).toBe(401);
    }
    expect(
      (await h.api.request('/api/pairing/devices', { headers: invalid }))
        .status,
    ).toBe(429);
  });

  test('#4104: a recognized Device refused by its expired operator session clears the limiter as an ordinary refusal does', async () => {
    const h = await build();
    const signed = await h.signIn();
    h.clock.now += OPERATOR_SESSION_IDLE_MS;
    const invalid = { origin: APP, authorization: 'Bearer garbage' };
    for (let attempt = 0; attempt < 9; attempt++) {
      expect(
        (await h.api.request('/api/pairing/devices', { headers: invalid }))
          .status,
      ).toBe(401);
    }
    const refused = await h.read(signed.cookie);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      error: { code: 'operator_session_required' },
    });
    for (let attempt = 0; attempt < 10; attempt++) {
      expect(
        (await h.api.request('/api/pairing/devices', { headers: invalid }))
          .status,
      ).toBe(401);
    }
  });

  test('background polls validate expiry without extending idle time; a user read extends it', async () => {
    const h = await build();
    const signed = await h.signIn();
    const poll = () =>
      h.api.request('/api/pairing/devices', {
        headers: {
          cookie: signed.cookie,
          origin: APP,
          'X-Station-Background-Refresh': '1',
        },
      });
    const start = h.clock.now;
    for (
      let elapsed = 15_000;
      elapsed < OPERATOR_SESSION_IDLE_MS;
      elapsed += 15_000
    ) {
      h.clock.now = start + elapsed;
      expect((await poll()).status).toBe(200);
    }
    h.clock.now = start + OPERATOR_SESSION_IDLE_MS;
    expect((await poll()).status).toBe(403);

    const next = await h.signIn();
    h.clock.now += OPERATOR_SESSION_IDLE_MS - 1;
    expect((await h.read(next.cookie)).status).toBe(200);
    h.clock.now += OPERATOR_SESSION_IDLE_MS - 1;
    expect((await h.read(next.cookie)).status).toBe(200);
  });

  test('a live operator session cannot bypass the binding device account-session gate', async () => {
    const h = await build({ accountBound: true });
    const signed = await h.signIn();
    expect(
      h.security.authorizeCredential(h.first.credential, {
        method: 'GET',
        path: '/api/auth/authority',
      }),
    ).toBe(true);
    expect(
      h.sessionService.resolve(
        signed.setCookie.split(';')[0].split('=')[1],
        h.first.credential,
      ),
    ).not.toBeNull();
    const response = await h.read(signed.cookie);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      error: { code: 'account_authentication_required' },
    });
  });

  test('disabling the binding account refuses reads under a still-live operator session', async () => {
    const h = await build({ accountBound: true });
    const signed = await h.signIn();
    const secret = signed.setCookie.split(';')[0].split('=')[1];
    expect(h.sessionService.resolve(secret, h.first.credential)).not.toBeNull();
    h.account.disabled = true;
    const response = await h.read(`${signed.cookie}; fixture_account=valid`);
    expect(response.status).toBe(401);
    // Only the account ended, so the browser keeps what it saved.
    expect(response.headers.get('X-Station-Authentication-Failure')).toBe(
      'account',
    );
    expect(await response.json()).toMatchObject({
      error: { code: 'account_authentication_invalid' },
    });
    expect(h.registry.existing()!.session(secret)).not.toBeNull();
  });

  test.each(['expired', 'missing', 'malformed'] as const)(
    'sign-out clears a %s cookie after valid nonce and origin checks',
    async (state) => {
      const h = await build();
      const signed = await h.signIn();
      h.clock.now += OPERATOR_SESSION_IDLE_MS;
      const nonce = h.sessionService.renderNonce(h.first.credential);
      const cookie =
        state === 'missing'
          ? `__Host-station-device=${h.first.credential}`
          : state === 'malformed'
            ? signed.cookie.replace(
                /__Host-station-operator=[^;]+/,
                '__Host-station-operator=invalid',
              )
            : signed.cookie;
      const result = await h.consent.request('/operator/sign-out', {
        method: 'POST',
        headers: h.headers(h.first.credential, { cookie }),
        body: JSON.stringify({ nonce }),
      });
      expect(result.status).toBe(200);
      expect(result.headers.get('set-cookie')).toContain('Max-Age=0');
    },
  );

  test.each(['/operator/sign-in', '/operator/sign-out'])(
    '%s refuses cross-site navigation before charging the per-device budget',
    async (path) => {
      const h = await build();
      const navigate = (site: string) =>
        h.consent.request(path, {
          headers: h.headers(h.first.credential, {
            'sec-fetch-site': site,
            'sec-fetch-mode': 'navigate',
            'sec-fetch-dest': 'document',
          }),
        });
      for (let i = 0; i < 6; i++)
        expect((await navigate('cross-site')).status).toBe(403);
      for (const site of ['same-origin', 'same-site', 'none'])
        expect((await navigate(site)).status).toBe(200);
      expect((await navigate('none')).status).toBe(200);
      expect((await navigate('none')).status).toBe(200);
      expect((await navigate('none')).status).toBe(429);
    },
  );

  test('session persistence retains hashed bindings and server-side idle expiry after reopening', async () => {
    const h = await build();
    const signed = await h.signIn();
    h.registry.close();
    h.clock.now += OPERATOR_SESSION_IDLE_MS - 1;
    expect((await h.read(signed.cookie)).status).toBe(200);
    h.registry.close();
    h.clock.now += OPERATOR_SESSION_IDLE_MS;
    expect((await h.read(signed.cookie)).status).toBe(403);
  });

  test('challenge and render nonce expiry, replacement and rate limits fail closed', async () => {
    const h = await build();
    const { authenticator } = await h.enroll();
    const ceremony = await h.challenge();
    h.clock.now += 2 * 60_000;
    expect((await h.finish(ceremony, authenticator)).status).toBe(401);
    const nonce = h.sessionService.renderNonce(h.first.credential);
    await h.sessionService.options(nonce, h.first.credential);
    await expect(
      h.sessionService.options(nonce, h.first.credential),
    ).rejects.toMatchObject({ code: 'challenge_invalid' });
    for (let index = 0; index < 4; index++)
      h.sessionService.renderNonce(h.first.credential);
    expect(() => h.sessionService.renderNonce(h.first.credential)).toThrow(
      'rate_limited',
    );
  });

  test('a sign-in nonce cannot move to a newly published approval origin', async () => {
    let origin: string | null = ORIGIN;
    const h = await build({ resolveOrigin: () => origin });
    await h.enroll();
    const nonce = h.sessionService.renderNonce(h.first.credential);
    origin = 'https://new.example.test';
    expect(h.sessionService.signInUrl).toBe(`${origin}/operator/sign-in`);
    await expect(
      h.sessionService.options(nonce, h.first.credential),
    ).rejects.toMatchObject({ code: 'challenge_invalid' });
    origin = null;
    expect(h.sessionService.signInUrl).toBeNull();
  });

  test('consent-origin sign-out consumes its nonce, clears the cookie, and ends reads', async () => {
    const h = await build();
    const signed = await h.signIn();
    const page = await h.consent.request('/operator/sign-out', {
      headers: h.headers(h.first.credential, {
        cookie: signed.cookie,
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      }),
    });
    expect(page.status).toBe(200);
    const nonce = (await page.text()).match(/data-nonce="([^"]+)"/)?.[1];
    expect(nonce).toBeTruthy();
    const init = {
      method: 'POST',
      headers: h.headers(h.first.credential, { cookie: signed.cookie }),
      body: JSON.stringify({ nonce }),
    };
    const out = await h.consent.request('/operator/sign-out', init);
    expect(out.status).toBe(200);
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0');
    expect((await h.read(signed.cookie)).status).toBe(403);
    expect((await h.consent.request('/operator/sign-out', init)).status).toBe(
      401,
    );
  });

  test.each(['expired', 'other-device', 'invalid'] as const)(
    '%s session refuses every device-admin leaf without mutation or fallback',
    async (fault) => {
      const h = await build();
      const signed = await h.signIn();
      let cookie = signed.cookie;
      if (fault === 'expired') h.clock.now += OPERATOR_SESSION_IDLE_MS;
      if (fault === 'other-device')
        cookie = cookie.replace(h.first.credential, h.second.credential);
      if (fault === 'invalid')
        cookie = cookie.replace(
          /__Host-station-operator=[^;]+/,
          '__Host-station-operator=invalid',
        );
      for (const [method, path] of [
        ['GET', '/api/pairing/devices'],
        ['POST', `/api/pairing/devices/${h.second.device.id}/scope`],
        ['DELETE', `/api/pairing/devices/${h.second.device.id}`],
        ['DELETE', `/api/pairing/devices/${h.second.device.id}/record`],
      ]) {
        const result = await h.api.request(path, {
          method,
          headers: { cookie, origin: APP, 'content-type': 'application/json' },
          body:
            method === 'POST'
              ? JSON.stringify({
                  scope: ['orchestration:read'],
                  expectedScope: h.second.device.scope,
                })
              : undefined,
        });
        expect(result.status).toBe(403);
        expect(await result.json()).toMatchObject({
          error: { code: 'operator_session_required' },
        });
      }
      expect(
        h.pairing
          .listDevices()
          .find((device) => device.id === h.second.device.id),
      ).toMatchObject({ scope: h.second.device.scope, revokedAt: null });
    },
  );

  test.each(['origin', 'rp', 'uv', 'up', 'unknown', 'counter'] as const)(
    'refuses an assertion with invalid %s',
    async (fault) => {
      const h = await build();
      const { authenticator } = await h.enroll();
      if (fault === 'counter')
        expect(
          (await h.finish(await h.challenge(), authenticator, { counter: 5 }))
            .status,
        ).toBe(200);
      const ceremony = await h.challenge();
      const result = await h.finish(
        ceremony,
        fault === 'unknown' ? new SoftwareAuthenticator() : authenticator,
        {
          ...(fault === 'origin' ? { origin: APP } : {}),
          ...(fault === 'rp' ? { rpId: 'wrong.example.test' } : {}),
          ...(fault === 'uv' ? { userVerified: false } : {}),
          ...(fault === 'up' ? { userPresent: false } : {}),
        },
      );
      expect(result.status).toBe(401);
      expect(await result.json()).toMatchObject({
        error: 'verification_failed',
      });
      expect(result.headers.get('set-cookie')).toBeNull();
    },
  );

  test('challenge consumption is atomic under replay and bound to the requesting device', async () => {
    const h = await build();
    const { authenticator } = await h.enroll();
    const ceremony = await h.challenge();
    const responses = await Promise.all([
      h.finish(ceremony, authenticator),
      h.finish(ceremony, authenticator),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 401]);
    const other = await h.challenge();
    expect(
      (
        await h.finish(
          other,
          authenticator,
          { counter: 2 },
          h.second.credential,
        )
      ).status,
    ).toBe(401);
    expect((await h.finish(other, authenticator, { counter: 2 })).status).toBe(
      401,
    );
  });

  test('idle expiry refuses SDK inventory reads without invalidating the admitted device credential', async () => {
    const h = await build();
    const signed = await h.signIn();
    let credential: string | undefined = h.first.credential;
    const onUnauthorized = vi.fn(() => {
      credential = undefined;
    });
    setClientCredentialResolver(() => ({
      origin: APP,
      onUnauthorized,
    }));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('cookie', signed.cookie);
      headers.set('origin', APP);
      return h.api.request(String(input), { ...init, headers });
    });
    expect((await fetchPairedDevices(APP)).map((d) => d.id)).toContain(
      h.first.device.id,
    );
    h.clock.now += OPERATOR_SESSION_IDLE_MS;
    await expect(fetchPairedDevices(APP)).rejects.toBeInstanceOf(
      StationHttpError,
    );
    await expect(fetchPairedDevices(APP)).rejects.toMatchObject({
      status: 403,
    });
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(credential).toBe(h.first.credential);
    expect(await (await h.read(signed.cookie)).json()).toMatchObject({
      error: { code: 'operator_session_required' },
      signInUrl: `${ORIGIN}/operator/sign-in`,
    });

    h.pairing.revokeDevice(h.first.device.id, 'operator-credential');
    await expect(fetchPairedDevices(APP)).rejects.toMatchObject({
      status: 401,
    });
    expect(onUnauthorized).toHaveBeenCalledOnce();
    expect(credential).toBeUndefined();
  });

  test.each(['valid', 'expired', 'other-device', 'revoked'] as const)(
    'SDK bearer with a %s operator cookie distinguishes live and revoked devices on reads and mutations',
    async (state) => {
      const h = await build();
      const signed = await h.signIn(
        state === 'other-device' ? h.second.credential : h.first.credential,
      );
      if (state === 'expired') h.clock.now += OPERATOR_SESSION_IDLE_MS;
      if (state === 'revoked')
        h.pairing.revokeDevice(h.first.device.id, 'operator-credential');
      expect(h.security.verifyCredential(h.first.credential)).toBe(
        state !== 'revoked',
      );
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const headers = new Headers(init?.headers);
        expect(headers.get('authorization')).toBe(
          `Bearer ${h.first.credential}`,
        );
        // Native bearer and host-scoped operator cookie, with no device cookie.
        headers.set('cookie', signed.setCookie.split(';')[0]);
        headers.set('origin', APP);
        return h.api.request(String(input), { ...init, headers });
      });
      for (const method of ['GET', 'DELETE']) {
        const onUnauthorized = vi.fn();
        setClientCredentialResolver(() => ({
          origin: APP,
          credential: h.first.credential,
          onUnauthorized,
        }));
        const status = state === 'revoked' ? 401 : 403;
        if (method === 'GET') {
          await expect(fetchPairedDevices(APP)).rejects.toMatchObject({
            status,
          });
        } else {
          const response = await authenticatedFetch(
            `${APP}/api/pairing/devices/${h.second.device.id}`,
            { method },
          );
          expect(response.status).toBe(status);
          expect(await response.json()).toMatchObject({
            error: { code: 'operator_session_required' },
          });
        }
        expect(onUnauthorized).toHaveBeenCalledTimes(
          state === 'revoked' ? 1 : 0,
        );
      }
      expect(
        h.pairing.listDevices().find((d) => d.id === h.second.device.id)
          ?.revokedAt,
      ).toBeNull();
    },
  );

  test('an alias-bound operator session still requires its proof-bound account continuation', async () => {
    const h = await build();
    const alias = h.pairing.issueRelayCredentialAlias(
      h.first.credential,
      h.first.device.id,
    );
    const signed = await h.signIn(alias.credential);
    expect(h.security.identifyDevice(alias.credential)?.id).toBe(
      h.first.device.id,
    );
    expect(
      h.security.authorizeCredential(alias.credential, {
        method: 'GET',
        path: '/api/auth/authority',
      }),
    ).toBe(true);
    expect(
      h.sessionService.resolve(
        signed.setCookie.split(';')[0].split('=')[1],
        alias.credential,
      ),
    ).not.toBeNull();
    for (const cookie of [
      signed.cookie,
      `${signed.cookie}; fixture_account=valid`,
    ]) {
      const response = await h.read(cookie);
      expect({
        status: response.status,
        body: await response.json(),
      }).toMatchObject({
        status: 401,
        body: { error: { code: 'account_authentication_required' } },
      });
    }
    const ordinary = await h.signIn();
    expect((await h.read(ordinary.cookie)).status).toBe(200);
  });

  test.each(['/api/operator/session', '/api/pairing/devices'])(
    'SDK alias bearer reports account continuation failure before operator-session fallback on %s',
    async (path) => {
      const h = await build();
      const alias = h.pairing.issueRelayCredentialAlias(
        h.first.credential,
        h.first.device.id,
      );
      const signed = await h.signIn(alias.credential);
      const onUnauthorized = vi.fn();
      const onAccountUnauthorized = vi.fn();
      setClientCredentialResolver(() => ({
        origin: APP,
        credential: alias.credential,
        onUnauthorized,
        onAccountUnauthorized,
      }));
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set('cookie', signed.setCookie.split(';')[0]);
        headers.set('origin', APP);
        return h.api.request(String(input), { ...init, headers });
      });
      const response = await authenticatedFetch(`${APP}${path}`);
      expect(response.status).toBe(401);
      expect(response.headers.get('X-Station-Authentication-Failure')).toBe(
        'account',
      );
      expect(await response.json()).toMatchObject({
        error: { code: 'account_authentication_required' },
      });
      expect(onAccountUnauthorized).toHaveBeenCalledOnce();
      expect(onUnauthorized).not.toHaveBeenCalled();
    },
  );

  test.each([
    ['GET', '/api/pairing/devices'],
    ['DELETE', '/api/pairing/devices/:second'],
  ] as const)(
    '#4104: an alias bearer with no continuation and no operator cookie gets the account refusal on %s %s',
    async (method, template) => {
      const h = await build();
      const alias = h.pairing.issueRelayCredentialAlias(
        h.first.credential,
        h.first.device.id,
      );
      const path = template.replace(':second', h.second.device.id);
      const response = await h.api.request(path, {
        method,
        headers: { origin: APP, authorization: `Bearer ${alias.credential}` },
      });
      expect(response.status).toBe(401);
      expect(response.headers.get('X-Station-Authentication-Failure')).toBe(
        'account',
      );
      expect(await response.json()).toEqual({
        error: { code: 'account_authentication_required' },
      });
      expect(
        h.pairing.listDevices().find((d) => d.id === h.second.device.id)
          ?.revokedAt,
      ).toBeNull();
    },
  );

  test('operator-session admission clears the home-possession bearer local-operator flag', async () => {
    const h = await build();
    const signed = await h.signIn();
    const local = h.pair(
      'Host device',
      'orchestration:read',
      'device',
      false,
      true,
    );
    const headers = {
      authorization: `Bearer ${local.credential}`,
      cookie: signed.cookie,
      origin: APP,
    };
    const deviceRead = await h.api.request('/api/projects', { headers });
    expect(deviceRead.status).toBe(200);
    expect(deviceRead.headers.get('X-Fixture-Local-Operator')).toBe('true');
    expect(await deviceRead.json()).toMatchObject({
      authority: 'device-credential',
    });
    const sessionRead = await h.api.request('/api/pairing/devices', {
      headers,
    });
    expect(sessionRead.status).toBe(200);
    expect(await sessionRead.json()).toHaveProperty('operatorSession');
    expect(sessionRead.headers.get('X-Fixture-Local-Operator')).toBe('false');
  });

  test('absolute expiry wins over recent activity, at the boundary and after it', async () => {
    const h = await build();
    const signed = await h.signIn();
    for (
      let elapsed = OPERATOR_SESSION_IDLE_MS - 1;
      elapsed < OPERATOR_SESSION_ABSOLUTE_MS;
      elapsed += OPERATOR_SESSION_IDLE_MS - 1
    ) {
      h.clock.now = 1_800_000_000_000 + elapsed;
      expect((await h.read(signed.cookie)).status).toBe(200);
    }
    h.clock.now = 1_800_000_000_000 + OPERATOR_SESSION_ABSOLUTE_MS;
    expect((await h.read(signed.cookie)).status).toBe(403);
    h.clock.now++;
    expect((await h.read(signed.cookie)).status).toBe(403);
  });

  test('a session cannot read with another device cookie or with no live paired cookie', async () => {
    const h = await build();
    const signed = await h.signIn();
    const other = signed.cookie.replace(
      h.first.credential,
      h.second.credential,
    );
    expect((await h.read(other)).status).toBe(403);
    expect((await h.read(signed.setCookie.split(';')[0])).status).toBe(401);
    expect((await h.read(signed.cookie)).status).toBe(200);
    expect(
      (
        await h.read(
          signed.cookie.replace(
            /__Host-station-operator=[^;]+/,
            '__Host-station-operator=invalid',
          ),
        )
      ).status,
    ).toBe(403);
    expect(
      (await h.read(`${signed.cookie}; ${signed.setCookie.split(';')[0]}`))
        .status,
    ).toBe(403);
  });

  test.each(['device', 'passkey', 'rotation', 'reset'] as const)(
    '%s revocation ends existing sessions',
    async (event) => {
      const h = await build();
      const signed = await h.signIn();
      if (event === 'device')
        h.pairing.revokeDevice(h.first.device.id, 'operator-credential');
      if (event === 'passkey') h.registry.existing()!.revoke(signed.passkey.id);
      if (event === 'rotation') await h.security.rotateCredential();
      if (event === 'reset') await h.security.resetEnvironment();
      expect((await h.read(signed.cookie)).status).toBe(
        event === 'device' || event === 'reset' ? 401 : 403,
      );
    },
  );

  test('RD-2: an operator session answers whose an older device is with a passkey, and nothing changes until it commits', async () => {
    const h = await build({ legacyOwnerReview: true });
    const owner = () =>
      h.pairing.listDevices().find((device) => device.id === h.second.device.id)
        ?.ownerConfirmation;
    expect(owner()).toBe('unconfirmed');
    const signed = await h.signIn();
    const response = await h.api.request(
      `/api/pairing/devices/${h.second.device.id}/owner`,
      {
        method: 'POST',
        headers: {
          cookie: signed.cookie,
          origin: APP,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ decision: 'mine' }),
      },
    );
    expect(response.status).toBe(202);
    const result = await readJson<{ transaction: { id: string } }>(response);
    expect(result).toMatchObject({
      status: 'step_up_required',
      transaction: { reviewUrl: expect.stringContaining(ORIGIN) },
    });
    const review = await reviewChange(h, signed, result.transaction.id);
    expect(review.html).toContain(
      `Make “Other browser” (${h.second.device.id}) your device.`,
    );
    // The passkey confirmation commits it; the session alone changed nothing.
    expect(owner()).toBe('unconfirmed');
  });

  test.each([
    ['theirs', 'mine'],
    ['mine', 'mine'],
    ['theirs', 'keep'],
  ] as const)(
    'passkey review names the earlier sign-in (%s) and the effect of %s',
    async (answer, decision) => {
      const h = await build({ earlierCasey: answer });
      const signed = await h.signIn();
      h.pairing.ownLoginRead('owner@example.test');
      const { device } = h.earlierCasey!;
      expect(h.pairing.whoseLogin('casey')).toBe('open');
      const transaction = await requestChange(
        h,
        signed,
        'POST',
        `/api/pairing/devices/${device.id}/owner`,
        { decision },
      );
      const review = await reviewChange(h, signed, transaction.id);
      expect(review.html).toContain(
        decision === 'mine'
          ? `Make everything under “casey” yours, including “Casey” (${device.id}).`
          : `Keep “Casey” (${device.id}) as casey. Chats under this sign-in leave your list.`,
      );
    },
  );

  test('app-origin operator-session writes return 202 and no mutation; unrelated mutations refuse', async () => {
    const h = await build();
    const signed = await h.signIn();
    const scopePath = `/api/pairing/devices/${h.second.device.id}/scope`;
    const hostScope = (scope: string[], expectedScope: string) =>
      h.api.request(scopePath, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${h.operator.credential}`,
          origin: APP,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ scope, expectedScope }),
      });
    const promoted = await hostScope(
      ['orchestration:read', 'orchestration:operate'],
      h.second.device.scope,
    );
    expect(promoted.status).toBe(200);
    const current = h.pairing
      .listDevices()
      .find((device) => device.id === h.second.device.id)!;
    expect(current.scope).toContain('orchestration:operate');
    const restored = await hostScope(['orchestration:read'], current.scope);
    expect(restored.status).toBe(200);
    const revoked = h.pair('Revoked browser');
    h.pairing.revokeDevice(revoked.device.id, 'operator-credential');
    const before = h.pairing.listDevices();
    for (const [method, path] of [
      ['POST', `/api/pairing/devices/${h.second.device.id}/scope`],
      ['DELETE', `/api/pairing/devices/${h.second.device.id}`],
      ['DELETE', `/api/pairing/devices/${revoked.device.id}/record`],
      ['DELETE', '/api/operator/session'],
    ]) {
      const response = await h.api.request(path, {
        method,
        headers: {
          cookie: signed.cookie,
          origin: APP,
          'content-type': 'application/json',
        },
        body:
          method === 'POST'
            ? JSON.stringify({
                scope: ['orchestration:read', 'orchestration:operate'],
                expectedScope: h.second.device.scope,
              })
            : undefined,
      });
      if (path === '/api/operator/session') {
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({
          error: { code: 'insufficient_scope' },
        });
      } else {
        expect(response.status).toBe(202);
        expect(await response.json()).toMatchObject({
          status: 'step_up_required',
          transaction: { reviewUrl: expect.stringContaining(ORIGIN) },
        });
      }
    }
    const host = await h.api.request('/api/pairing/devices', {
      headers: { authorization: `Bearer ${h.operator.credential}` },
    });
    expect(host.status).toBe(200);
    expect(
      (
        (await host.json()) as {
          devices: Array<{
            id: string;
            scope: string;
            revokedAt: number | null;
          }>;
        }
      ).devices.map(
        ({
          id,
          scope,
          revokedAt,
        }: {
          id: string;
          scope: string;
          revokedAt: number | null;
        }) => ({ id, scope, revokedAt }),
      ),
    ).toEqual(
      before.map(({ id, scope, revokedAt }) => ({ id, scope, revokedAt })),
    );
  });

  test.each([
    'orchestration:read',
    'access:manage',
    'access:approve',
    'consent:decide',
    'delegation',
  ])(
    'unpromoted %s device stays refused on the S3 device-admin leaves',
    async (scope) => {
      const h = await build();
      const device = h.pair(
        'Unpromoted',
        scope === 'delegation' ? 'orchestration:read' : scope,
        scope === 'delegation' ? 'delegation' : 'device',
      );
      for (const [method, path] of [
        ['GET', '/api/pairing/devices'],
        ['GET', '/api/pairing/device-access-transactions/unknown'],
        ['PUT', '/api/pairing/people/human:test:casey/group'],
        ['POST', '/api/pairing/people/human:test:casey/tokens'],
        ['DELETE', '/api/pairing/people/human:test:casey/tokens/unknown'],
        ['DELETE', '/api/pairing/operator-passkeys/unknown'],
        ['POST', `/api/pairing/devices/${h.second.device.id}/scope`],
        ['DELETE', `/api/pairing/devices/${h.second.device.id}`],
        ['DELETE', `/api/pairing/devices/${h.second.device.id}/record`],
      ]) {
        const response = await h.api.request(path, {
          method,
          headers: {
            cookie: `__Host-station-device=${device.credential}`,
            origin: APP,
          },
        });
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({
          error: { code: 'insufficient_scope' },
        });
      }
    },
  );

  test.each(['origin', 'host', 'metadata', 'cookie', 'nonce', 'json'] as const)(
    'sign-in options refuses missing or wrong %s',
    async (missing) => {
      const h = await build();
      await h.enroll();
      const nonce = h.sessionService.renderNonce(h.first.credential);
      const headers = h.headers();
      if (missing === 'origin') headers.origin = APP;
      if (missing === 'host') headers.host = new URL(APP).host;
      if (missing === 'metadata') headers['sec-fetch-site'] = 'same-site';
      if (missing === 'cookie') headers.cookie = '';
      if (missing === 'json') headers['content-type'] = 'text/plain';
      const response = await h.consent.request('/operator/sign-in/options', {
        method: 'POST',
        headers,
        body: JSON.stringify({ nonce: missing === 'nonce' ? 'wrong' : nonce }),
      });
      expect(response.status).toBe(
        missing === 'nonce' || missing === 'cookie'
          ? 401
          : missing === 'json'
            ? 400
            : 403,
      );
    },
  );

  test.each([{ origin: null }, { hosted: true }])(
    'no remote sign-in without configured consent origin or on hosted tenants: %j',
    async (options) => {
      const h = await build(options);
      expect(
        (await h.consent.request('/operator/sign-in', { headers: h.headers() }))
          .status,
      ).toBe(503);
      expect(
        (
          await h.consent.request('/operator/sign-in/options', {
            method: 'POST',
            headers: h.headers(),
            body: '{}',
          })
        ).status,
      ).toBe(503);
      const passkeys = await h.api.request('/api/operator/passkeys', {
        headers: { authorization: `Bearer ${h.operator.credential}` },
      });
      expect(passkeys.status).toBe(options.hosted ? 503 : 200);
      if (options.hosted)
        expect(await passkeys.json()).toMatchObject({
          error: { code: 'sign_in_unavailable' },
        });
      expect(h.registry.existing()).toBeNull();
    },
  );
});

type StepUpHarness = Awaited<ReturnType<typeof build>>;
type SignedOperator = Awaited<ReturnType<StepUpHarness['signIn']>>;
function pairCasey(pairing: DevicePairingService, answer: 'mine' | 'theirs') {
  const offer = pairing.createOffer({
    endpoint: APP,
    scope: 'orchestration:read',
  });
  const pending = pairing.requestPairing({
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: 'Casey',
    source: 'tailnet',
    requesterPosition: 'off-box',
    requester: { provider: 'tailscale-serve', login: 'casey' },
  });
  pairing.confirmRequest(
    pending.requestId,
    { kind: 'presented-credential' },
    answer === 'theirs'
      ? { kind: 'verified-ingress', principalId: LOCAL_OPERATOR_PRINCIPAL_ID }
      : undefined,
    {
      matchNumber: pending.matchNumber,
      mayDeny: true,
      loginAnswer: answer === 'theirs' ? 'anothers' : 'owners',
    },
  );
  return pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: pending.requestId,
  });
}

async function requestChange(
  h: StepUpHarness,
  signed: SignedOperator,
  method = 'POST',
  path = `/api/pairing/devices/${h.second.device.id}/scope`,
  body: unknown = {
    scope: ['orchestration:read', 'orchestration:operate'],
    expectedScope: h.second.device.scope,
  },
) {
  const response = await h.api.request(path, {
    method,
    headers: {
      cookie: signed.cookie,
      origin: APP,
      'content-type': 'application/json',
    },
    ...(method === 'DELETE' ? {} : { body: JSON.stringify(body) }),
  });
  expect(response.status).toBe(202);
  return (
    await readJson<{
      transaction: { id: string; reviewUrl: string; expiresAt: number };
    }>(response)
  ).transaction;
}
async function reviewChange(
  h: StepUpHarness,
  signed: SignedOperator,
  id: string,
) {
  const response = await h.consent.request(`/consent/${id}`, {
    headers: {
      ...h.headers(),
      cookie: signed.cookie,
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
    },
  });
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(response.headers.get('content-security-policy')).toContain(
    "script-src 'nonce-",
  );
  const nonce = html.match(/name="nonce" value="([^"]+)"/)![1];
  const options = JSON.parse(
    html
      .match(/data-options="([^"]+)"/)![1]
      .replaceAll('&quot;', '"')
      .replaceAll('&amp;', '&'),
  ) as { challenge: string; rpId: string };
  return { nonce, options, html };
}
async function commitChange(
  h: StepUpHarness,
  signed: SignedOperator,
  id: string,
  review: Pick<Awaited<ReturnType<typeof reviewChange>>, 'nonce' | 'options'>,
  counter = 2,
  input: Partial<Parameters<SoftwareAuthenticator['authenticate']>[1]> = {},
  matchNumber?: string,
) {
  return h.consent.request(`/consent/${id}/decide`, {
    method: 'POST',
    headers: {
      ...h.headers(),
      cookie: signed.cookie,
    },
    body: JSON.stringify({
      nonce: review.nonce,
      matchNumber,
      response: signed.authenticator.authenticate(review.options, {
        origin: ORIGIN,
        counter,
        ...input,
      }),
    }),
  });
}

async function reviewRefusalText(
  html: string,
  result: Response,
): Promise<string> {
  let submit!: (event: unknown) => Promise<void>;
  const status = { textContent: '', setAttribute() {} };
  const form = {
    action: '/consent/action/decide',
    elements: { nonce: { value: 'rendered-nonce' } },
    querySelectorAll: () => [],
    after() {},
    addEventListener: (_name: string, handler: typeof submit) => {
      submit = handler;
    },
  };
  const script = html.match(
    /<script type="module" nonce="[^"]+">([\s\S]*?)<\/script>/,
  )![1];
  runInNewContext(script, {
    document: {
      querySelector: () => form,
      createElement: () => status,
      getElementById: () => null,
    },
    fetch: async () => result,
  });
  await submit({ preventDefault() {}, submitter: { value: 'deny' } });
  return status.textContent;
}

describe('per-action operator passkey step-up (#3257 S4)', () => {
  test('a paired browser without an operator session is offered operator sign-in', async () => {
    const h = await build();
    const result = await h.api.request(
      '/api/pairing/requests/example/confirm',
      {
        method: 'POST',
        headers: {
          cookie: `__Host-station-device=${h.first.credential}`,
          origin: APP,
        },
      },
    );
    expect(result.status).toBe(403);
    expect(await result.json()).toMatchObject({
      signInUrl: `${ORIGIN}/operator/sign-in`,
    });
  });

  test('a signed-in operator can read pending pairing requests', async () => {
    const h = await build();
    const offer = h.pairing.createOffer({
      endpoint: APP,
      scope: 'orchestration:read',
    });
    const pending = h.pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'New browser',
      source: 'pairing-code',
      requesterPosition: 'unproven',
    });
    const signed = await h.signIn();
    const response = await h.read(signed.cookie, '/api/pairing/requests');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      requests: [
        expect.objectContaining({
          requestId: pending.requestId,
          status: 'pending',
        }),
      ],
    });
  });

  test('a valid operator session starts review while an expired cookie does not block an independently authorized device', async () => {
    const h = await build();
    const approver = h.pair('Approver', 'orchestration:read access:approve');
    const signed = await h.signIn(approver.credential);
    const makePending = () => {
      const offer = h.pairing.createOffer({
        endpoint: APP,
        scope: 'orchestration:read',
      });
      return h.pairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'New browser',
        source: 'pairing-code',
        requesterPosition: 'unproven',
      });
    };
    const first = makePending();
    await requestChange(
      h,
      signed,
      'POST',
      `/api/pairing/requests/${first.requestId}/confirm`,
      {},
    );
    expect(
      h.pairing
        .listRequests()
        .find((entry) => entry.requestId === first.requestId)?.status,
    ).toBe('pending');
    h.clock.now += OPERATOR_SESSION_ABSOLUTE_MS + 1;
    const second = makePending();
    const response = await h.api.request(
      `/api/pairing/requests/${second.requestId}/confirm`,
      {
        method: 'POST',
        headers: {
          cookie: signed.cookie,
          origin: APP,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ matchNumber: second.matchNumber }),
      },
    );
    expect(response.status).toBe(200);
    expect(
      h.pairing
        .listRequests()
        .find((entry) => entry.requestId === second.requestId)?.status,
    ).toBe('confirmed');
  });
  test('an operator can approve a pairing request only after passkey confirmation', async () => {
    const h = await build();
    const signed = await h.signIn();
    const offer = h.pairing.createOffer({
      endpoint: APP,
      scope: 'orchestration:read coding:exec',
    });
    const pending = h.pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'New browser',
      source: 'pairing-code',
      requesterPosition: 'unproven',
    });
    const transaction = await requestChange(
      h,
      signed,
      'POST',
      `/api/pairing/requests/${pending.requestId}/confirm`,
      {},
    );
    expect(
      h.pairing
        .listRequests()
        .find((item) => item.requestId === pending.requestId)?.status,
    ).toBe('pending');
    const statusPath = `/api/pairing/device-access-transactions/${transaction.id}`;
    const statusReads = await Promise.all([
      h.read(signed.cookie, statusPath),
      h.api.request(statusPath, {
        headers: { authorization: `Bearer ${h.operator.credential}` },
      }),
    ]);
    for (const status of statusReads) {
      expect(status.status).toBe(200);
      expect(status.headers.get('cache-control')).toBe('no-store');
      expect(await status.json()).toEqual({ status: 'pending' });
    }
    const review = await reviewChange(h, signed, transaction.id);
    expect(review.html).toContain('Number shown on the device');
    expect(review.html).toContain(
      'Type the six digits “New browser” shows. A different number turns the request down.',
    );
    expect(review.html).toContain('name="matchNumber"');
    expect(review.html).not.toContain('value="' + pending.matchNumber + '"');
    const result = await commitChange(
      h,
      signed,
      transaction.id,
      review,
      2,
      {},
      pending.matchNumber,
    );
    expect(result.status).toBe(200);
    expect(
      h.pairing
        .listRequests()
        .find((item) => item.requestId === pending.requestId)?.status,
    ).toBe('confirmed');
  });

  test('a passkey review cannot approve an unanswered login and the request stays pending', async () => {
    const h = await build();
    const signed = await h.signIn();
    const offer = h.pairing.createOffer({
      endpoint: APP,
      scope: 'orchestration:read',
    });
    const code = { offerId: offer.offerId, proof: offer.challenge };
    const pending = h.pairing.requestPairing({
      ...code,
      deviceName: 'New phone',
      source: 'tailnet',
      requesterPosition: 'off-box',
      requester: { provider: 'tailscale-serve', login: 'casey' },
    });
    const transaction = await requestChange(
      h,
      signed,
      'POST',
      `/api/pairing/requests/${pending.requestId}/confirm`,
      {},
    );
    const review = await reviewChange(h, signed, transaction.id);
    const result = await commitChange(
      h,
      signed,
      transaction.id,
      review,
      2,
      {},
      pending.matchNumber,
    );
    expect(result.status).toBe(409);
    expect(await result.json()).toEqual({
      error: 'commit_refused',
      detail:
        'Choose whose device this is. Reload this page, or approve it on the computer Station runs on.',
    });
    expect(h.pairing.listRequests()).toContainEqual(
      expect.objectContaining({
        requestId: pending.requestId,
        status: 'pending',
      }),
    );
    expect(() =>
      h.pairing.exchange({ ...code, requestId: pending.requestId }),
    ).toThrow('request_not_confirmed');
  });

  test('the consent decision checks proofs before the number', async () => {
    const h = await build();
    const signed = await h.signIn();
    const pending = h.pairing.requestAccess({
      endpoint: APP,
      scope: 'orchestration:read',
      deviceName: 'Matching browser',
      requesterPosition: 'unproven',
    });
    const confirmPath =
      '/api/pairing/requests/' + pending.requestId + '/confirm';
    const incorrect = pending.matchNumber === '000000' ? '111111' : '000000';
    const attemptedStaging = await h.api.request(confirmPath, {
      method: 'POST',
      headers: {
        cookie: signed.cookie,
        origin: APP,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ matchNumber: incorrect }),
    });
    expect(attemptedStaging.status).toBe(400);
    expect(await attemptedStaging.json()).toEqual({
      error: 'match_number_on_passkey_page',
    });
    const transaction = await requestChange(h, signed, 'POST', confirmPath, {});
    const firstReview = await reviewChange(h, signed, transaction.id);
    const fromApp = await h.consent.request(
      '/consent/' + transaction.id + '/decide',
      {
        method: 'POST',
        headers: { ...h.headers(), cookie: signed.cookie, origin: APP },
        body: JSON.stringify({
          nonce: firstReview.nonce,
          matchNumber: incorrect,
        }),
      },
    );
    expect(fromApp.status).toBe(403);
    expect(await fromApp.json()).toEqual({ error: 'origin_mismatch' });
    const missing = await commitChange(h, signed, transaction.id, firstReview);
    expect(missing.status).toBe(409);
    expect(await missing.json()).toEqual({ error: 'match_number_invalid' });
    expect(() => h.pairing.exchange(pending)).toThrow('request_not_confirmed');
    const replay = await commitChange(
      h,
      signed,
      transaction.id,
      firstReview,
      3,
      {},
      incorrect,
    );
    expect(await replay.json()).toEqual({ error: 'nonce_invalid' });
    const secondReview = await reviewChange(h, signed, transaction.id);
    const mismatch = await commitChange(
      h,
      signed,
      transaction.id,
      secondReview,
      3,
      {},
      incorrect,
    );
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toEqual({ error: 'match_number_mismatch' });
    expect(h.logger.info).toHaveBeenCalledWith('Operator step-up decision', {
      result: 'match_number_mismatch',
    });
    expect(() => h.pairing.exchange(pending)).toThrow('request_denied');
  });

  test('cancel on the match-number consent page leaves the pairing request pending', async () => {
    const h = await build();
    const signed = await h.signIn();
    const pending = h.pairing.requestAccess({
      endpoint: APP,
      scope: 'orchestration:read',
      deviceName: 'Phone',
      requesterPosition: 'unproven',
    });
    const review = await requestChange(
      h,
      signed,
      'POST',
      `/api/pairing/requests/${pending.requestId}/confirm`,
      {},
    );
    const { nonce } = await reviewChange(h, signed, review.id);
    const cancelled = await h.consent.request(`/consent/${review.id}/decide`, {
      method: 'POST',
      headers: { ...h.headers(), cookie: signed.cookie },
      body: JSON.stringify({ decision: 'deny', nonce }),
    });
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toEqual({ status: 'denied' });
    expect(h.pairing.listRequests()).toMatchObject([
      { requestId: pending.requestId, status: 'pending' },
    ]);
    expect(() => h.pairing.exchange(pending)).toThrow('request_not_confirmed');
  });

  test('the actual consent page normalizes the same displayed digits as the shared client field', async () => {
    const h = await build();
    const signed = await h.signIn();
    const pending = h.pairing.requestAccess({
      endpoint: APP,
      scope: 'orchestration:read',
      deviceName: 'Phone',
      requesterPosition: 'unproven',
    });
    const transaction = await requestChange(
      h,
      signed,
      'POST',
      `/api/pairing/requests/${pending.requestId}/confirm`,
      {},
    );
    const { html } = await reviewChange(h, signed, transaction.id);
    const script = html.match(
      /<script type="module" nonce="[^"]+">([\s\S]*?)<\/script>/,
    )![1];
    let normalizeEntry: (() => void) | undefined;
    const cells = Array.from({ length: 6 }, () => ({
      textContent: '',
      toggleAttribute() {},
    }));
    const error = { textContent: '' };
    const input = {
      value: '',
      setAttribute() {},
      removeAttribute() {},
      addEventListener(name: string, handler: () => void) {
        if (name === 'input') normalizeEntry = handler;
      },
    };
    runInNewContext(script, {
      document: {
        getElementById: (id: string) => (id === 'match-number' ? input : error),
        querySelectorAll: () => cells,
        createElement: () => ({ setAttribute() {} }),
        querySelector: () => ({ addEventListener() {}, after() {} }),
      },
    });
    expect(normalizeEntry).toBeTypeOf('function');
    for (const raw of [
      '007 120',
      '482\u00a0913',
      '482\u2009913',
      '482-913',
      '４８２９１３',
    ]) {
      input.value = raw;
      normalizeEntry?.();
      expect(input.value).toBe(normalizeMatchNumberEntry(raw));
      expect(cells.map((cell) => cell.textContent).join('')).toBe(input.value);
    }
    input.value = '4829137';
    normalizeEntry?.();
    expect(input.value).toBe('');
    expect(cells.every((cell) => cell.textContent === '')).toBe(true);
    expect(error.textContent).toBe('That’s more than six digits.');
  });

  test('an operator session can deny a pending request without a passkey, and the denied request is gone', async () => {
    const h = await build();
    const signed = await h.signIn();
    const offer = h.pairing.createOffer({
      endpoint: APP,
      scope: 'orchestration:read',
    });
    const pending = h.pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'New browser',
      source: 'pairing-code',
      requesterPosition: 'unproven',
    });
    const response = await h.api.request(
      `/api/pairing/requests/${pending.requestId}`,
      {
        method: 'DELETE',
        headers: { cookie: signed.cookie, origin: APP },
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      requestId: pending.requestId,
      status: 'denied',
    });
    expect(
      h.pairing
        .listRequests()
        .some(
          (item) =>
            item.requestId === pending.requestId && item.status === 'pending',
        ),
    ).toBe(false);
  });

  test.each(['confirm', 'mismatch', 'deny', 'expire', 'revoke'] as const)(
    'a verified consent decision cannot overwrite %s while it awaits commit',
    async (decision) => {
      const h = await build();
      const signed = await h.signIn();
      const pending = h.pairing.requestAccess({
        endpoint: APP,
        scope: 'orchestration:read',
        deviceName: 'New browser',
        requesterPosition: 'unproven',
      });
      const path = `/api/pairing/requests/${pending.requestId}`;
      const transaction = await requestChange(
        h,
        signed,
        'POST',
        `${path}/confirm`,
        {},
      );
      const review = await reviewChange(h, signed, transaction.id);
      let markVerified!: () => void;
      let release!: () => void;
      const verified = new Promise<void>((resolve) => {
        markVerified = resolve;
      });
      const resume = new Promise<void>((resolve) => {
        release = resolve;
      });
      const verify = h.sessionService.verifyStepUp.bind(h.sessionService);
      const assertion = vi
        .spyOn(h.sessionService, 'verifyStepUp')
        .mockImplementationOnce(async (...args) => {
          const key = await verify(...args);
          markVerified();
          await resume;
          return key;
        });
      const committing = commitChange(
        h,
        signed,
        transaction.id,
        review,
        2,
        {},
        pending.matchNumber,
      );
      try {
        await Promise.race([
          verified,
          committing.then((response) => {
            throw new Error(
              `Consent ended before the assertion was verified (HTTP ${response.status}).`,
            );
          }),
        ]);
        const authorization = `Bearer ${h.operator.credential}`;
        if (decision === 'revoke') {
          h.pairing.revokeDevice(h.first.device.id, 'operator-credential');
        } else if (decision === 'expire') {
          h.clock.now = pending.expiresAt + 1;
        } else if (decision === 'deny') {
          const denied = await h.api.request(path, {
            method: 'DELETE',
            headers: { authorization },
          });
          expect(denied.status).toBe(200);
        } else {
          const matchNumber =
            decision === 'confirm'
              ? pending.matchNumber
              : pending.matchNumber === '000000'
                ? '111111'
                : '000000';
          const direct = await h.api.request(`${path}/confirm`, {
            method: 'POST',
            headers: { authorization, 'content-type': 'application/json' },
            body: JSON.stringify({ matchNumber }),
          });
          if (decision === 'mismatch') {
            expect(direct.status).toBe(409);
            expect(await direct.json()).toEqual({
              error: 'match_number_mismatch',
            });
          } else {
            expect(direct.status).toBe(200);
          }
        }
      } finally {
        release();
        assertion.mockRestore();
      }
      const result = await committing;
      expect(result.status).toBe(409);
      expect(await result.json()).toEqual({
        error: decision === 'revoke' ? 'session_ended' : 'not_pending',
      });
      if (decision === 'confirm') {
        expect(h.pairing.exchange(pending).device.name).toBe('New browser');
        return;
      }
      const exchangeError = {
        mismatch: 'request_denied',
        deny: 'request_denied',
        expire: 'offer_expired',
        revoke: 'request_not_confirmed',
      }[decision];
      expect(() => h.pairing.exchange(pending)).toThrow(exchangeError);
    },
  );
  test('People and token controls are unreachable with operator-session authority', async () => {
    const h = await build(),
      signed = await h.signIn();
    const people = await h.read(signed.cookie, '/api/pairing/people');
    expect(people.status).toBe(403);
    expect(await people.json()).toMatchObject({
      error: { code: 'insufficient_scope' },
    });
    // Desktop home possession can read People, but is independently admitted:
    // its session cookie does not turn its writes into step-up requests.
    const local = h.pair('Desktop', 'access:manage', 'device', false, true);
    const cookie = `__Host-station-device=${local.credential}; ${signed.setCookie.split(';')[0]}`;
    const headers = {
      authorization: `Bearer ${local.credential}`,
      cookie,
      origin: APP,
      'content-type': 'application/json',
    };
    expect(
      (await h.api.request('/api/pairing/people', { headers })).status,
    ).toBe(200);
    for (const [method, path, body] of [
      ['PUT', '/api/pairing/people/human:test:casey/group', { group: 'admin' }],
      [
        'POST',
        '/api/pairing/people/human:test:casey/tokens',
        { name: 'CI', scope: 'orchestration:read' },
      ],
      [
        'DELETE',
        '/api/pairing/people/human:test:casey/tokens/token-id',
        undefined,
      ],
    ] as const) {
      const result = await h.api.request(path, {
        method,
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      expect(result.status).toBe(403);
      expect(await result.json()).toMatchObject({
        error: { code: 'operator_credential_required' },
      });
    }
  });

  test.each([
    'grant',
    'revoke',
    'remove-full-access',
    'remove-record',
    'retain-full-access',
  ] as const)('full access warning describes only a grant: %s', async (op) => {
    const h = await build(),
      signed = await h.signIn();
    const full = ['orchestration:read', 'approval:full-access'] as const;
    if (op !== 'grant')
      h.pairing.setDeviceScope(h.second.device.id, [...full], {
        kind: 'presented-credential',
      });
    if (op === 'remove-record')
      h.pairing.revokeDevice(h.second.device.id, 'operator-credential');
    const path = `/api/pairing/devices/${h.second.device.id}`;
    const transaction =
      op === 'revoke' || op === 'remove-record'
        ? await requestChange(
            h,
            signed,
            'DELETE',
            path + (op === 'remove-record' ? '/record' : ''),
          )
        : await requestChange(h, signed, 'POST', path + '/scope', {
            scope:
              op === 'remove-full-access' ? ['orchestration:read'] : [...full],
          });
    await reviewChange(h, signed, transaction.id);
    const description = h.channel.store.get(
      h.channel.tenantId,
      transaction.id,
    )!.description;
    expect(description.warning).toBe(
      op === 'grant'
        ? 'Full access allows this Device to grant unrestricted agent execution.'
        : undefined,
    );
  });

  test.each(['group', 'mint', 'revoke'] as const)(
    '%s rechecks session and target after a host write inside mutation acquisition',
    async (op) => {
      const h = await build(),
        signed = await h.signIn();
      const principalId = 'human:tailscale-serve:casey';
      const personDevice = pairCasey(h.pairing, 'theirs');
      const existing = await h.pairing.mintPersonalToken({
        name: 'Existing',
        ownerPrincipalId: principalId,
        binding: personDevice.device.principalBinding!,
        scope: 'orchestration:read',
        expiresAt: null,
      });
      const path = `/api/pairing/people/${principalId}`;
      const transaction =
        op === 'group'
          ? await requestChange(h, signed, 'PUT', `${path}/group`, {
              group: 'admin',
            })
          : op === 'mint'
            ? await requestChange(h, signed, 'POST', `${path}/tokens`, {
                name: 'New',
                scope: 'orchestration:read',
              })
            : await requestChange(
                h,
                signed,
                'DELETE',
                `${path}/tokens/${existing.token.id}`,
              );
      const review = await reviewChange(h, signed, transaction.id);
      const html = review.html;
      let enter!: () => void, release!: () => void;
      const entered = new Promise<void>((resolve) => {
        enter = resolve;
      });
      const resume = new Promise<void>((resolve) => {
        release = resolve;
      });
      const acquire = fileLocks.acquireFileMutationLockAsync;
      const lock = vi
        .spyOn(fileLocks, 'acquireFileMutationLockAsync')
        .mockImplementationOnce(async (...args) => {
          expect(args[0]).toBe(
            join(
              h.home,
              'security',
              op === 'group'
                ? 'station-groups.json.mutation'
                : 'personal-tokens.json.mutation',
            ),
          );
          enter();
          await resume;
          return acquire(...args);
        });
      const committing = commitChange(h, signed, transaction.id, review);
      try {
        await entered;
        if (op === 'mint') await h.security.assignGroup(principalId, 'admin');
        else h.pairing.revokeDevice(h.first.device.id, 'operator-credential');
      } finally {
        release();
        lock.mockRestore();
      }
      const result = await committing;
      expect(result.status).toBe(409);
      const reason = op === 'mint' ? 'target_changed' : 'session_ended';
      expect(await result.clone().json()).toMatchObject({ error: reason });
      expect(await reviewRefusalText(html, result)).toBe(
        op === 'mint'
          ? 'This changed since you asked. Nothing was applied; open a new request.'
          : 'Your operator session ended; sign in again. Nothing was applied.',
      );
      expect(
        h.channel.store.get(h.channel.tenantId, transaction.id)?.status,
      ).toBe(reason);
      expect(
        h.channel.store.auditTrail(h.channel.tenantId, transaction.id),
      ).toContainEqual({
        at: h.clock.now,
        event: 'closed',
        detail: reason,
      });
      expect(h.security.groupOf(principalId)).toBe(
        op === 'mint' ? 'admin' : 'member',
      );
      expect(
        h.pairing.listPersonalTokens(principalId).map((token) => token.id),
      ).toEqual([existing.token.id]);
    },
  );

  test('Cancel denies on the server without a passkey and a later approve cannot commit', async () => {
    const h = await build(),
      signed = await h.signIn();
    const transaction = await requestChange(h, signed);
    const review = await reviewChange(h, signed, transaction.id);
    const deny = await h.consent.request(`/consent/${transaction.id}/decide`, {
      method: 'POST',
      headers: { ...h.headers(), cookie: signed.cookie },
      body: JSON.stringify({ decision: 'deny', nonce: review.nonce }),
    });
    expect(deny.status).toBe(200);
    expect(await deny.json()).toEqual({ status: 'denied' });
    const status = await h.read(
      signed.cookie,
      `/api/pairing/device-access-transactions/${transaction.id}`,
    );
    expect(await status.json()).toMatchObject({ status: 'denied' });
    const later = await commitChange(h, signed, transaction.id, review);
    expect(later.status).toBe(409);
    expect(await later.json()).toEqual({ error: 'not_pending' });
    expect(
      h.pairing.listDevices().find((d) => d.id === h.second.device.id)?.scope,
    ).toBe(h.second.device.scope);
  });

  test.each([
    'origin',
    'host',
    'metadata',
    'nonce',
    'device cookie',
    'operator cookie',
    'other session',
  ])(
    'Cancel refuses a missing or wrong %s without closing the transaction',
    async (missing) => {
      const h = await build(),
        signed = await h.signIn();
      const transaction = await requestChange(h, signed),
        review = await reviewChange(h, signed, transaction.id);
      const headers = { ...h.headers(), cookie: signed.cookie };
      if (missing === 'origin') headers.origin = APP;
      if (missing === 'host') headers.host = new URL(APP).host;
      if (missing === 'metadata') headers['sec-fetch-site'] = 'same-site';
      if (missing === 'device cookie')
        headers.cookie = signed.cookie.split('; ')[1];
      if (missing === 'operator cookie')
        headers.cookie = signed.cookie.split('; ')[0];
      if (missing === 'other session')
        headers.cookie = (await h.signIn(h.second.credential)).cookie;
      const result = await h.consent.request(
        `/consent/${transaction.id}/decide`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            decision: 'deny',
            nonce: missing === 'nonce' ? 'wrong' : review.nonce,
          }),
        },
      );
      expect(result.status).toBe(
        missing.includes('cookie') || missing === 'other session'
          ? 404
          : missing === 'nonce'
            ? 409
            : 403,
      );
      expect(
        h.channel.store.get(h.channel.tenantId, transaction.id)?.status,
      ).toBe('pending');
    },
  );

  test('account binding requires a passkey decision for the exact pending request', async () => {
    const h = await build();
    const signed = await h.signIn();
    const offer = h.pairing.createOffer({
      endpoint: APP,
      scope: 'orchestration:read',
    });
    const pending = h.pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Member browser',
      requesterPosition: 'unproven',
      accountCandidate: {
        issuer: 'urn:station:operator-session-test',
        subject: 'operator',
        displayName: 'Operator',
      },
      accountCandidateSessionId: 'account-session',
      requireAccountBinding: true,
    });
    const ordinary = await h.api.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      { method: 'POST', headers: { cookie: signed.cookie, origin: APP } },
    );
    expect(ordinary.status).toBe(404);
    expect(
      h.pairing
        .listRequests()
        .find((item) => item.requestId === pending.requestId)?.status,
    ).toBe('pending');
    const transaction = await requestChange(
      h,
      signed,
      'POST',
      `/api/pairing/requests/${pending.requestId}/account-consent`,
      {},
    );
    expect(
      h.pairing
        .listRequests()
        .find((item) => item.requestId === pending.requestId)?.status,
    ).toBe('pending');
    const review = await reviewChange(h, signed, transaction.id);
    expect(review.html).toContain('Member browser');
    const fromApp = await h.consent.request(
      `/consent/${transaction.id}/decide`,
      {
        method: 'POST',
        headers: { ...h.headers(), cookie: signed.cookie, origin: APP },
        body: JSON.stringify({ nonce: review.nonce, decision: 'approve' }),
      },
    );
    expect(fromApp.status).toBe(403);
    expect(
      h.pairing.approvedAccountBindingForRequest(pending.requestId),
    ).toBeUndefined();
    expect(
      (
        await commitChange(
          h,
          signed,
          transaction.id,
          review,
          2,
          {},
          pending.matchNumber,
        )
      ).status,
    ).toBe(200);
    expect(
      h.pairing.approvedAccountBindingForRequest(pending.requestId)?.candidate
        .subject,
    ).toBe('operator');
    expect((await commitChange(h, signed, transaction.id, review)).status).toBe(
      409,
    );
  });

  test.each(['request denied', 'account changed', 'account revoked'] as const)(
    'account approval refuses at commit when %s',
    async (change) => {
      const h = await build();
      const signed = await h.signIn();
      const offer = h.pairing.createOffer({ endpoint: APP });
      const pending = h.pairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Member browser',
        requesterPosition: 'unproven',
        accountCandidate: {
          issuer: 'urn:station:operator-session-test',
          subject: 'operator',
          displayName: 'Operator',
        },
        accountCandidateSessionId: 'account-session',
        requireAccountBinding: true,
      });
      const transaction = await requestChange(
        h,
        signed,
        'POST',
        `/api/pairing/requests/${pending.requestId}/account-consent`,
        {},
      );
      const review = await reviewChange(h, signed, transaction.id);
      if (change === 'request denied') h.pairing.denyRequest(pending.requestId);
      if (change === 'account changed') h.account.subject = 'other';
      if (change === 'account revoked') h.account.disabled = true;
      expect(
        (
          await commitChange(
            h,
            signed,
            transaction.id,
            review,
            2,
            {},
            pending.matchNumber,
          )
        ).status,
      ).toBe(409);
      expect(
        h.pairing.approvedAccountBindingForRequest(pending.requestId),
      ).toBeUndefined();
    },
  );

  test.each([
    ['deciding passkey revoked', 'session_ended', 'request_not_confirmed'],
    ['session ended', 'session_ended', 'request_not_confirmed'],
    ['request denied', 'not_pending', 'request_denied'],
  ] as const)(
    'account approval refuses when %s during provider verification',
    async (change, expectedError, exchangeError) => {
      const h = await build();
      const signed = await h.signIn();
      const approval = await h.enroll();
      const offer = h.pairing.createOffer({
        endpoint: APP,
        scope: 'orchestration:read',
      });
      const pending = h.pairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Member browser',
        requesterPosition: 'unproven',
        accountCandidate: {
          issuer: 'urn:station:operator-session-test',
          subject: 'operator',
          displayName: 'Operator',
        },
        accountCandidateSessionId: 'account-session',
        requireAccountBinding: true,
      });
      const path = `/api/pairing/requests/${pending.requestId}`;
      const transaction = await requestChange(
        h,
        signed,
        'POST',
        `${path}/account-consent`,
        {},
      );
      const review = await reviewChange(h, signed, transaction.id);
      const verify = h.accountAuthentication.verifySessionReference.bind(
        h.accountAuthentication,
      );
      const live = vi
        .spyOn(h.accountAuthentication, 'verifySessionReference')
        .mockImplementationOnce(async (...args) => {
          const result = await verify(...args);
          expect(result.kind).toBe('authenticated');
          if (change === 'deciding passkey revoked') {
            expect(approval.passkey.id).not.toBe(signed.passkey.id);
            h.registry.existing()!.revoke(approval.passkey.id);
            expect((await h.read(signed.cookie)).status).toBe(200);
          } else if (change === 'session ended') {
            h.registry.existing()!.revoke(signed.passkey.id);
          } else {
            const denied = await h.api.request(path, {
              method: 'DELETE',
              headers: { authorization: `Bearer ${h.operator.credential}` },
            });
            expect(denied.status).toBe(200);
          }
          return result;
        });
      const confirm = vi.spyOn(h.pairing, 'confirmRequest');
      const result = await commitChange(
        h,
        { ...signed, authenticator: approval.authenticator },
        transaction.id,
        review,
        2,
        {},
        pending.matchNumber,
      );
      expect(live).toHaveBeenCalledOnce();
      expect(result.status).toBe(409);
      expect(await result.json()).toEqual({ error: expectedError });
      expect(confirm).not.toHaveBeenCalled();
      expect(() =>
        h.pairing.exchange({
          offerId: offer.offerId,
          proof: offer.challenge,
          requestId: pending.requestId,
        }),
      ).toThrow(exchangeError);
      expect(
        h.pairing.approvedAccountBindingForRequest(pending.requestId),
      ).toBeUndefined();
    },
  );

  test('renaming a device from an operator session waits for the passkey: 202 changes nothing, the assertion commits the name once and replay refuses', async () => {
    const h = await build(),
      signed = await h.signIn();
    const namePath = `/api/pairing/devices/${h.second.device.id}/name`;
    const nameOf = () =>
      h.pairing.listDevices().find((d) => d.id === h.second.device.id)?.name;
    const original = nameOf();
    expect(original).not.toBe('Work laptop');

    // The operator session alone cannot rename: the Station asks for a
    // passkey and the name stays as it was.
    const transaction = await requestChange(h, signed, 'POST', namePath, {
      name: 'Work laptop',
    });
    expect(nameOf()).toBe(original);
    expect(transaction.reviewUrl).toContain(ORIGIN);

    // Approving it commits exactly the requested name.
    const review = await reviewChange(h, signed, transaction.id);
    expect((await commitChange(h, signed, transaction.id, review)).status).toBe(
      200,
    );
    expect(nameOf()).toBe('Work laptop');
    const status = await readJson<{ status: string }>(
      await h.read(
        signed.cookie,
        `/api/pairing/device-access-transactions/${transaction.id}`,
      ),
    );
    expect(status.status).toBe('approved');

    // One assertion, one change: replaying the same approval is refused and a
    // second rename needs its own passkey check.
    expect((await commitChange(h, signed, transaction.id, review)).status).toBe(
      409,
    );
    const next = await requestChange(h, signed, 'POST', namePath, {
      name: 'Another name',
    });
    expect(nameOf()).toBe('Work laptop');
    expect(next.id).not.toBe(transaction.id);
  });

  test('a rename approved after the device was removed applies nothing', async () => {
    const h = await build(),
      signed = await h.signIn();
    const namePath = `/api/pairing/devices/${h.second.device.id}/name`;
    const transaction = await requestChange(h, signed, 'POST', namePath, {
      name: 'Work laptop',
    });
    const review = await reviewChange(h, signed, transaction.id);
    h.pairing.revokeDevice(h.second.device.id, 'operator-credential');
    const result = await commitChange(h, signed, transaction.id, review);
    expect(result.status).not.toBe(200);
    expect(
      h.pairing.listDevices().find((d) => d.id === h.second.device.id)?.name,
    ).not.toBe('Work laptop');
  });

  test('the same device can operate only after passkey approval and loses access on revocation', async () => {
    const h = await build(),
      signed = await h.signIn();
    const useDevice = () =>
      h.api.request('/api/transcription', {
        method: 'POST',
        headers: {
          origin: APP,
          authorization: `Bearer ${h.second.credential}`,
        },
      });
    const transaction = await requestChange(h, signed);
    const refused = await useDevice();
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      error: { code: 'insufficient_scope' },
    });
    const review = await reviewChange(h, signed, transaction.id);
    expect((await commitChange(h, signed, transaction.id, review)).status).toBe(
      200,
    );
    const admitted = await useDevice();
    expect(admitted.status).toBe(200);
    expect(await admitted.json()).toMatchObject({ accepted: true });
    h.pairing.revokeDevice(h.second.device.id, 'operator-credential');
    expect((await useDevice()).status).toBe(401);
  });

  test('one assertion commits one device change, response effect matches the direct body and replay refuses', async () => {
    const h = await build(),
      signed = await h.signIn();
    const transaction = await requestChange(h, signed);
    expect(
      h.pairing.listDevices().find((d) => d.id === h.second.device.id)?.scope,
    ).toBe(h.second.device.scope);
    const review = await reviewChange(h, signed, transaction.id);
    const before = h.registry
      .existing()!
      .session(signed.setCookie.split(';')[0].split('=')[1])!;
    expect((await commitChange(h, signed, transaction.id, review)).status).toBe(
      200,
    );
    const status = await h.read(
      signed.cookie,
      `/api/pairing/device-access-transactions/${transaction.id}`,
    );
    expect(status.status).toBe(200);
    const body = await readJson<{ effect: Record<string, unknown> }>(status);
    const direct = await h.api.request(
      `/api/pairing/devices/${h.second.device.id}/scope`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${h.operator.credential}`,
          'content-type': 'application/json',
          origin: APP,
        },
        body: JSON.stringify({
          scope: ['orchestration:read', 'orchestration:operate'],
        }),
      },
    );
    expect(JSON.stringify(body.effect)).toBe(await direct.text());
    expect((await commitChange(h, signed, transaction.id, review)).status).toBe(
      409,
    );
    const after = h.registry
      .existing()!
      .session(signed.setCookie.split(';')[0].split('=')[1])!;
    expect(after.lastUsedAt).toBe(before.lastUsedAt);
    expect(after.expiresAt).toBe(before.expiresAt);
    const next = await requestChange(
      h,
      signed,
      'DELETE',
      `/api/pairing/devices/${h.second.device.id}`,
    );
    expect((await commitChange(h, signed, next.id, review)).status).toBe(409);
    expect(
      h.pairing.listDevices().find((d) => d.id === h.second.device.id)
        ?.revokedAt,
    ).toBeNull();
  });

  test('an assertion for A cannot commit B even with B’s valid nonce', async () => {
    const h = await build(),
      signed = await h.signIn();
    const a = await requestChange(h, signed),
      b = await requestChange(h, signed);
    const ar = await reviewChange(h, signed, a.id),
      br = await reviewChange(h, signed, b.id);
    const result = await commitChange(h, signed, b.id, {
      nonce: br.nonce,
      options: ar.options,
    });
    expect(result.status).toBe(409);
    expect(await result.json()).toEqual({ error: 'authority_required' });
    expect(
      h.pairing.listDevices().find((d) => d.id === h.second.device.id)?.scope,
    ).toBe(h.second.device.scope);
  });

  test('target_changed is terminal even after A to B to A and preserves the host’s change', async () => {
    const h = await build(),
      signed = await h.signIn();
    const t = await requestChange(h, signed),
      r = await reviewChange(h, signed, t.id);
    const changed = h.pairing.setDeviceScope(
      h.second.device.id,
      ['orchestration:read', 'terminal:operate'],
      { kind: 'presented-credential' },
    );
    const result = await commitChange(h, signed, t.id, r);
    expect(result.status).toBe(409);
    expect(await result.json()).toEqual({ error: 'target_changed' });
    expect(h.channel.store.auditTrail(h.channel.tenantId, t.id)).toContainEqual(
      {
        at: h.clock.now,
        event: 'closed',
        detail: 'target_changed',
      },
    );
    expect(
      h.pairing.listDevices().find((d) => d.id === h.second.device.id)?.scope,
    ).toBe(changed.scope);
    const statusPath = `/api/pairing/device-access-transactions/${t.id}`;
    expect(await (await h.read(signed.cookie, statusPath)).json()).toEqual({
      status: 'target_changed',
    });
    h.pairing.setDeviceScope(
      h.second.device.id,
      parsePairingScope(h.second.device.scope)!,
      { kind: 'presented-credential' },
    );
    const reopened = await h.consent.request(`/consent/${t.id}`, {
      headers: {
        ...h.headers(),
        cookie: signed.cookie,
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      },
    });
    expect(reopened.status).toBe(409);
    expect(await reopened.text()).toContain(
      'This changed since you asked. Nothing was applied; open a new request.',
    );
    const later = await commitChange(h, signed, t.id, r, 3);
    expect(await later.json()).toEqual({ error: 'not_pending' });
    expect(await (await h.read(signed.cookie, statusPath)).json()).toEqual({
      status: 'target_changed',
    });
  });

  test.each([
    ['approved', 'Applied. Return to Station.'],
    ['denied', 'Cancelled. Nothing was applied.'],
    ['expired', 'The review expired. Nothing was applied; open a new request.'],
  ] as const)(
    'reopening a %s review explains the outcome without action buttons',
    async (outcome, message) => {
      const h = await build(),
        signed = await h.signIn();
      const t = await requestChange(h, signed),
        r = await reviewChange(h, signed, t.id);
      if (outcome === 'expired') h.clock.now += 5 * 60_000 + 1;
      else if (outcome === 'approved')
        expect((await commitChange(h, signed, t.id, r)).status).toBe(200);
      else
        expect(
          (
            await h.consent.request(`/consent/${t.id}/decide`, {
              method: 'POST',
              headers: { ...h.headers(), cookie: signed.cookie },
              body: JSON.stringify({ nonce: r.nonce, decision: 'deny' }),
            })
          ).status,
        ).toBe(200);
      const reopened = await h.consent.request(`/consent/${t.id}`, {
        headers: {
          ...h.headers(),
          cookie: signed.cookie,
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
        },
      });
      expect(reopened.status).toBe(409);
      const html = await reopened.text();
      expect(html).toContain(message);
      expect(html).not.toContain('<form');
    },
  );

  test.each([
    { name: 'app origin', input: { origin: APP } },
    { name: 'wrong RP', input: { rpId: 'wrong.example.test' } },
    { name: 'UV absent', input: { userVerified: false } },
    { name: 'UP absent', input: { userPresent: false } },
    { name: 'counter regression', input: { counter: 1 } },
  ])(
    'step-up refuses $name through the real assertion verifier',
    async ({ input }) => {
      const h = await build(),
        signed = await h.signIn();
      const t = await requestChange(h, signed),
        r = await reviewChange(h, signed, t.id);
      const result = await commitChange(h, signed, t.id, r, 2, input);
      expect(result.status).toBe(409);
      expect(await result.json()).toEqual({ error: 'authority_required' });
      expect(
        h.pairing.listDevices().find((d) => d.id === h.second.device.id)?.scope,
      ).toBe(h.second.device.scope);
    },
  );

  test.each([
    'origin',
    'host',
    'metadata',
    'nonce',
    'assertion',
    'device cookie',
    'operator cookie',
  ])('consent decide refuses a missing or wrong %s', async (missing) => {
    const h = await build(),
      signed = await h.signIn();
    const t = await requestChange(h, signed),
      r = await reviewChange(h, signed, t.id);
    const headers = { ...h.headers(), cookie: signed.cookie };
    if (missing === 'origin') headers.origin = APP;
    if (missing === 'host') headers.host = new URL(APP).host;
    if (missing === 'metadata') headers['sec-fetch-site'] = 'same-site';
    if (missing === 'device cookie')
      headers.cookie = signed.cookie.split('; ')[1];
    if (missing === 'operator cookie')
      headers.cookie = signed.cookie.split('; ')[0];
    const result = await h.consent.request(`/consent/${t.id}/decide`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        nonce: missing === 'nonce' ? 'wrong' : r.nonce,
        response:
          missing === 'assertion'
            ? undefined
            : signed.authenticator.authenticate(r.options, {
                origin: ORIGIN,
                counter: 2,
              }),
      }),
    });
    expect(result.status).toBe(
      missing.includes('cookie') ? 404 : missing === 'nonce' ? 409 : 403,
    );
    expect(
      h.pairing.listDevices().find((d) => d.id === h.second.device.id)?.scope,
    ).toBe(h.second.device.scope);
  });

  test.each([
    'operator-credential',
    'device-consent-scope',
    'consent-session',
    'native-host',
    'operator-session',
  ] as const)(
    '%s cannot decide a WebAuthn transaction even with its valid nonce',
    async (authority) => {
      const h = await build(),
        signed = await h.signIn();
      const t = await requestChange(h, signed),
        r = await reviewChange(h, signed, t.id);
      expect(
        await h.channel.store.decide(
          h.channel.tenantId,
          t.id,
          'approved',
          r.nonce,
          authority,
          {
            sessionId: h.channel.store.get(h.channel.tenantId, t.id)!
              .operatorSessionId!,
            verify: async () => signed.passkey.id,
          },
        ),
      ).toMatchObject({ ok: false, reason: 'authority_required' });
      expect(
        h.pairing.listDevices().find((d) => d.id === h.second.device.id)?.scope,
      ).toBe(h.second.device.scope);
    },
  );

  test.each([
    'transaction expiry',
    'session expiry',
    'device revocation',
    'passkey revocation',
  ])('%s prevents the pending action from committing', async (event) => {
    const h = await build(),
      signed = await h.signIn();
    const t = await requestChange(h, signed),
      r = await reviewChange(h, signed, t.id);
    if (event === 'transaction expiry') h.clock.now = t.expiresAt;
    if (event === 'session expiry') h.clock.now += OPERATOR_SESSION_IDLE_MS;
    if (event === 'device revocation')
      h.pairing.revokeDevice(h.first.device.id, 'operator-credential');
    if (event === 'passkey revocation')
      h.registry.existing()!.revoke(signed.passkey.id);
    expect((await commitChange(h, signed, t.id, r)).status).toBe(
      event === 'transaction expiry' ? 409 : 404,
    );
    expect(
      h.pairing.listDevices().find((d) => d.id === h.second.device.id)?.scope,
    ).toBe(h.second.device.scope);
    if (event === 'session expiry') {
      const start = await h.api.request(
        `/api/pairing/devices/${h.second.device.id}`,
        { method: 'DELETE', headers: { cookie: signed.cookie, origin: APP } },
      );
      expect(start.status).toBe(403);
      expect(await start.json()).toMatchObject({
        error: { code: 'operator_session_required' },
      });
    }
  });

  test('host reads any action; another operator session can neither read, render nor decide it', async () => {
    const h = await build(),
      first = await h.signIn(),
      other = await h.signIn(h.second.credential);
    const t = await requestChange(h, first);
    const path = `/api/pairing/device-access-transactions/${t.id}`;
    expect(
      (
        await h.api.request(path, {
          headers: { authorization: `Bearer ${h.operator.credential}` },
        })
      ).status,
    ).toBe(200);
    expect((await h.read(other.cookie, path)).status).toBe(404);
    const r = await reviewChange(h, first, t.id);
    expect(
      (
        await h.consent.request(`/consent/${t.id}`, {
          headers: {
            ...h.headers(),
            cookie: other.cookie,
            'sec-fetch-mode': 'navigate',
            'sec-fetch-dest': 'document',
          },
        })
      ).status,
    ).toBe(403);
    expect((await commitChange(h, other, t.id, r)).status).toBe(404);
  });

  test('D8 refuses the same passkey and accepts a different passkey for remote revocation', async () => {
    const h = await build(),
      signed = await h.signIn(),
      backup = await h.enroll();
    const path = `/api/pairing/operator-passkeys/${signed.passkey.id}`;
    const t = await requestChange(h, signed, 'DELETE', path),
      r = await reviewChange(h, signed, t.id);
    const refused = await commitChange(h, signed, t.id, r);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: 'commit_refused',
      detail: 'Use a different passkey to revoke this one.',
    });
    expect(h.channel.store.get(h.channel.tenantId, t.id)?.status).toBe(
      'pending',
    );
    expect(h.registry.existing()!.get(signed.passkey.id)?.revokedAt).toBeNull();
    const r2 = await reviewChange(h, signed, t.id);
    const result = await commitChange(
      h,
      { ...signed, authenticator: backup.authenticator },
      t.id,
      r2,
      1,
    );
    expect(result.status).toBe(200);
    expect(
      h.registry.existing()!.get(signed.passkey.id)?.revokedAt,
    ).not.toBeNull();
    expect((await h.read(signed.cookie)).status).toBe(403);
  });

  test('D12 group and D13 tokens use expected state; a token secret appears once only in the initiating commit response', async () => {
    const h = await build(),
      signed = await h.signIn();
    pairCasey(h.pairing, 'theirs');
    const principalId = 'human:tailscale-serve:casey',
      groupPath = `/api/pairing/people/${principalId}/group`;
    const stale = await requestChange(h, signed, 'PUT', groupPath, {
      group: 'admin',
    });
    const sr = await reviewChange(h, signed, stale.id);
    await h.security.assignGroup(principalId, 'admin');
    expect((await commitChange(h, signed, stale.id, sr)).status).toBe(409);
    const group = await requestChange(h, signed, 'PUT', groupPath, {
      group: 'member',
    });
    expect(
      (
        await commitChange(
          h,
          signed,
          group.id,
          await reviewChange(h, signed, group.id),
          3,
        )
      ).status,
    ).toBe(200);
    expect(h.security.groupOf(principalId)).toBe('member');
    const staleMint = await requestChange(
      h,
      signed,
      'POST',
      `/api/pairing/people/${principalId}/tokens`,
      { name: 'Stale', scope: 'orchestration:read' },
    );
    const staleReview = await reviewChange(h, signed, staleMint.id);
    await h.security.assignGroup(principalId, 'admin');
    expect(
      (await commitChange(h, signed, staleMint.id, staleReview, 4)).status,
    ).toBe(409);
    expect(h.pairing.listPersonalTokens(principalId)).toHaveLength(0);
    await h.security.assignGroup(principalId, 'member');
    const mint = await requestChange(
      h,
      signed,
      'POST',
      `/api/pairing/people/${principalId}/tokens`,
      { name: 'Automation', scope: 'orchestration:read' },
    );
    const mr = await reviewChange(h, signed, mint.id);
    const result = await commitChange(h, signed, mint.id, mr, 5);
    expect(result.status).toBe(200);
    const committed = await readJson<{ secret: string }>(result);
    expect(committed.secret).toMatch(/^stp_/);
    expect(h.security.verifyCredential(committed.secret)).toBe(true);
    const path = `/api/pairing/device-access-transactions/${mint.id}`;
    for (let read = 0; read < 2; read++) {
      const projection = await (await h.read(signed.cookie, path)).text();
      expect(projection).not.toContain(committed.secret);
      expect(JSON.parse(projection)).toMatchObject({
        effect: { token: { name: 'Automation' } },
      });
      expect(projection).not.toContain('"secret"');
    }
    expect(
      JSON.stringify(h.channel.store.get(h.channel.tenantId, mint.id)),
    ).not.toContain(committed.secret);
    const replay = await commitChange(h, signed, mint.id, mr, 5);
    expect(replay.status).toBe(409);
    expect(await replay.text()).not.toContain(committed.secret);
    const other = await h.signIn(h.second.credential);
    expect((await h.read(other.cookie, path)).status).toBe(404);
    expect((await commitChange(h, other, mint.id, mr)).status).toBe(404);
    const token = h.pairing.listPersonalTokens(principalId)[0];
    const revoke = await requestChange(
      h,
      signed,
      'DELETE',
      `/api/pairing/people/${principalId}/tokens/${token.id}`,
    );
    expect(
      (
        await commitChange(
          h,
          signed,
          revoke.id,
          await reviewChange(h, signed, revoke.id),
          6,
        )
      ).status,
    ).toBe(200);
    expect(h.security.verifyCredential(committed.secret)).toBe(false);
    const tied = h.pairing
      .listDevices()
      .find(
        (device) =>
          device.principalBinding &&
          'provider' in device.principalBinding &&
          device.principalBinding.provider === 'tailscale-serve',
      );
    const token2 = await h.pairing.mintPersonalToken({
      name: 'Stale revoke',
      ownerPrincipalId: principalId,
      binding: tied!.principalBinding!,
      scope: 'orchestration:read',
      expiresAt: null,
    });
    // Keeping one Station can't tell the maker of takes the same step.
    const keepPath = `/api/pairing/people/${principalId}/tokens/${token2.token.id}/keep`;
    const list = h.pairing.listPersonalTokens.bind(h.pairing);
    const waits = vi
      .spyOn(h.pairing, 'listPersonalTokens')
      .mockImplementation((owner) =>
        list(owner).map((entry) => ({
          ...entry,
          waiting: 'maker-not-recorded' as const,
        })),
      );
    const kept = vi
      .spyOn(h.pairing, 'keepPersonalToken')
      .mockResolvedValue(true);
    // An agent's call starts no review, not even on the owner's session.
    for (const [method, path, body] of [
      ['POST', keepPath, undefined],
      [
        'POST',
        '/api/pairing/waiting-tokens/keep',
        { tokenIds: [token2.token.id] },
      ],
      ['DELETE', keepPath.replace(/\/keep$/, ''), undefined],
    ] as const) {
      const refused = await h.api.request(path, {
        method,
        headers: {
          cookie: signed.cookie,
          origin: APP,
          'content-type': 'application/json',
          [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      expect([401, 403], `${method} ${path}`).toContain(refused.status);
    }
    const keep = await requestChange(h, signed, 'POST', keepPath);
    expect(kept).not.toHaveBeenCalled();
    expect(
      (
        await commitChange(
          h,
          signed,
          keep.id,
          await reviewChange(h, signed, keep.id),
          7,
        )
      ).status,
    ).toBe(200);
    expect(kept).toHaveBeenCalledWith(
      token2.token.id,
      principalId,
      expect.any(Function),
    );
    waits.mockRestore();
    kept.mockRestore();
    const staleRevoke = await requestChange(
      h,
      signed,
      'DELETE',
      `/api/pairing/people/${principalId}/tokens/${token2.token.id}`,
    );
    const staleRevokeReview = await reviewChange(h, signed, staleRevoke.id);
    await h.pairing.revokePersonalToken(token2.token.id, principalId);
    expect(
      (await commitChange(h, signed, staleRevoke.id, staleRevokeReview, 8))
        .status,
    ).toBe(409);
  });
});

describe('S4 action lifecycle and admission boundaries', () => {
  test('device revoke ends its sessions, records the passkey actor durably, and remove-record commits its projected record', async () => {
    const h = await build(),
      signed = await h.signIn(),
      other = await h.signIn(h.second.credential);
    const revoke = await requestChange(
      h,
      signed,
      'DELETE',
      `/api/pairing/devices/${h.second.device.id}`,
    );
    const review = await reviewChange(h, signed, revoke.id);
    const results = await Promise.all([
      commitChange(h, signed, revoke.id, review),
      commitChange(h, signed, revoke.id, review),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect((await h.read(other.cookie)).status).toBe(401);
    const reloaded = new EnvironmentSecurityService({
      homeDir: h.home,
      now: () => h.clock.now,
    });
    await reloaded.initialize();
    const revoked = reloaded.devicePairing
      .listDevices()
      .find((d) => d.id === h.second.device.id)!;
    expect(revoked.revocation).toEqual({
      state: 'recorded',
      actor: 'operator-passkey',
      reason: 'owner-request',
    });
    const remove = await requestChange(
      h,
      signed,
      'DELETE',
      `/api/pairing/devices/${h.second.device.id}/record`,
    );
    expect(
      (
        await commitChange(
          h,
          signed,
          remove.id,
          await reviewChange(h, signed, remove.id),
          3,
        )
      ).status,
    ).toBe(200);
    const status = await h.read(
      signed.cookie,
      `/api/pairing/device-access-transactions/${remove.id}`,
    );
    expect(await status.json()).toEqual({
      status: 'approved',
      effect: revoked,
    });
    expect(
      h.pairing.listDevices().some((d) => d.id === h.second.device.id),
    ).toBe(false);
  });

  test.each(['expired', 'other-device'] as const)(
    '%s session refuses every new S4 leaf',
    async (mode) => {
      const h = await build(),
        signed = await h.signIn();
      if (mode === 'expired') h.clock.now += OPERATOR_SESSION_IDLE_MS;
      const cookie =
        mode === 'other-device'
          ? signed.cookie.replace(h.first.credential, h.second.credential)
          : signed.cookie;
      for (const [method, path] of [
        ['POST', `/api/pairing/devices/${h.second.device.id}/scope`],
        ['DELETE', `/api/pairing/devices/${h.second.device.id}`],
        ['DELETE', `/api/pairing/devices/${h.second.device.id}/record`],
        ['GET', '/api/pairing/device-access-transactions/unknown'],
        ['PUT', '/api/pairing/people/human:test:casey/group'],
        ['POST', '/api/pairing/people/human:test:casey/tokens'],
        ['DELETE', '/api/pairing/people/human:test:casey/tokens/unknown'],
        ['DELETE', `/api/pairing/operator-passkeys/${signed.passkey.id}`],
      ]) {
        const response = await h.api.request(path, {
          method,
          headers: { cookie, origin: APP },
        });
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({
          error: { code: 'operator_session_required' },
          signInUrl: `${ORIGIN}/operator/sign-in`,
        });
      }
    },
  );

  test('grant policy refuses an ungrantable scope before opening any consent transaction', async () => {
    const h = await build(),
      signed = await h.signIn();
    const create = vi.spyOn(h.channel.store, 'create');
    const response = await h.api.request(
      `/api/pairing/devices/${h.second.device.id}/scope`,
      {
        method: 'POST',
        headers: {
          cookie: signed.cookie,
          origin: APP,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          scope: ['orchestration:read', 'access:manage'],
        }),
      },
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: 'scope_not_grantable',
    });
    expect(create).not.toHaveBeenCalled();
  });

  test.each(['unknown', 'revoked'] as const)(
    '%s assertion credential cannot approve a pending action',
    async (state) => {
      const h = await build(),
        signed = await h.signIn();
      const backup =
        state === 'revoked'
          ? await h.enroll()
          : { authenticator: new SoftwareAuthenticator() };
      if ('passkey' in backup) h.registry.existing()!.revoke(backup.passkey.id);
      const t = await requestChange(h, signed),
        r = await reviewChange(h, signed, t.id);
      expect(
        (
          await commitChange(
            h,
            { ...signed, authenticator: backup.authenticator },
            t.id,
            r,
            1,
          )
        ).status,
      ).toBe(409);
      expect(
        h.pairing.listDevices().find((d) => d.id === h.second.device.id)?.scope,
      ).toBe(h.second.device.scope);
    },
  );

  test('passkey revocation refuses an expected-state mismatch without revoking the deciding passkey', async () => {
    const h = await build(),
      signed = await h.signIn(),
      backup = await h.enroll();
    const t = await requestChange(
      h,
      signed,
      'DELETE',
      `/api/pairing/operator-passkeys/${backup.passkey.id}`,
    );
    const r = await reviewChange(h, signed, t.id);
    h.registry.existing()!.revoke(backup.passkey.id);
    expect((await commitChange(h, signed, t.id, r)).status).toBe(409);
    expect(h.registry.existing()!.get(signed.passkey.id)?.revokedAt).toBeNull();
  });
});

describe('S4 authority matrix for the independent host and Device paths', () => {
  test.each(['local-grant', 'ui-bootstrap', 'internal'] as const)(
    '%s has no operator-session authority on the new action leaves',
    async (authority) => {
      const h = await build();
      const device =
        authority === 'internal'
          ? null
          : h.pair(
              authority,
              'access:manage',
              'device',
              false,
              authority === 'ui-bootstrap' ? 'ui-bootstrap' : true,
            );
      const headers = device
        ? { authorization: `Bearer ${device.credential}`, origin: APP }
        : {
            [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
            [INTERNAL_PROXY_CALLER_HEADER]: 'local',
            origin: APP,
          };
      const environment = {
        incoming: { socket: { remoteAddress: '127.0.0.1' } },
      };
      const list = await h.api.request(
        '/api/pairing/devices',
        { headers },
        environment,
      );
      expect(list.status).toBe(authority === 'internal' ? 401 : 200);
      for (const [method, path, localGrantRefusal] of [
        [
          'GET',
          '/api/pairing/device-access-transactions/unknown',
          'operator_session_required',
        ],
        [
          'PUT',
          '/api/pairing/people/human:test:casey/group',
          'operator_credential_required',
        ],
        [
          'POST',
          '/api/pairing/people/human:test:casey/tokens',
          'operator_credential_required',
        ],
        [
          'DELETE',
          '/api/pairing/people/human:test:casey/tokens/unknown',
          'operator_credential_required',
        ],
        ['DELETE', '/api/pairing/operator-passkeys/unknown', undefined],
      ] as const) {
        const response = await h.api.request(
          path,
          { method, headers },
          environment,
        );
        const code =
          authority === 'ui-bootstrap'
            ? 'insufficient_scope'
            : authority === 'local-grant'
              ? localGrantRefusal
              : undefined;
        expect(response.status, path).toBe(code ? 403 : 401);
        expect(await response.json(), path).toMatchObject(
          code ? { error: { code } } : { error: 'authentication_required' },
        );
      }
      const scope = await h.api.request(
        `/api/pairing/devices/${h.second.device.id}/scope`,
        {
          method: 'POST',
          headers: {
            ...headers,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            scope: ['orchestration:read', 'orchestration:operate'],
          }),
        },
        environment,
      );
      expect(scope.status).toBe(authority === 'ui-bootstrap' ? 200 : 401);
      const revoke = await h.api.request(
        `/api/pairing/devices/${h.second.device.id}`,
        { method: 'DELETE', headers },
        environment,
      );
      expect(revoke.status).toBe(authority === 'ui-bootstrap' ? 200 : 401);
      h.pairing.revokeDevice(h.second.device.id, 'operator-credential');
      const remove = await h.api.request(
        `/api/pairing/devices/${h.second.device.id}/record`,
        { method: 'DELETE', headers },
        environment,
      );
      expect(remove.status).toBe(authority === 'ui-bootstrap' ? 200 : 401);
    },
  );
});

describe('allowed addresses (first-release 2.5)', () => {
  const NEW_APP = 'https://laptop.example.test';
  const askForAccess = (h: StepUpHarness, origin: string) =>
    h.api.request(PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        deviceName: 'Laptop browser',
        showsMatchNumber: true,
      }),
    });
  /** A code request: the one pairing request a page on an added address may make. */
  const askToPair = (h: StepUpHarness, origin: string) => {
    const offer = h.pairing.createOffer({
      endpoint: APP,
      scope: 'orchestration:read',
    });
    return h.api.request(PUBLIC_DEVICE_PAIRING_REQUEST_PATH, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        deviceName: 'Laptop browser',
        showsMatchNumber: true,
        offerId: offer.offerId,
        proof: offer.challenge,
      }),
    });
  };
  const asOperator = (path: string, body?: unknown, method = 'POST') =>
    ({
      path,
      init: {
        method,
        headers: {
          origin: APP,
          'content-type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    }) as const;
  async function store() {
    return new AllowedAddressStore({ securityDir: makeTemp('station-addr-') });
  }

  test('Devices keeps a local grant signed in when address administration is refused', async () => {
    const h = await build({ allowedAddresses: await store() });
    const local = h.pair('Desktop', 'access:manage', 'device', false, true);
    const onUnauthorized = vi.fn();
    let credential = local.credential;
    setClientCredentialResolver(() => ({
      origin: APP,
      credential,
      onUnauthorized,
    }));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('origin', APP);
      return h.api.request(String(input), { ...init, headers });
    });

    await expect(fetchPairedDevices(APP)).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: local.device.id }),
      ]),
    );
    await expect(fetchAllowedAddresses(APP)).rejects.toMatchObject({
      status: 403,
    });
    expect(onUnauthorized).not.toHaveBeenCalled();

    credential = 'invalid';
    await expect(fetchAllowedAddresses(APP)).rejects.toMatchObject({
      status: 401,
    });
    expect(onUnauthorized).toHaveBeenCalledOnce();
  });

  async function addThroughPasskey(
    h: StepUpHarness,
    signed: SignedOperator,
    origin: string,
  ) {
    const transaction = await requestChange(
      h,
      signed,
      'POST',
      '/api/pairing/allowed-addresses',
      { origin },
    );
    const review = await reviewChange(h, signed, transaction.id);
    expect(review.html).toContain(origin);
    // What the person is asked to approve: a device connects from there with a
    // code, keeps only its own access, and has no voice.
    expect(review.html).toContain(
      'Pages on this address can connect a device to this Station with a code from this Station. That device can then use this Station from there, with the access it was given.',
    );
    expect(review.html).toContain('available there.');
    return commitChange(h, signed, transaction.id, review);
  }

  test('an address not on the list is refused, added with a passkey, then may pair with a code, and removing it refuses it again', async () => {
    const addresses = await store();
    const h = await build({ allowedAddresses: addresses });
    const signed = await h.signIn();

    const refused = await askToPair(h, NEW_APP);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({
      error: { code: 'origin_forbidden' },
    });

    const committed = await addThroughPasskey(h, signed, NEW_APP);
    expect(committed.status).toBe(200);
    expect(addresses.origins()).toEqual([NEW_APP]);

    const accepted = await askToPair(h, NEW_APP);
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toMatchObject({
      deviceName: 'Laptop browser',
    });

    const removed = await h.api.request(
      '/api/pairing/allowed-addresses/remove',
      {
        method: 'POST',
        headers: {
          cookie: signed.cookie,
          origin: APP,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ origin: NEW_APP }),
      },
    );
    expect(removed.status).toBe(200);
    expect(addresses.origins()).toEqual([]);
    expect((await askToPair(h, NEW_APP)).status).toBe(403);
  });

  test('an open page that names its person keeps every passkey-session control', async () => {
    const addresses = await store();
    const h = await build({
      allowedAddresses: addresses,
      // May also write by itself, for the other half below.
      firstScope: 'orchestration:read orchestration:operate',
    });
    const signed = await h.signIn();
    const named = await h.read(signed.cookie, '/api/auth/authority');
    const person = named.headers.get('X-Fixture-Person')!;
    expect(person).toMatch(/^human:/);
    const write = (
      method: string,
      path: string,
      body?: unknown,
      { cookie = signed.cookie, name = true } = {},
    ) =>
      h.api.request(path, {
        method,
        headers: {
          cookie,
          origin: APP,
          'content-type': 'application/json',
          ...(name ? { [WRITTEN_FOR_HEADER]: encodeURIComponent(person) } : {}),
        },
        ...(method === 'DELETE' ? {} : { body: JSON.stringify(body ?? {}) }),
      });
    const pending = () => {
      const offer = h.pairing.createOffer({
        endpoint: APP,
        scope: 'orchestration:read',
      });
      return h.pairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'New browser',
        source: 'pairing-code',
        requesterPosition: 'unproven',
      }).requestId;
    };
    const device = `/api/pairing/devices/${h.second.device.id}`;
    for (const [status, method, path, body] of [
      [202, 'POST', `/api/pairing/requests/${pending()}/confirm`, {}],
      [200, 'DELETE', `/api/pairing/requests/${pending()}`],
      [
        202,
        'POST',
        `${device}/scope`,
        {
          scope: ['orchestration:read', 'orchestration:operate'],
          expectedScope: h.second.device.scope,
        },
      ],
      [202, 'DELETE', device],
      [202, 'POST', '/api/pairing/allowed-addresses', { origin: NEW_APP }],
    ] as const) {
      const done = await write(method, path, body);
      expect(done.status, `${method} ${path}`).toBe(status);
    }
    // The rest answer the same with a name as without one.
    for (const [method, path, body] of [
      ['POST', `${device}/name`, { name: 'Renamed' }],
      ['POST', '/api/pairing/allowed-addresses/remove', { origin: NEW_APP }],
      ['PUT', '/api/pairing/people/human:test:casey/group', { group: 'admin' }],
      ['POST', '/api/pairing/people/human:test:casey/tokens', { name: 'CI' }],
      ['DELETE', '/api/pairing/people/human:test:casey/tokens/token-id'],
      ['POST', '/api/outside-agent/requests/request-id/approval', {}],
      ['POST', '/api/outside-agent/requests/request-id/denial', {}],
      ['POST', '/api/outside-agent/grants/grant-id/change', {}],
      ['POST', '/api/outside-agent/grants/grant-id/revoke', {}],
    ] as const) {
      const answer = await write(method, path, body);
      const before = await write(method, path, body, { name: false });
      const text = await answer.text();
      expect(text, path).not.toContain(WRITTEN_FOR_SOMEBODY_ELSE_CODE);
      expect(answer.status, path).toBe(before.status);
    }
    // The same page's ordinary writes, with and without the session.
    const audio = (cookie: string) =>
      write('POST', '/api/transcription', {}, { cookie });
    expect((await audio(signed.cookie)).status).toBe(200);
    const account = await audio(`${signed.cookie}; fixture_account=session`);
    expect(account.status).toBe(409);
    expect(await account.json()).toMatchObject({
      code: WRITTEN_FOR_SOMEBODY_ELSE_CODE,
    });
  });

  test('an operator session adds nothing until the passkey confirms', async () => {
    const addresses = await store();
    const h = await build({ allowedAddresses: addresses });
    const signed = await h.signIn();
    await requestChange(h, signed, 'POST', '/api/pairing/allowed-addresses', {
      origin: NEW_APP,
    });
    expect(addresses.origins()).toEqual([]);
    expect((await askToPair(h, NEW_APP)).status).toBe(403);
  });

  test('the host operator credential adds an address directly and the list reports where each came from', async () => {
    const addresses = await store();
    const h = await build({ allowedAddresses: addresses });
    const auth = { authorization: `Bearer ${h.operator.credential}` };
    const added = await h.api.request('/api/pairing/allowed-addresses', {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ origin: `${NEW_APP}/` }),
    });
    expect(added.status).toBe(201);
    const listed = await h.api.request('/api/pairing/allowed-addresses', {
      headers: auth,
    });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({
      addresses: [
        { origin: 'http://localhost:3141', kind: 'own' },
        { origin: 'https://start-up.example.test', kind: 'startup' },
        { origin: NEW_APP, kind: 'added', addedAt: expect.any(Number) },
      ],
      limit: 32,
      viewerCanChange: true,
    });
  });

  test('an address that is already one of the Station’s own is refused on add, and a stored duplicate is not listed', async () => {
    const addresses = await store();
    const h = await build({ allowedAddresses: addresses });
    const auth = {
      authorization: `Bearer ${h.operator.credential}`,
      'content-type': 'application/json',
    };
    for (const origin of [
      'http://localhost:3141',
      'https://start-up.example.test',
    ]) {
      const refused = await h.api.request('/api/pairing/allowed-addresses', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ origin }),
      });
      expect(refused.status, origin).toBe(409);
      expect(await refused.json()).toEqual({ error: 'address_exists' });
    }
    // A list written before that rule may still hold the same address twice.
    addresses.add('http://localhost:3141', 1_700_000_000_000);
    addresses.add(NEW_APP, 1_700_000_000_000);
    const listed = await h.api.request('/api/pairing/allowed-addresses', {
      headers: auth,
    });
    const body = (await listed.json()) as {
      addresses: Array<{ origin: string; kind: string }>;
    };
    expect(
      body.addresses.filter(
        (entry) => entry.origin === 'http://localhost:3141',
      ),
    ).toEqual([{ origin: 'http://localhost:3141', kind: 'own' }]);
    expect(body.addresses.map((entry) => entry.kind)).toEqual([
      'own',
      'startup',
      'added',
    ]);
  });

  test.each([
    ['a path', 'https://laptop.example.test/app'],
    ['a query', 'https://laptop.example.test/?x=1'],
    ['credentials', 'https://user:pw@laptop.example.test'],
    ['a wildcard', 'https://*.example.test'],
    ['another scheme', 'ftp://laptop.example.test'],
    ['plain text', 'laptop'],
  ])('refuses an address with %s', async (_name, origin) => {
    const addresses = await store();
    const h = await build({ allowedAddresses: addresses });
    const response = await h.api.request('/api/pairing/allowed-addresses', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${h.operator.credential}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ origin }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_address' });
    expect(addresses.origins()).toEqual([]);
  });

  test('an address already fixed is a duplicate and cannot be removed', async () => {
    const addresses = await store();
    const h = await build({ allowedAddresses: addresses });
    const call = (path: string) =>
      h.api.request(path, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${h.operator.credential}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ origin: 'https://start-up.example.test' }),
      });
    expect((await call('/api/pairing/allowed-addresses')).status).toBe(409);
    const removal = await call('/api/pairing/allowed-addresses/remove');
    expect(removal.status).toBe(409);
    expect(await removal.json()).toEqual({ error: 'address_fixed' });
  });

  test('a device with device administration may read the list but not change it', async () => {
    const addresses = await store();
    const h = await build({ allowedAddresses: addresses });
    const admin = h.pair('Device administrator');
    h.pairing.setDeviceScope(
      admin.device.id,
      ['orchestration:read', 'access:devices'],
      { kind: 'presented-credential' },
    );
    const headers = {
      cookie: `__Host-station-device=${admin.credential}`,
      origin: APP,
      'content-type': 'application/json',
    };
    const read = await h.api.request('/api/pairing/allowed-addresses', {
      headers,
    });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ viewerCanChange: false });
    for (const request of [
      asOperator('/api/pairing/allowed-addresses', { origin: NEW_APP }),
      asOperator('/api/pairing/allowed-addresses/remove', { origin: NEW_APP }),
    ])
      expect(
        (
          await h.api.request(request.path, {
            ...request.init,
            headers: { ...request.init.headers, ...headers },
          })
        ).status,
      ).toBeGreaterThanOrEqual(401);
    expect(addresses.origins()).toEqual([]);
  });

  describe('the address check (first-run-10 and 11)', () => {
    const probe = (h: StepUpHarness, origin?: string) =>
      h.api.request(PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH, {
        headers: origin ? { origin } : {},
      });

    test('an address not on the list can read that it is refused, and learns nothing else', async () => {
      const h = await build({ allowedAddresses: await store() });
      const response = await probe(h, NEW_APP);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ accepts: false });
      // Readable by exactly the page that asked, with no credentials.
      expect(response.headers.get('access-control-allow-origin')).toBe(NEW_APP);
      expect(
        response.headers.get('access-control-allow-credentials'),
      ).toBeNull();
      expect(response.headers.get('vary')).toContain('Origin');
      expect(response.headers.get('cache-control')).toBe('no-store');
    });

    test('every answer is the one fixed shape, with no name and no source, only once the address is listed', async () => {
      const addresses = await store();
      const h = await build({ allowedAddresses: addresses });
      expect(await (await probe(h, NEW_APP)).json()).toEqual({
        accepts: false,
      });
      addresses.add(NEW_APP, 1_700_000_000_000);
      const accepted = await probe(h, NEW_APP);
      expect(await accepted.json()).toEqual({ accepts: true });
      expect(accepted.headers.get('access-control-allow-origin')).toBe(NEW_APP);
      expect(
        accepted.headers.get('access-control-allow-credentials'),
      ).toBeNull();
      // A configured address and the page's own are the same shape: the
      // answer never says which source admitted it.
      expect(await (await probe(h, APP)).json()).toEqual({ accepts: true });
    });

    // Finding 3: the status read is credential-free for every origin, through
    // the production gates and the production public CORS wrapper together.
    test.each([
      ['a configured address', APP, true],
      ['a stored address', NEW_APP, true],
      ['an unlisted address', 'https://elsewhere.example.test', false],
    ])(
      '%s reads it with no credentials, on the read and its preflight',
      async (_name, origin, accepts) => {
        const addresses = await store();
        addresses.add(NEW_APP, 1_700_000_000_000);
        const h = await build({ allowedAddresses: addresses });
        const read = await probe(h, origin);
        expect(await read.json()).toEqual({ accepts });
        expect(read.headers.get('access-control-allow-origin')).toBe(origin);
        expect(read.headers.get('access-control-allow-credentials')).toBeNull();
        const preflight = await h.api.request(
          PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH,
          {
            method: 'OPTIONS',
            headers: { origin, 'access-control-request-method': 'GET' },
          },
        );
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get('access-control-allow-origin')).toBe(
          origin,
        );
        expect(
          preflight.headers.get('access-control-allow-credentials'),
        ).toBeNull();
        expect(preflight.headers.get('access-control-allow-methods')).toBe(
          'GET, OPTIONS',
        );
      },
    );

    test('a flood from one peer is answered with a fixed refusal before any origin is looked at', async () => {
      const h = await build({ allowedAddresses: await store() });
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 70; attempt += 1)
        statuses.push((await probe(h, NEW_APP)).status);
      expect(statuses.slice(0, 60).every((status) => status === 200)).toBe(
        true,
      );
      const limited = await probe(h, NEW_APP);
      expect(limited.status).toBe(429);
      expect(await limited.json()).toEqual({ error: 'rate_limited' });
    });

    test('it answers for a code, which an added address may send; an access request is refused from that address however the browser calls it', async () => {
      const addresses = await store();
      addresses.add(NEW_APP, 1_700_000_000_000);
      const h = await build({ allowedAddresses: addresses });
      const ask = async (fetchSite: string) =>
        (
          (await (
            await h.api.request(PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH, {
              headers: { origin: NEW_APP, 'sec-fetch-site': fetchSite },
            })
          ).json()) as { accepts: boolean }
        ).accepts;
      const accessRequest = async (fetchSite: string) =>
        (
          await h.api.request(PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH, {
            method: 'POST',
            headers: {
              origin: NEW_APP,
              'sec-fetch-site': fetchSite,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              deviceName: 'Laptop browser',
              showsMatchNumber: true,
            }),
          })
        ).status;
      expect(await ask('same-origin')).toBe(true);
      expect(await ask('cross-site')).toBe(true);
      expect((await askToPair(h, NEW_APP)).status).toBe(202);
      // The cross-site refusal stays until the narrow cross-origin request
      // ships: an added address is for codes, so asking for access from it is
      // refused whatever the browser reports.
      expect(await accessRequest('same-origin')).toBe(403);
      expect(await accessRequest('cross-site')).toBe(403);
    });

    test('checking spends nothing: no request, offer or device is created, whatever the answer', async () => {
      const addresses = await store();
      addresses.add(NEW_APP, 1_700_000_000_000);
      const h = await build({ allowedAddresses: addresses });
      const before = {
        requests: h.pairing.listRequests().length,
        devices: h.pairing.listDevices().length,
      };
      for (const origin of [NEW_APP, 'https://elsewhere.example.test', APP])
        expect((await probe(h, origin)).status).toBe(200);
      expect({
        requests: h.pairing.listRequests().length,
        devices: h.pairing.listDevices().length,
      }).toEqual(before);
    });

    test('a call with no origin answers the fixed shape, and a query string the error every public pairing route gives', async () => {
      const h = await build({ allowedAddresses: await store() });
      expect(await (await probe(h)).json()).toEqual({ accepts: false });
      const withQuery = await h.api.request(
        `${PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH}?probe=1`,
        { headers: { origin: APP } },
      );
      expect(withQuery.status).toBe(400);
      expect(await withQuery.json()).toEqual({ error: 'invalid_request' });
      const sibling = await h.api.request(
        `${PUBLIC_DEVICE_PAIRING_REQUEST_PATH}?probe=1`,
        { method: 'POST', headers: { origin: APP } },
      );
      expect(sibling.status).toBe(400);
      expect(await sibling.json()).toEqual({ error: 'invalid_request' });
    });

    test('the exemption is this one read: another path or method from an unlisted address is still refused', async () => {
      const h = await build({ allowedAddresses: await store() });
      for (const [method, path] of [
        ['POST', PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH],
        ['GET', '/api/pairing/allowed-addresses'],
        ['GET', '/api/projects'],
      ] as const) {
        const response = await h.api.request(path, {
          method,
          headers: { origin: NEW_APP },
        });
        expect(response.status, `${method} ${path}`).toBe(403);
        expect(await response.json()).toEqual({
          error: { code: 'origin_forbidden' },
        });
      }
    });
  });

  // Finding 1: the stored list is for pairing alone. These run through the
  // production gates, the production public CORS wrapper and the production
  // public pairing routes, in production's order, with three kinds of origin:
  // one the Station was configured with, one an operator added, and a stranger.
  describe('an added address is for pairing only (production composition)', () => {
    const STRANGER = 'https://elsewhere.example.test';
    const json = { 'content-type': 'application/json' };
    async function composed() {
      const addresses = await store();
      addresses.add(NEW_APP, 1_700_000_000_000);
      return build({ allowedAddresses: addresses });
    }
    const preflight = (
      h: StepUpHarness,
      origin: string,
      path: string,
      method: string,
    ) =>
      h.api.request(path, {
        method: 'OPTIONS',
        headers: {
          origin,
          'access-control-request-method': method,
          'access-control-request-headers': 'content-type',
        },
      });

    test('a code request from an added address is answered, with no credentials, and so is its preflight', async () => {
      const h = await composed();
      const answer = await askToPair(h, NEW_APP);
      expect(answer.status).toBe(202);
      expect(answer.headers.get('access-control-allow-origin')).toBe(NEW_APP);
      expect(answer.headers.get('access-control-allow-credentials')).toBeNull();
      const asked = await preflight(
        h,
        NEW_APP,
        PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
        'POST',
      );
      expect(asked.status).toBe(204);
      expect(asked.headers.get('access-control-allow-origin')).toBe(NEW_APP);
      expect(asked.headers.get('access-control-allow-credentials')).toBeNull();
      expect(asked.headers.get('access-control-allow-methods')).toBe(
        'POST, OPTIONS',
      );
      expect(asked.headers.get('access-control-allow-headers')).not.toMatch(
        /authorization/iu,
      );
    });

    test('a bearer exchange from an added address trades an approved request for a credential, with no credentials sent back', async () => {
      const h = await composed();
      const offer = h.pairing.createOffer({
        endpoint: APP,
        scope: 'orchestration:read',
      });
      const pending = h.pairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Laptop browser',
        source: 'pairing-code',
        requesterPosition: 'unproven',
      });
      h.pairing.confirmRequest(
        pending.requestId,
        { kind: 'presented-credential' },
        undefined,
        { matchNumber: pending.matchNumber, mayDeny: true },
      );
      const exchanged = await h.api.request(
        PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
        {
          method: 'POST',
          headers: { origin: NEW_APP, ...json },
          body: JSON.stringify({
            offerId: offer.offerId,
            proof: offer.challenge,
            requestId: pending.requestId,
          }),
        },
      );
      expect(exchanged.status).toBe(200);
      expect(exchanged.headers.get('access-control-allow-origin')).toBe(
        NEW_APP,
      );
      expect(
        exchanged.headers.get('access-control-allow-credentials'),
      ).toBeNull();
    });

    /** An approved request, traded for a read-only bearer from `origin`. */
    async function connectFrom(
      h: StepUpHarness,
      origin: string,
      scope = 'orchestration:read',
    ) {
      const offer = h.pairing.createOffer({ endpoint: APP, scope });
      const pending = h.pairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Laptop browser',
        source: 'pairing-code',
        requesterPosition: 'unproven',
      });
      h.pairing.confirmRequest(
        pending.requestId,
        { kind: 'presented-credential' },
        undefined,
        { matchNumber: pending.matchNumber, mayDeny: true },
      );
      const exchanged = await h.api.request(
        PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
        {
          method: 'POST',
          headers: { origin, ...json },
          body: JSON.stringify({
            offerId: offer.offerId,
            proof: offer.challenge,
            requestId: pending.requestId,
          }),
        },
      );
      const body = (await exchanged.clone().json()) as {
        credential?: string;
        access?: { effectiveScope: string; ownerStanding: boolean };
      };
      return { exchanged, credential: body.credential, access: body.access };
    }
    const noCredentials = (response: Response, origin: string) => {
      expect(response.headers.get('access-control-allow-origin')).toBe(origin);
      expect(
        response.headers.get('access-control-allow-credentials'),
      ).toBeNull();
    };

    test('a device on an added address connects end to end: the code exchange, the handshake, the authority read and the API, all by its bearer', async () => {
      const h = await composed();
      const { exchanged, credential } = await connectFrom(h, NEW_APP);
      expect(exchanged.status).toBe(200);
      noCredentials(exchanged, NEW_APP);
      expect(credential).toBeTruthy();
      const bearer = { origin: NEW_APP, authorization: `Bearer ${credential}` };
      for (const path of [
        PUBLIC_STATION_HANDSHAKE_PATH,
        '/api/auth/authority',
        '/api/projects',
      ]) {
        const read = await h.api.request(path, { headers: bearer });
        expect(read.status, path).toBe(200);
        noCredentials(read, NEW_APP);
        // The page reads the envelope marker the client checks for.
        expect(read.headers.get('access-control-expose-headers'), path).toMatch(
          /x-station-envelope/iu,
        );
      }
      // Its preflight allows the bearer, and offers no credentials.
      const asked = await preflight(h, NEW_APP, '/api/projects', 'GET');
      expect(asked.status).toBe(204);
      noCredentials(asked, NEW_APP);
      expect(asked.headers.get('access-control-allow-headers')).toMatch(
        /authorization/iu,
      );
    });

    test('a page on an allowed address may read which Station answers without an access, and only that', async () => {
      const h = await composed();
      const answer = await h.api.request(PUBLIC_STATION_HANDSHAKE_PATH, {
        headers: {
          origin: NEW_APP,
          accept: 'application/json',
          cookie: `__Host-station-device=${h.operator.credential}`,
        },
      });
      expect(answer.status).toBe(200);
      noCredentials(answer, NEW_APP);
      expect(await answer.json()).toMatchObject({
        environmentId: 'fixture-environment',
        cookie: null,
      });
      // No other request goes with it: not another method on the same address,
      // nothing below it, and not for a page that was never added.
      const without = { origin: NEW_APP, accept: 'application/json' };
      for (const [path, init] of [
        [PUBLIC_STATION_HANDSHAKE_PATH, { method: 'POST' }],
        [`${PUBLIC_STATION_HANDSHAKE_PATH}/proof`, { method: 'POST' }],
        [`${PUBLIC_STATION_HANDSHAKE_PATH}/`, {}],
        ['/api/system/identity', {}],
      ] as const) {
        const refused = await h.api.request(path, {
          ...init,
          headers: without,
        });
        expect(refused.status, path).toBe(403);
        expect(refused.headers.get('access-control-allow-origin')).toBeNull();
      }
      const stranger = await h.api.request(PUBLIC_STATION_HANDSHAKE_PATH, {
        headers: { origin: 'http://never-added.example.test' },
      });
      expect(stranger.status).toBe(403);
      expect(stranger.headers.get('access-control-allow-origin')).toBeNull();
    });

    test('the exchange receipt tells a device what it may use now, and whether it acts as an owner device', async () => {
      const h = await composed();
      const standard = pairingScopePresetString('standard');
      const owner = await connectFrom(h, NEW_APP, standard);
      expect(owner.access).toEqual({
        effectiveScope: standard,
        ownerStanding: true,
      });
      // A read-only device has no host shell, so no owner standing.
      const reader = await connectFrom(h, NEW_APP);
      expect(reader.access).toEqual({
        effectiveScope: 'orchestration:read',
        ownerStanding: false,
      });
    });

    test('voice is closed to an added address, and the Station says so where the page asks', async () => {
      const h = await composed();
      const { credential } = await connectFrom(h, NEW_APP);
      const added = await h.api.request('/api/system/voice-port', {
        headers: { origin: NEW_APP, authorization: `Bearer ${credential}` },
      });
      expect(await added.json()).toEqual({ success: true, voice: false });
      const own = await h.api.request('/api/system/voice-port', {
        headers: {
          origin: APP,
          authorization: `Bearer ${h.operator.credential}`,
        },
      });
      expect(await own.json()).toEqual({ success: true, port: 3143 });
    });

    // Dictation records in the page and uploads the audio with the device's own
    // bearer; it never opens the voice socket, so an added address keeps it.
    test('a device on an added address can upload audio for dictation with its own bearer, and only with the access to operate', async () => {
      const h = await composed();
      const upload = (credential: string | undefined, origin = NEW_APP) =>
        h.api.request('/api/transcription', {
          method: 'POST',
          headers: {
            origin,
            'content-type': 'audio/webm;codecs=opus',
            ...(credential ? { authorization: `Bearer ${credential}` } : {}),
          },
          body: new Uint8Array([1, 2, 3, 4]),
        });
      // The page's preflight for an audio upload is answered, without credentials.
      const asked = await h.api.request('/api/transcription', {
        method: 'OPTIONS',
        headers: {
          origin: NEW_APP,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization,content-type',
        },
      });
      expect(asked.status).toBe(204);
      noCredentials(asked, NEW_APP);
      expect(asked.headers.get('access-control-allow-headers')).toMatch(
        /authorization/iu,
      );
      expect(asked.headers.get('access-control-allow-headers')).toMatch(
        /content-type/iu,
      );
      expect(asked.headers.get('access-control-allow-methods')).toMatch(
        /POST/u,
      );

      const operator = await connectFrom(
        h,
        NEW_APP,
        pairingScopePresetString('standard'),
      );
      const accepted = await upload(operator.credential);
      expect(accepted.status).toBe(200);
      noCredentials(accepted, NEW_APP);
      expect(await accepted.json()).toEqual({
        accepted: true,
        contentType: 'audio/webm;codecs=opus',
      });

      // A read-only device may not transcribe, and nothing without a bearer may.
      const reader = await connectFrom(h, NEW_APP);
      expect((await upload(reader.credential)).status).toBe(403);
      expect((await upload(undefined)).status).toBe(403);
    });

    // A same-origin browser GET carries no Origin, so the address the request
    // was sent to decides whether it is a page on an added address.
    describe('a request that names no Origin, sent to an added address', () => {
      const host = { host: new URL(NEW_APP).host };
      const sentTo = (
        h: StepUpHarness,
        path: string,
        headers: Record<string, string>,
      ) => h.api.request(path, { headers: { ...host, ...headers } });

      test('is refused when its only credential is a cookie, whoever the cookie belongs to', async () => {
        const h = await composed();
        const { credential } = await connectFrom(h, NEW_APP);
        for (const path of [
          '/api/auth/authority',
          '/api/projects',
          '/api/system/voice-port',
        ]) {
          for (const secret of [credential, h.operator.credential]) {
            const refused = await sentTo(h, path, {
              cookie: `__Host-station-device=${secret}`,
            });
            expect(refused.status, path).toBe(403);
            expect(await refused.json()).toEqual({
              error: { code: 'origin_forbidden' },
            });
          }
        }
        // The public handshake answers nobody's cookie either way: it is
        // served without one, and the cookie is not read.
        const handshake = await sentTo(h, PUBLIC_STATION_HANDSHAKE_PATH, {
          cookie: `__Host-station-device=${h.operator.credential}`,
        });
        expect(handshake.status).toBe(200);
      });

      test('is accepted with the device’s own bearer, and a stray cookie beside it is never seen', async () => {
        const h = await composed();
        const { credential } = await connectFrom(h, NEW_APP);
        const bearer = `Bearer ${credential}`;
        for (const path of [
          PUBLIC_STATION_HANDSHAKE_PATH,
          '/api/auth/authority',
          '/api/projects',
        ]) {
          const read = await sentTo(h, path, { authorization: bearer });
          expect(read.status, path).toBe(200);
        }
        const stray = await sentTo(h, '/api/projects', {
          authorization: bearer,
          // A cookie that would admit the operator, were it read.
          cookie: `__Host-station-device=${h.operator.credential}`,
        });
        expect(stray.status).toBe(200);
        expect(await stray.json()).toMatchObject({ cookie: null });
      });

      test('is told voice is closed to it, where it asks', async () => {
        const h = await composed();
        const { credential } = await connectFrom(h, NEW_APP);
        const answer = await sentTo(h, '/api/system/voice-port', {
          authorization: `Bearer ${credential}`,
        });
        expect(await answer.json()).toEqual({ success: true, voice: false });
      });

      test('never reaches account authentication', async () => {
        const h = await composed();
        const { credential } = await connectFrom(h, NEW_APP);
        const read = await sentTo(h, '/api/projects', {
          authorization: `Bearer ${credential}`,
          cookie: 'fixture_account=presented',
        });
        expect(read.status).toBe(200);
        expect(h.account.authenticateCalls).toBe(0);
      });

      test('is unchanged for a configured address and for a client that names no address', async () => {
        const h = await composed();
        const { credential } = await connectFrom(h, NEW_APP);
        // A configured address keeps its cookie and its voice port.
        const configured = await h.api.request('/api/projects', {
          headers: {
            host: new URL(APP).host,
            cookie: `__Host-station-device=${h.operator.credential}`,
          },
        });
        expect(configured.status).toBe(200);
        expect(await configured.json()).toMatchObject({
          cookie: `__Host-station-device=${h.operator.credential}`,
        });
        const voice = await h.api.request('/api/system/voice-port', {
          headers: {
            host: new URL(APP).host,
            authorization: `Bearer ${h.operator.credential}`,
          },
        });
        expect(await voice.json()).toEqual({ success: true, port: 3143 });
        // An ordinary authenticated client that sets no Host of its own.
        const plain = await h.api.request('/api/projects', {
          headers: { authorization: `Bearer ${credential}` },
        });
        expect(plain.status).toBe(200);
      });
    });

    test('an added address is never honoured with a cookie: a cookie without a bearer is refused with no credentialed CORS, and one beside a bearer is never seen', async () => {
      const h = await composed();
      const { credential } = await connectFrom(h, NEW_APP);
      for (const path of ['/api/auth/authority', '/api/projects']) {
        // The device's own session cookie, and the operator's, are both
        // worthless here without the bearer.
        for (const secret of [credential, h.operator.credential]) {
          const refused = await h.api.request(path, {
            headers: {
              origin: NEW_APP,
              cookie: `__Host-station-device=${secret}`,
            },
          });
          expect(refused.status, path).toBe(403);
          expect(refused.headers.get('access-control-allow-origin')).toBeNull();
          expect(
            refused.headers.get('access-control-allow-credentials'),
          ).toBeNull();
        }
      }
      const bare = await h.api.request('/api/projects', {
        headers: { origin: NEW_APP },
      });
      expect(bare.status).toBe(403);
      // Beside a bearer the cookie is dropped before any handler reads it,
      // while the same request from a configured origin keeps it.
      const bearer = `Bearer ${credential}`;
      const stored = await h.api.request('/api/projects', {
        headers: {
          origin: NEW_APP,
          authorization: bearer,
          cookie: 'unrelated=1',
        },
      });
      expect(stored.status).toBe(200);
      expect(await stored.json()).toMatchObject({ cookie: null });
      const configured = await h.api.request('/api/projects', {
        headers: { origin: APP, authorization: bearer, cookie: 'unrelated=1' },
      });
      expect(await configured.json()).toMatchObject({ cookie: 'unrelated=1' });
    });

    test('an added address is refused where a bearer is not enough: the cookie exchange and an access request', async () => {
      const h = await composed();
      const { credential } = await connectFrom(h, NEW_APP);
      const cookieExchange = await h.api.request(
        PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
        {
          method: 'POST',
          headers: { origin: NEW_APP, ...json },
          body: JSON.stringify({
            offerId: 'offer',
            proof: 'proof',
            requestId: 'request',
            delivery: DEVICE_PAIRING_BROWSER_COOKIE_DELIVERY,
          }),
        },
      );
      expect(cookieExchange.status).toBe(403);
      expect(await cookieExchange.json()).toEqual({
        error: 'origin_forbidden',
      });
      expect((await askForAccess(h, NEW_APP)).status).toBe(403);
      // Even with a bearer, Request access is a Station-page act.
      const withBearer = await h.api.request(
        PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
        {
          method: 'POST',
          headers: {
            origin: NEW_APP,
            authorization: `Bearer ${credential}`,
            ...json,
          },
          body: JSON.stringify({
            deviceName: 'Laptop browser',
            showsMatchNumber: true,
          }),
        },
      );
      expect(withBearer.status).toBe(403);
    });

    test('a page on an added address that is also the address it reached is still given a bearer, never a cookie', async () => {
      const h = await composed();
      const offer = h.pairing.createOffer({
        endpoint: APP,
        scope: 'orchestration:read',
      });
      const pending = h.pairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Laptop browser',
        source: 'pairing-code',
        requesterPosition: 'unproven',
      });
      h.pairing.confirmRequest(
        pending.requestId,
        { kind: 'presented-credential' },
        undefined,
        { matchNumber: pending.matchNumber, mayDeny: true },
      );
      // The request URL's own origin is the page's origin: the shape a page
      // served from the added address itself makes.
      const same = (delivery?: string) =>
        h.api.request(`${NEW_APP}${PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH}`, {
          method: 'POST',
          headers: {
            origin: NEW_APP,
            'sec-fetch-site': 'same-origin',
            ...json,
          },
          body: JSON.stringify({
            offerId: offer.offerId,
            proof: offer.challenge,
            requestId: pending.requestId,
            ...(delivery ? { delivery } : {}),
          }),
        });
      const cookie = await same(DEVICE_PAIRING_BROWSER_COOKIE_DELIVERY);
      expect(cookie.status).toBe(403);
      expect(cookie.headers.get('set-cookie')).toBeNull();
      // The refusal spent nothing: the same offer still trades for a bearer.
      const bearer = await same();
      expect(bearer.status).toBe(200);
      expect(bearer.headers.get('set-cookie')).toBeNull();
      expect(
        ((await bearer.json()) as { credential?: string }).credential,
      ).toBeTruthy();
    });

    test('a bearer from an added address gets only what its own grant allows', async () => {
      const h = await composed();
      const { credential } = await connectFrom(h, NEW_APP);
      // A read-only device may not change the list, from any address.
      const change = await h.api.request('/api/pairing/allowed-addresses', {
        method: 'POST',
        headers: {
          origin: NEW_APP,
          authorization: `Bearer ${credential}`,
          ...json,
        },
        body: JSON.stringify({ origin: 'https://another.example.test' }),
      });
      expect(change.status).toBe(403);
      noCredentials(change, NEW_APP);
    });

    test('a configured address is unchanged: credentialed on the API and on the pairing routes', async () => {
      const h = await composed();
      const api = await preflight(h, APP, '/api/projects', 'GET');
      expect(api.status).toBe(204);
      expect(api.headers.get('access-control-allow-origin')).toBe(APP);
      expect(api.headers.get('access-control-allow-credentials')).toBe('true');
      const pairing = await askToPair(h, APP);
      expect(pairing.status).toBe(202);
      expect(pairing.headers.get('access-control-allow-origin')).toBe(APP);
      expect(pairing.headers.get('access-control-allow-credentials')).toBe(
        'true',
      );
      expect(
        (
          await preflight(h, APP, PUBLIC_DEVICE_PAIRING_REQUEST_PATH, 'POST')
        ).headers.get('access-control-allow-credentials'),
      ).toBe('true');
    });

    // Finding 2: pairing-only routes never reach deployment-account
    // authentication. The fixture's provider counts every time it runs.
    describe('deployment-account authentication', () => {
      const withAccountCookie = { cookie: 'fixture_account=presented' };
      test('never runs for the address check, even when an account credential is presented', async () => {
        const h = await composed();
        for (const origin of [NEW_APP, APP, STRANGER]) {
          const answered = await h.api.request(
            PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH,
            { headers: { origin, ...withAccountCookie } },
          );
          expect(answered.status).toBe(200);
        }
        expect(h.account.authenticateCalls).toBe(0);
      });

      test('never runs for a code request or an exchange from an added address, and the request names no account', async () => {
        const h = await composed();
        const offer = h.pairing.createOffer({
          endpoint: APP,
          scope: 'orchestration:read',
        });
        const asked = await h.api.request(PUBLIC_DEVICE_PAIRING_REQUEST_PATH, {
          method: 'POST',
          headers: { origin: NEW_APP, ...json, ...withAccountCookie },
          body: JSON.stringify({
            deviceName: 'Laptop browser',
            showsMatchNumber: true,
            offerId: offer.offerId,
            proof: offer.challenge,
          }),
        });
        expect(asked.status).toBe(202);
        const body = (await asked.json()) as { accountCandidate?: unknown };
        expect(body.accountCandidate).toBeUndefined();
        const exchanged = await h.api.request(
          PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
          {
            method: 'POST',
            headers: { origin: NEW_APP, ...json, ...withAccountCookie },
            body: JSON.stringify({
              offerId: offer.offerId,
              proof: offer.challenge,
              requestId: 'missing',
            }),
          },
        );
        // Refused for what it is (nothing to exchange), not for an account.
        expect(exchanged.status).not.toBe(401);
        expect(h.account.authenticateCalls).toBe(0);
      });

      test('never runs for a bearer request from an added address', async () => {
        const h = await composed();
        const { credential } = await connectFrom(h, NEW_APP);
        const read = await h.api.request('/api/projects', {
          headers: {
            origin: NEW_APP,
            authorization: `Bearer ${credential}`,
            ...withAccountCookie,
          },
        });
        expect(read.status).toBe(200);
        expect(h.account.authenticateCalls).toBe(0);
      });

      test.each(['tailnet', 'pairing-code'] as const)(
        'a signed-in account needs the number for a code approved in advance (%s)',
        async (source) => {
          const h = await composed();
          h.account.subject = 'guest';
          const offer = h.pairing.createOffer({
            endpoint: APP,
            approval: 'on-create',
            scope: 'orchestration:read orchestration:operate terminal:operate',
          });
          const code = { offerId: offer.offerId, proof: offer.challenge };
          const requester = {
            provider: 'tailscale-serve',
            login: 'guest@example.test',
          };
          const asked = await h.api.request(
            PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
            {
              method: 'POST',
              headers: {
                origin: APP,
                ...json,
                ...withAccountCookie,
                ...(source === 'tailnet'
                  ? {
                      [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
                      [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
                        JSON.stringify(requester),
                      ).toString('base64url'),
                    }
                  : {}),
              },
              body: JSON.stringify({
                ...code,
                deviceName: 'Guest phone',
                showsMatchNumber: true,
              }),
            },
            { incoming: { socket: { remoteAddress: '127.0.0.1' } } },
          );
          expect(asked.status).toBe(202);
          const pending =
            await readJson<DevicePairingCodeRequestResponse>(asked);
          expect(pending).toMatchObject({
            status: 'pending',
            matchNumber: expect.stringMatching(/^\d{6}$/),
            accountCandidate: { subject: 'guest' },
            source,
            ...(source === 'tailnet' ? { requester } : {}),
          });
          const exchange = () =>
            h.pairing.exchange({ ...code, requestId: pending.requestId });
          expect(exchange).toThrow('request_not_confirmed');
          const approved = await h.api.request(
            `/api/pairing/requests/${pending.requestId}/confirm`,
            {
              method: 'POST',
              headers: {
                ...json,
                authorization: `Bearer ${h.operator.credential}`,
              },
              body: JSON.stringify({
                matchNumber: pending.matchNumber,
                bindAccountIdentity: true,
              }),
            },
          );
          if (source === 'tailnet') {
            expect(approved.status).toBe(409);
            expect(await approved.json()).toEqual({
              error: 'person_binding_unavailable',
            });
            expect(exchange).toThrow('request_not_confirmed');
            const loginApproval = await h.api.request(
              `/api/pairing/requests/${pending.requestId}/confirm`,
              {
                method: 'POST',
                headers: {
                  ...json,
                  authorization: `Bearer ${h.operator.credential}`,
                },
                body: JSON.stringify({
                  matchNumber: pending.matchNumber,
                  bindVerifiedIdentity: true,
                }),
              },
            );
            expect(loginApproval.status, await loginApproval.text()).toBe(200);
            expect(exchange().device.principalBinding).toMatchObject({
              provider: requester.provider,
              subject: requester.login,
            });
            return;
          }
          expect(approved.status, await approved.text()).toBe(200);
          const { credential, device } = exchange();
          const cookie = `__Host-station-device=${credential}`;
          const path = '/api/auth/authority';
          expect(
            (await h.read(`${cookie}; ${withAccountCookie.cookie}`, path))
              .status,
          ).toBe(200);
          const signedOut = await h.read(cookie, path);
          expect(signedOut.status).toBe(401);
          expect(await signedOut.json()).toMatchObject({
            error: { code: 'account_authentication_required' },
          });
          expect(h.pairing.deviceOwner(device.id)?.kind).toBe('person');
        },
      );

      test('still runs for a configured address, where account pairing is required', async () => {
        const h = await composed();
        const offer = h.pairing.createOffer({
          endpoint: APP,
          scope: 'orchestration:read',
        });
        const asked = await h.api.request(PUBLIC_DEVICE_PAIRING_REQUEST_PATH, {
          method: 'POST',
          headers: { origin: APP, ...json, ...withAccountCookie },
          body: JSON.stringify({
            deviceName: 'Laptop browser',
            showsMatchNumber: true,
            offerId: offer.offerId,
            proof: offer.challenge,
          }),
        });
        expect(asked.status).toBe(202);
        expect(h.account.authenticateCalls).toBeGreaterThan(0);
      });
    });

    test('an unlisted address is refused on the API, on the pairing routes and on their preflights', async () => {
      const h = await composed();
      expect((await askToPair(h, STRANGER)).status).toBe(403);
      expect((await askForAccess(h, STRANGER)).status).toBe(403);
      // A bearer opens nothing for an address nobody added.
      const bearer = await h.api.request('/api/projects', {
        headers: {
          origin: STRANGER,
          authorization: `Bearer ${h.operator.credential}`,
        },
      });
      expect(bearer.status).toBe(403);
      expect(bearer.headers.get('access-control-allow-origin')).toBeNull();
      for (const [method, path] of [
        ['POST', PUBLIC_DEVICE_PAIRING_REQUEST_PATH],
        ['POST', PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH],
        ['GET', '/api/projects'],
      ] as const) {
        const asked = await preflight(h, STRANGER, path, method);
        expect(asked.status, `OPTIONS ${path}`).toBe(403);
        expect(asked.headers.get('access-control-allow-origin')).toBeNull();
      }
    });

    test('a change made with the operator session must come from one of Station’s own pages', async () => {
      const addresses = await store();
      const h = await build({ allowedAddresses: addresses });
      const signed = await h.signIn();
      const change = (path: string, origin?: string) =>
        h.api.request(path, {
          method: 'POST',
          headers: {
            cookie: signed.cookie,
            ...(origin ? { origin } : {}),
            ...json,
          },
          body: JSON.stringify({ origin: NEW_APP }),
        });
      for (const path of [
        '/api/pairing/allowed-addresses',
        '/api/pairing/allowed-addresses/remove',
      ]) {
        // With no Origin a session cannot say which page is calling, and a
        // page on an added address is refused by the gate before the route.
        for (const origin of [undefined, NEW_APP]) {
          const refused = await change(path, origin);
          expect(refused.status, `${path} from ${origin}`).toBe(403);
        }
      }
      expect(addresses.origins()).toEqual([]);
    });
  });

  test('a stored list survives a restart and an unreadable file admits nobody', async () => {
    const dir = makeTemp('station-addr-');
    const first = new AllowedAddressStore({ securityDir: dir });
    first.add(NEW_APP, 1_700_000_000_000);
    expect(new AllowedAddressStore({ securityDir: dir }).list()).toEqual([
      { origin: NEW_APP, addedAt: 1_700_000_000_000 },
    ]);
    writeFileSync(join(dir, 'allowed-addresses.json'), '{not json', {
      mode: 0o600,
    });
    expect(new AllowedAddressStore({ securityDir: dir }).origins()).toEqual([]);
  });
});
