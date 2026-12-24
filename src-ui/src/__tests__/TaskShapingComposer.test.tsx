/** @vitest-environment jsdom */
import { readTaskProposal } from '@kontourai/station-contracts/task-graph';
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { TaskShapingHost } from '../components/chat/DeferredTaskShapingHost';
import { conversationConnection } from '../components/conversation/__tests__/fixtures';
import { navigationStore } from '../contexts/navigation-store';
import { toastStore } from '../contexts/ToastContext';
import {
  useLaunchChat,
  type useOpenConversation,
} from '../hooks/useActiveChatSessionLifecycle';
import { OPEN_NEW_CHAT_EVENT } from '../lib/newChatIntent';
import {
  requestTaskShaping,
  TASK_SHAPING_INSTRUCTION,
} from '../lib/task-shaping';

const host = vi.hoisted(() => ({
  init: vi.fn(),
  launch: vi.fn(),
  send: vi.fn(),
  update: vi.fn(),
  navigate: vi.fn(),
  setDockState: vi.fn(),
  open: vi.fn(),
  remove: vi.fn(),
  captureDraft: vi.fn(() => ({ isCurrent: (): boolean => true })),
  authority: {
    apiBase: 'http://station.test',
    authorityKey: 'station',
    isCurrent: (): boolean => true,
  },
  chats: {} as Record<string, unknown>,
}));
vi.mock('@kontourai/station-sdk', () => ({
  useEngineConnectionsQuery: () => ({ data: [] }),
  useProjectQuery: () => ({ data: { slug: 'alpha' } }),
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [{ slug: 'station', name: 'Station' }],
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({
    projects: [{ slug: 'alpha', name: 'Alpha' }],
    isConfirmedLoaded: true,
  }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: host.authority.apiBase }),
  useHostRequestAuthorityScope: () => host.authority,
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({
    setActiveChat: host.navigate,
    setDockState: host.setDockState,
  }),
  useNavigation: () => ({
    setActiveChat: host.navigate,
    setDockState: host.setDockState,
  }),
}));
vi.mock('../contexts/ActiveChatsContext', () => ({
  useActiveChatActions: () => ({
    updateChat: host.update,
    initChat: host.init,
    removeChat: host.remove,
  }),
}));
vi.mock('../contexts/active-chats-store', () => ({
  activeChatsStore: {
    getSnapshot: () => host.chats,
    updateChat: host.update,
    captureComposerDraft: host.captureDraft,
  },
}));
vi.mock('../hooks/useActiveChatSessionMessaging', () => ({
  useSendMessage: () => host.send,
}));
vi.mock('../hooks/useActiveChatSessions', () => ({
  useLaunchChat: () => host.launch,
  useSendMessage: () => host.send,
  useOpenConversation: () => host.open,
}));
vi.mock('../components/agent-selection-policy', () => ({
  selectChatReadyAgents: ({ agents }: { agents: unknown[] }) => agents,
}));
vi.mock('../utils/execution', () => ({
  resolveAgentExecution: () => ({ provider: 'station' }),
}));
vi.mock('../app-shell/chat-placement', () => ({
  showChatPageOrDock: (open: () => void) => open(),
}));
beforeEach(() => {
  toastStore.dismissAll();
  host.launch.mockReset();
  host.send.mockReset();
  host.navigate.mockReset();
  host.setDockState.mockReset();
  host.update.mockReset();
  host.open.mockReset();
  host.remove.mockReset();
  host.captureDraft.mockReset();
  host.captureDraft.mockReturnValue({ isCurrent: () => true });
  host.authority = {
    apiBase: 'http://station.test',
    authorityKey: 'station',
    isCurrent: () => true,
  };
  host.chats = {};
});

