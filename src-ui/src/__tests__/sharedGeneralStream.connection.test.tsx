/** @vitest-environment jsdom */
import { createServer, type ServerResponse } from 'node:http';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, test, vi } from 'vitest';

const scope = vi.hoisted(() => ({ base: '' }));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: scope.base }),
  useHostRequestAuthorityScope: () => ({
    apiBase: scope.base,
    authorityKey: 'person',
    isCurrent: () => true,
  }),
}));

/** The registry's withdrawal check, which a reopened stream must run. */
const reconcile = vi.hoisted(() => vi.fn(async () => 'unchanged'));
vi.mock('../core/PluginRegistry', () => ({
  pluginRegistry: { reload: vi.fn(), turnOff: { reconcile } },
}));

import { setSseRelease } from '@kontourai/station-sdk/client';
import { phoneObservation } from '../../../tests/helpers/waiting-device';
import {
  AuthorityPersistenceContext,
  ClientBootstrapContext,
} from '../contexts/AuthorityPersistenceContext';
import { ServerEventsMount } from '../hooks/ServerEventsMount';
import { useServerEvents } from '../hooks/useServerEvents';
import { useServerEventsListener } from '../hooks/useServerEventsListener';

test('general events start without waiting for orchestration response headers', async () => {
  const requests: string[] = [];
  const streams: ServerResponse[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? '');
    streams.push(response);
    if (request.url === '/events') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('event: example:changed\ndata: {"value":7}\n\n');
    }
    // Deliberately hold orchestration headers: general delivery must not wait.
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('missing address');
  scope.base = `http://127.0.0.1:${address.port}`;
  const client = new QueryClient();
  const handler = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    () => useServerEvents({ 'example:changed': handler }),
    { wrapper },
  );
  try {
    await waitFor(() => expect(handler).toHaveBeenCalledWith({ value: 7 }));
    expect(requests).toContain('/events');
    expect(requests).toContain('/api/orchestration/events');
    expect(handler).toHaveBeenCalledTimes(1);
  } finally {
    hook.unmount();
    client.clear();
    for (const stream of streams) stream.destroy();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('waits for bootstrap then shares one real transport for both event families', async () => {
  const requests: string[] = [];
  const streams: ServerResponse[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? '');
    streams.push(response);
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'X-Station-General-Stream': '1',
    });
    response.write(
      'event: station:general\ndata: {"event":"example:changed","data":"{\\"value\\":7}"}\n\n',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('missing address');
  scope.base = `http://127.0.0.1:${address.port}`;
  const client = new QueryClient();
  const handler = vi.fn();
  let readiness: { status: 'pending' | 'settled'; sharedRealtime: boolean } = {
    status: 'pending',
    sharedRealtime: false,
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <ClientBootstrapContext.Provider value={readiness}>
        {children}
      </ClientBootstrapContext.Provider>
    </QueryClientProvider>
  );
  const hook = renderHook(
    () => useServerEvents({ 'example:changed': handler }),
    { wrapper },
  );
  try {
    expect(requests).toEqual([]);
    readiness = { status: 'settled', sharedRealtime: true };
    hook.rerender();
    await waitFor(() => expect(handler).toHaveBeenCalledWith({ value: 7 }));
    expect(requests).toEqual(['/api/orchestration/events?includeGeneral=1']);
  } finally {
    hook.unmount();
    client.clear();
    for (const stream of streams) stream.destroy();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('registers general delivery before a child starts the shared transport on bootstrap', async () => {
  const requests: string[] = [];
  const streams: ServerResponse[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? '');
    streams.push(response);
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'X-Station-General-Stream': '1',
    });
    response.write(
      'event: station:general\ndata: {"event":"example:changed","data":"{\\"value\\":7}"}\n\n',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('missing address');
  scope.base = `http://127.0.0.1:${address.port}`;
  const client = new QueryClient();
  const handler = vi.fn();
  const reobserve = vi.fn();
  function Parent() {
    useServerEventsListener({ 'example:changed': handler });
    return <ServerEventsMount />;
  }
  const tree = (status: 'pending' | 'settled') => (
    <QueryClientProvider client={client}>
      <ClientBootstrapContext.Provider value={{ status, sharedRealtime: true }}>
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: 'waiting',
            observation: phoneObservation(),
            reobserve,
          }}
        >
          <Parent />
        </AuthorityPersistenceContext.Provider>
      </ClientBootstrapContext.Provider>
    </QueryClientProvider>
  );
  const mounted = render(tree('pending'));
  try {
    expect(requests).toEqual([]);
    mounted.rerender(tree('settled'));
    await waitFor(() => expect(handler).toHaveBeenCalledWith({ value: 7 }));
    expect(reobserve).not.toHaveBeenCalled();
    streams[0].write(
      'event: station:general\ndata: {"event":"station:general-resumed","data":"{}"}\n\n',
    );
    await waitFor(() => expect(reobserve).toHaveBeenCalledOnce());
    expect(requests).toEqual(['/api/orchestration/events?includeGeneral=1']);
  } finally {
    mounted.unmount();
    client.clear();
    for (const stream of streams) stream.destroy();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

/**
 * Authority model E-7 (review of the withdrawal fix): a window must re-check
 * plugin admission whenever its general stream reopens, not only after a
 * reported failure. Both cases below reopened without one, and so never ran
 * the check: the SDK's `restart()` after a long sleep (it opens a new attempt
 * without calling `onError`), and a stream released and built again.
 * Real server, real SDK transport, real listener.
 */
async function generalStreamServer() {
  const requests: string[] = [];
  const streams: ServerResponse[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? '');
    streams.push(response);
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'X-Station-General-Stream': '1',
    });
    response.write(': open\n\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('missing address');
  scope.base = `http://127.0.0.1:${address.port}`;
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <ClientBootstrapContext.Provider
        value={{ status: 'settled', sharedRealtime: true }}
      >
        {children}
      </ClientBootstrapContext.Provider>
    </QueryClientProvider>
  );
  return {
    requests,
    wrapper,
    async close() {
      client.clear();
      for (const stream of streams) stream.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => hidden,
  });
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

test('a window that slept re-checks plugin admission when its stream restarts', async () => {
  reconcile.mockClear();
  const station = await generalStreamServer();
  const hook = renderHook(() => useServerEvents({}), {
    wrapper: station.wrapper,
  });
  const now = vi.spyOn(Date, 'now');
  try {
    await waitFor(() => expect(station.requests).toHaveLength(1));
    // The document's first open is the load itself: nothing was missed.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reconcile).not.toHaveBeenCalled();

    const asleep = Date.now();
    now.mockReturnValue(asleep);
    setHidden(true);
    now.mockReturnValue(asleep + 31_000);
    setHidden(false);
    // The real recovery path: `restart()` reopens with no reported failure.
    await waitFor(() => expect(station.requests).toHaveLength(2));
    await waitFor(() => expect(reconcile).toHaveBeenCalledTimes(1));
  } finally {
    now.mockRestore();
    hook.unmount();
    await station.close();
  }
});

test('a stream built again for the same Station re-checks plugin admission', async () => {
  reconcile.mockClear();
  const station = await generalStreamServer();
  const first = renderHook(() => useServerEvents({}), {
    wrapper: station.wrapper,
  });
  let second: ReturnType<typeof renderHook> | undefined;
  try {
    await waitFor(() => expect(station.requests).toHaveLength(1));
    first.unmount();
    // Released, then a new stream (a new transport closure) for this Station.
    second = renderHook(() => useServerEvents({}), {
      wrapper: station.wrapper,
    });
    await waitFor(() => expect(station.requests).toHaveLength(2));
    await waitFor(() => expect(reconcile).toHaveBeenCalledTimes(1));
  } finally {
    second?.unmount();
    await station.close();
  }
});

/**
 * A hidden tab may close its stream on purpose and rejoin when shown (#6956
 * builds that on this transport). Simulated at the connection level here,
 * because the stream has no deliberate close-on-hide yet: the last owner
 * releases it while hidden, and a new one opens it when shown. The rejoin is
 * a reopen like any other, so the plugin check runs before the window's
 * plugin surfaces are used again.
 */
test('a stream closed on purpose while hidden and rejoined when shown re-checks plugin admission', async () => {
  reconcile.mockClear();
  const station = await generalStreamServer();
  const first = renderHook(() => useServerEvents({}), {
    wrapper: station.wrapper,
  });
  let second: ReturnType<typeof renderHook> | undefined;
  try {
    await waitFor(() => expect(station.requests).toHaveLength(1));
    setHidden(true);
    first.unmount();
    // Closed while hidden: anything Station sends now is not heard here.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reconcile).not.toHaveBeenCalled();
    setHidden(false);
    second = renderHook(() => useServerEvents({}), {
      wrapper: station.wrapper,
    });
    await waitFor(() => expect(station.requests).toHaveLength(2));
    await waitFor(() => expect(reconcile).toHaveBeenCalledTimes(1));
  } finally {
    second?.unmount();
    setHidden(false);
    await station.close();
  }
});

/**
 * Opened in the background, a tab holds no stream (#6937). Its pages read their
 * lists then, so its first open, when it is shown, comes with changes missed.
 */
test('a tab opened in the background catches up when it first connects', async () => {
  reconcile.mockClear();
  setSseRelease('all');
  const station = await generalStreamServer();
  const hook = renderHook(() => useServerEvents({}), {
    wrapper: station.wrapper,
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(station.requests).toEqual([]);
    setSseRelease('none');
    await waitFor(() => expect(station.requests).toHaveLength(1));
    await waitFor(() => expect(reconcile).toHaveBeenCalledTimes(1));
  } finally {
    setSseRelease('none');
    hook.unmount();
    await station.close();
  }
});
