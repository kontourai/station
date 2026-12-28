/** @vitest-environment jsdom */

import type { ProjectTaskRoomBrowserLiveSnapshot } from '@kontourai/station-contracts/project-task-room-browser';
import { StationHttpError, setSseRelease } from '@kontourai/station-sdk/client';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useLayoutEffect, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { publishStationReachability } from '../hooks/useOwnFailure';

const mocks = vi.hoisted(() => ({
  scope: {
    apiBase: 'https://station.test',
    authorityKey: 'viewer',
    isCurrent: vi.fn(() => true),
  },
  command: vi.fn(),
  restart: vi.fn(),
  refetchDiscovery: vi.fn(
    async (): Promise<{ error: Error | null }> => ({
      error: null,
    }),
  ),
  streamGeneration: 0,
  stream: undefined as
    | {
        onRoom?(
          value: ProjectTaskRoomBrowserLiveSnapshot,
          opened?: boolean,
        ): void;
        onDocument?(value: unknown): void;
        onAuthoritativeDocument?(value: {
          kind: 'snapshot' | 'delta';
          revision: string;
          text: string;
        }): void;
        onTerminal?(): void;
      }
    | undefined,
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => mocks.scope,
}));
vi.mock('@kontourai/station-sdk/project-task-rooms', () => ({
  parseProjectTaskRoomDocumentResponse: (value: unknown) => value,
  useProjectTaskRoomDiscoveryQuery: () => ({
    data: { kind: 'existing', capabilities: { live: true } },
    refetch: mocks.refetchDiscovery,
  }),
  useCommandProjectTaskRoomLiveMutation: () => ({
    mutateAsync: mocks.command,
    isPending: false,
  }),
  useProjectTaskRoomStream: (
    _taskId: string,
    callbacks: NonNullable<typeof mocks.stream>,
    connectionGeneration = 0,
  ) => {
    mocks.stream = callbacks;
    mocks.streamGeneration = connectionGeneration;
    return mocks.restart;
  },
}));

import { CLIENT_DOCUMENT_SESSION_ID } from '../hooks/clientDocumentSession';
import { accessDoubt, settleAccessDoubt } from '../lib/accessDoubt';
import { onAccountChange } from '../lib/accountChange';
import {
  INTERACTIVE_WORKSPACE_STREAM_RESTART_EVENT,
  subscribeInteractiveWorkspacePerformanceMarks,
} from '../performance/interactive-workspace-performance-hooks';
import {
  ProjectTaskRoomProvider,
  useProjectTaskRoomContext,
} from '../workspace-panes/ProjectTaskRoomContext';

function snapshot(
  label: string,
  generation = 'generation-1',
): ProjectTaskRoomBrowserLiveSnapshot {
  return {
    generation,
    viewerActorId: 'actor-self',
    scope: { projectId: 'project-1', taskId: 'task-1' },
    state: 'active',
    participants: [
      {
        actor: { actorId: `actor-${label}`, kind: 'human', label },
        work: {
          sessionId: generation,
          workName: 'Project task work',
          workState: 'working',
          startedAt: 1,
        },
        publication: 'published',
      },
    ],
    panes: [],
    cursors: [],
    result: { outcome: 'updated' },
  };
}

function Consumer() {
  const room = useProjectTaskRoomContext('task-1');
  return (
    <div>
      <span>{room?.stream}</span>
      {room?.presenceError && <p role="alert">{room.presenceError}</p>}
      <span>{room?.ownActorId}</span>
      <span>{room?.live?.participants[0]?.actor.label ?? 'no-live'}</span>
      <button
        type="button"
        onClick={() => void room?.command({ command: 'join' })}
      >
        Command
      </button>
    </div>
  );
}

function DocumentConsumer() {
  const room = useProjectTaskRoomContext('task-1');
  const [revision, setRevision] = useState('none');
  useLayoutEffect(
    () => room?.subscribeDocument((document) => setRevision(document.revision)),
    [room],
  );
  return <span>{revision}</span>;
}

function ThrowingDocumentConsumer() {
  const room = useProjectTaskRoomContext('task-1');
  useLayoutEffect(
    () =>
      room?.subscribeDocument(() => {
        throw new Error('pane observer failed');
      }),
    [room],
  );
  return null;
}

