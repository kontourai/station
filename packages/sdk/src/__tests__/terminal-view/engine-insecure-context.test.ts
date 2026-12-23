import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GHOSTTY_VT_SHA256,
  sha256Hex,
} from '../../terminal-view/engine/engine-client';

const WASM_PATH = fileURLToPath(
  new URL(
    '../../terminal-view/vendor/ghostty-vt/ghostty-vt.wasm',
    import.meta.url,
  ),
);

/** Captured before any case removes it. */
const platformSubtle = globalThis.crypto.subtle;

/**
 * A page served over plain HTTP from a network address (a phone opening
 * Station by its LAN or tailnet address) is not a secure context: the
 * browser gives it no `crypto.subtle`. The terminal engine checks its
 * vendored module's SHA-256 before compiling it, and that check used
 * `crypto.subtle.digest` alone, so every terminal there failed to start with
 * "Cannot read properties of undefined (reading 'digest')".
 */
function withoutSubtleCrypto() {
  vi.stubGlobal('crypto', { getRandomValues: () => undefined });
  expect(globalThis.crypto.subtle).toBeUndefined();
}

/** The module is compiled once per page; each case is its own page. */
async function freshLoader() {
  vi.resetModules();
  return (await import('../../terminal-view/engine/engine-client'))
    .loadGhosttyVt;
}

function arrayBufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

async function platformHex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(
    await platformSubtle.digest('SHA-256', arrayBufferOf(bytes)),
  );
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the terminal engine where the browser offers no SubtleCrypto', () => {
  it('loads the vendored module, still checked against its recorded SHA-256', async () => {
    const wasm = readFileSync(WASM_PATH);
    withoutSubtleCrypto();
    const requested: string[] = [];
    vi.stubGlobal('fetch', async (url: URL | string) => {
      requested.push(String(url));
      return new Response(new Uint8Array(wasm));
    });

    const module = await (await freshLoader())();

    expect(module).toBeInstanceOf(WebAssembly.Module);
    expect(requested).toHaveLength(1);
    expect(requested[0]).toMatch(/ghostty-vt\.wasm$/);
  });

  it('still refuses a module whose bytes are not the recorded ones', async () => {
    const tampered = new Uint8Array(readFileSync(WASM_PATH));
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
    withoutSubtleCrypto();
    vi.stubGlobal('fetch', async () => new Response(tampered));

    await expect((await freshLoader())()).rejects.toThrow(
      'ghostty-vt.wasm does not match its recorded SHA-256',
    );
  });

  it('matches the FIPS 180-4 SHA-256 example vectors', async () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const vectors: Array<[Uint8Array, string]> = [
      [
        encode(''),
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      ],
      [
        encode('abc'),
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      ],
      [
        encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
        '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
      ],
      [
        encode(
          'abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu',
        ),
        'cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1',
      ],
      [
        new Uint8Array(1_000_000).fill(0x61),
        'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0',
      ],
    ];
    withoutSubtleCrypto();

    const digests = await Promise.all(
      vectors.map(([bytes]) => sha256Hex(arrayBufferOf(bytes))),
    );

    expect(digests).toEqual(vectors.map(([, expected]) => expected));
  });

  it('computes the digest crypto.subtle computes, across block boundaries', async () => {
    const wasm = new Uint8Array(readFileSync(WASM_PATH));
    const inputs = [
      // One block holds 55 message bytes beside its padding and length.
      ...[1, 55, 56, 63, 64, 65, 119, 120, 127, 128, 1000].map((length) =>
        Uint8Array.from({ length }, (_, index) => (index * 31 + 7) & 0xff),
      ),
      wasm,
    ];
    const expected = await Promise.all(inputs.map(platformHex));
    withoutSubtleCrypto();

    const digests = await Promise.all(
      inputs.map((bytes) => sha256Hex(arrayBufferOf(bytes))),
    );

    expect(digests).toEqual(expected);
    expect(digests[digests.length - 1]).toBe(GHOSTTY_VT_SHA256);
  });
});

describe('the terminal engine where SubtleCrypto exists', () => {
  it('uses the platform digest, not the computed one', async () => {
    // A platform answer no computation would produce shows which path ran.
    const forged = new Uint8Array(32).fill(0xab);
    const digest = vi
      .spyOn(platformSubtle, 'digest')
      .mockResolvedValue(forged.buffer);

    const hex = await sha256Hex(arrayBufferOf(new TextEncoder().encode('abc')));

    expect(digest).toHaveBeenCalledWith('SHA-256', expect.any(ArrayBuffer));
    expect(hex).toBe('ab'.repeat(32));
  });
});
