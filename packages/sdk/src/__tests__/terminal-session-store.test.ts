import {
  decodeTerminalFrame,
  encodeTerminalFrame,
  encodeTerminalSize,
  TERMINAL_MAX_OUTSTANDING_OUTPUT_FRAMES,
  TERMINAL_OUTPUT,
  TERMINAL_RESIZE,
  TERMINAL_SOCKET_PROTOCOL,
  TERMINAL_SOCKET_PROTOCOL_V2,
} from '@kontourai/station-contracts/terminal-transport';
import { afterEach, expect, test, vi } from 'vitest';
import { setClientRawEgressPolicyResolver } from '../client/http';
import {
  TerminalSessionError,
  TerminalSessionStore,
} from '../client/terminal-session-store';

const id = '62b97fa1-b690-4d77-82b1-747dc86d3c11';
const target = { projectId: 'alpha', bindingKey: 'project' };

class Socket extends EventTarget {
  readyState = 0;
  /** The subprotocol the host selected. */
  protocol = TERMINAL_SOCKET_PROTOCOL;
  binaryType = 'arraybuffer';
  sent: (Record<string, unknown> | Uint8Array)[] = [];
  constructor(readonly protocols: string[]) {
    super();
  }
  send(value: string | Uint8Array) {
    this.sent.push(typeof value === 'string' ? JSON.parse(value) : value);
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
    this.message({ type: 'authenticated', protocolVersion: 1 });
  }
  message(value: object | ArrayBuffer) {
    this.dispatchEvent(
      new MessageEvent('message', {
        data: value instanceof ArrayBuffer ? value : JSON.stringify(value),
      }),
    );
  }
  close() {
    this.drop(1000);
  }
  drop(code: number) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event('close'), { code }));
  }
  controls() {
    return this.sent.filter(
      (item): item is Record<string, unknown> => !(item instanceof Uint8Array),
    );
  }
  inputs() {
    return this.sent
      .filter((item): item is Uint8Array => item instanceof Uint8Array)
      .map((item) => {
        const frame = decodeTerminalFrame(item);
        return { seq: frame.seq, text: new TextDecoder().decode(frame.data) };
      });
  }
}

const stores: TerminalSessionStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.dispose();
  setClientRawEgressPolicyResolver(undefined);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function fixture(ticket: () => Promise<{ ticket: string; expiresAt: number }>) {
  const sockets: Socket[] = [];
  const frames: (() => void)[] = [];
  const store = new TerminalSessionStore({
    apiBase: 'http://127.0.0.1:4198/prefix',
    requestTicket: ticket,
    createSocket: (_url, protocols) => {
      const socket = new Socket(protocols);
      sockets.push(socket);
      return socket;
    },
    scheduleFrame: (callback) => frames.push(callback),
    maxBufferedBytes: 8,
  });
  stores.push(store);
  return {
    store,
    sockets,
    frame: () => {
      for (const callback of frames.splice(0)) callback();
    },
  };
}
const ticket = async () => ({ ticket: 'T'.repeat(43), expiresAt: 1 });
const flush = () => vi.advanceTimersByTimeAsync(0);

function attachedReady(socket: Socket, replayThrough = 0) {
  const command = socket.controls().slice(-1)[0]!;
  socket.message({
    type: 'attached',
    requestId: command.requestId,
    channel: command.channel,
    terminalId: id,
    status: 'running',
    replayThrough,
    readOnly: false,
    maxOutstandingOutputFrames: TERMINAL_MAX_OUTSTANDING_OUTPUT_FRAMES,
  });
  socket.message({
    type: 'ready',
    channel: command.channel,
    seq: replayThrough,
  });
  return command.channel as number;
}
function output(socket: Socket, channel: number, seq: number, text: string) {
  socket.message(
    encodeTerminalFrame(
      TERMINAL_OUTPUT,
      channel,
      seq,
      new TextEncoder().encode(text),
    ).buffer as ArrayBuffer,
  );
}

