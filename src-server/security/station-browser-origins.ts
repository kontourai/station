import type { IncomingMessage } from 'node:http';
import { STATION_NATIVE_SHELL_ORIGINS } from '@kontourai/station-shared/native-shell-origin';
import type { VerifyClientCallbackAsync } from 'ws';
import { publicIngressOriginResolver } from '../services/tailscale/public-ingress-origin.js';
import {
  classifyRuntimePeer,
  type RuntimePeerClass,
} from './runtime-request-security.js';

/**
 * The browser origins Station treats as its own UI: every configured
 * `ALLOWED_ORIGINS` entry (the CLI adds the UI listener's origins and any
 * `--allowed-origin`), the runtime server's own loopback origins, the packaged
 * Tauri shells, and the bound host when it is a specific address.
 *
 * This is the single origin policy for browser callers. The HTTP API's origin
 * gate and the credential-free WebSocket listeners both read it, so a browser
 * page that may not call the API cannot reach a terminal or voice socket
 * either.
 */
export function resolveStationBrowserOrigins(input: {
  port: number;
  host?: string;
  allowedOriginsEnv?: string;
}): string[] {
  const origins = new Set(
    (input.allowedOriginsEnv ?? process.env.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
  origins.add(`http://localhost:${input.port}`);
  origins.add(`http://127.0.0.1:${input.port}`);
  origins.add(`http://[::1]:${input.port}`);
  for (const origin of STATION_NATIVE_SHELL_ORIGINS) origins.add(origin);
  if (input.host && input.host !== '0.0.0.0' && input.host !== '::') {
    // An IPv6 literal appears bracketed in a browser Origin.
    const authority =
      input.host.includes(':') && !input.host.startsWith('[')
        ? `[${input.host}]`
        : input.host;
    origins.add(`http://${authority}:${input.port}`);
    origins.add(`https://${authority}:${input.port}`);
  }
  return [...origins];
}

/**
 * The origins the Station page lists as fixed: this Station's own addresses
 * (its loopback origins and the specific host it is bound to) and the ones its
 * start-up configuration names. A person can see them but not remove them
 * there; the packaged shells' origins are not addresses a person types, so
 * they are not listed.
 */
export function describeFixedStationOrigins(input: {
  port: number;
  host?: string;
  allowedOriginsEnv?: string;
}): { own: string[]; startup: string[] } {
  const all = resolveStationBrowserOrigins(input);
  const shells = new Set<string>(STATION_NATIVE_SHELL_ORIGINS);
  const fromStartup = new Set(
    (input.allowedOriginsEnv ?? process.env.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
  const bare = resolveStationBrowserOrigins({
    port: input.port,
    host: input.host,
    allowedOriginsEnv: '',
  });
  const own = bare.filter((origin) => !shells.has(origin));
  return {
    own,
    startup: all.filter(
      (origin) =>
        fromStartup.has(origin) && !own.includes(origin) && !shells.has(origin),
    ),
  };
}

/**
 * The one answer to "is this browser Origin this Station's own?": an exact
 * configured origin ({@link resolveStationBrowserOrigins}), else the HTTPS
 * origin the local Tailscale daemon publishes for this Station's own
 * listener (`PublicIngressOriginResolver.isOwnedOrigin`: own MagicDNS name,
 * own ports only, Funnel off, no foreign handlers). The configured set is
 * checked first, so an explicit entry never waits on the daemon, and the
 * owned check refuses any non-`*.ts.net` origin without spawning `tailscale`.
 *
 * The HTTP origin gates, the pairing origin check, the credential-free
 * WebSocket listeners and the sign-in origin picker all read this policy.
 */
export interface StationOriginPolicy {
  /** Exact configured origins, in configured order. */
  readonly configured: readonly string[];
  /**
   * Whether this origin is one of Station's own: the credentialed HTTP API,
   * the credential-free WebSocket listeners and every cookie-backed route read
   * this. An address the operator added never passes it.
   */
  admits(origin: string): Promise<boolean>;
  /**
   * {@link admits}, or an address the operator added. Only two things read
   * this: the pairing requests that carry no credential (the code request, the
   * bearer exchange and the address check), and the HTTP gate for a request
   * that carries the device's own `Authorization` bearer and no cookie. An
   * added address is never credentialed: no cookie, no credentialed CORS, no
   * account session, and no WebSocket.
   */
  admitsForPairing(origin: string): Promise<boolean>;
  /**
   * Whether this origin is an address the operator added and nothing more: on
   * the added list, and not one of Station's own. It is the one question the
   * bearer-only boundary asks, of an `Origin` header, of the address a request
   * with no `Origin` was sent to, and of a voice upgrade.
   */
  isAddedOnly(origin: string): Promise<boolean>;
}

export function createStationOriginPolicy(input: {
  configured: readonly string[];
  /**
   * Origins the operator added from the Station page, bearer-only. Read
   * on every check, so an addition or removal applies at once. It never
   * widens {@link StationOriginPolicy.admits}.
   */
  pairingOnly?: () => readonly string[];
  isOwnedOrigin?: (origin: string) => Promise<boolean>;
}): StationOriginPolicy {
  const configured = Object.freeze([...new Set(input.configured)]);
  const exact = new Set(configured);
  const admits = async (origin: string): Promise<boolean> => {
    if (exact.has(origin)) return true;
    if (!input.isOwnedOrigin) return false;
    return (await input.isOwnedOrigin(origin).catch(() => false)) === true;
  };
  return {
    configured,
    admits,
    async admitsForPairing(origin) {
      if (input.pairingOnly?.().includes(origin)) return true;
      return admits(origin);
    },
    async isAddedOnly(origin) {
      // The list is read first: it is a memory lookup, and the owned-origin
      // check behind `admits` may ask the Tailscale daemon.
      if (!input.pairingOnly?.().includes(origin)) return false;
      return !(await admits(origin));
    },
  };
}

/**
 * The production policy for the runtime listening on `port`. The owned-origin
 * resolver is memoized per port process-wide, so every caller composing this
 * shares one daemon cache and one answer.
 */
export function stationOriginPolicy(input: {
  port: number;
  host?: string;
  /** The operator's added addresses, admitted for pairing requests alone. */
  pairingOnly?: () => readonly string[];
}): StationOriginPolicy {
  return createStationOriginPolicy({
    configured: resolveStationBrowserOrigins({
      port: input.port,
      host: input.host,
    }),
    pairingOnly: input.pairingOnly,
    isOwnedOrigin: publicIngressOriginResolver(input.port).isOwnedOrigin,
  });
}

const addedAddressRequests = new WeakSet<Request>();

/**
 * Records that this request came from a page on an address the operator only
 * added, so a read the page makes about what it can use (the voice socket's
 * port) can say plainly that the socket is closed to it instead of leaving the
 * page to meet a refused upgrade it cannot read.
 */
export function markAddedAddressRequest(request: Request): void {
  addedAddressRequests.add(request);
}

export function isAddedAddressRequest(request: Request): boolean {
  return addedAddressRequests.has(request);
}

const WEBSOCKET_ORIGIN_FORBIDDEN = {
  status: 403,
  reason: 'origin_forbidden',
} as const;

/**
 * Upgrade-time guard for a WebSocket listener that admits some callers
 * without a credential (loopback peers, or every peer when the listener runs
 * without authentication).
 *
 * Browsers let any page open a cross-origin WebSocket to a loopback port, and
 * a loopback peer is admitted without a credential, so an upgrade that carries
 * an `Origin` header (or `Sec-WebSocket-Origin`, which protocol-version-8
 * clients send) on that path must name one of Station's own UI origins. An
 * upgrade with neither header comes from a non-browser client (the CLI, the
 * native shell's Rust bridge, a local script); that caller is already a local
 * process with the operator's privileges, so it keeps today's loopback
 * admission. Peers that must present a credential are left to the
 * credential handshake: the origin check adds nothing there, with one
 * exception. A page on an address the operator only added holds its own
 * bearer, so it would pass that handshake, and the voice socket is closed to
 * such a page. Its upgrade is refused for a peer of either class.
 */
export function createCredentialFreeOriginVerifier(options: {
  /** Absent refuses every browser-shaped upgrade on the credential-free path. */
  origins?: Pick<StationOriginPolicy, 'admits'> &
    Partial<Pick<StationOriginPolicy, 'isAddedOnly'>>;
  /** True when non-loopback peers must authenticate before admission. */
  credentialRequired: boolean;
  classifyPeer?: (address: string | undefined) => RuntimePeerClass;
  onRejected?: (peerClass: RuntimePeerClass) => void;
}): VerifyClientCallbackAsync<IncomingMessage> {
  return ({ req }, callback) => {
    // `ws` reports only one of these as `info.origin` depending on the
    // client's Sec-WebSocket-Version, so read both headers directly: an
    // upgrade presenting either one is a browser-shaped caller.
    const presented = [
      req.headers.origin,
      req.headers['sec-websocket-origin'],
    ].flatMap((value) => (value === undefined ? [] : [value].flat()));
    if (presented.length === 0) {
      callback(true);
      return;
    }
    const address = req.socket.remoteAddress;
    const peerClass =
      options.classifyPeer?.(address) ?? classifyRuntimePeer(address).peerClass;
    const policy = options.origins;
    const refuse = () => {
      options.onRejected?.(peerClass);
      callback(
        false,
        WEBSOCKET_ORIGIN_FORBIDDEN.status,
        WEBSOCKET_ORIGIN_FORBIDDEN.reason,
      );
    };
    if (options.credentialRequired && peerClass !== 'loopback') {
      if (policy === undefined) {
        callback(true);
        return;
      }
      void Promise.all(
        presented.map(
          async (origin) => (await policy.isAddedOnly?.(origin)) === true,
        ),
      )
        .then((added) => (added.some(Boolean) ? refuse() : callback(true)))
        // A policy that cannot answer must not open the socket to a page it
        // may be refusing: this path admitted on the handshake alone before.
        .catch(() => refuse());
      return;
    }
    // The same policy, and so the same exact match, as the HTTP origin gate.
    void (async () =>
      policy !== undefined &&
      (
        await Promise.all(presented.map((origin) => policy.admits(origin)))
      ).every(Boolean))().then(
      (admitted) => {
        if (admitted) callback(true);
        else refuse();
      },
      () =>
        callback(
          false,
          WEBSOCKET_ORIGIN_FORBIDDEN.status,
          WEBSOCKET_ORIGIN_FORBIDDEN.reason,
        ),
    );
  };
}
