// @vitest-environment node
/**
 * #6048: the Wi-Fi listener beside a loopback-only API listener. Real
 * sockets on ephemeral ports and this computer's own private address; the
 * network observation is injected so the computer can change networks.
 */
import { once } from 'node:events';
import { createServer, type Server as HttpServer } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listenDirect } from '../../../runtime/bootstrap/supervisor-link.js';
import { TerminalGateway } from '../../terminal/terminal-gateway.js';
import { LanListeners, privateLanInterfaces } from '../lan-listener.js';
import type { LanNetwork, LanNetworkObservation } from '../lan-network.js';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function lanAddress(): string {
  const address = privateLanInterfaces()[0]?.address;
  expect(
    address,
    'a private IPv4 interface is required for this bind proof',
  ).toBeDefined();
  return address as string;
}

/** An app that answers with the peer address it saw. */
function app(): HttpServer {
  return createServer((req, res) => {
    res.end(req.socket.remoteAddress ?? '');
  });
}

async function primaryOn(host: string): Promise<HttpServer> {
  const server = app();
  await listenDirect(server, { port: 0, host });
  cleanups.push(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  );
  return server;
}

/** The home Wi-Fi, as the default route reports it. */
function home(address: string, overrides: Partial<LanNetwork> = {}) {
  return {
    kind: 'usable',
    network: {
      interface: 'en0',
      address,
      subnet: '192.168.50.0/24',
      gateway: '192.168.50.1',
      gatewayMac: '04:42:1a:91:79:90',
      ...overrides,
    },
  } satisfies LanNetworkObservation;
}

function controller(
  network: () => LanNetworkObservation,
  preview = () => true,
) {
  const listeners = new LanListeners({
    network: async () => network(),
    intervalMs: 25,
  });
  listeners.setPreview(preview);
  cleanups.push(() => listeners.detach());
  return listeners;
}

/** Turned on by the local operator on the network it is on now. */
async function turnOn(listeners: LanListeners) {
  await listeners.configure({ lanListenerEnabled: true });
  await listeners.recordNetwork();
}

function attach(
  listeners: LanListeners,
  primary: HttpServer,
  make: () => HttpServer = app,
  hooks: {
    listen?: (server: HttpServer) => Promise<void>;
    mount?: (server: HttpServer) => () => void;
  } = {},
) {
  const created: HttpServer[] = [];
  return {
    created,
    attached: listeners.attach({
      primary,
      createServer: () => {
        const server = make();
        created.push(server);
        return server;
      },
      listen: async (server, address) => {
        await hooks.listen?.(server as HttpServer);
        return listenDirect(server, address);
      },
      mount: hooks.mount,
    }),
  };
}

async function refused(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000) });
    return false;
  } catch {
    return true;
  }
}

