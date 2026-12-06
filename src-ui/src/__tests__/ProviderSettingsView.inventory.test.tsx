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
/** An engine the by-id route can answer for the same address. */
const engine = {
  id: 'zai',
  kind: 'agent',
  type: 'claude',
  name: 'Engine',
  config: {},
  enabled: true,
  capabilities: ['agent-runtime'],
  status: 'ready',
  prerequisites: [],
  lastCheckedAt: null,
};
/** A model connection the model inventory would not list: it serves no LLM. */
const embeddingOnly = { ...zai, capabilities: ['embedding'] };

const onNavigate = vi.fn();

/** What the Station answers for the list, the provider by id and the delete. */
const station = {
  inventory: [zai, other] as unknown[],
  failures: [] as unknown[],
  byId: { status: 200, body: { success: true, data: zai } } as {
    status: number;
    body: unknown;
  },
  /** What a DELETE of the provider answers; the default is an unknown outcome. */
  deleteAnswer: undefined as undefined | { status: number; body: unknown },
  /** Answers handed out, one per read by id, before `byId` takes over. */
  byIdQueue: [] as Array<() => Promise<{ status: number; body: unknown }>>,
  /** When set, a DELETE of the provider waits for it before it is answered. */
  holdDelete: null as null | Promise<void>,
  /** When set, every model list read waits for it. */
  holdInventory: null as null | Promise<void>,
  inventoryReads: 0,
  byIdReads: 0,
};

