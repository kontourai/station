// @vitest-environment jsdom

/**
 * A failed provider save keeps what the Station actually said. The caller
 * decides whether anything could have been written from the observed status,
 * never from the words of a message: an answered refusal is a `StationHttpError`
 * with its status, and a request that got no answer stays the transport error
 * that `fetch` threw. These run the real mutation against a stubbed `fetch`.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', () => ({
  _getApiBase: vi.fn().mockResolvedValue('http://example.test'),
}));

import { StationHttpError } from '../client/api-error-message';
import { useSaveModelConnectionMutation } from '../query-domains/workspaceConnections';

const connection = {
  id: 'zai',
  kind: 'model',
  type: 'openai-compat',
  name: 'Z.AI',
  enabled: true,
  capabilities: ['llm'],
  config: { baseUrl: 'https://api.z.ai/v4', apiKey: 'placeholder-not-real' },
} as never;

async function saveFailure(): Promise<unknown> {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useSaveModelConnectionMutation(), {
    wrapper,
  });
  let failure: unknown;
  await act(async () => {
    failure = await result.current
      .mutateAsync({ connection, isNew: true })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
  });
  return failure;
}

function answer(status: number, body: unknown) {
  vi.mocked(fetch).mockResolvedValue({
    status,
    ok: false,
    headers: new Headers(),
    json: async () => body,
  } as unknown as Response);
}

describe('a failed provider save keeps what the Station said', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('an answered refusal carries its status and its sentence, and is still an Error', async () => {
    answer(409, {
      success: false,
      error: 'A provider with that name exists',
      code: 'connection_name_taken',
    });

    const failure = await saveFailure();

    expect(failure).toBeInstanceOf(Error);
    expect(failure).toBeInstanceOf(StationHttpError);
    expect((failure as StationHttpError).status).toBe(409);
    expect((failure as StationHttpError).code).toBe('connection_name_taken');
    expect((failure as Error).message).toBe('A provider with that name exists');
  });

  it('a refusal that mentions fetch is an answered 400, whatever the words say', async () => {
    answer(400, {
      success: false,
      error: 'fetch failed while validating provider settings',
    });

    const failure = await saveFailure();

    expect(failure).toBeInstanceOf(StationHttpError);
    expect((failure as StationHttpError).status).toBe(400);
  });

  it('keeps the route’s own word that it stored nothing, and only that word', async () => {
    answer(400, {
      success: false,
      error: 'Validation failed',
      persisted: false,
    });
    const refused = await saveFailure();
    expect((refused as StationHttpError).persisted).toBe(false);

    // A status alone, a truthy look-alike and the unknown-outcome answer are
    // none of them proof that nothing was written.
    answer(400, { success: false, error: 'Failed to reload connection' });
    expect(
      ((await saveFailure()) as StationHttpError).persisted,
    ).toBeUndefined();
    answer(400, { success: false, error: 'x', persisted: 'false' });
    expect(
      ((await saveFailure()) as StationHttpError).persisted,
    ).toBeUndefined();
    answer(500, {
      success: false,
      error: 'Station could not confirm whether this connection was saved.',
      code: 'connection_save_outcome_unknown',
    });
    const unknown = (await saveFailure()) as StationHttpError;
    expect(unknown.status).toBe(500);
    expect(unknown.persisted).toBeUndefined();
  });

  it('a gateway timeout answered in JSON keeps its 504', async () => {
    answer(504, { success: false, error: 'Gateway Timeout' });

    const failure = await saveFailure();

    expect(failure).toBeInstanceOf(StationHttpError);
    expect((failure as StationHttpError).status).toBe(504);
  });

  it('a reply that is not JSON is not an answered refusal', async () => {
    vi.mocked(fetch).mockResolvedValue({
      status: 502,
      ok: false,
      headers: new Headers(),
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
    } as unknown as Response);

    const failure = await saveFailure();

    expect(failure).toBeInstanceOf(SyntaxError);
    expect(failure).not.toBeInstanceOf(StationHttpError);
  });

  it('a connection reset stays the transport error, with no status', async () => {
    vi.mocked(fetch).mockRejectedValue(
      Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('read ECONNRESET'), {
          code: 'ECONNRESET',
        }),
      }),
    );

    const failure = await saveFailure();

    expect(failure).toBeInstanceOf(TypeError);
    expect(failure).not.toBeInstanceOf(StationHttpError);
  });
});
