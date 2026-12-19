import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { Hono } from 'hono';
import {
  WebSocketServer as NoServerWebSocketServer,
  type RawData,
  type WebSocket,
  type WebSocketServer,
} from 'ws';
import { parseDeviceSessionCookie } from '../../runtime/bootstrap/runtime-http.js';
import { startWebSocketListener } from '../../runtime/bootstrap/websocket-listener.js';
import {
  type ExternalSurfaceCapabilityRule,
  requiredExternalSurfaceCapability,
} from '../../security/pairing-route-scopes.js';
import {
  classifyRuntimePeer,
  normalizeSocketAddress,
  RuntimeAuthFailureLimiter,
  type RuntimePeerClass,
} from '../../security/runtime-request-security.js';
import {
  createCredentialFreeOriginVerifier,
  type StationOriginPolicy,
} from '../../security/station-browser-origins.js';
import {
  authenticatedWebSocketAck,
  decodeWebSocketAuthFrame,
  hasWebSocketCredentialQuery,
  WEBSOCKET_AUTH_CLOSE,
} from '../../security/websocket-auth.js';
import { voiceOps } from '../../telemetry/metrics.js';
import { VoiceSessionService } from '../../voice/voice-session.js';
import {
  getBody,
  param,
  validate,
  voiceSessionCreateSchema,
} from '../schemas/schemas.js';

export function createVoiceRoutes(voiceService: VoiceSessionService): Hono {
  const app = new Hono();

  app.post('/sessions', validate(voiceSessionCreateSchema), async (c) => {
    const body = getBody(c);
    const agentSlug = body?.agentSlug;
    const sessionId = crypto.randomUUID();
    voiceOps.add(1, { op: 'session.create' });
    return c.json({
      success: true,
      data: { sessionId, agentSlug: agentSlug ?? 'station-voice' },
    });
  });

  app.delete('/sessions/:id', async (c) => {
    await voiceService.destroySession(param(c, 'id'));
    voiceOps.add(1, { op: 'session.destroy' });
    return c.json({ success: true });
  });

  app.get('/status', (c) => {
    voiceOps.add(1, { op: 'status' });
    return c.json({
      success: true,
      data: { activeSessions: voiceService.getActiveCount() },
    });
  });
  app.get('/agent', (c) =>
    c.json({
      success: true,
      data: {
        slug: 'station-voice',
        activeSessions: voiceService.getActiveCount(),
      },
    }),
  );

  return app;
}

// Ports already bound in this process. The voice WS binds once at startup; a
// runtime re-init must NOT re-bind (it throws EADDRINUSE → uncaughtException →
// the whole server shuts down). Idempotent by port.
const boundVoiceWsPorts = new Set<number>();

const DEFAULT_AUTH_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_AUTH_FRAME_BYTES = 4_096;
const DEFAULT_MAX_AUTH_FAILURES = 3;
// Voice audio frames remain comfortably below this ceiling while a single
// unauthenticated socket cannot make `ws` buffer an unbounded message.
const DEFAULT_MAX_PAYLOAD_BYTES = 1024 * 1024;
const DEFAULT_MAX_UNAUTHENTICATED_CONNECTIONS = 64;
const DEFAULT_MAX_UNAUTHENTICATED_CONNECTIONS_PER_PEER = 8;
const AUTH_CAPACITY_CLOSE = [4429, 'authentication_capacity_exceeded'] as const;

export interface VoiceWebSocketAuthOptions {
  classifyPeer?: (address: string | undefined) => RuntimePeerClass;
  verifyCredential: (credential: string) => boolean | Promise<boolean>;
  /**
   * #2377 slice D: the person an authenticated credential resolves to, by
   * the same rules as an HTTP request (`credentialPrincipal`). That person
   * is the caller of the voice session's Station tools. A credential that
   * verifies but resolves to no one (an account-bound device or token) keeps
   * speech with no Station tools; only one that fails verification is
   * refused.
   */
  resolvePrincipal?: (credential: string) => string | undefined;
  /**
   * #2377 slice D: whether a candidate from the device session cookie is a
   * device credential this Station issued (the HTTP boundary's
   * `parseDeviceSessionCookie` recognizer). Set: a loopback upgrade carrying
   * the local UI's HttpOnly cookie authenticates with it, after the upgrade's
   * Origin check.
   */
  recognizesDeviceCredential?: (credential: string) => boolean;
  authTimeoutMs?: number;
  maxAuthFrameBytes?: number;
  maxAuthFailures?: number;
  maxPayloadBytes?: number;
  maxUnauthenticatedConnections?: number;
  maxUnauthenticatedConnectionsPerPeer?: number;
  /**
   * Station's browser-origin policy (`stationOriginPolicy`). A browser
   * upgrade, one that carries an origin, must carry an origin it admits, for a
   * peer of either class, including an off-host peer that holds a valid
   * credential; omitting it refuses every browser upgrade. An address the
   * operator added, or added and removed, is not admitted.
   */
  browserOrigins?: Pick<StationOriginPolicy, 'admits'>;
  now?: () => number;
  audit?: (record: {
    event: 'station.auth.failure' | 'station.auth.rate_limited';
    outcome: 'denied';
    reason: string;
    peerClass: RuntimePeerClass;
    transport: 'websocket';
    timestamp: number;
  }) => void;
  limiter?: Pick<
    RuntimeAuthFailureLimiter,
    'retryAfterSeconds' | 'recordFailure' | 'clear'
  >;
  /** Test seam; production uses the central external-surface table. */
  resolveCapability?: (
    path: string,
  ) => ExternalSurfaceCapabilityRule | undefined;
}

