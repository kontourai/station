import { createHmac } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type HttpBindings } from '@hono/node-server';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  type DevicePairingCodeRequestResponse,
  type DevicePairingOffer,
  PAIRING_SCOPE_HOME_CONTROL,
  type PairedDevice,
  PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
  PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
  PUBLIC_DEVICE_PAIRING_LOCAL_ACCESS_PATH,
  PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_ELIGIBILITY_PATH,
  PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
  PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_STARTUP_PROOF_PATH,
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
} from '@kontourai/station-contracts';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { Hono } from 'hono';
import {
  ensureWindowsDirectoriesTrusted,
  runWindowsTrustCommand,
  WINDOWS_TRUST_COMMAND_TIMEOUT_MS,
} from '@kontourai/station-shared/windows-path-trust';
import { Hono } from 'hono';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import { openOutsideHostChannel } from '../../../packages/cli/src/commands/outside-host-channel.js';
import type { ProfileCredentialStore } from '../../../packages/cli/src/commands/profile-credentials.js';
import { PairingFailureLimiter } from '../../security/pairing-failure-limiter.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  runtimeRequestPrincipalMayAccessHttpRoute,
} from '../../security/runtime-request-security.js';
import { OperatorPasskeyEnrollmentService } from '../../services/identity/operator-passkey-enrollment.js';
import { OperatorPasskeyRegistry } from '../../services/identity/operator-passkey-registry.js';
import { RelayEnrollmentService } from '../../services/identity/relay-enrollment-service.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import { openRelayEnrollmentJournal } from '../../services/relay/relay-enrollment-journal.js';
import { ClientConnectionPresence } from '../../services/ssh/client-connection-presence.js';
import { DevicePairingNotificationProvider } from '../../services/ssh/device-pairing-notifications.js';
import { DevicePairingService } from '../../services/ssh/device-pairing-service.js';
import {
  devicePairingRequests,
  deviceSessionExchanges,
} from '../../telemetry/metrics.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_INGRESS_IDENTITY_HEADER,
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
  type PairingApprovalAuditRecord,
  type PairingAuthFailureAuditRecord,
} from '../routes/runtime-routes.js';

/**
 * #2315: on Windows every local-grant configure hardens its directory and its
 * temporary file through PowerShell, and each start is a cold start on a
 * loaded hosted runner. Twenty-odd harnesses here repeated that product seam
 * without asserting anything about it, and one start past its timeout failed
 * the required Windows check. Route tests therefore skip the ACL step; the one
 * test that owns the local-grant file boundary opts back into the real
 * implementation, which on Windows sets and reads back both ACLs (and throws
 * if either is not current-user protected).
 */
const windowsTrust = vi.hoisted(() => ({
  real: false,
  hardened: 0,
  phase: 'idle',
}));
vi.mock(
  '@kontourai/station-shared/windows-path-trust',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@kontourai/station-shared/windows-path-trust')
      >();
    type TrustRunner = typeof actual.runWindowsTrustCommand;
    const runTrust = (
      operation: string,
      run: TrustRunner,
      apply: (runner: TrustRunner) => void,
    ) => {
      const call = ++windowsTrust.hardened;
      const started = performance.now();
      const report = (
        event: string,
        details?: {
          preparationMs: number;
          processMs: number;
          status: number | null;
          timedOut: boolean;
        },
      ) => {
        if (process.platform === 'win32')
          console.info(
            `[local-grant-trust] ${JSON.stringify({ event, operation, call, phase: windowsTrust.phase, elapsedMs: Math.round(performance.now() - started), ...details })}`,
          );
      };
      report('started');
      let outcome = 'threw';
      try {
        apply((...args) => {
          const processStarted = performance.now();
          const result = run(...args);
          const errorCode = (result.error as NodeJS.ErrnoException | undefined)
            ?.code;
          report('process-returned', {
            preparationMs: Math.round(processStarted - started),
            processMs: Math.round(performance.now() - processStarted),
            status: result.status,
            timedOut: errorCode === 'ETIMEDOUT',
          });
          return result;
        });
        outcome = 'returned';
      } finally {
        report(outcome);
      }
    };
    return {
      ...actual,
      ensureWindowsDirectoriesTrusted: (
        ...args: Parameters<typeof actual.ensureWindowsDirectoriesTrusted>
      ) => {
        if (!windowsTrust.real) return;
        const [run, paths] = args;
        runTrust('directory', run, (runner) =>
          actual.ensureWindowsDirectoriesTrusted(runner, paths),
        );
      },
      hardenWindowsPathsTrusted: (
        ...args: Parameters<typeof actual.hardenWindowsPathsTrusted>
      ) => {
        if (!windowsTrust.real) return;
        const [run, targets] = args;
        runTrust('empty-file', run, (runner) =>
          actual.hardenWindowsPathsTrusted(runner, targets),
        );
      },
    };
  },
);

const MASTER_CREDENTIAL = 'master-credential';
const ENVIRONMENT_ID = '11111111-1111-4111-8111-111111111111';
const REMOTE_PEER = '100.96.12.7';
const homes: string[] = [];

function markProviderPending(
  journal: ReturnType<typeof openRelayEnrollmentJournal>,
  enrollmentId: string,
  providerSessionId: string,
  issuer: string,
  subject: string,
) {
  journal.transition({
    enrollmentId,
    expectedStates: ['challenge'],
    nextState: 'provider-creating',
    patch: { issuer, loginJti: 'L'.repeat(22) },
  });
  return journal.transition({
    enrollmentId,
    expectedStates: ['provider-creating'],
    nextState: 'provider-pending',
    patch: { providerSessionId, issuer, subject },
  });
}

type TestBindings = HttpBindings & {
  incoming: HttpBindings['incoming'] & {
    socket: HttpBindings['incoming']['socket'] & { remoteAddress?: string };
  };
};

function createHarness(
  options: {
    environmentId?: string;
    maxActiveOffers?: number;
    maxActiveCredentialsWithoutVerifiedIdentity?: number;
    localGrant?: boolean;
    approvalStillCurrent?: boolean;
    startupIdentity?: { instanceId: string; bootId: string } | null;
    uiBootstrapToken?: string;
    now?: () => number;
    failureLimiter?: PairingFailureLimiter;
    connectedClientPresence?: ClientConnectionPresence;
    clientPresenceAvailable?: boolean;
    resolvePublicIngressOrigin?: () => Promise<readonly string[] | undefined>;
    resolveOwnedIngressOrigins?: () => Promise<readonly string[] | undefined>;
    isRequestPrincipalCurrent?: (request: Request) => boolean;
    createRelayEnrollment?: (
      pairing: DevicePairingService,
      homeDir: string,
    ) => RelayEnrollmentService;
    operatorPasskeys?: OperatorPasskeyEnrollmentService;
    /**
     * By default the harness stops a paired device at the `/api/pairing`
     * middleware (403) before any handler runs. This lets it through, so a
     * test can prove the HANDLER's own operator check.
     */
    devicesReachPairingRoutes?: boolean;
    /** The host's operator CLI, as the runtime composition passes it. */
    operatorCli?: string;
    /** Reopen an earlier harness's home, as a restart does. */
    homeDir?: string;
    /** #4519: the managed limit without remote clients, and its organization. */
    managedLocalClientsOnly?: string;
  } = {},
) {
  const homeDir =
    options.homeDir ?? mkdtempSync(join(tmpdir(), 'station-pairing-routes-'));
  if (!options.homeDir) {
    homes.push(homeDir);
    mkdirSync(join(homeDir, 'security'), { mode: 0o700 });
  }
  const pairing = new DevicePairingService({
    ...(options.managedLocalClientsOnly
      ? {
          localClientsOnly: true,
          managedOrganization: options.managedLocalClientsOnly,
        }
      : {}),
    homeDir,
    environmentId: options.environmentId ?? ENVIRONMENT_ID,
    maxActiveOffers: options.maxActiveOffers,
    maxActiveCredentialsWithoutVerifiedIdentity:
      options.maxActiveCredentialsWithoutVerifiedIdentity,
    now: options.now,
  });
  const relayEnrollment = options.createRelayEnrollment?.(pairing, homeDir);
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
  const app = new Hono<{ Bindings: TestBindings }>();
  const localGrantSecretPath = join(homeDir, 'runtime', 'local-grant.secret');
  const auditRecords: PairingApprovalAuditRecord[] = [];
  const authFailureAuditRecords: PairingAuthFailureAuditRecord[] = [];
  const operatorCli = options.operatorCli;
  configureDevicePairingPublicRoutes(app as never, pairing, {
    ...(operatorCli ? { operatorCli: () => operatorCli } : {}),
    allowedOrigins: ['https://station.example.test'],
    ...(options.localGrant
      ? { localGrant: { secretPath: localGrantSecretPath } }
      : {}),
    ...(options.startupIdentity === null
      ? {}
      : {
          startupIdentity: () =>
            options.startupIdentity ?? {
              instanceId: 'desktop-sidecar-beta',
              bootId: 'boot-beta',
            },
        }),
    uiBootstrapToken: options.uiBootstrapToken,
    audit: (record) => auditRecords.push(record),
    authFailureAudit: (record) => authFailureAuditRecords.push(record),
    authFailureSourceId: (source) =>
      createHmac('sha256', 'test-pairing-audit-key')
        .update('station.pairing.audit.source.v1\0')
        .update(source)
        .digest('base64url'),
    failureLimiter: options.failureLimiter,
    now: options.now,
    relayEnrollment,
    ...(options.resolvePublicIngressOrigin
      ? { resolvePublicIngressOrigin: options.resolvePublicIngressOrigin }
      : {}),
  });
  configureRuntimeHttp({
    app: app as never,
    logger,
    eventBus: { emit: vi.fn() } as unknown as EventBus,
    security: {
      verifyCredential: (credential, request) =>
        credential === MASTER_CREDENTIAL ||
        ((options.devicesReachPairingRoutes ||
          !request?.path.startsWith('/api/pairing')) &&
          pairing.verifyCredential(credential)),
      recognizeCredential: (credential) =>
        credential === MASTER_CREDENTIAL ||
        pairing.verifyCredential(credential),
      // The master credential carries every scope; a real paired device
      // resolves through the same service `verifyCredential` above uses.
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
  const pairingDecisionSecurity = {
    authorizeCredential: (credential: string) =>
      credential === MASTER_CREDENTIAL ||
      pairing.credentialMayApprovePairing(credential),
    resolveGrantedScope: (credential: string) =>
      credential === MASTER_CREDENTIAL
        ? DEFAULT_GRANT_PAIRING_SCOPE
        : pairing.identifyDevice(credential)?.scope,
  };
  configureDevicePairingHostRoutes(app as never, pairing, {
    ...(operatorCli ? { operatorCli: () => operatorCli } : {}),
    audit: (record) => auditRecords.push(record),
    verifyOperatorCredential: (credential) => credential === MASTER_CREDENTIAL,
    isApprovalCurrent: (request) =>
      options.approvalStillCurrent !== false &&
      isRuntimeRequestPrincipalCurrent(request, pairingDecisionSecurity),
    mayDenyPairingRequest: (request, requestId) =>
      runtimeRequestPrincipalMayAccessHttpRoute(
        request,
        pairingDecisionSecurity,
        {
          method: 'DELETE',
          path: `/api/pairing/requests/${encodeURIComponent(requestId)}`,
        },
      ),
    connectedClientPresence: options.connectedClientPresence,
    clientPresenceAvailable: options.clientPresenceAvailable,
    isRequestPrincipalCurrent:
      options.isRequestPrincipalCurrent ??
      ((request) => {
        const principal = getRuntimeAuthenticatedRequestPrincipal(request);
        return (
          principal?.authority === 'operator-credential' &&
          principal.credential === MASTER_CREDENTIAL
        );
      }),
    resolveOwnedIngressOrigins: options.resolveOwnedIngressOrigins,
    relayEnrollment,
    operatorPasskeys: options.operatorPasskeys,
  });
  app.get('/api/projects', (c) => c.json({ projects: [] }));
  app.post('/api/projects', (c) => c.json({ projects: [] }));
  app.get('/events', (c) =>
    c.body('data: connected\n\n', 200, {
      'Content-Type': 'text/event-stream',
    }),
  );

  const request = (path: string, init: RequestInit = {}, peer = REMOTE_PEER) =>
    app.request(path, init, {
      incoming: { socket: { remoteAddress: peer } },
    } as TestBindings);
  const requestRaw = (request: Request, peer = REMOTE_PEER) =>
    app.fetch(request, {
      incoming: { socket: { remoteAddress: peer } },
    } as TestBindings);
  /**
   * A request whose socket carries no `remoteAddress` at all — what a peer
   * Station cannot read looks like. Separate from `request` because that
   * helper's default parameter would substitute a real remote peer for
   * `undefined` and quietly prove the opposite of what a caller wanted.
   */
  const requestWithoutPeer = (path: string, init: RequestInit = {}) =>
    app.request(path, init, {
      incoming: { socket: {} },
    } as unknown as TestBindings);
  const json = (body: unknown, credential?: string): RequestInit => ({
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
    },
    body: JSON.stringify(body),
  });
  return {
    homeDir,
    logger,
    pairing,
    relayEnrollment,
    request,
    requestRaw,
    requestWithoutPeer,
    json,
    auditRecords,
    authFailureAuditRecords,
    localGrantSecretPath,
    readLocalGrantSecret: () => readFileSync(localGrantSecretPath, 'utf8'),
  };
}

async function pairDevice(
  harness: ReturnType<typeof createHarness>,
  name: string,
  clientInstanceId?: string,
  scope?: string,
): Promise<{
  environmentId: string;
  device: PairedDevice;
  credential: string;
}> {
  const offerResponse = await harness.request(
    '/api/pairing/offers',
    harness.json(
      { endpoint: 'https://station.example.test', ...(scope ? { scope } : {}) },
      MASTER_CREDENTIAL,
    ),
  );
  expect(offerResponse.status).toBe(201);
  const offer = (await offerResponse.json()) as DevicePairingOffer;
  const requestResponse = await harness.request(
    '/.well-known/station/v1/pairing/request',
    harness.json({
      ...(clientInstanceId ? { clientInstanceId } : {}),
      deviceName: name,
      showsMatchNumber: true,
      offerId: offer.offerId,
      proof: offer.challenge,
    }),
  );
  expect(requestResponse.status).toBe(202);
  const pending =
    (await requestResponse.json()) as DevicePairingCodeRequestResponse;
  const confirm = await harness.request(
    `/api/pairing/requests/${pending.requestId}/confirm`,
    harness.json({ matchNumber: pending.matchNumber }, MASTER_CREDENTIAL),
  );
  expect(confirm.status).toBe(200);
  const exchange = await harness.request(
    '/.well-known/station/v1/pairing/exchange',
    harness.json({
      ...(clientInstanceId ? { clientInstanceId } : {}),
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    }),
  );
  expect(exchange.status).toBe(200);
  return exchange.json() as Promise<{
    environmentId: string;
    device: PairedDevice;
    credential: string;
  }>;
}

afterEach(() => {
  for (const home of homes.splice(0))
    rmSync(home, { recursive: true, force: true });
});

describe('public pairing abuse hardening (station#2001)', () => {
  test('retains pre-threshold source history and bounds capacity overflow per surface', () => {
    let now = 1_000;
    const limiter = new PairingFailureLimiter({
      now: () => now,
      failureThreshold: 3,
      maxTrackedSources: 2,
      maxOverflowAttempts: 2,
      overflowWindowMs: 5_000,
    });

    for (const source of ['retained-one', 'retained-two']) {
      const result = limiter.admit('pairing-request', source);
      expect(result.kind).toBe('admitted');
      if (result.kind === 'admitted')
        limiter.finalize(result.admission, 'failure');
    }
    // The two retained peers are still below the lock threshold, but capacity
    // pressure must not erase that history and let them start over.
    const retained = limiter.admit('pairing-request', 'retained-one');
    expect(retained.kind).toBe('admitted');
    if (retained.kind === 'admitted')
      limiter.finalize(retained.admission, 'failure');

    let admitted = 0;
    let denied = 0;
    for (let index = 0; index < 100; index += 1) {
      const result = limiter.admit('pairing-request', `new-peer-${index}`);
      if (result.kind === 'admitted') {
        admitted += 1;
        limiter.finalize(result.admission, 'failure');
      } else {
        denied += 1;
      }
    }
    expect(admitted).toBe(2);
    expect(denied).toBe(98);

    now = 2_500;
    const midWindow = limiter.admit('pairing-request', 'mid-window-peer');
    expect(midWindow).toMatchObject({
      kind: 'rate-limited',
      retryAfterSeconds: 4,
    });
    now = 6_000;
    expect(limiter.admit('pairing-request', 'recovered-peer').kind).toBe(
      'admitted',
    );
  });

  test('keeps locked sources through per-surface churn and bounds overflow without permanent starvation', () => {
    let now = 1_000;
    const limiter = new PairingFailureLimiter({
      now: () => now,
      failureThreshold: 1,
      maxTrackedSources: 2,
      maxOverflowAttempts: 2,
      overflowWindowMs: 1_000,
    });
    limiter.recordFailure('pairing-request', 'locked-request');
    limiter.recordFailure('pairing-request', 'another-locked-request');

    // A distinct surface cannot evict a lock in the request partition.
    for (let index = 0; index < 2; index += 1) {
      const result = limiter.admit('credential-exchange', `exchange-${index}`);
      expect(result.kind).toBe('admitted');
      if (result.kind === 'admitted')
        limiter.finalize(result.admission, 'pending');
    }
    expect(limiter.admit('pairing-request', 'locked-request').kind).toBe(
      'rate-limited',
    );

    // With all request entries locked, a new source gets only the small,
    // shared overflow allowance; it never displaces either lock.
    const firstOverflow = limiter.admit('pairing-request', 'new-peer-one');
    const secondOverflow = limiter.admit('pairing-request', 'new-peer-two');
    const exhaustedOverflow = limiter.admit(
      'pairing-request',
      'new-peer-three',
    );
    expect(firstOverflow.kind).toBe('admitted');
    expect(secondOverflow.kind).toBe('admitted');
    expect(exhaustedOverflow.kind).toBe('rate-limited');
    if (firstOverflow.kind === 'admitted')
      limiter.finalize(firstOverflow.admission, 'failure');
    if (secondOverflow.kind === 'admitted')
      limiter.finalize(secondOverflow.admission, 'pending');
    expect(limiter.admit('pairing-request', 'locked-request').kind).toBe(
      'rate-limited',
    );

    // Overflow recovers on its finite window, so protected capacity does not
    // become a permanent outage for a newly seen legitimate peer.
    now += 1_000;
    expect(limiter.admit('pairing-request', 'new-peer-four').kind).toBe(
      'admitted',
    );
  });

  test('locks failed pairing codes per source with exponential backoff, clears on success, and audits no proof', async () => {
    let now = 1_000;
    const limiter = new PairingFailureLimiter({
      now: () => now,
      failureThreshold: 2,
      baseLockoutMs: 1_000,
      maxLockoutMs: 8_000,
    });
    const harness = createHarness({ now: () => now, failureLimiter: limiter });
    const source = '198.51.100.71';
    const otherSource = '198.51.100.72';
    const attemptedProof = 'attempted-pairing-proof-must-not-be-audited';
    const attempt = async (
      offer: DevicePairingOffer,
      peer = source,
      proof = attemptedProof,
    ) =>
      harness.request(
        '/.well-known/station/v1/pairing/request',
        harness.json({
          deviceName: 'Abuse test device',
          showsMatchNumber: true,
          offerId: offer.offerId,
          proof,
        }),
        peer,
      );

    const offer = harness.pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    expect((await attempt(offer)).status).toBe(400);
    expect((await attempt(offer)).status).toBe(400);
    const locked = await attempt(offer);
    expect(locked.status).toBe(429);
    expect(locked.headers.get('Retry-After')).toBe('1');
    // A distinct source remains independent of the locked peer.
    expect((await attempt(offer, otherSource)).status).toBe(400);

    now += 1_000;
    expect((await attempt(offer)).status).toBe(400);
    const extendedLock = await attempt(offer);
    expect(extendedLock.status).toBe(429);
    expect(extendedLock.headers.get('Retry-After')).toBe('2');

    now += 2_000;
    expect((await attempt(offer, source, offer.challenge)).status).toBe(202);
    const afterSuccess = harness.pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    expect((await attempt(afterSuccess)).status).toBe(400);
    expect((await attempt(afterSuccess)).status).toBe(400);
    expect((await attempt(afterSuccess)).status).toBe(429);
    expect(
      harness.authFailureAuditRecords.map((record) => record.event),
    ).toContain('station.pairing.authentication_rate_limited');
    expect(JSON.stringify(harness.authFailureAuditRecords)).not.toContain(
      attemptedProof,
    );
    const failureAudit = harness.authFailureAuditRecords.find(
      (record) => record.event === 'station.pairing.authentication_failed',
    );
    expect(failureAudit).toMatchObject({
      sourceCorrelation: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      failureCount: 1,
      lockDurationMs: 0,
    });
    expect(JSON.stringify(harness.authFailureAuditRecords)).not.toContain(
      source,
    );
    expect(JSON.stringify(harness.authFailureAuditRecords)).not.toContain(
      offer.offerId,
    );
  });

  test('reserves one authentication attempt before concurrent body parsing reaches pairing', async () => {
    const limiter = new PairingFailureLimiter({
      failureThreshold: 10,
      maxInFlightPerSource: 1,
    });
    const harness = createHarness({ failureLimiter: limiter });
    const offer = harness.pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    const authenticate = vi.spyOn(harness.pairing, 'requestPairing');
    const attempt = () =>
      harness.request(
        '/.well-known/station/v1/pairing/request',
        harness.json({
          deviceName: 'Concurrent attempt',
          showsMatchNumber: true,
          offerId: offer.offerId,
          proof: 'not-the-offer-proof',
        }),
        '198.51.100.201',
      );

    const responses = await Promise.all([attempt(), attempt()]);
    expect(responses.map((response) => response.status).sort()).toEqual([
      400, 429,
    ]);
    expect(authenticate).toHaveBeenCalledTimes(1);
  });

  test('applies coarse request and exchange budgets before parsing or authentication', async () => {
    const now = 1_000;
    const limiter = new PairingFailureLimiter({
      now: () => now,
      failureThreshold: 100,
    });
    const harness = createHarness({ now: () => now, failureLimiter: limiter });
    const requestPeer = '198.51.100.202';
    const requestOffer = harness.pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect(
        (
          await harness.request(
            '/.well-known/station/v1/pairing/request',
            harness.json({
              deviceName: 'Coarse request budget',
              showsMatchNumber: true,
              offerId: requestOffer.offerId,
              proof: `bad-proof-${attempt}`,
            }),
            requestPeer,
          )
        ).status,
      ).toBe(400);
    }
    expect(
      (
        await harness.request(
          '/.well-known/station/v1/pairing/request',
          harness.json({
            deviceName: 'Coarse request budget',
            showsMatchNumber: true,
            offerId: requestOffer.offerId,
            proof: 'never-parsed',
          }),
          requestPeer,
        )
      ).status,
    ).toBe(429);

    const exchangePeer = '198.51.100.203';
    const exchangeOffer = harness.pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    const pending = harness.pairing.requestPairing({
      offerId: exchangeOffer.offerId,
      proof: exchangeOffer.challenge,
      deviceName: 'Coarse exchange budget',
      requesterPosition: 'off-box',
      source: 'pairing-code',
    });
    for (let attempt = 0; attempt < 90; attempt += 1) {
      expect(
        (
          await harness.request(
            '/.well-known/station/v1/pairing/exchange',
            harness.json({
              offerId: exchangeOffer.offerId,
              proof: exchangeOffer.challenge,
              requestId: pending.requestId,
            }),
            exchangePeer,
          )
        ).status,
      ).toBe(409);
    }
    expect(
      (
        await harness.request(
          '/.well-known/station/v1/pairing/exchange',
          harness.json({
            offerId: exchangeOffer.offerId,
            proof: exchangeOffer.challenge,
            requestId: pending.requestId,
          }),
          exchangePeer,
        )
      ).status,
    ).toBe(429);
  });

  test('does not restore an exhausted request budget through cross-surface churn', async () => {
    const limiter = new PairingFailureLimiter({ failureThreshold: 100 });
    const harness = createHarness({ failureLimiter: limiter });
    const requestPeer = '198.51.100.242';
    const requestOffer = harness.pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    const request = () =>
      harness.request(
        '/.well-known/station/v1/pairing/request',
        harness.json({
          deviceName: 'Coarse budget retention',
          showsMatchNumber: true,
          offerId: requestOffer.offerId,
          proof: 'invalid-proof',
        }),
        requestPeer,
      );

    for (let attempt = 0; attempt < 10; attempt += 1)
      expect((await request()).status).toBe(400);
    expect((await request()).status).toBe(429);

    for (let index = 0; index < 1_025; index += 1) {
      const response = await harness.request(
        PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
        {
          ...harness.json({ invalid: 'unparseable pairing access request' }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://station.example.test',
          },
        },
        `198.51.${Math.floor(index / 255)}.${index % 255}`,
      );
      expect([400, 403, 429]).toContain(response.status);
    }
    expect((await request()).status).toBe(429);
  });

  test('locks failed credential exchanges without penalizing pending approval polls, then clears on a valid exchange', async () => {
    let now = 1_000;
    const limiter = new PairingFailureLimiter({
      now: () => now,
      failureThreshold: 2,
      baseLockoutMs: 1_000,
      maxLockoutMs: 8_000,
    });
    const harness = createHarness({ now: () => now, failureLimiter: limiter });
    const source = '198.51.100.73';
    const exchange = async (
      offer: DevicePairingOffer,
      requestId: string,
      proof: string,
    ) =>
      harness.request(
        '/.well-known/station/v1/pairing/exchange',
        harness.json({ offerId: offer.offerId, proof, requestId }),
        source,
      );
    const offer = harness.pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    const request = harness.pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Exchange test device',
      requesterPosition: 'off-box',
      source: 'pairing-code',
    });
    // Waiting for approval is an expected poll, not a bad credential attempt.
    expect(
      (await exchange(offer, request.requestId, offer.challenge)).status,
    ).toBe(409);
    expect(harness.authFailureAuditRecords).toEqual([]);

    harness.pairing.confirmRequest(
      request.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    const attemptedProof = 'attempted-exchange-proof-must-not-be-audited';
    expect(
      (await exchange(offer, request.requestId, attemptedProof)).status,
    ).toBe(400);
    expect(
      (await exchange(offer, request.requestId, attemptedProof)).status,
    ).toBe(400);
    expect(
      (await exchange(offer, request.requestId, attemptedProof)).status,
    ).toBe(429);

    now += 1_000;
    expect(
      (await exchange(offer, request.requestId, offer.challenge)).status,
    ).toBe(200);
    expect(JSON.stringify(harness.authFailureAuditRecords)).not.toContain(
      attemptedProof,
    );
  });

  test('keeps the pairing challenge and manual-code entropy floor explicit and rejects expiry', async () => {
    let now = 1_000;
    const harness = createHarness({ now: () => now });
    const offer = harness.pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    // 32 random bytes encoded as base64url is 256 bits. The exact 31-symbol,
    // 10-character manual-code floor is 10 * log2(31) = 49.54 bits.
    expect(offer.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(offer.manualCode).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{10}$/);
    expect(offer.expiresAt).toBe(now + 5 * 60_000);

    now += 5 * 60_000;
    const expired = await harness.request(
      '/.well-known/station/v1/pairing/request',
      harness.json({
        deviceName: 'Expired device',
        showsMatchNumber: true,
        offerId: offer.offerId,
        proof: offer.challenge,
      }),
    );
    expect(expired.status).toBe(410);
  });
});

