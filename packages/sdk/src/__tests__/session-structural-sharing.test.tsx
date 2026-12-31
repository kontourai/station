/** @vitest-environment jsdom */
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { _setApiBase } from '../api-core';
import { setClientCredentialResolver } from '../client/http';
import { useApiQueryWithSharing } from '../query-core';
import { useOrchestrationSessionsQuery } from '../query-domains/chatRuntimeOrchestration';
import { useBoardRecentWorkQuery } from '../query-domains/personalBoards';
import { shareSessionReadModel } from '../query-domains/sessionStructuralSharing';

const first = '2026-10-17T12:00:00.000Z';
const second = '2026-10-17T12:00:10.000Z';
const third = '2026-10-17T12:00:20.000Z';

function sessions(observedAt: string): OrchestrationSessionSummary[] {
  return Array.from({ length: 5 }, (_, index) => ({
    threadId: `finished-${index}`,
    provider: 'claude',
    status: 'closed',
    lifecycleState: 'completed',
    controlMode: 'station-owned',
    isLoaded: false,
    isPersisted: true,
    eventCount: 1,
    createdAt: first,
    updatedAt: first,
    answerability: {
      answerable: false,
      qualification: 'past_resume',
      observedBy: 'station-A',
      observedAt,
    },
    childWork: {
      children: { observability: 'reported', running: [], observedAt },
    },
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  setClientCredentialResolver();
});

test.each([
  ['sessions', () => useOrchestrationSessionsQuery()],
  [
    'board recent work',
    () =>
      useBoardRecentWorkQuery({
        apiBase: 'http://station.test',
        authorityKey: 'personal',
      }),
  ],
] as const)(
  '%s retains rows across observation clocks but exposes changed verdicts and work',
  async (_name, useSessions) => {
    _setApiBase('http://station.test');
    setClientCredentialResolver(() => ({
      origin: 'http://station.test',
      requestAuthority: {
        apiBase: 'http://station.test',
        authorityKey: 'personal',
        isCurrent: () => true,
      },
    }));
    let response = sessions(first);
    const fetcher = vi.fn(async () =>
      Response.json({ success: true, data: response }),
    );
    vi.stubGlobal('fetch', fetcher);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = renderHook(useSessions, {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    try {
      await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
      const before = view.result.current.data!;
      response = sessions(second);
      let refetched: OrchestrationSessionSummary[] | undefined;
      await act(async () => {
        refetched = (await view.result.current.refetch()).data;
      });
      expect(refetched).toBe(before);
      expect(view.result.current.data).toBe(before);
      for (const [index, row] of before.entries())
        expect(view.result.current.data![index]).toBe(row);
      expect(view.result.current.data![0].answerability).toMatchObject({
        observedAt: first,
      });

      response = sessions(third);
      response[0].lifecycleState = 'idle';
      response[0].status = 'ready';
      response[0].answerability = {
        answerable: false,
        qualification: 'provider_absent',
        observedBy: 'station-A',
        observedAt: third,
      };
      response[1].answerability = {
        answerable: false,
        qualification: 'past_resume',
        observedBy: 'station-B',
        observedAt: third,
      };
      response[2].answerability = { answerable: true };
      response[3].childWork = {
        children: {
          observability: 'not-reported',
          reason: 'Engine stopped reporting',
        },
      };
      await act(async () => {
        refetched = (await view.result.current.refetch()).data;
      });
      await waitFor(() => expect(view.result.current.data).toBe(refetched));
      const changed = view.result.current.data!;
      expect(refetched).toBe(changed);
      expect(changed).not.toBe(before);
      for (const index of [0, 1, 2, 3])
        expect(changed[index]).not.toBe(before[index]);
      expect(changed[0].answerability).toEqual(response[0].answerability);
      expect(changed[1].answerability).toEqual(response[1].answerability);
      expect(changed[2].answerability).toEqual({ answerable: true });
      expect(changed[3].childWork).toEqual(response[3].childWork);
      expect(changed[4]).toBe(before[4]);

      response = [...response].reverse();
      await act(async () => {
        refetched = (await view.result.current.refetch()).data;
      });
      await waitFor(() => expect(view.result.current.data).toBe(refetched));
      expect(view.result.current.data).not.toBe(changed);
      for (const [index, row] of changed.entries())
        expect(view.result.current.data![4 - index]).toBe(row);
      expect(fetcher).toHaveBeenCalledTimes(4);
    } finally {
      view.unmount();
      client.clear();
    }
  },
);

test('a writer losing visibility replaces the cached name even when the Session itself did not change', () => {
  const visible = sessions(first);
  visible[0].workspaceWriters = [
    { kind: 'chat', id: 'peer', name: 'Reviewer' },
  ];
  const restricted = sessions(first);
  restricted[0].workspaceWriters = [{ kind: 'anonymous' }];
  const redacted = shareSessionReadModel(visible, restricted);
  expect(redacted[0].workspaceWriters).toEqual([{ kind: 'anonymous' }]);
  const cleared = shareSessionReadModel(redacted, sessions(first));
  expect(cleared[0]).not.toHaveProperty('workspaceWriters');
  expect(cleared[1]).toBe(visible[1]);
});

// This case is enforced by typecheck:sdk; the invalid hook is never mounted.
test('session sharing rejects a query returning unrelated data', () => {
  const useRejectedSharing = () =>
    useApiQueryWithSharing(
      ['unrelated'],
      // @ts-expect-error session sharing requires session summaries, not strings
      async (): Promise<string[]> => [],
      shareSessionReadModel,
    );
  expect(useRejectedSharing).toBeTypeOf('function');
});

test('a selecting reader re-renders only when its selection changes', async () => {
  _setApiBase('http://station.test');
  setClientCredentialResolver(() => ({
    origin: 'http://station.test',
    requestAuthority: {
      apiBase: 'http://station.test',
      authorityKey: 'personal',
      isCurrent: () => true,
    },
  }));
  let response = sessions(first);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ success: true, data: response })),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const titles = (rows: OrchestrationSessionSummary[]) =>
    rows.map((row) => row.displayTitle ?? row.threadId);
  let selectingRenders = 0;
  const view = renderHook(
    () => {
      const rows = useOrchestrationSessionsQuery();
      const selected = useOrchestrationSessionsQuery({ select: titles });
      return { rows, selected };
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  // A second, selection-only reader counts its own renders.
  const selectingView = renderHook(
    () => {
      selectingRenders++;
      return useOrchestrationSessionsQuery({ select: titles }).data;
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  try {
    await waitFor(() => expect(view.result.current.rows.isSuccess).toBe(true));
    await waitFor(() => expect(selectingView.result.current).toBeDefined());
    const rowsBefore = view.result.current.rows.data!;
    const selectedBefore = selectingView.result.current!;
    const ownSelectionBefore = view.result.current.selected.data!;
    const rendersBefore = selectingRenders;

    // With a selecting observer present, the fetched rows still use the
    // read-model's own sharing: a moved observation clock alone keeps them.
    response = sessions(second);
    await act(async () => {
      await view.result.current.rows.refetch();
    });
    expect(view.result.current.rows.data).toBe(rowsBefore);

    // A progress tick: every row's event counter moves, no title does.
    response = sessions(second).map((row) => ({ ...row, eventCount: 7 }));
    await act(async () => {
      await view.result.current.rows.refetch();
    });
    await waitFor(() =>
      expect(view.result.current.rows.data).not.toBe(rowsBefore),
    );
    expect(view.result.current.rows.data![0].eventCount).toBe(7);
    expect(view.result.current.selected.data).toBe(ownSelectionBefore);
    expect(selectingView.result.current).toBe(selectedBefore);
    expect(selectingRenders).toBe(rendersBefore);

    // A renamed row reaches the selecting reader on the same read.
    response = response.map((row, index) =>
      index === 2 ? { ...row, displayTitle: 'Renamed' } : row,
    );
    await act(async () => {
      await view.result.current.rows.refetch();
    });
    await waitFor(() =>
      expect(selectingView.result.current).not.toBe(selectedBefore),
    );
    expect(selectingView.result.current).toEqual([
      'finished-0',
      'finished-1',
      'Renamed',
      'finished-3',
      'finished-4',
    ]);
    expect(selectingRenders).toBe(rendersBefore + 1);
  } finally {
    view.unmount();
    selectingView.unmount();
    client.clear();
  }
});
