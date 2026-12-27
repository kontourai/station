import {
  type ConnectionFailureReason,
  type ConnectionHealthCheckResult,
  type ConnectionHealthFailureEvidence,
  classifyHttpFailureResponse,
  classifyNativeTransportRefusal,
  HEALTH_PROBE_TIMEOUT_MS,
  isNativeTransportSaturation,
  type SavedConnection,
} from '@kontourai/station-connect';
import { PUBLIC_STATION_HANDSHAKE_PATH } from '@kontourai/station-contracts/environment-security';
import { authenticatedFetch } from '@kontourai/station-sdk';
import {
  beginClientProtocolObservation,
  clientProtocolHeaders,
} from '@kontourai/station-shared/client-protocol';
import { isBlockingCompatibility } from './compatibilityLoader';
import { isStationUiProxyUnavailableResponse } from './station-ui-proxy';

type HealthRoute =
  | {
      kind: 'native-direct';
      identityTransport: typeof fetch;
      /**
       * The public handshake's transport when the webview cannot reach the
       * Station itself (the pinned local listener, #6019).
       */
      handshakeTransport?: typeof fetch;
      isCurrent(): boolean;
    }
  | {
      kind: 'relay';
      transport: typeof fetch;
      identityTransport?: typeof fetch;
      isCurrent(): boolean;
      clientOrigin: string;
      credential?: string;
    }
  | {
      kind: 'native-relay';
      transport: typeof fetch;
      identityTransport?: typeof fetch;
      isCurrent(): boolean;
    }
  | { kind: 'reject' }
  | null;
type BrokerRoute = NonNullable<SavedConnection['brokerRoute']>;

function relayAuthorityFailure(
  error: unknown,
): ConnectionHealthCheckResult | null {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined;
  if (
    code === 'station_application_authority_required' ||
    code === 'station_application_authority_invalid'
  )
    return {
      ok: false,
      reason: 'authentication-failed',
      evidence: { kind: 'local-authority', code },
    };
  if (code === 'station_relay_route_stale')
    return { ok: false, reason: 'undetermined' };
  return null;
}
let healthRouteResolver:
  | ((
      origin: string,
      brokerRoute?: BrokerRoute,
      authenticated?: boolean,
    ) => HealthRoute | Promise<HealthRoute>)
  | undefined;
const nativeHealthResponseBindings = new WeakMap<Response, () => boolean>();

/** Installed by the active Station owner, never by broker discovery. */
export function setStationHealthRouteResolver(
  resolver?: (
    origin: string,
    brokerRoute?: BrokerRoute,
    authenticated?: boolean,
  ) => HealthRoute | Promise<HealthRoute>,
): void {
  healthRouteResolver = resolver;
}

/** An unauthenticated read over the route the active Station is reached by. */
export async function healthFetch(
  url: string | URL,
  init?: RequestInit,
  brokerRoute?: BrokerRoute,
): Promise<Response> {
  const origin = new URL(url).origin;
  const route = await healthRouteResolver?.(origin, brokerRoute, false);
  if (brokerRoute && !route)
    return Promise.reject(new Error('Station broker route is not ready'));
  if (route?.kind === 'reject')
    return Promise.reject(new Error('Station route is not ready'));
  if (route?.kind === 'native-direct') {
    if (!route.isCurrent()) throw new Error('Station route is retired');
    if (route.handshakeTransport) return route.handshakeTransport(url, init);
  }
  if (route?.kind === 'native-relay') {
    if (!route.isCurrent()) throw new Error('Station route is retired');
    return route.transport(url, init);
  }
  if (route?.kind === 'relay') {
    if (!route.isCurrent())
      return Promise.reject(new Error('Station route is retired'));
    return route.transport(url, {
      ...init,
      headers: {
        ...Object.fromEntries(new Headers(init?.headers)),
        Origin: route.clientOrigin,
      },
    });
  }
  return fetch(url, init);
}