describe('device pairing routes', () => {
  test('marked account approval uses pending verifier and records only account-bound approval', async () => {
    const issuer = 'https://identity.example.test';
    const subject = 'fresh-relay-person';
    const pendingVerify = vi.fn(
      async (enrollmentId: string, sessionId: string) => ({
        kind: 'pending' as const,
        session: {
          enrollmentId,
          sessionId,
          subject,
          displayName: 'Relay person',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      }),
    );
    const genericVerify = vi.fn(async () => ({ kind: 'unavailable' as const }));
    let journal: ReturnType<typeof openRelayEnrollmentJournal> | undefined;
    const harness = createHarness({
      createRelayEnrollment: (pairing, homeDir) => {
        journal = openRelayEnrollmentJournal({
          dbPath: join(homeDir, 'authentication', 'relay-enrollment.sqlite'),
          stationId: ENVIRONMENT_ID,
        });
        const authentication = {
          pendingEnrollmentCapabilities: () => ({ available: true }),
          verifyPendingEnrollment: pendingVerify,
          verifySessionReference: genericVerify,
          describe: () => ({ issuer }),
          revokeSessionReference: vi.fn(async () => {}),
        } as never;
        return new RelayEnrollmentService({
          stationId: ENVIRONMENT_ID,
          requestOrigin: 'https://station.example.test',
          allowedClientOrigins: ['https://station.example.test'],
          authentication,
          pairing,
          journal,
        });
      },
    });
    const enrollmentId = 'R'.repeat(43);
    const providerSessionId = 'fresh-provider-session';
    journal?.reserveChallenge({
      enrollmentId,
      stationId: ENVIRONMENT_ID,
      clientOrigin: 'https://station.example.test',
      keyThumbprint: 'T'.repeat(43),
      publicKey: {
        kty: 'EC',
        crv: 'P-256',
        x: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        y: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
      },
      nonce: 'N'.repeat(43),
      expiresAt: Date.now() + 60_000,
    });
    if (journal)
      markProviderPending(
        journal,
        enrollmentId,
        providerSessionId,
        issuer,
        subject,
      );
    const access = harness.pairing.requestRelayEnrollmentAccess({
      enrollmentId,
      endpoint: 'https://station.example.test',
      candidate: { issuer, subject, displayName: 'Relay person' },
      sessionId: providerSessionId,
    });
    journal?.transition({
      enrollmentId,
      expectedStates: ['provider-pending'],
      nextState: 'pairing-requested',
      patch: {
        offerId: access.offerId,
        requestId: access.requestId,
        offerProof: access.proof,
      },
    });
    expect(harness.pairing.isRelayEnrollmentRequest(access.requestId)).toBe(
      true,
    );

    const response = await harness.request(
      `/api/pairing/requests/${access.requestId}/confirm`,
      harness.json({ bindAccountIdentity: true }, MASTER_CREDENTIAL),
    );

    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({
      requestId: access.requestId,
      personBindingApproved: true,
    });
    expect(pendingVerify).toHaveBeenCalledWith(
      enrollmentId,
      providerSessionId,
      expect.any(AbortSignal),
    );
    expect(genericVerify).not.toHaveBeenCalled();
    expect(journal?.get(enrollmentId)).toMatchObject({ state: 'approved' });
    harness.relayEnrollment?.close();
  });

  test('operator denial of a marked request cleans provider state through the route owner', async () => {
    const issuer = 'https://identity.example.test';
    const subject = 'denied-relay-person';
    const discarded = vi.fn(async () => {});
    const revoked = vi.fn(async () => {});
    let journal: ReturnType<typeof openRelayEnrollmentJournal> | undefined;
    const harness = createHarness({
      createRelayEnrollment: (pairing, homeDir) => {
        journal = openRelayEnrollmentJournal({
          dbPath: join(homeDir, 'authentication', 'relay-enrollment.sqlite'),
          stationId: ENVIRONMENT_ID,
        });
        return new RelayEnrollmentService({
          stationId: ENVIRONMENT_ID,
          requestOrigin: 'https://station.example.test',
          allowedClientOrigins: ['https://station.example.test'],
          authentication: {
            describe: () => ({ issuer }),
            pendingEnrollmentCapabilities: () => ({ available: true }),
            discardPendingEnrollment: discarded,
            revokeSessionReference: revoked,
          } as never,
          pairing,
          journal,
        });
      },
    });
    const enrollmentId = 'D'.repeat(43);
    const providerSessionId = 'denied-provider-session';
    journal?.reserveChallenge({
      enrollmentId,
      stationId: ENVIRONMENT_ID,
      clientOrigin: 'https://station.example.test',
      keyThumbprint: 'T'.repeat(43),
      publicKey: {
        kty: 'EC',
        crv: 'P-256',
        x: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        y: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
      },
      nonce: 'N'.repeat(43),
      expiresAt: Date.now() + 60_000,
    });
    if (journal)
      markProviderPending(
        journal,
        enrollmentId,
        providerSessionId,
        issuer,
        subject,
      );
    const access = harness.pairing.requestRelayEnrollmentAccess({
      enrollmentId,
      endpoint: 'https://station.example.test',
      candidate: { issuer, subject, displayName: 'Denied person' },
      sessionId: providerSessionId,
    });
    journal?.transition({
      enrollmentId,
      expectedStates: ['provider-pending'],
      nextState: 'pairing-requested',
      patch: {
        offerId: access.offerId,
        requestId: access.requestId,
        offerProof: access.proof,
      },
    });

    const response = await harness.request(
      `/api/pairing/requests/${access.requestId}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
      },
    );

    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({
      requestId: access.requestId,
      status: 'denied',
    });
    expect(discarded).toHaveBeenCalledWith(
      enrollmentId,
      providerSessionId,
      expect.any(AbortSignal),
    );
    expect(revoked).toHaveBeenCalledWith(
      providerSessionId,
      expect.any(AbortSignal),
    );
    expect(journal?.get(enrollmentId)).toMatchObject({ state: 'denied' });
    harness.relayEnrollment?.close();
  });

  test('direct-loopback local denial cleans a marked request through the relay owner', async () => {
    const issuer = 'https://identity.example.test';
    const subject = 'local-denied-relay-person';
    const discarded = vi.fn(async () => {});
    const revoked = vi.fn(async () => {});
    let journal: ReturnType<typeof openRelayEnrollmentJournal> | undefined;
    const harness = createHarness({
      localGrant: true,
      createRelayEnrollment: (pairing, homeDir) => {
        journal = openRelayEnrollmentJournal({
          dbPath: join(homeDir, 'authentication', 'relay-enrollment.sqlite'),
          stationId: ENVIRONMENT_ID,
        });
        return new RelayEnrollmentService({
          stationId: ENVIRONMENT_ID,
          requestOrigin: 'https://station.example.test',
          allowedClientOrigins: ['https://station.example.test'],
          authentication: {
            describe: () => ({ issuer }),
            pendingEnrollmentCapabilities: () => ({ available: true }),
            discardPendingEnrollment: discarded,
            revokeSessionReference: revoked,
          } as never,
          pairing,
          journal,
        });
      },
    });
    const enrollmentId = 'L'.repeat(43);
    const providerSessionId = 'local-denied-provider-session';
    journal?.reserveChallenge({
      enrollmentId,
      stationId: ENVIRONMENT_ID,
      clientOrigin: 'https://station.example.test',
      keyThumbprint: 'T'.repeat(43),
      publicKey: {
        kty: 'EC',
        crv: 'P-256',
        x: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        y: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
      },
      nonce: 'N'.repeat(43),
      expiresAt: Date.now() + 60_000,
    });
    if (journal)
      markProviderPending(
        journal,
        enrollmentId,
        providerSessionId,
        issuer,
        subject,
      );
    const access = harness.pairing.requestRelayEnrollmentAccess({
      enrollmentId,
      endpoint: 'https://station.example.test',
      candidate: { issuer, subject, displayName: 'Local denied person' },
      sessionId: providerSessionId,
    });
    journal?.transition({
      enrollmentId,
      expectedStates: ['provider-pending'],
      nextState: 'pairing-requested',
      patch: {
        offerId: access.offerId,
        requestId: access.requestId,
        offerProof: access.proof,
      },
    });
    expect(harness.pairing.isRelayEnrollmentRequest(access.requestId)).toBe(
      true,
    );

    const response = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_ACCESS_PATH,
      harness.json({
        secret: harness.readLocalGrantSecret(),
        action: 'deny',
        requestId: access.requestId,
      }),
      '127.0.0.12',
    );

    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({
      requestId: access.requestId,
      status: 'denied',
    });
    expect(discarded).toHaveBeenCalledWith(
      enrollmentId,
      providerSessionId,
      expect.any(AbortSignal),
    );
    expect(revoked).toHaveBeenCalledWith(
      providerSessionId,
      expect.any(AbortSignal),
    );
    expect(journal?.get(enrollmentId)).toMatchObject({ state: 'denied' });
    harness.relayEnrollment?.close();
  });

  test('operator request polling expires and cleans a pending Device without restart', async () => {
    let now = 50_000;
    const issuer = 'https://identity.example.test';
    const subject = 'expired-relay-person';
    const discarded = vi.fn(async () => {});
    const revoked = vi.fn(async () => {});
    let journal: ReturnType<typeof openRelayEnrollmentJournal> | undefined;
    let registryPath: string | undefined;
    const harness = createHarness({
      now: () => now,
      createRelayEnrollment: (pairing, homeDir) => {
        registryPath = join(homeDir, 'security', 'paired-devices.json');
        journal = openRelayEnrollmentJournal({
          dbPath: join(homeDir, 'authentication', 'relay-enrollment.sqlite'),
          stationId: ENVIRONMENT_ID,
          now: () => now,
        });
        const authentication = {
          pendingEnrollmentCapabilities: () => ({ available: true }),
          verifyPendingEnrollment: async (
            enrollmentId: string,
            sessionId: string,
          ) => ({
            kind: 'pending' as const,
            session: {
              enrollmentId,
              sessionId,
              subject,
              displayName: 'Expired relay person',
              expiresAt: '2026-09-23T12:00:00.000Z',
            },
          }),
          discardPendingEnrollment: discarded,
          revokeSessionReference: revoked,
          describe: () => ({ issuer }),
        } as never;
        return new RelayEnrollmentService({
          stationId: ENVIRONMENT_ID,
          requestOrigin: 'https://station.example.test',
          allowedClientOrigins: ['https://station.example.test'],
          authentication,
          pairing,
          journal,
          now: () => now,
        });
      },
    });
    const existingDevice = await pairDevice(
      harness,
      'Existing unrelated Device',
    );
    const enrollmentId = 'E'.repeat(43);
    const providerSessionId = 'expired-provider-session';
    journal?.reserveChallenge({
      enrollmentId,
      stationId: ENVIRONMENT_ID,
      clientOrigin: 'https://station.example.test',
      keyThumbprint: 'T'.repeat(43),
      publicKey: {
        kty: 'EC',
        crv: 'P-256',
        x: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        y: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
      },
      nonce: 'N'.repeat(43),
      expiresAt: now + 1_000,
    });
    if (journal)
      markProviderPending(
        journal,
        enrollmentId,
        providerSessionId,
        issuer,
        subject,
      );
    const access = harness.pairing.requestRelayEnrollmentAccess({
      enrollmentId,
      endpoint: 'https://station.example.test',
      candidate: { issuer, subject, displayName: 'Expired relay person' },
      sessionId: providerSessionId,
    });
    journal?.transition({
      enrollmentId,
      expectedStates: ['provider-pending'],
      nextState: 'pairing-requested',
      patch: {
        offerId: access.offerId,
        requestId: access.requestId,
        offerProof: access.proof,
      },
    });
    await harness.relayEnrollment?.confirmOperatorBinding({
      requestId: access.requestId,
      approval: { kind: 'presented-credential' },
      principalId: humanPrincipal('operator', 'one', 'Operator').id,
      signal: new AbortController().signal,
      isApprovalCurrent: () => true,
    });
    const issued = await harness.relayEnrollment?.exchangeApprovedDevice(
      enrollmentId,
      new AbortController().signal,
    );
    expect(issued).toBeDefined();
    now += 1_001;

    const response = await harness.request('/api/pairing/requests', {
      headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ requests: [] });
    expect(discarded).toHaveBeenCalledWith(
      enrollmentId,
      providerSessionId,
      expect.any(AbortSignal),
    );
    expect(revoked).toHaveBeenCalledWith(
      providerSessionId,
      expect.any(AbortSignal),
    );
    expect(harness.pairing.identifyDevice(issued!.credential)).toBeNull();
    const reopenedPairing = new DevicePairingService({
      homeDir: dirname(dirname(registryPath!)),
      environmentId: ENVIRONMENT_ID,
    });
    const persistedDevices = JSON.parse(readFileSync(registryPath!, 'utf8'))
      .devices as Array<{ id: string }>;
    expect(persistedDevices.map((device) => device.id)).toContain(
      existingDevice.device.id,
    );
    expect(persistedDevices.map((device) => device.id)).not.toContain(
      issued!.device.id,
    );
    expect(reopenedPairing.identifyDevice(existingDevice.credential)?.id).toBe(
      existingDevice.device.id,
    );
    expect(reopenedPairing.identifyDevice(issued!.credential)).toBeNull();
    expect(journal?.get(enrollmentId)).toMatchObject({ state: 'expired' });
    harness.relayEnrollment?.close();
  });

  test('pending relay Device stays hidden from operator inventory and refused by bearer, cookie and legacy exchange routes', async () => {
    const harness = createHarness();
    const existing = await pairDevice(harness, 'Existing device');
    const enrollmentId = 'V'.repeat(43);
    const candidate = {
      issuer: 'https://identity.example.test',
      subject: 'relay-person',
      displayName: 'Relay person',
    };
    const pending = harness.pairing.requestRelayEnrollmentAccess({
      enrollmentId,
      endpoint: 'https://station.example.test',
      candidate,
      sessionId: 'relay-provider-session',
    });
    harness.pairing.confirmRelayEnrollmentRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      'human:deployment:operator',
      {
        enrollmentId,
        sessionId: 'relay-provider-session',
        issuer: candidate.issuer,
        subject: candidate.subject,
      },
    );
    const reservedId = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
    const pendingDevice = harness.pairing.exchangeRelayEnrollment({
      offerId: pending.offerId,
      proof: pending.proof,
      requestId: pending.requestId,
      enrollmentId,
      deviceId: reservedId,
    });

    const devices = await harness.request('/api/pairing/devices', {
      headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
    });
    expect(devices.status).toBe(200);
    expect(await devices.json()).toMatchObject({
      devices: [{ id: existing.device.id }],
    });
    expect(harness.pairing.listKnownPrincipals()).not.toContainEqual(
      expect.objectContaining({ id: `human:device:${reservedId}` }),
    );
    expect(harness.pairing.listPushSubscriptions()).toEqual([]);

    for (const headers of [
      { Authorization: `Bearer ${pendingDevice.credential}` },
      { Cookie: `station-device=${pendingDevice.credential}` },
    ]) {
      const protectedRead = await harness.request('/api/projects', { headers });
      expect(protectedRead.status).not.toBe(200);
    }
    const legacyExchange = await harness.request(
      '/.well-known/station/v1/pairing/exchange',
      harness.json({
        offerId: pending.offerId,
        proof: pending.proof,
        requestId: pending.requestId,
      }),
    );
    expect(legacyExchange.status).toBe(409);
    expect(await legacyExchange.json()).toEqual({
      error: 'relay_enrollment_finalize_required',
    });
    expect(harness.pairing.identifyDevice(existing.credential)).not.toBeNull();
  });

  test('station#1123 slice 1: POST /api/pairing/offers accepts kind and rejects an unknown one', async () => {
    const harness = createHarness();

    const delegationOffer = await harness.request(
      '/api/pairing/offers',
      harness.json(
        {
          endpoint: 'https://station.example.test',
          scope: 'orchestration:read orchestration:operate',
          kind: 'delegation',
        },
        MASTER_CREDENTIAL,
      ),
    );
    expect(delegationOffer.status).toBe(201);
    expect(await delegationOffer.json()).toHaveProperty('kind', 'delegation');

    const invalidKind = await harness.request(
      '/api/pairing/offers',
      harness.json(
        { endpoint: 'https://station.example.test', kind: 'operator' },
        MASTER_CREDENTIAL,
      ),
    );
    expect(invalidKind.status).toBe(400);
  });

  test('station#1123 slice 1: a delegation-kind grant exchanges, lists, and revokes through the same device routes', async () => {
    const harness = createHarness({
      devicesReachPairingRoutes: true,
      isRequestPrincipalCurrent: () => true,
    });
    const delegationScope = 'orchestration:read orchestration:operate';

    const offerResponse = await harness.request(
      '/api/pairing/offers',
      harness.json(
        {
          endpoint: 'https://station.example.test',
          scope: delegationScope,
          kind: 'delegation',
        },
        MASTER_CREDENTIAL,
      ),
    );
    const offer = (await offerResponse.json()) as DevicePairingOffer;
    const requestResponse = await harness.request(
      '/.well-known/station/v1/pairing/request',
      harness.json({
        deviceName: 'Peer: box-b',
        showsMatchNumber: true,
        offerId: offer.offerId,
        proof: offer.challenge,
      }),
    );
    const pending =
      (await requestResponse.json()) as DevicePairingCodeRequestResponse;
    await harness.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      harness.json({ matchNumber: pending.matchNumber }, MASTER_CREDENTIAL),
    );
    const exchangeResponse = await harness.request(
      '/.well-known/station/v1/pairing/exchange',
      harness.json({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
      }),
    );
    const exchanged = (await exchangeResponse.json()) as {
      device: PairedDevice;
      credential: string;
    };
    expect(exchanged.device.kind).toBe('delegation');
    expect(exchanged.device.scope).toBe(delegationScope);

    const listResponse = await harness.request('/api/pairing/devices', {
      headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
    });
    const listed = (await listResponse.json()) as { devices: PairedDevice[] };
    expect(listed.devices).toEqual([
      expect.objectContaining({
        id: exchanged.device.id,
        kind: 'delegation',
        viewerCanRevoke: true,
        issuedAt: expect.any(Number),
      }),
    ]);
    expect(listed.devices[0]).not.toHaveProperty('lastUsedAt');

    const browser = harness.pairing.mintDeviceSession({
      endpoint: 'https://station.example.test',
      deviceName: 'Home browser',
      locality: 'home-possession',
      mintKind: 'ui-bootstrap',
    });
    const headers = { Authorization: `Bearer ${browser.credential}` };
    const browserView = await harness.request('/api/pairing/devices', {
      headers,
    });
    expect(await browserView.json()).toMatchObject({
      devices: expect.arrayContaining([
        expect.objectContaining({
          id: exchanged.device.id,
          viewerCanRevoke: false,
        }),
      ]),
    });
    const denied = await harness.request(
      `/api/pairing/devices/${exchanged.device.id}`,
      { method: 'DELETE', headers },
    );
    expect(denied.status).toBe(403);
    expect(harness.pairing.verifyCredential(exchanged.credential)).toBe(true);

    const liveRemoval = await harness.request(
      `/api/pairing/devices/${exchanged.device.id}/record`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
      },
    );
    expect(liveRemoval.status).toBe(409);
    expect(harness.pairing.verifyCredential(exchanged.credential)).toBe(true);

    const revokeResponse = await harness.request(
      `/api/pairing/devices/${exchanged.device.id}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
      },
    );
    expect(revokeResponse.status).toBe(200);
    const revoked = (await revokeResponse.json()) as PairedDevice;
    expect(revoked.kind).toBe('delegation');
    expect(revoked.revokedAt).not.toBeNull();
    expect(harness.pairing.verifyCredential(exchanged.credential)).toBe(false);

    // The internal token is valid only as Station's process credential for
    // runtime dispatch. It never gains the explicit operator authority that
    // permanently deletes a revoked-device record.
    const internalOnlyRemoval = await harness.request(
      `/api/pairing/devices/${exchanged.device.id}/record`,
      {
        method: 'DELETE',
        headers: {
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_PROXY_CALLER_HEADER]: 'local',
        },
      },
      '127.0.0.1',
    );
    expect(internalOnlyRemoval.status).toBe(401);
    expect(harness.pairing.listDevices()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: exchanged.device.id,
          revokedAt: expect.any(Number),
        }),
      ]),
    );

    const tombstoneRemoval = await harness.request(
      `/api/pairing/devices/${exchanged.device.id}/record`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
      },
    );
    expect(tombstoneRemoval.status).toBe(200);
    expect(harness.pairing.listDevices().map((device) => device.id)).toEqual([
      browser.device.id,
    ]);
  });

  test('labels only internally attested Tailscale Serve access requests as tailnet', async () => {
    const harness = createHarness();
    const endpoint =
      'https://station.example.test/.well-known/station/v1/pairing/access-request';
    const baseHeaders = {
      'Content-Type': 'application/json',
      Origin: 'https://station.example.test',
      'Sec-Fetch-Site': 'same-origin',
    };
    const spoofed = await harness.request(
      endpoint,
      {
        ...harness.json({
          showsMatchNumber: true,
          deviceName: 'Spoofed browser',
        }),
        headers: {
          ...baseHeaders,
          'Tailscale-Headers-Info': 'https://tailscale.com/s/serve-headers',
          'Tailscale-User-Login': 'attacker@example.test',
          [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
            JSON.stringify({
              provider: 'tailscale-serve',
              login: 'attacker@example.test',
            }),
          ).toString('base64url'),
        },
      },
      '100.96.12.21',
    );
    expect(spoofed.status).toBe(202);

    const identity = Buffer.from(
      JSON.stringify({
        provider: 'tailscale-serve',
        login: 'casey@example.test',
        displayName: 'Casey',
      }),
    ).toString('base64url');
    const verified = await harness.request(
      endpoint,
      {
        ...harness.json({
          showsMatchNumber: true,
          deviceName: 'Verified browser',
        }),
        headers: {
          ...baseHeaders,
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_INGRESS_IDENTITY_HEADER]: identity,
        },
      },
      '127.0.0.1',
    );
    expect(verified.status).toBe(202);

    const hostRequests = await harness.request('/api/pairing/requests', {
      headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
    });
    expect(hostRequests.status).toBe(200);
    expect(await hostRequests.json()).toMatchObject({
      requests: [
        { deviceName: 'Spoofed browser', source: 'same-origin' },
        {
          deviceName: 'Verified browser',
          source: 'tailnet',
          requester: {
            provider: 'tailscale-serve',
            login: 'casey@example.test',
            displayName: 'Casey',
          },
        },
      ],
    });
  });

  test('creates a same-origin access request without a code and cannot approve itself', async () => {
    const harness = createHarness();
    const endpoint =
      'https://station.example.test/.well-known/station/v1/pairing/access-request';
    const denied = await harness.request(
      endpoint,
      harness.json({
        showsMatchNumber: true,
        deviceName: 'Browser without origin',
      }),
      '100.96.12.20',
    );
    expect(denied.status).toBe(403);
    const hostileOrigin = await harness.request(
      endpoint,
      {
        ...harness.json({
          showsMatchNumber: true,
          deviceName: 'Hostile browser',
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://hostile.example.test',
          'Sec-Fetch-Site': 'cross-site',
        },
      },
      '100.96.12.20',
    );
    expect(hostileOrigin.status).toBe(403);

    const accessResponse = await harness.request(
      endpoint,
      {
        ...harness.json({
          showsMatchNumber: true,
          deviceName: 'Laptop browser',
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://station.example.test',
          'Sec-Fetch-Site': 'same-origin',
        },
      },
      '100.96.12.21',
    );
    expect(accessResponse.status).toBe(202);
    const access = (await accessResponse.json()) as {
      environmentId: string;
      offerId: string;
      proof: string;
      requestId: string;
      expiresAt: number;
      matchNumber: string;
    };
    expect(access).toMatchObject({ environmentId: ENVIRONMENT_ID });
    expect(access.offerId).not.toBe('');
    expect(access.proof).not.toBe('');
    expect(access.requestId).not.toBe('');
    expect(access.expiresAt).toBeGreaterThan(Date.now());

    const selfApproval = await harness.request(
      `/api/pairing/requests/${access.requestId}/confirm`,
      harness.json({}),
    );
    expect(selfApproval.status).toBe(401);

    const hostRequests = await harness.request('/api/pairing/requests', {
      headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
    });
    expect(hostRequests.status).toBe(200);
    expect(await hostRequests.json()).toMatchObject({
      requests: [
        {
          requestId: access.requestId,
          deviceName: 'Laptop browser',
          status: 'pending',
        },
      ],
    });

    expect(
      (
        await harness.request(
          `/api/pairing/requests/${access.requestId}/confirm`,
          harness.json({ matchNumber: access.matchNumber }, MASTER_CREDENTIAL),
        )
      ).status,
    ).toBe(200);
    const exchange = await harness.request(
      'https://station.example.test/.well-known/station/v1/pairing/exchange',
      {
        ...harness.json({
          delivery: 'browser-cookie',
          offerId: access.offerId,
          proof: access.proof,
          requestId: access.requestId,
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://station.example.test',
          'Sec-Fetch-Site': 'same-origin',
        },
      },
    );
    expect(exchange.status).toBe(200);
    expect(await exchange.json()).not.toHaveProperty('credential');
    expect(exchange.headers.get('set-cookie')).toContain('HttpOnly');

    const rateLimitedStatuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      rateLimitedStatuses.push(
        (
          await harness.request(
            endpoint,
            {
              ...harness.json({
                showsMatchNumber: true,
                deviceName: `Rate limited ${attempt}`,
              }),
              headers: {
                'Content-Type': 'application/json',
                Origin: 'https://station.example.test',
                'Sec-Fetch-Site': 'same-origin',
              },
            },
            '100.96.12.22',
          )
        ).status,
      );
    }
    expect(rateLimitedStatuses).toEqual([202, 202, 202, 202, 202, 429]);
  });

  test('returns 429 when the global active-offer queue is full', async () => {
    const harness = createHarness({ maxActiveOffers: 1 });
    const endpoint =
      'https://station.example.test/.well-known/station/v1/pairing/access-request';
    const requestAccess = (peer: string, deviceName: string) =>
      harness.request(
        endpoint,
        {
          ...harness.json({ showsMatchNumber: true, deviceName }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://station.example.test',
            'Sec-Fetch-Site': 'same-origin',
          },
        },
        peer,
      );

    expect((await requestAccess('100.96.12.30', 'First browser')).status).toBe(
      202,
    );
    const full = await requestAccess('100.96.12.31', 'Second browser');
    expect(full.status).toBe(429);
    expect(await full.json()).toEqual({ error: 'offer_capacity_reached' });
  });

  test('requires owner authority to deny and tells the requester to stop polling', async () => {
    const harness = createHarness();
    const endpoint =
      'https://station.example.test/.well-known/station/v1/pairing/access-request';
    const accessResponse = await harness.request(
      endpoint,
      {
        ...harness.json({
          showsMatchNumber: true,
          deviceName: 'Unrecognized browser',
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://station.example.test',
          'Sec-Fetch-Site': 'same-origin',
        },
      },
      '100.96.12.32',
    );
    const access = (await accessResponse.json()) as {
      offerId: string;
      proof: string;
      requestId: string;
    };

    expect(
      (
        await harness.request(`/api/pairing/requests/${access.requestId}`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(401);
    const denied = await harness.request(
      `/api/pairing/requests/${access.requestId}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
      },
    );
    expect(denied.status).toBe(200);
    expect(await denied.json()).toMatchObject({ status: 'denied' });

    const exchange = await harness.request(
      'https://station.example.test/.well-known/station/v1/pairing/exchange',
      {
        ...harness.json({
          delivery: 'browser-cookie',
          offerId: access.offerId,
          proof: access.proof,
          requestId: access.requestId,
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://station.example.test',
          'Sec-Fetch-Site': 'same-origin',
        },
      },
    );
    expect(exchange.status).toBe(403);
    expect(await exchange.json()).toEqual({ error: 'request_denied' });
  });

  test('requires host authentication, exchanges publicly, and revokes immediately', async () => {
    const harness = createHarness();
    expect(
      (
        await harness.request(
          '/api/pairing/offers',
          harness.json({ endpoint: 'https://station.example.test' }),
        )
      ).status,
    ).toBe(401);

    const first = await pairDevice(harness, 'First phone');
    const second = await pairDevice(harness, 'Second phone');
    expect(first.environmentId).toBe(ENVIRONMENT_ID);
    expect(
      (
        await harness.request('/api/projects', {
          headers: { Authorization: `Bearer ${first.credential}` },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await harness.request('/events', {
          headers: { Authorization: `Bearer ${first.credential}` },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await harness.request(
          '/api/pairing/offers',
          harness.json(
            { endpoint: 'https://station.example.test' },
            first.credential,
          ),
        )
      ).status,
    ).toBe(403);

    const revoked = await harness.request(
      `/api/pairing/devices/${first.device.id}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
      },
    );
    expect(revoked.status).toBe(200);
    expect(
      (
        await harness.request('/api/projects', {
          headers: { Authorization: `Bearer ${first.credential}` },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await harness.request('/events', {
          headers: { Authorization: `Bearer ${first.credential}` },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await harness.request('/api/projects', {
          headers: { Authorization: `Bearer ${second.credential}` },
        })
      ).status,
    ).toBe(200);
  });

  test('projects only bounded live-session aggregates and clears them on revocation', async () => {
    const presence = new ClientConnectionPresence();
    const harness = createHarness({ connectedClientPresence: presence });
    const paired = await pairDevice(harness, 'Live phone');
    presence.connect(paired.device.id, '11111111-1111-4111-8111-111111111111');
    const listed = await harness.request('/api/pairing/devices', {
      headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
    });
    const body = (await listed.json()) as {
      devices: Array<PairedDevice & { connectedClients?: unknown }>;
    };
    expect(body.devices[0]?.connectedClients).toEqual({
      deviceId: paired.device.id,
      sessionCount: 1,
      connectedAt: expect.any(Number),
      lastSeenAt: expect.any(Number),
      transports: ['events-sse'],
    });
    expect(JSON.stringify(body)).not.toContain(
      '11111111-1111-4111-8111-111111111111',
    );

    await harness.request(`/api/pairing/devices/${paired.device.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
    });
    expect(presence.snapshot([paired.device.id]).has(paired.device.id)).toBe(
      false,
    );
  });

  test('serves protected aggregate-only presence and suppresses it outside personal mode', async () => {
    const presence = new ClientConnectionPresence();
    const harness = createHarness({ connectedClientPresence: presence });
    const paired = await pairDevice(harness, 'Summary phone');
    presence.connect(paired.device.id, '11111111-1111-4111-8111-111111111111');
    const response = await harness.request('/api/client-presence/summary', {
      headers: { Authorization: `Bearer ${paired.credential}` },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      connectedClients: 1,
      connectedDevices: 1,
      observedAt: expect.any(Number),
    });
    expect((await harness.request('/api/client-presence/summary')).status).toBe(
      401,
    );
    const insufficient = await pairDevice(
      harness,
      'No read scope',
      undefined,
      'terminal:operate',
    );
    expect(
      (
        await harness.request('/api/client-presence/summary', {
          headers: { Authorization: `Bearer ${insufficient.credential}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await harness.request('/api/client-presence/summary', {
          headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
        })
      ).status,
    ).toBe(200);

    const unavailable = createHarness({ clientPresenceAvailable: false });
    const hidden = await unavailable.request('/api/client-presence/summary', {
      headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
    });
    expect(hidden.status).toBe(404);
    expect(await hidden.json()).toEqual({ error: 'unavailable' });
  });

  test('never records a credentialless loopback caller as an operator revocation', async () => {
    const harness = createHarness();
    const paired = await pairDevice(harness, 'Protected phone');
    const response = await harness.request(
      `/api/pairing/devices/${paired.device.id}`,
      { method: 'DELETE' },
      '127.0.0.1',
    );
    expect(response.status).toBe(401);
    expect(harness.pairing.verifyCredential(paired.credential)).toBe(true);
  });

  test('supersedes only the same opaque client instance and never returns it', async () => {
    const harness = createHarness();
    const exchanges = vi.spyOn(deviceSessionExchanges, 'add');
    const first = await pairDevice(
      harness,
      'First display name',
      '11111111-1111-4111-8111-111111111111',
    );
    const replacement = await pairDevice(
      harness,
      'First display name',
      '11111111-1111-4111-8111-111111111111',
    );
    const independent = await pairDevice(
      harness,
      'First display name',
      '22222222-2222-4222-8222-222222222222',
    );

    expect(replacement.device.name).toBe('First display name');
    expect(independent.device.name).toBe('First display name (2)');

    expect(harness.pairing.verifyCredential(first.credential)).toBe(false);
    expect(harness.pairing.verifyCredential(replacement.credential)).toBe(true);
    expect(harness.pairing.verifyCredential(independent.credential)).toBe(true);

    const listed = await harness.request('/api/pairing/devices', {
      headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
    });
    const listedBody = await listed.json();
    expect(JSON.stringify(listedBody)).not.toContain('clientInstanceId');
    expect(listedBody).toMatchObject({
      devices: [
        { id: first.device.id, revokedAt: expect.any(Number) },
        { id: replacement.device.id, revokedAt: null },
        { id: independent.device.id, revokedAt: null },
      ],
    });
    expect(exchanges).toHaveBeenCalledWith(1, {
      outcome: 'issued',
      replacement: 'superseded',
    });
    for (const [, attributes] of exchanges.mock.calls) {
      expect(Object.keys(attributes ?? {})).not.toContain('clientInstanceId');
    }
    exchanges.mockRestore();
  });

  test('rejects secrets in query strings and throttles hostile attempts', async () => {
    const harness = createHarness();
    const query = await harness.request(
      '/.well-known/station/v1/pairing/request?offerId=secret',
      harness.json({
        showsMatchNumber: true,
        deviceName: 'Phone',
        offerId: 'x',
        proof: 'y',
      }),
      '100.96.12.8',
    );
    expect(query.status).toBe(400);

    const statuses: number[] = [];
    for (let attempt = 0; attempt < 11; attempt += 1) {
      statuses.push(
        (
          await harness.request(
            '/.well-known/station/v1/pairing/request',
            harness.json({
              showsMatchNumber: true,
              deviceName: 'Phone',
              offerId: 'x',
              proof: 'y',
            }),
            '100.96.12.9',
          )
        ).status,
      );
    }
    expect(statuses.slice(0, 3).every((status) => status === 400)).toBe(true);
    expect(statuses.slice(3).every((status) => status === 429)).toBe(true);
  });

  test('never records challenge or issued credential in request logs', async () => {
    const harness = createHarness();
    const offerResponse = await harness.request(
      '/api/pairing/offers',
      harness.json(
        { endpoint: 'https://station.example.test' },
        MASTER_CREDENTIAL,
      ),
    );
    const offer = (await offerResponse.json()) as DevicePairingOffer;
    const pending = (await (
      await harness.request(
        '/.well-known/station/v1/pairing/request',
        harness.json({
          deviceName: 'Private phone',
          showsMatchNumber: true,
          offerId: offer.offerId,
          proof: offer.challenge,
        }),
      )
    ).json()) as DevicePairingCodeRequestResponse;
    await harness.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      harness.json({ matchNumber: pending.matchNumber }, MASTER_CREDENTIAL),
    );
    const exchange = await harness.request(
      '/.well-known/station/v1/pairing/exchange',
      harness.json({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
      }),
    );
    const { credential } = (await exchange.json()) as { credential: string };
    // Present the issued credential too: a routine read logs at debug.
    const read = await harness.request('/api/projects', {
      headers: { Authorization: `Bearer ${credential}` },
    });
    expect(read.status).toBe(200);

    const logs = JSON.stringify(
      (['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const).map(
        (level) =>
          (harness.logger[level] as ReturnType<typeof vi.fn>).mock.calls,
      ),
    );
    // Positive control: the offer that returned the challenge and the read
    // that presented the credential were both logged.
    expect(logs).toContain('POST /api/pairing/offers 201');
    expect(logs).toContain('GET /api/projects 200');
    expect(logs).not.toContain(offer.challenge);
    expect(logs).not.toContain(credential);
    expect(logs).not.toContain('Private phone');
  });

  test('delivers a persistent HttpOnly session to a same-origin paired browser', async () => {
    const harness = createHarness();
    const offerResponse = await harness.request(
      '/api/pairing/offers',
      harness.json(
        { endpoint: 'https://station.example.test' },
        MASTER_CREDENTIAL,
      ),
    );
    const offer = (await offerResponse.json()) as DevicePairingOffer;
    const pairingRequestResponse = await harness.request(
      '/.well-known/station/v1/pairing/request',
      harness.json({
        deviceName: 'Persistent phone',
        showsMatchNumber: true,
        offerId: offer.offerId,
        proof: offer.challenge,
      }),
    );
    const pairingRequest =
      (await pairingRequestResponse.json()) as DevicePairingCodeRequestResponse;
    expect(
      (
        await harness.request(
          `/api/pairing/requests/${pairingRequest.requestId}/confirm`,
          harness.json(
            { matchNumber: pairingRequest.matchNumber },
            MASTER_CREDENTIAL,
          ),
        )
      ).status,
    ).toBe(200);

    const exchange = await harness.request(
      'https://station.example.test/.well-known/station/v1/pairing/exchange',
      {
        ...harness.json({
          delivery: 'browser-cookie',
          offerId: offer.offerId,
          proof: offer.challenge,
          requestId: pairingRequest.requestId,
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://station.example.test',
        },
      },
    );
    expect(exchange.status).toBe(200);
    const result = (await exchange.json()) as Record<string, unknown>;
    expect(result).toMatchObject({
      environmentId: ENVIRONMENT_ID,
      delivery: 'browser-cookie',
    });
    expect(result).not.toHaveProperty('credential');

    const setCookie = exchange.headers.get('set-cookie');
    expect(setCookie).toMatch(/^__Host-station-device-[a-f0-9]{16}=/);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toMatch(/Max-Age=\d+/);
    const cookie = setCookie!.split(';', 1)[0];

    expect(
      (
        await harness.request('/api/projects', {
          headers: { Cookie: cookie },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await harness.request('/api/projects', {
          method: 'POST',
          headers: {
            Cookie: cookie,
            Origin: 'https://station.example.test',
          },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await harness.request('/api/projects', {
          method: 'POST',
          headers: { Cookie: cookie },
        })
      ).status,
    ).toBe(403);
    const devices = await harness.request('/api/pairing/devices', {
      headers: { Cookie: cookie },
    });
    expect(devices.status).toBe(403);
    expect(await devices.json()).toEqual({
      error: { code: 'insufficient_scope' },
    });

    const device = result.device as PairedDevice;
    expect(
      (
        await harness.request(`/api/pairing/devices/${device.id}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await harness.request('/api/projects', {
          headers: { Cookie: cookie },
        })
      ).status,
    ).toBe(401);
  });

  test('refuses browser-cookie delivery without a same-origin browser request', async () => {
    const harness = createHarness();
    const offerResponse = await harness.request(
      '/api/pairing/offers',
      harness.json(
        { endpoint: 'https://station.example.test' },
        MASTER_CREDENTIAL,
      ),
    );
    const offer = (await offerResponse.json()) as DevicePairingOffer;
    const pairingRequestResponse = await harness.request(
      '/.well-known/station/v1/pairing/request',
      harness.json({
        deviceName: 'Hostile phone',
        showsMatchNumber: true,
        offerId: offer.offerId,
        proof: offer.challenge,
      }),
    );
    const pairingRequest =
      (await pairingRequestResponse.json()) as DevicePairingCodeRequestResponse;
    await harness.request(
      `/api/pairing/requests/${pairingRequest.requestId}/confirm`,
      harness.json(
        { matchNumber: pairingRequest.matchNumber },
        MASTER_CREDENTIAL,
      ),
    );

    for (const origin of [undefined, 'https://hostile.example.test']) {
      const response = await harness.request(
        'https://station.example.test/.well-known/station/v1/pairing/exchange',
        {
          ...harness.json({
            delivery: 'browser-cookie',
            offerId: offer.offerId,
            proof: offer.challenge,
            requestId: pairingRequest.requestId,
          }),
          headers: {
            'Content-Type': 'application/json',
            ...(origin ? { Origin: origin } : {}),
          },
        },
      );
      expect(response.status).toBe(403);
      expect(response.headers.get('set-cookie')).toBeNull();
    }
  });

  it('accepts an access request from a native shell, which is always cross-site', async () => {
    // The desktop and mobile apps reach a REMOTE Station from their own packaged
    // origin, so they can never be same-origin with it. Refusing cross-site made
    // "Request access" impossible from exactly the surfaces it exists for. No web
    // page can present a tauri origin, so this does not admit a hostile site, and
    // the operator still approves every request out of band.
    const harness = createHarness();
    const endpoint =
      'https://station.example.test/.well-known/station/v1/pairing/access-request';

    for (const nativeOrigin of [
      'tauri://localhost',
      'https://tauri.localhost',
      'http://tauri.localhost',
    ]) {
      const nativeShell = await harness.request(
        endpoint,
        {
          ...harness.json({
            showsMatchNumber: true,
            deviceName: 'Pixel 10 Pro XL \u00b7 Station',
          }),
          headers: {
            'Content-Type': 'application/json',
            Origin: nativeOrigin,
            'Sec-Fetch-Site': 'cross-site',
          },
        },
        '100.96.12.20',
      );
      expect(nativeShell.status).toBe(202);
    }

    // A hostile site is still refused, cross-site or not.
    for (const site of ['cross-site', 'same-origin']) {
      const hostile = await harness.request(
        endpoint,
        {
          ...harness.json({ showsMatchNumber: true, deviceName: 'Hostile' }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://hostile.example.test',
            'Sec-Fetch-Site': site,
          },
        },
        '100.96.12.21',
      );
      expect(hostile.status).toBe(403);
    }
  });
});

/**
 * archive#1673 — additive tolerance on the public pairing endpoints.
 * `readPairingJson`/`readPairingExchangeJson` used to require the request
 * body's key set to match an allow-listed set exactly, so a body carrying
 * any key the server didn't expect — including a genuinely optional one
 * from a differently-versioned client — 400'd. Required keys must still be
 * present and correctly typed; anything else is ignored.
 */
describe('managed limit without remote clients (#4519)', () => {
  test('GET /api/pairing/devices reports an earlier device as suspended by the policy, not revoked, and lifting the limit clears it', async () => {
    const before = createHarness();
    const phone = await pairDevice(before, 'Casey phone');
    const auth = { headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` } };

    const limited = createHarness({
      homeDir: before.homeDir,
      managedLocalClientsOnly: 'Acme',
    });
    const listed = await limited.request('/api/pairing/devices', auth);
    expect(listed.status).toBe(200);
    const { devices } = (await listed.json()) as { devices: PairedDevice[] };
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({
      id: phone.device.id,
      revokedAt: null,
      revocation: { state: 'not-revoked' },
      suspended: { by: 'managed-policy', organization: 'Acme' },
    });
    // The listing matches what the credential gets.
    expect(limited.pairing.verifyCredential(phone.credential)).toBe(false);
    expect(limited.pairing.managedSuspensionInventory()).toEqual({
      devices: 1,
      relayAliases: 0,
      personalTokens: 0,
    });

    const lifted = createHarness({ homeDir: before.homeDir });
    const restored = (await (
      await lifted.request('/api/pairing/devices', auth)
    ).json()) as { devices: PairedDevice[] };
    expect(restored.devices[0]?.suspended).toBeUndefined();
    expect(lifted.pairing.verifyCredential(phone.credential)).toBe(true);
    expect(lifted.pairing.managedSuspensionInventory().devices).toBe(0);
  });
});

describe('device scope change (station#3816)', () => {
  test('the operator narrows a device through the route, and the narrowed scope is what enforcement then sees', async () => {
    const harness = createHarness();
    const paired = await pairDevice(harness, 'Phone');

    const response = await harness.request(
      `/api/pairing/devices/${paired.device.id}/scope`,
      harness.json({ scope: ['orchestration:read'] }, MASTER_CREDENTIAL),
    );
    expect(response.status).toBe(200);
    const device = (await response.json()) as PairedDevice;
    expect(device.scope).toBe('orchestration:read');
    // The credential itself resolves to the new scope — this is what the
    // route-authorization layer reads, so the narrowing is real, not label.
    expect(harness.pairing.identifyDevice(paired.credential)?.scope).toBe(
      'orchestration:read',
    );
  });

  test('a narrowing is enforced on the NEXT request, not merely recorded', async () => {
    const harness = createHarness();
    const paired = await pairDevice(harness, 'Phone');

    // Standard access can mutate. This is the capability the narrowing must
    // actually remove — asserting the stored string changed would pass even
    // if enforcement kept honouring the old scope until restart, which is
    // the failure that matters.
    const before = await harness.request('/api/projects', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${paired.credential}`,
      },
      body: '{}',
    });
    expect(before.status).toBe(200);

    const narrowed = await harness.request(
      `/api/pairing/devices/${paired.device.id}/scope`,
      harness.json({ scope: ['orchestration:read'] }, MASTER_CREDENTIAL),
    );
    expect(narrowed.status).toBe(200);

    // Same credential, same route, immediately after: now refused.
    const after = await harness.request('/api/projects', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${paired.credential}`,
      },
      body: '{}',
    });
    expect(after.status).not.toBe(200);
    // Reading still works: the device was narrowed, not revoked.
    const read = await harness.request('/api/projects', {
      headers: { Authorization: `Bearer ${paired.credential}` },
    });
    expect(read.status).toBe(200);
  });

  test('a paired device cannot change its own (or any) scope', async () => {
    const harness = createHarness();
    const paired = await pairDevice(harness, 'Phone');

    const response = await harness.request(
      `/api/pairing/devices/${paired.device.id}/scope`,
      harness.json({ scope: ['orchestration:read'] }, paired.credential),
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: { code: 'insufficient_scope' },
    });
    expect(harness.pairing.identifyDevice(paired.credential)?.scope).toBe(
      paired.device.scope,
    );
  });

  test('operator rotation during delayed body delivery refuses home-control promotion', async () => {
    let current = true;
    const checkedRequests: Request[] = [];
    const harness = createHarness({
      isRequestPrincipalCurrent: (request) => {
        checkedRequests.push(request);
        return current;
      },
    });
    const paired = await pairDevice(harness, 'Home');
    const originalScope = paired.device.scope;
    let releaseBody!: () => void;
    let bodyRead!: () => void;
    const reading = new Promise<void>((resolve) => {
      bodyRead = resolve;
    });
    let pulled = false;
    const encoded = new TextEncoder().encode(
      JSON.stringify({
        scope: ['orchestration:read', PAIRING_SCOPE_HOME_CONTROL],
      }),
    );
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (pulled) return;
          pulled = true;
          bodyRead();
          return new Promise<void>((resolve) => {
            releaseBody = () => {
              controller.enqueue(encoded);
              controller.close();
              resolve();
            };
          });
        },
      },
      { highWaterMark: 0 },
    );
    const request = new Request(
      `http://station/api/pairing/devices/${paired.device.id}/scope`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${MASTER_CREDENTIAL}`,
        },
        body,
        duplex: 'half',
      } as RequestInit,
    );
    const response = harness.requestRaw(request);
    await reading;
    current = false;
    releaseBody();
    expect((await response).status).toBe(401);
    expect(harness.pairing.identifyDevice(paired.credential)?.scope).toBe(
      originalScope,
    );
    expect(
      harness.pairing.homeControlGrantRevision(paired.device.id),
    ).toBeUndefined();
    expect(checkedRequests).toHaveLength(1);
  });

  test('operator currentness lost after handler body parsing prevents promotion', async () => {
    let checks = 0;
    const harness = createHarness({
      isRequestPrincipalCurrent: () => ++checks === 1,
    });
    const paired = await pairDevice(harness, 'Home');
    const response = await harness.request(
      `/api/pairing/devices/${paired.device.id}/scope`,
      harness.json(
        { scope: ['orchestration:read', PAIRING_SCOPE_HOME_CONTROL] },
        MASTER_CREDENTIAL,
      ),
    );
    expect(response.status).toBe(401);
    expect(checks).toBe(2);
    expect(harness.pairing.identifyDevice(paired.credential)?.scope).toBe(
      paired.device.scope,
    );
    expect(
      harness.pairing.homeControlGrantRevision(paired.device.id),
    ).toBeUndefined();
  });

  test('valid operator freshness checks preserve one handler Request identity', async () => {
    const checkedRequests: Request[] = [];
    const harness = createHarness({
      isRequestPrincipalCurrent: (request) => {
        checkedRequests.push(request);
        return true;
      },
    });
    const paired = await pairDevice(harness, 'Home');
    const response = await harness.request(
      `/api/pairing/devices/${paired.device.id}/scope`,
      harness.json({ scope: ['orchestration:read'] }, MASTER_CREDENTIAL),
    );
    expect(response.status).toBe(200);
    expect(checkedRequests).toHaveLength(2);
    expect(checkedRequests[1]).toBe(checkedRequests[0]);
  });

  // An ABSENT callback is deliberately not a row here: the option is
  // required, so omitting it is a compile error rather than a behaviour to
  // pin, and writing the case would need a cast to express a state the type
  // forbids. The 'throwing' row is what pins the fail-closed catch that
  // absence used to exercise.
  test.each([
    ['false', () => false],
    [
      'throwing',
      () => {
        throw new Error('Current authority unavailable');
      },
    ],
    [
      // Not "async is supported" -- nothing can produce a Promise here. What
      // this pins is that a NON-BOOLEAN return from a malformed callback is
      // denied rather than read as truthy authorization. The cast below is
      // load-bearing and deliberate: it constructs a value the option's type
      // forbids, which is the only way to reach this branch at all.
      'non-boolean-returning',
      (() => Promise.resolve(true)) as unknown as (request: Request) => boolean,
    ],
  ] as const)(
    'a %s current-principal callback cannot authorize a scope mutation',
    async (_case, isRequestPrincipalCurrent) => {
      const harness = createHarness({ isRequestPrincipalCurrent });
      const paired = await pairDevice(harness, 'Home');
      const originalScope = paired.device.scope;
      const response = await harness.request(
        `/api/pairing/devices/${paired.device.id}/scope`,
        harness.json(
          {
            scope: ['orchestration:read', PAIRING_SCOPE_HOME_CONTROL],
          },
          MASTER_CREDENTIAL,
        ),
      );
      expect(response.status).toBe(401);
      expect(harness.pairing.identifyDevice(paired.credential)?.scope).toBe(
        originalScope,
      );
      expect(
        harness.pairing.homeControlGrantRevision(paired.device.id),
      ).toBeUndefined();
      const revoke = await harness.request(
        `/api/pairing/devices/${paired.device.id}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
        },
      );
      expect(revoke.status).toBe(401);
      expect(
        harness.pairing.identifyDevice(paired.credential)?.revokedAt,
      ).toBeNull();
    },
  );

  test('explicit promotion includes companion management; default-grant-only tokens remain refused', async () => {
    const harness = createHarness();
    const paired = await pairDevice(harness, 'Phone');

    for (const token of ['consent:decide', 'telemetry:manage']) {
      const promoted = await harness.request(
        `/api/pairing/devices/${paired.device.id}/scope`,
        harness.json(
          { scope: ['orchestration:read', token] },
          MASTER_CREDENTIAL,
        ),
      );
      expect(promoted.status).toBe(200);
      expect(await promoted.json()).toMatchObject({
        scope: `orchestration:read ${token}`,
      });
      expect(harness.pairing.identifyDevice(paired.credential)?.scope).toBe(
        `orchestration:read ${token}`,
      );
    }

    // access:manage has no legitimate promotion path: its holder population
    // is inherited and permanently ambiguous, and the contracts say it must
    // not grow. The refusal names the reason, not a generic 400.
    const refused = await harness.request(
      `/api/pairing/devices/${paired.device.id}/scope`,
      harness.json(
        { scope: ['orchestration:read', 'access:manage'] },
        MASTER_CREDENTIAL,
      ),
    );
    expect(refused.status).toBe(400);
    // #831 (operator-channel-only): the deliberate refusal carries a detail
    // pointing the caller at the channel that CAN make this decision.
    expect(await refused.json()).toEqual({
      error: 'scope_not_grantable',
      detail:
        'This access tier cannot be granted here. Pairing decisions and peer-credential provisioning are operator-channel-only: use the host CLI or a session holding the operator credential.',
    });
  });

  test('a stale editor cannot silently re-grant what another operator removed', async () => {
    const harness = createHarness();
    const paired = await pairDevice(harness, 'Phone');
    const original = paired.device.scope;

    // Operator A removes a capability.
    const removed = await harness.request(
      `/api/pairing/devices/${paired.device.id}/scope`,
      harness.json({ scope: ['orchestration:read'] }, MASTER_CREDENTIAL),
    );
    expect(removed.status).toBe(200);

    // Operator B applies from an editor opened BEFORE that change. Its
    // request is a whole-scope replacement, so without a conditional write
    // it would silently restore what A just took away.
    const stale = await harness.request(
      `/api/pairing/devices/${paired.device.id}/scope`,
      harness.json(
        {
          scope: ['orchestration:read', 'orchestration:operate'],
          expectedScope: original,
        },
        MASTER_CREDENTIAL,
      ),
    );
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: 'scope_changed' });
    // A's decision stands.
    expect(harness.pairing.identifyDevice(paired.credential)?.scope).toBe(
      'orchestration:read',
    );

    // Re-reading and redoing the edit succeeds.
    const redone = await harness.request(
      `/api/pairing/devices/${paired.device.id}/scope`,
      harness.json(
        {
          scope: ['orchestration:read', 'orchestration:operate'],
          expectedScope: 'orchestration:read',
        },
        MASTER_CREDENTIAL,
      ),
    );
    expect(redone.status).toBe(200);
  });

  test('a scope change drops the device’s live connections so they re-authenticate (review HIGH)', async () => {
    const disconnected: string[] = [];
    const harness = createHarness({
      connectedClientPresence: {
        disconnectDevice: (deviceId: string) => disconnected.push(deviceId),
      } as never,
    });
    const paired = await pairDevice(harness, 'Phone');

    // Terminal and voice authenticate ONCE at the handshake, so a demoted
    // device kept writing on a socket it had already opened. Dropping its
    // leases is what makes a narrowing bite on connections that already
    // exist, not only on new requests.
    const response = await harness.request(
      `/api/pairing/devices/${paired.device.id}/scope`,
      harness.json({ scope: ['orchestration:read'] }, MASTER_CREDENTIAL),
    );
    expect(response.status).toBe(200);
    expect(disconnected).toEqual([paired.device.id]);
  });

  test('a malformed body is a 400, not a scope change', async () => {
    const harness = createHarness();
    const paired = await pairDevice(harness, 'Phone');

    for (const body of [{}, { scope: 'orchestration:read' }, { scope: [42] }]) {
      const response = await harness.request(
        `/api/pairing/devices/${paired.device.id}/scope`,
        harness.json(body, MASTER_CREDENTIAL),
      );
      expect(response.status).toBe(400);
    }
    expect(harness.pairing.identifyDevice(paired.credential)?.scope).toBe(
      paired.device.scope,
    );
  });
});

describe('device rename (#5774)', () => {
  const rename = (
    harness: ReturnType<typeof createHarness>,
    deviceId: string,
    body: unknown,
    credential?: string,
  ) =>
    harness.request(
      `/api/pairing/devices/${deviceId}/name`,
      harness.json(body, credential),
    );

  test('the operator names a device, the list shows it, and the device keeps exactly the access it had', async () => {
    const harness = createHarness();
    const paired = await pairDevice(harness, 'Windows · Chrome');

    const response = await rename(
      harness,
      paired.device.id,
      { name: 'Kitchen laptop' },
      MASTER_CREDENTIAL,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: paired.device.id,
      name: 'Kitchen laptop',
      scope: paired.device.scope,
    });
    const listed = await harness.request('/api/pairing/devices', {
      headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
    });
    expect(
      ((await listed.json()) as { devices: PairedDevice[] }).devices.map(
        (device) => device.name,
      ),
    ).toEqual(['Kitchen laptop']);
    expect(harness.pairing.identifyDevice(paired.credential)?.scope).toBe(
      paired.device.scope,
    );
  });

  test('a paired device cannot rename itself or another device', async () => {
    const harness = createHarness();
    const paired = await pairDevice(harness, 'Phone');
    const other = await pairDevice(harness, 'Tablet');

    for (const target of [paired, other]) {
      const response = await rename(
        harness,
        target.device.id,
        { name: 'Taken over' },
        paired.credential,
      );
      expect(response.status).toBe(403);
    }
    expect(harness.pairing.listDevices().map((device) => device.name)).toEqual([
      'Phone',
      'Tablet',
    ]);
    // And a caller with no credential at all is not even asked who it is.
    expect(
      (await rename(harness, paired.device.id, { name: 'Anonymous' })).status,
    ).toBe(401);
  });

  test('a name already in use is refused with the remedy, not suffixed', async () => {
    const harness = createHarness();
    const paired = await pairDevice(harness, 'Phone');
    await pairDevice(harness, 'Tablet');

    const response = await rename(
      harness,
      paired.device.id,
      { name: 'Tablet' },
      MASTER_CREDENTIAL,
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'device_name_taken' });
    expect(harness.pairing.listDevices()[0]?.name).toBe('Phone');
  });

  test('a malformed name, a revoked device and an unknown device are refused', async () => {
    const harness = createHarness();
    const paired = await pairDevice(harness, 'Phone');
    const revoked = await pairDevice(harness, 'Old phone');
    harness.pairing.revokeDevice(revoked.device.id, 'operator-credential');

    for (const body of [{}, { name: 7 }, { name: '' }, { name: 'a\nb' }]) {
      expect(
        (await rename(harness, paired.device.id, body, MASTER_CREDENTIAL))
          .status,
      ).toBe(400);
    }
    expect(
      (
        await rename(
          harness,
          revoked.device.id,
          { name: 'Revived' },
          MASTER_CREDENTIAL,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await rename(
          harness,
          '00000000-0000-4000-8000-000000000000',
          { name: 'Ghost' },
          MASTER_CREDENTIAL,
        )
      ).status,
    ).toBe(404);
    expect(harness.pairing.listDevices().map((device) => device.name)).toEqual([
      'Phone',
      'Old phone',
    ]);
  });

  test('an operator whose standing lapsed before the commit renames nothing', async () => {
    let checks = 0;
    const harness = createHarness({
      isRequestPrincipalCurrent: () => ++checks === 1,
    });
    const paired = await pairDevice(harness, 'Phone');

    const response = await rename(
      harness,
      paired.device.id,
      { name: 'Too late' },
      MASTER_CREDENTIAL,
    );

    expect(response.status).toBe(401);
    expect(harness.pairing.listDevices()[0]?.name).toBe('Phone');
  });
});

describe('additive tolerance on the public pairing endpoints (station#1673)', () => {
  // Every route here shares its rate-limit bucket by peer address across the
  // whole test file (the limiter is a module-level map, not reset between
  // tests), so each test dials its own unused address rather than the
  // harness default — the same isolation pattern the local-grant and
  // loopback-compatibility describes below use.
  test('an unknown key on the access-request body does not break the request', async () => {
    const harness = createHarness();
    const response = await harness.request(
      '/.well-known/station/v1/pairing/access-request',
      {
        ...harness.json({
          deviceName: 'Phone',
          showsMatchNumber: true,
          somethingNewerClientsSend: 'value',
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://station.example.test',
        },
      },
      '100.96.12.50',
    );
    expect(response.status).toBe(202);
  });

  test('a body predating clientInstanceId still succeeds against a server that added it', async () => {
    const harness = createHarness();
    const offerResponse = await harness.request(
      '/api/pairing/offers',
      harness.json(
        { endpoint: 'https://station.example.test' },
        MASTER_CREDENTIAL,
      ),
    );
    const offer = (await offerResponse.json()) as DevicePairingOffer;

    // Live-verified shape (archive#1673): { deviceName, offerId, proof } with
    // no `clientInstanceId` — a pairing-code request from a client that
    // predates the field must still succeed against a server that added it
    // as optional.
    const requestResponse = await harness.request(
      '/.well-known/station/v1/pairing/request',
      harness.json({
        deviceName: 'Older client',
        showsMatchNumber: true,
        offerId: offer.offerId,
        proof: offer.challenge,
      }),
      '100.96.12.51',
    );
    expect(requestResponse.status).toBe(202);
  });

  test('a missing required key still 400s on the pairing-code request route', async () => {
    const harness = createHarness();
    const missingProof = await harness.request(
      '/.well-known/station/v1/pairing/request',
      harness.json({
        showsMatchNumber: true,
        deviceName: 'Phone',
        offerId: 'x',
      }),
      '100.96.12.52',
    );
    expect(missingProof.status).toBe(400);
  });

  test('a wrong-typed required key still 400s on the pairing-code request route', async () => {
    const harness = createHarness();
    const wrongType = await harness.request(
      '/.well-known/station/v1/pairing/request',
      harness.json({
        showsMatchNumber: true,
        deviceName: 'Phone',
        offerId: 'x',
        proof: 42,
      }),
      '100.96.12.53',
    );
    expect(wrongType.status).toBe(400);
  });

  test('an unknown key on the exchange body does not break the exchange', async () => {
    const harness = createHarness();
    const offerResponse = await harness.request(
      '/api/pairing/offers',
      harness.json(
        { endpoint: 'https://station.example.test' },
        MASTER_CREDENTIAL,
      ),
    );
    const offer = (await offerResponse.json()) as DevicePairingOffer;
    const requestResponse = await harness.request(
      '/.well-known/station/v1/pairing/request',
      harness.json({
        deviceName: 'Phone',
        showsMatchNumber: true,
        offerId: offer.offerId,
        proof: offer.challenge,
      }),
      '100.96.12.54',
    );
    expect(requestResponse.status).toBe(202);
    const pending =
      (await requestResponse.json()) as DevicePairingCodeRequestResponse;
    await harness.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      harness.json({ matchNumber: pending.matchNumber }, MASTER_CREDENTIAL),
    );

    const exchangeResponse = await harness.request(
      '/.well-known/station/v1/pairing/exchange',
      harness.json({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
        somethingNewerClientsSend: 'value',
      }),
      '100.96.12.54',
    );
    expect(exchangeResponse.status).toBe(200);
  });

  test('a missing required key still 400s on the exchange route', async () => {
    const harness = createHarness();
    const missingRequestId = await harness.request(
      '/.well-known/station/v1/pairing/exchange',
      harness.json({ offerId: 'x', proof: 'y' }),
      '100.96.12.55',
    );
    expect(missingRequestId.status).toBe(400);
  });

  test('an unknown key on the local-grant body does not break local self-authorization', async () => {
    const harness = createHarness({ localGrant: true });
    const secret = harness.readLocalGrantSecret();
    const response = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
      harness.json({
        secret,
        deviceName: 'Local device',
        somethingNewerClientsSend: 'value',
      }),
      '127.0.0.99',
    );
    expect(response.status).toBe(200);
  });
});

describe('local-grant startup proof', () => {
  const LOOPBACK_PEER = '127.0.0.1';
  const requestBody = (
    secret: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    secret,
    instanceId: 'desktop-sidecar-beta',
    bootId: 'boot-beta',
    environmentId: ENVIRONMENT_ID,
    ...overrides,
  });

  test('confirms only the exact boot/home-owned environment without minting a credential', async () => {
    const harness = createHarness({ localGrant: true });
    const response = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_STARTUP_PROOF_PATH,
      harness.json(requestBody(harness.readLocalGrantSecret())),
      LOOPBACK_PEER,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ready: true });
    expect(harness.auditRecords).toEqual([]);
    expect(harness.pairing.listDevices()).toEqual([]);
  });

  test('refuses wrong secret, instance, boot, and environment with the same opaque result', async () => {
    const harness = createHarness({ localGrant: true });
    const secret = harness.readLocalGrantSecret();
    for (const overrides of [
      { secret: 'wrong-secret' },
      { instanceId: 'desktop-sidecar-stable' },
      { bootId: 'old-boot' },
      { environmentId: 'foreign-environment' },
    ]) {
      const response = await harness.request(
        PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_STARTUP_PROOF_PATH,
        harness.json(requestBody(secret, overrides)),
        LOOPBACK_PEER,
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'local_grant_forbidden' });
    }
    expect(harness.pairing.listDevices()).toEqual([]);
  });

  test('refuses missing local grant, non-loopback/proxied calls, malformed input, and absent process identity', async () => {
    const noGrant = createHarness();
    const noGrantResponse = await noGrant.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_STARTUP_PROOF_PATH,
      noGrant.json(requestBody('anything')),
      LOOPBACK_PEER,
    );
    expect(noGrantResponse.status).toBe(403);

    const noIdentity = createHarness({
      localGrant: true,
      startupIdentity: null,
    });
    const noIdentityResponse = await noIdentity.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_STARTUP_PROOF_PATH,
      noIdentity.json(requestBody(noIdentity.readLocalGrantSecret())),
      LOOPBACK_PEER,
    );
    expect(noIdentityResponse.status).toBe(403);

    const harness = createHarness({ localGrant: true });
    const secret = harness.readLocalGrantSecret();
    const remote = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_STARTUP_PROOF_PATH,
      harness.json(requestBody(secret)),
      '100.96.12.40',
    );
    expect(remote.status).toBe(403);
    const proxied = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_STARTUP_PROOF_PATH,
      {
        ...harness.json(requestBody(secret)),
        headers: {
          'Content-Type': 'application/json',
          [INTERNAL_PROXY_CALLER_HEADER]: 'loopback',
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        },
      },
      LOOPBACK_PEER,
    );
    expect(proxied.status).toBe(403);
    const malformed = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_STARTUP_PROOF_PATH,
      harness.json({ secret }),
      LOOPBACK_PEER,
    );
    expect(malformed.status).toBe(400);
  });
});

