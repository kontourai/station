// @vitest-environment jsdom
import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import { _setApiBase } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';

import { useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { ConversationInboxMessages } from '../components/chat/ConversationInboxMessages';
import type { PendingMessageMetadata } from '../contexts/active-chats-state';
import {
  INBOX_ACTIVE_POLL_MS,
  INBOX_IDLE_POLL_MS,
  useConversationInbox,
} from '../hooks/useConversationInbox';
import {
  inboxQueryKey,
  useConversationInboxSnapshot,
} from '../hooks/useConversationInboxSnapshot';
import { shouldPersistQuery } from '../lib/queryPersistence';

function expand() {
  fireEvent.click(
    screen.getByRole('button', { name: /pending message|Held messages/ }),
  );
}

const authority = vi.hoisted(() => ({
  current: {
    apiBase: 'http://station.test',
    authorityKey: 'device-a',
    requiresEnrolledCredential: false,
    isCurrent: (): boolean => true,
  },
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => authority.current,
}));
vi.mock('../hooks/useQueuedMessages', () => ({
  useQueuedMessages: () => ({
    editingIndex: null,
    editValue: '',
    setEditValue: vi.fn(),
    startEdit: vi.fn(),
    cancelEdit: vi.fn(),
    saveEdit: vi.fn(),
    remove: vi.fn(),
    moveUp: vi.fn(),
    moveDown: vi.fn(),
  }),
}));

const iosPath = vi.hoisted(() => ({
  handler: undefined as ((value: unknown) => void) | undefined,
  read: vi.fn<() => Promise<unknown>>(async () => null),
  unlisten: vi.fn(),
}));
vi.mock('../platform/native/tauriInvoke', () => ({
  invokeTauri: (command: string) => {
    expect(command).toBe('station_native_network_path');
    return iosPath.read();
  },
  listenTauri: async (event: string, handler: (value: unknown) => void) => {
    expect(event).toBe('station://network-path');
    iosPath.handler = handler;
    return iosPath.unlisten;
  },
}));

const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  authority.current = {
    apiBase: 'http://station.test',
    authorityKey: 'device-a',
    requiresEnrolledCredential: false,
    isCurrent: () => true,
  };
  _setApiBase('');
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

function entry(
  state: ConversationInboxEntry['state'],
  key?: string,
): ConversationInboxEntry {
  return {
    conversationId: 'conversation',
    clientTurnId: key,
    kind: 'follow-up',
    state,
    message: key ?? 'another sender',
    createdAt: '2026-10-19T00:00:00Z',
    updatedAt: '2026-10-19T00:00:00Z',
  };
}

function response(entries: ConversationInboxEntry[], currentHead?: string) {
  return new Response(
    JSON.stringify({ success: true, data: { entries, currentHead } }),
    {
      headers: { 'content-type': 'application/json' },
    },
  );
}

type Local = { messages: string[]; metadata?: PendingMessageMetadata[] };

function mount(
  local: Local = { messages: [] },
  onResend?: (message: string) => boolean,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  setClientCredentialResolver(() => ({
    origin: authority.current.apiBase,
    requestAuthority: authority.current,
  }));
  const view = () => (
    <QueryClientProvider client={client}>
      <ConversationInboxMessages
        conversationId="conversation"
        sessionId="session"
        messages={local.messages}
        metadata={local.metadata}
        onResend={onResend}
      />
    </QueryClientProvider>
  );
  return { client, ...render(view()), view };
}

test.each([200, 403, 503])(
  'only a confirmed guest sees the owner suggestion while engine help loads (%s)',
  async (status) => {
    _setApiBase(authority.current.apiBase);
    let answer!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const fetcher = vi.fn(async (url: string) => {
      if (String(url).endsWith('/api/plugins/visibility')) return pending;
      if (!String(url).endsWith('/inbox')) throw new Error(String(url));
      return response([
        {
          ...entry('refused', 'Check the ferry'),
          ownedByCaller: true,
          reasonCode: 'engine_disabled',
        },
      ]);
    });
    vi.stubGlobal('fetch', fetcher);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.push(client);
    setClientCredentialResolver(() => ({
      origin: authority.current.apiBase,
      requestAuthority: authority.current,
    }));
    render(
      <QueryClientProvider client={client}>
        <ConversationInboxMessages
          sessionId="session"
          conversationId="conversation"
          messages={[]}
          nextFirst
          engine={{ name: 'OpenCode', open: vi.fn() }}
        />
      </QueryClientProvider>,
    );
    await screen.findByText('Not sent');
    expand();
    await waitFor(() =>
      expect(
        fetcher.mock.calls.some(([url]) =>
          String(url).endsWith('/api/plugins/visibility'),
        ),
      ).toBe(true),
    );
    expect(screen.queryByText(/Ask the owner/)).toBeNull();
    expect(screen.getByText('OpenCode is off.')).toBeTruthy();
    const more = () =>
      screen.queryByRole('button', { name: 'More message actions' });
    expect(screen.getByRole('button', { name: 'Discard' })).toBeTruthy();
    expect(more()).toBeNull();
    answer(
      new Response(JSON.stringify({ success: status === 200, data: {} }), {
        status,
      }),
    );
    if (status === 200) {
      await waitFor(() => expect(more()).not.toBeNull());
      fireEvent.click(more()!);
      expect(screen.getByRole('menuitem', { name: 'Engines' })).toBeTruthy();
    } else if (status === 403) await screen.findByText(/Ask the owner/);
    else
      await waitFor(() =>
        expect(client.getQueryState(['plugin-visibility'])?.status).toBe(
          'error',
        ),
      );
    if (status !== 403) expect(screen.queryByText(/Ask the owner/)).toBeNull();
    if (status !== 200) {
      expect(screen.getByRole('button', { name: 'Discard' })).toBeTruthy();
      expect(more()).toBeNull();
    }
  },
);

test('shows actual server states and keeps keyless entries read-only without persisting the query', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      response([
        entry('queued', 'own'),
        entry('sending', 'sending'),
        entry('unconfirmed'),
        entry('sent', 'sent'),
      ]),
    ),
  );
  const { client } = mount();
  // Every row the list shows counts (queued, sending, may have been sent);
  // a sent one is not listed, so it does not.
  await screen.findByText('3 pending');
  expand();
  expect(screen.getByText('another sender')).toBeTruthy();
  expect(
    screen.getByText('May have reached the agent', {
      selector: '[role="status"]',
    }),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Discard held/ })).toBeNull();
  expect(
    screen.queryByRole('button', { name: /Remove held message: sending/ }),
  ).toBeNull();
  expect(screen.queryByText('sent', { exact: true })).toBeNull();
  const query = client.getQueryCache().getAll()[0];
  expect(query).toBeDefined();
  expect(shouldPersistQuery(query)).toBe(false);
});

