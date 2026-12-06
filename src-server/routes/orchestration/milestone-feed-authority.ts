/**
 * #5868: what one milestone read's authority rests on, captured as the
 * request arrives and asked again as its response is assembled.
 *
 * It is the authority observation other delayed reads already use
 * (`services/identity/authority-observation.ts`): the credential and whether
 * it still passes this route, its granted scope, the paired device and its
 * person binding, and whether a deployment account's signed-in session
 * backed the person. To that it adds the account session's own witness
 * (`captureCurrentSession`), which can be asked without waiting, so the last
 * check before a body is serialized also sees an account that signed out or
 * was disabled while its pairing credential stayed good.
 *
 * It answers an operator or device credential. Anything else is refused as
 * the observation refuses it, `authentication_required`.
 */
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import type { RuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import {
  type AuthorityObservationDeploymentAuthentication,
  AuthorityObservationRejected,
  type AuthorityObservationRequestContext,
  type AuthorityObservationSecurity,
  assertAuthorityObservationLocalCurrent,
  captureAuthorityObservation,
  revalidateAuthorityObservation,
} from '../../services/identity/authority-observation.js';
import type {
  MilestoneAuthorityRefusal,
  MilestoneReaderAuthority,
} from './milestone-feed.js';

interface MilestoneReaderAuthorityDeps {
  security: AuthorityObservationSecurity;
  /** The deployment's account service, when the Station has accounts. */
  deploymentAuthentication?: AuthorityObservationDeploymentAuthentication & {
    service: { captureCurrentSession(request: Request): () => boolean };
  };
  runtimePrincipal(
    request: Request,
  ): RuntimeAuthenticatedRequestPrincipal | undefined;
  /** The canonical owner (`resolveOrchestrationRequestPrincipal`). */
  resolveRequestPrincipal(
    context: AuthorityObservationRequestContext,
  ): PrincipalRef;
}

const refusalOf = (error: unknown): MilestoneAuthorityRefusal => {
  if (error instanceof AuthorityObservationRejected)
    return { status: error.status, code: error.code };
  throw error;
};

/** Capture one request's authority, or the refusal that answers it. */
export function createMilestoneReaderAuthority(
  deps: MilestoneReaderAuthorityDeps,
): (
  context: AuthorityObservationRequestContext,
) => Promise<MilestoneReaderAuthority | MilestoneAuthorityRefusal> {
  return async (context) => {
    const request = context.req.raw;
    const { security, deploymentAuthentication } = deps;
    try {
      const captured = await captureAuthorityObservation({
        context,
        request,
        runtimePrincipal: deps.runtimePrincipal(request),
        security,
        ...(deploymentAuthentication ? { deploymentAuthentication } : {}),
        resolveRequestPrincipal: deps.resolveRequestPrincipal,
      });
      const accountSession = captured.accountWasAuthenticated
        ? deploymentAuthentication?.service.captureCurrentSession(request)
        : undefined;
      const assertNow = () => {
        assertAuthorityObservationLocalCurrent({ request, captured, security });
        // The session that backed the person is gone: signed out, expired,
        // or its account disabled.
        if (captured.accountWasAuthenticated && accountSession?.() !== true)
          throw new AuthorityObservationRejected(
            401,
            'authentication_required',
          );
      };
      assertNow();
      return {
        userId: captured.envelope.principal.id,
        revalidate: async () => {
          try {
            await revalidateAuthorityObservation({
              request,
              captured,
              security,
              ...(deploymentAuthentication ? { deploymentAuthentication } : {}),
            });
            assertNow();
            return undefined;
          } catch (error) {
            return refusalOf(error);
          }
        },
        refusalNow: () => {
          try {
            assertNow();
            return undefined;
          } catch (error) {
            return refusalOf(error);
          }
        },
      };
    } catch (error) {
      return refusalOf(error);
    }
  };
}
