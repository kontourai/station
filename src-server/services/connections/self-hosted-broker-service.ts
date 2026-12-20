import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, lstatSync, openSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { StationConnectionKeyCandidateV1 } from '@kontourai/station-contracts/connection-proof';
import { STATION_CONNECTION_PROOF_MAX_BYTES } from '@kontourai/station-contracts/connection-proof';
import {
  SELF_HOSTED_BROKER_CLIENT_GRANT_VERSION,
  SELF_HOSTED_BROKER_INVITATION_VERSION,
  SELF_HOSTED_BROKER_NATIVE_CLIENT_GRANT_VERSION,
  SELF_HOSTED_BROKER_NATIVE_CONNECTION_ANSWER_VERSION,
  SELF_HOSTED_BROKER_NATIVE_CONNECTION_OFFER_VERSION,
  SELF_HOSTED_BROKER_NATIVE_CONNECTION_OPEN_VERSION,
  SELF_HOSTED_BROKER_NATIVE_CONNECTION_OPENED_VERSION,
  SELF_HOSTED_BROKER_NATIVE_GRANT_RENEW_VERSION,
  SELF_HOSTED_BROKER_NATIVE_GRANT_RENEWED_VERSION,
  SELF_HOSTED_BROKER_NATIVE_INVITATION_REQUEST_PROOF_TYPE,
  SELF_HOSTED_BROKER_NATIVE_INVITATION_REQUEST_PROOF_VERSION,
  SELF_HOSTED_BROKER_NATIVE_INVITATION_VERSION,
  SELF_HOSTED_BROKER_NATIVE_REQUEST_PROOF_TYPE,
  SELF_HOSTED_BROKER_NATIVE_REQUEST_PROOF_VERSION,
  SELF_HOSTED_BROKER_NATIVE_SUPERSEDED_SCOPE_OBSERVE_VERSION,
  SELF_HOSTED_BROKER_NATIVE_SUPERSEDED_SCOPE_OBSERVED_VERSION,
  type SelfHostedBrokerClientGrantV1,
  type SelfHostedBrokerNativeClientGrantV2,
  type SelfHostedBrokerNativeClientSurfaceV2,
  type SelfHostedBrokerNativeConnectionAnswerV2,
  type SelfHostedBrokerNativeConnectionOfferV2,
  type SelfHostedBrokerNativeConnectionOpenedV2,
  type SelfHostedBrokerNativeConnectionOpenV2,
  type SelfHostedBrokerNativeGrantRenewedV2,
  type SelfHostedBrokerNativeGrantRenewV2,
  type SelfHostedBrokerNativeInvitationObservationProofClaimsV1,
  type SelfHostedBrokerNativeKeyCandidateOfferV1,
  type SelfHostedBrokerNativeKeyCandidateProofV1,
  type SelfHostedBrokerNativeKeyCandidateResultV1,
  type SelfHostedBrokerNativeRedemptionProofV2,
  type SelfHostedBrokerNativeRequestProofClaimsV1,
  type SelfHostedBrokerNativeRouteInvitationV2,
  type SelfHostedBrokerNativeScopeV2,
  type SelfHostedBrokerRouteInvitationV1,
  type SelfHostedBrokerScopeV1,
  type SelfHostedBrokerSupersededNativeScopeObservedV1,
} from '@kontourai/station-contracts/self-hosted-broker';
import { calculateJwkThumbprint, compactVerify, importJWK } from 'jose';
import type { BrokerIceAuthority } from './broker-ice-service.js';

const ID = /^[A-Za-z0-9_-]{8,128}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;
const SDP_LIMIT = 128 * 1024;
const INVITATION_DEFAULT_AGE_MS = 24 * 60 * 60_000;
const INVITATION_MAX_AGE_MS = Number.MAX_SAFE_INTEGER;
const GRANT_MAX_AGE_MS = 30 * 24 * 60 * 60_000;
const NATIVE_GRANT_MAX_AGE_MS = 24 * 60 * 60_000;
const NATIVE_GRANT_RENEWAL_GRACE_MS = 7 * 24 * 60 * 60_000;
const NATIVE_GRANT_RENEWAL_EARLY_WINDOW_MS = 12 * 60 * 60_000;
const NATIVE_REVOKED_GRANT_RETENTION_MS = 330_000;
const NATIVE_GRANT_RENEWAL_RECEIPTS_PER_GRANT = 16;
const NATIVE_GRANT_RENEWAL_RECEIPTS_TOTAL = 65_536;
const NATIVE_GRANTS_PER_STATION_RETAINED = 512;
const NATIVE_GRANTS_TOTAL_RETAINED = 16_384;
const NATIVE_PROOF_MAX_AGE_SECONDS = 30;
const NATIVE_PROOF_RETENTION_MS = 5 * 60_000;
const SIGNING_KEY_ID = /^[A-Za-z0-9_-]{43}$/;
const CLIENT_INSTANCE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NATIVE_RENEWAL_ID = /^[A-Za-z0-9_-]{8,128}$/;
const APP_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/;
type NativeChannel = SelfHostedBrokerNativeClientSurfaceV2['channel'];
const NATIVE_CHANNELS: ReadonlySet<NativeChannel> = new Set([
  'dev',
  'stable',
  'nightly',
]);
function isNativeChannel(value: unknown): value is NativeChannel {
  return (
    typeof value === 'string' && NATIVE_CHANNELS.has(value as NativeChannel)
  );
}

export type BrokerCredential = { id: string; secret: string };
export type BrokerCredentialBundle = {
  connector: BrokerCredential;
  routing: BrokerCredential;
};
interface LeaseRow {
  station_id: string;
  enrollment_id: string;
  generation: number;
  browser_origin: string;
  connector_id: string;
  connector_hash: Uint8Array;
  routing_id: string;
  routing_hash: Uint8Array;
  expires_at: number;
  lease_revision: number;
  last_seen_at: number | null;
  withdrawn_at: number | null;
}
interface InvitationRow {
  invitation_id: string;
  station_id: string;
  enrollment_id: string;
  generation: number;
  browser_origin: string;
  broker_origin: string;
  signing_key_id: string;
  signing_generation: number;
  secret_hash: Uint8Array;
  expires_at: number;
  grant_expires_at: number;
  consumed_at: number | null;
}
interface GrantRow {
  grant_id: string;
  invitation_id: string;
  station_id: string;
  enrollment_id: string;
  generation: number;
  browser_origin: string;
  broker_origin: string;
  signing_key_id: string;
  signing_generation: number;
  secret_hash: Uint8Array;
  issued_at: number;
  expires_at: number;
  revoked_at: number | null;
}
interface NativeInvitationRow {
  invitation_id: string;
  station_id: string;
  enrollment_id: string;
  generation: number;
  broker_origin: string;
  signing_key_id: string;
  signing_generation: number;
  app_identifier: string;
  channel: string;
  client_instance_id: string;
  key_thumbprint: string;
  secret_hash: Uint8Array;
  expires_at: number;
  grant_expires_at: number;
  consumed_at: number | null;
}
interface NativeGrantRow {
  grant_id: string;
  invitation_id: string;
  station_id: string;
  enrollment_id: string;
  generation: number;
  broker_origin: string;
  signing_key_id: string;
  signing_generation: number;
  app_identifier: string;
  channel: string;
  client_instance_id: string;
  key_thumbprint: string;
  proof_public_key: string;
  secret_hash: Uint8Array;
  issued_at: number;
  expires_at: number;
  revoked_at: number | null;
}
export function createBrokerCredentialBundle(): BrokerCredentialBundle {
  return {
    connector: {
      id: randomBytes(16).toString('base64url'),
      secret: randomBytes(32).toString('base64url'),
    },
    routing: {
      id: randomBytes(16).toString('base64url'),
      secret: randomBytes(32).toString('base64url'),
    },
  };
}
export function assertSelfHostedBrokerPlatform(platform = process.platform) {
  if (platform === 'win32')
    throw new Error(
      'self_hosted_broker_private_custody_unavailable_on_windows',
    );
  if (process.getuid === undefined)
    throw new Error('self_hosted_broker_private_custody_unavailable');
}
function posixUid() {
  assertSelfHostedBrokerPlatform();
  return process.getuid!();
}
export type BrokerScope = SelfHostedBrokerScopeV1;

export class NativeGrantRenewalConflict extends Error {
  constructor(
    readonly renewalId: string,
    readonly currentExpiresAt: number,
  ) {
    super('native_grant_renewal_conflict');
  }
}

function digest(secret: string) {
  return createHash('sha256').update(secret).digest();
}
function grantDigest(secret: string) {
  return digest(`client-grant/v1:${secret}`);
}
function invitationDigest(secret: string) {
  return digest(`route-invitation/v1:${secret}`);
}
function nativeInvitationDigest(secret: string) {
  return digest(`native-route-invitation/v2:${secret}`);
}
function nativeGrantDigest(secret: string) {
  return digest(`native-client-grant/v2:${secret}`);
}
function validateNativeScope(value: unknown): SelfHostedBrokerNativeScopeV2 {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid_native_scope');
  const scope = value as Record<string, unknown>;
  if (
    Object.keys(scope).sort().join(',') !==
    'enrollmentId,routingGeneration,stationId'
  )
    throw new Error('invalid_native_scope');
  if (typeof scope.stationId !== 'string')
    throw new Error('invalid_station_id');
  if (typeof scope.enrollmentId !== 'string')
    throw new Error('invalid_enrollment_id');
  assertText(scope.stationId, 'station_id');
  assertText(scope.enrollmentId, 'enrollment_id');
  if (
    !Number.isSafeInteger(scope.routingGeneration) ||
    (scope.routingGeneration as number) < 1
  )
    throw new Error('invalid_generation');
  return {
    stationId: scope.stationId,
    enrollmentId: scope.enrollmentId,
    routingGeneration: scope.routingGeneration as number,
  };
}
function validateNativeSurface(
  value: unknown,
): SelfHostedBrokerNativeClientSurfaceV2 {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid_native_surface');
  const surface = value as Record<string, unknown>;
  if (
    Object.keys(surface).sort().join(',') !==
    'appIdentifier,channel,clientInstanceId,keyThumbprint,kind'
  )
    throw new Error('invalid_native_surface');
  if (
    surface.kind !== 'station-native' ||
    typeof surface.appIdentifier !== 'string' ||
    !APP_IDENTIFIER.test(surface.appIdentifier) ||
    !isNativeChannel(surface.channel) ||
    typeof surface.clientInstanceId !== 'string' ||
    !CLIENT_INSTANCE_ID.test(surface.clientInstanceId) ||
    typeof surface.keyThumbprint !== 'string' ||
    !SECRET.test(surface.keyThumbprint)
  )
    throw new Error('invalid_native_surface');
  return {
    kind: 'station-native',
    appIdentifier: surface.appIdentifier,
    channel: surface.channel,
    clientInstanceId: surface.clientInstanceId,
    keyThumbprint: surface.keyThumbprint,
  };
}
function validateNativePublicKey(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid_native_proof');
  const key = value as Record<string, unknown>;
  if (
    Object.keys(key).sort().join(',') !== 'crv,kty,x,y' ||
    key.kty !== 'EC' ||
    key.crv !== 'P-256' ||
    typeof key.x !== 'string' ||
    !SECRET.test(key.x) ||
    typeof key.y !== 'string' ||
    !SECRET.test(key.y)
  )
    throw new Error('invalid_native_proof');
  return {
    jwk: { kty: 'EC' as const, crv: 'P-256' as const, x: key.x, y: key.y },
  };
}
function nativeProofPayload(
  invitation: SelfHostedBrokerNativeRouteInvitationV2,
  nonce: string,
  purpose = 'redeem-native-route-invitation',
) {
  // Property order is the wire contract. Clients sign these exact UTF-8 bytes
  // with ES256; the invitation secret is represented only by its digest.
  return JSON.stringify({
    aud: 'station-self-hosted-broker',
    purpose,
    version: invitation.version,
    brokerOrigin: invitation.brokerOrigin,
    scope: {
      stationId: invitation.scope.stationId,
      enrollmentId: invitation.scope.enrollmentId,
      routingGeneration: invitation.scope.routingGeneration,
    },
    stationSigningKeyId: invitation.stationSigningKeyId,
    stationSigningGeneration: invitation.stationSigningGeneration,
    surface: {
      kind: invitation.surface.kind,
      appIdentifier: invitation.surface.appIdentifier,
      channel: invitation.surface.channel,
      clientInstanceId: invitation.surface.clientInstanceId,
      keyThumbprint: invitation.surface.keyThumbprint,
    },
    invitationId: invitation.invitationId,
    invitationSecretDigest: nativeInvitationDigest(
      invitation.invitationSecret,
    ).toString('base64url'),
    expiresAt: invitation.expiresAt,
    nonce,
  });
}
/** Stable signing bytes for native clients that implement the v2 broker exchange. */
export function serializeNativeBrokerRedemptionPayload(
  invitation: SelfHostedBrokerNativeRouteInvitationV2,
  nonce: string,
): Uint8Array {
  return Buffer.from(nativeProofPayload(invitation, nonce), 'utf8');
}
/** Exact ordered UTF-8 bytes; domain separation prevents a courier proof from redeeming. */
export function serializeNativeBrokerKeyCandidatePayload(
  invitation: SelfHostedBrokerNativeRouteInvitationV2,
  challenge: string,
  action: 'request' | 'read',
): Uint8Array {
  return Buffer.from(
    nativeProofPayload(invitation, challenge, `${action}-native-key-candidate`),
    'utf8',
  );
}
async function assertNativeProof(
  invitation: SelfHostedBrokerNativeRouteInvitationV2,
  value: unknown,
  candidateAction?: 'request' | 'read',
) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid_native_proof');
  const proof = value as Record<string, unknown>;
  if (
    Object.keys(proof).sort().join(',') !== 'jws,nonce,publicKey' ||
    typeof proof.nonce !== 'string' ||
    !SECRET.test(proof.nonce) ||
    typeof proof.jws !== 'string' ||
    proof.jws.length > 4096
  )
    throw new Error('invalid_native_proof');
  const { jwk } = validateNativePublicKey(proof.publicKey);
  if ((await calculateJwkThumbprint(jwk)) !== invitation.surface.keyThumbprint)
    throw new Error('invalid_native_proof');
  try {
    const key = await importJWK(jwk, 'ES256');
    const verified = await compactVerify(proof.jws, key, {
      algorithms: ['ES256'],
    });
    if (
      Object.keys(verified.protectedHeader).sort().join(',') !== 'alg,typ' ||
      verified.protectedHeader.alg !== 'ES256' ||
      verified.protectedHeader.typ !==
        (candidateAction
          ? 'station-broker-native-key-candidate+jws'
          : 'station-broker-native-redemption+jws') ||
      !timingSafeEqual(
        Buffer.from(verified.payload),
        Buffer.from(
          candidateAction
            ? serializeNativeBrokerKeyCandidatePayload(
                invitation,
                proof.nonce,
                candidateAction,
              )
            : serializeNativeBrokerRedemptionPayload(invitation, proof.nonce),
        ),
      )
    )
      throw new Error('invalid_native_proof');
    return jwk;
  } catch {
    throw new Error('invalid_native_proof');
  }
}
function assertPrivateFile(path: string) {
  const file = lstatSync(path);
  if (
    !file.isFile() ||
    file.isSymbolicLink() ||
    file.nlink !== 1 ||
    file.uid !== posixUid() ||
    (file.mode & 0o077) !== 0
  )
    throw new Error('broker_database_must_be_private');
}
function assertText(value: string, name: string) {
  if (!ID.test(value)) throw new Error(`invalid_${name}`);
}
function canonicalBrokerOrigin(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('invalid_broker_origin');
  }
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (
    url.origin !== value ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback))
  )
    throw new Error('invalid_broker_origin');
  return url.origin;
}
export function validateBrokerScope(value: unknown): BrokerScope {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid_scope');
  const scope = value as Record<string, unknown>;
  if (
    Object.keys(scope).sort().join(',') !==
    'browserOrigin,enrollmentId,routingGeneration,stationId'
  )
    throw new Error('invalid_scope');
  if (
    typeof scope.stationId !== 'string' ||
    typeof scope.enrollmentId !== 'string'
  )
    throw new Error('invalid_scope');
  assertText(scope.stationId, 'station_id');
  assertText(scope.enrollmentId, 'enrollment_id');
  if (
    !Number.isSafeInteger(scope.routingGeneration) ||
    (scope.routingGeneration as number) < 1
  )
    throw new Error('invalid_generation');
  if (typeof scope.browserOrigin !== 'string')
    throw new Error('invalid_browser_origin');
  let origin: URL;
  try {
    origin = new URL(scope.browserOrigin);
  } catch {
    throw new Error('invalid_browser_origin');
  }
  const loopback =
    origin.hostname === '127.0.0.1' ||
    origin.hostname === '[::1]' ||
    origin.hostname === 'localhost';
  if (
    origin.origin !== scope.browserOrigin ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    !(origin.protocol === 'https:' || (origin.protocol === 'http:' && loopback))
  )
    throw new Error('invalid_browser_origin');
  return {
    stationId: scope.stationId,
    enrollmentId: scope.enrollmentId,
    routingGeneration: scope.routingGeneration as number,
    browserOrigin: scope.browserOrigin,
  };
}

