import {
  type DevicePairingOwnerChoice,
  type DevicePairingRequest,
  deviceRequestedExtraScopes,
  type PairingScope,
  pairingScopeIncludes,
  parsePairingScope,
} from '@kontourai/station-contracts/environment-security';
import { requestMayBeAnAgent } from '../../security/coding-authority.js';
import { isOperatorActingInPerson } from '../../security/narrowed-operator-device.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  isCurrentDesktopOperator,
  isDesktopOperatorMintKind,
} from '../../security/runtime-request-security.js';
import { deviceBoundPrincipal } from '../../services/access/device-binding-principal.js';
import { deviceLogin } from '../../services/access/station-people.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import {
  type DevicePairingService,
  isProtectedPairingPromotionScope,
} from '../../services/ssh/device-pairing-service.js';

/**
 * Who a pending access request can be approved or denied by, said once per
 * request and per action with the rules `POST /api/pairing/requests/:id/confirm`
 * and `DELETE /api/pairing/requests/:id` apply, so the attention read offers
 * Approve or Deny only where that call would succeed. It models those routes'
 * caller and kind rules only: the routes stay the authority and can still
 * refuse (an expired request, an account that cannot be verified).
 */
interface PairingDecisionCaller {
  /** The attested internal principal, which bypasses the boundary. */
  internal: boolean;
  /** A current operator session: decides through the passkey confirmation. */
  operatorSession: boolean;
  /** A verified operator credential. */
  operatorCredential: boolean;
  /**
   * The host-issued browser or an owner device
   * (`DevicePairingService.credentialMayManagePairing`): it manages device
   * access but is held to device grants only, and never a delegation.
   */
  hostBrowser: boolean;
  /** A home-possession credential that may approve device-use grants. */
  localGrant: boolean;
  /** The owner's own device, by live standing. */
  ownerDevice: boolean;
  /**
   * The approver's own effective scope, for every device approver but the
   * operator in person and an owner device: what it approves is capped at
   * it. Absent, uncapped.
   */
  approverScope?: string;
  /**
   * Whether the request would make a device with owner standing on this
   * Station (orchestration plus the host shell, where owner standing is on).
   */
  givesOwnerStanding?: boolean;
  /** The owner acting, never an agent: who may see this machine's load here. */
  ownerInPerson: boolean;
}

interface PairingDecisionRequest {
  pairingRequest?: DevicePairingRequest;
  kind: 'device' | 'delegation';
  scope: string;
  /**
   * A request that needs a person linked is reviewed in the connect dialog,
   * not approved by this call: its Review is offered to whoever may decide.
   */
  requireAccountBinding?: boolean;
}

export function pairingDecisionAuthority(
  caller: PairingDecisionCaller,
  request: PairingDecisionRequest,
): {
  approve: boolean;
  deny: boolean;
  numberEntry?: 'here' | 'passkey-page';
  deviceOwner?: DevicePairingOwnerChoice;
  ownDeviceActsAsOwner?: true;
  ownerHostLogin?: true;
  /**
   * May also let the connecting Station see how busy this machine is. That is
   * the owner's to share, not every approver's.
   */
  mayShareLoad?: true;
} {
  if (caller.internal)
    return { approve: true, deny: true, numberEntry: 'here' };
  const scope = parsePairingScope(request.scope) ?? [];
  const promotes = scope.some(isProtectedPairingPromotionScope);
  if (caller.operatorSession) {
    // The passkey route answers only an ordinary device request and never
    // keeps a protected administration or consent scope. Deny has no kind rule
    // for a session.
    const approve =
      request.requireAccountBinding === true ||
      (request.kind !== 'delegation' && !promotes);
    return {
      approve,
      deny: true,
      ...(approve ? { numberEntry: 'passkey-page' } : {}),
    };
  }
  // A host-issued browser (or an owner device) never decides a delegation, in
  // either direction, and never keeps a protected promotion scope.
  const delegationRefused = caller.hostBrowser && request.kind === 'delegation';
  const deny = !delegationRefused;
  if (request.requireAccountBinding)
    return {
      approve: deny,
      deny,
      ...(deny ? { numberEntry: 'passkey-page' } : {}),
    };
  if (delegationRefused || (caller.hostBrowser && promotes))
    return { approve: false, deny };
  // Full access, running commands, or a host shell that would give the new
  // device owner standing is the operator's, a local grant's or an owner
  // device's to approve (RD-1: a narrower device never widens its
  // principal); a device holding only `access:approve` may approve the rest.
  const asksForExtras =
    deviceRequestedExtraScopes(request.scope).length > 0 ||
    caller.givesOwnerStanding === true;
  const mayKeepExtras =
    caller.operatorCredential ||
    caller.localGrant ||
    caller.ownerDevice ||
    caller.hostBrowser;
  // A device can't hand out what it doesn't hold.
  const withinApprover =
    caller.approverScope === undefined ||
    scope.every((token) =>
      pairingScopeIncludes(caller.approverScope!, token as PairingScope),
    );
  const approve = (!asksForExtras || mayKeepExtras) && withinApprover;
  return {
    approve,
    deny,
    ...(approve ? { numberEntry: 'here' } : {}),
    ...(approve && request.kind === 'delegation' && caller.ownerInPerson
      ? { mayShareLoad: true }
      : {}),
  };
}

