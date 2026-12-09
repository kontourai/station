/**
 * QR round-trip test: encode a URL with the same `qrcode` package
 * `QRDisplay` uses, then decode it back with the same `jsqr` package
 * `QRScanner` uses. Validates the encode → decode contract without needing
 * a real camera or a real `<canvas>` element.
 *
 * station#3423: this suite previously imported `canvas` (node-canvas, a
 * native build) with a comment telling the reader to install it as a dev
 * dependency — it never was, in any package.json in this repo, so the
 * suite could not execute as written. `vitest.config.ts` in this package
 * additionally `exclude`d this file outright ("skip if node-canvas isn't
 * installed"), so it was collected zero times, not skipped-with-a-reason —
 * a suite that reads as coverage while proving nothing.
 *
 * Rewritten against a pure-JS path instead of adding a native dependency:
 * `qrcode`'s public `QRCode.create(text, opts)` returns the QR module
 * bitmap with no canvas involved at all (browser or node-canvas) — it's
 * the same encoding step `QRDisplay`'s `QRCode.toCanvas` calls internally
 * before handing modules to a canvas 2D context for rasterization.
 * `qr-raster.test-fixtures.ts` (shared with the host-QR scanner test) does
 * that last rasterization step itself (module → RGBA pixel block), importing `QR_COLOR`/`QR_MARGIN` from the component's own
 * `qr-render-options.ts` rather than hand-copying the literals, so the two
 * cannot silently drift — a round-trip test built against colors/margin
 * that merely *happen* to match `QRDisplay` today would silently start
 * testing a different QR code than production renders the moment either
 * copy changed (station#3423 review LOW). `jsQR` — already pure JS,
 * decodes raw pixel arrays, no DOM — has the same shape of input
 * QRDisplay/QRScanner produce and consume in production. No new
 * dependency, runs on every platform and in CI.
 *
 * Error-correction level is the one QR option this file does not import
 * from a shared constant: neither `QRDisplay`'s `QRCode.toCanvas` call nor
 * this file's `QRCode.create` call passes `errorCorrectionLevel`, so both
 * get the SAME `qrcode` package default rather than two copies of a chosen
 * value that could drift independently. `QRDisplay.test.tsx` pins that
 * `QRDisplay` passes none.
 */
import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { rasterizeQr } from './qr-raster.test-fixtures';

function encodeAndDecode(url: string, targetWidth = 256, margin?: number) {
  const image = rasterizeQr(url, { targetWidth, margin });
  return jsQR(image.data, image.width, image.height);
}

describe('QR encode → decode round-trip', () => {
  const TEST_URL = 'http://192.168.1.42:3141';

  it('encodes a server URL and jsqr reads it back exactly', () => {
    const result = encodeAndDecode(TEST_URL);
    expect(result).not.toBeNull();
    expect(result!.data).toBe(TEST_URL);
  });

  it('handles URLs with paths and query strings', () => {
    const url = 'http://192.168.1.1:3141/api/system/status?check=1';
    const result = encodeAndDecode(url);
    expect(result?.data).toBe(url);
  });

  it('handles localhost URLs', () => {
    const url = 'http://localhost:3141';
    const result = encodeAndDecode(url);
    expect(result?.data).toBe(url);
  });

  it('smaller rendered size (120px) still produces a scannable QR', () => {
    const result = encodeAndDecode(TEST_URL, 120, 1);
    expect(result?.data).toBe(TEST_URL);
  });
});
