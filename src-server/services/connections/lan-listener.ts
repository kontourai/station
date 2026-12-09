import type { Server as HttpServer } from 'node:http';
import type { AddressInfo, Server, Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import type {
  AppConfig,
  LanListenerStatus,
} from '@kontourai/station-contracts/config';
import {
  fileLanNetworkStore,
  isPrivateIpv4,
  type LanNetworkIdentity,
  type LanNetworkObservation,
  type LanNetworkStore,
  observeLanNetwork,
  readDefaultRoute,
  sameNetwork,
} from './lan-network.js';

export { isPrivateIpv4 } from './lan-network.js';

/** One private IPv4 address of a network interface. */
export interface LanInterfaceAddress {
  name: string;
  address: string;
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
 * middleware and drain tracking. `mount` gives a listening server the same
 * terminal capacity and returns how to take it away again; it is called only
 * once the server listens, so a bind that fails leaves nothing behind.
 */
export interface LanListenerHost {
  readonly primary: Server;
  createServer(): HttpServer;
  listen(
    server: Server,
    address: { port: number; host: string },
  ): Promise<unknown>;
  mount?(server: HttpServer): () => void;
}

/** How often the listener rechecks the network and the preview. */
const CHECK_INTERVAL_MS = 5000;
/** How long a closed Wi-Fi listener lets a request in flight finish. */
const CLOSE_GRACE_MS = 1000;

const controllers = new WeakMap<object, LanListeners>();

/**
 * One owner shared by the API server provider and the configuration route.
 * An owner with a Station home (the configuration loader) keeps the confirmed
 * network there, so a restart on another network stays paused.
 */
export function lanListenersFor(
  owner: { getProjectHomeDir?: () => string },
  /** Used only by the call that creates the owner's controller. */
  options: LanListenersOptions = {},
): LanListeners {
  let controller = controllers.get(owner);
  if (!controller) {
    const home = owner.getProjectHomeDir?.();
    controller = new LanListeners({
      ...(home ? { store: fileLanNetworkStore(home) } : {}),
      ...options,
    });
    controllers.set(owner, controller);
  }
  return controller;
}

export interface LanListenersOptions {
  /** What network this computer is on; the default reads the OS. */
  network?: () => Promise<LanNetworkObservation>;
  /** Where the confirmed network is kept; without one, in memory. */
  store?: LanNetworkStore;
  intervalMs?: number;
}

/** What this computer's default route is on now. */
async function observeNow(): Promise<LanNetworkObservation> {
  return observeLanNetwork(await readDefaultRoute());
}

/**
 * The Wi-Fi listener (#6048): when the local operator turns on
 * `lanListenerEnabled` and the `lan-listener` Feature Preview is on, a
 * Station whose API listener accepts only local connections (the desktop
 * app's `127.0.0.1`) also listens on this computer's private IPv4 address on
 * the network it was turned on for, on the same port. Never on a wildcard
 * address, never on a tunnel, VPN, bridge or virtual adapter, and never while
 * the managed policy forbids remote clients.
 *
 * Turning it on records that network ({@link LanNetworkIdentity}: the
 * default route's interface, its subnet and the gateway's MAC address). On
 * any other network the listener closes and reports `paused` until the local
 * operator chooses "Use this network", which records the new one.
 *
 * The primary listener stays where it is: lifecycle and operator credentials
 * keep requiring a loopback socket, which a peer on a Wi-Fi listener never
 * presents. The network is checked again every few seconds, so joining
 * another network, losing the address or waking from sleep is followed.
 */
export class LanListeners {
  private enabled = false;
  private previewSelected: () => boolean = () => false;
  private managedRefusal?: string;
  private host?: LanListenerHost;
  /** The network the operator confirmed; read from the store once. */
  private recorded?: LanNetworkIdentity;
  private recordedLoaded = false;
  /** The network at the last check, while the listener could open. */
  private observation?: LanNetworkObservation;
  private readonly listening = new Map<string, Server>();
  /** Takes a Wi-Fi listener's terminal capacity away when it closes. */
  private readonly unmounts = new Map<Server, () => void>();
  /** Every connection a Wi-Fi listener accepted, so closing one ends them. */
  private readonly sockets = new WeakMap<Server, Set<Socket>>();
  /** Why an address could not be listened on, at the last attempt. */
  private readonly failures = new Map<string, string>();
  private readonly changeListeners = new Set<() => void>();
  private timer?: ReturnType<typeof setInterval>;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly options: LanListenersOptions = {}) {}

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

  /** Turning it off also forgets the confirmed network. */
  configure(config: Pick<AppConfig, 'lanListenerEnabled'>): Promise<void> {
    const enabled = config.lanListenerEnabled === true;
    if (enabled === this.enabled) return this.queue;
    this.enabled = enabled;
    if (enabled) return this.reconcile();
    return this.enqueue(async () => {
      await this.reconcileNow();
      if (this.enabled) return;
      this.recorded = undefined;
      this.recordedLoaded = true;
      await this.options.store?.write(undefined);
    });
  }

  /**
   * Records the network this computer is on now as the one devices may
   * connect from ("Use this network", and turning the listener on), then
   * opens the listener there if everything else allows it. On a network
   * that cannot be used (no private address, a VPN default route) nothing is
   * recorded, and the observation says why.
   */
  recordNetwork(): Promise<LanNetworkObservation> {
    return this.enqueue(async () => {
      const observation = await this.observe();
      this.observation = observation;
      this.recorded =
        observation.kind === 'usable'
          ? {
              interface: observation.network.interface,
              subnet: observation.network.subnet,
              gatewayMac: observation.network.gatewayMac,
            }
          : undefined;
      this.recordedLoaded = true;
      await this.options.store?.write(this.recorded);
      await this.reconcileNow();
      return observation;
    });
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
    const observation = this.observation;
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
    if (!observation)
      return {
        state: 'unavailable',
        message: 'Checking this computer’s network.',
      };
    if (observation.kind === 'unusable')
      return { state: 'unavailable', message: observation.reason };
    if (!this.recorded)
      return {
        state: 'paused',
        message:
          'Paused: confirm this network before devices on it can connect.',
      };
    if (!sameNetwork(this.recorded, observation.network))
      return {
        state: 'paused',
        message: 'Paused: this computer is on a different network.',
      };
    const failure = [...this.failures.values()][0];
    return {
      state: 'unavailable',
      message:
        failure ??
        'Station could not listen on this network. It will try again.',
    };
  }

  private primaryAddress(): AddressInfo | undefined {
    const bound = this.host?.primary.address();
    return bound && typeof bound === 'object' ? bound : undefined;
  }

  /** Whether the listener may open at all, whatever the network. */
  private allowed(): boolean {
    const primary = this.primaryAddress();
    return (
      primary !== undefined &&
      isLoopbackListener(primary) &&
      this.enabled &&
      this.managedRefusal === undefined &&
      this.previewEnabled()
    );
  }

  /**
   * The address to listen on now: the confirmed network's, when this
   * computer is on it; none unless every condition holds.
   */
  private desired(): Map<string, number> {
    const primary = this.primaryAddress();
    const observation = this.observation;
    if (
      !primary ||
      !this.allowed() ||
      observation?.kind !== 'usable' ||
      !this.recorded ||
      !sameNetwork(this.recorded, observation.network) ||
      !isPrivateIpv4(observation.network.address)
    )
      return new Map();
    return new Map([[observation.network.address, primary.port]]);
  }

  private observe(): Promise<LanNetworkObservation> {
    return (this.options.network ?? observeNow)();
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private reconcile(): Promise<void> {
    return this.enqueue(() => this.reconcileNow()).catch(() => undefined);
  }

  private async reconcileNow(): Promise<void> {
    const host = this.host;
    if (!this.recordedLoaded) {
      this.recorded = await this.options.store?.read();
      this.recordedLoaded = true;
    }
    // The network is read only while the listener could open, so a Station
    // with it off never asks the operating system for its routes.
    this.observation = this.allowed() ? await this.observe() : undefined;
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
        // Turned off, detached or moved while the bind was in flight: close
        // it now rather than at the next check.
        if (this.host !== host || !this.desired().has(address)) {
          this.close(server);
          continue;
        }
        const unmount = host.mount?.(server);
        if (unmount) this.unmounts.set(server, unmount);
        // A host that stops for another reason (a supervisor drain) closes
        // its listeners itself; forget them so the next check can rebind.
        server.once('close', () => {
          this.unmount(server);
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
    this.unmount(server);
    if (server.listening) server.close();
    (server as Partial<HttpServer>).closeIdleConnections?.call(server);
    const sockets = this.sockets.get(server);
    if (!sockets?.size) return;
    setTimeout(() => {
      for (const socket of sockets) socket.destroy();
    }, CLOSE_GRACE_MS).unref();
  }

  private unmount(server: Server): void {
    const unmount = this.unmounts.get(server);
    this.unmounts.delete(server);
    unmount?.();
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
