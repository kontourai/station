// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { StationHttpError } from '../client/api-error-message';
import { setClientCredentialResolver } from '../client/http';
import { useApplyCredentialProfileMutation } from '../query-domains/workspaceCredentialRecovery';

const scope = { apiBase: 'https://station.test', authorityKey: 'epoch-a' };

beforeEach(() => {
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: { ...scope, isCurrent: () => true },
  }));
});
afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

async function refusal(body: unknown, status: number) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        }),
    ),
  );
  const client = new QueryClient();
  const { result } = renderHook(
    () => useApplyCredentialProfileMutation({ requestScope: scope }),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  const error = await result.current
    .mutateAsync({ id: 'codex', ref: 'gone', confirmed: true })
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(StationHttpError);
  return error as StationHttpError;
}

test('a refused account switch keeps what the Station said about storing it', async () => {
  expect(
    await refusal(
      { success: false, error: 'This account is gone.', persisted: false },
      404,
    ),
  ).toMatchObject({
    status: 404,
    message: 'This account is gone.',
    persisted: false,
  });
});

test('one that was undone does not claim that nothing was stored', async () => {
  const error = await refusal(
    { success: false, error: 'It changed.', data: { outcome: 'rolled_back' } },
    409,
  );
  expect(error.status).toBe(409);
  expect(error.persisted).toBeUndefined();
});
