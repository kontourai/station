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
  live: boolean;
}

const scope = new AsyncLocalStorage<PinnedHostScope | undefined>();
const pinnedRequests = new WeakMap<Request, string>();

/** A scope for one request or upgrade that arrived under identity `pin`. */
export function openPinnedHostScope(pin: string): {
  run<T>(run: () => T): T;
  /** Ends the scope: nothing that inherited it is pinned any longer. */
  end(): void;
} {
  const state: PinnedHostScope = { pin, live: true };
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
export function runInPinnedHostScope<T>(pin: string, run: () => T): T {
  const pinned = openPinnedHostScope(pin);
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
export function markPinnedHostRequest(request: Request, pin: string): void {
  pinnedRequests.set(request, pin);
}

/** Preserve listener identity when buffering the same request's body. */
export function transferPinnedHostRequest(
  previous: Request,
  replacement: Request,
): void {
  const pin = pinnedRequests.get(previous);
  if (
    pin === undefined ||
    previous.url !== replacement.url ||
    previous.method !== replacement.method
  )
    return;
  pinnedRequests.delete(previous);
  pinnedRequests.set(replacement, pin);
}

/**
 * Runs `run` as `request` arrived: pinned if the listener recorded it, and
 * with no scope otherwise. For code that checks a request's principal again
 * after the handler that received it has moved on.
 */
export function runAsRequest<T>(request: Request, run: () => T): T {
  const pin = pinnedRequests.get(request);
  // Pinned for the check alone: like a request's own scope, it ends when
  // `run` has returned or settled, so nothing created inside stays pinned.
  return pin === undefined
    ? scope.run(undefined, run)
    : runInPinnedHostScope(pin, run);
}

/** The identity pin of the pinned request being handled, if any. */
export function pinnedHostScopePin(): string | undefined {
  const current = scope.getStore();
  return current?.live ? current.pin : undefined;
}

/** The mint kinds host enrollment issues. */
export type HostEnrolledMintKind = 'desktop-host' | 'cli-host';

export function isHostEnrolledMintKind(
  kind: string | undefined,
): kind is HostEnrolledMintKind {
  return kind === 'desktop-host' || kind === 'cli-host';
}
