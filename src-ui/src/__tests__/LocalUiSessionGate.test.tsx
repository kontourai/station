/** @vitest-environment jsdom */

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { type ReactNode, StrictMode, useContext, useEffect } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { LocalUiSessionGate } from '../components/LocalUiSessionGate';
import { ApiBaseProvider } from '../contexts/ApiBaseContext';
import { BrowserSessionRemoved } from '../contexts/BrowserSessionContext';
import { DEGRADED_QUERY_TIMEOUT_MS } from '../hooks/useDegradedQueryState';
import { resetLocalUiBootstrapForTests } from '../lib/local-ui-bootstrap';
import {
  LOCAL_UI_SESSION_ATTEMPT_LIMIT,
  LOCAL_UI_SESSION_HOST_RETRY_TOTAL_DELAY_MS,
} from '../lib/local-ui-session-retry';
import { PlatformBootstrap } from '../platform/PlatformProfileContext';
import { accessRequests } from './accessRequests';

function ProtectedDataProbe({ onMount }: { onMount: () => void }) {
  useEffect(onMount, [onMount]);
  return <div>Protected application mounted</div>;
}

function RemovalProbe() {
  const removed = useContext(BrowserSessionRemoved);
  return (
    <button type="button" onClick={removed ?? undefined}>
      Confirm removal
    </button>
  );
}

function renderGate(children: ReactNode) {
  return render(
    <StrictMode>
      <PlatformBootstrap>
        <ApiBaseProvider>
          <LocalUiSessionGate apiBase="http://127.0.0.1:42693">
            {children}
          </LocalUiSessionGate>
        </ApiBaseProvider>
      </PlatformBootstrap>
    </StrictMode>,
  );
}

afterEach(() => {
  resetLocalUiBootstrapForTests();
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

describe('LocalUiSessionGate (station#2093)', () => {
  test('accepts a fresh launcher link in an already open access screen without reloading or replaying a spent link', async ({
    onTestFinished,
  }) => {
    onTestFinished(() => {
      Reflect.deleteProperty(navigator, 'serviceWorker');
    });
    const postMessage = vi.fn();
    const worker = Object.assign(new EventTarget(), {
      ready: Promise.resolve({ active: { postMessage } }),
    });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: worker,
    });
    const fetchMock = vi
      .fn()
      .mockImplementation((_url, init) =>
        Promise.resolve(
          new Response('{}', { status: init?.method === 'POST' ? 200 : 401 }),
        ),
      );
    vi.stubGlobal('fetch', fetchMock);
    const protectedMount = vi.fn();
    renderGate(<ProtectedDataProbe onMount={protectedMount} />);
    await screen.findByRole('heading', { name: 'Connect to your Station' });

    expect(postMessage).not.toHaveBeenCalled();
    const first = 'a'.repeat(43);
    await act(async () => {
      window.location.hash = `#station-ui-bootstrap=${first}`;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await screen.findByText('Protected application mounted');
    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith('station:warm-workspace'),
    );
    expect(window.location.hash).toBe('');

    const second = 'b'.repeat(43);
    await act(async () => {
      window.location.hash = `#station-ui-bootstrap=${second}`;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await waitFor(() => expect(window.location.hash).toBe(''));
    const exchanges = () =>
      fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(exchanges().map(([, init]) => JSON.parse(init.body).token)).toEqual([
      first,
      second,
    ]);
    await act(async () => {
      window.location.hash = `#station-ui-bootstrap=${first}`;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(exchanges()).toHaveLength(2);
  });

  test('a code-only host fills its own address and omits the unsupported access request', async () => {
    const hint = document.createElement('meta');
    hint.name = 'station-pairing';
    hint.content = 'code-only';
    document.head.append(hint);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('{}', { status: 401 })),
    );
    try {
      renderGate(<p>Protected application mounted</p>);
      const address =
        await screen.findByLabelText<HTMLInputElement>('Station address');
      expect(address.value).toBe(window.location.origin);
      expect(
        screen.queryByRole('button', { name: /Ask for access/ }),
      ).toBeNull();
      expect(screen.getByLabelText('Pairing code')).toBeTruthy();
      expect(screen.queryByText('Protected application mounted')).toBeNull();
    } finally {
      hint.remove();
    }
  });

  test('keeps protected providers unmounted after one missing-session probe and exposes only pairing/access actions', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('{}', { status: 401 }));
    const protectedMount = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    renderGate(<ProtectedDataProbe onMount={protectedMount} />);

    await screen.findByRole('heading', {
      name: 'Connect to your Station',
    });
    // The code form is on the screen itself, and asking for access is one row.
    expect(screen.getByRole('textbox', { name: 'Pairing code' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /No code\? Ask for access/ }),
    ).toBeTruthy();
    expect(protectedMount).not.toHaveBeenCalled();
    expect(accessRequests(fetchMock)).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:42693/api/system/identity',
      {
        credentials: 'include',
        headers: { Accept: 'application/json' },
        // #1661: the read carries the gate's own deadline. Still the whole init
        // object rather than `objectContaining`, so a fourth key would fail here;
        // what the deadline DOES is driven through the gate in
        // `LocalUiSessionGate.proxyClassification.test.tsx`.
        signal: expect.any(AbortSignal),
      },
    );
  });

  test('a confirmed removal retires the protected tree and cached session until a new link arrives', async () => {
    const fetchMock = vi.fn(async () => Response.json({}));
    vi.stubGlobal('fetch', fetchMock);
    window.history.replaceState(
      null,
      '',
      `/#station-ui-bootstrap=${'a'.repeat(43)}`,
    );
    const first = renderGate(<RemovalProbe />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Confirm removal' }),
    );
    await screen.findByRole('heading', { name: 'Connect to your Station' });
    expect(screen.queryByText('Confirm removal')).toBeNull();
    first.unmount();
    renderGate(<RemovalProbe />);
    await screen.findByRole('heading', { name: 'Connect to your Station' });
    expect(accessRequests(fetchMock)).toHaveLength(1);
    await act(async () => {
      window.location.hash = `#station-ui-bootstrap=${'b'.repeat(43)}`;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await screen.findByRole('button', { name: 'Confirm removal' });
    expect(accessRequests(fetchMock)).toHaveLength(2);
  });

  test('mounts protected providers after the launcher capability creates the session', async () => {
    const token = 'a'.repeat(43);
    window.location.hash = `#station-ui-bootstrap=${token}`;
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('{}', { status: 200 }));
    const protectedMount = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    renderGate(<ProtectedDataProbe onMount={protectedMount} />);

    await waitFor(() => expect(protectedMount).toHaveBeenCalled());
    expect(window.location.hash).toBe('');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'http://127.0.0.1:42693/.well-known/station/v1/pairing/ui-bootstrap',
    );
  });

  test('preserves the browser access context while the Station UI proxy reports its host unavailable', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(
          Response.json(
            { ready: false, status: 'unavailable' },
            { status: 503 },
          ),
        ),
      );
    const protectedMount = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    renderGate(<ProtectedDataProbe onMount={protectedMount} />);

    await screen.findByRole(
      'heading',
      { name: 'Reconnecting to this Station' },
      // The gate now retries an `unavailable` answer before rendering this
      // screen (#1639), so it arrives one bounded ladder later.
      { timeout: LOCAL_UI_SESSION_HOST_RETRY_TOTAL_DELAY_MS + 750 },
    );
    expect(screen.getByRole('alert').textContent).toMatch(
      /Station is temporarily unavailable\.\s+Reconnecting automatically\./i,
    );
    expect(screen.queryByText('Connect to Station')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Pair with a code' }),
    ).toBeNull();
    expect(protectedMount).not.toHaveBeenCalled();
    // Every attempt the bound allows, and no more. The ladder's own pins live in
    // `LocalUiSessionGate.hostRetry.test.tsx`.
    expect(fetchMock).toHaveBeenCalledTimes(LOCAL_UI_SESSION_ATTEMPT_LIMIT);
  });

  test('opens the usable Request access recovery flow without mounting protected data', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('{}', { status: 401 }));
    const protectedMount = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    renderGate(<ProtectedDataProbe onMount={protectedMount} />);
    fireEvent.click(
      await screen.findByRole('button', { name: /No code\? Ask for access/ }),
    );

    expect((await screen.findByRole('dialog')).textContent).toMatch(
      /request.*access/i,
    );
    expect(protectedMount).not.toHaveBeenCalled();
    expect(accessRequests(fetchMock)).toHaveLength(1);
  });
});

