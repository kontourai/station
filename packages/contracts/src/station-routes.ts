/**
 * The addresses a Station reports it can be reached on, for a paired device to
 * learn as additional routes to the same saved Station
 * (docs/design/station-routes.md). Only the Station the device is already
 * authenticated with is asked, and every learned route is still checked
 * against the handshake's `environmentId` before it is used.
 */
export const STATION_ROUTES_PATH = '/api/system/routes' as const;

/** How the Station is reached on an advertised address. */
export type StationRouteKind = 'lan' | 'tailscale' | 'tailscale-https';

export interface StationRoute {
  kind: StationRouteKind;
  /** An `http:` or `https:` origin, with no path. */
  url: string;
}

export interface StationRoutesResponse {
  environmentId: string;
  routes: StationRoute[];
  publication?: StationRoutePublication;
}

export interface StationRoutePublication {
  consentOrigin: string | null;
  source: 'configured' | 'tailscale' | 'unavailable';
  appOrigins: string[];
  status: 'ready' | 'unavailable' | 'ambiguous' | 'disabled';
}

const ROUTE_KINDS: ReadonlySet<string> = new Set<StationRouteKind>([
  'lan',
  'tailscale',
  'tailscale-https',
]);

/** Upper bound on routes a client accepts from one answer. */
export const MAX_STATION_ROUTES = 16;

function routeOrigin(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return url.origin === value ? value : null;
  } catch {
    return null;
  }
}

export function isTrustedConsentOrigin(value: string): boolean {
  if (routeOrigin(value) !== value) return false;
  const url = new URL(value);
  const labels = url.hostname.split('.');
  return (
    url.protocol === 'https:' &&
    url.port !== '0' &&
    url.hostname.length <= 253 &&
    labels.every((label) =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
    ) &&
    !/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)
  );
}

function parsePublication(value: unknown): StationRoutePublication | null {
  if (!value || typeof value !== 'object') return null;
  const { consentOrigin, source, appOrigins, status } = value as Record<
    string,
    unknown
  >;
  if (
    consentOrigin !== null &&
    (typeof consentOrigin !== 'string' ||
      !isTrustedConsentOrigin(consentOrigin))
  ) {
    return null;
  }
  if (
    source !== 'configured' &&
    source !== 'tailscale' &&
    source !== 'unavailable'
  ) {
    return null;
  }
  if (
    status !== 'ready' &&
    status !== 'unavailable' &&
    status !== 'ambiguous' &&
    status !== 'disabled'
  ) {
    return null;
  }
  if (
    !Array.isArray(appOrigins) ||
    appOrigins.length > MAX_STATION_ROUTES ||
    (status === 'ready' && consentOrigin === null) ||
    (source === 'unavailable' && consentOrigin !== null)
  ) {
    return null;
  }
  const origins = new Set<string>();
  for (const candidate of appOrigins) {
    const origin = routeOrigin(candidate);
    if (origin === null) return null;
    origins.add(origin);
  }
  return {
    consentOrigin,
    source,
    appOrigins: [...origins],
    status,
  };
}

/**
 * Validates a `GET /api/system/routes` answer. Invalid entries are dropped
 * rather than failing the whole answer, so one bad address never hides the
 * rest; a missing `environmentId` fails it, because the client cannot tell
 * which Station the routes belong to.
 */
export function parseStationRoutesResponse(
  value: unknown,
): StationRoutesResponse | null {
  if (!value || typeof value !== 'object') return null;
  const { environmentId, routes, publication } = value as Record<
    string,
    unknown
  >;
  if (typeof environmentId !== 'string' || !environmentId) return null;
  if (!Array.isArray(routes)) return null;
  const seen = new Set<string>();
  const parsed: StationRoute[] = [];
  for (const entry of routes) {
    if (!entry || typeof entry !== 'object') continue;
    const { kind, url } = entry as Record<string, unknown>;
    const origin = routeOrigin(url);
    if (typeof kind !== 'string' || !ROUTE_KINDS.has(kind) || !origin) {
      continue;
    }
    if (seen.has(origin)) continue;
    seen.add(origin);
    parsed.push({ kind: kind as StationRouteKind, url: origin });
    if (parsed.length === MAX_STATION_ROUTES) break;
  }
  const parsedPublication = parsePublication(publication);
  return {
    environmentId,
    routes: parsed,
    ...(parsedPublication ? { publication: parsedPublication } : {}),
  };
}

