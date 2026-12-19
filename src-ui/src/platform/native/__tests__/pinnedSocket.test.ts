import { TerminalSessionStore } from '@kontourai/station-sdk';
import { describe, expect, test, vi } from 'vitest';
import { isPinnedConnection } from '../pinnedConnection';
import { PinnedSocket, type PinnedSocketHost } from '../pinnedSocket';

/**
 * The shared lazy Tauri boundary, recorded. The relay may reach the shell
 * only through it; the SDK itself needs a webview and cannot load here.
 */
const boundary = vi.hoisted(() => ({
  invokeTauri:
    vi.fn<
      (command: string, args?: Record<string, unknown>) => Promise<unknown>
    >(),
  loadTauriChannel:
    vi.fn<() => Promise<new <T>() => { onmessage: (event: T) => void }>>(),
}));
vi.mock('../tauriInvoke', () => boundary);

type Event =
  | { kind: 'open'; protocol: string }
  | { kind: 'text'; data: string }
  | { kind: 'binary'; data: string }
  | { kind: 'close'; code: number; reason: string }
  | { kind: 'error' };

/** The Tauri primitives the socket uses, recorded. */
function fakeHost(options: { refuse?: boolean } = {}) {
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  let deliver: ((event: Event) => void) | undefined;
  let resolveOpen: ((id: string) => void) | undefined;
  const host: PinnedSocketHost = {
    channel: <T>() => {
      const channel = { onmessage: (_message: T) => undefined };
      deliver = (event) =>
        (channel.onmessage as unknown as (event: Event) => void)(event);
      return channel;
    },
    invoke: async <T>(command: string, args?: Record<string, unknown>) => {
      calls.push({ command, args });
      if (command === 'station_native_socket_open') {
        if (options.refuse) throw { code: 'socket_not_pinned' };
        return (await new Promise<string>((resolve) => {
          resolveOpen = resolve;
        })) as T;
      }
      return true as T;
    },
  };
  return {
    host,
    calls,
    deliver: (event: Event) => deliver?.(event),
    opened: (id: string) => resolveOpen?.(id),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('a socket relayed by the native shell', () => {
  test('opens through the bridge, delivers frames and sends frames queued before its id arrived', async () => {
    const fake = fakeHost();
    const socket = new PinnedSocket(
      'wss://127.0.0.1:4100/api/terminal/socket',
      ['station.terminal.v2', 'station.terminal.ticket.abc'],
      Promise.resolve(fake.host),
    );
    const seen: unknown[] = [];
    socket.addEventListener('open', () => seen.push('open'));
    socket.addEventListener('message', (event) =>
      seen.push((event as MessageEvent).data),
    );
    await settle();
    expect(fake.calls[0]).toMatchObject({
      command: 'station_native_socket_open',
      args: {
        url: 'wss://127.0.0.1:4100/api/terminal/socket',
        protocols: ['station.terminal.v2', 'station.terminal.ticket.abc'],
      },
    });
    // The bridge reports the socket open before the command resolves.
    fake.deliver({ kind: 'open', protocol: 'station.terminal.v2' });
    expect(socket.readyState).toBe(1);
    expect(socket.protocol).toBe('station.terminal.v2');
    socket.send('{"type":"ack"}');
    socket.send(new Uint8Array([1, 2, 255]));
    // Nothing is sent before the bridge names the socket.
    expect(fake.calls).toHaveLength(1);
    fake.opened('socket-1');
    await settle();
    expect(fake.calls.slice(1)).toEqual([
      {
        command: 'station_native_socket_send',
        args: {
          id: 'socket-1',
          frame: { kind: 'text', data: '{"type":"ack"}' },
        },
      },
      {
        command: 'station_native_socket_send',
        args: { id: 'socket-1', frame: { kind: 'binary', data: 'AQL/' } },
      },
    ]);
    fake.deliver({ kind: 'text', data: '{"type":"authenticated"}' });
    fake.deliver({ kind: 'binary', data: 'AQL/' });
    expect(seen[0]).toBe('open');
    expect(seen[1]).toBe('{"type":"authenticated"}');
    expect([...new Uint8Array(seen[2] as ArrayBuffer)]).toEqual([1, 2, 255]);

    const closed: Array<{ code: number; reason: string }> = [];
    socket.addEventListener('close', (event) =>
      closed.push({
        code: (event as CloseEvent).code,
        reason: (event as CloseEvent).reason,
      }),
    );
    socket.close(4000, 'done');
    expect(socket.readyState).toBe(2);
    await settle();
    expect(fake.calls.at(-1)).toEqual({
      command: 'station_native_socket_send',
      args: {
        id: 'socket-1',
        frame: { kind: 'close', code: 4000, reason: 'done' },
      },
    });
    fake.deliver({ kind: 'close', code: 4000, reason: 'done' });
    expect(socket.readyState).toBe(3);
    expect(closed).toEqual([{ code: 4000, reason: 'done' }]);
  });

  test('a refused open closes the socket with an error and sends nothing', async () => {
    const fake = fakeHost({ refuse: true });
    const socket = new PinnedSocket(
      'wss://127.0.0.1:4100/api/terminal/socket',
      ['station.terminal.v2'],
      Promise.resolve(fake.host),
    );
    const seen: string[] = [];
    socket.addEventListener('error', () => seen.push('error'));
    socket.addEventListener('close', (event) =>
      seen.push(`close ${(event as CloseEvent).code}`),
    );
    await settle();
    expect(socket.readyState).toBe(3);
    expect(seen).toEqual(['error', 'close 1006']);
    expect(() => socket.send('x')).toThrow('The socket is not open.');
    expect(fake.calls).toHaveLength(1);
  });

  test('the terminal store opens its socket through the factory it was given', async () => {
    const created: Array<{ url: string; protocols: string[] }> = [];
    const store = new TerminalSessionStore({
      apiBase: 'https://127.0.0.1:4100',
      requestTicket: async () => ({ ticket: 'a'.repeat(43), expiresAt: 0 }),
      createSocket: (url, protocols) => {
        created.push({ url, protocols });
        return new PinnedSocket(
          url,
          protocols,
          Promise.resolve(fakeHost().host),
        );
      },
    });
    store.open(
      { projectId: 'project', bindingKey: 'thread:one' },
      { cols: 80, rows: 24 },
    );
    await settle();
    await settle();
    store.dispose();
    expect(created).toHaveLength(1);
    expect(created[0].url).toBe('wss://127.0.0.1:4100/api/terminal/socket');
    expect(created[0].protocols.at(-1)).toBe(
      `station.terminal.ticket.${'a'.repeat(43)}`,
    );
  });

  test('with no injected host, the relay takes both of its primitives from the shared lazy boundary', async () => {
    class ShellChannel<T = Event> {
      onmessage: (event: T) => void = () => undefined;
    }
    boundary.loadTauriChannel.mockReset();
    boundary.invokeTauri.mockReset();
    boundary.loadTauriChannel.mockResolvedValue(ShellChannel);
    boundary.invokeTauri.mockImplementation(async (command) =>
      command === 'station_native_socket_open' ? 'socket-shell' : true,
    );
    const socket = new PinnedSocket(
      'wss://127.0.0.1:4100/api/terminal/socket',
      ['station.terminal.v2'],
    );
    const seen: unknown[] = [];
    socket.addEventListener('message', (event) =>
      seen.push((event as MessageEvent).data),
    );
    // The default host is loaded when the socket opens.
    await vi.waitFor(() =>
      expect(boundary.invokeTauri).toHaveBeenCalledWith(
        'station_native_socket_open',
        expect.anything(),
      ),
    );
    expect(boundary.loadTauriChannel).toHaveBeenCalledTimes(1);
    // The command receives one of the shell's channels...
    const onEvent = boundary.invokeTauri.mock.calls[0]?.[1]?.onEvent;
    if (!(onEvent instanceof ShellChannel))
      throw new Error('The open carried no shell channel.');
    expect(boundary.invokeTauri.mock.calls[0]?.[1]).toEqual({
      url: 'wss://127.0.0.1:4100/api/terminal/socket',
      protocols: ['station.terminal.v2'],
      onEvent,
    });
    // ...and what the shell sends on it is what the socket dispatches.
    onEvent.onmessage({ kind: 'open', protocol: 'station.terminal.v2' });
    onEvent.onmessage({ kind: 'text', data: '{"type":"authenticated"}' });
    expect(seen).toEqual(['{"type":"authenticated"}']);
    socket.send('{"type":"ack"}');
    await settle();
    expect(boundary.invokeTauri.mock.calls.at(-1)).toEqual([
      'station_native_socket_send',
      {
        id: 'socket-shell',
        frame: { kind: 'text', data: '{"type":"ack"}' },
      },
    ]);
  });

  test('only a host-enrolled saved Station is pinned', () => {
    expect(
      isPinnedConnection({ credentialRef: { id: 'host-enrolled:abc' } }),
    ).toBe(true);
    expect(
      isPinnedConnection({ credentialRef: { id: 'Host-Enrolled:abc' } }),
    ).toBe(true);
    expect(isPinnedConnection({ credentialRef: { id: 'paired:abc' } })).toBe(
      false,
    );
    expect(isPinnedConnection({ credentialRef: null })).toBe(false);
    expect(isPinnedConnection(null)).toBe(false);
  });
});