/**
 * Browser callers retain their explicit per-connection credential behavior.
 * Desktop deliberately supplies no credential string, which selects the
 * origin-scoped native broker configured by ApiBaseContext instead.
 */
async function stationAuthenticatedFetch(
  url: string | URL,
  credential: string | undefined,
  init?: RequestInit,
  brokerRoute?: BrokerRoute,
): Promise<Response> {
  const route = await healthRouteResolver?.(
    new URL(url).origin,
    brokerRoute,
    true,
  );
  if (brokerRoute && !route)
    return Promise.reject(new Error('Station broker route is not ready'));
  if (route?.kind === 'reject')
    return Promise.reject(new Error('Station route is not ready'));
  if (route?.kind === 'native-direct') {
    if (!route.isCurrent()) throw new Error('Station route is retired');
    const response = await route.identityTransport(url, init);
    if (!route.isCurrent()) throw new Error('Station route is retired');
    nativeHealthResponseBindings.set(response, route.isCurrent);
    return response;
  }
  if (route?.kind === 'native-relay') {
    if (!route.identityTransport || !route.isCurrent())
      throw Object.assign(
        new Error('Native application authority is not ready'),
        {
          code: 'station_application_authority_required',
        },
      );
    return route.identityTransport(url, init);
  }
  if (route?.kind === 'relay') {
    if (!route.identityTransport || !route.isCurrent()) {
      return Promise.reject(
        Object.assign(
          new Error('Approved Station application authority is not ready'),
          { code: 'station_application_authority_required' },
        ),
      );
    }
    return route.identityTransport(url, {
      ...init,
      headers: {
        ...Object.fromEntries(new Headers(init?.headers)),
        Origin: route.clientOrigin,
        // A relay route is not a browser fetch, so no preflight governs it.
        ...clientProtocolHeaders(url, true),
        ...(credential && !new Headers(init?.headers).has('Authorization')
          ? { Authorization: `Bearer ${credential}` }
          : {}),
      },
    });
  }
  if (!credential) return authenticatedFetch(url, init);
  return healthFetch(url, {
    ...init,
    headers: {
      ...(init?.headers ?? {}),
      ...clientProtocolHeaders(url),
      Authorization: `Bearer ${credential}`,
    },
  });
}

/**
 * The `error.code` a Station attaches to its own refusals (`runtime-http.ts`
 * answers `{ error: { code } }` for every 401/403 it emits).
 *
 * Returns `undefined` whenever the body cannot be read or carries no code —
 * an intermediary's own error page, an empty body, a Station older than the
 * coded vocabulary. That is a genuine "could not look", and
 * `classifyHttpFailureResponse` treats it as one rather than falling through
 * to a neighbouring meaning.
 */
async function readStationErrorCode(
  response: Response,
): Promise<string | undefined> {
  try {
    const body = (await response.json()) as {
      error?: { code?: unknown } | null;
    };
    const code = body?.error?.code;
    return typeof code === 'string' && code.length > 0 ? code : undefined;
  } catch {
    return undefined;
  }
}

/**
 * archive#3297 — the single derivation both probes below use for a non-OK
 * HTTP response, so they can never disagree again about what a status means.
 */
async function failedResponse(
  response: Response,
  phase: Extract<ConnectionHealthFailureEvidence, { kind: 'http' }>['phase'],
): Promise<ConnectionHealthCheckResult> {
  const { status } = response;
  const proxyUnavailable = await isStationUiProxyUnavailableResponse(response);
  const code = await readStationErrorCode(response);
  return {
    ok: false,
    reason: proxyUnavailable
      ? 'host-unavailable'
      : classifyHttpFailureResponse(status, code),
    evidence: {
      kind: 'http',
      phase,
      status,
      ...(code === undefined ? {} : { code }),
    },
  };
}

export function checkServerHealth(
  url: string,
  credential?: string,
  signal?: AbortSignal,
): Promise<boolean> {
  return stationAuthenticatedFetch(
    `${url}/api/system/status`,
    credential,
    signal ? { signal } : undefined,
  )
    .then((response) => response.ok)
    .catch(() => false);
}

