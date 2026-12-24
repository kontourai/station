// @vitest-environment jsdom
import type { StationReachability } from '@kontourai/station-contracts/station-routes';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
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
) {
  /** What the Station reports as its own routes; none, unless a test adds one. */
  const routes: { kind: string; url: string }[] = [];
  const created: { endpoint: string; approval: unknown }[] = [];
  let answer: Partial<StationReachability> | 404 | 503 = diagnosis;
  let looks = 0;
  const posted: string[] = [];
  const removed: unknown[] = [];
  let published: string[] =
    typeof diagnosis === 'object' ? [...(diagnosis.published ?? [])] : [];
  const request = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/system/routes')
        return json({ environmentId: 'env-1', routes });
      if (url.pathname === '/api/pairing/requests')
        return json({ requests: [] });
      if (url.pathname === '/api/pairing/devices') return json({ devices: [] });
      if (url.pathname === '/api/pairing/reachability') {
        looks += 1;
        if (answer === 503) return json({}, 503);
        if (answer === 404)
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
          ...answer,
          published,
          ...(published.length ? { code: 'reachable' } : {}),
        });
      }
      if (url.pathname === '/api/pairing/reachability/tailnet') {
        posted.push(url.pathname);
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
  return {
    request,
    routes,
    created,
    posted,
    removed,
    looks: () => looks,
    /** What the person did somewhere else changes the Station's answer. */
    becomes: (next: Partial<StationReachability> | 503) => {
      answer = next;
    },
  };
}

function renderPanel(request: typeof fetch, reachabilitySetup?: boolean) {
  render(
    <HostDevicePairingPanel
      apiBase="http://127.0.0.1:3481"
      publicEndpoint="http://127.0.0.1:3481"
      getCredential={() => 'device'}
      request={request}
      onCancel={vi.fn()}
      reachabilitySetup={reachabilitySetup}
    />,
  );
}

