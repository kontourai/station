// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { HostDevicePairingPanel } from '../react/DevicePairingPanel';

vi.mock('../react/QRDisplay', () => ({
  QRDisplay: ({ url }: { url: string }) => (
    <div data-testid="pairing-qr" data-payload={url} />
  ),
}));

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const TYPED = 'https://station.example.com';

/**
 * A Station with no HTTPS route, so Connect a device opens on its address
 * form. `check` is how it answers the typed-address check: a result, or an
 * HTTP status for a host that has no check (an older Station's 404).
 */
function station(
  check: 'same-station' | 'different-station' | 'unreachable' | number,
  /** Holds the check's answer until it resolves, like a slow address. */
  held?: Promise<void>,
) {
  const checked: unknown[] = [];
  const created: string[] = [];
  const request = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/system/routes')
        return json({ environmentId: 'env-1', routes: [] });
      if (url.pathname === '/api/pairing/requests')
        return json({ requests: [] });
      if (url.pathname === '/api/pairing/devices') return json({ devices: [] });
      if (url.pathname === '/api/pairing/endpoint-check') {
        const body = JSON.parse(String(init?.body)) as { endpoint: string };
        checked.push(body);
        await held;
        return typeof check === 'number'
          ? json({ error: 'not_found' }, check)
          : json({ endpoint: body.endpoint, result: check });
      }
      if (url.pathname === '/api/pairing/offers' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as {
          endpoint: string;
          scope: string;
        };
        created.push(body.endpoint);
        return json(
          {
            protocolVersion: 1,
            environmentId: 'env-1',
            offerId: `offer-${created.length}`,
            challenge: 'challenge',
            manualCode: `CODE${created.length}`,
            endpoint: body.endpoint,
            scope: body.scope,
            expiresAt: Date.now() + 5 * 60_000,
          },
          201,
        );
      }
      return json({ error: 'unexpected' }, 404);
    },
  );
  return { request, checked, created };
}

async function typeAndCreate(request: typeof fetch, address = TYPED) {
  render(
    <HostDevicePairingPanel
      quickPair
      apiBase="http://127.0.0.1:3481"
      publicEndpoint="http://127.0.0.1:3481"
      getCredential={() => 'device'}
      request={request}
      onCancel={vi.fn()}
    />,
  );
  fireEvent.change(await screen.findByLabelText('Pairing endpoint'), {
    target: { value: address },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create pairing code' }));
}

describe('Connect a device: checking a typed address (#6048)', () => {
  test('an address that answers as this Station gets its code', async () => {
    const { request, checked, created } = station('same-station');
    await typeAndCreate(request);
    expect(await screen.findByTestId('pairing-qr')).toBeTruthy();
    expect(checked).toEqual([{ endpoint: TYPED }]);
    expect(created).toEqual([TYPED]);
  });

  test('a different Station there stops the code until the operator creates it anyway', async () => {
    const { request, created } = station('different-station');
    await typeAndCreate(request);
    expect(
      await screen.findByText('A different Station answers at this address.'),
    ).toBeTruthy();
    expect(created).toEqual([]);
    expect(screen.queryByTestId('pairing-qr')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create anyway' }));
    expect(await screen.findByTestId('pairing-qr')).toBeTruthy();
    expect(created).toEqual([TYPED]);
  });

  test('no answer says so, and still allows the code', async () => {
    const { request, checked, created } = station('unreachable');
    await typeAndCreate(request);
    expect(
      await screen.findByText(
        'No Station answered at this address from this computer. Your phone may still reach it.',
      ),
    ).toBeTruthy();
    expect(created).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Create anyway' }));
    expect(await screen.findByTestId('pairing-qr')).toBeTruthy();
    // Creating anyway does not ask again.
    expect(checked).toHaveLength(1);
    expect(created).toEqual([TYPED]);
  });

  test('shows the typed address under its code, for typing on the other device', async () => {
    const { request } = station('same-station');
    await typeAndCreate(request);
    await screen.findByTestId('pairing-qr');
    expect(screen.getByText('CODE1')).toBeTruthy();
    expect(screen.getByText(TYPED)).toBeTruthy();
  });

  test.each([
    [
      'garden studio',
      'That isn’t a web address. Use one like https://studio.example.ts.net.',
    ],
    [
      'http://127.0.0.1:3481',
      'This address only works on this computer. Use an HTTPS address your phone can reach, such as Tailscale HTTPS.',
    ],
  ])(
    'refuses %s at the address field, and editing clears it',
    async (typed, message) => {
      const { request, checked, created } = station('same-station');
      await typeAndCreate(request, typed);
      const field = screen.getByLabelText('Pairing endpoint');
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(message);
      expect(field.getAttribute('aria-describedby')).toBe(alert.id);
      // Between the field and its button, not below the device list.
      expect(
        alert.compareDocumentPosition(
          screen.getByRole('button', { name: 'Create pairing code' }),
        ) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(checked).toEqual([]);
      expect(created).toEqual([]);
      fireEvent.change(field, { target: { value: TYPED } });
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  test('editing the address clears the warning', async () => {
    const { request } = station('different-station');
    await typeAndCreate(request);
    await screen.findByText('A different Station answers at this address.');
    fireEvent.change(screen.getByLabelText('Pairing endpoint'), {
      target: { value: 'https://other.example.com' },
    });
    expect(screen.queryByTestId('pairing-endpoint-check')).toBeNull();
  });

  test.each(['same-station', 'different-station', 'unreachable'] as const)(
    'an answer (%s) for an address edited away during the check is dropped',
    async (answer) => {
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { request, checked, created } = station(answer, held);
      await typeAndCreate(request);
      await screen.findByRole('button', { name: 'Checking the address…' });
      fireEvent.change(screen.getByLabelText('Pairing endpoint'), {
        target: { value: 'https://other.example.com' },
      });
      release();
      // The check finished: the button is back, with nothing to show for it.
      await screen.findByRole('button', { name: 'Create pairing code' });
      expect(checked).toEqual([{ endpoint: TYPED }]);
      expect(created).toEqual([]);
      expect(screen.queryByTestId('pairing-endpoint-check')).toBeNull();
      expect(screen.queryByTestId('pairing-qr')).toBeNull();
      // The address now in the field is checked on its own.
      fireEvent.click(
        screen.getByRole('button', { name: 'Create pairing code' }),
      );
      await waitFor(() => expect(checked).toHaveLength(2));
      expect(checked[1]).toEqual({ endpoint: 'https://other.example.com' });
    },
  );

  test.each([404, 403, 500])(
    'a host that answers %i has no check to give, and the code is made as before',
    async (status) => {
      const { request, checked, created } = station(status);
      await typeAndCreate(request);
      expect(await screen.findByTestId('pairing-qr')).toBeTruthy();
      expect(checked).toHaveLength(1);
      expect(created).toEqual([TYPED]);
    },
  );

  test.each([
    'https://127.0.0.1:3481',
    'https://127.0.0.2',
    'https://station.localhost',
    'https://[::1]:8443',
    'https://0.0.0.0:3481',
    'https://[::]',
    'https://[::ffff:7f00:1]',
    'https://[::ffff:0.0.0.0]',
  ])(
    'a loopback or unspecified address (%s) is refused before anything is asked',
    async (address) => {
      const { request, checked, created } = station('same-station');
      await typeAndCreate(request, address);
      await waitFor(() =>
        expect(
          screen.getByText(
            'This address only works on this computer. Use an HTTPS address your phone can reach, such as Tailscale HTTPS.',
          ),
        ).toBeTruthy(),
      );
      expect(checked).toEqual([]);
      expect(created).toEqual([]);
    },
  );
});