/**
 * Same probe as `checkServerHealth`, but says why it failed.
 *
 * A reachable Station that rejects the saved credential answers 401. Collapsing
 * that to `false` made the Connections UI report "Station cannot be reached at
 * this address", which sends the user to check the host — when the host is fine
 * and the credential is what needs replacing.
 *
 * `checkServerHealth` keeps its boolean shape because several callers branch on
 * it directly; this is the variant for surfaces that render a failure reason.
 */
export async function checkServerHealthDetailed(
  url: string,
  credential?: string,
): Promise<ConnectionHealthCheckResult> {
  try {
    const response = await stationAuthenticatedFetch(
      `${url}/api/system/status`,
      credential,
    );
    if (response.ok) return { ok: true };
    return await failedResponse(response, 'authenticated');
  } catch (error) {
    const relayFailure = relayAuthorityFailure(error);
    if (relayFailure) return relayFailure;
    // archive#1713: a desktop native-transport invoke-layer refusal (e.g.
    // "no host-authorized active Station") is not a transport failure at
    // all — recognize it before falling back to the generic reading. Only a
    // genuinely unrecognized thrown fetch (DNS, refused, offline) reaches
    // the 'unreachable' default.
    return {
      ok: false,
      reason: classifyNativeTransportRefusal(error) ?? 'unreachable',
    };
  }
}

export async function probeServerConnection(
  url: string,
  credential: string | undefined,
  expectedEnvironmentId: string | null,
  parentSignal: AbortSignal,
  brokerRoute?: BrokerRoute,
): Promise<ConnectionHealthCheckResult> {
  const controller = new AbortController();
  if (parentSignal.aborted) controller.abort(parentSignal.reason);
  const timeout = setTimeout(
    () => controller.abort('timeout'),
    HEALTH_PROBE_TIMEOUT_MS,
  );
  const abort = () => controller.abort(parentSignal.reason);
  parentSignal.addEventListener('abort', abort, { once: true });
  // station#2327: set once the public handshake has answered as the expected
  // Station. From then on, a deadline or a saturated native queue on the
  // identity read is a Station that is slow to give this device a turn — the
  // address demonstrably answers — not one that cannot be reached.
  const progress = { handshakeAnswered: false };
  // The deadline has to end the probe itself, not only the requests that
  // honour its signal. The route resolver (host IPC for a native relay route)
  // and the lazily loaded compatibility check take no signal, and a probe that
  // never settles leaves the health coordinator queueing every later trigger
  // behind it.
  const stopped = new Promise<ConnectionHealthCheckResult>((resolve) => {
    const settle = () =>
      resolve({
        ok: false,
        reason: stoppedProbeReason(controller.signal, progress),
      });
    if (controller.signal.aborted) settle();
    else controller.signal.addEventListener('abort', settle, { once: true });
  });
  try {
    return await Promise.race([
      probeUntilAnswered(
        url,
        credential,
        expectedEnvironmentId,
        controller.signal,
        progress,
        brokerRoute,
      ),
      stopped,
    ]);
  } finally {
    clearTimeout(timeout);
    parentSignal.removeEventListener('abort', abort);
  }
}

/** Why a probe that its deadline or its caller stopped did not answer. */
function stoppedProbeReason(
  signal: AbortSignal,
  progress: { handshakeAnswered: boolean },
): ConnectionFailureReason {
  if (signal.reason !== 'timeout') return 'unreachable';
  return progress.handshakeAnswered ? 'busy' : 'timeout';
}

