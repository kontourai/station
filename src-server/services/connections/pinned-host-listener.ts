/**
 * The pinned local listener (#6019, `docs/design/local-host-trust.md`): a
 * second listener for the Station app and CLI on this computer, on
 * `127.0.0.1` only, speaking TLS 1.3 with a certificate signed by the home's
 * identity key.
 *
 * A client that pinned that key learns from the handshake that it reached
 * this Station and not something else holding its port. Requests here run
 * inside the pinned-host scope, the only place a credential issued by host
 * enrollment is accepted.
 *
 * The listener serves the same app as the API listener, so the same routes
 * and the same authorization. It exists only while the `pinnedLocalHost`
 * setting is on (it replaced the `pinned-local-host` Feature Preview): the
 * identity key is created, and the port bound, the first time the setting is
 * found on. Turning it off closes the listener.
 */

import { constants as cryptoConstants, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import type { Server as HttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo, Server, Socket } from 'node:net';
import { dirname } from 'node:path';
import type { TLSSocket } from 'node:tls';
import { createAdaptorServer } from '@hono/node-server';
import {
  type HostTlsEndpoint,
  hostTlsEndpointPath,
  parseHostTlsEndpoint,
} from '@kontourai/station-shared/host-enrollment';
import {
  readOwnerOnlyFileSync,
  writeOwnerOnlyFileSync,
} from '@kontourai/station-shared/owner-only-file';
import {
  hardenWindowsPathsTrusted,
  runWindowsTrustCommand,
} from '@kontourai/station-shared/windows-path-trust';
import { HostDeviceProofNonces } from '../../security/host-device-proof.js';
import { HostEnrollmentRequests } from '../../security/host-enrollment-requests.js';
import {
  HOST_LISTENER_CERTIFICATE_LIFETIME_MS,
  type HostIdentity,
  loadOrCreateHostIdentity,
} from '../../security/host-identity.js';
import { HOST_LISTENER_ADDRESS } from '../../security/host-identity-certificate.js';
import {
  markPinnedHostRequest,
  openPinnedHostScope,
  runInPinnedHostScope,
} from '../../security/pinned-host-scope.js';
import {
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
  INTERNAL_PROXY_PEER_HEADER,
} from '../../utils/internal-api-token.js';
import type {
  TerminalUpgradeListener,
  TerminalUpgradeSource,
} from '../terminal/terminal-gateway.js';

/**
 * The refusal while the private connection is off. Station app and CLI
 * releases from before the `pinned-local-host` Feature Preview became the
 * `pinnedLocalHost` setting (2026-12-21) recognize only this code and
 * explain how to turn it back on, so the wire code stays.
 */
export const PINNED_LOCAL_HOST_OFF = {
  success: false,
  code: 'feature_preview_disabled',
  settingsPath:
    '/settings?view=host-runtime&highlight=private-local-connection',
  previewId: 'pinned-local-host',
  setting: 'pinnedLocalHost',
  error:
    'Private connection for the Station app is off. Turn it on in Settings → Host options.',
} as const;

// The address the listener certificate names; a client checks it.
const LISTEN_ADDRESS = HOST_LISTENER_ADDRESS;
/** How often the listener rechecks its switch. */
const CHECK_INTERVAL_MS = 5000;
/** A listener certificate is replaced once it has this long left. */
const RENEW_BEFORE_MS = HOST_LISTENER_CERTIFICATE_LIFETIME_MS / 2;
const SWEEP_INTERVAL_MS = 60_000;
const CLOSE_GRACE_MS = 1000;
const MAX_ENDPOINT_FILE_BYTES = 256;

/**
 * Headers that mean the request did not come straight from a program on
 * this computer, or claims to act as Station itself. Nothing carrying one
 * is served here: a pinned client talks to this listener directly.
 */
const REFUSED_HEADERS = [
  'forwarded',
  'via',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'tailscale-user-login',
  'tailscale-user-name',
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
  INTERNAL_PROXY_PEER_HEADER,
] as const;

/**
 * On Windows a try starts programs that set file rights, and the server stands
 * still until they answer. After a failure it therefore waits before the next
 * try instead of standing still again at every check.
 */
const WINDOWS_RETRY_AFTER_FAILURE_MS = 5 * 60_000;
/** For the same reason shorter than the budget of a one-time caller (#2805). */
const PUBLISH_TRUST_TIMEOUT_MS = 10_000;

/** What the API server provider lends the pinned listener. */
export interface PinnedHostApp {
  fetch(request: Request, env: unknown): Response | Promise<Response>;
  /** Applies the receive limits and keep-alive every API listener has. */
  configure(server: HttpServer): void;
  /** Binds a listener the supervisor does not hold across generations. */
  listen(
    server: Server,
    address: { port: number; host: string },
  ): Promise<unknown>;
  /** Serves terminal upgrades from `source`; returns how to stop. */
  mount?(source: TerminalUpgradeSource): () => void;
}

export interface PinnedHostListenerOptions {
  homeDir: string;
  now?: () => number;
  intervalMs?: number;
  /** The wait after a failed try; 0 tries again at the next check. */
  retryAfterFailureMs?: number;
}

const controllers = new WeakMap<object, PinnedHostListener>();

/**
 * One controller per runtime, shared by the server provider, the routes and
 * the composition that sets its switch. The owner is the configuration
 * loader, which knows the Station home.
 */
export function pinnedHostListenerFor(
  owner: { getProjectHomeDir(): string },
  /** Used only by the call that creates the owner's controller. */
  options: Omit<PinnedHostListenerOptions, 'homeDir'> = {},
): PinnedHostListener {
  let controller = controllers.get(owner);
  if (!controller) {
    controller = new PinnedHostListener({
      ...options,
      homeDir: owner.getProjectHomeDir(),
    });
    controllers.set(owner, controller);
  }
  return controller;
}

function refusal(status: number, code: string, extra: object = {}): Response {
  return new Response(JSON.stringify({ error: { code }, ...extra }), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      connection: 'close',
    },
  });
}

