import type { TerminalSessionStoreOptions } from '@kontourai/station-sdk';

type TerminalSessionSocket = ReturnType<
  NonNullable<TerminalSessionStoreOptions['createSocket']>
>;

/** What the native bridge reports about one socket (`SocketEvent` in Rust). */
type SocketEvent =
  | { kind: 'open'; protocol: string }
  | { kind: 'text'; data: string }
  | { kind: 'binary'; data: string }
  | { kind: 'close'; code: number; reason: string }
  | { kind: 'error' };

/** A frame the bridge sends (`Outgoing` in Rust). */
type Frame =
  | { kind: 'text'; data: string }
  | { kind: 'binary'; data: string }
  | { kind: 'close'; code: number; reason: string };

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;
type ReadyState =
  | typeof CONNECTING
  | typeof OPEN
  | typeof CLOSING
  | typeof CLOSED;

function encode(bytes: Uint8Array): string {
  let binary = '';
  for (let start = 0; start < bytes.length; start += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}

function decode(data: string): ArrayBuffer {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

type Invoke = <T>(
  command: string,
  args?: Record<string, unknown>,
) => Promise<T>;
type ChannelLike<T> = { onmessage: (message: T) => void };

/** The Tauri primitives the socket needs, injectable for tests. */
export interface PinnedSocketHost {
  invoke: Invoke;
  channel: <T>() => ChannelLike<T>;
}

async function tauriHost(): Promise<PinnedSocketHost> {
  const { invokeTauri, loadTauriChannel } = await import('./tauriInvoke');
  const Channel = await loadTauriChannel();
  return { invoke: invokeTauri, channel: <T>() => new Channel<T>() };
}

/**
 * A WebSocket the native shell opens over the pinned local listener and
 * relays here. It behaves as the `TerminalSessionSocket` the SDK expects;
 * the credential and the listener's key never reach the webview.
 */
export class PinnedSocket extends EventTarget implements TerminalSessionSocket {
  readyState: ReadyState = CONNECTING;
  protocol = '';
  binaryType = 'arraybuffer';
  // The handler properties a WebSocket has; voice uses them.
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  private id?: string;
  private host?: PinnedSocketHost;
  private queued: Frame[] = [];

  constructor(
    url: string,
    protocols: string[],
    host: Promise<PinnedSocketHost> = tauriHost(),
  ) {
    super();
    void this.open(url, protocols, host);
  }

  private async open(
    url: string,
    protocols: string[],
    pending: Promise<PinnedSocketHost>,
  ) {
    try {
      const host = await pending;
      this.host = host;
      const channel = host.channel<SocketEvent>();
      channel.onmessage = (event) => this.receive(event);
      const id = await host.invoke<string>('station_native_socket_open', {
        url,
        protocols,
        onEvent: channel,
      });
      this.id = id;
      // Frames queued before the id arrived, in order, and a close asked
      // for while opening.
      for (const frame of this.queued.splice(0)) this.forward(frame);
    } catch {
      this.finish(1006, '', true);
    }
  }

  override dispatchEvent(event: Event): boolean {
    const handled = super.dispatchEvent(event);
    if (event.type === 'open') this.onopen?.(event);
    else if (event.type === 'message') this.onmessage?.(event as MessageEvent);
    else if (event.type === 'error') this.onerror?.(event);
    else if (event.type === 'close') this.onclose?.(event as CloseEvent);
    return handled;
  }

  private receive(event: SocketEvent) {
    switch (event.kind) {
      case 'open':
        if (this.readyState !== CONNECTING) return;
        this.readyState = OPEN;
        this.protocol = event.protocol;
        this.dispatchEvent(new Event('open'));
        return;
      case 'text':
        this.dispatchEvent(new MessageEvent('message', { data: event.data }));
        return;
      case 'binary':
        this.dispatchEvent(
          new MessageEvent('message', { data: decode(event.data) }),
        );
        return;
      case 'close':
        this.finish(event.code, event.reason, false);
        return;
      case 'error':
        this.dispatchEvent(new Event('error'));
        return;
    }
  }

  private finish(code: number, reason: string, failed: boolean) {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    if (failed) this.dispatchEvent(new Event('error'));
    this.dispatchEvent(
      new CloseEvent('close', { code, reason, wasClean: !failed }),
    );
  }

  private forward(frame: Frame) {
    if (this.id === undefined || !this.host) {
      this.queued.push(frame);
      return;
    }
    void this.host
      .invoke<boolean>('station_native_socket_send', { id: this.id, frame })
      .catch(() => this.finish(1006, '', true));
  }

  send(value: string | Uint8Array<ArrayBuffer>): void {
    if (this.readyState !== OPEN)
      throw new DOMException('The socket is not open.', 'InvalidStateError');
    this.forward(
      typeof value === 'string'
        ? { kind: 'text', data: value }
        : { kind: 'binary', data: encode(value) },
    );
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === CLOSING || this.readyState === CLOSED) return;
    this.readyState = CLOSING;
    this.forward({ kind: 'close', code, reason });
  }
}

/** The SDK's `createSocket` for a Station connected through the pinned listener. */
export function createPinnedSocket(
  url: string,
  protocols: string[],
): TerminalSessionSocket {
  return new PinnedSocket(url, protocols);
}
