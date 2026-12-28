/**
 * @vitest-environment jsdom
 *
 * While a device waits for its owner, or this Station could not say who is
 * here, a resumed event stream asks again who is here. A page that is taken
 * down for the answer opens a stream of its own when it comes back, which asks
 * again, without end; and a connection that keeps breaking would rebuild it at
 * every break. So the question is asked beside the page, and only another
 * answer rebuilds it.
 *
 * Real: `ApiBaseProvider`, `AuthorityQueryProvider`, the event listener, the
 * transport's mount and the shared stream. Stand-ins: the identity's answer
 * and the network underneath the stream, which breaks only when told to.
 */

import { useConnections } from '@kontourai/station-connect';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { phoneObservation } from '../../../tests/helpers/waiting-device';

interface OpenedStream {
  url: string;
  closed: boolean;
  options: {
    onOpen?: (response: Response) => void;
    onError?: (error: Error) => void;
  };
}
const { network, answered } = vi.hoisted(() => ({
  network: { streams: [] as OpenedStream[] },
  answered: (url: string) =>
    new Response(null, {
      headers: url.includes('includeGeneral=1')
        ? { 'X-Station-General-Stream': '1' }
        : {},
    }),
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  fetchSSE: (url: string, options: OpenedStream['options']) => {
    const controller = new AbortController();
    const stream: OpenedStream = { url, options, closed: false };
    network.streams.push(stream);
    setTimeout(() => {
      if (!stream.closed) options.onOpen?.(answered(url));
    }, 5);
    return {
      signal: controller.signal,
      close: () => {
        stream.closed = true;
        controller.abort();
      },
      retry: () => {},
      restart: () => {},
      completed: new Promise(() => {}),
    };
  },
}));
vi.mock('../lib/local-ui-bootstrap', () => ({
  resolveLocalUiSession: vi.fn(async () => ({ kind: 'authenticated' })),
}));
vi.mock('../platform/useBundledServerStatus', () => ({
  useBundledServerStatus: () => null,
  restartBundledServer: vi.fn(),
}));

import { ApiBaseProvider } from '../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';
import {
  AuthorityQueryProvider,
  type FetchAuthorityObservation,
} from '../contexts/AuthorityQueryContext';
import { ServerEventsMount } from '../hooks/ServerEventsMount';
import { useServerEventsListener } from '../hooks/useServerEventsListener';

let builds = 0;

/** What the app does: it listens first, then opens the stream. */
function Interface() {
  const { status, observation } = useAuthorityPersistence();
  useServerEventsListener();
  useEffect(() => {
    builds += 1;
  }, []);
  return (
    <div
      data-testid="interface"
      data-status={status}
      data-person={observation?.principal.id ?? ''}
    >
      <ServerEventsMount />
    </div>
  );
}

let connections: ReturnType<typeof useConnections>;
function Connections() {
  connections = useConnections();
  return null;
}

/** Each case has a Station of its own: this page never listened to it before. */
let stations = 0;
let station = '';

/** With `shared`, one stream carries everything, as on a current Station. */
async function open(whoIsHere: FetchAuthorityObservation, shared = false) {
  stations += 1;
  station = `http://station-${stations}.test:3141`;
  const stored = new Map<string, string>();
  const view = render(
    <ApiBaseProvider>
      <Connections />
      <QueryClientProvider client={new QueryClient()}>
        <AuthorityQueryProvider
          fetchObservation={async (request) => {
            if (request.apiBase !== station) return new Promise(() => {});
            // An answer over a network: the interface is down for its length.
            await new Promise((resolve) => setTimeout(resolve, 20));
            return whoIsHere(request);
          }}
          localUiApiBase={shared ? station : 'http://127.0.0.1:9'}
          persistThrottleTimeMs={0}
          storage={{
            getItem: async (key: string) => stored.get(key),
            setItem: async (key: string, value: string) => {
              stored.set(key, value);
            },
            removeItem: async (key: string) => {
              stored.delete(key);
            },
          }}
        >
          <Interface />
        </AuthorityQueryProvider>
      </QueryClientProvider>
    </ApiBaseProvider>,
  );
  let id = '';
  await act(async () => {
    id = connections.addConnection('A Station', station).id;
  });
  await act(async () => {
    await connections.setActiveConnection(id);
  });
  return {
    async close() {
      await act(async () => {
        connections.resetToDefault();
        connections.removeConnection(id);
      });
      view.unmount();
    },
  };
}

const shown = () => screen.getByTestId('interface');

/** In short steps: React renders only when a step of `act` ends. */
async function pass(ms: number) {
  for (const until = Date.now() + ms; Date.now() < until; )
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 4)));
}

/**
 * The connection drops once and is back at once, as after a short sleep. `from`
 * narrows it to one of the two streams of an older Station.
 */
async function interruptOnce(from = station) {
  const streams = network.streams.filter(
    ({ url, closed }) => url.startsWith(from) && !closed,
  );
  if (!streams.length) throw new Error('No stream is open');
  await act(async () => {
    for (const { options } of streams)
      options.onError?.(new Error('socket closed'));
    for (const { url, options } of streams) options.onOpen?.(answered(url));
  });
}

