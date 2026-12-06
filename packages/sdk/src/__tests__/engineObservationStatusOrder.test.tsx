/**
 * @vitest-environment jsdom
 */

import type { ExternalEngineReadinessProjection } from '@kontourai/station-contracts/system-status';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  useApplyEngineObservation,
  useSystemStatusForApiBaseQuery,
} from '../query-domains/systemRuntime';

/**
 * A re-check that found an engine is newer evidence than any status request
 * that began before it. A reply from such a request that arrives afterwards
 * must not take the engine's row back (Home would offer Install over an engine
 * the re-check just found). Real QueryClient, real request path, replies
 * released in the order the person would meet them.
 */
const API_BASE = 'http://station.test:3242';

const missing: ExternalEngineReadinessProjection = {
  engineId: 'codex',
  name: 'Codex',
  detected: false,
  ready: false,
  source: null,
  reason: 'missing_prerequisites',
};
const found: ExternalEngineReadinessProjection = {
  engineId: 'codex',
  name: 'Codex',
  detected: true,
  ready: false,
  source: 'path',
  reason: 'sign_in_required',
};
const other: ExternalEngineReadinessProjection = {
  engineId: 'claude-code',
  name: 'Claude Code',
  detected: false,
  ready: false,
  source: null,
  reason: 'missing_prerequisites',
};

function statusReply(engines: ExternalEngineReadinessProjection[]) {
  return new Response(
    JSON.stringify({
      ready: false,
      prerequisites: [],
      prerequisitesState: 'ready',
      externalEngines: engines,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function wrapperFor(client: QueryClient) {
  return function QueryWrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  };
}

/** A host whose status replies are held until the test releases each one. */
function heldHost() {
  const pending: Array<(response: Response) => void> = [];
  const fetchMock = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        pending.push(resolve);
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return {
    fetchMock,
    release: (index: number, response: Response) => pending[index](response),
  };
}

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const view = renderHook(
    () => {
      const status = useSystemStatusForApiBaseQuery(API_BASE);
      // Read while rendering, as a screen does, so the query reports changes.
      return {
        status,
        engines: status.data?.externalEngines,
        apply: useApplyEngineObservation(API_BASE),
      };
    },
    { wrapper: wrapperFor(client) },
  );
  return { client, view };
}

function cached(client: QueryClient) {
  return client.getQueryData<{ externalEngines?: unknown }>([
    'system-status',
    API_BASE,
  ])?.externalEngines;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('an engine a re-check observed and a status reply that is older', () => {
  test('a reply from a request that began before the observation does not take the engine back, and the other rows follow the reply', async () => {
    const host = heldHost();
    const { client, view } = mount();
    await waitFor(() => expect(host.fetchMock).toHaveBeenCalledTimes(1));

    // The re-check observes Codex while the earlier status request is open.
    act(() => view.result.current.apply([found]));
    host.release(0, statusReply([missing, other]));

    await waitFor(() =>
      expect(view.result.current.status.isSuccess).toBe(true),
    );
    expect(view.result.current.engines).toEqual([other, found]);
    client.clear();
  });

  test('the same reply after the cache already holds a status keeps the observation too', async () => {
    const host = heldHost();
    const { client, view } = mount();
    await waitFor(() => expect(host.fetchMock).toHaveBeenCalledTimes(1));
    host.release(0, statusReply([missing]));
    await waitFor(() =>
      expect(view.result.current.status.isSuccess).toBe(true),
    );

    // A poll begins, the re-check observes Codex, then the poll's reply lands.
    let refetch: Promise<unknown> = Promise.resolve();
    act(() => {
      refetch = view.result.current.status.refetch();
    });
    await waitFor(() => expect(host.fetchMock).toHaveBeenCalledTimes(2));
    act(() => view.result.current.apply([found]));
    await waitFor(() => expect(view.result.current.engines).toEqual([found]));
    host.release(1, statusReply([missing]));
    await act(async () => {
      await refetch;
    });

    // The reply has been applied to the cache; what a screen renders follows.
    expect(cached(client)).toEqual([found]);
    await waitFor(() => expect(view.result.current.engines).toEqual([found]));
    client.clear();
  });

  test('a request that began after the observation is the newer evidence and replaces it', async () => {
    const host = heldHost();
    const { client, view } = mount();
    await waitFor(() => expect(host.fetchMock).toHaveBeenCalledTimes(1));
    host.release(0, statusReply([missing]));
    await waitFor(() =>
      expect(view.result.current.status.isSuccess).toBe(true),
    );

    act(() => view.result.current.apply([found]));
    let refetch: Promise<unknown> = Promise.resolve();
    act(() => {
      refetch = view.result.current.status.refetch();
    });
    await waitFor(() => expect(host.fetchMock).toHaveBeenCalledTimes(2));
    host.release(1, statusReply([missing]));
    await act(async () => {
      await refetch;
    });

    expect(cached(client)).toEqual([missing]);
    await waitFor(() => expect(view.result.current.engines).toEqual([missing]));
    client.clear();
  });
});
