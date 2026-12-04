/**
 * @vitest-environment jsdom
 *
 * A provider's page when the saved list leaves it out. These run the REAL
 * connection hooks, query cache and invalidation over a stubbed `fetch`, so the
 * partial list reaches the mounted page the way the Station delivers it: as the
 * refetch an errored delete triggers, not as a prop the test hands over. A
 * partial read lists the rows it could read and names the rest under
 * `failures`; the provider is then absent from the rows while the Station still
 * holds it, and only a read of the provider by its own id says otherwise.
 */

import { _setApiBase } from '@kontourai/station-sdk';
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
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { navigateMock } = vi.hoisted(() => ({ navigateMock: vi.fn() }));

vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => null,
}));
vi.mock('../contexts/NavigationContext', () => {
  const navigation = () => ({ navigate: navigateMock });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});
vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => undefined,
}));
vi.mock('../hooks/useACPConnections', () => ({
  useACPConnections: () => ({ data: [] }),
  useACPConnectionRegistry: () => ({ data: [] }),
}));

import { ProviderSettingsView } from '../views/ProviderSettingsView';

const zai = {
  id: 'zai',
  kind: 'model',
  type: 'openai-compat',
  name: 'Z.AI',
  config: { baseUrl: 'https://api.z.ai/api/paas/v4', apiKeyConfigured: true },
  enabled: true,
  capabilities: ['llm'],
  status: 'ready',
  prerequisites: [],
  lastCheckedAt: null,
};
const other = { ...zai, id: 'other', name: 'Other' };

const onNavigate = vi.fn();

/** What the Station answers for the list, the provider by id and the delete. */
const station = {
  inventory: [zai, other] as unknown[],
  failures: [] as unknown[],
  byId: { status: 200, body: { success: true, data: zai } } as {
    status: number;
    body: unknown;
  },
  inventoryReads: 0,
  byIdReads: 0,
};

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function stubStation() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      );
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.pathname === '/api/connections/models' && method === 'GET') {
        station.inventoryReads += 1;
        return respond({
          success: true,
          data: station.inventory,
          failures: station.failures,
        });
      }
      if (url.pathname === '/api/connections/zai' && method === 'GET') {
        station.byIdReads += 1;
        return respond(station.byId.body, station.byId.status);
      }
      if (url.pathname === '/api/connections/zai' && method === 'DELETE') {
        // The delete began and then failed: the answer says nothing either way.
        // The list after it is a partial read that names the provider under
        // `failures` and leaves it out of the rows.
        station.inventory = [other];
        station.failures = [{ id: 'zai', error: 'Could not read zai.json' }];
        return respond(
          {
            success: false,
            error: 'Could not confirm',
            code: 'connection_delete_outcome_unknown',
          },
          500,
        );
      }
      return respond({ success: true, data: [] });
    }),
  );
}

function mountPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ProviderSettingsView selectedProviderId="zai" onNavigate={onNavigate} />
    </QueryClientProvider>,
  );
}

/** The page's own sections show the provider is on screen. */
async function providerPageShown() {
  await screen.findByRole('region', { name: 'What uses it' });
}

async function confirmDelete() {
  fireEvent.click(
    screen.getByRole('button', { name: 'More provider actions' }),
  );
  fireEvent.click(
    await screen.findByRole('menuitem', { name: 'Delete provider' }),
  );
  const dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
}

beforeEach(() => {
  station.inventory = [zai, other];
  station.failures = [];
  station.byId = { status: 200, body: { success: true, data: zai } };
  station.inventoryReads = 0;
  station.byIdReads = 0;
  onNavigate.mockReset();
  _setApiBase('http://station.test');
  stubStation();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  _setApiBase('');
});

describe('a provider the saved list leaves out (real query cache)', () => {
  test('a delete that errored, then the partial list the refetch delivers, and the provider read by its id as still there, keeps the page and the result', async () => {
    mountPage();
    await providerPageShown();
    expect(station.inventoryReads).toBe(1);

    await confirmDelete();

    const alert = await screen.findByRole('alert', {
      name: 'The provider was not deleted',
    });
    // The errored delete's invalidation re-read the list, and that read left the
    // provider out; the page is still the provider's.
    await waitFor(() =>
      expect(station.inventoryReads).toBeGreaterThanOrEqual(2),
    );
    expect(alert.textContent).toBe(
      "Station didn't delete Z.AI. The provider is still set up.",
    );
    expect(screen.queryByText("This provider isn't here")).toBeNull();
    expect(screen.getByRole('region', { name: 'What uses it' })).toBeTruthy();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  test('a delete result no read by id could settle survives the partial list, and Refresh settles it by reading the provider by its id', async () => {
    station.byId = { status: 503, body: { success: false, error: 'Busy' } };
    mountPage();
    await providerPageShown();

    await confirmDelete();
    const unsure = await screen.findByRole('alert', {
      name: 'The delete could not be confirmed',
    });
    await waitFor(() =>
      expect(station.inventoryReads).toBeGreaterThanOrEqual(2),
    );
    expect(screen.queryByText("This provider isn't here")).toBeNull();

    // The Station answers again, and the list is still partial.
    station.byId = { status: 200, body: { success: true, data: zai } };
    const readsBefore = station.byIdReads;
    await act(async () => {
      fireEvent.click(within(unsure).getByRole('button', { name: 'Refresh' }));
    });

    await screen.findByRole('alert', { name: 'The provider was not deleted' });
    expect(station.byIdReads).toBeGreaterThan(readsBefore);
    expect(screen.queryByText("This provider isn't here")).toBeNull();
    expect(screen.getByRole('region', { name: 'What uses it' })).toBeTruthy();
  });

  test('a plain visit whose list leaves the provider out reads it by its id and shows it', async () => {
    station.inventory = [other];
    station.failures = [{ id: 'zai', error: 'Could not read zai.json' }];
    mountPage();

    await providerPageShown();
    expect(station.byIdReads).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("This provider isn't here")).toBeNull();
  });

  test('a plain visit says the provider is not here only when its read by id answers 404', async () => {
    station.inventory = [other];
    station.byId = {
      status: 404,
      body: { success: false, error: "Connection 'zai' not found." },
    };
    mountPage();

    await screen.findByText("This provider isn't here");
    expect(station.byIdReads).toBeGreaterThanOrEqual(1);
  });

  test('a plain visit whose read by id fails says it could not read the provider, never that it is gone', async () => {
    station.inventory = [other];
    station.byId = { status: 503, body: { success: false, error: 'Busy' } };
    mountPage();

    await screen.findByText("Couldn't read this provider");
    expect(screen.queryByText("This provider isn't here")).toBeNull();
  });
});