beforeEach(() => {
  mocks.scope.isCurrent.mockReturnValue(true);
  mocks.command.mockReset().mockImplementation(async (command) => ({
    kind: 'available',
    snapshot: {
      ...snapshot('Alice'),
      result: { outcome: command.command === 'join' ? 'joined' : 'updated' },
    },
  }));
  mocks.restart.mockReset();
  mocks.refetchDiscovery.mockReset().mockResolvedValue({ error: null });
  mocks.stream = undefined;
  mocks.streamGeneration = 0;
});

test('restarts the diagnostic stream without a participant and unmount wins', () => {
  const view = render(
    <ProjectTaskRoomProvider taskId="task-1">
      <Consumer />
    </ProjectTaskRoomProvider>,
  );
  act(() =>
    window.dispatchEvent(
      new CustomEvent(INTERACTIVE_WORKSPACE_STREAM_RESTART_EVENT, {
        detail: 'task-1',
      }),
    ),
  );
  expect(mocks.restart).toHaveBeenCalledOnce();
  view.unmount();
  window.dispatchEvent(
    new CustomEvent(INTERACTIVE_WORKSPACE_STREAM_RESTART_EVENT, {
      detail: 'task-1',
    }),
  );
  expect(mocks.restart).toHaveBeenCalledOnce();
});
afterEach(() => vi.useRealTimers());

test('takes viewer identity from the server even when the participant is already published', () => {
  render(
    <ProjectTaskRoomProvider taskId="task-1">
      <Consumer />
    </ProjectTaskRoomProvider>,
  );
  act(() => mocks.stream?.onRoom?.(snapshot('self')));
  expect(screen.getByText('actor-self')).toBeTruthy();
  expect(screen.getByText('self')).toBeTruthy();
});

test('forwards parsed documents synchronously while the stream is current', () => {
  render(
    <ProjectTaskRoomProvider taskId="task-1">
      <DocumentConsumer />
    </ProjectTaskRoomProvider>,
  );

  act(() =>
    mocks.stream?.onAuthoritativeDocument?.({
      kind: 'delta',
      revision: 'revision-2',
      text: 'two',
    }),
  );
  expect(screen.getByText('revision-2')).toBeTruthy();
  act(() => mocks.stream?.onTerminal?.());
  act(() =>
    mocks.stream?.onAuthoritativeDocument?.({
      kind: 'delta',
      revision: 'revision-3',
      text: 'three',
    }),
  );
  expect(screen.getByText('revision-2')).toBeTruthy();
});

test('isolates a throwing document listener from sibling panes', () => {
  render(
    <ProjectTaskRoomProvider taskId="task-1">
      <ThrowingDocumentConsumer />
      <DocumentConsumer />
    </ProjectTaskRoomProvider>,
  );

  expect(() =>
    act(() =>
      mocks.stream?.onAuthoritativeDocument?.({
        kind: 'delta',
        revision: 'revision-2',
        text: 'two',
      }),
    ),
  ).not.toThrow();
  expect(screen.getByText('revision-2')).toBeTruthy();
});

test('heartbeats a joined viewer beyond the production live TTL', async () => {
  vi.useFakeTimers();
  mocks.command.mockResolvedValue({
    kind: 'available',
    generation: 'generation-1',
    snapshot: snapshot('self'),
  });
  render(
    <ProjectTaskRoomProvider taskId="task-1">
      <Consumer />
    </ProjectTaskRoomProvider>,
  );
  act(() => mocks.stream?.onRoom?.(snapshot('self')));
  await act(() => vi.advanceTimersByTimeAsync(31_000));
  expect(
    mocks.command.mock.calls.filter(
      ([command]) => command.command === 'heartbeat',
    ),
  ).toEqual([
    [
      {
        command: 'heartbeat',
        clientSessionId: CLIENT_DOCUMENT_SESSION_ID,
        requestScope: mocks.scope,
      },
    ],
    [
      {
        command: 'heartbeat',
        clientSessionId: CLIENT_DOCUMENT_SESSION_ID,
        requestScope: mocks.scope,
      },
    ],
    [
      {
        command: 'heartbeat',
        clientSessionId: CLIENT_DOCUMENT_SESSION_ID,
        requestScope: mocks.scope,
      },
    ],
  ]);
  // Heartbeats renew the server-side participant TTL; they do not recreate an
  // otherwise healthy SSE stream. Explicit reconnect diagnostics use restart.
  expect(mocks.streamGeneration).toBe(0);
  expect(screen.getByText('live')).toBeTruthy();
  expect(screen.getByText('self')).toBeTruthy();
});

