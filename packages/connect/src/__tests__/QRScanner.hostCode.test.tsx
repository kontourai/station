// @vitest-environment jsdom
/**
 * The in-app scanner reads the QR code a Station host actually shows.
 *
 * Nothing between the host and the scanner is stubbed except the camera: the
 * host panel builds its QR value from a real offer, `qrcode` encodes that
 * value and paints it the way `QRDisplay` does, the scanner's canvas hands
 * those pixels to the real `jsqr`, and the real pairing parser reads the
 * result. Only `QRDisplay` is replaced, to record the value the host gave it.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { encodeDevicePairingPayload } from '../core/devicePairing';
import {
  encodeBrowserPairingLink,
  encodePairingDeepLink,
} from '../core/pairingDeepLink';
import {
  HostDevicePairingPanel,
  JoinDevicePairingPanel,
} from '../react/DevicePairingPanel';
import { QRScanner } from '../react/QRScanner';
import { rasterizeQr } from './qr-raster.test-fixtures';

vi.mock('../react/QRDisplay', () => ({
  QRDisplay: ({ url }: { url: string }) => (
    <div data-testid="pairing-qr" data-payload={url} />
  ),
}));

const OFFER = {
  protocolVersion: 1 as const,
  environmentId: 'environment-host-qr',
  offerId: 'offer-host-qr',
  challenge: 'challenge-host-qr',
  manualCode: 'PAIRME2345',
  endpoint: 'https://station.public.test',
  scope: 'orchestration:read orchestration:operate',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** A camera whose every frame is the given QR code. */