async function probeUntilAnswered(
  url: string,
  credential: string | undefined,
  expectedEnvironmentId: string | null,
  signal: AbortSignal,
  progress: { handshakeAnswered: boolean },
  brokerRoute?: BrokerRoute,
): Promise<ConnectionHealthCheckResult> {
  const observeProtocol = beginClientProtocolObservation(url);
  try {
    const handshakeResponse = await healthFetch(
      new URL(PUBLIC_STATION_HANDSHAKE_PATH, url),
      {
        headers: { Accept: 'application/json' },
        priority: 'high',
        signal,
      },
      brokerRoute,
    );
    if (!handshakeResponse.ok) {
      return await failedResponse(handshakeResponse, 'handshake');
    }
    let handshake: {
      schemaVersion?: unknown;
      environmentId?: unknown;
      authentication?: { scheme?: unknown; protocolVersion?: unknown };
      transports?: { http?: unknown; sse?: unknown; websocket?: unknown };
      compatibility?: unknown;
    };
    try {
      handshake = await handshakeResponse.json();
    } catch {
      // A 200 whose body is not JSON is a captive portal, a proxy, or some
      // other thing answering at this address — reachable, and not a
      // Station. It used to fall into the catch below and be reported as a
      // transport failure, which is the same lie in a different place.
      return { ok: false, reason: 'unexpected-response' };
    }
    // A host upgraded or downgraded under a live client shows up here. The
    // verdict is deliberately evaluated before the schema checks below can
    // collapse it into the same undifferentiated failure: a `compatibility`
    // block that is absent or malformed is unverifiable and blocks before any
    // credentialed request is sent.
    if (await isBlockingCompatibility(handshake.compatibility)) {
      return { ok: false, reason: 'unsupported-capability-version' };
    }
    if (
      handshake.schemaVersion !== 1 ||
      handshake.authentication?.scheme !== 'bearer' ||
      handshake.authentication.protocolVersion !== 1 ||
      handshake.transports?.http !== 1 ||
      handshake.transports.sse !== 1 ||
      handshake.transports.websocket !== 1
    ) {
      return { ok: false, reason: 'unsupported-capability-version' };
    }
    if (
      typeof handshake.environmentId !== 'string' ||
      (expectedEnvironmentId &&
        handshake.environmentId !== expectedEnvironmentId)
    ) {
      return { ok: false, reason: 'identity-mismatch' };
    }
    // Only a verified handshake restores cross-origin header acceptance.
    observeProtocol(handshake.compatibility);
    progress.handshakeAnswered = true;
    const identityResponse = await stationAuthenticatedFetch(
      new URL('/api/system/identity', url),
      credential,
      // station#2327: on desktop this read would otherwise wait in the native
      // broker's ordinary-read queue behind every background poll, which is
      // exactly where it timed out on a stalled Station. `livenessProbe`
      // takes the broker's one reserved slot instead (or is refused at once).
      // It is carried as an untyped init field on purpose: the native
      // transport reads it (`authenticatedTransport.ts`), and nothing else is
      // meant to set it. Plain `fetch` ignores unknown init members.
      { signal, priority: 'high', livenessProbe: true } as RequestInit,
      brokerRoute,
    );
    if (!identityResponse.ok) {
      return await failedResponse(identityResponse, 'authenticated');
    }
    const identity = (await identityResponse.json()) as { bootId?: unknown };
    if (nativeHealthResponseBindings.get(identityResponse)?.() === false)
      throw new Error('Station route is retired');
    return typeof identity.bootId === 'string' && identity.bootId
      ? { ok: true, bootId: identity.bootId }
      : { ok: false, reason: 'unsupported-capability-version' };
  } catch (error) {
    const relayFailure = relayAuthorityFailure(error);
    if (relayFailure) return relayFailure;
    // archive#1713: same invoke-layer recognition as `checkServerHealthDetailed`
    // above — a native-transport refusal must never collapse into
    // 'unreachable' just because it arrived as a thrown error like every
    // other transport failure here.
    const nativeRefusal = classifyNativeTransportRefusal(error);
    if (nativeRefusal) return { ok: false, reason: nativeRefusal };
    if (progress.handshakeAnswered && isNativeTransportSaturation(error)) {
      return { ok: false, reason: 'busy' };
    }
    return { ok: false, reason: stoppedProbeReason(signal, progress) };
  }
}
