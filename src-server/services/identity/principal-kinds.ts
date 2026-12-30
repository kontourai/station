/**
 * What kind of principal Station is dealing with, read from a resolved
 * principal or a recorded principal id (authority model v2, RD-1, RD-2,
 * RD-10). The one place every authority check asks "is this the operator?",
 * "is this a person?" or "is this another Station?", so two checks cannot
 * disagree about the same principal.
 *
 * - `operator`: the Station owner (`human:local:operator`). The operator
 *   policy passes every Station and Project check, by policy and never by how
 *   the request connected. A device bound to the operator resolves here too;
 *   its pairing scope may narrow what it can do, never widen it.
 * - `person`: any other human principal (a Tailscale identity, a deployment
 *   account, a person-bound device). Held to Project roles like everyone
 *   else; no Project access until added to a Project (RD-7).
 * - `remote-station`: another Station holding a delegation credential
 *   (`station:<id>`). Never a person (RD-10): it runs only the work this
 *   Station offered it, through the delegation path, and gets no Project,
 *   file, Task or conversation rules.
 * - `service`: Station's own background work (`service:<slug>`). It keeps
 *   exactly what that work needs, stated where it is decided.
 * - `agent`: declared, never minted yet. An agent acts as its session owner.
 * - `tenant`: a hosted tenant with no verified individual. Hosted mode keeps
 *   its own tenant isolation.
 *
 * A principal id is attribution, so these helpers read only ids Station
 * resolved or recorded itself, never one taken from request input.
 */
import {
  isPrincipalRef,
  type PrincipalRef,
  stationPrincipal,
} from '@kontourai/station-contracts/principal';
import { sameOwner } from './operator-owner.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from './principal-resolver.js';

export type StationPrincipalKind =
  | 'operator'
  | 'person'
  | 'remote-station'
  | 'service'
  | 'agent'
  | 'tenant';

function principalId(principal: PrincipalRef | string): string {
  return typeof principal === 'string' ? principal : principal.id;
}

/** The kind of a resolved principal or recorded principal id. */
export function principalKind(
  principal: PrincipalRef | string,
): StationPrincipalKind | undefined {
  const id = principalId(principal);
  if (id === LOCAL_OPERATOR_PRINCIPAL_ID) return 'operator';
  if (id.startsWith('human:')) return 'person';
  if (id.startsWith('station:')) return 'remote-station';
  if (id.startsWith('service:')) return 'service';
  if (id.startsWith('agent:')) return 'agent';
  if (id.startsWith('tenant:')) return 'tenant';
  return undefined;
}

/** The Station owner, who holds the operator policy (RD-4: exactly one). */
export function isOperatorPrincipal(principal: PrincipalRef | string): boolean {
  return principalKind(principal) === 'operator';
}

/** The operator or any other person; never a remote Station or service. */
export function principalIsHuman(principal: PrincipalRef | string): boolean {
  const kind = principalKind(principal);
  return kind === 'operator' || kind === 'person';
}

/** Another Station acting through a delegation credential (RD-10). */
export function isRemoteStationPrincipal(
  principal: PrincipalRef | string,
): boolean {
  return principalKind(principal) === 'remote-station';
}

/**
 * Whether a recorded principal is held to Project roles (v2, RD-1, RD-7):
 * every principal except the operator, Station's own service work and a
 * hosted tenant. A person holds exactly their Project role; a remote Station
 * is held to roles and holds none. `isOperatorOwnerId` widens "the operator"
 * to history recorded under the retired device principal of a device bound
 * to the operator (`DevicePairingService.isOperatorOwnedPrincipalId`).
 */
export function heldToProjectRoles(
  principal: PrincipalRef | string,
  isOperatorOwnerId: (principalId: string) => boolean = isOperatorPrincipal,
  /**
   * A hosted Station keeps its tenant rules (v2 applies to personal
   * Stations): there only a deployment account is held to its Project
   * memberships, the rule before v2.
   */
  hosted = false,
): boolean {
  const id = principalId(principal);
  if (hosted) return id.startsWith(DEPLOYMENT_ACCOUNT_PRINCIPAL_PREFIX);
  const kind = principalKind(id);
  // A bare name (no kind, no `:`) is the host account name an older
  // composition recorded for its single owner: the operator, as in
  // `mayUseStoredConversation`. A resolved request principal always has a
  // kind; an empty or malformed id stays held.
  if (kind === undefined) return id.length === 0 || id.includes(':');
  if (kind === 'operator' || isOperatorOwnerId(id) === true) return false;
  return kind !== 'service' && kind !== 'tenant';
}

/** `isDeploymentAccountPrincipalId`'s prefix, kept here to avoid a cycle. */
const DEPLOYMENT_ACCOUNT_PRINCIPAL_PREFIX = 'human:deployment:';

/**
 * v2 (E-29): whether `callerId` may read or change a stored conversation
 * whose record names `ownerId`: its owner, or the operator outside an agent
 * (an agent never answers for another principal). An id with no principal
 * kind is the host account name an older composition passes for its single
 * owner, so it is the operator too. A remote Station never may.
 */
export function mayUseStoredConversation(
  ownerId: string | undefined,
  callerId: string,
  agent: boolean,
): boolean {
  if (isRemoteStationPrincipal(callerId)) return false;
  if (ownerId !== undefined && sameOwner(ownerId, callerId)) return true;
  return !agent && (isOperatorPrincipal(callerId) || !callerId.includes(':'));
}

/**
 * The principal of a remote Station that holds a delegation credential: the
 * credential's device id, under the non-human `station` kind. Throws when the
 * id does not fit the principal grammar, so a caller fails closed rather than
 * attributing work to a malformed id.
 */
export function remoteStationPrincipal(device: {
  readonly id: string;
  readonly name?: string;
}): PrincipalRef {
  const principal = stationPrincipal(
    device.id,
    device.name?.trim() || device.id,
  );
  if (!isPrincipalRef(principal))
    throw new TypeError('remote Station principal failed shape validation');
  return principal;
}