test('retains the observed head only in the current authority cache', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response([], '["session",4]')),
  );
  const { client } = mount();
  await waitFor(() =>
    expect(
      client.getQueryData([
        'conversation-inbox',
        'http://station.test',
        'device-a',
        'conversation',
        'head',
      ]),
    ).toBe('["session",4]'),
  );
  expect(
    shouldPersistQuery(
      client.getQueryCache().find({
        queryKey: [
          'conversation-inbox',
          'http://station.test',
          'device-a',
          'conversation',
          'head',
        ],
      })!,
    ),
  ).toBe(false);
});

test('shows display notes, discloses a lost read and recovers without counting notes as sends', async () => {
  const read = () =>
    response([{ ...entry('sent', 'visible note'), kind: 'display' }]);
  const fetcher = vi.fn(async () => read());
  vi.stubGlobal('fetch', fetcher);
  const { client } = mount();
  expect(await screen.findByText('visible note')).toBeTruthy();
  expect(screen.getByText('Display only')).toBeTruthy();
  expect(screen.queryByText(/pending/)).toBeNull();
  fetcher.mockRejectedValue(new Error('offline'));
  await act(() => client.refetchQueries({ queryKey: ['conversation-inbox'] }));
  expect(
    await screen.findByText("Couldn't load inbox entries.", undefined, {
      timeout: 3_000,
    }),
  ).toBeTruthy();
  fetcher.mockImplementation(async () => read());
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('visible note')).toBeTruthy();
});

test('an unknown steer offers explicit review and resend without automatically sending it', async () => {
  let dismissed = false;
  const fetcher = vi.fn(async (_url: unknown, options?: RequestInit) => {
    if (options?.method === 'DELETE') {
      dismissed = true;
      return new Response(
        JSON.stringify({
          success: true,
          data: { ...entry('cancelled', 'uncertain'), kind: 'steer' },
        }),
      );
    }
    return response(
      dismissed
        ? []
        : [
            {
              ...entry('unconfirmed', 'uncertain'),
              kind: 'steer',
              message: 'change direction',
            },
          ],
    );
  });
  vi.stubGlobal('fetch', fetcher);
  const review = vi.fn(() => true);
  mount({ messages: [] }, review);
  await screen.findByText('1 pending');
  expand();
  expect(
    screen.getByText('May have reached the agent', {
      selector: '[role="status"]',
    }),
  ).toBeTruthy();
  expect(review).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Review and resend' }));
  await waitFor(() => expect(dismissed).toBe(true));
  expect(review).toHaveBeenCalledExactlyOnceWith('change direction');
  expect(
    fetcher.mock.calls.some(([, options]) => options?.method === 'POST'),
  ).toBe(false);
});

