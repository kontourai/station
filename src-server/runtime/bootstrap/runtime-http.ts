import { createHash, randomUUID } from 'node:crypto';
import {
  ACCOUNT_AUTHENTICATION_FAILURE_HEADER,
  ACCOUNT_SIGN_OUT_HELPS,
  APPLICATION_SESSION_BASE_PATH,
  APPLICATION_SESSION_HEADER,
  APPLICATION_SESSION_NATIVE_HEADER,
  APPLICATION_SESSION_NATIVE_PROOF_HEADER,
  APPLICATION_SESSION_PROOF_HEADER,
  WRITTEN_FOR_HEADER,
} from '@kontourai/station-contracts/application-session';
import { CLIENT_ORIGIN_HEADER } from '@kontourai/station-contracts/client-origin';
import { DEPLOYMENT_AUTHENTICATION_BASE_PATH } from '@kontourai/station-contracts/deployment-authentication';
import {
  CLIENT_PROTOCOL_HEADER,
  PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
  PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH,
  PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
  PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
  PUBLIC_STATION_HANDSHAKE_PATH,
  pairingScopeIncludes,
} from '@kontourai/station-contracts/environment-security';
import {
  AUTH_RATE_LIMITED_ERROR_CODE,
  STATION_ENVELOPE_HEADER,
  STATION_ENVELOPE_HEADER_VALUE,
  STATION_PLUGIN_HEADER,
} from '@kontourai/station-contracts/http';
import { NATIVE_DEVICE_PROOF_HEADER } from '@kontourai/station-contracts/native-device-proof';
import { NATIVE_RELAY_ENROLLMENT_PATHS } from '@kontourai/station-contracts/native-relay-enrollment';
import type { PersonalTokenWaiting } from '@kontourai/station-contracts/personal-tokens';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import {
  MEDIA_UPLOAD_POLICIES,
  mediaUploadPolicy,
} from '@kontourai/station-contracts/walkthrough';
import {
  HOST_DEVICE_PROOF_HEADER,
  HOST_DEVICE_PROOF_MAX_BODY_BYTES,
} from '@kontourai/station-shared/host-device-proof';
import { UploadBodyLimitError } from '@kontourai/station-shared/http-upload';
import { KNOWLEDGE_ROOT_IDENTITY_HEADER } from '@kontourai/station-shared/knowledge-root-identity';
import {
  redactDeep,
  sanitizeError,
  sanitizeFreeText,
  systemErrorCode,
} from '@kontourai/station-shared/redaction';
import type { Context } from 'hono';
import { cors } from 'hono/cors';
import {
  INTERACTIVE_WORKSPACE_TIMING_MODE,
  INTERACTIVE_WORKSPACE_TIMING_REQUEST_HEADER,
} from '../../../src-shared/interactive-workspace-performance-timing.js';
import { jsonRevalidation } from '../../routes/conditional-get.js';
import { accountCheckNetworkKey } from '../../security/account-session-checks.js';
import { readBoundedRequestBodyBytes } from '../../security/bounded-request-body.js';
import {
  clientProtocolApplies,
  evaluateClientProtocol,
} from '../../security/client-protocol-admission.js';
import { classifyOperatorCredentialPosition } from '../../security/host-operator-credential.js';
import {
  NativeDeviceRequestRefusedError,
  nativeDeviceOnlyObservationRoute,
  nativeDeviceProofPilotRoute,
} from '../../security/native-device-request-authority.js';
import { outsideAgentReleaseGuard } from '../../security/outside-agent-release-guard.js';
import { outsideAgentTokenAudience } from '../../security/outside-agent-token-audience.js';
import {
  type ExternalSurfaceCapabilityRule,
  isTelemetryIngestRoute,
  type PairingScopeContextStore,
  pairingScopeSatisfiesHttpRoute,
  requiredExternalSurfaceCapability,
  setGrantedPairingScope,
} from '../../security/pairing-route-scopes.js';
import {
  peerUnderstandsStationPrincipals,
  STATION_PRINCIPAL_KINDS_HEADER,
  translateStationPrincipalsForOlderPeer,
} from '../../security/peer-principal-compat.js';
import {
  isHostEnrolledMintKind,
  markHostDeviceProven,
  pinnedHostScopePin,
  transferPinnedHostRequest,
} from '../../security/pinned-host-scope.js';
import {
  attestedProxyPeerAddress,
  bindRuntimeLocalOperator,
  browserVisibleHost,
  classifyAttestedProxyCaller,
  classifyMutationRoute,
  classifyRuntimeCallerPeerClass,
  classifyRuntimePeer,
  classifyRuntimeRoute,
  deriveBudgetPrincipal,
  deriveNativeDeviceBudgetPrincipal,
  getBudgetPrincipal,
  getDirectSocketAddress,
  getRuntimeAuthenticatedRequestPrincipal,
  parseStrictBearer,
  RUNTIME_CREDENTIAL_AUTHORITY_VAR,
  RuntimeAuthFailureLimiter,
  type RuntimeHttpSecurityOptions,
  RuntimeMutationBudget,
  type RuntimePeerClass,
  type RuntimeSecurityAuditRecord,
  setBudgetPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../security/runtime-request-security.js';
import {
  createStationOriginPolicy,
  markAddedAddressRequest,
} from '../../security/station-browser-origins.js';
import {
  readVerifiedNativeVirtualApplicationRequest,
  transferVerifiedNativeVirtualApplicationRequest,
} from '../../services/connections/virtual-application.js';
import { guardAccountResponse } from '../../services/identity/account-response-guard.js';
import {
  isAccountBindingConsentLeaf,
  isOperatorSessionLeaf,
  isOperatorSessionRead,
  OPERATOR_SESSION_COOKIE,
  OPERATOR_SESSION_IDLE_MS,
  parseOperatorSessionCookie,
} from '../../services/identity/operator-sessions.js';
import { PrincipalUnresolvedError } from '../../services/identity/principal-resolver.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import { RELAYED_RESPONSE_HEADER } from '../../services/remote-stations/remote-station-forwarder.js';
import { HOST_STATION_COMPATIBILITY } from '../../services/ssh/environment-security-service.js';
import {
  bindAdmittedTelemetryProducer,
  isTelemetryProducerSecret,
} from '../../services/telemetry-producers/telemetry-producer-store.js';
import {
  deviceSessionAuthorizations,
  requestBudgetOutcomes,
} from '../../telemetry/metrics.js';
import { isAuthError } from '../../utils/auth-errors.js';
import {
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../utils/internal-api-token.js';
import type { Logger } from '../../utils/logger.js';
import { isRouteError, type RouteError } from '../../utils/route-error.js';
import {
  codexToolRequestIsBound,
  transferCodexToolRequestProof,
} from '../mcp/codex-bound-request.js';
import { STATION_OWNER_ONLY_SIGNED_IN } from './account-bound-device-gate.js';
import { installRequestRecordRoute } from './request-record-route.js';
import {
  buildRuntimeRouteVocabulary,
  isRuntimeRouteMounted,
  labelRuntimeRoutePath,
} from './runtime-route-label.js';
import { getTenantRequestContext } from './runtime-tenant-context.js';
import type { StationHttpApp } from './station-http-app.js';

type RuntimeApp = StationHttpApp;

const SECURE_DEVICE_SESSION_COOKIE = '__Host-station-device';
export const LOOPBACK_DEVICE_SESSION_COOKIE = 'station-device';
const DEVICE_CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Per minute, for one credential this Station has revoked. */
const MAX_REVOKED_CREDENTIAL_REFUSALS = 120;
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const ALIAS_SESSION_CONTROL_PATHS = new Set([
  `${APPLICATION_SESSION_BASE_PATH}/challenge`,
  `${APPLICATION_SESSION_BASE_PATH}/exchange`,
  `${APPLICATION_SESSION_BASE_PATH}/login`,
]);
const RUNTIME_ROUTE_CAPABILITY_VAR = 'stationRuntimeRouteCapability';

/**
 * Labels a request path for an audit record. `mounted`, when the composition
 * supplies it, says whether any route handler serves the method and path
 * (#2396), so an unmapped-route audit can say which kind it is.
 */
type RuntimeRouteLabeler = ((path: string) => string) & {
  mounted?: (method: string, path: string) => boolean;
};

/** What the refusal of a waiting access token says, for the script's own log. */
const UNKNOWN_TOKEN_MAKER =
  'Token stopped: Station can’t tell which device made it. Make a new one in Settings on your phone, or the Station’s owner can keep this one under People.';
const WAITING_TOKEN_MESSAGES: Record<PersonalTokenWaiting, string> = {
  'maker-not-recorded': UNKNOWN_TOKEN_MAKER,
  'maker-not-found': UNKNOWN_TOKEN_MAKER,
  'maker-unconfirmed':
    'This token waits for the answer about the device that made it. Open Devices with access on Station’s computer.',
  'maker-narrowed':
    'This access token doesn’t work: the device that made it may not read here any more.',
};

const SAFE_AUTH_CLIENT_MESSAGES = new Map<string, string>([
  ['authentication failed', 'Authentication failed'],
  ['unauthorized', 'Unauthorized'],
]);

function allowlistedAuthClientMessage(error: unknown): string | undefined {
  if (!isAuthError(error) || !(error instanceof Error)) return undefined;
  return SAFE_AUTH_CLIENT_MESSAGES.get(error.message);
}

type RuntimeErrorResponseContext = {
  json: (body: unknown, status: 500 | 507) => Response;
};

type RouteErrorResponseContext = {
  json: (body: unknown, status: RouteError['status']) => Response;
};

function unexpectedRuntimeErrorResponse(
  c: RuntimeErrorResponseContext,
  logger: Logger,
  error: unknown,
): Response {
  const correlationId = randomUUID();
  if (!(error instanceof Error)) {
    // Never coerce a foreign thrown value: its getters or primitive conversion
    // can themselves disclose provider output or throw again.
    logger.error('Unhandled runtime HTTP non-Error throw', { correlationId });
  } else {
    try {
      logger.error('Unhandled runtime HTTP error', {
        correlationId,
        error: sanitizeError(error),
      });
    } catch {
      logger.fatal('Runtime error sanitizer rejected an error shape', {
        correlationId,
      });
    }
  }
  // A full disk (or a used-up quota) is the operator's to fix, so say so.
  const reason = systemErrorCode(error);
  const full = reason === 'ENOSPC' || reason === 'EDQUOT';
  return c.json(
    {
      success: false,
      error: { code: full ? 'storage_full' : 'internal_error', correlationId },
    },
    full ? 507 : 500,
  );
}

/**
 * Answers a route's own typed refusal.
 *
 * `RouteError` is the reviewed exception to the generic envelope
 * {@link unexpectedRuntimeErrorResponse} answers with: the
 * route has said this text is safe to show the caller and named the status it
 * deserves. The message is still run through `sanitizeFreeText` here, because
 * a reviewed literal is routinely built by interpolating a filename, a slug,
 * or a service's own text — the sanitizer covers the interpolated half.
 *
 * `error` stays a **string** and `code`/`details`/`correlationId` stay
 * top-level: that is exactly where every existing client reader already
 * looks, so a route moving onto this contract changes no reader.
 *
 * A 4xx is the caller's fault and logs at `warn` with no payload beyond what
 * the caller was already told. A 5xx is ours: it logs at `error` with the
 * sanitized `cause`, so the operator keeps the underlying failure the caller
 * never sees.
 */
function routeErrorResponse(
  c: RouteErrorResponseContext,
  logger: Logger,
  error: RouteError,
): Response {
  const correlationId = randomUUID();
  const clientMessage = sanitizeFreeText(error.clientMessage);
  const context = {
    correlationId,
    status: error.status,
    ...(error.code === undefined ? {} : { code: error.code }),
    clientMessage,
  };
  if (error.status >= 500) {
    const cause = error.cause;
    try {
      logger.error('Route error', {
        ...context,
        error: sanitizeError(cause instanceof Error ? cause : error),
      });
    } catch {
      // Mirrors the guard in {@link unexpectedRuntimeErrorResponse} above:
      // a cause whose shape the sanitizer rejects must not turn a chosen
      // status into an unhandled throw out of `onError`, which is where the
      // response would be lost.
      logger.fatal('Route error sanitizer rejected an error shape', context);
    }
  } else {
    logger.warn('Route error', context);
  }
  return c.json(
    {
      success: false,
      error: clientMessage,
      ...(error.code === undefined ? {} : { code: error.code }),
      // `details` is structure, not a sentence, so `sanitizeFreeText` cannot
      // walk it. `redactDeep` applies the same redaction to every string it
      // contains, at any depth. A route is supposed to put its own literals
      // and ids here and never error-derived data -- this is the line for
      // when it does anyway, and `scripts/route-error-egress-gate.mjs` now
      // reviews these constructor arguments so the rule has a gate too.
      ...(error.details === undefined
        ? {}
        : { details: redactDeep(error.details) }),
      correlationId,
    },
    error.status,
  );
}

interface RuntimeHttpContext {
  app: RuntimeApp;
  logger: Logger;
  eventBus: EventBus;
  security?: RuntimeHttpSecurityOptions;
}

const envelopeMarkedApps = new WeakSet<object>();

/**
 * #2842: the one place a response is marked as this Station's own answer.
 *
 * Every JSON response the app answers gets `STATION_ENVELOPE_HEADER`,
 * whichever handler, middleware or error boundary wrote it, so a client can
 * tell Station's refusal from an intermediary's JSON of the same shape. A
 * response relayed from another Station (`RELAYED_RESPONSE_HEADER`, set by
 * `fetchRemoteStation`) is the exception: it leaves without this Station's
 * marker and without the peer's.
 *
 * It must wrap every writer, so it is installed before any other middleware.
 * This earliest composition seam also installs the compiled outside-agent refusal
 * and the route name of a request record.
 * `configureRuntimeHttp` installs it; runtime composition calls it earlier
 * still, ahead of the hosted tenant gate, and the second call is a no-op.
 */
export function installStationEnvelopeMarker(
  app: Pick<RuntimeApp, 'use'>,
): void {
  if (envelopeMarkedApps.has(app)) return;
  envelopeMarkedApps.add(app);
  // First, so a refused request is recorded under its route as well.
  installRequestRecordRoute(app);
  app.use('*', async (c, next) => {
    const upload = mediaUploadPolicy(
      c.req.method,
      c.req.path,
      MEDIA_UPLOAD_POLICIES,
    );
    await next();
    if (upload && c.res.status >= 400) c.header('Connection', 'close');
  });
  app.use('*', outsideAgentReleaseGuard);
  app.use('*', outsideAgentTokenAudience);
  app.use('*', async (c, next) => {
    await next();
    if (c.res.headers.has(RELAYED_RESPONSE_HEADER)) {
      c.header(RELAYED_RESPONSE_HEADER, undefined);
      c.header(STATION_ENVELOPE_HEADER, undefined);
      return;
    }
    const contentType = c.res.headers.get('content-type') ?? '';
    if (/^application\/json\s*(;|$)/i.test(contentType)) {
      c.header(STATION_ENVELOPE_HEADER, STATION_ENVELOPE_HEADER_VALUE);
    }
  });
}

export function configureRuntimeHttp({
  app,
  logger,
  eventBus,
  security,
}: RuntimeHttpContext): void {
  installStationEnvelopeMarker(app);
  app.use('*', async (c, next) => {
    await next();
    const authentication = security?.deploymentAuthentication;
    const initial = authentication?.admittedPrincipalSnapshot(c.req.raw);
    if (authentication && initial && c.res.status < 400) {
      c.res = await guardAccountResponse(c.res, async () => {
        const latest = await authentication.authenticate(c.req.raw);
        if (latest.kind === 'unavailable') return 'unavailable';
        return latest.kind === 'authenticated' &&
          latest.principal.id === initial.id
          ? 'current'
          : 'invalid';
      });
    }
  });
  app.onError((err, c) => {
    if (err instanceof UploadBodyLimitError) {
      c.header('Connection', 'close');
      return c.json(
        { error: { code: 'request_too_large', limit_bytes: err.limitBytes } },
        413,
      );
    }
    // Before the auth allow-list, deliberately. The allow-list matches on
    // message text (`isAuthError` substring-matches "unauthorized", "401",
    // "authentication failed"), so a route that threw a typed 403 whose
    // reviewed message happens to contain one of those words would otherwise
    // be rewritten into a 401 that discards its code, details, and status.
    // A route that named its own answer outranks a text match on ours.
    if (isRouteError(err)) {
      return routeErrorResponse(c, logger, err);
    }
    // A request whose principal cannot be resolved acts for no one (a device
    // whose person binding conflicts with the proof it arrived with, an
    // account-bound device without its account): refused, never a server
    // fault. The cause stays out of the answer.
    if (err instanceof PrincipalUnresolvedError) {
      return c.json({ success: false, error: { code: 'forbidden' } }, 403);
    }
    // Hono 5 wraps foreign throws and copies a thrown string into the error
    // message. Keep that text out of auth classification and durable logs.
    const cause = Object.getOwnPropertyDescriptor(err, 'cause');
    if (
      cause &&
      'value' in cause &&
      !(cause.value instanceof Error) &&
      err.message === (typeof cause.value === 'string' ? cause.value : '')
    )
      return unexpectedRuntimeErrorResponse(c, logger, cause.value);
    const authMessage = allowlistedAuthClientMessage(err);
    if (authMessage) {
      return c.json({ success: false, error: authMessage }, 401);
    }
    return unexpectedRuntimeErrorResponse(c, logger, err);
  });

  // Last resort if a downstream error handler itself throws.
  app.use('*', async (c, next) => {
    try {
      await next();
    } catch (error) {
      return unexpectedRuntimeErrorResponse(c, logger, error);
    }
  });
  // RD-10 across versions: a remote Station that does not declare the
  // `station` principal kind reads its own principal in the older
  // `human:device:` form (`peer-principal-compat.ts`).
  app.use('*', async (c, next) => {
    await next();
    const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
    if (
      principal?.authority !== 'device-credential' ||
      principal.deviceKind !== 'delegation' ||
      !principal.deviceId ||
      peerUnderstandsStationPrincipals(
        c.req.header(STATION_PRINCIPAL_KINDS_HEADER),
      )
    )
      return;
    c.res = await translateStationPrincipalsForOlderPeer(
      c.res,
      principal.deviceId,
    );
  });

  app.use('*', async (c, next) => {
    const start = Date.now();
    await next();
    // archive#1848: a streaming handler returns its Response as soon as the
    // headers and the body stream exist — the body then writes for however
    // long the connection lives. `Date.now() - start` is therefore
    // time-to-headers here, not request duration, and printing it in the same
    // position as a completed request's duration reads as "this endpoint
    // answered and closed in 1ms". A connection held open for 15 minutes logs
    // the same single-digit number, which is how the SSE stream came to be
    // reported as not streaming at all. Say which quantity this is instead;
    // the connection's real lifetime is
    // `station.orchestration.stream_duration`, recorded at disconnect.
    const elapsedMs = Date.now() - start;
    const streaming = (c.res.headers.get('content-type') ?? '').startsWith(
      'text/event-stream',
    );
    const method = c.req.method;
    const status = c.res.status;
    // A successful read is the one request shape that carries no information
    // once it is over: nothing changed, nothing failed, and the connection is
    // closed. An idle desktop still produced ~70k of these a day, each one a
    // synchronous `writeSync` into the NDJSON store, and they buried the
    // lines an operator opens the log FOR.
    //
    // Be exact about what demoting them to `debug` does. The logger seam
    // gates on `isLevelEnabled` BEFORE it writes the durable store line
    // (`utils/logger.ts`), and the resolved level defaults to `info`, so at
    // the default these lines are not written anywhere — they are dropped,
    // not filed one level down. The Developer Logs level filter is a
    // READ-side floor over what the store already holds and cannot bring
    // back a line that was never written. Retaining them is a WRITE-side
    // setting chosen before the fact: `STATION_LOG_LEVEL=debug`, or
    // `logLevel` in `app.json`. That is the trade — a successful read stops
    // being free-standing history and becomes something an operator opts
    // into while reproducing.
    //
    // Everything else stays at `info`: any non-2xx/304, every mutation
    // whether or not it succeeded, and every streaming response — an SSE
    // connection opening is the start of something long-lived, not a
    // completed read.
    const routineRead =
      !streaming &&
      (method === 'GET' || method === 'HEAD') &&
      (status === 304 || (status >= 200 && status < 300));
    // One line, one shape, whichever level carries it: a reader filtering by
    // level must never also have to parse two formats.
    const line = `${method} ${c.req.path} ${status} ${
      streaming ? `stream-open-after=${elapsedMs}ms` : `${elapsedMs}ms`
    } origin=${c.req.header('origin') ? 'present' : 'none'}`;
    if (routineRead) {
      logger.debug(line);
    } else {
      logger.info(line);
    }
  });

  if (security) {
    // Routes mount progressively after this boundary. Capture app.routes only
    // when the first audit record needs a label, after startup registration.
    let routeVocabulary: ReadonlySet<string> | undefined;
    const routeLabeler: RuntimeRouteLabeler = Object.assign(
      (path: string) => {
        routeVocabulary ??= buildRuntimeRouteVocabulary(app.routes);
        return labelRuntimeRoutePath(path, routeVocabulary);
      },
      {
        mounted: (method: string, path: string) =>
          isRuntimeRouteMounted(app.routes, method, path),
      },
    );
    configureRuntimeRouteClassificationGate(app, security, routeLabeler);
    configureRuntimeSecurity(app, security, routeLabeler);
  } else {
    const ordinaryCors = cors({
      origin: resolveRuntimeCorsOrigin,
      credentials: true,
      exposeHeaders: [
        STATION_ENVELOPE_HEADER,
        'X-Station-General-Stream',
        'X-Station-Client-Turn-Id',
      ],
    });
    app.use('*', (c, next) =>
      outsideProtocolOwnsAdmission(c) ? next() : ordinaryCors(c, next),
    );
  }

  app.use('*', async (c, next) => {
    await next();

    // Whoever may not make a change must not make every open window load
    // again. Any other failure can have done part of it, so those still do.
    if (c.res.status === 401 || c.res.status === 403) return;
    const keys = getInvalidationKeysForRequest(c.req.method, c.req.path);
    if (keys.length > 0) {
      eventBus.emit(SERVER_EVENTS.DATA_CHANGED, { keys });
    }
  });

  // Innermost: it compares the body a handler produced for this caller, after
  // every admission check above, and before the account guard re-checks it.
  app.use('*', jsonRevalidation());
}

/**
 * Registers the table-backed gate ahead of every public or bespoke handler.
 * It checks the actual request method, or a CORS preflight's requested
 * method, so implicit HEAD and OPTIONS dispatch cannot bypass the central
 * external-surface declaration.
 */
export function configureRuntimeRouteClassificationGate(
  app: RuntimeApp,
  security: Pick<
    RuntimeHttpSecurityOptions,
    'allowedOrigins' | 'originPolicy' | 'audit' | 'now'
  >,
  routeLabeler: RuntimeRouteLabeler,
): void {
  const { judge: judgeOrigin } = runtimeOriginAdmission(security);
  app.use('*', async (c, next) => {
    const origin = c.req.header('origin');
    if (
      origin &&
      !isAddressStatusProbe(c) &&
      (await judgeOrigin(c, origin)) === 'refused'
    ) {
      return c.json({ error: { code: 'origin_forbidden' } }, 403);
    }

    const requestedMethod =
      c.req.method === 'OPTIONS'
        ? c.req.header('access-control-request-method')?.toUpperCase()
        : c.req.method;
    const capability = requestedMethod
      ? requiredExternalSurfaceCapability('http', requestedMethod, c.req.path)
      : undefined;
    if (capability?.capability !== 'middleware') {
      if (capability) {
        (c as unknown as PairingScopeContextStore).set(
          RUNTIME_ROUTE_CAPABILITY_VAR,
          capability,
        );
        return next();
      }
    }

    emitSecurityAudit(security, c, routeLabeler, {
      event: 'station.auth.failure',
      outcome: 'denied',
      reason: 'route_scope_unmapped',
      routeClass: classifyRuntimeRoute(
        requestedMethod ?? c.req.method,
        c.req.path,
      ),
      peerClass: classifyRuntimeCallerPeerClass({
        environment: c.env,
        header: (name) => c.req.header(name),
      }),
      transport: 'http',
      timestamp: security.now?.() ?? Date.now(),
    });
    return c.json({ error: { code: 'insufficient_scope' } }, 403);
  });
}

function runtimeRouteCapability(
  context: PairingScopeContextStore,
): ExternalSurfaceCapabilityRule | undefined {
  const value = context.get(RUNTIME_ROUTE_CAPABILITY_VAR);
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Partial<ExternalSurfaceCapabilityRule>;
  return typeof candidate.capability === 'string'
    ? (value as ExternalSurfaceCapabilityRule)
    : undefined;
}

function isInteractiveWorkspacePerformanceDiagnostic(c: {
  req: {
    method: string;
    path: string;
    header(name: string): string | undefined;
  };
}): boolean {
  return (
    process.env.STATION_PERFORMANCE_REFERENCE === '1' &&
    c.req.method === 'POST' &&
    /^\/api\/tasks\/[^/]+\/room\/(?:live|edit-plan|batches)$/.test(
      c.req.path,
    ) &&
    c.req.header(INTERACTIVE_WORKSPACE_TIMING_REQUEST_HEADER) ===
      INTERACTIVE_WORKSPACE_TIMING_MODE
  );
}

/**
 * The producer token on a telemetry ingest request, or `undefined` when this
 * request is not one: a producer secret on any other route is not recognized
 * here and fails the ordinary credential check like any unknown bearer.
 */
function telemetryProducerBearer(c: Context): string | undefined {
  if (!isTelemetryIngestRoute(c.req.method, c.req.path)) return undefined;
  const bearer = parseStrictBearer(c.req.header('authorization'));
  return bearer !== undefined && isTelemetryProducerSecret(bearer)
    ? bearer
    : undefined;
}

/**
 * The one telemetry producer admission path. A presented producer token never
 * falls through to the paired-credential checks: it is admitted here or
 * refused here. Order: no credential in the query (401), store usable (503),
 * token known (401, or 429 once the address's failure budget is spent), not
 * expired (403), sender position allowed (403).
 *
 * "Same machine" is `classifyOperatorCredentialPosition`: a direct loopback
 * socket with a loopback `Host` and no forwarding or ingress evidence, or
 * Station's own attested UI proxy relaying a loopback client that addressed
 * loopback. The UI proxy forwards every non-GET request, so ingest POSTs
 * reach here through it; that is the remote producer path (Tailscale Serve
 * terminates TLS and dials the UI port). Serve dials from loopback, so the
 * sockets alone would count every tailnet sender as local; the proxy's
 * forwarded-Host, forwarding-evidence and ingress-identity attestations are
 * what mark it remote
 * (`telemetry-producer-ui-proxy-transport.test.ts`). A plain SSH local forward still reads as same-machine; the
 * default is a narrowing, not proof of locality.
 */
async function admitTelemetryProducerRequest(call: {
  c: Context;
  secret: string;
  security: RuntimeHttpSecurityOptions;
  limiter: RuntimeAuthFailureLimiter;
  limiterKey: string;
  routeClass: 'public' | 'protected';
  effectivePeerClass: RuntimePeerClass;
  routeLabeler: RuntimeRouteLabeler;
  next: () => Promise<void>;
}): Promise<Response | undefined> {
  const { c, security, limiter, limiterKey } = call;
  const refused = (
    status: 401 | 403 | 429 | 503,
    code: string,
    reason: string,
  ): Response => {
    emitSecurityAudit(security, c, call.routeLabeler, {
      event:
        status === 429 ? 'station.auth.rate_limited' : 'station.auth.failure',
      outcome: 'denied',
      reason,
      routeClass: call.routeClass,
      peerClass: call.effectivePeerClass,
      transport: 'http',
      timestamp: security.now?.() ?? Date.now(),
    });
    return c.json({ error: { code } }, status);
  };
  // The same refusal every other credential gets: a secret in a URL lands
  // in logs and history, so it is never accepted alongside one.
  if (hasCredentialQuery(c.req.url)) {
    limiter.recordFailure(limiterKey);
    return refused(401, 'authentication_required', 'query_credential_rejected');
  }
  const producers = security.telemetryProducers;
  if (producers && !producers.usable())
    return refused(
      503,
      'telemetry_producers_unavailable',
      'telemetry_producers_unavailable',
    );
  const producer = producers?.find(call.secret);
  if (!producers || !producer) {
    // Only an unknown token consumes the per-address failure budget, as in
    // the paired-credential path. The address is shared: Tailscale Serve
    // dials from loopback, so every tailnet sender counts against it too.
    const retryAfter = limiter.retryAfterSeconds(limiterKey);
    if (retryAfter !== undefined) {
      c.header('Retry-After', String(retryAfter));
      return refused(429, AUTH_RATE_LIMITED_ERROR_CODE, 'too_many_failures');
    }
    limiter.recordFailure(limiterKey);
    return refused(401, 'authentication_required', 'credential_invalid');
  }
  // A recognized token is not a guess: refusing it for expiry or position
  // records no failure, so it cannot lock out the other producers on this
  // address. Only an admitted token clears the budget; an expired token is
  // kept until revoked, and must not be a standing reset for guessers.
  // A token a paired device made ends with that device, or when that
  // device's owner changes.
  if (
    producer.madeByDevice &&
    security.deviceMakerCurrent?.(producer.madeByDevice) !== true
  )
    return refused(401, 'authentication_required', 'credential_invalid');
  if (producers.isExpired(producer))
    return refused(
      403,
      'telemetry_producer_expired',
      'telemetry_producer_expired',
    );
  if (
    (!producer.allowRemote || security.localClientsOnly === true) &&
    classifyOperatorCredentialPosition(c) === 'off-host'
  )
    return refused(
      403,
      'telemetry_producer_remote_not_allowed',
      'telemetry_producer_remote_not_allowed',
    );
  limiter.clear(limiterKey);
  bindAdmittedTelemetryProducer(c, producer);
  // The existing mutation budget keys on this principal, so a producer's
  // event rate is bounded like any other credential's.
  setBudgetPrincipal(
    c as unknown as PairingScopeContextStore,
    deriveBudgetPrincipal('bearer', call.secret),
  );
  producers.touch(producer);
  await call.next();
  return undefined;
}

/** #2893 pilot body bound; identical to the verifier's channel bound. */
const NATIVE_DEVICE_PROOF_BODY_LIMIT_BYTES = 16 * 1024;

interface NativeDeviceProofAdmissionCall {
  c: Context;
  security: RuntimeHttpSecurityOptions;
  limiter: RuntimeAuthFailureLimiter;
  requiredCapability: ExternalSurfaceCapabilityRule;
  routeClass: 'public' | 'protected';
  effectivePeerClass: RuntimePeerClass;
  routeLabeler: RuntimeRouteLabeler;
  next: () => Promise<void>;
}

/**
 * The one native-proof admission path. Ordering (source-reviewed): cheap
 * private peer/route/rate checks, then a bounded exact-body read and final
 * Request built from those bytes with ONLY the private peer provenance
 * copied at this byte-copy owner, then Device JWS/JTI admission and minted
 * principal on that final Request, then Device scope, then native account
 * continuation (challenge/exchange) or account authentication. Any refusal
 * is canonical and terminal: no credential fallback.
 */
async function admitNativeDeviceProofRequest(
  call: NativeDeviceProofAdmissionCall,
): Promise<Response> {
  const { c, security, limiter, requiredCapability } = call;
  const refused = (
    status: 400 | 401 | 403 | 413 | 429 | 503,
    code: string,
    reason: string,
  ): Response => {
    emitSecurityAudit(security, c, call.routeLabeler, {
      event: 'station.auth.failure',
      outcome: 'denied',
      reason,
      routeClass: call.routeClass,
      peerClass: call.effectivePeerClass,
      transport: 'http',
      timestamp: security.now?.() ?? Date.now(),
    });
    return c.json({ error: { code } }, status);
  };
  if (!security.nativeDeviceProof)
    return refused(403, 'native_device_proof_unsupported', 'proof_unsupported');
  // Private provenance must already be carried by the native Pion peer; a
  // header alone is never authority.
  const nativeFacts = readVerifiedNativeVirtualApplicationRequest(c.req.raw);
  if (!nativeFacts)
    return refused(
      403,
      'virtual_pion_provenance_invalid',
      'provenance_invalid',
    );
  // A Device bearer or session cookie conflicts with proof authority and is
  // refused with no credential fallback.
  if (
    c.req.raw.headers.has('authorization') ||
    /(?:^|;)\s*(?:__Host-)?station-device(?:-[a-f0-9]{16})?\s*=/.test(
      c.req.raw.headers.get('cookie') ?? '',
    )
  )
    return refused(
      403,
      'native_device_proof_credential_conflict',
      'credential_conflict',
    );
  const url = new URL(c.req.raw.url);
  const proofPath = url.pathname + url.search;
  const method = c.req.method.toUpperCase();
  if (!nativeDeviceProofPilotRoute(method, url.pathname))
    return refused(
      403,
      'native_device_proof_route_forbidden',
      'route_not_pilot',
    );
  // Only admitted installation provenance contributes before signature verification.
  // A proof's unverified Device selector never chooses a budget bucket.
  const installationKey = `native-install:${createHash('sha256')
    .update(
      JSON.stringify([
        nativeFacts.stationId,
        nativeFacts.surface.kind,
        nativeFacts.surface.appIdentifier,
        nativeFacts.surface.channel,
        nativeFacts.surface.clientInstanceId,
      ]),
    )
    .digest('hex')}`;
  const cheapRetryAfter = limiter.retryAfterSeconds(installationKey);
  if (cheapRetryAfter !== undefined) {
    c.header('Retry-After', String(cheapRetryAfter));
    return refused(429, AUTH_RATE_LIMITED_ERROR_CODE, 'too_many_failures');
  }
  // Reserve before any await so parallel failures cannot all pass the same window.
  limiter.recordFailure(installationKey);
  // Read the exact bounded body and build the final raw Request from those
  // bytes; peer provenance is copied here and nowhere else.
  const bodyResult = await readBoundedBody(
    c.req.raw,
    NATIVE_DEVICE_PROOF_BODY_LIMIT_BYTES,
  );
  if (bodyResult === 'too-large')
    return refused(413, 'request_too_large', 'proof_body_oversized');
  if (bodyResult === 'incomplete')
    return refused(400, 'request_incomplete', 'proof_body_incomplete');
  let finalRequest = c.req.raw;
  const body = bodyResult === 'no-stream' ? new Uint8Array(0) : bodyResult;
  if (bodyResult !== 'no-stream') {
    const previous = c.req.raw;
    const replacement = new Request(previous.url, {
      method: previous.method,
      headers: previous.headers,
      signal: previous.signal,
      body: bodyResult,
      duplex: 'half',
    });
    if (!transferVerifiedNativeVirtualApplicationRequest(previous, replacement))
      return refused(
        403,
        'virtual_pion_provenance_invalid',
        'provenance_invalid',
      );
    security.deploymentAuthentication?.transferRequest(previous, replacement);
    c.req.raw = replacement;
    finalRequest = replacement;
  }
  // Device JWS/JTI admission on the final Request; the credential-free
  // principal is minted on exactly that Request by the authority owner.
  let admission: { deviceId: string; bindingId: string; scope: string };
  try {
    admission = await security.nativeDeviceProof.admit(finalRequest, {
      proof: c.req.raw.headers.get(NATIVE_DEVICE_PROOF_HEADER)!,
      method,
      path: proofPath,
      body,
    });
  } catch (error) {
    if (!(error instanceof NativeDeviceRequestRefusedError))
      return refused(503, 'authentication_unavailable', 'proof_unavailable');
    return refused(
      403,
      error.code === 'proof_replayed' || error.code === 'proof_invalid'
        ? 'native_device_proof_invalid'
        : error.code === 'provenance_invalid'
          ? 'virtual_pion_provenance_invalid'
          : error.code === 'account_binding_required'
            ? 'native_device_proof_account_required'
            : 'native_device_proof_device_not_current',
      error.code,
    );
  }
  limiter.clear(installationKey);
  const verifiedDeviceBudget = deriveNativeDeviceBudgetPrincipal(
    nativeFacts.stationId,
    admission.deviceId,
  );
  const deviceAttemptKey = verifiedDeviceBudget.key;
  const verifiedRetryAfter = limiter.retryAfterSeconds(deviceAttemptKey);
  if (verifiedRetryAfter !== undefined) {
    c.header('Retry-After', String(verifiedRetryAfter));
    return refused(429, AUTH_RATE_LIMITED_ERROR_CODE, 'too_many_failures');
  }
  limiter.recordFailure(deviceAttemptKey);
  // Current Device scope against the central route declaration. A
  // pairing-scope route requires the proven Device's grant to include the
  // route scope; every other declared capability passes through.
  const grantedScope = admission.scope;
  const permitted =
    requiredCapability.capability !== 'pairing-scope' ||
    (requiredCapability.scope !== undefined &&
      pairingScopeIncludes(grantedScope, requiredCapability.scope));
  if (!permitted) {
    return refused(403, 'insufficient_scope', 'insufficient_scope');
  }
  setGrantedPairingScope(c, grantedScope);
  setBudgetPrincipal(c, verifiedDeviceBudget);
  const accountOperation =
    url.pathname === DEPLOYMENT_AUTHENTICATION_BASE_PATH ||
    url.pathname.startsWith(`${DEPLOYMENT_AUTHENTICATION_BASE_PATH}/`);
  const deviceOnly =
    nativeDeviceOnlyObservationRoute(method, url.pathname) &&
    !finalRequest.headers.has(APPLICATION_SESSION_NATIVE_HEADER) &&
    !finalRequest.headers.has(APPLICATION_SESSION_NATIVE_PROOF_HEADER);
  if (security.deploymentAuthentication && !accountOperation && !deviceOnly) {
    // The pilot requires a current, matching account session; a native
    // attempt never falls back to a bearer or cookie credential.
    const account =
      await security.deploymentAuthentication.authenticate(finalRequest);
    if (account.kind === 'unavailable')
      return refused(503, 'authentication_unavailable', 'account_unavailable');
    if (account.kind !== 'authenticated') {
      c.header(ACCOUNT_AUTHENTICATION_FAILURE_HEADER, 'account');
      return refused(
        401,
        'account_authentication_required',
        'account_authentication_required',
      );
    }
  }

  try {
    await call.next();
  } finally {
    // Bound repeated failed attempts by the VERIFIED Device identity, not
    // the absent-Authorization socket bucket.
    if (c.res && c.res.status < 400) limiter.clear(deviceAttemptKey);
  }
  return c.res;
}

/** The method a request is for: its own, or the one a preflight asks about. */
function requestedMethodOf(c: Context): string {
  return (
    c.req.method === 'OPTIONS'
      ? (c.req.header('access-control-request-method') ?? '')
      : c.req.method
  ).toUpperCase();
}

/**
 * The one request an unlisted page address may make: asking whether it is
 * listed. The gates would refuse it with a 403 a browser hides from the page,
 * so it passes them. {@link applyAddressStatusCors} is its one CORS owner,
 * for every Origin, with no credentials, and the handler says only whether
 * the asking address is accepted.
 */
function isAddressStatusProbe(c: Context): boolean {
  return (
    requestedMethodOf(c) === 'GET' &&
    c.req.path === PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH
  );
}

/**
 * Lets the page that asked read the answer, and nothing else: its own Origin
 * echoed (never `*`), no credentials, this one method. A configured origin
 * gets exactly what an unlisted one does.
 */
function applyAddressStatusCors(c: Context, origin: string): void {
  c.header('Access-Control-Allow-Origin', origin);
  c.header('Vary', 'Origin');
  if (c.req.method === 'OPTIONS') {
    c.header('Access-Control-Allow-Methods', 'GET, OPTIONS');
    c.header('Access-Control-Max-Age', '600');
  }
}

/**
 * The two requests a page on an address the operator added may make besides
 * the address check: asking to pair with a code, and trading an approved
 * request for a credential. Neither reads a cookie. (The cookie-delivering
 * exchange is refused by its handler for such a page.) For a preflight, the
 * method it asks about is the one that counts.
 */
function isPairingOnlyRequest(c: Context): boolean {
  return (
    requestedMethodOf(c) === 'POST' &&
    (c.req.path === PUBLIC_DEVICE_PAIRING_REQUEST_PATH ||
      c.req.path === PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH)
  );
}

/**
 * How a browser Origin is admitted. `configured` is one of Station's own
 * origins, with credentialed CORS. The other two are an address the operator
 * added, and they never see a cookie, a credentialed response or an account
 * session:
 *
 * - `pairing-only`: the code request and the bearer exchange, which carry no
 *   credential of their own, with credential-free CORS.
 * - `bearer-only`: any other request, but only one that carries an
 *   `Authorization` bearer and no `Cookie`. A bearer is never ambient: only
 *   script that already holds the device's own token can send it, so a page
 *   on an added address gains nothing it did not already have. Its CORS is
 *   credential-free too. The one read without a bearer is the public
 *   handshake, which Station gives everybody who asks: it tells the page
 *   which Station answers.
 *
 * Both HTTP origin gates below share this one decision.
 */
type OriginVerdict = 'configured' | 'pairing-only' | 'bearer-only' | 'refused';

function runtimeOriginAdmission(
  security: Pick<RuntimeHttpSecurityOptions, 'allowedOrigins' | 'originPolicy'>,
): {
  judge: (c: Context, origin: string) => Promise<OriginVerdict>;
  judgeOriginless: (c: Context) => Promise<OriginVerdict | 'none'>;
} {
  const policy =
    security.originPolicy ??
    createStationOriginPolicy({ configured: security.allowedOrigins ?? [] });
  /**
   * A same-origin browser GET carries no `Origin`, so the page's own address
   * has to come from where the request was sent. That is the `Host` the browser
   * used: the one Station's own proxy attested, or the request's own `Host`
   * when nothing sits in front. `x-forwarded-host` is never read; any direct
   * caller can spell it. The scheme is not on the wire, so both are asked, and
   * the address counts as added only when neither is one of Station's own: an
   * address that is also configured keeps its ordinary credentials.
   */
  const reachedAtAddedAddress = async (c: Context): Promise<boolean> => {
    const authority = browserVisibleHost({
      environment: c.env,
      header: (name) => c.req.header(name),
    });
    if (authority === undefined) return false;
    const candidates = ['https', 'http'].flatMap((scheme) => {
      try {
        return [new URL(`${scheme}://${authority}`).origin];
      } catch {
        return [];
      }
    });
    // The operator's list is asked first: for almost every request it is a
    // memory lookup that ends here, and Station's own addresses are only
    // looked at for one that is on it.
    const isAddedOnly =
      policy.isAddedOnly?.bind(policy) ??
      (async (candidate: string) =>
        !(await policy.admits(candidate)) &&
        (await (policy.admitsForPairing ?? policy.admits)(candidate)));
    const added = await Promise.all(candidates.map(isAddedOnly));
    if (!added.some(Boolean)) return false;
    const own = await Promise.all(
      candidates.map((candidate) => policy.admits(candidate)),
    );
    return !own.some(Boolean);
  };
  const judge = async (c: Context, origin: string): Promise<OriginVerdict> => {
    if (await policy.admits(origin)) return 'configured';
    if (!(await (policy.admitsForPairing ?? policy.admits)(origin)))
      return 'refused';
    // The pairing requests read no cookie: account authentication is skipped
    // for them, and a cookie exchange is refused for such a page by its handler.
    if (isPairingOnlyRequest(c)) return 'pairing-only';
    // Everything else but the public handshake is the device's own bearer or
    // nothing. (A cookie is dropped before anything reads it; see
    // `dropAmbientCookies`.)
    // A preflight carries no Authorization; the request it asks about does.
    return c.req.method === 'OPTIONS' ||
      parseStrictBearer(c.req.header('authorization')) !== undefined ||
      (requestedMethodOf(c) === 'GET' &&
        c.req.path === PUBLIC_STATION_HANDSHAKE_PATH)
      ? 'bearer-only'
      : 'refused';
  };
  /**
   * The same decision for a request that names no `Origin`, from the address it
   * was sent to. Run once, before cookie admission, account admission and the
   * voice-port answer, so a same-origin browser read on an added address is
   * held to what a cross-origin one is: its own bearer, or nothing.
   *
   * - A configured address, or one that is not on the list: `none`, as before.
   * - A bearer: `bearer-only`. The cookie beside it is dropped by the caller.
   * - A cookie and no bearer, on a route that is not public: `refused`.
   * - Neither: `bearer-only` too, so no ambient account credential is read for
   *   it; the admission that follows answers it as unauthenticated.
   */
  const judgeOriginless = async (
    c: Context,
  ): Promise<OriginVerdict | 'none'> => {
    if (!(await reachedAtAddedAddress(c))) return 'none';
    if (parseStrictBearer(c.req.header('authorization')) !== undefined)
      return 'bearer-only';
    return c.req.raw.headers.has('cookie') &&
      runtimeRouteCapability(c)?.capability !== 'public'
      ? 'refused'
      : 'bearer-only';
  };
  return { judge, judgeOriginless };
}

/**
 * A page on an added address is never answered from a cookie. The cookie
 * header is removed from the request before any later gate, session lookup or
 * handler can read it, and a request whose header cannot be removed is
 * refused, so the guarantee does not rest on every reader remembering it.
 */
function dropAmbientCookies(c: Context): boolean {
  c.req.raw.headers.delete('cookie');
  return !c.req.raw.headers.has('cookie');
}

/** The headers a page on an added address reads a pairing request's answer with: no credentials, and only what pairing sends. */
function applyPairingOnlyCors(c: Context, origin: string): void {
  c.header('Access-Control-Allow-Origin', origin);
  c.header('Vary', 'Origin');
  if (c.req.method === 'OPTIONS') {
    c.header('Access-Control-Allow-Methods', 'POST, OPTIONS');
    c.header(
      'Access-Control-Allow-Headers',
      `Content-Type, ${CLIENT_PROTOCOL_HEADER}`,
    );
    c.header('Access-Control-Max-Age', '600');
  }
}

/** Exact declared leaves own their Origin, preflight, bearer and budgets after the compiled refusal. */
function outsideProtocolOwnsAdmission(c: Context): boolean {
  const capability = runtimeRouteCapability(c);
  return (
    capability?.capability === 'outside-mcp-token' ||
    capability?.id.startsWith('public:outside-oauth-') === true
  );
}

function configureRuntimeSecurity(
  app: RuntimeApp,
  security: RuntimeHttpSecurityOptions,
  routeLabeler: RuntimeRouteLabeler,
): void {
  const { judge: judgeOrigin, judgeOriginless } =
    runtimeOriginAdmission(security);
  const limiter = new RuntimeAuthFailureLimiter(security);
  const accountFailures = new RuntimeAuthFailureLimiter(security);
  // Keyed by credential, so it can only ever slow the revoked one down. A
  // browser with many tabs open needs a few refusals for each of them.
  const revokedLimiter = new RuntimeAuthFailureLimiter({
    ...security,
    maxFailures: MAX_REVOKED_CREDENTIAL_REFUSALS,
  });
  const protocolAuditLimiter = new RuntimeAuthFailureLimiter(security);
  const budget = new RuntimeMutationBudget(security);
  const clientProtocolPolicy =
    security.clientCompatibility ?? HOST_STATION_COMPATIBILITY;

  app.use('*', async (c, next) => {
    if (outsideProtocolOwnsAdmission(c)) return next();
    const origin = c.req.header('origin');
    const addressProbe = isAddressStatusProbe(c);
    const verdict: OriginVerdict | 'none' = addressProbe
      ? 'none'
      : origin
        ? await judgeOrigin(c, origin)
        : await judgeOriginless(c);
    if (verdict === 'refused') {
      return c.json({ error: { code: 'origin_forbidden' } }, 403);
    }

    if (
      (verdict === 'pairing-only' || verdict === 'bearer-only') &&
      !dropAmbientCookies(c)
    ) {
      return c.json({ error: { code: 'origin_forbidden' } }, 403);
    }
    if (verdict === 'bearer-only') markAddedAddressRequest(c.req.raw);
    // An address added for pairing reads its answer with credential-free
    // headers, and a preflight for it is answered here, narrowed to pairing.
    if (origin && verdict === 'pairing-only') {
      applyPairingOnlyCors(c, origin);
      if (c.req.method === 'OPTIONS') return c.body(null, 204);
    }
    // The address check answers every page with credential-free headers: the
    // credentialed ones below would let any page read credentialed responses.
    if (origin && addressProbe) {
      applyAddressStatusCors(c, origin);
      if (c.req.method === 'OPTIONS') return c.body(null, 204);
    }
    if (origin && (verdict === 'configured' || verdict === 'bearer-only')) {
      c.header('Access-Control-Allow-Origin', origin);
      c.header(
        'Access-Control-Expose-Headers',
        `${ACCOUNT_AUTHENTICATION_FAILURE_HEADER}, Retry-After, ${STATION_ENVELOPE_HEADER}, X-Station-General-Stream, X-Station-Client-Turn-Id`,
      );
      c.header('Vary', 'Origin');
      // An added address is answered without credentials: nothing it reads
      // came from a cookie, and no cookie of this Station is offered to it.
      if (verdict === 'configured')
        c.header('Access-Control-Allow-Credentials', 'true');
    }
    if (c.req.method === 'OPTIONS') {
      if (!origin) {
        return c.json({ error: { code: 'origin_forbidden' } }, 403);
      }
      c.header(
        'Access-Control-Allow-Headers',
        // Last-Event-ID: set by the SDK's fetchSSE reconnect loop and consumed
        // by the orchestration resume cursor — omitting it preflight-blocks
        // every cross-origin SSE reconnect (#169).
        // X-Station-Stream-Epoch: sent beside that cursor once the client knows
        // the event store's epoch; omitting it blocks the same reconnects.
        // If-Match carries the revision precondition for account preference saves.
        `Authorization, Content-Type, If-Match, Last-Event-ID, X-Station-Client-Session, X-Station-Stream-Epoch, X-Station-Background-Refresh, ${CLIENT_ORIGIN_HEADER}, ${CLIENT_PROTOCOL_HEADER}, ${STATION_PLUGIN_HEADER}, ${KNOWLEDGE_ROOT_IDENTITY_HEADER}, ${APPLICATION_SESSION_HEADER}, ${APPLICATION_SESSION_PROOF_HEADER}, ${WRITTEN_FOR_HEADER}${
          process.env.STATION_PERFORMANCE_REFERENCE === '1'
            ? `, ${INTERACTIVE_WORKSPACE_TIMING_REQUEST_HEADER}`
            : ''
        }`,
      );
      c.header(
        'Access-Control-Allow-Methods',
        'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
      );
      // Without it the browser re-asks before nearly every cross-origin
      // request, an extra round trip a phone pays on each poll. A cached
      // answer cannot widen access: a request needing a header or method
      // this one did not allow is preflighted again, and every response is
      // still authorized on its own. Two hours is Chromium's ceiling.
      c.header('Access-Control-Max-Age', '7200');
      return c.body(null, 204);
    }

    const routeClass = classifyRuntimeRoute(c.req.method, c.req.path);
    // Resolve the central declaration before every local-position shortcut.
    // A route absent from the table is never eligible for loopback or
    // attested-proxy compatibility handling.
    const requiredCapability = runtimeRouteCapability(c);
    const socketAddress = getDirectSocketAddress(c.env);
    const peer = classifyRuntimePeer(socketAddress);
    const proxyCaller = classifyAttestedProxyCaller(c.env, {
      caller: c.req.header(INTERNAL_PROXY_CALLER_HEADER),
      token: c.req.header(INTERNAL_API_TOKEN_HEADER),
    });
    const boundToken = c.req.header('x-station-control-caller-token');
    const inProcessTool =
      !!boundToken && codexToolRequestIsBound(c.req.raw, boundToken);
    const effectivePeerClass = classifyRuntimeCallerPeerClass({
      environment: c.env,
      header: (name) => c.req.header(name),
    });
    const limiterKey = peer.address ?? '<absent>';
    // Station's own UI proxy reports who connected to it, so people who use
    // Station's page are told apart. Anyone else's forwarded header is ignored.
    const callerAddress =
      attestedProxyPeerAddress({
        environment: c.env,
        header: (name) => c.req.header(name),
      }) ?? limiterKey;
    const callerNetwork = accountCheckNetworkKey(callerAddress);
    security.deploymentAuthentication?.setCallerAddress(
      c.req.raw,
      callerAddress,
    );
    if (!requiredCapability) {
      emitSecurityAudit(security, c, routeLabeler, {
        event: 'station.auth.failure',
        outcome: 'denied',
        reason: 'route_scope_unmapped',
        routeClass,
        peerClass: effectivePeerClass,
        transport: 'http',
        timestamp: security.now?.() ?? Date.now(),
      });
      return c.json({ error: { code: 'insufficient_scope' } }, 403);
    }
    // A telemetry producer is a hook script, not a Station client: it has no
    // client protocol to declare, so the protocol gate does not apply to it.
    const producerSecret = telemetryProducerBearer(c);
    // ── #2962 client API protocol admission ──
    // Before any credential check, so an outdated client is told to update
    // rather than handed an authentication failure it cannot fix. CORS
    // headers are already set above, so a browser can read the refusal.
    if (
      producerSecret === undefined &&
      clientProtocolApplies(
        requiredCapability,
        proxyCaller === 'loopback' || inProcessTool,
      )
    ) {
      const refusal = evaluateClientProtocol(
        c.req.header(CLIENT_PROTOCOL_HEADER),
        clientProtocolPolicy,
      );
      if (refusal) {
        // Bound audit emission without consuming the authentication budget.
        // Keep answering protocol refusals after the audit budget is exhausted.
        if (protocolAuditLimiter.retryAfterSeconds(limiterKey) === undefined) {
          protocolAuditLimiter.recordFailure(limiterKey);
          emitSecurityAudit(security, c, routeLabeler, {
            event: 'station.auth.failure',
            outcome: 'denied',
            reason: refusal.body.error.code,
            routeClass,
            peerClass: effectivePeerClass,
            transport: 'http',
            timestamp: security.now?.() ?? Date.now(),
            ...(refusal.body.error.clientProtocol === undefined
              ? {}
              : { clientProtocol: refusal.body.error.clientProtocol }),
          });
        }
        return c.json(refusal.body, refusal.status);
      }
    }
    const accountOperation =
      c.req.path === DEPLOYMENT_AUTHENTICATION_BASE_PATH ||
      c.req.path.startsWith(`${DEPLOYMENT_AUTHENTICATION_BASE_PATH}/`);
    if (
      (NATIVE_RELAY_ENROLLMENT_PATHS as readonly string[]).includes(c.req.path)
    ) {
      if (!security.nativeEnrollment)
        return c.json(
          { error: { code: 'native_enrollment_unsupported' } },
          403,
        );
      try {
        const capability = security.nativeEnrollment.capability(c.req.raw);
        capability.assertCurrent();
        const installationKey = capability.installationBudgetKey();
        const retryAfter = limiter.retryAfterSeconds(installationKey);
        if (retryAfter !== undefined) {
          c.header('Retry-After', String(retryAfter));
          return c.json({ error: { code: AUTH_RATE_LIMITED_ERROR_CODE } }, 429);
        }
        limiter.recordFailure(installationKey);
        await next();
        capability.assertCurrent();
        if (c.res.status < 400) limiter.clear(installationKey);
        return c.res;
      } catch {
        return c.json({ error: { code: 'native_enrollment_invalid' } }, 403);
      }
    }
    if (
      !security.deploymentAuthentication &&
      !accountOperation &&
      (c.req.raw.headers.has(APPLICATION_SESSION_HEADER) ||
        c.req.raw.headers.has(APPLICATION_SESSION_PROOF_HEADER) ||
        c.req.raw.headers.has(APPLICATION_SESSION_NATIVE_HEADER) ||
        c.req.raw.headers.has(APPLICATION_SESSION_NATIVE_PROOF_HEADER))
    ) {
      c.header(ACCOUNT_AUTHENTICATION_FAILURE_HEADER, 'account');
      return c.json(
        { error: { code: 'application_sessions_unsupported' } },
        401,
      );
    }
    // ── #2893 native Device request-proof admission ──
    // Admitted BEFORE deployment-account authentication. A presented proof
    // header never falls through to bearer/cookie: proven native authority
    // or a canonical refusal, nothing else.
    if (c.req.raw.headers.has(NATIVE_DEVICE_PROOF_HEADER)) {
      return await admitNativeDeviceProofRequest({
        c,
        security,
        limiter,
        requiredCapability,
        routeClass,
        effectivePeerClass,
        routeLabeler,
        next,
      });
    }
    // The address check and the requests of a page on an added address never
    // reach account authentication: no account credential is read, so none can
    // answer them with an account-specific refusal or name an account on the
    // pairing candidate. Configured origins keep account pairing as it was.
    const ambientAccountAuthentication =
      !addressProbe && verdict !== 'pairing-only' && verdict !== 'bearer-only';
    // Pairing can proceed without an account if its cookie expired.
    // Otherwise an invalid cookie or unavailable provider is refused before
    // admission, except when a request may carry the operator's
    // own proof (the operator credential, an operator session, a home
    // credential), for which no account counts. Admission decides who asks,
    // and the account service answers "no account" for the operator's proof;
    // for anyone else the same refusal follows then.
    let deferredAccountRefusal: (() => Response) | undefined;
    const presentedCredential = (): string | undefined =>
      parseStrictBearer(c.req.header('authorization')) ??
      presentedDeviceCookie(c, security);
    const refuseInvalidAccount = (reason: string) => {
      c.header(ACCOUNT_AUTHENTICATION_FAILURE_HEADER, 'account');
      const retryAfter = accountFailures.retryAfterSeconds(callerNetwork);
      if (retryAfter !== undefined) {
        c.header('Retry-After', String(retryAfter));
        return c.json({ error: { code: AUTH_RATE_LIMITED_ERROR_CODE } }, 429);
      }
      accountFailures.recordFailure(callerNetwork);
      // On a device no account holds, it is usable again once this sign-in,
      // which counts for nothing any more, is gone from it.
      const device = presentedCredential();
      const helps =
        device !== undefined &&
        security.resolveCredentialDeviceKind?.(device) === 'device' &&
        security.isCredentialBoundToAccount?.(device) === false;
      return c.json(
        {
          error: { code: 'account_authentication_invalid', reason },
          ...(helps ? { details: ACCOUNT_SIGN_OUT_HELPS } : {}),
        },
        401,
      );
    };
    const refuseUnavailableAccount = () =>
      c.json({ error: { code: 'authentication_unavailable' } }, 503);
    const mayBeOperatorProof = (): boolean => {
      const candidate = presentedCredential();
      return (
        candidate !== undefined &&
        (security.resolveCredentialAuthority?.(candidate) ===
          'operator-credential' ||
          security.resolveCredentialLocality?.(candidate) === 'home-possession')
      );
    };
    const accountStillRefused = (): Response | undefined =>
      deferredAccountRefusal !== undefined &&
      security.deploymentAuthentication?.current(c.req.raw)?.kind !== 'absent'
        ? deferredAccountRefusal()
        : undefined;
    if (
      security.deploymentAuthentication &&
      !accountOperation &&
      ambientAccountAuthentication
    ) {
      // Verify first and judge after: people can share an address, so its
      // earlier failures say nothing about this session. The service bounds
      // the checks; only a session it found invalid counts here.
      const account = await security.deploymentAuthentication.authenticate(
        c.req.raw,
        c.req.method === 'POST' &&
          (isPairingOnlyRequest(c) ||
            (security.localAccountsEnabled &&
              c.req.path === PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH))
          ? 'pairing'
          : undefined,
      );
      if (account.kind === 'invalid') {
        const browser = presentedCredential();
        if (browser && security.recognizeRevokedCredential?.(browser)) {
          // Signing in again would not help a browser that was removed. It is
          // told so, exactly as when no account comes with it.
          const key = revokedCredentialKey(browser);
          const retryAfter = revokedLimiter.retryAfterSeconds(key);
          if (retryAfter === undefined) revokedLimiter.recordFailure(key);
          else c.header('Retry-After', String(retryAfter));
          emitSecurityAudit(security, c, routeLabeler, {
            event:
              retryAfter === undefined
                ? 'station.auth.failure'
                : 'station.auth.rate_limited',
            outcome: 'denied',
            reason:
              retryAfter === undefined
                ? 'credential_invalid'
                : 'too_many_failures',
            routeClass,
            peerClass: effectivePeerClass,
            transport: 'http',
            timestamp: security.now?.() ?? Date.now(),
          });
          return retryAfter === undefined
            ? c.json({ error: { code: 'authentication_required' } }, 401)
            : c.json({ error: { code: AUTH_RATE_LIMITED_ERROR_CODE } }, 429);
        }
        if (!mayBeOperatorProof()) return refuseInvalidAccount(account.reason);
        deferredAccountRefusal = () => refuseInvalidAccount(account.reason);
      }
      if (account.kind === 'unavailable') {
        if (!mayBeOperatorProof()) return refuseUnavailableAccount();
        deferredAccountRefusal = refuseUnavailableAccount;
      }
    }
    if (
      requiredCapability.capability === 'public' ||
      requiredCapability.capability === 'mcp-token' ||
      requiredCapability.capability === 'outside-mcp-token' ||
      requiredCapability.capability === 'webhook-token' ||
      requiredCapability.capability === 'stage-grant' ||
      requiredCapability.capability === 'analytics-grant'
    ) {
      return accountStillRefused() ?? next();
    }
    // Ingest leaves stay `pairing-scope` for paired credentials; a producer
    // token is the additional, narrower credential they also accept.
    if (producerSecret !== undefined) {
      const staleAccount = accountStillRefused();
      if (staleAccount) return staleAccount;
      return admitTelemetryProducerRequest({
        c,
        secret: producerSecret,
        security,
        limiter,
        limiterKey,
        routeClass,
        effectivePeerClass,
        routeLabeler,
        next,
      });
    }
    const checkAliasAdmission = (candidate: string): Response | undefined => {
      const aliasId = security.resolveCredentialAliasId?.(candidate);
      const proofBoundContinuation =
        c.req.raw.headers.has(APPLICATION_SESSION_HEADER) &&
        c.req.raw.headers.has(APPLICATION_SESSION_PROOF_HEADER);
      const aliasAccountControl =
        accountOperation &&
        c.req.method === 'POST' &&
        ALIAS_SESSION_CONTROL_PATHS.has(c.req.path);
      if (
        aliasId !== undefined &&
        !aliasAccountControl &&
        (!proofBoundContinuation ||
          (!accountOperation &&
            security.deploymentAuthentication?.current(c.req.raw)?.kind !==
              'authenticated'))
      ) {
        c.header(ACCOUNT_AUTHENTICATION_FAILURE_HEADER, 'account');
        return c.json(
          { error: { code: 'account_authentication_required' } },
          401,
        );
      }
      return undefined;
    };
    // Try ordinary admission first: a stale cookie must never block a bearer
    // or an independently authorized device. The session adds exact reads only.
    const operatorCookiePresent = (c.req.header('cookie') ?? '')
      .split(';')
      .some((part) => part.trim().startsWith(`${OPERATOR_SESSION_COOKIE}=`));
    // Set when a device-bound operator session admitted this request and it
    // was served (#4104), so a served request is never counted as a failure.
    let operatorSessionServed = false;
    const admitOperatorSession = async (
      admittedDevice = false,
      allowDeviceFallback = false,
    ): Promise<Response | undefined> => {
      if (
        !(
          isOperatorSessionLeaf(c.req.method, c.req.path) &&
          (operatorCookiePresent ||
            ((c.req.path === '/api/operator/session' ||
              c.req.path === '/api/operator/passkeys') &&
              !c.req.header('authorization')))
        )
      )
        return undefined;
      const sessionSecret = parseOperatorSessionCookie(c.req.header('cookie'));
      const deviceCredential = parseDeviceSessionCookie(
        c.req.header('cookie'),
        (candidate) =>
          security.resolveCredentialAuthority?.(candidate) ===
          'device-credential',
      );
      // Beside somebody's account a passkey session is nobody's proof: the
      // owner may have confirmed and handed the device back. Only the browser
      // on Station's own computer is the owner's whoever is signed in there.
      if (
        security.deploymentAuthentication?.hasCredential(c.req.raw) &&
        (!deviceCredential ||
          security.resolveCredentialLocality?.(deviceCredential) !==
            'home-possession')
      )
        return allowDeviceFallback
          ? undefined
          : c.json(STATION_OWNER_ONLY_SIGNED_IN, 403);
      // Session expiry withdraws the added read scope, not the independently
      // admitted Device. A 401 would make SDK clients discard its credential.
      const bindingDeviceAdmitted =
        !!deviceCredential &&
        (await security.verifyCredential(deviceCredential, {
          method: 'GET',
          path: '/api/auth/authority',
          tenant: getTenantRequestContext(c.req.raw),
        }));
      const refuse = () =>
        allowDeviceFallback
          ? undefined
          : c.json(
              {
                error: { code: 'operator_session_required' },
                signInUrl: security.operatorSessions?.signInUrl ?? null,
              },
              admittedDevice || bindingDeviceAdmitted ? 403 : 401,
            );
      if (!sessionSecret || !deviceCredential || hasCredentialQuery(c.req.url))
        return refuse();
      // Validate the binding credential through ordinary device admission on
      // its neutral self-read. The session supplies the additional read scope;
      // alias and account policy still apply to the binding device.
      if (!bindingDeviceAdmitted) return refuse();
      const aliasFailure = checkAliasAdmission(deviceCredential);
      if (aliasFailure) return aliasFailure;
      const session = security.operatorSessions?.resolve(
        sessionSecret,
        deviceCredential,
        isOperatorSessionRead(c.req.method, c.req.path) &&
          !c.req.path.startsWith('/api/pairing/device-access-transactions/') &&
          !c.req.path.startsWith('/api/outside-agent/transactions/') &&
          c.req.header('x-station-background-refresh') !== '1',
      );
      if (!session) return refuse();
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'credential',
        credential: deviceCredential,
        authority: 'operator-session',
        source: 'session',
        operatorSession: {
          sessionId: session.sessionId,
          passkeyId: session.passkeyId,
          boundDeviceId: session.boundDeviceId,
          expiresAt: session.expiresAt,
          idleExpiresAt: session.lastUsedAt + OPERATOR_SESSION_IDLE_MS,
          isCurrent: () =>
            !!security.operatorSessions?.resolve(
              sessionSecret,
              deviceCredential,
            ),
        },
      });
      bindRuntimeLocalOperator(c.req.raw);
      c.header(ACCOUNT_AUTHENTICATION_FAILURE_HEADER, undefined);
      c.set(RUNTIME_CREDENTIAL_AUTHORITY_VAR, 'operator-session');
      setBudgetPrincipal(
        c as unknown as PairingScopeContextStore,
        deriveBudgetPrincipal('session', deviceCredential),
      );
      operatorSessionServed = true;
      const staleAccount = accountStillRefused();
      if (staleAccount) return staleAccount;
      await next();
      return c.res;
    };
    const inventorySignIn =
      (c.req.method === 'GET' &&
        [
          '/api/pairing/devices',
          '/api/pairing/requests',
          '/api/outside-agent/clients',
        ].includes(c.req.path)) ||
      (c.req.method === 'POST' &&
        /^\/api\/pairing\/requests\/[^/]+\/confirm$/.test(c.req.path)) ||
      isAccountBindingConsentLeaf(c.req.method, c.req.path)
        ? security.operatorSessions?.signInUrl
        : null;
    const hasQueryCredential = hasCredentialQuery(c.req.url);
    if (hasQueryCredential) {
      const retryAfter = limiter.retryAfterSeconds(limiterKey);
      if (retryAfter !== undefined) {
        emitSecurityAudit(security, c, routeLabeler, {
          event: 'station.auth.rate_limited',
          outcome: 'denied',
          reason: 'too_many_failures',
          routeClass,
          peerClass: effectivePeerClass,
          transport: 'http',
          timestamp: security.now?.() ?? Date.now(),
        });
        c.header('Retry-After', String(retryAfter));
        return c.json({ error: { code: AUTH_RATE_LIMITED_ERROR_CODE } }, 429);
      }
      limiter.recordFailure(limiterKey);
      emitSecurityAudit(security, c, routeLabeler, {
        event: 'station.auth.failure',
        outcome: 'denied',
        reason: 'query_credential_rejected',
        routeClass,
        peerClass: effectivePeerClass,
        transport: 'http',
        timestamp: security.now?.() ?? Date.now(),
      });
      return c.json({ error: { code: 'authentication_required' } }, 401);
    }
    const anthropicKey =
      c.req.method === 'POST' && c.req.path === '/v1/messages'
        ? c.req.header('x-api-key')
        : undefined;
    const bearer = c.req.header('authorization');
    if (anthropicKey !== undefined && bearer !== undefined) {
      return c.json({ error: { code: 'ambiguous_credential' } }, 400);
    }
    const authorization =
      anthropicKey === undefined ? bearer : `Bearer ${anthropicKey}`;
    const bearerCredential = parseStrictBearer(authorization);
    const cookieCredential =
      authorization === undefined
        ? presentedDeviceCookie(c, security)
        : undefined;
    const credential = bearerCredential ?? cookieCredential;

    // archive#2051: TCP loopback is a transport position, not authority. In
    // particular, an SSH local forward is indistinguishable from an operator
    // browser at this layer. The sole no-bearer/device-session exception is
    // the exact Station-owned internal/MCP attestation: it requires the per-boot internal
    // token, `local` caller marker, and a direct loopback socket (all checked
    // by `classifyAttestedProxyCaller`). Every other caller must present a
    // valid bearer or device-session credential below; absent and malformed
    // Authorization headers both fail with `authentication_required`.
    if (
      (inProcessTool || proxyCaller === 'loopback') &&
      credential === undefined
    ) {
      // The exact in-process tool proof does not confer loopback locality or
      // local-operator authority. Only the attested internal hop has those.
      // Both paths use the existing bounded mutation budget.
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'internal',
        credential: inProcessTool ? 'in-process-bound-tool' : 'internal-token',
        authority: undefined,
        source: 'bearer',
        ...(inProcessTool ? {} : { locality: 'home-possession' as const }),
      });
      if (!inProcessTool) bindRuntimeLocalOperator(c.req.raw);
      setBudgetPrincipal(
        c as unknown as PairingScopeContextStore,
        deriveBudgetPrincipal('loopback'),
      );
      return accountStillRefused() ?? next();
    }

    if (
      cookieCredential &&
      !SAFE_HTTP_METHODS.has(c.req.method.toUpperCase()) &&
      !origin
    ) {
      deviceSessionAuthorizations.add(1, {
        outcome: 'denied',
        reason: 'origin_required',
      });
      return c.json({ error: { code: 'origin_required' } }, 403);
    }
    // #6019: a device proof is checked before the credential is admitted,
    // because whether it holds decides what that credential may do here. A
    // proof that does not hold refuses the request outright; its nonce is
    // spent either way.
    const proofHeader = c.req.header(HOST_DEVICE_PROOF_HEADER);
    let deviceProven = false;
    if (proofHeader !== undefined) {
      const body =
        bearerCredential !== undefined && pinnedHostScopePin() !== undefined
          ? await readBoundedRequestBodyBytes(
              c.req.raw.clone(),
              HOST_DEVICE_PROOF_MAX_BODY_BYTES,
            )
          : undefined;
      const url = new URL(c.req.url);
      deviceProven =
        body !== undefined &&
        (body.status === 'ok' || body.status === 'no-body') &&
        security.verifyHostDeviceProof?.(bearerCredential!, {
          header: proofHeader,
          method: c.req.method,
          target: `${url.pathname}${url.search}`,
          body: body.status === 'ok' ? body.bytes : new Uint8Array(),
        }) === true;
      if (!deviceProven) {
        return c.json({ error: { code: 'device_proof_invalid' } }, 401);
      }
    }
    const valid =
      credential !== undefined &&
      (await security.verifyCredential(credential, {
        method: c.req.method,
        path: c.req.path,
        tenant: getTenantRequestContext(c.req.raw),
        ...(deviceProven ? { deviceProven: true } : {}),
        activity: (() => {
          const runtimeRequest = {
            environment: c.env,
            header: (name: string) => c.req.header(name),
          };
          return {
            lastSeenFrom: security.classifyPairedDeviceActivity?.({
              ...runtimeRequest,
              directSocketAddress: getDirectSocketAddress(c.env),
              attestedProxyPeerAddress:
                attestedProxyPeerAddress(runtimeRequest),
            }),
          };
        })(),
      }));
    if (valid) {
      const aliasFailure = checkAliasAdmission(credential!);
      if (aliasFailure) return aliasFailure;
      const authority = security.resolveCredentialAuthority?.(credential!);
      const deviceId = security.resolveCredentialDeviceId?.(credential!);
      const deviceKind = deviceId
        ? security.resolveCredentialDeviceKind?.(credential!)
        : undefined;
      const pairingSource = security.resolvePairingSource?.(credential!);
      const locality = security.resolveCredentialLocality?.(credential!);
      const mintKind = security.resolveCredentialMintKind?.(credential!);
      // #6019: a host-enrolled credential lives in the native client's
      // keychain and travels only as a bearer. One presented as a browser
      // session did not come from there.
      if (cookieCredential !== undefined && isHostEnrolledMintKind(mintKind)) {
        return c.json({ error: { code: 'authentication_required' } }, 401);
      }
      // The pairing store owns which devices qualify; see
      // `DevicePairingService.credentialHasOwnerStanding`.
      const ownerStanding =
        authority === 'device-credential'
          ? security.resolveCredentialOwnerStanding?.(credential!)
          : undefined;
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'credential',
        credential: credential!,
        authority,
        ...(deviceId ? { deviceId } : {}),
        ...(deviceId && deviceKind ? { deviceKind } : {}),
        source: cookieCredential !== undefined ? 'session' : 'bearer',
        ...(pairingSource ? { pairingSource } : {}),
        ...(locality ? { locality } : {}),
        // Kind without locality would be a mint-path claim with no
        // possession proof behind it; the store never resolves that
        // combination, and this site refuses to construct it either.
        ...(locality && mintKind ? { mintKind } : {}),
        ...(ownerStanding === true
          ? { standing: 'owner-device' as const }
          : ownerStanding === false && deviceKind === 'device' && !locality
            ? { standing: 'narrowed' as const }
            : {}),
      });
      if (deviceProven) markHostDeviceProven(c.req.raw, credential!);
      bindRuntimeLocalOperator(c.req.raw);
      if (authority !== undefined) {
        (c as unknown as { set: (key: string, value: unknown) => void }).set(
          RUNTIME_CREDENTIAL_AUTHORITY_VAR,
          authority,
        );
      }
      // Scoped pairing (archive#1098) is not optional: `resolveGrantedScope`
      // is a required field on `RuntimeHttpSecurityOptions` precisely so
      // this check always runs for a valid credential — no call site can
      // silently revert to pre-scoping auth by omitting the resolver.
      const grantedScope = await security.resolveGrantedScope(credential!);
      const permitted =
        requiredCapability.capability === 'pairing-scope' &&
        requiredCapability.scope !== undefined &&
        grantedScope !== undefined &&
        pairingScopeSatisfiesHttpRoute(
          grantedScope,
          requiredCapability.scope,
          {
            method: c.req.method,
            path: c.req.path,
          },
          authority === 'operator-credential',
          locality === 'home-possession' || ownerStanding === true,
        );
      if (
        permitted &&
        authority === 'device-credential' &&
        operatorCookiePresent &&
        ((cookieCredential && c.req.path.startsWith('/api/outside-agent/')) ||
          (c.req.method === 'POST' &&
            /^\/api\/pairing\/requests\/[^/]+\/confirm$/.test(c.req.path)))
      ) {
        const sessionResponse = await admitOperatorSession(true, true);
        if (sessionResponse) return sessionResponse;
      }
      if (!permitted) {
        // A verified credential is not a guess, whatever the session below
        // answers (#4104): clear the limiter before it can return.
        limiter.clear(limiterKey);
        const sessionResponse = await admitOperatorSession(
          authority === 'device-credential',
        );
        if (sessionResponse) return sessionResponse;
        if (cookieCredential) {
          deviceSessionAuthorizations.add(1, {
            outcome: 'denied',
            reason: 'insufficient_scope',
          });
        }
        // A route with no table entry (`requiredScope === undefined`) is a
        // fail-closed bug signal, not a routine denial — distinguished by
        // reason so the production audit sink (configureRuntimeRoutes)
        // logs it loudly instead of at the ordinary warn volume of a
        // legitimately under-scoped credential.
        emitSecurityAudit(security, c, routeLabeler, {
          event: 'station.auth.failure',
          outcome: 'denied',
          reason:
            requiredCapability.capability !== 'pairing-scope'
              ? 'route_scope_unmapped'
              : 'insufficient_scope',
          routeClass,
          peerClass: effectivePeerClass,
          transport: 'http',
          timestamp: security.now?.() ?? Date.now(),
        });
        limiter.clear(limiterKey);
        return c.json(
          {
            error: { code: 'insufficient_scope' },
            ...(inventorySignIn ? { signInUrl: inventorySignIn } : {}),
          },
          403,
        );
      }
      if (isAccountBindingConsentLeaf(c.req.method, c.req.path)) {
        const sessionResponse = await admitOperatorSession(
          authority === 'device-credential',
        );
        if (sessionResponse) return sessionResponse;
        return c.json(
          {
            error: { code: 'operator_session_required' },
            signInUrl: security.operatorSessions?.signInUrl ?? null,
          },
          403,
        );
      }
      if (cookieCredential) {
        deviceSessionAuthorizations.add(1, { outcome: 'allowed' });
      }
      limiter.clear(limiterKey);
      // Published for the narrow class of rule this table cannot express —
      // one that depends on the request BODY as well as the caller's scope
      // (archive#1398 §5.4's fleet-contribution guard on `PUT /config/app`).
      // The cast is the one seam between Hono's per-router `Variables` typing
      // and a middleware that runs above every router;
      // `setGrantedPairingScope` is the only writer.
      setGrantedPairingScope(
        c as unknown as PairingScopeContextStore,
        grantedScope,
      );
      // archive#514: derive the budget principal from the server-verified
      // credential, never from a caller-supplied header. The budget key
      // follows the credential VALUE, so the same secret is the same budget
      // whether it arrived as a bearer token or a device-session cookie — a
      // holder of one credential cannot double its quota by choosing a
      // transport. `source` is passed through for telemetry only and does
      // not participate in the key (see `deriveBudgetPrincipal`).
      setBudgetPrincipal(
        c as unknown as PairingScopeContextStore,
        cookieCredential !== undefined
          ? deriveBudgetPrincipal('session', cookieCredential)
          : deriveBudgetPrincipal('bearer', bearerCredential),
      );
      return accountStillRefused() ?? next();
    }

    const recognizedCredential =
      credential !== undefined &&
      (await security.recognizeCredential?.(credential));
    // Admission refused a credential the server still recognizes. A 401
    // tells the browser the device session is dead: it drops the cookie,
    // remounts the protected tree, and asks again. Settings does that on a
    // loop because notification delivery reads `/api/pairing/devices` on
    // desktop and mobile, and an ordinary device credential is not admitted
    // to that inventory. Answer 403, the same status an authenticated caller
    // already receives when a route will not serve them.
    if (recognizedCredential) {
      const aliasFailure = checkAliasAdmission(credential!);
      if (aliasFailure) return aliasFailure;
      // A recognized credential is not a guess (#4104): clear the limiter
      // even when the operator session below answers first.
      limiter.clear(limiterKey);
      const sessionResponse = await admitOperatorSession(
        security.resolveCredentialAuthority?.(credential!) ===
          'device-credential',
      );
      if (sessionResponse) return sessionResponse;
      if (cookieCredential) {
        deviceSessionAuthorizations.add(1, {
          outcome: 'denied',
          reason: 'insufficient_scope',
        });
      }
      emitSecurityAudit(security, c, routeLabeler, {
        event: 'station.auth.failure',
        outcome: 'denied',
        reason: 'insufficient_scope',
        routeClass,
        peerClass: effectivePeerClass,
        transport: 'http',
        timestamp: security.now?.() ?? Date.now(),
      });
      limiter.clear(limiterKey);
      return c.json(
        {
          error: { code: 'insufficient_scope' },
          ...(inventorySignIn ? { signInUrl: inventorySignIn } : {}),
        },
        403,
      );
    }

    if (cookieCredential) {
      deviceSessionAuthorizations.add(1, {
        outcome: 'denied',
        reason: 'invalid_or_revoked',
      });
    }

    // A revoked credential is not a guess, so it neither spends nor meets the
    // allowance everyone at this address shares. It has its own instead, and
    // is refused with the same response and audit record as an unknown one.
    const revoked =
      credential !== undefined &&
      security.recognizeRevokedCredential?.(credential) === true;
    const failures = revoked ? revokedLimiter : limiter;
    const failureKey = revoked ? revokedCredentialKey(credential!) : limiterKey;
    const retryAfter = failures.retryAfterSeconds(failureKey);
    if (retryAfter !== undefined) {
      emitSecurityAudit(security, c, routeLabeler, {
        event: 'station.auth.rate_limited',
        outcome: 'denied',
        reason: 'too_many_failures',
        routeClass,
        peerClass: effectivePeerClass,
        transport: 'http',
        timestamp: security.now?.() ?? Date.now(),
      });
      c.header('Retry-After', String(retryAfter));
      return c.json({ error: { code: AUTH_RATE_LIMITED_ERROR_CODE } }, 429);
    }

    // A live operator session with its bound Device cookie can still serve
    // this request (a stale bearer saved before the browser was re-paired).
    // A served request is not an authentication failure (#4104): it is not
    // audited as one, and it clears the limiter as any admitted request does.
    const sessionResponse = await admitOperatorSession();
    if (operatorSessionServed) {
      limiter.clear(limiterKey);
      return sessionResponse;
    }
    // A token that waits for the owner is genuine, not a guess: a script that
    // keeps calling must not lock out everybody else at its address, and its
    // log should say what to do.
    const waiting =
      sessionResponse || !credential
        ? undefined
        : security.waitingTokenReason?.(credential);
    if (!waiting) failures.recordFailure(failureKey);
    emitSecurityAudit(security, c, routeLabeler, {
      event: 'station.auth.failure',
      outcome: 'denied',
      reason: waiting
        ? 'access_token_waiting'
        : credential
          ? 'credential_invalid'
          : 'credential_missing',
      routeClass,
      peerClass: effectivePeerClass,
      transport: 'http',
      timestamp: security.now?.() ?? Date.now(),
    });
    return (
      sessionResponse ??
      c.json(
        {
          error: {
            code: 'authentication_required',
            ...(waiting
              ? {
                  reason: 'access_token_waiting',
                  message: WAITING_TOKEN_MESSAGES[waiting],
                }
              : {}),
          },
        },
        401,
      )
    );
  });

  // ── archive#514: authenticated mutation budget ──
  // Runs AFTER the auth middleware (which publishes the budget principal) and
  // BEFORE any route handler. Rejects oversized bodies (413) and rate-limited
  // principals (429) before the handler can parse the body or persist state.
  // The key is the principal, not the route — one principal cannot evade by
  // spreading across protected routes.
  app.use('*', async (c, next) => {
    const mutationClass = isInteractiveWorkspacePerformanceDiagnostic(c)
      ? ('performance-diagnostic' as const)
      : classifyMutationRoute(c.req.method, c.req.path);
    if (mutationClass === 'unbudgeted') return next();

    const principal = getBudgetPrincipal(
      c as unknown as PairingScopeContextStore,
    );
    // No principal means the request was public (no auth) or this middleware
    // ran outside the security boundary. Either way, skip — the auth
    // middleware already handled denial for unauthenticated protected routes.
    if (!principal) return next();

    // 1. Rate check FIRST — no body work if the principal is already over
    //    budget. recordMutation runs before body-size so a flood of oversized
    //    POSTs still trips the limiter rather than bypassing it.
    const retryAfter = budget.retryAfterSeconds(principal.key, mutationClass);
    if (retryAfter !== undefined) {
      requestBudgetOutcomes.add(1, {
        outcome: 'rate_limited',
        class: mutationClass,
        source: principal.source,
      });
      c.header('Retry-After', String(retryAfter));
      return c.json({ error: { code: 'rate_limited' } }, 429);
    }
    budget.recordMutation(principal.key, mutationClass);

    // #2893: a native-admitted request already carries the exact verified
    // buffered bytes (≤16 KiB) in the final Request the admission owner
    // built; never replace that Request again.
    if (principal.source === 'native-device') {
      requestBudgetOutcomes.add(1, {
        outcome: 'allowed',
        class: mutationClass,
        source: principal.source,
      });
      return next();
    }

    // 2. Body-size check. Content-Length first (reject before any read); then a
    //    bounded byte counter catches a lying or absent Content-Length. Media
    //    uploads remain lazy streams so route admission precedes every read.
    //    Ordinary JSON mutations retain the existing buffered copy.
    const ceiling = budget.bodyByteCeiling(mutationClass, {
      method: c.req.method,
      path: c.req.path,
    });
    const contentLength = c.req.raw.headers.get('content-length');
    if (contentLength !== null) {
      if (!/^\d+$/.test(contentLength) || Number(contentLength) > ceiling) {
        requestBudgetOutcomes.add(1, {
          outcome: 'oversized',
          class: mutationClass,
          source: principal.source,
        });
        return c.json(
          {
            error: {
              code: 'request_too_large',
              limit_bytes: ceiling,
            },
          },
          413,
        );
      }
    }

    const uploadPolicy = mediaUploadPolicy(
      c.req.method,
      c.req.path,
      MEDIA_UPLOAD_POLICIES,
    );
    const boundedUpload =
      uploadPolicy && c.req.raw.body
        ? boundUploadStream(c.req.raw.body, ceiling)
        : undefined;
    const bodyResult =
      boundedUpload?.stream ?? (await readBoundedBody(c.req.raw, ceiling));
    if (bodyResult === 'too-large') {
      requestBudgetOutcomes.add(1, {
        outcome: 'oversized',
        class: mutationClass,
        source: principal.source,
      });
      return c.json(
        {
          error: {
            code: 'request_too_large',
            limit_bytes: ceiling,
          },
        },
        413,
      );
    }

    if (bodyResult === 'incomplete')
      return c.json({ error: { code: 'request_incomplete' } }, 400);

    // Replace the raw request so the handler reads the bounded body. The
    // ordinary stream was consumed above; uploads carry the lazy bound instead.
    // Even a zero-length
    // body must be re-wrapped. Only a truly absent body stream ('no-stream')
    // needs no replacement. The replacement is built from the request's own
    // fields, never by passing `c.req.raw` itself into the `Request`
    // constructor: the server adapter hands us a lightweight proxy whose
    // prototype chain satisfies `instanceof Request` but which never ran the
    // Request constructor, so undici's cross-construction reads the missing
    // `#state` private slot and throws on every body-bearing request when the
    // adapter and the middleware resolve to different module copies.
    if (bodyResult !== 'no-stream') {
      const raw = c.req.raw;
      const nativePeer = readVerifiedNativeVirtualApplicationRequest(raw);
      const authenticated = getRuntimeAuthenticatedRequestPrincipal(raw);
      c.req.raw = new Request(raw.url, {
        method: raw.method,
        headers: raw.headers,
        signal: raw.signal,
        body: bodyResult,
        duplex: 'half',
      });
      transferCodexToolRequestProof(raw, c.req.raw);
      transferPinnedHostRequest(raw, c.req.raw);
      if (
        nativePeer &&
        !transferVerifiedNativeVirtualApplicationRequest(raw, c.req.raw)
      )
        return c.json(
          { error: { code: 'virtual_pion_provenance_invalid' } },
          403,
        );
      security.deploymentAuthentication?.transferRequest(raw, c.req.raw);
      // The request was deliberately rewrapped after bounded body buffering.
      // Carry the already middleware-verified principal to that replacement;
      // route handlers must never fall back to reparsing bearer/cookie input.
      if (authenticated) {
        setRuntimeAuthenticatedRequestPrincipal(c.req.raw, authenticated);
        bindRuntimeLocalOperator(c.req.raw, authenticated);
      }
    }

    requestBudgetOutcomes.add(1, {
      outcome: 'allowed',
      class: mutationClass,
      source: principal.source,
    });
    await next();
    if (boundedUpload?.exceeded()) {
      c.header('Connection', 'close');
      c.res = c.json(
        { error: { code: 'request_too_large', limit_bytes: ceiling } },
        413,
      );
    }
  });
}