test.each(['alpha', undefined])(
  'New Task hands the current context to the normal composer (%s), without opening a form',
  (projectSlug) => {
    const listener = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener('station:open-new-chat', listener);
    render(<TaskShapingHost />);
    act(() => requestTaskShaping({ projectSlug }));
    expect(host.setDockState).toHaveBeenCalledExactlyOnceWith(true, true);
    expect(host.setDockState.mock.invocationCallOrder[0]).toBeLessThan(
      listener.mock.invocationCallOrder[0]!,
    );
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0]).toMatchObject({
      detail: {
        taskShaping: true,
        selection: { context: projectSlug ?? '__global__' },
      },
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    window.removeEventListener('station:open-new-chat', listener);
  },
);

test.each([
  ['another Project', { projectSlug: 'beta' }],
  [
    'another issue in the same Project',
    { projectSlug: 'alpha', initialPrompt: 'Shape issue 42' },
  ],
  ['a source turn', { source: { sessionId: 'another-session' } }],
] as const)(
  'a cold Chat dock keeps its draft and gives feedback for %s',
  async (_, distinctRequest) => {
    render(<TaskShapingHost />);
    act(() => {
      const original = {
        projectSlug: 'alpha',
        initialPrompt: 'Shape issue 41',
      };
      requestTaskShaping(original);
      requestTaskShaping({ ...original });
      expect(toastStore.getSnapshot()).toHaveLength(0);
      requestTaskShaping(distinctRequest);
    });
    expect(host.setDockState).toHaveBeenCalledExactlyOnceWith(true, true);
    expect(toastStore.getSnapshot().map(({ message }) => message)).toEqual([
      'Open Chat, then choose New Task again.',
    ]);

    const takeDraft = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener(OPEN_NEW_CHAT_EVENT, takeDraft);
    try {
      await waitFor(() => expect(takeDraft).toHaveBeenCalledTimes(1));
      expect(takeDraft.mock.calls[0][0]).toMatchObject({
        detail: {
          taskShaping: true,
          selection: { context: 'alpha' },
          initialPrompt: 'Shape issue 41',
        },
      });
    } finally {
      window.removeEventListener(OPEN_NEW_CHAT_EVENT, takeDraft);
    }
  },
);

test('New Task does not deliver a cold draft after leaving its Project', async () => {
  render(<TaskShapingHost />);
  const origin = window.location.href;
  act(() => requestTaskShaping({ projectSlug: 'alpha' }));
  const takeDraft = vi.fn((event: Event) => event.preventDefault());
  window.addEventListener(OPEN_NEW_CHAT_EVENT, takeDraft);
  try {
    window.history.replaceState(window.history.state, '', '/projects/other');
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    expect(takeDraft).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener(OPEN_NEW_CHAT_EVENT, takeDraft);
    window.history.replaceState(window.history.state, '', origin);
  }
});

test('Make this a Task requests a composer-preserving send in the same conversation', async () => {
  host.chats = {
    'chat-key': {
      agentSlug: 'station',
      currentSessionId: 'session-source',
      conversationId: 'conversation-source',
      input: 'Unsent thought',
      attachments: [],
    },
  };
  host.send.mockResolvedValue(true);
  render(<TaskShapingHost />);
  act(() =>
    requestTaskShaping({
      source: {
        sessionId: 'session-source',
        turnId: 'answer-source',
        excerpt: 'Installer progress matters.',
      },
    }),
  );
  await waitFor(() => expect(host.send).toHaveBeenCalledTimes(1));
  expect(host.send).toHaveBeenCalledWith(
    'chat-key',
    'station',
    'conversation-source',
    'Shape this conversation into a Task.',
    [],
    expect.stringContaining(
      'Focus on this excerpt from the conversation:\n> Installer progress matters.',
    ),
    undefined,
    { preserveComposer: true, queueOnBusy: true },
  );
  const instruction = host.send.mock.calls[0]?.[5];
  expect(readTaskProposal(instruction)).not.toBeNull();
  expect(host.launch).not.toHaveBeenCalled();
  expect(host.chats['chat-key']).toMatchObject({ input: 'Unsent thought' });
});