/**
 * #2228 — the DECISIVE local-grant eligibility answer. The authenticated
 * `GET /api/auth/local-grant-eligibility` presupposes a valid bearer, so a
 * desktop whose stored credential is DEAD is rejected by the auth boundary
 * before any route runs and must fail closed on the one state its recovery
 * exists to classify. This loopback owner-secret surface answers even then,
 * which is what lets `station_local_self_provision` self-heal at boot.
 */
describe('local-grant eligibility answer (#2228)', () => {
  const LOOPBACK_PEER = '127.0.0.1';

  test('answers decisive false for a credential no active device recognizes', async () => {
    const harness = createHarness({ localGrant: true });
    const response = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_ELIGIBILITY_PATH,
      harness.json({
        secret: harness.readLocalGrantSecret(),
        credential: 'stale-keychain-token-that-matches-no-device',
      }),
      LOOPBACK_PEER,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ eligible: false });
  });

  test('answers decisive true for a live local-grant credential and false for a plain paired one', async () => {
    const harness = createHarness({ localGrant: true });
    const secret = harness.readLocalGrantSecret();

    const minted = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
      harness.json({ secret, deviceName: 'This Mac' }),
      LOOPBACK_PEER,
    );
    expect(minted.status).toBe(200);
    const { credential } = (await minted.json()) as { credential: string };

    const eligible = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_ELIGIBILITY_PATH,
      harness.json({ secret, credential }),
      LOOPBACK_PEER,
    );
    expect(eligible.status).toBe(200);
    expect(await eligible.json()).toEqual({ eligible: true });

    // A paired credential with no home-possession mint (the ordinary
    // ceremony) is live but NOT local-grant: the archive#3677 semantics
    // must carry through this surface too, not just the bound predicate.
    const offer = harness.pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    const request = harness.pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Paired phone',
    });
    harness.pairing.confirmRequest(
      request.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    const paired = harness.pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
    });
    const pairedEligibility = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_ELIGIBILITY_PATH,
      harness.json({ secret, credential: paired.credential }),
      LOOPBACK_PEER,
    );
    expect(pairedEligibility.status).toBe(200);
    expect(await pairedEligibility.json()).toEqual({ eligible: false });
  });

  test('keeps wrong secret, missing grant, non-loopback, and malformed input out of the answer', async () => {
    const noGrant = createHarness();
    const noGrantResponse = await noGrant.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_ELIGIBILITY_PATH,
      noGrant.json({ secret: 'anything', credential: 'anything' }),
      LOOPBACK_PEER,
    );
    expect(noGrantResponse.status).toBe(403);
    expect(await noGrantResponse.json()).toEqual({
      error: 'local_grant_forbidden',
    });

    const harness = createHarness({ localGrant: true });
    const secret = harness.readLocalGrantSecret();
    const body = { secret, credential: 'some-stored-credential' };

    const wrongSecret = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_ELIGIBILITY_PATH,
      harness.json({ ...body, secret: 'not-the-real-secret' }),
      LOOPBACK_PEER,
    );
    expect(wrongSecret.status).toBe(403);
    expect(await wrongSecret.json()).toEqual({
      error: 'local_grant_forbidden',
    });

    const remote = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_ELIGIBILITY_PATH,
      harness.json(body),
      '100.96.12.41',
    );
    expect(remote.status).toBe(403);

    const missingCredential = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_ELIGIBILITY_PATH,
      harness.json({ secret }),
      LOOPBACK_PEER,
    );
    expect(missingCredential.status).toBe(400);

    const withQuery = await harness.request(
      `${PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_ELIGIBILITY_PATH}?extra=1`,
      harness.json(body),
      LOOPBACK_PEER,
    );
    expect(withQuery.status).toBe(400);
  });
});