function boundUploadStream(
  source: ReadableStream<Uint8Array>,
  maxBytes: number,
) {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let total = 0;
  let exceeded = false;
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        reader ??= source.getReader();
        try {
          const result = await reader.read();
          if (result.done) {
            controller.close();
            reader.releaseLock();
            return;
          }
          total += result.value.byteLength;
          if (total > maxBytes) {
            exceeded = true;
            controller.error(new UploadBodyLimitError(maxBytes));
            await reader.cancel().catch(() => {});
            reader.releaseLock();
            return;
          }
          controller.enqueue(result.value);
        } catch (error) {
          controller.error(error);
        }
      },
      async cancel(reason) {
        if (reader) {
          await reader.cancel(reason);
          reader.releaseLock();
        } else await source.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, exceeded: () => exceeded };
}

type BoundedBodyResult = Uint8Array | 'too-large' | 'no-stream' | 'incomplete';

/**
 * Reads at most `maxBytes + 1` bytes from a request body, returning the
 * buffered bytes (within the limit, possibly zero-length for an empty body
 * stream), `'too-large'` (exceeded the limit), `'no-stream'` (no body stream
 * at all), or `'incomplete'` (it broke off, as when a connection is lost). This is the honest enforcement behind Content-Length: a
 * lying or absent Content-Length is caught by the byte counter, not trusted.
 * The caller re-wraps the bytes into a new Request so the handler reads the
 * bounded copy.
 */
