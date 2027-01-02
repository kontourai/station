// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { _setApiBase } from '../api-core';
import { useInitFlowMutation } from '../query-domains/flowRuns';
import {
  useInitReadinessMutation,
  useReadinessQuery,
  useRefreshReadinessMutation,
} from '../query-domains/veritasReadiness';

afterEach(() => {
  _setApiBase('');
  vi.unstubAllGlobals();
});

test('a refused setup keeps the status and leaves both Project queries intact', async () => {
  _setApiBase('http://station.test');
  const client = new QueryClient();
  const flow = ['flow-definitions', 'dev'];
  const readiness = ['veritas-readiness', 'dev'];
  client.setQueryData(flow, { initialized: false, definitions: [] });
  client.setQueryData(readiness, { configured: false });
  const refused = vi.fn(async () =>
    Response.json(
      { success: true, data: { outcome: 'created' } },
      { status: 403 },
    ),
  );
  vi.stubGlobal('fetch', refused);
  const view = renderHook(
    () => ({
      flow: useInitFlowMutation('dev'),
      readiness: useInitReadinessMutation('dev'),
    }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  try {
    await act(async () => {
      await expect(
        view.result.current.flow.mutateAsync(),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        view.result.current.readiness.mutateAsync(),
      ).rejects.toMatchObject({ status: 403 });
    });
    expect(client.getQueryState(flow)?.isInvalidated).toBe(false);
    expect(client.getQueryState(readiness)?.isInvalidated).toBe(false);
    expect(refused).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
    client.clear();
  }
});

test('a late refresh updates only the Project that requested it', async () => {
  _setApiBase('http://station.test');
  const client = new QueryClient();
  const other = { configured: true, overall: 'not-ready' };
  client.setQueryData(['veritas-readiness', 'other'], other);
  let release!: (response: Response) => void;
  const fetchMock = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const view = renderHook(useRefreshReadinessMutation, {
    initialProps: 'first',
    wrapper,
  });
  try {
    const waiting = view.result.current.mutateAsync();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    view.rerender('other');
    const ready = { configured: true, overall: 'ready' };
    await act(async () => {
      release(Response.json({ success: true, data: ready }));
      await expect(waiting).resolves.toEqual(ready);
    });
    expect(client.getQueryData(['veritas-readiness', 'other'])).toEqual(other);
    expect(client.getQueryData(['veritas-readiness', 'first'])).toEqual(ready);
    expect(view.result.current.isIdle).toBe(true);
  } finally {
    view.unmount();
    client.clear();
  }
});

test.each([
  { success: false, error: 'Access denied' },
  { success: true, data: { configured: true, overall: 'ready' } },
])(
  'a refused refresh (success=$success) stays failed across remount until a successful retry',
  async (body) => {
    _setApiBase('http://station.test');
    const client = new QueryClient({
      defaultOptions: { queries: { refetchOnMount: false, retry: false } },
    });
    const key = ['veritas-readiness', 'dev'];
    client.setQueryData(key, { configured: true, overall: 'ready' });
    const next = { configured: true, overall: 'not-ready' };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json(body, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ success: true, data: next }));
    vi.stubGlobal('fetch', fetchMock);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const mount = () =>
      renderHook(
        () => ({
          read: useReadinessQuery('dev'),
          refresh: useRefreshReadinessMutation('dev'),
        }),
        { wrapper },
      );
    let view = mount();
    try {
      expect(view.result.current.read.data?.overall).toBe('ready');
      await act(async () => {
        await expect(
          view.result.current.refresh.mutateAsync(),
        ).rejects.toMatchObject({ status: 403 });
      });
      view.unmount();
      view = mount();
      expect(client.getQueryState(key)?.status).toBe('error');
      expect(view.result.current.read.isError).toBe(true);
      expect(view.result.current.read.error).toMatchObject({ status: 403 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await act(async () => {
        await expect(
          view.result.current.refresh.mutateAsync(),
        ).resolves.toEqual(next);
      });
      await waitFor(() => expect(view.result.current.read.data).toEqual(next));
      expect(view.result.current.read.isError).toBe(false);
      expect(client.getQueryData(key)).toEqual(next);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      view.unmount();
      client.clear();
    }
  },
);