/**
 * #2228 slice 4, wire half: the joiner's completion loop keys on the exchange
 * route's error CODE. The service used to answer a consumed or cancelled
 * offer with `request_not_confirmed` — indistinguishable from "nobody has
 * approved yet", which is why the joiner polled a dead offer forever. The
 * route must surface `offer_unavailable` (409) for exactly the definitive
 * cases, and keep `request_not_confirmed` for the one retryable 409.
 */
describe('exchange answers offer_unavailable for definitive conflicts (#2228 slice 4)', () => {
  const wireExchange = (
    harness: ReturnType<typeof createHarness>,
    offerId: string,
    requestId: string,
    proof: string,
  ) =>
    harness.request(
      PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
      harness.json({ offerId, proof, requestId }),
      '198.51.100.77',
    );

  test('a consumed offer answers offer_unavailable, not request_not_confirmed', async () => {
    const harness = createHarness();
    const offer = harness.pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    const request = harness.pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'First device',
      requesterPosition: 'off-box',
      source: 'pairing-code',
    });
    harness.pairing.confirmRequest(
      request.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    const first = await wireExchange(
      harness,
      offer.offerId,
      request.requestId,
      offer.challenge,
    );
    expect(first.status).toBe(200);

    // THE replay pin: the second exchange is definitive, not a waiting state.
    const replay = await wireExchange(
      harness,
      offer.offerId,
      request.requestId,
      offer.challenge,
    );
    expect(replay.status).toBe(409);
    expect(await replay.json()).toEqual({ error: 'offer_unavailable' });
  });

  test('a host-cancelled offer answers offer_unavailable while an unapproved request keeps its retryable 409', async () => {
    const harness = createHarness();
    const offer = harness.pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    const request = harness.pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Second device',
      requesterPosition: 'off-box',
      source: 'pairing-code',
    });

    // Before anyone acts: the one 409 a retry can still resolve.
    const waiting = await wireExchange(
      harness,
      offer.offerId,
      request.requestId,
      offer.challenge,
    );
    expect(waiting.status).toBe(409);
    expect(await waiting.json()).toEqual({ error: 'request_not_confirmed' });

    // The host cancels the approval (not a deny — request_denied stays its
    // own answer): the offer is gone, and the joiner must hear that.
    harness.pairing.cancelOffer(offer.offerId);
    const cancelled = await wireExchange(
      harness,
      offer.offerId,
      request.requestId,
      offer.challenge,
    );
    expect(cancelled.status).toBe(409);
    expect(await cancelled.json()).toEqual({ error: 'offer_unavailable' });
  });
});