test('only your ended-turn steer can be restored after the composer accepts the text', async () => {
  const missedSteer: ConversationInboxEntry = {
    ...entry('refused', 'missed-steer'),
    kind: 'steer',
    ownedByCaller: true,
    reasonCode: 'steer_turn_ended',
    message: 'check the queue first',
  };
  let dismissed = false;
  const fetcher = vi.fn(async (_url: unknown, options?: RequestInit) => {
    if (options?.method === 'DELETE') {
      dismissed = true;
      return Response.json({
        success: true,
        data: { ...missedSteer, state: 'cancelled' },
      });
    }
    return response([
      ...(dismissed ? [] : [missedSteer]),
      {
        ...missedSteer,
        clientTurnId: 'someone-elses-steer',
        message: 'another sender',
        ownedByCaller: false,
      },
    ]);
  });
  vi.stubGlobal('fetch', fetcher);
  const restore = vi.fn(() => false);
  mount({ messages: [] }, restore);
  await screen.findByText('2 pending');
  expand();

  const restoreButton = screen.getByRole('button', {
    name: 'Restore to draft',
  });
  fireEvent.click(restoreButton);
  expect(restore).toHaveBeenCalledExactlyOnceWith('check the queue first');
  expect(
    fetcher.mock.calls.every(
      ([, options]) => !options?.method || options.method === 'GET',
    ),
  ).toBe(true);

  restore.mockReturnValue(true);
  fireEvent.click(restoreButton);
  await waitFor(() => expect(dismissed).toBe(true));
  expect(
    fetcher.mock.calls.some(([, options]) => options?.method === 'POST'),
  ).toBe(false);
});

test('a failed refresh makes a previously available count unavailable, never zero', async () => {
  let failed = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      failed
        ? new Response(
            JSON.stringify({ success: false, error: 'unavailable' }),
            { status: 503 },
          )
        : response([entry('queued', 'own')]),
    ),
  );
  const { client } = mount();
  await screen.findByText('1 pending');
  failed = true;
  await act(() => client.refetchQueries({ queryKey: ['conversation-inbox'] }));
  await screen.findByText("Couldn't load inbox entries.", undefined, {
    timeout: 3_000,
  });
  expect(screen.queryByText(/0 pending/)).toBeNull();
  // The last-read rows are not shown as if current; they collapse away.
  await waitFor(() => expect(screen.queryByText('own')).toBeNull());
  expect(
    screen.queryByRole('button', { name: /Remove held message/ }),
  ).toBeNull();
});

test('one missed read keeps the pending rows instead of flickering to unavailable', async () => {
  let failures = 0;
  const fetcher = vi.fn(async () => {
    if (failures > 0) {
      failures -= 1;
      throw new TypeError('Failed to fetch');
    }
    return response([entry('queued', 'own')]);
  });
  vi.stubGlobal('fetch', fetcher);
  const { client } = mount();
  await screen.findByText('1 pending');
  const before = fetcher.mock.calls.length;
  failures = 1;
  const seen: string[] = [];
  const observer = new MutationObserver(() => {
    if (screen.queryByText("Couldn't load inbox entries.")) seen.push('lost');
    if (!screen.queryByText('1 pending')) seen.push('gone');
  });
  observer.observe(document.body, { subtree: true, childList: true });
  await act(() => client.refetchQueries({ queryKey: ['conversation-inbox'] }));
  await waitFor(() =>
    expect(fetcher.mock.calls.length).toBeGreaterThanOrEqual(before + 2),
  );
  observer.disconnect();
  expect(seen).toEqual([]);
  expect(screen.getByText('1 pending')).toBeTruthy();
});

test('an authority refusal is final and is not retried', async () => {
  let refused = false;
  const fetcher = vi.fn(async () =>
    refused
      ? new Response(JSON.stringify({ success: false, error: 'forbidden' }), {
          status: 403,
        })
      : response([entry('queued', 'own')]),
  );
  vi.stubGlobal('fetch', fetcher);
  const { client } = mount();
  await screen.findByText('1 pending');
  refused = true;
  const before = fetcher.mock.calls.length;
  await act(() => client.refetchQueries({ queryKey: ['conversation-inbox'] }));
  await screen.findByText("Couldn't load inbox entries.");
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  expect(fetcher.mock.calls.length).toBe(before + 1);
});

