/** @vitest-environment jsdom */
import {
  _setApiBase,
  useOrchestrationSessionsQuery,
} from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ListRefreshStatus } from '../ListRefresh';
import { createUpdatingSource } from '../updatingSource';
import { WorkListsUpdatingProbe } from '../WorkListsUpdatingProbe';

/**
 * Home and the dock read the work lists for their data and leave their fetch
 * state to this probe, so a background read re-renders the status leaf and
 * not the list. The owner below reads data the way they do; its render count
 * moves only with the rows, while the status still says a read is running.
 */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setClientCredentialResolver();
});

const row = (eventCount: number) => ({
  threadId: 'thread-1',
  provider: 'codex',
  status: 'ready',
  lifecycleState: 'idle',
  controlMode: 'station-owned',
  isLoaded: true,
  isPersisted: true,
  eventCount,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  answerability: { answerable: true },
});

/** Reads the list for data only, as Home and the dock do. */
function ListOwner({
  source,
  onRender,
}: {
  source: ReturnType<typeof createUpdatingSource>;
  onRender: () => void;
}) {
  const { data, refetch } = useOrchestrationSessionsQuery();
  onRender();
  return (
    <>
      <WorkListsUpdatingProbe source={source} />
      <ListRefreshStatus updating={source} activity="Refreshing chats…" />
      <button type="button" onClick={() => void refetch()}>
        {`events ${data?.[0]?.eventCount ?? 'none'}`}
      </button>
    </>
  );
}

test('a background list read is shown by the status leaf without re-rendering the list owner or adding a read', async () => {
  _setApiBase('http://station.test');
  setClientCredentialResolver(() => ({
    origin: 'http://station.test',
    requestAuthority: {
      apiBase: 'http://station.test',
      authorityKey: 'probe-authority',
      isCurrent: () => true,
    },
  }));
  let release: (() => void) | undefined;
  let eventCount = 1;
  const requested: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      requested.push(url.pathname);
      if (requested.length > 1)
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return Response.json({ success: true, data: [row(eventCount)] });
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const source = createUpdatingSource();
  let ownerRenders = 0;
  render(
    <QueryClientProvider client={client}>
      <ListOwner
        source={source}
        onRender={() => {
          ownerRenders++;
        }}
      />
    </QueryClientProvider>,
  );
  try {
    await screen.findByText('events 1');
    const settledRenders = ownerRenders;

    eventCount = 2;
    act(() => screen.getByRole('button').click());
    await waitFor(() => expect(source.isUpdating()).toBe(true));
    // ListRefreshStatus waits before showing a background read.
    expect(
      await screen.findByText('Refreshing chats…', undefined, {
        timeout: 2_000,
      }),
    ).toBeTruthy();
    expect(ownerRenders).toBe(settledRenders);

    await act(async () => release?.());
    await screen.findByText('events 2');
    await waitFor(() => expect(source.isUpdating()).toBe(false));
    // One render for the changed rows; none for the fetch starting or ending.
    expect(ownerRenders).toBe(settledRenders + 1);
    // The probe's observers never read: only the owner's two session reads.
    expect(requested).toEqual([
      '/api/orchestration/sessions/read-model',
      '/api/orchestration/sessions/read-model',
    ]);
  } finally {
    client.clear();
  }
});
