/**
 * #2377 slice C2b: the one seam through which DELEGATION DISPATCH reaches
 * another Station (a saved SSH Environment or a directly reachable peer):
 * every dispatch-family request (delegate, message, continue, respond,
 * interrupt, list, observe, options) to another Station starts from a target
 * minted here and is bounded by it. It is not the only reader of the outbound
 * peer-credential store: session analytics, remote message search,
 * home-authority room binding and the fleet probe read it in-process too,
 * each for its own server-side peer call.
 *
 * It is built only by runtime composition (`runtime-routes.ts`, and the
 * runtime's own server-driven turns) from the in-process SSH service and
 * the outbound peer-credential store, and handed to the dispatch code
 * (`station-control-delegation.ts`) next to the orchestration service. A
 * station-control tool never receives one: it sends its target to this
 * Station's own route, which applies the caller's scope (slice C2a) and then
 * resolves the remote hop here. So no tool process holds a peer bearer, and
 * no HTTP route hands one out.
 *
 * Only `resolve` mints a dispatch target. It answers the reachable
 * address of a saved Environment and the headers this Station presents
 * there, and the bound on each request (`requestOptions.timeoutMs`); every
 * remote request the dispatch code makes starts from a target this seam
 * minted (`isRemoteStationTarget`). Later remote work (#2875,
 * provider-neutral workspace preparation) resolves through the same call.
 */

import { createHash } from 'node:crypto';
import {
  type PeerStationReadiness,
  stationReadinessReason,
} from '@kontourai/station-contracts/environment-security';
import { errorMessage } from '../../utils/error-message.js';
import type { PeerCredentialStore } from '../peers/peer-credential-store.js';
import type { PeerReadinessService } from '../peers/peer-readiness-service.js';
import type {
  SshEnvironmentService,
  SshEnvironmentView,
} from '../ssh/ssh-environment-service.js';

export const AMBIGUOUS_SSH_DESTINATION =
  'Multiple SSH folders point to this Station. In Computers, remove the extra entries and keep the folder you want to use.';

/** A reachable other Station, as this Station addresses it. */
export interface RemoteStationTarget {
  /** `ssh`: over a verified SSH tunnel. `peer`: directly, with a bearer. */
  readonly kind: 'ssh' | 'peer';
  /** A loopback tunnel origin (`ssh`) or the peer's pinned origin. */
  readonly apiBase: string;
  readonly environmentId: string;
  readonly environmentName: string;
  /** Direct peers only. The dispatch picker must confirm the same inventory entry. */
  readonly peerUpdatedAt?: number;
  /** `ssh` only: the project path the SSH profile verified. */
  readonly projectPath?: string;
  /** `ssh` only: the remote home the SSH profile verified. */
  readonly remoteHome?: string;
  /**
   * How every request to this target is made. `headers`: the outbound peer
   * bearer when one is provisioned for the Environment (always, for `peer`;
   * empty for an SSH tunnel without one). `timeoutMs`: the route-owned
   * bound on each request, fixed when the forwarder was built. The SDK
   * fetchers read it as their per-call deadline and this module's
   * `fetchRemoteStation` as its own, so no request to another Station goes
   * out unbounded.
   */
  readonly requestOptions: {
    readonly headers: Record<string, string>;
    readonly timeoutMs: number;
  };
}

export function peerGrantBinding(
  target: Pick<RemoteStationTarget, 'apiBase' | 'environmentId'> & {
    kind: RemoteStationTarget['kind'] | 'current';
    requestOptions?: Pick<RemoteStationTarget['requestOptions'], 'headers'>;
  },
): string | undefined {
  if (target.kind !== 'peer') return;
  const authorization = new Headers(target.requestOptions?.headers).get(
    'authorization',
  );
  if (!authorization?.startsWith('Bearer ')) return;
  return createHash('sha256')
    .update(
      JSON.stringify([target.environmentId, target.apiBase, authorization]),
    )
    .digest('hex');
}

export interface RemoteStationForwarder {
  /** Only a forwarder with a saved peer store can identify a retained attempt offline. */
  readPeerBinding?(environmentId: string):
    | {
        grantBinding: string;
        peerUpdatedAt: number;
      }
    | undefined;