test('retired authority cannot publish a late answer into the next authority view', async () => {
  let release!: (value: Response) => void;
  const first = new Promise<Response>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      ++reads === 1
        ? first
        : Promise.resolve(response([entry('queued', 'new authority')])),
    ),
  );
  const { client, rerender, view } = mount();
  await waitFor(() => expect(reads).toBe(1));
  const previous = authority.current;
  previous.isCurrent = () => false;
  authority.current = {
    ...previous,
    authorityKey: 'device-b',
    isCurrent: () => true,
  };
  rerender(view());
  await screen.findByText('new authority');
  release(response([entry('queued', 'retired authority')]));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(screen.queryByText('retired authority')).toBeNull();
  expect(screen.getByText('new authority')).toBeTruthy();
});

test('a refused removal stays visible and refreshes rather than fabricating a cancelled entry', async () => {
  const methods: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, init: RequestInit | undefined) => {
      methods.push(init?.method ?? 'GET');
      return init?.method === 'DELETE'
        ? new Response(
            JSON.stringify({
              success: false,
              error: 'already sending',
              code: 'inbox_entry_sending',
            }),
            { status: 409 },
          )
        : response([entry('queued', 'own')]);
    }),
  );
  mount();
  await screen.findByText('1 pending');
  expand();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Remove held message: own' }),
  );
  await screen.findByRole('alert');
  expect(screen.getByText('own')).toBeTruthy();
  await waitFor(() => expect(methods).toEqual(['GET', 'DELETE', 'GET']));
});

test('successful removal targets the exact key and an older read cannot restore it or remove a same-text sibling', async () => {
  const first = { ...entry('queued', 'own/first'), message: 'same text' };
  const second = { ...entry('queued', 'own/second'), message: 'same text' };
  let releaseOld!: (answer: Response) => void;
  const oldRead = new Promise<Response>((resolve) => {
    releaseOld = resolve;
  });
  const deletions: string[] = [];
  let reads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit | undefined) => {
      if (init?.method === 'DELETE') {
        deletions.push(url);
        return new Response(
          JSON.stringify({
            success: true,
            data: { entry: { ...first, state: 'cancelled' } },
          }),
        );
      }
      reads += 1;
      if (reads === 1) return response([first, second]);
      if (reads === 2) return oldRead;
      return response([{ ...first, state: 'cancelled' }, second]);
    }),
  );
  const { client } = mount();
  await screen.findByText('2 pending');
  expand();
  const previous = client.refetchQueries({ queryKey: ['conversation-inbox'] });
  await waitFor(() => expect(reads).toBe(2));
  fireEvent.click(
    screen.getAllByRole('button', {
      name: 'Remove held message: same text',
    })[0],
  );
  await screen.findByText('1 pending');
  await waitFor(() => expect(screen.getAllByText('same text')).toHaveLength(1));
  releaseOld(response([first, second]));
  await previous;
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(screen.getByText('1 pending')).toBeTruthy();
  expect(screen.getAllByText('same text')).toHaveLength(1);
  expect(deletions).toEqual([
    'http://station.test/api/orchestration/conversations/conversation/inbox/own%2Ffirst',
  ]);
});

test.each(['browser', 'android'] as const)(
  'lengthens actual inbox polling on an explicit %s constrained-network signal and restores it on change',
  async (source) => {
    vi.useFakeTimers();
    const connection = Object.assign(new EventTarget(), { saveData: false });
    let nativeMetered = false;
    if (source === 'android')
      window.StationAndroidInsets = {
        safeArea: () => '{}',
        networkCost: () => (nativeMetered ? 'metered' : 'unknown'),
      };
    const changeCost = (value: boolean) => {
      act(() => {
        if (source === 'browser') {
          connection.saveData = value;
          connection.dispatchEvent(new Event('change'));
        } else {
          nativeMetered = value;
          window.dispatchEvent(new Event('station-network-cost-change'));
        }
      });
    };
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: connection,
    });
    const fetchMock = vi.fn(async () => response([entry('queued', 'own')]));
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = mount();
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      changeCost(true);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      changeCost(false);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      unmount();
      delete window.StationAndroidInsets;
      delete (navigator as Navigator & { connection?: unknown }).connection;
      vi.useRealTimers();
    }
  },
);