test('does not heartbeat when the viewer has no joined participant', async () => {
  vi.useFakeTimers();
  render(
    <ProjectTaskRoomProvider taskId="task-1">
      <Consumer />
    </ProjectTaskRoomProvider>,
  );
  act(() => mocks.stream?.onRoom?.(snapshot('peer')));
  await act(() => vi.advanceTimersByTimeAsync(31_000));
  expect(
    mocks.command.mock.calls.filter(
      ([command]) => command.command === 'heartbeat',
    ),
  ).toEqual([]);
  expect(mocks.streamGeneration).toBe(0);
});

test('marks the exact server reconnect strategy without document content', () => {
  const marks: unknown[] = [];
  const unsubscribe = subscribeInteractiveWorkspacePerformanceMarks((event) =>
    marks.push(event),
  );
  render(
    <ProjectTaskRoomProvider taskId="task-1">
      <Consumer />
    </ProjectTaskRoomProvider>,
  );
  act(() =>
    mocks.stream?.onDocument?.({
      kind: 'delta',
      revision: `swsr-v1:${'a'.repeat(64)}`,
      diagnostic: true,
    }),
  );
  act(() => {
    mocks.stream?.onDocument?.({
      kind: 'delta',
      revision: `swsr-v1:${'a'.repeat(20_000)}`,
      diagnostic: true,
    });
    mocks.stream?.onDocument?.(
      Object.create({
        kind: 'gap',
        floor: `swsr-v1:${'b'.repeat(64)}`,
        diagnostic: true,
      }),
    );
  });
  expect(marks).toEqual([
    expect.objectContaining({
      kind: 'reconnect-strategy',
      mark: expect.objectContaining({
        taskId: 'task-1',
        strategy: 'delta',
        revision: `swsr-v1:${'a'.repeat(64)}`,
      }),
    }),
  ]);
  unsubscribe();
});

test('keeps SSE authoritative over delayed commands and makes terminal absorbing', async () => {
  let resolveOlder: ((value: unknown) => void) | undefined;
  mocks.command.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveOlder = resolve;
      }),
  );
  render(
    <ProjectTaskRoomProvider taskId="task-1">
      <Consumer />
    </ProjectTaskRoomProvider>,
  );
  act(() => mocks.stream?.onRoom?.(snapshot('initial')));
  fireEvent.click(screen.getByRole('button', { name: 'Command' }));
  act(() => mocks.stream?.onRoom?.(snapshot('newer')));
  await act(async () => {
    resolveOlder?.({
      kind: 'available',
      generation: 'generation-1',
      snapshot: snapshot('older'),
    });
    await Promise.resolve();
  });
  expect(screen.getByText('newer')).toBeTruthy();

  let resolveAfterTerminal: ((value: unknown) => void) | undefined;
  mocks.command.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveAfterTerminal = resolve;
      }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Command' }));
  act(() => mocks.stream?.onTerminal?.());
  await act(async () => {
    resolveAfterTerminal?.({
      kind: 'available',
      generation: 'generation-1',
      snapshot: snapshot('resurrected'),
    });
    await Promise.resolve();
  });
  act(() => mocks.stream?.onRoom?.(snapshot('queued-same-generation')));
  expect(screen.getByText('terminal')).toBeTruthy();
  expect(screen.getByText('no-live')).toBeTruthy();
  expect(screen.queryByText('resurrected')).toBeNull();
  expect(screen.queryByText('queued-same-generation')).toBeNull();
});

