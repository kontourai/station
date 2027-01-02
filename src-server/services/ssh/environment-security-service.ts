import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import type { Stats } from 'node:fs';
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { hostname as resolveHostname } from 'node:os';
import { dirname, join } from 'node:path';
import {
  buildStationProofMessage,
  DEFAULT_GRANT_PAIRING_SCOPE,
  DEVICE_PAIRING_PROTOCOL_VERSION,
  ENVIRONMENT_SECURITY_SCHEMA_VERSION,
  type EnvironmentSecurityRecord,
  PAIRING_SCOPES,
  type PairedDevice,
  PUBLIC_HANDSHAKE_SCHEMA_VERSION,
  type PublicStationHandshake,
  type PublicStationProofResponse,
  REMOTE_AUTH_PROTOCOL_VERSION,
  STATION_COMPAT_MIN_CLIENT_PROTOCOL,
  STATION_COMPAT_PROTOCOL_VERSION,
  STATION_PROOF_PROTOCOL_VERSION,
  type StationCompatibility,
} from '@kontourai/station-contracts';
import {
  CLIENT_PROTOCOL_HEADER_CAPABILITY,
  PAIRING_SCOPE_ACCESS_MANAGE,
  pairingScopeIncludes,
} from '@kontourai/station-contracts/environment-security';
import {
  PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_CAPABILITY,
  PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
} from '@kontourai/station-contracts/product-telemetry';
import {
  capScopeToGroup,
  type StationGroup,
} from '@kontourai/station-contracts/station-groups';
import {
  assertExistingSecurityDirectory,
  EnvironmentSecurityRecordError,
  readEnvironmentSecurityRecord,
  readExistingEnvironmentSecurityRecord,
} from '@kontourai/station-shared/environment-security-record';
import { renameFileSyncRetrying } from '@kontourai/station-shared/fs-windows-compat';
import {
  isDeviceAccessManagementLeaf,
  isPairingApprovalLeaf,
  matchPairingScopeRule,
  requiredPairingScope,
} from '../../security/pairing-route-scopes.js';

export { EnvironmentSecurityRecordError } from '@kontourai/station-shared/environment-security-record';

import packageJson from '../../../package.json' with { type: 'json' };
import { resolveStationCapabilityFlags } from '../../capabilities/station-capability-flags.js';
import {
  isPeerChatMutation,
  isPeerConversationHandoff,
} from '../../routes/environments/peer-chat-policy.js';
import { isHostedTenantExecutionRequired } from '../../runtime/bootstrap/hosted-tenant-mode.js';
import type { CredentialMintKind } from '../../security/runtime-request-security.js';
import { sleep } from '../../utils/sleep.js';
import { principalForDeviceBinding } from '../access/device-binding-principal.js';
import { StationGroupsService } from '../access/station-groups-service.js';
import { isOperatorPrincipal } from '../identity/principal-kinds.js';
import { DevicePairingService } from './device-pairing-service.js';
import {
  identityToRestore,
  readCurrentRecord,
} from './environment-record-reads.js';

const SECURITY_DIRECTORY = 'security';
const RECORD_FILE = 'environment.json';
const LOCK_FILE = '.environment.lock';
const REVISION_EVIDENCE_KEY_PREFIX = 'revision-evidence-';
const LOCK_RETRY_MS = 10;
const LOCK_TIMEOUT_MS = 5_000;
const STALE_LOCK_AGE_MS = 2_000;
const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * What this host advertises about the client/server contract it speaks.
 *
 * `serverVersion` is read from the real package manifest rather than being
 * restated here, so a release can never ship a handshake that disagrees with
 * the build it came from. The version numbers next to it are contract
 * versions, not release versions — see `STATION_COMPAT_PROTOCOL_VERSION`.
 *
 * `capabilities` reuses the sub-protocol constants that already existed
 * (remote auth, device pairing, environment proof) instead of inventing a
 * parallel set: a client that only cares whether pairing changed can read one
 * entry without waiting on a whole-contract bump.
 *
 * The runtime's client-protocol admission (`client-protocol-admission.ts`)
 * enforces this same object, so what a host advertises and what it refuses
 * cannot drift apart.
 */
export const HOST_STATION_COMPATIBILITY: StationCompatibility = {
  serverVersion: packageJson.version,
  protocolVersion: STATION_COMPAT_PROTOCOL_VERSION,
  minClientProtocol: STATION_COMPAT_MIN_CLIENT_PROTOCOL,
  capabilities: {
    [PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_CAPABILITY]:
      PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
    remoteAuth: REMOTE_AUTH_PROTOCOL_VERSION,
    devicePairing: DEVICE_PAIRING_PROTOCOL_VERSION,
    environmentProof: STATION_PROOF_PROTOCOL_VERSION,
    // This host's CORS allow-list (runtime-http.ts) carries the header, so a
    // browser on another origin may start sending it here (#2962).
    [CLIENT_PROTOCOL_HEADER_CAPABILITY]: 1,
  },
};

interface EnvironmentSecurityServiceOptions {
  homeDir: string;
  /** Endpoint inputs are intentionally ignored: identity is endpoint-neutral. */
  hostname?: string;
  port?: number;
  /** Test seams for bounded lock behavior; production callers should omit. */
  lockRetryMs?: number;
  lockTimeoutMs?: number;
  staleLockAgeMs?: number;
  now?: () => number;
  isProcessAlive?: (pid: number) => boolean;
  hostIdentity?: string;
  /**
   * Set by the running Station, which holds the home's one lock
   * (`home-lock.ts`): whatever stands still here is a leftover, whoever left
   * it. A command on the same home doesn't know that.
   */
  soleStation?: boolean;
  /**
   * Deployment environment the handshake's capability flags are resolved
   * against (#4177). Read once at construction, like the hosted tenant
   * registry itself; defaults to `process.env`.
   */
  environment?: NodeJS.ProcessEnv;
  /**
   * #4519: the managed policy allows no remote clients; see
   * `DevicePairingService`'s `localClientsOnly`.
   */
  localClientsOnly?: boolean;
  /** #4519: the policy's organization, named on suspended devices. */
  managedOrganization?: string;
}

