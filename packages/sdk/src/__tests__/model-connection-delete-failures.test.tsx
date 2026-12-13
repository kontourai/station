// @vitest-environment jsdom

/**
 * A failed provider delete keeps what the Station said. A delete the Station
 * refused before it removed anything says so (`persisted: false`) and leaves
 * the lists alone; any other failure may have followed the delete, so the lists
 * are refreshed and the caller reads them before saying the provider is still
 * there. These run the real mutation against a stubbed `fetch`.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', () => ({
  _getApiBase: vi.fn().mockResolvedValue('http://example.test'),
}));

import { StationHttpError } from '../client/api-error-message';
import { useDeleteModelConnectionMutation } from '../query-domains/workspaceConnections';

function answer(status: number, body: unknown) {
  vi.mocked(fetch).mockResolvedValue({
    status,
    ok: false,
    headers: new Headers(),
    json: async () => body,
  } as unknown as Response);
}

async function deleteFailure() {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const invalidated = vi.spyOn(client, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useDeleteModelConnectionMutation(), {
    wrapper,
  });
  let failure: unknown;
  await act(async () => {
    failure = await result.current.mutateAsync('zai').then(
      () => undefined,
      (error: unknown) => error,
    );
  });
  return { failure, invalidated };
}

describe('a failed provider delete keeps what the Station said', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a delete the Station refused carries its word that nothing was deleted and leaves the lists alone', async () => {
    answer(400, {
      success: false,
      error: "Connection 'zai' not found",
      persisted: false,
    });

    const { failure, invalidated } = await deleteFailure();

    expect(failure).toBeInstanceOf(StationHttpError);
    expect((failure as StationHttpError).persisted).toBe(false);
    expect((failure as Error).message).toBe("Connection 'zai' not found");
    expect(invalidated).not.toHaveBeenCalled();
  });

  it('a failure after the delete began is a 500 with its code, no refusal marker, and refreshes the lists', async () => {
    answer(500, {
      success: false,
      error: 'Station could not confirm whether this connection was deleted.',
      code: 'connection_delete_outcome_unknown',
    });

    const { failure, invalidated } = await deleteFailure();

    expect(failure).toBeInstanceOf(StationHttpError);
    expect((failure as StationHttpError).status).toBe(500);
    expect((failure as StationHttpError).code).toBe(
      'connection_delete_outcome_unknown',
    );
    expect((failure as StationHttpError).persisted).toBeUndefined();
    expect(invalidated).toHaveBeenCalledWith({
      queryKey: ['connections', 'models'],
    });
  });
});
