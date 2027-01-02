/**
 * AudienceResolver (#2582 §1b/§3, #2586): the single place an envelope's
 * audience turns into the surfaces allowed to be interrupted by it. Future
 * accounts change this file, not the router or the channels.
 *
 * - `owner`: the operator's local surfaces plus the personal family's
 *   devices — the same membership `DevicePairingService` uses for shared
 *   personal conversations (`isPersonalConversationMember`, #1958): an
 *   active person's device (not a delegation grant, not pending enrollment)
 *   holding `orchestration:read`, unbound or bound to a tailnet person.
 *   Account-bound devices are out: their requests read as that deployment
 *   account, limited to that account. This is the agent-activity card's
 *   read eligibility (`canReadAgentActivity`) — one definition, not two.
 * - `session-readers`: devices that can read the session by their OWN
 *   credential — the same authority the agent-activity card reads with
 *   (`canReadAgentActivity` + `pairedDevicePrincipal` +
 *   `canUserReadSession`) — plus the operator when the operator can read it.
 *   An agent notification is session content; a device that cannot open the
 *   session must not be shown its text on a lock screen.
 * - `principal`: the private in-app feed is its delivery. Push is deferred
 *   to 2F-b, so no interrupting surface is resolved here.
 *
 * Whatever the audience, a record that NAMES a session (legacy approvals
 * carry `metadata.sessionId`; an envelope may name one too, as turn
 * completions' do — `notificationSessionIdentity`) reaches only surfaces whose principal
 * can read that session, and local surfaces only if the operator can. For
 * a session named in metadata the in-app list applies the same check to
 * the same record. For an enveloped record whose only session is its
 * TARGET, delivery is stricter than the inbox (which gates on metadata
 * only): delivery must never show a lock screen what the inbox would hide,
 * and may hide more.
 *
 * Fail closed: a device whose read check throws is left out.
 */
import type { PairedDevice } from '@kontourai/station-contracts/environment-security';
import type { NotificationEnvelopeV1 } from '@kontourai/station-contracts/notification';
import { errorMessage } from '../../../utils/error-message.js';
import { canReadAgentActivity } from '../agent-activity-eligibility.js';
import { deviceSurfaceId, type SurfaceId } from './channel.js';

export interface AudienceResolution {
  /** Paired-device surfaces in the audience. */
  deviceSurfaces: ReadonlySet<SurfaceId>;
  /** Whether the operator — and so every `local:` surface — is in it. */
  includesOperator: boolean;
  /**
   * The principal each device surface reads as, and the operator's (for
   * `local:` surfaces). Focus only quiets surfaces of the principal that
   * reported it; a surface missing here is never quieted.
   */
  principalOf?: ReadonlyMap<SurfaceId, string>;
  operatorPrincipalId?: string;
  /**
   * Principals that are the owner themselves even though their ids differ:
   * the operator (local tabs, the desktop host, and every device whose
   * credential was minted with home-possession — the desktop app and the
   * local browser UI, which read as the operator) and each unbound paired
   * device (it reads as its own device identity). Focus on any of these may
   * quiet the others. A tailnet-bound device is NOT here — a housemate's,
   * and for now also the owner's own tailnet phone: nothing records that a
   * tailnet identity is the operator, so it is its own person for focus
   * (more alerts, never fewer) until accounts link identities.
   */
  ownerPrincipals?: ReadonlySet<string>;
}

export interface AudienceResolver {
  /**
   * `sessionId`: the session the record names (metadata for legacy
   * producers, else the envelope's — `notificationSessionIdentity`). When
   * present, every surface must also be able to read that session,
   * whatever the audience: the in-app list filters the same record the
   * same way.
   */
  resolve(
    envelope: NotificationEnvelopeV1,
    context?: { sessionId?: string },
  ): AudienceResolution;
}

export interface PairingAudienceResolverDeps {
  listDevices(): PairedDevice[];
  /** The principal a request carrying this device's credential reads as. */
  devicePrincipalId(device: PairedDevice): string;
  operatorPrincipalId: string;
  /**
   * RD-2: whether a principal is the operator's although a device binding
   * names it (a login the operator answered "It's mine" for). Absent: none.
   */
  isOperatorOwnedPrincipal?(principalId: string): boolean;
  canPrincipalReadSession(sessionId: string, principalId: string): boolean;
  logger: { warn(message: string, meta?: Record<string, unknown>): void };
}

