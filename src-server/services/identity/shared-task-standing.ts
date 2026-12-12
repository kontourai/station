import { z } from 'zod/v3';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import type { DevicePairingService } from '../ssh/device-pairing-service.js';
import type { DeploymentAuthenticationService } from './deployment-authentication-service.js';
import { sharedTaskSessionReference } from './deployment-authentication-validation.js';

export const sharedTaskStandingReference = z
  .object({
    kind: z.literal('local-account-device'),
    session: sharedTaskSessionReference,
    device: z
      .object({
        environmentId: z.string().min(1),
        deviceId: z.string().uuid(),
        approvalId: z.string().uuid(),
        approvedAt: z.number().int().safe().nonnegative(),
        grantId: z.string().uuid(),
      })
      .strict(),
  })
  .strict();

export type SharedTaskStandingReference = z.infer<
  typeof sharedTaskStandingReference
>;

interface StandingOwners {
  accounts: DeploymentAuthenticationService;
  pairing: DevicePairingService;
}

/** Both owners must vouch for the same person and request. No header fallback. */
export function captureSharedTaskStanding(
  { accounts, pairing }: StandingOwners,
  request: Request,
) {
  const admitted = getRuntimeAuthenticatedRequestPrincipal(request);
  if (
    request.signal.aborted ||
    admitted?.kind !== 'credential' ||
    admitted.authority !== 'device-credential' ||
    admitted.deviceKind !== 'device' ||
    !admitted.deviceId
  )
    return undefined;
  const session = accounts.captureSharedTaskSession(request);
  if (!session) return undefined;
  const device = pairing.captureSharedTaskDevice(
    admitted.credential,
    admitted.deviceId,
    session.reference,
  );
  if (!device) return undefined;
  const current = () =>
    !request.signal.aborted &&
    getRuntimeAuthenticatedRequestPrincipal(request) === admitted &&
    session.current() &&
    pairing.sharedTaskDeviceCurrent(device, session.reference);
  if (!current()) return undefined;
  const kind = 'local-account-device' as const;
  return {
    kind,
    principalId: session.principalId,
    current,
    reference: Object.freeze({
      kind,
      session: Object.freeze(session.reference),
      device,
    }),
  };
}

/** The original record is private to the owning Station. It cannot sign a caller in. */
export async function recoverSharedTaskStanding(
  { accounts, pairing }: StandingOwners,
  value: unknown,
  signal: AbortSignal,
) {
  const parsed = sharedTaskStandingReference.safeParse(value);
  if (!parsed.success) return undefined;
  const { kind, device } = parsed.data;
  const session = await accounts.recoverSharedTaskSession(
    parsed.data.session,
    signal,
  );
  if (!session) return undefined;
  const current = () =>
    session.current() &&
    pairing.sharedTaskDeviceCurrent(device, parsed.data.session);
  if (!current()) return undefined;
  return { kind, principalId: session.principalId, current };
}
