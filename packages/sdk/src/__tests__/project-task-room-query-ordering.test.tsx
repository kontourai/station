/** @vitest-environment jsdom */

import type { ProjectTaskRoomBrowserHistory } from '@kontourai/station-contracts/project-task-room-browser';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { type ReactNode, useLayoutEffect, useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

const feedbackAppend = vi.hoisted(() => vi.fn());
const historyRead = vi.hoisted(() => vi.fn());
const discover = vi.hoisted(() => vi.fn());

let resolveDocument: ((value: unknown) => void) | undefined;
let documentSignal: AbortSignal | undefined;
const documentRequests: Array<{
  init: RequestInit;
  resolve(value: unknown): void;
}> = [];
type StreamCallbacks = {
  onError?(error: unknown): void;
  onCheckpoint?(id: string): void;
  onConnectionCreated?(id: string): void;
  onConnectionClosed?(id: string): void;
  onEvent(event: { kind: string; value?: unknown }): void;
};
let callbacks: StreamCallbacks | undefined;
const streamConnections: Array<{
  taskId: string;
  callbacks: StreamCallbacks;
  close: ReturnType<typeof vi.fn>;
}> = [];

vi.mock('../api', () => ({ _getApiBase: async () => 'https://station.test' }));
vi.mock('../client/project-task-rooms', () => ({
  ProjectTaskRoomProtocolError: class ProjectTaskRoomProtocolError extends Error {},
  fetchProjectTaskRoomDocument: (
    _base: string,
    _task: string,
    _cursor: unknown,
    init: RequestInit,
  ) =>
    new Promise((resolve) => {
      documentSignal = init.signal as AbortSignal;
      resolveDocument = resolve;
      documentRequests.push({ init, resolve });
    }),
  subscribeProjectTaskRoomEvents: (
    _base: string,
    taskId: string,
    input: StreamCallbacks,
  ) => {
    callbacks = input;
    let complete!: () => void;
    const completed = new Promise<void>((resolve) => {
      complete = resolve;
    });
    const close = vi.fn(complete);
    streamConnections.push({ taskId, callbacks: input, close });
    return { close, restart: vi.fn(), completed };
  },
  parseAuthoritativeProjectTaskRoomDocumentEvent: (value: any) =>
    value?.kind === 'committed'
      ? { kind: 'snapshot', revision: value.revision, text: value.text }
      : value?.kind === 'gap'
        ? value
        : undefined,
  parseProjectTaskRoomDocumentResponse: (value: any) => value,
  parseProjectTaskRoomBrowserLiveSnapshot: () => undefined,
  appendProjectTaskRoomHumanMessage: vi.fn(),
  appendProjectTaskRoomOutputFeedback: feedbackAppend,
  commandProjectTaskRoomLive: vi.fn(),
  discoverProjectTaskRoom: discover,
  fetchProjectTaskRoomHistory: historyRead,
  planProjectTaskRoomEdit: vi.fn(),
  submitProjectTaskRoomBatch: vi.fn(),
}));

import {
  adoptCommittedProjectTaskRoomDocument,
  commandProjectTaskRoomLive,
  ProjectTaskRoomProtocolError,
  projectTaskRoomQueries,
  refetchAuthoritativeProjectTaskRoomDocument,
  useAppendProjectTaskRoomOutputFeedbackMutation,
  useCommandProjectTaskRoomLiveMutation,
  useProjectTaskRoomDiscoveryQuery,
  useProjectTaskRoomDocumentQuery,
  useProjectTaskRoomHistoryQuery,
  useProjectTaskRoomStream,
} from '../query-domains/projectTaskRooms';

afterEach(() => {
  resolveDocument = undefined;
  documentSignal = undefined;
  documentRequests.splice(0);
  callbacks = undefined;
  streamConnections.splice(0);
});

test.each(['in-flight', 'failed'] as const)(
  'a history page retains explicit recovery when a snapshot arrives while %s',
  async (phase) => {
    const first: ProjectTaskRoomBrowserHistory = {
      kind: 'available',
      records: [
        {
          sequence: 1,
          actor: { kind: 'human', label: 'Owner' },
          body: { kind: 'human-message', text: 'Already admitted' },
          integrity: 'L0',
          digests: { proposal: 'a'.repeat(64), checkpoint: 'b'.repeat(64) },
        },
      ],
      checkpoint: {
        throughSeq: 1,
        checkpointDigest: 'b'.repeat(64),
        retainedAnchorSeq: 0,
        retainedAnchorDigest: 'c'.repeat(64),
      },
      hasMore: true,
      nextCursor: 'next-page',
      integrity: 'L0',
    };
    const second: ProjectTaskRoomBrowserHistory = {
      ...first,
      records: [],
      hasMore: false,
    };
    let rejectPage!: (error: Error) => void;
    historyRead
      .mockReset()
      .mockRejectedValue(new Error('Unexpected extra history read'))
      .mockResolvedValueOnce(first)
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectPage = reject;
          }),
      )
      .mockResolvedValueOnce(second);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: 2, retryDelay: 0 } },
    });
    const view = renderHook(
      () => {
        useProjectTaskRoomStream('paged-task');
        return useProjectTaskRoomHistoryQuery('paged-task');
      },
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    try {
      await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
      let pending!: Promise<unknown>;
      act(() => {
        pending = view.result.current.fetchNextPage();
      });
      await waitFor(() => expect(rejectPage).toBeDefined());
      await waitFor(() => expect(callbacks).toBeDefined());
      if (phase === 'in-flight') {
        await act(async () => {
          callbacks!.onEvent({ kind: 'room', value: {} });
          callbacks!.onEvent({ kind: 'snapshot', value: {} });
        });
        expect(historyRead).toHaveBeenCalledTimes(2);
      }
      await act(async () => {
        rejectPage(new Error('History unavailable'));
        await pending;
      });
      await waitFor(() =>
        expect(view.result.current.isFetchNextPageError).toBe(true),
      );
      expect(historyRead).toHaveBeenCalledTimes(2);
      expect(view.result.current.data?.pages).toEqual([first]);
      await waitFor(() => expect(callbacks).toBeDefined());
      await act(async () => {
        callbacks!.onEvent({ kind: 'room', value: {} });
        callbacks!.onEvent({ kind: 'snapshot', value: {} });
      });
      expect(
        client.getQueryState(
          projectTaskRoomQueries.history('paged-task').queryKey,
        )?.isInvalidated,
      ).toBe(true);
      expect(view.result.current.isFetchNextPageError).toBe(true);
      expect(historyRead).toHaveBeenCalledTimes(2);
      expect(
        client.getQueryData(
          projectTaskRoomQueries.history('paged-task').queryKey,
        ),
      ).toEqual(view.result.current.data);
      await act(() => view.result.current.fetchNextPage());
      await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
      expect(view.result.current.data?.pages).toEqual([first, second]);
      expect(historyRead).toHaveBeenCalledTimes(3);
    } finally {
      view.unmount();
      client.clear();
    }
  },
);