/**
 * Whether a phone can reach this Station, and the one thing that would fix it
 * when it cannot (#6048). Read by the host's Connect a device panel when
 * `GET /api/system/routes` yields no HTTPS address a pairing code can carry.
 * Served by personal Stations; a host that answers 404 (hosted, or an older
 * one with the `host-reachability` preview off) has no diagnosis to give, and
 * the panel keeps its manual address form.
 */
export const STATION_REACHABILITY_PATH = '/api/pairing/reachability' as const;
/**
 * Make this Station reachable on the operator's tailnet (Tailscale Serve).
 * The body is a {@link StationTailnetPublishRequest}.
 */
export const STATION_TAILNET_PUBLISH_PATH =
  '/api/pairing/reachability/tailnet' as const;

/**
 * The publish request. Make reachable is a Developer tools action (owner
 * decision of 2026-12-24): a client sends `developerTools: true` only while
 * Developer tools is on in it. A host refuses the publish with
 * `developer_tools_off` unless it says so or the host kept the action for a
 * home whose `host-reachability` preview was saved on
 * ({@link StationReachability.publishKept}). This is what the panel offers,
 * not an authority: publishing stays the operator's on this computer.
 * Removal never needs it.
 */
export interface StationTailnetPublishRequest {
  developerTools?: boolean;
}
/**
 * Undo {@link STATION_TAILNET_PUBLISH_PATH} for one origin. A POST with a body,
 * like the allowed-address removal, because a DELETE body does not survive
 * every proxy a Station sits behind.
 */
export const STATION_TAILNET_UNPUBLISH_PATH =
  '/api/pairing/reachability/tailnet/remove' as const;

/**
 * - `reachable`: at least one HTTPS address another device can use exists.
 * - `no-tailscale`: Tailscale is not installed, signed out, or stopped.
 * - `magicdns-off`: Tailscale runs, but MagicDNS or HTTPS certificates are off,
 *   so it has no `*.ts.net` HTTPS name to serve on.
 * - `serve-elsewhere`: Tailscale Serve is set up on this computer, but only
 *   for other apps.
 * - `not-published`: Tailscale is ready and nothing serves this Station yet.
 * - `lan-http-only`: no Tailscale; this Station answers only plain HTTP on the
 *   local network, which a pairing code cannot carry.
 */
export type StationReachabilityCode =
  | 'reachable'
  | 'no-tailscale'
  | 'magicdns-off'
  | 'serve-elsewhere'
  | 'not-published'
  | 'lan-http-only';

/** Why Tailscale is unusable, when the code is `no-tailscale` or `magicdns-off`. */
export type StationReachabilityDetail =
  | 'not-installed'
  | 'signed-out'
  | 'stopped'
  | 'magicdns-off'
  | 'https-off';

export interface StationReachability {
  code: StationReachabilityCode;
  detail?: StationReachabilityDetail;
  /**
   * `loopback` when the Station listens only on this computer, which is why
   * no local-network address is offered.
   */
  listener: 'loopback' | 'network';
  /** This node's MagicDNS name, when Tailscale has one. */
  tailnetHost?: string;
  /**
   * HTTPS origins on the tailnet that Tailscale Serve points at this Station
   * alone: what the caller may remove with
   * {@link STATION_TAILNET_UNPUBLISH_PATH}.
   */
  published: string[];
  /** Whether this caller may publish or remove (the operator on this computer). */
  canPublish: boolean;
  /**
   * Set when this host keeps Make reachable without Developer tools: the
   * home had the retired `host-reachability` preview saved on.
   */
  publishKept?: boolean;
  /** Set when a managed policy keeps this Station on this computer. */
  managedPolicy?: boolean;
}

const REACHABILITY_CODES: ReadonlySet<string> =
  new Set<StationReachabilityCode>([
    'reachable',
    'no-tailscale',
    'magicdns-off',
    'serve-elsewhere',
    'not-published',
    'lan-http-only',
  ]);
const REACHABILITY_DETAILS: ReadonlySet<string> =
  new Set<StationReachabilityDetail>([
    'not-installed',
    'signed-out',
    'stopped',
    'magicdns-off',
    'https-off',
  ]);