describe('Add your phone: no reachable address (#6048)', () => {
  test('without the preview, the address form shows exactly as before', async () => {
    const { request } = station(404);
    renderPanel(request);
    expect(await screen.findByLabelText('Pairing endpoint')).toBeTruthy();
    expect(
      screen.queryByRole('region', {
        name: 'Let your phone reach this Station',
      }),
    ).toBeNull();
  });

  test('Set it up publishes, then shows the QR on the new address', async () => {
    const { request, posted, created } = station({ code: 'serve-elsewhere' });
    renderPanel(request);
    expect(
      await screen.findByText(
        'Station gets a private address that only devices in your own Tailscale network can open. Nothing goes on the public internet. Other apps you share keep their addresses.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('listitem', { current: 'step' }).textContent).toBe(
      '2Let your phone reach this computer',
    );
    // The manual field is a secondary disclosure, not the first thing shown.
    expect(screen.getByText('Use another address')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Set it up' }));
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
        name: 'Set it up',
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
        name: 'Set it up',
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
        name: 'Set it up',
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
        name: 'Set it up',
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
        name: 'Set it up',
      }),
    );
    expect(
      await screen.findByText(
        'That address answered as a different Station, so Station removed it.',
      ),
    ).toBeTruthy();
    expect(created).toEqual([]);
  });

  test.each<[Partial<StationReachability>, string, string | null]>([
    [
      { code: 'no-tailscale', detail: 'not-installed' },
      '1Get Tailscale on this computer',
      'Get Tailscale',
    ],
    [
      { code: 'no-tailscale', detail: 'signed-out' },
      '2Open Tailscale and sign in',
      null,
    ],
    [
      { code: 'magicdns-off', detail: 'magicdns-off' },
      '2Turn on MagicDNS and HTTPS',
      'Open Tailscale settings',
    ],
    [
      { code: 'lan-http-only', detail: 'not-installed', listener: 'network' },
      '1Get Tailscale on this computer',
      'Get Tailscale',
    ],
  ])('%o shows the one step that is missing', async (diagnosis, step, link) => {
    const { request, posted } = station(diagnosis);
    renderPanel(request);
    expect(
      (await screen.findByRole('listitem', { current: 'step' })).textContent,
    ).toBe(step);
    expect(
      screen.getByText('Station continues by itself once Tailscale is ready.'),
    ).toBeTruthy();
    const fix = screen.getByRole('region', {
      name: 'Let your phone reach this Station',
    });
    expect(
      within(fix)
        .queryAllByRole('link')
        .map((found) => found.textContent),
    ).toEqual(link === null ? [] : [link]);
    // Nothing to press to be looked at again, and nothing to set up yet.
    expect(within(fix).queryAllByRole('button')).toEqual([]);
    expect(posted).toEqual([]);
  });

  test('a finished step moves on by itself, and a failed look keeps the last answer', async () => {
    vi.useFakeTimers();
    try {
      const rig = station({ code: 'no-tailscale', detail: 'not-installed' });
      renderPanel(rig.request);
      await act(async () => vi.advanceTimersByTimeAsync(0));
      const step = () =>
        screen.getByRole('listitem', { current: 'step' }).textContent;
      expect(step()).toBe('1Get Tailscale on this computer');

      rig.becomes({ code: 'magicdns-off', detail: 'https-off' });
      await act(async () => vi.advanceTimersByTimeAsync(4_000));
      expect(step()).toBe('2Turn on MagicDNS and HTTPS');

      rig.becomes(503);
      await act(async () => vi.advanceTimersByTimeAsync(4_000));
      expect(step()).toBe('2Turn on MagicDNS and HTTPS');

      // Coming back to the window looks at once.
      rig.becomes({ code: 'not-published' });
      fireEvent.focus(window);
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(step()).toBe('2Let your phone reach this computer');
      expect(rig.looks()).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  test('says where Nearby Stations fits, only when a phone on this network can find it', async () => {
    const { request } = station({
      code: 'lan-http-only',
      detail: 'not-installed',
      listener: 'network',
    });
    renderPanel(request);
    expect(
      await screen.findByText(/choose Nearby Stations instead/),
    ).toBeTruthy();
    cleanup();
    renderPanel(station({ code: 'not-published' }).request);
    await screen.findByRole('button', { name: 'Set it up' });
    expect(screen.queryByText(/Nearby Stations/)).toBeNull();
  });

  test('without the setup steps, the address form stands there and nothing keeps asking', async () => {
    vi.useFakeTimers();
    try {
      const rig = station({ code: 'not-published' });
      renderPanel(rig.request, false);
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(screen.getByLabelText('Pairing endpoint')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Set it up' })).toBeNull();
      const before = rig.looks();
      await act(async () => vi.advanceTimersByTimeAsync(12_000));
      expect(rig.looks()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  test('Stop sharing stays within reach without the setup steps, also while the code uses another address', async () => {
    const shared = `https://${HOST}:8444`;
    const rig = station({ published: [shared] });
    rig.routes.push({
      kind: 'tailscale-https',
      url: 'https://own.example.net',
    });
    renderPanel(rig.request, false);
    await screen.findByTestId('pairing-qr');
    fireEvent.click(screen.getByText('More options'));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Stop sharing on my tailnet' }),
    );
    await waitFor(() => expect(rig.removed).toEqual([{ origin: shared }]));
    // The code on another address is untouched.
    expect(screen.getByTestId('pairing-qr')).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Stop sharing on my tailnet' }),
      ).toBeNull(),
    );
  });

  test('Use another address says what that takes without Tailscale', async () => {
    const { request } = station({
      code: 'no-tailscale',
      detail: 'not-installed',
    });
    renderPanel(request);
    fireEvent.click(await screen.findByText('Use another address'));
    expect(
      screen.getByText(
        'Without Tailscale you need an https address that reaches this computer, such as your own domain or a tunnel.',
      ),
    ).toBeTruthy();
  });

  test('someone other than the operator here is told who can fix it', async () => {
    const { request } = station({ code: 'not-published', canPublish: false });
    renderPanel(request);
    expect(
      await screen.findByText(
        'Only the person signed in on this computer can let a phone reach it.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set it up' })).toBeNull();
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
    expect(screen.queryByText('Get Tailscale')).toBeNull();
  });
});
