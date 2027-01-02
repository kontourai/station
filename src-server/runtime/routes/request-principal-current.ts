import type { MiddlewareHandler } from 'hono';
import {
  isOperatorsOwnDevice,
  type OperatorDeviceRecord,
} from '../../security/coding-authority.js';
import {
  type CurrentRuntimeRequestPrincipalSecurity,
  getRuntimeAuthenticatedRequestPrincipal,
  hasOwnerDeviceStanding,
  isRuntimeRequestPrincipalCurrent,
} from '../../security/runtime-request-security.js';
import type { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';

interface DeviceStanding {
  credentialHasOwnerStanding(credential: string): boolean;
}

/** Only compare standing that admission actually witnessed. Internal work and
 * recovered requests need no live person resolver. */
export function ownerStandingChanged(
  request: Request,
  security: DeviceStanding,
): boolean {
  const principal = getRuntimeAuthenticatedRequestPrincipal(request);
  if (
    principal?.authority !== 'device-credential' ||
    principal.kind === 'internal' ||
    principal.deviceKind === 'delegation' ||
    principal.standing === undefined
  )
    return false;
  return (
    (security.credentialHasOwnerStanding(principal.credential) === true) !==
    hasOwnerDeviceStanding(principal)
  );
}

/** Recheck the route's credential and any device authority used to open it. */
export function createRequestPrincipalChecks(
  security: CurrentRuntimeRequestPrincipalSecurity &
    DeviceStanding & {
      identifyDevice(
        credential: string,
      ): OperatorDeviceRecord | null | undefined;
    },
) {
  const operatorDeviceViewRequests = new WeakSet<Request>();
  const isOwnedOperatorDevice = (request: Request) =>
    isOperatorsOwnDevice(request, (credential) =>
      security.identifyDevice(credential),
    );
  const isRequestPrincipalCurrent = (request: Request) =>
    isRuntimeRequestPrincipalCurrent(request, security) &&
    !ownerStandingChanged(request, security) &&
    (!operatorDeviceViewRequests.has(request) ||
      isOwnedOperatorDevice(request));
  const admitOperatorDeviceView = (request: Request) => {
    if (!isRequestPrincipalCurrent(request) || !isOwnedOperatorDevice(request))
      return false;
    operatorDeviceViewRequests.add(request);
    return true;
  };
  return { isRequestPrincipalCurrent, admitOperatorDeviceView };
}

/**
 * Only the original recipient may finish reading a pending answer. Changes
 * to the same person's rights apply to their next request.
 * A chat still needs a reader to finish its work. An event subscription
 * exists only for this reader and can be cancelled outright.
 */
export function guardOwnerReply(
  security: Pick<
    EnvironmentSecurityService,
    'identifyDevice' | 'devicePairing'
  >,
  kind: 'answer' | 'subscription',
): MiddlewareHandler {
  return async (c, next) => {
    const request = c.req.raw;
    const principal = getRuntimeAuthenticatedRequestPrincipal(request);
    if (
      request.method !== 'POST' ||
      principal?.authority !== 'device-credential' ||
      principal.kind === 'internal' ||
      principal.locality === 'home-possession' ||
      principal.deviceKind === 'delegation'
    )
      return next();

    const recipient = () => {
      try {
        const device = security.identifyDevice(principal.credential);
        if (!device) return null;
        const owner = security.devicePairing.deviceOwner(
          principal.deviceId ?? device.id,
        );
        if (owner?.kind === 'unconfirmed') return null;
        // A token has no registry row. identifyDevice checks its maker.
        return owner?.kind === 'person' ? owner.principalId : owner?.kind;
      } catch {
        return null;
      }
    };
    const original = recipient();
    let lost = original === null;
    let end: (() => void) | undefined;
    const recheck = () => {
      if (lost || recipient() === original) return;
      lost = true;
      end?.();
    };
    // The announcement for a token names the phone that made it.
    const unsubscribe = security.devicePairing.onDeviceAccessChanged(recheck);
    try {
      await next();
    } catch (error) {
      unsubscribe();
      throw error;
    }

    const response = c.res;
    const body = response.body;
    if (!body) {
      unsubscribe();
      return;
    }
    const detach = () => {
      const done =
        kind === 'subscription'
          ? body.cancel()
          : body.pipeTo(new WritableStream());
      // The phone has gone. The producing route handles its own failure.
      void done.catch(() => {});
    };
    recheck();
    if (lost) {
      unsubscribe();
      detach();
      c.res = undefined;
      c.res = c.json({ success: false, error: 'Device access changed.' }, 403);
      return;
    }

    const reader = body.getReader();
    // A token can expire or be revoked without a device announcement.
    // Its lookup reads the token store, so keep it off the per-piece path.
    const timer = setInterval(recheck, 1000);
    timer.unref();
    const finish = () => {
      clearInterval(timer);
      end = undefined;
      unsubscribe();
    };
    const guarded = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          end = () => {
            finish();
            controller.close();
            reader.releaseLock();
            detach();
          };
        },
        async pull(controller) {
          try {
            const chunk = await reader.read();
            if (!end) return;
            if (chunk.done) {
              finish();
              controller.close();
            } else controller.enqueue(chunk.value);
          } catch (error) {
            // Releasing a pending read when access ends rejects it.
            if (!end) return;
            finish();
            controller.error(error);
          }
        },
        cancel(reason) {
          finish();
          return reader.cancel(reason);
        },
      },
      { highWaterMark: 0 },
    );
    c.res = new Response(guarded, response);
  };
}
