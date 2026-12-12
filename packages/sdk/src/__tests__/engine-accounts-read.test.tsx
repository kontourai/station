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
  useEngineAccountUsageQuery,
} from '../engine-accounts';

afterEach(() => {
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

const scope = { apiBase: 'http://station.test', authorityKey: 'test' };

const useAccounts = () => useEngineAccountsQuery('claude', scope, true);

function readWith<T>(status: number, body: unknown, useRead: () => T) {
  _setApiBase(scope.apiBase);
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: { ...scope, isCurrent: () => true },
  }));
  const fetch = vi.fn().mockResolvedValue(Response.json(body, { status }));
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { ...renderHook(useRead, { wrapper }), fetch };
}

test.each([403, 401, 500])(
  'an account read answered %i keeps its HTTP status for the caller',
  async (status) => {
    const { result } = readWith(status, { success: false }, useAccounts);
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(EngineAccountRequestError);
    expect((result.current.error as EngineAccountRequestError).status).toBe(
      status,
    );
  },
);

test('a successful read still returns the accounts', async () => {
  const { result } = readWith(
    200,
    {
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
    },
    useAccounts,
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.accounts[0]?.authState).toBe('unknown');
});

test('the account usage query opts in and decodes an account-wide window', async () => {
  const window = {
    id: 'seven-day',
    label: 'Weekly',
    usedPercent: 38,
    scope: 'account',
  };
  const { result, fetch } = readWith(
    200,
    {
      success: true,
      data: {
        status: 'ok',
        fetchedAt: '2026-12-11T00:00:00Z',
        exhausted: false,
        windows: [window],
      },
    },
    () => useEngineAccountUsageQuery('claude', 'profile-a', scope, true),
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(fetch).toHaveBeenCalledWith(
    'http://station.test/api/connections/agent/claude/account-usage?profileRef=profile-a&fields=window-scope',
    expect.anything(),
  );
  expect(result.current.data).toMatchObject({ windows: [window] });
});