  /**
   * Resolve a saved Environment to a reachable target. An SSH profile wins
   * over a peer credential for the same Environment; a peer credential is
   * used only when no SSH profile names it at all. Throws a caller-safe
   * error when neither can be reached; never returns a target for this
   * Station itself (the caller answers that one).
   */
  resolve(
    environmentId: string,
    requestedProjectPath?: string,
    options?: {
      peerOnly?: boolean;
      /** Only this saved SSH entry will do. Never another entry or a peer. */
      sshProfileId?: string;
    },
  ): Promise<RemoteStationTarget>;
}

export class RemoteStationPeerRequiredError extends Error {
  constructor() {
    super('The selected Station must be a saved peer.');
    this.name = 'RemoteStationPeerRequiredError';
  }
}

/** The saved SSH entry the caller reviewed no longer names this Station. */
export class RemoteStationSshEntryChangedError extends Error {
  constructor() {
    super('The selected SSH entry was replaced or removed.');
    this.name = 'RemoteStationSshEntryChangedError';
  }
}

/**
 * The bound on ONE request this Station makes to another Station on a
 * caller's behalf. The route owns it: a station-control tool's own call to
 * this Station carries no timeout, so a slow peer is reported by the route
 * (as the dispatch error, `isError` at the tool) and the tool never aborts
 * first. It sits under the shortest MCP client tool-call limit we know of
 * (60 s), so the route's answer arrives before a client gives up.
 * `STATION_REMOTE_REQUEST_TIMEOUT_MS` overrides it (1..600000; anything else
 * is refused, not clamped).
 */
export const REMOTE_STATION_REQUEST_TIMEOUT_MS = 30_000;
const REMOTE_STATION_REQUEST_TIMEOUT_ENV = 'STATION_REMOTE_REQUEST_TIMEOUT_MS';
const MAX_REMOTE_STATION_REQUEST_TIMEOUT_MS = 600_000;

export function remoteStationRequestTimeoutMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env[REMOTE_STATION_REQUEST_TIMEOUT_ENV];
  if (raw === undefined || raw === '') return REMOTE_STATION_REQUEST_TIMEOUT_MS;
  const value = /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
  if (
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_REMOTE_STATION_REQUEST_TIMEOUT_MS
  ) {
    throw new Error(
      `${REMOTE_STATION_REQUEST_TIMEOUT_ENV} must be an integer from 1 to ${MAX_REMOTE_STATION_REQUEST_TIMEOUT_MS}`,
    );
  }
  return value;
}

/** Another Station did not answer one request within the route's bound. */
export class RemoteStationTimeoutError extends Error {
  /**
   * @param mutation whether the request could have changed state there (a
   * write whose answer never finished arriving): then the outcome is unknown,
   * not failed, and the message says the change may still have been applied.
   */
  constructor(
    readonly timeoutMs: number,
    readonly mutation = false,
  ) {
    const seconds = Math.ceil(timeoutMs / 1000);
    super(
      `The selected Station did not answer within ${seconds} second${seconds === 1 ? '' : 's'}${
        mutation ? '; the change may still have been applied' : ''
      }`,
    );
    this.name = 'RemoteStationTimeoutError';
  }
}

/**
 * In-process only: names a `Response` that came from another Station through
 * {@link fetchRemoteStation}. It never reaches a client; the runtime's
 * envelope marker middleware (`installStationEnvelopeMarker`) removes it.
 */
export const RELAYED_RESPONSE_HEADER = 'x-station-relayed-response';

/**
 * `fetch` for a request to another Station, bounded by the target's
 * `timeoutMs`, headers and body alike. A timeout is reported as
 * `RemoteStationTimeoutError`; any other failure is rethrown.
 */