function pointCameraAt(text: string) {
  const frame = rasterizeQr(text, { targetWidth: 480 });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(
        async () => ({ getTracks: () => [{ stop: vi.fn() }] }) as never,
      ),
    },
  });
  Object.defineProperties(HTMLVideoElement.prototype, {
    readyState: { configurable: true, get: () => 4 },
    videoHeight: { configurable: true, get: () => frame.height },
    videoWidth: { configurable: true, get: () => frame.width },
  });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
    getImageData: vi.fn(() => frame),
  } as unknown as CanvasRenderingContext2D);
  // Each frame is the same code, so the scanner only ever needs the first
  // one; a later frame would only repeat it.
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1),
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
}

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'mediaDevices');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** What the host panel puts in its QR code for a fresh offer. */
async function hostQrValue(expiresAt: number): Promise<string> {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === '/api/pairing/requests') return json({ requests: [] });
    if (path === '/api/pairing/devices') return json({ devices: [] });
    if (path === '/api/pairing/offers' && init?.method === 'POST')
      return json({ ...OFFER, expiresAt }, 201);
    return json({ error: 'unexpected' }, 500);
  });
  render(
    <HostDevicePairingPanel
      apiBase="https://station.example.test"
      publicEndpoint={OFFER.endpoint}
      getCredential={() => 'operator-credential'}
      onCancel={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create pairing code' }));
  await screen.findByText(OFFER.manualCode);
  const value = screen.getByTestId('pairing-qr').getAttribute('data-payload');
  cleanup();
  vi.restoreAllMocks();
  if (!value) throw new Error('The host rendered no QR value.');
  return value;
}

describe('scanning the code a Station host shows', () => {
  test('the in-app scanner pairs from the app link the host QR shows by default', async () => {
    const shown = await hostQrValue(Date.now() + 5 * 60_000);
    // The default QR opens the phone's Station app, not the raw payload.
    expect(shown).toMatch(
      /^station-stable:\/\/pair\?linkVersion=1&clientChannel=stable&payload=/,
    );

    pointCameraAt(shown);
    render(<JoinDevicePairingPanel onPaired={vi.fn()} onCancel={vi.fn()} />);

    expect(await screen.findByText('Review pairing offer')).toBeTruthy();
    expect(
      screen.getByText(
        new RegExp(
          `Backend ID: ${OFFER.environmentId}\\. Endpoint:\\s*${OFFER.endpoint.replace(/\./g, '\\.')}`,
        ),
      ),
    ).toBeTruthy();
  });

  test('an expired host code is named on screen and scanning continues', async () => {
    const offer = { ...OFFER, expiresAt: Date.now() - 1_000 };
    pointCameraAt(
      encodePairingDeepLink({
        payload: encodeDevicePairingPayload(offer),
        clientChannel: 'nightly',
      }),
    );
    const onScan = vi.fn();
    render(<QRScanner onScan={onScan} onCancel={vi.fn()} />);

    expect(
      await screen.findByText(
        'This pairing code expired. Make a new one on the Station.',
      ),
    ).toBeTruthy();
    expect(onScan).not.toHaveBeenCalled();
    // Still looking: the next frame is requested rather than the camera
    // being stopped.
    await waitFor(() => expect(requestAnimationFrame).toHaveBeenCalled());
  });

  test.each([
    [
      'the raw payload (Scan with → Station app: Scan a QR code)',
      (payload: string) => payload,
      OFFER.endpoint,
    ],
    [
      'a Nightly app link scanned in any channel’s app',
      (payload: string) =>
        encodePairingDeepLink({ payload, clientChannel: 'nightly' }),
      OFFER.endpoint,
    ],
    [
      'a browser link copied from a host on localhost',
      (payload: string) =>
        encodeBrowserPairingLink({
          payload,
          browserUrl: 'http://localhost:5481',
        }),
      // Read away from that browser address, the link's localhost would be
      // this device: the offer's own endpoint is kept.
      OFFER.endpoint,
    ],
    [
      'a browser link copied from a host on a LAN address',
      (payload: string) =>
        encodeBrowserPairingLink({
          payload,
          browserUrl: 'http://192.168.1.20:5173',
        }),
      OFFER.endpoint,
    ],
    [
      'a browser link to this very page',
      (payload: string) =>
        encodeBrowserPairingLink({
          payload,
          browserUrl: window.location.origin,
        }),
      // On its own browser address it pairs through that address, as it does
      // when opened there.
      window.location.origin,
    ],
  ])(
    'the scanner hands on %s as one raw payload',
    async (_label, shown, endpoint) => {
      const payload = encodeDevicePairingPayload({
        ...OFFER,
        expiresAt: Date.now() + 60_000,
      });
      pointCameraAt(shown(payload));
      const onScan = vi.fn();
      render(<QRScanner onScan={onScan} onCancel={vi.fn()} />);

      await waitFor(() => expect(onScan).toHaveBeenCalledOnce());
      const scanned = String(onScan.mock.calls[0]?.[0]);
      expect(scanned.startsWith('station-pairing:v1:')).toBe(true);
      expect(
        JSON.parse(
          atob(
            scanned
              .slice('station-pairing:v1:'.length)
              .replace(/-/g, '+')
              .replace(/_/g, '/'),
          ),
        ),
      ).toMatchObject({ offerId: OFFER.offerId, endpoint });
    },
  );

  test('a browser link this page cannot pair through is named and scanning continues', async () => {
    // A page on a plain-HTTP LAN address reading a link to that same address:
    // pairing through it is refused, so the scanner must not stop on it.
    const dom = (
      globalThis as {
        jsdom?: { reconfigure(options: { url: string }): void };
      }
    ).jsdom;
    if (!dom) throw new Error('This test needs the jsdom environment.');
    const original = window.location.href;
    dom.reconfigure({ url: 'http://192.168.1.20:5173/' });
    try {
      pointCameraAt(
        encodeBrowserPairingLink({
          payload: encodeDevicePairingPayload({
            ...OFFER,
            expiresAt: Date.now() + 60_000,
          }),
          browserUrl: 'http://192.168.1.20:5173',
        }),
      );
      const onScan = vi.fn();
      render(<QRScanner onScan={onScan} onCancel={vi.fn()} />);

      expect(
        await screen.findByText(
          'This pairing link’s address can’t be used here. Scan the code shown on the Station.',
        ),
      ).toBeTruthy();
      expect(onScan).not.toHaveBeenCalled();
      await waitFor(() => expect(requestAnimationFrame).toHaveBeenCalled());
    } finally {
      cleanup();
      dom.reconfigure({ url: original });
    }
  });

  test('a QR code that is not a Station code is named while scanning continues', async () => {
    pointCameraAt('https://example.com/menu');
    const onScan = vi.fn();
    render(<QRScanner onScan={onScan} onCancel={vi.fn()} />);

    expect(
      await screen.findByText('This isn’t a Station pairing code.'),
    ).toBeTruthy();
    expect(onScan).not.toHaveBeenCalled();
  });
});