test('a disabled history read ignores stream progress, reads once when enabled, and is not retried after a refusal', async () => {
  const refusal = Object.assign(new Error('Room not found'), { status: 404 });
  historyRead.mockReset().mockRejectedValue(refusal);
  const client = new QueryClient();
  const view = renderHook(
    ({ enabled }) => {
      useProjectTaskRoomStream('held-task');
      return useProjectTaskRoomHistoryQuery('held-task', { enabled });
    },
    {
      initialProps: { enabled: false },
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  try {
    const progress = () =>
      act(async () => {
        callbacks!.onEvent({ kind: 'room', value: {} });
        callbacks!.onEvent({ kind: 'snapshot', value: {} });
      });
    await waitFor(() => expect(callbacks).toBeDefined());
    await progress();
    expect(historyRead).not.toHaveBeenCalled();

    view.rerender({ enabled: true });
    await waitFor(() => expect(view.result.current.error).toBe(refusal));
    await progress();
    expect(historyRead).toHaveBeenCalledTimes(1);
    expect(
      client.getQueryState(projectTaskRoomQueries.history('held-task').queryKey)
        ?.error,
    ).toBe(refusal);
  } finally {
    view.unmount();
    client.clear();
  }
});

test('committed settlement replaces only its exact observed document object', () => {
  const client = new QueryClient();
  const observed = { kind: 'snapshot' as const, revision: 'rev1', text: 'one' };
  client.setQueryData(
    projectTaskRoomQueries.document('task-1').queryKey,
    observed,
  );

  const adoption = adoptCommittedProjectTaskRoomDocument(
    client,
    'task-1',
    observed,
    { kind: 'committed', revision: 'rev2', text: 'two' },
  );

  expect(adoption).toEqual({ kind: 'snapshot', revision: 'rev2', text: 'two' });
  if (!adoption) throw new Error('expected cache adoption');
  expect(
    client.getQueryData(projectTaskRoomQueries.document('task-1').queryKey),
  ).toEqual(adoption);
});

test('committed settlement reuses a matching stream document', () => {
  const client = new QueryClient();
  const observed = { kind: 'snapshot' as const, revision: 'rev1', text: 'one' };
  const stream = { kind: 'delta' as const, revision: 'rev2', text: 'two' };
  client.setQueryData(
    projectTaskRoomQueries.document('task-1').queryKey,
    stream,
  );

  const adoption = adoptCommittedProjectTaskRoomDocument(
    client,
    'task-1',
    observed,
    { kind: 'committed', revision: 'rev2', text: 'receipt two' },
  );

  expect(adoption).toBe(stream);
  expect(
    client.getQueryData(projectTaskRoomQueries.document('task-1').queryKey),
  ).toBe(stream);
});

test('committed settlement preserves a stream document that changed during the batch', () => {
  const client = new QueryClient();
  const observed = { kind: 'snapshot' as const, revision: 'rev1', text: 'one' };
  const stream = {
    kind: 'snapshot' as const,
    revision: 'opaque-next',
    text: 'three',
  };
  client.setQueryData(
    projectTaskRoomQueries.document('task-1').queryKey,
    stream,
  );

  const adoption = adoptCommittedProjectTaskRoomDocument(
    client,
    'task-1',
    observed,
    { kind: 'committed', revision: 'opaque-commit', text: 'two' },
  );

  expect(adoption).toBe(stream);
  expect(
    client.getQueryData(projectTaskRoomQueries.document('task-1').queryKey),
  ).toBe(stream);
});

test.each([
  { label: 'gap', value: { kind: 'gap', floor: 'rev1' } },
  { label: 'unavailable', value: { kind: 'unavailable' } },
  { label: 'missing', value: undefined },
  { label: 'invalid custom object', value: { kind: 'snapshot', revision: 2 } },
])(
  'committed settlement requires refetch for $label cache truth',
  ({ value }) => {
    const client = new QueryClient();
    const observed = {
      kind: 'snapshot' as const,
      revision: 'rev1',
      text: 'one',
    };
    if (value !== undefined)
      client.setQueryData(
        projectTaskRoomQueries.document('task-1').queryKey,
        value,
      );

    const adoption = adoptCommittedProjectTaskRoomDocument(
      client,
      'task-1',
      observed,
      { kind: 'committed', revision: 'rev2', text: 'two' },
    );

    expect(adoption).toBeUndefined();
    expect(
      client.getQueryData(projectTaskRoomQueries.document('task-1').queryKey),
    ).toBe(value);
  },
);

test('a transport protocol error recovers through the authoritative no-cache read', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const rendered = renderHook(
    () => {
      const document = useProjectTaskRoomDocumentQuery('task-1');
      useProjectTaskRoomStream('task-1');
      return document.data;
    },
    { wrapper },
  );
  await waitFor(() => expect(callbacks).toBeDefined());
  await waitFor(() => expect(documentRequests).toHaveLength(1));
  documentRequests[0]?.resolve({
    kind: 'snapshot',
    revision: 'baseline',
    text: 'baseline',
  });
  await waitFor(() =>
    expect(rendered.result.current).toMatchObject({ revision: 'baseline' }),
  );

  act(() =>
    callbacks!.onError?.(
      new ProjectTaskRoomProtocolError('Malformed room SSE event'),
    ),
  );
  await waitFor(() => expect(documentRequests).toHaveLength(2));
  expect(
    client.getQueryData(projectTaskRoomQueries.document('task-1').queryKey),
  ).toEqual({ kind: 'unavailable' });
  expect(documentRequests[1]?.init.headers).toEqual({
    'Cache-Control': 'no-cache',
  });
  documentRequests[1]?.resolve({
    kind: 'snapshot',
    revision: 'recovered',
    text: 'recovered text',
  });

  await waitFor(() =>
    expect(rendered.result.current).toMatchObject({ revision: 'recovered' }),
  );
});

test('committed settlement treats accessor and custom-prototype cache values as a refetch boundary', () => {
  const accessor = Object.defineProperty({}, 'kind', {
    get: () => {
      throw new Error('cache accessor must not run');
    },
  });
  const customObject = Object.assign(Object.create({}), {
    kind: 'invalid',
  });
  for (const value of [accessor, customObject]) {
    const client = new QueryClient();
    const observed = {
      kind: 'snapshot' as const,
      revision: 'rev1',
      text: 'one',
    };
    client.setQueryData(
      projectTaskRoomQueries.document('task-1').queryKey,
      value,
    );

    expect(
      adoptCommittedProjectTaskRoomDocument(client, 'task-1', observed, {
        kind: 'committed',
        revision: 'rev2',
        text: 'two',
      }),
    ).toBeUndefined();
    expect(
      client.getQueryData(projectTaskRoomQueries.document('task-1').queryKey),
    ).toBe(value);
  }
});

test('authoritative refetch bypasses a fresh canonical cache entry with no-cache headers', async () => {
  const client = new QueryClient();
  client.setQueryData(projectTaskRoomQueries.document('task-1').queryKey, {
    kind: 'snapshot',
    revision: 'cached',
    text: 'cached text',
  });

  const refreshed = refetchAuthoritativeProjectTaskRoomDocument(
    client,
    'task-1',
  );
  await waitFor(() => expect(documentRequests).toHaveLength(1));
  expect(documentRequests[0]?.init.headers).toEqual({
    'Cache-Control': 'no-cache',
  });
  documentRequests[0]?.resolve({
    kind: 'snapshot',
    revision: 'fresh',
    text: 'fresh text',
  });

  await expect(refreshed).resolves.toEqual({
    kind: 'snapshot',
    revision: 'fresh',
    text: 'fresh text',
  });
});

test('authoritative refetch cancels an ordinary in-flight canonical GET instead of joining it', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  let ordinarySignal: AbortSignal | undefined;
  void client
    .fetchQuery({
      queryKey: projectTaskRoomQueries.document('task-1').queryKey,
      queryFn: ({ signal }) => {
        ordinarySignal = signal;
        return new Promise(() => {});
      },
    })
    .catch(() => {});
  await waitFor(() => expect(ordinarySignal).toBeDefined());

  const refreshed = refetchAuthoritativeProjectTaskRoomDocument(
    client,
    'task-1',
  );
  await waitFor(() => expect(ordinarySignal?.aborted).toBe(true));
  await waitFor(() => expect(documentRequests).toHaveLength(1));
  documentRequests[0]?.resolve({
    kind: 'snapshot',
    revision: 'authoritative',
    text: 'authoritative text',
  });

  await expect(refreshed).resolves.toEqual({
    kind: 'snapshot',
    revision: 'authoritative',
    text: 'authoritative text',
  });
});

