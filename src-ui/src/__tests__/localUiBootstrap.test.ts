/** @vitest-environment jsdom */

import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  captureLocalUiBootstrapToken,
  resetLocalUiBootstrapForTests,
  resolveLocalUiSession,
} from '../lib/local-ui-bootstrap';

const TOKEN = 'a'.repeat(43);

afterEach(() => {
  resetLocalUiBootstrapForTests();
  window.location.hash = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('local UI bootstrap capability (station#2093)', () => {
  test('reads the fragment capability once and scrubs it from the address bar', () => {
    window.location.hash = `#station-ui-bootstrap=${TOKEN}`;

    expect(captureLocalUiBootstrapToken()).toBe(TOKEN);
    expect(window.location.hash).toBe('');
    expect(captureLocalUiBootstrapToken()).toBeUndefined();
  });

  test('exchanges the capability exactly once for a same-origin browser session', async () => {
    window.location.hash = `#station-ui-bootstrap=${TOKEN}`;
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const first = resolveLocalUiSession('http://127.0.0.1:53792');
    expect(window.location.hash).toBe('');
    window.location.hash = `#station-ui-bootstrap=${TOKEN}`;
    const replay = resolveLocalUiSession('http://127.0.0.1:53792');
    expect(window.location.hash).toBe('');
    expect(replay).toBe(first);
    await expect(first).resolves.toEqual({ kind: 'authenticated' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:53792/.well-known/station/v1/pairing/ui-bootstrap',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: TOKEN }),
      }),
    );
  });

  test('fails once with the bootstrap response rather than retrying into authentication rate limiting', async () => {
    window.location.hash = `#station-ui-bootstrap=${TOKEN}`;
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('{}', { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      resolveLocalUiSession(window.location.origin),
    ).resolves.toEqual({
      kind: 'access-required',
      notice: { kind: 'launcher-refused', status: 403 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('preserves the sign-in limit for the access screen (#2612)', async () => {
    window.location.hash = `#station-ui-bootstrap=${TOKEN}`;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('{}', { status: 429 })),
    );

    await expect(
      resolveLocalUiSession(window.location.origin),
    ).resolves.toEqual({
      kind: 'access-required',
      notice: { kind: 'launcher-refused', status: 429 },
    });
  });

  test('keeps the reason when the Station has reached its device limit', async () => {
    window.location.hash = `#station-ui-bootstrap=${TOKEN}`;
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { error: 'unattributed_credential_quota_reached' },
            { status: 409 },
          ),
        ),
    );

    await expect(
      resolveLocalUiSession(window.location.origin),
    ).resolves.toEqual({
      kind: 'access-required',
      notice: { kind: 'launcher-refused', status: 409, deviceLimit: true },
    });
  });

  test('a host restarting behind the UI proxy is the host being away, not a refused link (#2612)', async () => {
    window.location.hash = `#station-ui-bootstrap=${TOKEN}`;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ready: false, status: 'unavailable' }), {
          status: 503,
        }),
      ),
    );

    await expect(
      resolveLocalUiSession(window.location.origin),
    ).resolves.toEqual({
      kind: 'host-unavailable',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test('shares one concurrent identity resolution per page', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const [first, second] = await Promise.all([
      resolveLocalUiSession('http://127.0.0.1:53792'),
      resolveLocalUiSession('http://127.0.0.1:53792'),
    ]);

    expect(first).toEqual({ kind: 'authenticated' });
    expect(second).toEqual({ kind: 'authenticated' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:53792/api/system/identity',
      {
        credentials: 'include',
        headers: { Accept: 'application/json' },
        // #1661: the gate's own per-attempt deadline. Whole init object, not
        // `objectContaining` — a fourth key still fails here.
        signal: expect.any(AbortSignal),
      },
    );
  });
});
