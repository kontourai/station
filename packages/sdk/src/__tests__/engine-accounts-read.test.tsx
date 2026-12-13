/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { _setApiBase } from '../api';
import { setClientCredentialResolver } from '../client/http';
import {
  EngineAccountRequestError,
  useEngineAccountsQuery,
} from '../engine-accounts';

afterEach(() => {
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

const scope = { apiBase: 'http://station.test', authorityKey: 'test' };

function readWith(status: number, body: unknown) {
  _setApiBase(scope.apiBase);
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: { ...scope, isCurrent: () => true },
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json(body, { status })),
  );
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useEngineAccountsQuery('claude', scope, true), {
    wrapper,
  });
}

test.each([403, 401, 500])(
  'an account read answered %i keeps its HTTP status for the caller',
  async (status) => {
    const { result } = readWith(status, { success: false });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(EngineAccountRequestError);
    expect((result.current.error as EngineAccountRequestError).status).toBe(
      status,
    );
  },
);

test('a successful read still returns the accounts', async () => {
  const { result } = readWith(200, {
    success: true,
    data: {
      engine: 'claude',
      activeProfileRef: null,
      accounts: [
        {
          ref: null,
          label: 'Default account',
          authState: 'unknown',
          login: 'unavailable',
        },
      ],
    },
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.accounts[0]?.authState).toBe('unknown');
});
