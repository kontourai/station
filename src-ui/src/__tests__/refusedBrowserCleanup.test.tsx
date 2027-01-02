/**
 * What a refused browser still holds after its page is opened again, over the
 * real access screen, the real identity provider and real browser storage.
 * Only the wire is replaced.
 *
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { useConnections } from '@kontourai/station-connect';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { clear, keys, set } from 'idb-keyval';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../components/GuidedConnect', () => ({
  default: () => <p>Connect this browser</p>,
}));
vi.mock('../platform/useBundledServerStatus', () => ({
  useBundledServerStatus: () => null,
  restartBundledServer: vi.fn(),
}));

import { LocalUiSessionGate } from '../components/LocalUiSessionGate';
import { ApiBaseProvider } from '../contexts/ApiBaseContext';
import { AuthorityQueryProvider } from '../contexts/AuthorityQueryContext';
import { chatDraftsStore } from '../contexts/chat-drafts-store';
import { authorityPersistenceKey } from '../lib/authorityNamespace';
import { resetLocalUiBootstrapForTests } from '../lib/local-ui-bootstrap';
import { queryPersistenceStore } from '../lib/queryPersistence';
import { setStationHealthRouteResolver } from '../lib/serverHealth';

const OWN = window.location.origin;
const HANDSHAKE = '/.well-known/station/v1';
const cacheOf = (station: string) =>
  authorityPersistenceKey(
    `v1|env=${station}|principal=human:me|grant=operator`,
  );
const handshake = (environmentId: string) => ({
  schemaVersion: 1,
  environmentId,
  authentication: { scheme: 'bearer' as const, protocolVersion: 1 },
  transports: { http: 1, sse: 1, websocket: 1 },
  compatibility: {
    serverVersion: '1.0.0',
    protocolVersion: 1,
    minClientProtocol: 1,
  },
});

/** Saved from two Stations, with a quote each and the person's own words. */
async function savedFrom(...stations: { id: string; origin: string }[]) {
  const store = queryPersistenceStore();
  chatDraftsStore.set('chat', 'my own words');
  for (const { id, origin } of stations) {
    await set(cacheOf(id), '{}', store);
    chatDraftsStore.addQuote('chat', {
      version: 1,
      kind: 'terminal',
      origin,
      cwd: '/work',
      excerpt: `output of ${id}`,
    });
  }
}
const caches = async () => (await keys(queryPersistenceStore())).sort();
const quotes = () =>
  chatDraftsStore
    .getQuotes('chat')
    .map((quote) => (quote as { excerpt: string }).excerpt);

let connections: ReturnType<typeof useConnections>;
function Connections() {
  connections = useConnections();
  return null;
}
type Wire = (path: string, attempt: number) => Response;
let asked: string[] = [];
function wire(answer: Wire) {
  asked = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      const { href, pathname } = new URL(String(input), OWN);
      asked.push(href);
      return answer(pathname, asked.filter((url) => url === href).length);
    }),
  );
}
const identityReads = () => asked.filter((url) => url.endsWith(HANDSHAKE));
/** The Station's own page, opened again by a browser it no longer knows. */
function openOwnPage() {
  renderOwnPage();
  return screen.findByText('Connect this browser');
}
function renderOwnPage() {
  render(
    <StrictMode>
      <ApiBaseProvider>
        <Connections />
        <LocalUiSessionGate apiBase={OWN}>
          <p>Workspace</p>
        </LocalUiSessionGate>
      </ApiBaseProvider>
    </StrictMode>,
  );
}
/** Long enough for a wrong clean-up to have happened. */
const quiet = () => act(() => new Promise((done) => setTimeout(done, 150)));

beforeEach(async () => {
  localStorage.removeItem('station:chat-drafts:v1');
  chatDraftsStore.clear('chat');
  await clear(queryPersistenceStore());
});
afterEach(() => {
  cleanup();
  resetLocalUiBootstrapForTests();
  vi.unstubAllGlobals();
});

