import {
  isPairingScopeSubset,
  type PairedDevice,
  type WebPushSubscription,
} from '@kontourai/station-contracts';
import {
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  PAIRING_SCOPE_ORCHESTRATION_READ,
  pairingScopeIncludes,
} from '@kontourai/station-contracts/environment-security';
import {
  humanPrincipal,
  type PrincipalRef,
} from '@kontourai/station-contracts/principal';
import type { StoredPersonalToken } from '../access/personal-token-store.js';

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
  /**
   * PRIVATE — mint-time proof that issuance presented the local-grant
   * secret or a direct-loopback UI-bootstrap (no proxy attestation).
   * Never client-supplied; never copied onto the public PairedDevice wire.
   */
  locality?: 'home-possession';
  /**
   * PRIVATE — WHICH home-possession mint path issued this credential
   * (archive#3677 PR 3). `local-grant` means the per-boot owner-only secret
   * FILE was read and presented — a proof no browser/webview JS context can
   * produce, which is exactly why the native consent broker keys on it:
   * `locality` alone also covers the UI-bootstrap mint, whose credential
   * lives IN browser JS on the host, where same-origin plugin code runs.
   * Never client-supplied; never copied onto the public PairedDevice wire.
   */
  mintKind?: 'local-grant' | 'ui-bootstrap';
  /** PRIVATE — changes whenever home-control scope membership changes. */
  homeControlGrantRevision?: number;
  /** PRIVATE — removed in the same write that withdraws room participation. */
  sharedTaskGrantId?: string;
  /** PRIVATE, durable owner of a Device created by relay enrollment. */
  relayEnrollmentId?: string;
  /** PRIVATE admission fence cleared only after the signed activation ACK. */
  pendingEnrollmentId?: string;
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
export function personalTokenDevice(token: StoredPersonalToken): PairedDevice {
  return {
    id: token.id,
    name: token.name,
    scope: token.scope,
    kind: 'device',
    credentialKind: 'personal-token',
    principalBinding: structuredClone(token.binding),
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