async function readBoundedBody(
  request: Request,
  maxBytes: number,
): Promise<BoundedBodyResult> {
  const result = await readBoundedRequestBodyBytes(request, maxBytes);
  if (result.status === 'ok') return result.bytes;
  if (result.status === 'too-large') return 'too-large';
  // A body that broke off is not an empty one: a handler with defaults for an
  // empty body would do something nobody asked for.
  return result.status === 'no-body' ? 'no-stream' : 'incomplete';
}

export function deviceSessionCookieName(
  secure: boolean,
  environmentId: string,
): string {
  const scope = createHash('sha256')
    .update(environmentId)
    .digest('hex')
    .slice(0, 16);
  return `${secure ? SECURE_DEVICE_SESSION_COOKIE : LOOPBACK_DEVICE_SESSION_COOKIE}-${scope}`;
}

/** The browser session a request carries, when it is told apart from others. */
function presentedDeviceCookie(
  c: Context,
  security: RuntimeHttpSecurityOptions,
): string | undefined {
  return parseDeviceSessionCookie(
    c.req.header('cookie'),
    security.resolveCredentialAuthority
      ? (candidate) =>
          security.resolveCredentialAuthority!(candidate) !== undefined
      : undefined,
  );
}

function revokedCredentialKey(credential: string): string {
  return createHash('sha256').update(credential).digest('base64url');
}