beforeEach(() => {
  builds = 0;
  network.streams.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) =>
      String(input) === `${station}/api/boot`
        ? Response.json({ version: 1, sharedRealtime: true, sections: {} })
        : new Response(null, { status: 404 }),
    ),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const ENDED_ACCOUNT = new StationHttpError(401, 'Sign in again.', {
  code: 'account_authentication_required',
});
const REFUSED = new StationHttpError(401, 'Not accepted.', {
  code: 'authentication_required',
});

test.each<[string, string, boolean, FetchAuthorityObservation]>([
  ['waits for its owner', 'verified', false, async () => phoneObservation()],
  [
    'waits for its owner, over the shared stream',
    'verified',
    true,
    async () => phoneObservation(),
  ],
  [
    'cannot learn who is here',
    'unverified',
    false,
    async () => {
      throw new StationHttpError(503, 'Station is starting.', {});
    },
  ],
  [
    'has an account whose sign-in ended',
    'unverified',
    false,
    async () => {
      throw ENDED_ACCOUNT;
    },
  ],
])(
  'the interface stays through breaks that change nothing, on a device that %s',
  async (_case, status, shared, whoIsHere) => {
    const reads = vi.fn(whoIsHere);
    const view = await open(reads, shared);
    try {
      await waitFor(() =>
        expect(shown().getAttribute('data-status')).toBe(status),
      );
      await pass(60);
      // Until then nothing went wrong, so it was built once.
      expect(builds, 'builds before the interruption').toBe(1);
      expect(
        network.streams.some(
          ({ url, closed }) => !closed && url === `${station}/events`,
        ),
        'a stream of its own for general events',
      ).toBe(!shared);
      const asked = reads.mock.calls.length;

      await interruptOnce();
      await pass(600);
      expect(builds, 'builds after one break and a steady stream').toBe(1);
      expect(reads.mock.calls.length - asked, 'questions').toBe(1);

      for (let breaks = 0; breaks < 3; breaks += 1) {
        await interruptOnce();
        await pass(60);
      }
      expect(builds, 'builds after three more breaks').toBe(1);
      expect(reads.mock.calls.length - asked, 'questions').toBe(4);
      expect(shown().getAttribute('data-status')).toBe(status);
    } finally {
      await view.close();
    }
  },
);

test.each([
  ['its connection', false, ''],
  ['its shared stream', true, ''],
  ['only the stream for general events', false, '/events'],
])(
  'a phone confirmed while %s was away is let in when it is back',
  async (_what, shared, stream) => {
    let confirmed = false;
    const view = await open(
      async () =>
        phoneObservation(confirmed ? 'human:local:operator' : undefined),
      shared,
    );
    try {
      await waitFor(() =>
        expect(shown().getAttribute('data-person')).toBe('human:device:phone'),
      );
      await pass(60);
      confirmed = true;
      await interruptOnce(`${station}${stream}`);
      // Sooner than the waiting device's own check, which comes every 5 seconds.
      await waitFor(
        () =>
          expect(shown().getAttribute('data-person')).toBe(
            'human:local:operator',
          ),
        { timeout: 2_000 },
      );
    } finally {
      await view.close();
    }
  },
);

test('a page that could not learn who is here is let in when Station can say it', async () => {
  let ready = false;
  const view = await open(async () => {
    if (!ready) throw new StationHttpError(503, 'Station is starting.', {});
    return phoneObservation('human:local:operator');
  });
  try {
    await waitFor(() =>
      expect(shown().getAttribute('data-status')).toBe('unverified'),
    );
    await pass(60);
    ready = true;
    await interruptOnce();
    await waitFor(
      () =>
        expect(shown().getAttribute('data-person')).toBe(
          'human:local:operator',
        ),
      { timeout: 2_000 },
    );
  } finally {
    await view.close();
  }
});

test.each<[string, string, FetchAuthorityObservation]>([
  [
    'whose access was taken away',
    'unavailable',
    async () => {
      throw REFUSED;
    },
  ],
  [
    'whose account sign-in ended',
    'unverified',
    async () => {
      throw ENDED_ACCOUNT;
    },
  ],
])(
  'a phone %s during a break learns it when it is back',
  async (_case, status, refuse) => {
    let removed = false;
    const view = await open(async (request) =>
      removed ? refuse(request) : phoneObservation(),
    );
    try {
      await waitFor(() =>
        expect(shown().getAttribute('data-person')).toBe('human:device:phone'),
      );
      await pass(60);
      removed = true;
      await interruptOnce();
      await waitFor(
        () => expect(shown().getAttribute('data-status')).toBe(status),
        { timeout: 2_000 },
      );
    } finally {
      await view.close();
    }
  },
);

test('a waiting phone gets other rights during a break, and the page follows them', async () => {
  let limited = true;
  const view = await open(async () => phoneObservation(undefined, { limited }));
  try {
    await waitFor(() =>
      expect(shown().getAttribute('data-person')).toBe('human:device:phone'),
    );
    await pass(60);
    limited = false;
    await interruptOnce();
    await waitFor(() => expect(builds).toBe(2), { timeout: 2_000 });
    await pass(100);
    expect(builds, 'builds once the rights are known').toBe(2);
  } finally {
    await view.close();
  }
});
