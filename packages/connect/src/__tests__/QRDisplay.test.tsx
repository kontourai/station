// @vitest-environment jsdom
/**
 * archive#3423: renders the real `QRDisplay` with `qrcode` mocked and asserts on
 * the actual `QRCode.toCanvas` call, so that its options cannot drift from
 * `qr-render-options.ts`, which the round-trip tests draw with.
 */
import { render, waitFor } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

const { toCanvas } = vi.hoisted(() => ({
  toCanvas: vi.fn().mockResolvedValue(undefined),
}));

// QRDisplay does `import('qrcode').then((QRCode) => QRCode.toCanvas(...))`
// — the dynamic-import namespace object needs `toCanvas` reachable both as
// a named export and via `.default` so this mock matches real interop
// shapes regardless of how the bundler resolves the CJS `qrcode` package.
vi.mock('qrcode', () => ({ toCanvas, default: { toCanvas } }));

import { QRDisplay } from '../react/QRDisplay';
import {
  QR_COLOR,
  QR_ERROR_CORRECTION,
  QR_MARGIN,
} from '../react/qr-render-options';

describe('QRDisplay renders through the shared qr-render-options constants', () => {
  test('passes the shared options and nothing else', async () => {
    toCanvas.mockClear();
    render(<QRDisplay url="http://192.168.1.42:3141" size={160} />);

    await waitFor(() => expect(toCanvas).toHaveBeenCalledTimes(1));

    const [, url, options] = toCanvas.mock.calls[0] as [
      unknown,
      string,
      Record<string, unknown>,
    ];
    expect(url).toBe('http://192.168.1.42:3141');
    // The whole object: an option added here alone would not be tested.
    expect(options).toEqual({
      width: 160,
      margin: QR_MARGIN,
      color: QR_COLOR,
      errorCorrectionLevel: QR_ERROR_CORRECTION,
    });
  });
});
