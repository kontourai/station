/**
 * Shared, React-free HTTP request helpers for the `@kontourai/station-sdk/client`
 * entry point (#167).
 *
 * Every fetcher under `packages/sdk/src/client/**` takes `apiBase` as an
 * explicit plain-string parameter (never the module-level `_apiBase`/
 * `_setApiBase` singleton from `../api`, which assumes a mounted
 * `SDKProvider`) plus an optional `headers` bag, so the same fetcher can be
 * called from a mounted React app (via a thin SDK-hook wrapper that resolves
 * `apiBase` itself), a CLI process (`resolveApiBase(parsed)` per invocation),
 * or a long-lived `station-control` MCP server process (`resolveControlApiBase()`
 * computed once at startup) — each caller decides its own `apiBase` and
 * `headers`, but there is exactly one HTTP-call implementation per operation.
 *
 * Nothing in this file (or anywhere under `client/**`) may import `react`,
 * `react-dom`, `@tanstack/react-query`, a `.tsx` file, a `.css` file, or
 * reach back into `../hooks*`, `../providers`, `../components/*`, or
 * `../layout/*` — enforced by
 * `packages/sdk/src/__tests__/client-entry-portability.test.ts`.
 */

import {
  ACCOUNT_AUTHENTICATION_FAILURE_HEADER,
  WRITTEN_FOR_HEADER,
  WRITTEN_FOR_SOMEBODY_ELSE_CODE,
} from '@kontourai/station-contracts/application-session';
import {
  AUTH_RATE_LIMITED_ERROR_CODE,
  type ConnectionRetryClassification,
  isTerminalConnectionStatus,
  plannedReconnectDelayMs,
  SSE_PLANNED_RECONNECT_EVENT,
} from '@kontourai/station-contracts/http';
import {
  envelopeCode,
  envelopeError,
  envelopeSentence,
  StationHttpError,
} from './api-error-message';
import { boundResponse } from './bounded-response.js';
import { withClientOriginHeaders } from './client-origin.js';
import { withClientProtocolHeader } from './client-protocol.js';
import {
  rethrowDeadline,
  SAFE_HTTP_METHODS,
  StationRequestTimeoutError,
  unlessDeadline,
} from './request-deadline';
import {
  getSseRelease,
  StationStreamReleasedError,
  subscribeSseRelease,
} from './sse-release';
import {
  forgetStationOrigin,
  hasStationEnvelopeMarker,
  observeStationResponse,
} from './station-envelope';

// Defined beside the envelope rule that builds it (#2708), so the rule and
// the error need no import cycle; every existing `./http` import still works.
export { StationHttpError };

export interface ClientRequestOptions {
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /**
   * Opaque host authority snapshot for a protected request. It partitions
   * query caches and must agree with the credential resolver that dispatches
   * this one request; it never contains a credential or credential-derived
   * secret.
   */
  requestScope?: ApiRequestScope;
  /**
   * Declares that this operation does not change server state even though it
   * uses a write-shaped method — a POST that carries a query in its body
   * rather than a change. Set it on the fetcher that knows what the operation
   * is; nothing else can derive it (see `SAFE_HTTP_METHODS`).
   *
   * The one thing it currently decides is `StationRequestTimeoutError.mutation`,
   * and through it whether a reporter may tell the user their state might have
   * changed. Saying "the request was a write and may still have been applied"
   * about a search is a fabricated state change, so the claim has to be earned
   * by the operation rather than inferred from the verb.
   */
  readOnly?: boolean;
  /**
   * Lets a write already sent outlive the page, for one that must go out while
   * the page is closing. A native or relay transport may not honour it.
   */
  keepalive?: boolean;
  /** Credential used only for explicit protected Station requests. */
  credential?: string;
  /** Origin the credential belongs to. Credentials are never sent elsewhere. */
  credentialOrigin?: string;
  authentication?: 'required' | 'omit';
  /** Require a matching bearer credential or current authenticated host transport. */
  requireCredential?: boolean;
  /** Identity probes must not follow a response to another listener. */
  redirect?: 'error';
  /** Optional byte ceiling for a JSON response body. */
  maxResponseBytes?: number;
  /**
   * Per-call request deadline in milliseconds. `null` (or `0`) opts the call
   * out of the host-configured default — use it for streams and long polls
   * whose response body is deliberately open-ended.
   */
  timeoutMs?: number | null;
  /** Header/body inactivity bound with a five-minute total cap for JSON GETs. */
  progressTimeoutMs?: number;
}

/** Public, non-secret identity of the host authority a request is bound to. */
export interface ApiRequestScope {
  apiBase: string;
  authorityKey: string;
}

/** Explicit selected-route policy for browser features that cannot use the SDK transport. */
export interface ClientRawEgressPolicy {
  kind: 'direct' | 'broker';
  apiBase: string;
  connectionId: string;
  activationEpoch: string;
  authorityKey?: string;
  isCurrent: () => boolean;
}

export type ClientRawEgressPolicyResolver = (
  selector?: ClientRequestSelector,
) => ClientRawEgressPolicy | undefined;

let rawEgressPolicyResolver: ClientRawEgressPolicyResolver | undefined;

/** Install the host's live selected-route egress policy. */
export function setClientRawEgressPolicyResolver(
  resolver?: ClientRawEgressPolicyResolver,
): void {
  rawEgressPolicyResolver = resolver;
}

/** Read the current explicit route policy without inspecting transport presence. */
export function getClientRawEgressPolicy(
  selector?: ClientRequestSelector,
): ClientRawEgressPolicy | undefined {
  return rawEgressPolicyResolver?.(selector);
}

export type ClientRawEgressChannel = 'attachment upload' | 'terminal' | 'voice';

/** Raised before content can leave through a browser API outside SDK transport. */
export class StationRawEgressUnavailableError extends Error {
  constructor(channel: ClientRawEgressChannel) {
    super(
      `Browser broker routes do not support direct ${channel} connections yet. Select a direct Station connection to use this feature.`,
    );
    this.name = 'StationRawEgressUnavailableError';
  }
}

/** Fail before raw browser dispatch when the selected Station is a broker route. */
export function assertClientRawEgressAllowed(
  apiBase: string,
  channel: ClientRawEgressChannel,
  expected?: string | ApiRequestScope,
): void {
  const policy = getClientRawEgressPolicy({
    url: apiBase,
    ...(typeof expected === 'object' ? { requestScope: { ...expected } } : {}),
  });
  if (!policy) return;
  if (!policy.isCurrent()) throw new StationRequestAuthorityError();
  if (policy.kind === 'broker' && sameOrigin(apiBase, policy.apiBase)) {
    throw new StationRawEgressUnavailableError(channel);
  }
  if (typeof expected === 'string' && policy.connectionId !== expected) {
    throw new StationRequestAuthorityError();
  }
  if (
    expected &&
    typeof expected === 'object' &&
    (policy.apiBase !== expected.apiBase ||
      (policy.authorityKey !== undefined &&
        policy.authorityKey !== expected.authorityKey))
  )
    throw new StationRequestAuthorityError();
}

export function isApiRequestScope(
  value: ApiRequestScope | undefined,
): value is ApiRequestScope {
  return Boolean(
    value &&
      value.apiBase.trim().length > 0 &&
      value.authorityKey.trim().length > 0,
  );
}

/**
 * The deadline a host process should configure when it wants one. Exported as
 * a constant rather than applied implicitly: this module is shared by the
 * browser UI (where an in-flight upload or a plugin install legitimately runs
 * past any fixed deadline and the user can see and cancel it) and by headless
 * callers like the CLI (where an unbounded `fetch` is an invisible hang with
 * no output at all). The default is therefore *off* until a host calls
 * `setClientRequestTimeout` — `packages/cli` does so at startup, so browser
 * request behavior is byte-for-byte unchanged by this addition.
 */
export const DEFAULT_CLIENT_REQUEST_TIMEOUT_MS = 30_000;

let clientRequestTimeoutMs: number | undefined;

function normalizeTimeout(ms: number | null | undefined): number | undefined {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
    return undefined;
  }
  return ms;
}

/**
 * Configure the default request deadline for every `client/**` fetcher in this
 * process. Pass `undefined`/`null`/`0` to disable it again (the initial state).
 */
export function setClientRequestTimeout(ms?: number | null): void {
  clientRequestTimeoutMs = normalizeTimeout(ms);
}

/** The currently configured default deadline, or `undefined` when disabled. */
export function getClientRequestTimeout(): number | undefined {
  return clientRequestTimeoutMs;
}

/**
 * Resolves the deadline for one call. Precedence: an explicit `timeoutMs`
 * wins; otherwise a caller-supplied `signal` means the caller owns cancellation
 * (SSE readers, chat streams, long polls) and no deadline is imposed; otherwise
 * the host-configured default applies.
 */
function resolveTimeoutMs(opts?: ClientRequestOptions): number | undefined {
  if (opts && opts.timeoutMs !== undefined) {
    return normalizeTimeout(opts.timeoutMs);
  }
  if (opts?.signal) return undefined;
  return clientRequestTimeoutMs;
}

/** Native abort ordering where available, with an iOS 16.4 fallback. */
export function composeRequestSignals(
  deadline: AbortSignal,
  ...callers: Array<AbortSignal | null | undefined>
): { signal: AbortSignal; cleanup: () => void } {
  const signals = [
    ...new Set(callers.filter((signal): signal is AbortSignal => !!signal)),
  ];
  if (signals.length === 0) return { signal: deadline, cleanup() {} };
  signals.push(deadline);
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any(signals), cleanup() {} };
  }
  const controller = new AbortController();
  const listeners = new Map<AbortSignal, () => void>();
  const cleanup = () => {
    for (const [signal, listener] of listeners) {
      signal.removeEventListener('abort', listener);
    }
    listeners.clear();
  };
  for (const signal of signals) {
    const abort = () => {
      // Reentrant listeners may have aborted several inputs before we run.
      // Prefer the first aborted input in composition order; ordinary listeners
      // cannot recover chronological abort order when multiple inputs aborted.
      const aborted = signals.find((input) => input.aborted) ?? signal;
      controller.abort(aborted.reason);
      cleanup();
    };
    if (signal.aborted) {
      abort();
      break;
    }
    listeners.set(signal, abort);
    signal.addEventListener('abort', abort, { once: true });
  }
  return { signal: controller.signal, cleanup };
}

/**
 * Issues `fetch` with a deadline, translating the resulting abort into a
 * `StationRequestTimeoutError` so callers can tell "the server never answered"
 * apart from "the caller cancelled" and from a transport failure.
 */
async function fetchWithDeadline(
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined,
  timeoutMs: number,
  url: string,
  opts?: { request?: ClientAuthenticatedTransport; readOnly?: boolean },
): Promise<Response> {
  const request = opts?.request ?? fetch;
  const deadline = AbortSignal.timeout(timeoutMs);
  const { signal, cleanup } = composeRequestSignals(
    deadline,
    input instanceof Request ? input.signal : undefined,
    init?.signal,
  );
  // `fetch` defaults an init without a method to GET, so reading GET here is a
  // derivation of what was actually sent, not a stand-in for an unknown.
  const method =
    init?.method ?? (input instanceof Request ? input.method : 'GET');
  const timedOut = () =>
    new StationRequestTimeoutError(url, timeoutMs, {
      method,
      ...(opts?.readOnly !== undefined ? { readOnly: opts.readOnly } : {}),
    });
  let response: Response;
  try {
    signal.throwIfAborted();
    response = await request(input, { ...(init ?? {}), signal });
  } catch (error) {
    cleanup();
    if (deadline.aborted && signal.reason === deadline.reason) throw timedOut();
    throw error;
  }
  const abortReason = () =>
    deadline.aborted && signal.reason === deadline.reason
      ? timedOut()
      : signal.reason;
  return deadlineBoundBody(
    abortBoundBody(response, signal, cleanup, () => {}, abortReason),
    signal,
    abortReason,
  );
}

