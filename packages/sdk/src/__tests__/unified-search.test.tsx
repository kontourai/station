// @vitest-environment jsdom
import { UNIFIED_SEARCH_V1 } from '@kontourai/station-contracts/unified-search';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setClientCredentialResolver } from '../client/http';
import {
  readSearchMessage,
  resolveSearchOpen,
  searchStation,
} from '../client/index';
import { unifiedSearchQueries, useUnifiedSearchQuery } from '../unified-search';

vi.mock('../api', () => ({
  _getApiBase: vi.fn().mockResolvedValue('http://ambient.test'),
}));
afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});
const scopeA = { apiBase: 'https://station.test', authorityKey: 'epoch-a' };
const scopeB = { ...scopeA, authorityKey: 'epoch-b' };
const options = { requestScope: scopeA };
beforeEach(() => {
  setClientCredentialResolver(() => ({
    origin: scopeA.apiBase,
    requestAuthority: { ...scopeA, isCurrent: () => true },
  }));
});
const request = { version: UNIFIED_SEARCH_V1, query: 'cobalt' };
test.each([
  { status: 400, code: 'project_not_found', kind: 'project-not-found' },
  { status: 400, code: undefined, kind: 'unavailable' },
  { status: 404, code: 'project_not_found', kind: 'unsupported' },
  { status: 405, code: undefined, kind: 'unsupported' },
])(
  'search maps HTTP $status and $code to $kind',
  async ({ status, code, kind }) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          { success: false, error: 'Transport detail', code },
          { status },
        ),
      ),
    );
    await expect(
      searchStation(scopeA.apiBase, request, options),
    ).rejects.toMatchObject({ kind, status });
  },
);

test('search refuses an over-limit streamed error before interpreting its code', async () => {
  const cancel = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.enqueue(new Uint8Array(128 * 1024));
            },
            cancel,
          }),
          { status: 400 },
        ),
    ),
  );
  await expect(
    searchStation(scopeA.apiBase, request, options),
  ).rejects.toMatchObject({ kind: 'unavailable', status: 400 });
  expect(cancel).toHaveBeenCalledOnce();
});