export function parseDeviceSessionCookie(
  value: string | undefined,
  recognizes?: (credential: string) => boolean,
): string | undefined {
  // Cookie jars are shared across ports. Other localhost applications can
  // legitimately contribute several KiB; bound the header at the Node HTTP
  // default while still validating only one exact Station credential below.
  if (!value || value.length > 16 * 1024) return undefined;
  const matches: string[] = [];
  const names = new Set<string>();
  for (const segment of value.split(';')) {
    const separator = segment.indexOf('=');
    if (separator <= 0) continue;
    const name = segment.slice(0, separator).trim();
    if (
      name !== SECURE_DEVICE_SESSION_COOKIE &&
      name !== LOOPBACK_DEVICE_SESSION_COOKIE &&
      !/^(?:__Host-)?station-device-[a-f0-9]{16}$/.test(name)
    ) {
      continue;
    }
    const candidate = segment.slice(separator + 1).trim();
    if (names.has(name) || !DEVICE_CREDENTIAL_PATTERN.test(candidate))
      return undefined;
    names.add(name);
    matches.push(candidate);
  }
  if (matches.length === 1) return matches[0];
  const current = recognizes ? matches.filter(recognizes) : [];
  return current.length === 1 ? current[0] : undefined;
}

/** Cookie-adoption is an HTTPS browser ceremony; reject loopback's cleartext cookie name. */
export function parseSecureDeviceSessionCookie(
  value: string | undefined,
  recognizes?: (credential: string) => boolean,
): string | undefined {
  if (!value || value.length > 16 * 1024) return undefined;
  const credential = parseDeviceSessionCookie(value, recognizes);
  if (!credential) return undefined;
  const hasSecureCredential = value.split(';').some((segment) => {
    const separator = segment.indexOf('=');
    return (
      separator > 0 &&
      segment.slice(separator + 1).trim() === credential &&
      (segment.slice(0, separator).trim() === SECURE_DEVICE_SESSION_COOKIE ||
        /^__Host-station-device-[a-f0-9]{16}$/.test(
          segment.slice(0, separator).trim(),
        ))
    );
  });
  return hasSecureCredential ? credential : undefined;
}

