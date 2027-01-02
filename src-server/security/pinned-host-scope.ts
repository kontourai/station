/**
 * Which requests arrived on the pinned local listener (#6019).
 *
 * A credential issued by host enrollment is accepted only on a connection to
 * the pinned TLS listener. The pairing store looks such a credential up only
 * while a pinned scope is present, live, and names the identity the
 * credential was issued under. Everywhere else it does not exist.
 *
 * Two things carry the fact that a request is pinned.
 *
 * - **The ambient scope.** The listener runs each request and upgrade in a
 *   scope of its own, which ends when that request's connection closes.
 *   Node hands an asynchronous context on to whatever is created inside it,
 *   including a server: a listener opened while handling a pinned request
 *   would otherwise serve every later connection as pinned. Because the
 *   scope ends with its request, what inherits it holds nothing afterwards.
 *   The plain listeners also leave the scope explicitly
 *   ({@link runOutsidePinnedHostScope}).
 * - **The request.** The listener records each request it accepted. Code
 *   that still holds that request and checks its principal again later (a
 *   stream publishing an event some other request caused) re-enters through
 *   {@link runAsRequest}, whatever context it happens to be running in. A
 *   request the listener did not record runs with no scope at all.
 *
 * Both fail closed: a new way to present a credential refuses host-enrolled
 * credentials until it is deliberately given one of the two.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

interface PinnedHostScope {
  readonly pin: string;
  /**
   * Which opening of the listener accepted the request. A new value each
   * time the listener binds, so a restart under the same key is told apart.
   */
  readonly listener: string | undefined;
  live: boolean;
}

interface PinnedRequestMark {
  readonly pin: string;
  readonly listener: string | undefined;
  provenCredential?: string;
}

const scope = new AsyncLocalStorage<PinnedHostScope | undefined>();
const pinnedRequests = new WeakMap<Request, PinnedRequestMark>();

/**
 * A scope for one request or upgrade that arrived under identity `pin`, on
 * the opening of the listener named `listener`.
 */
export function openPinnedHostScope(
  pin: string,
  listener?: string,
): {
  run<T>(run: () => T): T;
  /** Ends the scope: nothing that inherited it is pinned any longer. */
  end(): void;
} {
  const state: PinnedHostScope = { pin, listener, live: true };
  return {
    run: (run) => scope.run(state, run),
    end: () => {
      state.live = false;
    },
  };
}

/**
 * Runs `run` as a request that arrived under identity `pin`. The scope ends
 * when `run` has returned or, if it returns a promise, settled.
 */
export function runInPinnedHostScope<T>(
  pin: string,
  run: () => T,
  listener?: string,
): T {
  const pinned = openPinnedHostScope(pin, listener);
  let result: T;
  try {
    result = pinned.run(run);
  } catch (error) {
    pinned.end();
    throw error;
  }
  if (result instanceof Promise) {
    return result.finally(() => pinned.end()) as T;
  }
  pinned.end();
  return result;
}

/** Runs `run` with no pinned scope, whatever the caller was running in. */
export function runOutsidePinnedHostScope<T>(run: () => T): T {
  return scope.run(undefined, run);
}

/** Records that the pinned listener accepted `request` under `pin`. */
export function markPinnedHostRequest(
  request: Request,
  pin: string,
  listener?: string,
): void {
  pinnedRequests.set(request, { pin, listener });
}

/** Record a verified proof only on the request the listener accepted. */
export function markHostDeviceProven(
  request: Request,
  credential: string,
): void {
  const mark = pinnedRequests.get(request);
  if (mark) mark.provenCredential = credential;
}

export function isHostDeviceProven(
  request: Request,
  credential: string,
): boolean {
  const proven = pinnedRequests.get(request)?.provenCredential;
  return proven !== undefined && proven === credential;
}

/** Move the listener generation and any verified proof with the buffered body. */
export function transferPinnedHostRequest(
  previous: Request,
  replacement: Request,
): void {
  const mark = pinnedRequests.get(previous);
  if (
    !mark ||
    previous.url !== replacement.url ||
    previous.method !== replacement.method ||
    pinnedRequests.has(replacement)
  )
    return;
  pinnedRequests.delete(previous);
  pinnedRequests.set(replacement, mark);
}

/**
 * Runs `run` as `request` arrived: pinned if the listener recorded it, and
 * with no scope otherwise. For code that checks a request's principal again
 * after the handler that received it has moved on.
 */
export function runAsRequest<T>(request: Request, run: () => T): T {
  const mark = pinnedRequests.get(request);
  // Pinned for the check alone: like a request's own scope, it ends when
  // `run` has returned or settled, so nothing created inside stays pinned.
  return mark === undefined
    ? scope.run(undefined, run)
    : runInPinnedHostScope(mark.pin, run, mark.listener);
}

/** The identity pin of the pinned request being handled, if any. */
export function pinnedHostScopePin(): string | undefined {
  const current = scope.getStore();
  return current?.live ? current.pin : undefined;
}

/**
 * Which opening of the pinned listener accepted the request being handled,
 * or undefined off that listener. Something issued on one opening (a
 * terminal ticket) is redeemed only on the same one.
 */
export function pinnedHostScopeListener(): string | undefined {
  const current = scope.getStore();
  return current?.live ? current.listener : undefined;
}

/** The mint kinds host enrollment issues. */
export type HostEnrolledMintKind = 'desktop-host' | 'cli-host';

export function isHostEnrolledMintKind(
  kind: string | undefined,
): kind is HostEnrolledMintKind {
  return kind === 'desktop-host' || kind === 'cli-host';
}