interface EnvironmentSecurityLockRecord {
  pid: number;
  nonce: string;
  createdAt: number;
  host: string;
}

function isNodeError(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

function createRecord(
  environmentId: string = randomUUID(),
): EnvironmentSecurityRecord {
  return {
    schemaVersion: ENVIRONMENT_SECURITY_SCHEMA_VERSION,
    environmentId,
    credential: randomBytes(32).toString('base64url'),
  };
}

/**
 * The locks this process holds or asks for now. A lock that names our pid but
 * is not among them was left by a former process with the same number, which in
 * a container is every process before this one.
 */
const ownLockNonces = new Set<string>();

function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but is owned by another user.
    return !isNodeError(error, 'ESRCH');
  }
}

function parseLockRecord(value: unknown): EnvironmentSecurityLockRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new EnvironmentSecurityRecordError(
      'Invalid environment security lock record',
    );
  }
  const lock = value as Record<string, unknown>;
  if (
    Object.keys(lock).sort().join(',') !== 'createdAt,host,nonce,pid' ||
    !Number.isSafeInteger(lock.pid) ||
    (lock.pid as number) <= 0 ||
    typeof lock.nonce !== 'string' ||
    !UUID_PATTERN.test(lock.nonce) ||
    typeof lock.createdAt !== 'number' ||
    !Number.isFinite(lock.createdAt) ||
    typeof lock.host !== 'string' ||
    lock.host.length === 0
  ) {
    throw new EnvironmentSecurityRecordError(
      'Invalid environment security lock record',
    );
  }
  return lock as unknown as EnvironmentSecurityLockRecord;
}

function isPeerEnrollmentMutation({
  method,
  path,
}: {
  method: string;
  path: string;
}): boolean {
  if (method.toUpperCase() === 'POST') {
    return (
      path === '/api/environments/peers/enrollments' ||
      /^\/api\/environments\/peers\/enrollments\/[a-f0-9-]{36}\/complete$/.test(
        path,
      )
    );
  }
  return (
    method.toUpperCase() === 'DELETE' &&
    /^\/api\/environments\/peers\/enrollments\/[a-f0-9-]{36}$/.test(path)
  );
}

/**
 * Owns Station's stable environment identity and remote bearer credential.
 * The private record never belongs in an HTTP response; use getPublicHandshake
 * for remote discovery and verifyCredential at the authorization boundary.
 */
/** Whether whoever work is for may still start something here. */
export type AccessState = 'stands' | 'waits' | 'ended';

export class EnvironmentSecurityService {
  readonly #homeDir: string;
  readonly #securityDir: string;
  readonly #recordPath: string;
  readonly #lockPath: string;
  readonly #lockRetryMs: number;
  readonly #lockTimeoutMs: number;
  readonly #staleLockAgeMs: number;
  readonly #now: () => number;
  readonly #isProcessAlive: (pid: number) => boolean;
  readonly #hostIdentity: string;
  readonly #soleStation: boolean;
  readonly #hosted: boolean;
  readonly #localClientsOnly: boolean;
  readonly #managedOrganization: string | undefined;
  #devicePairingService?: DevicePairingService;
  readonly #groups: StationGroupsService;

