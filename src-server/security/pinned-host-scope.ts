/**
 * Which requests arrived on the pinned local listener (#6019).
 *
 * A credential issued by host enrollment is accepted only on a connection to
 * the pinned TLS listener. That listener runs every request inside this
 * scope; the pairing store looks a host-enrolled credential up only while
 * the scope is present and names the identity the credential was issued
 * under. Every other path that checks a credential (the plain listener, the
 * terminal, voice and consent listeners, background work started at boot)
 * runs outside the scope, where such a credential does not exist.
 *
 * The check therefore fails closed: a new way to present a credential
 * refuses host-enrolled credentials until it is deliberately put in scope.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const scope = new AsyncLocalStorage<{ readonly pin: string }>();

/** Runs `run` as a request that arrived over TLS under identity `pin`. */
export function runInPinnedHostScope<T>(pin: string, run: () => T): T {
  return scope.run(Object.freeze({ pin }), run);
}

/** The identity pin of the pinned listener this request arrived on, if any. */
export function pinnedHostScopePin(): string | undefined {
  return scope.getStore()?.pin;
}

/** The mint kinds host enrollment issues. */
export type HostEnrolledMintKind = 'desktop-host' | 'cli-host';

export function isHostEnrolledMintKind(
  kind: string | undefined,
): kind is HostEnrolledMintKind {
  return kind === 'desktop-host' || kind === 'cli-host';
}