function carriesRefusedHeader(has: (name: string) => boolean): boolean {
  return REFUSED_HEADERS.some(has);
}

/** The voice socket path the pinned listener serves (#6019). */
const PINNED_VOICE_SOCKET_PATH = '/api/voice/socket';

/** A replacement approved for an identity this home no longer has. */
export class PinnedHostIdentityChangedError extends Error {
  constructor() {
    super('The Station identity changed before the replacement ran.');
    this.name = 'PinnedHostIdentityChangedError';
  }
}

export class PinnedHostListener {
  private switchSelected: () => boolean = () => false;
  private voiceUpgrade?: TerminalUpgradeListener;
  private app?: PinnedHostApp;
  private identity?: HostIdentity;
  private requests?: HostEnrollmentRequests;
  private nonces?: HostDeviceProofNonces;
  private server?: HttpServer;
  private unmount?: () => void;
  private notAfter = 0;
  private readonly sockets = new Set<Socket>();
  private timer?: ReturnType<typeof setInterval>;
  private lastSweep = 0;
  private queue: Promise<void> = Promise.resolve();
  private failure?: string;
  /** When the last try failed; turning the setting back on forgets it. */
  private failedAt?: number;
  private environmentId: () => string = () => '';
  private warn?: (message: string, detail?: Record<string, unknown>) => void;

  constructor(private readonly options: PinnedHostListenerOptions) {}

  /** This Station's environment id, which every enrollment must name. */
  bindEnvironment(environmentId: () => string): void {
    this.environmentId = environmentId;
  }

  /** A line for the host log. It is never given key material. */
  bindLog(
    warn: (message: string, detail?: Record<string, unknown>) => void,
  ): void {
    this.warn = warn;
  }

  /**
   * Serves voice upgrades at {@link PINNED_VOICE_SOCKET_PATH}, so the Station
   * app reaches voice over this listener too. Without one, that path is 404.
   */
  setVoiceUpgrade(upgrade: TerminalUpgradeListener | undefined): void {
    this.voiceUpgrade = upgrade;
  }