test('a committed SSE cancels an authoritative GET and preserves its newer canonical cache', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  renderHook(
    () => {
      useProjectTaskRoomStream('task-1');
    },
    { wrapper },
  );
  await waitFor(() => expect(callbacks).toBeDefined());

  const refreshed = refetchAuthoritativeProjectTaskRoomDocument(
    client,
    'task-1',
  );
  const settled = refreshed.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  await waitFor(() => expect(documentRequests).toHaveLength(1));
  callbacks!.onEvent({
    kind: 'document',
    value: { kind: 'committed', revision: 'rev3', text: 'three' },
  });
  await waitFor(() =>
    expect(documentRequests[0]?.init.signal?.aborted).toBe(true),
  );
  documentRequests[0]?.resolve({
    kind: 'snapshot',
    revision: 'rev2',
    text: 'two',
  });
  expect(await settled).toEqual({
    value: { kind: 'snapshot', revision: 'rev3', text: 'three' },
  });

  expect(
    client.getQueryData(projectTaskRoomQueries.document('task-1').queryKey),
  ).toEqual({ kind: 'snapshot', revision: 'rev3', text: 'three' });
});

test.each(['unchanged', 'gap'] as const)(
  'cancelled recovery does not adopt %s cache data',
  async (replacement) => {
    const client = new QueryClient();
    const queryKey = projectTaskRoomQueries.document('task-1').queryKey;
    client.setQueryData(queryKey, {
      kind: 'snapshot',
      revision: 'old',
      text: 'old text',
    });
    const refreshed = refetchAuthoritativeProjectTaskRoomDocument(
      client,
      'task-1',
    );
    const settled = refreshed.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await waitFor(() => expect(documentRequests).toHaveLength(1));
    if (replacement === 'gap')
      client.setQueryData(queryKey, { kind: 'gap', floor: 'new' });
    await client.cancelQueries({ queryKey }, { revert: false, silent: true });
    expect(await settled).toEqual({ error: expect.any(Error) });
  },
);

