// @vitest-environment jsdom

/**
 * A connections response whose body never finishes is bounded by the request
 * deadline on the three body reads `body-read-deadline.scan.test.ts` holds to
 * the guard: reading an agent connection, saving one, and checking a provider.
 * Each must fail with `StationRequestTimeoutError`; none may turn the stall into
 * an absence, a plain refusal, or "this Station needs updating". These run the
 * real hooks through the real `authenticatedFetch` against a stubbed `fetch`.
 */

import {
  QueryClient,
  QueryClientProvider,
  type QueryClient as Client,
} from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', () => ({
  _getApiBase: vi.fn().mockResolvedValue('http://example.test'),
}));

import { setClientRequestTimeout } from '../client/http';
import { StationRequestTimeoutError } from '../client/request-deadline';
import {
  ConnectionCheckUnsupportedError,
  useAgentConnectionQuery,
  useCheckModelConnectionMutation,
  useSaveAgentConnectionMutation,
} from '../query-domains/workspaceConnections';

/** Headers arrive at once; the body then delivers its first byte never. */
function neverEndingBody(status = 200) {
  vi.mocked(fetch).mockImplementation(
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull: () => new Promise<void>(() => {}),
        }),
        { status, headers: { 'content-type': 'application/json' } },
      ),
  );
}

function wrapperFor(client: Client) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe('connections body reads and a body that never finishes', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    setClientRequestTimeout(30);
  });
  afterEach(() => {
    setClientRequestTimeout(null);
    vi.unstubAllGlobals();
  });

  it('reading an agent connection fails with the deadline, not an absence', async () => {
    neverEndingBody();
    const client = new QueryClient();
    const { result } = renderHook(
      () =>
        useAgentConnectionQuery('codex' as never, {
          enabled: false,
          retry: false,
        }),
      { wrapper: wrapperFor(client) },
    );
    let outcome!: Awaited<ReturnType<typeof result.current.refetch>>;
    await act(async () => {
      outcome = await result.current.refetch();
    });
    expect(outcome.isError).toBe(true);
    expect(outcome.error).toBeInstanceOf(StationRequestTimeoutError);
  });

  it('saving an agent connection fails with the deadline, not a refusal', async () => {
    neverEndingBody();
    const client = new QueryClient();
    const { result } = renderHook(() => useSaveAgentConnectionMutation(), {
      wrapper: wrapperFor(client),
    });
    await act(async () => {
      await expect(
        result.current.mutateAsync({ connection: { id: 'codex' } } as never),
      ).rejects.toBeInstanceOf(StationRequestTimeoutError);
    });
  });

  it('checking a provider fails with the deadline, not as an unsupported Station', async () => {
    neverEndingBody();
    const client = new QueryClient();
    const { result } = renderHook(() => useCheckModelConnectionMutation(), {
      wrapper: wrapperFor(client),
    });
    await act(async () => {
      const failure = await result.current
        .mutateAsync({ connection: { id: 'zai' } as never })
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(StationRequestTimeoutError);
      expect(failure).not.toBeInstanceOf(ConnectionCheckUnsupportedError);
    });
  });

  it('a body that is not JSON still reads as an unsupported check', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response('<html>nope</html>', { status: 200 }),
    );
    const client = new QueryClient();
    const { result } = renderHook(() => useCheckModelConnectionMutation(), {
      wrapper: wrapperFor(client),
    });
    await act(async () => {
      await expect(
        result.current.mutateAsync({ connection: { id: 'zai' } as never }),
      ).rejects.toBeInstanceOf(ConnectionCheckUnsupportedError);
    });
  });
});
