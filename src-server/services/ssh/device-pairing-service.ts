import {
  createHash,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { deriveDefaultDeviceName } from '@kontourai/station-connect/device-label';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  DEVICE_PAIRING_PROTOCOL_VERSION,
  DEVICE_PAIRING_SCOPE,
  type DeviceAccountBindingCandidate,
  type DevicePairingAccessRequestResponse,
  type DevicePairingConfirmation,
  type DevicePairingOffer,
  type DevicePairingRequest,
  type DevicePrincipalBinding,
  isPairingScopeSubset,
  PAIRING_SCOPE_ACCESS_APPROVE,
  PAIRING_SCOPE_ACCESS_DEVICES,
  PAIRING_SCOPE_ACCESS_MANAGE,
  PAIRING_SCOPE_APPROVAL_FULL_ACCESS,
  PAIRING_SCOPE_GRANT_PATHS,
  PAIRING_SCOPE_HOME_CONTROL,
  PAIRING_SCOPES,
  type PairedDevice,
  type PairedDeviceKind,
  type PairingScope,
  parsePairingScope,
  type TailscaleServeRequester,
  type WebPushSubscription,
  webPushRegistrationFingerprintInput,
} from '@kontourai/station-contracts';
import {
  DEVICE_PAIRING_OFFER_TTL_MS,
  type DevicePairingCodeRequestResponse,
  deviceRequestedExtraScopes,
  type LoginOwnerAnswer,
  type LoginUse,
  MATCH_NUMBER_PATTERN,
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  PAIRING_SCOPE_ORCHESTRATION_READ,
  PAIRING_SCOPE_TERMINAL_OPERATE,
  pairingScopeIncludes,
  unchosenApprovalScope,
} from '@kontourai/station-contracts/environment-security';
import { MANAGED_POLICY_REMOTE_CLIENTS_CODE } from '@kontourai/station-contracts/managed-policy';
import type { NativePushRegistrationRequest } from '@kontourai/station-contracts/native-push';
import {
  isPersonalTokenScope,
  MAX_PERSONAL_TOKEN_LIFETIME_MS,
  MAX_PERSONAL_TOKENS_PER_PERSON,
  type MintedPersonalAccessToken,
  type PersonalAccessToken,
  type PersonalTokenWaiting,
  tokenWaitsForOwner,
} from '@kontourai/station-contracts/personal-tokens';
import { isPrincipalRef } from '@kontourai/station-contracts/principal';
import { renameFileSyncRetrying } from '@kontourai/station-shared/fs-windows-compat';
import type { HostDeviceBinding } from '../../security/host-device-proof.js';
import {
  readLocalHostCutover,
  UNREADABLE_LOCAL_HOST_CUTOVER,
  writeLocalHostCutover,
} from '../../security/local-host-cutover.js';
import { grantsOwnerStanding } from '../../security/narrowed-operator-device.js';
import {
  isHostEnrolledMintKind,
  pinnedHostScopePin,
} from '../../security/pinned-host-scope.js';
import { RelayManagementApproval } from '../../security/relay-management-authority.js';
import type { CredentialMintKind } from '../../security/runtime-request-security.js';
import { createLogger } from '../../utils/logger.js';
import { principalForDeviceBinding } from '../access/device-binding-principal.js';
import type { OwnerWhileAlone } from '../access/owner-while-alone.js';
import {
  PersonalTokenStore,
  PersonalTokenUnavailableError,
  type StoredPersonalToken,
} from '../access/personal-token-store.js';
import { deviceLogin, recordedLogin } from '../access/station-people.js';
import type { AccountDirectory } from '../identity/account-directory.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../identity/principal-resolver.js';
import {
  isValidNativePushRequest,
  type NativePushIosRegistration,
  NativePushIosRegistrationStore,
  type NativePushIosTombstone,
  type NativePushLiveActivityUpdate,
  type NativePushRegistration,
  NativePushRegistrationStore,
} from '../notifications/native-push-registration-store.js';
import {
  DeviceOwnerReviewStore,
  type LoginWhose,
} from './device-owner-review.js';
import {
  type DeviceProvenanceRecord,
  DeviceProvenanceStore,
  type GrantMaker,
} from './device-provenance.js';
import {
  HOST_ENROLLED_DEVICES_FILE,
  HOST_ENROLLED_IDLE_EXPIRY_MS,
  HOST_ENROLLED_ROTATION_OVERLAP_MS,
  type HostEnrollmentBinding,
  hostEnrolledCredentialDigest,
  readHostEnrolledDevices,
  serializeHostEnrolledDevices,
  writeHostEnrolledDevices,
} from './host-enrolled-devices.js';
import {
  cascadeCredentialAliasRevocation,
  devicePrincipal,
  holdsSharedTaskScopes,
  narrowCredentialAliasesToParent,
  personalTokenDevice,
  publicDevice,
  requesterPrincipal,
  type StoredCredentialAlias,
  type StoredDevice,
  withinScope,
} from './paired-device-record.js';

/** Host browser device use grants must not transfer administration or consent. */
export function isProtectedPairingPromotionScope(token: PairingScope): boolean {
  const paths = PAIRING_SCOPE_GRANT_PATHS[token];
  return (
    paths.length === 1 &&
    paths[0] === 'operator-promotion' &&
    deviceRequestedExtraScopes(token).length === 0
  );
}

const logger = createLogger({ name: 'device-pairing' });

const REGISTRY_SCHEMA_VERSION = 3 as const;
const PRE_ACTIVITY_REGISTRY_SCHEMA_VERSION = 1;
const PRE_CREDENTIAL_ALIAS_REGISTRY_SCHEMA_VERSION = 2;
const REGISTRY_FILE = 'paired-devices.json';
/** `devicePrincipal`'s id form, `human:device:<device id>`. */
const DEVICE_PRINCIPAL_PREFIX = 'human:device:';
/** A Tailscale person's id form, `human:tailscale-serve:<login>`. */
const TAILNET_PRINCIPAL_PREFIX = 'human:tailscale-serve:';

/** The Tailscale login a self-binding names, if it is one. */
function tailnetLoginOf(
  binding: DevicePrincipalBinding | undefined,
): string | undefined {
  return binding &&
    !('kind' in binding) &&
    binding.provider === 'tailscale-serve'
    ? binding.subject.toLowerCase()
    : undefined;
}
const PRIVATE_FILE_MODE = 0o600;
const MAX_RELAY_CREDENTIAL_ALIAS_TTL_MS = 30 * 24 * 60 * 60_000;
const MAX_RELAY_CREDENTIAL_ALIASES_PER_DEVICE = 8;
const DEFAULT_MAX_ACTIVE_OFFERS = 256;
const DEFAULT_MAX_ACTIVE_CREDENTIALS_PER_VERIFIED_IDENTITY = 5;
const DEFAULT_MAX_ACTIVE_CREDENTIALS_WITHOUT_VERIFIED_IDENTITY = 16;
const LAST_USED_WRITE_INTERVAL_MS = 60_000;

/**
 * True for hosts a device can reach only on a trusted local segment —
 * loopback, RFC1918 private IPv4, link-local, CGNAT/tailnet (100.64/10), and
 * the app-webview / mDNS names. Cleartext http is acceptable for these; public
 * hostnames still require https.
 */
function isPrivateOrLoopbackHost(url: URL): boolean {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === 'tauri.localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local')
  ) {
    return true;
  }
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 169 && b === 254) return true; // link-local
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT/tailnet)
  }
  return false;
}
const BASE64URL_32_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const OFFER_ID_PATTERN = /^[A-Za-z0-9_-]{32}$/;
const MANUAL_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const MANUAL_CODE_LENGTH = 10;
const MANUAL_CODE_BATCH_BYTES = 32;
const MANUAL_CODE_MAX_BATCHES = 4;
const MANUAL_CODE_REJECTION_LIMIT = 256 - (256 % MANUAL_ALPHABET.length);
/** 10 * log2(31): exact ideal entropy of the unbiased manual-code alphabet. */
export const MANUAL_CODE_ENTROPY_BITS =
  MANUAL_CODE_LENGTH * Math.log2(MANUAL_ALPHABET.length);
const PUSH_ENDPOINT_PATTERN = /^https:\/\/.{1,2000}$/;
const PUSH_KEY_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;
const CLIENT_INSTANCE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** As strict as the identity record's own reader. */
const ENVIRONMENT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RELAY_ENROLLMENT_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const REGISTRY_KEYS = new Set(['schemaVersion', 'environmentId', 'devices']);
const DEVICE_RECORD_KEYS = new Set([
  'id',
  'name',
  'scope',
  'kind',
  'createdAt',
  'issuedAt',
  'lastUsedAt',
  'revokedAt',
  'credentialHash',
  'clientInstanceId',
  'pushSubscription',
  'source',
  'requester',
  'activityTracking',
  'lastSeenFrom',
  'usageCount',
  'lastActiveDay',
  'revocation',
  'locality',
  // archive#3677 PR 3. The strict key check rejects any unknown key, so a
  // field the writer persists but this set omits makes the registry
  // UNREADABLE at the next boot — the review caught exactly that.
  'mintKind',
  'homeControlGrantRevision',
  'sharedTaskGrantId',
  'principalBinding',
  'credentialAliases',
  'relayEnrollmentId',
  'pendingEnrollmentId',
  // Tolerated, never written: a pre-release build of native push kept its
  // registration here. It is dropped on load, so the next persist leaves a
  // registry that older Stations can still read. Registrations now live in
  // `native-push-registrations.json`.
  'nativePush',
  // Tolerated, never written: a built pre-release revision marked a renamed
  // record `nameSettled: true` in a current-version registry. It is dropped on
  // load and the cleaned shape persisted, never reading as a name change.
  'nameSettled',
]);
const PRE_CREDENTIAL_ALIAS_DEVICE_RECORD_KEYS = new Set(
  [...DEVICE_RECORD_KEYS].filter(
    (key) =>
      key !== 'credentialAliases' &&
      key !== 'nameSettled' &&
      key !== 'sharedTaskGrantId',
  ),
);
const PRE_ACTIVITY_DEVICE_RECORD_KEYS = new Set([
  'id',
  'name',
  'scope',
  'kind',
  'createdAt',
  'issuedAt',
  'lastUsedAt',
  'revokedAt',
  'credentialHash',
  'clientInstanceId',
  'pushSubscription',
  'source',
  'requester',
]);
const TAILNET_REQUESTER_KEYS = new Set(['provider', 'login', 'displayName']);
const ACCOUNT_CANDIDATE_KEYS = new Set(['issuer', 'subject', 'displayName']);
const NOT_REVOKED_KEYS = new Set(['state']);
const UNOBSERVED_REVOCATION_KEYS = new Set(['state']);
const RECORDED_REVOCATION_KEYS = new Set(['state', 'actor', 'reason']);
const CREDENTIAL_ALIAS_KEYS = new Set([
  'id',
  'credentialHash',
  'scope',
  'issuedAt',
  'expiresAt',
  'revokedAt',
]);

interface SharedTaskAccount {
  readonly principalId: string;
  readonly authenticatedAt: string;
}

interface CredentialMatch {
  device: StoredDevice;
  alias?: StoredCredentialAlias;
  /** #6019: matched the credential a rotation replaced, still in overlap. */
  previous?: true;
}

export interface RelayCredentialAliasIssue {
  aliasId: string;
  credential: string;
  deviceId: string;
  scope: typeof PAIRING_SCOPE_ORCHESTRATION_READ;
  expiresAt: number;
}

interface DeviceRegistry {
  schemaVersion: typeof REGISTRY_SCHEMA_VERSION;
  environmentId: string;
  devices: StoredDevice[];
}

/**
 * A paired device that prepared access nobody has used yet: who made a
 * pairing code, or approved a request, and whose device it was then. The
 * access stops working when that device is removed, loses the right it used
 * or changes owner, and never gives more than the device still holds.
 */
interface PreparedBy {
  readonly deviceId: string;
  /** Whose device it was (`#deviceOwnerKey`). */
  readonly owner: string;
  /**
   * The device's maker generation when it made this (absent: 0). It moves
   * on each time the connection becomes a Station's, so what it made as a
   * device never comes back if it becomes a device again.
   */
  readonly generation?: number;
}

interface PairingOfferState extends DevicePairingOffer {
  /** Private authorization recorded when the operator creates an invitation. */
  approvalMode: 'preapproved' | 'human-match' | 'relay';
  /** The paired device that made this code, if one did. */
  madeBy?: PreparedBy;
  /** The paired device that approved its request, if one did. */
  approvedBy?: PreparedBy;
  matchNumber?: string;
  denyReason?: 'match_mismatch';
  principalBinding?: DevicePrincipalBinding;
  status: 'open' | 'requested' | 'confirmed' | 'used' | 'cancelled';
  request?: DevicePairingRequest;
  /** PRIVATE — binds display-name reuse to the requesting app instance. */
  clientInstanceId?: string;
  /**
   * archive#1123: host-side-only label (never sent to the joiner as
   * part of {@link DevicePairingOffer}) carried through to the exchanged
   * {@link PairedDevice.kind}. Defaults to `'device'` — see {@link
   * DevicePairingService.createOffer}.
   */
  kind: PairedDeviceKind;
  /**
   * Where the caller that submitted `request` was, as far as this host can
   * prove (archive#1490); set only when a request exists. PRIVATE —
   * deliberately not on the wire `DevicePairingRequest`, which carries no
   * network identity; `station.device_pairing.requests` holds the same line.
   */
  requesterPosition?: PairingRequesterPosition;
  /** PRIVATE provider session used to revalidate an account candidate at approval. */
  accountCandidateSessionId?: string;
  /** Server-owned access-request policy; never supplied by a client. */
  accountBrowserReadOnly?: true;
  /** PRIVATE marker: these requests can be approved/exchanged only by relay enrollment. */
  relayEnrollmentId?: string;
}

type PairingProvenance =
  | { source: 'tailnet'; requester: TailscaleServeRequester }
  | {
      source?: 'same-origin' | 'pairing-code';
      requester?: never;
    };

type PairingRequestInput = {
  offerId: string;
  proof: string;
  deviceName: string;
  clientInstanceId?: string;
  requesterPosition: PairingRequesterPosition;
  accountCandidate?: DeviceAccountBindingCandidate;
  accountCandidateSessionId?: string;
  requireAccountBinding?: true;
} & PairingProvenance;

/** Who was here before, as far as the list of devices can't tell. */
type EarlierPeople = Pick<OwnerWhileAlone, 'aloneSoFar'> &
  Partial<
    Pick<OwnerWhileAlone, 'recordedLogins' | 'peopleHere' | 'recordedUnder'>
  >;

interface PairingApprovalGrant {
  /** The paired device approving, when the approver is one. */
  readonly approvedByDevice?: string;
  readonly scope?: string;
  readonly matchNumber?: unknown;
  readonly mayDeny?: boolean;
  readonly onMismatch?: (source: DevicePairingRequest['source']) => void;
  /** A login-wide answer given by the operator during approval. */
  readonly loginAnswer?: LoginWhose;
}

interface DevicePairingExchangeInput {
  offerId: string;
  proof: string;
  requestId: string;
  /** Server-selected narrowing; HTTP exchange routes do not accept this. */
  sessionScope?: string;
  clientInstanceId?: string;
  /** Server-only mint stamps. */
  locality?: 'home-possession';
  mintKind?: CredentialMintKind;
  /**
   * Server-only, and required with a host-enrolled mint kind (#6019): the
   * identity pin the client connected under and the key it proved it holds.
   */
  hostEnrollment?: { pin: string; deviceKey: string };
}

interface RelayEnrollmentDeviceReservation {
  enrollmentId: string;
  deviceId: string;
}

export interface VerifiedRelayEnrollmentCandidate {
  enrollmentId: string;
  sessionId: string;
  issuer: string;
  subject: string;
}

/** Minimal assertion over one exact reserved pending Device for continuation issuance. */
export interface PendingRelayDeviceAssertion {
  readonly deviceId: string;
  readonly enrollmentId: string;
  readonly issuer: string;
  readonly subject: string;
  readonly approvalId: string;
  readonly approvedBy: string;
  readonly scope: readonly string[];
}

interface DevicePairingExchangeResult {
  environmentId: string;
  device: PairedDevice;
  credential: string;
  replacement: 'none' | 'superseded';
}

/**
 * Who is asking for a pending pairing request to be APPROVED (archive#1490).
 *
 * Approval is the one pairing step that converts a position into durable
 * authority: the confirmed request is exchanged for a device credential that
 * keeps working after the caller's access to this machine ends. Every other
 * step is either public by design (the joiner's own request/exchange) or
 * reversible by the operator.
 *
 * It is a REQUIRED argument, not an option bag with a permissive default, and
 * the guard below is written as an ALLOW-list. Before this existed,
 * `confirmRequest` had no caller-identity input at all: the "a request cannot
 * approve itself" property that `DevicePairingPanel` states in its own copy
 * historically lived entirely in the HTTP boundary, allowing a caller with an
 * SSH local forward to self-issue a full-authority credential. archive#2051
 * now rejects bare loopback and SSH requests before this route; the property
 * also belongs here, where it holds for every caller of the service rather
 * than for one route.
 *
 * `presented-credential` means the HTTP boundary verified a credential AND it
 * satisfied this route's `access:manage` tier. On `/api/pairing/**` that is the
 * operator's own credential specifically: `EnvironmentSecurityService.
 * authorizeCredential` refuses a paired-device credential on this family
 * outright, so no device — however broadly scoped — reaches here.
 *
 * `local-grant` (archive#1715) is a THIRD strong kind, not a weaker
 * substitute for either of the two above: it means the HTTP boundary verified
 * possession of the per-boot, owner-only-file local-grant secret from a
 * DIRECT loopback caller (`configureDevicePairingPublicRoutes`'s
 * `/.well-known/station/v1/pairing/local-grant` route). Reading that file
 * requires the same OS-user filesystem authority as reading the operator
 * credential file itself, so it is treated the same as `presented-credential`
 * in the check below — never routed through {@link unauthenticatedApprovalAllowed},
 * which exists only for a caller that proved nothing at all.
 */
/**
 * Where a pairing request came from, as far as this host can PROVE
 * (archive#1490).
 *
 * `off-box` is earned by `isDefinitelyOffBox` (`src-server/security/
 * off-box-peer.ts`) — the packet came from a network stack that is not this
 * one. `unproven` is everything else and is not a claim that the requester was
 * local: an unreadable socket, an address family nothing recognises, and this
 * host's own loopback all land here together, because the only safe reading of
 * "cannot prove it was elsewhere" is "do not grant on it."
 */
export type PairingRequesterPosition = 'off-box' | 'unproven';

export type PairingApproval =
  | { readonly kind: 'presented-credential' }
  | {
      readonly kind: 'operator-passkey';
      readonly passkeyId: string;
      readonly sessionId: string;
    }
  | { readonly kind: 'local-grant' }
  /** Single-use launcher capability exchanged by the Station UI. */
  | { readonly kind: 'ui-bootstrap' }
  | { readonly kind: 'unauthenticated'; readonly stationAttested?: true }
  | { readonly kind: 'agent' }
  | RelayManagementApproval;

export type DeviceAccessApproval =
  | PairingApproval
  | { readonly kind: 'device-access'; readonly credential: string };

type DeviceRevocationActor =
  | 'operator-credential'
  | 'operator-passkey'
  | { readonly kind: 'device-access'; readonly credential: string };

/**
 * Whether an exact Station-internal caller with no pairing credential may
 * approve this request.
 *
 * The rule, in one line: **an exact Station-internal caller may approve only a
 * request this host can prove came from somewhere else.** Bare loopback and
 * SSH requests are rejected by runtime authentication before reaching this
 * service. The remaining question is where the REQUEST came from, and a device
 * asking to be paired is a device that is elsewhere.
 *
 * Stated as an allow-list over a positively-earned verdict, not as a negation
 * of "loopback". Those are not the same set, and the difference is the whole
 * finding that shaped this: `isDefinitelyOffBox` also refuses link-local
 * (`fe80::1%lo0` is the loopback interface's own address), every address this
 * host currently holds (so dialling the box's own LAN address from the box
 * proves nothing), the unspecified address, an unreadable socket, and any
 * address family nothing recognises. A rule written as `!== 'loopback'` grants
 * on every one of those.
 *
 * What this preserves is the whole point of the floor: a phone, tablet, or
 * laptop reaching this Station from the LAN or the tailnet contributes its own
 * source address, which is not one of this host's, so the operator still
 * approves it from an unenrolled browser at the machine — for the QR/manual
 * code flow and the per-connection "Request access" flow alike.
 *
 * What it costs is same-machine pairing, whichever address the browser dials:
 * a second browser or a native shell on the host itself must be approved by
 * something presenting a credential (`station environment access approve
 * <id>`, which reads the operator credential from the Station home; the
 * desktop shell can read the same file). That is not a regression a smarter
 * check could avoid — it is the attack, performed by a friendly party, and
 * nothing observable separates the two.
 *
 * WHAT REMAINS, stated plainly (archive#1490): "not this network stack" is
 * weaker than "another machine". A container, VM, or other network namespace
 * on this same box has its own source address and is off-box here; so is any
 * second machine the adversary holds, and so is a NAT hairpin whose source is
 * rewritten to an address this host does not hold. See
 * `docs/security/remote-access-threat-model.md` for the full statement and for
 * why the sound closure (a presented credential on the approval route) is an
 * owner call about first-run experience rather than an oversight.
 */
function unauthenticatedApprovalAllowed(offer: PairingOfferState): boolean {
  if (!offer.request) return false;
  return offer.requesterPosition === 'off-box';
}

interface DevicePairingServiceOptions {
  homeDir: string;
  environmentId: string;
  /**
   * This very start made the home, so no list of devices is missing. Omitted,
   * a list that isn't there counts as lost.
   */
  newHome?: boolean;
  now?: () => number;
  offerTtlMs?: number;
  maxActiveOffers?: number;
  randomInt?: (min: number, max: number) => number;
  /**
   * Limits concurrently active credentials issued for one server-verified
   * ingress identity. The only identity source today is Tailscale Serve, so
   * requests without a verified requester are deliberately not assigned a
   * guessed identity here; their abuse budget belongs at the HTTP boundary.
   */
  maxActiveCredentialsPerVerifiedIdentity?: number;
  /**
   * Bounds active credentials that have no server-verified requester identity
   * (same-origin/pairing-code and historical records). This is intentionally
   * global: no self-declared client field is an authority key.
   */
  maxActiveCredentialsWithoutVerifiedIdentity?: number;
  /**
   * #3557: the scope a device may actually use, given its granted scope.
   * Station groups cap a device tied to a person; the caller decides who is
   * capped. Omitted, a device uses exactly what it was granted.
   */
  capScope?: (device: PairedDevice) => string;
  /**
   * Owner-device standing: whether this Station's own
   * paired devices may hold the owner's standing at all. Only a personal
   * Station passes `true`; a hosted tenant never does, because its devices
   * do not belong to the person who runs the host. Omitted means no device
   * ever holds owner standing.
   */
  ownerDeviceStanding?: boolean;
  /**
   * #4519: the managed policy leaves `remote` out of `limits.clients`. Only
   * credentials minted with home possession (the desktop app and a browser
   * on this machine) are issued or accepted. Offers for anything else are
   * refused, and devices, relay aliases and personal access tokens issued
   * earlier stop resolving. Nothing is revoked or deleted, so removing the
   * limit restores them.
   */
  localClientsOnly?: boolean;
  /** #4519: the policy's organization, named on suspended devices. */
  managedOrganization?: string;
}

/** #4519: what `localClientsOnly` keeps from authenticating, for one log line. */
export interface ManagedSuspensionInventory {
  devices: number;
  relayAliases: number;
  personalTokens: number;
}

export class DevicePairingError extends Error {
  constructor(
    readonly code:
      | 'invalid_offer'
      | 'offer_expired'
      | 'offer_capacity_reached'
      | 'offer_unavailable'
      | 'identity_credential_quota_reached'
      | 'unattributed_credential_quota_reached'
      | 'invalid_request'
      | 'account_bound_person'
      | 'request_not_found'
      | 'request_not_confirmed'
      | 'request_denied'
      | 'request_decided'
      | 'update_required'
      | 'match_number_unavailable'
      | 'match_number_required'
      | 'match_number_invalid'
      | 'match_number_mismatch'
      | 'login_answer_required'
      | 'login_is_owners'
      | 'login_is_anothers'
      | 'login_in_use'
      | 'login_save_failed'
      | 'approval_requires_operator'
      | 'device_revoked'
      | 'device_active'
      | 'device_not_found'
      | 'relay_enrollment_finalize_required'
      // archive#3816: a requested scope outside the closed vocabulary, or
      // empty. Distinct from `scope_not_grantable`, which is a well-formed
      // token that has no legitimate promotion path.
      | 'invalid_scope'
      | 'scope_not_grantable'
      // archive#3816: the device's scope changed under a caller who was
      // editing it. Its whole-scope replacement is refused rather than
      // silently reverting someone else's decision.
      | 'scope_changed'
      // Another live device or pending request already has the name a rename
      // asked for; two devices a person cannot tell apart is what a rename
      // exists to end.
      | 'device_name_taken'
      // #6019: a rotation's overlap is still open for a different value.
      | 'rotation_pending'
      // #6019: the proposed credential collides with one already held.
      | 'credential_unavailable'
      // #4519: the managed policy allows no remote clients.
      | typeof MANAGED_POLICY_REMOTE_CLIENTS_CODE,
    readonly reason?: 'match_mismatch',
  ) {
    super(
      code === 'identity_credential_quota_reached' ||
        code === 'unattributed_credential_quota_reached'
        ? 'This Station has already granted as many devices as it allows. Remove one in Manage Station › Devices with access, then try again.'
        : code,
    );
    this.name = 'DevicePairingError';
  }
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function equalSecret(left: string, right: string): boolean {
  return timingSafeEqual(digest(left), digest(right));
}

/**
 * Truncates to at most `maxCodeUnits` UTF-16 code units without splitting an
 * astral (surrogate-pair) character in two. `String#slice` counts code
 * units, so a naive slice can leave a lone leading surrogate at the cut
 * point; dropping that trailing high surrogate keeps the result
 * well-formed.
 */
function truncateToCodeUnits(value: string, maxCodeUnits: number): string {
  if (value.length <= maxCodeUnits) return value;
  const sliced = value.slice(0, maxCodeUnits);
  const lastCodeUnit = sliced.charCodeAt(sliced.length - 1);
  const endsInHighSurrogate = lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff;
  return endsInHighSurrogate ? sliced.slice(0, -1) : sliced;
}

/**
 * Draws uniformly from the 31-symbol manual alphabet. Bytes 248..255 are
 * rejected because mapping them modulo 31 would make eight symbols more
 * likely. Four fixed 32-byte draws bound entropy-source work; exhausting
 * them is a loud failure rather than a biased fallback.
 */
export function manualCodeFromEntropy(
  readBytes: (size: number) => Uint8Array = randomBytes,
): string {
  let value = '';
  for (let batch = 0; batch < MANUAL_CODE_MAX_BATCHES; batch += 1) {
    const bytes = readBytes(MANUAL_CODE_BATCH_BYTES);
    if (bytes.length !== MANUAL_CODE_BATCH_BYTES) {
      throw new Error('Manual pairing-code entropy source returned wrong size');
    }
    for (const byte of bytes) {
      if (byte >= MANUAL_CODE_REJECTION_LIMIT) continue;
      value += MANUAL_ALPHABET[byte % MANUAL_ALPHABET.length];
      if (value.length === MANUAL_CODE_LENGTH) return value;
    }
  }
  throw new Error(
    'Manual pairing-code entropy source yielded insufficient bytes',
  );
}

function manualCode(): string {
  return manualCodeFromEntropy();
}

function isValidAccountCandidate(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    hasOnlyKnownKeys(candidate, ACCOUNT_CANDIDATE_KEYS) &&
    typeof candidate.issuer === 'string' &&
    safeRequesterText(candidate.issuer, 254) &&
    typeof candidate.subject === 'string' &&
    safeRequesterText(candidate.subject, 254) &&
    typeof candidate.displayName === 'string' &&
    safeRequesterText(candidate.displayName, 128)
  );
}

function isValidPrincipalBinding(value: unknown, requester: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const binding = value as Record<string, unknown>;
  const common =
    hasOnlyKnownKeys(
      binding,
      binding.kind === 'account'
        ? new Set([
            'kind',
            'issuer',
            'subject',
            'displayName',
            'approvedAt',
            'approvalId',
            'approvedBy',
          ])
        : new Set([
            'provider',
            'subject',
            'approvedAt',
            'approvalId',
            'approvedBy',
          ]),
    ) &&
    typeof binding.approvedAt === 'number' &&
    Number.isSafeInteger(binding.approvedAt) &&
    binding.approvedAt >= 0 &&
    typeof binding.approvalId === 'string' &&
    CLIENT_INSTANCE_ID_PATTERN.test(binding.approvalId) &&
    isPrincipalRef({
      id: binding.approvedBy,
      kind: 'human',
      display: 'approver',
    });
  if (!common) return false;
  if (binding.kind === 'account') {
    return (
      typeof binding.issuer === 'string' &&
      safeRequesterText(binding.issuer, 254) &&
      typeof binding.subject === 'string' &&
      safeRequesterText(binding.subject, 254) &&
      typeof binding.displayName === 'string' &&
      safeRequesterText(binding.displayName, 128)
    );
  }
  return (
    binding.kind === undefined &&
    isValidStoredRequester(requester) &&
    binding.provider === 'tailscale-serve' &&
    binding.subject === (requester as TailscaleServeRequester).login
  );
}