export async function fetchRemoteStation(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const method = (init.method ?? 'GET').toUpperCase();
  const mutation = method !== 'GET' && method !== 'HEAD';
  const signal = init.signal
    ? AbortSignal.any([init.signal, timeout])
    : timeout;
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal });
  } catch (error) {
    if (timeout.aborted)
      throw new RemoteStationTimeoutError(timeoutMs, mutation);
    throw error;
  }
  // Read the body under the same bound, so a peer that sends headers and
  // then stalls is reported the same way.
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    if (timeout.aborted)
      throw new RemoteStationTimeoutError(timeoutMs, mutation);
    throw error;
  }
  const nullBody = [101, 204, 205, 304].includes(response.status);
  // #2842: whatever the other Station sent, this response is a relay. The
  // runtime's envelope marker middleware reads this header and never puts
  // this Station's marker on it (and removes the peer's), so a route that
  // returned this response as it is could not present a peer's answer as
  // this Station's own. Set last, so a peer cannot unset it.
  const headers = new Headers(response.headers);
  headers.set(RELAYED_RESPONSE_HEADER, '1');
  return new Response(nullBody ? null : text, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** A live response owns its upstream until completion, cancellation or authority loss. */
export async function streamRemoteStation(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  current: () => boolean,
): Promise<Response> {
  const abort = new AbortController();
  const assertCurrent = () => {
    if (!current() || init.signal?.aborted || abort.signal.aborted)
      throw new Error('Station response authority ended');
  };
  let timedOut = false;
  const deadline = setTimeout(() => {
    timedOut = true;
    abort.abort();
  }, timeoutMs);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let closed = false;
  let output: ReadableStreamDefaultController<Uint8Array> | undefined;
  let idle: ReturnType<typeof setInterval> | undefined;
  const cleanup = () => {
    clearTimeout(deadline);
    if (idle !== undefined) clearInterval(idle);
    init.signal?.removeEventListener('abort', disconnected);
  };
  const stop = (reason: unknown) => {
    if (closed) return;
    closed = true;
    cleanup();
    abort.abort(reason);
    void reader
      ?.cancel(reason)
      .catch(() => {})
      .finally(() => reader?.releaseLock());
    output?.error(reason);
  };
  const disconnected = () => stop(new Error('Station client disconnected'));
  init.signal?.addEventListener('abort', disconnected, { once: true });
  try {
    assertCurrent();
    const response = await fetch(url, {
      ...init,
      signal: abort.signal,
      redirect: 'error',
      credentials: 'omit',
    });
    clearTimeout(deadline);
    assertCurrent();
    const headers = new Headers(response.headers);
    headers.set(RELAYED_RESPONSE_HEADER, '1');
    if (!response.body) {
      closed = true;
      cleanup();
      return new Response(null, { status: response.status, headers });
    }
    reader = response.body.getReader();
    const body = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          output = controller;
          // Revocation must also cut a peer that has gone idle indefinitely.
          idle = setInterval(() => {
            try {
              assertCurrent();
            } catch (error) {
              stop(error);
            }
          }, 250);
          idle.unref();
        },
        async pull(controller) {
          if (closed) return;
          try {
            assertCurrent();
            const next = await reader!.read();
            if (closed) return;
            assertCurrent();
            if (next.done) {
              closed = true;
              cleanup();
              reader!.releaseLock();
              controller.close();
            } else {
              controller.enqueue(next.value);
            }
          } catch (error) {
            stop(error);
          }
        },
        cancel(reason) {
          output = undefined;
          stop(reason);
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch (error) {
    stop(error);
    if (timedOut)
      throw new RemoteStationTimeoutError(
        timeoutMs,
        !['GET', 'HEAD'].includes(init.method ?? 'GET'),
      );
    throw error;
  }
}

/** Bounded binary/JSON replies use the live guard without decoding attachment bytes. */
export async function fetchRemoteStationBytes(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  current: () => boolean,
  maxBytes: number,
): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await streamRemoteStation(
    url,
    {
      ...init,
      signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    },
    timeoutMs,
    current,
  );
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    if (reader)
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        total += next.value.byteLength;
        if (total > maxBytes)
          throw new Error('Station response exceeded its byte limit');
        chunks.push(next.value);
      }
    if (!current()) throw new Error('Station response authority ended');
  } catch (error) {
    await reader?.cancel(error).catch(() => {});
    throw error;
  } finally {
    reader?.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const headers = new Headers(response.headers);
  headers.set('Content-Length', String(total));
  return new Response(
    [204, 205, 304].includes(response.status) ? null : bytes,
    {
      status: response.status,
      statusText: response.statusText,
      headers,
    },
  );
}

const minted = new WeakSet<object>();

/** True only for a target this seam produced. */
export function isRemoteStationTarget(
  value: unknown,
): value is RemoteStationTarget {
  return typeof value === 'object' && value !== null && minted.has(value);
}

function mint(target: RemoteStationTarget): RemoteStationTarget {
  const frozen = Object.freeze({ ...target });
  minted.add(frozen);
  return frozen;
}

/**
 * A paired Station whose fresh handshake says it cannot take work now. An
 * `unconfirmed` answer that is not an identity mismatch is not refused here:
 * something answered, and the real call reports what it is.
 */
