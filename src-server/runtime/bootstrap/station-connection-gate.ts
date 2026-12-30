/**
 * What another Station's connection may reach, decided once, after sign-in
 * and before any route.
 *
 * Such a connection holds "read" and "operate", which most routes ask for, so
 * the permission table alone opens nearly every one of them. Here everything
 * is refused except the calls Stations really make
 * (`station-connection-calls.ts`). A new route is therefore closed to other
 * Stations until somebody lists it.
 *
 * It follows the credential, never the person a request resolves to, and
 * applies whatever else the request carries.
 */
import {
  STATION_CALLER_HEADER,
  STATION_CONNECTION_REFUSED_CODE,
} from '@kontourai/station-contracts/environment-security';
import type { Context, MiddlewareHandler } from 'hono';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  hasOwnerDeviceStanding,
  markRequestOfStation,
  parseStrictBearer,
} from '../../security/runtime-request-security.js';
import { stationMayCall } from '../../security/station-connection-calls.js';
import { matchedRoute } from './request-record-route.js';

interface ConnectedDevice {
  readonly id: string;
  readonly kind?: string;
  readonly scope?: string;
}

/**
 * The connection of another Station this request came through, if any.
 *
 * A Station connected before connections had a kind, or with an ordinary
 * device invitation, looks like one of the owner's devices. Its calls name
 * themselves, and that is believed because it can only take access away.
 */
function connectedStation(
  request: Request,
  identifyDevice: (credential: string) => ConnectedDevice | null | undefined,
): ConnectedDevice | undefined {
  const principal = getRuntimeAuthenticatedRequestPrincipal(request);
  const presented = [
    principal?.authority === 'device-credential' ||
    principal?.authority === 'operator-session'
      ? principal.credential
      : undefined,
    // Whatever signed the request in, a connection's own credential on it is
    // still that connection.
    parseStrictBearer(request.headers.get('authorization') ?? undefined),
  ];
  const named = request.headers.has(STATION_CALLER_HEADER);
  for (const credential of presented) {
    const device = credential ? identifyDevice(credential) : undefined;
    if (device && (device.kind === 'delegation' || named)) return device;
  }
  return undefined;
}

/**
 * Another Station, for everything that decides what a request may do: a
 * credential stored as a Station connection (`delegation`), or a call that
 * names itself a Station on a device nothing holds to a person and nothing
 * limits (`mayNameItself`). The header only ever takes access away: it never
 * turns a person into a Station, and never takes a device's own limits off.
 * The gate for other Stations reads the header for everyone
 * ({@link connectedStation}), so a call that names itself is narrowed there
 * whoever sends it.
 */
export function stationForRequest(
  request: Request,
  identifyDevice: (credential: string) => ConnectedDevice | null | undefined,
  mayNameItself: (request: Request) => boolean,
): ConnectedDevice | undefined {
  const station = connectedStation(request, identifyDevice);
  if (!station) return undefined;
  if (station.kind === 'delegation') return station;
  try {
    return mayNameItself(request) ? station : undefined;
  } catch {
    return undefined;
  }
}

/** A paired device as {@link headerMayNameStation} reads it. */
interface NamingDevice {
  readonly kind?: string;
  readonly credentialKind?: string;
  readonly principalBinding?: unknown;
}

/**
 * Whether a call that names itself a Station may count as one: only on one
 * of the owner's own devices with owner standing, tied to nobody, with no
 * account signed in alongside and no personal token, where being a Station
 * can only take access away. A person (an account, a binding, a token), the
 * owner's limited phone and a device the owner has not confirmed keep what
 * they are.
 *
 * The only place that says who may name itself a Station. Everything that
 * acts on it asks here: the request's principal, the member caller, the
 * gates after the gate for other Stations, the engine rule for connected
 * Stations (`CONNECTED_STATIONS_HAVE_THEIR_OWN_RULE`), and any record that
 * keeps a connection as a Station for good. Loosening it opens all of them.
 */
