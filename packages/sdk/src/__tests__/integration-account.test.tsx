/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { _setApiBase } from '../api';
import { createConnectedAppResource } from '../client';
import {
  StationRequestAuthorityError,
  StationRequestTimeoutError,
  setClientCredentialResolver,
  setClientRawEgressPolicyResolver,
} from '../client/http';
import {
  useDisconnectIntegrationAccountMutation,
  useDiscoverIntegrationEventsMutation,
  useFinishIntegrationOAuthMutation,
  useIntegrationAccountQuery,
  usePollIntegrationEventsMutation,
  useStartIntegrationOAuthMutation,
  useStreamIntegrationEventsMutation,
} from '../query-domains/catalog';

afterEach(() => {
  setClientCredentialResolver(undefined);
  setClientRawEgressPolicyResolver(undefined);
  vi.unstubAllGlobals();
});

test('remote sign-in keeps project scope and removes callback variables after its observer leaves', async () => {
  _setApiBase('http://station.test');
  const fetch = vi.fn().mockImplementation(async (url: string) =>
    Response.json({
      success: true,
      data: url.includes('/account')
        ? { connectedAs: 'you-in-project' }
        : { authorizationUrl: 'https://signin.example.test/authorize' },
    }),
  );
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    () => ({
      account: useIntegrationAccountQuery('reports', 'my project'),
      start: useStartIntegrationOAuthMutation(),
      finish: useFinishIntegrationOAuthMutation(),
    }),
    { wrapper },
  );
  await waitFor(() =>
    expect(hook.result.current.account.data?.connectedAs).toBe(
      'you-in-project',
    ),
  );
  await act(async () => {
    await hook.result.current.start.mutateAsync({
      id: 'reports',
      projectSlug: 'my project',
    });
    await hook.result.current.finish.mutateAsync({
      id: 'reports',
      projectSlug: 'my project',
      callbackUrl: 'http://localhost/callback?code=private-code',
    });
  });
  expect(
    fetch.mock.calls.some(([url]) =>
      url.endsWith('/reports/account?projectSlug=my%20project'),
    ),
  ).toBe(true);
  const authorize = fetch.mock.calls.find(([url]) =>
    url.endsWith('/reports/oauth/authorize'),
  );
  expect(JSON.parse(authorize?.[1].body)).toEqual({
    mode: 'remote',
    projectSlug: 'my project',
  });
  const callback = fetch.mock.calls.find(([url]) =>
    url.endsWith('/reports/oauth/callback'),
  );
  expect(JSON.parse(callback?.[1].body)).toEqual({
    projectSlug: 'my project',
    callbackUrl: 'http://localhost/callback?code=private-code',
  });
  hook.unmount();
  await waitFor(() =>
    expect(
      client
        .getMutationCache()
        .getAll()
        .some((mutation) =>
          JSON.stringify(mutation.state.variables).includes('private-code'),
        ),
    ).toBe(false),
  );
  client.clear();
});

test('a retained account action cannot dispatch under a different authority at the same Station', async () => {
  const captured = { apiBase: 'http://station.test', authorityKey: 'alice' };
  let active = captured;
  _setApiBase(captured.apiBase);
  setClientCredentialResolver(() => ({
    origin: active.apiBase,
    requestAuthority: { ...active, isCurrent: () => true },
  }));
  const fetch = vi
    .fn()
    .mockResolvedValue(Response.json({ success: true, data: {} }));
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    () => ({
      start: useStartIntegrationOAuthMutation(),
      finish: useFinishIntegrationOAuthMutation(),
      disconnect: useDisconnectIntegrationAccountMutation(),
    }),
    { wrapper },
  );
  active = { ...captured, authorityKey: 'bob' };
  await act(async () => {
    const input = { id: 'reports', requestScope: captured };
    await expect(
      hook.result.current.start.mutateAsync(input),
    ).rejects.toThrow();
    await expect(
      hook.result.current.finish.mutateAsync({
        ...input,
        callbackUrl: 'http://localhost/?code=alice',
      }),
    ).rejects.toThrow();
    await expect(
      hook.result.current.disconnect.mutateAsync(input),
    ).rejects.toThrow();
  });
  expect(fetch).not.toHaveBeenCalled();
  hook.unmount();
  client.clear();
});