test.each(['Station', 'account', 'activation'])(
  'a %s change during deferred loading cannot retarget the Task action',
  async (change) => {
    let originalCurrent = true;
    host.authority.isCurrent = () => originalCurrent;
    host.chats = {
      source: { agentSlug: 'station', currentSessionId: 'same-id' },
    };
    const view = render(<TaskShapingHost />);
    act(() => {
      requestTaskShaping({ source: { sessionId: 'same-id' } });
      originalCurrent = false;
      host.authority = {
        apiBase:
          change === 'Station' ? 'http://other.test' : 'http://station.test',
        authorityKey: change === 'activation' ? 'station' : 'replacement',
        isCurrent: () => true,
      };
      view.rerender(<TaskShapingHost />);
    });
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    expect(host.open).not.toHaveBeenCalled();
    expect(host.send).not.toHaveBeenCalled();
    expect(host.navigate).not.toHaveBeenCalled();
    expect(host.update).not.toHaveBeenCalled();
  },
);

test('navigation away and back during loading cancels promotion without stealing focus', async () => {
  host.chats = {
    source: { agentSlug: 'station', currentSessionId: 'same-id' },
  };
  const origin = navigationStore.captureLocation();
  render(<TaskShapingHost />);
  act(() => {
    requestTaskShaping({ source: { sessionId: 'same-id' } });
    navigationStore.navigate('/customize');
    navigationStore.navigate(origin.pathname + origin.search);
  });
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  expect(host.send).not.toHaveBeenCalled();
  expect(host.navigate).not.toHaveBeenCalled();
  expect(host.update).not.toHaveBeenCalled();
});

test('coalesces requests during one shaping turn and accepts a new source after it finishes', async () => {
  let finish: (() => void) | undefined;
  host.chats = {
    source: { agentSlug: 'station', currentSessionId: 'same-id' },
  };
  host.send.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  render(<TaskShapingHost />);
  act(() => {
    requestTaskShaping({ source: { sessionId: 'same-id' } });
    requestTaskShaping({ source: { sessionId: 'same-id' } });
  });
  await waitFor(() => expect(host.send).toHaveBeenCalledOnce());
  act(() => requestTaskShaping({ source: { sessionId: 'same-id' } }));
  await act(async () => {
    finish?.();
  });
  expect(host.send).toHaveBeenCalledOnce();

  host.chats = {
    next: { agentSlug: 'station', currentSessionId: 'next-session' },
  };
  act(() => requestTaskShaping({ source: { sessionId: 'next-session' } }));
  await waitFor(() => expect(host.send).toHaveBeenCalledTimes(2));
  expect(host.send.mock.calls[1][0]).toBe('next');
});

test.each(['navigate', 'unmount', 'Station'])(
  'an opening source conversation cannot promote after %s',
  async (change) => {
    let finish: ((key: string) => void) | undefined;
    let originalCurrent = true;
    host.authority.isCurrent = () => originalCurrent;
    host.open.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<TaskShapingHost />);
    act(() =>
      requestTaskShaping({
        source: {
          sessionId: 'missing',
          conversationId: 'conversation',
          agentSlug: 'station',
        },
      }),
    );
    await waitFor(() => expect(host.open).toHaveBeenCalledOnce());
    act(() => {
      if (change === 'navigate') navigationStore.navigate('/agents');
      else if (change === 'unmount') view.unmount();
      else {
        originalCurrent = false;
        host.authority = {
          ...host.authority,
          authorityKey: 'replacement',
          isCurrent: () => true,
        };
        view.rerender(<TaskShapingHost />);
      }
    });
    host.chats = {
      late: { agentSlug: 'station', conversationId: 'conversation' },
    };
    await act(async () => {
      finish?.('late');
    });
    expect(host.send).not.toHaveBeenCalled();
    expect(host.navigate).not.toHaveBeenCalled();
    expect(host.update).not.toHaveBeenCalled();
  },
);

