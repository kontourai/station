/**
 * @vitest-environment jsdom
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { Profiler } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const {
  navigate,
  setActiveChat,
  setDockState,
  agentsMock,
  createChatSession,
  storedDefault,
} = vi.hoisted(() => ({
  createChatSession: vi.fn(() => 'new-session'),
  navigate: vi.fn(),
  setActiveChat: vi.fn(),
  setDockState: vi.fn(),
  agentsMock: {
    list: [{ slug: 'station', name: 'Station' }] as {
      slug: string;
      name: string;
    }[],
  },
  // What `useNewChatDefaultChoices` reads: the person's stored default Agent,
  // and whether that Agent can start a chat.
  storedDefault: {
    current: undefined as { slug: string; name: string } | undefined,
    canStart: false,
  },
}));

vi.mock('@kontourai/station-sdk', () => ({
  useEngineConnectionsQuery: () => ({ data: [] }),
}));
vi.mock('../contexts/ModelsContext', () => ({ useModels: () => [] }));
vi.mock('../components/NewChatDefaultChooser', () => ({
  useNewChatDefaultChoices: () => storedDefault,
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => agentsMock.list,
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({
    activeChat: 'session-1',
    setActiveChat,
    setDockState,
    navigate,
  }),
}));
vi.mock('../hooks/useActiveChatSessions', () => ({
  useCreateChatSession: () => createChatSession,
}));
vi.mock('../hooks/useSlashCommands', () => ({
  useSlashCommands: () => ({
    catalog: [
      {
        cmd: '/clear',
        description: 'Clear the chat',
        source: 'builtin',
        availability: { available: true },
      },
      {
        cmd: '/mcp',
        description: 'List servers',
        source: 'builtin',
        availability: {
          available: false,
          reason: 'Requires MCP capability',
        },
      },
      {
        cmd: '/review-release',
        description: 'Review it',
        source: 'skill',
        availability: { available: true },
      },
      // a server-disabled clash loser renders as its own row,
      // keyed apart from the winner it shares a word with.
      {
        cmd: '/review-release',
        description: 'The loser',
        source: 'skill',
        availability: {
          available: false,
          reason:
            "'/review-release' is already used by the skill 'review-release'",
        },
      },
    ],
  }),
}));

import {
  ActiveChatsProvider,
  activeChatsStore,
} from '../contexts/ActiveChatsContext';
import { CommandsView } from '../views/CommandsView';

describe('CommandsView', () => {
  beforeEach(() => {
    navigate.mockReset();
    setActiveChat.mockReset();
    createChatSession.mockClear();
    agentsMock.list = [{ slug: 'station', name: 'Station' }];
    storedDefault.current = undefined;
    storedDefault.canStart = false;
    for (const key of Object.keys(activeChatsStore.getSnapshot()))
      activeChatsStore.removeChat(key);
    activeChatsStore.initChat('session-1', {
      agentSlug: 'station',
      agentName: 'Station',
      title: 'Commands',
    });
  });

  test('shows provenance and named gating, then stages an available command in chat', () => {
    render(
      <ActiveChatsProvider>
        <CommandsView />
      </ActiveChatsProvider>,
    );

    expect(screen.getAllByText('Skill').length).toBe(2);
    expect(screen.getByText('Requires MCP capability')).toBeTruthy();

    const buttons = screen.getAllByRole('button', { name: 'Use in chat' });
    expect((buttons[1] as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(buttons[2]);

    expect(activeChatsStore.getSnapshot()['session-1'].input).toBe(
      '/review-release ',
    );
    expect(setActiveChat).toHaveBeenCalledWith('session-1');
    expect(setDockState).toHaveBeenCalledWith(true);
  });

  test('profiles the mounted command catalog during token delivery', () => {
    let commits = 0;
    const mounted = render(
      <ActiveChatsProvider>
        <Profiler id="commands" onRender={() => commits++}>
          <CommandsView />
        </Profiler>
      </ActiveChatsProvider>,
    );
    const initial = commits;
    const started = performance.now();
    for (let index = 0; index < 100; index++) {
      act(() =>
        activeChatsStore.updateChat('session-1', {
          streamingMessage: {
            role: 'assistant',
            content: 'word '.repeat(index + 1),
          },
        }),
      );
    }
    process.stdout.write(
      `COMMANDS_PROFILE ${JSON.stringify({ updates: commits - initial, cpuMs: performance.now() - started })}\n`,
    );
    expect(commits - initial).toBe(0);
    expect(screen.getAllByRole('button', { name: 'Use in chat' })).toHaveLength(
      4,
    );
    mounted.unmount();
  });

  // a clash loser the server disabled is a ROW, not an absence —
  // its diagnostic is the reason it is unavailable, rendered by the same
  // unavailable status the capability-gated rows use.
  test('renders a disabled command skill with its server diagnostic', () => {
    render(
      <ActiveChatsProvider>
        <CommandsView />
      </ActiveChatsProvider>,
    );

    expect(
      screen.getAllByText(
        "'/review-release' is already used by the skill 'review-release'",
      ).length,
    ).toBe(1);

    const buttons = screen.getAllByRole('button', { name: 'Use in chat' });
    expect((buttons[3] as HTMLButtonElement).disabled).toBe(true);
  });

  // One decision per row: its status, its Use in chat and whether that is
  // enabled all follow from "is the command available AND is there a chat to
  // use it in", so a row never reads Available beside a dead button.
  describe('with no open chat', () => {
    beforeEach(() => activeChatsStore.removeChat('session-1'));

    test('and no agent, an available command says what it needs and is not offered', () => {
      agentsMock.list = [];
      render(
        <ActiveChatsProvider>
          <CommandsView />
        </ActiveChatsProvider>,
      );

      expect(screen.queryByText('Available')).toBeNull();
      expect(screen.getAllByText('Needs an agent')).toHaveLength(2);
      for (const button of screen.getAllByRole('button', {
        name: 'Use in chat',
      }))
        expect((button as HTMLButtonElement).disabled).toBe(true);
    });

    test('an agent that cannot run is not a chat target, so nothing reads Available', () => {
      agentsMock.list = [
        { slug: 'station', name: 'Station', available: false },
      ] as never;
      render(
        <ActiveChatsProvider>
          <CommandsView />
        </ActiveChatsProvider>,
      );

      expect(screen.queryByText('Available')).toBeNull();
      expect(screen.getAllByText('Needs an agent')).toHaveLength(2);
      for (const button of screen.getAllByRole('button', {
        name: 'Use in chat',
      }))
        expect((button as HTMLButtonElement).disabled).toBe(true);
    });

    test('a new chat starts on the Agent New chat would pick, not list position', () => {
      agentsMock.list = [
        { slug: 'station', name: 'Station' },
        {
          slug: 'claude',
          name: 'Claude Code',
          engineId: 'claude',
          engineDefault: true,
        },
      ] as never;
      render(
        <ActiveChatsProvider>
          <CommandsView />
        </ActiveChatsProvider>,
      );
      fireEvent.click(
        screen.getAllByRole('button', { name: 'Use in chat' })[0] as Element,
      );

      expect(createChatSession).toHaveBeenCalledWith('claude', 'Claude Code');
    });

    test('a stored default that can start a chat gets the new chat, even when it is not first in New chat order', () => {
      agentsMock.list = [
        {
          slug: 'claude',
          name: 'Claude Code',
          engineId: 'claude',
          engineDefault: true,
        },
        { slug: 'reviewer', name: 'Reviewer' },
      ] as never;
      storedDefault.current = { slug: 'reviewer', name: 'Reviewer' };
      storedDefault.canStart = true;
      render(
        <ActiveChatsProvider>
          <CommandsView />
        </ActiveChatsProvider>,
      );
      fireEvent.click(
        screen.getAllByRole('button', { name: 'Use in chat' })[0] as Element,
      );

      expect(createChatSession).toHaveBeenCalledWith('reviewer', 'Reviewer');
    });

    test('a stored default that cannot start a chat falls back to the first runnable Agent', () => {
      agentsMock.list = [
        {
          slug: 'claude',
          name: 'Claude Code',
          engineId: 'claude',
          engineDefault: true,
        },
        { slug: 'reviewer', name: 'Reviewer', available: false },
      ] as never;
      storedDefault.current = { slug: 'reviewer', name: 'Reviewer' };
      storedDefault.canStart = false;
      render(
        <ActiveChatsProvider>
          <CommandsView />
        </ActiveChatsProvider>,
      );
      fireEvent.click(
        screen.getAllByRole('button', { name: 'Use in chat' })[0] as Element,
      );

      expect(createChatSession).toHaveBeenCalledWith('claude', 'Claude Code');
    });

    test('and an agent, an available command is offered and starts a new chat', () => {
      render(
        <ActiveChatsProvider>
          <CommandsView />
        </ActiveChatsProvider>,
      );

      expect(screen.getAllByText('Available')).toHaveLength(2);
      const buttons = screen.getAllByRole('button', { name: 'Use in chat' });
      expect((buttons[0] as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(buttons[0]);

      // No chat is open, so a new one starts on the default agent.
      expect(createChatSession).toHaveBeenCalledWith('station', 'Station');
      expect(setActiveChat).toHaveBeenCalledWith('new-session');
    });
  });

  // The catalogue stays its own tab rather than folding into a Skills filter:
  // it is the only list that holds builtins, engine commands and authored
  // commands together, and `/clear` is not a skill and never will be. What it
  // does drop is the retired noun — and it gains the one place to author a new
  // command, which is a command-enabled skill.
  test('creates a new command as a command-enabled skill', () => {
    render(
      <ActiveChatsProvider>
        <CommandsView />
      </ActiveChatsProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '+ New command' }));

    expect(navigate).toHaveBeenCalledWith('/guidance/new', {
      tab: 'skills',
      filter: 'commands',
    });
  });
});