describe('a refused browser opens its Station again', () => {
  const HERE = { id: 'here', origin: OWN };
  const ELSEWHERE = { id: 'elsewhere', origin: 'https://elsewhere.test' };

  test('the access screen clears what was saved from it, and nothing else', async () => {
    await savedFrom(HERE, ELSEWHERE);
    wire((path) =>
      path === HANDSHAKE
        ? Response.json(handshake('here'))
        : Response.json({}, { status: 401 }),
    );
    await openOwnPage();
    await waitFor(async () =>
      expect(await caches()).toEqual([cacheOf('elsewhere')]),
    );
    await waitFor(() => expect(quotes()).toEqual(['output of elsewhere']));
    expect(chatDraftsStore.get('chat')).toBe('my own words');
    expect(identityReads()).toHaveLength(1);
  });

  test('one saved with two addresses clears when it refuses at the one not selected', async () => {
    const HOME = 'https://home.test';
    render(
      <ApiBaseProvider>
        <Connections />
      </ApiBaseProvider>,
    );
    let id = '';
    await act(async () => {
      id = connections.addConnection('Home', HOME).id;
      id = connections.reconcileHandshake(id, handshake('here'))?.id ?? id;
      connections.addRoute?.(id, OWN);
    });
    const saved = () => connections.connections.find((s) => s.id === id);
    expect(saved()?.url).toBe(HOME);
    expect(saved()?.endpoints.map(({ url }) => url)).toEqual([HOME, OWN]);
    cleanup();

    await savedFrom(HERE, { id: 'here', origin: HOME }, ELSEWHERE);
    wire((path) =>
      path === HANDSHAKE
        ? Response.json(handshake('here'))
        : Response.json({}, { status: 401 }),
    );
    try {
      await openOwnPage();
      expect(saved()?.url).toBe(HOME);
      await waitFor(async () =>
        expect(await caches()).toEqual([cacheOf('elsewhere')]),
      );
      await waitFor(() => expect(quotes()).toEqual(['output of elsewhere']));
    } finally {
      await act(async () => connections.removeConnection(id));
    }
  });

  test('a different Station now at that address clears nothing of the first', async () => {
    await savedFrom(HERE);
    wire((path) =>
      path === HANDSHAKE
        ? Response.json(handshake('newcomer'))
        : Response.json({}, { status: 401 }),
    );
    await openOwnPage();
    await waitFor(() => expect(identityReads()).toHaveLength(1));
    await quiet();
    expect(await caches()).toEqual([cacheOf('here')]);
    expect(quotes()).toEqual(['output of here']);
  });

  test('an identity it could not read at first is asked for again', async () => {
    await savedFrom(HERE);
    wire((path, attempt) =>
      path !== HANDSHAKE
        ? Response.json({}, { status: 401 })
        : attempt === 1
          ? Response.json({}, { status: 503 })
          : Response.json(handshake('here')),
    );
    await openOwnPage();
    await waitFor(async () => expect(await caches()).toEqual([]), {
      timeout: 5_000,
    });
    expect(quotes()).toEqual([]);
  });

  test.each([
    ['a server error', () => Response.json({}, { status: 500 })],
    ['a missing route', () => Response.json({}, { status: 404 })],
    ['a rate limit', () => Response.json({}, { status: 429 })],
  ])('%s is no refusal, so nothing is cleared', async (_name, answer) => {
    await savedFrom(HERE);
    wire((path) =>
      path === HANDSHAKE ? Response.json(handshake('here')) : answer(),
    );
    await openOwnPage();
    await quiet();
    expect(await caches()).toEqual([cacheOf('here')]);
    expect(quotes()).toEqual(['output of here']);
  });

  /** Opened while the Station starts; `later` is what it answers after that. */
  async function openedWhileStarting(later: Wire) {
    await savedFrom(HERE);
    let started = false;
    wire((path, attempt) => {
      if (path === HANDSHAKE) return Response.json(handshake('here'));
      return started
        ? later(path, attempt)
        : Response.json(
            { ready: false, status: 'unavailable', starting: true },
            { status: 503 },
          );
    });
    renderOwnPage();
    await screen.findByRole('heading', { name: 'Station is starting' });
    await quiet();
    expect(await caches()).toEqual([cacheOf('here')]);
    expect(identityReads()).toEqual([]);
    started = true;
  }

  test('a refusal after "Station is starting" clears like any other', async () => {
    await openedWhileStarting(() => Response.json({}, { status: 401 }));
    await screen.findByText('Connect this browser');
    await waitFor(async () => expect(await caches()).toEqual([]));
    await waitFor(() => expect(quotes()).toEqual([]));
    expect(chatDraftsStore.get('chat')).toBe('my own words');
  });

  test('a Station that starts, is too busy to check, and then answers clears nothing', async () => {
    let busy = 0;
    await openedWhileStarting(() =>
      busy++ === 0
        ? Response.json(
            { error: { code: 'authentication_unavailable' } },
            { status: 503 },
          )
        : Response.json({ sha: 'a'.repeat(40) }),
    );
    await waitFor(() => expect(busy).toBe(1), { interval: 10 });
    expect(screen.queryByText('Connect this browser')).toBeNull();
    await screen.findByText('Workspace');
    await quiet();
    expect(busy).toBeGreaterThan(1);
    expect(screen.queryByText('Connect this browser')).toBeNull();
    expect(await caches()).toEqual([cacheOf('here')]);
    expect(quotes()).toEqual(['output of here']);
    expect(identityReads()).toEqual([]);
  });

  test('a browser with nothing saved asks for nothing', async () => {
    wire(() => Response.json({}, { status: 401 }));
    await openOwnPage();
    await quiet();
    expect(identityReads()).toEqual([]);
  });
});