describe('LanListeners', () => {
  it('listens on the confirmed network’s address on the API port, follows the network going and returning, and closes on detach', async () => {
    const address = lanAddress();
    let network: LanNetworkObservation = home(address);
    const primary = await primaryOn('127.0.0.1');
    const { port } = primary.address() as AddressInfo;
    const listeners = controller(() => network);
    const changes = vi.fn();
    listeners.onChange(changes);
    await turnOn(listeners);
    await attach(listeners, primary).attached;

    expect([...listeners.servers().keys()]).toEqual([address]);
    expect(listeners.port()).toBe(port);
    expect(listeners.snapshot()).toMatchObject({
      state: 'listening',
      addresses: [address],
      port,
    });
    expect(changes).toHaveBeenCalledTimes(1);
    // A Wi-Fi peer is seen at its own address, never as loopback.
    expect(await (await fetch(`http://${address}:${port}/`)).text()).toBe(
      address,
    );
    // The primary listener is untouched.
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe(
      '127.0.0.1',
    );

    network = { kind: 'unusable', reason: 'No network.' };
    await vi.waitFor(() => expect(listeners.servers().size).toBe(0));
    expect(await refused(`http://${address}:${port}/`)).toBe(true);
    expect(listeners.snapshot()).toEqual({
      state: 'unavailable',
      message: 'No network.',
    });

    // Back on the same network, it opens again without asking.
    network = home(address);
    await vi.waitFor(() => expect(listeners.servers().size).toBe(1));
    expect(await (await fetch(`http://${address}:${port}/`)).text()).toBe(
      address,
    );

    await listeners.detach();
    expect(listeners.servers().size).toBe(0);
    expect(await refused(`http://${address}:${port}/`)).toBe(true);
  });

  it('opens nothing while off, while the preview is off, under the managed policy, or beside a network listener', async () => {
    const address = lanAddress();
    const interfaces = () => home(address);
    const primary = await primaryOn('127.0.0.1');

    const off = controller(interfaces);
    await off.recordNetwork();
    await attach(off, primary).attached;
    expect(off.servers().size).toBe(0);
    expect(off.snapshot()).toMatchObject({ state: 'disabled' });

    let previewOn = false;
    const preview = controller(interfaces, () => previewOn);
    await turnOn(preview);
    const previewHost = attach(preview, primary);
    await previewHost.attached;
    expect(previewHost.created).toHaveLength(0);
    // Off, the preview reports no status at all.
    expect(preview.snapshot()).toBeUndefined();
    // Turned on after composition, it opens within one check; off again
    // closes it within one check.
    previewOn = true;
    await vi.waitFor(() => expect(preview.servers().size).toBe(1));
    previewOn = false;
    await vi.waitFor(() => expect(preview.servers().size).toBe(0));

    const managed = controller(interfaces);
    managed.refuseByManagedPolicy("Acme's policy manages remote access.");
    await turnOn(managed);
    const managedHost = attach(managed, primary);
    await managedHost.attached;
    expect(managedHost.created).toHaveLength(0);
    expect(managed.snapshot()).toEqual({
      state: 'disabled',
      message: "Acme's policy manages remote access.",
      managedPolicy: true,
    });

    const network = await primaryOn('0.0.0.0');
    const beside = controller(interfaces);
    await turnOn(beside);
    const besideHost = attach(beside, network);
    await besideHost.attached;
    expect(besideHost.created).toHaveLength(0);
    expect(beside.snapshot()).toMatchObject({ state: 'not-needed' });
  });

  it('ends a Wi-Fi peer’s open connection when turned off', async () => {
    const address = lanAddress();
    const primary = await primaryOn('127.0.0.1');
    const { port } = primary.address() as AddressInfo;
    const listeners = controller(() => home(address));
    await turnOn(listeners);
    await attach(listeners, primary).attached;
    const peer = net.connect(port, address);
    // The listener resets the connection; that is the outcome under test.
    peer.on('error', () => {});
    cleanups.push(() => peer.destroy());
    await once(peer, 'connect');
    // Not `once`, which rejects on the reset the listener causes.
    const closed = new Promise<void>((resolve) =>
      peer.once('close', () => resolve()),
    );
    await listeners.configure({ lanListenerEnabled: false });
    await closed;
    expect(listeners.servers().size).toBe(0);
    expect(listeners.snapshot()).toMatchObject({ state: 'disabled' });
  });

  it('answers the request that turns it off before ending that connection', async () => {
    const address = lanAddress();
    const primary = await primaryOn('127.0.0.1');
    const { port } = primary.address() as AddressInfo;
    const listeners = controller(() => home(address));
    await turnOn(listeners);
    await attach(listeners, primary, () =>
      createServer(async (_req, res) => {
        // As `PUT /config/app` does: the change applies, then it answers.
        await listeners.configure({ lanListenerEnabled: false });
        res.end('off');
      }),
    ).attached;
    const response = await fetch(`http://${address}:${port}/`);
    expect(await response.text()).toBe('off');
    expect(listeners.servers().size).toBe(0);
    expect(await refused(`http://${address}:${port}/`)).toBe(true);
  });

  it('says a taken port is in use, mounts nothing on the terminal gateway for each failed bind, and listens once it is free', async () => {
    const address = lanAddress();
    const primary = await primaryOn('127.0.0.1');
    const { port } = primary.address() as AddressInfo;
    const blocker = net.createServer();
    await listenDirect(blocker, { port, host: address });
    let blocked = true;
    cleanups.push(
      () =>
        blocked &&
        new Promise<void>((resolve) => blocker.close(() => resolve())),
    );
    // The real gateway: a mount it keeps is an `upgrade` handler and an
    // entry `stop()` would run, for a server nobody listens on.
    const gateway = new TerminalGateway<string>({
      sessions: {} as never,
      tickets: {} as never,
      reserved: () => false,
    });
    cleanups.push(() => gateway.stop());
    const mounted = () =>
      (gateway as unknown as { unmounts: unknown[] }).unmounts.length;
    const listeners = controller(() => home(address));
    await turnOn(listeners);
    const host = attach(listeners, primary, app, {
      mount: (server) => gateway.mount(server, { upgraded: () => undefined }),
    });
    await host.attached;
    expect(listeners.servers().size).toBe(0);
    expect(listeners.snapshot()).toEqual({
      state: 'unavailable',
      message: `Port ${port} on ${address} is in use. Station will try again.`,
    });
    // Several checks, each a failed bind of a new server.
    await vi.waitFor(() => expect(host.created.length).toBeGreaterThan(4));
    expect(mounted()).toBe(0);
    for (const server of host.created)
      expect(server.listenerCount('upgrade')).toBe(0);

    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    blocked = false;
    await vi.waitFor(() => expect(listeners.servers().size).toBe(1));
    expect(listeners.port()).toBe(port);
    expect(mounted()).toBe(1);
    const [listening] = listeners.servers().values();
    expect((listening as HttpServer).listenerCount('upgrade')).toBe(1);

    // Turned off: the gateway keeps nothing for the closed listener.
    await listeners.configure({ lanListenerEnabled: false });
    expect(mounted()).toBe(0);
    expect((listening as HttpServer).listenerCount('upgrade')).toBe(0);
  });

  it('closes a listener whose bind was still in flight when it was turned off, without ever reporting it', async () => {
    const address = lanAddress();
    const primary = await primaryOn('127.0.0.1');
    const listeners = controller(() => home(address));
    await turnOn(listeners);
    const seen: number[] = [];
    listeners.onChange(() => seen.push(listeners.servers().size));
    let release!: () => void;
    const binding = new Promise<void>((resolve) => {
      release = resolve;
    });
    let bindStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      bindStarted = resolve;
    });
    const mount = vi.fn(() => () => undefined);
    const host = attach(listeners, primary, app, {
      listen: async () => {
        bindStarted();
        await binding;
      },
      mount,
    });
    await started;
    const off = listeners.configure({ lanListenerEnabled: false });
    release();
    await host.attached;
    await off;
    expect(host.created).toHaveLength(1);
    expect(host.created[0]?.listening).toBe(false);
    // Never listed, never announced, never given terminal capacity.
    expect(seen).not.toContain(1);
    expect(mount).not.toHaveBeenCalled();
    expect(listeners.servers().size).toBe(0);
  });

  it('pauses on another network, or the same subnet behind another gateway, until "Use this network" confirms it', async () => {
    const address = lanAddress();
    let network: LanNetworkObservation = home(address);
    const primary = await primaryOn('127.0.0.1');
    const { port } = primary.address() as AddressInfo;
    const listeners = controller(() => network);
    await turnOn(listeners);
    await attach(listeners, primary).attached;
    expect(listeners.servers().size).toBe(1);

    // Another network: another subnet on the same interface.
    network = home(address, {
      subnet: '10.0.0.0/24',
      gateway: '10.0.0.1',
      gatewayMac: 'aa:bb:cc:00:00:01',
    });
    await vi.waitFor(() => expect(listeners.servers().size).toBe(0));
    expect(await refused(`http://${address}:${port}/`)).toBe(true);
    expect(listeners.snapshot()).toEqual({
      state: 'paused',
      message: 'Paused: this computer is on a different network.',
    });

    // Back home it resumes on its own.
    network = home(address);
    await vi.waitFor(() => expect(listeners.servers().size).toBe(1));

    // The same subnet behind another router is another network.
    network = home(address, { gatewayMac: 'aa:bb:cc:00:00:02' });
    await vi.waitFor(() => expect(listeners.servers().size).toBe(0));
    expect(listeners.snapshot()).toMatchObject({ state: 'paused' });
    // Several checks later it is still paused: nothing but the operator
    // confirms a network.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(listeners.servers().size).toBe(0);

    // "Use this network" records it, and the listener opens there.
    await expect(listeners.recordNetwork()).resolves.toMatchObject({
      kind: 'usable',
    });
    expect(listeners.servers().size).toBe(1);
    expect(await (await fetch(`http://${address}:${port}/`)).text()).toBe(
      address,
    );
    // The old home is now the other network.
    network = home(address);
    await vi.waitFor(() =>
      expect(listeners.snapshot()).toMatchObject({ state: 'paused' }),
    );
  });

  it('stays paused when turned on without a confirmed network, and forgets the network when turned off', async () => {
    const address = lanAddress();
    const primary = await primaryOn('127.0.0.1');
    const listeners = controller(() => home(address));
    // Turned on by a write that recorded nothing (an offline edit).
    await listeners.configure({ lanListenerEnabled: true });
    await attach(listeners, primary).attached;
    expect(listeners.servers().size).toBe(0);
    expect(listeners.snapshot()).toEqual({
      state: 'paused',
      message: 'Paused: confirm this network before devices on it can connect.',
    });
    await listeners.recordNetwork();
    expect(listeners.servers().size).toBe(1);

    await listeners.configure({ lanListenerEnabled: false });
    await listeners.configure({ lanListenerEnabled: true });
    expect(listeners.servers().size).toBe(0);
    expect(listeners.snapshot()).toMatchObject({ state: 'paused' });
  });

  it('records nothing on a network it cannot use, and keeps the confirmed network across a restart', async () => {
    const address = lanAddress();
    const primary = await primaryOn('127.0.0.1');
    let stored: unknown;
    const store = {
      read: vi.fn(async () => stored as never),
      write: vi.fn(async (identity: unknown) => {
        stored = identity;
      }),
    };
    let network: LanNetworkObservation = {
      kind: 'unusable',
      reason: 'This computer’s connection goes through a VPN.',
    };
    const first = new LanListeners({
      network: async () => network,
      store,
      intervalMs: 25,
    });
    first.setPreview(() => true);
    cleanups.push(() => first.detach());
    await first.configure({ lanListenerEnabled: true });
    await expect(first.recordNetwork()).resolves.toMatchObject({
      kind: 'unusable',
    });
    expect(stored).toBeUndefined();
    network = home(address);
    await first.recordNetwork();
    expect(stored).toEqual({
      interface: 'en0',
      subnet: '192.168.50.0/24',
      gatewayMac: '04:42:1a:91:79:90',
    });
    await first.detach();

    // A new process on the same network opens without asking again.
    const second = new LanListeners({
      network: async () => network,
      store,
      intervalMs: 25,
    });
    second.setPreview(() => true);
    cleanups.push(() => second.detach());
    await second.configure({ lanListenerEnabled: true });
    await attach(second, primary).attached;
    expect([...second.servers().keys()]).toEqual([address]);
  });
});
