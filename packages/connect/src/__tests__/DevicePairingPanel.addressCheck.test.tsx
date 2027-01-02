// @vitest-environment jsdom
import {
  DEVICE_PAIRING_OFFER_TTL_MS,
  PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH,
  PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
  PUBLIC_STATION_HANDSHAKE_PATH,
} from '@kontourai/station-contracts/environment-security';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { checkPairingAddress } from '../core/pairingAddressCheck';
import { JoinDevicePairingPanel } from '../react/DevicePairingPanel';
import { pairingHandshake } from './fixtures/pairing-handshake';

const STATION = 'https://studio.example.test';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * The public handshake a Station built before the address check answered on
 * 2026-12-08 (shape as recorded; values trimmed).
 */
const OLDER_STATION_HANDSHAKE = {
  schemaVersion: 1,
  environmentId: '339adbb7-eeb3-4c1e-8fa4-bcb5627e8d18',
  authentication: { scheme: 'bearer', protocolVersion: 1 },
  transports: { http: 1, sse: 1, websocket: 1 },
  compatibility: {
    serverVersion: '0.2.0',
    protocolVersion: 4,
    minClientProtocol: 1,
  },
};

/**
 * That Station's answer to the address check: its scope gate's refusal,
 * without CORS headers, which a browser hides from a cross-origin page by
 * failing the fetch.
 */
const olderStationHiddenRefusal = () => {
  throw new TypeError('Failed to fetch');
};

/**
 * Routes the paths the panel calls: the address check, the public handshake
 * (asked only when the check fails) and the code request.
 */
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
        expiresAt: Date.now() + DEVICE_PAIRING_OFFER_TTL_MS,
        status: 'pending',
        matchNumber: '482913',
      },
      202,
    ),
  handshake: () => Response | Promise<Response> = pairingHandshake,
) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH) return check();
    if (path === PUBLIC_STATION_HANDSHAKE_PATH) return handshake();
    if (path === PUBLIC_DEVICE_PAIRING_REQUEST_PATH) return request();
    throw new Error(`unexpected request to ${path}`);
  });
}
const handshakeReads = (spy: ReturnType<typeof stationFetch>) =>
  spy.mock.calls.filter(
    ([input]) =>
      new URL(String(input)).pathname === PUBLIC_STATION_HANDSHAKE_PATH,
  );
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

