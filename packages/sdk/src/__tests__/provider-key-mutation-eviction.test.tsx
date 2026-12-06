// @vitest-environment jsdom

/**
 * A provider's API key rides in the variables of the check and save mutations.
 * React Query keeps a settled mutation's variables until it is garbage
 * collected, so a key would outlive its request unless the mutation is evicted
 * the moment it settles and loses its observer. These run the real mutation
 * cache.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', () => ({
  _getApiBase: vi.fn().mockResolvedValue('http://example.test'),
}));

import {
  useCheckModelConnectionMutation,
  useSaveModelConnectionMutation,
} from '../query-domains/workspaceConnections';

const KEY = 'placeholder-key-not-real';
const connection = {
  id: 'zai',
  kind: 'model',
  type: 'openai-compat',
  name: 'Z.AI',
  enabled: true,
  capabilities: ['llm'],
  config: { baseUrl: 'https://api.z.ai/v4', apiKey: KEY },
} as never;

function setup() {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

/** Every mutation the cache still holds, with what it kept of its variables. */
function heldVariables(client: QueryClient): string {
  return JSON.stringify(
    client
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state.variables),
  );
}

describe('a provider key does not outlive its mutation', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a settled check leaves nothing of the key in the mutation cache', async () => {
    vi.mocked(fetch).mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => ({
        success: true,
        data: { status: 'failed', models: [], testMessage: 'not-sent' },
      }),
    } as Response);
    const { client, wrapper } = setup();
    const { result, unmount } = renderHook(
      () => useCheckModelConnectionMutation(),
      {
        wrapper,
      },
    );

    await act(async () => {
      await result.current.mutateAsync({ connection });
    });
    // While the page holds the mutation it can still read its answer.
    expect(heldVariables(client)).toContain(KEY);
    result.current.reset();
    unmount();

    await waitFor(() => expect(heldVariables(client)).not.toContain(KEY));
  });

  it('a check that failed to run leaves nothing of the key either', async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'));
    const { client, wrapper } = setup();
    const { result, unmount } = renderHook(
      () => useCheckModelConnectionMutation(),
      {
        wrapper,
      },
    );

    await act(async () => {
      await result.current.mutateAsync({ connection }).catch(() => undefined);
    });
    result.current.reset();
    unmount();

    await waitFor(() => expect(heldVariables(client)).not.toContain(KEY));
  });

  it('a settled save leaves nothing of the key in the mutation cache', async () => {
    vi.mocked(fetch).mockResolvedValue({
      status: 201,
      ok: true,
      json: async () => ({ success: true, data: { id: 'zai' } }),
    } as Response);
    const { client, wrapper } = setup();
    const { result, unmount } = renderHook(
      () => useSaveModelConnectionMutation(),
      {
        wrapper,
      },
    );

    await act(async () => {
      await result.current.mutateAsync({ connection, isNew: true });
    });
    result.current.reset();
    unmount();

    await waitFor(() => expect(heldVariables(client)).not.toContain(KEY));
  });
});
