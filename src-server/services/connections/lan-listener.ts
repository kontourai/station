import type { Server as HttpServer } from 'node:http';
import type { AddressInfo, Server, Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import type {
  AppConfig,
  LanListenerStatus,
} from '@kontourai/station-contracts/config';

/** One private IPv4 address of a network interface. */
export interface LanInterfaceAddress {
  name: string;
  address: string;
}

/** An RFC 1918 IPv4 address: what a device on the same Wi-Fi can reach. */
export function isPrivateIpv4(address: string): boolean {
  return (
    address.startsWith('10.') ||
    address.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(address)
  );
}

/** This computer's private IPv4 addresses, one entry per interface address. */
export function privateLanInterfaces(): LanInterfaceAddress[] {
  return Object.entries(networkInterfaces()).flatMap(([name, entries]) =>
    (entries ?? [])
      .filter(
        (entry) =>
          !entry.internal &&
          entry.family === 'IPv4' &&
          isPrivateIpv4(entry.address),
      )
      .map((entry) => ({ name, address: entry.address })),
  );
}

/** A listener that accepts connections only from this computer. */
export function isLoopbackListener(bound: AddressInfo): boolean {
  return (
    bound.address === '::1' ||
    bound.address.startsWith('127.') ||
    bound.address === '::ffff:127.0.0.1'
  );
}

/**
 * What the API server provider lends the Wi-Fi listener: the primary
 * listener, whose port each Wi-Fi listener shares, and how to make and bind
 * another HTTP server for the same app, with the same authorization
 * middleware, terminal capacity and drain tracking.
 */
export interface LanListenerHost {
  readonly primary: Server;
  createServer(): HttpServer;
  listen(
    server: Server,
    address: { port: number; host: string },
  ): Promise<unknown>;
}

/** How often the listener rechecks the network and the preview. */
const CHECK_INTERVAL_MS = 5000;
/** How long a closed Wi-Fi listener lets a request in flight finish. */
const CLOSE_GRACE_MS = 1000;

const controllers = new WeakMap<object, LanListeners>();

/** One owner shared by the API server provider and the configuration route. */
export function lanListenersFor(owner: object): LanListeners {
  let controller = controllers.get(owner);
  if (!controller) {
    controller = new LanListeners();
    controllers.set(owner, controller);
  }
  return controller;
}

/**
 * The Wi-Fi listener (#6048): when the operator turns on
 * `lanListenerEnabled` and the `lan-listener` Feature Preview is on, a
 * Station whose API listener accepts only local connections (the desktop
 * app's `127.0.0.1`) also listens on each of this computer's private IPv4
 * addresses, on the same port. Never on a wildcard address, and never while
 * the managed policy forbids remote clients.
 *
 * The primary listener stays where it is: lifecycle and operator credentials
 * keep requiring a loopback socket, which a peer on a Wi-Fi listener never
 * presents. Addresses that appear or go away (another network, waking from
 * sleep) are followed every few seconds.
 */
export class LanListeners {
  private enabled = false;
  private previewSelected: () => boolean = () => false;
  private managedRefusal?: string;
  private host?: LanListenerHost;
  private readonly listening = new Map<string, Server>();
  /** Every connection a Wi-Fi listener accepted, so closing one ends them. */
  private readonly sockets = new WeakMap<Server, Set<Socket>>();
  /** Why an address could not be listened on, at the last attempt. */
  private readonly failures = new Map<string, string>();
  private readonly changeListeners = new Set<() => void>();
  private timer?: ReturnType<typeof setInterval>;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly options: {
      interfaces?: () => LanInterfaceAddress[];
      intervalMs?: number;
    } = {},
  ) {}

  /** The preview's selector, read at every reconcile; never cached. */
  setPreview(selected: () => boolean): void {
    this.previewSelected = selected;
    void this.reconcile();
  }

  previewEnabled(): boolean {
    try {
      return this.previewSelected();
    } catch {
      return false;
    }
  }

  /**
   * #4519: the managed policy allows no remote clients. The listener stays
   * closed whatever the configuration says, and the configuration route
   * refuses turning it on.
   */
  refuseByManagedPolicy(message: string): void {
    this.managedRefusal = message;
    void this.reconcile();
  }

  managedPolicyRefusal(): string | undefined {
    return this.managedRefusal;
  }

  configure(config: Pick<AppConfig, 'lanListenerEnabled'>): Promise<void> {
    const enabled = config.lanListenerEnabled === true;
    if (enabled === this.enabled) return this.queue;
    this.enabled = enabled;
    return this.reconcile();
  }

  /** Starts following the network for the API server provider's primary listener. */
  attach(host: LanListenerHost): Promise<void> {
    this.host = host;
    clearInterval(this.timer);
    this.timer = setInterval(
      () => void this.reconcile(),
      this.options.intervalMs ?? CHECK_INTERVAL_MS,
    );
    this.timer.unref();
    return this.reconcile();
  }

  /** Closes every Wi-Fi listener; the API server provider is stopping. */
  detach(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    this.host = undefined;
    return this.reconcile();
  }

  /** Called whenever the set of Wi-Fi listeners changes. */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /** The listening Wi-Fi listeners, by address. */
  servers(): ReadonlyMap<string, Server> {
    return new Map(
      [...this.listening].filter(([, server]) => server.listening),
    );
  }

  /** The port every Wi-Fi listener shares, while any listens. */
  port(): number | undefined {
    for (const server of this.servers().values()) {
      const bound = server.address();
      if (bound && typeof bound === 'object') return bound.port;
    }
    return undefined;
  }

  /** `undefined` while the preview is off, so its status is not reported. */
  snapshot(): LanListenerStatus | undefined {
    if (!this.previewEnabled()) return undefined;
    if (this.managedRefusal !== undefined)
      return {
        state: 'disabled',
        message: this.managedRefusal,
        managedPolicy: true,
      };
    const primary = this.primaryAddress();
    if (primary && !isLoopbackListener(primary))
      return {
        state: 'not-needed',
        message: 'This Station already accepts connections from the network.',
      };
    if (!this.enabled)
      return {
        state: 'disabled',
        message: 'Only this computer can connect.',
      };
    if (!primary)
      return {
        state: 'unavailable',
        message: 'The Station listener is not running.',
      };
    const servers = this.servers();
    if (servers.size > 0)
      return {
        state: 'listening',
        message: `Devices on this network can connect over unencrypted HTTP at ${[
          ...servers.keys(),
        ]
          .map((address) => `${address}:${this.port()}`)
          .join(', ')}.`,
        port: this.port(),
        addresses: [...servers.keys()],
      };
    const failure = [...this.failures.values()][0];
    return {
      state: 'unavailable',
      message:
        failure ??
        'No private network connection to listen on. Check the Wi-Fi or Ethernet connection.',
    };
  }

  private primaryAddress(): AddressInfo | undefined {
    const bound = this.host?.primary.address();
    return bound && typeof bound === 'object' ? bound : undefined;
  }

  /** The addresses to listen on now; none unless every condition holds. */
  private desired(): Map<string, number> {
    const primary = this.primaryAddress();
    if (
      !primary ||
      !isLoopbackListener(primary) ||
      !this.enabled ||
      this.managedRefusal !== undefined ||
      !this.previewEnabled()
    )
      return new Map();
    const interfaces = (this.options.interfaces ?? privateLanInterfaces)();
    return new Map(
      interfaces
        .filter((entry) => isPrivateIpv4(entry.address))
        .map((entry) => [entry.address, primary.port]),
    );
  }

  private reconcile(): Promise<void> {
    this.queue = this.queue
      .then(() => this.reconcileNow())
      .catch(() => undefined);
    return this.queue;
  }

  private async reconcileNow(): Promise<void> {
    const host = this.host;
    const desired = this.desired();
    let changed = false;
    for (const [address, server] of [...this.listening]) {
      if (desired.has(address) && server.listening && host) continue;
      this.listening.delete(address);
      changed = true;
      // One closed elsewhere (a supervisor drain) lets its connections
      // finish there; this owner ends only what it closes itself.
      if (server.listening) this.close(server);
    }
    for (const address of [...this.failures.keys()])
      if (!desired.has(address)) this.failures.delete(address);
    if (host) {
      for (const [address, port] of desired) {
        if (this.listening.has(address)) continue;
        const server = host.createServer();
        const sockets = new Set<Socket>();
        this.sockets.set(server, sockets);
        server.on('connection', (socket: Socket) => {
          sockets.add(socket);
          socket.once('close', () => sockets.delete(socket));
        });
        try {
          await host.listen(server, { port, host: address });
        } catch (error) {
          this.failures.set(address, bindFailure(address, port, error));
          this.close(server);
          continue;
        }
        // A host that stops for another reason (a supervisor drain) closes
        // its listeners itself; forget them so the next check can rebind.
        server.once('close', () => {
          if (this.listening.get(address) !== server) return;
          this.listening.delete(address);
          this.notify();
        });
        this.failures.delete(address);
        this.listening.set(address, server);
        changed = true;
      }
    }
    if (changed) this.notify();
  }

  /**
   * Stops accepting at once and ends every connection it accepted, including
   * upgraded terminal sockets: turning the setting off, or losing the
   * address, leaves no Wi-Fi peer connected. Idle connections end now; one
   * with a request in flight (such as the request that turned the setting
   * off) gets {@link CLOSE_GRACE_MS} to finish its response first.
   */
  private close(server: Server): void {
    if (server.listening) server.close();
    (server as Partial<HttpServer>).closeIdleConnections?.call(server);
    const sockets = this.sockets.get(server);
    if (!sockets?.size) return;
    setTimeout(() => {
      for (const socket of sockets) socket.destroy();
    }, CLOSE_GRACE_MS).unref();
  }

  private notify(): void {
    for (const listener of [...this.changeListeners]) {
      try {
        listener();
      } catch {
        // A listener's failure must not stop the others.
      }
    }
  }
}

function bindFailure(address: string, port: number, error: unknown): string {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code: unknown }).code)
      : undefined;
  if (code === 'EADDRINUSE')
    return `Port ${port} on ${address} is in use. Station will try again.`;
  if (code === 'EADDRNOTAVAIL')
    return `${address} is no longer this computer’s address. Station will try again.`;
  return `Station could not listen on ${address}:${port}. It will try again.`;
}