test.each([
  ['before it ever opened', undefined],
  ['after it had been open', 'generation-1'],
])(
  'a room refused %s works again when a later connection opens it',
  async (_, before) => {
    render(
      <ProjectTaskRoomProvider taskId="task-1">
        <Consumer />
      </ProjectTaskRoomProvider>,
    );
    if (before)
      act(() => mocks.stream?.onRoom?.(snapshot('first', before), true));
    act(() => mocks.stream?.onTerminal?.());
    expect(screen.getByText('terminal')).toBeTruthy();
    // Left over from the refused connection.
    act(() => mocks.stream?.onRoom?.(snapshot('left-over')));
    expect(screen.getByText('terminal')).toBeTruthy();

    mocks.command.mockClear();
    await act(async () => mocks.stream?.onRoom?.(snapshot('again'), true));
    expect(mocks.command).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'join' }),
    );
    expect(screen.getByText('live')).toBeTruthy();
    expect(screen.getByText('again')).toBeTruthy();
  },
);

test.each([
  ['the Task still answers', async () => ({ error: null }), false],
  [
    'the Station refuses',
    async () => ({ error: new StationHttpError(401, 'refused') }),
    false,
  ],
  [
    'the network fails',
    async () => ({ error: new TypeError('fetch failed') }),
    true,
  ],
  ['nothing answers', () => new Promise<never>(() => {}), true],
] as const)(
  'a closed room asks once, and is in doubt only without an answer: %s',
  async (_name, answer, doubted) => {
    vi.useFakeTimers();
    try {
      mocks.refetchDiscovery.mockImplementation(
        answer as typeof mocks.refetchDiscovery,
      );
      render(
        <ProjectTaskRoomProvider taskId="task-1">
          <Consumer />
        </ProjectTaskRoomProvider>,
      );
      await act(async () => {});
      act(() => mocks.stream?.onRoom?.(snapshot('live')));
      expect(mocks.refetchDiscovery).not.toHaveBeenCalled();
      mocks.command.mockClear();

      await act(async () => mocks.stream?.onTerminal?.());
      expect(screen.getByText('terminal')).toBeTruthy();
      expect(accessDoubt('this-station') !== undefined).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(accessDoubt('this-station') !== undefined).toBe(doubted);
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(mocks.refetchDiscovery).toHaveBeenCalledTimes(1);
      expect(mocks.command).not.toHaveBeenCalled();
    } finally {
      settleAccessDoubt('this-station');
      vi.useRealTimers();
    }
  },
);

test('opening the Task joins and publishes presence; pagehide and unmount depart', async () => {
  const view = render(
    <ProjectTaskRoomProvider taskId="task-1">
      <Consumer />
    </ProjectTaskRoomProvider>,
  );
  await act(async () => {});
  expect(mocks.command.mock.calls.map(([command]) => command.command)).toEqual([
    'join',
    'announce',
  ]);
  fireEvent(window, new Event('pagehide'));
  await act(async () => {});
  expect(mocks.command).toHaveBeenLastCalledWith({
    command: 'depart',
    clientSessionId: CLIENT_DOCUMENT_SESSION_ID,
    requestScope: mocks.scope,
  });
  mocks.command.mockClear();
  view.unmount();
  await act(async () => {});
  expect(mocks.command).toHaveBeenCalledTimes(1);
  expect(mocks.command).toHaveBeenLastCalledWith({
    command: 'depart',
    clientSessionId: CLIENT_DOCUMENT_SESSION_ID,
    requestScope: mocks.scope,
  });
});

test('every presence request names this tab, so closing it ends only its own', async () => {
  const view = render(
    <ProjectTaskRoomProvider taskId="task-1">
      <Consumer />
    </ProjectTaskRoomProvider>,
  );
  await act(async () => {});
  view.unmount();
  await act(async () => {});
  expect(mocks.command.mock.calls.map(([sent]) => sent)).toEqual(
    ['join', 'announce', 'depart'].map((command) =>
      expect.objectContaining({
        command,
        clientSessionId: CLIENT_DOCUMENT_SESSION_ID,
      }),
    ),
  );
});