/**
 * The review's direct check on the pre-auth gate found the source correct and
 * the TIMEOUT PATH untested — which is the only path with no server answer to
 * pin it. A bootstrap request that never settles used to leave "Checking this
 * browser's Station access…" on screen forever with nothing to press; past the
 * shared 8 s degraded window it must say so and offer a reload.
 */
describe('LocalUiSessionGate degraded access check', () => {
  test('replaces the forever-wait with an honest degraded message and a reload', async () => {
    vi.useFakeTimers();
    try {
      // A request that never settles: the exact shape the bound exists for.
      vi.stubGlobal(
        'fetch',
        vi.fn().mockReturnValue(new Promise<Response>(() => {})),
      );
      const reload = vi.fn();
      vi.stubGlobal('location', { ...window.location, reload });

      renderGate(<div>Protected application mounted</div>);

      expect(
        screen.getByText("Checking this browser's Station access…"),
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();

      // Just short of the window: still an honest wait, not yet a claim.
      await act(async () => {
        vi.advanceTimersByTime(DEGRADED_QUERY_TIMEOUT_MS - 1);
      });
      expect(
        screen.getByText("Checking this browser's Station access…"),
      ).toBeTruthy();

      await act(async () => {
        vi.advanceTimersByTime(1);
      });

      expect(
        screen.queryByText("Checking this browser's Station access…"),
      ).toBeNull();
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toBe('Station is taking longer than expected.');
      // One short line, the wait as a chip, and Retry beside it in the page
      // gutter (N3): not bare text running to the screen edge.
      const wait = document.querySelector('main.local-ui-session-wait');
      expect(wait).not.toBeNull();
      expect(wait?.querySelectorAll('p')).toHaveLength(1);
      expect(wait?.querySelector('.status-pill')?.textContent).toMatch(
        /^Waiting · \d+s$/,
      );
      const actions = wait?.querySelector('.local-ui-session-wait__actions');
      expect(
        actions?.querySelector('.status-pill .elapsed-wait'),
      ).not.toBeNull();
      expect(
        actions?.contains(screen.getByRole('button', { name: 'Retry' })),
      ).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