test('input is coalesced per frame, held until ready, and never resent after a drop', async () => {
  vi.useFakeTimers();
  const f = fixture(ticket);
  const session = f.store.open(target, { cols: 80, rows: 24 });
  await flush();
  const first = f.sockets[0]!;
  first.open();
  session.write('a');
  session.write('b');
  f.frame();
  // Not ready yet: nothing typed reaches the socket.
  expect(first.inputs()).toEqual([]);
  const channel = attachedReady(first);
  f.frame();
  expect(first.inputs()).toEqual([{ seq: 1, text: 'ab' }]);
  output(first, channel, 1, 'out');
  first.drop(1006);
  expect(session.state).toBe('reconnecting');
  session.write('c');
  await vi.advanceTimersByTimeAsync(250);
  const second = f.sockets[1]!;
  second.open();
  // Resumes the same session from its applied sequence on a new channel.
  expect(second.controls().slice(-1)[0]).toMatchObject({
    type: 'attach',
    terminalId: id,
    fromSeq: 1,
  });
  attachedReady(second, 1);
  f.frame();
  // Only input never sent before is delivered, from sequence 1 again.
  expect(second.inputs()).toEqual([{ seq: 1, text: 'c' }]);
});

test('an open interrupted before its acknowledgement fails instead of opening a second shell', async () => {
  vi.useFakeTimers();
  const f = fixture(ticket);
  const session = f.store.open(target, { cols: 80, rows: 24 });
  await flush();
  f.sockets[0]!.open();
  expect(f.sockets[0]!.controls().slice(-1)[0]).toMatchObject({ type: 'open' });
  f.sockets[0]!.drop(1006);
  await vi.advanceTimersByTimeAsync(250);
  f.sockets[1]?.open();
  expect(session.state).toBe('failed');
  expect(session.error?.code).toBe('connection-lost');
  expect(
    (f.sockets[1]?.controls() ?? []).some((item) => item.type === 'open'),
  ).toBe(false);
});

test('resize is latest-wins and a late subscriber receives bounded earlier output', async () => {
  vi.useFakeTimers();
  const f = fixture(ticket);
  const session = f.store.attach(target, id);
  await flush();
  const socket = f.sockets[0]!;
  socket.open();
  const channel = attachedReady(socket);
  session.resize(90, 30);
  session.resize(100, 40);
  f.frame();
  expect(
    socket.controls().filter((item) => item.type === 'resize'),
  ).toMatchObject([{ cols: 100, rows: 40 }]);
  output(socket, channel, 1, '12345');
  output(socket, channel, 2, '6789');
  const seen: string[] = [];
  session.subscribe({
    output: (data) => seen.push(new TextDecoder().decode(data)),
  });
  // maxBufferedBytes is 8: the oldest chunk was dropped.
  expect(seen).toEqual(['6789']);
  // A reset clears the buffer and tells the view.
  const reset = vi.fn();
  session.subscribe({ reset });
  socket.message({ type: 'reset', channel, fromSeq: 10, replayThrough: 10 });
  expect(reset).toHaveBeenCalledOnce();
  const late: string[] = [];
  session.subscribe({
    output: (data) => late.push(new TextDecoder().decode(data)),
  });
  expect(late).toEqual([]);
  // Each applied frame is acknowledged; the reset baseline too.
  expect(
    socket
      .controls()
      .filter((item) => item.type === 'ack')
      .map((item) => item.seq),
  ).toEqual([0, 1, 2, 10]);
});

test('a read-only session refuses input locally', async () => {
  vi.useFakeTimers();
  const f = fixture(ticket);
  const session = f.store.attach(target, id);
  await flush();
  const socket = f.sockets[0]!;
  socket.open();
  const command = socket.controls().slice(-1)[0]!;
  socket.message({
    type: 'attached',
    requestId: command.requestId,
    channel: command.channel,
    terminalId: id,
    status: 'running',
    replayThrough: 0,
    readOnly: true,
    maxOutstandingOutputFrames: TERMINAL_MAX_OUTSTANDING_OUTPUT_FRAMES,
  });
  expect(session.readOnly).toBe(true);
  expect(session.write('ls')).toBe(false);
});