test.each(['constrained', 'expensive'] as const)(
  'uses retained iOS %s path cost for actual inbox polling, rejects stale/malformed events, and restores cadence',
  async (cost) => {
    vi.useFakeTimers();
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    iosPath.read.mockResolvedValue({
      revision: 1,
      constrained: cost === 'constrained',
      expensive: cost === 'expensive',
    });
    iosPath.unlisten.mockClear();
    const fetchMock = vi.fn(async () => response([entry('queued', 'own')]));
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = mount();
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      act(() =>
        iosPath.handler?.({
          revision: 2,
          constrained: false,
          expensive: false,
        }),
      );
      await vi.advanceTimersByTimeAsync(2_000);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      act(() => {
        iosPath.handler?.({ revision: 1, constrained: true, expensive: true });
        iosPath.handler?.({
          revision: 3,
          constrained: 'false',
          expensive: true,
        });
      });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      // The native callback may have happened while the WebView was suspended.
      iosPath.read.mockResolvedValue({
        revision: 4,
        constrained: true,
        expensive: false,
      });
      act(() => document.dispatchEvent(new Event('visibilitychange')));
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(5);
    } finally {
      unmount();
      expect(iosPath.unlisten).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    }
  },
);

test('a late iOS initial snapshot cannot overwrite a newer path event or survive disposal', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  let finishRead!: (value: unknown) => void;
  iosPath.read.mockReturnValueOnce(
    new Promise((resolve) => {
      finishRead = resolve;
    }),
  );
  const fetchMock = vi.fn(async () => response([entry('queued', 'own')]));
  vi.stubGlobal('fetch', fetchMock);
  const { unmount } = mount();
  try {
    await vi.advanceTimersByTimeAsync(0);
    act(() =>
      iosPath.handler?.({ revision: 2, constrained: true, expensive: false }),
    );
    finishRead({ revision: 1, constrained: false, expensive: false });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    unmount();
    act(() =>
      iosPath.handler?.({ revision: 3, constrained: false, expensive: false }),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  } finally {
    unmount();
    vi.useRealTimers();
  }
});

test.each([401, 403, 404])(
  'HTTP %s stops inbox interval reads',
  async (status) => {
    vi.useFakeTimers();
    const fetcher = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: false, error: 'unavailable' }), {
          status,
        }),
    );
    vi.stubGlobal('fetch', fetcher);
    const { unmount } = mount();
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
      vi.useRealTimers();
    }
  },
);

test('uncertain inbox entries poll promptly, an empty visible inbox slows down, and background intervals pause', async () => {
  vi.useFakeTimers();
  let state: ConversationInboxEntry['state'] = 'unconfirmed';
  const fetcher = vi.fn(async () => response([entry(state, 'own')]));
  vi.stubGlobal('fetch', fetcher);
  const { unmount } = mount();
  try {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    state = 'sent';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(14_000);
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
    focusManager.setFocused(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally {
    unmount();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  }
});

test('an empty inbox renders nothing, before and after any number of reads', async () => {
  let reads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      reads += 1;
      return response([entry('sent', 'done'), entry('cancelled', 'gone')]);
    }),
  );
  const { client, container } = mount();
  await waitFor(() => expect(reads).toBe(1));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(container.innerHTML).toBe('');
  await act(() => client.refetchQueries({ queryKey: ['conversation-inbox'] }));
  expect(reads).toBe(2);
  expect(container.innerHTML).toBe('');
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByText(/Refresh/)).toBeNull();
});

test('a background read leaves the rendered list exactly as it was', async () => {
  let release: ((value: Response) => void) | undefined;
  let reads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      reads += 1;
      if (reads === 1)
        return Promise.resolve(response([entry('queued', 'own')]));
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    }),
  );
  const { client, container } = mount();
  await screen.findByText('1 pending');
  // Let the arrival settle so only the read itself could change the DOM.
  await waitFor(() =>
    expect(container.querySelector('[data-phase="entering"]')).toBeNull(),
  );
  const before = container.innerHTML;
  const refetch = client.refetchQueries({ queryKey: ['conversation-inbox'] });
  await waitFor(() => expect(client.isFetching()).toBe(1));
  expect(container.innerHTML).toBe(before);
  release?.(response([entry('queued', 'own')]));
  await act(() => refetch);
  expect(container.innerHTML).toBe(before);
  expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
});

