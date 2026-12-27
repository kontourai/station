/** @vitest-environment jsdom */

import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { LocalUiSessionGate } from '../components/LocalUiSessionGate';
import {
  STATION_START_LONG_MS,
  StationStarting,
} from '../components/StationStarting';
import { ApiBaseProvider } from '../contexts/ApiBaseContext';
import { resetLocalUiBootstrapForTests } from '../lib/local-ui-bootstrap';
import {
  isStationUiProxyUnavailableResponse,
  readStationUiProxyUnavailable,
} from '../lib/station-ui-proxy';
import { PlatformBootstrap } from '../platform/PlatformProfileContext';

/** The proxy's answer before and after its Station answered once. */
const proxyAnswer = (starting: boolean) =>
  Response.json(
    {
      ready: false,
      status: 'unavailable',
      ...(starting ? { starting: true } : {}),
    },
    { status: 503 },
  );

const renderGate = (children: ReactNode) =>
  render(
    <PlatformBootstrap>
      <ApiBaseProvider>
        <LocalUiSessionGate apiBase="http://localhost:3141">
          {children}
        </LocalUiSessionGate>
      </ApiBaseProvider>
    </PlatformBootstrap>,
  );

afterEach(() => {
  cleanup();
  resetLocalUiBootstrapForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a page opened before its Station answers for the first time', () => {
  test('says it is starting, offers nothing to press, and opens by itself', async () => {
    let answer = () => proxyAnswer(true);
    const fetchMock = vi.fn(async () => answer());
    vi.stubGlobal('fetch', fetchMock);
    renderGate(<p>The app</p>);

    expect(
      await screen.findByRole('heading', { name: 'Station is starting' }),
    ).toBeTruthy();
    expect(screen.getByText('This page opens by itself.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(/Reconnecting|unavailable|Try \d/)).toBeNull();
    // Said at the first answer, without the ladder of tries.
    expect(fetchMock).toHaveBeenCalledTimes(1);

    answer = () => Response.json({ sha: 'a'.repeat(40) });
    expect(
      await screen.findByText('The app', {}, { timeout: 5_000 }),
    ).toBeTruthy();
  });

  test('after a few failed starts it says why, and still opens by itself', async () => {
    const says =
      'Station has not started 3 times in a row: the last start stood still at “tasks” (40 of 125).';
    let answer = () =>
      Response.json(
        {
          ready: false,
          status: 'unavailable',
          starting: true,
          failedStarts: says,
        },
        { status: 503 },
      );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answer()),
    );
    renderGate(<p>The app</p>);
    expect(await screen.findByText(says)).toBeTruthy();
    expect(screen.getByText(/station doctor/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    answer = () => Response.json({ sha: 'a'.repeat(40) });
    expect(
      await screen.findByText('The app', {}, { timeout: 5_000 }),
    ).toBeTruthy();
  });

  test('one that answered before is reconnecting', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => proxyAnswer(false)),
    );
    renderGate(<p>The app</p>);
    expect(
      await screen.findByRole(
        'heading',
        { name: 'Reconnecting to this Station' },
        { timeout: 5_000 },
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole('heading', { name: 'Station is starting' }),
    ).toBeNull();
  });

  test('after two minutes it says where to look, and still nothing to press', () => {
    vi.useFakeTimers();
    render(<StationStarting />);
    expect(screen.queryByText(/longer than usual/)).toBeNull();
    act(() => vi.advanceTimersByTime(STATION_START_LONG_MS));
    expect(screen.getByText(/longer than usual/).textContent).toContain(
      'station doctor',
    );
    expect(screen.getByText('This page opens by itself.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('only the proxy’s own answer counts, and an older one is away', async () => {
    expect(await readStationUiProxyUnavailable(proxyAnswer(true))).toEqual({
      starting: true,
    });
    expect(await readStationUiProxyUnavailable(proxyAnswer(false))).toBe(
      'away',
    );
    expect(await isStationUiProxyUnavailableResponse(proxyAnswer(true))).toBe(
      true,
    );
    expect(
      await readStationUiProxyUnavailable(
        Response.json({ starting: true }, { status: 503 }),
      ),
    ).toBe(false);
  });
});