/** Validates a `GET /api/pairing/reachability` answer, or `null`. */
export function parseStationReachability(
  value: unknown,
): StationReachability | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const { code, detail, listener, tailnetHost, published, canPublish } = record;
  if (typeof code !== 'string' || !REACHABILITY_CODES.has(code)) return null;
  if (listener !== 'loopback' && listener !== 'network') return null;
  if (typeof canPublish !== 'boolean') return null;
  if (
    detail !== undefined &&
    (typeof detail !== 'string' || !REACHABILITY_DETAILS.has(detail))
  )
    return null;
  if (
    tailnetHost !== undefined &&
    (typeof tailnetHost !== 'string' ||
      !isTrustedConsentOrigin(`https://${tailnetHost}`))
  )
    return null;
  if (!Array.isArray(published) || published.length > MAX_STATION_ROUTES)
    return null;
  const origins: string[] = [];
  for (const entry of published) {
    if (typeof entry !== 'string' || !isTrustedConsentOrigin(entry))
      return null;
    origins.push(entry);
  }
  return {
    code: code as StationReachabilityCode,
    ...(detail ? { detail: detail as StationReachabilityDetail } : {}),
    listener,
    ...(tailnetHost ? { tailnetHost: tailnetHost as string } : {}),
    published: origins,
    canPublish,
    ...(record.managedPolicy === true ? { managedPolicy: true } : {}),
    ...(record.publishKept === true ? { publishKept: true } : {}),
  };
}

/** A successful publish: the verified HTTPS origin a pairing code can carry. */
export interface StationTailnetPublication {
  origin: string;
  /** False when an existing mapping to this Station was reused. */
  configured: boolean;
}

/**
 * Why a publish or removal was refused. Each has a fix the panel names:
 * - `managed_policy`: an organization policy keeps Station on this computer.
 * - `developer_tools_off`: a publish from a client without Developer tools
 *   on, where the host did not keep the action ({@link StationTailnetPublishRequest}).
 * - `tailscale_unavailable`, `magicdns_off`: see the reachability read.
 * - `no_free_port`: every HTTPS port Station would try is in use.
 * - `serve_failed`: `tailscale serve` refused the change.
 * - `probe_mismatch`: the address answered as a different Station; the new
 *   mapping was removed again.
 * - `probe_unreachable`: the address did not answer in time; the new mapping
 *   was removed again.
 * - `not_owned`: the origin is not served by this Station alone.
 * - `port_taken`: the free port was taken between choosing it and using it;
 *   nothing changed.
 * - `serve_unverified`: Serve accepted the mapping, but Station could not
 *   read Serve back to confirm it; the address may still be shared.
 * - `remove_failed`: Station could not remove a mapping it made; the address
 *   is still shared.
 *
 * The last two carry the address and the command that removes it by hand
 * ({@link StationTailnetPublishFailure}).
 */
export type StationTailnetPublishError =
  | 'managed_policy'
  | 'developer_tools_off'
  | 'tailscale_unavailable'
  | 'magicdns_off'
  | 'no_free_port'
  | 'serve_failed'
  | 'probe_mismatch'
  | 'probe_unreachable'
  | 'not_owned'
  | 'port_taken'
  | 'serve_unverified'
  | 'remove_failed';

/** A refused publish or removal; `origin` is set when it may still be shared. */
export interface StationTailnetPublishFailure {
  error: StationTailnetPublishError;
  /** The address Station may have left shared. */
  origin?: string;
  /** The command that removes it by hand, e.g. `tailscale serve --https=8444 off`. */
  teardown?: string;
}

const TAILNET_PUBLISH_ERRORS: ReadonlySet<string> =
  new Set<StationTailnetPublishError>([
    'managed_policy',
    'developer_tools_off',
    'tailscale_unavailable',
    'magicdns_off',
    'no_free_port',
    'serve_failed',
    'probe_mismatch',
    'probe_unreachable',
    'not_owned',
    'port_taken',
    'serve_unverified',
    'remove_failed',
  ]);

const TEARDOWN_COMMAND = /^tailscale serve --https=\d{1,5} off$/;

/**
 * Reads the stranded address from a refusal body. Only a trusted origin and
 * the exact teardown command shape are kept, so a refusal cannot put
 * arbitrary text in front of the operator as a command to run.
 */
export function parseStationTailnetPublishFailure(
  value: unknown,
): StationTailnetPublishFailure | null {
  if (!value || typeof value !== 'object') return null;
  const { error, origin, teardown } = value as Record<string, unknown>;
  if (typeof error !== 'string' || !TAILNET_PUBLISH_ERRORS.has(error))
    return null;
  return {
    error: error as StationTailnetPublishError,
    ...(typeof origin === 'string' && isTrustedConsentOrigin(origin)
      ? { origin }
      : {}),
    ...(typeof teardown === 'string' && TEARDOWN_COMMAND.test(teardown)
      ? { teardown }
      : {}),
  };
}

