import { getRuntimeAuthenticatedRequestPrincipal } from './runtime-request-security.js';

/**
 * The operator's own proof on a request: the operator credential, an
 * operator session, or this computer itself (home possession). Such a request
 * is the operator whatever account is signed in alongside, so
 * the account service sets the account aside for it (`installOperatorProof`)
 * and every reader of the account agrees. A hosted Station has no operator.
 *
 * The runtime installs exactly this; a test harness that rebuilds the
 * runtime's pieces installs it too, or its answers differ from the runtime's.
 */
export function isOperatorOwnProof(
  request: Request,
  options: { hosted: boolean },
): boolean {
  if (options.hosted) return false;
  const runtime = getRuntimeAuthenticatedRequestPrincipal(request);
  return (
    runtime !== undefined &&
    runtime.kind !== 'internal' &&
    (runtime.authority === 'operator-credential' ||
      runtime.authority === 'operator-session' ||
      runtime.locality === 'home-possession')
  );
}