/**
 * archive#1715 — same-user local self-authorization. A direct loopback
 * caller that presents the per-boot local-grant secret runs the full
 * offer/request/confirm/exchange ceremony server-side in one request and
 * gets back a normal paired-device credential, with no operator approval
 * step in between.
 */
describe('local self-authorization grant exchange (station#1715)', () => {
  // The route rate-limits per peer address through a module-level map that
  // outlives each test (see the pairing-approval describe below for the same
  // pattern) — every test here dials loopback, so each gets its
  // own last octet rather than sharing one bucket across unrelated tests.
  let localGrantDialCount = 0;
  const nextLocalGrantPeer = () =>
    `127.0.0.${(localGrantDialCount++ % 250) + 2}`;
  const LOOPBACK_PEER = '127.0.0.1';

  test('is unconditionally refused when the route is configured with no localGrant option', async () => {
    const harness = createHarness();
    const response = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
      harness.json({ secret: 'anything', deviceName: 'This Mac' }),
      LOOPBACK_PEER,
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'local_grant_forbidden' });
  });

  test('exchanges the secret for a working paired-device credential and audits the approver', async () => {
    const harness = createHarness({ localGrant: true });
    const secret = harness.readLocalGrantSecret();

    const response = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
      harness.json({ secret, deviceName: 'This Mac' }),
      LOOPBACK_PEER,
    );
    expect(response.status).toBe(200);
    const result = (await response.json()) as {
      environmentId: string;
      device: PairedDevice;
      credential: string;
    };
    expect(result.environmentId).toBe(ENVIRONMENT_ID);
    expect(result.device.name).toBe('This Mac');
    expect(result.device.scope).toBe(DEFAULT_GRANT_PAIRING_SCOPE);
    expect(harness.pairing.verifyCredential(result.credential)).toBe(true);
    expect(harness.pairing.credentialLocality(result.credential)).toBe(
      'home-possession',
    );
    // archive#3677 PR 3: THIS route is the one mint whose credential may
    // drive the native consent broker — the exchange must stamp the
    // local-grant mint kind end-to-end, and the public device must not
    // leak it.
    expect(harness.pairing.credentialMintKind(result.credential)).toBe(
      'local-grant',
    );
    expect(result.device).not.toHaveProperty('locality');
    expect(result.device).not.toHaveProperty('mintKind');

    const listed = await harness.request('/api/pairing/devices', {
      headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
    });
    expect(await listed.json()).toMatchObject({
      devices: [{ id: result.device.id, name: 'This Mac' }],
    });

    expect(harness.auditRecords).toEqual([
      {
        event: 'station.pairing.approved',
        approver: 'local-grant',
        source: 'same-origin',
        timestamp: expect.any(Number),
      },
    ]);
  });

  test('refuses a wrong secret with the same code as a bad network position', async () => {
    const harness = createHarness({ localGrant: true });
    const response = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
      harness.json({ secret: 'not-the-real-secret', deviceName: 'This Mac' }),
      LOOPBACK_PEER,
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'local_grant_forbidden' });
    expect(harness.auditRecords).toEqual([]);
  });

  /**
   * archive#1818 part 3 — proves the mechanism the desktop client's fix
   * (`local_self_provision_client_instance_id` in `src-desktop/src/lib.rs`)
   * depends on: this route already supersedes a prior device sharing the
   * same `clientInstanceId`, exactly like the public exchange route does
   * (see the `clientInstanceId` describe block above). Nothing server-side
   * needed to change — the desktop client used to send a FRESH random id on
   * every call, which could never match, so this supersession never fired
   * for local self-provision even though the route already supported it.
   * Two exchanges through THIS EXACT route with the same `clientInstanceId`
   * (what two `station_local_self_provision` calls for the same local
   * profile now send, including across a nightly-bundle-swap relaunch)
   * revoke the first grant and issue a second — never two live, unrevoked,
   * full-scope credentials.
   */
  test('supersedes a prior local-grant device sharing the same clientInstanceId', async () => {
    const harness = createHarness({ localGrant: true });
    const secret = harness.readLocalGrantSecret();
    const clientInstanceId = '33333333-3333-4333-8333-333333333333';
    // Own peer address, not the shared `LOOPBACK_PEER` literal every other
    // test in this describe block dials — this test makes two requests
    // against the module-level per-peer rate-limit bucket, and other tests
    // sharing that exact address already consume part of its budget.
    const peer = nextLocalGrantPeer();

    const first = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
      harness.json({ secret, deviceName: 'This Mac', clientInstanceId }),
      peer,
    );
    expect(first.status).toBe(200);
    const firstResult = (await first.json()) as {
      device: PairedDevice;
      credential: string;
    };

    const second = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
      harness.json({ secret, deviceName: 'This Mac', clientInstanceId }),
      peer,
    );
    expect(second.status).toBe(200);
    const secondResult = (await second.json()) as {
      device: PairedDevice;
      credential: string;
    };

    // THE assertion: the prior grant no longer works. Before the client-side
    // fix, the equivalent of these two calls (two relaunches after a
    // bundle swap) left BOTH credentials live — the accumulation the
    // issue's comment reported.
    expect(harness.pairing.verifyCredential(firstResult.credential)).toBe(
      false,
    );
    expect(harness.pairing.verifyCredential(secondResult.credential)).toBe(
      true,
    );

    const listed = await harness.request('/api/pairing/devices', {
      headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
    });
    expect(await listed.json()).toMatchObject({
      devices: [
        { id: firstResult.device.id, revokedAt: expect.any(Number) },
        { id: secondResult.device.id, revokedAt: null },
      ],
    });
  });

  test('refuses a non-loopback direct caller even with the correct secret', async () => {
    const harness = createHarness({ localGrant: true });
    const secret = harness.readLocalGrantSecret();
    const response = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
      harness.json({ secret, deviceName: 'Remote attempt' }),
      '100.96.12.40',
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'local_grant_forbidden' });
  });

  test('refuses a request proxied through the UI proxy without evaluating the secret at all', async () => {
    const harness = createHarness({ localGrant: true });
    const secret = harness.readLocalGrantSecret();
    const response = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
      {
        ...harness.json({ secret, deviceName: 'Proxied attempt' }),
        headers: {
          'Content-Type': 'application/json',
          [INTERNAL_PROXY_CALLER_HEADER]: 'loopback',
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        },
      },
      LOOPBACK_PEER,
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'local_grant_forbidden' });
    // The correct secret was presented; only the proxy header made this a
    // refusal, proving the guard is evaluated before the secret comparison.
    expect(harness.auditRecords).toEqual([]);
  });

  test('refuses a request carrying a server-verified tailnet identity, even from loopback', async () => {
    const harness = createHarness({ localGrant: true });
    const secret = harness.readLocalGrantSecret();
    const identity = Buffer.from(
      JSON.stringify({
        provider: 'tailscale-serve',
        login: 'casey@example.test',
      }),
    ).toString('base64url');
    const response = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
      {
        ...harness.json({ secret, deviceName: 'Serve attempt' }),
        headers: {
          'Content-Type': 'application/json',
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_INGRESS_IDENTITY_HEADER]: identity,
        },
      },
      LOOPBACK_PEER,
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'local_grant_forbidden' });
  });

  test('rate-limits repeated attempts from the same peer', async () => {
    const harness = createHarness({ localGrant: true });
    const peer = nextLocalGrantPeer();
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const response = await harness.request(
        PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
        harness.json({ secret: 'wrong-every-time', deviceName: 'This Mac' }),
        peer,
      );
      statuses.push(response.status);
    }
    expect(statuses).toEqual([403, 403, 403, 403, 403, 429]);
  });

  test('rejects a malformed body and a query string the same as sibling pairing routes', async () => {
    const harness = createHarness({ localGrant: true });
    const secret = harness.readLocalGrantSecret();

    const query = await harness.request(
      `${PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH}?x=1`,
      harness.json({ secret, deviceName: 'This Mac' }),
      LOOPBACK_PEER,
    );
    expect(query.status).toBe(400);

    const malformed = await harness.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
      harness.json({ secret }),
      LOOPBACK_PEER,
    );
    expect(malformed.status).toBe(400);
  });

  describe('real local-grant file boundary', () => {
    // #2315: the first powershell.exe on a hosted Windows runner is a cold
    // start that has taken 30-48s, while every later one takes ~0.5s (each
    // trust call is its own process, so one warm start warms the next). The
    // product allows WINDOWS_TRUST_COMMAND_TIMEOUT_MS per call; the test
    // below runs four calls inside Vitest's 30s deadline. Pay the one-time
    // start here, through the same real ensure program on a scratch
    // directory, under a hook budget above the product's own. The test still
    // runs and counts all four real calls itself.
    let warmUpHome: string | undefined;
    beforeAll(() => {
      if (process.platform !== 'win32') return;
      warmUpHome = mkdtempSync(join(tmpdir(), 'station-local-grant-warm-up-'));
      windowsTrust.real = true;
      windowsTrust.phase = 'warm-up';
      try {
        ensureWindowsDirectoriesTrusted(runWindowsTrustCommand, [
          join(warmUpHome, 'trusted'),
        ]);
      } finally {
        windowsTrust.real = false;
        windowsTrust.phase = 'idle';
      }
    }, WINDOWS_TRUST_COMMAND_TIMEOUT_MS + 30_000);
    afterAll(() => {
      if (warmUpHome) rmSync(warmUpHome, { recursive: true, force: true });
    });

    test('writes the secret file 0600 and mints a different value on every configure (boot)', async () => {
      const started = performance.now();
      const phase = (name: string) => {
        windowsTrust.phase = name;
        if (process.platform === 'win32')
          console.info(
            `[local-grant-boot] ${JSON.stringify({ phase: name, elapsedMs: Math.round(performance.now() - started) })}`,
          );
      };
      windowsTrust.real = true;
      windowsTrust.hardened = 0;
      let first: ReturnType<typeof createHarness>;
      let second: ReturnType<typeof createHarness>;
      try {
        phase('configure-first');
        first = createHarness({ localGrant: true });
        phase('first-configured');
        phase('configure-second');
        second = createHarness({ localGrant: true });
        phase('second-configured');
      } finally {
        windowsTrust.real = false;
      }
      // Directory and temporary file, per configure: the real boundary ran.
      expect(windowsTrust.hardened).toBe(4);
      const firstSecret = first.readLocalGrantSecret();
      if (process.platform !== 'win32') {
        const mode = statSync(first.localGrantSecretPath).mode & 0o777;
        expect(mode).toBe(0o600);
      }

      const secondSecret = second.readLocalGrantSecret();
      expect(secondSecret).not.toBe(firstSecret);

      // The first harness's own secret keeps working against its own instance;
      // rotation is per-process/per-configure, not a global invalidation.
      phase('request-started');
      const response = await first.request(
        PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
        first.json({ secret: firstSecret, deviceName: 'This Mac' }),
        LOOPBACK_PEER,
      );
      phase('request-returned');
      expect(response.status).toBe(200);
    });
  });
});