function isValidPushSubscription(value: unknown): value is WebPushSubscription {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (
    typeof record.endpoint !== 'string' ||
    !PUSH_ENDPOINT_PATTERN.test(record.endpoint)
  ) {
    return false;
  }
  const keys = record.keys;
  if (!keys || typeof keys !== 'object') return false;
  const keyRecord = keys as Record<string, unknown>;
  return (
    typeof keyRecord.p256dh === 'string' &&
    PUSH_KEY_PATTERN.test(keyRecord.p256dh) &&
    typeof keyRecord.auth === 'string' &&
    PUSH_KEY_PATTERN.test(keyRecord.auth)
  );
}

function pairingProvenance(input: {
  source?: DevicePairingRequest['source'];
  requester?: TailscaleServeRequester;
}):
  | { source: 'tailnet'; requester: TailscaleServeRequester }
  | { source: 'same-origin' | 'pairing-code' } {
  const source = input.source ?? 'pairing-code';
  if (source === 'tailnet') {
    const requester = input.requester;
    if (
      requester?.provider !== 'tailscale-serve' ||
      !safeRequesterText(requester.login, 254) ||
      (requester.displayName !== undefined &&
        !safeRequesterText(requester.displayName, 128))
    ) {
      throw new DevicePairingError('invalid_request');
    }
    return { source, requester: { ...requester } };
  }
  if (
    input.requester !== undefined ||
    (source !== 'same-origin' && source !== 'pairing-code')
  ) {
    throw new DevicePairingError('invalid_request');
  }
  return { source };
}

function cloneRequest(request: DevicePairingRequest): DevicePairingRequest {
  const cloned =
    request.source === 'tailnet'
      ? { ...request, requester: { ...request.requester } }
      : { ...request };
  return request.accountCandidate
    ? { ...cloned, accountCandidate: { ...request.accountCandidate } }
    : cloned;
}

function safeRequesterText(value: string, maxLength: number): boolean {
  return (
    value === value.trim() &&
    value.length > 0 &&
    value.length <= maxLength &&
    !Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 0x1f || code === 0x7f;
    })
  );
}

/**
 * The name a browser gets when a sign-in link pairs it and nobody chose one
 * ("Windows · Chrome"), read from its own `User-Agent` with the same rules the
 * pairing form uses for its default. A header that names nothing readable, or
 * carries something unsafe to print, falls back to "Browser".
 */
export async function deviceNameFromUserAgent(
  userAgent: string | undefined,
): Promise<string> {
  const label = userAgent
    ? (await deriveDefaultDeviceName({ userAgent, coarse: true })).trim()
    : '';
  return label && label !== 'This browser' && safeDeviceLabel(label)
    ? label
    : 'Browser';
}

/** Longest device name, shared by pairing requests and a rename. */
const MAX_DEVICE_NAME_LENGTH = 64;

/**
 * Text a person typed to name a device. Stricter than a pairing request's
 * label: the approver and the device list print it back, so a bidirectional
 * override or other invisible format character (which can make one device
 * read as another) is refused as well as control characters.
 */
function safeDeviceLabel(value: string): boolean {
  return (
    safeRequesterText(value, MAX_DEVICE_NAME_LENGTH) &&
    // Control characters (C0 and C1), every invisible or directional format
    // character, lone surrogates, private-use code points and line or
    // paragraph separators. Written as property escapes: a literal invisible
    // character in a regex survives into the server bundle, which refuses it.
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u.test(value)
  );
}

/** `name`, or `name (2)`, `name (3)`... the first one `taken` does not hold. */
function firstFreeName(
  name: string,
  taken: ReadonlySet<string>,
): string | null {
  if (!taken.has(name)) return name;
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const suffixText = ` (${suffix})`;
    const base =
      name.length + suffixText.length > MAX_DEVICE_NAME_LENGTH
        ? truncateToCodeUnits(name, MAX_DEVICE_NAME_LENGTH - suffixText.length)
        : name;
    const candidate = `${base}${suffixText}`;
    if (!taken.has(candidate)) return candidate;
  }
  return null;
}

/**
 * Same shape check {@link pairingProvenance} applies to an incoming request,
 * reused for a persisted {@link PairedDevice.requester} on registry load
 * (archive#1878) so a corrupted or hand-edited record fails closed
 * instead of surfacing a malformed requester to a caller.
 */
function isValidStoredRequester(
  value: unknown,
): value is TailscaleServeRequester {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    hasOnlyKnownKeys(record, TAILNET_REQUESTER_KEYS) &&
    record.provider === 'tailscale-serve' &&
    typeof record.login === 'string' &&
    safeRequesterText(record.login, 254) &&
    (record.displayName === undefined ||
      (typeof record.displayName === 'string' &&
        safeRequesterText(record.displayName, 128)))
  );
}

function hasOnlyKnownKeys(
  value: Record<string, unknown>,
  knownKeys: ReadonlySet<string>,
): boolean {
  return Object.keys(value).every((key) => knownKeys.has(key));
}

function isValidActivityDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function isValidRevocation(value: unknown, revokedAt: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (record.state === 'not-revoked') {
    return revokedAt === null && hasOnlyKnownKeys(record, NOT_REVOKED_KEYS);
  }
  if (record.state === 'unobserved-before-revocation-provenance') {
    return (
      typeof revokedAt === 'number' &&
      hasOnlyKnownKeys(record, UNOBSERVED_REVOCATION_KEYS)
    );
  }
  return (
    record.state === 'recorded' &&
    typeof revokedAt === 'number' &&
    (((record.actor === 'operator-credential' ||
      record.actor === 'operator-passkey' ||
      record.actor === 'device-access') &&
      record.reason === 'owner-request') ||
      (record.actor === 'same-client-replacement' &&
        record.reason === 'same-client-replacement')) &&
    hasOnlyKnownKeys(record, RECORDED_REVOCATION_KEYS)
  );
}

function isValidCredentialAliases(
  value: unknown,
  parentScope: string,
  parentRevokedAt: unknown,
): boolean {
  if (value === undefined) return true;
  if (
    !Array.isArray(value) ||
    value.length > MAX_RELAY_CREDENTIAL_ALIASES_PER_DEVICE
  )
    return false;
  return value.every((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    const alias = item as Record<string, unknown>;
    return (
      hasOnlyKnownKeys(alias, CREDENTIAL_ALIAS_KEYS) &&
      typeof alias.id === 'string' &&
      CLIENT_INSTANCE_ID_PATTERN.test(alias.id) &&
      typeof alias.credentialHash === 'string' &&
      BASE64URL_32_PATTERN.test(alias.credentialHash) &&
      alias.scope === PAIRING_SCOPE_ORCHESTRATION_READ &&
      Number.isSafeInteger(alias.issuedAt) &&
      Number.isSafeInteger(alias.expiresAt) &&
      (alias.expiresAt as number) > (alias.issuedAt as number) &&
      (alias.expiresAt as number) <=
        (alias.issuedAt as number) + MAX_RELAY_CREDENTIAL_ALIAS_TTL_MS &&
      (alias.revokedAt === null || Number.isSafeInteger(alias.revokedAt)) &&
      (alias.revokedAt !== null ||
        isPairingScopeSubset(alias.scope, parentScope)) &&
      (parentRevokedAt === null || alias.revokedAt !== null)
    );
  });
}

function readRegistryFile(path: string): unknown {
  const status = lstatSync(path);
  if (
    !status.isFile() ||
    status.isSymbolicLink() ||
    status.nlink !== 1 ||
    (process.platform !== 'win32' &&
      (status.mode & 0o777) !== PRIVATE_FILE_MODE)
  ) {
    throw new Error('Unsafe paired-device registry');
  }
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * The identity this home's paired devices belong to, or `undefined` when none
 * was ever paired. Throws unless the file passes every check loading it makes.
 */
export function pairedDevicesIdentity(homeDir: string): string | undefined {
  const path = join(homeDir, 'security', REGISTRY_FILE);
  if (!existsSync(path)) return undefined;
  const parsed = readRegistryFile(path);
  const { environmentId } = (parsed ?? {}) as { environmentId?: unknown };
  if (
    typeof environmentId !== 'string' ||
    !ENVIRONMENT_ID_PATTERN.test(environmentId)
  )
    throw new Error('Paired-device registry names no environment');
  return validateRegistry(parsed, environmentId).environmentId;
}

function validateRegistry(
  value: unknown,
  environmentId: string,
): DeviceRegistry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid paired-device registry');
  }
  const record = value as Partial<DeviceRegistry> & Record<string, unknown>;
  const schemaVersion: unknown = record.schemaVersion;
  const migratesPreActivityRegistry =
    schemaVersion === PRE_ACTIVITY_REGISTRY_SCHEMA_VERSION;
  const migratesPreCredentialAliasRegistry =
    schemaVersion === PRE_CREDENTIAL_ALIAS_REGISTRY_SCHEMA_VERSION;
  if (
    !hasOnlyKnownKeys(record, REGISTRY_KEYS) ||
    (!migratesPreActivityRegistry &&
      !migratesPreCredentialAliasRegistry &&
      schemaVersion !== REGISTRY_SCHEMA_VERSION) ||
    record.environmentId !== environmentId ||
    !Array.isArray(record.devices)
  ) {
    throw new Error('Invalid paired-device registry schema or environment');
  }
  for (const device of record.devices) {
    const deviceRecord = device as unknown as Record<string, unknown>;
    if (
      !device ||
      !hasOnlyKnownKeys(
        deviceRecord,
        migratesPreActivityRegistry
          ? PRE_ACTIVITY_DEVICE_RECORD_KEYS
          : migratesPreCredentialAliasRegistry
            ? PRE_CREDENTIAL_ALIAS_DEVICE_RECORD_KEYS
            : DEVICE_RECORD_KEYS,
      ) ||
      typeof device.id !== 'string' ||
      typeof device.name !== 'string' ||
      typeof device.scope !== 'string' ||
      // A device paired before scoped pairing (archive#1098) persisted the
      // legacy fixed marker; every other record must be a valid scope
      // string. Both cases are migrated to a real scope below.
      (device.scope !== DEVICE_PAIRING_SCOPE &&
        parsePairingScope(device.scope) === null) ||
      typeof device.createdAt !== 'number' ||
      (device.issuedAt !== undefined && typeof device.issuedAt !== 'number') ||
      (device.lastUsedAt !== undefined &&
        device.lastUsedAt !== null &&
        typeof device.lastUsedAt !== 'number') ||
      (!migratesPreActivityRegistry &&
        device.activityTracking !== 'tracked-since-issued' &&
        device.activityTracking !== 'unobserved-before-activity-tracking') ||
      (!migratesPreActivityRegistry &&
        device.lastSeenFrom !== null &&
        device.lastSeenFrom !== 'loopback' &&
        device.lastSeenFrom !== 'lan' &&
        device.lastSeenFrom !== 'tailnet') ||
      (!migratesPreActivityRegistry &&
        device.usageCount !== null &&
        (!Number.isSafeInteger(device.usageCount) || device.usageCount < 0)) ||
      (!migratesPreActivityRegistry &&
        device.lastActiveDay !== null &&
        !isValidActivityDay(device.lastActiveDay)) ||
      (device.revokedAt !== null && typeof device.revokedAt !== 'number') ||
      (!migratesPreActivityRegistry &&
        !isValidRevocation(device.revocation, device.revokedAt)) ||
      typeof device.credentialHash !== 'string' ||
      !BASE64URL_32_PATTERN.test(device.credentialHash) ||
      (device.clientInstanceId !== undefined &&
        (typeof device.clientInstanceId !== 'string' ||
          !CLIENT_INSTANCE_ID_PATTERN.test(device.clientInstanceId))) ||
      // Additive field (archive#1123): a record persisted before
      // `kind` existed has no such key at all — only reject a PRESENT but
      // malformed value, never a missing one. Migrated to 'device' below.
      (device.kind !== undefined &&
        device.kind !== 'device' &&
        device.kind !== 'delegation') ||
      // Additive fields (archive#1878): a record persisted before
      // `source`/`requester` existed has no such keys at all — only reject a
      // PRESENT but malformed value, never a missing one. Unlike `kind`
      // there is no forward migration: an absent `source` stays absent, see
      // `PairedDevice.source`'s doc.
      (device.source !== undefined &&
        device.source !== 'same-origin' &&
        device.source !== 'pairing-code' &&
        device.source !== 'tailnet') ||
      // `requester` is only ever written alongside `source: 'tailnet'` (see
      // `exchange()`) — any other combination is corruption, not a legacy
      // shape, so it fails closed rather than being silently dropped.
      (device.requester !== undefined && device.source !== 'tailnet') ||
      (device.source === 'tailnet' &&
        !isValidStoredRequester(device.requester)) ||
      (device.principalBinding !== undefined &&
        (device.kind !== 'device' ||
          ((device.principalBinding as { kind?: string }).kind !== 'account' &&
            device.source !== 'tailnet') ||
          !isValidPrincipalBinding(
            device.principalBinding,
            device.requester,
          ))) ||
      // Additive (D6 round 3): mint-time home-possession only. Absent on
      // every historical record and on every pairing/access-request mint.
      // A present value that is not the one token is corruption.
      (device.locality !== undefined &&
        device.locality !== 'home-possession') ||
      // Only the historical `true`: a pre-release revision wrote exactly that.
      // Any other value is corruption.
      (Object.hasOwn(deviceRecord, 'nameSettled') &&
        deviceRecord.nameSettled !== true) ||
      // archive#3677 PR 3, same posture as `locality`: absent on every
      // historical record; a present value outside the two mint kinds is
      // corruption. And a kind WITHOUT the possession proof is refused at
      // READ as well as at write — it is a mint-path label with no
      // derivation, and this is the layer a hand-edited registry reaches.
      (device.mintKind !== undefined &&
        (device.locality !== 'home-possession' ||
          (device.mintKind !== 'local-grant' &&
            device.mintKind !== 'ui-bootstrap'))) ||
      (device.sharedTaskGrantId !== undefined &&
        (typeof device.sharedTaskGrantId !== 'string' ||
          !CLIENT_INSTANCE_ID_PATTERN.test(device.sharedTaskGrantId) ||
          !holdsSharedTaskScopes(device.scope))) ||
      (device.homeControlGrantRevision !== undefined &&
        (!Number.isSafeInteger(device.homeControlGrantRevision) ||
          device.homeControlGrantRevision <= 0 ||
          device.homeControlGrantRevision >= Number.MAX_SAFE_INTEGER)) ||
      (!migratesPreActivityRegistry &&
        !migratesPreCredentialAliasRegistry &&
        !isValidCredentialAliases(
          device.credentialAliases,
          device.scope,
          device.revokedAt,
        )) ||
      (device.relayEnrollmentId !== undefined &&
        (typeof device.relayEnrollmentId !== 'string' ||
          !RELAY_ENROLLMENT_ID_PATTERN.test(device.relayEnrollmentId))) ||
      (device.pendingEnrollmentId !== undefined &&
        (typeof device.pendingEnrollmentId !== 'string' ||
          !RELAY_ENROLLMENT_ID_PATTERN.test(device.pendingEnrollmentId) ||
          device.pendingEnrollmentId !== device.relayEnrollmentId ||
          device.scope !== PAIRING_SCOPE_ORCHESTRATION_READ ||
          device.clientInstanceId !== undefined ||
          !device.principalBinding ||
          !('kind' in device.principalBinding) ||
          device.principalBinding.kind !== 'account'))
    ) {
      throw new Error('Invalid paired-device record');
    }
    // Additive field: older registries never wrote it. Missing means null,
    // never an implicit subscription.
    if (
      device.pushSubscription !== undefined &&
      device.pushSubscription !== null &&
      !isValidPushSubscription(device.pushSubscription)
    ) {
      throw new Error('Invalid paired-device push subscription');
    }
  }
  const aliasIds = new Set<string>();
  const credentialHashes = new Set<string>();
  for (const device of record.devices as StoredDevice[]) {
    if (credentialHashes.has(device.credentialHash))
      throw new Error('Invalid paired-device credential');
    credentialHashes.add(device.credentialHash);
  }
  for (const device of record.devices as StoredDevice[]) {
    for (const alias of device.credentialAliases ?? []) {
      if (aliasIds.has(alias.id) || credentialHashes.has(alias.credentialHash))
        throw new Error('Invalid paired-device credential alias');
      aliasIds.add(alias.id);
      credentialHashes.add(alias.credentialHash);
    }
  }
  return {
    ...record,
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    devices: record.devices.map((rawDevice) => {
      // Null was the old on-disk spelling for never used. Normalize it (and
      // any non-number value) to ABSENT here so no later projection can leak
      // null to consumers whose contract is absent-never-null.
      const {
        issuedAt,
        lastUsedAt,
        nativePush: _retiredNativePush,
        nameSettled: _retiredNameSettled,
        ...device
      } = rawDevice as typeof rawDevice & {
        nativePush?: unknown;
        nameSettled?: unknown;
      };
      return {
        ...device,
        // R4/AC3 migration: a pre-scoping device reads as full access, in
        // place, with no forced re-pair.
        scope:
          device.scope === DEVICE_PAIRING_SCOPE
            ? DEFAULT_GRANT_PAIRING_SCOPE
            : device.scope,
        // archive#1123: a device paired before `kind` existed has no
        // such key at all and reads back as 'device' — every existing stored
        // record migrates in place, no forced re-pair.
        kind: device.kind === 'delegation' ? 'delegation' : 'device',
        ...(typeof issuedAt === 'number' ? { issuedAt } : {}),
        ...(typeof lastUsedAt === 'number' ? { lastUsedAt } : {}),
        credentialAliases: device.credentialAliases ?? [],
        pushSubscription: device.pushSubscription ?? null,
        ...(migratesPreActivityRegistry
          ? {
              activityTracking: 'unobserved-before-activity-tracking' as const,
              lastSeenFrom: null,
              usageCount: null,
              lastActiveDay: null,
              revocation:
                device.revokedAt === null
                  ? ({ state: 'not-revoked' } as const)
                  : ({
                      state: 'unobserved-before-revocation-provenance',
                    } as const),
            }
          : {}),
      };
    }),
  } as DeviceRegistry;
}

function cloneRegistry(registry: DeviceRegistry): DeviceRegistry {
  return {
    ...registry,
    devices: registry.devices.map((device) => ({
      ...device,
      credentialAliases: (device.credentialAliases ?? []).map((alias) => ({
        ...alias,
      })),
      ...(device.requester ? { requester: { ...device.requester } } : {}),
      ...(device.principalBinding
        ? { principalBinding: { ...device.principalBinding } }
        : {}),
      pushSubscription: device.pushSubscription
        ? {
            ...device.pushSubscription,
            keys: { ...device.pushSubscription.keys },
          }
        : null,
      revocation: { ...device.revocation },
    })),
  };
}

type AccountReplacementIdentity = Pick<
  Extract<DevicePrincipalBinding, { kind: 'account' }>,
  'kind' | 'issuer' | 'subject'
>;
type ReplacementBinding = DevicePrincipalBinding | AccountReplacementIdentity;

// A candidate can reserve a display name; only an approved binding authorizes exchange replacement.
function accountCandidateIdentity(
  candidate: DeviceAccountBindingCandidate | undefined,
): AccountReplacementIdentity | undefined {
  return candidate
    ? { kind: 'account', issuer: candidate.issuer, subject: candidate.subject }
    : undefined;
}

/**
 * A caller-controlled instance id is only a replacement key inside an
 * existing provenance domain. Account-bound Devices also require the same
 * approved issuer and subject; WhoIs alone cannot link accounts.
 */
function isSameReplacementDomain(
  existing: Pick<StoredDevice, 'source' | 'requester'> & {
    principalBinding?: ReplacementBinding;
  },
  request: PairingProvenance,
  approvedBinding: ReplacementBinding | undefined,
): boolean {
  const existingAccount =
    existing.principalBinding && 'kind' in existing.principalBinding
      ? existing.principalBinding
      : undefined;
  const approvedAccount =
    approvedBinding && 'kind' in approvedBinding ? approvedBinding : undefined;
  if (existingAccount || approvedAccount) {
    if (
      !existingAccount ||
      !approvedAccount ||
      existingAccount.issuer !== approvedAccount.issuer ||
      existingAccount.subject !== approvedAccount.subject
    )
      return false;
  }
  if (request.source === 'tailnet') {
    return (
      existing.source === 'tailnet' &&
      existing.requester?.provider === request.requester.provider &&
      existing.requester.login === request.requester.login
    );
  }
  return (
    (request.source === 'same-origin' || request.source === 'pairing-code') &&
    existing.source === request.source &&
    existing.requester === undefined
  );
}

/** Whose a paired device is; see {@link DevicePairingService.deviceOwner}. */
export type DeviceOwner =
  | { readonly kind: 'operator'; readonly standing: 'owner' | 'narrowed' }
  | { readonly kind: 'person'; readonly principalId: string }
  | { readonly kind: 'unconfirmed' }
  | { readonly kind: 'station' };

/** Whether the device is the Station owner's own (with or without standing). */
export function isOwnersOwnDevice(owner: DeviceOwner | undefined): boolean {
  return owner?.kind === 'operator';
}

export class DevicePairingService {
  readonly #registryPath: string;
  readonly #hostEnrolledPath: string;
  /** What `host-enrolled-devices.json` holds, so it is written only on change. */
  #hostEnrolledWritten = serializeHostEnrolledDevices(new Map());
  // Only in-flight sends in this process hold these identities. Legacy
  // subscriptions loaded from disk start without a generation.
  readonly #pushSubscriptionGenerations = new Map<string, symbol>();
  #environmentId: string;
  readonly #now: () => number;
  readonly #offerTtlMs: number;
  readonly #maxActiveOffers: number;
  readonly #maxActiveCredentialsPerVerifiedIdentity: number;
  readonly #maxActiveCredentialsWithoutVerifiedIdentity: number;
  readonly #capScope: NonNullable<DevicePairingServiceOptions['capScope']>;
  readonly #ownerDeviceStanding: boolean;
  readonly #localClientsOnly: boolean;
  readonly #managedOrganization: string;
  /** #3557: personal access tokens, resolved as headless devices. */
  readonly #tokens: PersonalTokenStore;
  /**
   * #3586: the standing an account-tied token is checked against. Absent
   * unless Station's own local accounts are configured: then no token is
   * made for, or accepted from, an account-tied person.
   */
  #accountDirectory: AccountDirectory | undefined;
  readonly #offers = new Map<string, PairingOfferState>();
  readonly #reservedNumbers = new Map<string, number>();
  readonly #randomInt: (min: number, max: number) => number;
  #registry: DeviceRegistry;
  #pendingRegistryMigrationPersist = false;
  /** Native push registrations: sidecars, never a registry field. */
  readonly #nativePush: NativePushRegistrationStore;
  readonly #nativePushIos: NativePushIosRegistrationStore;
  readonly #retiredListeners = new Set<(event: { dropped: number }) => void>();
  #reportedDroppedTombstones = 0;
  /** Told after a device's scope change is committed (see onDeviceAccessChanged). */
  readonly #accessListeners = new Set<(deviceId: string) => void>();
  /** Who approved or widened each device, kept beside the registry. */
  readonly #provenance: DeviceProvenanceStore;
  /** RD-2 migration for devices paired before every device had a principal. */
  #ownerReview: DeviceOwnerReviewStore | undefined;
  readonly #homeDir: string;
  /**
   * #6019: when this home cut over from the per-boot secret to host
   * enrollment. Read once at start and only ever set afterwards, so a
   * cutover holds for the life of the process whatever happens on disk.
   */
  #legacyRetiredAt: number | undefined;
  readonly #legacyRetiredListeners = new Set<() => void>();