/** A promise the test settles by hand. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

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
        await station.holdInventory;
        return respond({
          success: true,
          data: station.inventory,
          failures: station.failures,
        });
      }
      if (url.pathname === '/api/connections/zai' && method === 'GET') {
        station.byIdReads += 1;
        const queued = station.byIdQueue.shift();
        const answer = queued ? await queued() : station.byId;
        return respond(answer.body, answer.status);
      }
      if (url.pathname === '/api/connections/zai' && method === 'DELETE') {
        // The delete began and then failed: the answer says nothing either way.
        // The list after it is a partial read that names the provider under
        // `failures` and leaves it out of the rows.
        station.inventory = [other];
        station.failures = [
          {
            connectionId: 'zai',
            name: 'Z.AI',
            reason: 'Could not read zai.json',
          },
        ];
        await station.holdDelete;
        if (station.deleteAnswer)
          return respond(
            station.deleteAnswer.body,
            station.deleteAnswer.status,
          );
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
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <ProviderSettingsView
          selectedProviderId="zai"
          onNavigate={onNavigate}
        />
      </QueryClientProvider>,
    ),
  };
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
  station.deleteAnswer = undefined;
  station.byIdQueue = [];
  station.holdDelete = null;
  station.holdInventory = null;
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
    station.failures = [
      {
        connectionId: 'zai',
        name: 'Z.AI',
        reason: 'Could not read zai.json',
      },
    ];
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
    // A failure that may pass is described by what it was and can be asked
    // again.
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  test('a plain visit whose read by id is refused says so and offers no Retry', async () => {
    station.inventory = [other];
    station.byId = {
      status: 403,
      body: { success: false, error: 'Read refused Required' },
    };
    mountPage();

    await screen.findByText("Couldn't read this provider");
    // The refusal's own sentence, not a restatement of the title.
    expect(
      screen.getByText('Station refused this device access.'),
    ).toBeTruthy();
    expect(screen.queryByText(/message/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(
      screen.queryByText('Station could not read this provider.'),
    ).toBeNull();
    expect(screen.queryByText("This provider isn't here")).toBeNull();
  });
});

describe('an address that is not a provider', () => {
  test.each([
    // The engine's own page, not the Engines list.
    ['an engine', engine, 'Open it in Engines', '/customize/engines/zai'],
    [
      'a connection that serves no model',
      embeddingOnly,
      'Back to Providers',
      '/customize/providers',
    ],
  ])(
    'a direct link to %s says it is not here and offers no provider operation',
    async (_name, row, linkName, href) => {
      station.inventory = [other];
      station.byId = { status: 200, body: { success: true, data: row } };
      mountPage();

      await screen.findByText("This provider isn't here");
      expect(
        screen.getByRole('link', { name: linkName }).getAttribute('href'),
      ).toBe(href);
      expect(
        screen.queryByRole('button', { name: 'More provider actions' }),
      ).toBeNull();
      expect(screen.queryByRole('region', { name: 'What uses it' })).toBeNull();
    },
  );
});

describe('a delete settled while an earlier read is still out', () => {
  test.each([
    [
      'a refusal that deleted nothing',
      {
        status: 400,
        body: { success: false, error: 'Refused', persisted: false },
      },
      true,
    ],
    [
      'an error after the delete began',
      {
        status: 500,
        body: {
          success: false,
          error: 'Could not confirm',
          code: 'connection_delete_outcome_unknown',
        },
      },
      false,
    ],
  ])(
    'after %s, the read that began before the delete was sent is not the answer',
    async (_name, answer, holdsRead) => {
      station.deleteAnswer = answer;
      const { client } = mountPage();
      await providerPageShown();

      // A read of the provider by its id begins and is held, because the list
      // now leaves the provider out, as a partial read does.
      const beforeDelete = deferred<{ status: number; body: unknown }>();
      station.byIdQueue = [
        () => beforeDelete.promise,
        async () => ({
          status: 404,
          body: { success: false, error: "Connection 'zai' not found." },
        }),
      ];
      station.inventory = [other];
      await act(async () => {
        await client.invalidateQueries({ queryKey: ['connections', 'models'] });
      });
      await waitFor(() => expect(station.byIdReads).toBe(1));

      let readsAtLeaving = 0;
      onNavigate.mockImplementation(() => {
        readsAtLeaving ||= station.byIdReads;
      });
      await confirmDelete();
      // The delete was answered while that read is still out. A refusal leaves
      // the read alone, so settling waits for it; an error after the delete
      // began makes the SDK drop the read's query, which ends it.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      if (holdsRead) {
        expect(onNavigate).not.toHaveBeenCalled();
        expect(station.byIdReads).toBe(1);
      }

      // The earlier read now finishes, and says the provider is there: it
      // answered from before the delete.
      await act(async () => {
        beforeDelete.resolve({
          status: 200,
          body: { success: true, data: zai },
        });
      });

      await waitFor(() => expect(onNavigate).toHaveBeenCalled());
      // Settled by a second read, asked after the delete, not by the first.
      expect(readsAtLeaving).toBe(2);
      expect(
        screen.queryByRole('alert', { name: 'The provider was not deleted' }),
      ).toBeNull();
    },
  );
});

describe('a delete settled while a read begun during it is still out', () => {
  test.each([
    [
      'a refusal that deleted nothing',
      {
        status: 400,
        body: { success: false, error: 'Refused', persisted: false },
      },
      true,
    ],
    [
      'an error after the delete began',
      {
        status: 500,
        body: {
          success: false,
          error: 'Could not confirm',
          code: 'connection_delete_outcome_unknown',
        },
      },
      false,
    ],
  ])(
    'after %s, a read that began while the delete was pending is not the answer',
    async (_name, answer, holdsRead) => {
      station.deleteAnswer = answer;
      const delivered = deferred();
      station.holdDelete = delivered.promise;
      const { client } = mountPage();
      await providerPageShown();

      await confirmDelete();
      // The delete is sent and not yet answered. A read of the provider by its
      // id begins now, because the list leaves the provider out.
      const duringDelete = deferred<{ status: number; body: unknown }>();
      station.byIdQueue = [
        () => duringDelete.promise,
        async () => ({
          status: 404,
          body: { success: false, error: "Connection 'zai' not found." },
        }),
      ];
      station.inventory = [other];
      await act(async () => {
        await client.invalidateQueries({ queryKey: ['connections', 'models'] });
      });
      await waitFor(() => expect(station.byIdReads).toBe(1));

      let readsAtLeaving = 0;
      onNavigate.mockImplementation(() => {
        readsAtLeaving ||= station.byIdReads;
      });
      // The delete is answered while that read is still out.
      delivered.resolve();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      // A refusal leaves that read alone, so settling waits for it; an error
      // after the delete began makes the SDK drop the read's query.
      if (holdsRead) expect(onNavigate).not.toHaveBeenCalled();

      // That read now finishes and says the provider is there: it began before
      // the delete's answer, so it may have answered from before the delete.
      await act(async () => {
        duringDelete.resolve({
          status: 200,
          body: { success: true, data: zai },
        });
      });

      await waitFor(() => expect(onNavigate).toHaveBeenCalled());
      // Settled by a second read, asked after the answer, not by the first.
      expect(readsAtLeaving).toBe(2);
      expect(
        screen.queryByRole('alert', { name: 'The provider was not deleted' }),
      ).toBeNull();
    },
  );
});

describe('a provider found gone after a refusal', () => {
  test('is taken out of the saved list, and the list is read again, before the page leaves', async () => {
    station.deleteAnswer = {
      status: 400,
      body: { success: false, error: 'Refused', persisted: false },
    };
    station.byId = {
      status: 404,
      body: { success: false, error: "Connection 'zai' not found." },
    };
    const { client } = mountPage();
    await providerPageShown();
    const readsBefore = station.inventoryReads;
    // The refetch cannot land before the page leaves, so what the list holds
    // then is what the page itself did to it.
    const held = deferred();
    station.holdInventory = held.promise;
    let rowsAtLeaving: unknown;
    onNavigate.mockImplementation(() => {
      rowsAtLeaving = client.getQueryData(['connections', 'models']);
    });

    await confirmDelete();
    await waitFor(() => expect(onNavigate).toHaveBeenCalled());

    expect(
      (rowsAtLeaving as Array<{ id: string }>).map((row) => row.id),
    ).toEqual(['other']);
    await waitFor(() =>
      expect(station.inventoryReads).toBeGreaterThan(readsBefore),
    );
    held.resolve();
  });
});