// Over seven times the observed ~41s healthy slow-tailnet read, while bounding
// queue occupancy even when a broken connection keeps trickling bytes.
const PROGRESS_REQUEST_TOTAL_TIMEOUT_MS = 5 * 60_000;

/** Opt-in header and body-idle bounds, with a five-minute total ceiling. */
async function fetchWithProgressTimeout(
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined,
  timeoutMs: number,
  url: string,
  request: ClientAuthenticatedTransport,
  readOnly?: boolean,
): Promise<Response> {
  const deadline = new AbortController();
  const { signal, cleanup: cleanupSignals } = composeRequestSignals(
    deadline.signal,
    input instanceof Request ? input.signal : undefined,
    init?.signal,
  );
  const method =
    init?.method ?? (input instanceof Request ? input.method : 'GET');
  const timedOut = (durationMs = timeoutMs) =>
    new StationRequestTimeoutError(url, durationMs, { method, readOnly });
  const totalTimer = setTimeout(
    () => deadline.abort(timedOut(PROGRESS_REQUEST_TOTAL_TIMEOUT_MS)),
    PROGRESS_REQUEST_TOTAL_TIMEOUT_MS,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reset = () => {
    clearTimeout(timer);
    timer = setTimeout(() => deadline.abort(timedOut()), timeoutMs);
  };
  const clearTimers = () => {
    clearTimeout(timer);
    clearTimeout(totalTimer);
    cleanupSignals();
  };
  reset();
  let onAbort: () => void = () => {};
  let response: Response;
  try {
    signal.throwIfAborted();
    response = await Promise.race([
      request(input, { ...init, signal }),
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      }),
    ]);
  } catch (error) {
    clearTimers();
    throw error;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  reset();
  return abortBoundBody(response, signal, clearTimers, reset);
}