test('local and Station-held follow-ups share one list, counted once per message', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      response([
        { ...entry('queued', 'both'), message: 'queued here and held' },
        { ...entry('queued', 'remote'), message: 'from another client' },
      ]),
    ),
  );
  mount({
    messages: ['queued here and held', 'only local'],
    metadata: [
      { id: 'both', mode: 'queue' },
      { id: 'local-only', mode: 'queue' },
    ],
  });
  await screen.findByText('3 pending');
  expect(
    screen.getAllByRole('button', { name: /pending message/ }),
  ).toHaveLength(1);
  expand();
  // Before the first read answered, the local copy was the only one; it
  // collapses away once Station's copy is known.
  await waitFor(() =>
    expect(screen.getAllByText('queued here and held')).toHaveLength(1),
  );
  expect(screen.getByText('only local')).toBeTruthy();
  expect(screen.getByText('from another client')).toBeTruthy();
  // The duplicate shows as the copy Station holds, removable through it.
  expect(
    screen.getByRole('button', {
      name: 'Remove held message: queued here and held',
    }),
  ).toBeTruthy();
  const lists = document.querySelectorAll('.queued-messages__list');
  expect(lists).toHaveLength(1);
  expect(lists[0].textContent).toContain('from another client');
  expect(lists[0].textContent).toContain('only local');
});

test('a held message that leaves collapses in place, then is removed', async () => {
  let answer = [entry('queued', 'first'), entry('queued', 'second')];
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response(answer)),
  );
  const { client, container } = mount();
  await screen.findByText('2 pending');
  answer = [{ ...answer[0], state: 'sent' }, answer[1]];
  await act(() => client.refetchQueries({ queryKey: ['conversation-inbox'] }));
  await screen.findByText('1 pending');
  const leaving = container.querySelector('[data-phase="exiting"]');
  expect(leaving?.textContent).toContain('first');
  expect(leaving?.getAttribute('aria-hidden')).toBe('true');
  expect(leaving?.hasAttribute('inert')).toBe(true);
  fireEvent.animationEnd(leaving as Element);
  await waitFor(() => expect(screen.queryByText('first')).toBeNull());
  expect(screen.getByText('second')).toBeTruthy();
  // The last one leaving takes the whole surface with it, the same way.
  answer = [{ ...answer[1], state: 'cancelled' }];
  await act(() => client.refetchQueries({ queryKey: ['conversation-inbox'] }));
  const surface = await waitFor(() => {
    const node = container.querySelector(
      '.queued-messages-presence[data-phase="exiting"]',
    );
    expect(node).not.toBeNull();
    return node as Element;
  });
  fireEvent.animationEnd(surface);
  await waitFor(() => expect(container.innerHTML).toBe(''));
});

test('reads every 2s while anything is held, and slowly while nothing is', async () => {
  let answer: ConversationInboxEntry[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response(answer)),
  );
  const { client } = mount();
  await waitFor(() => expect(client.isFetching()).toBe(0));
  const interval = () => {
    const query = client.getQueryCache().find({
      queryKey: inboxQueryKey(authority.current, 'conversation'),
      exact: true,
    });
    if (!query) throw new Error('The conversation inbox query did not mount.');
    // QueryOptions omits the observer-only refetchInterval.
    const interval = (query.options as { refetchInterval?: unknown })
      .refetchInterval;
    if (typeof interval !== 'function')
      throw new Error('The conversation inbox did not configure polling.');
    return interval(query);
  };
  expect(interval()).toBe(INBOX_IDLE_POLL_MS);
  answer = [entry('queued', 'own')];
  await act(() => client.refetchQueries({ queryKey: ['conversation-inbox'] }));
  expect(interval()).toBe(INBOX_ACTIVE_POLL_MS);
  expect(INBOX_ACTIVE_POLL_MS).toBe(2_000);
  expect(INBOX_IDLE_POLL_MS).toBe(15_000);
});

test('a held message lists the files it carries by name, never their bytes', async () => {
  const file = (name: string) => ({
    kind: 'file' as const,
    name,
    mimeType: 'text/plain' as const,
    size: 2,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      response([
        { ...entry('queued', 'one'), attachments: [file('notes.txt')] },
        {
          ...entry('queued', 'two'),
          attachments: [file('a.txt'), file('b.txt')],
        },
      ]),
    ),
  );
  mount();
  await screen.findByText('2 pending');
  expand();
  expect(screen.getByText('notes.txt')).toBeTruthy();
  expect(screen.getByText('2 files').getAttribute('title')).toBe(
    'a.txt, b.txt',
  );
});

const SCOPE_PREFIX = ['conversation-inbox', 'http://station.test', 'device-a'];

// The reader's own re-render registers its options last: the query keeps the
// options of whichever observer set them most recently.
const readerRerender = { run: () => {} };

function SnapshotProbe() {
  const [, setTick] = useState(0);
  readerRerender.run = () => setTick((tick) => tick + 1);
  const entries = useConversationInboxSnapshot('conversation');
  return (
    <output data-testid="snapshot">
      {entries.map((e) => e.message).join('|')}
    </output>
  );
}