test('initial SSE snapshot cancels the older GET before cache publication and preserves mounted editor text', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const rendered = renderHook(
    () => {
      const document = useProjectTaskRoomDocumentQuery('task-1');
      const [editorText, setEditorText] = useState('');
      useProjectTaskRoomStream('task-1', {
        onAuthoritativeDocument: (next) => setEditorText(next.text),
      });
      return { document: document.data, editorText };
    },
    { wrapper },
  );
  await waitFor(() => expect(callbacks).toBeDefined());
  await waitFor(() => expect(documentRequests).toHaveLength(1));

  act(() =>
    callbacks!.onEvent({
      kind: 'snapshot',
      value: {
        document: {
          kind: 'snapshot',
          revision: 'stream-new',
          text: 'new editor text',
        },
      },
    }),
  );
  expect(documentRequests[0]?.init.signal?.aborted).toBe(true);
  expect(
    client.getQueryData(projectTaskRoomQueries.document('task-1').queryKey),
  ).toEqual({
    kind: 'snapshot',
    revision: 'stream-new',
    text: 'new editor text',
  });
  documentRequests[0]?.resolve({
    kind: 'snapshot',
    revision: 'http-old',
    text: 'old editor text',
  });
  await Promise.resolve();

  await waitFor(() =>
    expect(rendered.result.current.editorText).toBe('new editor text'),
  );
  expect(rendered.result.current.document).toEqual({
    kind: 'snapshot',
    revision: 'stream-new',
    text: 'new editor text',
  });
});