test('a canceled opening cannot delete a chat or draft adopted while history loads', async () => {
  let finish: ((key: string) => void) | undefined;
  host.open.mockImplementation(
    (...parameters: Parameters<ReturnType<typeof useOpenConversation>>) => {
      host.chats = {
        created: { agentSlug: 'station', conversationId: 'conversation' },
      };
      parameters[8]?.initialized('created');
      return new Promise<string>((resolve) => {
        finish = resolve;
      });
    },
  );
  render(<TaskShapingHost />);
  act(() =>
    requestTaskShaping({
      source: {
        sessionId: 'missing',
        conversationId: 'conversation',
        agentSlug: 'station',
      },
    }),
  );
  await waitFor(() => expect(host.open).toHaveBeenCalledOnce());
  act(() => {
    navigationStore.setActiveChat('created');
    host.captureDraft.mockReturnValue({ isCurrent: () => false });
    host.chats = {
      created: {
        agentSlug: 'station',
        conversationId: 'conversation',
        input: 'My adopted draft',
      },
    };
    navigationStore.navigate('/settings');
  });
  await act(async () => {
    finish?.('created');
  });
  expect(host.remove).not.toHaveBeenCalled();
  expect(host.send).not.toHaveBeenCalled();
  expect(host.chats.created).toMatchObject({ input: 'My adopted draft' });
});

test('a host Task action ignores a paired chat with colliding execution ids', async () => {
  host.chats = {
    paired: {
      stationBinding: conversationConnection('relay').binding,
      agentSlug: 'station',
      currentSessionId: 'same-execution',
      conversationId: 'same-conversation',
    },
    local: {
      agentSlug: 'station',
      currentSessionId: 'same-execution',
      conversationId: 'same-conversation',
      input: '',
      attachments: [],
    },
  };
  host.send.mockResolvedValue(true);
  render(<TaskShapingHost />);
  act(() => requestTaskShaping({ source: { sessionId: 'same-execution' } }));
  await waitFor(() => expect(host.send).toHaveBeenCalledOnce());
  expect(host.send.mock.calls[0]?.[0]).toBe('local');
  expect(host.update).not.toHaveBeenCalledWith('paired', expect.anything());
});

test('the chat launch owner sends shaping instructions as model context while retaining only the person’s idea as the visible prompt', async () => {
  const { result } = renderHook(() => useLaunchChat('http://station.test'));
  await act(async () => {
    await result.current(
      'station',
      'Station',
      'My idea',
      'alpha',
      'Alpha',
      undefined,
      'Hidden shaping instructions',
    );
  });
  expect(host.send).toHaveBeenCalledWith(
    expect.any(String),
    'station',
    undefined,
    'My idea',
    undefined,
    'Hidden shaping instructions',
  );
});

test('a failed shaping entry uses the dismissible app toast', async () => {
  toastStore.dismissAll();
  render(<TaskShapingHost />);
  act(() => requestTaskShaping({ source: { sessionId: 'missing' } }));
  await waitFor(() => expect(toastStore.getSnapshot()).toHaveLength(1));
  expect(toastStore.getSnapshot()[0].message).toContain(
    'Open this conversation',
  );
  expect(screen.queryByRole('alert')).toBeNull();
  toastStore.dismissAll();
});

test('a promptless shaping launch retains mode for the first typed turn', async () => {
  const { result } = renderHook(() => useLaunchChat('http://station.test'));
  await act(async () => {
    await result.current(
      'station',
      'Station',
      undefined,
      'alpha',
      'Alpha',
      undefined,
      TASK_SHAPING_INSTRUCTION,
    );
  });
  expect(host.update).toHaveBeenCalledWith(expect.any(String), {
    taskShaping: true,
  });
  expect(host.send).not.toHaveBeenCalled();
});

test('opens the issue interview as an editable Project draft without sending it', () => {
  const listener = vi.fn((event: Event) => event.preventDefault());
  window.addEventListener(OPEN_NEW_CHAT_EVENT, listener, { once: true });
  render(<TaskShapingHost />);
  act(() =>
    requestTaskShaping({
      projectSlug: 'alpha',
      initialPrompt: 'Validate https://github.com/acme/widgets/issues/42',
    }),
  );
  expect(listener.mock.calls[0][0]).toMatchObject({
    detail: {
      taskShaping: true,
      initialPrompt: 'Validate https://github.com/acme/widgets/issues/42',
      selection: { context: 'alpha' },
    },
  });
  expect(host.send).not.toHaveBeenCalled();
});
