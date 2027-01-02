import {
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  PAIRING_SCOPE_TERMINAL_OPERATE,
  pairingScopeIncludes,
} from '@kontourai/station-contracts/environment-security';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { DEVICE_IDENTITY_PROVIDER } from '../services/identity/identity-source.js';
import { isOperatorPrincipal } from '../services/identity/principal-kinds.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../services/identity/principal-resolver.js';
import { isOperatorInPersonNotAgent } from './coding-authority.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  isNarrowedDevicePrincipal,
} from './runtime-request-security.js';

/**
 * Owner decision RD-1: a paired device's pairing preset narrows its principal
 * and never widens it ("narrower means less", 2026-12-21). RD-2 says whose a
 * device is: one approved without naming a person is the operator's. It does
 * not say what that device may do. Before RD-2 such a device was its own
 * `human:device:<id>` principal and every "is this the operator?" check
 * refused it, so a principal-only check would now widen a narrow preset.
 *
 * So for what only the operator does in person (managing plugins, answering a
 * pending request, saying a device is theirs, giving a device owner
 * standing), being the operator through a paired device is not enough: the
 * device also needs owner standing (orchestration plus the host shell). The
 * operator at the host, the Station app, the operator credential and
 * session, and a device paired with the standard preset are unaffected. The
 * owner decided on 2026-12-21 that their own narrower-paired devices cannot
 * manage plugins.
 *
 * Whether `request` came through a paired device without owner standing.
 */
export function isNarrowedDeviceRequest(request: Request): boolean {
  return isNarrowedDevicePrincipal(
    getRuntimeAuthenticatedRequestPrincipal(request),
  );
}

/**
 * The operator acting in person: the operator credential, this computer's
 * own sessions (the Station app, the host browser) or a device with owner
 * standing, and never an agent. A narrowed device is not. The check for an
 * operator-only action that reads the request rather than a principal.
 */
export function isOperatorActingInPerson(request: Request): boolean {
  return isOperatorInPersonNotAgent(request);
}

/**
 * Whether a recorded principal id is the operator's own id. The shared
 * owner answer (`isOperatorOwner`) starts here and adds the ids of the
 * operator's devices; it reads a record, never a request.
 */
export function isLocalOperatorPrincipalId(principalId: string): boolean {
  return principalId === LOCAL_OPERATOR_PRINCIPAL_ID;
}

/**
 * The change rule's operator (`canChangeSessionForCommand`): the operator
 * with full standing, not reached through a narrowed device, who may change
 * every Session they may read.
 */
export function isOperatorWithFullStanding(
  principalId: string,
  narrowed: boolean,
): boolean {
  return principalId === LOCAL_OPERATOR_PRINCIPAL_ID && !narrowed;
}

/** The operator's principal, not reached through a narrowed device. */
export function isOperatorWithStanding(
  request: Request,
  principalId: string,
): boolean {
  return isOperatorPrincipal(principalId) && !isNarrowedDeviceRequest(request);
}

/**
 * Whether a device granted `scope` with no person binding would hold owner
 * standing (`DevicePairingService.credentialHasOwnerStanding`): a host shell
 * and orchestration. A narrowed device may not make such a device, by
 * approval or rescope.
 */
export function grantsOwnerStanding(scope: string): boolean {
  return (
    pairingScopeIncludes(scope, PAIRING_SCOPE_ORCHESTRATION_OPERATE) &&
    pairingScopeIncludes(scope, PAIRING_SCOPE_TERMINAL_OPERATE)
  );
}

/**
 * The principal an operator-only action acts as: `principalId`, except that
 * the operator reached through a narrowed device acts as that device itself
 * (`human:device:<id>`, a non-operator with no Project access), as an
 * unconfirmed device does. The one check every operator-only answer path
 * shares.
 */
export function operatorOnlyPrincipalId(
  request: Request,
  principalId: string,
): string {
  if (!isOperatorPrincipal(principalId) || !isNarrowedDeviceRequest(request))
    return principalId;
  const deviceId =
    getRuntimeAuthenticatedRequestPrincipal(request)?.deviceId ?? 'unknown';
  return humanPrincipal(DEVICE_IDENTITY_PROVIDER, deviceId, deviceId).id;
}
