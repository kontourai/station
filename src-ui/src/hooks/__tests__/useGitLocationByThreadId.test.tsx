/** @vitest-environment jsdom */
import { _setApiBase } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { useGitLocationByThreadId } from '../useGitLocationByThreadId';

afterEach(() => {
  vi.unstubAllGlobals();
  setClientCredentialResolver();
});

const row = (eventCount: number, cwd = '/repo/station') => ({
  threadId: 'thread-1',
  provider: 'codex',
  status: 'ready',
  lifecycleState: 'idle',
  controlMode: 'station-owned',
  isLoaded: true,
  isPersisted: true,
  eventCount,
  cwd,
  projectSlug: 'station',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  answerability: { answerable: true },
});

test('the git-location map keeps its identity across list reads that move no folder', async () => {
  _setApiBase('http://station.test');
  setClientCredentialResolver(() => ({
    origin: 'http://station.test',
    requestAuthority: {
      apiBase: 'http://station.test',
      authorityKey: 'git-location',
      isCurrent: () => true,
    },
  }));
  let response = [row(1)];
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ success: true, data: response })),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = renderHook(useGitLocationByThreadId, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  try {
    await waitFor(() => expect(view.result.current.size).toBe(1));
    const first = view.result.current;

    // A turn-progress read: the row changed, its folder did not.
    response = [row(2)];
    await act(() => client.refetchQueries());
    await waitFor(() =>
      expect(
        client
          .getQueryCache()
          .getAll()
          .some((query) => query.state.dataUpdateCount === 2),
      ).toBe(true),
    );
    expect(view.result.current).toBe(first);

    response = [row(3, '/repo/station-worktrees/feature')];
    await act(() => client.refetchQueries());
    await waitFor(() => expect(view.result.current).not.toBe(first));
    expect(view.result.current.get('thread-1')).toEqual({
      projectSlug: 'station',
      workingDir: '/repo/station-worktrees/feature',
    });
  } finally {
    view.unmount();
    client.clear();
  }
});
