/**
 * #5868: whether a request has the Station owner's standing, for the
 * milestone feed's admission.
 *
 * The feed admits one reader, the Station's operator. This is half of that
 * admission: the owner standing the auth boundary bound to the request, read
 * again from the pairing owner now, so a revoke, a rebind or a narrowed grant
 * applies to the very next request. The other half is that the request
 * resolves to the operator (`resolvePrincipal` in the route): standing from
 * one credential never admits a request that resolves to someone else.
 */
import { isOperatorInPersonNotAgent } from '../../security/coding-authority.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';

/** What the live owner-standing check reads from the pairing owner. */
interface OperatorStandingSecurity {
  verifyOperatorCredential(credential: string): boolean;
  credentialLocality(credential: string): 'home-possession' | undefined;
  credentialHasOwnerStanding(credential: string): boolean;
}

/**
 * Whether a request has the Station owner's standing, as the records stand
 * at the moment it is asked: the operator's own credential, a credential
 * minted by home possession, or one of the owner's own devices
 * (`credentialHasOwnerStanding`: tied to no person, with a host shell and
 * the right to drive work). Never an agent, a delegation, a personal token
 * or a device tied to a person. Anything it cannot read is a refusal.
 */
export function createOperatorStanding(
  security: OperatorStandingSecurity,
): (request: Request) => boolean {
  return (request) => {
    // What the auth boundary bound when the request arrived.
    if (!isOperatorInPersonNotAgent(request)) return false;
    const principal = getRuntimeAuthenticatedRequestPrincipal(request);
    if (principal?.kind !== 'credential') return false;
    try {
      if (principal.authority === 'operator-credential')
        return security.verifyOperatorCredential(principal.credential) === true;
      if (principal.authority !== 'device-credential') return false;
      return principal.locality === 'home-possession'
        ? security.credentialLocality(principal.credential) ===
            'home-possession'
        : security.credentialHasOwnerStanding(principal.credential) === true;
    } catch {
      return false;
    }
  };
}