/**
 * A device of the owner's personal family. Same criteria as
 * `DevicePairingService.isPersonalConversationMember` for a current member,
 * minus account-bound devices; identical to the agent-activity card's
 * read eligibility, which is where it is defined.
 */
export function isPersonalFamilyDevice(device: PairedDevice): boolean {
  return canReadAgentActivity(device);
}

const NO_ONE: AudienceResolution = {
  deviceSurfaces: new Set(),
  includesOperator: false,
};

function principalOrUndefined(
  deps: PairingAudienceResolverDeps,
  device: PairedDevice,
): string | undefined {
  try {
    return deps.devicePrincipalId(device);
  } catch (error) {
    deps.logger.warn(
      'notification-delivery: could not resolve a device principal',
      {
        error: errorMessage(error),
      },
    );
    return undefined;
  }
}

export function createPairingAudienceResolver(
  deps: PairingAudienceResolverDeps,
): AudienceResolver {
  let warnedPrincipal = false;
  const activeDevices = () =>
    deps.listDevices().filter((device) => device.revokedAt === null);

  const canRead = (sessionId: string, principalId: string): boolean => {
    try {
      return deps.canPrincipalReadSession(sessionId, principalId) === true;
    } catch (error) {
      deps.logger.warn('notification-delivery: session read check failed', {
        error: errorMessage(error),
      });
      return false;
    }
  };

  const operatorOwned = (principalId: string): boolean => {
    try {
      return deps.isOperatorOwnedPrincipal?.(principalId) === true;
    } catch {
      return false;
    }
  };
  /**
   * Family devices whose principal passes every named session's check. The
   * `owner` audience is the operator's own: RD-2, a device bound to a person
   * is that person, and an unconfirmed device is itself, so neither receives
   * the operator's notices. A device bound to a login the operator answered
   * "It's mine" for is the operator's and receives them.
   */
  const readers = (sessionIds: readonly string[], ownerOnly = false) => {
    const surfaces = new Set<SurfaceId>();
    const principalOf = new Map<SurfaceId, string>();
    const ownerPrincipals = new Set<string>([deps.operatorPrincipalId]);
    for (const device of activeDevices()) {
      if (!isPersonalFamilyDevice(device)) continue;
      const principalId = principalOrUndefined(deps, device);
      if (!principalId) continue;
      const ownersLogin =
        device.principalBinding !== undefined && operatorOwned(principalId);
      if (ownerOnly && device.principalBinding !== undefined && !ownersLogin)
        continue;
      if (
        ownerOnly &&
        device.ownerConfirmation === 'unconfirmed' &&
        principalId !== deps.operatorPrincipalId
      )
        continue;
      if (!sessionIds.every((sessionId) => canRead(sessionId, principalId)))
        continue;
      const surface = deviceSurfaceId(device.id);
      surfaces.add(surface);
      principalOf.set(surface, principalId);
      // Unbound devices read as their own device identity (or, minted with
      // home-possession, as the operator) and are the owner's. A
      // tailnet-bound device is its own person for focus — even
      // the owner's own phone, since nothing links its tailnet identity to
      // the operator yet. That errs toward more alerts (its focus never
      // quiets the owner's other surfaces) until accounts link identities.
      if (device.principalBinding === undefined || ownersLogin)
        ownerPrincipals.add(principalId);
    }
    return {
      deviceSurfaces: surfaces,
      includesOperator: sessionIds.every((sessionId) =>
        canRead(sessionId, deps.operatorPrincipalId),
      ),
      principalOf,
      operatorPrincipalId: deps.operatorPrincipalId,
      ownerPrincipals,
    };
  };

  return {
    resolve(envelope, context = {}) {
      const audience = envelope.audience;
      const named = context.sessionId === undefined ? [] : [context.sessionId];
      if (audience.kind === 'owner') return readers(named, true);
      if (audience.kind === 'session-readers')
        return readers([...new Set([audience.sessionId, ...named])]);
      if (audience.kind === 'principal') {
        // Principal-targeted push is deferred to 2F-b.
        if (!warnedPrincipal) {
          warnedPrincipal = true;
          deps.logger.warn(
            'notification-delivery: principal audiences are not supported yet; delivering in-app only',
          );
        }
        return NO_ONE;
      }
      return NO_ONE;
    },
  };
}