type VoiceFailureLimiter = NonNullable<VoiceWebSocketAuthOptions['limiter']>;

function auditVoiceFailure(
  auth: VoiceWebSocketAuthOptions,
  peerClass: RuntimePeerClass,
  reason: string,
  rateLimited = false,
): void {
  auth.audit?.({
    event: rateLimited ? 'station.auth.rate_limited' : 'station.auth.failure',
    outcome: 'denied',
    reason,
    peerClass,
    transport: 'websocket',
    timestamp: auth.now?.() ?? Date.now(),
  });
}

class UnauthenticatedVoiceConnections {
  readonly #byPeer = new Map<string, number>();
  #total = 0;

  constructor(
    readonly maxTotal: number,
    readonly maxPerPeer: number,
  ) {}

  reserve(peer: string): (() => void) | undefined {
    const peerCount = this.#byPeer.get(peer) ?? 0;
    if (this.#total >= this.maxTotal || peerCount >= this.maxPerPeer) {
      return undefined;
    }
    this.#total += 1;
    this.#byPeer.set(peer, peerCount + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#total -= 1;
      const remaining = (this.#byPeer.get(peer) ?? 1) - 1;
      if (remaining > 0) this.#byPeer.set(peer, remaining);
      else this.#byPeer.delete(peer);
    };
  }
}

/**
 * #2377 slice D: a loopback client that holds a credential asks to present
 * it with this query flag (never the credential itself in the URL). Without
 * it, a loopback connection stays credential-free: speech only, no Station
 * tools.
 */
const VOICE_AUTHENTICATE_QUERY = 'authenticate';

function acceptVoiceSession(
  ws: WebSocket,
  url: URL,
  voiceService: VoiceSessionService,
  principalId?: string,
): void {
  const agentSlug = url.searchParams.get('agent') ?? undefined;
  voiceService.createSession(ws, {
    ...(agentSlug ? { agentSlug } : {}),
    ...(principalId ? { principalId } : {}),
  });
}