  constructor(options: DevicePairingServiceOptions) {
    this.#homeDir = options.homeDir;
    this.#legacyRetiredAt = readLocalHostCutover(options.homeDir);
    this.#newHome = options.newHome === true;
    this.#capScope = options.capScope ?? ((device) => device.scope);
    this.#ownerDeviceStanding = options.ownerDeviceStanding === true;
    this.#localClientsOnly = options.localClientsOnly === true;
    this.#managedOrganization =
      options.managedOrganization ?? 'your organization';
    this.#tokens = new PersonalTokenStore({
      securityDir: join(options.homeDir, 'security'),
      ...(options.now ? { now: options.now } : {}),
    });
    this.#registryPath = join(options.homeDir, 'security', REGISTRY_FILE);
    this.#hostEnrolledPath = join(
      options.homeDir,
      'security',
      HOST_ENROLLED_DEVICES_FILE,
    );
    this.#nativePush = new NativePushRegistrationStore(options.homeDir);
    this.#nativePushIos = new NativePushIosRegistrationStore(
      options.homeDir,
      () => this.#now(),
    );
    this.#environmentId = options.environmentId;
    this.#now = options.now ?? Date.now;
    this.#randomInt = options.randomInt ?? randomInt;
    this.#offerTtlMs = options.offerTtlMs ?? DEVICE_PAIRING_OFFER_TTL_MS;
    this.#maxActiveOffers =
      options.maxActiveOffers ?? DEFAULT_MAX_ACTIVE_OFFERS;
    if (!Number.isInteger(this.#maxActiveOffers) || this.#maxActiveOffers < 1) {
      throw new Error('maxActiveOffers must be a positive integer');
    }
    this.#maxActiveCredentialsPerVerifiedIdentity =
      options.maxActiveCredentialsPerVerifiedIdentity ??
      DEFAULT_MAX_ACTIVE_CREDENTIALS_PER_VERIFIED_IDENTITY;
    if (
      !Number.isInteger(this.#maxActiveCredentialsPerVerifiedIdentity) ||
      this.#maxActiveCredentialsPerVerifiedIdentity < 1
    ) {
      throw new Error(
        'maxActiveCredentialsPerVerifiedIdentity must be a positive integer',
      );
    }
    this.#maxActiveCredentialsWithoutVerifiedIdentity =
      options.maxActiveCredentialsWithoutVerifiedIdentity ??
      DEFAULT_MAX_ACTIVE_CREDENTIALS_WITHOUT_VERIFIED_IDENTITY;
    if (
      !Number.isInteger(this.#maxActiveCredentialsWithoutVerifiedIdentity) ||
      this.#maxActiveCredentialsWithoutVerifiedIdentity < 1
    ) {
      throw new Error(
        'maxActiveCredentialsWithoutVerifiedIdentity must be a positive integer',
      );
    }
    this.#registry = this.#loadRegistry();
    // Durably persist registry migrations on first load rather than waiting
    // for an unrelated mutation to write the replacement schema.
    if (this.#pendingRegistryMigrationPersist) {
      this.#pendingRegistryMigrationPersist = false;
      this.#persistRegistry();
    }
    this.#provenance = new DeviceProvenanceStore(
      join(options.homeDir, 'security'),
    );
    // Personal Stations only: a hosted Station has no operator to bind to.
    if (this.#ownerDeviceStanding)
      this.#ownerReview = new DeviceOwnerReviewStore(
        join(options.homeDir, 'security'),
        () => this.#legacyDevices(),
      );
    this.#untieOwnersDevices();
    // A maker may have ended while another version ran on this home.
    this.#settleTokens();
  }

  /**
   * RD-2: the active devices bound to nobody the first time this version opens
   * the home, the ones that became the operator's.
   */
  #legacyDevices(): string[] {
    return this.#registry.devices
      .filter(
        (device) =>
          device.kind === 'device' &&
          device.revokedAt === null &&
          device.pendingEnrollmentId === undefined &&
          device.locality === undefined &&
          device.principalBinding === undefined,
      )
      .map(({ id }) => id);
  }

  /**
   * RD-2: whose what came under a Tailscale login is, for devices, chats,
   * automations and access tokens alike. `open`: nobody has said yet, and the
   * owner is asked once ({@link openLogins}).
   */
  whoseLogin(login: string): LoginWhose | 'open' {
    return this.#ownerReview?.whoseLogin(login) ?? 'open';
  }

  /** The same current answer for review and commit. Account and delegation
   * requests choose their own binding. */
  approvalLogin(request: DevicePairingRequest) {
    if (
      request.kind === 'delegation' ||
      request.accountCandidate ||
      request.source !== 'tailnet'
    )
      return undefined;
    const login = request.requester.login;
    return { login, whose: this.whoseLogin(login) };
  }

  /** This computer's own Tailscale login; `undefined` until it was read. */
  ownLogin(): string | undefined {
    return this.#ownerReview?.ownLogin;
  }

  anothersLoginRemoved(): boolean {
    return this.#ownerReview?.state.anothersLoginRemoved === true;
  }

  otherPeopleSeen(): boolean {
    return this.#ownerReview?.state.otherPeopleSeen === true;
  }

  /** Save the evidence before a deletion can erase its last source. */
  noteWhoIsHere(removingGroupMember?: string): void {
    const review = this.#ownerReview;
    if (!review) return;
    const logins = new Set(this.loginsHere());
    const people = this.#ownerWhileAlone?.peopleHere?.();
    let otherPeople = people?.otherPeople ?? false;
    const note = (id: string) => {
      if (this.isOperatorOwnedPrincipalId(id)) return;
      const login = recordedLogin(id);
      if (login !== undefined) logins.add(login);
      else otherPeople = true;
    };
    for (const id of people?.principalIds ?? []) note(id);
    if (removingGroupMember !== undefined) note(removingGroupMember);
    for (const device of this.#registry.devices) {
      const binding = device.principalBinding;
      if (
        device.kind !== 'device' ||
        (binding && 'kind' in binding && binding.kind === 'account')
      )
        otherPeople = true;
    }
    review.rememberPeople(logins, otherPeople);
  }

  /** Every Tailscale login that anything on this Station came under. */
  loginsHere(): string[] {
    const logins = new Set<string>();
    for (const device of this.#registry.devices) {
      const login = device.kind === 'device' ? deviceLogin(device) : undefined;
      if (login) logins.add(login);
    }
    let owners: string[] = [];
    try {
      owners = this.#tokens.list().map((token) => token.ownerPrincipalId);
    } catch {
      // The People page says so when tokens can't be read.
    }
    // What was on record as Station started can be gone since.
    const recorded = (this.#ownerWhileAlone?.recordedLogins?.() ?? []).filter(
      (id) => !this.#removedLogins.has(recordedLogin(id) ?? ''),
    );
    for (const id of [...owners, ...recorded])
      if (id.startsWith(TAILNET_PRINCIPAL_PREFIX))
        logins.add(id.slice(TAILNET_PRINCIPAL_PREFIX.length).toLowerCase());
    const review = this.#ownerReview?.state;
    for (const login of review?.seenLogins ?? []) logins.add(login);
    for (const login of Object.keys(review?.logins ?? {})) logins.add(login);
    return [...logins];
  }

  /** Include logins from chats and tokens even without a remaining device. */
  loginAnswers(): LoginOwnerAnswer[] {
    if (!this.#ownerReview) return [];
    const makers = new Map<string, string>();
    const prepared = new Map<string, Set<string>>();
    for (const device of this.#registry.devices) {
      const login = device.kind === 'device' ? deviceLogin(device) : undefined;
      if (login) makers.set(device.id, login);
    }
    for (const device of this.#registry.devices) {
      if (
        device.kind !== 'device' ||
        device.revokedAt !== null ||
        device.pendingEnrollmentId !== undefined
      )
        continue;
      const { approvedBy, widenedBy = [] } = this.deviceProvenance(device.id);
      const by =
        approvedBy.kind === 'device'
          ? [approvedBy.deviceId, ...widenedBy]
          : widenedBy;
      for (const id of by) {
        const login = makers.get(id);
        if (!login) continue;
        const devices = prepared.get(login) ?? new Set<string>();
        devices.add(device.id);
        prepared.set(login, devices);
      }
    }
    return this.loginsHere().map((login) => {
      const whose = this.whoseLogin(login);
      return {
        login,
        decision:
          whose === 'owners' ? 'mine' : whose === 'anothers' ? 'keep' : 'open',
        ownLogin: this.ownLogin() === login,
        preparedDeviceIds: [...(prepared.get(login) ?? [])],
        usedBy: this.#loginUse(login),
      };
    });
  }

  /** Logins whose name was removed since this start. */
  readonly #removedLogins = new Set<string>();

  /** What stands under an answered login; `undefined`: it can't be said now. */
  #loginUse(login: string, now = false): LoginUse | undefined {
    if (this.whoseLogin(login) === 'open' || login === this.ownLogin())
      return undefined;
    const id = `${TAILNET_PRINCIPAL_PREFIX}${login}`;
    const its = (recorded: string) => recorded.toLowerCase() === id;
    const counted = (counts: LoginUse): LoginUse =>
      Object.fromEntries(
        Object.entries(counts).filter(([, count]) => count > 0),
      );
    try {
      const { peopleHere, recordedUnder } = this.#ownerWhileAlone ?? {};
      if (!peopleHere || !recordedUnder) return undefined;
      const use = counted({
        devices: this.#registry.devices.filter(
          (device) => deviceLogin(device) === login,
        ).length,
        tokens: this.#tokens
          .list()
          .filter((token) => its(token.ownerPrincipalId)).length,
        people: peopleHere().principalIds.filter(its).length,
      });
      // Counting chats costs more, and one reason is enough.
      if (Object.keys(use).length > 0) return use;
      return counted(
        recordedUnder(
          new Set([
            id,
            ...Object.entries(this.#ownerReview?.state.deletedDevices ?? {})
              .filter(([, under]) => under === login)
              .map(([deviceId]) => `${DEVICE_PRINCIPAL_PREFIX}${deviceId}`),
          ]),
          now,
        ),
      );
    } catch {
      return undefined;
    }
  }

  /** Removes the name of an answered login that nothing stands under. */
  removeLogin(login: string): void {
    const name = login.toLowerCase();
    const use = this.#loginUse(name, true);
    if (!this.#ownerReview || !use || Object.keys(use).length > 0)
      throw new DevicePairingError('login_in_use');
    this.#ownerReview.removeLogin(name, this.#now());
    this.#removedLogins.add(name);
  }

  /** The logins the owner is asked about: "Is <login> you?" */
  openLogins(): string[] {
    if (!this.#ownerReview) return [];
    return this.loginsHere().filter(
      (login) => this.whoseLogin(login) === 'open',
    );
  }

  /** Whether this computer's own login would settle anything. */
  ownLoginWanted(): boolean {
    return (
      this.#ownerReview !== undefined &&
      this.ownLogin() === undefined &&
      (this.loginsHere().length > 0 ||
        [...this.#offers.values()].some(
          (offer) => offer.request?.source === 'tailnet',
        ))
    );
  }

  /**
   * Whether a device or token came under a login nobody has answered for while
   * this computer's own isn't known: it can be the owner's or anybody's.
   */
  waitsForOwnLogin(credentialId: string): boolean {
    if (!this.ownLoginWanted()) return false;
    const open = (deviceId: string) =>
      this.isOpenPrincipalId(`${DEVICE_PRINCIPAL_PREFIX}${deviceId}`);
    // First: a list of tokens that can't be read says nothing about a device.
    if (this.#registry.devices.some(({ id }) => id === credentialId))
      return open(credentialId);
    const token = this.#tokens.list().find(({ id }) => id === credentialId);
    if (!token) return false;
    return (
      this.isOpenPrincipalId(token.ownerPrincipalId) ||
      (token.madeByDevice !== undefined && open(token.madeByDevice.deviceId))
    );
  }

  /** This computer's own login, as its Tailscale names it. */
  ownLoginRead(login: string): void {
    if (!this.#ownerReview || this.ownLogin() !== undefined) return;
    // A phone with an unanswered login can start waiting as soon as we
    // learn this computer's login, without an explicit answer for the phone.
    const active = this.#registry.devices.filter(
      (device) =>
        device.kind === 'device' &&
        device.revokedAt === null &&
        deviceLogin(device) !== undefined &&
        this.#ownerConfirmation(device) === undefined,
    );
    this.#ownerReview.ownLoginRead(login);
    this.#settleOwners();
    for (const device of active)
      if (this.#ownerConfirmation(device) === 'unconfirmed')
        this.#notifyAccessChanged(device.id);
  }

  /**
   * The owner's answer to "Is <login> you?". It covers everything under that
   * login at once, and can be given again.
   */
  answerLogin(login: string, whose: LoginWhose): void {
    if (!this.#ownerReview || !this.loginsHere().includes(login.toLowerCase()))
      throw new DevicePairingError('invalid_request');
    this.#recordLogin(login, whose, 'operator');
    this.#settleOwners();
  }

  #recordLogin(
    login: string,
    whose: LoginWhose,
    by: 'startup-migration' | 'operator',
  ): void {
    // The record first: a stop before the ties are off loses nothing, and the
    // next start takes them off.
    this.#ownerReview!.answerLogin(login, whose, by, this.#now());
    this.#untieOwnersDevices();
    for (const device of this.#registry.devices)
      if (deviceLogin(device) === login.toLowerCase())
        this.#notifyAccessChanged(device.id);
  }

  /**
   * Settles what nobody has to be asked about: with nobody else ever here, this
   * computer's own login and the devices without one are the owner's.
   */
  #settleOwners(): void {
    const review = this.#ownerReview;
    if (review) {
      try {
        this.noteWhoIsHere();
      } catch (error) {
        logger.warn('Could not save earlier people for owner review', {
          error,
        });
      }
    }
    if (review && this.#ownersAlone()) {
      const own = review.ownLogin;
      if (own !== undefined && review.whoseLogin(own) === undefined)
        this.#recordLogin(own, 'owners', 'startup-migration');
      const waited = review.state.unconfirmed;
      review.reconcile({
        otherPeopleExist: false,
        undecidedLegacy: this.#undecidedLegacy(),
        now: this.#now(),
      });
      for (const id of waited) this.#notifyAccessChanged(id);
    } else if (this.#ownerWhileAlone && this.ownLogin() !== undefined)
      // What the start left open until this computer's login was read.
      this.reconcileDeviceOwners({ otherPeopleExist: true });
    this.#settleTokens();
  }

  #ownerConfirmation(device: StoredDevice): PairedDevice['ownerConfirmation'] {
    const review = this.#ownerReview;
    if (!review || device.kind !== 'device') return undefined;
    const login = deviceLogin(device);
    if (login !== undefined) {
      const whose = review.whoseLogin(login);
      if (device.principalBinding)
        return whose === undefined ? 'self-binding-review' : undefined;
      if (whose === 'owners') return undefined;
      // Until this computer's own login was read, nothing is called somebody
      // else's: the device goes on as before the update.
      if (whose === 'anothers' || review.ownLogin !== undefined)
        return 'unconfirmed';
    }
    return device.principalBinding === undefined &&
      review.isUnconfirmed(device.id)
      ? 'unconfirmed'
      : undefined;
  }

  #withOwnerConfirmation(
    device: StoredDevice,
    listed: PairedDevice,
  ): PairedDevice {
    const ownerConfirmation = this.#ownerConfirmation(device);
    if (!ownerConfirmation) return listed;
    const own = this.ownLogin();
    return own !== undefined && deviceLogin(device) === own
      ? { ...listed, ownerConfirmation, ownerHostLogin: true }
      : { ...listed, ownerConfirmation };
  }

  /**
   * RD-2 one-time startup decision about the devices that came without a login,
   * from stored facts only (never a request).
   */
  reconcileDeviceOwners(input: { otherPeopleExist: boolean }): void {
    const review = this.#ownerReview;
    if (!review || review.state.reconciled) return;
    review.reconcile({
      otherPeopleExist: input.otherPeopleExist,
      undecidedLegacy: this.#undecidedLegacy(),
      now: this.#now(),
    });
    for (const id of review.state.unconfirmed) this.#notifyAccessChanged(id);
  }

  /**
   * Once, at the first start that does this: which devices have chats here but
   * are gone, with nothing on record about whose they were. From then on a
   * deleted device leaves a record, so later it couldn't be told any more. It
   * decides nothing: these chats stay closed.
   */
  noteForgottenDevices(chatsByDevice: () => ReadonlyMap<string, number>): void {
    const review = this.#ownerReview;
    if (!review || review.state.forgottenDevices) return;
    // Then every device is gone, also those in use until now. What reads the
    // note has to know that, also before a new list is written.
    if (this.#registryWasMissing && !this.#newHome)
      this.#provenance.rememberDeviceListLost();
    const known = new Set([
      ...this.#registry.devices.map((device) => device.id),
      ...this.#provenance.retiredOperatorDeviceIds(),
      ...review.state.unconfirmed,
      ...Object.keys(review.state.deletedDevices ?? {}),
    ]);
    review.noteForgottenDevices(
      Object.fromEntries(
        [...chatsByDevice()].filter(
          ([id]) => !known.has(id) && !this.#provenance.isNamedAsStation(id),
        ),
      ),
    );
  }

  /** Legacy devices whose owner nothing says: neither standing nor a login. */
  #undecidedLegacy(): string[] {
    const legacy = this.#ownerReview?.state.legacy ?? [];
    return this.#registry.devices
      .filter(
        (device) =>
          legacy.includes(device.id) &&
          device.kind === 'device' &&
          device.revokedAt === null &&
          device.pendingEnrollmentId === undefined &&
          device.principalBinding === undefined &&
          (this.ownLogin() === undefined ||
            deviceLogin(device) === undefined) &&
          !this.#storedDeviceHasOwnerStanding(device, true),
      )
      .map(({ id }) => id);
  }

  unconfirmedDeviceIds(): readonly string[] {
    return this.#ownerReview?.state.unconfirmed ?? [];
  }

  /** Whether the one-time device owner decision was made (personal only). */
  deviceOwnersDecided(): boolean {
    return this.#ownerReview?.state.reconciled === true;
  }

  /**
   * The owner says whose an older device is. One that came with a Tailscale
   * login is answered for the login, and so for everything under it.
   */
  answerDeviceOwner(deviceId: string, whose: LoginWhose): PairedDevice {
    const device = this.#registry.devices.find((item) => item.id === deviceId);
    const login = device?.kind === 'device' ? deviceLogin(device) : undefined;
    if (login !== undefined) this.answerLogin(login, whose);
    else if (
      whose === 'owners' &&
      device &&
      this.#ownerConfirmation(device) === 'unconfirmed'
    ) {
      this.#ownerReview!.confirm(deviceId, this.#now());
      this.#notifyAccessChanged(deviceId);
    } else throw new DevicePairingError('invalid_request');
    return publicDevice(
      this.#registry.devices.find((item) => item.id === deviceId)!,
    );
  }

  /**
   * A device tied to a login of the owner's is the owner's: its tie is taken
   * off, so it resolves as their device. Also at a start, for what an earlier
   * one was stopped in the middle of.
   */
  #untieOwnersDevices(): void {
    const tied = (device: StoredDevice) => {
      const login = tailnetLoginOf(device.principalBinding);
      return (
        device.kind === 'device' &&
        device.revokedAt === null &&
        login !== undefined &&
        this.#ownerReview?.whoseLogin(login) === 'owners'
      );
    };
    if (!this.#registry.devices.some(tied)) return;
    const nextRegistry = cloneRegistry(this.#registry);
    for (const device of nextRegistry.devices)
      if (tied(device))
        delete (device as { principalBinding?: DevicePrincipalBinding })
          .principalBinding;
    this.#persistRegistry(nextRegistry);
    this.#registry = nextRegistry;
  }

  /**
   * @param input.scope Space-delimited {@link PairingScope} string for the
   *   grant this offer becomes. Defaults to
   *   {@link DEFAULT_GRANT_PAIRING_SCOPE} — the same-origin "current browser"
   *   continuity flow ({@link requestAccess}) never passes a narrower scope.
   *   The scoped-pairing UI (QR/manual-code flow) always passes an explicit
   *   preset scope (R3). Since archive#1398 that default is a frozen
   *   four-token constant rather than the whole vocabulary, so an unscoped
   *   offer emits the byte-identical string it always did and never picks up
   *   a newly-added scope such as `inference:invoke`.
   * @param input.kind archive#1123: `'device'` (default) or
   *   `'delegation'` — a receiver-owned category disclosed in the
   *   wire {@link DevicePairingOffer} the joiner scans/types. Carried
   *   through to the exchanged {@link PairedDevice.kind} so a delegation
   *   grant is visibly distinct from an ordinary device in the same list.
   */
  createOffer(input: {
    endpoint: string;
    scope?: string;
    kind?: PairedDeviceKind;
    approval?: 'on-create' | 'on-request';
    /**
     * #4519: the caller exchanges this offer itself with home possession
     * (the local-grant and launcher mints). Only such an offer is created
     * under `localClientsOnly`; `#exchange` holds the caller to it.
     */
    homePossession?: true;
    /** The paired device making this code, when one is. */
    madeByDevice?: string;
  }): DevicePairingOffer {
    return this.#createOffer(
      input,
      input.approval === 'on-create' ? 'preapproved' : 'human-match',
    );
  }

  #createOffer(
    input: Parameters<DevicePairingService['createOffer']>[0],
    approvalMode: PairingOfferState['approvalMode'],
  ): DevicePairingOffer {
    if (this.#localClientsOnly && input.homePossession !== true)
      throw new DevicePairingError(MANAGED_POLICY_REMOTE_CLIENTS_CODE);
    let endpoint: URL;
    try {
      endpoint = new URL(input.endpoint);
    } catch {
      throw new DevicePairingError('invalid_request');
    }
    // Station is commonly reached over plain http on a loopback, LAN, or
    // tailnet address — the deployment the mobile-connect flow exists for — so
    // cleartext is permitted for those hosts (public hostnames still require
    // https). Mirrors the Android cleartext / iOS ATS local-networking scope.
    if (endpoint.protocol !== 'https:' && !isPrivateOrLoopbackHost(endpoint)) {
      throw new DevicePairingError('invalid_request');
    }
    const scope = input.scope ?? DEFAULT_GRANT_PAIRING_SCOPE;
    const parsedScope = parsePairingScope(scope);
    if (
      parsedScope === null ||
      (input.scope !== undefined &&
        (parsedScope.includes(PAIRING_SCOPE_HOME_CONTROL) ||
          parsedScope.includes(PAIRING_SCOPE_ACCESS_DEVICES)))
    ) {
      throw new DevicePairingError('invalid_request');
    }
    if (
      input.kind !== undefined &&
      input.kind !== 'device' &&
      input.kind !== 'delegation'
    ) {
      throw new DevicePairingError('invalid_request');
    }
    // Preapproval has no later operator decision at which to review promotion.
    if (
      input.approval === 'on-create' &&
      ((input.kind !== undefined && input.kind !== 'device') ||
        parsedScope.includes(PAIRING_SCOPE_ACCESS_MANAGE) ||
        parsedScope.some(isProtectedPairingPromotionScope))
    ) {
      throw new DevicePairingError('invalid_request');
    }
    this.#pruneOffers();
    if (this.#offers.size >= this.#maxActiveOffers) {
      throw new DevicePairingError('offer_capacity_reached');
    }
    const offer: PairingOfferState = {
      protocolVersion: DEVICE_PAIRING_PROTOCOL_VERSION,
      environmentId: this.#environmentId,
      offerId: randomBytes(24).toString('base64url'),
      challenge: randomBytes(32).toString('base64url'),
      manualCode: manualCode(),
      endpoint: endpoint.origin,
      scope,
      expiresAt: this.#now() + this.#offerTtlMs,
      status: 'open',
      approvalMode,
      kind: input.kind ?? 'device',
      ...(input.madeByDevice
        ? { madeBy: this.#preparedBy(input.madeByDevice, 'manage') }
        : {}),
    };
    this.#offers.set(offer.offerId, offer);
    return this.#publicOffer(offer);
  }

  /**
   * @param input.requesterPosition Where this request's submitter was, as
   *   proven by {@link isDefinitelyOffBox} at the HTTP boundary
   *   (archive#1490). Required, not defaulted: it is what
   *   {@link DevicePairingService.confirmRequest} weighs an unauthenticated
   *   approver against, so a caller that does not supply it produces a request
   *   nobody on the floor can approve — a visible failure — rather than one
   *   anybody can.
   */
  requestPairing(
    input: PairingRequestInput,
    showsMatchNumber = true,
    codeRequester?: TailscaleServeRequester,
  ): DevicePairingCodeRequestResponse {
    const claim = this.#claimOffer(input, showsMatchNumber, codeRequester);
    if (claim.matchNumber !== undefined) {
      return {
        ...claim.request,
        status: 'pending',
        matchNumber: claim.matchNumber,
      };
    }
    return { ...claim.request, status: 'confirmed' };
  }

  #claimOffer(
    input: PairingRequestInput & { relayEnrollmentId?: string },
    showsMatchNumber: boolean,
    codeRequester?: TailscaleServeRequester,
  ): { request: DevicePairingRequest; matchNumber?: string } {
    const offer = input.offerId
      ? this.#activeOffer(input.offerId)
      : this.#activeOfferForManualCode(input.proof);
    if (offer.status !== 'open')
      throw new DevicePairingError('offer_unavailable');
    this.#assertOfferBacked(offer);
    const name = input.deviceName.trim();
    if (
      // The one rule every entry point names a device by: a request, a
      // browser's own default and a rename read alike.
      !safeDeviceLabel(name) ||
      (input.clientInstanceId !== undefined &&
        !CLIENT_INSTANCE_ID_PATTERN.test(input.clientInstanceId)) ||
      (input.offerId !== '' && !OFFER_ID_PATTERN.test(input.offerId)) ||
      (!equalSecret(input.proof, offer.challenge) &&
        !equalSecret(input.proof.toUpperCase(), offer.manualCode)) ||
      (input.accountCandidate === undefined) !==
        (input.accountCandidateSessionId === undefined) ||
      (offer.approvalMode === 'preapproved' &&
        input.requireAccountBinding === true) ||
      (offer.approvalMode === 'relay') !==
        (input.relayEnrollmentId !== undefined) ||
      (input.requireAccountBinding === true &&
        input.accountCandidate === undefined) ||
      (input.accountCandidate !== undefined &&
        (!isValidAccountCandidate(input.accountCandidate) ||
          !safeRequesterText(input.accountCandidateSessionId!, 512))) ||
      (input.relayEnrollmentId !== undefined &&
        (!RELAY_ENROLLMENT_ID_PATTERN.test(input.relayEnrollmentId) ||
          input.requireAccountBinding !== true ||
          input.accountCandidate === undefined ||
          input.clientInstanceId !== undefined ||
          input.source === 'tailnet'))
    ) {
      throw new DevicePairingError('invalid_request');
    }
    const provenance = pairingProvenance(
      this.#ownerReview && codeRequester && offer.kind === 'device'
        ? { source: 'tailnet', requester: codeRequester }
        : input,
    );
    // Advance approval is for the owner's own device. A signed-in account
    // needs an explicit choice even when there is no Tailscale login.
    const approvalMode =
      offer.approvalMode === 'preapproved' &&
      (input.accountCandidate ||
        (this.#ownerReview &&
          provenance.source === 'tailnet' &&
          this.whoseLogin(provenance.requester.login) !== 'owners'))
        ? 'human-match'
        : offer.approvalMode;
    if (approvalMode === 'human-match' && !showsMatchNumber)
      throw new DevicePairingError('update_required');
    const request: DevicePairingRequest = {
      requestId: randomUUID(),
      offerId: offer.offerId,
      deviceName: this.#uniqueDeviceName(
        name,
        input.clientInstanceId,
        provenance,
        input.requireAccountBinding
          ? accountCandidateIdentity(input.accountCandidate)
          : undefined,
      ),
      scope: offer.scope,
      kind: offer.kind,
      createdAt: this.#now(),
      expiresAt: offer.expiresAt,
      ...provenance,
      ...(input.accountCandidate
        ? { accountCandidate: structuredClone(input.accountCandidate) }
        : {}),
      ...(input.requireAccountBinding === true
        ? { requireAccountBinding: true as const }
        : {}),
      status: approvalMode === 'preapproved' ? 'confirmed' : 'pending',
    };
    const matchNumber =
      approvalMode === 'human-match'
        ? this.#reserveMatchNumber(offer.expiresAt)
        : undefined;
    offer.approvalMode = approvalMode;
    offer.clientInstanceId = input.clientInstanceId;
    offer.accountCandidateSessionId = input.accountCandidateSessionId;
    offer.relayEnrollmentId = input.relayEnrollmentId;
    offer.request = request;
    offer.requesterPosition = input.requesterPosition;
    offer.matchNumber = matchNumber;
    offer.status = request.status === 'confirmed' ? 'confirmed' : 'requested';
    return { request: cloneRequest(request), matchNumber };
  }

  #reserveMatchNumber(expiresAt: number): string {
    const now = this.#now();
    for (const [number, reservedUntil] of this.#reservedNumbers) {
      if (reservedUntil <= now) this.#reservedNumbers.delete(number);
    }
    if (this.#reservedNumbers.size < this.#maxActiveOffers) {
      for (let draw = 0; draw < 32; draw += 1) {
        const number = String(this.#randomInt(0, 1_000_000)).padStart(6, '0');
        if (this.#reservedNumbers.has(number)) continue;
        this.#reservedNumbers.set(number, expiresAt);
        return number;
      }
    }
    throw new DevicePairingError('match_number_unavailable');
  }

  /** The owner-secret and launcher routes redeem only an offer created here. */
  mintDeviceSession(input: {
    endpoint: string;
    deviceName: string;
    clientInstanceId?: string;
    locality?: 'home-possession';
    mintKind?: CredentialMintKind;
    hostEnrollment?: { pin: string; deviceKey: string };
  }): DevicePairingExchangeResult {
    const offer = this.#createOffer(
      {
        endpoint: input.endpoint,
        ...(input.locality === 'home-possession'
          ? { homePossession: true }
          : {}),
      },
      'preapproved',
    );
    try {
      const claim = this.#claimOffer(
        {
          offerId: offer.offerId,
          proof: offer.challenge,
          deviceName: input.deviceName,
          clientInstanceId: input.clientInstanceId,
          requesterPosition: 'unproven',
          source: 'same-origin',
        },
        false,
      );
      return this.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: claim.request.requestId,
        clientInstanceId: input.clientInstanceId,
        locality: input.locality,
        mintKind: input.mintKind,
        hostEnrollment: input.hostEnrollment,
      });
    } finally {
      this.discardOffer(offer.offerId);
    }
  }

  requestAccess(
    input: {
      endpoint: string;
      deviceName: string;
      clientInstanceId?: string;
      scope?: string;
      kind?: PairedDeviceKind;
      requesterPosition: PairingRequesterPosition;
      accountCandidate?: DeviceAccountBindingCandidate;
      accountCandidateSessionId?: string;
      requireAccountBinding?: true;
    } & PairingProvenance,
  ): DevicePairingAccessRequestResponse {
    const offer = this.createOffer({
      endpoint: input.endpoint,
      scope: input.requireAccountBinding
        ? PAIRING_SCOPE_ORCHESTRATION_READ
        : input.scope,
      kind: input.kind,
    });
    try {
      if (input.requireAccountBinding)
        this.#offers.get(offer.offerId)!.accountBrowserReadOnly = true;
      const provenance = pairingProvenance({
        ...input,
        source: input.source ?? 'same-origin',
      });
      const request = this.requestPairing({
        deviceName: input.deviceName,
        clientInstanceId: input.clientInstanceId,
        offerId: offer.offerId,
        proof: offer.challenge,
        requesterPosition: input.requesterPosition,
        accountCandidate: input.accountCandidate,
        accountCandidateSessionId: input.accountCandidateSessionId,
        requireAccountBinding: input.requireAccountBinding,
        ...provenance,
      });
      if (request.status !== 'pending')
        throw new DevicePairingError('invalid_request');
      return {
        environmentId: offer.environmentId,
        matchNumber: request.matchNumber,
        kind: input.kind ?? 'device',
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
        expiresAt: offer.expiresAt,
        deviceName: request.deviceName,
        ...(request.accountCandidate
          ? { accountCandidate: structuredClone(request.accountCandidate) }
          : {}),
        ...(request.requireAccountBinding
          ? { requireAccountBinding: true as const }
          : {}),
      };
    } catch (error) {
      this.#offers.delete(offer.offerId);
      throw error;
    }
  }

  /**
   * Server-only pairing request for an already provider-verified relay
   * candidate. The returned offer proof is private to the enrollment owner;
   * public pairing routes never call this method or accept its marker.
   */
  requestRelayEnrollmentAccess(input: {
    enrollmentId: string;
    endpoint: string;
    candidate: DeviceAccountBindingCandidate;
    sessionId: string;
  }) {
    if (
      !RELAY_ENROLLMENT_ID_PATTERN.test(input.enrollmentId) ||
      !isValidAccountCandidate(input.candidate) ||
      !safeRequesterText(input.sessionId, 512)
    )
      throw new DevicePairingError('invalid_request');
    const offer = this.#createOffer(
      {
        endpoint: input.endpoint,
        // The exchange still runs the issued-session subset invariant.
        scope: PAIRING_SCOPE_ORCHESTRATION_READ,
      },
      'relay',
    );
    try {
      const { request } = this.#claimOffer(
        {
          offerId: offer.offerId,
          proof: offer.challenge,
          deviceName: 'Encrypted relay browser',
          requesterPosition: 'unproven',
          source: 'same-origin',
          accountCandidate: structuredClone(input.candidate),
          accountCandidateSessionId: input.sessionId,
          requireAccountBinding: true,
          relayEnrollmentId: input.enrollmentId,
        },
        false,
      );
      return {
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
        expiresAt: offer.expiresAt,
      };
    } catch (error) {
      this.discardOffer(offer.offerId);
      throw error;
    }
  }

  /** Private metadata required by the relay owner; never included in listRequests(). */
  relayEnrollmentForRequest(requestId: string) {
    const offer = [...this.#offers.values()].find(
      (candidate) => candidate.request?.requestId === requestId,
    );
    if (!offer?.relayEnrollmentId) return undefined;
    if (
      !offer.request?.accountCandidate ||
      !offer.accountCandidateSessionId ||
      offer.request.requireAccountBinding !== true
    )
      throw new DevicePairingError('invalid_request');
    return {
      enrollmentId: offer.relayEnrollmentId,
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId,
      candidate: structuredClone(offer.request.accountCandidate),
      sessionId: offer.accountCandidateSessionId,
      scope: offer.scope,
      status: offer.status,
      ...(offer.principalBinding &&
      'kind' in offer.principalBinding &&
      offer.principalBinding.kind === 'account'
        ? { principalBinding: structuredClone(offer.principalBinding) }
        : {}),
    };
  }

  isRelayEnrollmentRequest(requestId: string): boolean {
    return [...this.#offers.values()].some(
      (candidate) =>
        candidate.request?.requestId === requestId &&
        candidate.relayEnrollmentId !== undefined,
    );
  }

  listRequests({ includeDenied = false } = {}): DevicePairingRequest[] {
    this.#pruneOffers();
    return [...this.#offers.values()]
      .filter(
        (offer) =>
          offer.status === 'requested' ||
          offer.status === 'confirmed' ||
          (includeDenied && offer.request?.status === 'denied'),
      )
      .flatMap((offer) => (offer.request ? [cloneRequest(offer.request)] : []));
  }

  accountCandidateForRequest(requestId: string) {
    const offer = [...this.#offers.values()].find(
      (candidate) => candidate.request?.requestId === requestId,
    );
    if (!offer?.request?.accountCandidate || !offer.accountCandidateSessionId)
      return undefined;
    // An optional account alongside a verified login would conflict with
    // that login on the device's next request. Keep it visible for review.
    if (
      offer.request.source === 'tailnet' &&
      !offer.request.requireAccountBinding
    )
      return undefined;
    return {
      candidate: structuredClone(offer.request.accountCandidate),
      sessionId: offer.accountCandidateSessionId,
    };
  }

  /** Return identity evidence only when the operator actually bound this Device. */
  approvedAccountBindingForRequest(requestId: string) {
    const offer = [...this.#offers.values()].find(
      (candidate) => candidate.request?.requestId === requestId,
    );
    const binding = offer?.principalBinding;
    if (!binding || !('kind' in binding) || binding.kind !== 'account')
      return undefined;
    // #offers is private, in-memory state. Supported request creation always
    // validates candidate/session as a pair and account confirmation copies
    // that same candidate; an account binding without either field is an
    // inconsistent internal record and must never mint a Device.
    if (!offer?.request?.accountCandidate || !offer.accountCandidateSessionId)
      throw new DevicePairingError('invalid_request');
    return {
      candidate: structuredClone(offer.request.accountCandidate),
      sessionId: offer.accountCandidateSessionId,
    };
  }

  /**
   * @param approval Who is approving — see {@link PairingApproval}. Required
   *   on purpose: archive#1490 historically found an approval with no caller
   *   identity reachable before archive#2051 retired the generic loopback
   *   floor.
   */
  /**
   * @param grant.scope What the approver keeps of the requested scope: a
   *   non-empty subset of it, for a device request only. Omitted, the device
   *   gets {@link unchosenApprovalScope}. Whatever is kept, a requested extra
   *   ({@link DEVICE_REQUESTABLE_EXTRA_SCOPES}: full access, running
   *   commands) needs a credentialed approval; the route further limits that
   *   to the operator.
   */
  confirmRequest(
    requestId: string,
    approval: PairingApproval,
    personBindingApproval?: {
      readonly principalId: string;
      readonly kind?: 'verified-ingress' | 'account';
    },
    grant?: PairingApprovalGrant,
  ): DevicePairingConfirmation {
    return this.#decide(
      requestId,
      approval,
      personBindingApproval,
      undefined,
      grant,
    );
  }

  /** Dedicated server path after the pending provider hook verified this exact attempt. */
  confirmRelayEnrollmentRequest(
    requestId: string,
    approval: PairingApproval,
    principalId: string,
    verified: VerifiedRelayEnrollmentCandidate,
  ): DevicePairingConfirmation {
    return this.#decide(
      requestId,
      approval,
      { principalId, kind: 'account' },
      verified,
    );
  }

  #decide(
    requestId: string,
    approval: PairingApproval,
    personBindingApproval?: {
      readonly principalId: string;
      readonly kind?: 'verified-ingress' | 'account';
    },
    relayVerification?: VerifiedRelayEnrollmentCandidate,
    grant?: PairingApprovalGrant,
  ): DevicePairingConfirmation {
    if (approval.kind === 'agent')
      throw new DevicePairingError('approval_requires_operator');
    const grantedScope = grant?.scope;
    const offer = [...this.#offers.values()].find(
      (candidate) => candidate.request?.requestId === requestId,
    );
    if (!offer) throw new DevicePairingError('request_not_found');
    if (
      offer.expiresAt <= this.#now() ||
      offer.status !== 'requested' ||
      !offer.request
    ) {
      throw new DevicePairingError('request_decided');
    }
    // The approver may keep less than was requested, never more, and only
    // of an ordinary device request (a delegation or relay grant is fixed).
    if (
      grantedScope !== undefined &&
      (offer.kind !== 'device' ||
        offer.relayEnrollmentId !== undefined ||
        !parsePairingScope(grantedScope)?.length ||
        !isPairingScopeSubset(grantedScope, offer.scope))
    ) {
      throw new DevicePairingError('invalid_request');
    }
    const finalScope =
      grantedScope ??
      unchosenApprovalScope({
        kind: offer.kind,
        scope: offer.scope,
        source: offer.request.source,
      });
    // Only elevated permissions were asked for and none was chosen.
    if (!finalScope) throw new DevicePairingError('invalid_request');
    if (
      offer.accountBrowserReadOnly &&
      (offer.scope !== PAIRING_SCOPE_ORCHESTRATION_READ ||
        offer.request.scope !== PAIRING_SCOPE_ORCHESTRATION_READ ||
        finalScope !== PAIRING_SCOPE_ORCHESTRATION_READ)
    )
      throw new DevicePairingError('invalid_request');
    // Full access or running commands, asked for at pairing, is kept only by
    // a credentialed approval, never by the unauthenticated floor. An approval
    // that names no scope is judged by what was asked for, so leaving the
    // extras out by default admits no approver it refused before.
    if (
      deviceRequestedExtraScopes(grantedScope ?? offer.scope).length > 0 &&
      approval.kind !== 'presented-credential' &&
      approval.kind !== 'operator-passkey'
    ) {
      throw new DevicePairingError('approval_requires_operator');
    }
    if (offer.approvalMode === 'relay') {
      const candidate = offer.request.accountCandidate;
      if (
        !relayVerification ||
        relayVerification.enrollmentId !== offer.relayEnrollmentId ||
        relayVerification.sessionId !== offer.accountCandidateSessionId ||
        relayVerification.issuer !== candidate?.issuer ||
        relayVerification.subject !== candidate?.subject ||
        personBindingApproval?.kind !== 'account'
      )
        throw new DevicePairingError('relay_enrollment_finalize_required');
    } else if (relayVerification) {
      throw new DevicePairingError('invalid_request');
    }
    const managedRelayApproval =
      approval instanceof RelayManagementApproval &&
      relayVerification?.enrollmentId === approval.subjectId &&
      offer.relayEnrollmentId === approval.subjectId &&
      approval.isCurrent();
    // A scoped relay decision is valid only for its exact verified native attempt.
    // Other unrecognized approval sources use the unauthenticated floor, so a
    // future new approval kind fails closed here rather than inheriting the
    // floor's permission by omission.
    if (
      approval.kind !== 'presented-credential' &&
      approval.kind !== 'operator-passkey' &&
      !managedRelayApproval &&
      !(
        approval.kind === 'unauthenticated' &&
        approval.stationAttested === true &&
        unauthenticatedApprovalAllowed(offer)
      )
    ) {
      throw new DevicePairingError('approval_requires_operator');
    }
    if (
      offer.request.requireAccountBinding &&
      personBindingApproval?.kind !== 'account'
    )
      throw new DevicePairingError('invalid_request');
    if (offer.relayEnrollmentId && personBindingApproval?.kind !== 'account')
      throw new DevicePairingError('invalid_request');
    let principalBinding: DevicePrincipalBinding | undefined;
    if (personBindingApproval) {
      if (
        (approval.kind !== 'presented-credential' &&
          approval.kind !== 'operator-passkey' &&
          !managedRelayApproval) ||
        offer.kind !== 'device' ||
        !isPrincipalRef({
          id: personBindingApproval.principalId,
          kind: 'human',
          display: 'approver',
        })
      ) {
        throw new DevicePairingError('invalid_request');
      }
      const common = {
        approvedAt: this.#now(),
        approvalId: randomUUID(),
        approvedBy: personBindingApproval.principalId,
      };
      if (personBindingApproval.kind === 'account') {
        if (!isValidAccountCandidate(offer.request.accountCandidate))
          throw new DevicePairingError('invalid_request');
        principalBinding = {
          kind: 'account',
          ...offer.request.accountCandidate!,
          ...common,
        };
      } else {
        if (
          offer.request.source !== 'tailnet' ||
          !isValidStoredRequester(offer.request.requester)
        )
          throw new DevicePairingError('invalid_request');
        principalBinding = {
          provider: 'tailscale-serve',
          subject: offer.request.requester.login,
          ...common,
        };
      }
    }
    // A passkey may commit long after review. Check the login here, before
    // a number can be consumed, even if the reviewing page saw another answer.
    const { login, whose } =
      (this.#ownerReview && this.approvalLogin(offer.request)) ?? {};
    const bound = tailnetLoginOf(principalBinding) !== undefined;
    const answer = grant?.loginAnswer;
    if (whose !== undefined) {
      if (approval.kind === 'operator-passkey' && (answer || bound))
        throw new DevicePairingError('approval_requires_operator');
      if (
        answer &&
        (approval.kind !== 'presented-credential' ||
          (answer === 'anothers') !== bound ||
          (bound &&
            personBindingApproval?.principalId !== LOCAL_OPERATOR_PRINCIPAL_ID))
      )
        throw new DevicePairingError('approval_requires_operator');
      if (whose === 'owners' && bound)
        throw new DevicePairingError('login_is_owners');
      if (whose === 'anothers' && !bound)
        throw new DevicePairingError('login_is_anothers');
      if (whose === 'open' && !answer && !bound)
        throw new DevicePairingError('login_answer_required');
    }
    if (offer.approvalMode === 'human-match') {
      if (grant?.mayDeny !== true)
        throw new DevicePairingError('approval_requires_operator');
      if (grant.matchNumber === undefined)
        throw new DevicePairingError('match_number_required');
      if (
        typeof grant.matchNumber !== 'string' ||
        !MATCH_NUMBER_PATTERN.test(grant.matchNumber)
      )
        throw new DevicePairingError('match_number_invalid');
      const expected = offer.matchNumber;
      if (!expected || !MATCH_NUMBER_PATTERN.test(expected))
        throw new DevicePairingError('match_number_unavailable');
      if (
        !timingSafeEqual(
          Buffer.from(grant.matchNumber, 'ascii'),
          Buffer.from(expected, 'ascii'),
        )
      ) {
        offer.matchNumber = undefined;
        offer.status = 'cancelled';
        offer.request.status = 'denied';
        offer.denyReason = 'match_mismatch';
        grant.onMismatch?.(offer.request.source);
        throw new DevicePairingError('match_number_mismatch');
      }
    }
    this.#assertOfferBacked(offer);
    if (login !== undefined && whose === 'open' && answer) {
      try {
        this.#recordLogin(login, answer, 'operator');
        this.#settleOwners();
      } catch {
        throw new DevicePairingError('login_save_failed');
      }
      // Saving can cancel an offer that lost its backing.
      if (offer.status !== 'requested' || offer.expiresAt <= this.#now())
        throw new DevicePairingError('request_decided');
      this.#assertOfferBacked(offer);
    }
    const approvedBy = grant?.approvedByDevice
      ? this.#preparedBy(grant.approvedByDevice, 'approve')
      : undefined;
    offer.matchNumber = undefined;
    offer.principalBinding = principalBinding;
    if (approvedBy) offer.approvedBy = approvedBy;
    offer.scope = finalScope;
    offer.request.scope = finalScope;
    offer.status = 'confirmed';
    offer.request.status = 'confirmed';
    return {
      ...cloneRequest(offer.request),
      ...(offer.principalBinding
        ? { principalBinding: structuredClone(offer.principalBinding) }
        : {}),
    };
  }

  denyRequest(
    requestId: string,
    expectedKind?: PairedDeviceKind,
  ): DevicePairingRequest {
    const offer = [...this.#offers.values()].find(
      (candidate) => candidate.request?.requestId === requestId,
    );
    if (!offer) throw new DevicePairingError('request_not_found');
    if (expectedKind !== undefined && offer.kind !== expectedKind)
      throw new DevicePairingError('approval_requires_operator');
    this.#ensureNotExpired(offer);
    if (
      (offer.status !== 'requested' && offer.status !== 'confirmed') ||
      !offer.request
    ) {
      throw new DevicePairingError('offer_unavailable');
    }
    offer.status = 'cancelled';
    offer.matchNumber = undefined;
    offer.request.status = 'denied';
    return cloneRequest(offer.request);
  }

  exchange(input: DevicePairingExchangeInput): DevicePairingExchangeResult {
    return this.#exchange(input);
  }

  /** Trusted relay coordinator only; ordinary HTTP exchange cannot supply this reservation. */
  exchangeRelayEnrollment(
    input: DevicePairingExchangeInput & RelayEnrollmentDeviceReservation,
  ): DevicePairingExchangeResult {
    return this.#exchange(input, {
      enrollmentId: input.enrollmentId,
      deviceId: input.deviceId,
    });
  }

  #exchange(
    input: DevicePairingExchangeInput,
    relayReservation?: RelayEnrollmentDeviceReservation,
  ): DevicePairingExchangeResult {
    // #4519: no credential leaves this machine under the limit.
    if (this.#localClientsOnly && input.locality !== 'home-possession')
      throw new DevicePairingError(MANAGED_POLICY_REMOTE_CLIENTS_CODE);
    const offer = this.#offers.get(input.offerId);
    if (!offer) {
      // #2228: the joiner polls a saved request, so an offer that is not in
      // the map — a Station restart wiped the in-memory offers, it was pruned
      // after expiry elsewhere, or the id is foreign — is a definitive "no
      // longer available", not a malformed request. Exchange is the one
      // caller whose absent-offer answer means that; requestPairing's manual
      // code path keeps invalid_offer's "no open offer matches that code".
      throw new DevicePairingError('offer_unavailable');
    }
    this.#ensureNotExpired(offer);
    if (
      (offer.relayEnrollmentId !== undefined &&
        relayReservation?.enrollmentId !== offer.relayEnrollmentId) ||
      (offer.relayEnrollmentId === undefined && relayReservation !== undefined)
    )
      throw new DevicePairingError('relay_enrollment_finalize_required');
    if (
      relayReservation &&
      (!RELAY_ENROLLMENT_ID_PATTERN.test(relayReservation.enrollmentId) ||
        !CLIENT_INSTANCE_ID_PATTERN.test(relayReservation.deviceId) ||
        input.clientInstanceId !== undefined ||
        input.locality !== undefined ||
        input.mintKind !== undefined ||
        input.sessionScope !== undefined ||
        offer.scope !== PAIRING_SCOPE_ORCHESTRATION_READ ||
        this.#registry.devices.some(
          (device) => device.id === relayReservation.deviceId,
        ))
    )
      throw new DevicePairingError('invalid_request');
    if (
      (offer.request?.requestId === input.requestId ||
        offer.status === 'confirmed') &&
      !equalSecret(input.proof, offer.challenge) &&
      !equalSecret(input.proof.toUpperCase(), offer.manualCode)
    ) {
      throw new DevicePairingError('invalid_request');
    }
    if (
      offer.status === 'cancelled' &&
      offer.request?.requestId === input.requestId &&
      offer.request.status === 'denied'
    ) {
      if (input.clientInstanceId !== offer.clientInstanceId)
        throw new DevicePairingError('invalid_request');
      throw new DevicePairingError('request_denied', offer.denyReason);
    }
    if (offer.status === 'used' || offer.status === 'cancelled') {
      // Definitive: another exchange already consumed this offer, or the host
      // cancelled it without a deny (the arm above). Both are unrecoverable
      // by retrying, which is exactly why they must not share the
      // request_not_confirmed "nobody has approved yet" answer the joiner's
      // completion loop polls through (#2228 slice 4).
      throw new DevicePairingError('offer_unavailable');
    }
    if (
      offer.status !== 'confirmed' ||
      offer.request?.requestId !== input.requestId
    ) {
      throw new DevicePairingError('request_not_confirmed');
    }
    // The status/request-id guard above establishes this, but retain the
    // explicit fail-closed guard when binding it locally for all later
    // exchange decisions.
    const request = offer.request;
    if (!request) throw new DevicePairingError('request_not_confirmed');
    this.#assertOfferBacked(offer);
    if (
      offer.accountBrowserReadOnly &&
      (offer.scope !== PAIRING_SCOPE_ORCHESTRATION_READ ||
        request.scope !== PAIRING_SCOPE_ORCHESTRATION_READ ||
        (input.sessionScope !== undefined &&
          input.sessionScope !== PAIRING_SCOPE_ORCHESTRATION_READ))
    )
      throw new DevicePairingError('invalid_request');
    if (
      request.requireAccountBinding &&
      (!offer.principalBinding ||
        !('kind' in offer.principalBinding) ||
        offer.principalBinding.kind !== 'account')
    )
      throw new DevicePairingError('invalid_request');
    if (
      relayReservation &&
      (!RELAY_ENROLLMENT_ID_PATTERN.test(relayReservation.enrollmentId) ||
        !CLIENT_INSTANCE_ID_PATTERN.test(relayReservation.deviceId) ||
        input.clientInstanceId !== undefined ||
        input.locality !== undefined ||
        input.mintKind !== undefined ||
        input.sessionScope !== undefined ||
        offer.scope !== PAIRING_SCOPE_ORCHESTRATION_READ ||
        this.#registry.devices.some(
          (device) => device.id === relayReservation.deviceId,
        ))
    )
      throw new DevicePairingError('invalid_request');
    const requestProvenance = pairingProvenance(request);
    // The issued Device scope can be narrower than the approved grant, but
    // must never carry authority the offer did not grant. Ordinary exchanges
    // retain the offer scope; server-owned callers may explicitly narrow it.
    const sessionScope = this.#cappedToMaker(
      offer,
      relayReservation
        ? PAIRING_SCOPE_ORCHESTRATION_READ
        : (input.sessionScope ?? offer.scope),
    );
    if (!isPairingScopeSubset(sessionScope, offer.scope)) {
      throw new DevicePairingError('invalid_request');
    }
    if (
      input.clientInstanceId !== undefined &&
      !CLIENT_INSTANCE_ID_PATTERN.test(input.clientInstanceId)
    ) {
      throw new DevicePairingError('invalid_request');
    }
    if (input.clientInstanceId !== offer.clientInstanceId) {
      throw new DevicePairingError('invalid_request');
    }
    // #6019: a host-enrolled mint kind and its binding come together or not
    // at all, and only with the possession proof.
    const hostEnrolled = isHostEnrolledMintKind(input.mintKind);
    if (
      hostEnrolled !== (input.hostEnrollment !== undefined) ||
      (hostEnrolled &&
        (input.locality !== 'home-possession' || !input.clientInstanceId))
    ) {
      throw new DevicePairingError('invalid_request');
    }
    if (
      input.hostEnrollment &&
      input.clientInstanceId &&
      this.hostEnrollmentKeyConflict(
        input.clientInstanceId,
        input.hostEnrollment.deviceKey,
      )
    ) {
      throw new DevicePairingError('invalid_request');
    }
    const credential = randomBytes(32).toString('base64url');
    const nextRegistry = cloneRegistry(this.#registry);
    const replacement = input.clientInstanceId
      ? nextRegistry.devices.some(
          (item) =>
            item.revokedAt === null &&
            item.clientInstanceId === input.clientInstanceId &&
            isSameReplacementDomain(
              item,
              requestProvenance,
              offer.principalBinding,
            ),
        )
      : false;
    const superseded: string[] = [];
    if (input.clientInstanceId) {
      const revokedAt = this.#now();
      for (const item of nextRegistry.devices) {
        if (
          item.revokedAt === null &&
          item.clientInstanceId === input.clientInstanceId &&
          isSameReplacementDomain(
            item,
            requestProvenance,
            offer.principalBinding,
          )
        ) {
          item.revokedAt = revokedAt;
          superseded.push(item.id);
          item.revocation = {
            state: 'recorded',
            actor: 'same-client-replacement',
            reason: 'same-client-replacement',
          };
          cascadeCredentialAliasRevocation(item, revokedAt);
          item.pushSubscription = null;
        }
      }
    }
    // `requester` is recorded only when the ingress identity source proved it
    // (tailnet WhoIs today). Do not derive an identity from a self-declared
    // client name/instance id or source address: that would turn an unknown
    // caller into a plausible principal. The request layer separately bounds
    // those unclassified exchanges before parsing (archive#2001).
    if (request.source === 'tailnet') {
      const activeForRequester = nextRegistry.devices.filter(
        (item) =>
          item.revokedAt === null &&
          item.source === 'tailnet' &&
          item.requester?.provider === request.requester.provider &&
          item.requester.login === request.requester.login,
      );
      if (
        activeForRequester.length >=
        this.#maxActiveCredentialsPerVerifiedIdentity
      ) {
        // The only mutations above are on the private clone. Leaving the
        // confirmed offer usable after refusal lets a subsequent deliberate
        // revocation/re-pair retry without creating a half-replacement.
        throw new DevicePairingError('identity_credential_quota_reached');
      }
    } else {
      const activeWithoutVerifiedIdentity = nextRegistry.devices.filter(
        (item) =>
          item.revokedAt === null &&
          (item.source !== 'tailnet' || item.requester === undefined),
      );
      if (
        activeWithoutVerifiedIdentity.length >=
        this.#maxActiveCredentialsWithoutVerifiedIdentity
      ) {
        throw new DevicePairingError('unattributed_credential_quota_reached');
      }
    }
    const issuedAt = this.#now();
    const issuedName = this.#uniqueDeviceName(
      request.deviceName,
      input.clientInstanceId,
      requestProvenance,
      offer.principalBinding,
      offer.offerId,
    );
    const device: StoredDevice = {
      id: relayReservation?.deviceId ?? randomUUID(),
      name: issuedName,
      scope: sessionScope,
      kind: offer.kind,
      createdAt: issuedAt,
      activityTracking: 'tracked-since-issued',
      lastSeenFrom: null,
      usageCount: 0,
      lastActiveDay: null,
      revokedAt: null,
      revocation: { state: 'not-revoked' },
      // A host-enrolled credential is hashed under its own domain, so a
      // Station that does not know the kind can never match it.
      credentialHash: (input.hostEnrollment
        ? hostEnrolledCredentialDigest(credential)
        : digest(credential)
      ).toString('base64url'),
      issuedAt,
      ...(offer.principalBinding
        ? { principalBinding: { ...offer.principalBinding } }
        : {}),
      ...(relayReservation
        ? {
            relayEnrollmentId: relayReservation.enrollmentId,
            pendingEnrollmentId: relayReservation.enrollmentId,
          }
        : {}),
      ...(input.clientInstanceId
        ? { clientInstanceId: input.clientInstanceId }
        : {}),
      pushSubscription: null,
      // archive#1878: carry the pairing request's own provenance
      // onto the durable record instead of discarding it after the approval
      // decision — the same `source`/`requester` `confirmRequest` already
      // weighed. No clientClass field: nothing between here and the wire
      // request carries a truthful signal for the client's platform, and a
      // guessed one would be worse than an absent one.
      source: request.source,
      ...(request.source === 'tailnet'
        ? { requester: { ...request.requester } }
        : {}),
      ...(input.locality === 'home-possession'
        ? { locality: 'home-possession' as const }
        : {}),
      // Recorded only alongside a proven home-possession locality — a mint
      // kind without the possession proof would be a label with no
      // derivation behind it.
      ...(input.locality === 'home-possession' && input.mintKind
        ? { mintKind: input.mintKind }
        : {}),
      ...(input.hostEnrollment && isHostEnrolledMintKind(input.mintKind)
        ? {
            hostEnrollment: Object.freeze({
              mintKind: input.mintKind,
              pin: input.hostEnrollment.pin,
              deviceKey: input.hostEnrollment.deviceKey,
            }),
          }
        : {}),
    };
    nextRegistry.devices.push(device);
    // Persist the complete replacement before exposing it in memory: a write
    // fault therefore leaves neither an in-memory nor an on-disk half
    // supersession (old active grant revoked without its replacement).
    this.#persistRegistry(nextRegistry);
    this.#registry = nextRegistry;
    this.#dropStaleNativePush();
    offer.status = 'used';
    // The entries it replaced are removed: what they prepared ends with them.
    for (const id of superseded) this.#notifyAccessChanged(id);
    // Who approved it, for the device list and a later removal of that
    // device. Bookkeeping: the device is already issued.
    const preparedBy =
      offer.approvedBy ??
      (offer.approvalMode === 'preapproved' ? offer.madeBy : undefined);
    try {
      this.#provenance.approved(
        device.id,
        preparedBy
          ? { kind: 'device', deviceId: preparedBy.deviceId }
          : { kind: 'operator' },
      );
    } catch {
      // A failed write leaves this device's approver unknown, as for an
      // older record.
    }
    return {
      environmentId: this.#environmentId,
      device: publicDevice(device),
      credential,
      replacement: replacement ? 'superseded' : 'none',
    };
  }

  /** Activate exactly the reserved Device after the signed relay ACK commits. */
  activateRelayEnrollmentDevice(
    deviceId: string,
    enrollmentId: string,
  ): PairedDevice {
    const nextRegistry = cloneRegistry(this.#registry);
    const device = nextRegistry.devices.find((item) => item.id === deviceId);
    if (
      !device ||
      device.relayEnrollmentId !== enrollmentId ||
      device.pendingEnrollmentId !== enrollmentId ||
      device.revokedAt !== null
    )
      throw new DevicePairingError('invalid_request');
    delete device.pendingEnrollmentId;
    this.#persistRegistry(nextRegistry);
    this.#registry = nextRegistry;
    return publicDevice(device);
  }

  /** Resolve only a pending relay Device owned by this exact enrollment attempt. */
  resolvePendingRelayDevice(
    deviceId: string,
    enrollmentId: string,
  ): PendingRelayDeviceAssertion | null {
    if (
      !CLIENT_INSTANCE_ID_PATTERN.test(deviceId) ||
      !RELAY_ENROLLMENT_ID_PATTERN.test(enrollmentId)
    )
      return null;
    const device = this.#registry.devices.find(
      (candidate) => candidate.id === deviceId,
    );
    const binding = device?.principalBinding;
    if (
      device?.kind !== 'device' ||
      device.revokedAt !== null ||
      device.relayEnrollmentId !== enrollmentId ||
      device.pendingEnrollmentId !== enrollmentId ||
      device.scope !== PAIRING_SCOPE_ORCHESTRATION_READ ||
      !binding ||
      !('kind' in binding) ||
      binding.kind !== 'account'
    )
      return null;
    return Object.freeze({
      deviceId: device.id,
      enrollmentId,
      issuer: binding.issuer,
      subject: binding.subject,
      approvalId: binding.approvalId,
      approvedBy: binding.approvedBy,
      scope: Object.freeze([PAIRING_SCOPE_ORCHESTRATION_READ]),
    });
  }

  /** Resolve only an active relay Device retained by this exact committed attempt. */
  resolveActiveRelayEnrollmentDevice(
    deviceId: string,
    enrollmentId: string,
  ): PendingRelayDeviceAssertion | null {
    if (
      !CLIENT_INSTANCE_ID_PATTERN.test(deviceId) ||
      !RELAY_ENROLLMENT_ID_PATTERN.test(enrollmentId)
    )
      return null;
    const device = this.#registry.devices.find(
      (candidate) => candidate.id === deviceId,
    );
    const binding = device?.principalBinding;
    if (
      device?.kind !== 'device' ||
      device.revokedAt !== null ||
      device.relayEnrollmentId !== enrollmentId ||
      device.pendingEnrollmentId !== undefined ||
      !pairingScopeIncludes(device.scope, PAIRING_SCOPE_ORCHESTRATION_READ) ||
      !binding ||
      !('kind' in binding) ||
      binding.kind !== 'account'
    )
      return null;
    return Object.freeze({
      deviceId: device.id,
      enrollmentId,
      issuer: binding.issuer,
      subject: binding.subject,
      approvalId: binding.approvalId,
      approvedBy: binding.approvedBy,
      scope: Object.freeze([PAIRING_SCOPE_ORCHESTRATION_READ]),
    });
  }
  /** Roll back only the uncommitted Device owned by this exact enrollment. */
  discardRelayEnrollmentDevice(
    deviceId: string,
    enrollmentId: string,
  ): boolean {
    const existing = this.#registry.devices.find(
      (item) => item.id === deviceId,
    );
    if (!existing) return false;
    if (existing.relayEnrollmentId !== enrollmentId)
      throw new DevicePairingError('invalid_request');
    this.noteWhoIsHere();
    const nextRegistry = cloneRegistry(this.#registry);
    nextRegistry.devices = nextRegistry.devices.filter(
      (item) => item.id !== deviceId,
    );
    this.#persistRegistry(nextRegistry);
    this.#registry = nextRegistry;
    return true;
  }

  cancelOffer(offerId: string, expectedKind?: PairedDeviceKind): void {
    const offer = this.#offers.get(offerId);
    if (!offer) throw new DevicePairingError('invalid_offer');
    if (expectedKind !== undefined && offer.kind !== expectedKind)
      throw new DevicePairingError('approval_requires_operator');
    offer.status = 'cancelled';
    offer.matchNumber = undefined;
  }

  /** Remove a server-owned offer that must never be resumed by a caller. */
  discardOffer(offerId: string): void {
    this.#offers.delete(offerId);
  }

  /** Discard only the private offer belonging to one relay enrollment attempt. */
  discardRelayEnrollmentOffer(offerId: string, enrollmentId: string): boolean {
    const offer = this.#offers.get(offerId);
    if (!offer) return false;
    if (offer.relayEnrollmentId !== enrollmentId)
      throw new DevicePairingError('invalid_request');
    this.#offers.delete(offerId);
    return true;
  }

  /**
   * RD-2: whether a recorded principal id is the operator's: the operator, or
   * (personal Stations only) the retired per-device principal of a device
   * bound to the operator, which still owns history written before devices
   * resolved to the operator. Never read from request input.
   */
  isOperatorOwnedPrincipalId(principalId: string): boolean {
    if (principalId === LOCAL_OPERATOR_PRINCIPAL_ID) return true;
    if (!this.#ownerDeviceStanding) return false;
    if (principalId.startsWith(TAILNET_PRINCIPAL_PREFIX))
      return (
        this.whoseLogin(principalId.slice(TAILNET_PRINCIPAL_PREFIX.length)) ===
        'owners'
      );
    if (!principalId.startsWith(DEVICE_PRINCIPAL_PREFIX)) return false;
    return this.#wasOwnersDevice(
      principalId.slice(DEVICE_PRINCIPAL_PREFIX.length),
    );
  }

  /**
   * Whether nobody has said yet whose a recorded id is: a login without an
   * answer, or a device that came under one or waits for "This is my device".
   * Never a connected Station: that is not a device of anybody's here.
   */
  isOpenPrincipalId(principalId: string): boolean {
    if (principalId.startsWith(TAILNET_PRINCIPAL_PREFIX))
      return (
        this.whoseLogin(principalId.slice(TAILNET_PRINCIPAL_PREFIX.length)) ===
        'open'
      );
    if (!principalId.startsWith(DEVICE_PRINCIPAL_PREFIX)) return false;
    const id = principalId.slice(DEVICE_PRINCIPAL_PREFIX.length);
    const device = this.#registry.devices.find((item) => item.id === id);
    if (!device) return this.#deletedDeviceWhose(id) === 'open';
    if (device.kind !== 'device' || this.#provenance.isNamedAsStation(id))
      return false;
    const login = deviceLogin(device);
    return login === undefined
      ? this.#ownerConfirmation(device) === 'unconfirmed'
      : this.whoseLogin(login) === 'open';
  }

  /**
   * Whether a recorded id is somebody else's because the owner said so: a
   * login they answered that for, or a device that came under one or is tied to
   * a person. What nobody said anything about is not, nor is a connected
   * Station, and a removed device of the owner's stays theirs.
   */
  isAnothersPrincipalId(principalId: string): boolean {
    if (this.#saidAnothers(principalId)) return true;
    if (!principalId.startsWith(DEVICE_PRINCIPAL_PREFIX)) return false;
    const id = principalId.slice(DEVICE_PRINCIPAL_PREFIX.length);
    const device = this.#registry.devices.find((item) => item.id === id);
    if (!device) return this.#deletedDeviceWhose(id) === 'anothers';
    if (device.kind !== 'device' || this.#provenance.isNamedAsStation(id))
      return false;
    const login = deviceLogin(device);
    return login === undefined
      ? device.principalBinding !== undefined &&
          !this.#provenance.isRetiredOperatorDevice(id)
      : this.whoseLogin(login) === 'anothers';
  }

  /**
   * Whether a device id is another Station's connection that stands now and was
   * one from the start. One that was the operator's device first is on record as
   * such: what stands under its id is the operator's.
   */
  isStationConnection(deviceId: string): boolean {
    const device = this.#registry.devices.find(({ id }) => id === deviceId);
    return (
      device?.kind === 'delegation' &&
      device.revokedAt === null &&
      device.pendingEnrollmentId === undefined &&
      !this.#provenance.isRetiredOperatorDevice(deviceId)
    );
  }

  /** Whether an id that isn't on the list may have stood on one that was lost. */
  get deviceListLost(): boolean {
    return this.#provenance.deviceListLost;
  }

  /** The login a device came under, also once its record is deleted. */
  loginOfDevice(deviceId: string): string | undefined {
    const device = this.#registry.devices.find(({ id }) => id === deviceId);
    return device
      ? deviceLogin(device)
      : this.#ownerReview?.deletedDeviceLogin(deviceId);
  }

  #deletedDeviceWhose(deviceId: string) {
    const login = this.#ownerReview?.deletedDeviceLogin(deviceId);
    return login === undefined ? undefined : this.whoseLogin(login);
  }

  /** Whether what a device made is the operator's, also once it is removed. */
  #wasOwnersDevice(deviceId: string): boolean {
    const device = this.#registry.devices.find(({ id }) => id === deviceId);
    const login = this.loginOfDevice(deviceId);
    if (login !== undefined) {
      const whose = this.whoseLogin(login);
      if (whose !== 'open') return whose === 'owners';
      if (this.ownLogin() !== undefined) return false;
    }
    if (this.#provenance.isRetiredOperatorDevice(deviceId)) return true;
    return (
      device !== undefined &&
      device.kind === 'device' &&
      device.principalBinding === undefined &&
      device.credentialKind !== 'personal-token' &&
      this.#ownerConfirmation(device) !== 'unconfirmed' &&
      // Not known yet, and nothing goes on that would have to.
      (login === undefined || device.revokedAt === null)
    );
  }

  /**
   * RD-2: every stored id that is the operator's: the operator, each current
   * device of theirs, each removed one, and each login they answered "It's
   * mine" for. What one of them made stays the operator's
   * (`services/identity/operator-owner.ts`).
   */
  operatorOwnedPrincipalIds(): string[] {
    const ids = new Set<string>([LOCAL_OPERATOR_PRINCIPAL_ID]);
    if (!this.#ownerDeviceStanding) return [...ids];
    for (const id of [
      ...this.#registry.devices.map((device) => device.id),
      ...this.#provenance.retiredOperatorDeviceIds(),
      ...Object.keys(this.#ownerReview?.state.deletedDevices ?? {}),
    ])
      if (this.#wasOwnersDevice(id)) ids.add(`${DEVICE_PRINCIPAL_PREFIX}${id}`);
    for (const login of this.#ownerReview?.ownersLogins() ?? [])
      ids.add(`${TAILNET_PRINCIPAL_PREFIX}${login}`);
    return [...ids];
  }

  /** Personal-home conversation membership; grants and attribution stay per device. */
  canSharePersonalConversation(requesterId: string, ownerId: string): boolean {
    if (!this.isPersonalConversationMember(requesterId, false)) return false;
    return this.isPersonalConversationMember(ownerId, true);
  }

  personalConversationOwnerIds(
    requesterId: string,
  ): readonly string[] | undefined {
    if (!this.isPersonalConversationMember(requesterId, false))
      return undefined;
    const owners = new Set<string>([LOCAL_OPERATOR_PRINCIPAL_ID]);
    for (const device of this.#registry.devices) {
      if (device.kind !== 'device' || device.pendingEnrollmentId !== undefined)
        continue;
      owners.add(devicePrincipal(device).id);
      const requester = requesterPrincipal(device);
      if (requester && !this.#saidAnothers(requester.id))
        owners.add(requester.id);
    }
    // Also what is theirs without a device here any more.
    for (const id of this.operatorOwnedPrincipalIds()) owners.add(id);
    if (!this.anothersLoginRemoved())
      for (const login of this.openLogins())
        owners.add(`${TAILNET_PRINCIPAL_PREFIX}${login}`);
    return [...owners];
  }

  /**
   * The operator's personal conversation account (RD-2). A reader is the
   * operator, or the retired device principal of an active device bound to
   * the operator (history written before devices resolved to the operator).
   * A person, including one bound to a device or one who requested a
   * pairing, is never a reader: they read their own conversations, and the
   * operator's only through a Project they were added to. Owners whose
   * history the operator reads stay every position this Station recorded,
   * because the operator passes every check.
   */
  private isPersonalConversationMember(
    principalId: string,
    historicalOwner: boolean,
  ): boolean {
    if (principalId === LOCAL_OPERATOR_PRINCIPAL_ID) return true;
    // What a login the owner said is somebody else's started is that
    // person's, whether a device under it is here, was removed or never was.
    if (historicalOwner && this.#saidAnothers(principalId)) return false;
    const known = this.#registry.devices.some((device) => {
      if (
        device.kind !== 'device' ||
        device.pendingEnrollmentId !== undefined ||
        (!historicalOwner &&
          (device.revokedAt !== null ||
            device.principalBinding !== undefined ||
            device.credentialKind === 'personal-token' ||
            this.#ownerConfirmation(device) === 'unconfirmed' ||
            !pairingScopeIncludes(
              device.scope,
              PAIRING_SCOPE_ORCHESTRATION_READ,
            )))
      )
        return false;
      return historicalOwner
        ? devicePrincipal(device).id === principalId ||
            requesterPrincipal(device)?.id === principalId
        : devicePrincipal(device).id === principalId;
    });
    if (known || !historicalOwner) return known;
    // A device of theirs that has been deleted.
    if (principalId.startsWith(DEVICE_PRINCIPAL_PREFIX))
      return this.isOperatorOwnedPrincipalId(principalId);
    // A login that nobody here has a device for (any more): the owner reads
    // what is theirs, and what they are asked about. Not once they took out the
    // name of somebody else: this may be that login, and nobody can say so.
    if (!principalId.startsWith(TAILNET_PRINCIPAL_PREFIX)) return false;
    const login = principalId
      .slice(TAILNET_PRINCIPAL_PREFIX.length)
      .toLowerCase();
    const whose = this.whoseLogin(login);
    return (
      whose === 'owners' ||
      (whose === 'open' &&
        !this.anothersLoginRemoved() &&
        this.loginsHere().includes(login))
    );
  }

  /** Whether a stored id is a login the owner said is somebody else's. */
  #saidAnothers(principalId: string): boolean {
    return (
      principalId.startsWith(TAILNET_PRINCIPAL_PREFIX) &&
      this.whoseLogin(
        principalId.slice(TAILNET_PRINCIPAL_PREFIX.length).toLowerCase(),
      ) === 'anothers'
    );
  }

  listDevices(): PairedDevice[] {
    return this.#registry.devices
      .filter((device) => device.pendingEnrollmentId === undefined)
      .map((device) => {
        const listed = this.#withOwnerConfirmation(
          device,
          publicDevice(device),
        );
        // #4519: an unrevoked device the limit keeps out says so; its
        // revocation state stays what it is.
        return device.revokedAt === null && this.#signedOutByPolicy(device)
          ? {
              ...listed,
              suspended: {
                by: 'managed-policy' as const,
                organization: this.#managedOrganization,
              },
            }
          : listed;
      });
  }

  /**
   * #4519: how many unrevoked credentials `localClientsOnly` keeps from
   * authenticating: paired devices (pending relay ones included), their
   * live relay aliases, and personal access tokens. Zero without the limit.
   */
  managedSuspensionInventory(): ManagedSuspensionInventory {
    if (!this.#localClientsOnly)
      return { devices: 0, relayAliases: 0, personalTokens: 0 };
    const now = this.#now();
    let devices = 0;
    let relayAliases = 0;
    for (const device of this.#registry.devices) {
      if (device.revokedAt !== null) continue;
      if (this.#signedOutByPolicy(device)) devices += 1;
      for (const alias of device.credentialAliases ?? [])
        if (alias.revokedAt === null && alias.expiresAt > now)
          relayAliases += 1;
    }
    // `list()` holds only active (unrevoked, unexpired) tokens.
    const personalTokens = this.#tokens.list().length;
    return { devices, relayAliases, personalTokens };
  }

  /**
   * #1796: whether paired device `deviceId` is live (not revoked, not pending)
   * and still holds `scope`. Read at every turn start and respawn for a
   * session whose `host` stamp that device granted.
   */
  deviceHoldsScope(deviceId: string, scope: PairingScope): boolean {
    const device = this.#registry.devices.find((item) => item.id === deviceId);
    return (
      device?.revokedAt === null &&
      device.pendingEnrollmentId === undefined &&
      pairingScopeIncludes(this.#capScope(publicDevice(device)), scope)
    );
  }

  /**
   * Whether `deviceId` may give a chat full access now, as
   * `mayGrantFullAccess` answers for its request: a sign-in on Station's own
   * computer as the operator there, one of the owner's own devices by its
   * standing, any other by `approval:full-access`. What takes a choice back
   * and what each later turn asks read this one answer.
   *
   * Never a connected Station, whatever its record holds: only the owner's
   * "Mine" could allow that, and nothing here can say it yet.
   */
  deviceMayGiveFullAccess(deviceId: string): boolean {
    const present = this.#registry.devices.find(
      (item) => item.id === deviceId && item.revokedAt === null,
    );
    return (
      present !== undefined &&
      present.kind === 'device' &&
      this.#ownerConfirmation(present) !== 'unconfirmed' &&
      !this.#provenance.isNamedAsStation(present.id) &&
      (present.locality === 'home-possession' ||
        this.deviceHasOwnerStanding(present.id) ||
        this.deviceHoldsScope(present.id, PAIRING_SCOPE_APPROVAL_FULL_ACCESS))
    );
  }

  /**
   * #3568: whether the credential with id `credentialId` is still live and
   * still holds `scope` after its person's group cap (#3557), whatever kind
   * it is: a paired device (not revoked, not pending enrolment) or a personal
   * access token (not revoked, not expired). Either kind tied to an account
   * also needs that account current (#3586): it exists, is enabled, and was
   * not signed out everywhere at or after `since` (the action's own time;
   * for a token, never earlier than its making). A live request from such a
   * device needs a signed-in account session; this is the part of that
   * check that can be asked later. The one by-id lookup for an action
   * recorded earlier and performed later, so revoking or narrowing either
   * kind stops it. A device is judged by its own grant, not an alias's: an
   * id names the device, not the credential used.
   */
  credentialHoldsScope(
    credentialId: string,
    scope: PairingScope,
    since?: number,
  ): boolean {
    return this.credentialScopeAccess(credentialId, scope, since) === true;
  }

  /** A queued action can wait for a token's maker to be confirmed (null). */
  credentialScopeAccess(
    credentialId: string,
    scope: PairingScope,
    since?: number,
  ): boolean | null {
    const device = this.#registry.devices.find(
      (item) => item.id === credentialId,
    );
    if (device)
      return (
        device.revokedAt === null &&
        device.pendingEnrollmentId === undefined &&
        (device.principalBinding === undefined ||
          this.#accountStandingCurrent(device.principalBinding, since)) &&
        pairingScopeIncludes(this.#capScope(publicDevice(device)), scope)
      );
    const token = this.#tokens
      .list()
      .find(
        (candidate) =>
          candidate.id === credentialId &&
          this.#accountStandingCurrent(
            candidate.binding,
            Math.max(candidate.createdAt, since ?? candidate.createdAt),
          ),
      );
    if (!token) return false;
    const access = this.#tokenAccess(token);
    if ('waiting' in access)
      return access.waiting === 'ended' || access.waiting === 'maker-narrowed'
        ? false
        : null;
    return pairingScopeIncludes(
      this.#capScope(personalTokenDevice({ ...token, scope: access.scope })),
      scope,
    );
  }

  /**
   * #3557: the scope `candidate` may actually use: its granted scope (an
   * alias's own), capped by its person's Station group. `undefined` for an
   * invalid or revoked credential. Device lists and every authorization
   * read this, never the raw stored scope.
   */
  effectiveScope(candidate: string): string | undefined {
    const device = this.identifyDevice(candidate);
    return device ? this.#capScope(device) : undefined;
  }

  /** Current, explicit device administration; never an agent or personal token. */
  deviceAccessAdministrator(candidate: string): PairedDevice | null {
    const device = this.identifyDevice(candidate);
    return device?.kind === 'device' &&
      device.credentialKind !== 'personal-token' &&
      // RD-2 migration: an unconfirmed legacy device administers nothing
      // until the operator confirms it is theirs.
      device.ownerConfirmation !== 'unconfirmed' &&
      (pairingScopeIncludes(
        this.#capScope(device),
        PAIRING_SCOPE_ACCESS_DEVICES,
      ) ||
        this.credentialMayManagePairing(candidate))
      ? device
      : null;
  }

  /** A private reference for a server-owned request. This grants no compute. */
  captureSharedTaskDevice(
    credential: string,
    deviceId: string,
    session: SharedTaskAccount,
  ) {
    if (!BASE64URL_32_PATTERN.test(credential)) return undefined;
    const match = this.#findActiveCredential(this.#registry, credential);
    if (!match || match.alias || match.device.id !== deviceId) return undefined;
    const device = match.device;
    const approval = this.#sharedTaskApproval(device, session);
    if (!approval) return undefined;
    // Ordinary pairing never needs this field. Allocate it on first use,
    // and persist before returning any reference to it.
    let grantId = device.sharedTaskGrantId;
    if (!grantId) {
      const next = cloneRegistry(this.#registry);
      grantId = randomUUID();
      next.devices.find((item) => item.id === deviceId)!.sharedTaskGrantId =
        grantId;
      this.#persistRegistry(next);
      this.#registry = next;
    }
    return Object.freeze({
      environmentId: this.#environmentId,
      deviceId,
      approvalId: approval.approvalId,
      approvedAt: approval.approvedAt,
      grantId,
    });
  }

  /** Recheck only an original, server-held reference. Never allocate on recovery. */
  sharedTaskDeviceCurrent(
    reference: NonNullable<
      ReturnType<DevicePairingService['captureSharedTaskDevice']>
    >,
    session: SharedTaskAccount,
  ): boolean {
    const device = this.#registry.devices.find(
      (item) => item.id === reference.deviceId,
    );
    if (
      !device ||
      this.#environmentId !== reference.environmentId ||
      !device.sharedTaskGrantId ||
      device.sharedTaskGrantId !== reference.grantId
    )
      return false;
    const approval = this.#sharedTaskApproval(device, session);
    return (
      !!approval &&
      approval.approvalId === reference.approvalId &&
      approval.approvedAt === reference.approvedAt
    );
  }

  #sharedTaskApproval(device: StoredDevice, session: SharedTaskAccount) {
    const binding = device.principalBinding;
    const since = Date.parse(session.authenticatedAt);
    if (
      device.kind !== 'device' ||
      device.revokedAt !== null ||
      device.locality !== undefined ||
      device.relayEnrollmentId !== undefined ||
      this.#isPendingRelayDevice(device) ||
      this.#signedOutByPolicy(device) ||
      !binding ||
      !('kind' in binding) ||
      binding.kind !== 'account' ||
      principalForDeviceBinding(binding).id !== session.principalId ||
      !Number.isFinite(since) ||
      !this.#accountStandingCurrent(binding, since) ||
      !holdsSharedTaskScopes(device.scope) ||
      !holdsSharedTaskScopes(this.#capScope(publicDevice(device)))
    )
      return undefined;
    return binding;
  }

  /** #3557: a live device's effective scope, by id (device lists). */
  effectiveScopeOfDevice(deviceId: string): string | undefined {
    const device = this.#registry.devices.find((item) => item.id === deviceId);
    return device?.revokedAt === null
      ? this.#capScope(publicDevice(device))
      : undefined;
  }

  /** Private current incarnation for an explicitly promoted home-control grant. */
  homeControlGrantRevision(deviceId: string): number | undefined {
    const device = this.#registry.devices.find((item) => item.id === deviceId);
    return device?.revokedAt === null &&
      device.pendingEnrollmentId === undefined &&
      pairingScopeIncludes(device.scope, PAIRING_SCOPE_HOME_CONTROL) &&
      typeof device.homeControlGrantRevision === 'number'
      ? device.homeControlGrantRevision
      : undefined;
  }

  /**
   * Every principal this instance has a PAIRING RECORD of (#2067).
   *
   * The trusted device registry is the only durable list of who has been
   * admitted to this Station — there is no member table
   * (`docs/design/principals.md` §1), so an operator UI that needs "the people
   * this instance knows" reads this rather than inventing a directory. What it
   * reports is exactly what was recorded: one entry per paired device, plus
   * the requesting person where the pairing approval captured one. The
   * operator is deliberately NOT here: it is not a pairing record, and its
   * caller adds it from the one id `principal-resolver` owns.
   *
   * A REVOKED device stays listed and carries `revoked`. Its grants survive
   * revocation of one position, and an operator reviewing grants has to see
   * them in order to remove them.
   *
   * This is not a membership model and confers nothing. It answers "who could
   * a grant name", never "who may do what". Ids only: a display string is
   * cosmetic and `display` must never key a store
   * (`packages/contracts/src/principal.ts`).
   */
  listKnownPrincipals(): { id: string; display: string; revoked: boolean }[] {
    const known = new Map<
      string,
      { id: string; display: string; revoked: boolean }
    >();
    for (const device of this.#registry.devices) {
      if (device.kind !== 'device' || device.pendingEnrollmentId !== undefined)
        continue;
      const revoked = device.revokedAt !== null;
      for (const principal of [
        devicePrincipal(device),
        requesterPrincipal(device),
      ]) {
        if (!principal) continue;
        const existing = known.get(principal.id);
        // A person who paired two devices, one of them revoked, is not
        // revoked: the flag describes that principal's standing across every
        // position naming it, so an active position clears it.
        if (existing) existing.revoked = existing.revoked && revoked;
        else
          known.set(principal.id, {
            id: principal.id,
            display: principal.display,
            revoked,
          });
      }
    }
    return [...known.values()];
  }

  /** Stable environment identifier for an already-authenticated UI session. */
  environmentId(): string {
    return this.#environmentId;
  }

  /** An owner's browser may administer personal devices only. */
  mayRevokeDelegation(approval: DeviceAccessApproval): boolean {
    return (
      approval.kind === 'presented-credential' ||
      approval.kind === 'operator-passkey' ||
      (approval.kind === 'device-access' &&
        this.deviceAccessAdministrator(approval.credential) !== null &&
        !this.credentialMayManagePairing(approval.credential))
    );
  }

  revokeDevice(deviceId: string, actor: DeviceRevocationActor): PairedDevice {
    if (
      actor !== 'operator-credential' &&
      actor !== 'operator-passkey' &&
      !this.deviceAccessAdministrator(actor.credential)
    )
      throw new DevicePairingError('approval_requires_operator');
    const nextRegistry = cloneRegistry(this.#registry);
    const device = nextRegistry.devices.find((item) => item.id === deviceId);
    if (!device) throw new DevicePairingError('device_not_found');
    if (
      actor !== 'operator-credential' &&
      actor !== 'operator-passkey' &&
      device.kind !== 'device' &&
      !this.mayRevokeDelegation(actor)
    )
      throw new DevicePairingError('approval_requires_operator');
    if (device.pendingEnrollmentId !== undefined)
      throw new DevicePairingError('device_not_found');
    if (device.revokedAt === null) {
      const revokedAt = this.#now();
      device.revokedAt = revokedAt;
      cascadeCredentialAliasRevocation(device, revokedAt);
      device.revocation = {
        state: 'recorded',
        actor: typeof actor === 'string' ? actor : 'device-access',
        reason: 'owner-request',
      };
      // Revocation explicitly severs push, not just credential lookup — a
      // subscription must never survive its device record.
      device.pushSubscription = null;
      this.#persistRegistry(nextRegistry);
      this.#registry = nextRegistry;
      this.#dropStaleNativePush();
      // What it prepared and nobody used yet stops working with it, and
      // whoever follows device access hears of it.
      this.#notifyAccessChanged(deviceId);
    }
    return publicDevice(device);
  }

  /**
   * Mints a short-lived bearer alias for the same already-approved Device.
   * The alias is intentionally limited to orchestration:read, even when its
   * parent Device carries broader or host-local authority.
   *
   * A route must not deliver this credential to a browser until runtime
   * admission also requires the exact account continuation and proof bound to
   * this Device and alias; the read scope alone is not the relay contract.
   */
  issueRelayCredentialAlias(
    parentCredential: string,
    expectedDeviceId: string,
    ttlMs = MAX_RELAY_CREDENTIAL_ALIAS_TTL_MS,
    requestedAliasId: string = randomUUID(),
  ): RelayCredentialAliasIssue {
    if (
      !BASE64URL_32_PATTERN.test(parentCredential) ||
      !CLIENT_INSTANCE_ID_PATTERN.test(expectedDeviceId) ||
      !CLIENT_INSTANCE_ID_PATTERN.test(requestedAliasId) ||
      !Number.isSafeInteger(ttlMs) ||
      ttlMs < 1 ||
      ttlMs > MAX_RELAY_CREDENTIAL_ALIAS_TTL_MS
    )
      throw new DevicePairingError('invalid_request');
    const parent = this.#findActiveCredential(this.#registry, parentCredential);
    if (
      !parent ||
      parent.alias ||
      parent.device.id !== expectedDeviceId ||
      parent.device.revokedAt !== null ||
      this.#isPendingRelayDevice(parent.device) ||
      // #6019: a host-enrolled device has no second credential. An alias is
      // an ordinary bearer, which the plain listener would accept.
      parent.device.hostEnrollment !== undefined
    )
      throw new DevicePairingError('invalid_request');
    if (
      !isPairingScopeSubset(
        PAIRING_SCOPE_ORCHESTRATION_READ,
        parent.device.scope,
      )
    )
      throw new DevicePairingError('invalid_scope');

    const now = this.#now();
    if (!Number.isSafeInteger(now) || !Number.isSafeInteger(now + ttlMs))
      throw new DevicePairingError('invalid_request');
    const nextRegistry = cloneRegistry(this.#registry);
    const device = nextRegistry.devices.find(
      (item) => item.id === expectedDeviceId,
    );
    if (
      !device ||
      device.revokedAt !== null ||
      this.#isPendingRelayDevice(device)
    )
      throw new DevicePairingError('invalid_request');
    const activeAliases = (device.credentialAliases ?? []).filter(
      (alias) =>
        alias.revokedAt === null &&
        alias.expiresAt > now &&
        isPairingScopeSubset(alias.scope, device.scope),
    );
    if (activeAliases.length >= MAX_RELAY_CREDENTIAL_ALIASES_PER_DEVICE)
      throw new DevicePairingError('invalid_request');

    const credential = randomBytes(32).toString('base64url');
    const credentialHash = digest(credential).toString('base64url');
    if (
      nextRegistry.devices.some(
        (candidate) =>
          candidate.credentialHash === credentialHash ||
          candidate.credentialAliases?.some(
            (alias) => alias.credentialHash === credentialHash,
          ),
      )
    )
      throw new DevicePairingError('invalid_request');
    if (
      nextRegistry.devices.some((candidate) =>
        candidate.credentialAliases?.some(
          (alias) => alias.id === requestedAliasId,
        ),
      )
    )
      throw new DevicePairingError('invalid_request');
    const aliasId = requestedAliasId;
    const expiresAt = now + ttlMs;
    device.credentialAliases = [
      ...activeAliases,
      {
        id: aliasId,
        credentialHash,
        scope: PAIRING_SCOPE_ORCHESTRATION_READ,
        issuedAt: now,
        expiresAt,
        revokedAt: null,
      },
    ];
    this.#persistRegistry(nextRegistry);
    this.#registry = nextRegistry;
    return {
      aliasId,
      credential,
      deviceId: expectedDeviceId,
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
      expiresAt,
    };
  }

  /** Revokes one alias while preserving its parent Device and other aliases. */
  revokeRelayCredentialAlias(deviceId: string, aliasId: string): boolean {
    if (
      !CLIENT_INSTANCE_ID_PATTERN.test(deviceId) ||
      !CLIENT_INSTANCE_ID_PATTERN.test(aliasId)
    )
      throw new DevicePairingError('invalid_request');
    const current = this.#registry.devices.find(
      (device) => device.id === deviceId,
    );
    const currentAlias = current?.credentialAliases?.find(
      (alias) => alias.id === aliasId,
    );
    if (
      !current ||
      current.revokedAt !== null ||
      !currentAlias ||
      currentAlias.revokedAt !== null
    )
      return false;
    const nextRegistry = cloneRegistry(this.#registry);
    const device = nextRegistry.devices.find((item) => item.id === deviceId)!;
    const alias = device.credentialAliases!.find(
      (item) => item.id === aliasId,
    )!;
    alias.revokedAt = this.#now();
    this.#persistRegistry(nextRegistry);
    this.#registry = nextRegistry;
    return true;
  }

  /**
   * Removes only a revoked tombstone. The active-credential path is
   * deliberately separate: deleting a live row must never become a hidden
   * alternative to explicit revocation.
   */
  removeRevokedDevice(
    deviceId: string,
    actor: DeviceRevocationActor,
  ): PairedDevice {
    if (
      actor !== 'operator-credential' &&
      actor !== 'operator-passkey' &&
      !this.deviceAccessAdministrator(actor.credential)
    ) {
      throw new DevicePairingError('approval_requires_operator');
    }
    const device = this.#registry.devices.find((item) => item.id === deviceId);
    if (!device) throw new DevicePairingError('device_not_found');
    if (
      actor !== 'operator-credential' &&
      actor !== 'operator-passkey' &&
      device.kind !== 'device' &&
      !this.mayRevokeDelegation(actor)
    )
      throw new DevicePairingError('approval_requires_operator');
    if (device.pendingEnrollmentId !== undefined)
      throw new DevicePairingError('device_not_found');
    if (device.revokedAt === null)
      throw new DevicePairingError('device_active');
    this.noteWhoIsHere();
    const login = deviceLogin(device);
    if (device.kind === 'device') {
      const wasOwners = this.#wasOwnersDevice(device.id);
      if (wasOwners) this.#provenance.retireOperatorDevice(device.id);
      // A replacement is automatic. Only a manual refusal needs the id
      // once there is no record, login or account to answer for it.
      this.#ownerReview?.rememberRemovedDevice(
        device.id,
        !wasOwners &&
          device.principalBinding === undefined &&
          login === undefined &&
          device.revocation.state === 'recorded' &&
          device.revocation.reason === 'owner-request',
        login,
      );
    } else if (login !== undefined)
      // It may have been a device under that login before it was a Station.
      this.#ownerReview?.rememberRemovedDevice(device.id, false, login);
    // With its record goes what says that it was removed; what it made ended
    // with it.
    this.#provenance.endMakerGeneration(device.id);
    const nextRegistry: DeviceRegistry = {
      ...this.#registry,
      devices: this.#registry.devices.filter((item) => item.id !== deviceId),
    };
    this.#persistRegistry(nextRegistry);
    this.#registry = nextRegistry;
    return publicDevice(device);
  }

  /**
   * Grants or removes {@link PAIRING_SCOPE_ACCESS_APPROVE} on an
   * ALREADY-PAIRED device (archive#1887).
   *
   * This is the sole grant path for that token — it is in no preset and never
   * in the default grant. Elevation at pairing time would grant approval
   * authority to the least-known party at the moment it is least known, which
   * is the conversion archive#1490 analysed; promotion is a separate,
   * deliberate act against a device the operator has already accepted.
   *
   * **The authority check lives here, not at the route.** Runtime
   * authentication rejects bare loopback and SSH callers before
   * `/api/pairing/**`; this service remains the defense in depth for internal
   * callers. `unauthenticated` is refused with **no** off-box
   * exception: unlike approving a request, promotion carries no "the subject
   * is provably elsewhere" mitigating fact.
   *
   * Revoked devices cannot be promoted — a revoked record is a tombstone, and
   * re-granting authority on one would resurrect it without a fresh pairing.
   */
  /**
   * Sets a paired device's scope (archive#3816).
   *
   * A device's access level was fixed at pairing time: the only mutation was
   * revoking the whole device, so narrowing a phone from Standard to
   * Read-only meant unpairing it and starting over — which pushes people to
   * grant MORE than they need at pairing time, because the alternative is
   * losing the device's identity and history. It also left
   * `operator-promotion` — a grant path the contracts declare for
   * `access:approve` and `consent:decide` — with no mechanism at all.
   *
   * What it refuses, and why:
   *  - a revoked device: its scope is not a live question.
   *  - an unknown token: the vocabulary is closed.
   *  - a token whose ONLY declared grant path is `default-grant`
   *    (`access:manage`): that population is inherited by migrated,
   *    scope-omitting, and continuity-flow credentials and is permanently
   *    ambiguous. Granting it deliberately here would widen exactly the set
   *    the contracts warn must not grow — a promotion path for it was never
   *    intended to exist, so this refuses rather than quietly offering one.
   *
   * An access:devices approval rechecks its credential and group ceiling.
   * Only the operator may grant or remove access:devices itself.
   * The scope is re-serialised through the vocabulary order so the stored
   * string stays canonical rather than recording the caller's spelling.
   */
  setDeviceScope(
    deviceId: string,
    scope: readonly PairingScope[],
    approval: DeviceAccessApproval,
    /**
     * The scope the caller believes the device currently has (archive#3816
     * review). A scope edit submits a COMPLETE replacement, so without this
     * two operators racing silently overwrite each other's security
     * decisions: B opens an editor showing `consent:decide`, A removes it,
     * B adds something unrelated and applies — re-granting what A just took
     * away, with no signal to either of them. Optional so existing callers
     * are unaffected; supplied, it makes the write conditional.
     */
    expectedScope?: string,
  ): PairedDevice {
    this.validateDeviceScope(deviceId, scope, approval, expectedScope);
    const nextRegistry = cloneRegistry(this.#registry);
    const device = nextRegistry.devices.find((item) => item.id === deviceId)!;
    const next = PAIRING_SCOPES.filter((token) => scope.includes(token));
    const canonical = next.join(' ');
    if (device.scope === canonical) return publicDevice(device);
    const hadHomeControl = pairingScopeIncludes(
      device.scope,
      PAIRING_SCOPE_HOME_CONTROL,
    );
    const hasHomeControl = next.includes(PAIRING_SCOPE_HOME_CONTROL);
    if (hadHomeControl !== hasHomeControl) {
      const revision = device.homeControlGrantRevision ?? 0;
      device.homeControlGrantRevision = revision + 1;
    }
    if (!holdsSharedTaskScopes(canonical)) delete device.sharedTaskGrantId;
    const widened = next.some(
      (token) => !pairingScopeIncludes(device.scope, token),
    );
    device.scope = canonical;
    narrowCredentialAliasesToParent(device, this.#now());
    // Persisted before it is exposed in memory, for the same reason the
    // approval-authority setter does it: a write fault must not leave a
    // device narrowed in this process and wide open on disk, where a restart
    // silently restores what the operator just took away.
    this.#persistRegistry(nextRegistry);
    this.#registry = nextRegistry;
    // A paired device that widened it is named in the device list.
    const widener =
      widened && approval.kind === 'device-access'
        ? this.identifyDevice(approval.credential)?.id
        : undefined;
    if (widener) {
      try {
        this.#provenance.widened(deviceId, widener);
      } catch {
        // Bookkeeping only; the change is committed.
      }
    }
    this.#notifyAccessChanged(deviceId);
    return publicDevice(device);
  }

  /** Who approved a device, and which paired devices widened it since. */
  deviceProvenance(deviceId: string): DeviceProvenanceRecord {
    return this.#provenance.record(deviceId);
  }

  /**
   * What a device prepared that stays after it is removed: the devices it
   * approved or widened, and the Autopilot and delegation grants it made.
   */
  preparedByDevice(deviceId: string): {
    devices: string[];
    grants: { kind: GrantMaker['kind']; id: string }[];
  } {
    return {
      devices: this.#provenance.preparedBy(deviceId),
      grants: this.#provenance.grantsMadeBy(deviceId),
    };
  }

  /** Records that a paired device made an Autopilot or delegation grant. */
  recordGrantMaker(grantId: string, maker: GrantMaker): void {
    this.#provenance.grantMade(grantId, maker);
  }

  /** The paired device that made a grant, when one did. */
  grantMaker(grantId: string): GrantMaker | undefined {
    return this.#provenance.grantMaker(grantId);
  }

  /** Preflight the same grant policy before opening a passkey review. */
  validateDeviceScope(
    deviceId: string,
    scope: readonly PairingScope[],
    approval: DeviceAccessApproval,
    expectedScope?: string,
  ): void {
    if (
      approval.kind !== 'presented-credential' &&
      approval.kind !== 'local-grant' &&
      approval.kind !== 'operator-passkey' &&
      !(
        approval.kind === 'device-access' &&
        this.deviceAccessAdministrator(approval.credential)
      )
    ) {
      throw new DevicePairingError('approval_requires_operator');
    }
    const device = this.#registry.devices.find((item) => item.id === deviceId);
    for (const token of scope) {
      if (!PAIRING_SCOPES.includes(token)) {
        throw new DevicePairingError('invalid_scope');
      }
      const paths = PAIRING_SCOPE_GRANT_PATHS[token] ?? [];
      // A token only the frozen default grant carries is never added. A device
      // that already holds it may keep it, so an edit of its base level does
      // not silently strip an authority the editor never showed (a host-issued
      // browser loses its standing with it).
      if (
        paths.length === 1 &&
        paths[0] === 'default-grant' &&
        !(device && pairingScopeIncludes(device.scope, token))
      ) {
        throw new DevicePairingError('scope_not_grantable');
      }
    }
    if (!device) throw new DevicePairingError('device_not_found');
    // RD-2 (E-21): a device bound to the operator is the operator's own. An
    // administrator acting for a person may not change what it can carry,
    // which could otherwise give it owner standing.
    if (
      approval.kind === 'device-access' &&
      this.identifyDevice(approval.credential)?.principalBinding !==
        undefined &&
      device.kind === 'device' &&
      device.principalBinding === undefined
    )
      throw new DevicePairingError('approval_requires_operator');
    // RD-1: the operator's narrower-paired device may not give a device of
    // the operator's owner standing (a host shell and orchestration), more
    // than it holds itself. Personal Stations only: owner standing exists
    // nowhere else.
    if (
      approval.kind === 'device-access' &&
      device.kind === 'device' &&
      device.principalBinding === undefined &&
      this.scopeGivesOwnerStanding(scope.join(' ')) &&
      !this.credentialHasOwnerStanding(approval.credential) &&
      this.credentialLocality(approval.credential) !== 'home-possession'
    )
      throw new DevicePairingError('approval_requires_operator');
    if (
      approval.kind === 'device-access' &&
      this.credentialMayManagePairing(approval.credential) &&
      device.kind !== 'device'
    )
      throw new DevicePairingError('approval_requires_operator');
    if (
      approval.kind === 'device-access' &&
      this.credentialMayManagePairing(approval.credential) &&
      scope.some(
        (token) =>
          isProtectedPairingPromotionScope(token) &&
          !pairingScopeIncludes(device.scope, token),
      )
    )
      throw new DevicePairingError('approval_requires_operator');
    if (device.pendingEnrollmentId !== undefined)
      throw new DevicePairingError('device_not_found');
    if (device.revokedAt !== null) {
      throw new DevicePairingError('device_revoked');
    }
    if (
      scope.includes(PAIRING_SCOPE_ACCESS_DEVICES) &&
      device.kind !== 'device'
    )
      throw new DevicePairingError('scope_not_grantable');
    if (
      approval.kind === 'device-access' &&
      pairingScopeIncludes(device.scope, PAIRING_SCOPE_ACCESS_DEVICES) !==
        scope.includes(PAIRING_SCOPE_ACCESS_DEVICES)
    ) {
      throw new DevicePairingError('approval_requires_operator');
    }
    if (expectedScope !== undefined && device.scope !== expectedScope) {
      throw new DevicePairingError('scope_changed');
    }
    const next = PAIRING_SCOPES.filter((token) => scope.includes(token));
    if (next.length === 0) throw new DevicePairingError('invalid_scope');
    if (
      pairingScopeIncludes(device.scope, PAIRING_SCOPE_HOME_CONTROL) !==
        next.includes(PAIRING_SCOPE_HOME_CONTROL) &&
      (device.homeControlGrantRevision ?? 0) >= Number.MAX_SAFE_INTEGER - 1
    )
      throw new DevicePairingError('scope_not_grantable');
  }

  setDeviceApprovalAuthority(
    deviceId: string,
    granted: boolean,
    approval: PairingApproval,
  ): PairedDevice {
    if (
      approval.kind !== 'presented-credential' &&
      approval.kind !== 'local-grant'
    ) {
      throw new DevicePairingError('approval_requires_operator');
    }
    const nextRegistry = cloneRegistry(this.#registry);
    const device = nextRegistry.devices.find((item) => item.id === deviceId);
    if (!device) throw new DevicePairingError('device_not_found');
    if (device.pendingEnrollmentId !== undefined)
      throw new DevicePairingError('device_not_found');
    if (device.revokedAt !== null) {
      throw new DevicePairingError('device_revoked');
    }
    const current = parsePairingScope(device.scope) ?? [];
    const hasToken = current.includes(PAIRING_SCOPE_ACCESS_APPROVE);
    if (hasToken === granted) return publicDevice(device);
    const next = granted
      ? [...current, PAIRING_SCOPE_ACCESS_APPROVE]
      : current.filter((scope) => scope !== PAIRING_SCOPE_ACCESS_APPROVE);
    // Re-serialised through the vocabulary order so the stored string stays
    // canonical rather than accumulating append order.
    device.scope = PAIRING_SCOPES.filter((scope) => next.includes(scope)).join(
      ' ',
    );
    narrowCredentialAliasesToParent(device, this.#now());
    // Persist the authority change before exposing it in memory (archive#3324): a
    // write fault must not leave approval authority granted in this process
    // and absent on disk, where a restart would silently withdraw it.
    this.#persistRegistry(nextRegistry);
    this.#registry = nextRegistry;
    this.#notifyAccessChanged(deviceId);
    return publicDevice(device);
  }

  /**
   * True when this credential belongs to a live device carrying
   * {@link PAIRING_SCOPE_ACCESS_APPROVE} (archive#1887). Consulted by
   * `authorizeCredential` to admit exactly the three pending-request leaves,
   * and nothing else in the `/api/pairing` family.
   */
  credentialMayApprovePairing(candidate: string): boolean {
    const scope = this.effectiveScope(candidate);
    if (scope === undefined) return false;
    return (parsePairingScope(scope) ?? []).includes(
      PAIRING_SCOPE_ACCESS_APPROVE,
    );
  }

  /**
   * Sets (replaces) the Web Push subscription on a paired device. Callers
   * must resolve the caller's own device via {@link identifyDevice} first —
   * this method trusts the deviceId it is given.
   */
  setPushSubscription(
    deviceId: string,
    subscription: WebPushSubscription,
  ): PairedDevice {
    const nextRegistry = cloneRegistry(this.#registry);
    const device = nextRegistry.devices.find((item) => item.id === deviceId);
    if (!device) throw new DevicePairingError('device_not_found');
    if (
      device.pendingEnrollmentId !== undefined ||
      device.revokedAt !== null ||
      this.#signedOutByPolicy(device)
    )
      throw new DevicePairingError('device_not_found');
    device.pushSubscription = {
      endpoint: subscription.endpoint,
      ...(subscription.expirationTime !== undefined
        ? { expirationTime: subscription.expirationTime }
        : {}),
      keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth },
    };
    this.#persistRegistry(nextRegistry);
    this.#registry = nextRegistry;
    this.#pushSubscriptionGenerations.set(deviceId, Symbol());
    return publicDevice(device);
  }

  /** An observed endpoint or in-flight delivery generation may clear only itself. */
  clearPushSubscription(
    deviceId: string,
    observed?: { endpoint: string } | { generation: symbol | undefined },
  ): PairedDevice {
    const current = this.#registry.devices.find((item) => item.id === deviceId);
    if (!current || current.pendingEnrollmentId !== undefined)
      throw new DevicePairingError('device_not_found');
    if (
      !current.pushSubscription ||
      (observed &&
        (current.revokedAt !== null ||
          this.#signedOutByPolicy(current) ||
          ('endpoint' in observed
            ? current.pushSubscription.endpoint !== observed.endpoint
            : this.#pushSubscriptionGenerations.get(deviceId) !==
              observed.generation)))
    )
      return publicDevice(current);
    const nextRegistry = cloneRegistry(this.#registry);
    const device = nextRegistry.devices.find((item) => item.id === deviceId)!;
    device.pushSubscription = null;
    this.#persistRegistry(nextRegistry);
    this.#registry = nextRegistry;
    this.#pushSubscriptionGenerations.delete(deviceId);
    return publicDevice(device);
  }

  readPushSubscriptionFingerprint(deviceId: string): string | null {
    const device = this.#registry.devices.find((item) => item.id === deviceId);
    if (
      !device?.pushSubscription ||
      device.revokedAt !== null ||
      device.pendingEnrollmentId !== undefined ||
      this.#signedOutByPolicy(device)
    )
      return null;
    return createHash('sha256')
      .update(webPushRegistrationFingerprintInput(device.pushSubscription))
      .digest('hex');
  }

  /** Fan-out source for the Web Push sender — active devices only. */
  listPushSubscriptions(): Array<{
    deviceId: string;
    subscription: WebPushSubscription;
    generation?: symbol;
  }> {
    const results: Array<{
      deviceId: string;
      subscription: WebPushSubscription;
      generation?: symbol;
    }> = [];
    for (const device of this.#registry.devices) {
      if (
        device.revokedAt === null &&
        device.pendingEnrollmentId === undefined &&
        device.pushSubscription !== null &&
        !this.#signedOutByPolicy(device)
      ) {
        results.push({
          deviceId: device.id,
          subscription: device.pushSubscription,
          generation: this.#pushSubscriptionGenerations.get(device.id),
        });
      }
    }
    return results;
  }

  /**
   * Stores (or replaces the token of) the caller's own native push
   * registration. Callers must resolve the caller's device via
   * {@link identifyDevice} first — this trusts the deviceId it is given, but
   * refuses a revoked or not-yet-activated one.
   */
  setNativePush(
    deviceId: string,
    request: NativePushRegistrationRequest,
    stationKey: string,
  ): NativePushRegistration {
    if (!isValidNativePushRequest(request))
      throw new DevicePairingError('invalid_request');
    if (!this.#activeDeviceIds().has(deviceId))
      throw new DevicePairingError('device_not_found');
    // One registration per device: a device that registers on one platform
    // leaves the other's file. Best effort: an unreadable file for the other
    // platform must not block this one; should both ever hold the device,
    // the listing serves the newer registration.
    if (request.platform === 'ios') {
      try {
        this.#nativePush.delete(deviceId);
      } catch {}
      return this.#nativePushIos.upsert(
        deviceId,
        request,
        stationKey,
        this.#now(),
      );
    }
    let retired = false;
    try {
      retired = this.#nativePushIos.delete(deviceId);
    } catch {}
    const registration = this.#nativePush.upsert(
      deviceId,
      request,
      stationKey,
      this.#now(),
    );
    if (retired) this.#notifyNativePushRetired();
    return registration;
  }

  /**
   * Idempotent. With `expectedToken`, clears only if the stored token is
   * still that one — a gateway "unregistered" answer for an old token must
   * not erase a registration the phone has since refreshed. Clears the
   * device from both platforms' files.
   */
  clearNativePush(deviceId: string, expectedToken?: string): boolean {
    try {
      return onBothNativePushFiles([
        () => this.#nativePush.delete(deviceId, expectedToken),
        () => this.#nativePushIos.delete(deviceId, expectedToken),
      ]).some(Boolean);
    } finally {
      this.#notifyNativePushRetired();
    }
  }

  /**
   * The device's current registration id on either platform, or `null` when
   * neither file holds one (or the device is not active). Picks the newer
   * record like {@link listNativePushRegistrationsByPlatform}. An unreadable
   * file throws rather than reading as "not registered", which would make
   * the phone register again over a registration that still exists.
   */
  nativePushRegistrationId(deviceId: string): string | null {
    if (!this.#activeDeviceIds().has(deviceId)) return null;
    const [android, ios] = onBothNativePushFiles<
      NativePushRegistration | undefined
    >([
      () => this.#nativePush.list().get(deviceId),
      () => this.#nativePushIos.list().get(deviceId),
    ]);
    const current =
      android && ios
        ? ios.updatedAt > android.updatedAt
          ? ios
          : android
        : (android ?? ios);
    return current?.registrationId ?? null;
  }

  /** APNs rejected one token. Only losing the last one retires the registration. */
  clearNativePushIosToken(
    deviceId: string,
    sent: NativePushIosRegistration,
    field: 'token' | 'alertToken',
  ): boolean {
    const changed = this.#nativePushIos.clearToken(deviceId, sent, field);
    if (changed) this.#notifyNativePushRetired();
    return changed;
  }

  /**
   * Retired iOS registrations whose live activity must still be ended, or
   * whose channels deleted (see the store). Not joined against the registry:
   * a revoked device's activity is exactly what must be ended.
   */
  listNativePushTombstones(): NativePushIosTombstone[] {
    return this.#nativePushIos.listTombstones();
  }

  updateNativePushTombstone(
    registrationId: string,
    next: NativePushIosTombstone | null,
  ): void {
    this.#nativePushIos.updateTombstone(registrationId, next);
  }

  /** Retires an activity whose registration is already gone (see the store). */
  retireNativePushLiveActivity(tombstone: NativePushIosTombstone): void {
    this.#nativePushIos.retireLiveActivity(tombstone);
  }

  /**
   * Calls `listener` after a change that can retire an iOS registration
   * (clear, revoke, replace, reset, a move to Android), so the publisher
   * ends its live activity now. `dropped` counts tombstones lost to the
   * file's bound since the last call. A listener's failure is ignored.
   */
  onNativePushRetired(
    listener: (event: { dropped: number }) => void,
  ): () => void {
    this.#retiredListeners.add(listener);
    return () => {
      this.#retiredListeners.delete(listener);
    };
  }

  #notifyNativePushRetired(): void {
    const dropped =
      this.#nativePushIos.droppedTombstones - this.#reportedDroppedTombstones;
    this.#reportedDroppedTombstones = this.#nativePushIos.droppedTombstones;
    for (const listener of [...this.#retiredListeners])
      try {
        listener({ dropped });
      } catch {}
  }

  /** Remembers whether a registration's last accepted card had rows (see the store). */
  recordNativePushCardShown(
    deviceId: string,
    registrationId: string,
    shown: boolean,
  ): void {
    this.#nativePush.recordCardShown(deviceId, registrationId, shown);
  }

  /**
   * Calls `listener` after a paired device's access changes, so
   * a consumer that derives what a device may read (the agent-activity
   * publisher) can act on it now rather than on its next unrelated event.
   * A listener's failure never undoes or fails the change. Returns the
   * unsubscribe.
   */
  onDeviceAccessChanged(listener: (deviceId: string) => void): () => void {
    this.#accessListeners.add(listener);
    return () => {
      this.#accessListeners.delete(listener);
    };
  }

  /**
   * Call after a connection's kind has changed, either way (an ordinary
   * device that became a Station's connection, or one that became a device
   * again). Nothing here keeps the kind or owner it had.
   *
   * - Now a Station's: it leaves the owner review, and its maker generation
   *   moves on, so the personal and telemetry tokens it made end for good;
   *   the access change ends the offers and approvals it prepared.
   * - A device again: the owner answered in person, which counts as "This is
   *   my device", so it is not asked about again. It keeps the access it was
   *   paired with; what ended while it was a Station's stays ended.
   *
   * Devices it approved and grants it made stay with their person.
   */
  settleConnectionKindChanged(deviceId: string): void {
    const device = this.#registry.devices.find((item) => item.id === deviceId);
    if (!device) throw new DevicePairingError('device_not_found');
    const now = this.#now();
    if (device.kind === 'delegation') {
      this.#ownerReview?.becameStation(deviceId, now);
      this.#provenance.endMakerGeneration(deviceId);
    } else {
      this.#ownerReview?.answeredAsDevice(deviceId, now);
      const login = deviceLogin(device);
      if (this.#ownerReview && login && this.whoseLogin(login) === 'open')
        this.#recordLogin(login, 'owners', 'operator');
    }
    this.#notifyAccessChanged(deviceId);
  }

  /**
   * RD-10: a device record whose call named itself another Station. Kept,
   * so what reads the record without a request (notification delivery,
   * activity cards) treats it as that Station, never as its person.
   */
  recordNamedAsStation(deviceId: string): void {
    const device = this.#registry.devices.find((item) => item.id === deviceId);
    if (device?.kind !== 'device') return;
    if (this.#provenance.isNamedAsStation(deviceId)) return;
    this.#provenance.namedAsStation(deviceId);
    this.#notifyAccessChanged(deviceId);
  }

  isNamedAsStation(deviceId: string): boolean {
    return this.#provenance.isNamedAsStation(deviceId);
  }

  #notifyAccessChanged(deviceId: string): void {
    // A device that lost the right, or changed owner, takes with it what it
    // prepared and nobody used yet.
    this.#cancelUnbackedOffers();
    this.#settleTokens();
    for (const listener of [...this.#accessListeners]) {
      try {
        listener(deviceId);
      } catch {
        // The change is committed; a consumer's failure is its own to report.
      }
    }
  }

  /**
   * Brings the token record in line with the devices that made the tokens.
   *
   * - The maker's end is recorded (removed, given to somebody else, became a
   *   Station's): the token ends in its record, not only when used, because an
   *   older Station reading the same home knows nothing of makers.
   * - Station can't tell what became of the maker: the token stays, and opens
   *   nothing until that is settled. Nothing is ever deleted for not knowing.
   * - The maker was narrowed: so is the token, for good. Widening the device
   *   again does not widen what it made.
   * - From before makers were kept: the operator's, once Station knows that
   *   nobody else ever had access.
   *
   * Best effort; the check on use stays the lock.
   */
  #settleTokens(): void {
    let tokens: StoredPersonalToken[];
    try {
      tokens = this.#tokens.list();
    } catch {
      return;
    }
    // Taken down now: by the time the file is ours to write, the device may
    // have been widened again.
    for (const token of tokens) {
      const maker = this.#makerDevice(token);
      if (maker) this.#narrowToken(token, maker.scope);
    }
    if (tokens.every((token) => this.#settled(token) === token)) return;
    void this.#tokens
      .edit((token) => this.#settled(token))
      .then(() => {
        for (const token of this.#tokens.list())
          if (token.scope === this.#narrowed.get(token.id))
            this.#narrowed.delete(token.id);
      })
      .catch(() => undefined);
  }

  /** The token as its record should say, itself when it does; `null`: ended. */
  #settled(token: StoredPersonalToken): StoredPersonalToken | null {
    if (token.madeByDevice) {
      if (this.makerStanding(token.madeByDevice) === 'ended') return null;
      const scope = this.#narrowed.get(token.id);
      return scope === undefined || scope === token.scope
        ? token
        : { ...token, scope };
    }
    if (token.settled) return token;
    // Made under a login the owner said is theirs.
    if (
      token.ownerPrincipalId.startsWith(TAILNET_PRINCIPAL_PREFIX) &&
      this.isOperatorOwnedPrincipalId(token.ownerPrincipalId)
    ) {
      const { askOwner: _asked, ...theirs } = token;
      return { ...theirs, settled: 'kept' };
    }
    if (token.askOwner) return token;
    // Whoever was here before stood in the list of devices that is gone.
    if (this.#registryWasMissing)
      return existsSync(this.#registryPath)
        ? { ...token, askOwner: true }
        : token;
    return this.#ownersAlone() ? { ...token, settled: 'alone' } : token;
  }

  /** What a token may still do since its maker was narrowed, by token id. */
  readonly #narrowed = new Map<string, string>();

  #narrowToken(token: StoredPersonalToken, makerScope: string): void {
    const now = this.#narrowed.get(token.id) ?? token.scope;
    const kept = withinScope(now, makerScope);
    if (kept !== now) this.#narrowed.set(token.id, kept);
  }

  /** The device that made a token, while it is still that. */
  #makerDevice(token: StoredPersonalToken): StoredDevice | undefined {
    const maker = token.madeByDevice;
    return maker && this.makerStanding(maker) === 'current'
      ? this.#registry.devices.find((device) => device.id === maker.deviceId)
      : undefined;
  }

  /** What a token may do now, or why it opens nothing. */
  #tokenAccess(
    token: StoredPersonalToken,
  ): { scope: string } | { waiting: PersonalTokenWaiting | 'ended' } {
    if (!token.madeByDevice) {
      const theirs =
        token.settled !== undefined ||
        (!token.askOwner && !this.#registryWasMissing && this.#ownersAlone());
      return theirs
        ? { scope: token.scope }
        : { waiting: 'maker-not-recorded' };
    }
    const standing = this.#makerState(token.madeByDevice);
    if (standing === 'unconfirmed') return { waiting: 'maker-unconfirmed' };
    if (standing !== 'current')
      return { waiting: standing === 'ended' ? 'ended' : 'maker-not-found' };
    const maker = this.#makerDevice(token)!;
    const scope = withinScope(
      this.#narrowed.get(token.id) ?? token.scope,
      this.#capScope(publicDevice(maker)),
    );
    return scope ? { scope } : { waiting: 'maker-narrowed' };
  }

  /**
   * Who else ever had access here, installed by runtime composition once the
   * people stores are open. Without it Station can't tell, so a token without a
   * recorded maker opens nothing.
   */
  setOwnerWhileAlone(alone: EarlierPeople): void {
    this.#ownerWhileAlone = alone;
    this.#settleOwners();
  }
  #ownerWhileAlone: EarlierPeople | undefined;
  /** This start found no list of devices, so it says nothing about earlier ones. */
  #registryWasMissing = false;
  readonly #newHome: boolean;

  /**
   * Whether Station knows who had a device here before. Not once a list was
   * lost: neither "nobody" nor "somebody" can be said then.
   */
  earlierDevicesKnown(): boolean {
    return (
      (!this.#registryWasMissing || this.#newHome) &&
      !this.#provenance.deviceListLost
    );
  }

  /** Whether nobody but the owner ever had access here, as far as is known. */
  onlyOwnersSoFar(): boolean {
    return this.#ownersAlone();
  }

  #ownersAlone(): boolean {
    try {
      return this.#ownerWhileAlone?.aloneSoFar() === true;
    } catch {
      return false;
    }
  }

  /** Remembers alerts a registration was sent (see the store). */
  recordNativePushAlerts(
    deviceId: string,
    registrationId: string,
    alertIds: readonly string[],
  ): void {
    // Each file ignores a registrationId it does not hold.
    onBothNativePushFiles([
      () => this.#nativePush.recordAlerted(deviceId, registrationId, alertIds),
      () =>
        this.#nativePushIos.recordAlerted(deviceId, registrationId, alertIds),
    ]);
  }

  /**
   * Records an iOS registration's started activity (null clears) and its
   * queued channel deletions. Never creates a registration: ignored when the
   * device no longer holds `registrationId`.
   */
  updateNativePushLiveActivity(
    deviceId: string,
    registrationId: string,
    update: NativePushLiveActivityUpdate,
  ): NativePushIosRegistration | undefined {
    return this.#nativePushIos.updateLiveActivity(
      deviceId,
      registrationId,
      update,
    );
  }

  /**
   * Fan-out source for the agent-activity publisher. Joined against the
   * registry on every read, so a registration whose device was revoked is
   * never listed even if dropping it failed.
   */
  listNativePushRegistrations(): Array<{
    deviceId: string;
    registration: NativePushRegistration;
  }> {
    // Both files or neither: an unreadable one fails the whole listing
    // rather than reading as "nobody on that platform is registered".
    const { registrations, unreadable } =
      this.listNativePushRegistrationsByPlatform();
    if (unreadable.length > 0) throw unreadable[0]?.error;
    return registrations;
  }

  /**
   * The same listing, per file: an unreadable file is reported (and its
   * platform left out) instead of failing the other platform's listing.
   */
  listNativePushRegistrationsByPlatform(): {
    registrations: Array<{
      deviceId: string;
      registration: NativePushRegistration;
    }>;
    unreadable: Array<{ platform: 'android' | 'ios'; error: unknown }>;
  } {
    // #4519: signed-out devices are left out of delivery, not of
    // `#activeDeviceIds`, which decides what registrations are deleted.
    const active = new Set(
      [...this.#activeDeviceIds()].filter((id) => {
        const device = this.#registry.devices.find((item) => item.id === id);
        return device !== undefined && !this.#signedOutByPolicy(device);
      }),
    );
    const unreadable: Array<{ platform: 'android' | 'ios'; error: unknown }> =
      [];
    const byDevice = new Map<string, NativePushRegistration>();
    for (const [platform, store] of [
      ['android', this.#nativePush],
      ['ios', this.#nativePushIos],
    ] as const) {
      let entries: Map<string, NativePushRegistration>;
      try {
        entries = store.list();
      } catch (error) {
        unreadable.push({ platform, error });
        continue;
      }
      for (const [deviceId, registration] of entries) {
        if (!active.has(deviceId)) continue;
        const other = byDevice.get(deviceId);
        // Both files hold the device only after a best-effort clear failed:
        // the newer registration is the phone's current one. Edge: until
        // that stale record is cleared, a later re-registration on its own
        // platform (newer again) revives it over the other one — the phone
        // really did register there last, so this serves it, but the other
        // record lingers until the device is cleared or revoked.
        if (!other || registration.updatedAt > other.updatedAt)
          byDevice.set(deviceId, registration);
      }
    }
    return {
      registrations: [...byDevice].map(([deviceId, registration]) => ({
        deviceId,
        registration,
      })),
      unreadable,
    };
  }

  #activeDeviceIds(): Set<string> {
    return new Set(
      this.#registry.devices
        .filter(
          (device) =>
            device.revokedAt === null &&
            device.pendingEnrollmentId === undefined,
        )
        .map((device) => device.id),
    );
  }

  /**
   * Called after a revocation, replacement or reset is committed. Best
   * effort: the listing join above already hides a stale entry.
   */
  #dropStaleNativePush(keep: ReadonlySet<string> = this.#activeDeviceIds()) {
    // Each file on its own: one unreadable file must not keep a revoked
    // device in the other.
    for (const store of [this.#nativePush, this.#nativePushIos])
      try {
        store.retain(keep);
      } catch {
        // An unreadable store is reported where it is read (publisher, route).
      }
    this.#notifyNativePushRetired();
  }

  resetEnvironment(environmentId: string): void {
    const nextRegistry: DeviceRegistry = {
      schemaVersion: REGISTRY_SCHEMA_VERSION,
      environmentId,
      devices: [],
    };
    // Persist the emptied registry before adopting it (archive#3324). A failed write
    // here used to leave the process with no devices while every credential
    // stayed valid on disk — a reset that reports success and un-resets on
    // restart. Offers are in-memory only, so they are cleared after the
    // durable write succeeds.
    this.#persistRegistry(nextRegistry);
    this.#dropStaleNativePush(new Set());
    this.#environmentId = environmentId;
    this.#registry = nextRegistry;
    this.#offers.clear();
  }

  verifyCredential(candidate: string): boolean {
    return (
      this.#resolveActiveCredential(candidate) !== undefined ||
      this.#resolveToken(candidate) !== undefined
    );
  }

  /**
   * Whether this Station issued `candidate` to a browser session, Device or
   * delegation and later withdrew it: revoked, signed out by managed policy,
   * or, for a relay alias, expired. Never an admission answer: it only tells
   * the request boundary that a refusal is not a guess.
   *
   * Revoked records stay in the registry until the environment is reset, so
   * the answer lasts as long. A revoked personal token is deleted outright and
   * reads as unknown. Every record is compared, whatever matched, so timing
   * says no more than the lookup admission already runs.
   */
  recognizesRevokedCredential(candidate: string): boolean {
    const candidateHash = digest(candidate);
    const hostEnrolledCandidateHash = hostEnrolledCredentialDigest(candidate);
    const now = this.#now();
    let revoked = false;
    for (const device of this.#registry.devices) {
      const deviceMatches = timingSafeEqual(
        device.hostEnrollment ? hostEnrolledCandidateHash : candidateHash,
        Buffer.from(device.credentialHash, 'base64url'),
      );
      const withdrawn =
        device.revokedAt !== null || this.#signedOutByPolicy(device);
      if (deviceMatches && withdrawn) revoked = true;
      for (const alias of device.credentialAliases ?? []) {
        const aliasMatches = timingSafeEqual(
          candidateHash,
          Buffer.from(alias.credentialHash, 'base64url'),
        );
        if (
          aliasMatches &&
          (withdrawn || alias.revokedAt !== null || alias.expiresAt <= now)
        )
          revoked = true;
      }
    }
    return revoked;
  }

  /** Private runtime signal: aliases require their bound continuation + PoP. */
  credentialAliasId(candidate: string): string | undefined {
    return this.#findActiveCredential(this.#registry, candidate)?.alias?.id;
  }

  /**
   * Records one successful HTTP credential use. The caller supplies only a
   * server-derived coarse peer class; unknown/public peers remain absent
   * rather than being converted into a plausible LAN or tailnet claim.
   *
   * This deliberately writes each counted request. The value is described as
   * a durable request count, so sampling or a deferred best-effort flush
   * would make it false after a restart.
   */
  recordCredentialActivity(
    candidate: string,
    lastSeenFrom?: Exclude<PairedDevice['lastSeenFrom'], null>,
  ): boolean {
    const nextRegistry = cloneRegistry(this.#registry);
    const match = this.#findActiveCredential(nextRegistry, candidate);
    const device = match?.device;
    // #3557: a personal access token's use is recorded on the token.
    if (!device) return this.#resolveToken(candidate) !== undefined;
    const now = this.#now();
    // #6019: the first use of a rotated credential ends the overlap of the
    // one it replaced: its hash is dropped. The time stays as it was, so a
    // retried rotation is answered exactly as the first one was.
    const previous = device.hostEnrollment?.previous;
    if (!match.previous && previous?.credentialHash !== undefined) {
      device.hostEnrollment = {
        ...device.hostEnrollment!,
        previous: { validUntil: previous.validUntil },
      };
    }
    device.lastUsedAt = now;
    if (device.activityTracking === 'tracked-since-issued') {
      device.usageCount = (device.usageCount ?? 0) + 1;
    }
    device.lastActiveDay = new Date(now).toISOString().slice(0, 10);
    device.lastSeenFrom = lastSeenFrom ?? null;
    this.#persistRegistry(nextRegistry);
    this.#registry = nextRegistry;
    return true;
  }

  /**
   * Identifies the paired device a credential belongs to, sharing the same
   * timing-safe lookup as {@link verifyCredential} so this primitive never
   * becomes an oracle distinguishable from a plain boolean check.
   */
  identifyDevice(candidate: string): PairedDevice | null {
    const match = this.#resolveActiveCredential(candidate);
    if (!match) {
      // #3557: a personal access token acts as a headless device of its
      // owner, so principal resolution, the group cap and scope checks
      // treat it exactly like a device tied to that person.
      const token = this.#resolveToken(candidate);
      return token ? personalTokenDevice(token) : null;
    }
    const device = this.#withOwnerConfirmation(
      match.device,
      publicDevice(match.device),
    );
    if (match.alias) device.scope = match.alias.scope;
    return device;
  }

  /**
   * #3586: installs (or removes) the account directory account-tied tokens
   * are checked against. Runtime composition sets it once local accounts
   * load; without one, account-tied tokens are refused.
   */
  setAccountDirectory(directory: AccountDirectory | undefined): void {
    this.#accountDirectory = directory;
  }

  /**
   * Whether somebody the owner said isn't them may still start something here
   * under their Tailscale login: by any active device or token of theirs that
   * holds `scope`. `waits`: it can't be told yet, because the list of devices
   * was lost, or because nobody has said whose a phone without a login is. One
   * that came under another login is not theirs. `undefined`: no such login.
   */
  anothersLoginAccess(
    principalId: string,
    scope: PairingScope,
  ): 'stands' | 'waits' | 'ended' | undefined {
    const login = recordedLogin(principalId);
    if (login === undefined || this.whoseLogin(login) !== 'anothers')
      return undefined;
    const active = this.#registry.devices.filter(
      (device) =>
        device.kind === 'device' &&
        device.revokedAt === null &&
        device.pendingEnrollmentId === undefined,
    );
    try {
      const may = [
        ...active.filter((device) => deviceLogin(device) === login),
        ...this.#tokens
          .list()
          .filter((token) => recordedLogin(token.ownerPrincipalId) === login),
      ].map(({ id }) => this.credentialScopeAccess(id, scope));
      if (may.includes(true)) return 'stands';
      if (may.includes(null)) return 'waits';
    } catch {
      return 'waits';
    }
    return this.deviceListLost ||
      active.some(
        (device) =>
          deviceLogin(device) === undefined &&
          this.#ownerConfirmation(device) === 'unconfirmed',
      )
      ? 'waits'
      : 'ended';
  }

  /** Whether a recorded id is a guest account's whose sign-in is disabled. */
  isDisabledAccount(principalId: string): boolean {
    return (
      this.#accountDirectory
        ?.list()
        .some(
          ({ principal, disabled }) => disabled && principal.id === principalId,
        ) === true
    );
  }

  /**
   * #3586: whether a token can be made for the person `binding` names: a
   * Tailscale-tied person always; an account-tied person only when this
   * Station's account directory answers for their issuer.
   */
  canHoldPersonalToken(binding: DevicePrincipalBinding): boolean {
    if (!('kind' in binding) || binding.kind !== 'account') return true;
    return this.#accountDirectory?.issuer === binding.issuer;
  }

  /**
   * #3586: an account-tied token acts only while its account is current:
   * it exists, is enabled, and has not been signed out everywhere since the
   * token was made. Any other token is not checked here.
   */
  #accountStandingCurrent(
    binding: DevicePrincipalBinding | undefined,
    since?: number,
  ): boolean {
    if (!binding || !('kind' in binding) || binding.kind !== 'account')
      return true;
    const directory = this.#accountDirectory;
    if (!directory || directory.issuer !== binding.issuer) return false;
    try {
      return directory.standing(binding.subject, since) === 'current';
    } catch {
      // An unreadable account store vouches for no one.
      return false;
    }
  }

  /** #3557: the active token for `candidate`, touching its last use. */
  #resolveToken(candidate: string): StoredPersonalToken | undefined {
    // #4519: a personal access token is a bearer credential for use from
    // anywhere; the server cannot tell this machine's use from another's.
    if (this.#localClientsOnly) return undefined;
    const token = this.#tokens.find(candidate);
    if (!token) return undefined;
    if (!this.#accountStandingCurrent(token.binding, token.createdAt))
      return undefined;
    // It ends with the device that made it, never does more than that device
    // may, and opens nothing while Station can't tell what became of it.
    const access = this.#tokenAccess(token);
    if ('waiting' in access) return undefined;
    const now = this.#now();
    if (
      token.lastUsedAt === null ||
      now - token.lastUsedAt >= LAST_USED_WRITE_INTERVAL_MS
    ) {
      // Bookkeeping only, as for devices: never refuse over a timestamp,
      // and never wait on the file lock to answer a request.
      if (!this.#touching.has(token.id)) {
        this.#touching.add(token.id);
        void this.#tokens
          .touch(token.id, now)
          .catch(() => undefined)
          .finally(() => this.#touching.delete(token.id));
      }
    }
    // Made before the update under the operator's own login: theirs, and no
    // further than it was made for. The record stays as it is, so it is a
    // person's again if the operator says that the login is somebody else's.
    if (
      tailnetLoginOf(token.binding) !== undefined &&
      this.isOperatorOwnedPrincipalId(token.ownerPrincipalId)
    ) {
      const { binding: _, ...operators } = token;
      return {
        ...operators,
        ownerPrincipalId: LOCAL_OPERATOR_PRINCIPAL_ID,
        scope: access.scope,
      };
    }
    return { ...token, scope: access.scope };
  }

  /** #3557: tokens whose last-use write is in flight. */
  readonly #touching = new Set<string>();

  /** #3557: revokes every personal access token (an environment reset). */
  async clearPersonalTokens(): Promise<void> {
    await this.#tokens.clear();
  }

  /**
   * #3557: makes a personal access token for the person `binding` names, or
   * without one for the operator.
   * The caller has already decided the scope is within that person's own
   * access; this checks only that it is a scope a token may carry.
   */
  async mintPersonalToken(
    input: {
      name: string;
      binding?: DevicePrincipalBinding;
      ownerPrincipalId: string;
      scope: string;
      expiresAt: number | null;
      /** The paired device making it, when one is: the token ends with it. */
      madeByDevice?: string;
    },
    assertCurrent?: () => void,
  ): Promise<MintedPersonalAccessToken> {
    if (this.#localClientsOnly)
      throw new DevicePairingError(MANAGED_POLICY_REMOTE_CLIENTS_CODE);
    const madeBy = input.madeByDevice
      ? this.#deviceMaker(input.madeByDevice)
      : undefined;
    const name = input.name.trim();
    const now = this.#now();
    // #3586: a token tied to an account is checked against the account's
    // standing instead of a session, which only Station's own local
    // accounts can answer for. Any other account-tied person is refused.
    if (!this.#accountStandingCurrent(input.binding))
      throw new DevicePairingError('account_bound_person');
    if (
      name.length === 0 ||
      name.length > 64 ||
      !safeRequesterText(name, 64) ||
      !isPersonalTokenScope(input.scope) ||
      (input.expiresAt !== null &&
        (!Number.isFinite(input.expiresAt) ||
          input.expiresAt <= now ||
          input.expiresAt > now + MAX_PERSONAL_TOKEN_LIFETIME_MS))
    )
      throw new DevicePairingError('invalid_request');
    const { madeByDevice: _maker, ...fields } = input;
    const minted = await this.#tokens.mint(
      {
        ...fields,
        name,
        ...(madeBy ? { madeByDevice: madeBy } : { settled: 'in-person' }),
      },
      MAX_PERSONAL_TOKENS_PER_PERSON,
      () => {
        assertCurrent?.();
        // Removed, or given to someone else, while this waited: no token.
        if (madeBy && !this.deviceMakerCurrent(madeBy))
          throw new DevicePairingError('device_revoked');
        if (!this.#accountStandingCurrent(input.binding))
          throw new DevicePairingError('account_bound_person');
      },
    );
    if (!minted)
      throw new DevicePairingError('identity_credential_quota_reached');
    return { token: this.#tokenView(minted.token), secret: minted.secret };
  }

  /**
   * #3557: a person's tokens (or everyone's), newest first; never secrets.
   * The operator's are also those of a login they answered "It's mine" for.
   */
  listPersonalTokens(ownerPrincipalId?: string): PersonalAccessToken[] {
    return this.#tokens
      .list()
      .filter(
        (token) =>
          ownerPrincipalId === undefined ||
          this.#tokenIsOf(token, ownerPrincipalId),
      )
      .sort((left, right) => right.createdAt - left.createdAt)
      .map((token) => this.#tokenView(token));
  }

  #tokenIsOf(token: StoredPersonalToken, principalId: string): boolean {
    return (
      token.ownerPrincipalId === principalId ||
      (principalId === LOCAL_OPERATOR_PRINCIPAL_ID &&
        this.isOperatorOwnedPrincipalId(token.ownerPrincipalId))
    );
  }

  /**
   * #3557: revokes a token. With `ownerPrincipalId`, only that person's own:
   * nobody revokes someone else's token by guessing its id.
   */
  async revokePersonalToken(
    id: string,
    ownerPrincipalId?: string,
    assertCurrent?: () => void,
  ): Promise<boolean> {
    if (!this.#tokens.usable()) throw new PersonalTokenUnavailableError();
    const target = this.#tokens
      .list()
      .find(
        (token) =>
          token.id === id &&
          (ownerPrincipalId === undefined ||
            this.#tokenIsOf(token, ownerPrincipalId)),
      );
    return target ? await this.#tokens.revoke(id, assertCurrent) : false;
  }

  /**
   * The operator keeps one of `ownerPrincipalId`'s tokens that Station can't
   * tell the maker of: from then on it is one they answered for. One at a
   * time: nobody keeps several with one answer. False when it wasn't waiting
   * for that.
   */
  async keepPersonalToken(
    id: string,
    ownerPrincipalId: string,
    assertCurrent?: () => void,
  ): Promise<boolean> {
    const theirs = this.listPersonalTokens(ownerPrincipalId).some(
      (token) => token.id === id,
    );
    if (!theirs) return false;
    if (!this.#tokens.usable()) throw new PersonalTokenUnavailableError();
    let kept = false;
    await this.#tokens.edit((token) => {
      if (token.id !== id) return token;
      assertCurrent?.();
      if (!tokenWaitsForOwner(this.#tokenView(token))) return token;
      kept = true;
      const { madeByDevice: _unknown, askOwner: _asked, ...rest } = token;
      return { ...rest, settled: 'kept' };
    });
    return kept;
  }

  /** The tokens the owner has to confirm before they work again. */
  tokensWaitingForOwner(): PersonalAccessToken[] {
    return this.listPersonalTokens().filter(tokenWaitsForOwner);
  }

  /**
   * The name of the device that made a token, while Station still knows it.
   * A removed or revoked maker ends its tokens (`endMakerGeneration`, or
   * `revokedAt`), so no waiting token is left that only a deleted device's
   * sign-in could name.
   */
  tokenMakerName(tokenId: string): string | undefined {
    const deviceId = this.#tokens.list().find((token) => token.id === tokenId)
      ?.madeByDevice?.deviceId;
    return deviceId === undefined
      ? undefined
      : this.#registry.devices.find((device) => device.id === deviceId)?.name;
  }

  /**
   * Why a genuine token opens nothing for now, so that its refusal can say so.
   * `undefined` for anything that is not one, or that works.
   */
  waitingTokenReason(candidate: string): PersonalTokenWaiting | undefined {
    if (this.#localClientsOnly) return undefined;
    const token = this.#tokens.find(candidate);
    return token && this.#accountStandingCurrent(token.binding, token.createdAt)
      ? this.#tokenView(token).waiting
      : undefined;
  }

  #tokenView(token: StoredPersonalToken): PersonalAccessToken {
    const access = this.#tokenAccess(token);
    const waiting = 'waiting' in access ? access.waiting : undefined;
    return {
      id: token.id,
      name: token.name,
      ownerPrincipalId: token.ownerPrincipalId,
      scope: token.scope,
      effectiveScope:
        'scope' in access
          ? this.#capScope(
              personalTokenDevice({ ...token, scope: access.scope }),
            )
          : '',
      ...(waiting && waiting !== 'ended' ? { waiting } : {}),
      createdAt: token.createdAt,
      expiresAt: token.expiresAt,
      lastUsedAt: token.lastUsedAt,
    };
  }

  /**
   * Mint-time home-possession stamp, if this credential's issuance proved
   * possession of the Station home. Timing-safe lookup; does not bump
   * lastUsedAt (verifyCredential / identifyDevice already do on the auth
   * path). Never reads pairing `source` or network position.
   */
  credentialLocality(candidate: string): 'home-possession' | undefined {
    const match = this.#findActiveCredential(this.#registry, candidate);
    return !match?.alias && match?.device.locality === 'home-possession'
      ? 'home-possession'
      : undefined;
  }

  /**
   * The same mint-time stamp by device id, for background work that acts for
   * a device without holding its credential (notification delivery, the
   * agent-activity reader): a request on the device's own credential reads
   * as the operator when this is set (`pairedDevicePrincipal`). Relay
   * aliases never carry it (see `credentialLocality`); a request on one
   * reads as the device itself.
   */
  deviceLocality(deviceId: string): 'home-possession' | undefined {
    const device = this.#registry.devices.find((item) => item.id === deviceId);
    return device?.locality === 'home-possession'
      ? 'home-possession'
      : undefined;
  }

  /**
   * Mint-KIND lookup for a home-possession credential (archive#3677 PR 3).
   * Returns a kind only when the possession proof is also present — a
   * pre-#3677 record has neither field and reads `undefined`, which every
   * consumer must treat as "not local-grant" (fail closed).
   */
  credentialMintKind(candidate: string): CredentialMintKind | undefined {
    const match = this.#findActiveCredential(this.#registry, candidate);
    return !match?.alias && match?.device.locality === 'home-possession'
      ? match.device.mintKind
      : undefined;
  }

  /**
   * Host-issued browser sessions may manage device access, never native
   * consent. Owner devices ({@link credentialHasOwnerStanding}) hold the same
   * standing and the same limits: device grants only, never a protected
   * administration or consent scope, never a delegation.
   */
  credentialMayManagePairing(candidate: string): boolean {
    return (
      this.isHostBrowserSessionCredential(candidate) ||
      this.credentialHasOwnerStanding(candidate)
    );
  }

  /**
   * Exactly the host-issued launcher browser session (`ui-bootstrap` mint,
   * holding `access:manage`), and never an owner device: the one session a
   * fresh launcher link has no reason to upgrade.
   */
  isHostBrowserSessionCredential(candidate: string): boolean {
    return (
      this.credentialMintKind(candidate) === 'ui-bootstrap' &&
      pairingScopeIncludes(
        this.effectiveScope(candidate) ?? '',
        PAIRING_SCOPE_ACCESS_MANAGE,
      )
    );
  }

  /**
   * Owner-device standing (operator-device-access.md D14): on a personal
   * Station, a device the owner paired for themself acts as the owner, with
   * the host launcher browser's standing.
   *
   * Only for a device that already has a host shell (`terminal:operate`)
   * and may drive work (`orchestration:operate`): it can already do what the
   * host account can, so this removes refusals rather than adding reach.
   * Never a read-only or single-purpose grant, a delegation, a personal
   * token, a device tied to a person (#3557), a relay alias, a
   * home-possession credential (already the operator), or a device still
   * enrolling. Re-read on every call, so a revoke, rebind or narrowing
   * applies to the next request.
   */
  credentialHasOwnerStanding(candidate: string): boolean {
    if (!this.#ownerDeviceStanding) return false;
    const match = this.#findActiveCredential(this.#registry, candidate);
    if (!match || match.alias) return false;
    return this.#storedDeviceHasOwnerStanding(match.device);
  }

  /**
   * Whether an unbound device granted `scope` would hold owner standing on
   * this Station: never where owner standing is off.
   */
  scopeGivesOwnerStanding(scope: string): boolean {
    return this.#ownerDeviceStanding && grantsOwnerStanding(scope);
  }

  /** {@link credentialHasOwnerStanding}, by device id, for background work. */
  /**
   * Whose a paired device is, as a request with its credential resolves
   * (RD-2, RD-10): the operator's (with owner standing, or narrowed by its
   * scope), a person's, its own (an unconfirmed device the operator has not
   * answered for), or another Station's. `undefined` for a device that is
   * not active, and on a hosted Station, which has no operator.
   *
   * The one answer to "is this the owner's own device?": never read it from
   * a missing person binding, since an unconfirmed device has none either,
   * and a device bound to a login the operator answered "It's mine" for is
   * the operator's although it has one.
   */
  deviceOwner(deviceId: string): DeviceOwner | undefined {
    if (!this.#ownerDeviceStanding) return undefined;
    const device = this.#registry.devices.find(
      (item) =>
        item.id === deviceId &&
        item.revokedAt === null &&
        item.pendingEnrollmentId === undefined,
    );
    if (!device) return undefined;
    if (
      device.kind !== 'device' ||
      this.#provenance.isNamedAsStation(device.id)
    )
      return { kind: 'station' };
    const binding = device.principalBinding;
    if (binding) {
      const principalId = principalForDeviceBinding(binding).id;
      if (
        device.credentialKind === 'personal-token' ||
        !this.isOperatorOwnedPrincipalId(principalId)
      )
        return { kind: 'person', principalId };
    } else if (this.#ownerConfirmation(device) === 'unconfirmed')
      return { kind: 'unconfirmed' };
    return {
      kind: 'operator',
      standing: this.#storedDeviceHasOwnerStanding(device)
        ? 'owner'
        : 'narrowed',
    };
  }

  deviceHasOwnerStanding(deviceId: string): boolean {
    if (!this.#ownerDeviceStanding) return false;
    const device = this.#registry.devices.find((item) => item.id === deviceId);
    return device !== undefined && this.#storedDeviceHasOwnerStanding(device);
  }

  #storedDeviceHasOwnerStanding(
    device: StoredDevice,
    /** The migration's own question: standing before any confirmation. */
    beforeConfirmation = false,
  ): boolean {
    if (
      device.revokedAt !== null ||
      device.kind !== 'device' ||
      device.credentialKind === 'personal-token' ||
      device.principalBinding !== undefined ||
      device.locality !== undefined ||
      device.pendingEnrollmentId !== undefined ||
      (!beforeConfirmation && this.#ownerConfirmation(device) === 'unconfirmed')
    )
      return false;
    const scope = this.#capScope(publicDevice(device));
    return (
      pairingScopeIncludes(scope, PAIRING_SCOPE_ORCHESTRATION_OPERATE) &&
      pairingScopeIncludes(scope, PAIRING_SCOPE_TERMINAL_OPERATE)
    );
  }

  /**
   * The credential-level mirror of the auth boundary's bound
   * local-grant-minted-operator predicate (archive#3677 PR 3): true only when
   * the credential is active, mint-time home-possession, AND minted through
   * the local-grant path. This service owns the derivation — consumers answer
   * it through this method rather than re-deriving mint-kind from raw fields,
   * so the public eligibility answer and the boundary's bound flag cannot
   * drift apart (#2228).
   */
  isLocalGrantMintedCredential(candidate: string): boolean {
    // #6019: `desktop-host` is not here. Its authority to decide is bound to
    // a request that carries a device proof (`isBoundLocalGrantMintedOperator`),
    // never to the bearer alone.
    return this.credentialMintKind(candidate) === 'local-grant';
  }

  /**
   * #6019: the binding of a live host-enrolled credential, for checking a
   * device proof. Found, like the credential itself, only on the pinned
   * listener under the pin it was issued for. Does not touch `lastUsedAt`.
   */
  hostEnrollmentFor(candidate: string): HostDeviceBinding | undefined {
    const match = this.#findActiveCredential(this.#registry, candidate);
    const binding =
      match && !match.alias ? match.device.hostEnrollment : undefined;
    return binding
      ? {
          deviceId: match!.device.id,
          mintKind: binding.mintKind,
          pin: binding.pin,
          deviceKey: binding.deviceKey,
        }
      : undefined;
  }

  /**
   * #6019: replaces a host-enrolled credential with `proposed`, which the
   * client generated and holds as pending. The replaced credential keeps
   * working until the first use of the new one or
   * {@link HOST_ENROLLED_ROTATION_OVERLAP_MS}, whichever is first. Nothing
   * else about the device changes: not its pin, key, id, scope or idle
   * clock.
   *
   * Safe to retry: asked again for the value that is already current, by
   * the old credential during its overlap or by the new one at any time, it
   * changes nothing and answers as the first time. It never reopens or
   * extends an overlap. The caller decides who may rotate.
   */
  rotateHostEnrolledCredential(
    presented: string,
    proposed: string,
  ): { deviceId: string; previousValidUntil: number } {
    if (!BASE64URL_32_PATTERN.test(proposed))
      throw new DevicePairingError('invalid_request');
    const match = this.#findActiveCredential(this.#registry, presented);
    const binding = match?.device.hostEnrollment;
    if (!match || match.alias || binding?.mintKind !== 'desktop-host')
      throw new DevicePairingError('invalid_request');
    const device = match.device;
    const proposedHash =
      hostEnrolledCredentialDigest(proposed).toString('base64url');
    if (proposedHash === device.credentialHash) {
      return {
        deviceId: device.id,
        previousValidUntil:
          binding.previous?.validUntil ?? device.issuedAt ?? device.createdAt,
      };
    }
    const now = this.#now();
    if (
      binding.previous?.credentialHash !== undefined &&
      binding.previous.validUntil > now
    )
      throw new DevicePairingError('rotation_pending');
    const ordinaryHash = digest(proposed).toString('base64url');
    const taken = this.#registry.devices.some(
      (other) =>
        other.credentialHash === proposedHash ||
        other.credentialHash === ordinaryHash ||
        other.hostEnrollment?.previous?.credentialHash === proposedHash ||
        (other.credentialAliases ?? []).some(
          (alias) =>
            alias.credentialHash === proposedHash ||
            alias.credentialHash === ordinaryHash,
        ),
    );
    if (taken) throw new DevicePairingError('credential_unavailable');
    const previousValidUntil = now + HOST_ENROLLED_ROTATION_OVERLAP_MS;
    const nextRegistry = cloneRegistry(this.#registry);
    const next = nextRegistry.devices.find((item) => item.id === device.id)!;
    next.hostEnrollment = {
      ...binding,
      previous: {
        credentialHash: device.credentialHash,
        validUntil: previousValidUntil,
      },
    };
    next.credentialHash = proposedHash;
    // The binding file is written before the registry: a crash between the
    // two leaves the old credential current, and the client retries.
    this.#persistRegistry(nextRegistry);
    this.#registry = nextRegistry;
    return { deviceId: device.id, previousValidUntil };
  }

  /**
   * #6019: the Station app revokes its own host-enrolled record with that
   * record's own credential, as a reconnect that could not be saved does.
   * Only that record: the credential gains no authority over any other
   * device. The caller checks the device proof.
   */
  revokeOwnHostEnrolledDevice(credential: string): PairedDevice {
    const match = this.#findActiveCredential(this.#registry, credential);
    if (
      !match ||
      match.alias ||
      match.device.hostEnrollment?.mintKind !== 'desktop-host'
    )
      throw new DevicePairingError('approval_requires_operator');
    const nextRegistry = cloneRegistry(this.#registry);
    const device = nextRegistry.devices.find(
      (item) => item.id === match.device.id,
    )!;
    const revokedAt = this.#now();
    device.revokedAt = revokedAt;
    cascadeCredentialAliasRevocation(device, revokedAt);
    device.revocation = {
      state: 'recorded',
      actor: 'device-access',
      reason: 'owner-request',
    };
    device.pushSubscription = null;
    this.#persistRegistry(nextRegistry);
    this.#registry = nextRegistry;
    this.#dropStaleNativePush();
    return publicDevice(device);
  }

  /** #6019: whether this home has cut over from the per-boot secret. */
  legacyAccessRetired(): boolean {
    return this.#legacyRetiredAt !== undefined;
  }

  /** #6019: when the cutover happened, if it has. */
  legacyAccessRetiredAt(): number | undefined {
    return this.#legacyRetiredAt;
  }

  /** Calls `listener` once, when this process takes the cutover. */
  onLegacyAccessRetired(listener: () => void): () => void {
    this.#legacyRetiredListeners.add(listener);
    return () => {
      this.#legacyRetiredListeners.delete(listener);
    };
  }

  /**
   * #6019: cuts this home over from the per-boot secret to host enrollment
   * (`security/local-host-cutover.ts` says what that means). The record is
   * written first: whatever fails after it, every request already refuses
   * the retired credentials. Then they are revoked in the registry, so the
   * Devices list says so, and pending pairing requests are denied. Taking it
   * again changes nothing and reports the first cutover.
   *
   * The caller decides who may take it; this service records it.
   */
  retireLegacyAccess(): {
    cutoverAt: number;
    revokedDeviceIds: string[];
    deniedRequestIds: string[];
  } {
    const first = this.#legacyRetiredAt === undefined;
    // An unreadable record is repaired with the current time: every session
    // it refused was issued before now, so the new record refuses them too.
    const repair = this.#legacyRetiredAt === UNREADABLE_LOCAL_HOST_CUTOVER;
    const cutoverAt =
      first || repair ? this.#now() : (this.#legacyRetiredAt as number);
    if (first || repair) {
      // Throws before anything changes if the record cannot be written.
      writeLocalHostCutover(this.#homeDir, cutoverAt);
      this.#legacyRetiredAt = cutoverAt;
    }
    const revokedDeviceIds: string[] = [];
    const nextRegistry = cloneRegistry(this.#registry);
    for (const device of nextRegistry.devices) {
      if (device.revokedAt !== null || !this.#retiredByCutover(device))
        continue;
      device.revokedAt = cutoverAt;
      cascadeCredentialAliasRevocation(device, cutoverAt);
      device.revocation = {
        state: 'recorded',
        actor: 'operator-credential',
        reason: 'owner-request',
      };
      device.pushSubscription = null;
      revokedDeviceIds.push(device.id);
    }
    if (revokedDeviceIds.length > 0) {
      try {
        this.#persistRegistry(nextRegistry);
        this.#registry = nextRegistry;
        this.#dropStaleNativePush();
      } catch {
        // Already refused on every request, and every live principal's
        // recheck, by the record above; the Devices list catches up on the
        // next cutover call.
      }
    }
    // Requests pending at the cutover only: one made afterwards was never
    // open to the per-boot secret, and a repeated call leaves it alone.
    const deniedRequestIds: string[] = [];
    for (const offer of first ? this.#offers.values() : []) {
      const request = offer.request;
      // A relay enrollment's request is the relay service's to deny, and it
      // never could be decided with the per-boot secret.
      if (
        !request ||
        (offer.status !== 'requested' && offer.status !== 'confirmed') ||
        this.isRelayEnrollmentRequest(request.requestId)
      )
        continue;
      offer.status = 'cancelled';
      offer.matchNumber = undefined;
      request.status = 'denied';
      deniedRequestIds.push(request.requestId);
    }
    for (const deviceId of revokedDeviceIds)
      this.#notifyAccessChanged(deviceId);
    if (first) {
      for (const listener of [...this.#legacyRetiredListeners]) {
        try {
          listener();
        } catch {
          // The cutover is recorded; a consumer's failure is its own.
        }
      }
    }
    return { cutoverAt, revokedDeviceIds, deniedRequestIds };
  }

  /**
   * #6019: refused after cutover, wherever the record came from: a
   * credential minted through the per-boot secret, and a browser session
   * minted at or before the cutover.
   */
  #retiredByCutover(device: StoredDevice): boolean {
    const retiredAt = this.#legacyRetiredAt;
    if (retiredAt === undefined) return false;
    if (device.mintKind === 'local-grant') return true;
    return (
      device.mintKind === 'ui-bootstrap' &&
      (device.issuedAt ?? device.createdAt) <= retiredAt
    );
  }

  /**
   * Timing-safe credential -> active (non-revoked) device lookup, shared by
   * verifyCredential and identifyDevice. Touches lastUsedAt at the same
   * bounded write cadence either primitive is called through.
   */
  #resolveActiveCredential(
    candidate: string,
    touchLastUsed = true,
  ): CredentialMatch | undefined {
    const match = this.#findActiveCredential(this.#registry, candidate);
    if (!match) return undefined;
    const now = this.#now();
    if (
      touchLastUsed &&
      (match.device.lastUsedAt == null ||
        now - match.device.lastUsedAt >= LAST_USED_WRITE_INTERVAL_MS)
    ) {
      // This is a bookkeeping write on a READ path (archive#3324): the callers are
      // verifyCredential and identifyDevice, whose contract is to answer a
      // question about a credential. Two deliberate choices follow.
      //
      // It persists before mutating memory, like every other write here, so
      // a failed write cannot leave a lastUsedAt that only this process
      // believes. And it swallows the failure rather than propagating it,
      // because these callers have no way to report one: the request-less
      // paths (terminal and voice WebSocket authorisation, scope resolution)
      // would turn a transiently unwritable registry — antivirus, backup, a
      // full disk — into a refused connection over a stale timestamp.
      //
      // Scope, precisely: this does NOT make authenticated HTTP fault-
      // tolerant. That path always supplies `activity`, so it authorises
      // through recordCredentialActivity, whose durable per-request write
      // deliberately propagates. The swallow covers the callers that reach
      // this touch directly, and nothing more.
      //
      // Two disclosed costs. The failure is silent: a persistently
      // unwritable home degrades lastUsedAt
      // with no signal anywhere (archive#3324). And because the failed write
      // leaves the in-memory timestamp stale, the cadence gate stays open, so
      // retries happen per call rather than once per interval — self-healing
      // for a transient fault, unbounded re-attempts under a lasting one.
      const nextRegistry = cloneRegistry(this.#registry);
      const pending = this.#findActiveCredential(nextRegistry, candidate);
      if (pending) {
        pending.device.lastUsedAt = now;
        try {
          this.#persistRegistry(nextRegistry);
          this.#registry = nextRegistry;
          return this.#findActiveCredential(this.#registry, candidate);
        } catch {
          // Keep serving from the unmutated registry; the next call retries.
        }
      }
    }
    return match;
  }

  /**
   * #4519: under `localClientsOnly`, every device whose credential was not
   * minted with home possession: phones and computers paired earlier, relay
   * devices and delegations. They stay listed (an operator can still revoke
   * them) but cannot authenticate, and get no push delivery.
   */
  #signedOutByPolicy(device: StoredDevice): boolean {
    return this.#localClientsOnly && device.locality !== 'home-possession';
  }

  #isPendingRelayDevice(device: StoredDevice): boolean {
    return (
      (device as StoredDevice & { pendingEnrollmentId?: unknown })
        .pendingEnrollmentId !== undefined
    );
  }

  #findActiveCredential(
    registry: DeviceRegistry,
    candidate: string,
  ): CredentialMatch | undefined {
    const candidateHash = digest(candidate);
    const hostEnrolledCandidateHash = hostEnrolledCredentialDigest(candidate);
    const now = this.#now();
    let match: CredentialMatch | undefined;
    for (const device of registry.devices) {
      // #4519: compared all the same, so the lookup's timing does not say
      // which devices the limit signed out.
      const retired = this.#retiredByCutover(device);
      const signedOut =
        this.#signedOutByPolicy(device) ||
        this.#refusedOffPinnedHost(device, now) ||
        retired;
      const parentMatches = timingSafeEqual(
        device.hostEnrollment ? hostEnrolledCandidateHash : candidateHash,
        Buffer.from(device.credentialHash, 'base64url'),
      );
      const parentActive =
        device.revokedAt === null && !this.#isPendingRelayDevice(device);
      if (parentMatches && parentActive && !signedOut) match = { device };
      // #6019: the credential a rotation replaced, until its overlap ends.
      const previous = device.hostEnrollment?.previous;
      const previousMatches =
        previous?.credentialHash !== undefined &&
        timingSafeEqual(
          hostEnrolledCandidateHash,
          Buffer.from(previous.credentialHash, 'base64url'),
        );
      if (
        previousMatches &&
        // A binding written just before a crash can name the current hash
        // as the previous one; that is the current credential.
        !parentMatches &&
        previous.validUntil > now &&
        parentActive &&
        !signedOut
      )
        match = { device, previous: true };
      for (const alias of device.credentialAliases ?? []) {
        const aliasMatches = timingSafeEqual(
          candidateHash,
          Buffer.from(alias.credentialHash, 'base64url'),
        );
        if (
          aliasMatches &&
          parentActive &&
          // #6019: a host-enrolled device has no second credential.
          device.hostEnrollment === undefined &&
          !retired &&
          // Relay aliases never carry home possession.
          !this.#localClientsOnly &&
          alias.revokedAt === null &&
          alias.expiresAt > now &&
          isPairingScopeSubset(alias.scope, device.scope)
        )
          match = { device, alias };
      }
    }
    return match;
  }

  /**
   * Suffixes a requested device name ("Mac · Chrome" -> "Mac · Chrome (2)")
   * when it collides with either an existing active paired device's name or
   * another still-pending/confirmed request's name, so the approver and the
   * paired-device list never show two indistinguishable entries — including
   * two concurrent pending requests that haven't become devices yet (e.g.
   * two identical phones, or a same-origin/pairing-code request copying a
   * legitimate pending request's label since those sources carry no
   * requester identity to disambiguate them). Revoked devices, expired
   * offers, and denied/cancelled/already-exchanged offers don't reserve
   * their name.
   */
  /**
   * #6019: whether a live host-enrolled device of this client install holds
   * a different device key. A client id belongs to the key it enrolled
   * with: replacing that device takes proof of the same key, which host
   * enrollment checks before it mints. A client that lost its key enrolls
   * under a new client id and leaves the old device to be revoked.
   */
  hostEnrollmentKeyConflict(
    clientInstanceId: string,
    deviceKey: string,
  ): boolean {
    return this.#registry.devices.some(
      (device) =>
        device.revokedAt === null &&
        device.clientInstanceId === clientInstanceId &&
        device.hostEnrollment !== undefined &&
        device.hostEnrollment.deviceKey !== deviceKey,
    );
  }

  /**
   * #6019: a host-enrolled device authenticates only inside the pinned
   * listener's scope, under the identity pin it was issued for, and only
   * while it has been used in the last 90 days. Everywhere else it is as if
   * the credential did not exist.
   */
  #refusedOffPinnedHost(device: StoredDevice, now: number): boolean {
    const binding = device.hostEnrollment;
    if (!binding) {
      // A record that claims the kind without its binding has no pin to check.
      return isHostEnrolledMintKind(device.mintKind);
    }
    return (
      pinnedHostScopePin() !== binding.pin ||
      now - (device.lastUsedAt ?? device.issuedAt ?? device.createdAt) >
        HOST_ENROLLED_IDLE_EXPIRY_MS
    );
  }

  /**
   * Renames a live paired device (#5774). Operator-only, on the same terms as
   * {@link DevicePairingService.setDeviceScope}: the operator, an operator
   * passkey, or a current device explicitly granted `access:devices`, and a
   * delegated administrator may not touch anything but an ordinary device.
   * It changes the label only: scope, credential and sessions are untouched.
   * A name another live device or pending request already carries is refused
   * rather than suffixed, so a rename never leaves two look-alikes.
   */
  renameDevice(
    deviceId: string,
    requestedName: string,
    approval: DeviceAccessApproval,
  ): PairedDevice {
    const name = this.validateDeviceRename(deviceId, requestedName, approval);
    const nextRegistry = cloneRegistry(this.#registry);
    const device = nextRegistry.devices.find((item) => item.id === deviceId)!;
    if (device.name === name) return publicDevice(device);
    device.name = name;
    // Persisted before it is exposed in memory, as a scope change is: a write
    // fault must not leave the list and the file disagreeing about a name.
    this.#persistRegistry(nextRegistry);
    this.#registry = nextRegistry;
    return publicDevice(device);
  }

  /**
   * Preflights a rename under the same policy {@link renameDevice} applies, so
   * a route can refuse before opening a passkey review. Returns the trimmed
   * name it would apply.
   */
  validateDeviceRename(
    deviceId: string,
    requestedName: string,
    approval: DeviceAccessApproval,
  ): string {
    this.#assertMayRename(approval);
    const name = requestedName.trim();
    if (!safeDeviceLabel(name)) throw new DevicePairingError('invalid_request');
    const device = this.#assertMayRenameDevice(deviceId, approval);
    if (
      device.name !== name &&
      this.#reservedDeviceNames({ excludeDeviceId: deviceId }).has(name)
    )
      throw new DevicePairingError('device_name_taken');
    return name;
  }

  /**
   * Whether {@link renameDevice} would let this caller rename this device to
   * some name: the same two checks the rename applies before it looks at the
   * name, so an interface can offer Rename only where it would go through.
   * Which name is another matter (a taken or malformed one is refused on its
   * own).
   */
  mayRenameDevice(deviceId: string, approval: DeviceAccessApproval): boolean {
    try {
      this.#assertMayRename(approval);
      this.#assertMayRenameDevice(deviceId, approval);
      return true;
    } catch {
      return false;
    }
  }

  /** Who may rename at all: the operator, its passkey, or a device allowed to manage device access. */
  #assertMayRename(approval: DeviceAccessApproval): void {
    if (
      approval.kind !== 'presented-credential' &&
      approval.kind !== 'local-grant' &&
      approval.kind !== 'operator-passkey' &&
      !(
        approval.kind === 'device-access' &&
        this.deviceAccessAdministrator(approval.credential)
      )
    )
      throw new DevicePairingError('approval_requires_operator');
  }

  /** What this caller may rename: a live, ordinary record, and for a delegated caller never its own or the operator's. */
  #assertMayRenameDevice(
    deviceId: string,
    approval: DeviceAccessApproval,
  ): StoredDevice {
    const device = this.#registry.devices.find((item) => item.id === deviceId);
    if (!device || device.pendingEnrollmentId !== undefined)
      throw new DevicePairingError('device_not_found');
    if (
      approval.kind === 'device-access' &&
      !this.#delegatedRenameMayTarget(approval.credential, device)
    )
      throw new DevicePairingError('approval_requires_operator');
    if (device.revokedAt !== null)
      throw new DevicePairingError('device_revoked');
    return device;
  }

  /**
   * What a delegated caller (a device admitted by an explicit `access:devices`
   * grant, a host-issued browser or an owner device) may rename, whatever its
   * own standing: an ordinary device record and nothing else. Never a
   * delegation, never the operator's own credentials (a host-issued browser or
   * the desktop's local grant, both stamped `home-possession`), and never the
   * caller itself, so a name cannot be used to relabel the record that holds
   * the authority. The operator's own approvals are not limited here.
   */
  #delegatedRenameMayTarget(
    callerCredential: string,
    target: StoredDevice,
  ): boolean {
    return (
      target.kind === 'device' &&
      target.locality !== 'home-possession' &&
      this.identifyDevice(callerCredential)?.id !== target.id
    );
  }

  /**
   * The names live devices and still-open pairing requests already hold. With
   * a `clientInstanceId` and provenance, a device or request that the new
   * request would replace does not reserve its name (see
   * {@link DevicePairingService.requestPairing}).
   */
  #reservedDeviceNames(
    input: {
      clientInstanceId?: string;
      provenance?: PairingProvenance;
      requestedBinding?: ReplacementBinding;
      excludeOfferId?: string;
      excludeDeviceId?: string;
    } = {},
  ): Set<string> {
    const { clientInstanceId, provenance, requestedBinding, excludeOfferId } =
      input;
    const existingNames = new Set(
      this.#registry.devices
        .filter(
          (device) =>
            device.id !== input.excludeDeviceId &&
            device.revokedAt === null &&
            (!clientInstanceId ||
              !provenance ||
              device.clientInstanceId !== clientInstanceId ||
              !isSameReplacementDomain(device, provenance, requestedBinding)),
        )
        .map((device) => device.name),
    );
    const now = this.#now();
    for (const offer of this.#offers.values()) {
      if (offer.offerId === excludeOfferId || offer.expiresAt <= now) continue;
      if (offer.status !== 'requested' && offer.status !== 'confirmed') {
        continue;
      }
      if (
        offer.request &&
        (!clientInstanceId ||
          !provenance ||
          offer.clientInstanceId !== clientInstanceId ||
          !isSameReplacementDomain(
            {
              ...offer.request,
              principalBinding:
                offer.status === 'confirmed'
                  ? offer.principalBinding
                  : offer.request.requireAccountBinding
                    ? accountCandidateIdentity(offer.request.accountCandidate)
                    : undefined,
            },
            provenance,
            requestedBinding,
          ))
      ) {
        existingNames.add(offer.request.deviceName);
      }
    }
    return existingNames;
  }

  #uniqueDeviceName(
    name: string,
    clientInstanceId?: string,
    provenance?: PairingProvenance,
    requestedBinding?: ReplacementBinding,
    excludeOfferId?: string,
  ): string {
    const existingNames = this.#reservedDeviceNames({
      clientInstanceId,
      provenance,
      requestedBinding,
      excludeOfferId,
    });
    const free = firstFreeName(name, existingNames);
    if (free === null) throw new DevicePairingError('invalid_request');
    return free;
  }

  /**
   * The device making something that ends with it (a token): active now,
   * recorded with whose device it is.
   */
  #deviceMaker(deviceId: string): PreparedBy {
    const device = this.#registry.devices.find((item) => item.id === deviceId);
    if (!device || device.revokedAt !== null)
      throw new DevicePairingError('device_revoked');
    const generation = this.#provenance.makerGeneration(deviceId);
    return {
      deviceId,
      owner: this.#deviceOwnerKey(device),
      ...(generation > 0 ? { generation } : {}),
    };
  }

  /**
   * What became of the device that made something, read on every use.
   *
   * - `current`: still active, still the same owner's.
   * - `ended`: its end is on record. It was removed, given to somebody else, or
   *   became another Station's connection, so what it made ends (RD-10).
   * - `unknown`: the device is awaiting confirmation or its record is
   *   missing or older. It opens nothing and nothing is deleted for it.
   */
  makerStanding(maker: PreparedBy): 'current' | 'ended' | 'unknown' {
    const state = this.#makerState(maker);
    return state === 'unconfirmed' ? 'unknown' : state;
  }

  #makerState(
    maker: PreparedBy,
  ): 'current' | 'ended' | 'unknown' | 'unconfirmed' {
    const made = maker.generation ?? 0;
    const generation = this.#provenance.makerGeneration(maker.deviceId);
    if (generation > made) return 'ended';
    const device = this.#registry.devices.find(
      (item) => item.id === maker.deviceId,
    );
    if (!device) return 'unknown';
    if (device.revokedAt !== null || device.kind !== 'device') return 'ended';
    // It was a Station's before, says the maker's record, but nothing here does.
    if (made > generation) return 'unknown';
    const owner = this.#deviceOwnerKey(device);
    if (owner === maker.owner)
      return this.#ownerConfirmation(device) === 'unconfirmed'
        ? 'unconfirmed'
        : 'current';
    const operators = (key: string) =>
      key === 'operator' || this.isOperatorOwnedPrincipalId(key);
    // "It's mine" takes the operator's own login off their device.
    if (operators(owner) && operators(maker.owner)) return 'current';
    return this.#ownerChangeRecorded(device, maker.owner) ? 'ended' : 'unknown';
  }

  /** Whether it is on record that a device went from `before` to its owner now. */
  #ownerChangeRecorded(device: StoredDevice, before: string): boolean {
    const login = deviceLogin(device);
    if (!device.principalBinding && login === undefined) return false;
    // From one person to another: the list of devices says so itself.
    if (before !== 'operator' && !this.isOperatorOwnedPrincipalId(before))
      return true;
    return login === undefined || this.whoseLogin(login) === 'anothers';
  }

  /** Whether what a device made may still be used. */
  deviceMakerCurrent(maker: PreparedBy): boolean {
    return this.makerStanding(maker) === 'current';
  }

  /** Records which device makes something that ends with it. */
  deviceMakerFor(deviceId: string): PreparedBy {
    return this.#deviceMaker(deviceId);
  }

  /** Whose a device is, for an owner change: its person, or the operator. */
  #deviceOwnerKey(device: StoredDevice): string {
    if (device.principalBinding)
      return principalForDeviceBinding(device.principalBinding).id;
    const login = deviceLogin(device);
    return login !== undefined && this.whoseLogin(login) === 'anothers'
      ? `${TAILNET_PRINCIPAL_PREFIX}${login}`
      : 'operator';
  }

  /**
   * Whether a device still holds the right it used to prepare access: making
   * a pairing code (`credentialMayManagePairing`: the host browser session or
   * owner standing) or approving a request (that, or `access:approve`). An
   * unconfirmed legacy device holds neither.
   */
  #deviceMayStill(device: StoredDevice, right: 'manage' | 'approve'): boolean {
    if (
      device.revokedAt !== null ||
      device.kind !== 'device' ||
      this.#ownerConfirmation(device) === 'unconfirmed'
    )
      return false;
    const scope = this.#capScope(publicDevice(device));
    const manages =
      this.#storedDeviceHasOwnerStanding(device) ||
      (device.locality === 'home-possession' &&
        device.mintKind === 'ui-bootstrap' &&
        pairingScopeIncludes(scope, PAIRING_SCOPE_ACCESS_MANAGE));
    return (
      manages ||
      (right === 'approve' &&
        pairingScopeIncludes(scope, PAIRING_SCOPE_ACCESS_APPROVE))
    );
  }

  /** Records the device preparing access, which must hold the right now. */
  #preparedBy(deviceId: string, right: 'manage' | 'approve'): PreparedBy {
    const device = this.#registry.devices.find((item) => item.id === deviceId);
    if (!device || !this.#deviceMayStill(device, right))
      throw new DevicePairingError('approval_requires_operator');
    return { deviceId, owner: this.#deviceOwnerKey(device) };
  }

  /** Whether the device that prepared this access still backs it. */
  #preparedStillBacked(
    prepared: PreparedBy | undefined,
    right: 'manage' | 'approve',
  ): boolean {
    if (!prepared) return true;
    const device = this.#registry.devices.find(
      (item) => item.id === prepared.deviceId,
    );
    return (
      device !== undefined &&
      this.#deviceOwnerKey(device) === prepared.owner &&
      this.#deviceMayStill(device, right)
    );
  }

  #offerBacked(offer: PairingOfferState): boolean {
    return (
      this.#preparedStillBacked(offer.madeBy, 'manage') &&
      this.#preparedStillBacked(offer.approvedBy, 'approve')
    );
  }

  /** Checked again at each use, so a missed cancel is not enough to get in. */
  #assertOfferBacked(offer: PairingOfferState): void {
    if (this.#offerBacked(offer)) return;
    offer.status = 'cancelled';
    offer.matchNumber = undefined;
    throw new DevicePairingError('offer_unavailable');
  }

  /** Cancels every code and request whose preparing device no longer backs it. */
  #cancelUnbackedOffers(): void {
    for (const offer of this.#offers.values()) {
      if (
        (offer.madeBy || offer.approvedBy) &&
        offer.status !== 'used' &&
        offer.status !== 'cancelled' &&
        !this.#offerBacked(offer)
      ) {
        offer.status = 'cancelled';
        offer.matchNumber = undefined;
      }
    }
  }

  /**
   * What a device that prepared this access may still hand out: the scope,
   * capped at that device's own effective scope now. The approver decides
   * for an approved request; the maker for a code it made ready to use.
   */
  #cappedToMaker(offer: PairingOfferState, scope: string): string {
    const prepared =
      offer.approvedBy ??
      (offer.approvalMode === 'preapproved' ? offer.madeBy : undefined);
    if (!prepared) return scope;
    const device = this.#registry.devices.find(
      (item) => item.id === prepared.deviceId,
    );
    const own = device ? this.#capScope(publicDevice(device)) : '';
    const kept = PAIRING_SCOPES.filter(
      (token) =>
        pairingScopeIncludes(scope, token) && pairingScopeIncludes(own, token),
    );
    if (kept.length === 0) throw new DevicePairingError('offer_unavailable');
    return kept.join(' ');
  }

  #activeOffer(offerId: string): PairingOfferState {
    const offer = this.#offers.get(offerId);
    if (!offer) throw new DevicePairingError('invalid_offer');
    this.#ensureNotExpired(offer);
    return offer;
  }

  #activeOfferForManualCode(proof: string): PairingOfferState {
    this.#pruneOffers();
    const normalized = proof.toUpperCase();
    const offer = [...this.#offers.values()].find(
      (candidate) =>
        candidate.status === 'open' &&
        equalSecret(normalized, candidate.manualCode),
    );
    if (!offer) throw new DevicePairingError('invalid_offer');
    return offer;
  }

  #ensureNotExpired(offer: PairingOfferState): void {
    if (offer.expiresAt <= this.#now()) {
      this.#offers.delete(offer.offerId);
      throw new DevicePairingError('offer_expired');
    }
  }

  #pruneOffers(): void {
    for (const offer of this.#offers.values()) {
      if (offer.expiresAt <= this.#now()) this.#offers.delete(offer.offerId);
    }
  }

  #publicOffer(offer: PairingOfferState): DevicePairingOffer {
    return {
      protocolVersion: offer.protocolVersion,
      environmentId: offer.environmentId,
      offerId: offer.offerId,
      challenge: offer.challenge,
      manualCode: offer.manualCode,
      endpoint: offer.endpoint,
      scope: offer.scope,
      expiresAt: offer.expiresAt,
      kind: offer.kind,
    };
  }

  #loadRegistry(): DeviceRegistry {
    if (!existsSync(this.#registryPath)) {
      this.#registryWasMissing = true;
      return {
        schemaVersion: REGISTRY_SCHEMA_VERSION,
        environmentId: this.#environmentId,
        devices: [],
      };
    }
    const parsed = readRegistryFile(this.#registryPath);
    const registry = validateRegistry(parsed, this.#environmentId);
    // #6019: host-enrolled devices are ordinary records here; what makes
    // them host-enrolled is read from the file beside the registry.
    const bindings = readHostEnrolledDevices(this.#hostEnrolledPath);
    for (const device of registry.devices) {
      const binding = bindings.get(device.id);
      if (
        !binding ||
        device.locality !== undefined ||
        device.mintKind !== undefined
      ) {
        continue;
      }
      device.locality = 'home-possession';
      device.mintKind = binding.mintKind;
      device.hostEnrollment = binding;
    }
    this.#hostEnrolledWritten = serializeHostEnrolledDevices(
      new Map(
        registry.devices.flatMap((device) =>
          device.hostEnrollment
            ? [[device.id, device.hostEnrollment] as const]
            : [],
        ),
      ),
    );
    const rawDevices = Array.isArray((parsed as { devices?: unknown })?.devices)
      ? ((parsed as { devices: Array<{ scope?: unknown }> }).devices ?? [])
      : [];
    // validateRegistry maps devices 1:1 without reordering, so index-aligned
    // comparison against the pre-migration raw scope is safe here.
    this.#pendingRegistryMigrationPersist =
      (parsed as { schemaVersion?: unknown }).schemaVersion !==
        REGISTRY_SCHEMA_VERSION ||
      rawDevices.some((device) => device.scope === DEVICE_PAIRING_SCOPE) ||
      // The retired pre-release native push field: rewrite now, so the file
      // an older Station may read next is clean without waiting for an
      // unrelated write.
      rawDevices.some((device) => Object.hasOwn(device, 'nativePush')) ||
      // The same for a built pre-release revision's `nameSettled` marker,
      // which an earlier release's validator refuses. Rollback is supported
      // to released builds only: an intermediate build of this work was never
      // released, and is not a supported rollback target, so the cleanup does
      // not try to keep that build's marker protection.
      rawDevices.some((device) => Object.hasOwn(device, 'nameSettled'));
    return registry;
  }

  #persistRegistry(registry: DeviceRegistry = this.#registry): void {
    // Before a new list takes the lost one's place, so that no later start
    // takes it for everybody who ever was here.
    if (this.#registryWasMissing && !this.#newHome)
      this.#provenance.rememberDeviceListLost();
    // #6019: the registry keeps a host-enrolled device as an ordinary record
    // an earlier Station can read; its binding goes to the file beside it,
    // written first so a registry never names a binding that is not there.
    const bindings = new Map<string, HostEnrollmentBinding>();
    const stored: DeviceRegistry = {
      ...registry,
      devices: registry.devices.map((device) => {
        if (!device.hostEnrollment) return device;
        // A revoked device never authenticates again, so its binding is
        // dropped rather than kept for as long as the record is listed.
        if (device.revokedAt === null) {
          bindings.set(device.id, device.hostEnrollment);
        }
        const {
          hostEnrollment: _hostEnrollment,
          locality: _locality,
          mintKind: _mintKind,
          ...ordinary
        } = device;
        return ordinary;
      }),
    };
    const serializedBindings = serializeHostEnrolledDevices(bindings);
    if (serializedBindings !== this.#hostEnrolledWritten) {
      writeHostEnrolledDevices(this.#hostEnrolledPath, bindings);
      this.#hostEnrolledWritten = serializedBindings;
    }
    const temporaryPath = join(
      dirname(this.#registryPath),
      `.${REGISTRY_FILE}.${process.pid}.${randomUUID()}.tmp`,
    );
    let descriptor: number | undefined;
    try {
      descriptor = openSync(
        temporaryPath,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        PRIVATE_FILE_MODE,
      );
      if (process.platform !== 'win32')
        fchmodSync(descriptor, PRIVATE_FILE_MODE);
      writeFileSync(
        descriptor,
        `${JSON.stringify(stored)}
`,
        'utf8',
      );
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      renameFileSyncRetrying(temporaryPath, this.#registryPath);
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
      rmSync(temporaryPath, { force: true });
    }
    // The new list knows nothing of who stood in the lost one, and the next
    // start can't tell the two apart.
    if (this.#registryWasMissing) this.#settleTokens();
  }
}

/**
 * Runs an operation on both native push files: the second still runs when
 * the first throws, and the first failure is rethrown after both.
 */
function onBothNativePushFiles<T>(runs: ReadonlyArray<() => T>): T[] {
  const results: T[] = [];
  let failure: { error: unknown } | undefined;
  for (const run of runs)
    try {
      results.push(run());
    } catch (error) {
      failure ??= { error };
    }
  if (failure) throw failure.error;
  return results;
}