function peerReadinessRefusesDispatch(
  readiness: Pick<PeerStationReadiness, 'status' | 'reason'>,
): boolean {
  return (
    readiness.status === 'recovering' ||
    readiness.status === 'unreachable' ||
    readiness.reason === 'identity-mismatch'
  );
}

/** Refusal raised before any remote call to a peer that is not ready. */
export class PeerStationNotReadyError extends Error {
  readonly readiness: PeerStationReadiness;
  constructor(name: string, readiness: PeerStationReadiness) {
    super(
      `Paired Station '${name}' is not ready: ${
        stationReadinessReason(readiness) ?? readiness.status
      }`,
    );
    this.name = 'PeerStationNotReadyError';
    this.readiness = readiness;
  }
}

/** No SSH profile names the Environment at all (the only peer fallback). */
const SSH_ENVIRONMENT_NOT_FOUND_MESSAGE =
  'The selected environment is not a saved, verified SSH environment';

function requireLoopbackTunnel(value: string | undefined): string {
  if (!value) {
    throw new Error('SSH environment did not provide a verified tunnel');
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('SSH environment returned an invalid tunnel');
  }
  if (
    parsed.protocol !== 'http:' ||
    !['127.0.0.1', '::1', '[::1]'].includes(parsed.hostname) ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('SSH environment returned a non-loopback tunnel');
  }
  return parsed.origin;
}

export interface RemoteStationForwarderDependencies {
  readonly ssh: Pick<SshEnvironmentService, 'list' | 'connect'>;
  readonly peers: Pick<PeerCredentialStore, 'get'>;
  /**
   * When composed, a peer is probed (its public handshake, no credential)
   * before a target is minted, and a peer that is `recovering`,
   * `unreachable`, or answers as a different Station is refused at once
   * with that reason instead of timing out on the first remote call. A
   * cached `online` answer is reused; a refusal is always a fresh probe.
   */
  readonly readiness?: Pick<PeerReadinessService, 'probe'>;
  /** Where a failed credential read is reported (it never fails the hop). */
  readonly warn?: (message: string) => void;
  /** Where `STATION_REMOTE_REQUEST_TIMEOUT_MS` is read (default: the process). */
  readonly env?: NodeJS.ProcessEnv;
}