function authenticateRemoteVoiceSession(
  ws: WebSocket,
  url: URL,
  limiterKey: string,
  voiceService: VoiceSessionService,
  auth: VoiceWebSocketAuthOptions,
  limiter: VoiceFailureLimiter,
  releaseAdmission: () => void,
  peerClass: RuntimePeerClass,
): void {
  let failures = 0;
  let receivedFrames = 0;
  let settled = false;
  const closeBeforeAuthentication = (code: number, reason: string): void => {
    if (settled) return;
    settled = true;
    releaseAdmission();
    ws.close(code, reason);
  };
  const timeout = setTimeout(
    () => {
      auditVoiceFailure(auth, peerClass, 'authentication_timeout');
      limiter.recordFailure(limiterKey);
      closeBeforeAuthentication(...WEBSOCKET_AUTH_CLOSE.timeout);
    },
    Math.max(1, auth.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS),
  );
  const clearAuthTimeout = () => clearTimeout(timeout);
  ws.once('close', () => {
    settled = true;
    clearAuthTimeout();
    releaseAdmission();
  });
  ws.once('error', () => {
    settled = true;
    clearAuthTimeout();
    releaseAdmission();
  });

  const onAuthMessage = async (raw: RawData) => {
    if (settled) return;
    receivedFrames += 1;
    if (receivedFrames > (auth.maxAuthFailures ?? DEFAULT_MAX_AUTH_FAILURES)) {
      auditVoiceFailure(auth, peerClass, 'too_many_authentication_frames');
      limiter.recordFailure(limiterKey);
      closeBeforeAuthentication(...WEBSOCKET_AUTH_CLOSE.required);
      return;
    }
    const decoded = decodeWebSocketAuthFrame(
      raw,
      auth.maxAuthFrameBytes ?? DEFAULT_MAX_AUTH_FRAME_BYTES,
    );
    if (!decoded.ok && decoded.reason === 'frame_too_large') {
      auditVoiceFailure(auth, peerClass, 'authentication_frame_too_large');
      limiter.recordFailure(limiterKey);
      closeBeforeAuthentication(...WEBSOCKET_AUTH_CLOSE.frameTooLarge);
      return;
    }

    if (limiter.retryAfterSeconds(limiterKey) !== undefined) {
      auditVoiceFailure(auth, peerClass, 'too_many_failures', true);
      closeBeforeAuthentication(...WEBSOCKET_AUTH_CLOSE.rateLimited);
      return;
    }

    const valid =
      decoded.ok && (await auth.verifyCredential(decoded.credential));
    if (settled) return;
    if (!valid) {
      auditVoiceFailure(auth, peerClass, 'invalid_credential');
      failures += 1;
      limiter.recordFailure(limiterKey);
      if (failures >= (auth.maxAuthFailures ?? DEFAULT_MAX_AUTH_FAILURES)) {
        closeBeforeAuthentication(...WEBSOCKET_AUTH_CLOSE.required);
      }
      return;
    }

    // #2377 slice D: the person this credential is, as an HTTP request with
    // it would resolve. A verified credential that names no one keeps
    // speech, with no Station tools.
    const principalId =
      decoded.ok && auth.resolvePrincipal
        ? auth.resolvePrincipal(decoded.credential)
        : undefined;
    settled = true;
    clearAuthTimeout();
    ws.off('message', onAuthMessage);
    releaseAdmission();
    limiter.clear(limiterKey);
    ws.send(authenticatedWebSocketAck());
    acceptVoiceSession(ws, url, voiceService, principalId);
  };
  ws.on('message', onAuthMessage);
}

/**
 * Voice over the pinned local listener (#6019): the Station app's native
 * shell opens this socket over TLS pinned to the Station's identity key and
 * relays it to the webview. The session is credential-free, with speech and
 * no Station tools, as a desktop app's loopback voice session is on the
 * dedicated port. The listener has already refused forwarding headers and
 * runs this inside its request scope.
 */
export function pinnedVoiceUpgrade(
  voiceService: VoiceSessionService,
  maxPayloadBytes = DEFAULT_MAX_PAYLOAD_BYTES,
): (request: IncomingMessage, socket: Duplex, head: Buffer) => void {
  const wss = new NoServerWebSocketServer({
    noServer: true,
    maxPayload: Math.max(1, maxPayloadBytes),
    perMessageDeflate: false,
  });
  return (request, socket, head) => {
    const url = new URL(request.url ?? '/', 'https://127.0.0.1');
    if (hasWebSocketCredentialQuery(url)) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) =>
      acceptVoiceSession(ws, url, voiceService),
    );
  };
}