test('a queued departure cannot remove the replacement viewer after a session change', async () => {
  const view = render(
    <ProjectTaskRoomProvider taskId="task-1">
      <Consumer />
    </ProjectTaskRoomProvider>,
  );
  await act(async () => {});
  expect(mocks.command).toHaveBeenLastCalledWith({
    command: 'announce',
    clientSessionId: CLIENT_DOCUMENT_SESSION_ID,
    requestScope: mocks.scope,
  });
  mocks.command.mockClear();
  view.unmount();
  mocks.scope.isCurrent.mockReturnValue(false);
  await act(async () => {});
  expect(mocks.command).not.toHaveBeenCalled();
});

test('a restarted room renews the same viewer once, and a refusal stays visible without a loop', async () => {
  render(
    <ProjectTaskRoomProvider taskId="task-1">
      <Consumer />
    </ProjectTaskRoomProvider>,
  );
  await act(async () => {});
  const next = snapshot('peer', 'generation-2');
  const commands = () =>
    mocks.command.mock.calls.map(([input]) => input.command);
  mocks.command.mockClear();
  await act(async () => {
    mocks.stream?.onRoom?.(snapshot('self'));
    mocks.stream?.onRoom?.({ ...next, viewerActorId: 'other-viewer' });
  });
  expect(commands()).toEqual([]);
  mocks.command.mockImplementation(async ({ command }) => ({
    kind: 'available',
    snapshot: {
      ...next,
      result: { outcome: command === 'join' ? 'joined' : 'updated' },
    },
  }));
  await act(async () => {
    mocks.stream?.onRoom?.(next);
    mocks.stream?.onRoom?.(next);
  });
  await act(async () => mocks.stream?.onRoom?.(next));
  expect(commands()).toEqual(['join', 'announce']);
  mocks.command.mockResolvedValueOnce({ kind: 'unavailable' });
  const refused = snapshot('peer', 'generation-3');
  await act(async () => mocks.stream?.onRoom?.(refused));
  await act(async () => mocks.stream?.onRoom?.(refused));
  expect(commands()).toEqual(['join', 'announce', 'join']);
  expect(screen.getByRole('alert').textContent).toContain(
    "Others can't see that you're here.",
  );
});

test('terminal access loss cancels even a queued generation recovery', async () => {
  render(
    <ProjectTaskRoomProvider taskId="task-1">
      <Consumer />
    </ProjectTaskRoomProvider>,
  );
  await act(async () => {});
  mocks.command.mockClear();
  await act(async () => {
    mocks.stream?.onRoom?.(snapshot('peer', 'generation-2'));
    mocks.stream?.onTerminal?.();
  });
  expect(screen.getByText('terminal')).toBeTruthy();
  expect(mocks.command).not.toHaveBeenCalled();
});

test('a refused implicit join remains visible and cannot announce membership it did not obtain', async () => {
  mocks.command.mockResolvedValueOnce({
    kind: 'available',
    snapshot: { ...snapshot('Alice'), result: { outcome: 'forbidden' } },
  });
  render(
    <ProjectTaskRoomProvider taskId="task-1">
      <Consumer />
    </ProjectTaskRoomProvider>,
  );
  await act(async () => {});
  expect(screen.getByRole('alert').textContent).toContain(
    "Others can't see that you're here.",
  );
  expect(mocks.command.mock.calls.map(([command]) => command.command)).toEqual([
    'join',
  ]);
});

test('says nothing about presence while the app already says that Station is offline', async () => {
  mocks.command.mockRejectedValue(new Error('Station is not reachable'));
  publishStationReachability(false);
  try {
    render(
      <ProjectTaskRoomProvider taskId="task-1">
        <Consumer />
      </ProjectTaskRoomProvider>,
    );
    await act(async () => {});
    expect(mocks.command).toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    // Reachable again, and still not seen here: now it is the Task's to say.
    act(() => publishStationReachability(true));
    expect(screen.getByRole('alert')).toBeTruthy();
  } finally {
    act(() => publishStationReachability(true));
  }
});

