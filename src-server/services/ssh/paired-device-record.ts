import {
  isPairingScopeSubset,
  type PairedDevice,
  type WebPushSubscription,
} from '@kontourai/station-contracts';
import {
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  PAIRING_SCOPE_ORCHESTRATION_READ,
  pairingScopeIncludes,
  parsePairingScope,
} from '@kontourai/station-contracts/environment-security';
import {
  humanPrincipal,
  type PrincipalRef,
} from '@kontourai/station-contracts/principal';
import type {
  CredentialLocality,
  CredentialMintKind,
} from '../../security/runtime-request-security.js';
import type { StoredPersonalToken } from '../access/personal-token-store.js';
import type { HostEnrollmentBinding } from './host-enrolled-devices.js';

export function holdsSharedTaskScopes(scope: string): boolean {
  return (
    pairingScopeIncludes(scope, PAIRING_SCOPE_ORCHESTRATION_READ) &&
    pairingScopeIncludes(scope, PAIRING_SCOPE_ORCHESTRATION_OPERATE)
  );
}

export interface StoredDevice extends PairedDevice {
  credentialHash: string;
  /** PRIVATE bearer aliases for the same approved Device ID. */
  credentialAliases?: StoredCredentialAlias[];
  /** PRIVATE — never surfaced through publicDevice()/PairedDevice. */
  clientInstanceId?: string;
  /** PRIVATE — never surfaced through publicDevice()/PairedDevice. */
  pushSubscription: WebPushSubscription | null;
  /** Server-stamped proof of host possession. Never accept or expose it on the wire. */
  locality?: CredentialLocality;
  /** Native consent requires the owner-file proof. Browser bootstrap alone is insufficient. */
  mintKind?: CredentialMintKind;
  /** PRIVATE — changes whenever home-control scope membership changes. */
  homeControlGrantRevision?: number;
  /** PRIVATE — removed in the same write that withdraws room participation. */
  sharedTaskGrantId?: string;
  /** PRIVATE, durable owner of a Device created by relay enrollment. */
  relayEnrollmentId?: string;
  /** PRIVATE admission fence cleared only after the signed activation ACK. */
  pendingEnrollmentId?: string;
  /**
   * PRIVATE, and never written to the registry: present on a device issued
   * by host enrollment (#6019), read from `host-enrolled-devices.json`. Such
   * a device authenticates only on the pinned listener, under this pin.
   */
  hostEnrollment?: HostEnrollmentBinding;
}

export interface StoredCredentialAlias {
  id: string;
  credentialHash: string;
  scope: typeof PAIRING_SCOPE_ORCHESTRATION_READ;
  issuedAt: number;
  expiresAt: number;
  revokedAt: number | null;
}

/**
 * The principal a paired DEVICE itself acts as, when no person binding
 * narrows it further. One derivation, read by the personal-conversation
 * family, by {@link DevicePairingService.listKnownPrincipals}, and by nothing
 * that spells it out again — three copies of this expression is how two
 * readers of the same registry end up disagreeing about who a device is.
 */
export function devicePrincipal(device: StoredDevice): PrincipalRef {
  return humanPrincipal('device', device.id, device.name.trim() || device.id);
}

/** The person who requested a pairing, when the approval recorded one. */
export function requesterPrincipal(device: StoredDevice): PrincipalRef | null {
  return device.requester
    ? humanPrincipal(
        device.requester.provider,
        device.requester.login,
        device.requester.login,
      )
    : null;
}

/** #3557: a personal access token, seen as a headless device of its owner. */
/** The part of `scope` that `limit` holds too, in the vocabulary's order. */
export function withinScope(scope: string, limit: string): string {
  return (parsePairingScope(scope) ?? [])
    .filter((token) => pairingScopeIncludes(limit, token))
    .join(' ');
}

export function personalTokenDevice(token: StoredPersonalToken): PairedDevice {
  return {
    id: token.id,
    name: token.name,
    scope: token.scope,
    kind: 'device',
    credentialKind: 'personal-token',
    ...(token.binding
      ? { principalBinding: structuredClone(token.binding) }
      : {}),
    createdAt: token.createdAt,
    issuedAt: token.createdAt,
    ...(token.lastUsedAt !== null ? { lastUsedAt: token.lastUsedAt } : {}),
    activityTracking: 'unobserved-before-activity-tracking',
    lastSeenFrom: null,
    usageCount: null,
    lastActiveDay: null,
    revokedAt: null,
    revocation: { state: 'not-revoked' },
  };
}

export function publicDevice(device: StoredDevice): PairedDevice {
  const {
    credentialHash: _credentialHash,
    credentialAliases: _credentialAliases,
    clientInstanceId: _clientInstanceId,
    pushSubscription: _pushSubscription,
    locality: _locality,
    mintKind: _mintKind,
    homeControlGrantRevision: _homeControlGrantRevision,
    sharedTaskGrantId: _sharedTaskGrantId,
    relayEnrollmentId: _relayEnrollmentId,
    pendingEnrollmentId: _pendingEnrollmentId,
    hostEnrollment: _hostEnrollment,
    ...safe
  } = device;
  return {
    ...safe,
    ...(safe.requester ? { requester: { ...safe.requester } } : {}),
    revocation: { ...safe.revocation },
    ...(safe.principalBinding
      ? { principalBinding: { ...safe.principalBinding } }
      : {}),
  };
}

export function cascadeCredentialAliasRevocation(
  device: StoredDevice,
  revokedAt: number,
): void {
  for (const alias of device.credentialAliases ?? [])
    alias.revokedAt ??= revokedAt;
}

export function narrowCredentialAliasesToParent(
  device: StoredDevice,
  now: number,
) {
  for (const alias of device.credentialAliases ?? []) {
    if (!isPairingScopeSubset(alias.scope, device.scope))
      alias.revokedAt ??= now;
  }
}