  constructor(options: EnvironmentSecurityServiceOptions) {
    this.#homeDir = options.homeDir;
    this.#securityDir = join(this.#homeDir, SECURITY_DIRECTORY);
    this.#recordPath = join(this.#securityDir, RECORD_FILE);
    this.#lockPath = join(this.#securityDir, LOCK_FILE);
    this.#lockRetryMs = options.lockRetryMs ?? LOCK_RETRY_MS;
    this.#lockTimeoutMs = options.lockTimeoutMs ?? LOCK_TIMEOUT_MS;
    this.#staleLockAgeMs = options.staleLockAgeMs ?? STALE_LOCK_AGE_MS;
    this.#now = options.now ?? Date.now;
    this.#isProcessAlive = options.isProcessAlive ?? defaultIsProcessAlive;
    this.#hostIdentity = options.hostIdentity ?? resolveHostname();
    this.#soleStation = options.soleStation === true;
    this.#hosted = isHostedTenantExecutionRequired(
      options.environment ?? process.env,
    );
    this.#groups = new StationGroupsService({ securityDir: this.#securityDir });
    this.#localClientsOnly = options.localClientsOnly === true;
    this.#managedOrganization = options.managedOrganization;
  }

  /**
   * #3557: what a device may actually use. A device tied to a person is
   * capped by that person's Station group. Uncapped: a device tied to no
   * person (the operator's own, including the desktop's home-possession
   * credentials, which are never tied to anyone) and a peer Station
   * delegation.
   */
  #capScope = (device: PairedDevice): string => {
    if (!device.principalBinding || device.kind === 'delegation')
      return device.scope;
    const { id } = principalForDeviceBinding(device.principalBinding);
    // A login the operator answered "It's mine" for is in no group: neither is
    // a token that still carries it.
    if (this.#devicePairingService?.isOperatorOwnedPrincipalId(id))
      return device.scope;
    return capScopeToGroup(device.scope, this.#groups.groupOf(id));
  };

  /**
   * #3557, first use only: people whose tied devices already held a
   * permission Member would remove before groups applied start as Admin, so
   * turning groups on takes nothing away. Afterwards the operator decides.
   * That groups have applied is marked apart from the record, so a lost
   * record is never reseeded: a stored grant the operator raised or capped
   * since would otherwise re-promote someone. Everyone then sits in Member.
   */
  async #seedGroups(pairing: DevicePairingService): Promise<void> {
    if (this.#groups.activated()) return;
    if (!this.#groups.exists()) {
      const admins = new Set<string>();
      for (const device of pairing.listDevices()) {
        if (
          device.revokedAt !== null ||
          !device.principalBinding ||
          device.kind === 'delegation'
        )
          continue;
        if (capScopeToGroup(device.scope, 'member') !== device.scope)
          admins.add(principalForDeviceBinding(device.principalBinding).id);
      }
      await this.#groups.seed([...admins]);
    }
    await this.#groups.markActivated(this.#now());
  }

  /** #3557: the group a person sits in. */
  groupOf(principalId: string): StationGroup {
    return this.#groups.groupOf(principalId);
  }

  /** #3557: every explicit group assignment. */
  groupAssignments() {
    return this.#groups.assignments();
  }

  /** See `StationGroupsService.knownAssignments`. */
  knownGroupAssignments() {
    return this.#groups.knownAssignments();
  }

  /** #3557: puts a person in a group (operator only; the route checks). */
  async assignGroup(
    principalId: string,
    group: StationGroup,
    expectedGroup?: StationGroup,
    assertCurrent?: () => void,
  ): Promise<void> {
    await this.#groups.assign(
      principalId,
      group,
      expectedGroup,
      assertCurrent,
      (id) => this.devicePairing.noteWhoIsHere(id),
    );
  }

  async initialize(): Promise<EnvironmentSecurityRecord> {
    await this.#ensureSecurityDirectory();
    let newHome = false;
    const record = await this.#withExclusiveLock(async () => {
      const recordExists = existsSync(this.#recordPath);
      newHome = !recordExists;
      const current = recordExists
        ? this.#readRecord()
        : createRecord(identityToRestore(this.#homeDir));
      if (!recordExists) {
        this.#writeRecordAtomically(current);
      }
      this.#ensureRevisionEvidenceKey(current.environmentId);
      return current;
    });
    this.#devicePairingService ??= new DevicePairingService({
      homeDir: this.#homeDir,
      environmentId: record.environmentId,
      newHome,
      now: this.#now,
      capScope: this.#capScope,
      ownerDeviceStanding: !this.#hosted,
      localClientsOnly: this.#localClientsOnly,
      ...(this.#managedOrganization
        ? { managedOrganization: this.#managedOrganization }
        : {}),
    });
    await this.#seedGroups(this.#devicePairingService);
    return record;
  }

  /**
   * Reads an already-provisioned environment record without changing the
   * selected Station home. This is deliberately separate from initialize():
   * profile-selected CLI reads must never bootstrap a missing or malformed
   * home merely because they need its operator credential.
   */
  async readExistingRecord(): Promise<EnvironmentSecurityRecord> {
    return readExistingEnvironmentSecurityRecord(this.#homeDir);
  }

  async rotateCredential(): Promise<EnvironmentSecurityRecord> {
    // Without an identity there is nothing to change, so nothing is created.
    this.#assertExistingSecurityDirectory();
    return this.#withExclusiveLock(async () => {
      const current = this.#readRecord();
      const rotated = createRecord(current.environmentId);
      this.#writeRecordAtomically(rotated);
      return rotated;
    });
  }

  async resetEnvironment(): Promise<EnvironmentSecurityRecord> {
    this.#assertExistingSecurityDirectory();
    return this.#withExclusiveLock(async () => {
      // A reset is explicit, but still refuses to overwrite corrupt state.
      const current = this.#readRecord();
      this.#devicePairingService ??= new DevicePairingService({
        homeDir: this.#homeDir,
        environmentId: current.environmentId,
        now: this.#now,
        capScope: this.#capScope,
        ownerDeviceStanding: !this.#hosted,
        localClientsOnly: this.#localClientsOnly,
        ...(this.#managedOrganization
          ? { managedOrganization: this.#managedOrganization }
          : {}),
        ...(this.#managedOrganization
          ? { managedOrganization: this.#managedOrganization }
          : {}),
      });
      // #3557: personal access tokens go first, so a reset that cannot
      // revoke them fails before changing anything.
      await this.#devicePairingService.clearPersonalTokens();
      const reset = createRecord();
      const resetKeyPath = this.#revisionEvidenceKeyPath(reset.environmentId);
      this.#ensureRevisionEvidenceKey(reset.environmentId);
      try {
        // Publish the new identity only after its authority key is durable.
        // A restart can therefore never observe a reset environment without
        // the key needed to validate its revision evidence.
        this.#writeRecordAtomically(reset);
      } catch (error) {
        rmSync(resetKeyPath, { force: true });
        this.#fsyncSecurityDirectory();
        throw error;
      }
      rmSync(this.#revisionEvidenceKeyPath(current.environmentId), {
        force: true,
      });
      this.#fsyncSecurityDirectory();
      this.#devicePairingService.resetEnvironment(reset.environmentId);
      // Again, for a token minted while the reset ran. A mint finishing after
      // this can still survive, but its person's devices are gone by then.
      await this.#devicePairingService.clearPersonalTokens();
      return reset;
    });
  }

  verifyCredential(candidate: string): boolean {
    return (
      this.verifyOperatorCredential(candidate) ||
      (this.#devicePairingService?.verifyCredential(candidate) ?? false)
    );
  }

  /**
   * Resolves a credential to the paired device it belongs to. Deliberately
   * distinct from {@link verifyCredential}: the operator credential is never
   * a device, so an operator-only caller (loopback, or the master bearer
   * token) resolves to null here even though verifyCredential accepts it.
   * Web Push subscription routes require this — not verifyCredential — to
   * enforce that only a paired device can subscribe.
   */
  /**
   * #1796: whether a paired device may still give full access, as
   * `mayGrantFullAccess` answers when it is chosen
   * (`DevicePairingService.deviceMayGiveFullAccess`).
   */
  deviceHoldsFullAccess(deviceId: string): boolean {
    return (
      this.#devicePairingService?.deviceMayGiveFullAccess(deviceId) ?? false
    );
  }

  /** `DevicePairingService.onlyOwnersSoFar`. */
  onlyOwnersSoFar(): boolean {
    return this.#devicePairingService?.onlyOwnersSoFar() ?? false;
  }

  /**
   * #3568: whether the device or personal access token that queued a chat
   * message may still send one: live (not revoked, not expired) and holding,
   * after its person's group cap (#3557), the scope the live route itself
   * requires, read from the route table rather than restated here. One tied
   * to an account also needs it current: enabled, and not signed out
   * everywhere at or after `since` (when the message was queued).
   *
   * `null`: it waits for the owner's answer. So does everything left behind
   * under a login while this computer's own isn't known; whoever writes
   * `inPerson` goes on meanwhile.
   */
  deviceMaySendChat(
    credentialId: string,
    since?: number,
    inPerson = false,
  ): boolean | null {
    const required = requiredPairingScope('POST', '/api/orchestration/chat');
    const pairing = this.#devicePairingService;
    if (!required || !pairing) return false;
    const access = pairing.credentialScopeAccess(credentialId, required, since);
    if (access !== true) return access;
    if (!inPerson && pairing.waitsForOwnLogin(credentialId)) return null;
    if (pairing.deviceOwner(credentialId)?.kind !== 'unconfirmed') return true;
    // A pending answer holds the entry. Once somebody else is named,
    // the message the device queued as the operator cannot be sent.
    return pairing.isOpenPrincipalId(`human:device:${credentialId}`)
      ? null
      : false;
  }

  /**
   * Whether the connected Station or device a recorded principal id names may
   * still start something here, by the question a queued message is asked:
   * nothing goes on by itself that couldn't be sent. `waits`: nobody can say
   * yet, because the owner hasn't answered for it or the list of devices was
   * lost. A guest account ends when the owner disables its sign-in, and a login
   * that is somebody else's when nothing of theirs has access any more.
   * `undefined`: a login nobody has answered for, or a current account.
   */
  accessState(principalId: string): AccessState | undefined {
    const id = /^(?:station|human:device):(.+)$/u.exec(principalId)?.[1];
    const pairing = this.#devicePairingService;
    if (!pairing) return undefined;
    if (id === undefined) {
      if (pairing.isDisabledAccount(principalId)) return 'ended';
      const required = requiredPairingScope('POST', '/api/orchestration/chat');
      return required && pairing.anothersLoginAccess(principalId, required);
    }
    const may = this.deviceMaySendChat(id);
    if (may !== false) return may ? 'stands' : 'waits';
    return pairing.deviceListLost &&
      !pairing.listDevices().some((device) => device.id === id)
      ? 'waits'
      : 'ended';
  }

  canSharePersonalConversation(requesterId: string, ownerId: string): boolean {
    return (
      this.#devicePairingService?.canSharePersonalConversation(
        requesterId,
        ownerId,
      ) ?? false
    );
  }

  personalConversationOwnerIds(
    requesterId: string,
  ): readonly string[] | undefined {
    return this.#devicePairingService?.personalConversationOwnerIds(
      requesterId,
    );
  }

  identifyDevice(candidate: string): PairedDevice | null {
    return this.#devicePairingService?.identifyDevice(candidate) ?? null;
  }

  /**
   * Mint-time home-possession stamp for a paired-device credential.
   * Operator credentials never carry it.
   */
  credentialLocality(candidate: string): 'home-possession' | undefined {
    return this.#devicePairingService?.credentialLocality(candidate);
  }

  /** Pass-through to the pairing store's mint-kind lookup (archive#3677 PR 3). */
  credentialMintKind(candidate: string): CredentialMintKind | undefined {
    return this.#devicePairingService?.credentialMintKind(candidate);
  }

  /**
   * The space-delimited {@link PairingScope} string granted to a credential
   * (archive#1098), or `undefined` when the credential is invalid/revoked.
   * The operator bootstrap credential — which predates scoping — resolves to
   * {@link DEFAULT_GRANT_PAIRING_SCOPE}, the frozen historical four-token
   * string; a paired device resolves to whatever scope its grant was created
   * with. Note since archive#1398 that the default grant is no longer
   * the whole vocabulary: the bootstrap credential deliberately does NOT
   * carry `inference:invoke`, because widening it on a build upgrade would
   * grant fleet invocation to a credential nobody re-consented for. Reaching
   * `/api/inference/**` requires a grant minted with the `inference` preset,
   * even for the operator (`docs/design/inference-fleet.md` §11 slice 2).
   * This is the single source `runtime-http.ts`'s scope-enforcement
   * middleware and the terminal/voice WebSocket auth wiring both call
   * through — see `src-server/security/pairing-route-scopes.ts`.
   */
  resolveGrantedScope(candidate: string): string | undefined {
    if (this.verifyOperatorCredential(candidate))
      return DEFAULT_GRANT_PAIRING_SCOPE;
    // #3557: never the raw grant: a device tied to a person is capped by
    // that person's Station group, here and in every reader of this.
    const scope = this.#devicePairingService?.effectiveScope(candidate);
    // An owner device reaches the `access:manage` route tier, as the host
    // launcher browser does. Derived per request and never stored, so the
    // grant and the scope on the wire are unchanged (principals.md R2).
    if (
      scope !== undefined &&
      !pairingScopeIncludes(scope, PAIRING_SCOPE_ACCESS_MANAGE) &&
      this.credentialHasOwnerStanding(candidate)
    )
      return PAIRING_SCOPES.filter(
        (token) =>
          token === PAIRING_SCOPE_ACCESS_MANAGE ||
          pairingScopeIncludes(scope, token),
      ).join(' ');
    return scope;
  }

  /** See `DevicePairingService.credentialHasOwnerStanding`. */
  credentialHasOwnerStanding(candidate: string): boolean {
    return (
      this.#devicePairingService?.credentialHasOwnerStanding(candidate) ?? false
    );
  }

  /** See `DevicePairingService.scopeGivesOwnerStanding`. */
  scopeGivesOwnerStanding(scope: string): boolean {
    return this.#devicePairingService?.scopeGivesOwnerStanding(scope) ?? false;
  }

  /** See `DevicePairingService.isOperatorOwnedPrincipalId`. */
  isOperatorOwnedPrincipalId(principalId: string): boolean {
    return (
      this.#devicePairingService?.isOperatorOwnedPrincipalId(principalId) ??
      isOperatorPrincipal(principalId)
    );
  }

  /** {@link credentialHasOwnerStanding}, by device id, for background work. */
  deviceHasOwnerStanding(deviceId: string): boolean {
    return (
      this.#devicePairingService?.deviceHasOwnerStanding(deviceId) ?? false
    );
  }

  verifyOperatorCredential(candidate: string): boolean {
    let stored: string;
    try {
      stored = this.#readRecord().credential;
    } catch {
      return false;
    }
    // Hashing both values makes timingSafeEqual length-independent and avoids
    // exposing credential length through an early-return comparison.
    const candidateDigest = createHash('sha256').update(candidate).digest();
    const storedDigest = createHash('sha256').update(stored).digest();
    return timingSafeEqual(candidateDigest, storedDigest);
  }

  /**
   * Returns a stable, keyed pseudonym for public-pairing audit evidence. The
   * Station credential is already a durable owner-only secret, so this does
   * not add another private-key lifecycle. Corrupt or unavailable security
   * state deliberately propagates instead of weakening audit correlation.
   */
  pseudonymizePairingAuditSource(source: string): string {
    const { credential } = this.#readRecord();
    return createHmac('sha256', Buffer.from(credential, 'base64url'))
      .update('station.pairing.audit.source.v1\0')
      .update(source)
      .digest('base64url');
  }

  /**
   * Domain-separated authority receipt for immutable revision evidence.
   * This deliberately does not reuse the public pairing-audit pseudonym API:
   * the two domains have different disclosure and verification contracts.
   */
  signRevisionEvidenceAuthorityBinding(canonicalBinding: string): string {
    const { environmentId } = this.#readRecord();
    const signature = createHmac(
      'sha256',
      this.#readRevisionEvidenceKey(environmentId),
    )
      .update('station.revision-evidence.authority.v1\0')
      .update(canonicalBinding)
      .digest('base64url');
    if (this.#readRecord().environmentId !== environmentId) {
      throw new EnvironmentSecurityRecordError(
        'Environment identity changed while signing revision evidence',
      );
    }
    return signature;
  }

  #revisionEvidenceKeyPath(environmentId: string): string {
    return join(
      this.#securityDir,
      `${REVISION_EVIDENCE_KEY_PREFIX}${environmentId}.key`,
    );
  }

  #ensureRevisionEvidenceKey(environmentId: string): Buffer {
    const path = this.#revisionEvidenceKeyPath(environmentId);
    if (existsSync(path)) return this.#readRevisionEvidenceKey(environmentId);
    const key = randomBytes(32);
    const candidate = `${path}.candidate.${randomUUID()}`;
    let descriptor: number | undefined;
    try {
      descriptor = openSync(
        candidate,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        PRIVATE_FILE_MODE,
      );
      if (process.platform !== 'win32') {
        fchmodSync(descriptor, PRIVATE_FILE_MODE);
      }
      writeFileSync(descriptor, key.toString('base64url'), {
        encoding: 'utf8',
      });
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      linkSync(candidate, path);
    } catch (error) {
      if (!isNodeError(error, 'EEXIST')) throw error;
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
      rmSync(candidate, { force: true });
    }
    this.#fsyncSecurityDirectory();
    return this.#readRevisionEvidenceKey(environmentId);
  }

  #readRevisionEvidenceKey(environmentId: string): Buffer {
    const path = this.#revisionEvidenceKeyPath(environmentId);
    const status = lstatSync(path);
    if (
      !status.isFile() ||
      status.isSymbolicLink() ||
      (process.platform !== 'win32' && (status.mode & 0o777) !== 0o600)
    )
      throw new EnvironmentSecurityRecordError(
        'Unsafe revision evidence authority key',
      );
    const encoded = readFileSync(path, 'utf8');
    if (!BASE64URL_PATTERN.test(encoded))
      throw new EnvironmentSecurityRecordError(
        'Invalid revision evidence authority key',
      );
    const key = Buffer.from(encoded, 'base64url');
    if (key.length !== 32 || key.toString('base64url') !== encoded)
      throw new EnvironmentSecurityRecordError(
        'Invalid revision evidence authority key',
      );
    return key;
  }

  #fsyncSecurityDirectory(): void {
    if (process.platform === 'win32') return;
    const descriptor = openSync(this.#securityDir, constants.O_RDONLY);
    try {
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  }

  authorizeCredential(
    candidate: string,
    request: {
      method: string;
      path: string;
      activity?: {
        lastSeenFrom?: Exclude<PairedDevice['lastSeenFrom'], null>;
      };
      /** #6019: the request carried a device proof that held. */
      deviceProven?: true;
    },
  ): boolean {
    if (this.verifyOperatorCredential(candidate)) return true;
    if (
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(
        request.method.toUpperCase(),
      ) &&
      (request.path === '/api/environments/peers' ||
        request.path.startsWith('/api/environments/peers/'))
    ) {
      // Home sign-ins can use a saved peer and request reviewed enrollment.
      // A paired owner device can use the peer only. Neither can write its
      // credential directly. The route still checks scope and live authority.
      const homeSignIn =
        !this.#hosted && this.credentialMintKind(candidate) !== undefined;
      const conversation =
        isPeerChatMutation(request.method, request.path) ||
        isPeerConversationHandoff(request.method, request.path);
      if (
        !(homeSignIn && isPeerEnrollmentMutation(request)) &&
        !(
          conversation &&
          (homeSignIn || this.credentialHasOwnerStanding(candidate))
        )
      )
        return false;
    }
    if (
      matchPairingScopeRule(request.method, request.path)?.personalTokens ===
        'refused' &&
      this.identifyDevice(candidate)?.credentialKind === 'personal-token'
    )
      return false;
    if (request.path.startsWith('/api/pairing')) {
      if (
        isDeviceAccessManagementLeaf(request) &&
        this.#devicePairingService?.deviceAccessAdministrator(candidate)
      ) {
        return request.activity
          ? this.#devicePairingService.recordCredentialActivity(
              candidate,
              request.activity.lastSeenFrom,
            )
          : true;
      }
      // Native desktop credentials prove home possession at local-grant mint
      // time. They are the desktop operator's authority for this family,
      // unlike ordinary paired devices (even those carrying access:manage).
      // The HTTP scope gate still checks the current grant for each route.
      // #6019: the enrolled Station app holds that authority only on a
      // request its device key signed.
      const pairing = this.#devicePairingService;
      if (
        pairing &&
        (pairing.isLocalGrantMintedCredential(candidate) ||
          (request.deviceProven === true &&
            pairing.credentialMintKind(candidate) === 'desktop-host'))
      ) {
        return request.activity
          ? pairing.recordCredentialActivity(
              candidate,
              request.activity.lastSeenFrom,
            )
          : true;
      }
      if (
        this.#devicePairingService?.credentialMayManagePairing(candidate) &&
        (isPairingApprovalLeaf(request) ||
          isDeviceAccessManagementLeaf(request) ||
          (request.method.toUpperCase() === 'GET' &&
            request.path === '/api/pairing/endpoint-suggestions') ||
          // #6048: the reachability read, and publishing or removing this
          // Station on the tailnet. The handlers admit a change only from
          // a device signed in on this computer; an owner device elsewhere
          // reads the diagnosis and is refused the change.
          (request.method.toUpperCase() === 'GET' &&
            request.path === '/api/pairing/reachability') ||
          (request.method.toUpperCase() === 'POST' &&
            (request.path === '/api/pairing/reachability/tailnet' ||
              request.path === '/api/pairing/reachability/tailnet/remove')) ||
          (request.method.toUpperCase() === 'POST' &&
            request.path === '/api/pairing/offers') ||
          // #6048: checking the address a new code will carry, for whoever
          // may create that code.
          (request.method.toUpperCase() === 'POST' &&
            request.path === '/api/pairing/endpoint-check') ||
          (request.method.toUpperCase() === 'DELETE' &&
            /^\/api\/pairing\/offers\/[^/]+$/.test(request.path)))
      ) {
        return request.activity
          ? this.#devicePairingService.recordCredentialActivity(
              candidate,
              request.activity.lastSeenFrom,
            )
          : true;
      }
      // archive#1887: other device grants have ONE narrow
      // exception. A device the operator explicitly promoted (scope carries
      // `access:approve`) may act on PENDING REQUESTS — list, confirm, deny —
      // and nothing else here: not creating offers, not revoking devices, not
      // reading the device inventory.
      //
      // The exception is expressed as an allow-list of exact leaves rather
      // than a prefix, because `/api/pairing` is where the authority to mint
      // further authority lives; a prefix match would silently absorb every
      // route added under it later. `access:manage` is deliberately NOT
      // honoured here — it is inherited through the default grant by migrated,
      // scope-omitting, and continuity-flow credentials that never chose it,
      // so honouring it would elevate all of them at once.
      if (!isPairingApprovalLeaf(request)) return false;
      // The shared decidability predicate (operator already returned above,
      // so only the promoted-device half can admit here). Read-side surfaces
      // consume the same method, so what the UI offers and what this boundary
      // admits cannot drift.
      const approved = this.credentialMayDecidePairingRequests(candidate);
      return approved && request.activity
        ? (this.#devicePairingService?.recordCredentialActivity(
            candidate,
            request.activity.lastSeenFrom,
          ) ?? false)
        : approved;
    }
    return request.activity
      ? (this.#devicePairingService?.recordCredentialActivity(
          candidate,
          request.activity.lastSeenFrom,
        ) ?? false)
      : (this.#devicePairingService?.verifyCredential(candidate) ?? false);
  }

  /**
   * Whether `candidate` would be admitted by {@link authorizeCredential} to
   * the pending-request approval leaves (#765 D5): the operator credential,
   * a host-issued browser session, or a device explicitly promoted with `access:approve`
   * ({@link DevicePairingService.credentialMayApprovePairing}). These same
   * derivations that branch composes at the HTTP boundary, exported so a
   * read-side surface (the attention projection's Approve/Deny affordance)
   * consumes the boundary's own predicate rather than re-deriving it — a
   * second reader of an authorization decision eventually gets it wrong.
   *
   * Deliberately side-effect free: unlike the boundary branch it never
   * records device activity, because answering "could this caller decide?"
   * is not the caller acting.
   */
  credentialMayDecidePairingRequests(candidate: string): boolean {
    if (
      this.verifyOperatorCredential(candidate) ||
      this.#devicePairingService?.isLocalGrantMintedCredential(candidate) ||
      this.#devicePairingService?.credentialMayManagePairing(candidate)
    )
      return true;
    return (
      this.#devicePairingService?.credentialMayApprovePairing(candidate) ??
      false
    );
  }

  /**
   * The host-issued browser or an owner device: it manages device access but is
   * held to device grants only. The pairing service owns the rule; this is its
   * credential-level answer for readers that hold only this service.
   */
  credentialMayManagePairing(candidate: string): boolean {
    return (
      this.#devicePairingService?.credentialMayManagePairing(candidate) ?? false
    );
  }

  get devicePairing(): DevicePairingService {
    if (!this.#devicePairingService) {
      throw new EnvironmentSecurityRecordError(
        'Environment security service is not initialized',
      );
    }
    return this.#devicePairingService;
  }

  async getPublicHandshake(
    peerChatEnabled = false,
    sharedProjectRooms = false,
  ): Promise<PublicStationHandshake> {
    const { environmentId } = await this.#currentRecord();
    return {
      schemaVersion: PUBLIC_HANDSHAKE_SCHEMA_VERSION,
      environmentId,
      authentication: {
        scheme: 'bearer',
        protocolVersion: REMOTE_AUTH_PROTOCOL_VERSION,
      },
      transports: {
        http: REMOTE_AUTH_PROTOCOL_VERSION,
        sse: REMOTE_AUTH_PROTOCOL_VERSION,
        websocket: REMOTE_AUTH_PROTOCOL_VERSION,
      },
      // Additive: every field above is byte-identical to what pre-contract
      // clients already parse, so adding this cannot change their behavior.
      compatibility: { ...HOST_STATION_COMPATIBILITY },
      // Additive (archive#1095): same guarantee as `compatibility` above.
      // station-capability-flags.ts is the single source of truth — add a
      // flag there, not here. It withdraws flags this deployment can't serve.
      capabilities: resolveStationCapabilityFlags({
        hosted: this.#hosted,
        peerChatEnabled,
        sharedProjectRooms,
      }),
    };
  }

  async createPublicProof(nonce: string): Promise<PublicStationProofResponse> {
    const { environmentId, credential } = await this.#currentRecord();
    const signature = createHmac('sha256', Buffer.from(credential, 'base64url'))
      .update(buildStationProofMessage(environmentId, nonce))
      .digest('base64url');
    return {
      protocolVersion: STATION_PROOF_PROTOCOL_VERSION,
      environmentId,
      nonce,
      signature,
    };
  }

  async #ensureSecurityDirectory(): Promise<void> {
    await mkdir(this.#homeDir, {
      recursive: true,
      mode: PRIVATE_DIRECTORY_MODE,
    });
    let created = false;
    try {
      await mkdir(this.#securityDir, { mode: PRIVATE_DIRECTORY_MODE });
      created = true;
    } catch (error) {
      if (!isNodeError(error, 'EEXIST')) throw error;
    }
    this.#assertExistingSecurityDirectory(this.#securityDir, !created);
    if (created && process.platform !== 'win32') {
      const descriptor = openSync(this.#securityDir, constants.O_RDONLY);
      try {
        fchmodSync(descriptor, PRIVATE_DIRECTORY_MODE);
      } finally {
        closeSync(descriptor);
      }
    }
  }

  /** Validates an existing security directory without creating or repairing it. */
  #assertExistingSecurityDirectory(
    securityDir = this.#securityDir,
    enforcePrivateMode = true,
  ): Stats {
    return assertExistingSecurityDirectory(securityDir, enforcePrivateMode);
  }

  async #withExclusiveLock<T>(operation: () => Promise<T>): Promise<T> {
    const nonce = randomUUID();
    ownLockNonces.add(nonce);
    try {
      return await this.#withLockNonce(nonce, operation);
    } finally {
      ownLockNonces.delete(nonce);
    }
  }

  async #withLockNonce<T>(
    nonce: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const deadline = this.#now() + this.#lockTimeoutMs;
    const lock: EnvironmentSecurityLockRecord = {
      pid: process.pid,
      nonce,
      createdAt: this.#now(),
      host: this.#hostIdentity,
    };
    const candidatePath = join(
      this.#securityDir,
      `${LOCK_FILE}.candidate.${nonce}`,
    );
    const candidate = openSync(
      candidatePath,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
      PRIVATE_FILE_MODE,
    );
    try {
      writeFileSync(candidate, `${JSON.stringify(lock)}\n`, {
        encoding: 'utf8',
      });
      fsyncSync(candidate);
    } catch (error) {
      rmSync(candidatePath, { force: true });
      throw error;
    } finally {
      closeSync(candidate);
    }
    let acquired = false;
    let seen: { file: string; since: number } | undefined;
    while (!acquired) {
      try {
        // A hard link makes the already-complete candidate visible at the
        // canonical lock path without replacing an existing owner.
        linkSync(candidatePath, this.#lockPath);
        rmSync(candidatePath);
        acquired = true;
      } catch (error) {
        if (!isNodeError(error, 'EEXIST')) {
          rmSync(candidatePath, { force: true });
          throw error;
        }
        try {
          if (this.#soleStation) seen = this.#clearLeftoverLock(seen);
          else this.#recoverStaleLockIfSafe();
        } catch (unreadable) {
          rmSync(candidatePath, { force: true });
          throw unreadable;
        }
        if (this.#now() >= deadline) {
          rmSync(candidatePath, { force: true });
          throw new EnvironmentSecurityRecordError(
            'Timed out acquiring environment security record lock',
            { cause: error },
          );
        }
        await sleep(this.#lockRetryMs);
      }
    }
    let result: T | undefined;
    let operationError: unknown;
    try {
      result = await operation();
    } catch (error) {
      operationError = error;
    }
    let current: { record: EnvironmentSecurityLockRecord; status: Stats };
    try {
      current = this.#readLockRecord();
    } catch (error) {
      // Missing here means something removed the lock out from under its own
      // owner, so this caller can no longer prove it held it. Acquisition
      // reads ENOENT as "free"; the ownership check must not.
      if (isNodeError(error, 'ENOENT')) {
        throw new EnvironmentSecurityRecordError(
          'Environment security lock disappeared while held',
          { cause: error },
        );
      }
      throw error;
    }
    if (current.record.nonce !== nonce) {
      throw new EnvironmentSecurityRecordError(
        'Environment security lock ownership changed unexpectedly',
      );
    }
    // Ownership was proven just above; a lock that vanished in between is
    // the same external removal, and a raw ENOENT here would mask the
    // operation's own error below.
    await rm(this.#lockPath, { force: true });
    if (operationError) throw operationError;
    return result as T;
  }

  #readLockRecord(): { record: EnvironmentSecurityLockRecord; status: Stats } {
    this.#normalizeInterruptedLockPublication();
    const status = lstatSync(this.#lockPath);
    if (!status.isFile() || status.isSymbolicLink() || status.nlink !== 1) {
      throw new EnvironmentSecurityRecordError(
        'Unsafe environment security lock type',
      );
    }
    if (process.platform !== 'win32' && (status.mode & 0o077) !== 0) {
      throw new EnvironmentSecurityRecordError(
        'Unsafe environment security lock permissions',
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.#lockPath, 'utf8'));
    } catch (error) {
      // A lock that disappears between the type check above and this read is
      // free, not invalid: its owner finished and unlinked it. Let the raw
      // ENOENT through so #recoverStaleLockIfSafe recognizes it and lets
      // acquisition retry. Every other read or parse failure stays closed.
      if (isNodeError(error, 'ENOENT')) throw error;
      throw new EnvironmentSecurityRecordError(
        'Invalid environment security lock record',
        { cause: error },
      );
    }
    return { record: parseLockRecord(parsed), status };
  }

  #normalizeInterruptedLockPublication(): void {
    const status = lstatSync(this.#lockPath);
    if (status.nlink !== 2) return;
    const prefix = `${LOCK_FILE}.candidate.`;
    const candidates = readdirSync(this.#securityDir)
      .filter((entry) => entry.startsWith(prefix))
      .map((entry) => join(this.#securityDir, entry))
      .filter((path) => {
        const candidate = lstatSync(path);
        return (
          candidate.isFile() &&
          !candidate.isSymbolicLink() &&
          candidate.dev === status.dev &&
          candidate.ino === status.ino
        );
      });
    if (candidates.length === 0) {
      // An owner publishes with link-then-unlink: sampling nlink === 2 and
      // then finding no candidate means its unlink landed in between. Prove
      // that reading, rather than assuming it: the same inode must now have
      // one link. Anything else stays fail-closed.
      const settled = lstatSync(this.#lockPath);
      if (
        settled.dev === status.dev &&
        settled.ino === status.ino &&
        settled.nlink === 1
      )
        return;
      throw new EnvironmentSecurityRecordError(
        'Unsafe environment security lock type',
      );
    }
    if (candidates.length !== 1) {
      throw new EnvironmentSecurityRecordError(
        'Unsafe environment security lock type',
      );
    }
    const candidatePath = candidates[0];
    const candidateNonce = candidatePath.slice(
      candidatePath.lastIndexOf(prefix) + prefix.length,
    );
    const record = parseLockRecord(
      JSON.parse(readFileSync(this.#lockPath, 'utf8')),
    );
    if (record.nonce !== candidateNonce) {
      throw new EnvironmentSecurityRecordError(
        'Unsafe environment security lock publication',
      );
    }
    rmSync(candidatePath);
    const normalized = lstatSync(this.#lockPath);
    if (
      normalized.dev !== status.dev ||
      normalized.ino !== status.ino ||
      normalized.nlink !== 1
    ) {
      throw new EnvironmentSecurityRecordError(
        'Environment security lock changed during publication recovery',
      );
    }
  }

  /**
   * A command holds this lock for an instant. The same file still there after
   * a while of watching, readable or not, belongs to nobody.
   */
  #clearLeftoverLock(
    seen: { file: string; since: number } | undefined,
  ): { file: string; since: number } | undefined {
    let status: Stats;
    try {
      status = lstatSync(this.#lockPath);
    } catch (error) {
      if (isNodeError(error, 'ENOENT')) return undefined;
      throw error;
    }
    if (!status.isFile())
      throw new EnvironmentSecurityRecordError(
        'Unsafe environment security lock type',
      );
    const file = `${status.dev}:${status.ino}:${status.mtimeMs}`;
    if (seen?.file !== file) return { file, since: this.#now() };
    if (this.#now() - seen.since < this.#staleLockAgeMs) return seen;
    this.#quarantineStaleLock(status);
    return undefined;
  }

  #recoverStaleLockIfSafe(): void {
    let lock: { record: EnvironmentSecurityLockRecord; status: Stats };
    try {
      lock = this.#readLockRecord();
    } catch (error) {
      // Acquisition publishes only complete records. Unknown or legacy lock
      // shapes cannot prove ownership and therefore remain fail-closed.
      if (isNodeError(error, 'ENOENT')) return;
      throw error;
    }
    const recordAge = this.#now() - lock.record.createdAt;
    const fileAge = this.#now() - lock.status.mtimeMs;
    if (recordAge < this.#staleLockAgeMs || fileAge < this.#staleLockAgeMs) {
      return;
    }
    // Host mismatch and another live PID are both ambiguous (including PID
    // reuse), so they are deliberately never stolen. Our own PID is not: this
    // process knows its locks.
    if (
      lock.record.host !== this.#hostIdentity ||
      (lock.record.pid === process.pid
        ? ownLockNonces.has(lock.record.nonce)
        : this.#isProcessAlive(lock.record.pid))
    ) {
      return;
    }
    this.#quarantineStaleLock(lock.status, lock.record.nonce);
  }

  /** Without a nonce: whatever the file says, its owner is gone. */
  #quarantineStaleLock(status: Stats, expectedNonce?: string): void {
    let unchanged: Stats;
    try {
      unchanged = lstatSync(this.#lockPath);
    } catch (error) {
      if (isNodeError(error, 'ENOENT')) return;
      throw error;
    }
    if (
      unchanged.dev !== status.dev ||
      unchanged.ino !== status.ino ||
      unchanged.mtimeMs !== status.mtimeMs ||
      unchanged.size !== status.size
    ) {
      return;
    }
    const quarantinePath = join(
      this.#securityDir,
      `.environment.lock.stale.${randomUUID()}`,
    );
    try {
      renameSync(this.#lockPath, quarantinePath);
    } catch (error) {
      if (isNodeError(error, 'ENOENT')) return;
      throw error;
    }
    try {
      const quarantined = lstatSync(quarantinePath);
      if (
        quarantined.dev !== status.dev ||
        quarantined.ino !== status.ino ||
        quarantined.size !== status.size
      ) {
        throw new EnvironmentSecurityRecordError(
          'Environment security stale lock changed during recovery',
        );
      }
      if (expectedNonce === undefined) return;
      const quarantinedRecord = parseLockRecord(
        JSON.parse(readFileSync(quarantinePath, 'utf8')),
      );
      if (quarantinedRecord.nonce !== expectedNonce) {
        throw new EnvironmentSecurityRecordError(
          'Environment security stale lock changed during recovery',
        );
      }
    } finally {
      rmSync(quarantinePath, { force: true });
    }
  }

  /** For requests: `initialize()` creates the record once, under the lock. */
  async #currentRecord(): Promise<EnvironmentSecurityRecord> {
    if (!this.#devicePairingService) return this.initialize();
    return readCurrentRecord(() => {
      this.#assertExistingSecurityDirectory();
      return this.#readRecord();
    });
  }

  #readRecord(recordPath = this.#recordPath): EnvironmentSecurityRecord {
    return readEnvironmentSecurityRecord(recordPath);
  }

  #writeRecordAtomically(record: EnvironmentSecurityRecord): void {
    const temporaryPath = join(
      dirname(this.#recordPath),
      `.${RECORD_FILE}.${process.pid}.${randomUUID()}.tmp`,
    );
    let descriptor: number | undefined;
    try {
      descriptor = openSync(
        temporaryPath,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        PRIVATE_FILE_MODE,
      );
      if (process.platform !== 'win32') {
        fchmodSync(descriptor, PRIVATE_FILE_MODE);
      }
      writeFileSync(descriptor, `${JSON.stringify(record)}\n`, 'utf8');
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      renameFileSyncRetrying(temporaryPath, this.#recordPath);
      if (process.platform !== 'win32') {
        const directoryDescriptor = openSync(
          this.#securityDir,
          constants.O_RDONLY,
        );
        try {
          fsyncSync(directoryDescriptor);
        } finally {
          closeSync(directoryDescriptor);
        }
      }
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
      rmSync(temporaryPath, { force: true });
    }
  }
}