test.each([
  ['duplicate', { kind: 'duplicate', revision: 'rev-duplicate' }],
  ['malformed', { kind: 'unexpected' }],
] as const)(
  'an active document observer recovers a %s event through the no-cache authoritative read',
  async (_label, value) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const rendered = renderHook(
      () => {
        const document = useProjectTaskRoomDocumentQuery('task-1');
        useProjectTaskRoomStream('task-1');
        return document.data;
      },
      { wrapper },
    );
    await waitFor(() => expect(callbacks).toBeDefined());
    await waitFor(() => expect(documentRequests).toHaveLength(1));
    documentRequests[0]?.resolve({
      kind: 'snapshot',
      revision: 'baseline',
      text: 'baseline',
    });
    await waitFor(() =>
      expect(rendered.result.current).toMatchObject({ revision: 'baseline' }),
    );

    act(() => callbacks!.onEvent({ kind: 'document', value }));
    await waitFor(() => expect(documentRequests).toHaveLength(2));
    expect(documentRequests[1]?.init.headers).toEqual({
      'Cache-Control': 'no-cache',
    });
    documentRequests[1]?.resolve({
      kind: 'snapshot',
      revision: 'recovered',
      text: 'recovered text',
    });

    await waitFor(() =>
      expect(rendered.result.current).toEqual({
        kind: 'snapshot',
        revision: 'recovered',
        text: 'recovered text',
      }),
    );
  },
);

test('a burst of events reads the Task and its history once more, after the reading that was under way', async () => {
  const waiting: Record<'graph' | 'history', ((value: unknown) => void)[]> = {
    graph: [],
    history: [],
  };
  const read = (kind: 'graph' | 'history') => () =>
    new Promise((resolve) => {
      waiting[kind].push(resolve);
    });
  const client = new QueryClient();
  const view = renderHook(
    () => {
      useProjectTaskRoomStream('busy-task');
      useQuery({
        queryKey: ['task-graph', 'busy-task'],
        queryFn: read('graph'),
      });
      useQuery({
        queryKey: projectTaskRoomQueries.history('busy-task').queryKey,
        queryFn: read('history'),
      });
    },
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  const answer = async (value: string) =>
    act(async () => {
      for (const kind of ['graph', 'history'] as const)
        waiting[kind][waiting[kind].length - 1](value);
    });
  try {
    await waitFor(() => expect(callbacks).toBeDefined());
    await answer('opened');
    await act(async () => {
      for (let n = 0; n < 12; n += 1)
        callbacks!.onEvent({ kind: 'room', value: {} });
    });
    expect(waiting.graph).toHaveLength(2);
    expect(waiting.history).toHaveLength(2);
    await answer('as it was at the first event');
    await waitFor(() => expect(waiting.graph).toHaveLength(3));
    await waitFor(() => expect(waiting.history).toHaveLength(3));
    await answer('with the last event');
    expect(client.getQueryData(['task-graph', 'busy-task'])).toBe(
      'with the last event',
    );
    expect(waiting.graph).toHaveLength(3);
    expect(waiting.history).toHaveLength(3);
  } finally {
    view.unmount();
    client.clear();
  }
});

test('applies a parsed accepted document synchronously without a recovery refetch', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const applied: Array<{ revision: string; beforeReturn: boolean }> = [];
  let returned = false;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  renderHook(
    () => {
      useProjectTaskRoomStream('task-1', {
        onAuthoritativeDocument: (document) =>
          applied.push({
            revision: document.revision,
            beforeReturn: !returned,
          }),
      });
    },
    { wrapper },
  );
  await waitFor(() => expect(callbacks).toBeDefined());

  callbacks!.onEvent({
    kind: 'document',
    value: { kind: 'committed', revision: 'rev2', text: 'two' },
  });
  returned = true;

  expect(applied).toEqual([{ revision: 'rev2', beforeReturn: true }]);
  expect(documentRequests).toHaveLength(0);
  expect(invalidate).not.toHaveBeenCalled();
  expect(
    client.getQueryData(projectTaskRoomQueries.document('task-1').queryKey),
  ).toEqual({ kind: 'snapshot', revision: 'rev2', text: 'two' });
});

