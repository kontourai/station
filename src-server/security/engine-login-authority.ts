/**
 * Who may sign an engine in, as one predicate shared by every route that
 * offers or runs a sign-in: the ACP sign-in view, the account-login routes and
 * the accounts read that tells a screen whether to offer the action. A read and
 * the route it advertises cannot disagree because they ask the same function.
 */

import {
  PAIRING_SCOPE_ENGINE_LOGIN,
  pairingScopeIncludes,
} from '@kontourai/station-contracts/environment-security';
import {
  isOperatorInPersonNotAgent,
  requestMayBeAnAgent,
} from './coding-authority.js';
import { grantedPairingScope } from './pairing-route-scopes.js';
import { getRuntimeAuthenticatedRequestPrincipal } from './runtime-request-security.js';

type RequestContext = Parameters<typeof grantedPairingScope>[0] & {
  req: { raw: Request };
};

/** A device granted `engine:login`, never an agent. */
function hasExplicitEngineLogin(c: RequestContext): boolean {
  const request = c.req.raw;
  if (requestMayBeAnAgent(request)) return false;
  const scope = grantedPairingScope(c);
  return (
    !!getRuntimeAuthenticatedRequestPrincipal(request) &&
    scope !== undefined &&
    pairingScopeIncludes(scope, PAIRING_SCOPE_ENGINE_LOGIN)
  );
}

/**
 * May start a sign-in, answer it and cancel it: the operator in person (the
 * operator credential, or the person at the host through home possession, or an
 * owner's own device), or a device granted `engine:login`. Never an agent and
 * never a read-only device.
 */
export function maySignInEngines(c: RequestContext): boolean {
  const request = c.req.raw;
  if (requestMayBeAnAgent(request)) return false;
  if (isOperatorInPersonNotAgent(request)) return true;
  return hasExplicitEngineLogin(c);
}

/**
 * May sign in a saved credential profile. Narrower than
 * {@link maySignInEngines}: the person at the host reaches an engine's default
 * account (the one chats run on) from Home, but a saved profile still needs the
 * operator credential or an explicit `engine:login` grant, as before.
 */
export function maySignInSavedProfile(c: RequestContext): boolean {
  const request = c.req.raw;
  if (requestMayBeAnAgent(request)) return false;
  const principal = getRuntimeAuthenticatedRequestPrincipal(request);
  if (
    principal?.kind === 'credential' &&
    principal.authority === 'operator-credential'
  )
    return true;
  return hasExplicitEngineLogin(c);
}