/**
 * archive#1490 — a direct loopback socket is not operator authority: an SSH
 * local forward is indistinguishable from an operator browser at this layer.
 * These pin the fail-loud credential requirement on protected pairing-host
 * routes and the authenticated bearer path that follows it.
 */
describe('pairing approval requires a runtime credential (station#1490)', () => {
  const LOOPBACK_PEER = '127.0.0.1';
  // The public pairing routes rate-limit per peer address through a
  // module-level map that outlives each test, and every case here dials from
  // loopback. 127.0.0.0/8 is loopback in its entirety, so walking the last
  // octet gives each request its own limiter key without changing what the
  // guard sees.
  let loopbackDialCount = 0;
  const nextLoopbackPeer = () => `127.0.0.${(loopbackDialCount++ % 250) + 2}`;
  // TEST-NET-2 (RFC 5737). Peers here are judged against this host's REAL
  // interface list, so a fixture address must be one no machine can hold —
  // a plausible-looking LAN or tailnet address would make these tests pass or
  // fail depending on whose laptop ran them.
  const DEVICE_PEER = '198.51.100.42';
  const hostOwnAddress = () =>
    Object.values(networkInterfaces())
      .flatMap((entries) => entries ?? [])
      .find((entry) => entry.family === 'IPv4' && !entry.internal)?.address;

  async function accessRequest(
    harness: ReturnType<typeof createHarness>,
    peer: string,
    deviceName: string,
    extraHeaders: Record<string, string> = {},
    extraBody: Record<string, unknown> = {},
  ) {
    // `isTrustedBrowserPairingOrigin` accepts an allow-listed Origin with NO
    // `sec-fetch-site` at all (the guard reads the resulting `null` as
    // same-origin), which no browser produces for a POST but any HTTP client
    // does. That is how the probe's first request got in, so it is how these
    // make theirs.
    const response = await harness.request(
      '/.well-known/station/v1/pairing/access-request',
      {
        ...harness.json({ showsMatchNumber: true, deviceName, ...extraBody }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://station.example.test',
          ...extraHeaders,
        },
      },
      peer,
    );
    const body = (await response.json()) as {
      offerId?: string;
      proof?: string;
      requestId?: string;
      credential?: string;
      bootstrap?: string;
      environmentId?: string;
      operatorCli?: string;
      matchNumber?: string;
    };
    expect(response.status).toBe(202);
    expect(body.requestId).toEqual(expect.any(String));
    return body as {
      offerId: string;
      proof: string;
      requestId: string;
      credential?: string;
      bootstrap?: string;
      operatorCli?: string;
      matchNumber: string;
    };
  }

  const approve = (
    harness: ReturnType<typeof createHarness>,
    receipt: { requestId: string; matchNumber?: string },
    credential?: string,
  ) =>
    harness.request(
      `/api/pairing/requests/${receipt.requestId}/confirm`,
      harness.json({ matchNumber: receipt.matchNumber }, credential),
      LOOPBACK_PEER,
    );

  test('an attested floor approval needs a proven requester and the exact number', async () => {
    const h = createHarness();
    const rightful = await accessRequest(h, DEVICE_PEER, 'Off-box browser');
    const mismatch = await accessRequest(h, DEVICE_PEER, 'Other browser');
    const unproven = await accessRequest(
      h,
      nextLoopbackPeer(),
      'Local browser',
    );
    const notices = new DevicePairingNotificationProvider(() => h.pairing);
    const originalNotice = (await notices.poll()).find(
      (notice) => notice.metadata?.requestId === mismatch.requestId,
    );
    expect(originalNotice?.dedupeTag).toBe(
      `device-pairing:${mismatch.requestId}`,
    );
    expect(originalNotice?.metadata).not.toHaveProperty('matchNumber');
    expect(originalNotice?.actions ?? []).toEqual([]);
    const decide = (
      receipt: typeof rightful,
      body: Record<string, unknown>,
      caller: 'local' | 'remote' = 'local',
    ) =>
      h.request(
        `/api/pairing/requests/${receipt.requestId}/confirm`,
        {
          ...h.json(body),
          headers: {
            'Content-Type': 'application/json',
            [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
            [INTERNAL_PROXY_CALLER_HEADER]: caller,
          },
        },
        LOOPBACK_PEER,
      );
    const exchange = ({ offerId, requestId, proof }: typeof rightful) =>
      h.request(
        PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
        h.json({ offerId, requestId, proof }),
        DEVICE_PEER,
      );

    for (const [body, error] of [
      [{}, 'match_number_required'],
      [{ matchNumber: '12345' }, 'match_number_invalid'],
    ] as const) {
      const response = await decide(rightful, body);
      expect((await exchange(rightful)).status).toBe(409);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error });
    }
    expect((await approve(h, rightful)).status).toBe(401);
    expect(
      (await decide(rightful, { matchNumber: rightful.matchNumber }, 'remote'))
        .status,
    ).toBe(401);
    expect(
      (await decide(unproven, { matchNumber: unproven.matchNumber })).status,
    ).toBe(403);
    expect((await exchange(unproven)).status).toBe(409);
    expect(
      h.auditRecords.filter(
        (record) => record.event === 'station.pairing.match_mismatch',
      ),
    ).toHaveLength(0);

    const outcomes = vi.spyOn(devicePairingRequests, 'add');
    try {
      const refused = await decide(mismatch, {
        matchNumber: rightful.matchNumber,
      });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({ error: 'match_number_mismatch' });
      const denied = await exchange(mismatch);
      expect(denied.status).toBe(403);
      expect(await denied.json()).toEqual({
        error: 'request_denied',
        reason: 'match_mismatch',
      });
      expect(await notices.syncStatus()).toEqual([
        {
          dedupeTag: originalNotice?.dedupeTag,
          status: 'actioned',
          actionId: 'deny',
        },
      ]);
      expect(
        new Set(
          (await notices.poll()).map((notice) => notice.metadata?.requestId),
        ),
      ).toEqual(new Set([rightful.requestId, unproven.requestId]));
      expect(
        (await decide(mismatch, { matchNumber: mismatch.matchNumber })).status,
      ).toBe(409);
      expect(
        outcomes.mock.calls.filter(
          ([, attrs]) => attrs?.outcome === 'mismatch',
        ),
      ).toEqual([
        [
          1,
          {
            source: 'same-origin',
            outcome: 'mismatch',
            approver: 'unauthenticated',
          },
        ],
      ]);
      expect(
        h.auditRecords.filter(
          (record) => record.event === 'station.pairing.match_mismatch',
        ),
      ).toEqual([
        {
          event: 'station.pairing.match_mismatch',
          source: 'same-origin',
          approver: 'unauthenticated',
          timestamp: expect.any(Number),
        },
      ]);
    } finally {
      outcomes.mockRestore();
    }

    expect(
      (await decide(rightful, { matchNumber: rightful.matchNumber })).status,
    ).toBe(200);
    expect((await exchange(rightful)).status).toBe(200);
  });

  test('a direct loopback access-request stays pending until explicit operator authority confirms it', async () => {
    const harness = createHarness();
    const access = await accessRequest(
      harness,
      nextLoopbackPeer(),
      'Tunnel probe',
    );

    expect(access.bootstrap).toBeUndefined();
    expect(access.credential).toBeUndefined();
    const bareConfirm = await approve(harness, access);
    expect(bareConfirm.status).toBe(401);
    await expect(bareConfirm.json()).resolves.toMatchObject({
      error: { code: 'authentication_required' },
    });
    // The explicit operator credential reaches the host handler and confirms
    // the still-pending local request.
    expect((await approve(harness, access, MASTER_CREDENTIAL)).status).toBe(
      200,
    );
  });

  test('an SSH-forward-shaped loopback access-request cannot mint a credential', async () => {
    const harness = createHarness();
    const access = await accessRequest(
      harness,
      nextLoopbackPeer(),
      'SSH forwarded browser',
      {
        'X-Forwarded-For': '203.0.113.17',
        'X-Forwarded-Host': 'localhost',
      },
    );

    expect(access.credential).toBeUndefined();
    expect(access.bootstrap).toBeUndefined();
    expect(access.requestId).toEqual(expect.any(String));
    expect(harness.pairing.listDevices()).toEqual([]);
  });

  test('requires a bearer to list and approve an off-box device from loopback', async () => {
    const harness = createHarness();
    const access = await accessRequest(harness, DEVICE_PEER, 'Casey phone');

    const bareInbox = await harness.request(
      '/api/pairing/requests',
      {},
      LOOPBACK_PEER,
    );
    expect(bareInbox.status).toBe(401);
    await expect(bareInbox.json()).resolves.toMatchObject({
      error: { code: 'authentication_required' },
    });

    const inbox = await harness.request(
      '/api/pairing/requests',
      { headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` } },
      LOOPBACK_PEER,
    );
    expect(inbox.status).toBe(200);

    const approval = await approve(harness, access, MASTER_CREDENTIAL);
    expect(approval.status).toBe(200);
    expect(await approval.json()).toMatchObject({ status: 'confirmed' });

    const exchange = await harness.request(
      '/.well-known/station/v1/pairing/exchange',
      harness.json({
        offerId: access.offerId,
        proof: access.proof,
        requestId: access.requestId,
      }),
      DEVICE_PEER,
    );
    expect(exchange.status).toBe(200);
    expect((await exchange.json()) as { device: PairedDevice }).toMatchObject({
      device: { name: 'Casey phone', scope: DEFAULT_GRANT_PAIRING_SCOPE },
    });
  });

  test('a device that asks for the standard grant is paired with it, never access:manage', async () => {
    const harness = createHarness();
    const access = await accessRequest(
      harness,
      DEVICE_PEER,
      'Casey phone',
      {},
      // Literal, not read from the presets under test.
      { scope: 'orchestration:read orchestration:operate terminal:operate' },
    );
    expect((await approve(harness, access, MASTER_CREDENTIAL)).status).toBe(
      200,
    );
    const exchange = await harness.request(
      '/.well-known/station/v1/pairing/exchange',
      harness.json({
        offerId: access.offerId,
        proof: access.proof,
        requestId: access.requestId,
      }),
      DEVICE_PEER,
    );
    expect(exchange.status).toBe(200);
    const { device } = (await exchange.json()) as { device: PairedDevice };
    expect(device.scope).toBe(
      'orchestration:read orchestration:operate terminal:operate',
    );
    expect(device.scope).not.toContain('access:manage');
  });

  test('a device asks for one base plus requestable extras, never access:manage, and never beside a delegation', async () => {
    const harness = createHarness();
    const refused = async (body: Record<string, unknown>) => {
      const response = await harness.request(
        '/.well-known/station/v1/pairing/access-request',
        {
          ...harness.json({
            showsMatchNumber: true,
            deviceName: 'Casey phone',
            ...body,
          }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://station.example.test',
          },
        },
        nextLoopbackPeer(),
      );
      return response.status;
    };
    // The default grant itself, an extra with no base, a grant only the
    // operator adds later, a malformed value, and a narrower preset named on
    // a delegation are each refused, never stored.
    expect(await refused({ scope: DEFAULT_GRANT_PAIRING_SCOPE })).toBe(400);
    expect(await refused({ scope: 'approval:full-access' })).toBe(400);
    expect(await refused({ scope: 'orchestration:read access:approve' })).toBe(
      400,
    );
    expect(await refused({ scope: 7 })).toBe(400);
    expect(
      await refused({ kind: 'delegation', scope: 'orchestration:read' }),
    ).toBe(400);
    expect(harness.pairing.listRequests()).toEqual([]);
  });

  test('the access request and a refused approval name the operator CLI on this host', async () => {
    const harness = createHarness({
      operatorCli: 'npx @kontourai/station-cli@nightly',
      approvalStillCurrent: false,
    });
    const access = await accessRequest(harness, DEVICE_PEER, 'Casey phone');
    expect(access.operatorCli).toBe('npx @kontourai/station-cli@nightly');

    const refusedApproval = await approve(harness, access, MASTER_CREDENTIAL);
    expect(refusedApproval.status).toBe(403);
    expect(await refusedApproval.json()).toEqual({
      error: 'approval_requires_operator',
      operatorCli: 'npx @kontourai/station-cli@nightly',
    });
  });

  test('a Station given no operator CLI names station', async () => {
    const access = await accessRequest(
      createHarness(),
      DEVICE_PEER,
      'Casey phone',
    );
    expect(access.operatorCli).toBe('station');
  });

  test('a bearer creates an offer and approves a scanned pairing-code request', async () => {
    const harness = createHarness();
    const offerResponse = await harness.request(
      '/api/pairing/offers',
      harness.json(
        {
          endpoint: 'https://station.example.test',
          scope: 'orchestration:read orchestration:operate',
        },
        MASTER_CREDENTIAL,
      ),
      LOOPBACK_PEER,
    );
    expect(offerResponse.status).toBe(201);
    const offer = (await offerResponse.json()) as DevicePairingOffer;

    const requestResponse = await harness.request(
      '/.well-known/station/v1/pairing/request',
      harness.json({
        deviceName: 'Scanned phone',
        showsMatchNumber: true,
        offerId: offer.offerId,
        proof: offer.challenge,
      }),
      DEVICE_PEER,
    );
    expect(requestResponse.status).toBe(202);
    const pending =
      (await requestResponse.json()) as DevicePairingCodeRequestResponse;

    expect((await approve(harness, pending, MASTER_CREDENTIAL)).status).toBe(
      200,
    );
  });

  test('a bare loopback caller cannot create an offer to recombine into authority', async () => {
    const harness = createHarness();
    const offerResponse = await harness.request(
      '/api/pairing/offers',
      harness.json({ endpoint: 'https://station.example.test' }),
      LOOPBACK_PEER,
    );
    expect(offerResponse.status).toBe(401);
    await expect(offerResponse.json()).resolves.toMatchObject({
      error: { code: 'authentication_required' },
    });
  });

  test('a request dialled to one of this host own addresses still needs a bearer to approve', async () => {
    const harness = createHarness();
    const own = hostOwnAddress();
    // Every machine that runs this suite has at least one non-internal IPv4
    // address; without one there is nothing to assert and a silent skip would
    // read as coverage.
    expect(own).toBeDefined();
    // The self-dial: a process on this host reaching Station at the host's own
    // LAN address. The kernel gives the server that same address as the peer,
    // so "not loopback" is true and proves nothing — which is exactly the
    // conversion this closes.
    const access = await accessRequest(harness, own as string, 'Self dial');

    const approval = await approve(harness, access);
    expect(approval.status).toBe(401);
    await expect(approval.json()).resolves.toMatchObject({
      error: { code: 'authentication_required' },
    });
  });

  test('an unreadable requester peer does not waive the bearer requirement to approve', async () => {
    const harness = createHarness();
    // The route must classify the requester from the RAW address, not from the
    // rate-limiter's `'absent'` sentinel string — that string is not loopback,
    // so classifying it would quietly make an unreadable peer approvable.
    const response = await harness.requestWithoutPeer(
      '/.well-known/station/v1/pairing/access-request',
      {
        ...harness.json({
          showsMatchNumber: true,
          deviceName: 'Peerless probe',
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://station.example.test',
        },
      },
    );
    expect(response.status).toBe(202);
    const access = (await response.json()) as {
      requestId: string;
      matchNumber: string;
    };

    const approval = await approve(harness, access);
    expect(approval.status).toBe(401);
    await expect(approval.json()).resolves.toMatchObject({
      error: { code: 'authentication_required' },
    });
  });

  describe('approval attribution after runtime authentication (station#1490)', () => {
    test('refuses bare loopback approval before recording a verified approval', async () => {
      const harness = createHarness();
      const addSpy = vi.spyOn(devicePairingRequests, 'add');
      const access = await accessRequest(harness, DEVICE_PEER, 'Casey phone');

      const bareApproval = await approve(harness, access);
      expect(bareApproval.status).toBe(401);
      await expect(bareApproval.json()).resolves.toMatchObject({
        error: { code: 'authentication_required' },
      });
      expect(harness.auditRecords).toEqual([]);

      expect((await approve(harness, access, MASTER_CREDENTIAL)).status).toBe(
        200,
      );

      // The event log is reserved for anomalous unauthenticated approvals;
      // a verified bearer approval is accounted for by the privacy-safe
      // metric below without producing that residue record.
      expect(harness.auditRecords).toEqual([]);
      expect(addSpy).toHaveBeenCalledWith(1, {
        source: 'same-origin',
        outcome: 'approved',
        approver: 'presented-credential',
      });
      // No device name, no id, no address — the counter's privacy rule.
      for (const [, attributes] of addSpy.mock.calls) {
        expect(Object.keys(attributes ?? {}).sort()).not.toContain(
          'deviceName',
        );
      }
      addSpy.mockRestore();
    });

    test('records a bearer approval without retaining a caller identity in telemetry', async () => {
      const harness = createHarness();
      const addSpy = vi.spyOn(devicePairingRequests, 'add');
      const access = await accessRequest(harness, DEVICE_PEER, 'Casey phone');

      expect((await approve(harness, access, MASTER_CREDENTIAL)).status).toBe(
        200,
      );

      // The approved metric records the credential class, never a device name
      // or secret, so it remains attribution without disclosure.
      expect(harness.auditRecords).toEqual([]);
      expect(addSpy).toHaveBeenCalledWith(1, {
        source: 'same-origin',
        outcome: 'approved',
        approver: 'presented-credential',
      });
      addSpy.mockRestore();
    });

    test('does not record a loopback access request as an approval', async () => {
      const harness = createHarness();
      const access = await accessRequest(
        harness,
        nextLoopbackPeer(),
        'Tunnel probe',
      );

      expect(access.bootstrap).toBeUndefined();
      expect(harness.auditRecords).toEqual([]);
    });
  });

  describe('behind Tailscale Serve', () => {
    // Serve terminates the tailnet connection on this host and re-dials the UI
    // port from loopback, which `trustedTailscaleIdentity` requires. So the
    // attested peer for a Serve request is always 127.0.0.1, and judging it by
    // address alone refused exactly the requests carrying the strongest
    // provenance Station has (archive#1490 delta review H2).
    const serveIdentity = (login = 'casey@example.test') =>
      Buffer.from(
        JSON.stringify({ provider: 'tailscale-serve', login }),
      ).toString('base64url');

    test('preserves a server-verified tailnet identity and requires a bearer to approve it', async () => {
      const harness = createHarness();
      const access = await accessRequest(
        harness,
        nextLoopbackPeer(),
        'Phone over Serve',
        {
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_INGRESS_IDENTITY_HEADER]: serveIdentity(),
          // What the proxy would truthfully attest for a Serve request.
          [INTERNAL_PROXY_PEER_HEADER]: LOOPBACK_PEER,
        },
      );

      const bareInbox = await harness.request(
        '/api/pairing/requests',
        {},
        LOOPBACK_PEER,
      );
      expect(bareInbox.status).toBe(401);
      await expect(bareInbox.json()).resolves.toMatchObject({
        error: { code: 'authentication_required' },
      });

      const inbox = await harness.request(
        '/api/pairing/requests',
        { headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` } },
        LOOPBACK_PEER,
      );
      expect(await inbox.json()).toMatchObject({
        requests: [
          expect.objectContaining({
            requestId: access.requestId,
            source: 'tailnet',
            requester: expect.objectContaining({
              provider: 'tailscale-serve',
              login: 'casey@example.test',
            }),
          }),
        ],
      });

      const approval = await approve(harness, access, MASTER_CREDENTIAL);
      expect(approval.status).toBe(200);
      expect(await approval.json()).toMatchObject({ status: 'confirmed' });
    });

    test('refuses an identity claim that is not backed by the internal token', async () => {
      const harness = createHarness();
      // Without the token the identity is just a header anyone on the floor
      // can type, and the request remains pending for explicit approval.
      const access = await accessRequest(
        harness,
        nextLoopbackPeer(),
        'Forged Serve claim',
        {
          [INTERNAL_INGRESS_IDENTITY_HEADER]: serveIdentity('attacker@x.test'),
        },
      );

      expect(access.bootstrap).toBeUndefined();
      expect(access.credential).toBeUndefined();
    });
  });

  describe('launcher UI bootstrap capability (station#2093)', () => {
    test('two Stations on one browser host keep independent sessions and revoking one leaves the other usable', async () => {
      const first = createHarness({
        uiBootstrapToken: 'first-launcher-token',
        environmentId: 'station-first',
      });
      const second = createHarness({
        uiBootstrapToken: 'second-launcher-token',
        environmentId: 'station-second',
      });
      const jar = new Map<string, string>();
      for (const [harness, token] of [
        [first, 'first-launcher-token'],
        [second, 'second-launcher-token'],
      ] as const) {
        const response = await harness.request(
          PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: 'https://station.example.test',
            },
            body: JSON.stringify({ token }),
          },
        );
        expect(response.status).toBe(200);
        const cookie = response.headers.get('set-cookie')!.split(';')[0]!;
        const separator = cookie.indexOf('=');
        jar.set(cookie.slice(0, separator), cookie.slice(separator + 1));
      }
      const cookie = [...jar]
        .map(([name, value]) => `${name}=${value}`)
        .join('; ');
      expect(
        (await first.request('/api/projects', { headers: { Cookie: cookie } }))
          .status,
      ).toBe(200);
      expect(
        (await second.request('/api/projects', { headers: { Cookie: cookie } }))
          .status,
      ).toBe(200);
      const firstCredential = [...jar.values()].find((candidate) =>
        first.pairing.identifyDevice(candidate),
      );
      expect(firstCredential).toBeDefined();
      expect(
        (
          await first.request('/api/projects', {
            headers: { Cookie: `${cookie}; station-device=${firstCredential}` },
          })
        ).status,
      ).toBe(401);
      const [device] = first.pairing.listDevices();
      expect(device).toBeDefined();
      first.pairing.revokeDevice(device!.id, 'operator-credential');
      expect(
        (await first.request('/api/projects', { headers: { Cookie: cookie } }))
          .status,
      ).toBe(401);
      expect(
        (await second.request('/api/projects', { headers: { Cookie: cookie } }))
          .status,
      ).toBe(200);
    });

    test('exchanges an explicit one-time capability for an HttpOnly browser session without trusting proxy position', async () => {
      // The proxy hop here attests an OFF-BOX client (archive#3876): the
      // browser is a phone on the UI port, so the session it mints is a
      // paired device however trusted the hop itself is.

      const bootstrapToken = 'launcher-ui-bootstrap-token';
      const harness = createHarness({ uiBootstrapToken: bootstrapToken });
      const bootstrap = await harness.request(
        PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://station.example.test',
            [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
            [INTERNAL_PROXY_CALLER_HEADER]: 'remote',
            [INTERNAL_PROXY_PEER_HEADER]: DEVICE_PEER,
          },
          body: JSON.stringify({ token: bootstrapToken }),
        },
        nextLoopbackPeer(),
      );

      expect(bootstrap.status).toBe(200);
      expect(bootstrap.headers.get('set-cookie')).toContain('HttpOnly');
      await expect(bootstrap.json()).resolves.toMatchObject({
        environmentId: ENVIRONMENT_ID,
        delivery: 'browser-cookie',
      });
      const proxiedCredential =
        /(?:__Host-)?station-device(?:-[a-f0-9]{16})?=([^;]+)/.exec(
          bootstrap.headers.get('set-cookie') ?? '',
        )?.[1];
      expect(proxiedCredential).toEqual(expect.any(String));
      expect(
        harness.pairing.credentialLocality(proxiedCredential as string),
        'a bootstrap the proxy attested for an OFF-BOX client recorded home-possession locality',
      ).toBeUndefined();
      expect(harness.auditRecords).toEqual([
        expect.objectContaining({ approver: 'ui-bootstrap' }),
      ]);

      const replay = await harness.request(
        PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://station.example.test',
          },
          body: JSON.stringify({ token: bootstrapToken }),
        },
      );
      expect(replay.status).toBe(403);
      await expect(replay.json()).resolves.toEqual({
        error: 'ui_bootstrap_forbidden',
      });
    });

    /**
     * archive#3876 — the OPERATOR'S OWN JOURNEY. `station start` prints
     * `http://127.0.0.1:<uiPort>/#station-ui-bootstrap=…`, so the ordinary way
     * an operator reaches their own Station is through the UI proxy, not the
     * server socket. Before this, that browser minted a session with no
     * `home-possession` stamp, and every surface reading that one locality
     * fact — D6's log redaction, archive#3843's presentation — treated the person
     * sitting at the machine as a remote control for it.
     *
     * The four cases below are the whole derivation. Each removes exactly one
     * of the three attested facts and must fall back to `paired`; only the
     * first, which has all three, is the local operator.
     */
    const uiBootstrapThroughProxy = async (
      harness: ReturnType<typeof createHarness>,
      bootstrapToken: string,
      headers: Record<string, string>,
      directPeer = nextLoopbackPeer(),
    ) => {
      const response = await harness.request(
        PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://station.example.test',
            ...headers,
          },
          body: JSON.stringify({ token: bootstrapToken }),
        },
        directPeer,
      );
      expect(response.status).toBe(200);
      const credential =
        /(?:__Host-)?station-device(?:-[a-f0-9]{16})?=([^;]+)/.exec(
          response.headers.get('set-cookie') ?? '',
        )?.[1];
      expect(credential).toEqual(expect.any(String));
      return harness.pairing.credentialLocality(credential as string);
    };

    /** What Station's own UI proxy puts on the hop it opens for a browser. */
    const attestedUiProxyHop = (
      clientPeer: string,
      browserHost: string,
      token = getInternalApiToken(),
    ) => ({
      [INTERNAL_API_TOKEN_HEADER]: token,
      // The proxy's own marker is ALWAYS `remote` (it never speaks for its
      // client's authority); the attested address and browser host are what
      // the derivation reads.
      [INTERNAL_PROXY_CALLER_HEADER]: 'remote',
      [INTERNAL_PROXY_PEER_HEADER]: clientPeer,
      [INTERNAL_PROXY_FORWARDED_HOST_HEADER]: browserHost,
    });

    test('the printed URL, opened through the UI proxy, records home-possession locality', async () => {
      const bootstrapToken = 'printed-url-bootstrap-token';
      const harness = createHarness({ uiBootstrapToken: bootstrapToken });
      const locality = await uiBootstrapThroughProxy(
        harness,
        bootstrapToken,
        attestedUiProxyHop('127.0.0.1', '127.0.0.1:5274'),
      );
      expect(
        locality,
        'the operator opening the URL `station start` printed is still classified as a paired device',
      ).toBe('home-possession');
    });

    test('a Tailscale Serve hop stays paired even though Serve re-dials from loopback', async () => {
      const bootstrapToken = 'serve-hop-bootstrap-token';
      const harness = createHarness({ uiBootstrapToken: bootstrapToken });
      const locality = await uiBootstrapThroughProxy(harness, bootstrapToken, {
        ...attestedUiProxyHop('127.0.0.1', '127.0.0.1:5274'),
        [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
          JSON.stringify({
            provider: 'tailscale-serve',
            login: 'operator@example.test',
          }),
        ).toString('base64url'),
      });
      expect(
        locality,
        'a phone reaching the proxy over the tailnet minted home possession',
      ).toBeUndefined();
    });

    test('a browser that addressed a NON-loopback authority stays paired', async () => {
      // The tailnet case Station was not configured to identify: with no
      // `STATION_TRUSTED_TAILSCALE_SERVE_ORIGIN` the proxy mints no ingress
      // identity, and Serve's own re-dial IS loopback. What Serve preserves is
      // the browser's `Host`, which names the tailnet, not this machine.
      const bootstrapToken = 'tailnet-host-bootstrap-token';
      const harness = createHarness({ uiBootstrapToken: bootstrapToken });
      const locality = await uiBootstrapThroughProxy(
        harness,
        bootstrapToken,
        attestedUiProxyHop('127.0.0.1', 'kontour.example.ts.net'),
      );
      expect(
        locality,
        'a browser that never addressed this machine minted home possession',
      ).toBeUndefined();
    });

    test('a forged proxy attestation stays paired — it is the token, not the header', async () => {
      const bootstrapToken = 'forged-attestation-bootstrap-token';
      // (1) An untrusted token from a loopback socket. Accepting the address
      // header on its own would let anything that can reach this port claim
      // the proxy's authority (archive#3693's rule).
      const wrongToken = createHarness({ uiBootstrapToken: bootstrapToken });
      expect(
        await uiBootstrapThroughProxy(
          wrongToken,
          bootstrapToken,
          attestedUiProxyHop('127.0.0.1', '127.0.0.1:5274', 'not-the-token'),
        ),
        'a forged proxy attestation minted home possession — the header was believed without the per-boot token',
      ).toBeUndefined();

      // (2) The same forged headers from an OFF-BOX socket, which is where a
      // caller that is not this machine's proxy actually sits.
      const offBox = createHarness({ uiBootstrapToken: bootstrapToken });
      expect(
        await uiBootstrapThroughProxy(
          offBox,
          bootstrapToken,
          attestedUiProxyHop('127.0.0.1', '127.0.0.1:5274', 'not-the-token'),
          DEVICE_PEER,
        ),
        'an off-box caller spelling the proxy headers minted home possession',
      ).toBeUndefined();
    });

    test('a direct-loopback bootstrap without proxy attestation records home-possession locality', async () => {
      const bootstrapToken = 'direct-loopback-bootstrap-token';
      const harness = createHarness({ uiBootstrapToken: bootstrapToken });
      const bootstrap = await harness.request(
        PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://station.example.test',
          },
          body: JSON.stringify({ token: bootstrapToken }),
        },
        nextLoopbackPeer(),
      );

      expect(bootstrap.status).toBe(200);
      expect(harness.auditRecords).toEqual([
        {
          event: 'station.pairing.approved',
          approver: 'ui-bootstrap',
          source: 'same-origin',
          timestamp: expect.any(Number),
        },
      ]);
      const credential =
        /(?:__Host-)?station-device(?:-[a-f0-9]{16})?=([^;]+)/.exec(
          bootstrap.headers.get('set-cookie') ?? '',
        )?.[1];
      expect(credential).toEqual(expect.any(String));
      expect(harness.pairing.credentialLocality(credential as string)).toBe(
        'home-possession',
      );
      // archive#3677 PR 3: the discriminating stamp — this credential lives
      // in host-browser JS, so its mint kind must read `ui-bootstrap`,
      // which the native consent broker refuses.
      expect(harness.pairing.credentialMintKind(credential as string)).toBe(
        'ui-bootstrap',
      );
    });

    test('refuses a missing or wrong capability without minting a session', async () => {
      const harness = createHarness({ uiBootstrapToken: 'correct-token' });
      for (const token of ['', 'wrong-token']) {
        const response = await harness.request(
          PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: 'https://station.example.test',
            },
            body: JSON.stringify({ token }),
          },
        );
        expect(response.status).toBe(403);
        expect(response.headers.get('set-cookie')).toBeNull();
      }
    });

    test('refuses a valid capability from an untrusted browser origin', async () => {
      const bootstrapToken = 'origin-bound-bootstrap-token';
      const harness = createHarness({ uiBootstrapToken: bootstrapToken });

      const response = await harness.request(
        PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://attacker.example.test',
          },
          body: JSON.stringify({ token: bootstrapToken }),
        },
      );

      expect(response.status).toBe(403);
      expect(response.headers.get('set-cookie')).toBeNull();
    });

    test('reuses a preserved HttpOnly session for repeated launcher links without issuing another credential', async () => {
      const bootstrapToken = 'preserved-session-bootstrap-token';
      const harness = createHarness({ uiBootstrapToken: bootstrapToken });
      const request = (cookie?: string) =>
        harness.request(PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://station.example.test',
            ...(cookie ? { Cookie: cookie } : {}),
          },
          body: JSON.stringify({ token: bootstrapToken }),
        });

      const first = await request();
      expect(first.status).toBe(200);
      const firstBody = (await first.json()) as { device: PairedDevice };
      const setCookie = first.headers.get('set-cookie');
      expect(setCookie).toContain('HttpOnly');
      const sessionCookie = setCookie?.split(';', 1)[0];
      expect(sessionCookie).toEqual(expect.any(String));

      const repeated = await request(sessionCookie);
      expect(repeated.status).toBe(200);
      expect(repeated.headers.get('set-cookie')).toBeNull();
      await expect(repeated.json()).resolves.toMatchObject({
        device: { id: firstBody.device.id },
        delivery: 'browser-cookie',
      });
      expect(
        harness.pairing
          .listDevices()
          .filter((device) => device.revokedAt === null),
      ).toEqual([expect.objectContaining({ id: firstBody.device.id })]);
    });

    test('keeps a launcher capability usable after quota refusal instead of spending it before issuance', async () => {
      const bootstrapToken = 'quota-retry-bootstrap-token';
      const harness = createHarness({
        uiBootstrapToken: bootstrapToken,
        maxActiveCredentialsWithoutVerifiedIdentity: 1,
        // The pre-existing paired device retains its used offer in this
        // in-memory service; two slots leave exactly one slot for bootstrap.
        maxActiveOffers: 2,
      });
      const existing = await pairDevice(
        harness,
        'Existing identityless device',
      );
      const request = () =>
        harness.request(PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://station.example.test',
          },
          body: JSON.stringify({ token: bootstrapToken }),
        });

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const blocked = await request();
        expect(blocked.status).toBe(400);
        await expect(blocked.json()).resolves.toEqual({
          error: 'unattributed_credential_quota_reached',
        });
      }
      expect(harness.auditRecords).toEqual([]);

      harness.pairing.revokeDevice(existing.device.id, 'operator-credential');
      // With only one bootstrap slot, this immediately proves all failed offers
      // were cancelled/pruned rather than retained until their TTL expires.
      const retry = await request();
      expect(retry.status).toBe(200);
      expect(retry.headers.get('set-cookie')).toContain('HttpOnly');
      expect(
        harness.pairing
          .listDevices()
          .filter((device) => device.revokedAt === null),
      ).toHaveLength(1);
    });

    test('issues at most one session when concurrent callers replay one capability', async () => {
      const bootstrapToken = 'concurrent-bootstrap-token';
      const harness = createHarness({ uiBootstrapToken: bootstrapToken });
      const request = () =>
        harness.request(PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://station.example.test',
          },
          body: JSON.stringify({ token: bootstrapToken }),
        });

      const responses = await Promise.all([request(), request()]);

      expect(responses.map((response) => response.status).sort()).toEqual([
        200, 403,
      ]);
      expect(
        responses.filter((response) => response.headers.has('set-cookie')),
      ).toHaveLength(1);
    });
  });

  describe('behind tailscale serve pointed straight at this server', () => {
    // A channel app (stable/beta/nightly) embeds its server with no UI proxy
    // in front, so nothing attests the hop and the previous rule left the
    // endpoint as `http://<node>.ts.net` — which createOffer rejects. That is
    // why those apps could not pair over the tailnet at all (archive#3645).
    const TAILNET_URL =
      'http://station.example.ts.net/.well-known/station/v1/pairing/access-request';

    const directRequest = (
      harness: ReturnType<typeof createHarness>,
      url = TAILNET_URL,
    ) =>
      harness.request(
        url,
        {
          ...harness.json({
            showsMatchNumber: true,
            deviceName: 'Channel app phone',
          }),
          headers: {
            'content-type': 'application/json',
            // What the Android shell actually sends: its own packaged origin,
            // not a Station host. That is the caller this topology exists for.
            origin: 'http://tauri.localhost',
          },
        },
        nextLoopbackPeer(),
      );

    test('records the resolved public origin when Host is our own ingress', async () => {
      const harness = createHarness({
        resolvePublicIngressOrigin: async () => [
          'https://station.example.ts.net',
        ],
      });
      const recorded = vi.spyOn(harness.pairing, 'requestAccess');

      const response = await directRequest(harness);

      expect(response.status).toBe(202);
      expect(recorded.mock.calls[0]?.[0]).toMatchObject({
        endpoint: 'https://station.example.ts.net',
      });
    });

    test('ignores the resolved origin when Host is not the one serve published', async () => {
      // The daemon says we are served at `kontour...`; a request claiming some
      // other authority has not proven it came through that ingress, so the
      // previous behaviour stands rather than us advertising an address this
      // request never used.
      const harness = createHarness({
        resolvePublicIngressOrigin: async () => [
          'https://station.example.ts.net',
        ],
      });
      const recorded = vi.spyOn(harness.pairing, 'requestAccess');

      await directRequest(
        harness,
        'http://other-node.example.ts.net/.well-known/station/v1/pairing/access-request',
      );

      expect(recorded.mock.calls[0]?.[0]).toMatchObject({
        endpoint: 'http://other-node.example.ts.net',
      });
    });

    test('a ported Host matches a ported origin, and any port mismatch falls back', async () => {
      // The daemon preserves the listener port in the forwarded Host
      // (measured live: a serve listener on :9443 forwards
      // `Host: <node>:9443`), and the resolver renders non-default listeners
      // as `https://<host>:<port>`. Equality must therefore hold exactly
      // when the ports agree, and every disagreement — including an explicit
      // `:443` on the http-forwarded side, which URL keeps because 443 is
      // not http's default — must fall back rather than choose an endpoint
      // the request never arrived at.
      const cases: Array<{
        hostHeader: string;
        resolvedOrigins: readonly string[];
        used: boolean;
      }> = [
        {
          hostHeader: 'station.example.ts.net:8444',
          resolvedOrigins: ['https://station.example.ts.net:8444'],
          used: true,
        },
        {
          hostHeader: 'station.example.ts.net',
          resolvedOrigins: ['https://station.example.ts.net:8444'],
          used: false,
        },
        {
          hostHeader: 'station.example.ts.net:443',
          resolvedOrigins: ['https://station.example.ts.net'],
          used: false,
        },
      ];
      for (const { hostHeader, resolvedOrigins, used } of cases) {
        const harness = createHarness({
          resolvePublicIngressOrigin: async () => resolvedOrigins,
        });
        const recorded = vi.spyOn(harness.pairing, 'requestAccess');
        await directRequest(
          harness,
          `http://${hostHeader}/.well-known/station/v1/pairing/access-request`,
        );
        expect(recorded, hostHeader).toHaveBeenCalledTimes(1);
        expect(recorded.mock.calls[0]?.[0], hostHeader).toMatchObject({
          endpoint: used ? resolvedOrigins[0] : `http://${hostHeader}`,
        });
      }
    });

    test('selects the exact valid listener when two Serve origins share one server port', async () => {
      // Fault regression: the daemon publishes :3773 and :8444 as root
      // proxies to the same embedded server. Canonical sorting makes :3773
      // first, but this direct request arrived at :8444 and must preserve
      // that authority for the later credential exchange.
      const harness = createHarness({
        resolvePublicIngressOrigin: async () => [
          'https://station.example.ts.net:3773',
          'https://station.example.ts.net:8444',
        ],
      });
      const recorded = vi.spyOn(harness.pairing, 'requestAccess');

      const response = await directRequest(
        harness,
        'http://station.example.ts.net:8444/.well-known/station/v1/pairing/access-request',
      );

      expect(response.status).toBe(202);
      expect(recorded.mock.calls[0]?.[0]).toMatchObject({
        endpoint: 'https://station.example.ts.net:8444',
      });
    });

    test('an unresolvable origin through the Host branch falls back untouched', async () => {
      // The .ts.net suffix opens consultation, not selection: when the
      // daemon has no mapping for us, the endpoint must be exactly what the
      // pre-change behaviour produced.
      const harness = createHarness({
        resolvePublicIngressOrigin: async () => undefined,
      });
      const recorded = vi.spyOn(harness.pairing, 'requestAccess');
      await directRequest(harness);
      expect(recorded).toHaveBeenCalledTimes(1);
      expect(recorded.mock.calls[0]?.[0]).toMatchObject({
        endpoint: 'http://station.example.ts.net',
      });
    });

    test('does not consult the daemon for an ordinary loopback request', async () => {
      // A local browser pairing against 127.0.0.1 must not spawn the CLI.
      let consulted = 0;
      const harness = createHarness({
        resolvePublicIngressOrigin: async () => {
          consulted += 1;
          return ['https://station.example.ts.net'];
        },
      });
      const recorded = vi.spyOn(harness.pairing, 'requestAccess');

      await directRequest(
        harness,
        'http://localhost/.well-known/station/v1/pairing/access-request',
      );

      expect(consulted).toBe(0);
      expect(recorded.mock.calls[0]?.[0]).toMatchObject({
        endpoint: 'http://localhost',
      });
    });
  });

  describe('behind Station own loopback UI proxy', () => {
    // The proxy terminates the client connection and opens its own, so every
    // request behind it arrives from 127.0.0.1. Without the attested peer
    // address, a phone loading the UI from the UI port — the ordinary way a
    // phone reaches a Station — is indistinguishable from the operator's own
    // browser, and the guard would refuse the primary journey outright.
    const proxied = (peer: string, token = getInternalApiToken()) => ({
      [INTERNAL_API_TOKEN_HEADER]: token,
      [INTERNAL_PROXY_PEER_HEADER]: peer,
    });

    /** The proxy's own attestation that the hop came through Tailscale Serve. */
    const attestedIngress = (login = 'operator@example.test') => ({
      [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
        JSON.stringify({ provider: 'tailscale-serve', login }),
      ).toString('base64url'),
    });

    // archive#3379 follow-up. The endpoint recorded on the offer is the
    // address the device is later told to present its credential at, and the
    // request URL cannot supply it behind `tailscale serve`: TLS terminates in
    // the daemon, so the API sees plain http, and through this proxy it sees
    // `127.0.0.1` — an address no phone can reach. These pin the seam that
    // decides it, which the resolver's own unit tests cannot: a swapped
    // condition or dropped wiring would otherwise keep every other test green
    // while silently restoring the original defect.
    test('an attested proxy request records the resolved public origin', async () => {
      const harness = createHarness({
        resolvePublicIngressOrigin: async () => [
          'https://station.example.ts.net',
        ],
      });
      const recorded = vi.spyOn(harness.pairing, 'requestAccess');

      const response = await accessRequest(
        harness,
        nextLoopbackPeer(),
        'Proxied phone',
        { ...proxied(DEVICE_PEER), ...attestedIngress() },
      );

      expect(response.requestId).toBeTruthy();
      expect(recorded).toHaveBeenCalledTimes(1);
      expect(recorded.mock.calls[0]?.[0]).toMatchObject({
        endpoint: 'https://station.example.ts.net',
      });
    });

    test('uses the canonical daemon order for an attested proxy with multiple listeners', async () => {
      // The proxy rewrites Host to loopback, so there is no trustworthy
      // request authority left to distinguish its two daemon-validated
      // listeners. The resolver's canonical order is stable and cannot be
      // selected by a forwarded header or other client input.
      const harness = createHarness({
        resolvePublicIngressOrigin: async () => [
          'https://station.example.ts.net:3773',
          'https://station.example.ts.net:8444',
        ],
      });
      const recorded = vi.spyOn(harness.pairing, 'requestAccess');

      await accessRequest(harness, nextLoopbackPeer(), 'Proxied phone', {
        ...proxied(DEVICE_PEER),
        ...attestedIngress(),
      });

      expect(recorded.mock.calls[0]?.[0]).toMatchObject({
        endpoint: 'https://station.example.ts.net:3773',
      });
    });

    test('a resolver that cannot answer leaves the request-derived endpoint', async () => {
      // No Tailscale, no daemon, or no mapping for this Station: the previous
      // behaviour must survive untouched rather than the request failing.
      const harness = createHarness({
        resolvePublicIngressOrigin: async () => undefined,
      });
      const recorded = vi.spyOn(harness.pairing, 'requestAccess');

      await accessRequest(harness, nextLoopbackPeer(), 'Proxied phone', {
        ...proxied(DEVICE_PEER),
        ...attestedIngress(),
      });

      expect(recorded).toHaveBeenCalledTimes(1);
      expect(recorded.mock.calls[0]?.[0]).not.toMatchObject({
        endpoint: 'https://station.example.ts.net',
      });
    });

    test('an access-request minted through the UI proxy does not record home-possession locality', async () => {
      const harness = createHarness();
      const access = await accessRequest(
        harness,
        nextLoopbackPeer(),
        'Proxied phone',
        proxied(DEVICE_PEER),
      );
      expect((await approve(harness, access, MASTER_CREDENTIAL)).status).toBe(
        200,
      );
      const exchange = await harness.request(
        '/.well-known/station/v1/pairing/exchange',
        harness.json({
          offerId: access.offerId,
          proof: access.proof,
          requestId: access.requestId,
        }),
        DEVICE_PEER,
      );
      expect(exchange.status).toBe(200);
      const minted = (await exchange.json()) as { credential: string };
      expect(
        harness.pairing.credentialLocality(minted.credential),
        'same-origin credential minted via access-request through the proxy recorded home-possession locality',
      ).toBeUndefined();
    });

    test('an off-box proxy observation still requires a bearer to approve', async () => {
      const harness = createHarness();
      const access = await accessRequest(
        harness,
        nextLoopbackPeer(),
        'Proxied phone',
        proxied(DEVICE_PEER),
      );

      const bareApproval = await approve(harness, access);
      expect(bareApproval.status).toBe(401);
      await expect(bareApproval.json()).resolves.toMatchObject({
        error: { code: 'authentication_required' },
      });
      expect((await approve(harness, access, MASTER_CREDENTIAL)).status).toBe(
        200,
      );
    });

    test('a proxy-attested loopback client stays pending without explicit operator authority', async () => {
      const harness = createHarness();
      const access = await accessRequest(
        harness,
        nextLoopbackPeer(),
        'Proxied local browser',
        proxied(LOOPBACK_PEER),
      );

      // Proxy attestation distinguishes the network peer but never grants an
      // approval authority. This remains pending like every public request.
      expect(access.bootstrap).toBeUndefined();
      expect(access.credential).toBeUndefined();
      expect(access.requestId).toEqual(expect.any(String));
    });

    test('a proxy-attested own-address client stays pending without explicit operator authority', async () => {
      const harness = createHarness();
      const own = hostOwnAddress();
      expect(own).toBeDefined();
      const access = await accessRequest(
        harness,
        nextLoopbackPeer(),
        'Proxied self dial',
        proxied(own as string),
      );

      // An attested own address is network evidence, not operator authority.
      expect(access.bootstrap).toBeUndefined();
      expect(access.credential).toBeUndefined();
      expect(access.requestId).toEqual(expect.any(String));
    });

    test('an attested peer address does not turn a bare non-loopback caller into an approver', async () => {
      const harness = createHarness();
      const own = hostOwnAddress();
      expect(own).toBeDefined();
      // The stated anchor of the whole attestation argument is that only a
      // process on this host can be the proxy. A caller reaching the API
      // directly from a non-loopback address is not that process, so its
      // attested claim must be ignored even holding a valid token — otherwise
      // a leaked token turns any network position into an asserted one
      // (archive#1490 delta review L1).
      const access = await accessRequest(
        harness,
        own as string,
        'Off-path token holder',
        {
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_PROXY_PEER_HEADER]: DEVICE_PEER,
        },
      );

      const approval = await approve(harness, access);
      expect(approval.status).toBe(401);
      await expect(approval.json()).resolves.toMatchObject({
        error: { code: 'authentication_required' },
      });
    });

    test('a request carrying an internal-token header — even invalid — stays pending', async () => {
      const harness = createHarness();
      // Internal proxy headers do not elevate a public access request.
      const access = await accessRequest(
        harness,
        nextLoopbackPeer(),
        'Forged proxy claim',
        proxied(DEVICE_PEER, 'not-the-internal-token'),
      );

      expect(access.bootstrap).toBeUndefined();
      expect(access.credential).toBeUndefined();
      expect(access.requestId).toEqual(expect.any(String));
    });

    test('ignores an attested peer address with no token at all', async () => {
      const harness = createHarness();
      const access = await accessRequest(
        harness,
        nextLoopbackPeer(),
        'No token',
        {
          [INTERNAL_PROXY_PEER_HEADER]: DEVICE_PEER,
        },
      );

      expect(access.bootstrap).toBeUndefined();
      expect(access.credential).toBeUndefined();
    });
  });
});