export function attachVoiceWebSocket(
  port: number,
  voiceService: VoiceSessionService,
  host?: string,
  auth?: VoiceWebSocketAuthOptions,
): WebSocketServer | null {
  if (boundVoiceWsPorts.has(port)) {
    return null;
  }
  const wss = startWebSocketListener(
    'voice',
    { port, host },
    {
      maxPayload: Math.max(
        1,
        auth?.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES,
      ),
      verifyClient: createCredentialFreeOriginVerifier({
        origins: auth?.browserOrigins,
        classifyPeer: auth?.classifyPeer,
        onRejected: (peerClass) => {
          if (auth) auditVoiceFailure(auth, peerClass, 'origin_forbidden');
        },
      }),
    },
  );
  const unauthenticatedConnections = new UnauthenticatedVoiceConnections(
    Math.max(
      1,
      auth?.maxUnauthenticatedConnections ??
        DEFAULT_MAX_UNAUTHENTICATED_CONNECTIONS,
    ),
    Math.max(
      1,
      auth?.maxUnauthenticatedConnectionsPerPeer ??
        DEFAULT_MAX_UNAUTHENTICATED_CONNECTIONS_PER_PEER,
    ),
  );
  // Brute-force state is listener-scoped so reconnecting cannot reset the
  // bounded failure window. An injected limiter can share policy with sibling
  // listeners when their peer-key semantics are identical.
  const failureLimiter = auth?.limiter ?? new RuntimeAuthFailureLimiter();
  boundVoiceWsPorts.add(port);
  wss.once('close', () => boundVoiceWsPorts.delete(port));

  /**
   * #2377 slice D: a loopback upgrade only (never a remote one): only there
   * has `verifyClient` already held a browser-shaped upgrade to an allowed
   * Station Origin, which is what stops another site's page from riding the
   * browser's ambient cookie into a voice session. A cookie that fails
   * verification is not used (the session is credential-free).
   */
  const acceptLoopbackCookieSession = async (
    ws: WebSocket,
    url: URL,
    cookie: string | undefined,
    loopbackAuth: VoiceWebSocketAuthOptions,
    limiterKey: string,
    peerClass: RuntimePeerClass,
  ): Promise<void> => {
    const credential = loopbackAuth.recognizesDeviceCredential
      ? parseDeviceSessionCookie(
          cookie,
          loopbackAuth.recognizesDeviceCredential,
        )
      : undefined;
    // A peer over its failure budget is refused before any verification,
    // exactly as an auth frame is: a cookie is a credential guess too.
    if (
      credential &&
      failureLimiter.retryAfterSeconds(limiterKey) !== undefined
    ) {
      auditVoiceFailure(loopbackAuth, peerClass, 'too_many_failures', true);
      ws.close(...WEBSOCKET_AUTH_CLOSE.rateLimited);
      return;
    }
    let verified = false;
    try {
      verified =
        !!credential && (await loopbackAuth.verifyCredential(credential));
    } catch {
      verified = false;
    }
    // A cookie that fails verification counts and is audited exactly as a
    // failed auth frame is, then the session falls back to speech only.
    if (credential && !verified) {
      auditVoiceFailure(loopbackAuth, peerClass, 'invalid_credential');
      failureLimiter.recordFailure(limiterKey);
    }
    // A verified cookie clears the peer's failures, as a verified auth frame
    // does.
    if (credential && verified) failureLimiter.clear(limiterKey);
    const principalId =
      credential && verified
        ? loopbackAuth.resolvePrincipal?.(credential)
        : undefined;
    if (ws.readyState !== ws.OPEN) return;
    acceptVoiceSession(ws, url, voiceService, principalId);
  };

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url ?? '/', `http://localhost:${port}`);
    const capability = auth?.resolveCapability
      ? auth.resolveCapability(url.pathname)
      : requiredExternalSurfaceCapability('voice-ws', 'CONNECT', url.pathname);
    if (capability?.capability === 'public' && url.search === '') {
      ws.close(1000, 'healthy');
      return;
    }
    const address = req.socket.remoteAddress;
    const limiterKey = normalizeSocketAddress(address) ?? '<absent>';
    const peerClass =
      auth?.classifyPeer?.(address) ?? classifyRuntimePeer(address).peerClass;
    if (capability?.capability !== 'pairing-scope' || url.pathname !== '/') {
      failureLimiter.recordFailure(limiterKey);
      if (auth) auditVoiceFailure(auth, peerClass, 'unexpected_path');
      ws.close(4404, 'unexpected_path');
      return;
    }
    if (hasWebSocketCredentialQuery(url)) {
      failureLimiter.recordFailure(limiterKey);
      if (auth) {
        auditVoiceFailure(auth, peerClass, 'query_credential_rejected');
      }
      ws.close(...WEBSOCKET_AUTH_CLOSE.queryCredential);
      return;
    }

    // A loopback client that asks to authenticate goes through the same
    // handshake as a remote client, so its person can be its tools' caller.
    // Otherwise a loopback upgrade carrying the local UI's device session
    // cookie (HttpOnly, so the page cannot present it itself) authenticates
    // with it; one with neither keeps speech with no Station tools.
    if (
      !auth ||
      (peerClass === 'loopback' &&
        url.searchParams.get(VOICE_AUTHENTICATE_QUERY) !== '1')
    ) {
      if (auth && peerClass === 'loopback')
        void acceptLoopbackCookieSession(
          ws,
          url,
          req.headers.cookie,
          auth,
          limiterKey,
          peerClass,
        );
      else acceptVoiceSession(ws, url, voiceService);
      return;
    }
    const releaseAdmission = unauthenticatedConnections.reserve(limiterKey);
    if (!releaseAdmission) {
      auditVoiceFailure(
        auth,
        peerClass,
        'authentication_capacity_exceeded',
        true,
      );
      ws.close(...AUTH_CAPACITY_CLOSE);
      return;
    }
    authenticateRemoteVoiceSession(
      ws,
      url,
      limiterKey,
      voiceService,
      auth,
      failureLimiter,
      releaseAdmission,
      peerClass,
    );
  });
  return wss;
}
