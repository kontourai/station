/** @vitest-environment jsdom */

import {
  StationHttpError,
  setClientRawEgressPolicyResolver,
} from '@kontourai/station-sdk/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createNovaVoiceSessionAdapterDependencies,
  NovaVoiceSessionAdapter,
  type NovaVoiceSessionAdapterDependencies,
} from '../providers/voice/NovaVoiceSessionAdapter';

class FakeSocket {
  readyState = 1;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  readonly close = vi.fn(() => {
    this.readyState = 3;
  });
  readonly send = vi.fn();

  open(): void {
    this.onopen?.(new Event('open'));
  }

  message(message: unknown): void {
    this.onmessage?.(
      new MessageEvent('message', { data: JSON.stringify(message) }),
    );
  }

  closed(code: number): void {
    this.onclose?.({ code } as CloseEvent);
  }
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createHarness(options?: {
  getUserMedia?: () => Promise<MediaStream>;
  fetchVoicePort?: () => Promise<number>;
  credential?: string;
  ticket?: string;
  remote?: boolean;
  createVoiceSession?: () => Promise<never>;
}) {
  const socket = new FakeSocket();
  const source = {
    buffer: null,
    onended: null,
    connect: vi.fn(),
    disconnect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  } as unknown as AudioBufferSourceNode;
  const microphoneSource = {
    connect: vi.fn(),
    disconnect: vi.fn(),
  } as unknown as MediaStreamAudioSourceNode;
  const context = {
    sampleRate: 48_000,
    destination: {},
    audioWorklet: { addModule: vi.fn(async () => undefined) },
    createMediaStreamSource: vi.fn(() => microphoneSource),
    createBuffer: vi.fn(() => ({ copyToChannel: vi.fn() })),
    createBufferSource: vi.fn(() => source),
    close: vi.fn(async () => undefined),
  } as unknown as AudioContext;
  const track = vi.fn();
  const createSocket = vi.fn((_url: string) => socket as unknown as WebSocket);
  const authGateRemote: boolean[] = [];
  const createVoiceSession = vi.fn(
    options?.createVoiceSession ??
      (async () => ({
        sessionId: 'rest-session',
        ...(options?.ticket ? { ticket: options.ticket } : {}),
      })),
  );
  const presented: unknown[] = [];
  class FakeAudioWorkletNode {
    readonly port = { onmessage: null };
    readonly connect = vi.fn();
    readonly disconnect = vi.fn();
  }
  (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode =
    FakeAudioWorkletNode;
  const dependencies: NovaVoiceSessionAdapterDependencies = {
    apiBase: 'http://localhost:3000',
    connectionId: 'direct-1',
    credentialProvider: {
      getCredential: () => options?.credential,
      getProtocolVersion: () => 1,
    },
    pageHref: () => 'http://localhost:5173/',
    createSocket,
    createAudioContext: () => context,
    getUserMedia:
      options?.getUserMedia ??
      (async () => ({ getTracks: () => [] }) as unknown as MediaStream),
    fetchVoicePort: options?.fetchVoicePort ?? (async () => 3002),
    createVoiceSession,
    deriveVoiceWsUrl: () => 'ws://localhost:3002/?agent=station-voice',
    isRemoteEndpoint: () => options?.remote ?? false,
    createAuthGate: (remote, credentials, onAuthenticated) => {
      authGateRemote.push(remote);
      presented.push(credentials.getCredential());
      return {
        open: () => onAuthenticated(),
        consume: () => false,
      };
    },
    track,
  };
  return {
    authGateRemote,
    presented,
    adapter: new NovaVoiceSessionAdapter(dependencies),
    context,
    socket,
    createSocket,
    createVoiceSession,
    source,
    track,
  };
}

afterEach(() => {
  setClientRawEgressPolicyResolver(undefined);
  vi.unstubAllGlobals();
});

async function startHarness(harness: ReturnType<typeof createHarness>) {
  const started = harness.adapter.start();
  await flush();
  harness.socket.open();
  await flush();
  harness.socket.message({ type: 'session_ready' });
  await expect(started).resolves.toMatchObject({ ok: true });
}

describe('NovaVoiceSessionAdapter', () => {
  // #2377 slice D: a voice session's Station tools act for the signed-in
  // person. Station names them on the request; the socket brings its ticket.
  it('a loopback client asks for a ticket first and presents it, never the credential', async () => {
    const harness = createHarness({
      credential: 'station-credential',
      ticket: 'single-use-ticket',
    });
    void harness.adapter.start();
    await flush();
    const url = new URL(String(harness.createSocket.mock.calls[0]?.[0]));
    expect(url.searchParams.get('authenticate')).toBe('1');
    // Neither of them in the URL.
    expect(url.toString()).not.toMatch(/station-credential|single-use-ticket/);
    expect(harness.authGateRemote).toEqual([true]);
    expect(harness.presented).toEqual(['single-use-ticket']);
    expect(harness.createVoiceSession.mock.invocationCallOrder[0]).toBeLessThan(
      harness.createSocket.mock.invocationCallOrder[0]!,
    );
  });

  // Speech alone needs no ticket at the computer itself.
  it('a loopback client Station gives no ticket connects without an auth frame', async () => {
    const harness = createHarness();
    void harness.adapter.start();
    await flush();
    const url = new URL(String(harness.createSocket.mock.calls[0]?.[0]));
    expect(url.searchParams.has('authenticate')).toBe(false);
    expect(harness.authGateRemote).toEqual([false]);
  });

  it.each([
    ["Only this Station's owner can use voice here.", undefined],
    [
      "You're signed in to an account on this device. Sign out of it here to use voice.",
      { accountSignOutHelps: true },
    ],
  ])(
    'a refused session opens no socket and says: %s',
    async (said, details) => {
      const harness = createHarness({
        remote: true,
        createVoiceSession: async () => {
          throw new StationHttpError(403, 'A sentence of the server.', {
            code: 'station_owner_only',
            details,
          });
        },
      });
      const result = await harness.adapter.start();
      if (result.ok) throw new Error('voice started without a session');
      expect(result.error.message).toBe(said);
      expect(harness.createSocket).not.toHaveBeenCalled();
    },
  );

  it('a remote client Station gives no ticket opens no socket', async () => {
    const harness = createHarness({ remote: true });
    const result = await harness.adapter.start();
    if (result.ok) throw new Error('voice started without a ticket');
    expect(result.error.message).toBe(
      "Station didn't allow voice on this device.",
    );
    expect(harness.createSocket).not.toHaveBeenCalled();
  });

  it('rechecks selected-route policy after voice port lookup before opening a socket', async () => {
    let releasePort!: (port: number) => void;
    const port = new Promise<number>((resolve) => {
      releasePort = resolve;
    });
    const harness = createHarness({ fetchVoicePort: () => port });
    setClientRawEgressPolicyResolver(() => ({
      kind: 'direct',
      apiBase: 'http://localhost:3000',
      connectionId: 'direct-1',
      activationEpoch: 'selection-1',
      isCurrent: () => true,
    }));

    const starting = harness.adapter.start();
    await Promise.resolve();
    setClientRawEgressPolicyResolver(() => ({
      kind: 'broker',
      apiBase: 'http://localhost:3000',
      connectionId: 'broker-1',
      activationEpoch: 'selection-2',
      isCurrent: () => true,
    }));
    releasePort(3002);

    const result = await starting;
    if (result.ok)
      throw new Error('Voice unexpectedly started on a broker route');
    expect(result.error?.message).toContain(
      'Browser broker routes do not support direct voice connections',
    );
    expect(harness.createSocket).not.toHaveBeenCalled();
  });

  it('closes a socket before voice authentication when selection changes after creation', async () => {
    const harness = createHarness();
    setClientRawEgressPolicyResolver(() => ({
      kind: 'direct',
      apiBase: 'http://localhost:3000',
      connectionId: 'direct-1',
      activationEpoch: 'selection-1',
      isCurrent: () => true,
    }));
    const starting = harness.adapter.start();
    await flush();
    expect(harness.createSocket).toHaveBeenCalledTimes(1);

    setClientRawEgressPolicyResolver(() => ({
      kind: 'broker',
      apiBase: 'http://localhost:3000',
      connectionId: 'broker-1',
      activationEpoch: 'selection-2',
      isCurrent: () => true,
    }));
    harness.socket.open();

    const result = await starting;
    if (result.ok)
      throw new Error('Voice unexpectedly started on a broker route');
    expect(result.error.message).toContain(
      'Browser broker routes do not support direct voice connections',
    );
    expect(harness.socket.close).toHaveBeenCalled();
    expect(harness.socket.send).not.toHaveBeenCalled();
  });

  it('normalizes Nova UI state and publishes frozen presentation snapshots', async () => {
    const harness = createHarness();
    const snapshots = [harness.adapter.getSnapshot()];
    harness.adapter.subscribe(() =>
      snapshots.push(harness.adapter.getSnapshot()),
    );

    await startHarness(harness);
    harness.socket.message({
      type: 'transcript',
      text: 'canary transcript',
      role: 'assistant',
    });
    harness.socket.message({ type: 'state', state: 'idle' });
    harness.socket.message({ type: 'state', state: 'processing' });

    expect(harness.adapter.getSnapshot()).toMatchObject({
      state: 'thinking',
      transcript: 'canary transcript',
      transcriptRole: 'assistant',
      controlSessionId: 'rest-session',
    });
    expect(snapshots.every(Object.isFrozen)).toBe(true);
    expect(snapshots.map((snapshot) => snapshot.revision)).toEqual([
      ...snapshots.keys(),
    ]);
  });

  it('cleans socket and audio resources once on explicit repeated stop', async () => {
    const harness = createHarness();
    await startHarness(harness);

    await Promise.all([harness.adapter.stop(), harness.adapter.stop()]);

    expect(harness.socket.close).toHaveBeenCalledTimes(1);
    expect(harness.context.close).toHaveBeenCalledTimes(1);
    expect(harness.adapter.getSnapshot().state).toBe('disconnected');
    expect(harness.track).toHaveBeenCalledWith(
      'station.voice.session.lifecycle',
      expect.objectContaining({
        layer: 'browser',
        adapter: 'nova-s2s',
        operation: 'stop',
        outcome: 'success',
        reason: 'explicit',
      }),
    );
  });

  it('settles microphone denial through the same terminal cleanup path', async () => {
    const harness = createHarness({
      getUserMedia: async () => Promise.reject(new Error('raw provider error')),
    });
    const started = harness.adapter.start();
    await flush();
    harness.socket.open();
    await flush();
    harness.socket.message({ type: 'session_ready' });
    await expect(started).resolves.toMatchObject({ ok: false });

    expect(harness.socket.close).toHaveBeenCalledTimes(1);
    expect(harness.context.close).toHaveBeenCalledTimes(1);
    expect(harness.adapter.getSnapshot()).toMatchObject({
      state: 'disconnected',
      error: expect.objectContaining({ message: 'Mic access denied' }),
    });
    expect(harness.track).toHaveBeenCalledWith(
      'station.voice.session.lifecycle',
      expect.objectContaining({
        operation: 'error',
        reason: 'microphone_failed',
      }),
    );
    expect(JSON.stringify(harness.track.mock.calls)).not.toContain(
      'raw provider error',
    );
  });

  it('treats listening after speech as a playback-only barge-in', async () => {
    const harness = createHarness();
    await startHarness(harness);
    harness.socket.message({ type: 'state', state: 'speaking' });
    harness.socket.message({
      type: 'audio_out',
      data: btoa(String.fromCharCode(0, 0)),
    });
    harness.socket.message({ type: 'state', state: 'listening' });

    expect(harness.source.stop).toHaveBeenCalledTimes(1);
    expect(harness.socket.close).not.toHaveBeenCalled();
    expect(harness.adapter.getSnapshot().state).toBe('listening');
    expect(harness.track).toHaveBeenCalledWith(
      'station.voice.session.lifecycle',
      expect.objectContaining({ operation: 'interrupt', reason: 'barge_in' }),
    );
  });

  it('treats a normal socket close as a clean disconnected terminal state', async () => {
    const harness = createHarness();
    await startHarness(harness);
    harness.socket.closed(1000);
    await flush();

    expect(harness.adapter.getSnapshot()).toMatchObject({
      state: 'disconnected',
      error: undefined,
    });
    expect(harness.context.close).toHaveBeenCalledTimes(1);
    expect(harness.track).toHaveBeenCalledWith(
      'station.voice.session.lifecycle',
      expect.objectContaining({
        operation: 'stop',
        outcome: 'success',
        reason: 'socket_close',
      }),
    );
    expect(harness.track).not.toHaveBeenCalledWith(
      'station.voice.session.lifecycle',
      expect.objectContaining({ operation: 'error' }),
    );
  });

  // 4403: Station knows who this is and they may not use voice. The page
  // says so and does not try again by itself.
  it('a 4403 close says only the owner may use voice here and opens no new socket', async () => {
    const harness = createHarness();
    await startHarness(harness);
    harness.socket.closed(4403);
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(harness.adapter.getSnapshot()).toMatchObject({
      state: 'disconnected',
      error: {
        message: "Only this Station's owner can use voice here.",
      },
    });
    expect(harness.createSocket).toHaveBeenCalledTimes(1);
  });

  it('does not report a successful start when a normal close wins before ready', async () => {
    const harness = createHarness();
    const started = harness.adapter.start();
    await flush();
    harness.socket.open();
    await flush();
    harness.socket.closed(1000);

    await expect(started).resolves.toMatchObject({
      ok: false,
      error: expect.objectContaining({
        code: 'unavailable',
        operation: 'start',
      }),
    });
    expect(harness.adapter.getSnapshot()).toMatchObject({
      state: 'disconnected',
      error: undefined,
    });
  });

  it('ignores an async port lookup that completes after stop', async () => {
    let resolvePort: ((port: number) => void) | undefined;
    const harness = createHarness({
      fetchVoicePort: () =>
        new Promise<number>((resolve) => {
          resolvePort = resolve;
        }),
    });
    const started = harness.adapter.start();
    await harness.adapter.stop();
    resolvePort?.(3002);

    await expect(started).resolves.toMatchObject({ ok: false });
    expect(harness.socket.close).not.toHaveBeenCalled();
    expect(harness.adapter.getSnapshot().state).toBe('disconnected');
  });

  // The production dependencies build the URL and the auth gate; only the
  // socket constructor and the port lookup are stubbed.
  it('sends a remote Station the ticket only in the first frame, never in the socket URL or subprotocols, and the credential not at all', async () => {
    const credential = 'sentinel-station-credential-7f3a';
    const ticket = 'sentinel-single-use-ticket-91bd';
    const opened: Array<{
      url: string;
      protocols: unknown;
      socket: FakeSocket;
    }> = [];
    vi.stubGlobal(
      'WebSocket',
      class extends FakeSocket {
        static OPEN = 1;
        constructor(url: string | URL, protocols?: string | string[]) {
          super();
          opened.push({ url: String(url), protocols, socket: this });
        }
      },
    );
    const adapter = new NovaVoiceSessionAdapter({
      ...createNovaVoiceSessionAdapterDependencies(
        'https://station.example.test',
        { getCredential: () => credential, getProtocolVersion: () => 1 },
      ),
      fetchVoicePort: async () => 3002,
      createVoiceSession: async () => ({ sessionId: 'rest-session', ticket }),
    });

    void adapter.start();
    await flush();
    expect(opened).toHaveLength(1);
    const [{ url, protocols, socket }] = opened;
    socket.open();

    expect(url).toBe('wss://station.example.test:3002/?agent=station-voice');
    for (const secret of [credential, ticket]) {
      expect(url).not.toContain(secret);
      expect(JSON.stringify(protocols ?? null)).not.toContain(secret);
    }
    // The control: the ticket went in-band, in the frame's credential field.
    expect(JSON.parse(socket.send.mock.calls[0]![0])).toMatchObject({
      type: 'auth',
      credential: ticket,
    });
    expect(JSON.stringify(socket.send.mock.calls)).not.toContain(credential);
    await adapter.stop();
  });
});
