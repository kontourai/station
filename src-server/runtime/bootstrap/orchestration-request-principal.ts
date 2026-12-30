/**
 * The canonical orchestration request-principal resolver, extracted from
 * `runtime-routes.ts` so the routes module AND the authority observation
 * (#481 groundwork) resolve through the ONE composition — never a parallel
 * identity derivation.
 *
 * Authority model v2 (RD-1, RD-2, RD-10): a transport only carries a proof,
 * and the proof names a principal.
 *
 * - A delegation credential is the remote Station that holds it
 *   (`station:<id>`), whatever else the request carries.
 * - The operator credential, home possession, and a device bound to the
 *   operator (owner standing, or any device approved as "This is my device")
 *   are the operator. A Tailscale WhoIs identity on the same request is only
 *   a proof, and never re-identifies the operator's own position.
 * - A device bound to a person is that person; a WhoIs identity that names
 *   someone else refuses the request.
 * - A WhoIs identity with no device or operator proof is that person.
 *
 * There is no anonymous device principal on a personal Station. The
 * deployment-account principal (when the request carries a valid account
 * credential) wins over the personal fallbacks exactly as before. A
 * resolution failure throws `PrincipalUnresolvedError`, never a default
 * identity.
 */

import type {
  DevicePrincipalBinding,
  PairedDevice,
} from '@kontourai/station-contracts/environment-security';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import { humanPrincipal as deploymentHumanPrincipal } from '@kontourai/station-contracts/principal';
import { getCachedUser } from '../../routes/system/auth.js';
import type { RuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  getRuntimeNativeDeviceProofPrincipal,
  hasOwnerDeviceStanding,
} from '../../security/runtime-request-security.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import {
  type DeviceBoundPrincipal,
  deviceBoundPrincipal,
  principalForDeviceBinding,
} from '../../services/access/device-binding-principal.js';
import {
  type DeploymentAuthenticationService,
  deploymentAccountPrincipal,
} from '../../services/identity/deployment-authentication-service.js';
import type { VerifiedIdentity } from '../../services/identity/identity-source.js';
import {
  DEVICE_IDENTITY_PROVIDER,
  identifyIngress,
} from '../../services/identity/identity-source.js';
import { remoteStationPrincipal } from '../../services/identity/principal-kinds.js';
import {
  PrincipalUnresolvedError,
  principalForRecordedSessionOwner,
  resolvePrincipal as resolveStationPrincipal,
} from '../../services/identity/principal-resolver.js';
import type { DevicePairingService } from '../../services/ssh/device-pairing-service.js';
import type { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';
import { memoizePerRequest } from '../../utils/memoize-per-request.js';
import { tenantExecutionContextForRequest } from './runtime-tenant-context.js';
import { stationForRequest } from './station-connection-gate.js';

function isAccountDeviceBinding(
  binding: DevicePrincipalBinding,
): binding is Extract<DevicePrincipalBinding, { kind: 'account' }> {
  return 'kind' in binding && binding.kind === 'account';
}

/** The identity a request carrying this device's own credential presents. */
function deviceIdentity(
  device: Pick<PairedDevice, 'id' | 'name'>,
): VerifiedIdentity {
  return {
    provider: DEVICE_IDENTITY_PROVIDER,
    subject: device.id,
    displayName: device.name?.trim() || device.id,
  };
}

/**
 * The principal a request authenticated by this paired device's own
 * credential resolves to through the resolver below, when that request
 * carries no deployment-account session: the operator when the credential
 * was minted with home-possession (`locality`, the desktop app's local grant
 * and the local browser UI's bootstrap); otherwise whoever the device is
 * bound to (RD-2, {@link deviceBoundPrincipal}): its person, the remote
 * Station of a delegation credential, or the operator. Background work
 * acting for a device (the agent-activity publisher reading what that phone
 * may see, notification focus and audience) uses this so it reads exactly
 * what the device's own requests read, never a process-wide identity.
 * `locality` is required so no caller can forget it
 * (`DevicePairingService.deviceLocality`). Personal Stations only.
 */
export function pairedDevicePrincipal(
  device: Pick<
    PairedDevice,
    'id' | 'name' | 'kind' | 'principalBinding' | 'ownerConfirmation'
  >,
  locality: 'home-possession' | undefined,
  /** Owner standing (`DevicePairingService.deviceHasOwnerStanding`). */
  ownerDevice = false,
  /** RD-10: its calls named it another Station (`isNamedAsStation`). */
  namedAsStation = false,
): PrincipalRef {
  if (namedAsStation) return remoteStationPrincipal(device);
  const bound: DeviceBoundPrincipal = deviceBoundPrincipal(device);
  if (bound.kind === 'remote-station') return bound.principal;
  if (
    (bound.kind === 'person' || bound.kind === 'unconfirmed') &&
    locality !== 'home-possession'
  )
    return bound.principal;
  return resolveStationPrincipal(
    null,
    'personal',
    locality === 'home-possession'
      ? { locality }
      : ownerDevice
        ? { ownerDevice: true }
        : { operatorBoundDevice: true },
    undefined,
    { resolveOperatorDisplay: () => getCachedUser().alias },
  );
}

/**
 * #2377 slice D (owner decision 2026-11-16): the principal a bare credential
 * presented outside HTTP (the voice WebSocket's auth frame) resolves to,
 * by the same rules the request resolver above applies to a request that
 * carries that credential and no ingress identity or account session: the
 * operator's own credential is the operator; a paired device resolves
 * through {@link pairedDevicePrincipal} with its recorded locality and
 * owner standing. An account-bound device or token resolves to nothing
 * here (#3586: those need their account session), nor does an unknown
 * credential. Personal Stations only: a hosted credential carries a tenant
 * this has no request to read.
 */
export function credentialPrincipal(
  credential: string,
  security: Pick<
    EnvironmentSecurityService,
    | 'verifyOperatorCredential'
    | 'identifyDevice'
    | 'credentialLocality'
    | 'credentialHasOwnerStanding'
  >,
): PrincipalRef | undefined {
  if (security.verifyOperatorCredential(credential))
    return resolveStationPrincipal(
      null,
      'personal',
      { verifiedOperatorCredential: true },
      undefined,
      { resolveOperatorDisplay: () => getCachedUser().alias },
    );
  const device = security.identifyDevice(credential);
  if (!device) return undefined;
  const binding = device.principalBinding;
  if (binding && isAccountDeviceBinding(binding)) return undefined;
  return pairedDevicePrincipal(
    device,
    security.credentialLocality(credential),
    security.credentialHasOwnerStanding(credential),
  );
}

export interface OrchestrationRequestPrincipalDeps {
  accountSessionOwnsPerson?(request: Request): boolean;
  /**
   * RD-10: whether a call that names itself a Station may count as one
   * (`headerMayNameStation`). Absent, a header never names a Station; a
   * connection stored as a Station's is one without asking.
   */
  stationMayNameItself?(request: Request): boolean;
  environmentSecurityService: Pick<
    EnvironmentSecurityService,
    'identifyDevice'
  > & {
    /** Notes a device that names itself as a Station (RD-10). */
    readonly devicePairing?: Partial<
      Pick<DevicePairingService, 'recordNamedAsStation'>
    >;
  };
  deploymentAuthentication?: Pick<
    DeploymentAuthenticationService,
    'resolvePrincipal'
  >;
  hostedTenantRegistry?: unknown;
  currentRelationshipAccountDevice?(
    request: Request,
    binding: Extract<DevicePrincipalBinding, { kind: 'account' }>,
  ): boolean;
  /**
   * #2893 pilot: the shared native current-Device resolver. A proven native
   * request resolves ONLY to its Device's matching authenticated account
   * principal — never an operator or home-possession fallback.
   */
  resolveNativeDevice?: (request: Request) =>
    | {
        accountBinding: Extract<DevicePrincipalBinding, { kind: 'account' }>;
      }
    | undefined;
}

/**
 * The SAME memoized closure `configureRuntimeRoutes` has always installed —
 * same body, same per-request memoization, same failure contract. Callers
 * must treat a resolved principal as the CAPTURED fact for the request and
 * re-derive freshness separately (see the authority observation's release
 * guard); the memoization means re-invoking this resolver does NOT prove
 * currency.
 */
export function createOrchestrationRequestPrincipalResolver(
  deps: OrchestrationRequestPrincipalDeps,
): (c: OrchestrationRequestPrincipalContext) => PrincipalRef {
  return memoizePerRequest(
    createFreshOrchestrationRequestPrincipalResolver(deps),
  );
}

export type OrchestrationRequestPrincipalContext = {
  env: unknown;
  req: { raw: Request; header(name: string): string | undefined };
};

/**
 * The same resolution, asked again on every call: who the request is now,
 * from the records as they stand. A live stream compares it with what the
 * memoized resolver captured when it opened (`isRequestAskerUnchanged`).
 */
export function createFreshOrchestrationRequestPrincipalResolver(
  deps: OrchestrationRequestPrincipalDeps,
): (c: OrchestrationRequestPrincipalContext) => PrincipalRef {
  const { environmentSecurityService, hostedTenantRegistry } = deps;
  const deploymentAuthentication = deps.deploymentAuthentication
    ? {
        resolvePrincipal: deps.deploymentAuthentication.resolvePrincipal.bind(
          deps.deploymentAuthentication,
        ),
      }
    : undefined;
  const deviceSessionIdentity = (
    runtimePrincipal: RuntimeAuthenticatedRequestPrincipal | undefined,
  ): VerifiedIdentity | null => {
    if (runtimePrincipal?.authority !== 'device-credential') return null;
    const device = environmentSecurityService.identifyDevice(
      runtimePrincipal.credential,
    );
    if (!device) return null;
    return deviceIdentity(device);
  };
  return (c) => {
    const runtimePrincipal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
    // RD-10: another Station's call is that Station, never a person: a
    // delegation connection, or a call that names itself a Station where
    // that can only take access away (`stationForRequest`). A person who
    // sends the header stays that person.
    const station = stationForRequest(
      c.req.raw,
      (credential) => environmentSecurityService.identifyDevice(credential),
      deps.stationMayNameItself ?? (() => false),
    );
    if (station) {
      // A device record that names itself stays that Station for what reads
      // the record later without a request. Best-effort bookkeeping.
      if (station.kind !== 'delegation')
        try {
          environmentSecurityService.devicePairing?.recordNamedAsStation?.(
            station.id,
          );
        } catch {
          // The note only takes access away later; this request is already
          // that Station, so a failed write changes nothing it may do.
        }
      try {
        return remoteStationPrincipal(station);
      } catch {
        throw new PrincipalUnresolvedError(
          'the Station connection names no valid remote Station',
        );
      }
    }
    // #2893 pilot: a proven native Device request resolves to its matching
    // authenticated account principal and nothing else.
    const nativeDevice = deps.resolveNativeDevice?.(c.req.raw);
    if (getRuntimeNativeDeviceProofPrincipal(c.req.raw) && !nativeDevice)
      throw new PrincipalUnresolvedError(
        'the native Device request is no longer current',
      );
    if (nativeDevice) {
      const verifiedPerson = deploymentAccountPrincipal(
        nativeDevice.accountBinding.issuer,
        nativeDevice.accountBinding.subject,
        nativeDevice.accountBinding.displayName,
      );
      const ingressIdentity = deps.accountSessionOwnsPerson?.(c.req.raw)
        ? null
        : identifyIngress(c);
      if (ingressIdentity)
        throw new PrincipalUnresolvedError(
          'Native Device account binding conflicts with the current ingress identity',
        );
      const account = deps.deploymentAuthentication?.resolvePrincipal(
        c.req.raw,
        [verifiedPerson],
      );
      if (!account || account.id !== verifiedPerson.id)
        throw new PrincipalUnresolvedError(
          'the native Device has no current matching authenticated account',
        );
      return account;
    }
    // #2377 slice B (decision 2): a station-control tool call acts for the
    // owner Station recorded for its session, at every assurance level, not
    // for the operator the internal token's home-possession used to name. A
    // caller-less internal request (a bare copy of the token; the guard
    // refuses it first since #2377 slice D) acts for no one. Station's own server code, and a composition with no
    // authority guard, keep the internal principal's resolution below.
    if (runtimePrincipal?.kind === 'internal') {
      const agent = stationControlRequestAuthority(c.req.raw);
      if (agent?.kind === 'caller-less')
        throw new PrincipalUnresolvedError(
          'a station-control request without a verified calling session acts for no principal',
        );
      if (agent?.kind === 'caller') {
        const ownerId = agent.caller.principal?.id;
        if (!ownerId)
          throw new PrincipalUnresolvedError(
            'the calling session has no recorded owner',
          );
        return principalForRecordedSessionOwner(ownerId, {
          resolveOperatorDisplay: () => getCachedUser().alias,
        });
      }
    }
    const personal = hostedTenantRegistry === undefined;
    const device =
      runtimePrincipal?.authority === 'device-credential'
        ? environmentSecurityService.identifyDevice(runtimePrincipal.credential)
        : undefined;
    // RD-10: a delegation credential is the remote Station that holds it,
    // never a person, whatever ingress identity rode along with it (also
    // decided above, by `stationForRequest`).
    if (device?.kind === 'delegation') {
      try {
        return remoteStationPrincipal(device);
      } catch {
        throw new PrincipalUnresolvedError(
          'the delegation credential names no valid remote Station',
        );
      }
    }
    const binding = device?.principalBinding;
    // RD-2 migration: an unbound device the operator has not confirmed on a
    // Station with another person acts as itself, never the operator, and a
    // tailnet login riding along does not make it that person either.
    const unconfirmedDevice =
      personal &&
      device?.ownerConfirmation === 'unconfirmed' &&
      binding === undefined &&
      runtimePrincipal?.locality !== 'home-possession';
    const ownerDevice =
      personal &&
      !unconfirmedDevice &&
      hasOwnerDeviceStanding(runtimePrincipal);
    // RD-2: a device approved without a person binding is the operator's
    // ("This is my device"), narrowed by its pairing scope. Owner standing is
    // the same binding with a host shell, and keeps its own fact. The
    // operator's own access token reads the same: theirs, narrowed by its
    // scope. A token always names its owner, so one without a person is that.
    const operatorBoundDevice =
      personal &&
      !ownerDevice &&
      device != null &&
      device.kind === 'device' &&
      binding === undefined &&
      !unconfirmedDevice;
    const operatorAuthority =
      runtimePrincipal?.locality === 'home-possession'
        ? { locality: runtimePrincipal.locality }
        : runtimePrincipal?.authority === 'operator-credential'
          ? ({ verifiedOperatorCredential: true } as const)
          : ownerDevice
            ? ({ ownerDevice: true } as const)
            : operatorBoundDevice
              ? ({ operatorBoundDevice: true } as const)
              : undefined;
    // The operator's own position (their credential, home possession, or a
    // device bound to them) is the operator: a tailnet login seen on the way
    // in is only a proof and does not re-identify it as someone else. A
    // device tied to a person keeps the binding checks below.
    // Personal Stations only: a hosted Station has no operator, so there the
    // verified person seen on the way in is still who the request is.
    const ingressIdentity =
      deps.accountSessionOwnsPerson?.(c.req.raw) ||
      unconfirmedDevice ||
      (personal && operatorAuthority !== undefined && binding === undefined)
        ? null
        : identifyIngress(c);
    if (
      binding &&
      (hostedTenantRegistry !== undefined ||
        (isAccountDeviceBinding(binding)
          ? ingressIdentity !== null
          : ingressIdentity &&
            (ingressIdentity.provider !== binding.provider ||
              ingressIdentity.subject !== binding.subject)))
    ) {
      throw new PrincipalUnresolvedError(
        'Device person binding conflicts with the current identity or deployment',
      );
    }
    const verifiedPerson = binding
      ? principalForDeviceBinding(binding)
      : ingressIdentity
        ? deploymentHumanPrincipal(
            ingressIdentity.provider,
            ingressIdentity.subject,
            ingressIdentity.subject,
          )
        : undefined;
    // The operator's own proof (their credential, an operator session, home
    // possession) is the operator, whatever account sign-in rides along; a
    // device signed in to an account is that account's person.
    const operatorProof =
      personal &&
      runtimePrincipal !== undefined &&
      runtimePrincipal.kind !== 'internal' &&
      (runtimePrincipal.authority === 'operator-credential' ||
        runtimePrincipal.authority === 'operator-session' ||
        runtimePrincipal.locality === 'home-possession');
    const account = operatorProof
      ? undefined
      : deploymentAuthentication?.resolvePrincipal(
          c.req.raw,
          verifiedPerson ? [verifiedPerson] : [],
        );
    if (account) return account;
    // #3586: a personal access token tied to an account acts as that
    // account without a session; the pairing service resolved it only
    // because the account's standing is current.
    if (
      verifiedPerson &&
      binding &&
      isAccountDeviceBinding(binding) &&
      (device?.credentialKind === 'personal-token' ||
        deps.currentRelationshipAccountDevice?.(c.req.raw, binding) === true)
    )
      return verifiedPerson;
    // RD-2: on a personal Station an account-bound device with no current
    // account is nobody; there is no anonymous device principal to fall
    // back to.
    if (personal && binding && isAccountDeviceBinding(binding))
      throw new PrincipalUnresolvedError(
        'the account-bound device has no current account',
      );
    return resolveStationPrincipal(
      (binding && !('kind' in binding)
        ? {
            provider: binding.provider,
            subject: binding.subject,
            displayName: binding.subject,
          }
        : ingressIdentity) ??
        (operatorAuthority ? null : deviceSessionIdentity(runtimePrincipal)),
      hostedTenantRegistry !== undefined ? 'hosted' : 'personal',
      operatorAuthority,
      tenantExecutionContextForRequest(c.req.raw),
      { resolveOperatorDisplay: () => getCachedUser().alias },
    );
  };
}
