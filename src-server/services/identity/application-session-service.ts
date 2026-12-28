import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  APPLICATION_SESSION_HEADER,
  APPLICATION_SESSION_NATIVE_CHALLENGE_PATH,
  APPLICATION_SESSION_NATIVE_EXCHANGE_PATH,
  APPLICATION_SESSION_NATIVE_HEADER,
  APPLICATION_SESSION_NATIVE_PROOF_HEADER,
  APPLICATION_SESSION_NATIVE_PROOF_TYPE,
  APPLICATION_SESSION_NATIVE_REVOKE_PATH,
  APPLICATION_SESSION_NATIVE_VERSION,
  APPLICATION_SESSION_PROOF_HEADER,
  APPLICATION_SESSION_PROOF_TYPE,
  APPLICATION_SESSION_VERSION,
  type ApplicationSessionCapabilities,
  type ApplicationSessionChallenge,
  type ApplicationSessionContinuation,
  type ApplicationSessionCookieAdoption,
  type NativeApplicationSessionChallengeV1,
  type NativeApplicationSessionContinuationV1,
  type NativeApplicationSessionProofClaimsV1,
  type NativeApplicationSessionTargetV1,
} from '@kontourai/station-contracts/application-session';
import type { PairedDevice } from '@kontourai/station-contracts/environment-security';
import { PAIRING_SCOPE_ORCHESTRATION_READ } from '@kontourai/station-contracts/environment-security';
import { NATIVE_DEVICE_PROOF_HEADER } from '@kontourai/station-contracts/native-device-proof';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import type { SelfHostedBrokerNativeClientSurfaceV2 } from '@kontourai/station-contracts/self-hosted-broker';
import { calculateJwkThumbprint, importJWK, jwtVerify } from 'jose';
import { z } from 'zod/v3';
import { parseStrictBearer } from '../../security/runtime-request-security.js';
import {
  type DeploymentAuthenticationService,
  deploymentAccountPrincipal,
  type ResolvedDeploymentAuthentication,
  type SessionStanding,
} from './deployment-authentication-service.js';

const digest = (value: string) =>
  createHash('sha256').update(value).digest('base64url');
const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const publicKey = z
  .object({
    kty: z.literal('EC'),
    crv: z.literal('P-256'),
    x: opaque,
    y: opaque,
  })
  .strict();
const nativeSurface = z
  .object({
    kind: z.literal('station-native'),
    appIdentifier: z.string().min(1).max(256),
    channel: z.enum(['dev', 'stable', 'nightly']),
    clientInstanceId: z.string().min(1).max(256),
    keyThumbprint: opaque,
  })
  .strict();
const nativeTarget = z
  .object({
    kind: z.literal('station-native'),
    stationId: z.string().min(1),
    audience: z
      .string()
      .url()
      .refine((value) => new URL(value).origin === value),
    surface: nativeSurface,
  })
  .strict();
const cookieAdoptionBinding = z
  .object({
    parentCredentialHash: opaque,
    issuer: z.string(),
    sessionId: z.string(),
    principalId: z.string(),
  })
  .strict();
const challengeRecord = z
  .object({
    deviceId: z.string(),
    aliasId: z.string().uuid().optional(),
    adoption: cookieAdoptionBinding.optional(),
    adoptionId: z.string().uuid().optional(),
    origin: z.string(),
    key: publicKey,
    keyThumbprint: opaque,
    nonce: opaque,
    expiresAt: z.number(),
  })
  .strict();
const continuationRecord = challengeRecord
  .extend({
    issuer: z.string(),
    sessionId: z.string(),
    principalId: z.string(),
    authorityKey: z.string(),
    relayEnrollmentId: z.string().optional(),
    relayApprovalId: z.string().optional(),
    relayApprovedBy: z.string().optional(),
    relaySubject: z.string().optional(),
  })
  .strict();
const nativeChallengeRecord = z
  .object({
    deviceId: z.string().uuid(),
    issuer: z.string().min(1).max(512),
    principalId: z.string().min(1).max(512),
    subject: z.string().min(1).max(2048),
    target: nativeTarget,
    key: publicKey,
    keyThumbprint: opaque,
    nonce: opaque,
    expiresAt: z.number().int().positive(),
  })
  .strict();
const nativeContinuationRecord = nativeChallengeRecord
  .extend({
    providerSessionId: z.string().min(1).max(512),
    sessionId: z.string().min(1).max(512),
    authorityKey: z.string().uuid(),
  })
  .strict();
type Continuation = z.infer<typeof continuationRecord>;
type Challenge = z.infer<typeof challengeRecord>;
type ParsedNativeChallenge = z.infer<typeof nativeChallengeRecord>;
type Authenticated = Extract<
  ResolvedDeploymentAuthentication,
  { kind: 'authenticated' }
>;
type RelayAliasIssue = {
  aliasId: string;
  credential: string;
  deviceId: string;
  expiresAt: number;
};
/** Facts supplied by the trusted Pion ingress reader, never by request headers. */
export interface VerifiedNativeApplicationRequest {
  readonly stationId: string;
  readonly surface: SelfHostedBrokerNativeClientSurfaceV2;
  readonly connectionEnrollmentId: string;
  readonly routingGeneration: number;
  readonly connectionId: string;
  readonly requestOrigin: string;
  readonly isCurrent: () => boolean;
}
export type ReadVerifiedNativeApplicationRequest = (
  request: Request,
) => VerifiedNativeApplicationRequest | undefined;
type NativeChallenge = {
  deviceId: string;
  issuer: string;
  principalId: string;
  subject: string;
  target: NativeApplicationSessionTargetV1;
  key: z.infer<typeof publicKey>;
  keyThumbprint: string;
  nonce: string;
  expiresAt: number;
};
type NativeContinuationRecord = NativeChallenge & {
  providerSessionId: string;
  sessionId: string;
  authorityKey: string;
};
type NativeAccountBinding = {
  issuer: string;
  subject: string;
  principalId: string;
};
export type ApplicationSessionCookieAdoptionCallbacks = {
  readSecureDeviceCookie: (request: Request) => string | undefined;
  issueAlias: (
    parentCredential: string,
    deviceId: string,
    aliasId: string,
  ) => RelayAliasIssue;
  revokeAlias: (deviceId: string, aliasId: string) => boolean;
};

/** Private, read-only assertion returned only for one reserved relay Device. */
interface PendingRelayDeviceAssertion {
  deviceId: string;
  enrollmentId: string;
  issuer: string;
  subject: string;
  approvalId: string;
  approvedBy: string;
  scope: readonly string[];
}

const relayEnrollmentId = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export class ApplicationSessionRefusal extends Error {
  constructor(
    readonly code:
      | 'unsupported'
      | 'invalid'
      | 'unavailable'
      | 'origin_forbidden'
      | 'rate_limited',
  ) {
    super(`Application session ${code}.`);
  }
}

/** Said no, rather than could not be asked: a busy store is never a refusal. */
function isRefused(error: unknown): boolean {
  return (
    error instanceof z.ZodError ||
    (error instanceof ApplicationSessionRefusal &&
      error.code !== 'unavailable' &&
      error.code !== 'unsupported')
  );
}

type GrantStanding = SessionStanding | 'cannot-say';