function typeAddressAndCodeIn(addressLabel: string) {
  fireEvent.change(screen.getByLabelText(addressLabel), {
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
  test('says it found a Station, with no name, and that it accepts this page’s address, before Connect', async () => {
    stationFetch(() => json({ accepts: true }));
    openManual();
    typeAddressAndCode();
    expect(
      (await screen.findByText(/Found a Station/)).textContent?.trim(),
    ).toBe(
      'Found a Station at this address, and it accepts this page’s address.',
    );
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
    // The QR code opens the Station app, not a page at another address
    // (#6048): the fix names the app, never "Station's own address".
    expect(note.textContent).toContain(
      'Scan the QR code on the computer with your phone’s Camera app. It opens the Station app',
    );
    expect(note.textContent).not.toContain('own address');
    expect(note.textContent).toContain(
      'Manage Station › Devices with access › Allowed addresses',
    );
    expect(note.textContent).toContain(window.location.origin);
    expect(
      screen.getByRole('button', { name: 'Copy this address' }),
    ).toBeTruthy();
    // Check again is the one way forward, and Connect is gone while refused.
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
    // One block: no red box around an amber one.
    expect(note.querySelectorAll('.pairing-error')).toHaveLength(0);
    expect(note.querySelectorAll('.pairing-warning')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /^Connect/ })).toBeNull();
    expect(note.textContent).toContain(
      'This page’s address isn’t on the Station’s list',
    );
    expect(
      screen.getByText('To paste into the Station’s allowed addresses'),
    ).toBeTruthy();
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
    await screen.findByText(/it accepts this page’s address/);
    expect(codeRequests(spy)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(codeRequests(spy)).toHaveLength(1));
  });

  test('an address that cannot be reached is not blocked as if it refused, and the code is kept', async () => {
    const spy = stationFetch(
      () => {
        throw new TypeError('Failed to fetch');
      },
      undefined,
      olderStationHiddenRefusal,
    );
    openManual();
    typeAddressAndCode();
    const note = await screen.findByRole('alert');
    // An older Station whose handshake also refuses the page looks exactly
    // like an unreachable one, so the copy covers both.
    expect(note.textContent).toContain(
      'No answer from a Station at this address',
    );
    expect(note.textContent).toContain(
      'Your code hasn’t been used. Check the address, that the Station is running, and that it allows this page’s address.',
    );
    expect(note.textContent).not.toContain('can’t accept this page');
    // The same block as a refusal: Check again is the one way forward, and
    // Connect is not offered beside it.
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Connect/ })).toBeNull();
    expect(codeRequests(spy)).toHaveLength(0);
  });

  test('an absent address check still permits Connect to a Station that supports matching numbers', async () => {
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

  test('a Station whose gate hides its refusal needs an update if its handshake lacks matching numbers', async () => {
    const spy = stationFetch(olderStationHiddenRefusal, undefined, () =>
      json(OLDER_STATION_HANDSHAKE),
    );
    openManual();
    typeAddressAndCode();
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Connect' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    expect(screen.queryByText(/No answer from a Station/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(
      await screen.findByText(
        'The Station needs an update before it can take this request. Update it, then try again.',
      ),
    ).toBeTruthy();
    expect(codeRequests(spy)).toHaveLength(0);
    expect(
      (screen.getByLabelText('Pairing code') as HTMLInputElement).value,
    ).toBe('PAIRME2345');
  });

  test('Connect asks again at send time, so an answer that went stale never spends the code', async () => {
    let accepts = true;
    const spy = stationFetch(() => json({ accepts }));
    openManual();
    typeAddressAndCode();
    await screen.findByText(/it accepts this page’s address/);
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

describe('the connect screen’s form (first-run-09 and 10)', () => {
  test('opens with the cursor in the address unless the screen asks it not to (#6048)', () => {
    const first = render(
      <JoinDevicePairingPanel
        layout="card"
        initialMode="manual"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(document.activeElement).toBe(
      screen.getByRole('textbox', { name: 'Station address' }),
    );
    first.unmount();
    render(
      <JoinDevicePairingPanel
        layout="card"
        initialMode="manual"
        focusOnOpen={false}
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    screen.getByRole('textbox', { name: 'Station address' });
    expect(document.activeElement).toBe(document.body);
  });
  function openCard() {
    render(
      <JoinDevicePairingPanel
        layout="card"
        initialMode="manual"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
  }

  test('asks for the name only once the address is accepted, below the check, with its helper', async () => {
    stationFetch(() => json({ accepts: true }));
    openCard();
    expect(screen.queryByLabelText('Name this device')).toBeNull();
    fireEvent.change(screen.getByLabelText('Station address'), {
      target: { value: STATION },
    });
    // Not while it is still being asked.
    expect(screen.queryByLabelText('Name this device')).toBeNull();
    const name = await screen.findByLabelText('Name this device');
    expect((name as HTMLInputElement).value).toMatch(
      /^(This device|This browser|.+ · .+)$/u,
    );
    expect(
      screen.getByText(
        'Shown on the Station so you can tell your devices apart.',
      ),
    ).toBeTruthy();
    // After the address check, as the render draws it.
    const note = screen.getByText(/it accepts this page’s address/);
    expect(
      note.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test('a blocked card leaves the copyable address to the page’s own row, and says so by callback', async () => {
    stationFetch(() => json({ accepts: false }));
    const refused = vi.fn();
    render(
      <JoinDevicePairingPanel
        layout="card"
        initialMode="manual"
        onPaired={vi.fn()}
        onCancel={vi.fn()}
        onAddressRefused={refused}
      />,
    );
    fireEvent.change(screen.getByLabelText('Station address'), {
      target: { value: STATION },
    });
    await screen.findByText('This Station can’t accept this page yet');
    // The card reports the address in an effect after rendering the warning.
    await waitFor(() =>
      expect(refused).toHaveBeenLastCalledWith(window.location.origin),
    );
    expect(
      screen.queryByRole('button', { name: 'Copy this address' }),
    ).toBeNull();
  });

  test('never asks for the name of a device the Station refuses', async () => {
    stationFetch(() => json({ accepts: false }));
    openCard();
    fireEvent.change(screen.getByLabelText('Station address'), {
      target: { value: STATION },
    });
    await screen.findByText('This Station can’t accept this page yet');
    expect(screen.queryByLabelText('Name this device')).toBeNull();
  });

  test('the Connect button reads Connect in every state: nothing before pairing names the Station', async () => {
    stationFetch(() => json({ accepts: true }));
    openCard();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy();
    typeAddressAndCodeIn('Station address');
    await screen.findByText(/it accepts this page’s address/);
    expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Connect to / })).toBeNull();
  });

  test('Connect and Enter need the whole code: nine characters send nothing, ten do', async () => {
    const spy = stationFetch(() => json({ accepts: true }));
    openCard();
    fireEvent.change(screen.getByLabelText('Station address'), {
      target: { value: STATION },
    });
    await screen.findByText(/it accepts this page’s address/);
    const connect = screen.getByRole('button', {
      name: 'Connect',
    }) as HTMLButtonElement;
    const code = screen.getByLabelText('Pairing code');
    fireEvent.change(code, { target: { value: 'PAIRME234' } });
    expect(connect.disabled).toBe(true);
    // Return in a field submits the form: a partial code still sends nothing.
    fireEvent.submit(code.closest('form') as HTMLFormElement);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(codeRequests(spy)).toHaveLength(0);
    fireEvent.change(code, { target: { value: 'PAIRME2345' } });
    expect(connect.disabled).toBe(false);
    fireEvent.click(connect);
    await waitFor(() => expect(codeRequests(spy)).toHaveLength(1));
  });

  test('the code is drawn as ten cells with a dash after the fifth, and no words in the field', () => {
    openCard();
    const input = screen.getByLabelText('Pairing code') as HTMLInputElement;
    expect(input.getAttribute('placeholder')).toBeNull();
    const field = input.closest('.pairing-code-field') as HTMLElement;
    expect(field.querySelectorAll('.pairing-code-field__cell')).toHaveLength(
      10,
    );
    expect(field.querySelectorAll('.pairing-code-field__dash')).toHaveLength(1);
    fireEvent.change(input, { target: { value: 'pairm-e23' } });
    expect(
      [...field.querySelectorAll('.pairing-code-field__cell')].map(
        (cell) => cell.textContent,
      ),
    ).toEqual(['P', 'A', 'I', 'R', 'M', 'E', '2', '3', '', '']);
  });

  test('the code is typed or pasted in any case, with dashes and spaces, and is sent as ten letters and digits', async () => {
    const spy = stationFetch(() => json({ accepts: true }));
    openCard();
    const code = screen.getByLabelText('Pairing code') as HTMLInputElement;
    fireEvent.change(code, { target: { value: ' pairm-e2345 99 ' } });
    expect(code.value).toBe('PAIRM-E2345');
    fireEvent.change(screen.getByLabelText('Station address'), {
      target: { value: STATION },
    });
    await screen.findByText(/it accepts this page’s address/);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(codeRequests(spy)).toHaveLength(1));
    expect(JSON.parse(String(codeRequests(spy)[0]?.[1]?.body))).toMatchObject({
      proof: 'PAIRME2345',
    });
  });

  test('says how long a typed code works, from the Station’s own lifetime for it', () => {
    openCard();
    expect(
      screen.getByText(
        'Shown under the QR code on your computer. It works for 5 minutes.',
      ),
    ).toBeTruthy();
    expect(DEVICE_PAIRING_OFFER_TTL_MS).toBe(5 * 60_000);
  });

  test('shows no countdown for a typed code: it carries no expiry to count', async () => {
    stationFetch(() => json({ accepts: true }));
    openCard();
    typeAddressAndCodeIn('Station address');
    await screen.findByText(/it accepts this page’s address/);
    expect(screen.queryByText(/Code works for|more minutes/)).toBeNull();
    expect(screen.queryByText(/Expires in/)).toBeNull();
  });

  test('the card has no pairing-method switch: scanning is the phone camera, typing is the form', () => {
    openCard();
    expect(screen.queryByText('Pairing method')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Scan a QR code' })).toBeNull();
  });

  test('a phone gets no Back or Paste: the screen around the form owns leaving', () => {
    openCard();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Paste pairing code' }),
    ).toBeNull();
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
    [
      'a name with a control character',
      { accepts: true, stationName: `Bad${String.fromCharCode(7)}Name` },
    ],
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

  // first-run-10: a Station too old to answer the check is not checked. One
  // built before the route existed refuses it through its scope gate.
  test.each([
    ['refusal its browser hides', olderStationHiddenRefusal],
    [
      'readable refusal',
      () => json({ error: { code: 'insufficient_scope' } }, 403),
    ],
  ])(
    'a Station from before the check is unchecked: a %s, then its handshake',
    async (_label, check) => {
      const spy = stationFetch(check, undefined, () =>
        json(OLDER_STATION_HANDSHAKE),
      );
      expect(await checkPairingAddress(STATION)).toEqual({
        state: 'unchecked',
      });
      const [url, init] = handshakeReads(spy)[0] ?? [];
      expect(String(url)).toBe(`${STATION}${PUBLIC_STATION_HANDSHAKE_PATH}`);
      expect(init).toMatchObject({
        method: 'GET',
        credentials: 'omit',
        redirect: 'error',
      });
      expect(init?.headers).toBeUndefined();
    },
  );

  test.each([
    ['no handshake either', olderStationHiddenRefusal],
    ['a page that is not a Station', () => new Response('<html></html>')],
    [
      'a handshake-shaped page with no identity',
      () => json({ schemaVersion: 1 }),
    ],
    [
      'an oversized handshake',
      () => json({ ...OLDER_STATION_HANDSHAKE, padding: 'x'.repeat(40_000) }),
    ],
    ['a failing handshake', () => json(OLDER_STATION_HANDSHAKE, 503)],
  ])(
    'a failed check with %s stays unreachable, never accepted',
    async (_label, handshake) => {
      stationFetch(olderStationHiddenRefusal, undefined, handshake);
      expect(await checkPairingAddress(STATION)).toEqual({
        state: 'unreachable',
      });
    },
  );

  // A Station that has the check sends CORS on its own refusals, so they are
  // readable; none of them may let a code go to an address it may refuse.
  test.each([
    ['a rate limit', () => json({ error: 'rate_limited' }, 429)],
    ['a bad request', () => json({ error: 'invalid_request' }, 400)],
    ['a server error', () => json({ error: 'internal' }, 500)],
    ['an unavailable Station', () => json({ ready: false }, 503)],
  ])(
    '%s from the check stays unreachable without asking the handshake',
    async (_label, check) => {
      const spy = stationFetch(check, undefined, () =>
        json(OLDER_STATION_HANDSHAKE),
      );
      expect(await checkPairingAddress(STATION)).toEqual({
        state: 'unreachable',
      });
      expect(handshakeReads(spy)).toHaveLength(0);
    },
  );

  test.each([
    ['says no', { accepts: false }, { state: 'blocked' }],
    ['says yes', { accepts: true }, { state: 'unreachable' }],
  ])(
    'a 403 that is an answer to the check and %s is never softened',
    async (_label, body, expected) => {
      const spy = stationFetch(
        () => json(body, 403),
        undefined,
        () => json(OLDER_STATION_HANDSHAKE),
      );
      expect(await checkPairingAddress(STATION)).toEqual(expected);
      expect(handshakeReads(spy)).toHaveLength(0);
    },
  );

  test('a 403 with an unreadable body is an older Station when its handshake answers', async () => {
    stationFetch(
      () => new Response('<html>Forbidden</html>', { status: 403 }),
      undefined,
      () => json(OLDER_STATION_HANDSHAKE),
    );
    expect(await checkPairingAddress(STATION)).toEqual({ state: 'unchecked' });
  });

  test('a Station that answers the check is believed: a refusal is not softened by its handshake', async () => {
    const spy = stationFetch(
      () => json({ accepts: false }),
      undefined,
      () => json(OLDER_STATION_HANDSHAKE),
    );
    expect(await checkPairingAddress(STATION)).toEqual({ state: 'blocked' });
    expect(handshakeReads(spy)).toHaveLength(0);
  });

  test('a cancelled check asks nothing more', async () => {
    const abort = new AbortController();
    const spy = stationFetch(
      () => {
        abort.abort();
        throw new DOMException('aborted', 'AbortError');
      },
      undefined,
      () => json(OLDER_STATION_HANDSHAKE),
    );
    expect(await checkPairingAddress(STATION, abort.signal)).toEqual({
      state: 'unreachable',
    });
    expect(handshakeReads(spy)).toHaveLength(0);
  });

  test('a page on the Station’s own address is accepted without asking', async () => {
    const spy = stationFetch(() => json({ accepts: false }));
    expect(await checkPairingAddress(window.location.origin)).toEqual({
      state: 'accepted',
    });
    expect(spy).not.toHaveBeenCalled();
  });
});
