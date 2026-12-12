// @vitest-environment jsdom
import {
  PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
  PUBLIC_STATION_HANDSHAKE_PATH,
} from '@kontourai/station-contracts/environment-security';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  accessRequestNeedsOwnAddress,
  describeAccessRequestFailure,
} from '../core/devicePairing';
import { JoinDevicePairingPanel } from '../react/DevicePairingPanel';
import { pairingHandshake } from './fixtures/pairing-handshake';

const OTHER_STATION = 'https://studio.example.test:8443';

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
});
afterEach(() => vi.restoreAllMocks());

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
const accessRequests = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.filter(([input]) =>
    String(input).endsWith(PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH),
  );

describe('asking for access from another address (the cross-address fallback)', () => {
  test('a web page never offers Request access to a Station at another address: it points there, and sends nothing', () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        originIsStation={false}
        directEndpoint={OTHER_STATION}
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Request access' })).toBeNull();
    expect(
      screen.getByText('No code? Ask from the Station’s own address'),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'The Station takes access requests only from its own address. Open studio.example.test:8443 and ask there, or use a code.',
      ),
    ).toBeTruthy();
    const link = screen.getByRole('link', {
      name: 'Open studio.example.test:8443',
    });
    expect(link.getAttribute('href')).toBe(OTHER_STATION);
    // A new tab by default, never able to reach back into this page.
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    // No note about where it is saved unless the caller says so.
    expect(screen.queryByText(/is saved there/)).toBeNull();
    expect(accessRequests(spy)).toHaveLength(0);
  });

  test('on the unpaired screen it opens in place, and from Open another Station it says it is saved there', () => {
    const { unmount } = render(
      <JoinDevicePairingPanel
        initialMode="direct"
        originIsStation={false}
        directEndpoint={OTHER_STATION}
        openOwnAddressInSameTab
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('link', { name: /^Open studio/ }).getAttribute('target'),
    ).toBeNull();
    unmount();
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        originIsStation={false}
        directEndpoint={OTHER_STATION}
        ownAddressNotSavedHere
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(
      screen.getByText(
        'It opens in a new tab and is saved there, not in Stations you can open here. Use a code to add it here.',
      ),
    ).toBeTruthy();
  });

  test('the packaged app may ask for access at any address', async () => {
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === PUBLIC_STATION_HANDSHAKE_PATH) return pairingHandshake();
        expect(path).toBe(PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH);
        return json({ error: 'rate_limited' }, 429);
      });
    render(
      <JoinDevicePairingPanel
        initialMode="direct"
        originIsStation={false}
        hostAppName="Station"
        directEndpoint={OTHER_STATION}
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByText(/Ask from the Station’s own address/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
    await waitFor(() => expect(accessRequests(spy)).toHaveLength(1));
    const [input, init] = accessRequests(spy)[0]!;
    expect(new URL(String(input)).origin).toBe(OTHER_STATION);
    expect(JSON.parse(String((init as RequestInit).body))).toMatchObject({
      showsMatchNumber: true,
    });
  });

  test('the rule: the page’s own address, the packaged app and a bare mistake are never in the way', () => {
    expect(accessRequestNeedsOwnAddress(window.location.origin)).toBe(false);
    expect(accessRequestNeedsOwnAddress(OTHER_STATION)).toBe(true);
    expect(accessRequestNeedsOwnAddress(OTHER_STATION, true)).toBe(false);
    expect(accessRequestNeedsOwnAddress('not an address')).toBe(false);
  });

  test('a refusal from the Station says nothing was sent and where to go, for the code and the status alike', () => {
    const own =
      'The Station takes access requests only from its own address, so nothing was sent. Open studio.example.test:8443 and ask there, or use a code from the Station.';
    expect(
      describeAccessRequestFailure(
        { code: 'origin_forbidden', status: 403 },
        OTHER_STATION,
      ),
    ).toBe(own);
    expect(describeAccessRequestFailure({ status: 403 }, OTHER_STATION)).toBe(
      own,
    );
    // A refusal for another reason keeps its own words.
    expect(
      describeAccessRequestFailure({ code: 'insufficient_scope', status: 403 }),
    ).toContain('review permissions');
    // With no address to name, it still says what to do.
    expect(
      describeAccessRequestFailure({ code: 'origin_forbidden', status: 403 }),
    ).toContain('Open the Station’s own address and ask there');
  });
});