/** Account proof augments an existing approved Device credential; it never grants Device scope. */
export class ApplicationSessionService {
  private readonly admitted = new WeakMap<Request, string>();
  private readonly nativeAdmitted = new WeakMap<Request, string>();
  /**
   * The last sign-in of each request that held. Signing in again replaces it
   * once that is decided, and until then it stands: each one asks the stores
   * itself, so it never outlives what it was given for.
   */
  private readonly currentGrants = new WeakMap<
    Request,
    (request: Request) => GrantStanding
  >();
  private closed = false;
  constructor(
    private readonly db: DatabaseSync,
    private readonly authentication: DeploymentAuthenticationService,
    private readonly stationId: string,
    private readonly requestOrigin: string,
    private readonly identifyDevice: (
      credential: string,
    ) => PairedDevice | null,
    private readonly origins: readonly string[] = [requestOrigin],
    private readonly now: () => number = Date.now,
    private readonly resolvePendingRelayDevice?: (
      deviceId: string,
      enrollmentId: string,
    ) => PendingRelayDeviceAssertion | null,
    private readonly resolveActiveRelayDevice?: (
      deviceId: string,
      enrollmentId: string,
    ) => PendingRelayDeviceAssertion | null,
    private readonly credentialAliasId: (
      credential: string,
    ) => string | undefined = () => undefined,
    private readonly adoption?: ApplicationSessionCookieAdoptionCallbacks,
    private readonly readNativeRequest: ReadVerifiedNativeApplicationRequest = () =>
      undefined,
    /**
     * #2893 pilot: resolves the current PairedDevice for a request that
     * carries a PROVEN native Device authority (the credential-free
     * principal minted at the runtime admission seam). Only consulted for
     * proof attempts; a browser bearer/cookie request keeps `device()`.
     */
    private readonly resolveNativeProofDevice?: (
      request: Request,
    ) => { readonly device: PairedDevice } | undefined,
  ) {
    if (!stationId.trim() || new URL(requestOrigin).origin !== requestOrigin)
      throw new ApplicationSessionRefusal('unavailable');
    this.transaction(() => {
      const tables = db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'",
        )
        .all();
      if (tables.length) {
        const tableNames = tables.map((row) => row.name);
        const requiredTables = [
          'application_session_authority',
          'application_session_challenges',
          'application_sessions',
          'application_session_proofs',
        ];
        const nativeTables = [
          'application_session_native_challenges',
          'application_session_native_sessions',
          'application_session_native_proofs',
        ];
        if (
          tables.length < requiredTables.length ||
          tables.length > requiredTables.length + 1 + nativeTables.length ||
          !tableNames.every(
            (name) =>
              typeof name === 'string' &&
              [
                ...requiredTables,
                'application_session_adoptions',
                ...nativeTables,
              ].includes(name),
          ) ||
          !requiredTables.every((name) => tableNames.includes(name))
        )
          throw new ApplicationSessionRefusal('unavailable');
        const authority = db
          .prepare(
            'SELECT version, station_id FROM application_session_authority WHERE singleton=1',
          )
          .get();
        if (authority?.version !== 1 || authority.station_id !== stationId)
          throw new ApplicationSessionRefusal('unavailable');
      }
      db.exec(`CREATE TABLE IF NOT EXISTS application_session_authority (singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER NOT NULL, station_id TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS application_session_challenges (id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, record TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS application_sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, record TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS application_session_proofs (token_hash TEXT NOT NULL, jti TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(token_hash,jti)) STRICT;
        CREATE TABLE IF NOT EXISTS application_session_adoptions (id TEXT PRIMARY KEY, device_id TEXT NOT NULL, alias_id TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('prepared','issued','active','revoking'))) STRICT;
        CREATE TABLE IF NOT EXISTS application_session_native_challenges (id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, record TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS application_session_native_sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, record TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS application_session_native_proofs (token_hash TEXT NOT NULL, jti TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(token_hash,jti)) STRICT;
        CREATE INDEX IF NOT EXISTS application_challenge_expiry ON application_session_challenges(expires_at);
        CREATE INDEX IF NOT EXISTS application_session_expiry ON application_sessions(expires_at);
        CREATE INDEX IF NOT EXISTS application_proof_expiry ON application_session_proofs(expires_at);
        CREATE INDEX IF NOT EXISTS application_adoption_expiry ON application_session_adoptions(expires_at);
        CREATE INDEX IF NOT EXISTS application_native_challenge_expiry ON application_session_native_challenges(expires_at);
        CREATE INDEX IF NOT EXISTS application_native_session_expiry ON application_session_native_sessions(expires_at);
        CREATE INDEX IF NOT EXISTS application_native_proof_expiry ON application_session_native_proofs(expires_at);`);
      db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS application_session_relay_authority ON application_sessions(json_extract(record, '$.authorityKey')) WHERE json_extract(record, '$.relayEnrollmentId') IS NOT NULL",
      );
      db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS application_session_relay_enrollment ON application_sessions(json_extract(record, '$.relayEnrollmentId')) WHERE json_extract(record, '$.relayEnrollmentId') IS NOT NULL",
      );
      const row = db
        .prepare(
          'SELECT version, station_id FROM application_session_authority WHERE singleton=1',
        )
        .get();
      if (!row)
        db.prepare(
          'INSERT INTO application_session_authority VALUES (1,1,?)',
        ).run(stationId);
      else if (row.version !== 1 || row.station_id !== stationId)
        throw new ApplicationSessionRefusal('unavailable');
    });
    this.recoverInterruptedAdoptions();
  }
  capabilities(): ApplicationSessionCapabilities {
    const capabilities = this.authentication.sessionReferenceCapabilities();
    return {
      version: APPLICATION_SESSION_VERSION,
      cookieExchange: capabilities.verify,
      cookieAdoption:
        capabilities.verify &&
        this.adoption !== undefined &&
        new URL(this.requestOrigin).protocol === 'https:',
      virtualLogin: capabilities.verify && capabilities.login,
      proofAlgorithm: 'ES256',
      stationId: this.stationId,
      requestOrigin: this.requestOrigin,
    };
  }
  /** Create an identity-free challenge for a previously approved account Device. */
  async nativeChallenge(
    request: Request,
    input: { publicKey: unknown },
  ): Promise<NativeApplicationSessionChallengeV1> {
    this.requireNativeControlPath(
      request,
      APPLICATION_SESSION_NATIVE_CHALLENGE_PATH,
    );
    const capabilities = this.authentication.sessionReferenceCapabilities();
    if (!capabilities.verify || !capabilities.login)
      throw new ApplicationSessionRefusal('unsupported');
    const target = this.nativeTarget(request);
    const device = this.nativeDevice(request, target, undefined);
    const binding = this.nativeAccountBinding(device);
    const key = publicKey.parse(input.publicKey);
    await importJWK(key, 'ES256');
    const keyThumbprint = await calculateJwkThumbprint(key);
    const challengeId = randomBytes(32).toString('base64url');
    const record: ParsedNativeChallenge = {
      deviceId: device.id,
      issuer: binding.issuer,
      principalId: binding.principalId,
      subject: binding.subject,
      target,
      key,
      keyThumbprint,
      nonce: randomBytes(32).toString('base64url'),
      expiresAt: this.now() + 120_000,
    };
    this.nativeDevice(request, target, device.id, binding);
    this.transaction(() => {
      if (this.closed || request.signal.aborted)
        throw new ApplicationSessionRefusal('unavailable');
      this.prune();
      const total = this.db
        .prepare(
          'SELECT count(*) AS n FROM application_session_native_challenges',
        )
        .get()?.n;
      if (typeof total !== 'number' || total >= 1000)
        throw new ApplicationSessionRefusal('unavailable');
      this.db
        .prepare(
          'INSERT INTO application_session_native_challenges VALUES (?,?,?)',
        )
        .run(digest(challengeId), record.expiresAt, JSON.stringify(record));
    });
    return {
      version: APPLICATION_SESSION_NATIVE_VERSION,
      challengeId,
      nonce: record.nonce,
      expiresAt: new Date(record.expiresAt).toISOString(),
      target,
      deviceId: record.deviceId,
      keyThumbprint,
    };
  }

  /** Exchange one native challenge into a provider- and Device-bound continuation. */
  async establishNative(
    request: Request,
    input: {
      challengeId: string;
      credentials: Readonly<Record<string, unknown>>;
      proof: string;
    },
  ): Promise<NativeApplicationSessionContinuationV1> {
    this.requireNativeControlPath(
      request,
      APPLICATION_SESSION_NATIVE_EXCHANGE_PATH,
    );
    const capabilities = this.authentication.sessionReferenceCapabilities();
    if (!capabilities.verify || !capabilities.login)
      throw new ApplicationSessionRefusal('unsupported');
    const target = this.nativeTarget(request);
    const challengeId = opaque.parse(input.challengeId);
    const id = digest(challengeId);
    const row = this.db
      .prepare(
        'SELECT record FROM application_session_native_challenges WHERE id=?',
      )
      .get(id);
    const challenge = this.parse(row?.record, nativeChallengeRecord);
    if (
      challenge.expiresAt <= this.now() ||
      !this.sameNativeTarget(challenge.target, target)
    )
      throw new ApplicationSessionRefusal('invalid');
    const credentials = z.record(z.unknown()).parse(input.credentials);
    const credentialsBody = JSON.stringify(credentials);
    if (new TextEncoder().encode(credentialsBody).byteLength > 16 * 1024)
      throw new ApplicationSessionRefusal('invalid');
    const credentialsHash = digest(credentialsBody);
    const accountBinding: NativeAccountBinding = {
      issuer: challenge.issuer,
      subject: challenge.subject,
      principalId: challenge.principalId,
    };
    this.nativeDevice(request, target, challenge.deviceId, accountBinding);
    await this.nativeProof(request, input.proof, challenge, 'exchange', {
      challengeId,
      credentialsHash,
    });
    // Consume before calling an external provider so two exchanges cannot mint sessions.
    this.transaction(() => {
      if (
        this.closed ||
        request.signal.aborted ||
        this.db
          .prepare(
            'DELETE FROM application_session_native_challenges WHERE id=? AND expires_at>? ',
          )
          .run(id, this.now()).changes !== 1
      )
        throw new ApplicationSessionRefusal('invalid');
      this.nativeTarget(request, target);
      this.nativeDevice(request, target, challenge.deviceId, accountBinding);
    });

    const providerRequest = new Request(
      `${target.audience}${APPLICATION_SESSION_NATIVE_EXCHANGE_PATH}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: credentialsBody,
        signal: request.signal,
      },
    );
    let providerSessionId: string | undefined;
    try {
      const loginAccount = this.account(
        await this.authentication.loginVirtualSession(providerRequest),
      );
      providerSessionId = loginAccount.session.sessionId;
      const current = await this.nativeAccount(
        providerSessionId,
        request.signal,
      );
      if (
        current.issuer !== challenge.issuer ||
        current.session.sessionId !== loginAccount.session.sessionId ||
        current.session.subject !== challenge.subject ||
        current.principal.id !== challenge.principalId ||
        loginAccount.issuer !== challenge.issuer ||
        loginAccount.session.subject !== challenge.subject ||
        loginAccount.principal.id !== challenge.principalId
      )
        throw new ApplicationSessionRefusal('invalid');
      this.nativeDevice(request, target, challenge.deviceId, {
        issuer: current.issuer,
        subject: current.session.subject,
        principalId: current.principal.id,
      });
      const expiresAt = Math.min(
        Date.parse(current.session.expiresAt),
        this.now() + 15 * 60_000,
      );
      if (!Number.isFinite(expiresAt) || expiresAt <= this.now())
        throw new ApplicationSessionRefusal('invalid');
      const credential = randomBytes(32).toString('base64url');
      const authorityKey = randomUUID();
      const continuation: NativeContinuationRecord = {
        ...challenge,
        providerSessionId,
        sessionId: current.session.sessionId,
        authorityKey,
        expiresAt,
      };
      this.transaction(() => {
        if (this.closed || request.signal.aborted)
          throw new ApplicationSessionRefusal('unavailable');
        this.nativeTarget(request, target);
        this.nativeDevice(request, target, challenge.deviceId, {
          issuer: current.issuer,
          subject: current.session.subject,
          principalId: current.principal.id,
        });
        const count = this.db
          .prepare(
            'SELECT count(*) AS n FROM application_session_native_sessions',
          )
          .get()?.n;
        if (typeof count !== 'number' || count >= 10_000)
          throw new ApplicationSessionRefusal('unavailable');
        this.db
          .prepare(
            'INSERT INTO application_session_native_sessions VALUES (?,?,?)',
          )
          .run(digest(credential), expiresAt, JSON.stringify(continuation));
      });
      return {
        version: APPLICATION_SESSION_NATIVE_VERSION,
        credential,
        authorityKey,
        target,
        deviceId: challenge.deviceId,
        principal: current.principal,
        keyThumbprint: challenge.keyThumbprint,
        nonce: challenge.nonce,
        expiresAt: new Date(expiresAt).toISOString(),
      };
    } catch (error) {
      if (providerSessionId) {
        try {
          await this.authentication.revokeSessionReference(
            providerSessionId,
            new AbortController().signal,
          );
        } catch {
          throw new ApplicationSessionRefusal('unavailable');
        }
      }
      if (error instanceof ApplicationSessionRefusal) throw error;
      throw new ApplicationSessionRefusal('unavailable');
    }
  }

  /** Recheck native proof, provider session and Device on every protected request. */
  async authenticateNative(
    request: Request,
  ): Promise<ResolvedDeploymentAuthentication> {
    try {
      const token = request.headers.get(APPLICATION_SESSION_NATIVE_HEADER);
      const signed = request.headers.get(
        APPLICATION_SESSION_NATIVE_PROOF_HEADER,
      );
      if (!token || !signed) throw new ApplicationSessionRefusal('invalid');
      const hash = digest(opaque.parse(token));
      const row = this.db
        .prepare(
          'SELECT record FROM application_session_native_sessions WHERE token_hash=? AND expires_at>? ',
        )
        .get(hash, this.now());
      const persistedRecord = row?.record;
      const record = this.parse(row?.record, nativeContinuationRecord);
      const target = this.nativeTarget(request, record.target);
      this.nativeDevice(request, target, record.deviceId, {
        issuer: record.issuer,
        subject: record.subject,
        principalId: record.principalId,
      });
      const fingerprint = this.requestFingerprint(request);
      const firstAdmission = this.nativeAdmitted.get(request) !== fingerprint;
      const jti = firstAdmission
        ? await this.nativeProof(request, signed, record, 'request', {
            credential: token,
          })
        : undefined;
      const account = await this.nativeAccount(
        record.providerSessionId,
        request.signal,
      );
      if (
        account.issuer !== record.issuer ||
        account.session.sessionId !== record.sessionId ||
        account.session.subject !== record.subject ||
        account.principal.id !== record.principalId
      )
        throw new ApplicationSessionRefusal('invalid');
      const currentRow = this.db
        .prepare(
          'SELECT record FROM application_session_native_sessions WHERE token_hash=? AND expires_at>? ',
        )
        .get(hash, this.now());
      const current = this.parse(currentRow?.record, nativeContinuationRecord);
      if (currentRow?.record !== persistedRecord)
        throw new ApplicationSessionRefusal('invalid');
      this.nativeTarget(request, current.target);
      this.nativeDevice(request, current.target, current.deviceId, {
        issuer: account.issuer,
        subject: account.session.subject,
        principalId: account.principal.id,
      });
      if (current.expiresAt <= this.now())
        throw new ApplicationSessionRefusal('invalid');
      if (firstAdmission) {
        if (!jti) throw new ApplicationSessionRefusal('invalid');
        this.transaction(() => {
          if (this.closed || request.signal.aborted)
            throw new ApplicationSessionRefusal('unavailable');
          this.prune();
          const count = this.db
            .prepare(
              'SELECT count(*) AS n FROM application_session_native_proofs',
            )
            .get()?.n;
          if (typeof count !== 'number' || count >= 100_000)
            throw new ApplicationSessionRefusal('unavailable');
          if (
            this.db
              .prepare(
                'INSERT OR IGNORE INTO application_session_native_proofs VALUES (?,?,?)',
              )
              .run(hash, jti, this.now() + 120_000).changes !== 1
          )
            throw new ApplicationSessionRefusal('invalid');
        });
        this.nativeAdmitted.set(request, fingerprint);
      }
      const providerStanding = this.authentication.verifiedSessionStanding(
        account.session,
      );
      this.currentGrants.set(request, (observed) => {
        if (this.requestFingerprint(observed) !== fingerprint) return 'ended';
        const row = this.db
          .prepare(
            'SELECT record FROM application_session_native_sessions WHERE token_hash=? AND expires_at>?',
          )
          .get(hash, this.now());
        if (row?.record !== persistedRecord || current.expiresAt <= this.now())
          return 'ended';
        this.nativeDevice(observed, current.target, current.deviceId, {
          issuer: current.issuer,
          subject: current.subject,
          principalId: current.principalId,
        });
        return providerStanding();
      });
      return {
        ...account,
        session: {
          ...account.session,
          expiresAt: new Date(
            Math.min(Date.parse(account.session.expiresAt), current.expiresAt),
          ).toISOString(),
        },
      };
    } catch (error) {
      if (!isRefused(error)) return { kind: 'unavailable' };
      this.currentGrants.delete(request);
      return { kind: 'invalid', reason: 'invalid-credential' };
    }
  }

  async challenge(
    request: Request,
    key: unknown,
  ): Promise<ApplicationSessionChallenge> {
    if (!this.capabilities().cookieExchange)
      throw new ApplicationSessionRefusal('unsupported');
    const device = this.device(request);
    const aliasId = this.currentAliasId(request);
    const adoptionId = this.activeAdoptionId(device.id, aliasId);
    const origin = this.origin(request);
    const parsed = publicKey.parse(key);
    await importJWK(parsed, 'ES256');
    const keyThumbprint = await calculateJwkThumbprint(parsed);
    this.device(request, device.id);
    this.assertAdoptionBinding(device.id, aliasId, adoptionId);
    const challengeId = randomBytes(32).toString('base64url');
    const value: Challenge = {
      deviceId: device.id,
      ...(aliasId ? { aliasId } : {}),
      ...(adoptionId ? { adoptionId } : {}),
      origin,
      key: parsed,
      keyThumbprint,
      nonce: randomBytes(32).toString('base64url'),
      expiresAt: this.now() + 120_000,
    };
    this.transaction(() => {
      this.prune();
      const total = this.db
        .prepare('SELECT count(*) AS n FROM application_session_challenges')
        .get()?.n;
      if (typeof total !== 'number' || total >= 1000)
        throw new ApplicationSessionRefusal('unavailable');
      this.db
        .prepare('INSERT INTO application_session_challenges VALUES (?,?,?)')
        .run(digest(challengeId), value.expiresAt, JSON.stringify(value));
    });
    return {
      version: APPLICATION_SESSION_VERSION,
      challengeId,
      nonce: value.nonce,
      expiresAt: new Date(value.expiresAt).toISOString(),
      stationId: this.stationId,
      requestOrigin: this.requestOrigin,
    };
  }
  async cookieAdoptionChallenge(
    request: Request,
    key: unknown,
  ): Promise<ApplicationSessionChallenge> {
    if (!this.capabilities().cookieAdoption)
      throw new ApplicationSessionRefusal('unsupported');
    const origin = this.cookieAdoptionOrigin(request);
    const { credential, device } = this.cookieDevice(request);
    if (this.credentialAliasId(credential) !== undefined)
      throw new ApplicationSessionRefusal('invalid');
    const account = await this.currentProviderSession(request);
    this.deviceCredential(credential, device.id, account.principal.id);
    const parsed = publicKey.parse(key);
    await importJWK(parsed, 'ES256');
    const keyThumbprint = await calculateJwkThumbprint(parsed);
    const current = await this.currentProviderSession(request);
    if (
      current.session.sessionId !== account.session.sessionId ||
      current.issuer !== account.issuer ||
      current.principal.id !== account.principal.id
    )
      throw new ApplicationSessionRefusal('invalid');
    const latest = this.cookieDevice(request);
    if (
      latest.device.id !== device.id ||
      digest(latest.credential) !== digest(credential)
    )
      throw new ApplicationSessionRefusal('invalid');
    this.deviceCredential(credential, device.id, current.principal.id);
    const challengeId = randomBytes(32).toString('base64url');
    const value: Challenge = {
      deviceId: device.id,
      origin,
      key: parsed,
      keyThumbprint,
      nonce: randomBytes(32).toString('base64url'),
      expiresAt: this.now() + 120_000,
      adoption: {
        parentCredentialHash: digest(credential),
        issuer: current.issuer,
        sessionId: current.session.sessionId,
        principalId: current.principal.id,
      },
    };
    this.transaction(() => {
      this.prune();
      const total = this.db
        .prepare('SELECT count(*) AS n FROM application_session_challenges')
        .get()?.n;
      if (typeof total !== 'number' || total >= 1000)
        throw new ApplicationSessionRefusal('unavailable');
      this.db
        .prepare('INSERT INTO application_session_challenges VALUES (?,?,?)')
        .run(digest(challengeId), value.expiresAt, JSON.stringify(value));
    });
    return {
      version: APPLICATION_SESSION_VERSION,
      challengeId,
      nonce: value.nonce,
      expiresAt: new Date(value.expiresAt).toISOString(),
      stationId: this.stationId,
      requestOrigin: this.requestOrigin,
    };
  }
  async establish(
    request: Request,
    input: { challengeId: string; proof: string },
    login?: Request,
  ): Promise<ApplicationSessionContinuation> {
    if (
      !this.capabilities().cookieExchange ||
      (login && !this.capabilities().virtualLogin)
    )
      throw new ApplicationSessionRefusal('unsupported');
    const id = digest(opaque.parse(input.challengeId));
    const row = this.db
      .prepare('SELECT record FROM application_session_challenges WHERE id=?')
      .get(id);
    const challenge = this.parse(row?.record, challengeRecord);
    this.device(request, challenge.deviceId);
    this.assertAlias(request, challenge.aliasId);
    if (
      this.origin(request) !== challenge.origin ||
      challenge.expiresAt <= this.now()
    )
      throw new ApplicationSessionRefusal('invalid');
    await this.proof(
      request,
      input.proof,
      challenge,
      login ? 'login' : 'exchange',
    );
    this.transaction(() => {
      if (
        this.db
          .prepare(
            'DELETE FROM application_session_challenges WHERE id=? AND expires_at>?',
          )
          .run(id, this.now()).changes !== 1
      )
        throw new ApplicationSessionRefusal('invalid');
    });
    const account = this.account(
      login
        ? await this.authentication.loginVirtualSession(login)
        : await this.authentication.authenticate(request),
    );
    const current = this.account(
      await this.authentication.verifySessionReference(
        account.session.sessionId,
        request.signal,
      ),
    );
    if (
      current.principal.id !== account.principal.id ||
      current.issuer !== account.issuer
    )
      throw new ApplicationSessionRefusal('invalid');
    this.device(request, challenge.deviceId, current.principal.id);
    this.assertAlias(request, challenge.aliasId);
    this.assertAdoptionBinding(
      challenge.deviceId,
      challenge.aliasId,
      challenge.adoptionId,
    );
    return this.issue(challenge, current);
  }
  async completeCookieAdoption(
    request: Request,
    input: { challengeId: string; proof: string },
  ): Promise<ApplicationSessionCookieAdoption> {
    if (!this.capabilities().cookieAdoption || !this.adoption)
      throw new ApplicationSessionRefusal('unsupported');
    const id = digest(opaque.parse(input.challengeId));
    const row = this.db
      .prepare('SELECT record FROM application_session_challenges WHERE id=?')
      .get(id);
    const challenge = this.parse(row?.record, challengeRecord);
    const binding = challenge.adoption;
    if (!binding || challenge.expiresAt <= this.now())
      throw new ApplicationSessionRefusal('invalid');
    this.cookieAdoptionOrigin(request);
    const { credential, device } = this.cookieDevice(request);
    if (
      device.id !== challenge.deviceId ||
      digest(credential) !== binding.parentCredentialHash ||
      this.credentialAliasId(credential) !== undefined
    )
      throw new ApplicationSessionRefusal('invalid');
    const account = await this.currentProviderSession(request);
    if (
      account.session.sessionId !== binding.sessionId ||
      account.issuer !== binding.issuer ||
      account.principal.id !== binding.principalId
    )
      throw new ApplicationSessionRefusal('invalid');
    await this.proof(request, input.proof, challenge, 'adopt-cookie');
    const current = await this.currentProviderSession(request);
    if (
      current.session.sessionId !== binding.sessionId ||
      current.issuer !== binding.issuer ||
      current.principal.id !== binding.principalId
    )
      throw new ApplicationSessionRefusal('invalid');
    const latestDevice = this.cookieDevice(request);
    if (
      latestDevice.device.id !== device.id ||
      latestDevice.credential !== credential
    )
      throw new ApplicationSessionRefusal('invalid');
    this.deviceCredential(credential, device.id, current.principal.id);

    const adoptionId = randomUUID();
    const aliasId = randomUUID();
    const expiresAt = this.now() + 30 * 24 * 60 * 60_000 + 60_000;
    this.transaction(() => {
      if (
        this.db
          .prepare(
            'DELETE FROM application_session_challenges WHERE id=? AND expires_at>?',
          )
          .run(id, this.now()).changes !== 1
      )
        throw new ApplicationSessionRefusal('invalid');
      this.db
        .prepare('INSERT INTO application_session_adoptions VALUES (?,?,?,?,?)')
        .run(adoptionId, device.id, aliasId, expiresAt, 'prepared');
    });

    let alias: RelayAliasIssue | undefined;
    try {
      alias = this.adoption.issueAlias(credential, device.id, aliasId);
      if (
        alias.aliasId !== aliasId ||
        alias.deviceId !== device.id ||
        alias.expiresAt <= this.now() ||
        alias.expiresAt > expiresAt
      )
        throw new ApplicationSessionRefusal('unavailable');
      this.transaction(() => {
        if (
          this.db
            .prepare(
              "UPDATE application_session_adoptions SET expires_at=? WHERE id=? AND state='prepared' AND alias_id=?",
            )
            .run(alias!.expiresAt, adoptionId, aliasId).changes !== 1
        )
          throw new ApplicationSessionRefusal('unavailable');
      });
      const afterMint = await this.currentProviderSession(request);
      if (
        afterMint.session.sessionId !== binding.sessionId ||
        afterMint.issuer !== binding.issuer ||
        afterMint.principal.id !== binding.principalId
      )
        throw new ApplicationSessionRefusal('invalid');
      const cookieDevice = this.cookieDevice(request);
      this.deviceCredential(
        cookieDevice.credential,
        device.id,
        afterMint.principal.id,
      );
      if (cookieDevice.credential !== credential)
        throw new ApplicationSessionRefusal('invalid');
      const { adoption: _binding, ...continuationChallenge } = challenge;
      const continuation = await this.issue(
        { ...continuationChallenge, aliasId },
        afterMint,
        randomUUID(),
        undefined,
        adoptionId,
      );
      return {
        version: APPLICATION_SESSION_VERSION,
        aliasCredential: alias.credential,
        aliasId,
        aliasExpiresAt: new Date(alias.expiresAt).toISOString(),
        continuation,
      };
    } catch (error) {
      try {
        this.adoption.revokeAlias(device.id, alias?.aliasId ?? aliasId);
        this.removeAdoption(adoptionId);
      } catch {
        // Retain the prepared/issued journal for startup compensation.
        throw new ApplicationSessionRefusal('unavailable');
      }
      if (error instanceof ApplicationSessionRefusal) throw error;
      throw new ApplicationSessionRefusal('unavailable');
    }
  }

  /**
   * Trusted relay coordinator only. Pending provider identity and the exact
   * reserved Device are independently rechecked before one proof-bound
   * continuation is persisted. This method has no route adapter.
   */
  async issuePendingRelayContinuation(input: {
    enrollmentId: string;
    deviceId: string;
    providerSessionId: string;
    issuer: string;
    subject: string;
    approvalId: string;
    approvedBy: string;
    authorityKey: string;
    stationId: string;
    clientOrigin: string;
    key: unknown;
    keyThumbprint: string;
    nonce: string;
    expiresAt: number;
    signal: AbortSignal;
  }): Promise<ApplicationSessionContinuation> {
    if (this.closed || input.signal.aborted)
      throw new ApplicationSessionRefusal('unavailable');
    const enrollmentId = relayEnrollmentId.parse(input.enrollmentId);
    const deviceId = z.string().uuid().parse(input.deviceId);
    const authorityKey = z.string().uuid().parse(input.authorityKey);
    const issuerAssertion = z.string().min(1).max(512).parse(input.issuer);
    const subjectAssertion = z.string().min(1).max(2048).parse(input.subject);
    const approvalId = z.string().uuid().parse(input.approvalId);
    const approvedBy = z.string().min(1).max(512).parse(input.approvedBy);
    const station = z.string().min(1).parse(input.stationId);
    const origin = z.string().url().parse(input.clientOrigin);
    const key = publicKey.parse(input.key);
    const keyThumbprint = await calculateJwkThumbprint(key);
    if (
      station !== this.stationId ||
      new URL(origin).origin !== origin ||
      !this.origins.includes(origin) ||
      keyThumbprint !== opaque.parse(input.keyThumbprint) ||
      !Number.isFinite(input.expiresAt) ||
      input.expiresAt <= this.now()
    )
      throw new ApplicationSessionRefusal('invalid');
    await importJWK(key, 'ES256');

    const authentication = this.authentication;
    if (!authentication.pendingEnrollmentCapabilities().available)
      throw new ApplicationSessionRefusal('unsupported');
    const pending = await authentication.verifyPendingEnrollment(
      enrollmentId,
      input.providerSessionId,
      input.signal,
    );
    if (pending.kind === 'unavailable')
      throw new ApplicationSessionRefusal('unavailable');
    const providerIssuer = authentication.describe().issuer;
    if (
      pending.kind !== 'pending' ||
      pending.session.enrollmentId !== enrollmentId ||
      pending.session.sessionId !== input.providerSessionId ||
      pending.session.subject !== subjectAssertion ||
      providerIssuer !== issuerAssertion
    )
      throw new ApplicationSessionRefusal('invalid');

    const expiresAt = Math.min(
      input.expiresAt,
      Date.parse(pending.session.expiresAt),
      this.now() + 15 * 60_000,
    );
    if (!Number.isFinite(expiresAt) || expiresAt <= this.now())
      throw new ApplicationSessionRefusal('invalid');
    const record: Continuation = {
      deviceId,
      origin,
      key,
      keyThumbprint,
      nonce: opaque.parse(input.nonce),
      expiresAt,
      issuer: providerIssuer,
      sessionId: pending.session.sessionId,
      principalId: deploymentAccountPrincipal(
        providerIssuer,
        pending.session.subject,
        pending.session.displayName,
      ).id,
      authorityKey,
      relayEnrollmentId: enrollmentId,
      relayApprovalId: approvalId,
      relayApprovedBy: approvedBy,
      relaySubject: pending.session.subject,
    };
    const assertion = this.resolvePendingRelayDevice?.(deviceId, enrollmentId);
    this.assertPendingRelayDevice(
      assertion,
      deviceId,
      enrollmentId,
      providerIssuer,
      pending.session.subject,
      approvalId,
      approvedBy,
    );
    const credential = randomBytes(32).toString('base64url');
    this.transaction(() => {
      if (input.signal.aborted || this.closed)
        throw new ApplicationSessionRefusal('unavailable');
      this.assertPendingRelayDevice(
        this.resolvePendingRelayDevice?.(deviceId, enrollmentId),
        deviceId,
        enrollmentId,
        providerIssuer,
        pending.session.subject,
        approvalId,
        approvedBy,
      );
      if (
        this.db
          .prepare(
            "SELECT 1 FROM application_sessions WHERE json_extract(record, '$.authorityKey')=?",
          )
          .get(authorityKey)
      )
        throw new ApplicationSessionRefusal('invalid');
      if (
        this.db
          .prepare(
            "SELECT 1 FROM application_sessions WHERE json_extract(record, '$.relayEnrollmentId')=?",
          )
          .get(enrollmentId)
      )
        throw new ApplicationSessionRefusal('invalid');
      this.prune();
      const count = this.db
        .prepare('SELECT count(*) AS n FROM application_sessions')
        .get()?.n;
      if (typeof count !== 'number' || count >= 10_000)
        throw new ApplicationSessionRefusal('unavailable');
      this.db
        .prepare('INSERT INTO application_sessions VALUES (?,?,?)')
        .run(digest(credential), expiresAt, JSON.stringify(record));
    });
    return {
      version: APPLICATION_SESSION_VERSION,
      credential,
      authorityKey,
      stationId: this.stationId,
      deviceId,
      principal: deploymentAccountPrincipal(
        providerIssuer,
        pending.session.subject,
        pending.session.displayName,
      ),
      requestOrigin: this.requestOrigin,
      clientOrigin: origin,
      keyThumbprint,
      nonce: record.nonce,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }
  async authenticate(
    request: Request,
  ): Promise<ResolvedDeploymentAuthentication> {
    try {
      const token = request.headers.get(APPLICATION_SESSION_HEADER);
      const signed = request.headers.get(APPLICATION_SESSION_PROOF_HEADER);
      if (!token || !signed) throw new ApplicationSessionRefusal('invalid');
      const hash = digest(opaque.parse(token));
      const record = this.read(hash);
      this.device(request, record.deviceId, record.principalId);
      this.assertAlias(request, record.aliasId);
      if (this.origin(request) !== record.origin)
        throw new ApplicationSessionRefusal('invalid');
      const fingerprint = this.requestFingerprint(request);
      if (this.admitted.get(request) !== fingerprint) {
        const jti = await this.proof(request, signed, record, 'request', token);
        this.transaction(() => {
          this.read(hash);
          this.prune();
          const count = this.db
            .prepare('SELECT count(*) AS n FROM application_session_proofs')
            .get()?.n;
          if (typeof count !== 'number' || count >= 100_000)
            throw new ApplicationSessionRefusal('unavailable');
          if (
            this.db
              .prepare(
                'INSERT OR IGNORE INTO application_session_proofs VALUES (?,?,?)',
              )
              .run(hash, jti, this.now() + 120_000).changes !== 1
          )
            throw new ApplicationSessionRefusal('invalid');
        });
        this.admitted.set(request, fingerprint);
      }
      const result = this.account(
        await this.authentication.verifySessionReference(
          record.sessionId,
          request.signal,
        ),
      );
      this.read(hash);
      this.device(request, record.deviceId, record.principalId);
      this.assertAlias(request, record.aliasId);
      if (
        result.principal.id !== record.principalId ||
        result.issuer !== record.issuer ||
        request.signal.aborted
      )
        throw new ApplicationSessionRefusal('invalid');
      this.markAdoptionActive(record);
      const providerStanding = this.authentication.verifiedSessionStanding(
        result.session,
      );
      this.currentGrants.set(request, (observed) => {
        if (this.requestFingerprint(observed) !== fingerprint) return 'ended';
        if (JSON.stringify(this.read(hash)) !== JSON.stringify(record))
          return 'ended';
        this.device(observed, record.deviceId, record.principalId);
        this.assertAlias(observed, record.aliasId);
        this.assertAdoptionBinding(
          record.deviceId,
          record.aliasId,
          record.adoptionId,
        );
        return this.origin(observed) === record.origin
          ? providerStanding()
          : 'ended';
      });
      return {
        ...result,
        session: {
          ...result.session,
          expiresAt: new Date(
            Math.min(Date.parse(result.session.expiresAt), record.expiresAt),
          ).toISOString(),
        },
      };
    } catch (error) {
      if (!isRefused(error)) return { kind: 'unavailable' };
      this.currentGrants.delete(request);
      return { kind: 'invalid', reason: 'invalid-credential' };
    }
  }
  private requestFingerprint(request: Request): string {
    return digest(
      JSON.stringify([
        request.method,
        request.url,
        ...[
          'Authorization',
          'Origin',
          'Cookie',
          APPLICATION_SESSION_HEADER,
          APPLICATION_SESSION_PROOF_HEADER,
          APPLICATION_SESSION_NATIVE_HEADER,
          APPLICATION_SESSION_NATIVE_PROOF_HEADER,
        ].map((name) => request.headers.get(name)),
      ]),
    );
  }

  /** Only an admitted proof can capture a synchronous, owner-backed grant witness. */
  captureCurrentSession(request: Request): () => boolean {
    const standing = this.captureGrant(request);
    return () => standing() === 'allowed';
  }

  /**
   * The same witness for something already open, which must close when its
   * session ended and must not when nobody could say. What only the provider
   * can answer is left to whoever asks it.
   */
  captureSessionStanding(request: Request): () => SessionStanding {
    const standing = this.captureGrant(request);
    return () => {
      const now = standing();
      return now === 'cannot-say' ? 'allowed' : now;
    };
  }

  private captureGrant(request: Request): () => GrantStanding {
    const grant = this.currentGrants.get(request);
    return () => {
      if (request.signal.aborted || !grant || !this.currentGrants.has(request))
        return 'ended';
      if (this.closed) return 'unknown';
      try {
        return grant(request);
      } catch (error) {
        return isRefused(error) ? 'ended' : 'unknown';
      }
    };
  }

  transferRequest(source: Request, replacement: Request): void {
    const fingerprint = this.requestFingerprint(source);
    if (fingerprint !== this.requestFingerprint(replacement)) return;
    if (this.admitted.get(source) === fingerprint)
      this.admitted.set(replacement, fingerprint);
    if (this.nativeAdmitted.get(source) === fingerprint)
      this.nativeAdmitted.set(replacement, fingerprint);
    const grant = this.currentGrants.get(source);
    if (grant) this.currentGrants.set(replacement, grant);
  }

  async renew(request: Request): Promise<ApplicationSessionContinuation> {
    const account = this.account(await this.authenticate(request));
    const hash = digest(request.headers.get(APPLICATION_SESSION_HEADER)!);
    const current = this.read(hash);
    // Refresh the source expiry, not the short continuation expiry projected on the request.
    const source = this.account(
      await this.authentication.verifySessionReference(
        current.sessionId,
        request.signal,
      ),
    );
    const live = this.read(hash);
    this.device(request, live.deviceId, account.principal.id);
    this.assertAlias(request, live.aliasId);
    if (
      source.principal.id !== live.principalId ||
      source.issuer !== live.issuer
    )
      throw new ApplicationSessionRefusal('invalid');
    return this.issue(
      live,
      source,
      live.authorityKey,
      live.relayEnrollmentId ? hash : undefined,
    );
  }
  /** Retires only this native continuation and its actual provider session; Device custody is independent. */
  async revokeNative(request: Request): Promise<{ revoked: true }> {
    this.requireNativeControlPath(
      request,
      APPLICATION_SESSION_NATIVE_REVOKE_PATH,
    );
    const account = this.account(await this.authenticateNative(request));
    const hash = digest(
      opaque.parse(request.headers.get(APPLICATION_SESSION_NATIVE_HEADER)),
    );
    const row = this.db
      .prepare(
        'SELECT record FROM application_session_native_sessions WHERE token_hash=? AND expires_at>?',
      )
      .get(hash, this.now());
    const persistedRecord = row?.record;
    if (typeof persistedRecord !== 'string')
      throw new ApplicationSessionRefusal('invalid');
    const record = this.parse(persistedRecord, nativeContinuationRecord);
    if (
      record.providerSessionId !== account.session.sessionId ||
      record.principalId !== account.principal.id ||
      record.issuer !== account.issuer ||
      record.subject !== account.session.subject
    )
      throw new ApplicationSessionRefusal('invalid');
    const binding = {
      issuer: record.issuer,
      subject: record.subject,
      principalId: record.principalId,
    };
    this.nativeDevice(request, record.target, record.deviceId, binding);
    this.transaction(() => {
      this.nativeDevice(request, record.target, record.deviceId, binding);
      if (
        this.db
          .prepare(
            'DELETE FROM application_session_native_sessions WHERE token_hash=? AND record=?',
          )
          .run(hash, persistedRecord).changes !== 1
      )
        throw new ApplicationSessionRefusal('invalid');
    });
    // Local continuation removal precedes the provider await. An uncertain
    // provider outcome never restores a potentially revoked continuation.
    await this.authentication.revokeSessionReference(
      record.providerSessionId,
      request.signal,
    );
    const provider = await this.authentication.verifySessionReference(
      record.providerSessionId,
      request.signal,
    );
    this.nativeDevice(request, record.target, record.deviceId, binding);
    if (provider.kind !== 'invalid' && provider.kind !== 'absent')
      throw new ApplicationSessionRefusal('unavailable');
    if (
      this.db
        .prepare(
          'SELECT 1 FROM application_session_native_sessions WHERE token_hash=?',
        )
        .get(hash)
    )
      throw new ApplicationSessionRefusal('unavailable');
    return { revoked: true };
  }
  async revoke(request: Request): Promise<void> {
    const account = this.account(await this.authenticate(request));
    const hash = digest(request.headers.get(APPLICATION_SESSION_HEADER)!);
    const record = this.read(hash);
    await this.authentication.revokeSessionReference(
      account.session.sessionId,
      request.signal,
    );
    this.db
      .prepare(
        "DELETE FROM application_sessions WHERE json_extract(record, '$.authorityKey')=?",
      )
      .run(record.authorityKey);
  }
  async revokeAlias(request: Request): Promise<{ revoked: true }> {
    if (!this.adoption) throw new ApplicationSessionRefusal('unsupported');
    this.account(await this.authenticate(request));
    const hash = digest(request.headers.get(APPLICATION_SESSION_HEADER)!);
    const record = this.read(hash);
    this.device(request, record.deviceId, record.principalId);
    this.assertAlias(request, record.aliasId);
    const aliasId = record.aliasId;
    const adoptionId = record.adoptionId;
    if (!aliasId || !adoptionId)
      throw new ApplicationSessionRefusal('unsupported');
    this.transaction(() => {
      if (
        this.db
          .prepare(
            "UPDATE application_session_adoptions SET state='revoking' WHERE id=? AND device_id=? AND alias_id=? AND state='active'",
          )
          .run(adoptionId, record.deviceId, aliasId).changes !== 1
      )
        throw new ApplicationSessionRefusal('invalid');
    });
    try {
      if (!this.adoption.revokeAlias(record.deviceId, aliasId))
        throw new ApplicationSessionRefusal('unavailable');
      this.removeAdoption(adoptionId);
    } catch (error) {
      if (error instanceof ApplicationSessionRefusal) throw error;
      throw new ApplicationSessionRefusal('unavailable');
    }
    return { revoked: true };
  }
  /** Server recovery only: remove one never-committed relay continuation authority. */
  discardUncommittedAuthority(
    authorityKey: string,
    enrollmentId: string,
  ): number {
    if (this.closed) throw new ApplicationSessionRefusal('unavailable');
    if (!/^[0-9a-f-]{36}$/i.test(authorityKey))
      throw new ApplicationSessionRefusal('invalid');
    return Number(
      this.db
        .prepare(
          "DELETE FROM application_sessions WHERE json_extract(record, '$.authorityKey')=? AND json_extract(record, '$.relayEnrollmentId')=?",
        )
        .run(authorityKey, relayEnrollmentId.parse(enrollmentId)).changes,
    );
  }

  /** Verify one inert continuation still matches a pending Device and approval. */
  verifyPendingRelayContinuation(input: {
    authorityKey: string;
    enrollmentId: string;
    deviceId: string;
    issuer: string;
    subject: string;
    approvalId: string;
    approvedBy: string;
    clientOrigin: string;
    keyThumbprint: string;
  }): boolean {
    return this.verifyRelayContinuation(input, this.resolvePendingRelayDevice);
  }

  /** Verify the same continuation and grant after the exact Device activates. */
  async verifyActiveRelayContinuation(input: {
    authorityKey: string;
    enrollmentId: string;
    deviceId: string;
    clientOrigin: string;
    keyThumbprint: string;
    signal: AbortSignal;
  }): Promise<boolean> {
    if (this.closed || input.signal.aborted) return false;
    const parsed = z
      .object({
        authorityKey: z.string().uuid(),
        enrollmentId: relayEnrollmentId,
        deviceId: z.string().uuid(),
        clientOrigin: z.string().url(),
        keyThumbprint: opaque,
      })
      .safeParse(input);
    if (!parsed.success) return false;
    const row = this.db
      .prepare(
        "SELECT record FROM application_sessions WHERE json_extract(record, '$.authorityKey')=? AND json_extract(record, '$.relayEnrollmentId')=?",
      )
      .get(input.authorityKey, input.enrollmentId);
    if (typeof row?.record !== 'string') return false;
    const persistedRecord = row.record;
    let raw: unknown;
    try {
      raw = JSON.parse(persistedRecord);
    } catch {
      return false;
    }
    const continuation = continuationRecord.safeParse(raw);
    if (
      !continuation.success ||
      continuation.data.expiresAt <= this.now() ||
      continuation.data.authorityKey !== parsed.data.authorityKey ||
      continuation.data.relayEnrollmentId !== parsed.data.enrollmentId ||
      continuation.data.deviceId !== parsed.data.deviceId ||
      continuation.data.origin !== parsed.data.clientOrigin ||
      continuation.data.keyThumbprint !== parsed.data.keyThumbprint ||
      !continuation.data.relayApprovalId ||
      !continuation.data.relayApprovedBy
    )
      return false;
    const assertion = this.resolveActiveRelayDevice?.(
      parsed.data.deviceId,
      parsed.data.enrollmentId,
    );
    try {
      this.assertPendingRelayDevice(
        assertion,
        parsed.data.deviceId,
        parsed.data.enrollmentId,
        continuation.data.issuer,
        continuation.data.relaySubject!,
        continuation.data.relayApprovalId,
        continuation.data.relayApprovedBy,
      );
    } catch {
      return false;
    }
    const active = await this.authentication.verifySessionReference(
      continuation.data.sessionId,
      input.signal,
    );
    if (this.closed || input.signal.aborted || active.kind !== 'authenticated')
      return false;
    if (
      active.issuer !== continuation.data.issuer ||
      active.session.subject !== continuation.data.relaySubject
    )
      return false;
    const currentRow = this.db
      .prepare(
        "SELECT record FROM application_sessions WHERE json_extract(record, '$.authorityKey')=? AND json_extract(record, '$.relayEnrollmentId')=?",
      )
      .get(parsed.data.authorityKey, parsed.data.enrollmentId);
    if (
      currentRow?.record !== persistedRecord ||
      continuation.data.expiresAt <= this.now()
    )
      return false;
    const currentDevice = this.resolveActiveRelayDevice?.(
      parsed.data.deviceId,
      parsed.data.enrollmentId,
    );
    try {
      this.assertPendingRelayDevice(
        currentDevice,
        parsed.data.deviceId,
        parsed.data.enrollmentId,
        continuation.data.issuer,
        continuation.data.relaySubject!,
        continuation.data.relayApprovalId,
        continuation.data.relayApprovedBy,
      );
    } catch {
      return false;
    }
    return !this.closed && !input.signal.aborted;
  }

  private verifyRelayContinuation(
    input: {
      authorityKey: string;
      enrollmentId: string;
      deviceId: string;
      issuer: string;
      subject: string;
      approvalId: string;
      approvedBy: string;
      clientOrigin: string;
      keyThumbprint: string;
    },
    resolveDevice:
      | ApplicationSessionService['resolvePendingRelayDevice']
      | ApplicationSessionService['resolveActiveRelayDevice'],
  ): boolean {
    if (this.closed) return false;
    const parsed = z
      .object({
        authorityKey: z.string().uuid(),
        enrollmentId: relayEnrollmentId,
        deviceId: z.string().uuid(),
        issuer: z.string().min(1).max(512),
        subject: z.string().min(1).max(2048),
        approvalId: z.string().uuid(),
        approvedBy: z.string().min(1).max(512),
        clientOrigin: z.string().url(),
        keyThumbprint: opaque,
      })
      .safeParse(input);
    if (!parsed.success) return false;
    const row = this.db
      .prepare(
        "SELECT record FROM application_sessions WHERE json_extract(record, '$.authorityKey')=? AND json_extract(record, '$.relayEnrollmentId')=?",
      )
      .get(parsed.data.authorityKey, parsed.data.enrollmentId);
    if (typeof row?.record !== 'string') return false;
    let raw: unknown;
    try {
      raw = JSON.parse(row.record);
    } catch {
      return false;
    }
    const continuation = continuationRecord.safeParse(raw);
    if (
      !continuation.success ||
      continuation.data.expiresAt <= this.now() ||
      continuation.data.authorityKey !== parsed.data.authorityKey ||
      continuation.data.relayEnrollmentId !== parsed.data.enrollmentId ||
      continuation.data.deviceId !== parsed.data.deviceId ||
      continuation.data.issuer !== parsed.data.issuer ||
      continuation.data.relaySubject !== parsed.data.subject ||
      continuation.data.relayApprovalId !== parsed.data.approvalId ||
      continuation.data.relayApprovedBy !== parsed.data.approvedBy ||
      continuation.data.origin !== parsed.data.clientOrigin ||
      continuation.data.keyThumbprint !== parsed.data.keyThumbprint
    )
      return false;
    const assertion = resolveDevice?.(
      parsed.data.deviceId,
      parsed.data.enrollmentId,
    );
    try {
      this.assertPendingRelayDevice(
        assertion,
        parsed.data.deviceId,
        parsed.data.enrollmentId,
        parsed.data.issuer,
        parsed.data.subject,
        parsed.data.approvalId,
        parsed.data.approvedBy,
      );
      return true;
    } catch {
      return false;
    }
  }
  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
  private async issue(
    challenge: Challenge | Continuation,
    account: Authenticated,
    authorityKey: string = randomUUID(),
    rotateRelayTokenHash?: string,
    adoptionId?: string,
  ): Promise<ApplicationSessionContinuation> {
    const relayEnrollmentId =
      'relayEnrollmentId' in challenge
        ? challenge.relayEnrollmentId
        : undefined;
    if (!!relayEnrollmentId !== !!rotateRelayTokenHash)
      throw new ApplicationSessionRefusal('invalid');
    const credential = randomBytes(32).toString('base64url');
    const keyThumbprint = challenge.keyThumbprint;
    const expiresAt = Math.min(
      this.now() + 15 * 60_000,
      Date.parse(account.session.expiresAt),
    );
    const record: Continuation = {
      ...challenge,
      expiresAt,
      issuer: account.issuer,
      sessionId: account.session.sessionId,
      principalId: account.principal.id,
      authorityKey,
      keyThumbprint,
      nonce: randomBytes(32).toString('base64url'),
      ...(adoptionId ? { adoptionId } : {}),
    };
    this.transaction(() => {
      this.prune();
      if (rotateRelayTokenHash && relayEnrollmentId) {
        const previousRow = this.db
          .prepare(
            'SELECT record FROM application_sessions WHERE token_hash=? AND expires_at>? ',
          )
          .get(rotateRelayTokenHash, this.now());
        const previous = this.parse(previousRow?.record, continuationRecord);
        if (
          previous.relayEnrollmentId !== relayEnrollmentId ||
          previous.authorityKey !== authorityKey ||
          previous.deviceId !== record.deviceId ||
          previous.issuer !== record.issuer ||
          previous.principalId !== record.principalId ||
          // verifySessionReference refuses a changed sessionId as a conflicting identity.
          previous.sessionId !== record.sessionId ||
          previous.keyThumbprint !== record.keyThumbprint ||
          previous.nonce !== challenge.nonce ||
          previous.relayApprovalId !== record.relayApprovalId ||
          previous.relayApprovedBy !== record.relayApprovedBy ||
          previous.relaySubject !== record.relaySubject
        )
          throw new ApplicationSessionRefusal('invalid');
        if (
          this.db
            .prepare(
              "DELETE FROM application_sessions WHERE token_hash=? AND json_extract(record, '$.authorityKey')=? AND json_extract(record, '$.relayEnrollmentId')=?",
            )
            .run(rotateRelayTokenHash, authorityKey, relayEnrollmentId)
            .changes !== 1
        )
          throw new ApplicationSessionRefusal('invalid');
        this.db
          .prepare('DELETE FROM application_session_proofs WHERE token_hash=?')
          .run(rotateRelayTokenHash);
      }
      const count = this.db
        .prepare('SELECT count(*) AS n FROM application_sessions')
        .get()?.n;
      if (typeof count !== 'number' || count >= 10_000)
        throw new ApplicationSessionRefusal('unavailable');
      this.db
        .prepare('INSERT INTO application_sessions VALUES (?,?,?)')
        .run(digest(credential), expiresAt, JSON.stringify(record));
      if (adoptionId !== undefined) {
        if (!record.aliasId) throw new ApplicationSessionRefusal('unavailable');
        if (
          this.db
            .prepare(
              "UPDATE application_session_adoptions SET state='issued' WHERE id=? AND device_id=? AND alias_id=? AND state='prepared'",
            )
            .run(adoptionId, record.deviceId, record.aliasId).changes !== 1
        )
          throw new ApplicationSessionRefusal('unavailable');
      }
    });
    return {
      version: APPLICATION_SESSION_VERSION,
      credential,
      authorityKey,
      stationId: this.stationId,
      deviceId: record.deviceId,
      principal: account.principal,
      requestOrigin: this.requestOrigin,
      clientOrigin: record.origin,
      keyThumbprint,
      nonce: record.nonce,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }
  private read(hash: string): Continuation {
    if (this.closed) throw new ApplicationSessionRefusal('unavailable');
    const row = this.db
      .prepare(
        'SELECT record FROM application_sessions WHERE token_hash=? AND expires_at>?',
      )
      .get(hash, this.now());
    const value = this.parse(row?.record, continuationRecord);
    if (value.expiresAt <= this.now())
      throw new ApplicationSessionRefusal('invalid');
    return value;
  }
  private async proof(
    request: Request,
    proof: string,
    record: Challenge,
    purpose: 'request' | 'exchange' | 'login' | 'adopt-cookie',
    credential?: string,
  ): Promise<string> {
    if (proof.length > 4096 || request.signal.aborted)
      throw new ApplicationSessionRefusal('invalid');
    try {
      const key = await importJWK(record.key, 'ES256');
      const { payload, protectedHeader } = await jwtVerify(proof, key, {
        algorithms: ['ES256'],
        typ: APPLICATION_SESSION_PROOF_TYPE,
        maxTokenAge: 60,
        clockTolerance: 5,
        currentDate: new Date(this.now()),
      });
      z.object({
        alg: z.literal('ES256'),
        typ: z.literal(APPLICATION_SESSION_PROOF_TYPE),
      })
        .strict()
        .parse(protectedHeader);
      const claims = z
        .object({
          v: z.literal(APPLICATION_SESSION_VERSION),
          stationId: z.string(),
          purpose: z.enum(['request', 'exchange', 'login', 'adopt-cookie']),
          nonce: opaque,
          htm: z.string(),
          htu: z.string(),
          ath: opaque.optional(),
          jti: z.string().min(22).max(128),
          iat: z.number().int(),
        })
        .strict()
        .parse(payload);
      const url = new URL(request.url);
      const target = this.requestOrigin + url.pathname + url.search;
      if (
        claims.stationId !== this.stationId ||
        claims.purpose !== purpose ||
        claims.nonce !== record.nonce ||
        claims.htm !== request.method ||
        claims.htu !== target ||
        claims.ath !== (credential ? digest(credential) : undefined)
      )
        throw new ApplicationSessionRefusal('invalid');
      return claims.jti;
    } catch {
      throw new ApplicationSessionRefusal('invalid');
    }
  }
  private nativeTarget(
    request: Request,
    expected?: NativeApplicationSessionTargetV1,
  ): NativeApplicationSessionTargetV1 {
    if (this.closed || request.signal.aborted)
      throw new ApplicationSessionRefusal('unavailable');
    const facts = this.readNativeRequest(request);
    if (
      !facts ||
      request.headers.has('origin') ||
      typeof facts.isCurrent !== 'function' ||
      !facts.isCurrent() ||
      !facts.connectionId ||
      !facts.connectionEnrollmentId ||
      !Number.isSafeInteger(facts.routingGeneration) ||
      facts.routingGeneration < 0
    )
      throw new ApplicationSessionRefusal('invalid');
    if (
      new URL(facts.requestOrigin).origin !== facts.requestOrigin ||
      new URL(request.url).origin !== facts.requestOrigin
    )
      throw new ApplicationSessionRefusal('invalid');
    const parsed = nativeTarget.parse({
      kind: 'station-native',
      stationId: facts.stationId,
      audience: facts.requestOrigin,
      surface: facts.surface,
    });
    if (parsed.stationId !== this.stationId || !facts.isCurrent())
      throw new ApplicationSessionRefusal('invalid');
    if (
      expected &&
      (expected.kind !== parsed.kind ||
        expected.stationId !== parsed.stationId ||
        expected.audience !== parsed.audience ||
        expected.surface.appIdentifier !== parsed.surface.appIdentifier ||
        expected.surface.channel !== parsed.surface.channel ||
        expected.surface.clientInstanceId !== parsed.surface.clientInstanceId ||
        expected.surface.keyThumbprint !== parsed.surface.keyThumbprint)
    )
      throw new ApplicationSessionRefusal('invalid');
    return parsed;
  }

  private sameNativeTarget(
    left: NativeApplicationSessionTargetV1,
    right: NativeApplicationSessionTargetV1,
  ): boolean {
    return (
      left.kind === right.kind &&
      left.stationId === right.stationId &&
      left.audience === right.audience &&
      left.surface.kind === right.surface.kind &&
      left.surface.appIdentifier === right.surface.appIdentifier &&
      left.surface.channel === right.surface.channel &&
      left.surface.clientInstanceId === right.surface.clientInstanceId &&
      left.surface.keyThumbprint === right.surface.keyThumbprint
    );
  }

  private requireNativeControlPath(request: Request, path: string): void {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== path || url.search !== '')
      throw new ApplicationSessionRefusal('invalid');
  }

  private async nativeAccount(
    providerSessionId: string,
    signal: AbortSignal,
  ): Promise<Authenticated> {
    if (this.closed || signal.aborted)
      throw new ApplicationSessionRefusal('unavailable');
    const sessionId = z.string().min(1).max(512).parse(providerSessionId);
    const result = this.account(
      await this.authentication.verifySessionReference(sessionId, signal),
    );
    if (
      result.session.sessionId !== sessionId ||
      !result.session.subject ||
      !result.issuer
    )
      throw new ApplicationSessionRefusal('invalid');
    return result;
  }

  private nativeDevice(
    request: Request,
    target: NativeApplicationSessionTargetV1,
    expectedDeviceId: string | undefined,
    account?: NativeAccountBinding,
  ): PairedDevice {
    this.nativeTarget(request, target);
    let device: PairedDevice;
    if (request.headers.has(NATIVE_DEVICE_PROOF_HEADER)) {
      // A proof attempt resolves its Device ONLY through the injected
      // native authority; a callback failure never falls through to the
      // bearer path. Expected ID and account binding are rechecked here on
      // every call, including after every provider await.
      const resolved = this.resolveNativeProofDevice?.(request);
      if (
        !resolved ||
        resolved.device.kind !== 'device' ||
        (expectedDeviceId && resolved.device.id !== expectedDeviceId)
      )
        throw new ApplicationSessionRefusal('invalid');
      device = resolved.device;
    } else {
      device = this.device(request, expectedDeviceId, account?.principalId);
    }
    const current = this.nativeAccountBinding(device);
    if (
      account &&
      (current.issuer !== account.issuer ||
        current.subject !== account.subject ||
        current.principalId !== account.principalId)
    )
      throw new ApplicationSessionRefusal('invalid');
    return device;
  }

  private nativeAccountBinding(device: PairedDevice): NativeAccountBinding {
    const binding = device.principalBinding;
    if (!binding || !('kind' in binding) || binding.kind !== 'account')
      throw new ApplicationSessionRefusal('invalid');
    return {
      issuer: binding.issuer,
      subject: binding.subject,
      principalId: deploymentAccountPrincipal(
        binding.issuer,
        binding.subject,
        binding.displayName,
      ).id,
    };
  }

  private async nativeProof(
    request: Request,
    signed: string,
    record: ParsedNativeChallenge | NativeContinuationRecord,
    purpose: 'exchange' | 'request',
    binding: {
      challengeId?: string;
      credentialsHash?: string;
      credential?: string;
    },
  ): Promise<string> {
    if (signed.length > 4096 || request.signal.aborted)
      throw new ApplicationSessionRefusal('invalid');
    try {
      const key = await importJWK(record.key, 'ES256');
      const { payload, protectedHeader } = await jwtVerify(signed, key, {
        algorithms: ['ES256'],
        typ: APPLICATION_SESSION_NATIVE_PROOF_TYPE,
        maxTokenAge: 60,
        clockTolerance: 5,
        currentDate: new Date(this.now()),
      });
      z.object({
        alg: z.literal('ES256'),
        typ: z.literal(APPLICATION_SESSION_NATIVE_PROOF_TYPE),
      })
        .strict()
        .parse(protectedHeader);
      const claims = z
        .object({
          version: z.literal(APPLICATION_SESSION_NATIVE_VERSION),
          purpose: z.enum(['exchange', 'request']),
          aud: z
            .string()
            .url()
            .refine((value) => new URL(value).origin === value),
          stationId: z.string(),
          surface: nativeSurface,
          deviceId: z.string().uuid(),
          nonce: opaque,
          method: z.string().min(1).max(16),
          path: z.string().min(1).max(2048),
          credentialHash: opaque.optional(),
          challengeIdHash: opaque.optional(),
          credentialsHash: opaque.optional(),
          jti: z.string().min(22).max(128),
          iat: z.number().int(),
        })
        .strict()
        .parse(payload) satisfies NativeApplicationSessionProofClaimsV1;
      const expectedPath =
        new URL(request.url).pathname + new URL(request.url).search;
      if (
        claims.version !== APPLICATION_SESSION_NATIVE_VERSION ||
        claims.purpose !== purpose ||
        claims.aud !== record.target.audience ||
        new URL(request.url).origin !== record.target.audience ||
        claims.stationId !== record.target.stationId ||
        claims.surface.appIdentifier !== record.target.surface.appIdentifier ||
        claims.surface.channel !== record.target.surface.channel ||
        claims.surface.clientInstanceId !==
          record.target.surface.clientInstanceId ||
        claims.surface.keyThumbprint !== record.target.surface.keyThumbprint ||
        claims.deviceId !== record.deviceId ||
        claims.nonce !== record.nonce ||
        claims.method !== request.method.toUpperCase() ||
        claims.path !== expectedPath ||
        claims.credentialHash !==
          (binding.credential ? digest(binding.credential) : undefined) ||
        claims.challengeIdHash !==
          (binding.challengeId ? digest(binding.challengeId) : undefined) ||
        claims.credentialsHash !==
          (binding.credentialsHash ? binding.credentialsHash : undefined)
      )
        throw new ApplicationSessionRefusal('invalid');
      return claims.jti;
    } catch {
      throw new ApplicationSessionRefusal('invalid');
    }
  }
  private device(
    request: Request,
    expected?: string,
    principalId?: string,
  ): PairedDevice {
    if (this.closed || request.signal.aborted)
      throw new ApplicationSessionRefusal('unavailable');
    const bearer = parseStrictBearer(
      request.headers.get('Authorization') ?? undefined,
    );
    if (!bearer) throw new ApplicationSessionRefusal('invalid');
    return this.deviceCredential(bearer, expected, principalId);
  }
  private deviceCredential(
    credential: string,
    expected?: string,
    principalId?: string,
  ): PairedDevice {
    if (this.closed) throw new ApplicationSessionRefusal('unavailable');
    const device = this.identifyDevice(credential);
    if (device?.kind !== 'device' || (expected && device.id !== expected))
      throw new ApplicationSessionRefusal('invalid');
    const binding = device.principalBinding;
    const accountBinding =
      binding && 'kind' in binding && binding.kind === 'account'
        ? binding
        : undefined;
    const ingressBinding =
      binding && !('kind' in binding) ? binding : undefined;
    const bindingPrincipalId = accountBinding
      ? deploymentAccountPrincipal(
          accountBinding.issuer,
          accountBinding.subject,
          accountBinding.displayName,
        ).id
      : ingressBinding
        ? humanPrincipal(
            ingressBinding.provider,
            ingressBinding.subject,
            ingressBinding.subject,
          ).id
        : undefined;
    if (bindingPrincipalId && principalId && bindingPrincipalId !== principalId)
      throw new ApplicationSessionRefusal('invalid');
    return device;
  }
  private cookieAdoptionOrigin(request: Request): string {
    if (
      this.closed ||
      request.signal.aborted ||
      request.method !== 'POST' ||
      new URL(this.requestOrigin).protocol !== 'https:' ||
      request.headers.get('Origin') !== this.requestOrigin ||
      request.headers.has('Authorization') ||
      request.headers.has(APPLICATION_SESSION_HEADER) ||
      request.headers.has(APPLICATION_SESSION_PROOF_HEADER)
    )
      throw new ApplicationSessionRefusal('origin_forbidden');
    return this.requestOrigin;
  }
  private cookieDevice(request: Request): {
    credential: string;
    device: PairedDevice;
  } {
    if (!this.adoption) throw new ApplicationSessionRefusal('unsupported');
    const credential = this.adoption.readSecureDeviceCookie(request);
    if (!credential) throw new ApplicationSessionRefusal('invalid');
    const device = this.deviceCredential(credential);
    if (this.credentialAliasId(credential) !== undefined)
      throw new ApplicationSessionRefusal('invalid');
    return { credential, device };
  }
  private async currentProviderSession(
    request: Request,
  ): Promise<Authenticated> {
    const observed = this.account(
      await this.authentication.authenticate(request),
    );
    const current = this.account(
      await this.authentication.verifySessionReference(
        observed.session.sessionId,
        request.signal,
      ),
    );
    if (
      current.session.sessionId !== observed.session.sessionId ||
      current.issuer !== observed.issuer ||
      current.principal.id !== observed.principal.id
    )
      throw new ApplicationSessionRefusal('invalid');
    return current;
  }
  private removeAdoption(adoptionId: string): void {
    this.transaction(() => {
      const sessions = this.db
        .prepare(
          "SELECT token_hash FROM application_sessions WHERE json_extract(record, '$.adoptionId')=?",
        )
        .all(adoptionId);
      for (const session of sessions)
        this.db
          .prepare('DELETE FROM application_session_proofs WHERE token_hash=?')
          .run(session.token_hash);
      this.db
        .prepare(
          "DELETE FROM application_sessions WHERE json_extract(record, '$.adoptionId')=?",
        )
        .run(adoptionId);
      this.db
        .prepare('DELETE FROM application_session_adoptions WHERE id=?')
        .run(adoptionId);
    });
  }
  private recoverInterruptedAdoptions(): void {
    const pending = this.db
      .prepare(
        "SELECT id, device_id, alias_id FROM application_session_adoptions WHERE state IN ('prepared','issued','revoking') ORDER BY id",
      )
      .all();
    if (pending.length && !this.adoption)
      throw new ApplicationSessionRefusal('unavailable');
    for (const row of pending) {
      if (
        typeof row.id !== 'string' ||
        typeof row.device_id !== 'string' ||
        typeof row.alias_id !== 'string'
      )
        throw new ApplicationSessionRefusal('unavailable');
      try {
        this.adoption!.revokeAlias(row.device_id, row.alias_id);
        this.removeAdoption(row.id);
      } catch {
        throw new ApplicationSessionRefusal('unavailable');
      }
    }
  }
  private currentAliasId(request: Request): string | undefined {
    const bearer = parseStrictBearer(
      request.headers.get('Authorization') ?? undefined,
    );
    if (!bearer) return undefined;
    const aliasId = this.credentialAliasId(bearer);
    if (aliasId !== undefined && !z.string().uuid().safeParse(aliasId).success)
      throw new ApplicationSessionRefusal('invalid');
    return aliasId;
  }
  private assertAlias(request: Request, expected?: string): void {
    if (this.currentAliasId(request) !== expected)
      throw new ApplicationSessionRefusal('invalid');
  }
  private activeAdoptionId(
    deviceId: string,
    aliasId?: string,
  ): string | undefined {
    if (!aliasId || !this.adoption) return undefined;
    const row = this.db
      .prepare(
        "SELECT id FROM application_session_adoptions WHERE device_id=? AND alias_id=? AND state IN ('issued','active') AND expires_at>?",
      )
      .get(deviceId, aliasId, this.now());
    if (row === undefined) return undefined;
    if (typeof row.id !== 'string')
      throw new ApplicationSessionRefusal('unavailable');
    return row.id;
  }
  private assertAdoptionBinding(
    deviceId: string,
    aliasId: string | undefined,
    expectedAdoptionId: string | undefined,
  ): void {
    if (this.activeAdoptionId(deviceId, aliasId) !== expectedAdoptionId)
      throw new ApplicationSessionRefusal('invalid');
  }
  private origin(request: Request): string {
    const origin = request.headers.get('Origin');
    if (!origin || !this.origins.includes(origin))
      throw new ApplicationSessionRefusal('origin_forbidden');
    return origin;
  }
  private account(value: ResolvedDeploymentAuthentication): Authenticated {
    if (value.kind !== 'authenticated')
      throw new ApplicationSessionRefusal(
        value.kind === 'unavailable' ? 'unavailable' : 'invalid',
      );
    return value;
  }
  private assertPendingRelayDevice(
    assertion: PendingRelayDeviceAssertion | null | undefined,
    deviceId: string,
    enrollmentId: string,
    issuer: string,
    subject: string,
    approvalId: string,
    approvedBy: string,
  ): asserts assertion is PendingRelayDeviceAssertion {
    if (
      !assertion ||
      assertion.deviceId !== deviceId ||
      assertion.enrollmentId !== enrollmentId ||
      assertion.issuer !== issuer ||
      assertion.subject !== subject ||
      assertion.approvalId !== approvalId ||
      assertion.approvedBy !== approvedBy ||
      assertion.scope.length !== 1 ||
      assertion.scope[0] !== PAIRING_SCOPE_ORCHESTRATION_READ
    )
      throw new ApplicationSessionRefusal('invalid');
  }
  private parse<T extends z.ZodTypeAny>(value: unknown, schema: T): z.infer<T> {
    if (value === undefined) throw new ApplicationSessionRefusal('invalid');
    if (typeof value !== 'string')
      throw new ApplicationSessionRefusal('unavailable');
    try {
      return schema.parse(JSON.parse(value));
    } catch {
      throw new ApplicationSessionRefusal('unavailable');
    }
  }
  private prune() {
    for (const table of [
      'application_session_challenges',
      'application_sessions',
      'application_session_proofs',
      'application_session_adoptions',
      'application_session_native_challenges',
      'application_session_native_sessions',
      'application_session_native_proofs',
    ])
      this.db
        .prepare(`DELETE FROM ${table} WHERE expires_at<=?`)
        .run(this.now());
  }
  private markAdoptionActive(record: Continuation): void {
    const adoptionId = record.adoptionId;
    const aliasId = record.aliasId;
    if (!adoptionId) return;
    if (!aliasId) throw new ApplicationSessionRefusal('invalid');
    this.transaction(() => {
      if (
        this.db
          .prepare(
            "UPDATE application_session_adoptions SET state='active' WHERE id=? AND device_id=? AND alias_id=? AND state IN ('issued','active') AND expires_at>?",
          )
          .run(adoptionId, record.deviceId, aliasId, this.now()).changes !== 1
      )
        throw new ApplicationSessionRefusal('invalid');
    });
  }
  private transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
