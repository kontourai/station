// @vitest-environment jsdom

/**
 * Reading one provider by its id keeps the status the Station answered with. A
 * caller settling a delete whose outcome is unknown needs it: a 404 is the
 * Station saying this id is not held, a 200 says it is, and any other failure
 * says nothing either way. These run the real query against a stubbed `fetch`.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', () => ({
  _getApiBase: vi.fn().mockResolvedValue('http://example.test'),
}));

import { StationHttpError } from '../client/api-error-message';
import { useConnectionQuery } from '../query-domains/workspaceConnections';

function answer(status: number, body: unknown) {
  vi.mocked(fetch).mockResolvedValue({
    status,
    ok: status < 400,
    headers: new Headers(),
    json: async () => body,
  } as unknown as Response);
}

async function readOnce() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => useConnectionQuery('zai', { enabled: false, retry: false }),
    { wrapper },
  );
  let outcome!: Awaited<ReturnType<typeof result.current.refetch>>;
  await act(async () => {
    outcome = await result.current.refetch();
  });
  return outcome;
}

describe('reading a provider by its id keeps the answer’s status', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a provider that is held answers with its row', async () => {
    answer(200, { success: true, data: { id: 'zai' } });

    const outcome = await readOnce();

    expect(outcome.isError).toBe(false);
    expect(outcome.data).toEqual({ id: 'zai' });
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe(
      'http://example.test/api/connections/zai',
    );
  });

  it('a provider that is not held fails with a 404 StationHttpError', async () => {
    answer(404, { success: false, error: 'Connection not found' });

    const outcome = await readOnce();

    expect(outcome.isError).toBe(true);
    expect(outcome.error).toBeInstanceOf(StationHttpError);
    expect((outcome.error as StationHttpError).status).toBe(404);
    expect((outcome.error as Error).message).toBe('Connection not found');
  });

  it('keeps the message this hook threw before the error class changed, even for a structured validation envelope', async () => {
    answer(400, {
      success: false,
      error: 'Validation failed',
      details: {
        fieldErrors: { id: ['Required'] },
        formErrors: ['Read refused'],
      },
    });

    const outcome = await readOnce();

    expect(outcome.error).toBeInstanceOf(StationHttpError);
    expect((outcome.error as StationHttpError).status).toBe(400);
    expect((outcome.error as Error).message).toBe('Read refused Required');
  });

  it('any other failure carries its own status, which says nothing about the row', async () => {
    answer(503, { success: false, error: 'Unavailable' });

    const outcome = await readOnce();

    expect((outcome.error as StationHttpError).status).toBe(503);
  });
});
