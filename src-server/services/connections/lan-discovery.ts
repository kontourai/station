import { randomUUID } from 'node:crypto';
import type { AddressInfo, Server } from 'node:net';
import { hostname } from 'node:os';
import {
  type CiaoService,
  getResponder,
  type Responder,
} from '@homebridge/ciao';
import type {
  AppConfig,
  LanDiscoveryStatus,
} from '@kontourai/station-contracts/config';
import {
  isLoopbackListener,
  type LanListeners,
  privateLanInterfaces,
} from './lan-listener.js';

const controllers = new WeakMap<object, LanDiscovery>();

/**
 * What an app-address lookup may answer: the one address, `undefined` for a
 * stated "none" (no owned mapping, Funnel on, preview off, no usable
 * Tailscale), or {@link APP_ORIGIN_INDETERMINATE} when the lookup could not
 * tell (it failed, timed out, or found Tailscale offline, as after waking).
 */
export type AppOriginObservation =
  | string
  | undefined
  | { readonly indeterminate: true };

export const APP_ORIGIN_INDETERMINATE: { readonly indeterminate: true } =
  Object.freeze({ indeterminate: true });

/** How often discovery rechecks its network interfaces and app address. */
const CHECK_INTERVAL_MS = 5000;
/**
 * While the last lookup stated there is no app address, it is re-asked every
 * sixth tick (30 s) rather than every tick: each ask runs the Tailscale CLI.
 */
const IDLE_ORIGIN_TICKS = 6;

/**
 * `mayRepeat`: the caller only looks again, so an address that has not changed
 * for a while may be given without asking for it anew. `changed`: Station just
 * changed its addresses, so nothing read before counts.
 */
type AppOriginResolver = (look: {
  mayRepeat?: boolean;
  changed?: boolean;
}) => Promise<AppOriginObservation>;

/** A listener that accepts connections only from this computer. */
function loopbackOnly(bound: AddressInfo): boolean {
  return isLoopbackListener(bound);
}

/**
 * An exact canonical HTTPS origin short enough for one TXT entry, or
 * `undefined`. The resolver supplies only origins this Station owns; this
 * refuses anything that is not already in canonical form rather than coerce it.
 */
