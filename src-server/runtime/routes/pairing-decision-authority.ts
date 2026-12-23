import {
  deviceRequestedExtraScopes,
  parsePairingScope,
} from '@kontourai/station-contracts/environment-security';
import { isProtectedPairingPromotionScope } from '../../services/ssh/device-pairing-service.js';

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
  /** The owner acting, never an agent: who may see this machine's load here. */
  ownerInPerson: boolean;
}

interface PairingDecisionRequest {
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
  // Full access or running commands is the operator's, a local grant's or an
  // owner device's to approve; a device holding only `access:approve` may
  // approve the rest.
  const asksForExtras = deviceRequestedExtraScopes(request.scope).length > 0;
  const mayKeepExtras =
    caller.operatorCredential ||
    caller.localGrant ||
    caller.ownerDevice ||
    caller.hostBrowser;
  const approve = !asksForExtras || mayKeepExtras;
  return {
    approve,
    deny,
    ...(approve ? { numberEntry: 'here' } : {}),
    ...(approve && request.kind === 'delegation' && caller.ownerInPerson
      ? { mayShareLoad: true }
      : {}),
  };
}