export function headerMayNameStation(
  request: Request,
  deps: {
    identifyDevice: (credential: string) => NamingDevice | null | undefined;
    accountSignedIn: (request: Request) => boolean;
  },
): boolean {
  const principal = getRuntimeAuthenticatedRequestPrincipal(request);
  if (!hasOwnerDeviceStanding(principal) || !principal) return false;
  if (principal.authority !== 'device-credential') return false;
  const device = deps.identifyDevice(principal.credential);
  return (
    device !== null &&
    device !== undefined &&
    device.kind === 'device' &&
    device.credentialKind !== 'personal-token' &&
    device.principalBinding === undefined &&
    deps.accountSignedIn(request) !== true
  );
}

/** One fixed answer: it does not say whether the address exists. */
const refusal = (c: Context) =>
  c.json(
    {
      success: false,
      code: STATION_CONNECTION_REFUSED_CODE,
      error: "This Station doesn't let another Station do that.",
    },
    403,
    { 'Cache-Control': 'no-store' },
  );

/**
 * The route's own pattern, so a record never holds an id, a name or a query.
 * Without its first slash: the security record blanks out what looks like a
 * file path.
 */
export function addressPattern(c: Context): string {
  const route = matchedRoute(c);
  return route
    ? `${route.method} ${route.path.slice(1)}`
    : 'an address this Station does not have';
}

/**
 * Whether the connection that signed this request in has ended since. The body
 * is taken in between sign-in and the gate, and whoever sends it decides how
 * long that takes. Not finding the connection must never read as "not a
 * Station": then a Station could keep requests open and finish them, unheld,
 * the moment its owner removes it.
 */
function endedMeanwhile(
  request: Request,
  identifyDevice: (credential: string) => ConnectedDevice | null | undefined,
): boolean {
  const principal = getRuntimeAuthenticatedRequestPrincipal(request);
  return (
    principal?.authority === 'device-credential' &&
    principal.deviceId !== undefined &&
    !!principal.credential &&
    !identifyDevice(principal.credential)
  );
}

const admittedDelegations = new WeakSet<Request>();

/**
 * Whether this gate admitted the request as another Station's call, by the
 * one rule (`stationForRequest`): a credential stored as a Station
 * connection, or an older Station connected as one of the owner's devices
 * with owner standing that names itself; never a person or a limited device
 * that says so. Only on a call this gate allowed. Gates after this one read
 * it instead of deciding again; a request this gate never saw is no
 * Station's.
 */
export function stationGateAdmittedDelegation(request: Request): boolean {
  return admittedDelegations.has(request);
}

export function stationConnectionGate(deps: {
  identifyDevice: (credential: string) => ConnectedDevice | null | undefined;
  /**
   * Whether a call that names itself a Station counts as one for what
   * decides rights (`headerMayNameStation`); absent, only a connection stored
   * as a Station's does. Every call that names itself is narrowed here
   * either way.
   */
  mayNameItself?: (request: Request) => boolean;
  /** Told of each refusal; it must neither throw nor keep the caller waiting. */
  refused?: (attempt: { deviceId: string; address: string }) => void;
}): MiddlewareHandler {
  // Named, so a test can check that no route stands before it.
  return async function stationGate(c, next) {
    if (endedMeanwhile(c.req.raw, deps.identifyDevice))
      return c.json({ error: { code: 'authentication_required' } }, 401, {
        'Cache-Control': 'no-store',
      });
    const station = connectedStation(c.req.raw, deps.identifyDevice);
    if (station) markRequestOfStation(c.req.raw);
    if (
      !station ||
      stationMayCall({
        method: c.req.method,
        // The router's own reading of the address, so no other spelling of it
        // reaches a handler this has not judged.
        path: c.req.path,
        query: new URL(c.req.raw.url).searchParams,
        scope: station.scope ?? '',
      })
    ) {
      // Recorded for the gates after this one only for a Station by the one
      // rule (`stationForRequest`): a stored connection, or an older one
      // connected as an owner's device that names itself. A call that only
      // says it is a Station, from anybody else, was narrowed above and is
      // asked by the later gates as whoever it is.
      if (
        station &&
        stationForRequest(
          c.req.raw,
          deps.identifyDevice,
          deps.mayNameItself ?? (() => false),
        )
      )
        admittedDelegations.add(c.req.raw);
      return next();
    }
    deps.refused?.({ deviceId: station.id, address: addressPattern(c) });
    return refusal(c);
  };
}