function advertisableOrigin(value: string | undefined): string | undefined {
  if (!value || Buffer.byteLength(value, 'utf8') > 245) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

/** One owner shared by the API listener and its authorized configuration route. */
export function lanDiscoveryFor(owner: object): LanDiscovery {
  let controller = controllers.get(owner);
  if (!controller) {
    controller = new LanDiscovery();
    controllers.set(owner, controller);
  }
  return controller;
}

export class LanDiscovery {
  private enabled = false;
  private resolveAppOrigin?: AppOriginResolver;
  private appOrigin?: string;
  private refreshingOrigin = false;
  /** The last lookup answered that there is no app address. */
  private originIdle = false;
  private originChanged = false;
  private idleOriginTicks = 0;
  private generation = 0;
  private listener?: Server;
  /** Wi-Fi listeners beside a loopback-only listener (`lan-listener` preview). */
  private lan?: LanListeners;
  private lanUnsubscribe?: () => void;
  private queue: Promise<void> = Promise.resolve();
  private publication?: { responder: Responder; service?: CiaoService };
  private timer?: ReturnType<typeof setTimeout>;
  private networkTimer?: ReturnType<typeof setInterval>;
  private networkKey = '';
  private status: LanDiscoveryStatus = {
    state: 'disabled',
    message: 'Nearby discovery is off.',
  };
  private readonly name = `Station ${hostname()
    .replace(/[^a-zA-Z0-9-]/g, '-')
    .slice(0, 24)} ${randomUUID().slice(0, 8)}`;

  /** #4519: why the managed policy forbids discovery, when it does. */
  private managedRefusal?: string;

  snapshot(): LanDiscoveryStatus {
    const bound = this.boundAddress();
    return {
      ...this.status,
      ...(bound ? { localOnly: this.viaAppOrigin(bound) } : {}),
    };
  }

  /** Each listening Wi-Fi listener's address, with its port. */
  private lanListenerAddresses(): Map<string, number> {
    const port = this.lan?.port();
    if (!this.lan || port === undefined) return new Map();
    return new Map([...this.lan.servers().keys()].map((a) => [a, port]));
  }

  /**
   * Whether nearby devices can reach this Station only through its app
   * address: the API listener is loopback-only and no Wi-Fi listener runs.
   */
  private viaAppOrigin(bound: AddressInfo): boolean {
    return loopbackOnly(bound) && this.lanListenerAddresses().size === 0;
  }

  setAppOriginResolver(resolve: AppOriginResolver): void {
    this.resolveAppOrigin = resolve;
  }

  /** Station itself changed its addresses: look now, not at the next turn. */
  appOriginChanged(): void {
    this.originIdle = false;
    // Kept until a look begins: one that is already running may have asked
    // before the change, and then the next turn asks anew.
    this.originChanged = true;
    void this.refreshAppOrigin().catch(() => undefined);
  }

  /**
   * The app address as answered, or `undefined` when the lookup could not
   * tell; then callers keep what they last advertised instead of withdrawing
   * on a transient miss.
   */
  private async observeAppOrigin(
    look: Parameters<AppOriginResolver>[0] = {},
  ): Promise<{ origin: string | undefined } | undefined> {
    if (!this.resolveAppOrigin) return { origin: undefined };
    let observed: AppOriginObservation;
    try {
      observed = await this.resolveAppOrigin(look);
    } catch {
      this.originIdle = false;
      return undefined;
    }
    if (typeof observed === 'object') {
      this.originIdle = false;
      return undefined;
    }
    const origin = advertisableOrigin(observed);
    this.originIdle = origin === undefined;
    return { origin };
  }

  private async refreshAppOrigin(): Promise<void> {
    if (this.refreshingOrigin || !this.enabled) return;
    const look = this.originChanged ? { changed: true } : { mayRepeat: true };
    this.originChanged = false;
    const bound = this.boundAddress();
    // A loopback-only listener is advertised only through its app address, so
    // that address appearing, changing or going away rebuilds the publication.
    if (bound && this.viaAppOrigin(bound)) {
      this.refreshingOrigin = true;
      try {
        const observed = await this.observeAppOrigin(look);
        if (
          observed &&
          this.enabled &&
          this.listener &&
          observed.origin !== this.appOrigin
        ) {
          this.appOrigin = observed.origin;
          await this.reconcile();
        }
      } finally {
        this.refreshingOrigin = false;
      }
      return;
    }
    if (!this.publication?.service) return;
    this.refreshingOrigin = true;
    const publication = this.publication;
    try {
      const observed = await this.observeAppOrigin(look);
      if (
        !observed ||
        publication !== this.publication ||
        observed.origin === this.appOrigin
      )
        return;
      const origin = observed.origin;
      this.appOrigin = origin;
      publication.service?.updateTxt({
        v: '1',
        transport: 'http',
        ...(origin ? { appOrigin: origin } : {}),
      });
    } finally {
      this.refreshingOrigin = false;
    }
  }

  /**
   * #4519: the managed policy allows no remote clients. Discovery stays off
   * whatever the configuration says, its status gives `message`, and the
   * configuration route refuses turning it on.
   */
  refuseByManagedPolicy(message: string): void {
    this.managedRefusal = message;
    this.status = { state: 'disabled', message };
  }

  /** {@link refuseByManagedPolicy}'s message, when set. */
  managedPolicyRefusal(): string | undefined {
    return this.managedRefusal;
  }

  configure(config: Pick<AppConfig, 'lanDiscoveryEnabled'>): Promise<void> {
    const enabled =
      config.lanDiscoveryEnabled === true && this.managedRefusal === undefined;
    if (enabled === this.enabled) return this.queue;
    this.enabled = enabled;
    return this.reconcile();
  }

  /**
   * `lan`: Wi-Fi listeners that may run beside a loopback-only `listener`.
   * While any listens, discovery advertises their addresses and port with
   * `transport=http`, as it does for a listener reachable on the LAN.
   */
  bound(listener: Server, lan?: LanListeners): Promise<void> {
    this.listener = listener;
    this.lanUnsubscribe?.();
    this.lan = lan;
    this.lanUnsubscribe = lan?.onChange(() => {
      if (this.enabled) void this.reconcile();
    });
    listener.once('close', () => {
      if (this.listener === listener) void this.stop();
    });
    clearInterval(this.networkTimer);
    this.idleOriginTicks = 0;
    this.networkTimer = setInterval(() => {
      if (!this.originIdle || ++this.idleOriginTicks >= IDLE_ORIGIN_TICKS) {
        this.idleOriginTicks = 0;
        void this.refreshAppOrigin().catch(() => undefined);
      }
      if (
        this.enabled &&
        JSON.stringify(this.lanInterfaces()) !== this.networkKey
      )
        void this.reconcile();
    }, CHECK_INTERVAL_MS);
    this.networkTimer.unref();
    return this.reconcile();
  }

  stop(): Promise<void> {
    this.listener = undefined;
    this.lanUnsubscribe?.();
    this.lanUnsubscribe = undefined;
    this.lan = undefined;
    clearInterval(this.networkTimer);
    return this.reconcile();
  }

  /** The API listener's bound address, which `GET /api/system/routes` reports from. */
  boundAddress(): AddressInfo | undefined {
    const bound = this.listener?.address();
    return bound && typeof bound !== 'string' ? bound : undefined;
  }

  /**
   * Private IPv4 interfaces to advertise on: those the listener or a Wi-Fi
   * listener accepts, or, for a loopback-only listener advertised only
   * through its app address, every eligible one.
   */
  private lanInterfaces(): Array<{ name: string; address: string }> {
    const bound = this.boundAddress();
    if (!bound) return [];
    const lan = this.lanListenerAddresses();
    const anyInterface = loopbackOnly(bound) && lan.size === 0;
    return privateLanInterfaces().filter(
      (entry) =>
        anyInterface ||
        bound.address === '0.0.0.0' ||
        bound.address === entry.address ||
        lan.has(entry.address),
    );
  }

  private reconcile(): Promise<void> {
    const generation = ++this.generation;
    this.status = {
      state: 'starting',
      message: this.enabled
        ? 'Updating nearby discovery…'
        : 'Stopping nearby discovery…',
    };
    this.queue = this.queue
      .then(async () => {
        await this.cleanup();
        if (generation !== this.generation) return;
        if (!this.enabled) {
          this.appOrigin = undefined;
          this.status = {
            state: 'disabled',
            message: this.managedRefusal ?? 'Nearby discovery is off.',
          };
          return;
        }
        this.networkKey = JSON.stringify(this.lanInterfaces());
        const bound = this.boundAddress();
        if (!bound) {
          this.appOrigin = undefined;
          this.status = {
            state: 'unavailable',
            message:
              'The Station listener is not running. Start Station to advertise it.',
          };
          return;
        }
        const observed = await this.observeAppOrigin();
        if (generation !== this.generation) return;
        // An indeterminate lookup keeps the address last answered, so a
        // rebuild for another reason doesn't drop a still-mapped address.
        const origin = observed ? observed.origin : this.appOrigin;
        this.appOrigin = origin;
        // A loopback-only listener can't be reached from another device. It is
        // advertised only when it owns exactly one HTTPS app address, and then
        // nearby devices are pointed there instead of at this computer.
        const viaAppOrigin = this.viaAppOrigin(bound);
        if (viaAppOrigin && !origin) {
          this.status = {
            state: 'loopback-only',
            message:
              'This computer only accepts local connections, so nearby devices can’t reach it directly.',
          };
          return;
        }
        const interfaces = this.lanInterfaces();
        this.networkKey = JSON.stringify(interfaces);
        if (!interfaces.length) {
          this.status = {
            state: 'unavailable',
            message: viaAppOrigin
              ? 'No private network connection to advertise on. Check the Wi-Fi or Ethernet connection.'
              : 'No reachable private IPv4 interface matches the Station listener. Check the LAN connection and listener address.',
          };
          return;
        }
        const addresses = interfaces.map((entry) => entry.address);
        // Names scope the responder's sockets; exact addresses scope its service
        // records. Neither assumes that an IPv6 wildcard accepts IPv4 traffic.
        const responder = getResponder({
          interface: [...new Set(interfaces.map((entry) => entry.name))],
          advertiseIpv6: false,
          disableIpv6: true,
          excludeIpv6Only: true,
        });
        const publication: NonNullable<typeof this.publication> = { responder };
        this.publication = publication;
        // Via the app address, the SRV port is the HTTPS address's own port:
        // nothing listens on the LAN address, and `transport=https` tells a
        // client to connect only to `appOrigin`.
        // With Wi-Fi listeners beside a loopback-only listener, the SRV port
        // is theirs: the loopback port is not reachable from the LAN.
        const appUrl = viaAppOrigin && origin ? new URL(origin) : undefined;
        const lanPort = loopbackOnly(bound)
          ? this.lanListenerAddresses().values().next().value
          : undefined;
        const port = appUrl
          ? Number(appUrl.port || 443)
          : (lanPort ?? bound.port);
        const service = responder.createService({
          name: this.name,
          type: 'station',
          port,
          restrictedAddresses: addresses,
          disabledIpv6: true,
          txt: {
            v: '1',
            transport: appUrl ? 'https' : 'http',
            ...(origin ? { appOrigin: origin } : {}),
          },
        });
        publication.service = service;
        let failedPublication = false;
        const failed = () => {
          if (generation !== this.generation || failedPublication) return;
          failedPublication = true;
          this.status = {
            state: 'unavailable',
            message:
              'Local multicast publication failed. Check network permissions and toggle discovery to retry.',
          };
          this.queue = this.queue.then(() => this.cleanup());
        };
        this.status = {
          state: 'starting',
          message: 'Publishing nearby discovery…',
        };
        this.timer = setTimeout(failed, 8000);
        this.timer.unref();
        // The pinned patch makes this promise witness completed announcement
        // sends, rather than merely entering Ciao's ANNOUNCING state.
        void service.advertise().then(() => {
          if (
            generation !== this.generation ||
            failedPublication ||
            this.publication !== publication
          )
            return;
          if (JSON.stringify(this.lanInterfaces()) !== this.networkKey) {
            void this.reconcile();
            return;
          }
          clearTimeout(this.timer);
          const serviceName = service.getFQDN().split('._station.')[0];
          this.status = appUrl
            ? {
                state: 'published-app-origin',
                message: `Nearby devices are pointed to ${origin} (they must be on your tailnet).`,
                serviceName,
                port,
                addresses,
                appOrigin: origin,
              }
            : {
                state: 'published',
                message: 'Advertising on this local network.',
                serviceName,
                port,
                addresses,
              };
        }, failed);
      })
      .catch(() => {
        if (generation !== this.generation) return;
        this.status = {
          state: 'unavailable',
          message:
            'Nearby discovery could not start. Toggle it off and on to retry.',
        };
        return this.cleanup();
      });
    return this.queue;
  }

  private async cleanup(): Promise<void> {
    clearTimeout(this.timer);
    const publication = this.publication;
    this.publication = undefined;
    if (!publication) return;
    // Withdraw this owner's service before releasing a potentially shared
    // responder. Ciao bounds each goodbye send at 200ms; the patched shutdown
    // closes sockets even if sending the goodbye fails.
    const stopping = (async () => {
      try {
        await publication.service?.destroy();
      } finally {
        await publication.responder.shutdown();
      }
    })().catch(() => {});
    let deadline: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      stopping,
      new Promise<void>((resolve) => {
        deadline = setTimeout(resolve, 1500);
      }),
    ]);
    clearTimeout(deadline);
  }
}