test('a refused ticket stops every session without retrying; a broker route never dials', async () => {
  vi.useFakeTimers();
  const refused = fixture(async () => {
    throw new TerminalSessionError('refused');
  });
  const session = refused.store.open(target, { cols: 80, rows: 24 });
  await flush();
  expect(session.state).toBe('failed');
  expect(session.error?.code).toBe('refused');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(refused.sockets).toHaveLength(0);

  setClientRawEgressPolicyResolver(() => ({
    kind: 'broker',
    apiBase: 'http://127.0.0.1:4198/prefix',
    connectionId: 'broker-1',
    activationEpoch: '1',
    isCurrent: () => true,
  }));
  const requestTicket = vi.fn(ticket);
  const broker = fixture(requestTicket);
  const brokered = broker.store.open(target, { cols: 80, rows: 24 });
  await flush();
  expect(brokered.error?.code).toBe('raw-egress-unavailable');
  expect(requestTicket).not.toHaveBeenCalled();
  expect(broker.sockets).toHaveLength(0);
});

function resized(
  socket: Socket,
  channel: number,
  seq: number,
  cols: number,
  rows: number,
) {
  socket.message(
    encodeTerminalFrame(
      TERMINAL_RESIZE,
      channel,
      seq,
      encodeTerminalSize(cols, rows),
    ).buffer as ArrayBuffer,
  );
}

test('recorded sizes reach listeners in order with output, are acknowledged, and replay to a late subscriber (#4625)', async () => {
  vi.useFakeTimers();
  const f = fixture(ticket);
  const session = f.store.attach(target, id);
  await flush();
  const socket = f.sockets[0]!;
  // Version 2 is offered first; this host selected it.
  expect(socket.protocols.slice(0, 2)).toEqual([
    TERMINAL_SOCKET_PROTOCOL_V2,
    TERMINAL_SOCKET_PROTOCOL,
  ]);
  socket.protocol = TERMINAL_SOCKET_PROTOCOL_V2;
  socket.open();
  const channel = attachedReady(socket);
  const seen: string[] = [];
  session.subscribe({
    output: (data) => seen.push(`out:${new TextDecoder().decode(data)}`),
    resize: (cols, rows, seq) => seen.push(`size:${cols}x${rows}@${seq}`),
  });
  output(socket, channel, 1, 'ab');
  resized(socket, channel, 2, 100, 30);
  output(socket, channel, 3, 'cd');
  expect(seen).toEqual(['out:ab', 'size:100x30@2', 'out:cd']);
  expect(
    socket
      .controls()
      .filter((item) => item.type === 'ack')
      .map((item) => item.seq),
  ).toEqual([0, 1, 2, 3]);
  // maxBufferedBytes is 8: the size was trimmed from the buffer, so a late
  // subscriber starts from it before the output it still holds.
  const late: string[] = [];
  session.subscribe({
    output: (data) => late.push(`out:${new TextDecoder().decode(data)}`),
    resize: (cols, rows) => late.push(`size:${cols}x${rows}`),
  });
  expect(late).toEqual(['size:100x30', 'out:cd']);
  // Many sizes stay within the bound, as output does.
  for (let seq = 4; seq < 200; seq++)
    resized(socket, channel, seq, 80 + (seq % 2), 24);
  const bounded: string[] = [];
  session.subscribe({ resize: (cols) => bounded.push(String(cols)) });
  expect(bounded.length).toBeLessThanOrEqual(2);
  expect(bounded[bounded.length - 1]).toBe('81');
});