describe('explicit person-binding approval', () => {
  test.each([undefined, ''])(
    'bodyless approval requires the number with an absent or empty HTTP stream: %j',
    async (body) => {
      const h = createHarness();
      const offer = h.pairing.createOffer({
        endpoint: 'https://station.example.test',
      });
      const pending = h.pairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Simulator',
        requesterPosition: 'off-box',
        source: 'pairing-code',
      });
      const response = await h.request(
        `/api/pairing/requests/${pending.requestId}/confirm`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${MASTER_CREDENTIAL}`,
            'Content-Length': '0',
          },
          body,
        },
      );
      expect(response.status, await response.text()).toBe(400);
      expect(h.pairing.listRequests()[0]?.status).toBe('pending');
      expect(() =>
        h.pairing.exchange({
          offerId: offer.offerId,
          proof: offer.challenge,
          requestId: pending.requestId,
        }),
      ).toThrow('request_not_confirmed');
    },
  );

  test('an empty streamed approval still rechecks authority before committing', async () => {
    const h = createHarness({ approvalStillCurrent: false });
    const offer = h.pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    const pending = h.pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Simulator',
      requesterPosition: 'off-box',
      source: 'pairing-code',
    });
    const response = await h.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${MASTER_CREDENTIAL}`,
          'Content-Length': '0',
        },
        body: '',
      },
    );
    expect(response.status).toBe(403);
    expect(h.pairing.listRequests()[0]?.status).toBe('pending');
  });

  test('accepts only the explicit boolean and derives the subject from verified request provenance', async () => {
    const h = createHarness();
    const offer = h.pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    const pending = h.pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Collaborator phone',
      requesterPosition: 'off-box',
      source: 'tailnet',
      requester: {
        provider: 'tailscale-serve',
        login: 'collaborator@example.test',
      },
    });
    const path = `/api/pairing/requests/${pending.requestId}/confirm`;
    for (const body of [
      { bindVerifiedIdentity: 'true' },
      { bindVerifiedIdentity: true, subject: 'attacker@example.test' },
    ]) {
      const response = await h.request(path, h.json(body, MASTER_CREDENTIAL));
      expect(response.status).toBe(400);
      expect(h.pairing.listRequests()[0]?.status).toBe('pending');
    }
    const response = await h.request(
      path,
      h.json(
        { bindVerifiedIdentity: true, matchNumber: pending.matchNumber },
        MASTER_CREDENTIAL,
      ),
    );
    expect(response.status, await response.text()).toBe(200);
    const result = h.pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    });
    expect(result.device.principalBinding).toMatchObject({
      subject: 'collaborator@example.test',
      approvedBy: 'human:local:operator',
    });
  });

  test('cannot bind an identityless pairing-code request or enable shared-home hosted binding', async () => {
    const h = createHarness();
    const offer = h.pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    const pending = h.pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Unknown phone',
      requesterPosition: 'off-box',
      source: 'pairing-code',
    });
    const path = `/api/pairing/requests/${pending.requestId}/confirm`;
    expect(
      (
        await h.request(
          path,
          h.json(
            { bindVerifiedIdentity: true, matchNumber: pending.matchNumber },
            MASTER_CREDENTIAL,
          ),
        )
      ).status,
    ).toBe(400);
    const prior = process.env.STATION_HOSTED_TENANT_REGISTRY_FILE;
    process.env.STATION_HOSTED_TENANT_REGISTRY_FILE =
      '/unconfigured-tenant-registry';
    try {
      expect(
        (
          await h.request(
            path,
            h.json(
              { bindVerifiedIdentity: true, matchNumber: pending.matchNumber },
              MASTER_CREDENTIAL,
            ),
          )
        ).status,
      ).toBe(409);
    } finally {
      if (prior === undefined)
        delete process.env.STATION_HOSTED_TENANT_REGISTRY_FILE;
      else process.env.STATION_HOSTED_TENANT_REGISTRY_FILE = prior;
    }
    expect(h.pairing.listRequests()[0]?.status).toBe('pending');
    expect(
      (
        await h.request(
          path,
          h.json({ matchNumber: pending.matchNumber }, MASTER_CREDENTIAL),
        )
      ).status,
    ).toBe(200);
    expect(
      h.pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
      }).device.principalBinding,
    ).toBeUndefined();
  });
});