test('presence comes back by itself, and its message stays until it has', async () => {
  vi.useFakeTimers();
  try {
    const joins = () =>
      mocks.command.mock.calls.filter(([{ command }]) => command === 'join')
        .length;
    const answer = mocks.command.getMockImplementation();
    mocks.command.mockRejectedValue(new Error('Station is busy'));
    render(
      <ProjectTaskRoomProvider taskId="task-1">
        <Consumer />
      </ProjectTaskRoomProvider>,
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(joins()).toBe(1);
    // 5, 10, 20 seconds, and then every 30.
    for (const [seconds, tried] of [
      [5, 2],
      [10, 3],
      [20, 4],
      [30, 5],
      [30, 6],
    ] as const) {
      expect(screen.getByRole('alert').textContent).toContain(
        "Others can't see that you're here.",
      );
      await act(() => vi.advanceTimersByTimeAsync(seconds * 1_000));
      expect(joins()).toBe(tried);
    }
    mocks.command.mockReset().mockImplementation(answer!);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(screen.queryByRole('alert')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(joins()).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

test('a tab hidden for a while goes quiet, and never looks live before it catches up', async () => {
  const sent = () => mocks.command.mock.calls.map(([{ command }]) => command);
  render(
    <ProjectTaskRoomProvider taskId="task-1">
      <Consumer />
    </ProjectTaskRoomProvider>,
  );
  await act(async () => {});
  act(() => mocks.stream?.onRoom?.(snapshot('Alice')));
  expect(screen.getByText('live')).toBeTruthy();
  try {
    mocks.command.mockClear();
    await act(async () => setSseRelease('secondary'));
    // No departure: another tab may still show this Task to the same person.
    expect(sent()).toEqual([]);
    expect(screen.getByText('connecting')).toBeTruthy();

    mocks.command.mockClear();
    await act(async () => setSseRelease('none'));
    expect(sent()).toEqual(['join', 'announce']);
    // Shown again, but nothing has arrived yet.
    expect(screen.getByText('connecting')).toBeTruthy();
    act(() => mocks.stream?.onRoom?.(snapshot('Alice')));
    expect(screen.getByText('live')).toBeTruthy();
  } finally {
    act(() => setSseRelease('none'));
  }
});

test('restoring the Task from bfcache rejoins and republishes presence', async () => {
  render(
    <ProjectTaskRoomProvider taskId="task-1">
      <Consumer />
    </ProjectTaskRoomProvider>,
  );
  await act(async () => {});
  fireEvent(window, new Event('pagehide'));
  await act(async () => {});
  mocks.command.mockClear();
  fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }));
  await act(async () => {});
  expect(mocks.command.mock.calls.map(([command]) => command.command)).toEqual([
    'join',
    'announce',
  ]);
});

test('StrictMode teardown cannot depart a replacement viewer before its announce', async () => {
  let joined = false;
  mocks.command.mockImplementation(async ({ command }) => {
    if (command === 'join') joined = true;
    if (command === 'depart') joined = false;
    return {
      kind: 'available',
      snapshot: {
        ...snapshot('Alice'),
        result: {
          outcome:
            command === 'join'
              ? 'joined'
              : command === 'announce' && !joined
                ? 'forbidden'
                : 'updated',
        },
      },
    };
  });
  render(
    <StrictMode>
      <ProjectTaskRoomProvider taskId="task-1">
        <Consumer />
      </ProjectTaskRoomProvider>
    </StrictMode>,
  );
  await act(async () => {});
  expect(mocks.command).toHaveBeenLastCalledWith({
    command: 'announce',
    clientSessionId: CLIENT_DOCUMENT_SESSION_ID,
    requestScope: mocks.scope,
  });
  expect(joined).toBe(true);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a stream that comes back for somebody else makes every page ask who is here', async () => {
  const asked = vi.fn();
  const stop = onAccountChange(asked);
  try {
    render(
      <ProjectTaskRoomProvider taskId="task-1">
        <Consumer />
      </ProjectTaskRoomProvider>,
    );
    act(() => {
      mocks.stream?.onRoom?.(snapshot('self'));
      mocks.stream?.onRoom?.(snapshot('self', 'generation-2'));
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(asked).not.toHaveBeenCalled();
    act(() =>
      mocks.stream?.onRoom?.({
        ...snapshot('self', 'generation-3'),
        viewerActorId: 'other-viewer',
      }),
    );
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
  } finally {
    stop();
  }
});
