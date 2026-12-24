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
import { matchedRoutes } from 'hono/route';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  markRequestOfStation,
  parseStrictBearer,
} from '../../security/runtime-request-security.js';
import { stationMayCall } from '../../security/station-connection-calls.js';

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
  const route = matchedRoutes(c)
    .filter(({ method, path }) => method === c.req.method && path !== '*')
    .at(-1);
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

export function stationConnectionGate(deps: {
  identifyDevice: (credential: string) => ConnectedDevice | null | undefined;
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
    )
      return next();
    deps.refused?.({ deviceId: station.id, address: addressPattern(c) });
    return refusal(c);
  };
}