test('isolates throwing document observers without delaying cache normalization', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rawObserver = vi.fn(() => {
    throw new Error('raw observer failed');
  });
  const authoritativeObserver = vi.fn(() => {
    throw new Error('authoritative observer failed');
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  renderHook(
    () => {
      useProjectTaskRoomStream('task-1', {
        onDocument: rawObserver,
        onAuthoritativeDocument: authoritativeObserver,
      });
    },
    { wrapper },
  );
  await waitFor(() => expect(callbacks).toBeDefined());

  expect(() =>
    callbacks!.onEvent({
      kind: 'document',
      value: { kind: 'committed', revision: 'rev2', text: 'two' },
    }),
  ).not.toThrow();

  expect(rawObserver).toHaveBeenCalledOnce();
  expect(authoritativeObserver).toHaveBeenCalledOnce();
  expect(
    client.getQueryData(projectTaskRoomQueries.document('task-1').queryKey),
  ).toEqual({ kind: 'snapshot', revision: 'rev2', text: 'two' });
});

test('observer mutation cannot alter authoritative cache truth', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const observer = vi.fn((document: { text: string }) => {
    document.text = 'observer-poisoned';
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  renderHook(
    () =>
      useProjectTaskRoomStream('task-1', { onAuthoritativeDocument: observer }),
    { wrapper },
  );
  await waitFor(() => expect(callbacks).toBeDefined());

  callbacks!.onEvent({
    kind: 'document',
    value: { kind: 'committed', revision: 'rev2', text: 'canonical' },
  });

  expect(observer).toHaveBeenCalledOnce();
  expect(
    client.getQueryData(projectTaskRoomQueries.document('task-1').queryKey),
  ).toEqual({ kind: 'snapshot', revision: 'rev2', text: 'canonical' });
});

test('rejects callbacks from the previous Task during the render-to-cleanup handoff', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const delivered: string[] = [];
  let injectedOldConnection = false;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const rendered = renderHook(
    ({ taskId }: { taskId: string }) => {
      useProjectTaskRoomStream(taskId, {
        onAuthoritativeDocument: (document) =>
          delivered.push(`${taskId}:document:${document.text}`),
        onCheckpoint: (id) => delivered.push(`${taskId}:checkpoint:${id}`),
        onTerminal: () => delivered.push(`${taskId}:terminal`),
      });
      // This is the review's exact window: Task B has committed and the stream
      // hook's layout fence has advanced, but Task A's passive cleanup has not
      // run yet. Hook layout effects execute in declaration order.
      useLayoutEffect(() => {
        if (
          taskId !== 'task-b' ||
          injectedOldConnection ||
          !streamConnections[0]
        )
          return;
        injectedOldConnection = true;
        streamConnections[0].callbacks.onCheckpoint?.('late-a');
        streamConnections[0].callbacks.onEvent({
          kind: 'document',
          value: { kind: 'committed', revision: 'rev-a', text: 'task a' },
        });
        streamConnections[0].callbacks.onEvent({ kind: 'terminal' });
      }, [taskId]);
    },
    { initialProps: { taskId: 'task-a' }, wrapper },
  );
  await waitFor(() => expect(streamConnections).toHaveLength(1));

  rendered.rerender({ taskId: 'task-b' });

  expect(delivered).toEqual([]);
  expect(
    client.getQueryData(projectTaskRoomQueries.document('task-a').queryKey),
  ).toBeUndefined();
  await waitFor(() => expect(streamConnections).toHaveLength(2));
  streamConnections[1].callbacks.onEvent({
    kind: 'document',
    value: { kind: 'committed', revision: 'rev-b', text: 'task b' },
  });
  expect(delivered).toEqual(['task-b:document:task b']);
});

test('closes the originating lifecycle exactly once across Task and generation changes', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const lifecycle: string[] = [];
  const documents: string[] = [];
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const rendered = renderHook(
    ({ taskId, generation }: { taskId: string; generation: number }) =>
      useProjectTaskRoomStream(
        taskId,
        {
          onConnectionCreated: (id) =>
            lifecycle.push(`${taskId}:created:${id}`),
          onConnectionClosed: (id) => lifecycle.push(`${taskId}:closed:${id}`),
          onAuthoritativeDocument: (document) =>
            documents.push(`${taskId}:${document.text}`),
        },
        generation,
      ),
    {
      initialProps: { taskId: 'task-a', generation: 0 },
      wrapper,
    },
  );
  await waitFor(() => expect(streamConnections).toHaveLength(1));
  await waitFor(() => expect(lifecycle).toHaveLength(1));
  const firstId = lifecycle[0].split(':created:')[1];

  rendered.rerender({ taskId: 'task-b', generation: 0 });
  await waitFor(() => expect(streamConnections).toHaveLength(2));
  await waitFor(() =>
    expect(lifecycle).toEqual(
      expect.arrayContaining([
        `task-a:closed:${firstId}`,
        expect.stringMatching(/^task-b:created:task-b:/),
      ]),
    ),
  );
  expect(streamConnections[0].close).toHaveBeenCalledOnce();
  streamConnections[0].callbacks.onEvent({
    kind: 'document',
    value: { kind: 'committed', revision: 'late-a', text: 'late task a' },
  });
  expect(documents).toEqual([]);
  const secondCreated = lifecycle.find((entry) =>
    entry.startsWith('task-b:created:'),
  );
  const secondId = secondCreated?.split(':created:')[1];

  rendered.rerender({ taskId: 'task-b', generation: 1 });
  await waitFor(() => expect(streamConnections).toHaveLength(3));
  await waitFor(() => expect(lifecycle).toContain(`task-b:closed:${secondId}`));
  expect(streamConnections[1].close).toHaveBeenCalledOnce();
  expect(
    lifecycle.filter((entry) => entry === `task-a:closed:${firstId}`),
  ).toHaveLength(1);
  expect(
    lifecycle.filter((entry) => entry === `task-b:closed:${secondId}`),
  ).toHaveLength(1);
});