test('a resize frame on a version 1 socket is a protocol failure', async () => {
  vi.useFakeTimers();
  const f = fixture(ticket);
  const session = f.store.attach(target, id);
  await flush();
  const socket = f.sockets[0]!;
  socket.open();
  const channel = attachedReady(socket);
  const sizes = vi.fn();
  session.subscribe({ resize: sizes });
  resized(socket, channel, 1, 100, 30);
  expect(sizes).not.toHaveBeenCalled();
  expect(socket.readyState).toBe(3);
});

test('the ticket rides a subprotocol and the socket keeps the API prefix', async () => {
  vi.useFakeTimers();
  const urls: string[] = [];
  const store = new TerminalSessionStore({
    apiBase: 'https://phone.example.ts.net/station/',
    requestTicket: ticket,
    createSocket: (url, protocols) => {
      urls.push(url);
      return new Socket(protocols);
    },
  });
  stores.push(store);
  store.attach(target, id);
  await flush();
  expect(urls).toEqual([
    'wss://phone.example.ts.net/station/api/terminal/socket',
  ]);
});

// Every session shares one socket. A busy shell's output, progress, replay
// and reset must reach only its own listeners: a view of another terminal
// (a dock pane, another tab) is never woken for it.
test('a session’s events reach only its own listeners', async () => {
  vi.useFakeTimers();
  const f = fixture(ticket);
  const other = '0f8f0d5e-8a8c-4c71-9b52-3c0f4b3cbd7e';
  const busy = f.store.attach(target, id);
  const quiet = f.store.attach(target, other);
  await flush();
  const socket = f.sockets[0]!;
  socket.open();
  const [busyAttach, quietAttach] = socket
    .controls()
    .filter((command) => command.type === 'attach');
  const seen = { busy: [] as string[], quiet: [] as string[] };
  for (const [name, session] of [
    ['busy', busy],
    ['quiet', quiet],
  ] as const)
    session.subscribe({
      output: () => seen[name].push('output'),
      reset: () => seen[name].push('reset'),
      change: () => seen[name].push('change'),
    });
  for (const [command, terminalId] of [
    [busyAttach!, id],
    [quietAttach!, other],
  ] as const) {
    socket.message({
      type: 'attached',
      requestId: command.requestId,
      channel: command.channel,
      terminalId,
      status: 'running',
      replayThrough: 0,
      readOnly: false,
      maxOutstandingOutputFrames: TERMINAL_MAX_OUTSTANDING_OUTPUT_FRAMES,
    });
    socket.message({ type: 'ready', channel: command.channel, seq: 0 });
  }
  seen.busy.length = 0;
  seen.quiet.length = 0;

  const channel = busyAttach!.channel as number;
  for (let seq = 1; seq <= 50; seq += 1) output(socket, channel, seq, 'x');
  socket.message({
    type: 'progress',
    channel,
    sentThrough: 50,
    replayThrough: 50,
    status: 'exited',
  });
  socket.message({ type: 'reset', channel, fromSeq: 50, replayThrough: 50 });

  expect(seen.busy.filter((event) => event === 'output')).toHaveLength(50);
  expect(seen.busy).toContain('change');
  expect(seen.busy).toContain('reset');
  expect(seen.quiet).toEqual([]);
  expect(quiet.status).toBe('running');
});

test('credits the host for output only once a listener that consumes it later has', async () => {
  vi.useFakeTimers();
  const f = fixture(ticket);
  const session = f.store.attach(target, id);
  await flush();
  const socket = f.sockets[0]!;
  socket.open();
  const channel = attachedReady(socket);
  const acks = () =>
    socket
      .controls()
      .filter((item) => item.type === 'ack')
      .map((item) => item.seq);
  const consumed: (() => void)[] = [];
  const unsubscribe = session.subscribe({
    output: () =>
      new Promise<void>((resolve) => {
        consumed.push(resolve);
      }),
  });
  // A listener that consumes at once does not hold credit back.
  session.subscribe({ output: () => undefined });
  for (let seq = 1; seq <= 3; seq += 1) output(socket, channel, seq, `${seq}`);
  await flush();
  // Received, not yet consumed: nothing beyond the attach baseline.
  expect(acks()).toEqual([0]);
  // Out of order: the newest consumed first still waits for the oldest.
  consumed[2]!();
  await flush();
  expect(acks()).toEqual([0]);
  consumed[0]!();
  await flush();
  expect(acks()).toEqual([0, 1]);
  consumed[1]!();
  await flush();
  // Cumulative: one acknowledgement covers the rest.
  expect(acks()).toEqual([0, 1, 3]);
  // A listener that goes away releases what it still owed.
  output(socket, channel, 4, '4');
  await flush();
  expect(acks()).toEqual([0, 1, 3]);
  unsubscribe();
  await flush();
  expect(acks()).toEqual([0, 1, 3, 4]);
});

