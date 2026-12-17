/** @vitest-environment jsdom */

import type { SavedConnection } from '@kontourai/station-connect';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  preview: true,
  refusal: undefined as string | undefined,
  publicationPreview: false,
  connections: {} as Record<string, unknown>,
  health: {} as Record<string, unknown>,
  fetch: vi.fn(),
  config: {} as Record<string, unknown>,
  update: {} as Record<string, unknown>,
  mutate: vi.fn(),
}));

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => state.connections,
  useConnectionStatus: () => state.health,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  authenticatedFetch: (...args: unknown[]) => state.fetch(...args),
  useConfigQuery: () => state.config,
  useUpdateConfigMutation: () => state.update,
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../../../hooks/useManagedRemoteClientsRefusal', () => ({
  useManagedRemoteClientsRefusal: () => state.refusal,
}));
vi.mock('../../../hooks/useDeveloperFeatures', () => ({
  useDeveloperFeatures: () => ({ stationRoutes: state.preview }),
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () =>
    new Set(state.publicationPreview ? ['dynamic-route-publications'] : []),
}));

import { NavigationProvider } from '../../../contexts/NavigationContext';
import { StationRoutesSection } from '../StationRoutesSection';

function endpoint(
  url: string,
  extra: Partial<SavedConnection['endpoints'][number]> = {},
) {
  return {
    endpointVersion: 1 as const,
    id: `endpoint:manual:${encodeURIComponent(url)}`,
    url,
    kind: 'manual' as const,
    priority: 100,
    ...extra,
  };
}

const lan = endpoint('http://192.168.50.16:3774');
const tailscale = endpoint('http://100.77.142.114:3774', {
  source: 'advertised',
});
const https = endpoint('https://kontour.python-smelt.ts.net', {
  source: 'advertised',
});

function station(overrides: Partial<SavedConnection> = {}): SavedConnection {
  return {
    profileVersion: 4,
    id: 'home',
    name: 'Kontour',
    url: lan.url,
    endpoints: [lan, tailscale, https],
    selectedEndpointId: lan.id,
    accessMethods: [lan, tailscale, https].map((item) => ({
      accessVersion: 1 as const,
      id: `access:direct:${item.id}`,
      kind: 'direct-http' as const,
      endpointId: item.id,
    })),
    selectedAccessMethodId: `access:direct:${lan.id}`,
    environmentId: 'env-home',
    authProtocolVersion: 1,
    credentialRef: { credentialVersion: 1, kind: 'connection', id: 'home' },
    capabilities: null,
    credentialState: 'saved',
    ...overrides,
  };
}

function renderPanel(connection: SavedConnection) {
  state.connections = { ...state.connections, activeConnection: connection };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <NavigationProvider>
        <StationRoutesSection />
      </NavigationProvider>
    </QueryClientProvider>,
  );
}

const addRoute = vi.fn(() => true);
const removeRoute = vi.fn(() => true);
const recheck = vi.fn();

beforeEach(() => {
  state.fetch.mockImplementation(async () =>
    Response.json({ environmentId: 'env-home', routes: [] }),
  );
  state.config = {
    data: { trustedConsentOrigin: '' },
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  };
  state.update = { mutate: state.mutate, isPending: false, isError: false };
  state.preview = true;
  state.refusal = undefined;
  state.publicationPreview = false;
  state.connections = {
    activeConnection: station(),
    addRoute,
    removeRoute,
    apiBase: 'http://192.168.50.16:3774',
  };
  state.health = {
    status: 'error',
    reason: 'unreachable',
    routes: [
      { endpointId: lan.id, state: 'failed', reason: 'unreachable' },
      {
        endpointId: tailscale.id,
        state: 'failed',
        reason: 'identity-mismatch',
      },
      { endpointId: https.id, state: 'not-checked' },
    ],
    recheck,
  };
});

afterEach(() => {
  // Abort pending route reads before resetting the next test's fetch history.
  cleanup();
  vi.unstubAllGlobals();
  addRoute.mockClear();
  removeRoute.mockClear();
  recheck.mockClear();
  state.fetch.mockReset();
  state.mutate.mockReset();
});