function hasCredentialQuery(url: string): boolean {
  try {
    const query = new URL(url).searchParams;
    return ['credential', 'token', 'access_token', 'auth'].some((key) =>
      query.has(key),
    );
  } catch {
    return true;
  }
}

/** The method a request asks to run: a CORS preflight names it in a header. */
function requestedRouteMethod(request: {
  req: { method: string; header(name: string): string | undefined };
}): string {
  return request.req.method === 'OPTIONS'
    ? (request.req.header('access-control-request-method') ?? 'OPTIONS')
    : request.req.method;
}

function emitSecurityAudit(
  security: Pick<RuntimeHttpSecurityOptions, 'audit'>,
  request: {
    req: {
      method: string;
      path: string;
      header(name: string): string | undefined;
    };
  },
  routeLabeler: RuntimeRouteLabeler,
  record: Pick<
    RuntimeSecurityAuditRecord,
    | 'event'
    | 'outcome'
    | 'reason'
    | 'routeClass'
    | 'peerClass'
    | 'transport'
    | 'timestamp'
  >,
): void {
  security.audit?.({
    ...record,
    // Hono's path deliberately excludes the query string. Do not use url:
    // credential-bearing queries and request headers are outside the audit
    // record's redaction posture.
    method: request.req.method,
    path: request.req.path,
    routeLabel: routeLabeler(request.req.path),
    // #2396: a request for a path no route serves is an ordinary refusal; a
    // mounted route missing its table entry is the defect this reason exists
    // to surface. Omitted when the composition cannot tell.
    ...(record.reason === 'route_scope_unmapped' && routeLabeler.mounted
      ? {
          routeMounted: routeLabeler.mounted(
            requestedRouteMethod(request),
            request.req.path,
          ),
        }
      : {}),
  });
}