test('a new channel acknowledges nothing a consumer finishes from the old one', async () => {
  vi.useFakeTimers();
  const f = fixture(ticket);
  const session = f.store.attach(target, id);
  await flush();
  const first = f.sockets[0]!;
  first.open();
  const channel = attachedReady(first);
  const consumed: (() => void)[] = [];
  session.subscribe({
    output: () =>
      new Promise<void>((resolve) => {
        consumed.push(resolve);
      }),
  });
  output(first, channel, 1, 'a');
  first.drop(1006);
  await vi.advanceTimersByTimeAsync(250);
  const second = f.sockets[1]!;
  second.open();
  attachedReady(second, 1);
  consumed[0]!();
  await flush();
  // The resumed channel starts from sequence 1; acknowledging 1 again on it
  // is refused by the host, so the late release sends nothing.
  expect(
    second
      .controls()
      .filter((item) => item.type === 'ack')
      .map((item) => item.seq),
  ).toEqual([1]);
});

const generalRefusal = "This is for this Station's owner.";
const waitingRefusal =
  'This device isn’t confirmed yet. If it’s the Station owner’s, confirm it on the computer Station runs on, in Manage Station › Devices with access.';
const signedInRefusal =
  "You're signed in to an account on this device. Sign out of it here to use Station as its owner.";

test.each([
  {
    reason: 'general owner refusal',
    error: generalRefusal,
    details: undefined,
    message:
      "This is for this Station's owner. Ask them to connect this device for you.",
  },
  {
    reason: 'waiting for confirmation',
    error: waitingRefusal,
    details: { deviceWaiting: true },
    message: waitingRefusal,
  },
  {
    reason: 'waiting marker even with the general wording',
    error: generalRefusal,
    details: { deviceWaiting: true },
    message: generalRefusal,
  },
  {
    reason: 'account sign-out',
    error: signedInRefusal,
    details: { accountSignOutHelps: true },
    message: signedInRefusal,
  },
])(
  'after a policy close the new ticket explains the next step for $reason',
  async ({ error, details, message }) => {
    vi.useFakeTimers();
    const apiBase = 'http://127.0.0.1:4198';
    const fetchTicket = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ success: true, data: await ticket() }),
      )
      .mockResolvedValueOnce(
        Response.json(
          { success: false, code: 'station_owner_only', error, details },
          { status: 403 },
        ),
      );
    vi.stubGlobal('fetch', fetchTicket);
    const sockets: Socket[] = [];
    const store = new TerminalSessionStore({
      apiBase,
      resolveCredential: () => ({ origin: apiBase, credential: 'phone' }),
      createSocket: (_url, protocols) => {
        const socket = new Socket(protocols);
        sockets.push(socket);
        return socket;
      },
    });
    stores.push(store);
    const session = store.attach(target, id);
    await flush();
    const socket = sockets[0]!;
    socket.open();
    attachedReady(socket);
    expect(session.state).toBe('ready');
    socket.drop(1008);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchTicket).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(1);
    expect(session.state).toBe('failed');
    expect(session.error?.code).toBe('refused');
    expect(session.error?.message).toBe(message);
    expect(session.error?.cause).toMatchObject({
      status: 403,
      code: 'station_owner_only',
      message: error,
      ...(details && { details }),
    });
  },
);