export function parseStationTailnetPublication(
  value: unknown,
): StationTailnetPublication | null {
  if (!value || typeof value !== 'object') return null;
  const { origin, configured } = value as Record<string, unknown>;
  if (typeof origin !== 'string' || !isTrustedConsentOrigin(origin))
    return null;
  if (typeof configured !== 'boolean') return null;
  return { origin, configured };
}

/**
 * Asks whether a typed address answers as this Station before Connect a
 * device puts it in a pairing code (#6048). A POST with `{ endpoint }`: the
 * host reads `<endpoint>/.well-known/station/v1` itself, so a browser's
 * cross-origin rules cannot hide the answer, and compares the environment id
 * with its own. A host that answers anything but a valid
 * {@link StationEndpointCheck} (an older Station's 404) has no check to give;
 * the panel then makes the code as it did before.
 */
export const STATION_ENDPOINT_CHECK_PATH =
  '/api/pairing/endpoint-check' as const;

/** An IPv4 dotted quad that is loopback (127/8) or unspecified (0.0.0.0). */
function isSelfIPv4(value: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((octet) => octet > 255)) return false;
  return octets[0] === 127 || octets.every((octet) => octet === 0);
}

/**
 * Whether a host name points a device back at itself: `localhost` and any
 * `*.localhost`, loopback (127/8, `::1`), unspecified (`0.0.0.0`, `::`), and
 * the IPv4-mapped IPv6 forms of those (`::ffff:127.0.0.1`, `::ffff:0.0.0.0`).
 * A pairing code with such an address would open the phone against itself,
 * and a host checking it would probe itself, so Connect a device refuses it
 * and `POST /api/pairing/endpoint-check` answers `400`. Takes a URL
 * `hostname`, bracketed or not; WHATWG URL parsing has already normalized
 * forms such as `127.1`, `2130706433` and `[0:0::1]`.
 */
export function isLoopbackOrUnspecifiedHost(hostname: string): boolean {
  let host = hostname.toLowerCase();
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (isSelfIPv4(host)) return true;
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (host === '::' || host === '::1') return true;
  const mapped = /^::ffff:(.+)$/.exec(host)?.[1];
  if (!mapped) return false;
  if (isSelfIPv4(mapped)) return true;
  // The URL parser writes a mapped address as two hex groups.
  const groups = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped);
  if (!groups) return false;
  const high = Number.parseInt(groups[1], 16);
  const low = Number.parseInt(groups[2], 16);
  return high >> 8 === 127 || (high === 0 && low === 0);
}

/** {@link isLoopbackOrUnspecifiedHost} for a whole address; `false` for a non-URL. */
export function isLoopbackOrUnspecifiedUrl(value: string): boolean {
  try {
    return isLoopbackOrUnspecifiedHost(new URL(value).hostname);
  } catch {
    return false;
  }
}

/**
 * - `same-station`: the address answers with this Station's environment id.
 * - `different-station`: something answers there, but not this Station.
 * - `unreachable`: nothing answered from this computer in time, or the answer
 *   was not a Station's (wrong status, not JSON, a certificate error).
 */
export type StationEndpointCheckResult =
  | 'same-station'
  | 'different-station'
  | 'unreachable';

export interface StationEndpointCheck {
  /** The HTTPS origin that was checked. */
  endpoint: string;
  result: StationEndpointCheckResult;
}

const ENDPOINT_CHECK_RESULTS: ReadonlySet<string> =
  new Set<StationEndpointCheckResult>([
    'same-station',
    'different-station',
    'unreachable',
  ]);

/** Validates a `POST /api/pairing/endpoint-check` answer, or `null`. */
export function parseStationEndpointCheck(
  value: unknown,
): StationEndpointCheck | null {
  if (!value || typeof value !== 'object') return null;
  const { endpoint, result } = value as Record<string, unknown>;
  if (typeof result !== 'string' || !ENDPOINT_CHECK_RESULTS.has(result))
    return null;
  if (typeof endpoint !== 'string') return null;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.origin !== endpoint) return null;
  return { endpoint, result: result as StationEndpointCheckResult };
}
