/**
 * Authority model v2 (RD-2): one answer, everywhere a stored owner id is
 * compared with a requester, to "is this the operator's?".
 *
 * Before every one of the operator's own paired devices resolved to
 * `human:local:operator`, what such a device made was stored under its own
 * id (`human:device:<id>`). Those records stay the operator's, also once the
 * device is removed. A person's id is never the operator's, so comparing
 * through here never lets a person see the operator's records or the other
 * way round.
 *
 * The runtime registers the Station's own answer once, at startup, on a
 * personal Station. With nothing registered, ids compare exactly.
 */
import { isLocalOperatorPrincipalId } from '../../security/narrowed-operator-device.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from './principal-resolver.js';

interface OperatorOwnerSource {
  /** Whether a stored principal id is the operator's (a device included). */
  readonly isOperatorOwned: (principalId: string) => boolean;
  /** Whether nobody has said yet whose a stored id is; the owner is asked. */
  readonly isOpen?: (principalId: string) => boolean;
  /** Whether the owner said that a stored id is somebody else's. */
  readonly isAnothers?: (principalId: string) => boolean;
  /** Every stored id that is the operator's: the operator and their devices. */
  readonly operatorOwnedIds: () => readonly string[];
  /** Whether a device id is another Station's connection here, now and always. */
  readonly isStationConnection?: (deviceId: string) => boolean;
}

let source: OperatorOwnerSource | undefined;

/** Called once by the runtime on a personal Station. */
export function registerOperatorOwnerSource(
  next: OperatorOwnerSource | undefined,
): void {
  source = next;
}

/**
 * As `isOperatorOwner`, but throws while Station cannot tell: a read that
 * fails, or nobody has said yet whose the id is. For a caller that ends
 * something on a no.
 */
export function readOperatorOwner(principalId: string): boolean {
  if (
    isLocalOperatorPrincipalId(principalId) ||
    source?.isOperatorOwned(principalId) === true
  )
    return true;
  if (source?.isOpen?.(principalId) === true)
    throw new Error('Nobody has said yet whose this is.');
  return false;
}

export function isOperatorOwner(principalId: string | undefined): boolean {
  if (principalId === undefined) return false;
  try {
    return readOperatorOwner(principalId);
  } catch {
    return false;
  }
}

/** Whether the owner has still to answer whose a stored id is. */
export function ownerIsAsked(principalId: string | undefined): boolean {
  if (principalId === undefined) return false;
  try {
    return source?.isOpen?.(principalId) === true;
  } catch {
    return false;
  }
}

/**
 * Whether a stored id is somebody else's because the owner said so: a login,
 * or a device under one or tied to a person. An id nobody was asked about, a
 * connected Station's and one Station cannot read are not.
 */
export function isSomebodyElses(principalId: string): boolean {
  try {
    return source?.isAnothers?.(principalId) === true;
  } catch {
    return false;
  }
}

const STATION = 'station:';
const DEVICE = 'human:device:';

/**
 * The connection behind an id, if it is another Station's. What a Station
 * started here before connections had an id of their own is stored under the
 * one of an ordinary device. It is that Station's only while the connection
 * with exactly this id stands, and never if it was the operator's device once.
 */
function connectionOf(principalId: string): string | undefined {
  const id = principalId.startsWith(STATION)
    ? principalId.slice(STATION.length)
    : principalId.startsWith(DEVICE)
      ? principalId.slice(DEVICE.length)
      : undefined;
  try {
    return id && source?.isStationConnection?.(id) === true ? id : undefined;
  } catch {
    return undefined;
  }
}

/** Whether two stored ids are the same connected Station. */
export function sameStation(a: string, b: string): boolean {
  const connection = connectionOf(a);
  return connection !== undefined && connection === connectionOf(b);
}

/** Whether two stored principal ids are the same owner. */
export function sameOwner(
  a: string | undefined,
  b: string | undefined,
): boolean {
  if (a === undefined || b === undefined) return false;
  return (
    a === b || (isOperatorOwner(a) && isOperatorOwner(b)) || sameStation(a, b)
  );
}

/**
 * The ids a record of `principalId` may be stored under: for the operator,
 * every id that is theirs; for a connected Station, both of its own; for anyone
 * else, only their own.
 */
export function ownerIdsFor(principalId: string): readonly string[] {
  if (!isOperatorOwner(principalId)) {
    const connection = connectionOf(principalId);
    return connection
      ? [`${STATION}${connection}`, `${DEVICE}${connection}`]
      : [principalId];
  }
  let ids: readonly string[] = [];
  try {
    ids = source?.operatorOwnedIds() ?? [];
  } catch {
    ids = [];
  }
  return [...new Set([LOCAL_OPERATOR_PRINCIPAL_ID, principalId, ...ids])];
}
