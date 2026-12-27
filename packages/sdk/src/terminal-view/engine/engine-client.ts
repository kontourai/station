/**
 * UI-thread handle on one engine worker. The WebAssembly module is fetched
 * and compiled once, on the first terminal, and the compiled module is
 * shared with every worker (a `WebAssembly.Module` is structured-cloneable).
 */

import type { Frame } from './frame';
import type {
  EngineEvent,
  EngineQuery,
  EngineQueryResult,
  EngineRequest,
} from './protocol';

/** The parts of a `Worker` the client uses; a real `Worker` satisfies it. */
export interface EnginePort {
  postMessage(message: EngineRequest, transfer: Transferable[]): void;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  terminate(): void;
}

const ENGINE_EVENT_TYPES = new Set<string>([
  'ready',
  'frame',
  'input',
  'reply',
  'bell',
  'title',
  'result',
  'error',
  'written',
  'overflow',
]);

/** Worker messages cross a thread boundary; accept only known event kinds. */
function isEngineEvent(data: unknown): data is EngineEvent {
  return (
    typeof data === 'object' &&
    data !== null &&
    'type' in data &&
    typeof data.type === 'string' &&
    ENGINE_EVENT_TYPES.has(data.type)
  );
}

export interface EngineClientHandlers {
  ready(): void;
  frame(frame: Frame): void;
  /** Bytes for the PTY: user input and live terminal replies. */
  output(bytes: Uint8Array, source: 'input' | 'reply'): void;
  bell(): void;
  title(title: string): void;
  error(message: string): void;
  /** Every write through `id` is parsed. */
  written?(id: number): void;
  /** Writes through `id` were dropped before the engine started. */
  overflow?(id: number): void;
}

/** SHA-256 of the vendored module, as recorded in its `REVISION` file. */
export const GHOSTTY_VT_SHA256 =
  '19318c11df6816ad76f9f612d693ce57cadef4d15321aa5f0f2c84c117762e73';

let modulePromise: Promise<WebAssembly.Module> | null = null;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * SHA-256 (FIPS 180-4) without WebCrypto. A page served over plain HTTP from
 * anything but loopback is not a secure context and has no `crypto.subtle`:
 * a phone that reaches Station by its network address. The module check must
 * still run there, so it cannot depend on the platform's digest.
 */
function sha256Bytes(input: Uint8Array): Uint8Array {
  const length = input.length;
  const padded = new Uint8Array((((length + 8) >> 6) + 1) << 6);
  padded.set(input);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(length / 0x20000000));
  view.setUint32(padded.length - 4, (length << 3) >>> 0);
  const state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
    0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!;
      const b = w[i - 2]!;
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 =
        ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = state[0]!;
    let b = state[1]!;
    let c = state[2]!;
    let d = state[3]!;
    let e = state[4]!;
    let f = state[5]!;
    let g = state[6]!;
    let h = state[7]!;
    for (let i = 0; i < 64; i++) {
      const s1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7));
      const t1 = (h + s1 + ((e & f) ^ (~e & g)) + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 =
        ((a >>> 2) | (a << 30)) ^
        ((a >>> 13) | (a << 19)) ^
        ((a >>> 22) | (a << 10));
      const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    state[0] = (state[0]! + a) >>> 0;
    state[1] = (state[1]! + b) >>> 0;
    state[2] = (state[2]! + c) >>> 0;
    state[3] = (state[3]! + d) >>> 0;
    state[4] = (state[4]! + e) >>> 0;
    state[5] = (state[5]! + f) >>> 0;
    state[6] = (state[6]! + g) >>> 0;
    state[7] = (state[7]! + h) >>> 0;
  }
  const digest = new Uint8Array(32);
  const out = new DataView(digest.buffer);
  for (let i = 0; i < 8; i++) out.setUint32(i * 4, state[i]!);
  return digest;
}

/** Lowercase hex SHA-256: the platform's digest where there is one. */
export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  const digest = subtle
    ? new Uint8Array(await subtle.digest('SHA-256', bytes))
    : sha256Bytes(new Uint8Array(bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}

/**
 * The vendored module, compiled once per page. Only the vendored file is
 * ever loaded, and only when its bytes match {@link GHOSTTY_VT_SHA256}.
 */
export function loadGhosttyVt(): Promise<WebAssembly.Module> {
  modulePromise ??= (async () => {
    const response = await fetch(
      new URL('../vendor/ghostty-vt/ghostty-vt.wasm', import.meta.url),
    );
    if (!response.ok)
      throw new Error(`Terminal engine unavailable (${response.status})`);
    const bytes = await response.arrayBuffer();
    if ((await sha256Hex(bytes)) !== GHOSTTY_VT_SHA256)
      throw new Error(
        'Terminal engine refused: ghostty-vt.wasm does not match its recorded SHA-256',
      );
    // compileStreaming needs application/wasm; some static servers differ.
    return WebAssembly.compile(bytes);
  })();
  modulePromise.catch(() => {
    modulePromise = null;
  });
  return modulePromise;
}

export function createEngineWorker(): EnginePort {
  return new Worker(new URL('./engine.worker.ts', import.meta.url), {
    type: 'module',
    name: 'station-terminal-engine',
  });
}

export class EngineClient {
  private nextQuery = 1;
  private readonly pending = new Map<number, (value: unknown) => void>();
  private disposed = false;

  constructor(
    private readonly port: EnginePort,
    private readonly handlers: EngineClientHandlers,
  ) {
    port.onmessage = (event) => {
      if (isEngineEvent(event.data)) this.receive(event.data);
    };
    port.onerror = () => handlers.error('The terminal engine stopped.');
  }

  private receive(event: EngineEvent): void {
    if (this.disposed) return;
    switch (event.type) {
      case 'ready':
        this.handlers.ready();
        break;
      case 'frame':
        this.handlers.frame(event.frame);
        break;
      case 'input':
        this.handlers.output(event.bytes, 'input');
        break;
      case 'reply':
        this.handlers.output(event.bytes, 'reply');
        break;
      case 'bell':
        this.handlers.bell();
        break;
      case 'title':
        this.handlers.title(event.title);
        break;
      case 'result': {
        const resolve = this.pending.get(event.id);
        this.pending.delete(event.id);
        resolve?.(event.value);
        break;
      }
      case 'error':
        this.handlers.error(event.message);
        break;
      case 'written':
        this.handlers.written?.(event.id);
        break;
      case 'overflow':
        this.handlers.overflow?.(event.id);
        break;
    }
  }

  send(request: EngineRequest, transfer: Transferable[] = []): void {
    if (this.disposed) return;
    this.port.postMessage(request, transfer);
  }

  query<K extends EngineQuery['kind']>(
    query: Extract<EngineQuery, { kind: K }>,
  ): Promise<EngineQueryResult[K]> {
    if (this.disposed) return Promise.reject(new Error('Terminal closed'));
    const id = this.nextQuery++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve as (value: unknown) => void);
      this.port.postMessage({ type: 'query', id, query }, []);
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.port.postMessage({ type: 'dispose' }, []);
    this.disposed = true;
    for (const resolve of this.pending.values()) resolve(null);
    this.pending.clear();
    this.port.terminate();
  }
}
