// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../api', () => ({
  _getApiBase: async () => 'http://station.test',
}));
const authenticatedFetch = vi.hoisted(() => vi.fn());
vi.mock('../client/http', () => ({ authenticatedFetch }));

const { useConnectAndMaterializeEngineMutation } = await import(
  '../query-domains/agentAdmin'
);

function setup() {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const invalidated: string[] = [];
  const original = client.invalidateQueries.bind(client);
  client.invalidateQueries = ((filters?: { queryKey?: unknown[] }) => {
    invalidated.push(String(filters?.queryKey?.[0]));
    return original(filters as never);
  }) as typeof client.invalidateQueries;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return {
    invalidated,
    ...renderHook(() => useConnectAndMaterializeEngineMutation(), { wrapper }),
  };
}

// The route saves the connection before it probes the engine, so a failed
// probe leaves a saved record the catalogue must learn about without a reload.
const SAVED_KEYS = [
  'acp-unregistered-connections',
  'acp-connection-registry',
  'acp-connections',
  'agents',
  'system-status',
];

describe('connecting a detected engine refreshes what the catalogue reads', () => {
  beforeEach(() => authenticatedFetch.mockReset());

  test('a failed probe, which saved a connection and no Agent, refreshes the unregistered list and the registry', async () => {
    authenticatedFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            id: 'kiro',
            name: 'Kiro CLI',
            status: 'unavailable',
            lastError: { phase: 'spawn', message: 'spawn kiro ENOENT' },
          },
        }),
      ),
    );
    const { result, invalidated } = setup();
    await act(async () => {
      await result.current.mutateAsync('kiro').catch(() => undefined);
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    for (const key of SAVED_KEYS) expect(invalidated).toContain(key);
  });

  test('a success refreshes the same reads', async () => {
    authenticatedFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          agent: { data: { slug: 'kiro', name: 'Kiro CLI' }, created: true },
        }),
      ),
    );
    const { result, invalidated } = setup();
    await act(async () => {
      await result.current.mutateAsync('kiro');
    });
    for (const key of SAVED_KEYS) expect(invalidated).toContain(key);
  });
});