export function createRemoteStationForwarder(
  deps: RemoteStationForwarderDependencies,
): RemoteStationForwarder {
  // Read once, here: an invalid override fails the composition that builds
  // the forwarder (startup), with its own message, instead of surfacing
  // later as a generic dispatch failure.
  const timeoutMs = remoteStationRequestTimeoutMs(deps.env);
  type Peer = NonNullable<ReturnType<typeof deps.peers.get>>;
  const sshProfiles = (environmentId: string) =>
    deps.ssh
      .list()
      .filter((view) => view.profile.environmentId === environmentId);
  const readPeer = (environmentId: string) => {
    try {
      return deps.peers.get(environmentId);
    } catch {
      throw new Error('The selected peer environment is unavailable');
    }
  };
  // A handshake, SSH connection or project lookup can outlive the saved
  // connection. Never substitute the next credential, including on retries.
  const assertCurrent = (peer: Peer) => {
    const current = readPeer(peer.environmentId);
    if (
      !current ||
      current.credential !== peer.credential ||
      current.apiBase !== peer.apiBase ||
      current.updatedAt !== peer.updatedAt ||
      current.scope !== peer.scope
    )
      throw new Error('The task connection changed. Select the Station again.');
  };
  const peerHeaders = (peer: Peer) =>
    Object.freeze({
      get Authorization() {
        assertCurrent(peer);
        return `Bearer ${peer.credential}`;
      },
    });

  const connectSsh = async (
    saved: SshEnvironmentView,
    environmentId: string,
    requestedProjectPath: string | undefined,
  ): Promise<RemoteStationTarget> => {
    if (!saved.profile.verifiedProjectPath) {
      // Deliberately not the not-found message: a present but unverified
      // profile reports its own failure and never falls through to a peer.
      throw new Error(
        'The selected SSH environment is not yet verified; verify it before delegating work',
      );
    }
    if (
      requestedProjectPath &&
      requestedProjectPath !== saved.profile.verifiedProjectPath
    ) {
      throw new Error(
        'The requested project path does not match the verified SSH environment binding',
      );
    }
    // The outbound peer credential, when one is provisioned for this
    // Environment, rides the tunnel too, so the remote runtime enforces its
    // scope. A failed read keeps the tunnel usable (its protected calls then
    // fail with the remote's 401) and is reported, never silent.
    let peer: Peer | null = null;
    try {
      peer = deps.peers.get(environmentId);
    } catch (error) {
      deps.warn?.(
        `[remote-station-forwarder] peer credential lookup failed for environmentId=${environmentId}; ` +
          `the SSH-tunneled target carries no credential: ${errorMessage(
            error,
          )}`,
      );
    }
    let view: SshEnvironmentView;
    try {
      view = await deps.ssh.connect(saved.profile.id);
    } catch (error) {
      throw new Error(
        error instanceof Error && error.message
          ? error.message
          : 'The selected SSH environment could not be connected',
      );
    }
    const current = sshProfiles(environmentId);
    if (
      current.length !== 1 ||
      [current[0], view].some(
        (candidate) =>
          candidate?.profile.id !== saved.profile.id ||
          candidate.profile.environmentId !== environmentId ||
          candidate.profile.hostIdentity !== saved.profile.hostIdentity ||
          candidate.profile.verifiedProjectPath !==
            saved.profile.verifiedProjectPath,
      )
    ) {
      throw new Error(
        'The SSH environment binding changed while connecting; select it again',
      );
    }
    if (view.state.phase !== 'connected') {
      throw new Error(
        ('action' in view.state && view.state.action) ||
          `The selected SSH environment is not ready (${view.state.phase})`,
      );
    }
    const localUrl =
      'localUrl' in view.state ? (view.state.localUrl as string) : undefined;
    const apiBase = requireLoopbackTunnel(localUrl);
    if (peer) assertCurrent(peer);
    return mint({
      kind: 'ssh',
      apiBase,
      environmentId,
      environmentName: view.profile.name,
      projectPath: view.profile.verifiedProjectPath ?? undefined,
      ...(view.profile.remoteHome
        ? { remoteHome: view.profile.remoteHome }
        : {}),
      requestOptions: { headers: peer ? peerHeaders(peer) : {}, timeoutMs },
    });
  };

  return {
    readPeerBinding(environmentId) {
      if (sshProfiles(environmentId).length) return;
      const peer = readPeer(environmentId);
      if (!peer) return;
      const grantBinding = peerGrantBinding({
        kind: 'peer',
        environmentId,
        apiBase: peer.apiBase,
        requestOptions: { headers: peerHeaders(peer) },
      });
      if (grantBinding) return { grantBinding, peerUpdatedAt: peer.updatedAt };
    },
    async resolve(environmentId, requestedProjectPath, options) {
      const [saved, other] = sshProfiles(environmentId);
      // Only an absent SSH profile may fall back to a direct peer. Do not
      // interpret a connection error's text as permission to change routes.
      if (saved) {
        if (options?.peerOnly) throw new RemoteStationPeerRequiredError();
        // A Station id identifies the remote home, not an SSH folder.
        if (other) throw new Error(AMBIGUOUS_SSH_DESTINATION);
        // An entry's id is minted once, and a verified entry never changes
        // its host, Station or folder. `connectSsh` uses this same entry.
        if (
          options?.sshProfileId !== undefined &&
          saved.profile.id !== options.sshProfileId
        )
          throw new RemoteStationSshEntryChangedError();
        return connectSsh(saved, environmentId, requestedProjectPath);
      }
      if (options?.sshProfileId !== undefined)
        throw new RemoteStationSshEntryChangedError();
      const peer = readPeer(environmentId);
      if (!peer) {
        if (options?.peerOnly) throw new RemoteStationPeerRequiredError();
        throw new Error(SSH_ENVIRONMENT_NOT_FOUND_MESSAGE);
      }
      if (deps.readiness) {
        const readiness = await deps.readiness.probe(
          { environmentId, apiBase: peer.apiBase },
          { revalidateFailures: true },
        );
        assertCurrent(peer);
        if (peerReadinessRefusesDispatch(readiness))
          throw new PeerStationNotReadyError(
            peer.label || peer.apiBase,
            readiness,
          );
      }
      return mint({
        kind: 'peer',
        apiBase: peer.apiBase,
        environmentId,
        environmentName: peer.label || peer.apiBase,
        peerUpdatedAt: peer.updatedAt,
        requestOptions: {
          headers: peerHeaders(peer),
          timeoutMs,
        },
      });
    },
  };
}
