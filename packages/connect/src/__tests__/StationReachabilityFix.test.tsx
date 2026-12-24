// @vitest-environment jsdom
import type { StationReachability } from '@kontourai/station-contracts/station-routes';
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

const HOST = 'kontour.example.ts.net';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * A Station with no HTTPS route, answering the reachability read with
 * `diagnosis` (or 404, as a host without the Feature Preview does).
 */
function station(
  diagnosis: Partial<StationReachability> | 404,
  publish: { status: number; body: unknown } = {
    status: 201,
    body: { origin: `https://${HOST}:8444`, configured: true },
  },
  remove: { status: number; body: unknown } = {
    status: 200,
    body: { status: 'removed' },
  },
  /** An address this Station already shares on the tailnet. */
  sharing?: string,
) {
  const created: { endpoint: string; approval: unknown }[] = [];
  const posted: string[] = [];
  const publishBodies: unknown[] = [];
  const removed: unknown[] = [];
  let published: string[] = sharing ? [sharing] : [];
  const request = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/system/routes')
        return json({
          environmentId: 'env-1',
          routes: published.map((origin) => ({
            kind: 'tailscale-https',
            url: origin,
          })),
        });
      if (url.pathname === '/api/pairing/requests')
        return json({ requests: [] });
      if (url.pathname === '/api/pairing/devices') return json({ devices: [] });
      if (url.pathname === '/api/pairing/reachability') {
        if (diagnosis === 404)
          return json(
            {
              success: false,
              code: 'feature_preview_disabled',
              previewId: 'host-reachability',
            },
            404,
          );
        return json({
          code: 'not-published',
          listener: 'loopback',
          canPublish: true,
          ...diagnosis,
          published,
          ...(published.length ? { code: 'reachable' } : {}),
        });
      }
      if (url.pathname === '/api/pairing/reachability/tailnet') {
        posted.push(url.pathname);
        publishBodies.push(JSON.parse(String(init?.body)));
        if (publish.status < 300)
          published = [(publish.body as { origin: string }).origin];
        return json(publish.body, publish.status);
      }
      if (url.pathname === '/api/pairing/reachability/tailnet/remove') {
        removed.push(JSON.parse(String(init?.body)));
        if (remove.status < 300) published = [];
        return json(remove.body, remove.status);
      }
      if (url.pathname === '/api/pairing/offers' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as {
          endpoint: string;
          scope: string;
          approval?: unknown;
        };
        created.push({ endpoint: body.endpoint, approval: body.approval });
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
      if (url.pathname.startsWith('/api/pairing/offers/'))
        return new Response(null, { status: 204 });
      return json({ error: 'unexpected' }, 404);
    },
  );
  return { request, created, posted, publishBodies, removed };
}

/** The app's Developer tools; on unless a test says otherwise. */
function renderPanel(request: typeof fetch, { developerTools = true } = {}) {
  render(
    <HostDevicePairingPanel
      quickPair
      developerTools={developerTools}
      apiBase="http://127.0.0.1:3481"
      publicEndpoint="http://127.0.0.1:3481"
      getCredential={() => 'device'}
      request={request}
      onCancel={vi.fn()}
    />,
  );
}