// Until Tailscale answers, an older phone can still have its previous
// access. It cannot decide whose a login or a device is on that basis.
export function ownerLoginUnconfirmed(
  request: Request,
  pairing: DevicePairingService,
): boolean {
  const actor = getRuntimeAuthenticatedRequestPrincipal(request);
  if (
    actor?.authority !== 'device-credential' ||
    actor.locality === 'home-possession'
  )
    return false;
  const device = pairing.identifyDevice(actor.credential);
  if (
    !device ||
    device.kind !== 'device' ||
    device.principalBinding ||
    device.credentialKind === 'personal-token'
  )
    return false;
  const login = deviceLogin(device);
  return login !== undefined && pairing.whoseLogin(login) !== 'owners';
}

export function isConfirmedOwnerDevice(
  request: Request,
  pairing: DevicePairingService,
): boolean {
  const actor = getRuntimeAuthenticatedRequestPrincipal(request);
  if (
    actor?.authority !== 'device-credential' ||
    actor.standing !== 'owner-device' ||
    !isOperatorActingInPerson(request) ||
    !pairing.credentialHasOwnerStanding(actor.credential)
  )
    return false;
  return !ownerLoginUnconfirmed(request, pairing);
}

/** Only for an ordinary device's own verified requester. The caller must
 * separately pass the approval and scope checks for this request. */
export function pairingLoginAuthority(
  request: Request,
  pairing: DevicePairingService,
  verifyOperator?: (credential: string) => boolean,
) {
  const actor = getRuntimeAuthenticatedRequestPrincipal(request);
  if (
    !actor ||
    requestMayBeAnAgent(request) ||
    actor.deviceKind === 'delegation'
  )
    return undefined;
  const owner = {
    kind: 'owner' as const,
    principalId: LOCAL_OPERATOR_PRINCIPAL_ID,
  };
  if (actor.authority === 'operator-credential')
    return verifyOperator?.(actor.credential) === true ? owner : undefined;
  if (actor.authority !== 'device-credential') return undefined;
  const device = pairing.identifyDevice(actor.credential);
  if (!device || device.credentialKind === 'personal-token') return undefined;
  const bound = deviceBoundPrincipal(device);
  if (bound.kind === 'person')
    return { kind: 'person' as const, principalId: bound.principal.id };
  if (bound.kind !== 'operator') return undefined;
  if (actor.locality === 'home-possession') {
    if (pairing.credentialLocality(actor.credential) !== 'home-possession')
      return undefined;
    if (
      isDesktopOperatorMintKind(actor.mintKind) &&
      (actor.mintKind === 'desktop-host'
        ? isCurrentDesktopOperator(request, pairing)
        : pairing.credentialMintKind(actor.credential) === actor.mintKind)
    )
      return { ...owner, desktop: true };
    return actor.mintKind === 'ui-bootstrap' &&
      pairing.isHostBrowserSessionCredential(actor.credential)
      ? owner
      : undefined;
  }
  return isConfirmedOwnerDevice(request, pairing) ? owner : undefined;
}

export function pairingDeviceOwnerChoice(
  request: DevicePairingRequest,
  pairing: DevicePairingService,
  authority: ReturnType<typeof pairingLoginAuthority>,
  person: boolean,
): DevicePairingOwnerChoice | undefined {
  if (request.kind === 'delegation' || request.accountCandidate)
    return undefined;
  const login = pairing.approvalLogin(request);
  if (!login || login.whose === 'owners')
    return person ? 'operator-required' : 'operator';
  if (!authority) return 'operator-required';
  if (authority.kind === 'person' || login.whose === 'anothers')
    return 'person';
  return 'ask';
}
