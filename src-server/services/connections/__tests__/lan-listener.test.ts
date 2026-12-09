// @vitest-environment node
/**
 * #6048: the Wi-Fi listener beside a loopback-only API listener. Real
 * sockets on ephemeral ports and this computer's own private address; the
 * interface list is injected so an address can come and go.
 */
import { once } from 'node:events';
import { createServer, type Server as HttpServer } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listenDirect } from '../../../runtime/bootstrap/supervisor-link.js';
import {
  type LanInterfaceAddress,
  LanListeners,
  privateLanInterfaces,
} from '../lan-listener.js';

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

function controller(
  interfaces: () => LanInterfaceAddress[],
  preview = () => true,
) {
  const listeners = new LanListeners({ interfaces, intervalMs: 25 });
  listeners.setPreview(preview);
  cleanups.push(() => listeners.detach());
  return listeners;
}

function attach(
  listeners: LanListeners,
  primary: HttpServer,
  make: () => HttpServer = app,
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
      listen: (server, address) => listenDirect(server, address),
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
  it('listens on the private address on the API port, follows the address going and returning, and closes on detach', async () => {
    const address = lanAddress();
    let interfaces: LanInterfaceAddress[] = [{ name: 'en0', address }];
    const primary = await primaryOn('127.0.0.1');
    const { port } = primary.address() as AddressInfo;
    const listeners = controller(() => interfaces);
    const changes = vi.fn();
    listeners.onChange(changes);
    await listeners.configure({ lanListenerEnabled: true });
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

    interfaces = [];
    await vi.waitFor(() => expect(listeners.servers().size).toBe(0));
    expect(await refused(`http://${address}:${port}/`)).toBe(true);
    expect(listeners.snapshot()).toMatchObject({ state: 'unavailable' });

    interfaces = [{ name: 'en0', address }];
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
    const interfaces = () => [{ name: 'en0', address }];
    const primary = await primaryOn('127.0.0.1');

    const off = controller(interfaces);
    await attach(off, primary).attached;
    expect(off.servers().size).toBe(0);
    expect(off.snapshot()).toMatchObject({ state: 'disabled' });

    let previewOn = false;
    const preview = controller(interfaces, () => previewOn);
    await preview.configure({ lanListenerEnabled: true });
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
    await managed.configure({ lanListenerEnabled: true });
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
    await beside.configure({ lanListenerEnabled: true });
    const besideHost = attach(beside, network);
    await besideHost.attached;
    expect(besideHost.created).toHaveLength(0);
    expect(beside.snapshot()).toMatchObject({ state: 'not-needed' });
  });

  it('ends a Wi-Fi peer’s open connection when turned off', async () => {
    const address = lanAddress();
    const primary = await primaryOn('127.0.0.1');
    const { port } = primary.address() as AddressInfo;
    const listeners = controller(() => [{ name: 'en0', address }]);
    await listeners.configure({ lanListenerEnabled: true });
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
    const listeners = controller(() => [{ name: 'en0', address }]);
    await listeners.configure({ lanListenerEnabled: true });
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

  it('says a taken port is in use and listens once it is free', async () => {
    const address = lanAddress();
    const primary = await primaryOn('127.0.0.1');
    const { port } = primary.address() as AddressInfo;
    const blocker = net.createServer();
    await listenDirect(blocker, { port, host: address });
    const listeners = controller(() => [{ name: 'en0', address }]);
    await listeners.configure({ lanListenerEnabled: true });
    await attach(listeners, primary).attached;
    expect(listeners.servers().size).toBe(0);
    expect(listeners.snapshot()).toEqual({
      state: 'unavailable',
      message: `Port ${port} on ${address} is in use. Station will try again.`,
    });
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    await vi.waitFor(() => expect(listeners.servers().size).toBe(1));
    expect(listeners.port()).toBe(port);
  });
});