/** Keep cancellation and composition alive until the response body settles. */
function abortBoundBody(
  response: Response,
  signal: AbortSignal,
  finish: () => void,
  touch: () => void,
  abortReason: () => unknown = () => signal.reason,
): Response {
  if (!response.body) {
    finish();
    return response;
  }
  const reader = response.body.getReader();
  let onAbort: () => void = () => {};
  const cleanup = () => {
    finish();
    signal.removeEventListener('abort', onAbort);
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      onAbort = () => {
        cleanup();
        controller.error(abortReason());
        // Native transports may leave cancellation pending; settlement must not wait for it.
        void reader.cancel(abortReason()).catch(() => {});
      };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    },
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (signal.aborted) return;
        if (chunk.done) {
          cleanup();
          controller.close();
          reader.releaseLock();
        } else {
          if (chunk.value.byteLength > 0) touch();
          controller.enqueue(chunk.value);
        }
      } catch (error) {
        if (signal.aborted) return;
        cleanup();
        controller.error(error);
        void reader.cancel(error).catch(() => {});
      }
    },
    cancel(reason) {
      cleanup();
      void reader.cancel(reason).catch(() => {});
    },
  });
  const bounded = new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
  return new Proxy(bounded, {
    get(target, property) {
      if (
        BODY_READERS.has(property) &&
        typeof Reflect.get(response, property, response) !== 'function'
      )
        return undefined;
      if (
        property === 'url' ||
        property === 'redirected' ||
        property === 'type'
      )
        return response[property];
      const value = Reflect.get(target, property, target);
      if (property === 'constructor') return value;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

const BODY_READERS = new Set<PropertyKey>([
  'json',
  'text',
  'arrayBuffer',
  'blob',
  'formData',
  'bytes',
]);

/**
 * The deadline also governs the body readers (`json`, `text`, `arrayBuffer`,
 * `blob`, `formData`, `bytes`) in addition to the stream wrapper above.
 * The composed signal aborts a body read still in progress when it fires. The reader also races that deadline so a transport that leaves
 * its body pending cannot strand the caller. A deadline raises the same
 * `StationRequestTimeoutError` (with the same `mutation` fact) as a deadline
 * missed before the headers, so a caller can tell "the server answered 200
 * and then stalled" (a write may have been applied) from a malformed body.
 * Any other body failure is rethrown unchanged.
 *
 * Only readers the runtime's `Response` actually has are wrapped (a runtime
 * without `bytes` still reports it absent), and non-reader members are
 * passed through as they are: methods are bound to the real response so its
 * internal slots resolve, but `constructor` is not, so
 * `response.constructor === Response` still holds.
 */
function deadlineBoundBody(
  response: Response,
  signal: AbortSignal,
  abortReason: () => unknown,
): Response {
  return new Proxy(response, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (BODY_READERS.has(property) && typeof value === 'function') {
        const read = value as () => Promise<unknown>;
        return async () => {
          let onDeadline: (() => void) | undefined;
          try {
            if (signal.aborted) throw abortReason();
            return await Promise.race([
              read.call(target),
              new Promise<never>((_resolve, reject) => {
                onDeadline = () => reject(abortReason());
                signal.addEventListener('abort', onDeadline, { once: true });
              }),
            ]);
          } catch (error) {
            if (signal.aborted) throw abortReason();
            throw error;
          } finally {
            if (onDeadline) signal.removeEventListener('abort', onDeadline);
          }
        };
      }
      if (property === 'clone' && typeof value === 'function')
        return () => deadlineBoundBody(target.clone(), signal, abortReason);
      if (property === 'constructor') return value;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as Response;
}

export type ClientAuthenticatedRequestInit = RequestInit & {
  /**
   * Native transports may await lazy host setup after the SDK's pre-dispatch
   * check. Call this immediately before their actual dispatch (and after any
   * host-owned body serialization) to preserve the captured authority.
   */
  authorityGuard?: () => void;
};

export type ClientAuthenticatedTransport = (
  input: Parameters<typeof fetch>[0],
  init?: ClientAuthenticatedRequestInit,
) => Promise<Response>;

export type ClientCredential = {
  credential?: string;
  origin: string;
  /**
   * Host-owned authenticated transport for native shells. The renderer gives
   * it a request but never receives or supplies the selected bearer value.
   */
  transport?: ClientAuthenticatedTransport;
  /**
   * The public identity of this resolver settlement. Scoped calls compare it
   * with their captured request scope before dispatch and after every owned
   * response-body read, so an ambient connection switch cannot rebind a
   * retained query to a different bearer on the same host.
   */
  requestAuthority?: ApiRequestScope & { isCurrent: () => boolean };
  /**
   * Optional host-owned transport binding lifetime. Unlike requestAuthority,
   * this does not couple a response to credential generation: native hosts may
   * legitimately recover that generation from the response itself.
   */
  transportBindingIsCurrent?: () => boolean;
  /**
   * Records that this Station rejected the credential. May return the state
   * transition it starts: the fetchers below AWAIT it before resolving the
   * response, so a caller that reads the store straight after a 401 sees the
   * state that 401 caused rather than the one it replaced. A host whose store
   * is synchronous returns nothing and nothing changes.
   */
  onUnauthorized?: () => void | Promise<void>;
  /**
   * Records that this Station refused the credential without judging it: the
   * address has too many failed attempts (429 `authentication_rate_limited`).
   * Only a request whose credential was not accepted can get that answer, so
   * access is in doubt until another read settles it. Also called when it
   * refused a write because somebody else is signed in now (`writtenFor`).
   * Never called for an ordinary rate limit, an outage or a public request.
   */
  onAccessUnsettled?: () => void;
  /**
   * Records that this Station refused the account session: a 401, or a 429 it
   * marks as the account's. That does not revoke or erase the independently
   * approved Device credential.
   */
  onAccountUnauthorized?: () => void | Promise<void>;
  /**
   * Records that this Station accepted an authenticated request, and names the
   * URL it was accepted on. Requires a direct, Station-marked JSON success.
   * The URL matters to the recipient: a connection
   * keeps its identity across a rebind, so "this connection was reachable" and
   * "THIS ADDRESS accepted us" are different facts.
   */
  onAuthenticated?: (url: string) => void | Promise<void>;
  /**
   * The person this Station last confirmed to the host, which every write then
   * names. The Station refuses it once somebody else is signed in.
   */
  writtenFor?: string;
  /** Fail closed for mutations while a remote environment is stale. */
  mutationAllowed?: () => boolean;
};

/** A scoped request cannot be safely attributed to the active authority. */
export class StationRequestAuthorityError extends Error {
  constructor() {
    super('The requested Station authority is no longer available');
    this.name = 'StationRequestAuthorityError';
  }
}

/**
 * A request that would be sent with one credential and reported against
 * another (#3601).
 *
 * A credential resolver is installed, so this request's credential is attached
 * by the SDK and its outcome is reported back to the connection that owns it —
 * `reportUnauthorized` deletes that credential on a 401, `reportAuthenticated`
 * retires the evidence of a rejection on a 2xx. Neither reporter can see a
 * header the caller wrote, so a raw `Authorization` would make both statements
 * about a credential that was never sent. No production caller does this; the
 * published options permitted it, and this closes them rather than picking an
 * attribution nothing derives.
 */
export class StationCredentialConflictError extends Error {
  /** The request URL that carried the conflicting header. */
  readonly url: string;

  constructor(url: string) {
    super(
      'A Station credential resolver is installed for this origin, so this ' +
        "request's credential is attached and its outcome is reported by the " +
        'SDK. Remove the `Authorization` header and pass `credential` with ' +
        '`credentialOrigin` to send a different credential, or ' +
        "`authentication: 'omit'` for a deliberately public request.",
    );
    this.name = 'StationCredentialConflictError';
    this.url = url;
  }
}

export class StationReadOnlyError extends Error {
  constructor() {
    super(
      'Station is reconnecting. Changes are disabled until the connection is verified.',
    );
    this.name = 'StationReadOnlyError';
  }
}

/**
 * An SSE attempt abandoned because its body delivered nothing for
 * `stallTimeoutMs` (station#2301). Classified transient: the stream reconnects
 * with its cursor, exactly as for a dropped connection.
 */
export class StationSseStallError extends Error {
  readonly stallTimeoutMs: number;

  constructor(stallTimeoutMs: number) {
    super(`SSE stream delivered nothing for ${stallTimeoutMs}ms`);
    this.name = 'StationSseStallError';
    this.stallTimeoutMs = stallTimeoutMs;
  }
}

/**
 * The sentence a user reads for a Station response envelope. A thin wrapper
 * over `envelopeSentence` (`api-error-message.ts`), the shown form of the one
 * rule every client shares (#2708): the server's validation reasons when
 * there are any, else a string `error`, an object `error`'s `message` then
 * `code`, the top-level `message`, and only then `fallback`. The object shape is the runtime's own auth refusal
 * (`{"error":{"code":"authentication_required"}}`), which would otherwise
 * render as `[object Object]` (station#4-HOME-006).
 */
export function envelopeErrorMessage(body: unknown, fallback: string): string {
  return envelopeSentence(body, fallback);
}

/**
 * The envelope's machine `code` — top-level, else the object `error`'s own —
 * or `undefined` when the body carried none: an old server, a proxy HTML
 * page, or a non-JSON body. Only an explicit non-empty string counts: absence
 * is the unverified signal, never a default. Wraps `envelopeCode`.
 */
export function envelopeErrorCode(body: unknown): string | undefined {
  return envelopeCode(body);
}

/**
 * Reads a JSON body without letting a non-JSON one (a proxy's HTML error page,
 * an empty 204) turn into a parse exception that hides the status the caller
 * needs to branch on.
 */
export async function readJsonBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    rethrowDeadline(error);
    return undefined;
  }
}

/**
 * The `data` of a `{success, data}` answer. A refusal whose body is not JSON
 * keeps its status, and an unreadable or empty 2xx is refused the same way,
 * with `fallback` as its message.
 */
export async function readEnvelopeData<T>(
  response: Response,
  fallback: string,
): Promise<T> {
  const body = (await readJsonBody(response)) as
    | { success?: boolean; data?: T }
    | undefined;
  if (!response.ok || !body?.success || body.data === undefined)
    throw envelopeError(response, body, fallback);
  return body.data;
}

export interface ClientRequestSelector {
  url: string;
  requestScope?: ApiRequestScope;
}

export type ClientCredentialResolver = (
  selector?: ClientRequestSelector,
) => ClientCredential | undefined | Promise<ClientCredential | undefined>;

let credentialResolver: ClientCredentialResolver | undefined;

/** Configure the active Station credential without patching global fetch. */
export function setClientCredentialResolver(
  resolver?: ClientCredentialResolver,
): void {
  credentialResolver = resolver;
}

function sameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

function urlIsWithinApiBase(url: string, apiBase: string): boolean {
  try {
    const requestUrl = new URL(url);
    const baseUrl = new URL(apiBase);
    if (requestUrl.origin !== baseUrl.origin) return false;
    const basePath = baseUrl.pathname.endsWith('/')
      ? baseUrl.pathname
      : `${baseUrl.pathname}/`;
    return (
      requestUrl.pathname === baseUrl.pathname ||
      requestUrl.pathname.startsWith(basePath)
    );
  } catch {
    return false;
  }
}

/** Snapshot mutable caller options before any credential-resolver await. */
function snapshotRequestOptions(
  opts: ClientRequestOptions | undefined,
): ClientRequestOptions | undefined {
  if (!opts?.requestScope) return opts;
  return {
    ...opts,
    requestScope: {
      apiBase: opts.requestScope.apiBase,
      authorityKey: opts.requestScope.authorityKey,
    },
  };
}

/**
 * Captures and verifies one authority settlement without re-resolving it.
 * Calling the resolver again would observe a different connection and could
 * not truthfully say which authority sent the original request.
 */
function bindRequestAuthority(
  url: string,
  opts: ClientRequestOptions | undefined,
  configured: ClientCredential | undefined,
): () => void {
  const expected = opts?.requestScope;
  const bindingIsCurrent =
    configured?.transportBindingIsCurrent && sameOrigin(url, configured.origin)
      ? configured.transportBindingIsCurrent
      : undefined;
  if (!expected && !bindingIsCurrent) return () => undefined;
  const requestAuthority = configured?.requestAuthority;
  if (expected && (!isApiRequestScope(expected) || !requestAuthority))
    throw new StationRequestAuthorityError();
  const actual =
    requestAuthority && expected
      ? {
          apiBase: requestAuthority.apiBase,
          authorityKey: requestAuthority.authorityKey,
          isCurrent: requestAuthority.isCurrent,
        }
      : undefined;
  const assertCurrent = () => {
    if (
      (actual &&
        (actual.apiBase !== expected!.apiBase ||
          actual.authorityKey !== expected!.authorityKey ||
          !urlIsWithinApiBase(url, expected!.apiBase) ||
          !actual.isCurrent())) ||
      (bindingIsCurrent && !bindingIsCurrent())
    )
      throw new StationRequestAuthorityError();
  };
  assertCurrent();
  return assertCurrent;
}

/** Guard owned body readers as well as the request/response boundary. */
function guardResponseStream(
  body: ReadableStream<Uint8Array>,
  assertCurrent: () => void,
): ReadableStream<Uint8Array> {
  return new Proxy(body, {
    get(target, property) {
      if (property === 'getReader') {
        return (...args: unknown[]) => {
          assertCurrent();
          const reader = Reflect.apply(target.getReader, target, args);
          return new Proxy(reader, {
            get(ownedReader, readerProperty) {
              const value = Reflect.get(
                ownedReader,
                readerProperty,
                ownedReader,
              );
              if (readerProperty === 'read') {
                return async (...readArgs: unknown[]) => {
                  try {
                    assertCurrent();
                    const chunk: unknown = await Reflect.apply(
                      value,
                      ownedReader,
                      readArgs,
                    );
                    assertCurrent();
                    return chunk;
                  } catch (error) {
                    // A tee branch's cancellation waits for its sibling; it
                    // must not hold this reader's authority refusal open.
                    void ownedReader.cancel(error).catch(() => {});
                    throw error;
                  }
                };
              }
              return typeof value === 'function'
                ? value.bind(ownedReader)
                : value;
            },
          });
        };
      }
      if (property === 'tee') {
        return () => {
          assertCurrent();
          return target
            .tee()
            .map((branch) => guardResponseStream(branch, assertCurrent));
        };
      }
      if (property === 'values' || property === Symbol.asyncIterator) {
        return (...args: unknown[]) => {
          assertCurrent();
          const iterator: unknown = Reflect.apply(
            Reflect.get(target, property, target),
            target,
            args,
          );
          if (!iterator || typeof iterator !== 'object')
            throw new TypeError('Invalid response body iterator');
          const guardedIterator: object = new Proxy(iterator, {
            get(ownedIterator, iteratorProperty) {
              if (iteratorProperty === Symbol.asyncIterator)
                return () => guardedIterator;
              const value = Reflect.get(
                ownedIterator,
                iteratorProperty,
                ownedIterator,
              );
              if (iteratorProperty === 'next')
                return async (...nextArgs: unknown[]) => {
                  try {
                    assertCurrent();
                    const chunk: unknown = await Reflect.apply(
                      value,
                      ownedIterator,
                      nextArgs,
                    );
                    assertCurrent();
                    return chunk;
                  } catch (error) {
                    void Promise.resolve(
                      Reflect.apply(
                        Reflect.get(ownedIterator, 'return', ownedIterator),
                        ownedIterator,
                        [],
                      ),
                    ).catch(() => {});
                    throw error;
                  }
                };
              return typeof value === 'function'
                ? value.bind(ownedIterator)
                : value;
            },
          });
          return guardedIterator;
        };
      }
      if (property === 'pipeTo' || property === 'pipeThrough') {
        return (...args: unknown[]) => {
          assertCurrent();
          const reader = target.getReader();
          const guarded = new ReadableStream<Uint8Array>(
            {
              async pull(controller) {
                try {
                  assertCurrent();
                  const chunk = await reader.read();
                  assertCurrent();
                  if (chunk.done) {
                    controller.close();
                    reader.releaseLock();
                  } else controller.enqueue(chunk.value);
                } catch (error) {
                  controller.error(error);
                  await reader.cancel(error).catch(() => {});
                  reader.releaseLock();
                }
              },
              cancel: (reason) =>
                reader.cancel(reason).finally(() => reader.releaseLock()),
            },
            { highWaterMark: 0 },
          );
          const result = Reflect.apply(
            Reflect.get(guarded, property, guarded),
            guarded,
            args,
          );
          if (property !== 'pipeThrough') return result;
          if (!(result instanceof ReadableStream))
            throw new TypeError('Invalid response body transform');
          return guardResponseStream(result, assertCurrent);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function guardResponseAuthority(
  response: Response,
  assertCurrent: () => void,
): Response {
  let guardedBody: ReadableStream<Uint8Array> | null | undefined;
  return new Proxy(response, {
    get(target, property) {
      if (property === 'body') {
        assertCurrent();
        if (guardedBody === undefined)
          guardedBody = target.body
            ? guardResponseStream(target.body, assertCurrent)
            : null;
        return guardedBody;
      }
      if (
        property === 'json' ||
        property === 'text' ||
        property === 'arrayBuffer' ||
        property === 'blob' ||
        property === 'formData'
      ) {
        return async () => {
          assertCurrent();
          const read = Reflect.get(
            target,
            property,
            target,
          ) as () => Promise<unknown>;
          const value = await read.call(target);
          assertCurrent();
          return value;
        };
      }
      if (property === 'clone') {
        return () => {
          assertCurrent();
          return guardResponseAuthority(target.clone(), assertCurrent);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as Response;
}

function nativeTransportInit(
  init: RequestInit,
  opts: ClientRequestOptions | undefined,
  configured: ClientCredential | undefined,
  assertAuthority: () => void,
): ClientAuthenticatedRequestInit {
  return configured?.transport &&
    (opts?.requestScope || configured.transportBindingIsCurrent)
    ? ({
        ...init,
        authorityGuard: assertAuthority,
      } satisfies ClientAuthenticatedRequestInit)
    : init;
}

function needsAuthorityGuard(
  url: string,
  opts: ClientRequestOptions | undefined,
  configured: ClientCredential | undefined,
): boolean {
  return Boolean(
    opts?.requestScope ||
      (configured?.transportBindingIsCurrent &&
        sameOrigin(url, configured.origin)),
  );
}

/**
 * ONE credential resolution per request, taken before the request is issued.
 *
 * The resolver is a live read — `ApiBaseContext`'s implementation captures the
 * active connection, its credential generation, its credential and its address
 * each time it runs — so calling it twice for one request can attach one
 * connection's credential to another's evidence, and calling it again after
 * the response rebinds a stale result to whatever is current NOW. Every caller
 * below therefore resolves once, here, and passes the result to both the
 * header builder and the reporters.
 */
async function resolveRequestCredential(
  url: string,
  opts?: ClientRequestOptions,
): Promise<ClientCredential | undefined> {
  // An explicitly supplied per-call credential opts OUT of the ambient
  // resolver: it carries no transport and no callbacks, and the ambient
  // connection it does not belong to must not be told anything about it.
  if (opts?.credential && opts.credentialOrigin) return undefined;
  return credentialResolver?.({
    url,
    ...(opts?.requestScope ? { requestScope: { ...opts.requestScope } } : {}),
  });
}

function resolveRequestHeaders(
  url: string,
  configured: ClientCredential | undefined,
  opts?: ClientRequestOptions,
): Record<string, string> | undefined {
  const headers = withClientOriginHeaders(opts?.headers) ?? {};
  if (
    opts?.requireCredential &&
    (opts.authentication === 'omit' ||
      new Headers(headers).has('Authorization'))
  ) {
    throw new Error(
      'Enrolled requests require SDK-owned credential attachment',
    );
  }
  if (opts?.authentication === 'omit') {
    return Object.keys(headers).length > 0 ? headers : undefined;
  }

  const explicit =
    opts?.credential && opts.credentialOrigin
      ? { credential: opts.credential, origin: opts.credentialOrigin }
      : undefined;
  // The request would be SENT with the caller's credential and REPORTED
  // against the ambient one: `reportUnauthorized`/`reportAuthenticated` are
  // both handed `configured`, and neither can see a header. A 401 answered to
  // somebody else's bearer would then delete this connection's credential, and
  // a 2xx would retire evidence that a revoked credential is still revoked.
  // There is no correct attribution to fall back on here, so refuse.
  if (
    !explicit &&
    configured &&
    sameOrigin(url, configured.origin) &&
    new Headers(headers).has('Authorization')
  ) {
    throw new StationCredentialConflictError(url);
  }
  const source = explicit ?? configured;
  if (
    opts?.requireCredential &&
    (!source ||
      !sameOrigin(url, source.origin) ||
      (!source.credential &&
        !(
          configured?.transport &&
          configured.transportBindingIsCurrent?.() === true
        )))
  ) {
    throw new Error(
      'An enrolled Station credential for this target is required',
    );
  }
  if (
    source?.credential &&
    sameOrigin(url, source.origin) &&
    !new Headers(headers).has('Authorization')
  ) {
    headers.Authorization = `Bearer ${source.credential}`;
  }
  return withClientOriginHeaders(headers);
}

/**
 * Reports a rejection to the credential that was ACTUALLY sent.
 *
 * This used to re-resolve at response time, which rebound a late 401 to
 * whatever the app had become in the meantime. The damaging shape: a request
 * leaves with an old device session, pairing completes, the old request's 401
 * lands, and the freshly resolved callback reports it against the NEW
 * credential — which `markCredentialRequired` then deletes, undoing the
 * pairing. For a device session both credential values are `undefined`, so the
 * store's equality guard could not tell the two apart at all.
 *
 * `configured` is now the record captured when the request was issued, exactly
 * as on the 2xx path, and it carries the generation the store uses to drop a
 * report that has been overtaken.
 */
/**
 * How long a fetcher will wait for the state transition its report starts
 * before resolving the response anyway (delta review 2, MEDIUM).
 *
 * The transition is applied under a Web Lock, and a contended lock neither
 * rejects nor times out — so a stalled same-origin holder (another tab wedged
 * mid-callback, a lifecycle-suspended document) could delay a 401 response,
 * and the `StationHttpError` built from it, indefinitely. The request's own
 * deadline does not cover this phase because the response has already
 * arrived.
 *
 * On the deadline the fetcher proceeds and the write still lands when the lock
 * frees; what is lost is only the ORDERING guarantee, which is exactly the
 * thing worth trading for not hanging a caller forever.
 */
export const CREDENTIAL_REPORT_DEADLINE_MS = 2_000;

let credentialReportDeadlineLogged = false;

/**
 * Awaits a reporter's transition, bounded. Returns once the transition has
 * been applied or the deadline passes, whichever is first.
 */
async function awaitCredentialReport(
  transition: void | Promise<void>,
): Promise<void> {
  if (!transition || typeof transition.then !== 'function') return;
  // A transition that settles after the deadline must not surface as an
  // unhandled rejection: nothing is listening by then.
  const settled = transition.then(
    () => true,
    () => true,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), CREDENTIAL_REPORT_DEADLINE_MS);
  });
  try {
    const applied = await Promise.race([settled, deadline]);
    if (applied || credentialReportDeadlineLogged) return;
    credentialReportDeadlineLogged = true;
    try {
      console.warn(
        `[station-sdk] a credential state transition did not complete within ${CREDENTIAL_REPORT_DEADLINE_MS}ms; continuing without it. The write still lands when the store's lock frees.`,
      );
    } catch {
      // A host without a usable console must not turn this into a failure.
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Reads a copy, so the caller still gets the whole response. */
const hasCode = async (response: Response, code: string) =>
  envelopeCode(await readJsonBody(response.clone())) === code;

/** Names whom a write is for, where the host knows it. */
function withWrittenFor(
  headers: Record<string, string> | undefined,
  method: string,
  url: string,
  configured: ClientCredential | undefined,
): Record<string, string> | undefined {
  return configured?.writtenFor &&
    !SAFE_HTTP_METHODS.has(method.toUpperCase()) &&
    sameOrigin(url, configured.origin)
    ? {
        ...headers,
        [WRITTEN_FOR_HEADER]: encodeURIComponent(configured.writtenFor),
      }
    : headers;
}

function isAccountFailure(response: Response): boolean {
  return (
    response.headers.get(ACCOUNT_AUTHENTICATION_FAILURE_HEADER) === 'account'
  );
}

async function reportUnauthorized(
  url: string,
  response: Response,
  configured: ClientCredential | undefined,
  opts?: ClientRequestOptions,
): Promise<void> {
  if (opts?.authentication === 'omit') return;
  if (response.status === 429) {
    if (
      configured &&
      sameOrigin(url, configured.origin) &&
      (await hasCode(response, AUTH_RATE_LIMITED_ERROR_CODE))
    ) {
      // The account session was judged before the limit applied, so this says
      // as much as its 401 does.
      if (isAccountFailure(response))
        await awaitCredentialReport(configured.onAccountUnauthorized?.());
      else configured.onAccessUnsettled?.();
    }
    return;
  }
  if (response.status === 409) {
    if (
      configured?.writtenFor &&
      sameOrigin(url, configured.origin) &&
      (await hasCode(response, WRITTEN_FOR_SOMEBODY_ELSE_CODE))
    )
      configured.onAccessUnsettled?.();
    return;
  }
  if (response.status !== 401) return;
  if (configured && sameOrigin(url, configured.origin)) {
    // Awaited so the response boundary is ordered after the transition this
    // report causes. A store that serializes writes across documents (Web
    // Locks) applies them in a lock callback, so without this a caller that
    // awaited the request could still read the pre-report state — and the
    // user-visible contract the recovery suite pins ("the banner is gone the
    // moment the accepted response resolves") held only where the store
    // happened to be synchronous. Bounded — see `awaitCredentialReport`.
    await awaitCredentialReport(
      isAccountFailure(response)
        ? configured.onAccountUnauthorized?.()
        : configured.onUnauthorized?.(),
    );
  }
}

/**
 * Credential recovery requires a direct JSON success marked by Station.
 * This check leaves the response untouched for normal caller validation.
 *
 * `authentication: 'omit'` is a DELIBERATELY public request — the event-stream
 * resume probe and the session-event-window probe both use it against
 * `/.well-known/station/v1`, which answers 200 to an anonymous caller. Reading
 * that 200 as "the Station accepted our credentials" would retire the evidence
 * of a genuinely revoked session and reproduce the exact contradiction this
 * callback exists to remove (chip "Connected", banner "Request access").
 */
async function reportAuthenticated(
  url: string,
  response: Response,
  configured: ClientCredential | undefined,
  opts?: ClientRequestOptions,
): Promise<void> {
  if (
    !configured?.onAuthenticated ||
    !response.ok ||
    opts?.authentication === 'omit' ||
    !sameOrigin(url, configured.origin) ||
    response.redirected ||
    (response.url && !sameOrigin(response.url, configured.origin)) ||
    !hasStationEnvelopeMarker(response)
  )
    return;
  const mediaType = response.headers
    .get('content-type')
    ?.split(';')[0]
    ?.trim()
    .toLowerCase();
  if (mediaType !== 'application/json') return;

  await awaitCredentialReport(configured.onAuthenticated(url));
}

/** Preserve the three authority boundaries around both awaited reporters. */
async function settleCredentialResponse(
  url: string,
  response: Response,
  configured: ClientCredential | undefined,
  opts: ClientRequestOptions | undefined,
  assertAuthority: () => void,
): Promise<void> {
  assertAuthority();
  await reportUnauthorized(url, response, configured, opts);
  assertAuthority();
  await reportAuthenticated(url, response, configured, opts);
  assertAuthority();
}

/**
 * `RequestInit` plus the per-call deadline override. Callers whose request is
 * legitimately long-running (a server-side gate command, a corpus rebuild)
 * pass `timeoutMs: null` to opt out of the host default.
 */
export type AuthenticatedFetchInit = RequestInit & {
  requestScope?: ApiRequestScope;
  /** Opt-in header/body inactivity timeout with a five-minute total cap; supersedes timeoutMs. */
  progressTimeoutMs?: number;
  timeoutMs?: number | null;
  /** See `ClientRequestOptions['readOnly']` — the same declaration, for the
   * call sites that reach Station through `authenticatedFetch` directly. */
  readOnly?: boolean;
};

/** Fetch a protected Station resource through the configured auth boundary. */
export async function authenticatedFetch(
  input: Parameters<typeof fetch>[0],
  ...args: [init?: AuthenticatedFetchInit]
): Promise<Response> {
  // `...args` keeps the caller's arity, which `dispatchAuthenticatedFetch`
  // preserves down to `fetch`.
  return observeStationResponse(
    input instanceof Request ? input.url : input.toString(),
    await dispatchAuthenticatedFetch(input, ...args),
  );
}

async function dispatchAuthenticatedFetch(
  input: Parameters<typeof fetch>[0],
  ...args: [init?: AuthenticatedFetchInit]
): Promise<Response> {
  const {
    timeoutMs: initTimeoutMs,
    progressTimeoutMs,
    readOnly,
    requestScope: suppliedScope,
    ...rest
  } = args[0] ?? {};
  const opts = snapshotRequestOptions(
    suppliedScope ? { requestScope: suppliedScope } : undefined,
  );
  const progressTimeout = normalizeTimeout(progressTimeoutMs);
  const init = args[0] === undefined ? undefined : (rest as RequestInit);
  const hasInitArgument = args.length > 0;
  const url = input instanceof Request ? input.url : input.toString();
  const configured = await resolveRequestCredential(url, opts);
  const assertAuthority = bindRequestAuthority(url, opts, configured);
  assertAuthority();
  if (
    opts?.requestScope &&
    (!configured || !sameOrigin(url, configured.origin))
  )
    throw new StationRequestAuthorityError();
  const timeoutMs = resolveTimeoutMs({
    ...(initTimeoutMs !== undefined ? { timeoutMs: initTimeoutMs } : {}),
    ...(init?.signal ? { signal: init.signal } : {}),
  });
  if (!configured || !sameOrigin(url, configured.origin)) {
    const originHeaders = withClientProtocolHeader(
      withClientOriginHeaders(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      ),
      url,
      false,
    );
    const originInit = originHeaders
      ? { ...(init ?? {}), headers: originHeaders }
      : init;
    // Arity is preserved deliberately: several suites pin `fetch(url)` vs
    // `fetch(url, undefined)` on this path, and adding a deadline must not
    // change the call shape when no deadline is configured.
    if (progressTimeout !== undefined)
      return fetchWithProgressTimeout(
        input,
        originInit,
        progressTimeout,
        url,
        fetch,
        readOnly,
      );
    if (timeoutMs === undefined) {
      return hasInitArgument || originInit !== undefined
        ? fetch(input, originInit)
        : fetch(input);
    }
    return fetchWithDeadline(input, originInit, timeoutMs, url, {
      ...(readOnly !== undefined ? { readOnly } : {}),
    });
  }
  const request = configured.transport ?? fetch;
  const method = (
    init?.method ?? (input instanceof Request ? input.method : 'GET')
  ).toUpperCase();
  // Deliberately method-only, and deliberately NOT widened by `readOnly`: this
  // is a fail-closed guard on a stale remote environment, and a declaration
  // that exists to make an error message honest is not a reason to let a
  // request through a gate it is currently held by.
  if (
    !SAFE_HTTP_METHODS.has(method) &&
    configured.mutationAllowed?.() === false
  ) {
    throw new StationReadOnlyError();
  }
  // Headers from a `Request` object count too: a caller can hide an
  // `Authorization` there and never touch `init.headers` (#3601 review,
  // MEDIUM).
  //
  // ...but `fetch(request, init)` REPLACES the request's header list when
  // `init.headers` is supplied — it does not merge it (#3601 delta review,
  // MEDIUM). Merging both falsely rejected a caller who removed an embedded
  // `Authorization` by passing replacement headers, and sent embedded headers
  // that the caller had deliberately dropped.
  const requestHeaders = input instanceof Request ? input.headers : undefined;
  const mergedHeaders = new Headers(
    init?.headers !== undefined ? init.headers : requestHeaders,
  );
  const headerRecord: Record<string, string> = {};
  mergedHeaders.forEach((value, key) => {
    headerRecord[key] = value;
  });
  if (configured.credential) {
    // The resolved credential wins, and it is the one both reporters below
    // are about, so request and report still agree. Overwriting rather than
    // refusing is deliberate and long-standing: a native host that owns the
    // bearer answers for this origin whatever a caller wrote.
    //
    // The delete is not decoration. `Headers.forEach` yields LOWERCASED names,
    // so a caller's header arrives in this record as `authorization` while
    // this line writes `Authorization` — and `fetch` then joins the two into
    // one comma-separated value, putting BOTH credentials on the wire. Found
    // by the native-transport test below, which asserted the header this path
    // claims to send.
    for (const name of Object.keys(headerRecord)) {
      if (name.toLowerCase() === 'authorization') delete headerRecord[name];
    }
    headerRecord.Authorization = `Bearer ${configured.credential}`;
  } else if (mergedHeaders.has('Authorization')) {
    // No ambient bearer to overwrite it with, so the caller's header would be
    // SENT while `reportUnauthorized`/`reportAuthenticated` below still
    // reported the outcome against the ambient credential — the device-session
    // shape, where `credential` is `undefined` but the callbacks and the
    // generation behind them are very much not. Same refusal as the
    // `getJson`/`mutateJson` path, for the same reason.
    throw new StationCredentialConflictError(url);
  }
  const requestInit = { ...(init ?? {}) };
  const originHeaders = withWrittenFor(
    withClientProtocolHeader(
      withClientOriginHeaders(headerRecord, true),
      url,
      request !== fetch,
    ),
    method,
    url,
    configured,
  );
  if (originHeaders) requestInit.headers = originHeaders;
  const transportInit = nativeTransportInit(
    requestInit,
    undefined,
    configured,
    assertAuthority,
  );
  const response =
    progressTimeout !== undefined
      ? await fetchWithProgressTimeout(
          input,
          transportInit,
          progressTimeout,
          url,
          request,
          readOnly,
        )
      : timeoutMs === undefined
        ? await request(input, transportInit)
        : await fetchWithDeadline(input, transportInit, timeoutMs, url, {
            request,
            ...(readOnly !== undefined ? { readOnly } : {}),
          });
  await settleCredentialResponse(
    url,
    response,
    configured,
    { authentication: 'required' },
    assertAuthority,
  );
  return needsAuthorityGuard(url, opts, configured)
    ? guardResponseAuthority(response, assertAuthority)
    : response;
}

export interface JsonEnvelope<T> {
  success: boolean;
  data?: T;
  error?: unknown;
  message?: unknown;
}

/**
 * One envelope VALUE as text: a string as-is, anything else serialized.
 *
 * @deprecated A third message rule, kept for its public signature (#2708). It
 * reads one field and serializes an object (`{"code":"missing_server"}`),
 * where the shared rule reads the whole body and names the object's
 * `message` or `code`. For a failure envelope use `envelopeError` (the
 * thrown `StationHttpError`) or `apiErrorMessage(body, fallback)`. Not
 * rerouted in place: its one caller (`MCPToolUIFrame`) pins the serialized
 * shape.
 */
export function envelopeFailureMessage(value: unknown): string | undefined {
  if (typeof value === 'string') return value || undefined;
  if (value === undefined || value === null) return undefined;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Issues a GET request. Always calls `fetch(url, init)` with an explicit
 * `init` object (`{ method: 'GET' }`, plus `headers` when supplied) — a
 * uniform two-argument call shape matching `mutateJson` below, rather than
 * the single-argument `fetch(url)` this function used for headerless GETs
 * before #167 Wave 3.
 *
 * #167 Wave 3 correction: the original single-argument shape was carried
 * forward specifically to match a pre-existing pinned assertion in
 * `packages/sdk/src/__tests__/scheduler.test.ts` (`toHaveBeenCalledWith(url)`,
 * no second argument) — but that assertion pinned an incidental
 * implementation detail (arity), not an observable behavioral contract
 * (`fetch(url)` and `fetch(url, { method: 'GET' })` are equivalent to the
 * Fetch API). That mismatch was also the root cause of Wave 2A's `agents
 * list` CLI migration being left as a documented exception (its own pinned
 * test, `core.test.ts`, expects the *two*-argument shape). Standardizing on
 * the explicit two-argument call resolves both: `scheduler.test.ts` is
 * updated alongside this change (see its own updated assertion), and
 * `agents list` in `packages/cli/src/commands/core.ts` no longer needs the
 * exception.
 */
export async function getJson(
  url: string,
  opts?: ClientRequestOptions,
): Promise<Response> {
  const requestOptions = snapshotRequestOptions(opts);
  return getJsonWithResolvedCredential(
    url,
    requestOptions,
    await resolveRequestCredential(url, requestOptions),
  );
}

/** Bind a request and its response reports to the same captured credential owner. */
export async function getJsonWithResolvedCredential(
  url: string,
  opts: ClientRequestOptions | undefined,
  configured: ClientCredential | undefined,
): Promise<Response> {
  return sendWithResolvedCredential(url, 'GET', opts, configured);
}

/**
 * A bodiless POST bound to the same captured credential owner, through the
 * host transport when it owns the bearer. For a mint whose response is a
 * capability for that owner (a terminal socket ticket).
 */
export async function postWithResolvedCredential(
  url: string,
  opts: ClientRequestOptions | undefined,
  configured: ClientCredential | undefined,
): Promise<Response> {
  return sendWithResolvedCredential(url, 'POST', opts, configured);
}

async function sendWithResolvedCredential(
  url: string,
  method: 'GET' | 'POST',
  opts: ClientRequestOptions | undefined,
  configured: ClientCredential | undefined,
): Promise<Response> {
  const requestOptions = snapshotRequestOptions(opts);
  const maximum = requestOptions?.maxResponseBytes;
  if (maximum !== undefined && (!Number.isSafeInteger(maximum) || maximum < 1))
    throw new Error('Invalid response byte limit');
  const init: RequestInit = {
    method,
    ...(requestOptions?.redirect ? { redirect: requestOptions.redirect } : {}),
    ...(requestOptions?.keepalive ? { keepalive: true } : {}),
  };
  if (requestOptions?.signal) init.signal = requestOptions.signal;
  const assertAuthority = bindRequestAuthority(url, requestOptions, configured);
  const headers = withClientOriginHeaders(
    resolveRequestHeaders(url, configured, requestOptions),
    Boolean(
      configured &&
        sameOrigin(url, configured.origin) &&
        requestOptions?.authentication !== 'omit',
    ),
  );
  if (headers) {
    init.headers = headers;
  }
  const timeoutMs = resolveTimeoutMs(requestOptions);
  const progressTimeout = normalizeTimeout(requestOptions?.progressTimeoutMs);
  const request =
    configured?.transport && sameOrigin(url, configured.origin)
      ? configured.transport
      : fetch;
  const protocolHeaders = withWrittenFor(
    withClientProtocolHeader(
      init.headers as Record<string, string> | undefined,
      url,
      request !== fetch,
    ),
    method,
    url,
    configured,
  );
  if (protocolHeaders) init.headers = protocolHeaders;
  const dispatchInit = nativeTransportInit(
    init,
    requestOptions,
    configured,
    assertAuthority,
  );
  const response =
    progressTimeout !== undefined
      ? await fetchWithProgressTimeout(
          url,
          dispatchInit,
          progressTimeout,
          url,
          request,
          requestOptions?.readOnly,
        )
      : timeoutMs === undefined
        ? await request(url, dispatchInit)
        : await fetchWithDeadline(url, dispatchInit, timeoutMs, url, {
            request,
          });
  await settleCredentialResponse(
    url,
    response,
    configured,
    requestOptions,
    assertAuthority,
  );
  const result =
    maximum === undefined
      ? response
      : boundResponse(response, maximum, assertAuthority);
  return observeStationResponse(
    url,
    needsAuthorityGuard(url, requestOptions, configured)
      ? guardResponseAuthority(result, assertAuthority)
      : result,
  );
}

/**
 * Issues a mutating (POST/PUT/DELETE/PATCH) request. `body`, when provided,
 * is JSON-stringified and sent with a `Content-Type: application/json`
 * header; `opts.headers` are merged in on top (station-control attaches
 * `x-station-internal-token` this way, the CLI attaches nothing).
 *
 * A fetcher whose write-shaped method is carrying a query rather than a change
 * (`POST /api/knowledge/index/search`) passes `opts.readOnly` so a deadline
 * miss is not reported as a possible state change.
 */
export async function mutateJson(
  url: string,
  method: string,
  opts?: ClientRequestOptions,
  body?: unknown,
): Promise<Response> {
  return mutateBody(url, method, opts, body, 'json');
}

/** Send a binary body with the same captured authority and response guards as JSON mutations. */
export async function mutateBinary(
  url: string,
  method: string,
  opts: ClientRequestOptions | undefined,
  body: Blob,
): Promise<Response> {
  return mutateBody(url, method, opts, body, 'binary');
}

/** Text uploads retain scoped credential selection and transport/currentness guards. */
export async function mutateText(
  url: string,
  method: string,
  opts: ClientRequestOptions | undefined,
  body: string,
): Promise<Response> {
  return mutateBody(url, method, opts, body, 'text');
}

async function mutateBody(
  url: string,
  method: string,
  opts: ClientRequestOptions | undefined,
  body: unknown,
  kind: 'json' | 'binary' | 'text',
): Promise<Response> {
  const requestOptions = snapshotRequestOptions(opts);
  const maximum = requestOptions?.maxResponseBytes;
  if (maximum !== undefined && (!Number.isSafeInteger(maximum) || maximum < 1))
    throw new Error('Invalid response byte limit');
  const hasBody = body !== undefined;
  const baseHeaders =
    hasBody || requestOptions?.headers
      ? {
          ...(hasBody
            ? {
                'Content-Type':
                  kind === 'json'
                    ? 'application/json'
                    : kind === 'text'
                      ? 'text/plain;charset=utf-8'
                      : 'application/octet-stream',
              }
            : {}),
          ...(requestOptions?.headers || {}),
        }
      : undefined;
  const configured = await resolveRequestCredential(url, requestOptions);
  const assertAuthority = bindRequestAuthority(url, requestOptions, configured);
  const headers = withClientOriginHeaders(
    resolveRequestHeaders(url, configured, {
      ...requestOptions,
      headers: baseHeaders,
    }),
    Boolean(
      configured &&
        sameOrigin(url, configured.origin) &&
        requestOptions?.authentication !== 'omit',
    ),
  );
  const init: RequestInit = {
    method,
    ...(requestOptions?.redirect ? { redirect: requestOptions.redirect } : {}),
    ...(requestOptions?.keepalive ? { keepalive: true } : {}),
  };
  if (requestOptions?.signal) init.signal = requestOptions.signal;
  if (headers) {
    init.headers = headers;
  }
  if (hasBody) {
    init.body =
      kind === 'json'
        ? JSON.stringify(body)
        : kind === 'text'
          ? (body as string)
          : (body as Blob);
  }
  const timeoutMs = resolveTimeoutMs(requestOptions);
  const request =
    configured?.transport && sameOrigin(url, configured.origin)
      ? configured.transport
      : fetch;
  const protocolHeaders = withWrittenFor(
    withClientProtocolHeader(
      init.headers as Record<string, string> | undefined,
      url,
      request !== fetch,
    ),
    method,
    url,
    configured,
  );
  if (protocolHeaders) init.headers = protocolHeaders;
  const dispatchInit = nativeTransportInit(
    init,
    requestOptions,
    configured,
    assertAuthority,
  );
  const response =
    timeoutMs === undefined
      ? await request(url, dispatchInit)
      : await fetchWithDeadline(url, dispatchInit, timeoutMs, url, {
          request,
          ...(requestOptions?.readOnly !== undefined
            ? { readOnly: requestOptions.readOnly }
            : {}),
        });
  await settleCredentialResponse(
    url,
    response,
    configured,
    requestOptions,
    assertAuthority,
  );
  const result =
    maximum === undefined
      ? response
      : boundResponse(response, maximum, assertAuthority);
  return observeStationResponse(
    url,
    needsAuthorityGuard(url, requestOptions, configured)
      ? guardResponseAuthority(result, assertAuthority)
      : result,
  );
}

export interface FetchSseMessage {
  data: string;
  event: string;
  id?: string;
}

export interface FetchSseOptions extends ClientRequestOptions {
  /**
   * The stream a page keeps when its host releases secondary streams. See
   * `setSseRelease`.
   */
  primary?: boolean;
  /** Opening deadline until response headers arrive; defaults to 30s. Null/0 disables it. Body lifetime is governed by stallTimeoutMs. */
  timeoutMs?: number | null;
  signal?: AbortSignal;
  /** Resume cursor for this transport's first request. */
  initialLastEventId?: string;
  reconnect?: boolean;
  retryDelayMs?: number;
  maxRetryDelayMs?: number;
  maxRetries?: number;
  /** Messages required before a connection resets consecutive failures. */
  retryResetAfterMessages?: number;
  /**
   * How long a connection must stay OPEN before it counts as healthy enough to
   * restart the backoff ladder — station#1848. Defaults to 30s.
   *
   * Delivered frames alone cannot answer that question on this runtime's own
   * endpoints. `/api/orchestration/events` writes a snapshot (or replay) and
   * an unconditional caught-up marker before it can ever stall, so EVERY
   * accepted connection delivers frames within milliseconds — including one a
   * proxy idle-closes, a restarting server drops, or a supervisor kills. A
   * message-count reset therefore fires on mere TCP acceptance and flattens
   * the ladder back to a fixed-rate poll for exactly the failure class that
   * looks healthy, which is the one that also replays the snapshot each time.
   *
   * 30s is derived, not chosen: it is the server's own SSE keepalive interval
   * (`SSE_KEEPALIVE_INTERVAL_MS`), so a connection that outlived it is one the
   * server was actively maintaining. A connection cut sooner leaves the ladder
   * climbing, which is the correct direction — something is wrong.
   */
  healthyConnectionMs?: number;
  /**
   * Reconnect after this many milliseconds without any body bytes. Defaults
   * to 75_000, allowing two missed 30-second Station keepalives. Comments
   * and ping frames count as activity. Set null for a server without heartbeats.
   * Visibility, focus and online transitions also check the elapsed silence.
   */
  stallTimeoutMs?: number | null;
  onOpen?: (response: Response) => void;
  /** Return false when the frame was rejected and must not advance its checkpoint. */
  onMessage: (message: FetchSseMessage) => unknown;
  /** An accepted SSE checkpoint, after its frame was delivered to onMessage. */
  onCheckpoint?: (checkpoint: { id?: string; retry?: number }) => void;
  onError?: (error: unknown) => void;
  /**
   * Fires once when a failure is classified `terminal` (401/403 — station#1094)
   * and the stream has stopped retrying automatically. `onError` also fires
   * for this same failure (unchanged, so existing consumers keep whatever
   * generic "disconnected" handling they already had); `onTerminal` is the
   * additive signal a caller can use to render a truthful "credential
   * required / blocked" state instead of a perpetual reconnect indicator.
   * The stream stays open to `retry()` or a `notifyCredentialChanged()` call
   * (see below) — it does not need to be re-created.
   */
  onTerminal?: (error: unknown) => void;
  /**
   * station#3437 review (HIGH-2): fires once, synchronously, the moment a
   * terminal (401/403) stop resumes — `retry()` or `notifyCredentialChanged()`
   * woke it — right before the next connection attempt, regardless of what
   * that attempt does next. `onTerminal`'s own state has no clearing
   * counterpart: the loop's terminal condition ends at this wake, not at a
   * successful `onOpen`, so a caller that only clears its "stopped" flag in
   * `onOpen` stays stuck claiming a credential rejection through an attempt
   * that fails with a NETWORK-level failure on the resumed attempt (no
   * `Response` ever arrives — a rejected `fetch`, DNS failure, or timeout —
   * so `onError` fires but `onOpen` never does). station#3458 made this true
   * of EVERY transient failure, not just network-level ones: `onOpen` now
   * fires only for a response the transport actually consumes
   * (`response.ok`), so an HTTP-status failure such as a 500 fires `onError`
   * but not `onOpen` either. This is that signal — "automatic retries are
   * active again", not a promise the next attempt will succeed.
   *
   * It also fires when a released stream resumes (see `setSseRelease`).
   */
  onRetry?: () => void;
}

export interface FetchSseConnection {
  close(): void;
  readonly signal: AbortSignal;
  readonly completed: Promise<void>;
  /**
   * Ends the wait a stream is currently in and starts its next attempt now:
   * a terminal (401/403) stop (station#1094), which has no timer of its own,
   * or a transient backoff (station#1848). After a transient wait the ladder
   * keeps its place, so an attempt that fails again waits the next step. A
   * no-op while an attempt is opening or a response is being read.
   */
  retry(): void;
  /** Restarts only the current request while preserving Last-Event-ID. */
  restart(): void;
}

/**
 * Every `fetchSSE` stream currently waiting out a terminal (401/403) stop
 * registers its own wake callback here while blocked, keyed by the
 * *request's own origin* — never the whole process. `notifyCredentialChanged`
 * lets a host that owns credential changes (station's `ApiBaseContext`) wake
 * every stream for ONE origin at once when that origin's saved credential is
 * fixed, mirroring `@kontourai/station-connect`'s `useConnectionStatus`
 * equivalent wake for the health-poll path (station#1094 R3/R4).
 *
 * Origin-scoped deliberately (station#1094 review, HIGH): an unscoped
 * process-global wake would resume every blocked stream in the tab
 * regardless of which connection's credential actually changed, including
 * ones for a different Station entirely — surprising at best, and actively
 * wrong once a stream can outlive its owning consumer (see the
 * `ensureOrchestrationEventStream` orphan-close fix this same review round
 * added). This is also a natural building block toward station#1096's
 * per-environment supervisor registry, not a throwaway restriction.
 */
const credentialChangeListeners = new Map<string, Set<() => void>>();

function requestOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    // A relative/malformed URL never legitimately reaches `fetch` here in
    // practice (every real caller passes an absolute `apiBase`-rooted URL)
    // — fall back to the raw string so a listener still registers and
    // un-registers under a consistent key instead of throwing.
    return url;
  }
}

function addCredentialChangeListener(
  origin: string,
  listener: () => void,
): void {
  let listeners = credentialChangeListeners.get(origin);
  if (!listeners) {
    listeners = new Set();
    credentialChangeListeners.set(origin, listeners);
  }
  listeners.add(listener);
}

function removeCredentialChangeListener(
  origin: string,
  listener: () => void,
): void {
  const listeners = credentialChangeListeners.get(origin);
  if (!listeners) return;
  listeners.delete(listener);
  if (listeners.size === 0) credentialChangeListeners.delete(origin);
}

/**
 * Wake every `fetchSSE` stream currently blocked on a terminal (401/403)
 * failure for `origin` so a freshly fixed credential resumes them
 * immediately instead of leaving the UI stuck on "credential required"
 * until a manual retry — station#1094. `origin` is normalized the same way
 * `fetchSSE` scopes its own listener registration, so passing either a bare
 * origin (`https://host:port`) or a full request URL on that origin works.
 */
export function notifyCredentialChanged(origin: string): void {
  // A new credential may reach a different Station at the same origin.
  forgetStationOrigin(origin);
  const listeners = credentialChangeListeners.get(requestOrigin(origin));
  if (!listeners) return;
  for (const listener of listeners) listener();
}

/**
 * Host event targets, reached structurally rather than through the DOM lib.
 * This package is published and runs under Node (CLI, tests, SSR) as well as
 * in a browser, so its tsconfig deliberately omits `lib: dom` — referencing
 * `window`/`document` by name would not compile, and declaring the DOM lib to
 * get one optional wake signal would let genuinely browser-only APIs typecheck
 * everywhere else in the SDK.
 */
type HostEventTarget = {
  addEventListener(
    type: string,
    listener: (event?: { persisted?: boolean }) => void,
  ): void;
  removeEventListener(
    type: string,
    listener: (event?: { persisted?: boolean }) => void,
  ): void;
};

function hostSupportsEvents(
  target: HostEventTarget | undefined,
): target is HostEventTarget {
  return (
    typeof target?.addEventListener === 'function' &&
    typeof target.removeEventListener === 'function'
  );
}

function listenToHost(
  target: HostEventTarget | undefined,
  type: string,
  listener: (event?: { persisted?: boolean }) => void,
): (() => void) | undefined {
  if (!hostSupportsEvents(target)) return;
  // The stream can settle after the page is torn down.
  const remove = target.removeEventListener.bind(target, type, listener);
  target.addEventListener(type, listener);
  return remove;
}

function browserDocument():
  | (HostEventTarget & { hidden?: boolean })
  | undefined {
  return (
    globalThis as {
      document?: HostEventTarget & { hidden?: boolean };
    }
  ).document;
}

function browserWindow(): HostEventTarget | undefined {
  return (globalThis as { window?: HostEventTarget }).window;
}

/**
 * A backoff wait that a real recovery signal can cut short — station#1848.
 *
 * Nothing used to interrupt a transient backoff, so a `station upgrade` (which
 * restarts the server) left the stream asleep for up to the ceiling while the
 * connection-status poll and every react-query refetch had already recovered:
 * a frozen live feed beside freshly loaded lists. It wakes on the same signals
 * `packages/connect/src/core/pendingPairingCompletion.ts` uses — visibility,
 * focus, `online` — and on an explicit `wake()` (the stream's `retry()`).
 *
 * `minElapsedBeforeWake` bounds what a pathological wake source can do, and the
 * bound is worth stating precisely rather than generously: a page being focused
 * repeatedly, or a flapping network adapter, can at worst restore the BASE
 * interval — never faster — and only for as long as the host keeps emitting
 * recovery signals. That is the pre-fix flat rate, not an improvement on it; a
 * source firing every 2.5s measures ~24 reconnects/min against the pre-fix
 * ~30/min. What it is not is a regression: the ladder's own value keeps
 * doubling underneath, so the moment the signals stop the wait is already long.
 * An explicit `wake()` is a deliberate host action and is honored immediately.
 */
function interruptibleDelay(
  ms: number,
  signal: AbortSignal,
  minElapsedBeforeWake: number,
): { promise: Promise<void>; wake: () => void } {
  if (signal.aborted) return { promise: Promise.resolve(), wake: () => {} };
  const startedAt = Date.now();
  let settled = false;
  let resumeTimer: ReturnType<typeof setTimeout> | undefined;
  let finish = () => {};
  const promise = new Promise<void>((resolve) => {
    const onWake = () => {
      // A hidden tab's `visibilitychange` is the tab LEAVING, not returning.
      if (browserDocument()?.hidden === true) return;
      if (Date.now() - startedAt < minElapsedBeforeWake) return;
      // Coalesce focus/online/visibility for this wait, while spreading the
      // independent streams returning from suspension. Explicit retry stays immediate.
      if (resumeTimer !== undefined) return;
      resumeTimer = setTimeout(
        () => {
          resumeTimer = undefined;
          if (browserDocument()?.hidden !== true) finish();
        },
        100 + Math.floor(Math.random() * 900),
      );
    };
    finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (resumeTimer !== undefined) clearTimeout(resumeTimer);
      signal.removeEventListener('abort', finish);
      removeVisibility?.();
      removeFocus?.();
      removeOnline?.();
      resolve();
    };
    const page = browserWindow();
    const removeVisibility = listenToHost(
      browserDocument(),
      'visibilitychange',
      onWake,
    );
    const removeFocus = listenToHost(page, 'focus', onWake);
    const removeOnline = listenToHost(page, 'online', onWake);
    const timer = setTimeout(() => finish(), ms);
    signal.addEventListener('abort', finish, { once: true });
  });
  return { promise, wake: () => finish() };
}

/** Resolves once, either when `signal` aborts or when `wake()` is invoked. */
function waitForWakeOrAbort(signal: AbortSignal): {
  promise: Promise<void>;
  wake: () => void;
} {
  let wakeResolve: (() => void) | undefined;
  const wakePromise = new Promise<void>((resolve) => {
    wakeResolve = resolve;
  });
  const abortPromise = new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
  return {
    promise: Promise.race([wakePromise, abortPromise]),
    wake: () => wakeResolve?.(),
  };
}

/**
 * Classifies a `fetchSSE` attempt failure using the same transient/terminal
 * vocabulary as `@kontourai/station-connect`'s `ConnectionSupervisor`
 * (station#1094 R2). Only a `StationHttpError` carrying a terminal HTTP
 * status (401/403, via `isTerminalConnectionStatus`) is terminal — a network
 * error, a non-HTTP throw, or any other status stays transient and keeps
 * today's bounded exponential backoff.
 */
function classifySseFailure(error: unknown): ConnectionRetryClassification {
  if (
    error instanceof StationHttpError &&
    isTerminalConnectionStatus(error.status)
  ) {
    return 'terminal';
  }
  return 'transient';
}

function dispatchSseFrame(
  lines: string[],
  onMessage: (message: FetchSseMessage) => unknown,
): { accepted: boolean; id?: string; retry?: number } {
  let event = 'message';
  let id: string | undefined;
  let retry: number | undefined;
  const data: string[] = [];
  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    const separator = line.indexOf(':');
    const field = separator < 0 ? line : line.slice(0, separator);
    let value = separator < 0 ? '' : line.slice(separator + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') data.push(value);
    else if (field === 'event') event = value || 'message';
    else if (field === 'id' && !value.includes('\0')) id = value;
    else if (field === 'retry' && /^\d+$/.test(value)) retry = Number(value);
  }
  const accepted =
    data.length === 0 ||
    onMessage({ data: data.join('\n'), event, id }) !== false;
  return { accepted, id, retry };
}

export async function consumeSseResponse(
  response: Response,
  signal: AbortSignal,
  onMessage: (message: FetchSseMessage) => unknown,
  onCheckpoint: (checkpoint: {
    id?: string;
    retry?: number;
  }) => void = () => {},
  stallTimeoutMs?: number,
): Promise<void> {
  if (signal.aborted) {
    void response.body?.cancel().catch(() => {});
    throw signal.reason;
  }
  if (!response.ok) {
    // The body is left unread: a refused stream's body has no deadline. The
    // helper still keeps the status and `Retry-After`.
    const message = `SSE request failed with HTTP ${response.status}`;
    throw envelopeError(response, undefined, message, { message });
  }
  if (!response.body) throw new Error('SSE response body is unavailable');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const blocks: string[] = [];
  const fragments: string[] = [];
  let carry = '';
  const cancelReader = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancelReader, { once: true });
  const stopWatchdog = watchForStall(stallTimeoutMs, cancelReader);
  try {
    while (!signal.aborted) {
      const chunk = await reader.read();
      stopWatchdog.touch();
      const text = carry + decoder.decode(chunk.value, { stream: !chunk.done });
      const frames = text.split(/\r?\n\r?\n/);
      const tail = frames.pop() ?? '';
      for (const frame of frames) {
        fragments.push(frame);
        const parts = blocks.length ? blocks.concat(fragments) : fragments;
        const lines = parts.join('').split(/\r?\n/);
        blocks.length = 0;
        fragments.length = 0;
        const result = dispatchSseFrame(lines, onMessage);
        if (result.accepted) onCheckpoint(result);
      }
      // Only the last three characters can begin a split CRLF CRLF delimiter.
      // Keep earlier text out of the next scan, even for a multi-MB snapshot.
      if (tail.length > 3) fragments.push(tail.slice(0, -3));
      // Batch tiny reads without repeatedly copying earlier blocks.
      if (fragments.length === 1024) {
        blocks.push(fragments.join(''));
        fragments.length = 0;
      }
      carry = tail.slice(-3);
      if (chunk.done) break;
    }
  } finally {
    try {
      stopWatchdog.stop();
    } finally {
      signal.removeEventListener('abort', cancelReader);
      reader.releaseLock();
    }
  }
  // Cancelling the reader resolves the pending read as `done`, which on its
  // own reads exactly like a server that closed cleanly. Name the cause.
  if (stopWatchdog.stalled && !signal.aborted && stallTimeoutMs !== undefined)
    throw new StationSseStallError(stallTimeoutMs);
}

/**
 * The read deadline behind `stallTimeoutMs`. Compares wall-clock elapsed time
 * rather than trusting a single timer to fire on schedule: a backgrounded page
 * freezes timers, and the first check after it resumes must see the whole
 * silence, not restart it.
 */
function watchForStall(
  stallTimeoutMs: number | undefined,
  cancel: () => void,
): { touch(): void; stop(): void; readonly stalled: boolean } {
  let stalled = false;
  if (stallTimeoutMs === undefined) {
    return { touch() {}, stop() {}, stalled };
  }
  let lastActivityAt = Date.now();
  const check = () => {
    if (stalled || browserDocument()?.hidden === true) return;
    if (Date.now() - lastActivityAt < stallTimeoutMs) return;
    stalled = true;
    cancel();
  };
  const page = browserWindow();
  const removeVisibility = listenToHost(
    browserDocument(),
    'visibilitychange',
    check,
  );
  const removeFocus = listenToHost(page, 'focus', check);
  const removeOnline = listenToHost(page, 'online', check);
  const timer = setInterval(check, Math.max(1, Math.floor(stallTimeoutMs / 3)));
  return {
    touch() {
      lastActivityAt = Date.now();
    },
    stop() {
      clearInterval(timer);
      removeVisibility?.();
      removeFocus?.();
      removeOnline?.();
    },
    get stalled() {
      return stalled;
    },
  };
}

/** A retired opening attempt must settle even when its transport ignores abort. */
function waitForSseResponse(
  work: Promise<Response>,
  signal: AbortSignal,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    work.then(
      (response) => {
        signal.removeEventListener('abort', abort);
        if (signal.aborted) {
          // A late response belongs to the retired attempt, never its successor.
          void response.body?.cancel().catch(() => {});
          reject(signal.reason);
        } else resolve(response);
      },
      (error) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
    if (signal.aborted) abort();
  });
}

/**
 * Connect to a protected Station SSE endpoint with origin-scoped Bearer auth.
 * The returned handle provides deterministic abort/cleanup and the transport
 * reconnects with bounded backoff while retaining Last-Event-ID.
 */
export function fetchSSE(
  url: string,
  opts: FetchSseOptions,
): FetchSseConnection {
  opts = {
    ...opts,
    ...(opts.requestScope ? { requestScope: { ...opts.requestScope } } : {}),
    ...(opts.headers ? { headers: { ...opts.headers } } : {}),
  };
  const controller = new AbortController();
  const abort = () => controller.abort();
  // Resolve this once per browser-owned stream. A non-persisted pagehide is
  // terminal for this document; keeping an SSE reader alive after navigation
  // can retain a stale UI tree and its credentials. BFCache entry is different:
  // the same page may resume, so it intentionally keeps the stream alive.
  const page = browserWindow();
  const pageIsCurrent = () =>
    page === undefined ||
    (browserWindow() === page && hostSupportsEvents(page));
  const removePageHide = listenToHost(page, 'pagehide', (event) => {
    if (!event?.persisted) abort();
  });
  if (page !== undefined && !removePageHide) {
    throw new TypeError('SSE browser window cannot register pagehide');
  }
  opts.signal?.addEventListener('abort', abort, { once: true });
  const origin = requestOrigin(url);
  const initialRetryDelay = opts.retryDelayMs ?? 1000;
  const openingTimeoutMs =
    opts.timeoutMs === undefined
      ? DEFAULT_CLIENT_REQUEST_TIMEOUT_MS
      : normalizeTimeout(opts.timeoutMs);
  // Set while a stop is being waited out — a terminal (401/403) park, or a
  // transient backoff (station#1848) — so `retry()` cuts either one short.
  let wake: (() => void) | null = null;
  let activeAttempt: AbortController | null = null;
  let restartPending = false;
  const released = () => {
    const release = getSseRelease();
    return release === 'all' || (release === 'secondary' && !opts.primary);
  };
  let resume: (() => void) | undefined;
  const removeRelease = subscribeSseRelease(() => {
    if (released()) activeAttempt?.abort(new StationStreamReleasedError());
    else resume?.();
  });
  const retry = () => wake?.();
  const restart = () => {
    if (controller.signal.aborted || restartPending) return;
    restartPending = true;
    activeAttempt?.abort();
    wake?.();
  };
  const completed = (async () => {
    // The delay a fresh ladder starts from, and the floor a restarted ladder
    // returns to. `initialRetryDelay` until the server advertises its own
    // `retry:` interval, which becomes the floor from then on. Note what this
    // does NOT do: a server-advertised interval is the STARTING delay, not a
    // fixed one — repeated failures still double from it, up to the ceiling.
    // Honoring it as an unconditional fixed interval is what a flat poll is,
    // and this endpoint's incident (station#1848) is what that costs.
    let baseRetryDelay = initialRetryDelay;
    let retryDelay = baseRetryDelay;
    const maxRetryDelay = opts.maxRetryDelayMs ?? 30_000;
    const healthyConnectionMs = opts.healthyConnectionMs ?? 30_000;
    let lastEventId: string | undefined = opts.initialLastEventId;
    let retryCount = 0;
    const resetAfterMessages = Math.max(1, opts.retryResetAfterMessages ?? 1);
    while (!controller.signal.aborted) {
      if (!pageIsCurrent()) {
        abort();
        break;
      }
      if (released()) {
        const gate = waitForWakeOrAbort(controller.signal);
        resume = gate.wake;
        await gate.promise;
        resume = undefined;
        // Coming back is not a failure: connect now, from a fresh ladder.
        restartPending = true;
        if (!controller.signal.aborted && !released()) opts.onRetry?.();
        continue;
      }
      if (restartPending) {
        restartPending = false;
        retryDelay = baseRetryDelay;
        retryCount = 0;
      }
      const attemptController = new AbortController();
      activeAttempt = attemptController;
      let attemptMessages = 0;
      let attemptOpenedAt: number | undefined;
      let classification: ConnectionRetryClassification | null = null;
      // Set when the server announced it is ending this stream on purpose.
      let plannedReconnectMs: number | undefined;
      let accountEnded = false;
      try {
        const headers = { ...(opts.headers ?? {}) };
        headers.Accept = 'text/event-stream';
        if (lastEventId) headers['Last-Event-ID'] = lastEventId;
        const attemptSignal = AbortSignal.any([
          controller.signal,
          attemptController.signal,
        ]);
        const openingWatchdog = watchForStall(openingTimeoutMs, () => {
          if (openingTimeoutMs !== undefined)
            attemptController.abort(
              new StationRequestTimeoutError(url, openingTimeoutMs, {
                method: 'GET',
              }),
            );
        });
        let response: Response;
        try {
          const requestOptions = {
            ...opts,
            headers,
            signal: attemptSignal,
            // The opening watchdog ends at headers; a healthy body's lifetime is open-ended.
            timeoutMs: null,
            progressTimeoutMs: undefined,
          };
          const opening = resolveRequestCredential(url, requestOptions).then(
            (credential) => {
              if (!pageIsCurrent()) abort();
              attemptSignal.throwIfAborted();
              return getJsonWithResolvedCredential(
                url,
                requestOptions,
                credential,
              );
            },
          );
          response = await waitForSseResponse(opening, attemptSignal);
        } finally {
          openingWatchdog.stop();
        }
        if (attemptSignal.aborted) {
          void response.body?.cancel().catch(() => {});
          throw attemptSignal.reason;
        }
        attemptOpenedAt = Date.now();
        // station#3458: `onOpen` promises "this stream is now consuming a
        // response", not merely "a response arrived" — a rejected response
        // (401/403, or any other non-2xx) is about to be thrown as a
        // `StationHttpError` by `consumeSseResponse` below and never reaches
        // `onMessage`, so firing `onOpen` for it first told every caller the
        // stream was open when it was about to fail. Gate on the same
        // predicate `consumeSseResponse` uses to decide whether to consume
        // the body, so the callback's name is true for every caller.
        if (response.ok) opts.onOpen?.(response);
        // Signing in again brings this stream back, so it is not terminal.
        else accountEnded = isAccountFailure(response);
        await consumeSseResponse(
          response,
          attemptSignal,
          (message) => {
            // A transport frame, not the caller's: the stream is about to end
            // so that it can be decided afresh.
            if (message.event === SSE_PLANNED_RECONNECT_EVENT) {
              plannedReconnectMs = plannedReconnectDelayMs(message.data);
              return false;
            }
            const accepted = opts.onMessage(message) !== false;
            if (accepted) attemptMessages++;
            return accepted;
          },
          (checkpoint) => {
            if (checkpoint.id !== undefined) {
              lastEventId = checkpoint.id;
            }
            if (checkpoint.retry !== undefined) {
              // Floor of 1ms: a hostile or buggy `retry: 0` would otherwise
              // set a sustained ~1ms reconnect loop that no ceiling catches,
              // because the doubling below starts from zero.
              baseRetryDelay = Math.max(1, checkpoint.retry);
              retryDelay = baseRetryDelay;
            }
            opts.onCheckpoint?.(checkpoint);
          },
          opts.stallTimeoutMs === null
            ? undefined
            : (opts.stallTimeoutMs ?? 75_000),
        );
        if (!controller.signal.aborted && plannedReconnectMs === undefined) {
          throw new Error('SSE stream ended unexpectedly');
        }
      } catch (error) {
        const { reason } = attemptController.signal;
        if (
          !controller.signal.aborted &&
          reason instanceof StationStreamReleasedError
        ) {
          // Updates from here on are missed, so callers owe a catch-up.
          opts.onError?.(reason);
          continue;
        }
        // An end the server announced, then a cut connection: still planned.
        const planned =
          plannedReconnectMs !== undefined &&
          !controller.signal.aborted &&
          !restartPending;
        if (!controller.signal.aborted && restartPending) {
          restartPending = false;
          retryDelay = baseRetryDelay;
          retryCount = 0;
          continue;
        }
        if (!controller.signal.aborted && !planned) {
          classification = accountEnded
            ? 'transient'
            : classifySseFailure(error);
          if (classification === 'transient') {
            // station#1848: the DELAY has to restart with the budget, not just
            // the count — without it the ladder only ever climbs for the
            // process's lifetime, so a stream healthy for hours reconnects at
            // the ceiling after one blip, which is why every browser consumer
            // had pinned `maxRetryDelayMs` to `retryDelayMs` and handed a
            // failing server a flat permanent rate.
            //
            // But "delivered frames" is not the same question as "was this
            // connection healthy", and on this runtime's endpoints it is not
            // even correlated: the orchestration stream's connect burst
            // (snapshot + caught-up marker) arrives on every accepted
            // connection in milliseconds. Requiring the connection to have
            // STAYED OPEN is the derivation that actually distinguishes a
            // working stream from a socket that was accepted and dropped —
            // see `healthyConnectionMs`.
            const uptimeMs =
              attemptOpenedAt === undefined ? 0 : Date.now() - attemptOpenedAt;
            const deliveredFrames = attemptMessages >= resetAfterMessages;
            // The give-up budget (`maxRetries`) keeps its documented
            // message-count contract — `retryResetAfterMessages` means what it
            // has always meant, and this change does not redefine it.
            if (deliveredFrames) retryCount = 0;
            // The RATE ladder additionally requires the connection to have
            // stayed open. These are separate questions: the budget asks
            // "is this stream making progress at all", the ladder asks "how
            // hard may I hit a server that keeps dropping me".
            if (deliveredFrames && uptimeMs >= healthyConnectionMs) {
              retryDelay = baseRetryDelay;
            }
            retryCount++;
            // station#1848: when the server states when to come back, come
            // back then. Station's runtime sends `Retry-After` with every 429
            // from its auth-failure limiter; retrying inside that window
            // cannot clear faster (the limiter answers before recording the
            // failure and never extends its own window) but it does spend
            // requests that are guaranteed to be refused, on a server already
            // saying it has had too many. Never shorten the ladder, only
            // extend it.
            const requested =
              error instanceof StationHttpError
                ? error.retryAfterMs
                : undefined;
            if (requested !== undefined) {
              // Disclosed: the ceiling wins, so a wait longer than
              // `maxRetryDelayMs` is truncated — including Station's own
              // limiter window, which is 60s against a 30s default ceiling.
              // Deliberate: an unbounded honor would let any server (or an
              // attacker who can shape one response) park a stream for as
              // long as it likes. The truncated wait still decays the request
              // rate by an order of magnitude, which is the property that
              // matters here.
              retryDelay = Math.min(
                Math.max(retryDelay, requested),
                maxRetryDelay,
              );
            }
          }
          opts.onError?.(error);
          if (classification === 'terminal') opts.onTerminal?.(error);
        }
      } finally {
        if (activeAttempt === attemptController) activeAttempt = null;
      }
      // A planned end: no failure, no backoff. Come back after the delay the
      // server asked for, from the same `Last-Event-ID`.
      if (
        plannedReconnectMs !== undefined &&
        !controller.signal.aborted &&
        !restartPending
      ) {
        const pause = interruptibleDelay(
          plannedReconnectMs,
          controller.signal,
          plannedReconnectMs,
        );
        wake = pause.wake;
        try {
          await pause.promise;
        } finally {
          wake = null;
        }
        continue;
      }
      if (controller.signal.aborted) break;
      if (restartPending) {
        restartPending = false;
        retryDelay = baseRetryDelay;
        retryCount = 0;
        continue;
      }
      if (classification === 'terminal') {
        // station#1094: a 401/403 will reject every retry identically —
        // stop the automatic ladder dead rather than backing off forever,
        // and wait for an explicit external wake (`retry()` or a
        // `notifyCredentialChanged()` call) instead of a timer. Recoverable:
        // once woken, the loop continues below with backoff state reset, as
        // if this were the stream's first attempt.
        const gate = waitForWakeOrAbort(controller.signal);
        wake = gate.wake;
        addCredentialChangeListener(origin, gate.wake);
        try {
          await gate.promise;
        } finally {
          removeCredentialChangeListener(origin, gate.wake);
          wake = null;
        }
        if (controller.signal.aborted) break;
        retryDelay = baseRetryDelay;
        retryCount = 0;
        opts.onRetry?.();
        continue;
      }
      if (
        opts.reconnect === false ||
        (opts.maxRetries !== undefined && retryCount > opts.maxRetries)
      ) {
        break;
      }
      // station#1848: interruptible, so a real recovery signal (the tab coming
      // back, the network returning, an explicit `retry()`) does not sit out a
      // backoff the server already recovered from — and `wake` is published
      // here, not only in the terminal gate above, so `retry()` reaches a
      // transient wait too.
      const backoff = interruptibleDelay(
        retryDelay,
        controller.signal,
        baseRetryDelay,
      );
      wake = backoff.wake;
      addCredentialChangeListener(origin, backoff.wake);
      try {
        await backoff.promise;
      } finally {
        removeCredentialChangeListener(origin, backoff.wake);
        wake = null;
      }
      if (restartPending) {
        restartPending = false;
        retryDelay = baseRetryDelay;
        retryCount = 0;
        continue;
      }
      retryDelay = Math.min(Math.max(retryDelay * 2, 1), maxRetryDelay);
    }
  })().finally(() => {
    try {
      removePageHide?.();
    } finally {
      removeRelease();
      opts.signal?.removeEventListener('abort', abort);
    }
  });
  return {
    close: abort,
    signal: controller.signal,
    completed,
    retry,
    restart,
  };
}

/**
 * Parses a `{ success, data?, error?, message? }` envelope response and
 * either returns `data` or throws. A non-2xx, or a 2xx whose body is not
 * `success:true`, throws the `StationHttpError` from `envelopeError`
 * (#2708): the observed status (a 2xx too), the shared message rule, the
 * envelope's `code` and `details`, and `Retry-After`. A body that is not JSON
 * keeps the status for a non-2xx; for a 2xx it is a protocol failure, not an
 * envelope, and throws a plain `Error`.
 *
 * Fetchers whose only pre-#167 consumer forwards the raw envelope untouched
 * (station-control's `api()` helper) do their own lighter-weight parsing
 * instead — see the docblock on each such fetcher.
 */
export async function readEnvelopeOrThrow<T>(
  response: Response,
): Promise<T | undefined> {
  const fallback = `Request failed with HTTP ${response.status}`;
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    rethrowDeadline(error);
    if (!response.ok) throw envelopeError(response, undefined, fallback);
    throw new Error('Expected JSON response');
  }

  const envelope = payload as JsonEnvelope<T> | null;
  if (!response.ok || !envelope?.success) {
    throw envelopeError(response, payload, fallback);
  }

  return envelope.data;
}

export { rethrowDeadline, StationRequestTimeoutError, unlessDeadline };