export function resolveRuntimeCorsOrigin(
  origin?: string,
): string | null | undefined {
  if (!origin) {
    return origin;
  }

  if (
    origin.startsWith('http://localhost:') ||
    origin.startsWith('https://localhost:') ||
    origin === 'tauri://localhost' ||
    origin === 'https://tauri.localhost' ||
    // Android's Tauri WebView origin uses the plain-http scheme.
    origin === 'http://tauri.localhost'
  ) {
    return origin;
  }

  try {
    const host = new URL(origin).hostname;
    if (
      host.startsWith('192.168.') ||
      host.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return origin;
    }
  } catch {}

  const allowedOrigins = process.env.ALLOWED_ORIGINS?.split(',') || [];
  return allowedOrigins.includes(origin) ? origin : null;
}

// These handlers use POST to carry query input, not to change resource data.
// Broadcasting their own cache key makes an active query refetch itself until
// it exhausts the request quota. Keep exact read leaves separate from writes;
// authentication and request budgets still apply unchanged.
const READ_ONLY_DATA_POST_ROUTES = [
  /^\/api\/analytics\/recipient-candidates\/[^/]+\/(?:query|outcomes)\/?$/,
  /^\/api\/projects\/[^/]+\/file-preview(?:\/download|\/exists|\/changes|\/visual)?\/?$/,
  /^\/api\/projects\/[^/]+\/knowledge\/(?:ns\/[^/]+\/)?search\/?$/,
  /^\/api\/knowledge\/(?:search|index\/search|roots\/validate)\/?$/,
  // The receiver-side contribution query is a POST-carried read: it changes
  // nothing, so broadcasting a key would make the asking client's own
  // contribution query refetch itself.
  /^\/api\/project-contributions\/query\/?$/,
];

