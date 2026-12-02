// @vitest-environment jsdom

import {
  ConnectionStore,
  ConnectionsProvider,
} from '@kontourai/station-connect';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  useActiveStationName,
  useCachedStationStatus,
} from '../hooks/useActiveStationName';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture() {
  const records = new Map<string, string>();
  const storage = {
    get: (key: string) => records.get(key) ?? null,
    set: (key: string, value: string) => records.set(key, value),
    remove: (key: string) => records.delete(key),
  };
  const store = new ConnectionStore({ storage, credentialStorage: storage });
  const first = store.add('Default', 'https://station-first.test');
  const second = store.add('Default', 'https://station-second.test');
  store.setActive(first.id);
  const request = vi.fn(() => {
    throw new Error('Cached Station status must not start a request');
  });
  vi.stubGlobal('fetch', request);
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity, queryFn: request },
    },
  });
  return { store, first, second, client, request };
}

function Display() {
  const name = useActiveStationName();
  const status = useCachedStationStatus();
  return (
    <output>
      {name ?? 'unknown'}|{status?.devicePresentation?.hostName ?? 'unknown'}|
      {status?.build?.shortSha ?? 'unknown'}
    </output>
  );
}

const status = (hostName: string, shortSha: string) => ({
  devicePresentation: { hostName },
  build: { shortSha },
});

test('cached labels stay live without reading unrelated query updates', () => {
  const { store, first, second, client, request } = fixture();
  client.setQueryData(['system-status'], status('fallback', 'fallback-build'));
  client.setQueryData(
    ['system-status', first.url],
    status('First Station', 'first-build'),
  );
  client.setQueryData(
    ['system-status', second.url],
    status('Second Station', 'second-build'),
  );
  const view = render(
    <ConnectionsProvider store={store} seedDefault={false}>
      <QueryClientProvider client={client}>
        <Display />
      </QueryClientProvider>
    </ConnectionsProvider>,
  );
  const expectDisplay = (value: string) => {
    expect(screen.getByRole('status').textContent).toBe(value);
  };
  expectDisplay('First Station|First Station|first-build');
  const read = vi.spyOn(client, 'getQueryData');
  act(() => {
    client.setQueryData(['projects'], ['unrelated']);
    client.setQueryData(['projects'], ['updated']);
    client.removeQueries({ queryKey: ['projects'], exact: true });
  });
  expect(read).not.toHaveBeenCalled();
  expectDisplay('First Station|First Station|first-build');
  act(() => {
    client.setQueryData(
      ['system-status', first.url],
      status('First refreshed', 'first-new'),
    );
  });
  expectDisplay('First refreshed|First refreshed|first-new');
  act(() => {
    client.removeQueries({
      queryKey: ['system-status', first.url],
      exact: true,
    });
  });
  expectDisplay('fallback|fallback|fallback-build');
  act(() => {
    client.setQueryData(
      ['system-status'],
      status('New fallback', 'fallback-new'),
    );
  });
  expectDisplay('New fallback|New fallback|fallback-new');
  act(() => store.setActive(second.id));
  expectDisplay('Second Station|Second Station|second-build');
  act(() => {
    client.setQueryData(
      ['system-status', second.url],
      status('Second refreshed', 'second-new'),
    );
    client.setQueryData(
      ['system-status', first.url],
      status('Inactive Station', 'inactive-build'),
    );
  });
  expectDisplay('Second refreshed|Second refreshed|second-new');
  act(() => client.clear());
  expectDisplay('Default|unknown|unknown');
  act(() => {
    client.setQueryData(
      ['system-status'],
      status('Final fallback', 'final-build'),
    );
  });
  expectDisplay('Final fallback|Final fallback|final-build');
  expect(request).not.toHaveBeenCalled();
  expect(client.isFetching()).toBe(0);
  view.unmount();
  client.clear();
});

test('cached status is unknown without a QueryClient and starts no requests', () => {
  const { store, client, request } = fixture();
  const view = render(
    <ConnectionsProvider store={store} seedDefault={false}>
      <Display />
    </ConnectionsProvider>,
  );
  expect(screen.getByRole('status').textContent).toBe(
    'Default|unknown|unknown',
  );
  expect(request).not.toHaveBeenCalled();
  view.unmount();
  client.clear();
});