function Owner() {
  const query = useConversationInbox('conversation');
  return <output data-testid="owner">{query.availability}</output>;
}

function mountPair(readerFirst: boolean) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  setClientCredentialResolver(() => ({
    origin: authority.current.apiBase,
    requestAuthority: authority.current,
  }));
  render(
    <QueryClientProvider client={client}>
      {readerFirst && <SnapshotProbe />}
      <ConversationInboxMessages
        conversationId="conversation"
        sessionId="session"
        messages={[]}
      />
      <Owner />
      {!readerFirst && <SnapshotProbe />}
    </QueryClientProvider>,
  );
  return client;
}

for (const readerFirst of [false, true]) {
  test(`an event-stream invalidation refetches through the list's own read with a snapshot reader mounted ${readerFirst ? 'before' : 'after'} it`, async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response([entry('queued', `call-${++calls}`)])),
    );
    // The library reports a missing or skipped query function through
    // console.error, and the browser journeys fail on any console error.
    const consoleError = vi.spyOn(console, 'error');
    const client = mountPair(readerFirst);
    await waitFor(() =>
      expect(screen.getByTestId('snapshot').textContent).toBe('call-1'),
    );
    const before = calls;
    act(() => readerRerender.run());
    // The list's query must never pass through an error state: the notice
    // above the composer renders from the first one.
    const errors: unknown[] = [];
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.query.state.error) errors.push(event.query.state.error);
    });
    await act(async () => {
      await client.invalidateQueries({ queryKey: SCOPE_PREFIX });
    });
    unsubscribe();
    expect(errors).toEqual([]);
    expect(calls).toBe(before + 1);
    expect(screen.queryByText(/load inbox entries/)).toBeNull();
    const query = client
      .getQueryCache()
      .find({ queryKey: [...SCOPE_PREFIX, 'conversation'], exact: true });
    expect(query?.state.error).toBeNull();
    expect(query?.state.status).toBe('success');
    await waitFor(() =>
      expect(screen.getByTestId('snapshot').textContent).toBe(`call-${calls}`),
    );
    expect(screen.queryByText(/load inbox entries/)).toBeNull();
    expect(screen.getByTestId('owner').textContent).toBe('available');
    expect(
      consoleError.mock.calls.filter((call) =>
        /queryFn/i.test(String(call[0])),
      ),
    ).toEqual([]);
    consoleError.mockRestore();
  });
}

test('a snapshot reader mounted alone neither fetches nor errors on invalidation', async () => {
  const fetchMock = vi.fn(async () => response([entry('queued', 'x')]));
  vi.stubGlobal('fetch', fetchMock);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  const consoleError = vi.spyOn(console, 'error');
  render(
    <QueryClientProvider client={client}>
      <SnapshotProbe />
    </QueryClientProvider>,
  );
  await act(async () => {
    await client.invalidateQueries({ queryKey: SCOPE_PREFIX });
  });
  expect(fetchMock).not.toHaveBeenCalled();
  // The reader registers nothing: with no list mounted there is no query.
  expect(
    client
      .getQueryCache()
      .find({ queryKey: [...SCOPE_PREFIX, 'conversation'], exact: true }),
  ).toBeUndefined();
  expect(screen.getByTestId('snapshot').textContent).toBe('');
  expect(
    consoleError.mock.calls.filter((call) => /queryFn/i.test(String(call[0]))),
  ).toEqual([]);
  consoleError.mockRestore();
});

test("a snapshot reader shows the list's entries only while the list is mounted", async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response([entry('queued', 'held')])),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  setClientCredentialResolver(() => ({
    origin: authority.current.apiBase,
    requestAuthority: authority.current,
  }));
  function Pair({ list }: { list: boolean }) {
    return (
      <QueryClientProvider client={client}>
        <SnapshotProbe />
        {list && <Owner />}
      </QueryClientProvider>
    );
  }
  const view = render(<Pair list />);
  await waitFor(() =>
    expect(screen.getByTestId('snapshot').textContent).toBe('held'),
  );
  // The list's read is the only one keeping these entries current, so the
  // reader does not go on showing them once it is gone.
  view.rerender(<Pair list={false} />);
  await waitFor(() =>
    expect(screen.getByTestId('snapshot').textContent).toBe(''),
  );
  view.rerender(<Pair list />);
  await waitFor(() =>
    expect(screen.getByTestId('snapshot').textContent).toBe('held'),
  );
});

