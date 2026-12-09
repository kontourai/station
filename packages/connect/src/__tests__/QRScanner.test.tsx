// @vitest-environment jsdom
import { fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { jsQR } = vi.hoisted(() => ({
  jsQR: vi.fn(),
}));

vi.mock('jsqr', () => ({ default: jsQR }));

import { encodeDevicePairingPayload } from '../core/devicePairing';
import { QRScanner } from '../react/QRScanner';

describe('QRScanner camera lifecycle', () => {
  const stopTrack = vi.fn();
  const getUserMedia = vi.fn();

  beforeEach(() => {
    stopTrack.mockReset();
    getUserMedia.mockReset();
    jsQR.mockReset();
    jsQR.mockReturnValue(null);
    getUserMedia.mockResolvedValue({
      getTracks: () => [{ stop: stopTrack }],
    } as unknown as MediaStream);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    Object.defineProperties(HTMLVideoElement.prototype, {
      readyState: { configurable: true, get: () => 4 },
      videoHeight: { configurable: true, get: () => 480 },
      videoWidth: { configurable: true, get: () => 640 },
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn(() => ({
        data: new Uint8ClampedArray(4),
        height: 1,
        width: 1,
      })),
    } as unknown as CanvasRenderingContext2D);
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn(() => 1),
    );
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test('offers manual entry from the camera-denied error state instead of dead-ending', async () => {
    getUserMedia.mockRejectedValue(
      Object.assign(new Error('denied'), { name: 'NotAllowedError' }),
    );
    const onManualEntry = vi.fn();

    const { findByText, getByRole } = render(
      <QRScanner
        onScan={vi.fn()}
        onCancel={vi.fn()}
        onManualEntry={onManualEntry}
      />,
    );

    await findByText('Camera permission denied. Please allow camera access.');
    const manualButton = getByRole('button', {
      name: 'Enter the pairing code manually',
    });
    fireEvent.click(manualButton);
    expect(onManualEntry).toHaveBeenCalledTimes(1);
  });

  test('retries camera acquisition after a denial and stops the recovered stream on cancel', async () => {
    getUserMedia.mockRejectedValueOnce(
      Object.assign(new Error('denied'), { name: 'NotAllowedError' }),
    );
    const onCancel = vi.fn();
    const { findByRole, getByRole } = render(
      <QRScanner onScan={vi.fn()} onCancel={onCancel} />,
    );
    fireEvent.click(await findByRole('button', { name: 'Try camera again' }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(document.querySelector('video')?.srcObject).toBeTruthy(),
    );
    fireEvent.click(getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(stopTrack).toHaveBeenCalledOnce();
  });

  test.each([
    ['NotFoundError', 'Requested device not found'],
    ['NotSupportedError', 'Not supported'],
    ['OverconstrainedError', 'Constraints could not be satisfied'],
  ])(
    'reports a missing camera (%s) as unavailable instead of an error',
    async (name, message) => {
      getUserMedia.mockRejectedValue(
        Object.assign(new Error(message), { name }),
      );
      const onUnavailable = vi.fn();
      const { queryByText } = render(
        <QRScanner
          onScan={vi.fn()}
          onCancel={vi.fn()}
          onUnavailable={onUnavailable}
        />,
      );

      await waitFor(() => expect(onUnavailable).toHaveBeenCalledOnce());
      expect(queryByText(/Camera error/)).toBeNull();
    },
  );

  test('an empty device list alone does not report the camera unavailable: capture is still attempted', async () => {
    // Before a grant some engines list no camera even when one exists.
    const enumerateDevices = vi.fn(async () => [
      { kind: 'audioinput', deviceId: '', groupId: '', label: '' },
    ]);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia, enumerateDevices },
    });
    const onUnavailable = vi.fn();
    render(
      <QRScanner
        onScan={vi.fn()}
        onCancel={vi.fn()}
        onUnavailable={onUnavailable}
      />,
    );

    await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(document.querySelector('video')?.srcObject).toBeTruthy(),
    );
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  test('a missing camera API reports unavailable without an error', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: undefined,
    });
    const onUnavailable = vi.fn();
    const { queryByText } = render(
      <QRScanner
        onScan={vi.fn()}
        onCancel={vi.fn()}
        onUnavailable={onUnavailable}
      />,
    );

    await waitFor(() => expect(onUnavailable).toHaveBeenCalledOnce());
    expect(queryByText(/Camera error/)).toBeNull();
  });

  test('a refused camera is an announced error, never reported unavailable', async () => {
    getUserMedia.mockRejectedValue(
      Object.assign(new Error('denied'), { name: 'NotAllowedError' }),
    );
    const onUnavailable = vi.fn();
    const { findByRole } = render(
      <QRScanner
        onScan={vi.fn()}
        onCancel={vi.fn()}
        onManualEntry={vi.fn()}
        onUnavailable={onUnavailable}
      />,
    );

    const alert = await findByRole('alert');
    expect(alert.textContent).toBe(
      'Camera permission denied. Please allow camera access.',
    );
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  test('a granted camera whose video fails to play is an error, never reported unavailable', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(
      Object.assign(new Error('Not supported'), { name: 'NotSupportedError' }),
    );
    const onUnavailable = vi.fn();
    const { findByRole, getByRole } = render(
      <QRScanner
        onScan={vi.fn()}
        onCancel={vi.fn()}
        onManualEntry={vi.fn()}
        onUnavailable={onUnavailable}
      />,
    );

    expect((await findByRole('alert')).textContent).toBe(
      'Camera error: Not supported',
    );
    expect(getByRole('button', { name: 'Try camera again' })).toBeTruthy();
    expect(onUnavailable).not.toHaveBeenCalled();
    expect(stopTrack).toHaveBeenCalledOnce();
  });

  test('a busy camera is still an error with manual entry, not unavailable', async () => {
    getUserMedia.mockRejectedValue(
      Object.assign(new Error('Could not start video source'), {
        name: 'NotReadableError',
      }),
    );
    const onUnavailable = vi.fn();
    const { findByText, getByRole } = render(
      <QRScanner
        onScan={vi.fn()}
        onCancel={vi.fn()}
        onManualEntry={vi.fn()}
        onUnavailable={onUnavailable}
      />,
    );

    await findByText('Camera error: Could not start video source');
    expect(
      getByRole('button', { name: 'Enter the pairing code manually' }),
    ).toBeTruthy();
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  test('omits the manual-entry affordance when no handler is supplied', async () => {
    getUserMedia.mockRejectedValue(
      Object.assign(new Error('denied'), { name: 'NotAllowedError' }),
    );

    const { findByText, queryByRole } = render(
      <QRScanner onScan={vi.fn()} onCancel={vi.fn()} />,
    );

    await findByText('Camera permission denied. Please allow camera access.');
    expect(
      queryByRole('button', { name: 'Enter the pairing code manually' }),
    ).toBeNull();
  });

  test('does not reacquire the camera when callback identities change', async () => {
    const firstScan = vi.fn();
    const { rerender, unmount } = render(
      <QRScanner onScan={firstScan} onCancel={vi.fn()} />,
    );

    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));
    rerender(<QRScanner onScan={vi.fn()} onCancel={vi.fn()} />);
    await Promise.resolve();

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    unmount();
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  test('delivers one valid scan and stops the stream before cancel or unmount', async () => {
    const firstScan = vi.fn();
    const replacementScan = vi.fn();
    const onCancel = vi.fn();
    const payload = encodeDevicePairingPayload({
      protocolVersion: 1,
      environmentId: 'environment-1',
      offerId: 'offer',
      challenge: 'challenge',
      endpoint: 'https://station.example.test',
      scope: 'orchestration:read orchestration:operate',
      expiresAt: Date.now() + 60_000,
    });
    jsQR.mockReturnValue({ data: payload });

    const { getByRole, rerender, unmount } = render(
      <QRScanner onScan={firstScan} onCancel={onCancel} />,
    );

    await waitFor(() => expect(firstScan).toHaveBeenCalledTimes(1));
    expect(firstScan).toHaveBeenCalledWith(payload);
    expect(stopTrack).toHaveBeenCalledTimes(1);

    rerender(<QRScanner onScan={replacementScan} onCancel={onCancel} />);
    fireEvent.click(getByRole('button', { name: 'Cancel' }));
    unmount();

    expect(firstScan).toHaveBeenCalledTimes(1);
    expect(replacementScan).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });
});