test('committed SSE cancels a deferred older GET and duplicate cannot regress cache', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  renderHook(
    () => {
      useProjectTaskRoomStream('task-1');
    },
    { wrapper },
  );
  void client
    .fetchQuery({
      queryKey: projectTaskRoomQueries.document('task-1').queryKey,
      queryFn: ({ signal }) => {
        documentSignal = signal;
        return new Promise((resolve) => {
          resolveDocument = resolve;
        });
      },
    })
    .catch(() => {});
  await waitFor(() => expect(callbacks).toBeDefined());
  await waitFor(() => expect(resolveDocument).toBeDefined());
  callbacks!.onEvent({
    kind: 'document',
    value: { kind: 'committed', revision: 'rev3', text: 'three' },
  });
  await waitFor(() =>
    expect(
      client.getQueryData(projectTaskRoomQueries.document('task-1').queryKey),
    ).toEqual({ kind: 'snapshot', revision: 'rev3', text: 'three' }),
  );
  expect(documentSignal?.aborted).toBe(true);
  resolveDocument!({ kind: 'snapshot', revision: 'rev2', text: 'two' });
  callbacks!.onEvent({
    kind: 'document',
    value: { kind: 'duplicate', revision: 'rev2', text: 'two' },
  });
  await Promise.resolve();
  expect(
    client.getQueryData(projectTaskRoomQueries.document('task-1').queryKey),
  ).toEqual({ kind: 'unavailable' });
  await waitFor(() => expect(documentRequests).toHaveLength(1));
  documentRequests[0].resolve({
    kind: 'snapshot',
    revision: 'rev3',
    text: 'three',
  });
  await waitFor(() =>
    expect(
      client.getQueryData(projectTaskRoomQueries.document('task-1').queryKey),
    ).toEqual({ kind: 'snapshot', revision: 'rev3', text: 'three' }),
  );
});

test('a gap revokes cached authority before its recovery GET settles', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const key = projectTaskRoomQueries.document('task-1').queryKey;
  client.setQueryData(key, { kind: 'snapshot', revision: 'old', text: 'old' });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  renderHook(() => useProjectTaskRoomStream('task-1'), { wrapper });
  await waitFor(() => expect(callbacks).toBeDefined());
  callbacks!.onEvent({
    kind: 'document',
    value: { kind: 'gap', floor: 'floor' },
  });
  expect(client.getQueryData(key)).toEqual({ kind: 'gap', floor: 'floor' });
  await waitFor(() => expect(documentRequests).toHaveLength(1));
  expect(client.getQueryData(key)).toEqual({ kind: 'gap', floor: 'floor' });
  documentRequests[0].resolve({
    kind: 'snapshot',
    revision: 'new',
    text: 'new',
  });
  await waitFor(() =>
    expect(client.getQueryData(key)).toMatchObject({ revision: 'new' }),
  );
});

test('a gap recovery GET cannot overwrite a later committed SSE', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  renderHook(
    () => {
      useProjectTaskRoomStream('task-1');
    },
    { wrapper },
  );
  void client
    .fetchQuery({
      queryKey: projectTaskRoomQueries.document('task-1').queryKey,
      queryFn: ({ signal }) => {
        documentSignal = signal;
        return new Promise((resolve) => {
          resolveDocument = resolve;
        });
      },
    })
    .catch(() => {});
  await waitFor(() => expect(callbacks).toBeDefined());
  await waitFor(() => expect(resolveDocument).toBeDefined());
  callbacks!.onEvent({
    kind: 'document',
    value: { kind: 'gap', floor: 'rev1' },
  });
  callbacks!.onEvent({
    kind: 'document',
    value: { kind: 'committed', revision: 'rev3', text: 'three' },
  });
  await waitFor(() => expect(documentSignal?.aborted).toBe(true));
  resolveDocument!({ kind: 'snapshot', revision: 'rev2', text: 'two' });
  await Promise.resolve();
  expect(
    client.getQueryData(projectTaskRoomQueries.document('task-1').queryKey),
  ).toEqual({ kind: 'snapshot', revision: 'rev3', text: 'three' });
});

