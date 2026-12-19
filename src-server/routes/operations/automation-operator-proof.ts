/**
 * The operator in person may change Automations (#4513) and answer steps
 * without a team assignment (#5869). The runtime uses this same proof for
 * configuration changes and for an agent's rule proposal confirm, so
 * the classification a route test exercises is the one production runs.
 *
 * Refused, each before anything is read from the request body:
 * - a hosted deployment (Automation storage has no tenant binding);
 * - a paired device that is not the operator's own, whatever scopes it holds;
 * - any request that may be an agent's: an agent's tool call, even with the
 *   operator's credential, and a Session's own Station token;
 * - a credential that is no longer current (revoked, signed out, expired).
 */

import {
  isOperatorInPersonNotAgent,
  requestMayBeAnAgent,
} from '../../security/coding-authority.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import type { DeploymentAuthenticationService } from '../../services/identity/deployment-authentication-service.js';
import type { AutomationOperator } from './automations.js';

export interface AutomationOperatorProofDeps {
  /** A hosted deployment has no Automation surface. */
  hosted(): boolean;
  /** Whether the request's authenticated principal is still current. */
  principalCurrent(request: Request): boolean;
  /** The membership authority's operator check; throws when it refuses. */
  membershipOperator(request: Request): Promise<unknown>;
  /** Who the operator is, for the record of what they chose. */
  operatorId(): string;
}

/**
 * Returns the proof `createAutomationRoutes` asks for. The returned
 * `assertCurrent` re-proves everything, and the routes call it again inside
 * their write lock and immediately before an answer is recorded.
 */
export function automationOperatorProof(deps: AutomationOperatorProofDeps) {
  return async (request: Request): Promise<AutomationOperator> => {
    const assertCurrent = async () => {
      if (
        deps.hosted() ||
        !isOperatorInPersonNotAgent(request) ||
        !deps.principalCurrent(request)
      )
        throw new Error('Operator access required');
      await deps.membershipOperator(request);
    };
    await assertCurrent();
    return { id: deps.operatorId(), assertCurrent };
  };
}

export function mayReviewAutomation(request: Request) {
  const caller = getRuntimeAuthenticatedRequestPrincipal(request);
  return (
    !requestMayBeAnAgent(request) &&
    caller?.kind === 'credential' &&
    (caller.authority === 'operator-credential' ||
      (caller.authority === 'device-credential' &&
        caller.deviceKind === 'device'))
  );
}

/** A team answer must retain the same directly authenticated account through the body read. */
export function automationReviewerProof(deps: {
  auth: DeploymentAuthenticationService | undefined;
  memberId(request: Request): Promise<string>;
  principalCurrent(request: Request): boolean;
}) {
  return async (request: Request) => {
    if (!deps.auth) return undefined;
    try {
      const memberId = await deps.memberId(request);
      const session = deps.auth.captureSharedTaskSession(request);
      if (!session || session.principalId !== memberId) return undefined;
      return {
        principalId: session.principalId,
        current: () =>
          !request.signal.aborted &&
          deps.principalCurrent(request) &&
          session.current(),
      };
    } catch {
      return undefined;
    }
  };
}