test('creating and discarding a pending inbox read does not redraw its parent dock', () => {
  const client = new QueryClient();
  clients.push(client);
  let renders = 0;
  function Dock() {
    renders++;
    const entries = useConversationInboxSnapshot('conversation');
    return <output data-testid="held-count">{entries.length}</output>;
  }
  render(
    <QueryClientProvider client={client}>
      <Dock />
    </QueryClientProvider>,
  );
  const before = renders;
  const queryKey = inboxQueryKey(authority.current, 'conversation');
  const cache = client.getQueryCache();
  // A lazy list can start rendering, suspend, then lose its unobserved
  // query before it commits. A redraw of the parent restarts that cycle.
  act(() => {
    cache.build(client, { queryKey, gcTime: 0 });
  });
  expect(client.getQueryState(queryKey)?.status).toBe('pending');
  act(() => client.removeQueries({ queryKey, exact: true }));
  expect(client.getQueryState(queryKey)).toBeUndefined();
  expect(renders).toBe(before);

  act(() => {
    client.setQueryData(queryKey, [entry('queued', 'held')]);
  });
  expect(screen.getByTestId('held-count').textContent).toBe('1');
  act(() => client.removeQueries({ queryKey, exact: true }));
  expect(screen.getByTestId('held-count').textContent).toBe('0');
});

function Composer() {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [edit, setEdit] = useState<string>();
  return (
    <>
      <div ref={setTarget} />
      <textarea
        value={edit ?? 'Another draft'}
        onChange={(e) => setEdit(e.target.value)}
      />
      <div ref={setToolbar} />
      <ConversationInboxMessages
        conversationId="conversation"
        sessionId="session"
        messages={[]}
        nextFirst
        queueToolbar={toolbar}
        composerEdit={{
          target,
          text: edit,
          start: setEdit,
          finish: () => setEdit(undefined),
          setSaving: () => {},
        }}
      />
    </>
  );
}

test('a failed Send again leaves the message in the open queue', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  setClientCredentialResolver(() => ({
    origin: authority.current.apiBase,
    requestAuthority: authority.current,
  }));
  const original = {
    ...entry('refused', 'old'),
    message: 'Read the map',
    ownedByCaller: true,
    canResend: true,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'POST'
        ? Response.json({ success: false, error: 'Conflict' }, { status: 409 })
        : Response.json({
            success: true,
            data: { queueControls: true, entries: [original] },
          }),
    ),
  );
  render(
    <QueryClientProvider client={client}>
      <Composer />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Not sent · 1' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Send now' }));
  expect(
    await screen.findByText('Couldn’t send. Your message is still here.'),
  ).toBeTruthy();
  expect(screen.getByText('Read the map')).toBeTruthy();
  expect(screen.getByDisplayValue('Another draft')).toBeTruthy();
});

test('an edited resend keeps its files and separate draft through a failed send, then replaces the notice only on acceptance', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  setClientCredentialResolver(() => ({
    origin: authority.current.apiBase,
    requestAuthority: authority.current,
  }));
  const original = {
    ...entry('refused', 'old'),
    message: 'Read this',
    ownedByCaller: true,
    canResend: true,
    attachments: [
      { kind: 'file', name: 'notes.txt', size: 12, mimeType: 'text/plain' },
    ],
  };
  const attempts: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') {
        attempts.push(JSON.parse(String(init.body)));
        if (attempts.length === 1)
          return Response.json(
            {
              success: false,
              code: 'attachment_unavailable',
              error: '“notes.txt” is missing. Nothing was sent.',
            },
            { status: 409 },
          );
        return Response.json({
          success: true,
          data: { clientTurnId: 'replacement' },
        });
      }
      return Response.json({
        success: true,
        data: {
          queueControls: true,
          entries:
            attempts.length < 2
              ? [original]
              : [
                  {
                    ...entry('queued', 'replacement'),
                    message: 'Read the map',
                  },
                ],
        },
      });
    }),
  );
  render(
    <QueryClientProvider client={client}>
      <Composer />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Not sent · 1' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'More message actions' }),
  );
  fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
  expect(await screen.findByDisplayValue('Read this')).toBeTruthy();
  expect(screen.getByText('notes.txt')).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: 'Read the map' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
  expect(await screen.findByText(/notes.txt.*missing/)).toBeTruthy();
  expect(screen.getByDisplayValue('Read the map')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
  expect(await screen.findByDisplayValue('Another draft')).toBeTruthy();
  expect(await screen.findByText('Read the map')).toBeTruthy();
  const expected = {
    kind: 'resend',
    key: 'old',
    previous: 'Read this',
    message: 'Read the map',
  };
  expect(attempts).toEqual([expected, expected]);
});
