/**
 * #6048 slice 6: before Connect a device puts a typed address in a pairing
 * code, the host checks that the address answers as this Station. Mounted by
 * `configureDevicePairingHostRoutes`, which supplies the caller checks; the
 * probe lives in `services/connections/tailscale-serve-exposure.ts`.
 *
 * The host reads the address, not the browser, so a missing CORS header
 * cannot hide the answer. Pairing checks the public Station handshake.
 * Invitations also require the guest UI and local password issuer at an
 * explicitly admitted address. Neither check sends credentials. The
 * caller must be one who may make a pairing code, and never an agent: this
 * makes the host fetch an address someone typed.
 */
import {
  isLoopbackOrUnspecifiedHost,
  STATION_ENDPOINT_CHECK_PATH,
  type StationEndpointCheck,
} from '@kontourai/station-contracts/station-routes';
import type { Context } from 'hono';
import {
  checkStationEndpoint,
  createStationInvitationProbe,
  type StationEndpointProbe,
  type TailscaleRunner,
} from '../../services/connections/tailscale-serve-exposure.js';
import type { StationHttpApp } from '../bootstrap/station-http-app.js';
import { isAgentOriginatedRequest } from '../mcp/station-control-caller.js';

export interface PairingEndpointCheckOptions {
  readonly environmentId: () => Promise<string>;
  readonly runner: TailscaleRunner;
  readonly probe?: StationEndpointProbe;
  readonly mayCheckInvitation?: (
    request: Request,
    origin: string,
  ) => Promise<boolean>;
  readonly invitationProbe?: StationEndpointProbe;
}

/** Checks running at once; more are refused rather than queued. */
const MAX_CONCURRENT_CHECKS = 4;

type HonoApp = StationHttpApp;

/** The HTTPS origin to check, or `undefined` for anything else. */
function checkableOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username || url.password)
    return undefined;
  // A pairing code never carries a loopback or unspecified address: it would
  // point the phone at itself, and this host would probe itself. The panel
  // refuses the same addresses with the same predicate before asking.
  if (isLoopbackOrUnspecifiedHost(url.hostname)) return undefined;
  return url.origin;
}

export function configurePairingEndpointCheckRoute(
  app: HonoApp,
  input: {
    readonly options: PairingEndpointCheckOptions | undefined;
    readonly isPrincipalCurrent: (request: Request) => boolean;
    /** Whether this caller may make a pairing code (the offer route's rule). */
    readonly mayCreateOffer: (request: Request) => boolean;
    readonly approvalRequiresOperator: (c: Context) => Response;
  },
): void {
  const invitationProbe =
    input.options?.invitationProbe ?? createStationInvitationProbe();
  let running = 0;
  app.post(STATION_ENDPOINT_CHECK_PATH, async (c) => {
    const options = input.options;
    if (!options) return c.json({ error: 'not_found' }, 404);
    const request = c.req.raw;
    if (!input.isPrincipalCurrent(request))
      return c.json({ error: 'unauthorized' }, 401);
    if (isAgentOriginatedRequest(request) || !input.mayCreateOffer(request))
      return input.approvalRequiresOperator(c);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      body = undefined;
    }
    const candidate =
      body && typeof body === 'object' && 'endpoint' in body
        ? body.endpoint
        : undefined;
    const endpoint = checkableOrigin(candidate);
    if (!endpoint) return c.json({ error: 'invalid_request' }, 400);
    const invitation =
      !!body &&
      typeof body === 'object' &&
      'purpose' in body &&
      body.purpose === 'invitation';
    if (invitation && candidate !== endpoint)
      return c.json({ error: 'invalid_request' }, 400);
    if (running >= MAX_CONCURRENT_CHECKS) return c.json({ error: 'busy' }, 429);
    running += 1;
    let result: StationEndpointCheck['result'];
    try {
      if (
        invitation &&
        !(await options.mayCheckInvitation?.(request, endpoint))
      )
        return c.json({ error: 'route_unavailable' }, 403);
      result = await checkStationEndpoint({
        origin: endpoint,
        environmentId: await options.environmentId(),
        runner: options.runner,
        probe: invitation ? invitationProbe : options.probe,
      });
    } finally {
      running -= 1;
    }
    if (!input.isPrincipalCurrent(request))
      return c.json({ error: 'unauthorized' }, 401);
    if (invitation && !(await options.mayCheckInvitation?.(request, endpoint)))
      return c.json({ error: 'route_unavailable' }, 403);
    c.header('Cache-Control', 'no-store');
    const check = { endpoint, result } satisfies StationEndpointCheck;
    return c.json(invitation ? { ...check, purpose: 'invitation' } : check);
  });
}