test('exact message page uses mandatory captured scope and rejects substituted identities or malformed pages', async () => {
  const input = { sessionId: 'historical', matchedEventId: 'exact' };
  const validPage = {
    sessionId: 'historical',
    matchedEventId: 'exact',
    role: 'user',
    text: 'canonical text',
    contentRevision: 'a'.repeat(64),
    offset: 0,
  };
  const fetch = vi.fn().mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: { state: 'available', page: validPage },
        }),
      ),
  );
  vi.stubGlobal('fetch', fetch);
  await expect(
    readSearchMessage(scopeA.apiBase, input, options),
  ).resolves.toMatchObject({ page: validPage });
  expect(String(fetch.mock.calls[0][0])).toBe(
    'https://station.test/api/search/read-message',
  );
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(input);
  for (const override of [
    { sessionId: 'child' },
    { matchedEventId: 'another-event' },
    { text: 'x'.repeat(4097) },
    { unexpected: 'field' },
    { contentRevision: 'bad' },
  ]) {
    fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: { state: 'available', page: { ...validPage, ...override } },
        }),
      ),
    );
    await expect(
      readSearchMessage(scopeA.apiBase, input, options),
    ).rejects.toThrow('Unified search unavailable');
  }
  await expect(
    readSearchMessage(scopeA.apiBase, input, {} as never),
  ).rejects.toThrow('Unified search unavailable');
});
function response(title = 'cobalt') {
  return new Response(
    JSON.stringify({
      success: true,
      data: {
        version: UNIFIED_SEARCH_V1,
        state: 'complete',
        results: [
          {
            version: UNIFIED_SEARCH_V1,
            key: title,
            providerId: 'station.tasks',
            owner: { kind: 'station', stationId: 'environment-a' },
            id: 'task',
            kind: 'task',
            scope: { projectId: 'project', taskId: 'task' },
            title,
            matchedFields: ['title'],
            currentness: {
              state: 'current',
              observedAt: '2026-09-04T00:00:00Z',
            },
            relevance: 1,
            openIntent: { kind: 'task', taskId: 'task', projectId: 'project' },
          },
        ],
        sources: [
          {
            providerId: 'station.tasks',
            owner: { kind: 'station', stationId: 'environment-a' },
            state: 'available',
          },
        ],
      },
    }),
  );
}
function harness() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
  return { client, wrapper };
}
test.each([undefined, { requestScope: scopeA, enabled: false }])(
  'absent scope or explicit disabled intent suppresses search transport (%j)',
  async (config) => {
    const { client, wrapper } = harness();
    const fetch = vi.fn().mockResolvedValue(response());
    vi.stubGlobal('fetch', fetch);
    const hook = renderHook(() => useUnifiedSearchQuery(request, config), {
      wrapper,
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(hook.result.current.data).toBeUndefined();
    hook.unmount();
    client.clear();
  },
);
test('authority replacement during the lazy client boundary rejects before transport', async () => {
  let active = scopeA;
  setClientCredentialResolver(() => {
    const captured = active;
    return {
      origin: captured.apiBase,
      requestAuthority: { ...captured, isCurrent: () => active === captured },
    };
  });
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const { client, wrapper } = harness();
  const hook = renderHook(
    () => useUnifiedSearchQuery(request, { requestScope: scopeA }),
    { wrapper },
  );
  active = scopeB;
  await waitFor(() => expect(hook.result.current.error).not.toBeNull());
  expect(fetch).not.toHaveBeenCalled();
  expect(hook.result.current.data).toBeUndefined();
  hook.unmount();
  client.clear();
});
test('cancellation during the lazy client boundary prevents dispatch', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const { client, wrapper } = harness();
  const hook = renderHook(
    () => useUnifiedSearchQuery(request, { requestScope: scopeA }),
    { wrapper },
  );
  expect(hook.result.current.isFetching).toBe(true);
  await act(async () => {
    await client.cancelQueries({
      queryKey: unifiedSearchQueries.search(request, scopeA).queryKey,
      exact: true,
    });
  });
  expect(fetch).not.toHaveBeenCalled();
  expect(hook.result.current.data).toBeUndefined();
  hook.unmount();
  client.clear();
});
test('same-origin authority replacement cannot publish an old delayed response or cached snippet', async () => {
  let active = scopeA;
  setClientCredentialResolver(() => {
    const captured = active;
    return {
      origin: captured.apiBase,
      requestAuthority: { ...captured, isCurrent: () => active === captured },
    };
  });
  let release!: (response: Response) => void;
  const fetch = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    )
    .mockResolvedValueOnce(response('new authority'));
  vi.stubGlobal('fetch', fetch);
  const { client, wrapper } = harness();
  const hook = renderHook(
    ({ scope }) =>
      useUnifiedSearchQuery(request, {
        requestScope: scope,
        keepPreviousData: true,
      }),
    { wrapper, initialProps: { scope: scopeA } },
  );
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  active = scopeB;
  hook.rerender({ scope: scopeB });
  await waitFor(() =>
    expect(hook.result.current.data?.results[0].title).toBe('new authority'),
  );
  await act(async () => {
    release(response('old protected snippet'));
  });
  expect(hook.result.current.data?.results[0].title).toBe('new authority');
  expect(
    client.getQueryData(unifiedSearchQueries.search(request, scopeA).queryKey),
  ).toBeUndefined();
  expect(unifiedSearchQueries.search(request, scopeA).queryKey).not.toEqual(
    unifiedSearchQueries.search(request, {
      ...scopeA,
      apiBase: 'https://other.test',
    }).queryKey,
  );
  hook.unmount();
  client.clear();
});
test('old servers are explicitly unsupported and do not become an empty result', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response('not found', { status: 404 })),
  );
  await expect(
    searchStation(scopeA.apiBase, request, options),
  ).rejects.toMatchObject({
    kind: 'unsupported',
    status: 404,
  });
});
test('a denied refetch hides previously cached protected snippets', async () => {
  setClientCredentialResolver(() => ({
    origin: scopeA.apiBase,
    requestAuthority: { ...scopeA, isCurrent: () => true },
  }));
  let deny!: (response: Response) => void;
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(response('protected'))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deny = resolve;
        }),
    );
  vi.stubGlobal('fetch', fetch);
  const { client, wrapper } = harness();
  const hook = renderHook(
    () => useUnifiedSearchQuery(request, { requestScope: scopeA }),
    { wrapper },
  );
  await waitFor(() =>
    expect(hook.result.current.data?.results[0].title).toBe('protected'),
  );
  act(() => {
    void hook.result.current.refetch();
  });
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(hook.result.current.data).toBeUndefined());
  await act(async () => {
    deny(new Response('{}', { status: 403 }));
  });
  await waitFor(() =>
    expect(hook.result.current.error).toMatchObject({ status: 403 }),
  );
  expect(hook.result.current.data).toBeUndefined();
  expect(
    client.getQueryData(unifiedSearchQueries.search(request, scopeA).queryKey),
  ).toBeUndefined();
  expect(hook.result.current.error).toMatchObject({ status: 403 });
  hook.unmount();
  client.clear();
});
test('malformed typed search hits cannot enter the SDK query cache', async () => {
  const malformed = (await response().json()) as any;
  malformed.data.results[0].openIntent = {
    kind: 'session-message',
    sessionId: 'session',
  };
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(JSON.stringify(malformed))),
  );
  await expect(
    searchStation(scopeA.apiBase, request, options),
  ).rejects.toMatchObject({
    kind: 'unavailable',
  });
});
test('search asks for the linked pull request forge and accepts it only as text (#4834)', async () => {
  const withProvider = (await response().json()) as any;
  withProvider.data.results[0].provider = 'gitlab';
  const fetch = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify(withProvider)));
  vi.stubGlobal('fetch', fetch);
  const accepted = await searchStation(scopeA.apiBase, request, options);
  expect(String(fetch.mock.calls[0]![0])).toBe(
    `${scopeA.apiBase}/api/search?include=provider`,
  );
  expect(accepted.results[0]?.provider).toBe('gitlab');

  withProvider.data.results[0].provider = 7;
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(JSON.stringify(withProvider))),
  );
  await expect(
    searchStation(scopeA.apiBase, request, options),
  ).rejects.toMatchObject({ kind: 'unavailable' });
});
test('a row field this client does not know is dropped, not refused (#4834)', async () => {
  const newer = (await response().json()) as any;
  const plain = structuredClone(newer.data.results[0]);
  newer.data.results[0].laterField = { anything: true };
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(JSON.stringify(newer))),
  );
  const accepted = await searchStation(scopeA.apiBase, request, options);
  expect(accepted.results[0]).toEqual(plain);
  expect('laterField' in accepted.results[0]!).toBe(false);
});
test('read-only SDK sends exact resolve locator and refuses malformed success', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            state: 'resolved',
            target: {
              kind: 'session-message',
              sessionId: 's',
              matchedEventId: 'e',
              navigationMessageId: 'anchor',
            },
          },
        }),
      ),
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: { state: 'resolved', target: null },
        }),
      ),
    );
  vi.stubGlobal('fetch', fetch);
  expect(
    await resolveSearchOpen(
      scopeA.apiBase,
      {
        kind: 'session-message',
        sessionId: 's',
        matchedEventId: 'e',
      },
      options,
    ),
  ).toMatchObject({ target: { matchedEventId: 'e' } });
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
    kind: 'session-message',
    sessionId: 's',
    matchedEventId: 'e',
  });
  await expect(
    resolveSearchOpen(
      scopeA.apiBase,
      { kind: 'session', sessionId: 's' },
      options,
    ),
  ).rejects.toMatchObject({ kind: 'unavailable' });
});
test('direct clients reject absent, invalid or wrong-base scopes before transport', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const invalid of [
    undefined,
    {},
    { requestScope: { apiBase: scopeA.apiBase, authorityKey: '' } },
    { requestScope: { ...scopeA, apiBase: 'https://other.test' } },
  ]) {
    await expect(
      searchStation(scopeA.apiBase, request, invalid as any),
    ).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(
      resolveSearchOpen(
        scopeA.apiBase,
        { kind: 'session', sessionId: 's' },
        invalid as any,
      ),
    ).rejects.toMatchObject({ kind: 'unavailable' });
  }
  expect(fetch).not.toHaveBeenCalled();
});
test.each(['cancel', 'remove'] as const)(
  'a late rejected %s request cannot clear a newer same-key success',
  async (mode) => {
    let rejectOld!: (reason: Error) => void;
    const fetch = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectOld = reject;
          }),
      )
      .mockResolvedValueOnce(response('newer same-key result'));
    vi.stubGlobal('fetch', fetch);
    const { client, wrapper } = harness();
    const hook = renderHook(
      () => useUnifiedSearchQuery(request, { requestScope: scopeA }),
      { wrapper },
    );
    const queryKey = unifiedSearchQueries.search(request, scopeA).queryKey;
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await act(async () => {
      await client.cancelQueries({ queryKey, exact: true });
    });
    if (mode === 'remove')
      act(() => {
        client.removeQueries({ queryKey, exact: true });
      });
    await act(async () => {
      await hook.result.current.refetch();
    });
    await waitFor(() =>
      expect(hook.result.current.data?.results[0].title).toBe(
        'newer same-key result',
      ),
    );
    await act(async () => {
      rejectOld(new Error('late old transport failure'));
    });
    await waitFor(() =>
      expect(client.getQueryData<any>(queryKey)?.results[0].title).toBe(
        'newer same-key result',
      ),
    );
    expect(hook.result.current.data?.results[0].title).toBe(
      'newer same-key result',
    );
    hook.unmount();
    client.clear();
  },
);
