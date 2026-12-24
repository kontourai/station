/**
 * Draws a QR code the way `QRDisplay` does, without a canvas: `qrcode`'s
 * `QRCode.create` is the encoding step `QRCode.toCanvas` runs before it paints
 * modules, and this paints them into an RGBA buffer `jsqr` decodes — the same
 * buffer shape `QRScanner` reads from its canvas. Colors and quiet zone come
 * from `QRDisplay`'s own `qr-render-options.ts`, so the two cannot drift.
 * So does the error-correction level (`QRDisplay.test.tsx` pins it).
 */
import QRCode from 'qrcode';
import {
  QR_COLOR,
  QR_ERROR_CORRECTION,
  QR_MARGIN,
} from '../react/qr-render-options';

function hexToRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

const DARK_RGB = hexToRgb(QR_COLOR.dark);
const LIGHT_RGB = hexToRgb(QR_COLOR.light);

export interface RasterizedQr {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Encodes `text` and paints it at roughly `targetWidth` pixels square. */
export function rasterizeQr(
  text: string,
  { targetWidth = 256, margin = QR_MARGIN } = {},
): RasterizedQr {
  const { size, data: modules } = QRCode.create(text, {
    errorCorrectionLevel: QR_ERROR_CORRECTION,
  }).modules;
  const scale = Math.max(1, Math.floor(targetWidth / (size + margin * 2)));
  const dim = (size + margin * 2) * scale;
  const data = new Uint8ClampedArray(dim * dim * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = LIGHT_RGB[0];
    data[i + 1] = LIGHT_RGB[1];
    data[i + 2] = LIGHT_RGB[2];
    data[i + 3] = 255;
  }
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (!modules[row * size + col]) continue;
      const px0 = (col + margin) * scale;
      const py0 = (row + margin) * scale;
      for (let dy = 0; dy < scale; dy++) {
        const rowOffset = (py0 + dy) * dim;
        for (let dx = 0; dx < scale; dx++) {
          const idx = (rowOffset + px0 + dx) * 4;
          data[idx] = DARK_RGB[0];
          data[idx + 1] = DARK_RGB[1];
          data[idx + 2] = DARK_RGB[2];
          data[idx + 3] = 255;
        }
      }
    }
  }
  return { data, width: dim, height: dim };
}