  /** The setting's current value, read at every check and every request. */
  setSwitch(selected: () => boolean): void {
    this.switchSelected = selected;
    void this.reconcile();
  }

  switchedOn(): boolean {
    try {
      return this.switchSelected();
    } catch {
      return false;
    }
  }

  /** The identity pin, once the listener has been on. */
  pin(): string | undefined {
    return this.identity?.pin;
  }

  /** The port the listener is bound to, while it listens. */
  port(): number | undefined {
    const bound = this.server?.listening ? this.server.address() : null;
    return bound && typeof bound === 'object'
      ? (bound as AddressInfo).port
      : undefined;
  }

  /** Why the listener could not start, at the last attempt. */
  lastFailure(): string | undefined {
    return this.failure;
  }

  /** Host enrollment's request state, while the listener is switched on. */
  enrollment(): HostEnrollmentRequests | undefined {
    return this.switchedOn() ? this.requests : undefined;
  }

  /**
   * The device-proof nonces this opening of the listener issued. A restart,
   * a new identity or turning off the private connection discards them all.
   */
  deviceProofNonces(): HostDeviceProofNonces | undefined {
    return this.switchedOn() && this.server?.listening
      ? this.nonces
      : undefined;
  }

  /** Starts following the switch for the API server provider's app. */
  attach(app: PinnedHostApp): Promise<void> {
    this.app = app;
    clearInterval(this.timer);
    this.timer = setInterval(
      () => void this.reconcile(),
      this.options.intervalMs ?? CHECK_INTERVAL_MS,
    );
    this.timer.unref();
    return this.reconcile();
  }

  /** Closes the listener; the API server provider is stopping. */
  detach(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    this.app = undefined;
    return this.reconcile();
  }