function getInvalidationKeysForRequest(method: string, path: string): string[] {
  if (!['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) return [];
  if (
    method === 'POST' &&
    READ_ONLY_DATA_POST_ROUTES.some((route) => route.test(path))
  )
    return [];
  // A draft lease keeps its watcher alive. Successful draft revisions publish
  // PLUGIN_DRAFTS_REBUILT; the pane's own query refetches otherwise.
  if (
    method === 'POST' &&
    /^\/api\/projects\/[^/]+\/plugin-draft\/lease\/?$/.test(path)
  )
    return [];
  // Room streams deliver message changes, typing and presence. These writes
  // leave Project metadata intact. Invalidating it per message can repeatedly
  // cancel the Project reads needed to keep the room mounted.
  if (
    method === 'POST' &&
    /^\/api\/projects\/[^/]+\/(?:room|channels\/[^/]+)\/(?:messages(?:\/[^/]+\/(?:edit|delete|reactions))?|typing|presence)\/?$/.test(
      path,
    )
  )
    return [];
  const keys: string[] = [];

  if (
    path.startsWith('/agents') &&
    !(method === 'POST' && /^\/agents\/[^/]+\/chat\/?$/.test(path))
  )
    keys.push('agents');
  if (path.startsWith('/integrations')) keys.push('integrations');
  if (path.includes('/skills')) keys.push('skills');
  if (path.includes('/providers')) keys.push('providers');
  if (path.includes('/scheduler') || path.includes('/jobs')) {
    keys.push('scheduler-jobs');
  }
  // An execution offer lives in AppConfig.contribution; the settings surface
  // (and any other reader of ['config']) must see the change.
  if (path.startsWith('/api/project-contributions/')) keys.push('config');
  if (method === 'PUT' && /^\/api\/feature-previews\/[^/]+\/?$/.test(path))
    keys.push('feature-previews');
  if (path.includes('/projects')) keys.push('projects');
  if (
    /^\/api\/tasks(?:\/from-work-item|\/[^/]+\/(?:work-chats|dispatch|children|parent|title|status))?\/?$/.test(
      path,
    ) ||
    /^\/api\/orchestration\/delegations\/?$/.test(path)
  )
    keys.push('tasks');
  if (path.includes('/knowledge')) keys.push('knowledge');
  if (path.startsWith('/api/registry/layouts/')) {
    // A layout override changes the availability of already-open Project
    // panes. Only removal can also uninstall the contributing plugin.
    keys.push('projects', 'registry');
    if (method !== 'DELETE') return keys;
  }
  if (path.includes('/registry')) keys.push('skills', 'integrations', 'agents');

  return [...new Set(keys)];
}