function checkBrokerDatabase(path: string, create: boolean) {
  assertSelfHostedBrokerPlatform();
  if (!isAbsolute(path))
    throw new Error('broker_database_path_must_be_absolute');
  const parent = lstatSync(dirname(path));
  if (
    !parent.isDirectory() ||
    parent.isSymbolicLink() ||
    parent.uid !== posixUid() ||
    (parent.mode & 0o077) !== 0
  )
    throw new Error('broker_database_parent_must_be_private');
  if (!create) assertPrivateFile(path);
  else {
    try {
      closeSync(openSync(path, 'wx', 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      assertPrivateFile(path);
    }
  }
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try {
      assertPrivateFile(path + suffix);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

function authenticatedLease(
  db: DatabaseSync,
  scope: BrokerScope,
  credential: BrokerCredential,
  kind: 'connector' | 'routing',
) {
  scope = validateBrokerScope(scope);
  assertText(credential.id, 'credential_id');
  const row = db
    .prepare(`SELECT * FROM broker_leases WHERE station_id=?`)
    .get(scope.stationId) as LeaseRow | undefined;
  const hash = row?.[`${kind}_hash`] as Uint8Array | undefined;
  if (
    !row ||
    row.enrollment_id !== scope.enrollmentId ||
    row.generation !== scope.routingGeneration ||
    row.browser_origin !== scope.browserOrigin ||
    row[`${kind}_id`] !== credential.id ||
    !hash ||
    !timingSafeEqual(Buffer.from(hash), digest(credential.secret))
  )
    throw new Error('broker_credential_refused');
  return row;
}

/** Local operator diagnostic. No provisioning, migration, renewal or maintenance. */
export function inspectBrokerLease(
  path: string,
  scope: BrokerScope,
  routing: BrokerCredential,
) {
  checkBrokerDatabase(path, false);
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  try {
    db.exec('BEGIN');
    const version = db.prepare('PRAGMA user_version').get()?.user_version;
    if (
      db.prepare('PRAGMA application_id').get()?.application_id !==
        0x53544252 ||
      (version !== 7 && version !== 8)
    )
      throw new Error('broker_database_schema_refused');
    const lease = authenticatedLease(db, scope, routing, 'routing');
    const pausedUntil =
      version === 8
        ? db
            .prepare(
              'SELECT expires_at FROM broker_pauses WHERE station_id=? AND generation=?',
            )
            .get(scope.stationId, scope.routingGeneration)?.expires_at
        : undefined;
    const expiresAt =
      typeof pausedUntil === 'number' ? pausedUntil : lease.expires_at;
    const now = Date.now();
    let state: string;
    if (lease.withdrawn_at !== null) state = 'withdrawn';
    else if (expiresAt <= now)
      state = lease.last_seen_at === null ? 'initial_lease_expired' : 'expired';
    else if (pausedUntil !== undefined) state = 'paused';
    else if (lease.last_seen_at === null) state = 'awaiting_registration';
    else state = lease.last_seen_at + 30_000 > now ? 'online' : 'offline';
    return {
      state,
      routingGeneration: lease.generation,
      revision: lease.lease_revision,
      lastSeenAt: lease.last_seen_at,
      expiresAt,
    };
  } finally {
    db.close();
  }
}

/** Metadata-only broker authority. It never stores Station credentials, account identity or content. */
export class SelfHostedBrokerService {
  private readonly db: DatabaseSync;
  private transactionDepth = 0;
  // Ephemeral discovery is allowed to disappear on restart. Entries remain as
  // replay tombstones until invitation expiry; no secret or grant is retained.
  private readonly keyCandidates = new Map<
    string,
    {
      offer: SelfHostedBrokerNativeKeyCandidateOfferV1;
      invitationExpiresAt: number;
      refused: boolean;
      candidate: StationConnectionKeyCandidateV1 | null;
    }
  >();
  private nativeConnectionMaintenance: NodeJS.Timeout | undefined;
  constructor(
    path: string,
    private readonly now = () => Date.now(),
  ) {
    checkBrokerDatabase(path, true);
    this.db = new DatabaseSync(path, { timeout: 5000 });
    const application = this.db.prepare('PRAGMA application_id').get() as {
      application_id: number;
    };
    const tables = this.db
      .prepare("SELECT count(*) count FROM sqlite_master WHERE type='table'")
      .get() as { count: number };
    if (
      application.application_id !== 0 &&
      application.application_id !== 0x53544252
    ) {
      this.db.close();
      throw new Error('broker_database_schema_refused');
    }
    const version = this.db.prepare('PRAGMA user_version').get() as {
      user_version: number;
    };
    if (![0, 1, 2, 3, 4, 5, 6, 7, 8].includes(version.user_version)) {
      this.db.close();
      throw new Error('broker_database_version_refused');
    }
    if (version.user_version === 0 && tables.count !== 0) {
      this.db.close();
      throw new Error('broker_database_schema_refused');
    }
    if (version.user_version > 0) {
      const expected =
        version.user_version === 1
          ? ['broker_leases', 'broker_connections']
          : [
              'broker_leases',
              'broker_connections',
              'broker_route_invitations',
              'broker_client_grants',
              'broker_connection_owners',
              ...(version.user_version >= 3
                ? [
                    'broker_native_route_invitations',
                    'broker_native_client_grants',
                  ]
                : []),
              ...(version.user_version >= 4
                ? ['broker_native_connections']
                : []),
              ...(version.user_version >= 5
                ? ['broker_native_request_proofs']
                : []),
              ...(version.user_version >= 8 ? ['broker_pauses'] : []),
              ...(version.user_version >= 7
                ? ['broker_native_invitation_request_proofs']
                : []),
              ...(version.user_version >= 6
                ? ['broker_native_grant_renewals']
                : []),
            ];
      const present = this.db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as { name: string }[];
      if (
        application.application_id !== 0x53544252 ||
        expected.some(
          (name) => !present.some((table) => table.name === name),
        ) ||
        present.some((table) => !expected.includes(table.name))
      ) {
        this.db.close();
        throw new Error('broker_database_schema_refused');
      }
    }
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON');
    // Versions 2, 3 and 4 add only tables. Legacy pending rows have no
    // client-grant owner, so they remain usable solely by the legacy operator
    // routing key. Native grants have separate tables and are never accepted
    // by v1 signaling. DDL and version marker commit together.
    try {
      this.db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS broker_leases(
        station_id TEXT PRIMARY KEY, enrollment_id TEXT NOT NULL, generation INTEGER NOT NULL,
        browser_origin TEXT NOT NULL, connector_id TEXT NOT NULL, connector_hash BLOB NOT NULL,
        routing_id TEXT NOT NULL, routing_hash BLOB NOT NULL,
        expires_at INTEGER NOT NULL, lease_revision INTEGER NOT NULL, last_seen_at INTEGER, withdrawn_at INTEGER);
      CREATE TABLE IF NOT EXISTS broker_connections(
        station_id TEXT NOT NULL, enrollment_id TEXT NOT NULL, generation INTEGER NOT NULL,
        client_id TEXT NOT NULL, nonce TEXT NOT NULL, offer_sdp TEXT NOT NULL, answer_sdp TEXT,
        station_proof TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        PRIMARY KEY(station_id, client_id, nonce));
      CREATE INDEX IF NOT EXISTS broker_connection_expiry ON broker_connections(expires_at);
      CREATE TABLE IF NOT EXISTS broker_route_invitations(
        invitation_id TEXT PRIMARY KEY, station_id TEXT NOT NULL,
        enrollment_id TEXT NOT NULL, generation INTEGER NOT NULL,
        browser_origin TEXT NOT NULL, broker_origin TEXT NOT NULL,
        signing_key_id TEXT NOT NULL, signing_generation INTEGER NOT NULL,
        secret_hash BLOB NOT NULL, expires_at INTEGER NOT NULL,
        grant_expires_at INTEGER NOT NULL, consumed_at INTEGER);
      CREATE INDEX IF NOT EXISTS broker_invitation_station ON broker_route_invitations(station_id, expires_at);
      CREATE TABLE IF NOT EXISTS broker_client_grants(
        grant_id TEXT PRIMARY KEY, invitation_id TEXT NOT NULL,
        station_id TEXT NOT NULL,
        enrollment_id TEXT NOT NULL, generation INTEGER NOT NULL,
        browser_origin TEXT NOT NULL, broker_origin TEXT NOT NULL,
        signing_key_id TEXT NOT NULL, signing_generation INTEGER NOT NULL,
        secret_hash BLOB NOT NULL, issued_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER);
      CREATE INDEX IF NOT EXISTS broker_grant_station ON broker_client_grants(station_id, expires_at);
      CREATE TABLE IF NOT EXISTS broker_connection_owners(
        station_id TEXT NOT NULL, client_id TEXT NOT NULL, nonce TEXT NOT NULL,
        grant_id TEXT NOT NULL,
        PRIMARY KEY(station_id, client_id, nonce),
        FOREIGN KEY(station_id, client_id, nonce)
          REFERENCES broker_connections(station_id, client_id, nonce) ON DELETE CASCADE);
      CREATE INDEX IF NOT EXISTS broker_connection_grant ON broker_connection_owners(grant_id);
      CREATE TABLE IF NOT EXISTS broker_native_route_invitations(
        invitation_id TEXT PRIMARY KEY, station_id TEXT NOT NULL,
        enrollment_id TEXT NOT NULL, generation INTEGER NOT NULL,
        broker_origin TEXT NOT NULL, signing_key_id TEXT NOT NULL,
        signing_generation INTEGER NOT NULL, app_identifier TEXT NOT NULL,
        channel TEXT NOT NULL, client_instance_id TEXT NOT NULL,
        key_thumbprint TEXT NOT NULL, secret_hash BLOB NOT NULL,
        expires_at INTEGER NOT NULL, grant_expires_at INTEGER NOT NULL,
        consumed_at INTEGER);
      CREATE INDEX IF NOT EXISTS broker_native_invitation_station
        ON broker_native_route_invitations(station_id, expires_at);
      CREATE TABLE IF NOT EXISTS broker_native_client_grants(
        grant_id TEXT PRIMARY KEY, invitation_id TEXT NOT NULL,
        station_id TEXT NOT NULL, enrollment_id TEXT NOT NULL,
        generation INTEGER NOT NULL, broker_origin TEXT NOT NULL,
        signing_key_id TEXT NOT NULL, signing_generation INTEGER NOT NULL,
        app_identifier TEXT NOT NULL, channel TEXT NOT NULL,
        client_instance_id TEXT NOT NULL, key_thumbprint TEXT NOT NULL,
        proof_public_key TEXT NOT NULL, secret_hash BLOB NOT NULL,
        issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        revoked_at INTEGER);
      CREATE INDEX IF NOT EXISTS broker_native_grant_station
        ON broker_native_client_grants(station_id, expires_at);
      CREATE TABLE IF NOT EXISTS broker_native_connections(
        station_id TEXT NOT NULL, enrollment_id TEXT NOT NULL,
        generation INTEGER NOT NULL, client_id TEXT NOT NULL, nonce TEXT NOT NULL,
        grant_id TEXT NOT NULL, offer_sdp TEXT NOT NULL, answer_sdp TEXT,
        station_proof TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        PRIMARY KEY(station_id, client_id, nonce),
        FOREIGN KEY(grant_id) REFERENCES broker_native_client_grants(grant_id));
      CREATE INDEX IF NOT EXISTS broker_native_connection_expiry
        ON broker_native_connections(expires_at);
      CREATE INDEX IF NOT EXISTS broker_native_connection_grant
        ON broker_native_connections(grant_id);
      CREATE TABLE IF NOT EXISTS broker_native_request_proofs(
        grant_id TEXT NOT NULL, jti TEXT NOT NULL, expires_at INTEGER NOT NULL,
        PRIMARY KEY(grant_id,jti),
        FOREIGN KEY(grant_id) REFERENCES broker_native_client_grants(grant_id) ON DELETE CASCADE);
      CREATE INDEX IF NOT EXISTS broker_native_request_proof_expiry
        ON broker_native_request_proofs(expires_at);
      CREATE TABLE IF NOT EXISTS broker_native_grant_renewals(
        grant_id TEXT NOT NULL, renewal_id TEXT NOT NULL,
        expected_expires_at INTEGER NOT NULL, request_digest TEXT NOT NULL,
        result_expires_at INTEGER NOT NULL, receipt_expires_at INTEGER NOT NULL,
        PRIMARY KEY(grant_id,renewal_id),
        FOREIGN KEY(grant_id) REFERENCES broker_native_client_grants(grant_id) ON DELETE CASCADE);
      CREATE INDEX IF NOT EXISTS broker_native_grant_renewal_expiry
        ON broker_native_grant_renewals(receipt_expires_at);
      PRAGMA application_id=1398030930;
      CREATE TABLE IF NOT EXISTS broker_native_invitation_request_proofs(
        invitation_id TEXT NOT NULL, jti TEXT NOT NULL, expires_at INTEGER NOT NULL,
        PRIMARY KEY(invitation_id,jti));
      CREATE INDEX IF NOT EXISTS broker_native_invitation_request_proofs_expiry
        ON broker_native_invitation_request_proofs(expires_at);
      CREATE TABLE IF NOT EXISTS broker_pauses(
        station_id TEXT PRIMARY KEY, generation INTEGER NOT NULL, expires_at INTEGER NOT NULL);
      PRAGMA user_version=8;
      COMMIT;`);
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // A failed BEGIN or SQLite's own rollback leaves no active transaction.
      }
      this.db.close();
      throw error;
    }
    for (const suffix of ['-wal', '-shm']) assertPrivateFile(path + suffix);
    this.runNativeMaintenance();
    this.nativeConnectionMaintenance = setInterval(
      () => this.runNativeMaintenance(),
      10_000,
    );
    this.nativeConnectionMaintenance.unref();
  }
  close() {
    if (this.nativeConnectionMaintenance) {
      clearInterval(this.nativeConnectionMaintenance);
      this.nativeConnectionMaintenance = undefined;
    }
    this.db.close();
  }
  isOriginAllowed(origin: string) {
    const row = this.db
      .prepare(
        `SELECT 1 allowed FROM broker_leases l
         WHERE l.withdrawn_at IS NULL AND l.expires_at>?
           AND (
             l.browser_origin=?
             OR EXISTS (
               SELECT 1 FROM broker_route_invitations i
               WHERE i.station_id=l.station_id AND i.enrollment_id=l.enrollment_id
                 AND i.generation=l.generation AND i.browser_origin=?
                 AND i.expires_at>? AND i.consumed_at IS NULL
             )
             OR EXISTS (
               SELECT 1 FROM broker_client_grants g
               WHERE g.station_id=l.station_id AND g.enrollment_id=l.enrollment_id
                 AND g.generation=l.generation AND g.browser_origin=?
                 AND g.expires_at>? AND g.revoked_at IS NULL
             )
           ) LIMIT 1`,
      )
      .get(this.now(), origin, origin, this.now(), origin, this.now()) as
      | { allowed: number }
      | undefined;
    return row?.allowed === 1;
  }
  private transaction<T>(operation: () => T): T {
    if (this.transactionDepth > 0) return operation();
    this.db.exec('BEGIN IMMEDIATE');
    this.transactionDepth++;
    try {
      const result = operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.transactionDepth--;
    }
  }
  /** Captures existing routing authority only; TURN grants no Station access. */
  captureNativeIceAuthority(
    scope: SelfHostedBrokerNativeScopeV2,
    credential: BrokerCredential,
    surface: SelfHostedBrokerNativeClientSurfaceV2,
  ): BrokerIceAuthority {
    const ownedScope = Object.freeze(
      structuredClone(validateNativeScope(scope)),
    );
    const ownedSurface = Object.freeze(
      structuredClone(validateNativeSurface(surface)),
    );
    const ownedCredential = Object.freeze({ ...credential });
    const { grant } = this.nativeRoutingOwner(
      ownedScope,
      ownedCredential,
      ownedSurface,
    );
    const publicKey = grant.proof_public_key;
    const signingKeyId = grant.signing_key_id;
    const signingGeneration = grant.signing_generation;
    return Object.freeze({
      scope: ownedScope,
      surface: ownedSurface,
      subject: `native:${grant.grant_id}:${grant.key_thumbprint}`,
      grantExpiresAt: grant.expires_at,
      assertCurrent: () => {
        const fresh = this.nativeRoutingOwner(
          ownedScope,
          ownedCredential,
          ownedSurface,
        ).grant;
        if (
          fresh.proof_public_key !== publicKey ||
          fresh.signing_key_id !== signingKeyId ||
          fresh.signing_generation !== signingGeneration
        )
          throw new Error('broker_credential_refused');
      },
    });
  }
  captureConnectorIceAuthority(
    scope: BrokerScope,
    credential: BrokerCredential,
  ): BrokerIceAuthority {
    const ownedScope = Object.freeze(
      structuredClone(validateBrokerScope(scope)),
    );
    const ownedCredential = Object.freeze({ ...credential });
    this.lease(ownedScope, ownedCredential, 'connector');
    return Object.freeze({
      scope: Object.freeze({
        stationId: ownedScope.stationId,
        enrollmentId: ownedScope.enrollmentId,
        routingGeneration: ownedScope.routingGeneration,
      }),
      subject: `connector:${ownedScope.stationId}:${ownedScope.enrollmentId}:${ownedScope.routingGeneration}:${ownedCredential.id}`,
      assertCurrent: () => {
        this.lease(ownedScope, ownedCredential, 'connector');
      },
    });
  }
  /** Verifies one exact native request and atomically consumes its JTI with the operation. */
  async withNativeRequestProof<T>(input: {
    scope: SelfHostedBrokerNativeScopeV2;
    credential: BrokerCredential;
    surface: SelfHostedBrokerNativeClientSurfaceV2;
    compactProof: string;
    exactBody: Uint8Array;
    brokerOrigin: string;
    path: SelfHostedBrokerNativeRequestProofClaimsV1['path'];
    purpose: SelfHostedBrokerNativeRequestProofClaimsV1['purpose'];
    allowRetired?: boolean;
    allowExpired?: boolean;
    operation: (claims: SelfHostedBrokerNativeRequestProofClaimsV1) => T;
  }): Promise<T> {
    const scope = validateNativeScope(input.scope);
    const surface = validateNativeSurface(input.surface);
    const brokerOrigin = canonicalBrokerOrigin(input.brokerOrigin);
    if (
      typeof input.compactProof !== 'string' ||
      input.compactProof.length > 8192 ||
      input.exactBody.byteLength > 256 * 1024
    )
      throw new Error('invalid_native_proof');
    if (
      !input.credential ||
      typeof input.credential.id !== 'string' ||
      !ID.test(input.credential.id) ||
      typeof input.credential.secret !== 'string' ||
      !SECRET.test(input.credential.secret)
    )
      throw new Error('broker_credential_refused');
    const grant = this.db
      .prepare('SELECT * FROM broker_native_client_grants WHERE grant_id=?')
      .get(input.credential.id) as NativeGrantRow | undefined;
    if (
      !grant ||
      grant.station_id !== scope.stationId ||
      grant.enrollment_id !== scope.enrollmentId ||
      grant.generation !== scope.routingGeneration ||
      grant.broker_origin !== brokerOrigin ||
      grant.app_identifier !== surface.appIdentifier ||
      grant.channel !== surface.channel ||
      grant.client_instance_id !== surface.clientInstanceId ||
      grant.key_thumbprint !== surface.keyThumbprint ||
      (!input.allowRetired && grant.revoked_at !== null) ||
      (!input.allowExpired && grant.expires_at <= this.now()) ||
      !timingSafeEqual(
        Buffer.from(grant.secret_hash),
        nativeGrantDigest(input.credential.secret),
      )
    )
      throw new Error('broker_credential_refused');
    let publicKey: ReturnType<typeof validateNativePublicKey>['jwk'];
    try {
      publicKey = validateNativePublicKey(
        JSON.parse(grant.proof_public_key),
      ).jwk;
    } catch {
      throw new Error('broker_credential_refused');
    }
    const imported = await importJWK(publicKey, 'ES256');
    if ((await calculateJwkThumbprint(publicKey)) !== grant.key_thumbprint)
      throw new Error('broker_credential_refused');
    let payload: Record<string, unknown>;
    try {
      const verified = await compactVerify(input.compactProof, imported, {
        algorithms: ['ES256'],
      });
      if (
        Object.keys(verified.protectedHeader).sort().join(',') !== 'alg,typ' ||
        verified.protectedHeader.typ !==
          SELF_HOSTED_BROKER_NATIVE_REQUEST_PROOF_TYPE ||
        verified.protectedHeader.alg !== 'ES256'
      )
        throw new Error('invalid_native_proof');
      const parsed: unknown = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(verified.payload),
      );
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('invalid_native_proof');
      payload = parsed as Record<string, unknown>;
    } catch {
      throw new Error('invalid_native_proof');
    }
    const claims =
      payload as Partial<SelfHostedBrokerNativeRequestProofClaimsV1>;
    const expectedKeys = [
      'ath',
      'aud',
      'bodySha256',
      'brokerOrigin',
      'exp',
      'grantId',
      'iat',
      'jti',
      'method',
      'path',
      'purpose',
      'scope',
      'stationSigningGeneration',
      'stationSigningKeyId',
      'surface',
      'version',
    ];
    const nowSeconds = Math.floor(this.now() / 1000);
    if (
      Object.keys(payload).sort().join(',') !== expectedKeys.join(',') ||
      claims.version !== SELF_HOSTED_BROKER_NATIVE_REQUEST_PROOF_VERSION ||
      claims.aud !== brokerOrigin ||
      claims.purpose !== input.purpose ||
      claims.brokerOrigin !== brokerOrigin ||
      claims.method !== 'POST' ||
      claims.path !== input.path ||
      claims.grantId !== grant.grant_id ||
      Object.keys(claims.scope ?? {})
        .sort()
        .join(',') !== 'enrollmentId,routingGeneration,stationId' ||
      claims.scope?.stationId !== scope.stationId ||
      claims.scope?.enrollmentId !== scope.enrollmentId ||
      claims.scope?.routingGeneration !== scope.routingGeneration ||
      Object.keys(claims.surface ?? {})
        .sort()
        .join(',') !==
        'appIdentifier,channel,clientInstanceId,keyThumbprint,kind' ||
      claims.surface?.kind !== surface.kind ||
      claims.surface?.appIdentifier !== surface.appIdentifier ||
      claims.surface?.channel !== surface.channel ||
      claims.surface?.clientInstanceId !== surface.clientInstanceId ||
      claims.surface?.keyThumbprint !== surface.keyThumbprint ||
      claims.stationSigningKeyId !== grant.signing_key_id ||
      claims.stationSigningGeneration !== grant.signing_generation ||
      claims.bodySha256 !==
        createHash('sha256').update(input.exactBody).digest('base64url') ||
      claims.ath !== digest(input.credential.secret).toString('base64url') ||
      typeof claims.jti !== 'string' ||
      !SECRET.test(claims.jti) ||
      !Number.isSafeInteger(claims.iat) ||
      !Number.isSafeInteger(claims.exp) ||
      (claims.iat as number) > nowSeconds + 5 ||
      (claims.iat as number) < nowSeconds - NATIVE_PROOF_MAX_AGE_SECONDS ||
      (claims.exp as number) <= nowSeconds ||
      (claims.exp as number) <= (claims.iat as number) ||
      (claims.exp as number) - (claims.iat as number) >
        NATIVE_PROOF_MAX_AGE_SECONDS
    )
      throw new Error('invalid_native_proof');
    return this.transaction(() => {
      const { grant: current } = this.nativeRoutingOwner(
        scope,
        input.credential,
        surface,
        input.allowRetired ?? false,
        input.allowExpired ?? false,
      );
      if (
        current.grant_id !== grant.grant_id ||
        current.proof_public_key !== grant.proof_public_key ||
        current.signing_key_id !== claims.stationSigningKeyId ||
        current.signing_generation !== claims.stationSigningGeneration
      )
        throw new Error('broker_credential_refused');
      this.db
        .prepare('DELETE FROM broker_native_request_proofs WHERE expires_at<=?')
        .run(this.now());
      const counts = this.db
        .prepare(
          `SELECT count(*) AS total,
             sum(CASE WHEN grant_id=? THEN 1 ELSE 0 END) AS per_grant
           FROM broker_native_request_proofs`,
        )
        .get(current.grant_id) as { total: number; per_grant: number | null };
      if (counts.total >= 100_000 || (counts.per_grant ?? 0) >= 4096)
        throw new Error('native_proof_limit');
      const replay = this.db
        .prepare(
          'SELECT 1 AS found FROM broker_native_request_proofs WHERE grant_id=? AND jti=?',
        )
        .get(current.grant_id, claims.jti as string);
      if (replay) throw new Error('native_proof_replayed');
      this.db
        .prepare(
          'INSERT INTO broker_native_request_proofs(grant_id,jti,expires_at) VALUES(?,?,?)',
        )
        .run(
          current.grant_id,
          claims.jti as string,
          this.now() + NATIVE_PROOF_RETENTION_MS,
        );
      return input.operation(
        claims as SelfHostedBrokerNativeRequestProofClaimsV1,
      );
    });
  }
  async observeSupersededNativeScope(input: {
    request: unknown;
    credential: BrokerCredential;
    compactProof: string;
    exactBody: Uint8Array;
    brokerOrigin: string;
  }): Promise<SelfHostedBrokerSupersededNativeScopeObservedV1> {
    if (
      !input.request ||
      typeof input.request !== 'object' ||
      Array.isArray(input.request)
    )
      throw new Error('invalid_request');
    const request = input.request as Record<string, unknown>;
    if (
      Object.keys(request).sort().join(',') !==
        'proofPublicKey,requestNonce,scope,supersededScope,surface,version' ||
      request.version !==
        SELF_HOSTED_BROKER_NATIVE_SUPERSEDED_SCOPE_OBSERVE_VERSION ||
      typeof request.requestNonce !== 'string' ||
      !SECRET.test(request.requestNonce) ||
      Buffer.from(request.requestNonce, 'base64url').toString('base64url') !==
        request.requestNonce ||
      typeof input.compactProof !== 'string' ||
      input.compactProof.length > 8192 ||
      input.exactBody.byteLength > 16384
    )
      throw new Error('invalid_request');
    const requestNonce = request.requestNonce;
    const scope = validateNativeScope(request.scope);
    const surface = validateNativeSurface(request.surface);
    const oldScope = validateNativeScope(request.supersededScope);
    if (
      oldScope.stationId !== scope.stationId ||
      oldScope.enrollmentId !== scope.enrollmentId ||
      oldScope.routingGeneration >= scope.routingGeneration
    )
      throw new Error('invalid_native_scope');
    const brokerOrigin = canonicalBrokerOrigin(input.brokerOrigin);
    if (
      !input.credential ||
      typeof input.credential.id !== 'string' ||
      !ID.test(input.credential.id) ||
      typeof input.credential.secret !== 'string' ||
      !SECRET.test(input.credential.secret)
    )
      throw new Error('native_invitation_refused');
    const invitationOwner = () => {
      const row = this.db
        .prepare(
          'SELECT * FROM broker_native_route_invitations WHERE invitation_id=?',
        )
        .get(input.credential.id) as NativeInvitationRow | undefined;
      if (
        !row ||
        row.station_id !== scope.stationId ||
        row.enrollment_id !== scope.enrollmentId ||
        row.generation !== scope.routingGeneration ||
        row.broker_origin !== brokerOrigin ||
        row.app_identifier !== surface.appIdentifier ||
        row.channel !== surface.channel ||
        row.client_instance_id !== surface.clientInstanceId ||
        row.key_thumbprint !== surface.keyThumbprint ||
        row.consumed_at !== null ||
        row.expires_at <= this.now() ||
        (row.grant_expires_at >= 0 && row.grant_expires_at <= this.now()) ||
        !timingSafeEqual(
          Buffer.from(row.secret_hash),
          nativeInvitationDigest(input.credential.secret),
        )
      )
        throw new Error('native_invitation_refused');
      const lease = this.db
        .prepare('SELECT * FROM broker_leases WHERE station_id=?')
        .get(scope.stationId) as LeaseRow | undefined;
      if (
        !lease ||
        lease.enrollment_id !== scope.enrollmentId ||
        lease.generation !== scope.routingGeneration ||
        lease.withdrawn_at !== null ||
        lease.expires_at <= this.now() ||
        !Number.isSafeInteger(lease.lease_revision) ||
        lease.lease_revision < 0
      )
        throw new Error('native_invitation_refused');
      return { row, lease };
    };
    const { row } = invitationOwner();
    const publicKey = validateNativePublicKey(request.proofPublicKey).jwk;
    if ((await calculateJwkThumbprint(publicKey)) !== row.key_thumbprint)
      throw new Error('invalid_native_proof');
    const imported = await importJWK(publicKey, 'ES256');
    let payload: Record<string, unknown>;
    try {
      const verified = await compactVerify(input.compactProof, imported, {
        algorithms: ['ES256'],
      });
      if (
        Object.keys(verified.protectedHeader).sort().join(',') !== 'alg,typ' ||
        verified.protectedHeader.typ !==
          SELF_HOSTED_BROKER_NATIVE_INVITATION_REQUEST_PROOF_TYPE ||
        verified.protectedHeader.alg !== 'ES256'
      )
        throw new Error('invalid_native_proof');
      const parsed: unknown = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(verified.payload),
      );
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('invalid_native_proof');
      payload = parsed as Record<string, unknown>;
    } catch {
      throw new Error('invalid_native_proof');
    }
    const claims =
      payload as Partial<SelfHostedBrokerNativeInvitationObservationProofClaimsV1>;
    const expectedKeys = [
      'ath',
      'aud',
      'bodySha256',
      'brokerOrigin',
      'exp',
      'iat',
      'invitationId',
      'jti',
      'method',
      'path',
      'purpose',
      'scope',
      'stationSigningGeneration',
      'stationSigningKeyId',
      'surface',
      'version',
    ];
    const nowSeconds = Math.floor(this.now() / 1000);
    if (
      Object.keys(payload).sort().join(',') !== expectedKeys.join(',') ||
      claims.version !==
        SELF_HOSTED_BROKER_NATIVE_INVITATION_REQUEST_PROOF_VERSION ||
      claims.aud !== brokerOrigin ||
      claims.purpose !== 'station-native-superseded-scope-observe-v1' ||
      claims.brokerOrigin !== brokerOrigin ||
      claims.method !== 'POST' ||
      claims.path !== '/broker/v1/native/grants/observe-superseded-scope' ||
      claims.invitationId !== row.invitation_id ||
      Object.keys(claims.scope ?? {})
        .sort()
        .join(',') !== 'enrollmentId,routingGeneration,stationId' ||
      claims.scope?.stationId !== scope.stationId ||
      claims.scope?.enrollmentId !== scope.enrollmentId ||
      claims.scope?.routingGeneration !== scope.routingGeneration ||
      Object.keys(claims.surface ?? {})
        .sort()
        .join(',') !==
        'appIdentifier,channel,clientInstanceId,keyThumbprint,kind' ||
      claims.surface?.kind !== surface.kind ||
      claims.surface?.appIdentifier !== surface.appIdentifier ||
      claims.surface?.channel !== surface.channel ||
      claims.surface?.clientInstanceId !== surface.clientInstanceId ||
      claims.surface?.keyThumbprint !== surface.keyThumbprint ||
      claims.stationSigningKeyId !== row.signing_key_id ||
      claims.stationSigningGeneration !== row.signing_generation ||
      claims.bodySha256 !==
        createHash('sha256').update(input.exactBody).digest('base64url') ||
      claims.ath !== digest(input.credential.secret).toString('base64url') ||
      typeof claims.jti !== 'string' ||
      !SECRET.test(claims.jti) ||
      claims.jti !== requestNonce ||
      !Number.isSafeInteger(claims.iat) ||
      !Number.isSafeInteger(claims.exp) ||
      (claims.iat as number) > nowSeconds + 5 ||
      (claims.iat as number) < nowSeconds - NATIVE_PROOF_MAX_AGE_SECONDS ||
      (claims.exp as number) <= nowSeconds ||
      (claims.exp as number) <= (claims.iat as number) ||
      (claims.exp as number) - (claims.iat as number) >
        NATIVE_PROOF_MAX_AGE_SECONDS
    )
      throw new Error('invalid_native_proof');
    return this.transaction(() => {
      const { row: current, lease } = invitationOwner();
      if ((claims.exp as number) <= Math.floor(this.now() / 1000))
        throw new Error('invalid_native_proof');
      if (
        current.signing_key_id !== claims.stationSigningKeyId ||
        current.signing_generation !== claims.stationSigningGeneration
      )
        throw new Error('native_invitation_refused');
      this.db
        .prepare(
          'DELETE FROM broker_native_invitation_request_proofs WHERE expires_at<=?',
        )
        .run(this.now());
      const counts = this.db
        .prepare(`SELECT count(*) AS total,
        sum(CASE WHEN invitation_id=? THEN 1 ELSE 0 END) AS per_invitation
        FROM broker_native_invitation_request_proofs`)
        .get(current.invitation_id) as {
        total: number;
        per_invitation: number | null;
      };
      if (counts.total >= 100_000 || (counts.per_invitation ?? 0) >= 4096)
        throw new Error('native_proof_limit');
      if (
        this.db
          .prepare(
            'SELECT 1 FROM broker_native_invitation_request_proofs WHERE invitation_id=? AND jti=?',
          )
          .get(current.invitation_id, claims.jti as string)
      )
        throw new Error('native_proof_replayed');
      this.db
        .prepare(
          'INSERT INTO broker_native_invitation_request_proofs(invitation_id,jti,expires_at) VALUES(?,?,?)',
        )
        .run(
          current.invitation_id,
          claims.jti as string,
          this.now() + NATIVE_PROOF_RETENTION_MS,
        );
      return {
        version: SELF_HOSTED_BROKER_NATIVE_SUPERSEDED_SCOPE_OBSERVED_VERSION,
        requestNonce,
        scope: oldScope,
        disposition: 'superseded-generation-not-admitted',
        leaseRevision: lease.lease_revision,
      };
    });
  }

  /** A connector must never receive or finish work after its client grant retires. */
  private retireUnavailableClientConnections() {
    const now = this.now();
    this.db
      .prepare(
        `UPDATE broker_connections
         SET offer_sdp='',answer_sdp=NULL,station_proof=NULL,
             expires_at=MIN(expires_at,?)
         WHERE EXISTS (
          SELECT 1 FROM broker_connection_owners o
          LEFT JOIN broker_client_grants g ON g.grant_id=o.grant_id
          WHERE o.station_id=broker_connections.station_id
            AND o.client_id=broker_connections.client_id
            AND o.nonce=broker_connections.nonce
            AND (g.grant_id IS NULL OR g.revoked_at IS NOT NULL OR g.expires_at<=?)
        )`,
      )
      .run(now, now);
  }
  private retireUnavailableNativeConnections() {
    const now = this.now();
    this.db
      .prepare(
        `UPDATE broker_native_connections
         SET offer_sdp='',answer_sdp=NULL,station_proof=NULL,expires_at=MIN(expires_at,?)
         WHERE (expires_at<=? OR EXISTS (
           SELECT 1 FROM broker_native_client_grants g
           WHERE g.grant_id=broker_native_connections.grant_id
             AND (g.revoked_at IS NOT NULL OR g.expires_at<=?)
         ))
           AND (offer_sdp<>'' OR answer_sdp IS NOT NULL OR station_proof IS NOT NULL)`,
      )
      .run(now, now, now);
    this.db
      .prepare(
        'DELETE FROM broker_native_connections WHERE created_at + 330000 <=?',
      )
      .run(now);
  }
  private runNativeMaintenance() {
    this.transaction(() => {
      this.retireUnavailableNativeConnections();
      this.purgeNativeGrantHistory();
    });
  }
  private purgeNativeGrantHistory() {
    const now = this.now();
    this.db
      .prepare('DELETE FROM broker_native_request_proofs WHERE expires_at<=?')
      .run(now);
    this.db
      .prepare(
        'DELETE FROM broker_native_grant_renewals WHERE receipt_expires_at<?',
      )
      .run(now);
    const expiredBefore = now - NATIVE_GRANT_RENEWAL_GRACE_MS;
    const revokedBefore = now - NATIVE_REVOKED_GRANT_RETENTION_MS;
    this.db
      .prepare(
        `DELETE FROM broker_native_connections WHERE grant_id IN (
           SELECT grant_id FROM broker_native_client_grants
           WHERE (revoked_at IS NOT NULL AND revoked_at<=?)
              OR (revoked_at IS NULL AND expires_at<=?)
         )`,
      )
      .run(revokedBefore, expiredBefore);
    this.db
      .prepare(
        `DELETE FROM broker_native_client_grants
         WHERE (revoked_at IS NOT NULL AND revoked_at<=?)
            OR (revoked_at IS NULL AND expires_at<?)`,
      )
      .run(revokedBefore, expiredBefore);
  }
  provision(
    input: BrokerScope,
    ttlMs = 60_000,
    bundle = createBrokerCredentialBundle(),
  ) {
    const scope = validateBrokerScope(input);
    const { connector, routing } = bundle;
    const result = this.transaction(() => {
      const existing = this.db
        .prepare('SELECT * FROM broker_leases WHERE station_id=?')
        .get(scope.stationId) as LeaseRow | undefined;
      if (existing?.generation === scope.routingGeneration) {
        const same =
          existing.enrollment_id === scope.enrollmentId &&
          existing.browser_origin === scope.browserOrigin &&
          existing.connector_id === connector.id &&
          existing.routing_id === routing.id &&
          timingSafeEqual(
            Buffer.from(existing.connector_hash),
            digest(connector.secret),
          ) &&
          timingSafeEqual(
            Buffer.from(existing.routing_hash),
            digest(routing.secret),
          );
        if (!same) throw new Error('stale_generation');
        return { changes: 0, idempotent: true };
      }
      const written = this.db
        .prepare(`INSERT INTO broker_leases VALUES(?,?,?,?,?,?,?,?,?,0,NULL,NULL)
      ON CONFLICT(station_id) DO UPDATE SET enrollment_id=excluded.enrollment_id,generation=excluded.generation,
      browser_origin=excluded.browser_origin,connector_id=excluded.connector_id,connector_hash=excluded.connector_hash,
      routing_id=excluded.routing_id,routing_hash=excluded.routing_hash,
      expires_at=excluded.expires_at,lease_revision=0,last_seen_at=NULL,withdrawn_at=NULL WHERE excluded.generation > broker_leases.generation`)
        .run(
          scope.stationId,
          scope.enrollmentId,
          scope.routingGeneration,
          scope.browserOrigin,
          connector.id,
          digest(connector.secret),
          routing.id,
          digest(routing.secret),
          this.now() + ttlMs,
        );
      if (Number(written.changes) === 1)
        this.db
          .prepare(
            'DELETE FROM broker_connections WHERE station_id=? AND generation<>?',
          )
          .run(scope.stationId, scope.routingGeneration);
      if (Number(written.changes) === 1) {
        this.clearPause(scope.stationId);
        this.db
          .prepare('DELETE FROM broker_native_connections WHERE station_id=?')
          .run(scope.stationId);
        this.db
          .prepare('DELETE FROM broker_route_invitations WHERE station_id=?')
          .run(scope.stationId);
        this.db
          .prepare('DELETE FROM broker_client_grants WHERE station_id=?')
          .run(scope.stationId);
        this.db
          .prepare(
            'DELETE FROM broker_native_route_invitations WHERE station_id=?',
          )
          .run(scope.stationId);
        this.db
          .prepare('DELETE FROM broker_native_client_grants WHERE station_id=?')
          .run(scope.stationId);
      }
      return { changes: Number(written.changes), idempotent: false };
    });
    if (result.changes !== 1 && !result.idempotent)
      throw new Error('stale_generation');
    return { connector, routing, scope };
  }
  /** The operator owns issuance; invitation possession never approves a Station key. */
  issueInvitation(input: {
    scope: BrokerScope;
    routingCredential: BrokerCredential;
    brokerOrigin: string;
    clientOrigin: string;
    stationSigningKeyId: string;
    stationSigningGeneration: number;
    invitationTtlMs?: number | null;
    grantTtlMs?: number;
  }): SelfHostedBrokerRouteInvitationV1 {
    const scope = validateBrokerScope(input.scope);
    const brokerOrigin = canonicalBrokerOrigin(input.brokerOrigin);
    const clientScope = validateBrokerScope({
      ...scope,
      browserOrigin: input.clientOrigin,
    });
    if (!SIGNING_KEY_ID.test(input.stationSigningKeyId))
      throw new Error('invalid_signing_key_id');
    if (
      !Number.isSafeInteger(input.stationSigningGeneration) ||
      input.stationSigningGeneration < 1
    )
      throw new Error('invalid_signing_generation');
    const invitationTtlMs =
      input.invitationTtlMs === null
        ? null
        : (input.invitationTtlMs ?? INVITATION_DEFAULT_AGE_MS);
    const grantTtlMs = input.grantTtlMs ?? GRANT_MAX_AGE_MS;
    if (
      (invitationTtlMs !== null &&
        (!Number.isSafeInteger(invitationTtlMs) ||
          invitationTtlMs < 1 ||
          invitationTtlMs > INVITATION_MAX_AGE_MS - this.now())) ||
      !Number.isSafeInteger(grantTtlMs) ||
      grantTtlMs < 1 ||
      grantTtlMs > GRANT_MAX_AGE_MS
    )
      throw new Error('invalid_invitation_lifetime');
    const invitationId = randomBytes(16).toString('base64url');
    const invitationSecret = randomBytes(32).toString('base64url');
    return this.transaction(() => {
      this.lease(scope, input.routingCredential, 'routing');
      const now = this.now();
      this.db
        .prepare(
          'DELETE FROM broker_route_invitations WHERE expires_at<=? OR consumed_at IS NOT NULL',
        )
        .run(now);
      const stationCount = (
        this.db
          .prepare(
            'SELECT count(*) n FROM broker_route_invitations WHERE station_id=?',
          )
          .get(scope.stationId) as { n: number }
      ).n;
      const totalCount = (
        this.db
          .prepare('SELECT count(*) n FROM broker_route_invitations')
          .get() as { n: number }
      ).n;
      if (stationCount >= 64 || totalCount >= 1024)
        throw new Error('invitation_limit');
      // The wire contract uses a safe-integer sentinel for no time expiry.
      const expiresAt =
        invitationTtlMs === null
          ? Number.MAX_SAFE_INTEGER
          : now + invitationTtlMs;
      this.db
        .prepare(
          'INSERT INTO broker_route_invitations VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL)',
        )
        .run(
          invitationId,
          scope.stationId,
          scope.enrollmentId,
          scope.routingGeneration,
          clientScope.browserOrigin,
          brokerOrigin,
          input.stationSigningKeyId,
          input.stationSigningGeneration,
          invitationDigest(invitationSecret),
          expiresAt,
          -grantTtlMs,
        );
      return {
        version: SELF_HOSTED_BROKER_INVITATION_VERSION,
        brokerOrigin,
        scope: clientScope,
        stationSigningKeyId: input.stationSigningKeyId,
        stationSigningGeneration: input.stationSigningGeneration,
        invitationId,
        invitationSecret,
        expiresAt,
      };
    });
  }
  /** Operator issuance binds a routing-only invite to one native proof key. */
  issueNativeInvitation(input: {
    scope: BrokerScope;
    routingCredential: BrokerCredential;
    brokerOrigin: string;
    surface: SelfHostedBrokerNativeClientSurfaceV2;
    stationSigningKeyId: string;
    stationSigningGeneration: number;
    invitationTtlMs?: number | null;
    grantTtlMs?: number;
  }): SelfHostedBrokerNativeRouteInvitationV2 {
    const scope = validateBrokerScope(input.scope);
    const nativeScope = validateNativeScope({
      stationId: scope.stationId,
      enrollmentId: scope.enrollmentId,
      routingGeneration: scope.routingGeneration,
    });
    const surface = validateNativeSurface(input.surface);
    const brokerOrigin = canonicalBrokerOrigin(input.brokerOrigin);
    if (!SIGNING_KEY_ID.test(input.stationSigningKeyId))
      throw new Error('invalid_signing_key_id');
    if (
      !Number.isSafeInteger(input.stationSigningGeneration) ||
      input.stationSigningGeneration < 1
    )
      throw new Error('invalid_signing_generation');
    const invitationTtlMs =
      input.invitationTtlMs === null
        ? null
        : (input.invitationTtlMs ?? INVITATION_DEFAULT_AGE_MS);
    const grantTtlMs = input.grantTtlMs ?? NATIVE_GRANT_MAX_AGE_MS;
    if (
      (invitationTtlMs !== null &&
        (!Number.isSafeInteger(invitationTtlMs) ||
          invitationTtlMs < 1 ||
          invitationTtlMs > INVITATION_MAX_AGE_MS - this.now())) ||
      !Number.isSafeInteger(grantTtlMs) ||
      grantTtlMs < 1 ||
      grantTtlMs > NATIVE_GRANT_MAX_AGE_MS
    )
      throw new Error('invalid_invitation_lifetime');
    const invitationId = randomBytes(16).toString('base64url');
    const invitationSecret = randomBytes(32).toString('base64url');
    return this.transaction(() => {
      this.lease(scope, input.routingCredential, 'routing');
      const now = this.now();
      this.db
        .prepare(
          'DELETE FROM broker_native_route_invitations WHERE expires_at<=? OR consumed_at IS NOT NULL',
        )
        .run(now);
      const stationCount = (
        this.db
          .prepare(
            'SELECT count(*) n FROM broker_native_route_invitations WHERE station_id=?',
          )
          .get(scope.stationId) as { n: number }
      ).n;
      const totalCount = (
        this.db
          .prepare('SELECT count(*) n FROM broker_native_route_invitations')
          .get() as { n: number }
      ).n;
      if (stationCount >= 64 || totalCount >= 1024)
        throw new Error('invitation_limit');
      // The wire contract uses a safe-integer sentinel for no time expiry.
      const expiresAt =
        invitationTtlMs === null
          ? Number.MAX_SAFE_INTEGER
          : now + invitationTtlMs;
      this.db
        .prepare(
          'INSERT INTO broker_native_route_invitations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)',
        )
        .run(
          invitationId,
          nativeScope.stationId,
          nativeScope.enrollmentId,
          nativeScope.routingGeneration,
          brokerOrigin,
          input.stationSigningKeyId,
          input.stationSigningGeneration,
          surface.appIdentifier,
          surface.channel,
          surface.clientInstanceId,
          surface.keyThumbprint,
          nativeInvitationDigest(invitationSecret),
          expiresAt,
          -grantTtlMs,
        );
      return {
        version: SELF_HOSTED_BROKER_NATIVE_INVITATION_VERSION,
        brokerOrigin,
        scope: nativeScope,
        stationSigningKeyId: input.stationSigningKeyId,
        stationSigningGeneration: input.stationSigningGeneration,
        surface,
        invitationId,
        invitationSecret,
        expiresAt,
      };
    });
  }
  private async authenticateKeyCandidate(
    input: SelfHostedBrokerNativeRouteInvitationV2,
    proof: SelfHostedBrokerNativeKeyCandidateProofV1,
    action: 'request' | 'read',
  ) {
    const invitation = structuredClone(input);
    if (
      !invitation ||
      typeof invitation !== 'object' ||
      Object.keys(invitation).sort().join(',') !==
        'brokerOrigin,expiresAt,invitationId,invitationSecret,scope,stationSigningGeneration,stationSigningKeyId,surface,version' ||
      invitation.version !== SELF_HOSTED_BROKER_NATIVE_INVITATION_VERSION ||
      !ID.test(invitation.invitationId) ||
      !SECRET.test(invitation.invitationSecret) ||
      !SIGNING_KEY_ID.test(invitation.stationSigningKeyId) ||
      !Number.isSafeInteger(invitation.stationSigningGeneration) ||
      invitation.stationSigningGeneration < 1 ||
      !Number.isSafeInteger(invitation.expiresAt)
    )
      throw new Error('invalid_native_invitation');
    const scope = validateNativeScope(invitation.scope);
    const brokerOrigin = canonicalBrokerOrigin(invitation.brokerOrigin);
    const surface = validateNativeSurface(invitation.surface);
    const normalizedInvitation = {
      ...invitation,
      brokerOrigin,
      scope,
      surface,
    };
    await assertNativeProof(
      normalizedInvitation,
      structuredClone(proof),
      action,
    );
    // The live invitation and lease are re-read after asynchronous verification.
    const row = this.db
      .prepare(
        'SELECT * FROM broker_native_route_invitations WHERE invitation_id=?',
      )
      .get(invitation.invitationId) as NativeInvitationRow | undefined;
    if (
      !row ||
      row.station_id !== scope.stationId ||
      row.enrollment_id !== scope.enrollmentId ||
      row.generation !== scope.routingGeneration ||
      row.broker_origin !== brokerOrigin ||
      row.signing_key_id !== invitation.stationSigningKeyId ||
      row.signing_generation !== invitation.stationSigningGeneration ||
      row.app_identifier !== surface.appIdentifier ||
      row.channel !== surface.channel ||
      row.client_instance_id !== surface.clientInstanceId ||
      row.key_thumbprint !== surface.keyThumbprint ||
      row.expires_at !== invitation.expiresAt ||
      row.consumed_at !== null ||
      row.expires_at <= this.now() ||
      (row.grant_expires_at >= 0 && row.grant_expires_at <= this.now()) ||
      !timingSafeEqual(
        Buffer.from(row.secret_hash),
        nativeInvitationDigest(invitation.invitationSecret),
      )
    )
      throw new Error('native_invitation_refused');
    const lease = this.db
      .prepare('SELECT * FROM broker_leases WHERE station_id=?')
      .get(scope.stationId) as LeaseRow | undefined;
    if (
      !lease ||
      lease.enrollment_id !== scope.enrollmentId ||
      lease.generation !== scope.routingGeneration ||
      lease.withdrawn_at !== null ||
      lease.expires_at <= this.now()
    )
      throw new Error('native_invitation_refused');
    return normalizedInvitation;
  }
  private pruneKeyCandidates() {
    for (const [id, item] of this.keyCandidates) {
      if (item.invitationExpiresAt <= this.now()) this.keyCandidates.delete(id);
    }
  }
  async requestNativeKeyCandidate(
    invitation: SelfHostedBrokerNativeRouteInvitationV2,
    proof: SelfHostedBrokerNativeKeyCandidateProofV1,
  ): Promise<SelfHostedBrokerNativeKeyCandidateResultV1> {
    const challenge = proof?.nonce;
    const selected = await this.authenticateKeyCandidate(
      invitation,
      proof,
      'request',
    );
    this.pruneKeyCandidates();
    const existing = this.keyCandidates.get(selected.invitationId);
    if (existing) {
      if (existing.refused) throw new Error('connection_unavailable');
      if (
        existing.offer.challenge !== challenge ||
        existing.offer.expiresAt <= this.now()
      )
        throw new Error('connection_replayed');
      return {
        version: 'station-broker-native-key-candidate-result/v1',
        expiresAt: existing.offer.expiresAt,
        candidate: null,
      };
    }
    if (
      this.keyCandidates.size >= 1024 ||
      [...this.keyCandidates.values()].filter(
        (item) => item.offer.scope.stationId === selected.scope.stationId,
      ).length >= 64
    )
      throw new Error('pending_limit');
    const expiresAt = Math.min(this.now() + 60_000, selected.expiresAt);
    this.keyCandidates.set(selected.invitationId, {
      invitationExpiresAt: selected.expiresAt,
      refused: false,
      candidate: null,
      offer: {
        version: 'station-broker-native-key-candidate-offer/v1',
        invitationId: selected.invitationId,
        brokerOrigin: selected.brokerOrigin,
        scope: selected.scope,
        surface: selected.surface,
        stationSigningKeyId: selected.stationSigningKeyId,
        stationSigningGeneration: selected.stationSigningGeneration,
        challenge,
        expiresAt,
      },
    });
    return {
      version: 'station-broker-native-key-candidate-result/v1',
      expiresAt,
      candidate: null,
    };
  }
  async readNativeKeyCandidate(
    invitation: SelfHostedBrokerNativeRouteInvitationV2,
    proof: SelfHostedBrokerNativeKeyCandidateProofV1,
  ): Promise<SelfHostedBrokerNativeKeyCandidateResultV1> {
    const challenge = proof?.nonce;
    const selected = await this.authenticateKeyCandidate(
      invitation,
      proof,
      'read',
    );
    const item = this.keyCandidates.get(selected.invitationId);
    if (
      !item ||
      item.refused ||
      item.offer.challenge !== challenge ||
      item.offer.expiresAt <= this.now()
    )
      throw new Error('connection_unavailable');
    return structuredClone({
      version: 'station-broker-native-key-candidate-result/v1',
      expiresAt: item.offer.expiresAt,
      candidate: item.candidate,
    });
  }
  nativeKeyCandidateOffers(scope: BrokerScope, credential: BrokerCredential) {
    this.lease(validateBrokerScope(scope), credential, 'connector');
    this.pruneKeyCandidates();
    return [...this.keyCandidates.values()]
      .filter((item) => {
        const row = this.db
          .prepare(
            'SELECT consumed_at FROM broker_native_route_invitations WHERE invitation_id=?',
          )
          .get(item.offer.invitationId) as
          | { consumed_at: number | null }
          | undefined;
        return (
          item.offer.scope.stationId === scope.stationId &&
          item.offer.scope.enrollmentId === scope.enrollmentId &&
          item.offer.scope.routingGeneration === scope.routingGeneration &&
          item.offer.expiresAt > this.now() &&
          !item.candidate &&
          !item.refused &&
          row?.consumed_at === null
        );
      })
      .slice(0, 1)
      .map((item) => structuredClone(item.offer));
  }
  /** Terminal disposition for one candidate, not a lease or grant revocation. */
  refuseNativeKeyCandidate(
    scope: BrokerScope,
    credential: BrokerCredential,
    invitationId: string,
    challenge: string,
  ) {
    this.lease(validateBrokerScope(scope), credential, 'connector');
    const item = this.keyCandidates.get(invitationId);
    if (
      item &&
      item.offer.scope.stationId === scope.stationId &&
      item.offer.scope.enrollmentId === scope.enrollmentId &&
      item.offer.scope.routingGeneration === scope.routingGeneration &&
      item.offer.challenge === challenge
    ) {
      item.refused = true;
      item.candidate = null;
    }
    return { accepted: true };
  }
  answerNativeKeyCandidate(
    scope: BrokerScope,
    credential: BrokerCredential,
    invitationId: string,
    challenge: string,
    candidate: StationConnectionKeyCandidateV1,
  ) {
    this.lease(validateBrokerScope(scope), credential, 'connector');
    if (
      !candidate ||
      Object.keys(candidate).sort().join(',') !== 'compactJws,version' ||
      candidate.version !== 'station-connection-key-candidate/v1' ||
      typeof candidate.compactJws !== 'string' ||
      candidate.compactJws.length === 0 ||
      Buffer.byteLength(candidate.compactJws) >
        STATION_CONNECTION_PROOF_MAX_BYTES
    )
      throw new Error('invalid_request');
    const item = this.keyCandidates.get(invitationId);
    const row = this.db
      .prepare(
        'SELECT consumed_at FROM broker_native_route_invitations WHERE invitation_id=?',
      )
      .get(invitationId) as { consumed_at: number | null } | undefined;
    if (
      !item ||
      item.offer.scope.stationId !== scope.stationId ||
      item.offer.scope.enrollmentId !== scope.enrollmentId ||
      item.offer.scope.routingGeneration !== scope.routingGeneration ||
      item.offer.challenge !== challenge
    )
      return { accepted: false };
    if (
      item.refused ||
      item.offer.expiresAt <= this.now() ||
      row?.consumed_at !== null
    ) {
      item.refused = true;
      item.candidate = null;
      return { accepted: false };
    }
    if (
      item.candidate &&
      JSON.stringify(item.candidate) !== JSON.stringify(candidate)
    )
      throw new Error('connection_replayed');
    item.candidate = structuredClone(candidate);
    return { accepted: true };
  }
  /** One-use native redemption; a JWS proof binds the exact invite and install key. */
  async redeemNativeInvitation(
    invitation: SelfHostedBrokerNativeRouteInvitationV2,
    proof: SelfHostedBrokerNativeRedemptionProofV2,
  ): Promise<SelfHostedBrokerNativeClientGrantV2> {
    if (
      !invitation ||
      typeof invitation !== 'object' ||
      Object.keys(invitation).sort().join(',') !==
        'brokerOrigin,expiresAt,invitationId,invitationSecret,scope,stationSigningGeneration,stationSigningKeyId,surface,version' ||
      invitation.version !== SELF_HOSTED_BROKER_NATIVE_INVITATION_VERSION ||
      !ID.test(invitation.invitationId) ||
      !SECRET.test(invitation.invitationSecret) ||
      !SIGNING_KEY_ID.test(invitation.stationSigningKeyId) ||
      !Number.isSafeInteger(invitation.stationSigningGeneration) ||
      invitation.stationSigningGeneration < 1 ||
      !Number.isSafeInteger(invitation.expiresAt)
    )
      throw new Error('invalid_native_invitation');
    const scope = validateNativeScope(invitation.scope);
    const brokerOrigin = canonicalBrokerOrigin(invitation.brokerOrigin);
    const surface = validateNativeSurface(invitation.surface);
    const normalizedInvitation = {
      ...invitation,
      brokerOrigin,
      scope,
      surface,
    };
    const proofPublicKey = await assertNativeProof(normalizedInvitation, proof);
    return this.transaction(() => {
      const row = this.db
        .prepare(
          'SELECT * FROM broker_native_route_invitations WHERE invitation_id=?',
        )
        .get(invitation.invitationId) as NativeInvitationRow | undefined;
      if (
        !row ||
        row.station_id !== scope.stationId ||
        row.enrollment_id !== scope.enrollmentId ||
        row.generation !== scope.routingGeneration ||
        row.broker_origin !== brokerOrigin ||
        row.signing_key_id !== invitation.stationSigningKeyId ||
        row.signing_generation !== invitation.stationSigningGeneration ||
        row.app_identifier !== surface.appIdentifier ||
        row.channel !== surface.channel ||
        row.client_instance_id !== surface.clientInstanceId ||
        row.key_thumbprint !== surface.keyThumbprint ||
        row.expires_at !== invitation.expiresAt ||
        row.consumed_at !== null ||
        row.expires_at <= this.now() ||
        (row.grant_expires_at >= 0 && row.grant_expires_at <= this.now()) ||
        !timingSafeEqual(
          Buffer.from(row.secret_hash),
          nativeInvitationDigest(invitation.invitationSecret),
        )
      )
        throw new Error('native_invitation_refused');
      const lease = this.db
        .prepare('SELECT * FROM broker_leases WHERE station_id=?')
        .get(scope.stationId) as LeaseRow | undefined;
      if (
        !lease ||
        lease.enrollment_id !== scope.enrollmentId ||
        lease.generation !== scope.routingGeneration ||
        lease.withdrawn_at !== null ||
        lease.expires_at <= this.now()
      )
        throw new Error('native_invitation_refused');
      this.retireUnavailableNativeConnections();
      this.purgeNativeGrantHistory();
      const now = this.now();
      const stationCount = (
        this.db
          .prepare(
            `SELECT count(*) n FROM broker_native_client_grants
             WHERE station_id=? AND revoked_at IS NULL AND expires_at>?`,
          )
          .get(scope.stationId, now) as { n: number }
      ).n;
      const totalCount = (
        this.db
          .prepare(
            'SELECT count(*) n FROM broker_native_client_grants WHERE revoked_at IS NULL AND expires_at>?',
          )
          .get(now) as { n: number }
      ).n;
      const retainedStationCount = (
        this.db
          .prepare(
            'SELECT count(*) n FROM broker_native_client_grants WHERE station_id=?',
          )
          .get(scope.stationId) as { n: number }
      ).n;
      const retainedTotalCount = (
        this.db
          .prepare('SELECT count(*) n FROM broker_native_client_grants')
          .get() as { n: number }
      ).n;
      if (
        stationCount >= 256 ||
        totalCount >= 4096 ||
        retainedStationCount >= NATIVE_GRANTS_PER_STATION_RETAINED ||
        retainedTotalCount >= NATIVE_GRANTS_TOTAL_RETAINED
      )
        throw new Error('grant_limit');
      // Negative stored values are redemption-relative durations; positive values
      // retain the deadlines of invitations issued by earlier broker versions.
      const grantExpiresAt =
        row.grant_expires_at < 0
          ? this.now() - row.grant_expires_at
          : row.grant_expires_at;
      const credential = {
        id: randomBytes(16).toString('base64url'),
        secret: randomBytes(32).toString('base64url'),
      };
      const publicKeyJson = JSON.stringify(proofPublicKey);
      this.db
        .prepare(
          'UPDATE broker_native_route_invitations SET consumed_at=? WHERE invitation_id=? AND consumed_at IS NULL',
        )
        .run(this.now(), invitation.invitationId);
      this.db
        .prepare(
          'INSERT INTO broker_native_client_grants VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)',
        )
        .run(
          credential.id,
          invitation.invitationId,
          scope.stationId,
          scope.enrollmentId,
          scope.routingGeneration,
          brokerOrigin,
          invitation.stationSigningKeyId,
          invitation.stationSigningGeneration,
          surface.appIdentifier,
          surface.channel,
          surface.clientInstanceId,
          surface.keyThumbprint,
          publicKeyJson,
          nativeGrantDigest(credential.secret),
          this.now(),
          grantExpiresAt,
        );
      return {
        version: SELF_HOSTED_BROKER_NATIVE_CLIENT_GRANT_VERSION,
        brokerOrigin,
        scope,
        stationSigningKeyId: invitation.stationSigningKeyId,
        stationSigningGeneration: invitation.stationSigningGeneration,
        surface,
        proofPublicKey,
        credential,
        expiresAt: grantExpiresAt,
      };
    });
  }
  /** One BEGIN IMMEDIATE owns consume and publication; lost responses need a new invite. */
  redeemInvitation(
    invitation: SelfHostedBrokerRouteInvitationV1,
    requestOrigin: string,
  ): SelfHostedBrokerClientGrantV1 {
    if (
      !invitation ||
      typeof invitation !== 'object' ||
      Object.keys(invitation).sort().join(',') !==
        'brokerOrigin,expiresAt,invitationId,invitationSecret,scope,stationSigningGeneration,stationSigningKeyId,version' ||
      invitation.version !== SELF_HOSTED_BROKER_INVITATION_VERSION ||
      !ID.test(invitation.invitationId) ||
      !SECRET.test(invitation.invitationSecret) ||
      !SIGNING_KEY_ID.test(invitation.stationSigningKeyId) ||
      !Number.isSafeInteger(invitation.stationSigningGeneration) ||
      !Number.isSafeInteger(invitation.expiresAt)
    )
      throw new Error('invalid_invitation');
    const scope = validateBrokerScope(invitation.scope);
    const brokerOrigin = canonicalBrokerOrigin(invitation.brokerOrigin);
    if (requestOrigin !== scope.browserOrigin)
      throw new Error('broker_credential_refused');
    return this.transaction(() => {
      const row = this.db
        .prepare('SELECT * FROM broker_route_invitations WHERE invitation_id=?')
        .get(invitation.invitationId) as InvitationRow | undefined;
      if (
        !row ||
        row.station_id !== scope.stationId ||
        row.enrollment_id !== scope.enrollmentId ||
        row.generation !== scope.routingGeneration ||
        row.browser_origin !== scope.browserOrigin ||
        row.broker_origin !== brokerOrigin ||
        row.signing_key_id !== invitation.stationSigningKeyId ||
        row.signing_generation !== invitation.stationSigningGeneration ||
        row.expires_at !== invitation.expiresAt ||
        row.consumed_at !== null ||
        row.expires_at <= this.now() ||
        (row.grant_expires_at >= 0 && row.grant_expires_at <= this.now()) ||
        !timingSafeEqual(
          Buffer.from(row.secret_hash),
          invitationDigest(invitation.invitationSecret),
        )
      )
        throw new Error('invitation_refused');
      const lease = this.db
        .prepare('SELECT * FROM broker_leases WHERE station_id=?')
        .get(scope.stationId) as LeaseRow | undefined;
      if (
        !lease ||
        lease.enrollment_id !== scope.enrollmentId ||
        lease.generation !== scope.routingGeneration ||
        lease.withdrawn_at !== null ||
        lease.expires_at <= this.now()
      )
        throw new Error('invitation_refused');
      this.db
        .prepare(
          'DELETE FROM broker_client_grants WHERE expires_at<=? OR revoked_at IS NOT NULL',
        )
        .run(this.now());
      const stationCount = (
        this.db
          .prepare(
            'SELECT count(*) n FROM broker_client_grants WHERE station_id=?',
          )
          .get(scope.stationId) as { n: number }
      ).n;
      const totalCount = (
        this.db
          .prepare('SELECT count(*) n FROM broker_client_grants')
          .get() as {
          n: number;
        }
      ).n;
      if (stationCount >= 256 || totalCount >= 4096)
        throw new Error('grant_limit');
      // Negative stored values are redemption-relative durations; positive values
      // retain the deadlines of invitations issued by earlier broker versions.
      const grantExpiresAt =
        row.grant_expires_at < 0
          ? this.now() - row.grant_expires_at
          : row.grant_expires_at;
      const credential = {
        id: randomBytes(16).toString('base64url'),
        secret: randomBytes(32).toString('base64url'),
      };
      this.db
        .prepare(
          'UPDATE broker_route_invitations SET consumed_at=? WHERE invitation_id=? AND consumed_at IS NULL',
        )
        .run(this.now(), invitation.invitationId);
      this.db
        .prepare(
          'INSERT INTO broker_client_grants VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL)',
        )
        .run(
          credential.id,
          invitation.invitationId,
          scope.stationId,
          scope.enrollmentId,
          scope.routingGeneration,
          scope.browserOrigin,
          brokerOrigin,
          invitation.stationSigningKeyId,
          invitation.stationSigningGeneration,
          grantDigest(credential.secret),
          this.now(),
          grantExpiresAt,
        );
      return {
        version: SELF_HOSTED_BROKER_CLIENT_GRANT_VERSION,
        brokerOrigin,
        scope,
        stationSigningKeyId: invitation.stationSigningKeyId,
        stationSigningGeneration: invitation.stationSigningGeneration,
        credential,
        expiresAt: grantExpiresAt,
      };
    });
  }
  /** Revokes one client's routing, including unanswered signaling, not Station access. */
  revokeClientGrant(
    scope: BrokerScope,
    routingCredential: BrokerCredential,
    grantId: string,
  ) {
    scope = validateBrokerScope(scope);
    assertText(grantId, 'grant_id');
    this.transaction(() => {
      this.lease(scope, routingCredential, 'routing');
      this.revokeGrantId(scope, grantId);
    });
  }
  /** A client can retire its own routing grant without possessing operator authority. */
  retireOwnClientGrant(scope: BrokerScope, credential: BrokerCredential) {
    scope = validateBrokerScope(scope);
    this.transaction(() => {
      const { grantId } = this.routingOwner(scope, credential);
      if (!grantId) throw new Error('broker_credential_refused');
      this.revokeGrantId(scope, grantId);
    });
  }
  private revokeGrantId(scope: BrokerScope, grantId: string) {
    const changed = this.db
      .prepare(
        'UPDATE broker_client_grants SET revoked_at=? WHERE grant_id=? AND station_id=? AND enrollment_id=? AND generation=? AND revoked_at IS NULL',
      )
      .run(
        this.now(),
        grantId,
        scope.stationId,
        scope.enrollmentId,
        scope.routingGeneration,
      );
    if (changed.changes !== 1) throw new Error('grant_unavailable');
    this.db
      .prepare(
        `UPDATE broker_connections
         SET offer_sdp='',answer_sdp=NULL,station_proof=NULL,
             expires_at=MIN(expires_at,?)
         WHERE (station_id,client_id,nonce) IN
           (SELECT station_id,client_id,nonce FROM broker_connection_owners WHERE grant_id=?)`,
      )
      .run(this.now(), grantId);
  }
  /** Revokes native routing independently from browser grants and Station access. */
  revokeNativeClientGrant(
    scope: BrokerScope,
    routingCredential: BrokerCredential,
    grantId: string,
  ) {
    scope = validateBrokerScope(scope);
    assertText(grantId, 'grant_id');
    this.transaction(() => {
      this.lease(scope, routingCredential, 'routing');
      const changed = this.db
        .prepare(
          'UPDATE broker_native_client_grants SET revoked_at=? WHERE grant_id=? AND station_id=? AND enrollment_id=? AND generation=? AND revoked_at IS NULL',
        )
        .run(
          this.now(),
          grantId,
          scope.stationId,
          scope.enrollmentId,
          scope.routingGeneration,
        );
      if (changed.changes !== 1) throw new Error('grant_unavailable');
      this.retireNativeGrantConnections(grantId);
    });
  }
  renewNativeClientGrant(
    scope: SelfHostedBrokerNativeScopeV2,
    credential: BrokerCredential,
    surface: SelfHostedBrokerNativeClientSurfaceV2,
    request: SelfHostedBrokerNativeGrantRenewV2,
    requestDigest: string,
  ): SelfHostedBrokerNativeGrantRenewedV2 {
    scope = validateNativeScope(scope);
    surface = validateNativeSurface(surface);
    if (
      !request ||
      request.version !== SELF_HOSTED_BROKER_NATIVE_GRANT_RENEW_VERSION ||
      typeof request.renewalId !== 'string' ||
      !NATIVE_RENEWAL_ID.test(request.renewalId) ||
      !Number.isSafeInteger(request.expectedExpiresAt) ||
      request.expectedExpiresAt < 1 ||
      !SECRET.test(requestDigest)
    )
      throw new Error('invalid_native_connection');
    const requestScope = validateNativeScope(request.scope);
    const requestSurface = validateNativeSurface(request.surface);
    if (
      requestScope.stationId !== scope.stationId ||
      requestScope.enrollmentId !== scope.enrollmentId ||
      requestScope.routingGeneration !== scope.routingGeneration ||
      requestSurface.appIdentifier !== surface.appIdentifier ||
      requestSurface.channel !== surface.channel ||
      requestSurface.clientInstanceId !== surface.clientInstanceId ||
      requestSurface.keyThumbprint !== surface.keyThumbprint
    )
      throw new Error('invalid_native_connection');
    return this.transaction(() => {
      const { grant } = this.nativeRoutingOwner(
        scope,
        credential,
        surface,
        false,
        true,
      );
      const now = this.now();
      if (grant.revoked_at !== null)
        throw new Error('broker_credential_refused');
      if (grant.expires_at + NATIVE_GRANT_RENEWAL_GRACE_MS < now)
        throw new Error('native_grant_renewal_expired');
      this.db
        .prepare(
          'DELETE FROM broker_native_grant_renewals WHERE receipt_expires_at<?',
        )
        .run(now);
      const receipt = this.db
        .prepare(
          `SELECT expected_expires_at AS expectedExpiresAt,
                  request_digest AS requestDigest,
                  result_expires_at AS resultExpiresAt
           FROM broker_native_grant_renewals
           WHERE grant_id=? AND renewal_id=?`,
        )
        .get(grant.grant_id, request.renewalId) as
        | {
            expectedExpiresAt: number;
            requestDigest: string;
            resultExpiresAt: number;
          }
        | undefined;
      if (receipt) {
        if (
          receipt.expectedExpiresAt !== request.expectedExpiresAt ||
          receipt.requestDigest !== requestDigest
        )
          throw new NativeGrantRenewalConflict(
            request.renewalId,
            grant.expires_at,
          );
        if (grant.expires_at !== receipt.resultExpiresAt)
          throw new NativeGrantRenewalConflict(
            request.renewalId,
            grant.expires_at,
          );
        return {
          version: SELF_HOSTED_BROKER_NATIVE_GRANT_RENEWED_VERSION,
          renewalId: request.renewalId,
          expiresAt: receipt.resultExpiresAt,
        };
      }
      if (request.expectedExpiresAt !== grant.expires_at)
        throw new NativeGrantRenewalConflict(
          request.renewalId,
          grant.expires_at,
        );
      if (grant.expires_at - now > NATIVE_GRANT_RENEWAL_EARLY_WINDOW_MS)
        throw new NativeGrantRenewalConflict(
          request.renewalId,
          grant.expires_at,
        );
      const receiptCounts = this.db
        .prepare(
          `SELECT count(*) AS total,
             sum(CASE WHEN grant_id=? THEN 1 ELSE 0 END) AS per_grant
           FROM broker_native_grant_renewals`,
        )
        .get(grant.grant_id) as { total: number; per_grant: number | null };
      if (
        receiptCounts.total >= NATIVE_GRANT_RENEWAL_RECEIPTS_TOTAL ||
        (receiptCounts.per_grant ?? 0) >=
          NATIVE_GRANT_RENEWAL_RECEIPTS_PER_GRANT
      )
        throw new Error('native_grant_renewal_limit');
      const expiresAt = now + NATIVE_GRANT_MAX_AGE_MS;
      const changed = this.db
        .prepare(
          `UPDATE broker_native_client_grants SET expires_at=?
           WHERE grant_id=? AND expires_at=? AND revoked_at IS NULL
             AND station_id=? AND enrollment_id=? AND generation=?
             AND signing_key_id=? AND signing_generation=?
             AND app_identifier=? AND channel=? AND client_instance_id=?
             AND key_thumbprint=?`,
        )
        .run(
          expiresAt,
          grant.grant_id,
          request.expectedExpiresAt,
          scope.stationId,
          scope.enrollmentId,
          scope.routingGeneration,
          grant.signing_key_id,
          grant.signing_generation,
          surface.appIdentifier,
          surface.channel,
          surface.clientInstanceId,
          surface.keyThumbprint,
        );
      if (changed.changes !== 1)
        throw new NativeGrantRenewalConflict(
          request.renewalId,
          grant.expires_at,
        );
      this.db
        .prepare(
          `INSERT INTO broker_native_grant_renewals
           (grant_id,renewal_id,expected_expires_at,request_digest,
            result_expires_at,receipt_expires_at)
           VALUES(?,?,?,?,?,?)`,
        )
        .run(
          grant.grant_id,
          request.renewalId,
          request.expectedExpiresAt,
          requestDigest,
          expiresAt,
          expiresAt + NATIVE_GRANT_RENEWAL_GRACE_MS,
        );
      return {
        version: SELF_HOSTED_BROKER_NATIVE_GRANT_RENEWED_VERSION,
        renewalId: request.renewalId,
        expiresAt,
      };
    });
  }
  /** A native client can retire only its own grant using its bearer credential. */
  retireOwnNativeClientGrant(
    scope: SelfHostedBrokerNativeScopeV2,
    credential: BrokerCredential,
    surface: SelfHostedBrokerNativeClientSurfaceV2,
  ) {
    scope = validateNativeScope(scope);
    surface = validateNativeSurface(surface);
    return this.transaction(() => {
      const { grant } = this.nativeRoutingOwner(
        scope,
        credential,
        surface,
        true,
      );
      if (grant.revoked_at === null) {
        this.db
          .prepare(
            'UPDATE broker_native_client_grants SET revoked_at=? WHERE grant_id=? AND revoked_at IS NULL',
          )
          .run(this.now(), grant.grant_id);
      }
      this.retireNativeGrantConnections(grant.grant_id);
      return { retired: true };
    });
  }
  private retireNativeGrantConnections(grantId: string) {
    const now = this.now();
    this.db
      .prepare(
        `UPDATE broker_native_connections
         SET offer_sdp='',answer_sdp=NULL,station_proof=NULL,
             expires_at=MIN(expires_at,?)
         WHERE grant_id=?`,
      )
      .run(now, grantId);
  }
  /** A native client opens one bounded offer under its exact install grant. */
  openNativeConnection(
    scope: SelfHostedBrokerNativeScopeV2,
    credential: BrokerCredential,
    surface: SelfHostedBrokerNativeClientSurfaceV2,
    input: SelfHostedBrokerNativeConnectionOpenV2,
  ): SelfHostedBrokerNativeConnectionOpenedV2 {
    scope = validateNativeScope(scope);
    surface = validateNativeSurface(surface);
    if (
      !input ||
      input.version !== SELF_HOSTED_BROKER_NATIVE_CONNECTION_OPEN_VERSION
    )
      throw new Error('invalid_native_connection');
    assertText(input.nonce, 'nonce');
    if (
      typeof input.offerSdp !== 'string' ||
      input.offerSdp.length === 0 ||
      Buffer.byteLength(input.offerSdp) > SDP_LIMIT
    )
      throw new Error('offer_too_large');
    return this.transaction(() => {
      const { grant } = this.nativeRoutingOwner(scope, credential, surface);
      const now = this.now();
      this.retireUnavailableNativeConnections();
      const total = (
        this.db
          .prepare(
            'SELECT count(*) n FROM broker_native_connections WHERE expires_at>?',
          )
          .get(now) as { n: number }
      ).n;
      const station = (
        this.db
          .prepare(
            'SELECT count(*) n FROM broker_native_connections WHERE station_id=? AND expires_at>?',
          )
          .get(scope.stationId, now) as { n: number }
      ).n;
      const retained = (
        this.db
          .prepare('SELECT count(*) n FROM broker_native_connections')
          .get() as { n: number }
      ).n;
      if (total >= 1024 || station >= 32 || retained >= 10240)
        throw new Error('pending_limit');
      const clientId = surface.clientInstanceId;
      const replay = this.db
        .prepare(
          'SELECT 1 found FROM broker_native_connections WHERE station_id=? AND client_id=? AND nonce=?',
        )
        .get(scope.stationId, clientId, input.nonce);
      if (replay) throw new Error('connection_replayed');
      const expiresAt = now + 30_000;
      this.db
        .prepare(
          'INSERT INTO broker_native_connections VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        )
        .run(
          scope.stationId,
          scope.enrollmentId,
          scope.routingGeneration,
          clientId,
          input.nonce,
          grant.grant_id,
          input.offerSdp,
          null,
          null,
          now,
          expiresAt,
        );
      return {
        version: SELF_HOSTED_BROKER_NATIVE_CONNECTION_OPENED_VERSION,
        expiresAt,
      };
    });
  }
  /** The native bearer reads only signaling owned by its exact grant and surface. */
  readNativeConnection(
    scope: SelfHostedBrokerNativeScopeV2,
    credential: BrokerCredential,
    surface: SelfHostedBrokerNativeClientSurfaceV2,
    nonce: string,
  ): SelfHostedBrokerNativeConnectionAnswerV2 {
    scope = validateNativeScope(scope);
    surface = validateNativeSurface(surface);
    assertText(nonce, 'nonce');
    const result = this.transaction(() => {
      const { grant } = this.nativeRoutingOwner(
        scope,
        credential,
        surface,
        true,
      );
      this.retireUnavailableNativeConnections();
      if (grant.revoked_at !== null || grant.expires_at <= this.now())
        return { kind: 'refused' as const };
      const row = this.db
        .prepare(
          `SELECT answer_sdp,station_proof,expires_at
           FROM broker_native_connections
           WHERE station_id=? AND enrollment_id=? AND generation=?
             AND client_id=? AND nonce=? AND grant_id=?`,
        )
        .get(
          scope.stationId,
          scope.enrollmentId,
          scope.routingGeneration,
          surface.clientInstanceId,
          nonce,
          grant.grant_id,
        ) as
        | {
            answer_sdp: string | null;
            station_proof: string | null;
            expires_at: number;
          }
        | undefined;
      if (!row || row.expires_at <= this.now())
        return { kind: 'unavailable' as const };
      return {
        kind: 'answer' as const,
        answer: {
          version: SELF_HOSTED_BROKER_NATIVE_CONNECTION_ANSWER_VERSION,
          answerSdp: row.answer_sdp,
          stationProof: row.station_proof,
          expiresAt: row.expires_at,
        },
      };
    });
    if (result.kind === 'refused') throw new Error('broker_credential_refused');
    if (result.kind === 'unavailable')
      throw new Error('connection_unavailable');
    return result.answer;
  }
  /** Only the opted-in Station connector can see native v2 offers. */
  nativeOffers(
    scope: BrokerScope,
    connectorCredential: BrokerCredential,
    surface: SelfHostedBrokerNativeClientSurfaceV2,
    limit = 1,
  ): SelfHostedBrokerNativeConnectionOfferV2[] {
    scope = validateBrokerScope(scope);
    surface = validateNativeSurface(surface);
    // Four maximum-size (128 KiB) offers plus metadata stay below the
    // client's 1 MiB bounded response budget.
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 4)
      throw new Error('invalid_request');
    return this.transaction(() => {
      this.lease(scope, connectorCredential, 'connector');
      this.retireUnavailableNativeConnections();
      const rows = this.db
        .prepare(
          `SELECT c.client_id AS clientId,c.nonce,c.offer_sdp AS offerSdp,
                  c.expires_at AS expiresAt,g.app_identifier AS appIdentifier,
                  g.channel,g.client_instance_id AS clientInstanceId,
                  g.key_thumbprint AS keyThumbprint,
                  g.signing_key_id AS stationSigningKeyId,
                  g.signing_generation AS stationSigningGeneration
           FROM broker_native_connections c
           JOIN broker_native_client_grants g ON g.grant_id=c.grant_id
           WHERE c.station_id=? AND c.enrollment_id=? AND c.generation=?
             AND c.answer_sdp IS NULL AND c.expires_at>?
             AND g.revoked_at IS NULL AND g.expires_at>?
             AND g.app_identifier=? AND g.channel=?
             AND g.client_instance_id=? AND g.key_thumbprint=?
           ORDER BY c.created_at,c.client_id LIMIT ?`,
        )
        .all(
          scope.stationId,
          scope.enrollmentId,
          scope.routingGeneration,
          this.now(),
          this.now(),
          surface.appIdentifier,
          surface.channel,
          surface.clientInstanceId,
          surface.keyThumbprint,
          limit,
        ) as {
        clientId: string;
        nonce: string;
        offerSdp: string;
        expiresAt: number;
        appIdentifier: string;
        channel: SelfHostedBrokerNativeClientSurfaceV2['channel'];
        clientInstanceId: string;
        keyThumbprint: string;
        stationSigningKeyId: string;
        stationSigningGeneration: number;
      }[];
      return rows.map((row) => ({
        version: SELF_HOSTED_BROKER_NATIVE_CONNECTION_OFFER_VERSION,
        scope: {
          stationId: scope.stationId,
          enrollmentId: scope.enrollmentId,
          routingGeneration: scope.routingGeneration,
        },
        surface: {
          kind: 'station-native',
          appIdentifier: row.appIdentifier,
          channel: row.channel,
          clientInstanceId: row.clientInstanceId,
          keyThumbprint: row.keyThumbprint,
        },
        stationSigningKeyId: row.stationSigningKeyId,
        stationSigningGeneration: row.stationSigningGeneration,
        clientId: row.clientId,
        nonce: row.nonce,
        offerSdp: row.offerSdp,
        expiresAt: row.expiresAt,
      }));
    });
  }
  /** Connector answer admission rechecks the exact native surface and grant. */
  answerNativeConnection(
    scope: BrokerScope,
    connectorCredential: BrokerCredential,
    input: {
      version: typeof SELF_HOSTED_BROKER_NATIVE_CONNECTION_ANSWER_VERSION;
      surface: SelfHostedBrokerNativeClientSurfaceV2;
      stationSigningKeyId: string;
      stationSigningGeneration: number;
      clientId: string;
      nonce: string;
      answerSdp: string;
      stationProof: string;
    },
  ) {
    scope = validateBrokerScope(scope);
    const surface = validateNativeSurface(input.surface);
    if (input.version !== SELF_HOSTED_BROKER_NATIVE_CONNECTION_ANSWER_VERSION)
      throw new Error('invalid_native_connection');
    if (
      !SIGNING_KEY_ID.test(input.stationSigningKeyId) ||
      !Number.isSafeInteger(input.stationSigningGeneration) ||
      input.stationSigningGeneration < 1
    )
      throw new Error('invalid_signing_generation');
    assertText(input.clientId, 'client_id');
    assertText(input.nonce, 'nonce');
    if (
      input.clientId !== surface.clientInstanceId ||
      typeof input.answerSdp !== 'string' ||
      input.answerSdp.length === 0 ||
      typeof input.stationProof !== 'string' ||
      input.stationProof.length === 0 ||
      Buffer.byteLength(input.answerSdp) > SDP_LIMIT ||
      Buffer.byteLength(input.stationProof) > STATION_CONNECTION_PROOF_MAX_BYTES
    )
      throw new Error('answer_too_large');
    this.transaction(() => {
      this.lease(scope, connectorCredential, 'connector');
      this.retireUnavailableNativeConnections();
      const changed = this.db
        .prepare(
          `UPDATE broker_native_connections
           SET answer_sdp=?,station_proof=?
           WHERE station_id=? AND enrollment_id=? AND generation=?
             AND client_id=? AND nonce=? AND answer_sdp IS NULL AND expires_at>?
             AND EXISTS (
               SELECT 1 FROM broker_native_client_grants g
               WHERE g.grant_id=broker_native_connections.grant_id
                 AND g.revoked_at IS NULL AND g.expires_at>?
                 AND g.signing_key_id=? AND g.signing_generation=?
                 AND g.app_identifier=? AND g.channel=?
                 AND g.client_instance_id=? AND g.key_thumbprint=?
             )`,
        )
        .run(
          input.answerSdp,
          input.stationProof,
          scope.stationId,
          scope.enrollmentId,
          scope.routingGeneration,
          input.clientId,
          input.nonce,
          this.now(),
          this.now(),
          input.stationSigningKeyId,
          input.stationSigningGeneration,
          surface.appIdentifier,
          surface.channel,
          surface.clientInstanceId,
          surface.keyThumbprint,
        );
      if (changed.changes !== 1) throw new Error('connection_unavailable');
    });
    return { accepted: true };
  }
  /** Native inventory exposes binding metadata and state, never credentials or proof material. */
  listNativeClientGrants(
    scope: BrokerScope,
    routingCredential: BrokerCredential,
  ) {
    scope = validateBrokerScope(scope);
    this.lease(scope, routingCredential, 'routing');
    return this.db
      .prepare(
        `SELECT grant_id AS grantId,invitation_id AS invitationId,
                signing_key_id AS stationSigningKeyId,
                signing_generation AS stationSigningGeneration,
                app_identifier AS appIdentifier,channel,
                client_instance_id AS clientInstanceId,
                key_thumbprint AS keyThumbprint,
                issued_at AS issuedAt,expires_at AS expiresAt,
                revoked_at AS revokedAt
         FROM broker_native_client_grants
         WHERE station_id=? AND enrollment_id=? AND generation=?
         ORDER BY issued_at DESC,grant_id LIMIT 256`,
      )
      .all(scope.stationId, scope.enrollmentId, scope.routingGeneration);
  }
  /** Operator inventory contains identifiers and state, never routing secrets. */
  listClientGrants(scope: BrokerScope, routingCredential: BrokerCredential) {
    scope = validateBrokerScope(scope);
    this.lease(scope, routingCredential, 'routing');
    return this.db
      .prepare(
        `SELECT grant_id AS grantId,invitation_id AS invitationId,
                signing_key_id AS stationSigningKeyId,
                signing_generation AS stationSigningGeneration,
                issued_at AS issuedAt,expires_at AS expiresAt,revoked_at AS revokedAt
         FROM broker_client_grants
         WHERE station_id=? AND enrollment_id=? AND generation=?
         ORDER BY issued_at DESC,grant_id LIMIT 256`,
      )
      .all(scope.stationId, scope.enrollmentId, scope.routingGeneration);
  }
  private lease(
    scope: BrokerScope,
    credential: BrokerCredential,
    kind: 'connector' | 'routing',
  ) {
    const row = this.leaseOwner(scope, credential, kind);
    if (row.expires_at <= this.now())
      throw new Error('broker_credential_refused');
    return row;
  }
  private leaseOwner(
    scope: BrokerScope,
    credential: BrokerCredential,
    kind: 'connector' | 'routing',
  ) {
    const row = authenticatedLease(this.db, scope, credential, kind);
    if (row.withdrawn_at !== null) throw new Error('broker_credential_refused');
    return row;
  }
  /** Operator routing and per-client grants are distinct credential classes. */
  private routingOwner(scope: BrokerScope, credential: BrokerCredential) {
    scope = validateBrokerScope(scope);
    if (
      !credential ||
      typeof credential.id !== 'string' ||
      !ID.test(credential.id) ||
      typeof credential.secret !== 'string' ||
      !SECRET.test(credential.secret)
    )
      throw new Error('broker_credential_refused');
    const lease = this.db
      .prepare('SELECT * FROM broker_leases WHERE station_id=?')
      .get(scope.stationId) as LeaseRow | undefined;
    if (
      !lease ||
      lease.enrollment_id !== scope.enrollmentId ||
      lease.generation !== scope.routingGeneration ||
      lease.withdrawn_at !== null ||
      lease.expires_at <= this.now()
    )
      throw new Error('broker_credential_refused');
    if (credential.id === lease.routing_id) {
      this.lease(scope, credential, 'routing');
      return { lease, grantId: null };
    }
    const grant = this.db
      .prepare('SELECT * FROM broker_client_grants WHERE grant_id=?')
      .get(credential.id) as GrantRow | undefined;
    if (
      !grant ||
      grant.station_id !== scope.stationId ||
      grant.enrollment_id !== scope.enrollmentId ||
      grant.generation !== scope.routingGeneration ||
      grant.browser_origin !== scope.browserOrigin ||
      grant.revoked_at !== null ||
      grant.expires_at <= this.now() ||
      !timingSafeEqual(
        Buffer.from(grant.secret_hash),
        grantDigest(credential.secret),
      )
    )
      throw new Error('broker_credential_refused');
    return { lease, grantId: grant.grant_id };
  }
  private nativeRoutingOwner(
    scope: SelfHostedBrokerNativeScopeV2,
    credential: BrokerCredential,
    surface: SelfHostedBrokerNativeClientSurfaceV2,
    allowRetired = false,
    allowExpired = false,
  ) {
    scope = validateNativeScope(scope);
    surface = validateNativeSurface(surface);
    if (
      !credential ||
      typeof credential.id !== 'string' ||
      !ID.test(credential.id) ||
      typeof credential.secret !== 'string' ||
      !SECRET.test(credential.secret)
    )
      throw new Error('broker_credential_refused');
    const lease = this.db
      .prepare('SELECT * FROM broker_leases WHERE station_id=?')
      .get(scope.stationId) as LeaseRow | undefined;
    if (
      !lease ||
      lease.enrollment_id !== scope.enrollmentId ||
      lease.generation !== scope.routingGeneration ||
      lease.withdrawn_at !== null ||
      lease.expires_at <= this.now()
    )
      throw new Error('broker_credential_refused');
    const grant = this.db
      .prepare('SELECT * FROM broker_native_client_grants WHERE grant_id=?')
      .get(credential.id) as NativeGrantRow | undefined;
    if (
      !grant ||
      grant.station_id !== scope.stationId ||
      grant.enrollment_id !== scope.enrollmentId ||
      grant.generation !== scope.routingGeneration ||
      grant.app_identifier !== surface.appIdentifier ||
      grant.channel !== surface.channel ||
      grant.client_instance_id !== surface.clientInstanceId ||
      grant.key_thumbprint !== surface.keyThumbprint ||
      (!allowRetired && grant.revoked_at !== null) ||
      (!allowExpired && !allowRetired && grant.expires_at <= this.now()) ||
      !timingSafeEqual(
        Buffer.from(grant.secret_hash),
        nativeGrantDigest(credential.secret),
      )
    )
      throw new Error('broker_credential_refused');
    return { lease, grant };
  }
  renew(
    scope: BrokerScope,
    credential: BrokerCredential,
    expectedRevision: number,
    ttlMs = 60_000,
  ) {
    return this.transaction(() => {
      const lease = this.lease(scope, credential, 'connector');
      if (lease.lease_revision !== expectedRevision)
        throw new Error('lease_conflict');
      const next = this.now() + ttlMs;
      const result = this.db
        .prepare(
          `UPDATE broker_leases SET expires_at=?,lease_revision=lease_revision+1 WHERE station_id=? AND generation=? AND lease_revision=? AND withdrawn_at IS NULL`,
        )
        .run(next, scope.stationId, scope.routingGeneration, expectedRevision);
      if (result.changes !== 1) throw new Error('lease_conflict');
      return { expiresAt: next, revision: expectedRevision + 1 };
    });
  }
  private clearPause(stationId: string) {
    this.db
      .prepare('DELETE FROM broker_pauses WHERE station_id=?')
      .run(stationId);
  }
  pause(
    scope: BrokerScope,
    credential: BrokerCredential,
    expectedRevision: number,
  ) {
    this.transaction(() => {
      const lease = this.lease(scope, credential, 'connector');
      if (
        lease.last_seen_at === null ||
        lease.lease_revision !== expectedRevision
      )
        throw new Error('lease_conflict');
      // All admission paths see an expired lease. Only register can restore
      // the original deadline, and only while that deadline is still live.
      this.db
        .prepare('INSERT INTO broker_pauses VALUES(?,?,?)')
        .run(scope.stationId, scope.routingGeneration, lease.expires_at);
      this.db
        .prepare(
          'UPDATE broker_leases SET expires_at=0,lease_revision=lease_revision+1 WHERE station_id=?',
        )
        .run(scope.stationId);
      // Retain nonce tombstones, never SDP or proof material from a prior peer.
      for (const table of ['broker_connections', 'broker_native_connections']) {
        this.db
          .prepare(
            `UPDATE ${table} SET offer_sdp='',answer_sdp=NULL,station_proof=NULL,expires_at=0 WHERE station_id=? AND generation=?`,
          )
          .run(scope.stationId, scope.routingGeneration);
      }
    });
    for (const item of this.keyCandidates.values()) {
      if (
        item.offer.scope.stationId === scope.stationId &&
        item.offer.scope.routingGeneration === scope.routingGeneration
      ) {
        item.refused = true;
        item.candidate = null;
      }
    }
  }
  register(scope: BrokerScope, credential: BrokerCredential) {
    return this.transaction(() => {
      const lease = this.leaseOwner(scope, credential, 'connector');
      let expiresAt = lease.expires_at;
      const registeredAt = this.now();
      if (expiresAt <= registeredAt) {
        const pause = this.db
          .prepare(
            'SELECT expires_at FROM broker_pauses WHERE station_id=? AND generation=?',
          )
          .get(scope.stationId, scope.routingGeneration);
        if (
          typeof pause?.expires_at !== 'number' ||
          pause.expires_at <= registeredAt
        )
          throw new Error('broker_credential_refused');
        expiresAt = pause.expires_at;
        this.clearPause(scope.stationId);
      }
      const result = this.db
        .prepare(
          'UPDATE broker_leases SET last_seen_at=?,expires_at=? WHERE station_id=? AND enrollment_id=? AND generation=? AND withdrawn_at IS NULL',
        )
        .run(
          registeredAt,
          expiresAt,
          scope.stationId,
          scope.enrollmentId,
          scope.routingGeneration,
        );
      if (result.changes !== 1) throw new Error('lease_conflict');
      return { registeredAt, revision: lease.lease_revision, expiresAt };
    });
  }
  status(scope: BrokerScope, credential: BrokerCredential) {
    const { lease } = this.routingOwner(scope, credential);
    return {
      state:
        typeof lease.last_seen_at === 'number' &&
        lease.last_seen_at + 30_000 > this.now()
          ? 'online'
          : 'offline',
      routingGeneration: scope.routingGeneration,
      expiresAt: lease.expires_at,
    };
  }
  withdraw(scope: BrokerScope, credential: BrokerCredential) {
    this.transaction(() => {
      // Expiry ends admission, but the exact current owner can still retire it.
      this.leaseOwner(scope, credential, 'connector');
      this.clearPause(scope.stationId);
      const result = this.db
        .prepare(
          'UPDATE broker_leases SET withdrawn_at=? WHERE station_id=? AND generation=?',
        )
        .run(this.now(), scope.stationId, scope.routingGeneration);
      if (result.changes !== 1) throw new Error('lease_conflict');
      this.db
        .prepare(
          'DELETE FROM broker_connections WHERE station_id=? AND generation=?',
        )
        .run(scope.stationId, scope.routingGeneration);
      this.db
        .prepare('DELETE FROM broker_route_invitations WHERE station_id=?')
        .run(scope.stationId);
      this.db
        .prepare('DELETE FROM broker_client_grants WHERE station_id=?')
        .run(scope.stationId);
      this.db
        .prepare(
          'DELETE FROM broker_native_route_invitations WHERE station_id=?',
        )
        .run(scope.stationId);
      this.db
        .prepare('DELETE FROM broker_native_connections WHERE station_id=?')
        .run(scope.stationId);
      this.db
        .prepare('DELETE FROM broker_native_client_grants WHERE station_id=?')
        .run(scope.stationId);
    });
  }
  open(
    scope: BrokerScope,
    credential: BrokerCredential,
    input: { clientId: string; nonce: string; offerSdp: string },
  ) {
    return this.transaction(() => {
      const { grantId: owner } = this.routingOwner(scope, credential);
      assertText(input.clientId, 'client_id');
      assertText(input.nonce, 'nonce');
      if (
        typeof input.offerSdp !== 'string' ||
        input.offerSdp.length === 0 ||
        Buffer.byteLength(input.offerSdp) > SDP_LIMIT
      )
        throw new Error('offer_too_large');
      const now = this.now();
      this.db
        .prepare(
          "UPDATE broker_connections SET offer_sdp='',answer_sdp=NULL,station_proof=NULL WHERE expires_at<=? AND offer_sdp<>''",
        )
        .run(now);
      this.db
        .prepare('DELETE FROM broker_connections WHERE created_at + 330000 <=?')
        .run(now);
      const total = (
        this.db
          .prepare(
            'SELECT count(*) n FROM broker_connections WHERE expires_at>?',
          )
          .get(now) as { n: number }
      ).n;
      const station = (
        this.db
          .prepare(
            'SELECT count(*) n FROM broker_connections WHERE station_id=? AND expires_at>?',
          )
          .get(scope.stationId, now) as { n: number }
      ).n;
      const retained = (
        this.db.prepare('SELECT count(*) n FROM broker_connections').get() as {
          n: number;
        }
      ).n;
      if (total >= 1024 || station >= 32 || retained >= 10240)
        throw new Error('pending_limit');
      const replay = this.db
        .prepare(
          'SELECT 1 found FROM broker_connections WHERE station_id=? AND client_id=? AND nonce=?',
        )
        .get(scope.stationId, input.clientId, input.nonce);
      if (replay) throw new Error('connection_replayed');
      this.db
        .prepare(
          'INSERT INTO broker_connections VALUES(?,?,?,?,?,?,NULL,NULL,?,?)',
        )
        .run(
          scope.stationId,
          scope.enrollmentId,
          scope.routingGeneration,
          input.clientId,
          input.nonce,
          input.offerSdp,
          now,
          now + 30_000,
        );
      if (owner)
        this.db
          .prepare('INSERT INTO broker_connection_owners VALUES(?,?,?,?)')
          .run(scope.stationId, input.clientId, input.nonce, owner);
      return { expiresAt: now + 30_000 };
    });
  }
  answer(
    scope: BrokerScope,
    credential: BrokerCredential,
    input: {
      clientId: string;
      nonce: string;
      answerSdp: string;
      stationProof: string;
    },
  ) {
    return this.transaction(() => {
      this.lease(scope, credential, 'connector');
      this.retireUnavailableClientConnections();
      if (
        typeof input.answerSdp !== 'string' ||
        input.answerSdp.length === 0 ||
        typeof input.stationProof !== 'string' ||
        input.stationProof.length === 0 ||
        Buffer.byteLength(input.answerSdp) > SDP_LIMIT ||
        Buffer.byteLength(input.stationProof) >
          STATION_CONNECTION_PROOF_MAX_BYTES
      )
        throw new Error('answer_too_large');
      const result = this.db
        .prepare(
          `UPDATE broker_connections SET answer_sdp=?,station_proof=? WHERE station_id=? AND enrollment_id=? AND generation=? AND client_id=? AND nonce=? AND answer_sdp IS NULL AND expires_at>?`,
        )
        .run(
          input.answerSdp,
          input.stationProof,
          scope.stationId,
          scope.enrollmentId,
          scope.routingGeneration,
          input.clientId,
          input.nonce,
          this.now(),
        );
      if (result.changes !== 1) throw new Error('connection_unavailable');
    });
  }
  offers(scope: BrokerScope, credential: BrokerCredential, limit = 32) {
    return this.transaction(() => {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 32)
        throw new Error('invalid_request');
      this.lease(scope, credential, 'connector');
      this.retireUnavailableClientConnections();
      const now = this.now();
      this.db
        .prepare(
          "UPDATE broker_connections SET offer_sdp='',answer_sdp=NULL,station_proof=NULL WHERE expires_at<=? AND offer_sdp<>''",
        )
        .run(now);
      return this.db
        .prepare(`SELECT c.client_id AS clientId,c.nonce,c.offer_sdp AS offerSdp,
                         c.expires_at AS expiresAt,
                         COALESCE(g.browser_origin,?) AS browserOrigin
      FROM broker_connections c
      LEFT JOIN broker_connection_owners o
        ON o.station_id=c.station_id AND o.client_id=c.client_id AND o.nonce=c.nonce
      LEFT JOIN broker_client_grants g ON g.grant_id=o.grant_id
      WHERE c.station_id=? AND c.enrollment_id=? AND c.generation=?
        AND c.answer_sdp IS NULL AND c.expires_at>?
      ORDER BY c.created_at,c.client_id LIMIT ?`)
        .all(
          scope.browserOrigin,
          scope.stationId,
          scope.enrollmentId,
          scope.routingGeneration,
          now,
          limit,
        );
    });
  }
  read(
    scope: BrokerScope,
    credential: BrokerCredential,
    clientId: string,
    nonce: string,
  ) {
    return this.transaction(() => {
      const { grantId: owner } = this.routingOwner(scope, credential);
      const row = this.db
        .prepare(
          `SELECT c.answer_sdp,c.station_proof,c.expires_at,o.grant_id
           FROM broker_connections c LEFT JOIN broker_connection_owners o
           ON o.station_id=c.station_id AND o.client_id=c.client_id AND o.nonce=c.nonce
           WHERE c.station_id=? AND c.enrollment_id=? AND c.generation=? AND c.client_id=? AND c.nonce=?`,
        )
        .get(
          scope.stationId,
          scope.enrollmentId,
          scope.routingGeneration,
          clientId,
          nonce,
        ) as
        | {
            answer_sdp: string | null;
            station_proof: string | null;
            expires_at: number;
            grant_id: string | null;
          }
        | undefined;
      if (!row || row.expires_at <= this.now() || row.grant_id !== owner)
        throw new Error('connection_unavailable');
      return {
        answerSdp: row.answer_sdp,
        stationProof: row.station_proof,
        expiresAt: row.expires_at,
      };
    });
  }
}