describe('StationRoutesSection', () => {
  it('shows the failure once and notes only what differs on each route', () => {
    renderPanel(station());
    expect(screen.getByText("Can't reach Kontour.").getAttribute('role')).toBe(
      'status',
    );
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByText('Local network')).toBeTruthy();
    expect(within(rows[0]!).getByText(`${lan.url} · unreachable`)).toBeTruthy();
    expect(within(rows[1]!).getByText('Tailscale')).toBeTruthy();
    expect(
      within(rows[1]!).getByText(
        `${tailscale.url} · found automatically · different Station`,
      ),
    ).toBeTruthy();
    expect(within(rows[2]!).getByText('Tailscale HTTPS')).toBeTruthy();
    expect(
      within(rows[2]!).getByText(`${https.url} · found automatically`),
    ).toBeTruthy();
  });

  it('marks the route in use and shows no status line when connected', async () => {
    state.health = {
      ...state.health,
      status: 'connected',
      reason: null,
      routes: [
        { endpointId: lan.id, state: 'failed', reason: 'unreachable' },
        { endpointId: https.id, state: 'in-use' },
      ],
    };
    renderPanel(station());
    await waitFor(() =>
      expect(screen.queryByLabelText('Reading published routes')).toBeNull(),
    );
    expect(screen.queryByRole('status')).toBeNull();
    const inUse = screen.getByText('In use').closest('li');
    expect(within(inUse!).getByText('Tailscale HTTPS')).toBeTruthy();
  });

  it('offers remove only for routes the user added, after Edit', () => {
    renderPanel(station());
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const remove = screen.getAllByRole('button', { name: /^Remove / });
    expect(remove).toHaveLength(1);
    expect(remove[0]!.getAttribute('aria-label')).toBe(
      `Remove Local network route ${lan.url}`,
    );
    fireEvent.click(remove[0]!);
    expect(removeRoute).toHaveBeenCalledWith('home', lan.id);
    expect(recheck).toHaveBeenCalled();
  });

  it('adds a typed route and reports an unusable address', () => {
    renderPanel(station());
    fireEvent.click(screen.getByRole('button', { name: 'Add route' }));
    const input = screen.getByLabelText('Route address');
    fireEvent.change(input, { target: { value: 'http://10.0.0.4:3774' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(addRoute).toHaveBeenCalledWith('home', 'http://10.0.0.4:3774');
    expect(screen.queryByLabelText('Route address')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Add route' }));
    addRoute.mockImplementationOnce(() => {
      throw new Error('Enter an address that starts with http:// or https://.');
    });
    fireEvent.change(screen.getByLabelText('Route address'), {
      target: { value: 'ftp://box' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('alert').textContent).toMatch(/http:\/\//);
  });

  it.each(['different Station', 'duplicate profile'] as const)(
    'refuses to bind the fresh browser profile to a %s when adding a route',
    async (scenario) => {
      const current = station({
        url: window.location.origin,
        environmentId: null,
        credentialState: 'device-session',
      });
      const reconcileHandshake = vi.fn();
      state.connections = {
        ...state.connections,
        apiBase: current.url,
        connections:
          scenario === 'duplicate profile'
            ? [current, station({ id: 'already-saved' })]
            : [current],
        reconcileHandshake,
      };
      const handshake = vi.fn(async () =>
        Response.json({
          schemaVersion: 1,
          environmentId: 'env-other',
          authentication: { scheme: 'bearer', protocolVersion: 1 },
          transports: { http: 1, sse: 1, websocket: 1 },
          compatibility: {
            serverVersion: '1.0.0',
            protocolVersion: 1,
            minClientProtocol: 1,
          },
        }),
      );
      vi.stubGlobal('fetch', handshake);
      renderPanel(current);
      await waitFor(() =>
        expect(screen.queryByLabelText('Reading published routes')).toBeNull(),
      );
      expect(handshake).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Add route' }));
      fireEvent.change(screen.getByLabelText('Route address'), {
        target: { value: 'https://office.example.com' },
      });
      const alert = await screen.findByRole('alert');
      if (scenario === 'duplicate profile') {
        expect(alert.textContent).toContain('already saved');
        expect(
          within(alert)
            .getByRole('link', { name: 'Open saved Stations' })
            .getAttribute('href'),
        ).toBe('/station/saved');
        expect(handshake).not.toHaveBeenCalled();
      } else {
        expect(alert.textContent).toContain('Couldn’t verify this Station');
        expect(handshake).toHaveBeenCalledWith(
          '/.well-known/station/v1',
          expect.objectContaining({ credentials: 'omit', redirect: 'error' }),
        );
      }
      const add = screen.getByRole('button', { name: 'Add' });
      expect(add.hasAttribute('disabled')).toBe(true);
      fireEvent.click(add);
      expect(reconcileHandshake).not.toHaveBeenCalled();
      expect(addRoute).not.toHaveBeenCalled();
    },
  );

  it('retains a manual address when adding it makes no change', () => {
    renderPanel(station());
    fireEvent.click(screen.getByRole('button', { name: 'Add route' }));
    const input = screen.getByLabelText('Route address');
    fireEvent.change(input, { target: { value: lan.url } });
    addRoute.mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('alert').textContent).toMatch(/No route was added/);
    expect(screen.getByLabelText('Route address')).toBe(input);
    expect(recheck).not.toHaveBeenCalled();
  });

  async function openGuide() {
    renderPanel(station());
    // The routes read loads its contract lazily; let it finish so it cannot
    // consume a one-shot fetch answer meant for the address check.
    await waitFor(() =>
      expect(state.fetch).toHaveBeenCalledWith(
        `${lan.url}/api/system/routes`,
        expect.anything(),
      ),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Set up remote access' }),
    );
  }

  it('explains the selected path and keeps setup detail folded until requested', async () => {
    await openGuide();
    expect(
      screen.getByRole('radio', { name: 'Tailscale', checked: true }),
    ).toBeTruthy();
    expect(screen.getByText('Private network')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Caddy' }));
    expect(screen.getByText('Your proxy')).toBeTruthy();
    expect(screen.queryByText(/Point your domain/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Setup instructions' }));
    expect(screen.getByText(/Point your domain/)).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: 'Caddy setup guide' })
        .getAttribute('href'),
    ).toContain('/deploy/public-ingress/');
    fireEvent.click(screen.getByRole('radio', { name: 'Self-hosted relay' }));
    expect(screen.getByText('Encrypted relay')).toBeTruthy();
    expect(screen.queryByText(/Point your domain/)).toBeNull();
    expect(
      screen.getByRole('button', {
        name: 'Setup instructions',
        expanded: false,
      }),
    ).toBeTruthy();
  });

  it('checks the HTTPS address through the current Station and waits for explicit save', async () => {
    await openGuide();
    const endpoint = 'https://remote.example';
    fireEvent.click(screen.getByRole('radio', { name: 'Cloudflare' }));
    expect(screen.getByText(/Cloudflare can read/)).toBeTruthy();
    const field = screen.getByLabelText('Station HTTPS address');
    for (const value of [
      'https://localhost',
      'https://example.com/#invite',
      'https://user@example.com',
      'https://example.com/a',
      'http://example.com',
    ]) {
      fireEvent.change(field, { target: { value } });
      expect(
        screen
          .getByRole('button', { name: 'Check address' })
          .hasAttribute('disabled'),
      ).toBe(true);
    }
    state.fetch.mockResolvedValueOnce(
      Response.json({ endpoint, result: 'same-station' }),
    );
    fireEvent.change(field, { target: { value: `${endpoint}/` } });
    fireEvent.click(screen.getByRole('button', { name: 'Check address' }));
    const save = await screen.findByRole('button', { name: 'Save route' });
    expect(state.fetch).toHaveBeenLastCalledWith(
      `${lan.url}/api/pairing/endpoint-check`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ endpoint }),
      }),
    );
    expect(addRoute).not.toHaveBeenCalled();
    fireEvent.click(save);
    expect(addRoute).toHaveBeenCalledWith('home', endpoint);
    expect(recheck).toHaveBeenCalledOnce();
    expect(screen.getByText(/Route added to this browser/)).toBeTruthy();
  });

  it.each([
    [
      'different-station',
      'https://remote.example',
      /different Station answered/,
    ],
    ['unreachable', 'https://remote.example', /couldn’t reach Station/],
    [
      'same-station',
      'https://other.example',
      /Use a device allowed to invite others/,
    ],
  ] as const)(
    'keeps a %s answer for %s out of the route list',
    async (result, endpoint, message) => {
      await openGuide();
      state.fetch.mockResolvedValueOnce(Response.json({ endpoint, result }));
      fireEvent.change(screen.getByLabelText('Station HTTPS address'), {
        target: { value: 'https://remote.example' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Check address' }));
      expect(await screen.findByText(message)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Save route' })).toBeNull();
      expect(addRoute).not.toHaveBeenCalled();
    },
  );

  it('keeps a checked address editable when storage declines it', async () => {
    await openGuide();
    const endpoint = 'https://remote.example';
    state.fetch.mockResolvedValueOnce(
      Response.json({ endpoint, result: 'same-station' }),
    );
    fireEvent.change(screen.getByLabelText('Station HTTPS address'), {
      target: { value: endpoint },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check address' }));
    addRoute.mockReturnValueOnce(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Save route' }));
    expect(screen.getByText(/No route was added/)).toBeTruthy();
    expect(recheck).not.toHaveBeenCalled();
    expect(screen.queryByText(/Route added to this browser/)).toBeNull();
  });

  it('allows checking without offering to modify a fixed profile', async () => {
    state.connections.addRoute = undefined;
    await openGuide();
    const endpoint = 'https://remote.example';
    state.fetch.mockResolvedValueOnce(
      Response.json({ endpoint, result: 'same-station' }),
    );
    fireEvent.change(screen.getByLabelText('Station HTTPS address'), {
      target: { value: endpoint },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check address' }));
    expect(
      await screen.findByText(/Use the address when pairing/),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save route' })).toBeNull();
  });

  it('retires the old check on edit and keeps relay enrollment separate', async () => {
    await openGuide();
    const input = screen.getByLabelText('Station HTTPS address');
    let answer!: (response: Response) => void;
    state.fetch.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
    );
    fireEvent.change(input, { target: { value: 'https://first.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check address' }));
    const signal = state.fetch.mock.calls.at(-1)?.[1].signal;
    fireEvent.change(input, { target: { value: 'https://next.example' } });
    expect(signal.aborted).toBe(true);
    await act(async () => {
      answer(
        Response.json({
          endpoint: 'https://first.example',
          result: 'same-station',
        }),
      );
    });
    expect(screen.queryByRole('button', { name: 'Save route' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Self-hosted relay' }));
    expect(
      screen
        .getByRole('link', { name: /Open relay setup/ })
        .getAttribute('href'),
    ).toBe('/connections/computers');
    expect(screen.queryByLabelText('Station HTTPS address')).toBeNull();
    expect(addRoute).not.toHaveBeenCalled();
  });

  it('explains a managed restriction without offering setup', async () => {
    state.refusal = 'Remote connections are disabled by your organization.';
    await openGuide();
    expect(screen.getByText(state.refusal)).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('renders nothing while the preview is off', async () => {
    state.preview = false;
    const { container } = renderPanel(station());
    await vi.dynamicImportSettled();
    expect(container.textContent).toBe('');
    expect(state.fetch).not.toHaveBeenCalled();
  });

  it('reveals Routes with only the Station-wide publication preview enabled', async () => {
    state.preview = false;
    state.publicationPreview = true;
    renderPanel(station());
    expect(screen.getByText('Routes')).toBeTruthy();
    await waitFor(() => expect(state.fetch).toHaveBeenCalled());
  });

  it('keeps the approval editor absent when the server omits publication', async () => {
    renderPanel(station());
    await waitFor(() =>
      expect(screen.queryByLabelText('Reading published routes')).toBeNull(),
    );
    expect(screen.queryByLabelText('Approval HTTPS origin')).toBeNull();
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it('retries a failed publication read without changing configuration', async () => {
    state.fetch.mockRejectedValueOnce(new Error('offline'));
    renderPanel(station());
    expect(
      await screen.findByText('Published routes could not be refreshed'),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry published routes' }),
    );
    await waitFor(() =>
      expect(
        screen.queryByText('Published routes could not be refreshed'),
      ).toBeNull(),
    );
    expect(state.fetch).toHaveBeenCalledTimes(2);
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it.each(['unsafe-origin', 'different-station'])(
    'hides publication controls for a %s response',
    async (scenario) => {
      state.fetch.mockImplementation(async () =>
        Response.json({
          environmentId:
            scenario === 'different-station' ? 'env-other' : 'env-home',
          routes: [],
          publication: {
            consentOrigin:
              scenario === 'unsafe-origin'
                ? 'https://approval.example.com/path'
                : 'https://approval.example.com',
            source: 'configured',
            appOrigins: [],
            status: 'ready',
          },
        }),
      );
      renderPanel(station());
      await waitFor(() =>
        expect(screen.queryByLabelText('Reading published routes')).toBeNull(),
      );
      expect(screen.queryByLabelText('Approval HTTPS origin')).toBeNull();
      expect(state.mutate).not.toHaveBeenCalled();
    },
  );

  it('renders parsed publication for editable connections and saves origin choices through config', async () => {
    state.fetch.mockImplementation(async () =>
      Response.json({
        environmentId: 'env-home',
        routes: [],
        publication: {
          consentOrigin: 'https://approval.example.com',
          source: 'tailscale',
          appOrigins: ['http://100.77.142.114:3774'],
          status: 'ready',
        },
      }),
    );
    renderPanel(station());
    const input = await screen.findByLabelText('Approval HTTPS origin');
    expect(screen.getByText('Approval HTTPS route ready')).toBeTruthy();
    expect(screen.getByText('http://100.77.142.114:3774')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /configure tailscale/i }),
    ).toBeNull();
    fireEvent.change(input, {
      target: { value: 'https://chosen.example.com' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Save approval origin' }),
    );
    expect(state.mutate).toHaveBeenCalledWith(
      { trustedConsentOrigin: 'https://chosen.example.com' },
      expect.anything(),
    );
  });

  it('replaces an absent saved choice and legacy startup fallback with automatic discovery', async () => {
    state.config = { ...state.config, data: {} };
    state.fetch.mockImplementation(async () =>
      Response.json({
        environmentId: 'env-home',
        routes: [],
        publication: {
          consentOrigin: 'https://legacy.example.com',
          source: 'configured',
          appOrigins: [],
          status: 'ready',
        },
      }),
    );
    renderPanel(station());
    await screen.findByLabelText('Approval HTTPS origin');
    const save = screen.getByRole('button', { name: 'Save approval origin' });
    expect(save.hasAttribute('disabled')).toBe(true);
    fireEvent.click(
      screen.getByRole('button', { name: 'Use automatic discovery' }),
    );
    expect(save.hasAttribute('disabled')).toBe(false);
    fireEvent.click(save);
    expect(state.mutate).toHaveBeenCalledWith(
      { trustedConsentOrigin: '' },
      expect.anything(),
    );
  });

  it('blocks unsafe origin edits and persists empty as automatic discovery', async () => {
    state.config = {
      ...state.config,
      data: { trustedConsentOrigin: 'https://saved.example.com' },
    };
    state.fetch.mockImplementation(async () =>
      Response.json({
        environmentId: 'env-home',
        routes: [],
        publication: {
          consentOrigin: null,
          source: 'unavailable',
          appOrigins: [],
          status: 'ambiguous',
        },
      }),
    );
    renderPanel(station());
    const input = await screen.findByLabelText('Approval HTTPS origin');
    fireEvent.change(input, {
      target: { value: 'https://user:secret@approval.example.com' },
    });
    expect(screen.getByRole('alert').textContent).toMatch(
      /exact HTTPS DNS origin/,
    );
    expect(
      screen
        .getByRole('button', { name: 'Save approval origin' })
        .hasAttribute('disabled'),
    ).toBe(true);
    expect(state.mutate).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(
      screen.getByRole('button', { name: 'Save approval origin' }),
    );
    expect(state.mutate).toHaveBeenCalledWith(
      { trustedConsentOrigin: '' },
      expect.anything(),
    );
  });

  it.each([
    ['unavailable', 'Approval HTTPS route unavailable'],
    ['ambiguous', 'Multiple approval HTTPS routes found; choose an origin'],
    ['disabled', 'Approval HTTPS publication disabled'],
  ])('shows %s and keeps manual setup explicit', async (status, message) => {
    state.fetch.mockImplementation(async () =>
      Response.json({
        environmentId: 'env-home',
        routes: [],
        publication: {
          consentOrigin: null,
          source: 'unavailable',
          appOrigins: [],
          status,
        },
      }),
    );
    renderPanel(station());
    expect(await screen.findByText(message)).toBeTruthy();
    if (status === 'unavailable') {
      expect(
        screen.getByText(/Manually configure an HTTPS mapping/),
      ).toBeTruthy();
    }
  });

  it('lists what a native profile’s Station reports without changing it', async () => {
    const native = station({
      id: 'station-profile:kontour',
      endpoints: [lan],
      accessMethods: [
        {
          accessVersion: 1,
          id: `access:direct:${lan.id}`,
          kind: 'direct-http',
          endpointId: lan.id,
        },
      ],
    });
    state.fetch.mockResolvedValue(
      Response.json({
        environmentId: 'env-home',
        routes: [
          { kind: 'lan', url: lan.url },
          { kind: 'tailscale', url: 'http://100.77.142.114:3774' },
        ],
      }),
    );
    renderPanel(native);
    expect(
      await screen.findByText(
        'http://100.77.142.114:3774 · found automatically · not used by this app yet',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add route' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(state.fetch).toHaveBeenCalledWith(
      'http://192.168.50.16:3774/api/system/routes',
      expect.anything(),
    );
  });
});