  /**
   * #6019: replaces this home's identity (`host-identity-rotation.ts`) in
   * the queue every reconcile runs in, so nothing reads the key midway and
   * two replacements never overlap.
   *
   * It is approved for one identity: in the queue, before anything changes,
   * the setting must be on and both the identity this listener serves and
   * the key on disk (`onDiskPin`) must still be `expectedPin`. Otherwise it
   * throws {@link PinnedHostIdentityChangedError} having done nothing.
   *
   * Then the listener closes and its connections end at once; the pending
   * challenges, device-proof nonces, leaf key and identity it held are
   * discarded; `replace` runs; and the listener opens again under whatever
   * identity the home now holds, even when `replace` threw.
   */
  replaceIdentity<T>(
    expectedPin: string,
    onDiskPin: () => string | undefined,
    replace: () => T,
  ): Promise<T> {
    const run = this.queue.then(async () => {
      if (
        !this.app ||
        !this.switchedOn() ||
        this.identity?.pin !== expectedPin ||
        onDiskPin() !== expectedPin
      ) {
        throw new PinnedHostIdentityChangedError();
      }
      this.close();
      // No grace: a request on an open connection is served under the pin
      // its connection was opened with.
      for (const socket of this.sockets) socket.destroy();
      this.identity = undefined;
      this.requests = undefined;
      try {
        return replace();
      } finally {
        await this.reconcileNow();
      }
    });
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Applies the current setting now. Resolves when it has settled. */
  reconcile(): Promise<void> {
    const run = this.queue.then(() => this.reconcileNow());
    this.queue = run.catch(() => undefined);
    return this.queue;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private pausesAfterFailure(): boolean {
    if (this.failedAt === undefined) return false;
    const pause =
      this.options.retryAfterFailureMs ??
      (process.platform === 'win32' ? WINDOWS_RETRY_AFTER_FAILURE_MS : 0);
    const since = this.now() - this.failedAt;
    // A clock that was set back must not lengthen the pause.
    return since >= 0 && since < pause;
  }

  private async reconcileNow(): Promise<void> {
    const app = this.app;
    if (!app || !this.switchedOn()) {
      this.failedAt = undefined;
      this.close();
      return;
    }
    if (this.pausesAfterFailure()) return;
    try {
      if (!this.identity) {
        this.identity = loadOrCreateHostIdentity(this.options.homeDir, {
          now: () => new Date(this.now()),
        });
      }
      if (!this.requests) {
        const identity = this.identity;
        this.requests = new HostEnrollmentRequests({
          homeDir: this.options.homeDir,
          pin: () => identity.pin,
          environmentId: () => this.environmentId(),
          now: () => this.now(),
        });
        this.requests.prepare();
        this.lastSweep = this.now();
      } else if (this.now() - this.lastSweep >= SWEEP_INTERVAL_MS) {
        this.requests.sweep();
        this.lastSweep = this.now();
      }
      if (this.server?.listening) {
        if (this.notAfter - this.now() < RENEW_BEFORE_MS) this.renew();
        return;
      }
      await this.open(app, this.identity);
      this.failure = undefined;
      this.failedAt = undefined;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'unknown failure';
      if (message !== this.failure) {
        this.warn?.('Pinned local listener could not start', {
          reason: message,
        });
      }
      this.failure = message;
      this.failedAt = this.now();
      this.close();
    }
  }

  private tlsOptions(identity: HostIdentity) {
    const listener = identity.issueListenerCertificate(new Date(this.now()));
    this.notAfter = listener.notAfter.getTime();
    return {
      key: listener.key,
      cert: listener.cert,
      minVersion: 'TLSv1.3' as const,
      maxVersion: 'TLSv1.3' as const,
      // No session tickets, and Node keeps no server session cache of its
      // own, so every connection is a full handshake against the key.
      secureOptions: cryptoConstants.SSL_OP_NO_TICKET,
      ALPNProtocols: ['http/1.1'],
      requestCert: false,
    };
  }

  /** Replaces the listener certificate in place; open connections keep theirs. */
  private renew(): void {
    const identity = this.identity;
    const server = this.server as
      | (HttpServer & { setSecureContext?: (options: object) => void })
      | undefined;
    if (!identity || !server?.setSecureContext) return;
    server.setSecureContext(this.tlsOptions(identity));
  }

  private async open(
    app: PinnedHostApp,
    identity: HostIdentity,
  ): Promise<void> {
    const pin = identity.pin;
    // Names this opening: what it issues is not honored by the next one.
    const generation = randomUUID();
    const server = createAdaptorServer({
      fetch: (request: Request, env: unknown) => {
        if (!this.switchedOn()) {
          const { code, previewId, setting } = PINNED_LOCAL_HOST_OFF;
          return refusal(404, code, { code, previewId, setting });
        }
        if (carriesRefusedHeader((name) => request.headers.has(name))) {
          return refusal(400, 'direct_connection_required');
        }
        // The scope ends with the connection that carried the request, so
        // nothing created while handling it stays pinned afterwards.
        const pinned = openPinnedHostScope(pin, generation);
        markPinnedHostRequest(request, pin, generation);
        const outgoing = (
          env as { outgoing?: { once(event: 'close', end: () => void): void } }
        ).outgoing;
        if (!outgoing) {
          // No response object to follow: pinned for the handler alone.
          return runInPinnedHostScope(
            pin,
            () => app.fetch(request, env),
            generation,
          );
        }
        outgoing.once('close', pinned.end);
        return pinned.run(() => app.fetch(request, env));
      },
      hostname: LISTEN_ADDRESS,
      createServer: createHttpsServer,
      serverOptions: this.tlsOptions(identity),
    }) as HttpServer;
    app.configure(server);
    server.on('secureConnection', (socket: TLSSocket) => {
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
    });
    // A failed handshake is the listener working: say nothing, hold nothing.
    server.on('tlsClientError', (_error: Error, socket: Socket) =>
      socket.destroy(),
    );
    const previous = this.publishedPort();
    try {
      await app.listen(server, { port: previous ?? 0, host: LISTEN_ADDRESS });
    } catch (error) {
      if (previous === undefined) throw error;
      // The port this home used last is taken; any free one will do.
      await app.listen(server, { port: 0, host: LISTEN_ADDRESS });
    }
    this.server = server;
    this.nonces = new HostDeviceProofNonces({ now: () => this.now() });
    if (app.mount) {
      // Terminal upgrades pass the same checks as requests before they
      // reach the gateway, and run in the same scope.
      const gateway = new Set<TerminalUpgradeListener>();
      const unmountGateway = app.mount({
        on: (_event, listener) => gateway.add(listener),
        off: (_event, listener) => gateway.delete(listener),
      });
      const onUpgrade: TerminalUpgradeListener = (request, socket, head) => {
        if (
          !this.switchedOn() ||
          carriesRefusedHeader((name) => request.headers[name] !== undefined)
        ) {
          socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
          return;
        }
        const pinned = openPinnedHostScope(pin, generation);
        socket.once('close', pinned.end);
        const path = new URL(request.url ?? '/', 'https://127.0.0.1').pathname;
        const voice = this.voiceUpgrade;
        pinned.run(() => {
          // Voice has its own sessions; every other upgrade is the
          // terminal gateway's to admit or refuse.
          if (path === PINNED_VOICE_SOCKET_PATH) {
            if (voice) voice(request, socket, head);
            else
              socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
            return;
          }
          for (const listener of gateway) listener(request, socket, head);
        });
      };
      server.on('upgrade', onUpgrade);
      this.unmount = () => {
        server.off('upgrade', onUpgrade);
        unmountGateway();
      };
    }
    this.publish();
  }

  private close(): void {
    const server = this.server;
    this.server = undefined;
    this.unmount?.();
    this.unmount = undefined;
    this.requests?.clear();
    this.nonces?.clear();
    this.nonces = undefined;
    if (!server) return;
    this.unpublish();
    if (!server.listening) return;
    server.close();
    // Requests in flight get a moment; whatever is left is ended.
    const sockets = [...this.sockets];
    setTimeout(() => {
      for (const socket of sockets) socket.destroy();
    }, CLOSE_GRACE_MS).unref();
  }

  private publishedPort(): number | undefined {
    try {
      return (
        parseHostTlsEndpoint(
          JSON.parse(
            readOwnerOnlyFileSync(
              hostTlsEndpointPath(this.options.homeDir),
              MAX_ENDPOINT_FILE_BYTES,
            ).toString('utf8'),
          ),
        )?.tlsPort ?? undefined
      );
    } catch {
      return undefined;
    }
  }

  /** Tells clients on this computer where the listener is. A hint only. */
  private publish(): void {
    const tlsPort = this.port();
    if (tlsPort === undefined) return;
    const path = hostTlsEndpointPath(this.options.homeDir);
    const record: HostTlsEndpoint = {
      schemaVersion: 1,
      tlsPort,
      ownerPid: process.pid,
    };
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeOwnerOnlyFileSync(path, Buffer.from(JSON.stringify(record), 'utf8'), {
      // The app reads it on Windows only when folder and file are this user's
      // alone. One call for both, since each one starts a program there. The
      // empty file is made before its folder is protected: right only because
      // it never holds a secret, and the app checks the certificate behind the
      // port. A secret would need its folder protected first.
      protect: (temporaryPath) =>
        hardenWindowsPathsTrusted(
          (command, args) =>
            runWindowsTrustCommand(command, args, {
              timeout: PUBLISH_TRUST_TIMEOUT_MS,
            }),
          [
            { kind: 'directory', path: dirname(path) },
            { kind: 'file', path: temporaryPath },
          ],
        ),
    });
  }

  private unpublish(): void {
    const path = hostTlsEndpointPath(this.options.homeDir);
    try {
      const record = parseHostTlsEndpoint(
        JSON.parse(
          readOwnerOnlyFileSync(path, MAX_ENDPOINT_FILE_BYTES).toString('utf8'),
        ),
      );
      // Only this process's record: a newer generation may have replaced it.
      if (record?.ownerPid === process.pid) rmSync(path, { force: true });
    } catch {
      // Absent or unreadable: nothing of ours to remove.
    }
  }
}