test('a live command uses its captured Station and refuses a retired session before dispatch', async () => {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    () => useCommandProjectTaskRoomLiveMutation('task-1'),
    { wrapper },
  );
  let current = true;
  const requestScope = {
    apiBase: 'https://first.test',
    authorityKey: 'first',
    isCurrent: () => current,
  };
  const input = { command: 'depart' as const, requestScope };
  await hook.result.current.mutateAsync(input);
  expect(commandProjectTaskRoomLive).toHaveBeenCalledExactlyOnceWith(
    requestScope.apiBase,
    'task-1',
    { command: 'depart' },
    { requestScope },
  );
  current = false;
  await expect(hook.result.current.mutateAsync(input)).rejects.toThrow(
    'Task room connection changed',
  );
  expect(commandProjectTaskRoomLive).toHaveBeenCalledTimes(1);
  hook.unmount();
  client.clear();
});

test('feedback loses delivery authority without adopting an old connection settlement', async () => {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  let current = true;
  let settle!: (value: unknown) => void;
  feedbackAppend.mockImplementation(
    () =>
      new Promise((resolve) => {
        settle = resolve;
      }),
  );
  const scope = {
    apiBase: 'https://first.test',
    authorityKey: 'first',
    isCurrent: () => current,
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    () =>
      useAppendProjectTaskRoomOutputFeedbackMutation(
        'task-1',
        '2026-10-01T00:00:00.000Z',
        scope,
      ),
    { wrapper },
  );
  const input = {
    proposalId: 'same-statement',
    occurredAt: '2026-10-03T00:00:00.000Z',
    feedback: {
      kind: 'output-feedback' as const,
      target: {
        outputId: 'output-1',
        digest: `sha256:${'a'.repeat(64)}` as const,
        taskCreatedAt: '2026-10-01T00:00:00.000Z',
      },
      review: 'accepted' as const,
      text: 'Reviewed exact bytes',
    },
  };
  let waiting!: Promise<unknown>;
  act(() => {
    waiting = hook.result.current.mutateAsync(input);
  });
  const refused = expect(waiting).rejects.toThrow(
    'Connection changed after sending',
  );
  await waitFor(() => expect(feedbackAppend).toHaveBeenCalled());
  current = false;
  await act(async () => {
    settle({ kind: 'duplicate' });
    await refused;
  });
  expect(invalidate).not.toHaveBeenCalled();
  feedbackAppend.mockClear();
  await expect(hook.result.current.mutateAsync(input)).rejects.toThrow(
    'connection or Task identity',
  );
  expect(feedbackAppend).not.toHaveBeenCalled();
  hook.unmount();
  client.clear();
});

/** What the real client throws when Station refuses with this status. */
async function refusal(status: number, read: 'document' | 'room') {
  const client = await vi.importActual<
    typeof import('../client/project-task-rooms')
  >('../client/project-task-rooms');
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(JSON.stringify({ success: false, error: 'Refused' }), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
  try {
    return await (read === 'document'
      ? client.fetchProjectTaskRoomDocument('https://station.test', 't')
      : client.discoverProjectTaskRoom('https://station.test', 't')
    ).then(
      () => Promise.reject(new Error('expected a refusal')),
      (error: unknown) => error,
    );
  } finally {
    vi.unstubAllGlobals();
  }
}

test.each([
  { read: 'document', status: 503, reads: 2 },
  { read: 'document', status: 404, reads: 1 },
  { read: 'room', status: 503, reads: 2 },
  { read: 'room', status: 404, reads: 1 },
] as const)(
  'after a $status, the $read is read $reads time(s) in ten seconds',
  async ({ read, status, reads }) => {
    const error = await refusal(status, read);
    expect(error).toMatchObject({ status });
    let asked = 0;
    const answer = async () => {
      asked += 1;
      if (asked === 1) throw error;
      return read === 'document'
        ? { kind: 'snapshot', revision: 'r', text: 'back' }
        : { kind: 'existing' };
    };
    discover.mockImplementation(answer);
    const useRead: (taskId: string) => { isError: boolean } =
      read === 'document'
        ? useProjectTaskRoomDocumentQuery
        : useProjectTaskRoomDiscoveryQuery;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    try {
      const rendered = renderHook(() => useRead('t'), {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      });
      if (read === 'document') {
        await waitFor(() => expect(documentRequests).toHaveLength(1));
        documentRequests[0]!.resolve(answer());
      }
      await waitFor(() => expect(rendered.result.current.isError).toBe(true));
      await act(() => vi.advanceTimersByTimeAsync(10_500));
      if (read === 'document' && reads === 2) {
        expect(documentRequests).toHaveLength(2);
        documentRequests[1]!.resolve(answer());
      }
      expect(asked).toBe(reads);
      if (reads === 1) return;
      await waitFor(() => expect(rendered.result.current.isError).toBe(false));
      // Read again only while it is failing.
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(asked).toBe(2);
      if (read === 'document') expect(documentRequests).toHaveLength(2);
      rendered.unmount();
    } finally {
      client.clear();
      vi.useRealTimers();
    }
  },
);
