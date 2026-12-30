// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  APP_ORIGIN_INDETERMINATE,
  type AppOriginObservation,
  LanDiscovery,
} from '../../../services/connections/lan-discovery.js';
import { LanListeners } from '../../../services/connections/lan-listener.js';
import type { LanNetworkObservation } from '../../../services/connections/lan-network.js';
import { RoutePublications } from '../../../services/connections/route-publications.js';
import { stationHttpServer } from '../station-http-server.js';
import { DIRECT_LISTENER_LINK, listenDirect } from '../supervisor-link.js';

const doubles = vi.hoisted(() => ({
  entries: [] as any[],
  listeners: [] as any[],
  failure: '',
}));
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  networkInterfaces: () => ({
    en0: [{ internal: false, family: 'IPv4', address: '192.168.55.2' }],
  }),
}));
vi.mock('@homebridge/ciao', () => ({
  getResponder: (options: unknown) => {
    const responder = {
      shutdown: vi.fn(async () => {}),
      createService(config: any) {
        const listener = doubles.listeners.at(-1);
        expect(listener.listening).toBe(true);
        // Via an app address the SRV port is that address's own port; a LAN
        // listener advertises its actual bound port.
        expect(config.port).toBe(
          config.txt.transport === 'https'
            ? Number(new URL(config.txt.appOrigin).port || 443)
            : listener.address().port,
        );
        if (doubles.failure === 'create') throw new Error('create failed');
        let resolve!: () => void;
        let reject!: (error: Error) => void;
        const pending = new Promise<void>((yes, no) => {
          resolve = yes;
          reject = no;
        });
        const service = {
          updateTxt: vi.fn(),
          advertise: vi.fn(() => pending),
          destroy: vi.fn(async () => {}),
          getFQDN: () => 'Nearby Station._station._tcp.local.',
        };
        doubles.entries.push({
          config,
          options,
          responder,
          service,
          resolve,
          reject,
        });
        return service;
      },
    };
    doubles.entries.push({ owner: responder });
    return responder;
  },
}));
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const stop of cleanup.splice(0).reverse()) await stop();
  doubles.entries.length = 0;
  doubles.listeners.length = 0;
  doubles.failure = '';
});
function host(
  discovery: LanDiscovery,
  hostname = '0.0.0.0',
  lanListeners?: LanListeners,
) {
  const provider = stationHttpServer(
    {
      port: 0,
      hostname,
      configure: (app) => {
        app.get('/probe', (c) => c.text('ok'));
      },
    },
    () => ({
      ...DIRECT_LISTENER_LINK,
      async listen(name, server, address) {
        doubles.listeners.push(server);
        return DIRECT_LISTENER_LINK.listen(name, server, address);
      },
      // The mocked interface address is not this computer's, so a Wi-Fi
      // listener binds loopback on its own port in its place.
      async listenUnheld(server, address) {
        expect(address.host).toBe('192.168.55.2');
        doubles.listeners.push(server);
        return listenDirect(server, { port: 0, host: '127.0.0.1' });
      },
    }),
    discovery,
    lanListeners,
  );
  cleanup.push(() => provider.stop());
  return provider;
}
describe('API host discovery lifecycle', () => {
  it('publishes only the current app-origin hint and withdraws it without restarting discovery', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let origin: string | undefined = 'https://station.example.ts.net:8448';
    const discovery = new LanDiscovery();
    discovery.setAppOriginResolver(async () => origin);
    const provider = host(discovery);
    await provider.start();
    await discovery.configure({ lanDiscoveryEnabled: true });
    const entry = doubles.entries.at(-1);
    expect(entry.config.txt).toEqual({
      v: '1',
      transport: 'http',
      appOrigin: origin,
    });
    entry.resolve();
    await Promise.resolve();
    expect(discovery.snapshot().state).toBe('published');
    origin = 'https://station.example.ts.net:8450';
    await vi.advanceTimersByTimeAsync(5000);
    expect(entry.service.updateTxt).toHaveBeenLastCalledWith({
      v: '1',
      transport: 'http',
      appOrigin: origin,
    });
    origin = undefined;
    await vi.advanceTimersByTimeAsync(5000);
    expect(entry.service.updateTxt).toHaveBeenLastCalledWith({
      v: '1',
      transport: 'http',
    });
    expect(discovery.snapshot().state).toBe('published');
    expect(entry.service.destroy).not.toHaveBeenCalled();
  });
  it('defaults off, publishes actual bound API port after completed announcement and withdraws live', async () => {
    const discovery = new LanDiscovery();
    const provider = host(discovery);
    await provider.start();
    expect(doubles.entries).toHaveLength(0);
    await discovery.configure({ lanDiscoveryEnabled: true });
    const entry = doubles.entries.at(-1);
    expect(entry.config).toMatchObject({
      type: 'station',
      restrictedAddresses: ['192.168.55.2'],
      disabledIpv6: true,
      txt: { v: '1', transport: 'http' },
    });
    expect(entry.options.interface).toEqual(['en0']);
    expect(discovery.snapshot().state).toBe('starting');
    entry.resolve();
    await Promise.resolve();
    expect(discovery.snapshot()).toMatchObject({
      state: 'published',
      port: entry.config.port,
      addresses: ['192.168.55.2'],
    });
    await discovery.configure({ lanDiscoveryEnabled: false });
    expect(entry.responder.shutdown).toHaveBeenCalledOnce();
    expect(discovery.snapshot().state).toBe('disabled');
    await discovery.configure({ lanDiscoveryEnabled: true });
    const late = doubles.entries.at(-1);
    await provider.stop();
    late.resolve();
    await Promise.resolve();
    expect(discovery.snapshot().state).toBe('unavailable');
    const replacement = host(discovery);
    await replacement.start();
    expect(doubles.entries.at(-1).config.port).toBe(
      doubles.listeners.at(-1).address().port,
    );
  });
  it('keeps loopback-only host running without publishing unrelated interfaces', async () => {
    const discovery = new LanDiscovery();
    discovery.setAppOriginResolver(async () => undefined);
    const provider = host(discovery, '127.0.0.1');
    await provider.start();
    // Off, the host still says it only accepts local connections.
    expect(discovery.snapshot()).toMatchObject({
      state: 'disabled',
      localOnly: true,
    });
    await discovery.configure({ lanDiscoveryEnabled: true });
    expect(provider.isRunning()).toBe(true);
    expect(doubles.entries).toHaveLength(0);
    expect(discovery.snapshot()).toMatchObject({
      state: 'loopback-only',
      localOnly: true,
    });
  });
  it('#6048: advertises a loopback-only host’s Wi-Fi listener over http on its own port, and falls back when it closes', async () => {
    const discovery = new LanDiscovery();
    discovery.setAppOriginResolver(async () => undefined);
    const home = {
      kind: 'usable' as const,
      network: {
        interface: 'en0',
        address: '192.168.55.2',
        subnet: '192.168.55.0/24',
        gateway: '192.168.55.1',
        gatewayMac: '04:42:1a:91:79:90',
      },
    };
    let network: LanNetworkObservation = home;
    const lan = new LanListeners({
      network: async () => network,
      intervalMs: 25,
    });
    lan.setPreview(() => true);
    await lan.configure({ lanListenerEnabled: true });
    await lan.recordNetwork();
    const provider = host(discovery, '127.0.0.1', lan);
    await provider.start();
    const [primary, wifi] = doubles.listeners;
    expect(lan.servers().get('192.168.55.2')).toBe(wifi);
    // Listening on the Wi-Fi, the host is no longer local-only.
    expect(discovery.snapshot()).toMatchObject({
      state: 'disabled',
      localOnly: false,
    });
    await discovery.configure({ lanDiscoveryEnabled: true });
    const entry = doubles.entries.at(-1);
    expect(entry.config).toMatchObject({
      type: 'station',
      port: wifi.address().port,
      restrictedAddresses: ['192.168.55.2'],
      txt: { v: '1', transport: 'http' },
    });
    expect(entry.config.port).not.toBe(primary.address().port);
    entry.resolve();
    await Promise.resolve();
    expect(discovery.snapshot()).toMatchObject({
      state: 'published',
      port: wifi.address().port,
      addresses: ['192.168.55.2'],
      localOnly: false,
    });
    // On another network the listener pauses, and the advertisement goes
    // with it.
    network = {
      kind: 'usable',
      network: { ...home.network, gatewayMac: 'aa:bb:cc:00:00:01' },
    };
    await vi.waitFor(() =>
      expect(discovery.snapshot()).toMatchObject({
        state: 'loopback-only',
        localOnly: true,
      }),
    );
    expect(lan.snapshot()).toMatchObject({ state: 'paused' });
    expect(entry.service.destroy).toHaveBeenCalledOnce();
    expect(wifi.listening).toBe(false);

    // Back home it listens and is advertised again.
    network = home;
    await vi.waitFor(() => expect(lan.servers().size).toBe(1));
    await vi.waitFor(() => {
      expect(doubles.entries.at(-1)).not.toBe(entry);
      expect(doubles.entries.at(-1)?.config).toBeDefined();
    });
    const again = doubles.entries.at(-1);
    again.resolve();
    // Turning the listener off withdraws its advertisement at once.
    await lan.configure({ lanListenerEnabled: false });
    await vi.waitFor(() =>
      expect(discovery.snapshot()).toMatchObject({
        state: 'loopback-only',
        localOnly: true,
      }),
    );
    expect(again.service.destroy).toHaveBeenCalledOnce();
    await provider.stop();
  });
  it('points nearby devices at the one HTTPS app address a loopback-only host owns, and withdraws it when that address goes', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let origin: string | undefined = 'https://station.example.ts.net:8460';
    const discovery = new LanDiscovery();
    discovery.setAppOriginResolver(async () => origin);
    const provider = host(discovery, '127.0.0.1');
    await provider.start();
    await discovery.configure({ lanDiscoveryEnabled: true });
    const entry = doubles.entries.at(-1);
    expect(entry.config).toMatchObject({
      type: 'station',
      port: 8460,
      restrictedAddresses: ['192.168.55.2'],
      disabledIpv6: true,
      txt: { v: '1', transport: 'https', appOrigin: origin },
    });
    expect(Object.keys(entry.config.txt).sort()).toEqual([
      'appOrigin',
      'transport',
      'v',
    ]);
    expect(entry.options.interface).toEqual(['en0']);
    entry.resolve();
    await Promise.resolve();
    expect(discovery.snapshot()).toMatchObject({
      state: 'published-app-origin',
      appOrigin: origin,
      localOnly: true,
      addresses: ['192.168.55.2'],
    });
    expect(discovery.snapshot().message).toContain(origin);

    // A changed address replaces the advertisement rather than editing it.
    origin = 'https://station.example.ts.net:8461';
    await vi.advanceTimersByTimeAsync(5000);
    expect(entry.service.destroy).toHaveBeenCalledOnce();
    expect(entry.responder.shutdown).toHaveBeenCalledOnce();
    const changed = doubles.entries.at(-1);
    expect(changed).not.toBe(entry);
    expect(changed.config).toMatchObject({
      port: 8461,
      txt: { transport: 'https', appOrigin: origin },
    });
    changed.resolve();
    await Promise.resolve();
    expect(discovery.snapshot().appOrigin).toBe(origin);

    // The address going away withdraws the advertisement entirely.
    origin = undefined;
    await vi.advanceTimersByTimeAsync(5000);
    expect(changed.service.destroy).toHaveBeenCalledOnce();
    expect(changed.responder.shutdown).toHaveBeenCalledOnce();
    expect(discovery.snapshot()).toMatchObject({
      state: 'loopback-only',
      localOnly: true,
    });
    expect(discovery.snapshot().appOrigin).toBeUndefined();
    const count = doubles.entries.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(doubles.entries).toHaveLength(count);

    // It comes back when the address does (asked again every 30 s while there
    // is none), and turning discovery off withdraws it.
    origin = 'https://station.example.ts.net:8460';
    await vi.advanceTimersByTimeAsync(25000);
    const restored = doubles.entries.at(-1);
    expect(restored.config.txt.appOrigin).toBe(origin);
    await discovery.configure({ lanDiscoveryEnabled: false });
    expect(restored.service.destroy).toHaveBeenCalledOnce();
    expect(discovery.snapshot().state).toBe('disabled');
  });
  it.each([
    ['an http origin', 'http://station.example.ts.net:8460'],
    ['a path', 'https://station.example.ts.net:8460/app'],
    ['a non-canonical port', 'https://station.example.ts.net:443'],
  ])('a loopback-only host never advertises %s', async (_label, origin) => {
    const discovery = new LanDiscovery();
    discovery.setAppOriginResolver(async () => origin);
    const provider = host(discovery, '127.0.0.1');
    await provider.start();
    await discovery.configure({ lanDiscoveryEnabled: true });
    expect(doubles.entries.filter((entry) => entry.config)).toHaveLength(0);
    expect(discovery.snapshot().state).toBe('loopback-only');
  });
  it('a loopback-only host advertises only an app address Tailscale Serve maps to its own listener', async () => {
    // Faked `performance` ages the one-second ownership answer between checks.
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval', 'performance'],
    });
    const HOST = 'station.example.ts.net';
    const discovery = new LanDiscovery();
    const provider = host(discovery, '127.0.0.1');
    await provider.start();
    const ownPort = doubles.listeners.at(-1).address().port;
    let target = ownPort + 1;
    let previewOn = true;
    const publications = new RoutePublications({
      appPorts: [ownPort],
      consentPort: ownPort + 3,
      enabled: () => previewOn,
      configuredOrigin: () => undefined,
      legacyOrigin: null,
      cli: async (args) => ({
        exitCode: 0,
        stdout: JSON.stringify(
          args[0] === 'status'
            ? { Self: { DNSName: `${HOST}.`, Online: true } }
            : {
                TCP: { '8460': { HTTPS: true } },
                Web: {
                  [`${HOST}:8460`]: {
                    Handlers: { '/': { Proxy: `http://127.0.0.1:${target}` } },
                  },
                },
              },
        ),
      }),
    });
    discovery.setAppOriginResolver(() => publications.nearbyAppOrigin());
    await discovery.configure({ lanDiscoveryEnabled: true });
    // Serve maps the address to another program: not this Station's.
    expect(doubles.entries.filter((entry) => entry.config)).toHaveLength(0);
    expect(discovery.snapshot().state).toBe('loopback-only');
    target = ownPort;
    // With no address, Tailscale is asked again every 30 s.
    await vi.advanceTimersByTimeAsync(30000);
    const entry = doubles.entries.at(-1);
    expect(entry.config.txt).toEqual({
      v: '1',
      transport: 'https',
      appOrigin: `https://${HOST}:8460`,
    });
    // Turning the preview off withdraws it.
    previewOn = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(entry.service.destroy).toHaveBeenCalledOnce();
    expect(discovery.snapshot().state).toBe('loopback-only');
  });
  it('keeps a loopback-only host advertised through a Tailscale check that cannot answer, and withdraws when Funnel turns on', async () => {
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval', 'performance'],
    });
    const HOST = 'station.example.ts.net';
    const discovery = new LanDiscovery();
    const provider = host(discovery, '127.0.0.1');
    await provider.start();
    const ownPort = doubles.listeners.at(-1).address().port;
    let mode: 'ok' | 'failed' | 'offline' | 'funnel' = 'ok';
    const publications = new RoutePublications({
      appPorts: [ownPort],
      consentPort: ownPort + 3,
      enabled: () => true,
      configuredOrigin: () => undefined,
      legacyOrigin: null,
      cli: async (args) =>
        mode === 'failed'
          ? { exitCode: 1, stdout: '' }
          : {
              exitCode: 0,
              stdout: JSON.stringify(
                args[0] === 'status'
                  ? {
                      Self: { DNSName: `${HOST}.`, Online: mode !== 'offline' },
                    }
                  : {
                      TCP: { '8460': { HTTPS: true } },
                      Web: {
                        [`${HOST}:8460`]: {
                          Handlers: {
                            '/': { Proxy: `http://127.0.0.1:${ownPort}` },
                          },
                        },
                      },
                      AllowFunnel:
                        mode === 'funnel' ? { [`${HOST}:8460`]: true } : {},
                    },
              ),
            },
    });
    discovery.setAppOriginResolver(() => publications.nearbyAppOrigin());
    await discovery.configure({ lanDiscoveryEnabled: true });
    const entry = doubles.entries.at(-1);
    entry.resolve();
    await Promise.resolve();
    expect(discovery.snapshot().state).toBe('published-app-origin');
    const count = doubles.entries.length;
    // A failed CLI call, or Tailscale offline just after waking, says nothing
    // about Serve: the advertisement stays.
    for (const next of ['failed', 'offline'] as const) {
      mode = next;
      await vi.advanceTimersByTimeAsync(5000);
      expect(entry.service.destroy).not.toHaveBeenCalled();
      expect(doubles.entries).toHaveLength(count);
      expect(discovery.snapshot()).toMatchObject({
        state: 'published-app-origin',
        appOrigin: `https://${HOST}:8460`,
      });
    }
    // Funnel makes the address public: an answered change, so it withdraws.
    mode = 'funnel';
    await vi.advanceTimersByTimeAsync(5000);
    expect(entry.service.destroy).toHaveBeenCalledOnce();
    expect(discovery.snapshot().state).toBe('loopback-only');
  });
  it('asks for the app address every 30 s while there is none, and every 5 s once it is advertised', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let origin: AppOriginObservation;
    const resolver = vi.fn(async () => origin);
    const discovery = new LanDiscovery();
    discovery.setAppOriginResolver(resolver);
    const provider = host(discovery, '127.0.0.1');
    await provider.start();
    await discovery.configure({ lanDiscoveryEnabled: true });
    expect(discovery.snapshot().state).toBe('loopback-only');
    expect(resolver).toHaveBeenCalledTimes(1);
    // No Serve mapping (or no usable Tailscale): each ask runs the CLI, so it
    // is asked again only every sixth 5 s tick.
    await vi.advanceTimersByTimeAsync(25000);
    expect(resolver).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(resolver).toHaveBeenCalledTimes(2);
    origin = 'https://station.example.ts.net:8460';
    await vi.advanceTimersByTimeAsync(25000);
    expect(resolver).toHaveBeenCalledTimes(2);
    expect(doubles.entries.filter((entry) => entry.config)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5000);
    const entry = doubles.entries.at(-1);
    expect(entry.config.txt.appOrigin).toBe(origin);
    entry.resolve();
    await Promise.resolve();
    expect(discovery.snapshot().state).toBe('published-app-origin');
    // Advertised, it is checked every tick so a change withdraws promptly; a
    // check that cannot answer keeps the 5 s pace too.
    const asked = resolver.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(resolver).toHaveBeenCalledTimes(asked + 1);
    origin = APP_ORIGIN_INDETERMINATE;
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(resolver).toHaveBeenCalledTimes(asked + 3);
    expect(entry.service.destroy).not.toHaveBeenCalled();
  });
  it('looks at once after Station changed its own address, and anew when the network changed', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let origin: string | undefined;
    const discovery = new LanDiscovery();
    const looks: { mayRepeat?: boolean; changed?: boolean }[] = [];
    let hold: Promise<void> | undefined;
    discovery.setAppOriginResolver(async (look) => {
      looks.push(look);
      await hold;
      return origin;
    });
    const provider = host(discovery, '127.0.0.1');
    await provider.start();
    await discovery.configure({ lanDiscoveryEnabled: true });
    expect(doubles.entries).toHaveLength(0);
    origin = 'https://station.example.ts.net:8460';
    looks.length = 0;
    discovery.appOriginChanged();
    await vi.waitFor(() =>
      expect(doubles.entries.at(-1)?.config?.txt.appOrigin).toBe(origin),
    );
    // The change itself and the rebuilt announcement both ask anew.
    expect(looks).toEqual([{ changed: true }, {}]);
    // Afterwards it only looks again.
    looks.length = 0;
    await vi.advanceTimersByTimeAsync(5000);
    expect(looks).toEqual([{ mayRepeat: true }]);
    // Changed while a look is running: the next turn asks anew.
    let release = () => {};
    hold = new Promise((resolve) => {
      release = resolve;
    });
    await vi.advanceTimersByTimeAsync(5000);
    discovery.appOriginChanged();
    looks.length = 0;
    release();
    await vi.advanceTimersByTimeAsync(5000);
    expect(looks).toEqual([{ changed: true }]);
    await provider.stop();
  });
  it('does not publish an app address that arrives after discovery was turned off', async () => {
    let answer!: (origin: AppOriginObservation) => void;
    const resolver = vi.fn(
      () =>
        new Promise<AppOriginObservation>((resolve) => {
          answer = resolve;
        }),
    );
    const discovery = new LanDiscovery();
    discovery.setAppOriginResolver(resolver);
    const provider = host(discovery, '127.0.0.1');
    await provider.start();
    const turnedOn = discovery.configure({ lanDiscoveryEnabled: true });
    await vi.waitFor(() => expect(resolver).toHaveBeenCalledOnce());
    const turnedOff = discovery.configure({ lanDiscoveryEnabled: false });
    answer('https://station.example.ts.net:8460');
    await turnedOn;
    await turnedOff;
    expect(doubles.entries.filter((entry) => entry.config)).toHaveLength(0);
    expect(discovery.snapshot().state).toBe('disabled');
  });
  it('owns responder cleanup if service creation throws, without stopping the API host', async () => {
    doubles.failure = 'create';
    const discovery = new LanDiscovery();
    await discovery.configure({ lanDiscoveryEnabled: true });
    const provider = host(discovery);
    await provider.start();
    expect(provider.isRunning()).toBe(true);
    expect(doubles.entries[0].owner.shutdown).toHaveBeenCalledOnce();
    expect(discovery.snapshot().state).toBe('unavailable');
  });
  it('contains announcement failure and ignores its stale outcome after disable', async () => {
    const discovery = new LanDiscovery();
    await discovery.configure({ lanDiscoveryEnabled: true });
    const provider = host(discovery);
    await provider.start();
    const entry = doubles.entries.at(-1);
    await discovery.configure({ lanDiscoveryEnabled: false });
    entry.reject(new Error('send failed'));
    await Promise.resolve();
    expect(provider.isRunning()).toBe(true);
    expect(discovery.snapshot().state).toBe('disabled');
  });
});