describe('the app opens for a saved Station that refuses at once', () => {
  const SAVED = 'https://saved-station.test:4000';
  let id = '';
  let other = '';
  /** A native app, or this browser's other saved Station: no access screen. */
  async function openApp(savedIdentity?: string, first?: () => void) {
    render(
      <ApiBaseProvider>
        <Connections />
        <QueryClientProvider client={new QueryClient()}>
          <AuthorityQueryProvider
            localUiApiBase="http://127.0.0.1:9"
            fetchObservation={async ({ apiBase }) => {
              if (apiBase !== SAVED) throw new Error('not this one');
              throw new StationHttpError(401, 'refused', {
                code: 'authentication_required',
              });
            }}
          >
            <p>Workspace</p>
          </AuthorityQueryProvider>
        </QueryClientProvider>
      </ApiBaseProvider>,
    );
    if (first) await act(async () => first());
    await act(async () => {
      id = connections.addConnection('Saved', SAVED).id;
      if (savedIdentity)
        id =
          connections.reconcileHandshake(id, handshake(savedIdentity))?.id ??
          id;
      await connections.setActiveConnection(id);
    });
  }
  afterEach(async () => {
    setStationHealthRouteResolver(undefined);
    await act(async () => {
      connections.resetToDefault();
      connections.removeConnection(id);
      if (other) connections.removeConnection(other);
      other = '';
    });
  });
  const HERE = { id: 'here', origin: SAVED };

  test('its saved data goes though this page never showed any', async () => {
    await savedFrom(HERE, { id: 'elsewhere', origin: OWN });
    wire(() => Response.json(handshake('here')));
    await openApp('here');
    await waitFor(async () =>
      expect(await caches()).toEqual([cacheOf('elsewhere')]),
    );
    await waitFor(() => expect(quotes()).toEqual(['output of elsewhere']));
  });

  test('another Station answering at the saved address clears nothing', async () => {
    await savedFrom(HERE, { id: 'newcomer', origin: 'https://other.test' });
    wire(() => Response.json(handshake('newcomer')));
    await openApp('here');
    await waitFor(() => expect(identityReads().length).toBeGreaterThan(0));
    await quiet();
    expect(await caches()).toEqual([cacheOf('here'), cacheOf('newcomer')]);
    expect(quotes()).toEqual(['output of here', 'output of newcomer']);
  });

  test('an address with no identity on record cannot claim another saved Station', async () => {
    await savedFrom({ id: 'here', origin: 'https://home.test' });
    wire(() => Response.json(handshake('here')));
    await openApp(undefined, () => {
      other = connections.addConnection('Home', 'https://home.test').id;
      other =
        connections.reconcileHandshake(other, handshake('here'))?.id ?? other;
    });
    await waitFor(() => expect(identityReads().length).toBeGreaterThan(0));
    await quiet();
    expect(await caches()).toEqual([cacheOf('here')]);
    expect(quotes()).toEqual(['output of here']);
  });

  test('a native app asks through its own transport', async () => {
    await savedFrom(HERE);
    wire(() => {
      throw new TypeError('the web view cannot reach this address');
    });
    const native = vi.fn(async () => Response.json(handshake('here')));
    await openApp('here');
    // Installed by the shell for a pinned local Station (`ApiBaseContext`).
    setStationHealthRouteResolver(() => ({
      kind: 'native-direct',
      isCurrent: () => true,
      identityTransport: native as unknown as typeof fetch,
      handshakeTransport: native as unknown as typeof fetch,
    }));
    await waitFor(async () => expect(await caches()).toEqual([]), {
      timeout: 5_000,
    });
    expect(native).toHaveBeenCalled();
  });
});