describe('Connect a device: no reachable address (#6048)', () => {
  test('without the preview, the address form shows exactly as before', async () => {
    const { request } = station(404);
    renderPanel(request);
    expect(await screen.findByLabelText('Pairing endpoint')).toBeTruthy();
    expect(
      screen.queryByRole('region', { name: 'Make this Station reachable' }),
    ).toBeNull();
  });

  test('Make reachable on my tailnet publishes, then shows the QR on the new address', async () => {
    const { request, posted, created } = station({ code: 'serve-elsewhere' });
    renderPanel(request);
    expect(
      await screen.findByText(
        'Tailscale is sharing other apps on this computer, but not Station.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'This Station listens only on this computer, so it has no local network address to offer.',
      ),
    ).toBeTruthy();
    // The manual field is a secondary disclosure, not the first thing shown.
    expect(screen.getByText('Use another address')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Make reachable on my tailnet' }),
    );
    expect(await screen.findByTestId('pairing-qr')).toBeTruthy();
    expect(posted).toHaveLength(1);
    expect(created).toEqual([
      { endpoint: `https://${HOST}:8444`, approval: 'on-request' },
    ]);
    // One route: its address sits whole under the code, with no choice to
    // make, rather than a one-item radio list beside it.
    expect(screen.getByText(`https://${HOST}:8444`)).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByText('Reach this Station through')).toBeNull();
  });

  test('Use another address still creates a code that requires approval', async () => {
    const { request, posted, created } = station({ code: 'not-published' });
    renderPanel(request);
    fireEvent.click(await screen.findByText('Use another address'));
    const endpoint = 'https://manual.example.test';
    fireEvent.change(screen.getByLabelText('Pairing endpoint'), {
      target: { value: endpoint },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Create pairing code' }),
    );
    await screen.findByTestId('pairing-qr');
    expect(posted).toEqual([]);
    expect(created).toEqual([{ endpoint, approval: 'on-request' }]);
  });

  const stranded = {
    error: 'remove_failed',
    origin: `https://${HOST}:8444`,
    teardown: 'tailscale serve --https=8444 off',
  };

  test('a publish that may have left the address shared says so and offers Stop sharing', async () => {
    const { request, removed, created } = station(
      { code: 'serve-elsewhere' },
      { status: 502, body: stranded },
    );
    renderPanel(request);
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Make reachable on my tailnet',
      }),
    );
    expect((await screen.findByRole('alert')).textContent).toBe(
      "Station couldn't stop sharing this address.",
    );
    expect(screen.getByText(`https://${HOST}:8444`)).toBeTruthy();
    expect(screen.getByText('tailscale serve --https=8444 off')).toBeTruthy();
    expect(created).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }));
    await waitFor(() =>
      expect(removed).toEqual([{ origin: `https://${HOST}:8444` }]),
    );
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Stop sharing' })).toBeNull(),
    );
  });

  test('a removal Tailscale refuses is never shown as done', async () => {
    const { request } = station({ code: 'not-published' }, undefined, {
      status: 502,
      body: stranded,
    });
    renderPanel(request);
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Make reachable on my tailnet',
      }),
    );
    await screen.findByTestId('pairing-qr');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Stop sharing on my tailnet' }),
    );
    expect(
      await screen.findByText(
        "Station couldn't stop sharing this address. To stop it by hand, run tailscale serve --https=8444 off on this computer.",
      ),
    ).toBeTruthy();
    // The code and its address stay: nothing claims the address is gone.
    expect(screen.getByTestId('pairing-qr')).toBeTruthy();
  });

  test('the published address can be undone from More options', async () => {
    const { request, removed } = station({ code: 'not-published' });
    renderPanel(request);
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Make reachable on my tailnet',
      }),
    );
    await screen.findByTestId('pairing-qr');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Stop sharing on my tailnet' }),
    );
    await waitFor(() =>
      expect(removed).toEqual([{ origin: `https://${HOST}:8444` }]),
    );
    expect(
      await screen.findByRole('button', {
        name: 'Make reachable on my tailnet',
      }),
    ).toBeTruthy();
    expect(screen.queryByTestId('pairing-qr')).toBeNull();
  });

  test('a refused publish says why and creates no code', async () => {
    const { request, created } = station(
      { code: 'not-published' },
      { status: 409, body: { error: 'probe_mismatch' } },
    );
    renderPanel(request);
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Make reachable on my tailnet',
      }),
    );
    expect(
      await screen.findByText(
        'That address answered as a different Station, so Station removed it.',
      ),
    ).toBeTruthy();
    expect(created).toEqual([]);
  });

  test.each<[Partial<StationReachability>, string, string]>([
    [
      { code: 'no-tailscale', detail: 'not-installed' },
      'Your phone needs a secure address to reach this Station. Tailscale gives it one.',
      'Install Tailscale',
    ],
    [
      { code: 'no-tailscale', detail: 'signed-out' },
      'Tailscale is installed but signed out on this computer.',
      'Check again',
    ],
    [
      { code: 'magicdns-off', detail: 'magicdns-off' },
      'Tailscale needs MagicDNS turned on for your tailnet.',
      'Open Tailscale DNS settings',
    ],
    [
      { code: 'lan-http-only', detail: 'not-installed', listener: 'network' },
      'This Station answers only plain HTTP on your local network. A pairing code needs HTTPS.',
      'Install Tailscale',
    ],
  ])('%o says why and offers its fix', async (diagnosis, reason, action) => {
    const { request, posted } = station(diagnosis);
    renderPanel(request);
    expect(await screen.findByText(reason)).toBeTruthy();
    expect(
      screen.getAllByText(action, { selector: 'a, button' }).length,
    ).toBeGreaterThan(0);
    expect(
      screen.queryByRole('button', { name: 'Make reachable on my tailnet' }),
    ).toBeNull();
    expect(posted).toEqual([]);
  });

  test('someone other than the operator here is told who can fix it', async () => {
    const { request } = station({ code: 'not-published', canPublish: false });
    renderPanel(request);
    expect(
      await screen.findByText(
        'Only the person signed in on this computer can make it reachable.',
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Make reachable on my tailnet' }),
    ).toBeNull();
  });

  test('a managed policy says so and offers nothing', async () => {
    const { request } = station({
      code: 'no-tailscale',
      canPublish: false,
      managedPolicy: true,
    });
    renderPanel(request);
    expect(
      await screen.findByText(
        "Your organization's policy keeps this Station on this computer, so phones can't connect.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText('Install Tailscale')).toBeNull();
  });

  // Make reachable is a Developer tools action (2026-12-24). Everyone gets
  // the explanation; Stop sharing never needs Developer tools.
  describe('Make reachable and Developer tools', () => {
    test('one person without Developer tools sees the explanation only', async () => {
      const { request, posted } = station({ code: 'serve-elsewhere' });
      renderPanel(request, { developerTools: false });
      expect(
        await screen.findByText(
          'Tailscale is sharing other apps on this computer, but not Station.',
        ),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'Make reachable on my tailnet' }),
      ).toBeNull();
      // Not told someone else could do it: they are the operator here.
      expect(
        screen.queryByText(
          'Only the person signed in on this computer can make it reachable.',
        ),
      ).toBeNull();
      expect(screen.getByText('Use another address')).toBeTruthy();
      expect(posted).toEqual([]);
    });

    test('with Developer tools, Make reachable appears and the request says Developer tools is on', async () => {
      const { request, publishBodies } = station({ code: 'not-published' });
      renderPanel(request, { developerTools: true });
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Make reachable on my tailnet',
        }),
      );
      await screen.findByTestId('pairing-qr');
      expect(publishBodies).toEqual([{ developerTools: true }]);
    });

    test('a home whose preview was saved on keeps Make reachable without Developer tools', async () => {
      const { request, publishBodies } = station({
        code: 'not-published',
        publishKept: true,
      });
      renderPanel(request, { developerTools: false });
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Make reachable on my tailnet',
        }),
      );
      await screen.findByTestId('pairing-qr');
      // The host kept it; the request makes no Developer tools claim.
      expect(publishBodies).toEqual([{}]);
    });

    test('while this Station is sharing, Stop sharing appears and works without Developer tools', async () => {
      const origin = `https://${HOST}:8444`;
      const { request, removed, posted } = station(
        { code: 'reachable' },
        undefined,
        undefined,
        origin,
      );
      renderPanel(request, { developerTools: false });
      await screen.findByTestId('pairing-qr');
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Stop sharing on my tailnet',
        }),
      );
      await waitFor(() => expect(removed).toEqual([{ origin }]));
      expect(posted).toEqual([]);
    });
  });
});
