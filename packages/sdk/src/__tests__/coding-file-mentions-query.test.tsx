// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { setClientCredentialResolver } from '../client/http';
import { useCodingFileMentionCandidatesQuery } from '../query-domains/chatRuntimeCoding';

afterEach(() => {
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

test('holds the previous answer while a new query loads and reuses a repeated query', async () => {
  const scope = {
    apiBase: 'https://station.test',
    authorityKey: 'owner',
    isCurrent: () => true,
  };
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
  }));
  const pending = new Map<string, (body: unknown) => void>();
  const fetch = vi.fn((url: string) => {
    const query = new URL(url).searchParams.get('query') ?? '';
    return new Promise<Response>((resolveFetch) => {
      pending.set(query, (body) =>
        resolveFetch(new Response(JSON.stringify(body))),
      );
    });
  });
  vi.stubGlobal('fetch', fetch);
  const answer = (path: string) => ({
    success: true,
    data: [{ name: path, path, type: 'file' }],
    scanTruncated: false,
  });
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  const location = { projectSlug: 'acme', workingDir: '/repo' };
  const view = renderHook(
    ({ query }: { query: string }) =>
      useCodingFileMentionCandidatesQuery(location, query, scope),
    { wrapper, initialProps: { query: 'a' } },
  );

  await waitFor(() => expect(pending.has('a')).toBe(true));
  pending.get('a')?.(answer('a.ts'));
  await waitFor(() =>
    expect(view.result.current.data?.entries[0]?.path).toBe('a.ts'),
  );

  view.rerender({ query: 'ab' });
  await waitFor(() => expect(pending.has('ab')).toBe(true));
  // The next lookup is in flight: the held answer is still there, marked.
  expect(view.result.current.data?.entries[0]?.path).toBe('a.ts');
  expect(view.result.current.isPlaceholderData).toBe(true);
  pending.get('ab')?.(answer('ab.ts'));
  await waitFor(() =>
    expect(view.result.current.data?.entries[0]?.path).toBe('ab.ts'),
  );
  expect(view.result.current.isPlaceholderData).toBe(false);

  // Backspacing to a query answered moments ago does not ask again.
  view.rerender({ query: 'a' });
  expect(view.result.current.data?.entries[0]?.path).toBe('a.ts');
  expect(view.result.current.isPlaceholderData).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(2);
  client.clear();
});