test.each([{}, { bindVerifiedIdentity: true }])(
  'approval rechecks live authority after reading its body: %j',
  async (body) => {
    const h = createHarness({ approvalStillCurrent: false });
    const offer = h.pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    const pending = h.pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Collaborator device',
      requesterPosition: 'off-box',
      source: 'tailnet',
      requester: {
        provider: 'tailscale-serve',
        login: 'collaborator@example.test',
      },
    });
    const response = await h.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      h.json({ ...body, matchNumber: pending.matchNumber }, MASTER_CREDENTIAL),
    );
    expect(response.status).toBe(403);
    expect(h.pairing.listRequests()[0]?.status).toBe('pending');
    expect(() =>
      h.pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
      }),
    ).toThrow('request_not_confirmed');
  },
);

describe('operator passkey host routes in the runtime auth boundary (#3257)', () => {
  function passkeyHarness(devicesReachPairingRoutes = false) {
    // In memory: this test is about the auth boundary, not the file.
    const registry = new OperatorPasskeyRegistry(new DatabaseSync(':memory:'));
    const service = new OperatorPasskeyEnrollmentService({
      registry,
      origin: 'https://station.example.ts.net',
    });
    return {
      registry,
      service,
      harness: createHarness({
        operatorPasskeys: service,
        devicesReachPairingRoutes,
      }),
    };
  }

  test('the operator credential reaches them; a paired device and an anonymous caller do not', async () => {
    const { registry, service, harness } = passkeyHarness();
    try {
      const { code } = service.createRequest({
        requester: {
          kind: 'paired-device',
          deviceId: 'test-device',
          pairedAt: null,
          scope: '',
        },
        credential: 'browser',
        deviceLabel: 'Phone browser',
      });
      const paired = await pairDevice(harness, 'Phone');

      const operator = await harness.request('/api/pairing/operator-passkeys', {
        headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
      });
      expect(operator.status).toBe(200);
      expect(
        ((await operator.json()) as { pending: unknown[] }).pending,
      ).toHaveLength(1);

      for (const [path, init] of [
        ['/api/pairing/operator-passkeys', {}],
        [
          '/api/pairing/operator-passkeys/requests/approve',
          harness.json({ code }),
        ],
        ['/api/pairing/operator-passkeys/someid', { method: 'DELETE' }],
      ] as const) {
        const anonymous = await harness.request(path, init);
        expect(anonymous.status, `anonymous ${path}`).toBe(401);
        const device = await harness.request(path, {
          ...init,
          headers: {
            ...((init as RequestInit).headers as Record<string, string>),
            Authorization: `Bearer ${paired.credential}`,
          },
        });
        expect([401, 403], `device ${path}`).toContain(device.status);
      }
      // Neither the device nor the anonymous caller confirmed anything.
      expect(service.listPending()).toHaveLength(1);
    } finally {
      registry.close();
    }
  });

  test('a paired device that REACHES the handler is still refused by the handler: 401 authentication_required', async () => {
    const { registry, service, harness } = passkeyHarness(true);
    try {
      const { code } = service.createRequest({
        requester: {
          kind: 'paired-device',
          deviceId: 'test-device',
          pairedAt: null,
          scope: '',
        },
        credential: 'browser',
        deviceLabel: 'Phone browser',
      });
      // The default grant carries access:manage (and access:approve), the
      // scopes the /api/pairing family asks for.
      const paired = await pairDevice(harness, 'Phone');
      expect(paired.device.scope).toContain('access:manage');
      const calls: Array<[string, RequestInit]> = [
        ['/api/pairing/operator-passkeys', {}],
        [
          '/api/pairing/operator-passkeys/requests/inspect',
          harness.json({ code }),
        ],
        [
          '/api/pairing/operator-passkeys/requests/approve',
          harness.json({ code, device: 'aaaa1111' }),
        ],
        [
          '/api/pairing/operator-passkeys/requests/deny',
          harness.json({ code }),
        ],
        ['/api/pairing/operator-passkeys/someid', { method: 'DELETE' }],
      ];
      for (const [path, init] of calls) {
        const response = await harness.request(path, {
          ...init,
          headers: {
            ...((init.headers as Record<string, string>) ?? {}),
            Authorization: `Bearer ${paired.credential}`,
          },
        });
        expect(response.status, path).toBe(401);
        expect(await response.json(), path).toEqual({
          error: 'authentication_required',
        });
      }
      expect(service.listPending()).toHaveLength(1);
    } finally {
      registry.close();
    }
  });

  test('an unexpected failure in a passkey route is logged by the runtime and answered with the standard sanitized 500', async () => {
    const registry = new OperatorPasskeyRegistry(new DatabaseSync(':memory:'));
    class Exploding extends OperatorPasskeyEnrollmentService {
      override listPasskeys(): never {
        throw new Error('ENOENT /Users/operator/.station/secret-path');
      }
    }
    const harness = createHarness({
      operatorPasskeys: new Exploding({
        registry,
        origin: 'https://station.example.ts.net',
      }),
    });
    try {
      const response = await harness.request('/api/pairing/operator-passkeys', {
        headers: { Authorization: `Bearer ${MASTER_CREDENTIAL}` },
      });
      expect(response.status).toBe(500);
      const text = await response.text();
      expect(text).not.toContain('ENOENT');
      expect(text).not.toContain('secret-path');
      expect(JSON.parse(text)).toMatchObject({
        success: false,
        error: { code: 'internal_error' },
      });
      // The runtime logged it, cause included in the sanitized error.
      expect(harness.logger.error).toHaveBeenCalledWith(
        'Unhandled runtime HTTP error',
        expect.objectContaining({ correlationId: expect.any(String) }),
      );
    } finally {
      registry.close();
    }
  });
});

describe('host HTTPS pairing endpoint suggestions', () => {
  test('requires authentication, returns daemon mappings only, and reports unavailable as empty', async () => {
    const resolver = vi.fn(async () => ['https://host.tailnet.ts.net']);
    const h = createHarness({ resolveOwnedIngressOrigins: resolver });
    const denied = await h.request('/api/pairing/endpoint-suggestions');
    expect(denied.status).toBe(401);
    expect(resolver).not.toHaveBeenCalled();
    const reply = await h.request('/api/pairing/endpoint-suggestions', {
      ...h.json(undefined, MASTER_CREDENTIAL),
      method: 'GET',
    });
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({
      endpoints: ['https://host.tailnet.ts.net'],
      source: 'tailscale-serve',
    });
    const absent = createHarness();
    const empty = await absent.request('/api/pairing/endpoint-suggestions', {
      ...absent.json(undefined, MASTER_CREDENTIAL),
      method: 'GET',
    });
    expect(await empty.json()).toEqual({
      endpoints: [],
      source: 'tailscale-serve',
    });
  });
  test('refuses a principal revoked while the daemon lookup is in flight', async () => {
    let current = true;
    const h = createHarness({
      isRequestPrincipalCurrent: () => current,
      resolveOwnedIngressOrigins: async () => {
        current = false;
        return ['https://host.tailnet.ts.net'];
      },
    });
    const reply = await h.request('/api/pairing/endpoint-suggestions', {
      ...h.json(undefined, MASTER_CREDENTIAL),
      method: 'GET',
    });
    expect(reply.status).toBe(401);
    expect(await reply.json()).toEqual({ error: 'unauthorized' });
  });
});

test('outside host CLI channels reuse live keyring credentials without growing devices or spending the desktop mint budget', async () => {
  const h = createHarness({ localGrant: true });
  const values = new Map<string, string>();
  const credentialStore: ProfileCredentialStore = {
    get: (ref) => values.get(ref.id),
    set: (ref, value) => {
      values.set(ref.id, value);
    },
    delete: (ref) => {
      values.delete(ref.id);
    },
    status: (ref) => (values.has(ref.id) ? 'available' : 'missing'),
  };
  const request = vi.fn(
    async (_base: string, path: string, init?: RequestInit) => {
      const response = await h.request(path, init, '127.0.0.219');
      expect(response.status, await response.clone().text()).toBe(200);
      return response.json();
    },
  );
  const open = () =>
    openOutsideHostChannel({
      home: dirname(dirname(h.localGrantSecretPath)),
      apiBase: 'http://127.0.0.1:47819',
      request,
      credentialStore,
    });
  for (let i = 0; i < 8; i++) {
    await open();
    expect(h.pairing.listDevices()).toHaveLength(1);
  }
  expect(h.pairing.listDevices()).toHaveLength(1);
  expect(
    request.mock.calls.filter(
      (call) => call[1] === PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
    ),
  ).toHaveLength(1);
  const firstCredential = [...values.values()][0]!;
  // A fresh CLI process reads the same keyring ref; cache loss remints under the same identity.
  values.clear();
  await open();
  expect(
    h.pairing.listDevices().filter((device) => device.revokedAt === null),
  ).toHaveLength(1);
  expect(h.pairing.isLocalGrantMintedCredential(firstCredential)).toBe(false);
  const current = h.pairing
    .listDevices()
    .find((device) => device.revokedAt === null)!;
  h.pairing.revokeDevice(current.id, 'operator-credential');
  await open();
  expect(
    h.pairing.listDevices().filter((device) => device.revokedAt === null),
  ).toHaveLength(1);
  // Three CLI mints leave the other two slots in the shared 5/min budget available.
  for (let i = 0; i < 2; i++) {
    const desktop = await h.request(
      PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
      h.json({ secret: h.readLocalGrantSecret(), deviceName: 'Desktop' }),
      '127.0.0.219',
    );
    expect(desktop.status).toBe(200);
  }
});
