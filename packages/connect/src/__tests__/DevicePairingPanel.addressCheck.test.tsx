// @vitest-environment jsdom
import {
  PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH,
  PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
} from '@kontourai/station-contracts/environment-security';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { checkPairingAddress } from '../core/devicePairing';
import { JoinDevicePairingPanel } from '../react/DevicePairingPanel';

const STATION = 'https://studio.example.test';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Routes the two paths the panel calls: the address check and the code request. */
function stationFetch(
  check: () => Response | Promise<Response>,
  request: () => Response = () =>
    json(
      {
        requestId: 'request-1',
        offerId: 'offer-1',
        deviceName: 'This browser',
        scope: 'station:interactive',
        createdAt: Date.now(),
        status: 'pending',
      },
      202,
    ),
) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH) return check();
    if (path === PUBLIC_DEVICE_PAIRING_REQUEST_PATH) return request();
    throw new Error(`unexpected request to ${path}`);
  });
}
const codeRequests = (spy: ReturnType<typeof stationFetch>) =>
  spy.mock.calls.filter(
    ([input]) =>
      new URL(String(input)).pathname === PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
  );

function openManual() {
  render(
    <JoinDevicePairingPanel
      initialMode="manual"
      onPaired={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
}
function typeAddressAndCode() {
  fireEvent.change(screen.getByLabelText('Station server address'), {
    target: { value: STATION },
  });
  fireEvent.change(screen.getByLabelText('Pairing code'), {
    target: { value: 'PAIRME2345' },
  });
}

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
});
afterEach(() => vi.restoreAllMocks());

describe('the address check on the connect screen (first-run-10 and 11)', () => {
  test('says it found the Station, with no name, and that it accepts this device’s address, before Connect', async () => {
    stationFetch(() => json({ accepts: true }));
    openManual();
    typeAddressAndCode();
    expect(
      (await screen.findByText(/Found the Station/)).textContent?.trim(),
    ).toBe('Found the Station, and it accepts this device’s address.');
    expect(
      (screen.getByRole('button', { name: 'Connect' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  test('a blocked address says the code is unused, gives both fixes and a copy row, and sends nothing', async () => {
    const spy = stationFetch(() => json({ accepts: false }));
    openManual();
    typeAddressAndCode();
    const note = await screen.findByRole('alert');
    expect(note.textContent).toContain(
      'This Station can’t accept this page yet',
    );
    expect(note.textContent).toContain('Your code hasn’t been used');
    expect(note.textContent).toContain('Scan the square code instead');
    expect(note.textContent).toContain(
      'Station › Devices with access › Allowed addresses',
    );
    expect(note.textContent).toContain(window.location.origin);
    expect(
      screen.getByRole('button', { name: 'Copy this address' }),
    ).toBeTruthy();
    // Check again leads, and Connect is gone while the address is refused.
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Connect/ })).toBeNull();
    expect(note.textContent).toContain('This page’s address isn’t on the Station’s list');
    expect(screen.getByText('To paste into the Station’s allowed addresses')).toBeTruthy();
    // Submitting the form (Return in the code field) sends nothing either.
    fireEvent.submit(
      screen.getByLabelText('Pairing code').closest('form') as HTMLFormElement,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The point: the single-use code was never sent.
    expect(codeRequests(spy)).toHaveLength(0);
  });

  test('check again re-asks, and the code goes only once the Station says yes', async () => {
    let accepts = false;
    const spy = stationFetch(() => json({ accepts }));
    openManual();
    typeAddressAndCode();
    await screen.findByText('This Station can’t accept this page yet');
    accepts = true;
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await screen.findByText(/it accepts this device’s address/);
    expect(codeRequests(spy)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(codeRequests(spy)).toHaveLength(1));
  });

  test('an address that cannot be reached is not blocked as if it refused, and the code is kept', async () => {
    const spy = stationFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    openManual();
    typeAddressAndCode();
    const note = await screen.findByRole('alert');
    // An older Station that refuses the page looks exactly like an unreachable
    // one, so the copy covers both.
    expect(note.textContent).toContain(
      'No answer from a Station at this address. Your code hasn’t been used. Check the address, that the Station is running, and that it allows this page’s address.',
    );
    expect(note.textContent).not.toContain('can’t accept this page');
    expect(codeRequests(spy)).toHaveLength(0);
  });

  test('a Station that predates the check is not refused: Connect works as before', async () => {
    const spy = stationFetch(() => json({ error: 'not_found' }, 404));
    openManual();
    typeAddressAndCode();
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Connect' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(codeRequests(spy)).toHaveLength(1));
  });

  test('Connect asks again at send time, so an answer that went stale never spends the code', async () => {
    let accepts = true;
    const spy = stationFetch(() => json({ accepts }));
    openManual();
    typeAddressAndCode();
    await screen.findByText(/it accepts this device’s address/);
    // The Station's list changed between the typed check and the click.
    accepts = false;
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await screen.findByText('This Station can’t accept this page yet');
    expect(codeRequests(spy)).toHaveLength(0);
  });

  test('the check runs wherever a code is typed: there is no way to turn it off', async () => {
    const spy = stationFetch(() => json({ accepts: false }));
    render(
      <JoinDevicePairingPanel
        initialMode="manual"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    typeAddressAndCode();
    await screen.findByText('This Station can’t accept this page yet');
    expect(
      spy.mock.calls.filter(
        ([input]) =>
          new URL(String(input)).pathname ===
          PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH,
      ).length,
    ).toBeGreaterThan(0);
    expect(codeRequests(spy)).toHaveLength(0);
  });
});

describe('checkPairingAddress', () => {
  test('is a bare credential-free read that carries no body and no custom headers', async () => {
    const spy = stationFetch(() => json({ accepts: true }));
    await checkPairingAddress(STATION);
    const [url, init] = spy.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      `${STATION}${PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH}`,
    );
    expect(init).toMatchObject({
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
    });
    expect(init?.body).toBeUndefined();
    // No custom header: any would force a preflight an unlisted page cannot pass.
    expect(init?.headers).toBeUndefined();
  });

  // The answer is one boolean. Whatever else a Station puts in it is never
  // read, so there is no name for a Station to push onto this screen.
  test.each([
    ['a name', { accepts: true, stationName: 'Studio Mac' }],
    ['a name with a control character', { accepts: true, stationName: `Bad${String.fromCharCode(7)}Name` }],
    ['a source', { accepts: true, source: 'startup' }],
  ])('ignores %s in the answer', async (_label, body) => {
    stationFetch(() => json(body));
    expect(await checkPairingAddress(STATION)).toEqual({ state: 'accepted' });
  });

  test.each([
    ['an oversized answer', () => new Response('x'.repeat(2_000))],
    ['an answer that is not JSON', () => new Response('<html>')],
    ['a server error', () => json({}, 500)],
    ['an answer without a verdict', () => json({ hello: 'world' })],
  ])('reads %s as unreachable, never as accepted', async (_label, answer) => {
    stationFetch(answer);
    expect(await checkPairingAddress(STATION)).toEqual({
      state: 'unreachable',
    });
  });

  test('a page on the Station’s own address is accepted without asking', async () => {
    const spy = stationFetch(() => json({ accepts: false }));
    expect(await checkPairingAddress(window.location.origin)).toEqual({
      state: 'accepted',
    });
    expect(spy).not.toHaveBeenCalled();
  });
});
