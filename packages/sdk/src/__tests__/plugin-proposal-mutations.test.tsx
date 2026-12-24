/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

vi.mock('../api', () => ({
  _getApiBase: vi.fn().mockResolvedValue('http://example.test'),
}));

import { useAskToAddPluginMutation } from '../query-domains/plugin-ask-to-add';
import {
  useDismissPluginLifecycleProposalMutation,
  usePluginInstallMutation,
  usePluginRemoveMutation,
  usePluginUpdateMutation,
} from '../query-domains/plugin-mutations';

afterEach(() => vi.unstubAllGlobals());

/**
 * #2323 S5: a lifecycle change that completes a proposal says which one, and
 * refreshes the inbox the proposal was listed in. The plain name form every
 * existing caller uses sends exactly what it sent before.
 */
test('install, update and remove carry the proposal id; the plain forms do not', async () => {
  const fetchMock = vi.fn(async () => Response.json({ success: true }));
  vi.stubGlobal('fetch', fetchMock);
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const { result, unmount } = renderHook(
    () => ({
      install: usePluginInstallMutation(),
      update: usePluginUpdateMutation(),
      remove: usePluginRemoveMutation(),
      dismiss: useDismissPluginLifecycleProposalMutation(),
    }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  try {
    await act(async () => {
      await result.current.install.mutateAsync({
        source: '/plugin',
        consent: {
          permissions: [],
          contentDigest: 'sha256:x',
          dependencies: [],
        },
        proposalId: 'p-install',
      });
      await result.current.update.mutateAsync({
        name: 'pulse',
        proposalId: 'p-update',
      });
      await result.current.remove.mutateAsync({
        name: 'pulse',
        proposalId: 'p-remove',
      });
      await result.current.update.mutateAsync('pulse');
      await result.current.remove.mutateAsync('pulse');
      await result.current.dismiss.mutateAsync('p-dismiss');
    });
    const calls = fetchMock.mock.calls as unknown as Array<
      [string, RequestInit]
    >;
    expect(JSON.parse(String(calls[0][1].body))).toMatchObject({
      source: '/plugin',
      proposalId: 'p-install',
    });
    // Review L3: update and remove name the proposal in the JSON body, the
    // same field install uses; the plain name form sends no body at all.
    expect(
      calls
        .slice(1)
        .map(([url, init]) => [init.method, url, init.body ?? null]),
    ).toEqual([
      [
        'POST',
        'http://example.test/api/plugins/pulse/update',
        JSON.stringify({ proposalId: 'p-update' }),
      ],
      [
        'DELETE',
        'http://example.test/api/plugins/pulse',
        JSON.stringify({ proposalId: 'p-remove' }),
      ],
      ['POST', 'http://example.test/api/plugins/pulse/update', null],
      ['DELETE', 'http://example.test/api/plugins/pulse', null],
      [
        'POST',
        'http://example.test/api/plugin-proposals/p-dismiss/dismiss',
        null,
      ],
    ]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['attention'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['plugin-proposals'] });
  } finally {
    unmount();
    client.clear();
  }
});

/**
 * "Ask to add": a person who is not the operator files the same install
 * proposal an agent files, by git URL, and the inbox is refreshed.
 */
test('Ask to add files an install proposal and refreshes the inbox', async () => {
  const fetchMock = vi.fn(async () =>
    Response.json(
      { success: true, proposal: { id: 'p-1', status: 'open' } },
      { status: 201 },
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const { result, unmount } = renderHook(() => useAskToAddPluginMutation(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  try {
    await act(async () => {
      await result.current.mutateAsync({
        source: 'https://github.com/org/app.git',
        rationale: 'For our board.',
      });
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe('http://example.test/api/plugin-proposals');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      kind: 'install',
      source: 'https://github.com/org/app.git',
      rationale: 'For our board.',
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['attention'] });
  } finally {
    unmount();
  }
});

test('Ask to add reports the refusal instead of succeeding', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json(
        {
          success: false,
          code: 'plugin-source-host-folder',
          error:
            "Only this Station's operator can name a folder on its computer.",
        },
        { status: 403 },
      ),
    ),
  );
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const { result, unmount } = renderHook(() => useAskToAddPluginMutation(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  try {
    await act(async () => {
      await expect(
        result.current.mutateAsync({ source: '/host/folder', rationale: 'r' }),
      ).rejects.toThrow(/operator can name a folder/);
    });
  } finally {
    unmount();
  }
});