test('integration event actions keep their Station scope and skip a cancelled stream', async () => {
  const requestScope = {
    apiBase: 'https://home.example',
    authorityKey: 'alice',
  };
  let active = requestScope;
  setClientCredentialResolver(() => ({
    origin: requestScope.apiBase,
    requestAuthority: { ...active, isCurrent: () => true },
  }));
  const catalog = { supported: true, events: [] };
  const page = { ...catalog, cursor: 'next', hasMore: false, truncated: false };
  const ended = { type: 'ended', reason: 'complete' };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ success: true, data: catalog }))
    .mockResolvedValueOnce(Response.json({ success: true, data: page }))
    .mockResolvedValueOnce(
      new Response(`data: ${JSON.stringify(ended)}\n\n`, {
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    );
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient();
  const hook = renderHook(
    () => ({
      discover: useDiscoverIntegrationEventsMutation(),
      poll: usePollIntegrationEventsMutation(),
      stream: useStreamIntegrationEventsMutation(),
    }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  const source = { id: 'reports', requestScope };
  const input = { name: 'change', cursor: null };
  const receive = vi.fn();
  const controller = new AbortController();
  const stream = { ...source, input, receive, signal: controller.signal };
  try {
    await act(async () => {
      await expect(
        hook.result.current.discover.mutateAsync(source),
      ).resolves.toEqual(catalog);
      await expect(
        hook.result.current.poll.mutateAsync({ ...source, input }),
      ).resolves.toEqual(page);
      await hook.result.current.stream.mutateAsync(stream);
      controller.abort();
      await expect(
        hook.result.current.stream.mutateAsync(stream),
      ).rejects.toMatchObject({ name: 'AbortError' });
      active = { ...requestScope, authorityKey: 'bob' };
      await expect(
        hook.result.current.poll.mutateAsync({ ...source, input }),
      ).rejects.toBeInstanceOf(StationRequestAuthorityError);
    });
    expect(receive).toHaveBeenCalledExactlyOnceWith(ended);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(
      ['discover', 'poll', 'stream'].map(
        (action) =>
          `${requestScope.apiBase}/integrations/reports/events/${action}`,
      ),
    );
  } finally {
    hook.unmount();
    client.clear();
  }
});

function connectedReport(isCurrent = () => true) {
  const apiBase = 'https://home.example';
  setClientRawEgressPolicyResolver(() => ({
    apiBase,
    connectionId: 'home',
    activationEpoch: '1',
    kind: 'direct',
    isCurrent,
  }));
  return createConnectedAppResource({
    id: 'reports',
    displayName: 'Reports',
    endpoint: 'https://example.org/mcp',
    uri: 'https://example.org/report',
  });
}

test('a connected pane distinguishes a disabled preview, an older host and a stalled 404 body', async () => {
  const source = connectedReport();
  const deadline = new AbortController();
  const timeout = vi
    .spyOn(AbortSignal, 'timeout')
    .mockReturnValue(deadline.signal);
  const partial = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"code":'));
      },
    }),
    { status: 404 },
  );
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ code: 'feature_preview_disabled' }, { status: 404 }),
      )
      .mockResolvedValueOnce(new Response('Not found', { status: 404 }))
      .mockResolvedValueOnce(partial),
  );
  try {
    await expect(source.status()).resolves.toEqual({ state: 'preview-off' });
    await expect(source.status()).resolves.toEqual({ state: 'unsupported' });
    const pending = source.read();
    await waitFor(() => expect(partial.bodyUsed).toBe(true));
    deadline.abort(new DOMException('Timed out', 'TimeoutError'));
    await expect(pending).rejects.toBeInstanceOf(StationRequestTimeoutError);
  } finally {
    timeout.mockRestore();
  }
});

test('a connected pane creates a personal source once, and discards a resource if the Station changes during delivery', async () => {
  let active = true;
  const source = connectedReport(() => active);
  let state = 'unconfigured';
  const bodies: unknown[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url.endsWith('/integrations')) {
      bodies.push(body);
      state = 'disabled';
    }
    if (url.endsWith('/enabled')) state = 'sign-in';
    if (url.endsWith('/oauth/authorize'))
      return Response.json({
        success: true,
        data: { authorizationUrl: 'https://login.example/allow' },
      });
    if (url.endsWith('/oauth/callback')) state = 'connected';
    if (body.action === 'read') active = false;
    return Response.json({
      success: true,
      data: active ? { state } : { state: 'ready', text: 'private' },
    });
  });
  vi.stubGlobal('fetch', fetch);
  expect(await source.connect()).toMatchObject({ state: 'authorize' });
  expect(await source.finish('http://localhost/complete')).toEqual({
    state: 'connected',
  });
  expect(await source.connect()).toEqual({ state: 'connected' });
  expect(bodies).toEqual([
    expect.objectContaining({
      credentialOwnership: { owner: 'principal' },
      appResourceUri: 'https://example.org/report',
    }),
  ]);
  await expect(source.read()).rejects.toThrow(/Station changed/);
  const count = fetch.mock.calls.length;
  await expect(source.disconnect()).rejects.toThrow(/Station changed/);
  expect(fetch).toHaveBeenCalledTimes(count);
});
