import { groupMobileActivity } from '../components/chat-dock/mobile-activity-groups';
import { useInboxWorking } from '../components/chat-dock/useInboxGroups';
import { ToastProvider, toastStore } from '../contexts/ToastContext';
import { writeSnooze } from '../utils/activity-snooze-store';
import { readInboxPins } from '../utils/inbox-pin-store';

// @vitest-environment jsdom

/**
 * archive#3312 — one inbox, two chromes. The row/group anatomy in
 * `ChatDockInboxRows.tsx` must render identically rich rows inside BOTH
 * hosts: the desktop dock panel (`ChatDockInboxPanel`) and the mobile
 * portaled sheet (`MobileInboxPanel`). This suite renders the same item
 * through each host and asserts the shared anatomy — meta line, title, the
 * one status line, snooze + snooze-duration + close actions — instead of
 * trusting that two files that look alike stay alike.
 */

import type {
  OrchestrationSessionSummary,
  TaskListRecord,
} from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { createRef } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { snoozeChoices } from '../components/inbox-row/snooze-presets';
import { loadMenus } from '../components/menu-loader';
import { loadHomeTaskStatus } from '../views/home/home-task-status-loader';
import { renderChatList as render } from './helpers/chat-list-providers';

vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [{ slug: 'alpha', name: 'Alpha' }] }),
}));

import { FOLD_FIXTURES } from '../../../tests/helpers/session-summary-fold-fixtures';
import { ChatDockInboxPanel } from '../components/chat-dock/ChatDockInboxPanel';
import {
  InboxRow,
  inboxRowIconAgent,
} from '../components/chat-dock/ChatDockInboxRows';
import { InboxTaskRow } from '../components/chat-dock/InboxTaskRow';
import { MobileInboxPanel } from '../components/chat-dock/MobileInboxPanel';
import { chatDraftsStore } from '../contexts/chat-drafts-store';
import { navigationStore } from '../contexts/navigation-store';
import { deviceSettingsStore } from '../lib/device-settings-store';
import type { HomeWorkItem } from '../views/home/home-view-model';
import { buildHomeWorkItems } from '../views/home/home-view-model';
import { buildWorkFacts, type WorkFactsById } from '../views/home/work-facts';
import { renderWithIsolatedConnections } from './renderWithIsolatedConnections';

const NOW = Date.parse('2026-08-18T12:00:00Z');

function enableInboxRowActions() {
  deviceSettingsStore.merge({
    developerToolsEnabled: true,
    experimentalInboxRowActionsEnabled: true,
  });
}

/** The phone's selection bar keeps what is needed less often in More. */
const openMore = () =>
  fireEvent.click(
    screen.getByRole('button', { name: 'More for selected conversations' }),
  );
function chooseMore(action: string) {
  openMore();
  fireEvent.click(screen.getByRole('menuitem', { name: action }));
}

function workItem(overrides: Partial<HomeWorkItem> = {}): HomeWorkItem {
  return {
    id: 'chat:shared',
    kind: 'chat',
    kindLabel: 'Direct chat',
    title: 'Shared row title',
    projectLabel: 'Shared project',
    agentLabel: 'Claude Code',
    modelLabel: 'Sonnet',
    updatedAt: NOW - 60_000,
    lifecycleLabel: 'Running',
    chatSessionId: 'shared',
    ...overrides,
  };
}

function WorkingChatCount({
  items,
  facts,
}: {
  items: HomeWorkItem[];
  facts: ReturnType<typeof buildWorkFacts>;
}) {
  return (
    <output aria-label="Working chats">
      {useInboxWorking(items, NOW, facts).size}
    </output>
  );
}

function historicalItems(): HomeWorkItem[] {
  return Array.from({ length: 45 }, (_, index) =>
    workItem({
      id: `chat:history-${index}`,
      chatSessionId: `history-${index}`,
      orchestrationThreadId: `thread-history-${index}`,
      title: `Historical work ${index}`,
      lifecycleLabel: 'Completed',
      updatedAt: NOW - 3_600_000 - index * 1000,
    }),
  );
}

/** The live agent catalog both hosts pass down for the rows' agent icons. */
const AGENTS = [
  { slug: 'codex', name: 'Codex' },
  { slug: 'station', name: 'Station' },
];

function renderPanelHost(
  item: HomeWorkItem,
  onCloseChat = vi.fn(),
  agents?: typeof AGENTS,
  otherItems: HomeWorkItem[] = [],
) {
  return renderWithIsolatedConnections(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <ChatDockInboxPanel
        items={[item, ...otherItems]}
        activeChatSessionId={null}
        openChatSessionIds={[item.chatSessionId ?? item.id]}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        onCloseChat={onCloseChat}
        now={NOW}
        agents={agents}
      />
    </QueryClientProvider>,
  );
}

function renderSheetHost(
  item: HomeWorkItem,
  onCloseChat = vi.fn(),
  agents?: typeof AGENTS,
) {
  return renderWithIsolatedConnections(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MobileInboxPanel
        open
        tasks={[item]}
        activeChatSessionId={null}
        triggerRef={createRef<HTMLButtonElement>()}
        onClose={vi.fn()}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        onCloseChat={onCloseChat}
        now={NOW}
        agents={agents}
      />
    </QueryClientProvider>,
  );
}

function expectSharedRowAnatomy(root: ParentNode) {
  // One shared row implementation: the class family is the contract.
  expect(root.querySelector('.chat-dock-inbox__row')).not.toBeNull();
  expect(root.querySelector('.inbox-row__open')?.textContent).toContain(
    'Claude Code',
  );
  expect(root.querySelector('.inbox-row__project')?.textContent).toBe(
    'Shared project',
  );
  expect(root.querySelector('.inbox-row__word')?.textContent).toBe('Idle');
  expect(root.querySelector('.inbox-row__time')?.textContent).toBe('1m');
}

// Durable Tasks are worded by a derivation Home loads once Tasks arrive
// (`home-task-status-loader.test.tsx` covers that wait); these tests read
// the loaded wording.
beforeAll(async () => {
  await Promise.all([loadHomeTaskStatus(), loadMenus()]);
});

describe('shared inbox rows render in both hosts (station#3312)', () => {
  it('retains the inbox search and list position while the conversation is shown', () => {
    const props = {
      tasks: [
        workItem(),
        workItem({
          id: 'other',
          title: 'Another conversation',
          chatSessionId: 'other',
        }),
      ],
      activeChatSessionId: null,
      triggerRef: createRef<HTMLButtonElement>(),
      onClose: vi.fn(),
      onFocusChat: vi.fn(),
      onOpenConversation: vi.fn(),
      onOpenSession: vi.fn(),
      now: NOW,
    };
    const mounted = render(<MobileInboxPanel {...props} open />);
    fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'Shared row' },
    });
    expect(screen.queryByText('Another conversation')).toBeNull();
    const list = mounted.container.querySelector<HTMLElement>(
      '.mobile-inbox__list',
    )!;
    list.scrollTop = 120;
    mounted.rerender(<MobileInboxPanel {...props} open={false} />);
    expect(screen.queryByRole('region', { name: 'Chats' })).toBeNull();
    mounted.rerender(<MobileInboxPanel {...props} open />);
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe(
      'Shared row',
    );
    expect(list.scrollTop).toBe(120);
    expect(
      screen.getByRole('button', { name: /^Shared row title.*Shared project/ }),
    ).toBeTruthy();
  });

  it('keeps an unopened saved conversation visible and reports an open failure without leaving the inbox', async () => {
    const onClose = vi.fn();
    const onOpenFailed = vi.fn();
    const onAcknowledgeConversation = vi.fn();
    const onOpenConversation = vi
      .fn()
      .mockRejectedValue(new Error('Unavailable'));
    render(
      <MobileInboxPanel
        open
        tasks={[
          workItem({
            chatSessionId: undefined,
            orchestrationThreadId: 'saved-thread',
            conversationId: 'saved-conversation',
            agentSlug: 'codex',
          }),
        ]}
        openChatSessionIds={[]}
        activeChatSessionId={null}
        triggerRef={createRef<HTMLButtonElement>()}
        onClose={onClose}
        onFocusChat={vi.fn()}
        onOpenConversation={onOpenConversation}
        onOpenSession={vi.fn()}
        onOpenFailed={onOpenFailed}
        onAcknowledgeConversation={onAcknowledgeConversation}
        agentsLoaded
        now={NOW}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: /^Shared row title.*Shared project/ }),
    );
    await waitFor(() => expect(onOpenFailed).toHaveBeenCalledOnce());
    expect(onOpenConversation.mock.calls[0]?.slice(0, 2)).toEqual([
      'saved-conversation',
      'codex',
    ]);
    expect(onClose).not.toHaveBeenCalled();
    expect(onAcknowledgeConversation).not.toHaveBeenCalled();
    expect(screen.getByRole('region', { name: 'Chats' })).toBeTruthy();
  });
  beforeEach(() => {
    localStorage.clear();
    deviceSettingsStore.reloadFromStorage();
    // The cases here unfold Earlier, as a person who folded it would.
    deviceSettingsStore.set('inboxSections', {
      snoozed: false,
      earlier: false,
    });
  });

  function showFamily(
    tasks: HomeWorkItem[],
    workFacts: WorkFactsById,
    activeChatSessionId: string | null = null,
  ) {
    enableInboxRowActions();
    return render(
      <MobileInboxPanel
        open
        tasks={tasks}
        workFacts={workFacts}
        activeChatSessionId={activeChatSessionId}
        triggerRef={createRef<HTMLButtonElement>()}
        onClose={vi.fn()}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        now={NOW}
      />,
    );
  }

  const historyRow = (index: number) =>
    screen.getByRole('button', {
      name: new RegExp(`^Historical work ${index}\\b`),
    });
  const toggleEarlier = () =>
    fireEvent.click(
      screen.getByRole('button', { name: /^Earlier(?: · \d+)?$/ }),
    );
  const toggleFamily = () =>
    fireEvent.click(screen.getByRole('button', { name: '1 subtask' }));

  it('drops a folded child from phone selection even after reopening the family', () => {
    const rows = historicalItems().slice(0, 2);
    showFamily(rows, new Map([[rows[1].id, { runRootId: rows[0].id }]]));
    toggleEarlier();
    toggleFamily();
    fireEvent.contextMenu(historyRow(1));
    expect(screen.getByText('1 selected')).toBeTruthy();
    toggleFamily();
    expect(screen.queryByText(rows[1].title)).toBeNull();
    expect(screen.getByText('0 selected')).toBeTruthy();
    expect(
      screen
        .getByRole('button', { name: 'Mark done' })
        .hasAttribute('disabled'),
    ).toBe(true);
    toggleFamily();
    expect(historyRow(1).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(historyRow(0));
    fireEvent.click(screen.getByRole('button', { name: 'Pin' }));
    expect(Object.keys(readInboxPins())).toEqual([rows[0].id]);
  });

  it('pins only the current child and unsent chat still selected under a folded section', () => {
    const rows = historicalItems().slice(0, 5);
    const draft = rows[2].chatSessionId!;
    chatDraftsStore.set(draft, 'Check the dates');
    try {
      showFamily(
        rows,
        new Map([
          [rows[1].id, { runRootId: rows[0].id }],
          [rows[4].id, { runRootId: rows[3].id }],
        ]),
        rows[1].chatSessionId,
      );
      toggleEarlier();
      toggleFamily();
      fireEvent.contextMenu(historyRow(1));
      for (const index of [2, 3, 4]) fireEvent.click(historyRow(index));
      expect(screen.getByText('4 selected')).toBeTruthy();
      toggleEarlier();
      for (const index of [3, 4])
        expect(screen.queryByText(rows[index].title)).toBeNull();
      for (const index of [1, 2])
        expect(historyRow(index).getAttribute('aria-pressed')).toBe('true');
      fireEvent.click(screen.getByRole('button', { name: 'Pin' }));
      expect(Object.keys(readInboxPins()).sort()).toEqual([
        rows[1].id,
        rows[2].id,
      ]);
    } finally {
      act(() => chatDraftsStore.clear(draft));
    }
  });

  it('keeps a child with an open approval visible and selectable from the bell facts', () => {
    const rows = historicalItems().slice(0, 2);
    showFamily(
      rows,
      new Map([
        [
          rows[1].id,
          { runRootId: rows[0].id, attention: 'approval', openRequests: 1 },
        ],
      ]),
    );
    const section = screen.getByRole('region', { name: /^Needs you/ });
    expect(within(section).getByText('1 subtask · 1 needs you')).toBeTruthy();
    fireEvent.contextMenu(historyRow(1));
    fireEvent.click(screen.getByRole('button', { name: 'Pin' }));
    expect(Object.keys(readInboxPins())).toEqual([rows[1].id]);
  });

  it('lets a family fold when the bell has cleared a stale attention label', () => {
    const rows = historicalItems().slice(0, 2);
    rows[1] = { ...rows[1], lifecycleLabel: 'Needs attention' };
    showFamily(
      rows,
      new Map([[rows[1].id, { runRootId: rows[0].id, openRequests: 0 }]]),
    );
    toggleEarlier();
    expect(screen.queryByText(rows[1].title)).toBeNull();
    toggleFamily();
    expect(historyRow(1)).toBeTruthy();
  });

  it('keeps an auto-opened family expanded after resolution and clears hidden child details', async () => {
    const parent = workItem({
      id: 'parent',
      chatSessionId: 'parent',
      title: 'Parent chat',
      lifecycleLabel: 'Completed',
    });
    const child = workItem({
      id: 'child',
      chatSessionId: 'child',
      title: 'Child chat',
      lifecycleLabel: 'Needs attention',
    });
    const facts = new Map([['child', { runRootId: 'parent' }]]);
    const view = (items: HomeWorkItem[]) => (
      <MobileInboxPanel
        open
        tasks={items}
        workFacts={facts}
        activeChatSessionId={null}
        openChatSessionIds={['parent', 'child']}
        triggerRef={createRef<HTMLButtonElement>()}
        onClose={vi.fn()}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        now={NOW}
      />
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const mounted = renderWithIsolatedConnections(view([parent, child]), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    expect(screen.getByText('Child chat')).toBeTruthy();
    fireEvent.contextMenu(screen.getByRole('button', { name: /^Child chat/ }));
    chooseMore('Details');
    await screen.findByRole('dialog', { name: 'Details for Child chat' });
    mounted.rerender(view([parent, { ...child, lifecycleLabel: 'Completed' }]));
    const details = await screen.findByRole('dialog', {
      name: 'Details for Child chat',
    });
    fireEvent.click(within(details).getByRole('button', { name: /Close/ }));
    fireEvent.click(screen.getByRole('button', { name: '1 subtask' }));
    expect(screen.queryByText('Child chat')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '1 subtask' }));
    expect(
      screen.queryByRole('dialog', { name: 'Details for Child chat' }),
    ).toBeNull();
  });

  it('keeps the current folded child visible beyond the Earlier page', () => {
    const history = historicalItems();
    const parent = history[40];
    const child = history[41];
    render(
      <ChatDockInboxPanel
        items={history}
        workFacts={new Map([[child.id, { runRootId: parent.id }]])}
        activeChatSessionId={child.chatSessionId!}
        openChatSessionIds={history.map((entry) => entry.chatSessionId!)}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        onCloseChat={vi.fn()}
        now={NOW}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: /^Earlier(?: · \d+)?$/ }),
    );
    expect(screen.getByText(child.title)).toBeTruthy();
    expect(screen.getByText(parent.title)).toBeTruthy();
  });

  it.each(['desktop', 'mobile'] as const)(
    '%s keeps scope after remount and discloses attention outside it',
    (host) => {
      const items = [
        workItem({
          id: 'local',
          title: 'Local project work',
          projectSlug: 'alpha',
          projectLabel: 'Alpha',
          chatSessionId: 'local',
        }),
        workItem({
          id: 'remote',
          title: 'Remote approval',
          kind: 'remote-session',
          chatSessionId: undefined,
          environmentId: 'remote-station',
          environmentLabel: 'Build server',
          lifecycleLabel: 'Needs attention',
        }),
      ];
      const mount = () =>
        host === 'desktop'
          ? render(
              <ChatDockInboxPanel
                items={items}
                activeChatSessionId={null}
                openChatSessionIds={['local']}
                onFocusChat={vi.fn()}
                onOpenConversation={vi.fn()}
                onOpenSession={vi.fn()}
                onCloseChat={vi.fn()}
                now={NOW}
              />,
            )
          : render(
              <MobileInboxPanel
                open
                tasks={items}
                activeChatSessionId={null}
                openChatSessionIds={['local']}
                onFocusChat={vi.fn()}
                onOpenConversation={vi.fn()}
                onOpenSession={vi.fn()}
                onClose={vi.fn()}
                triggerRef={createRef<HTMLButtonElement>()}
                now={NOW}
              />,
            );
      const first = mount();
      if (host === 'mobile') {
        fireEvent.click(screen.getByRole('button', { name: 'Filter chats' }));
        fireEvent.click(screen.getByRole('button', { name: /^Alpha/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Filter chats' }));
        fireEvent.click(
          screen.getByRole('menuitemradio', { name: 'Alpha · This Station' }),
        );
      }
      expect(screen.queryByText('Remote approval')).toBeNull();
      expect(screen.getByText('Local project work')).toBeTruthy();
      first.unmount();
      deviceSettingsStore.reloadFromStorage();
      mount();
      if (host === 'mobile')
        expect(
          screen.getByRole('button', { name: 'Clear filters' }),
        ).toBeTruthy();
      else
        expect(
          screen.getByRole('button', { name: 'Filter chats: Alpha' }),
        ).toBeTruthy();
      fireEvent.click(
        // Desktop: a note in the first section's heading; the phone keeps its notice.
        screen.getByRole('button', {
          name:
            host === 'desktop'
              ? '1 more needs you outside this filter. Show all chats'
              : '1 needs you outside this filter · Show all',
        }),
      );
      expect(screen.getByText('Remote approval')).toBeTruthy();
    },
  );

  it('filters by pull request on the phone with the same buttons as the rest of the sheet', () => {
    const link = (ref: string, checks?: 'failing') => ({
      provider: 'github',
      host: 'github.com',
      repository: { owner: 'acme', name: 'team' },
      source: 'explicit' as const,
      ref,
      observedAt: '2026-11-25T15:00:00Z',
      status: {
        state: 'current' as const,
        title: 'Fix a check',
        pullRequestState: 'OPEN',
        checks,
      },
    });
    const work = (id: string, title: string) =>
      workItem({ id, title, chatSessionId: id });
    render(
      <MobileInboxPanel
        open
        tasks={[work('red', 'Red work'), work('green', 'Green work')]}
        workFacts={
          new Map([
            ['red', { pullRequests: [link('17', 'failing')] }],
            ['green', { pullRequests: [link('18')] }],
          ])
        }
        activeChatSessionId={null}
        openChatSessionIds={[]}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        onClose={vi.fn()}
        triggerRef={createRef<HTMLButtonElement>()}
        now={NOW}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Filter chats' }));
    const choices = within(
      screen.getByRole('group', { name: 'Pull requests' }),
    );
    fireEvent.click(choices.getByRole('button', { name: 'PR failing' }));
    expect(
      choices
        .getByRole('button', { name: 'PR failing' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    // Nothing changes behind the sheet before it is applied.
    expect(screen.getByText('Green work')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    expect(screen.getByText('Red work')).toBeTruthy();
    expect(screen.queryByText('Green work')).toBeNull();
  });

  it('describes the effective all-work empty state when Current project resolves outside a project', () => {
    act(() => navigationStore.navigate('/'));
    render(
      <MobileInboxPanel
        open
        tasks={[]}
        openChatSessionIds={[]}
        activeChatSessionId={null}
        triggerRef={createRef<HTMLButtonElement>()}
        onClose={vi.fn()}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        onCloseChat={vi.fn()}
        now={NOW}
      />,
    );

    expect(screen.getByText('No chats yet')).toBeTruthy();
    expect(screen.queryByText('No work in this filter.')).toBeNull();
  });

  it('defaults to the project page and respects explicit All work (#4405 A36)', () => {
    const items = [
      workItem({
        id: 'alpha-chat',
        title: 'Alpha project work',
        projectSlug: 'alpha',
        projectLabel: undefined as any,
        chatSessionId: 'alpha-chat',
      }),
      workItem({
        id: 'loose-chat',
        title: 'No project chat',
        chatSessionId: 'loose-chat',
      }),
    ];
    const panel = () => (
      <ChatDockInboxPanel
        items={items}
        activeChatSessionId={null}
        openChatSessionIds={['alpha-chat', 'loose-chat']}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        onCloseChat={vi.fn()}
        now={NOW}
      />
    );
    try {
      act(() => navigationStore.navigate('/projects/alpha/layouts/workbench'));
      const mounted = render(panel());
      const filter = () =>
        screen
          .getByRole('button', { name: /^Filter chats/ })
          .getAttribute('aria-label');
      const openMenu = () =>
        fireEvent.click(screen.getByRole('button', { name: /^Filter chats/ }));
      const choices = () => {
        openMenu();
        const names = screen
          .getAllByRole('menuitemradio')
          .map((choice) => choice.textContent);
        openMenu();
        return names;
      };
      const choose = (name: string) => {
        openMenu();
        fireEvent.click(screen.getByRole('menuitemradio', { name }));
      };
      // With no stored setting a project route scopes the inbox.
      expect(filter()).toBe('Filter chats: Alpha');
      expect(choices()).toEqual([
        'This project: Alpha',
        'All work',
        'This Station',
        'Always Alpha',
      ]);
      expect(screen.getByText('Alpha project work')).toBeTruthy();
      expect(screen.queryByText('No project chat')).toBeNull();
      act(() => navigationStore.navigate('/'));
      mounted.rerender(panel());
      expect(screen.getByText('No project chat')).toBeTruthy();
      expect(screen.getByText('Alpha project work')).toBeTruthy();
      // Off a Project page there is nothing to follow, so no such choice.
      expect(filter()).toBe('Filter chats');
      expect(choices()).toEqual(['All work', 'This Station', 'Alpha']);

      choose('All work');
      act(() => navigationStore.navigate('/projects/alpha'));
      mounted.rerender(panel());
      expect(filter()).toBe('Filter chats');
      expect(screen.getByText('No project chat')).toBeTruthy();
      choose('This project: Alpha');
      expect(screen.queryByText('No project chat')).toBeNull();

      // A pinned Project stays on every page.
      choose('Always Alpha');
      act(() => navigationStore.navigate('/'));
      mounted.rerender(panel());
      expect(screen.queryByText('No project chat')).toBeNull();
      choose('All work');
      expect(screen.getByText('No project chat')).toBeTruthy();
    } finally {
      act(() => navigationStore.navigate('/'));
    }
  });

  it.each(['primary', 'room-request'] as const)(
    '%s chat stays under its Task and the Task destination reveals its workspace',
    (association) => {
      const tasks: TaskListRecord[] = [
        {
          id: 'task-1',
          projectId: 'alpha',
          title: 'Ship release',
          description: '',
          createdBy: 'user',
          priority: 'normal',
          status: 'in_progress',
          ...(association === 'primary'
            ? { sessionId: 'linked-chat' }
            : { workChatConversationIds: ['linked-conversation'] }),
          createdAt: '2026-08-18T11:00:00Z',
          updatedAt: '2026-08-18T11:59:00Z',
        },
      ];
      const chat = workItem({
        id: 'linked-chat',
        conversationId: 'linked-conversation',
        chatSessionId: 'linked-chat',
        title: 'Release conversation',
        lifecycleLabel: 'Needs attention',
      });
      const items = buildHomeWorkItems({
        chats: {},
        sessions: [],
        agents: [],
        tasks,
        chatItems: [chat],
        retainTaskChildren: true,
      });
      const onFocusChat = vi.fn();
      render(
        <ChatDockInboxPanel
          items={items}
          workFacts={buildWorkFacts({ items, tasks })}
          activeChatSessionId={null}
          openChatSessionIds={['linked-chat']}
          onFocusChat={onFocusChat}
          onOpenConversation={vi.fn()}
          onOpenSession={vi.fn()}
          onCloseChat={vi.fn()}
          now={NOW}
        />,
      );
      const lane = screen.getByRole('region', { name: /^Needs you/ });
      expect(within(lane).getByText('Ship release')).toBeTruthy();
      fireEvent.click(
        within(lane).getByRole('button', {
          name: /^Release conversation.*Shared project/,
        }),
      );
      expect(onFocusChat).toHaveBeenCalledWith('linked-chat');
      window.history.replaceState(
        null,
        '',
        '/tasks/task-1?dock=open&chat=linked-chat&taskView=conversation',
      );
      expect(
        within(lane).queryByRole('button', { name: /^Ship release.*alpha/ }),
      ).toBeNull();
      fireEvent.click(
        within(lane).getByRole('button', { name: /^Open task Ship release\b/ }),
      );
      expect(window.location.pathname).toBe('/tasks/task-1');
      expect(new URL(window.location.href).searchParams.get('dock')).toBeNull();
      expect(new URL(window.location.href).searchParams.get('chat')).toBeNull();
      expect(new URL(window.location.href).searchParams.get('taskView')).toBe(
        'overview',
      );
      window.history.replaceState(null, '', '/');
    },
  );

  it.each([
    ['desktop', 'none'],
    ['mobile', 'none'],
    ['desktop', 'child'],
    ['mobile', 'child'],
    ['desktop', 'ambiguous'],
    ['mobile', 'ambiguous'],
  ] as const)(
    '%s groups delegated work with %s Task ownership and opens the child needing approval',
    async (host, association) => {
      const sessions: OrchestrationSessionSummary[] = [
        {
          threadId: 'root',
          displayTitle: 'Release review',
          fixture: 'turnCompleted' as const,
        },
        {
          threadId: 'child',
          displayTitle: 'Security review',
          fixture: 'approvalInOpenTurn' as const,
        },
      ].map(({ fixture, ...identity }) => ({
        provider: 'claude',
        status: 'running',
        controlMode: 'station-owned',
        answerability: { answerable: true },
        isLoaded: true,
        isPersisted: true,
        eventCount: 2,
        createdAt: '2026-08-18T11:59:00Z',
        updatedAt: '2026-08-18T11:59:30Z',
        ...FOLD_FIXTURES[fixture].summary,
        ...identity,
        ...(identity.threadId === 'child'
          ? {
              delegation: { taskId: 'security-task', parentTaskId: 'root' },
            }
          : {}),
      }));
      const tasks: TaskListRecord[] =
        association === 'none'
          ? []
          : ['task-a', 'task-b'].map((id) => ({
              id,
              projectId: 'alpha',
              title: id === 'task-a' ? 'Parent outcome' : 'Child outcome',
              description: '',
              createdBy: 'user',
              priority: 'normal',
              status: 'in_progress',
              createdAt: '2026-08-18T11:00:00Z',
              updatedAt: '2026-08-18T11:59:00Z',
              workChatConversationIds:
                id === 'task-a'
                  ? association === 'ambiguous'
                    ? ['root', 'child']
                    : ['root']
                  : ['child'],
            }));
      const items = buildHomeWorkItems({
        chats: {},
        sessions,
        agents: [],
        tasks,
        retainTaskChildren: true,
      });
      const onOpenSession = vi.fn();
      const common = {
        activeChatSessionId: null,
        openChatSessionIds: [],
        now: NOW,
        onFocusChat: vi.fn(),
        onOpenConversation: vi.fn(),
        onOpenSession,
        onCloseChat: vi.fn(),
        workFacts: buildWorkFacts({ items, sessions, tasks }),
      };
      if (host === 'desktop') {
        render(<ChatDockInboxPanel {...common} items={items} />);
      } else {
        render(
          <MobileInboxPanel
            {...common}
            open
            tasks={items}
            triggerRef={createRef<HTMLButtonElement>()}
            onClose={vi.fn()}
          />,
        );
      }
      const needsYou = screen.getByRole('region', { name: /^Needs you/ });
      if (association === 'none') {
        expect(within(needsYou).getByText('Release review')).toBeTruthy();
        expect(
          within(needsYou).getByText('1 subtask · 1 needs you'),
        ).toBeTruthy();
      } else if (association === 'child') {
        expect(within(needsYou).getByText('Child outcome')).toBeTruthy();
        expect(within(needsYou).queryByText('Parent outcome')).toBeNull();
        expect(
          within(needsYou).getByText('1 work chat · 1 needs you'),
        ).toBeTruthy();
      } else {
        expect(within(needsYou).queryByText('Parent outcome')).toBeNull();
        expect(within(needsYou).queryByText('Child outcome')).toBeNull();
      }
      const child = within(needsYou).getByRole('button', {
        name: /^Security review.*Needs approval/,
      });
      // A chat without a Project says nothing about one.
      expect(child.textContent).not.toContain('No project');
      fireEvent.click(child);
      await vi.waitFor(() =>
        expect(onOpenSession).toHaveBeenCalledWith('child'),
      );
    },
  );

  it.each(['desktop', 'mobile'] as const)(
    '%s pages Earlier history through the real host',
    (host) => {
      const history = historicalItems();
      const handlers = {
        activeChatSessionId: null,
        onCloseChat: vi.fn(),
        onFocusChat: vi.fn(),
        onOpenConversation: vi.fn(),
        onOpenSession: vi.fn(),
        now: NOW,
      };
      if (host === 'desktop') {
        render(
          <ChatDockInboxPanel
            {...handlers}
            items={history}
            openChatSessionIds={[]}
          />,
        );
        expect(document.querySelectorAll('.chat-dock-inbox__row')).toHaveLength(
          0,
        );
        fireEvent.click(
          screen.getByRole('button', { name: /^Earlier(?: · \d+)?$/ }),
        );
      } else {
        render(
          <MobileInboxPanel
            {...handlers}
            open
            tasks={history}
            triggerRef={createRef<HTMLButtonElement>()}
            onClose={vi.fn()}
          />,
        );
      }
      if (host === 'mobile')
        fireEvent.click(
          screen.getByRole('button', { name: /^Earlier(?: · \d+)?$/ }),
        );
      expect(document.querySelectorAll('.chat-dock-inbox__row')).toHaveLength(
        20,
      );
      const more = screen.getByRole('button', {
        name: 'Show more earlier chats and tasks',
      });
      more.focus();
      fireEvent.click(more);
      expect(document.querySelectorAll('.chat-dock-inbox__row')).toHaveLength(
        40,
      );
      expect(document.activeElement).toBe(more);
      fireEvent.click(more);
      expect(document.querySelectorAll('.chat-dock-inbox__row')).toHaveLength(
        45,
      );
      expect(
        screen.queryByRole('button', {
          name: 'Show more earlier chats and tasks',
        }),
      ).toBeNull();
      fireEvent.click(
        screen.getByRole('button', {
          name: /^Historical work 44.*Shared project/,
        }),
      );
      expect(handlers.onFocusChat).toHaveBeenCalledWith('history-44');
    },
  );

  it.each([
    { host: 'desktop', currentId: 'history-40' },
    { host: 'mobile', currentId: 'history-40' },
    { host: 'desktop', currentId: 'thread-history-40' },
    { host: 'mobile', currentId: 'thread-history-40' },
  ])(
    '$host keeps the current Earlier row beyond page one ($currentId)',
    ({ host, currentId }) => {
      const history = historicalItems();
      const handlers = {
        activeChatSessionId: currentId,
        onFocusChat: vi.fn(),
        onOpenConversation: vi.fn(),
        onOpenSession: vi.fn(),
        onCloseChat: vi.fn(),
        now: NOW,
      };
      if (host === 'desktop') {
        render(
          <ChatDockInboxPanel
            {...handlers}
            items={history}
            openChatSessionIds={['history-40']}
          />,
        );
        fireEvent.click(
          screen.getByRole('button', { name: /^Earlier(?: · \d+)?$/ }),
        );
      } else {
        render(
          <MobileInboxPanel
            {...handlers}
            open
            tasks={history}
            triggerRef={createRef<HTMLButtonElement>()}
            onClose={vi.fn()}
          />,
        );
      }
      if (host === 'mobile')
        fireEvent.click(
          screen.getByRole('button', { name: /^Earlier(?: · \d+)?$/ }),
        );
      const current = screen.getByRole('button', {
        name: /^Historical work 40.*Shared project/,
      });
      expect(current.getAttribute('aria-current')).toBe('true');
      expect(document.querySelectorAll('.chat-dock-inbox__row')).toHaveLength(
        21,
      );
      expect(
        screen.queryByRole('button', {
          name: /^Historical work 39.*Shared project/,
        }),
      ).toBeNull();
    },
  );

  it('desktop panel host renders the shared anatomy', () => {
    const { container } = renderPanelHost(
      workItem({ lifecycleLabel: 'Ready' }),
    );
    expectSharedRowAnatomy(container);
    expect(
      screen.getByRole('button', {
        name: /^Shared row title.*Shared project/,
      }),
    ).not.toBeNull();
  });

  it('sheet host renders the same shared anatomy with touch chrome', () => {
    renderSheetHost(workItem({ lifecycleLabel: 'Ready' }));
    const dialog = screen.getByRole('region', { name: 'Chats' });
    expectSharedRowAnatomy(dialog);
    expect(
      screen.getByRole('button', {
        name: /^Shared row title.*Shared project/,
      }),
    ).not.toBeNull();
    // The sheet's rows use the always-visible ≥44px action chrome.
    expect(dialog.querySelector('.inbox-row--touch')).not.toBeNull();
    expect(dialog.querySelector('.inbox-row--hover')).toBeNull();
    // Chrome stays host-owned: the pinned accessible names survive.
    expect(screen.getByRole('region', { name: 'Chats' })).not.toBeNull();
  });

  // Rendered through the shared row directly: a 3h-old terminal row lives in
  // the collapsed "Earlier" section in the panel host, and what these two pin
  // is the ROW anatomy, not the section chrome.
  it('a terminal row keeps its recency beside its status', () => {
    const { container } = render(
      <InboxRow
        item={workItem({
          lifecycleLabel: 'Failed',
          updatedAt: NOW - 3 * 3_600_000,
        })}
        isCurrent={false}
        isSnoozed={false}
        now={NOW}
        onActivate={vi.fn()}
      />,
    );
    expect(container.querySelector('.inbox-row__word')?.textContent).toBe(
      'Failed',
    );
    expect(container.querySelector('.inbox-row__time')?.textContent).toBe('3h');
  });

  it('a row with no real timestamp renders its status alone, never a fabricated duration', () => {
    const { container } = render(
      <InboxRow
        item={workItem({ lifecycleLabel: 'Failed', updatedAt: 0 })}
        isCurrent={false}
        isSnoozed={false}
        now={NOW}
        onActivate={vi.fn()}
      />,
    );
    expect(container.querySelector('.inbox-row__word')?.textContent).toBe(
      'Failed',
    );
    expect(container.querySelector('.inbox-row__time')).toBeNull();
  });

  it('keeps the existing row actions when the Inbox preview is off', () => {
    renderPanelHost(workItem({ conversationId: 'chat-id' }));
    const row = screen.getByRole('button', { name: /^Shared row title/ });
    for (const open of [
      () => fireEvent.contextMenu(row),
      () => fireEvent.keyDown(row, { key: 'ContextMenu' }),
      () =>
        fireEvent.click(
          screen.getByRole('button', { name: 'Actions for Shared row title' }),
        ),
    ]) {
      open();
      expect(screen.getByRole('menuitem', { name: 'Mark done' })).toBeTruthy();
      expect(screen.queryByRole('menuitem', { name: 'Pin to top' })).toBeNull();
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      expect(screen.queryByRole('menu')).toBeNull();
    }
  });

  it.each([
    { environmentId: 'away' },
    { delegationEnvironmentKind: 'peer' as const },
    { conversationId: undefined },
  ])(
    'does not make local links for remote or temporary rows %o',
    (overrides) => {
      render(
        <InboxRow
          item={workItem({ conversationId: 'chat-id', ...overrides })}
          isCurrent={false}
          isSnoozed={false}
          now={NOW}
          onActivate={vi.fn()}
          done={{ done: false, onSelect: vi.fn() }}
        />,
      );
      fireEvent.contextMenu(screen.getByTestId('inbox-row'));
      expect(screen.getByRole('menuitem', { name: 'Mark done' })).toBeTruthy();
      expect(screen.queryByRole('menuitem', { name: 'Copy link' })).toBeNull();
      expect(
        screen.queryByRole('menuitem', { name: 'Open in a new tab' }),
      ).toBeNull();
    },
  );

  it('keeps pending Task commands disabled and opens a new tab without activating the row', () => {
    const activate = vi.fn();
    const done = vi.fn();
    render(
      <InboxTaskRow
        item={workItem({ kind: 'task', id: 'task-id' })}
        isSnoozed={false}
        now={NOW}
        onActivate={activate}
        done={{ done: false, pending: true, onSelect: done }}
      />,
    );
    const row = screen.getByRole('button', {
      name: /^Open task Shared row title/,
    });
    fireEvent.keyDown(row, { key: 'F10', shiftKey: true });
    const pending = screen.getByRole('menuitem', { name: 'Mark done' });
    expect(pending).toHaveProperty('disabled', true);
    fireEvent.click(pending);
    expect(done).not.toHaveBeenCalled();
    const newTab = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      fireEvent.click(
        screen.getByRole('menuitem', { name: 'Open in a new tab' }),
      );
      expect(newTab).toHaveBeenCalledWith(
        `${window.location.origin}/tasks/task-id`,
        '_blank',
        'noopener,noreferrer',
      );
      expect(activate).not.toHaveBeenCalled();
    } finally {
      newTab.mockRestore();
    }
  });

  it('opens a desktop row menu with right-click and keyboard, then shows details and suppresses the hover card', async () => {
    enableInboxRowActions();
    const item = workItem({
      conversationId: 'chat-id',
      orchestrationThreadId: 'session-id',
    });
    renderPanelHost(item);
    const row = () => screen.getByRole('button', { name: /^Shared row title/ });
    act(() => row().focus());
    expect(await screen.findByRole('tooltip')).toBeTruthy();
    fireEvent.contextMenu(row(), { clientX: 20, clientY: 30 });
    expect(screen.queryByRole('tooltip')).toBeNull();
    const menu = () =>
      screen.getByRole('menu', { name: 'Actions for Shared row title' });
    fireEvent.click(
      within(menu()).getByRole('menuitem', { name: 'Pin to top' }),
    );
    const pinned = screen.getByRole('region', { name: /^Pinned(?: · 1)?$/ });
    expect(
      within(pinned).getByRole('button', { name: /Shared row title.*Pinned/ }),
    ).toBeTruthy();
    expect(
      screen.getAllByRole('button', { name: /^Shared row title/ }),
    ).toHaveLength(1);
    fireEvent.keyDown(row(), { key: 'ContextMenu' });
    fireEvent.click(
      within(menu()).getByRole('menuitem', { name: 'View details' }),
    );
    const details = await screen.findByRole('dialog', {
      name: 'Details for Shared row title',
    });
    expect(within(details).getByText('chat-id')).toBeTruthy();
    expect(within(details).getByText('session-id')).toBeTruthy();
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.click(
      within(details).getByRole('button', { name: 'Close details' }),
    );
    await waitFor(() => expect(document.activeElement).toBe(row()));
    fireEvent.keyDown(row(), { key: 'F10', shiftKey: true });
    fireEvent.click(within(menu()).getByRole('menuitem', { name: 'Unpin' }));
    expect(
      screen.queryByRole('region', { name: /^Pinned(?: · 1)?$/ }),
    ).toBeNull();
  });

  it('copies both conversation IDs and omits copy actions for a local draft key', async () => {
    enableInboxRowActions();
    const writeText = vi.fn().mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const show = (item: HomeWorkItem) => (
      <ToastProvider>
        <InboxRow
          item={item}
          now={NOW}
          onActivate={vi.fn()}
          isSnoozed={false}
          isCurrent={false}
          hoverCard={false}
        />
      </ToastProvider>
    );
    try {
      const { rerender } = render(
        show(
          workItem({
            conversationId: 'chat-id',
            orchestrationThreadId: 'session-id',
          }),
        ),
      );
      const open = () =>
        fireEvent.contextMenu(
          screen.getByRole('button', { name: /^Shared row title/ }),
        );
      open();
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy chat ID' }));
      await waitFor(() =>
        expect(writeText).toHaveBeenLastCalledWith('chat-id'),
      );
      open();
      fireEvent.click(
        screen.getByRole('menuitem', { name: 'Copy session ID' }),
      );
      await waitFor(() =>
        expect(writeText).toHaveBeenLastCalledWith('session-id'),
      );
      rerender(
        show(
          workItem({
            lifecycleLabel: 'Draft',
            chatSessionId: 'local-tab-only',
          }),
        ),
      );
      open();
      expect(screen.getByRole('menuitem', { name: 'Pin to top' })).toBeTruthy();
      expect(screen.queryByRole('menuitem', { name: /^Copy/ })).toBeNull();
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
      toastStore.clear();
    }
  });

  it('copies task and session IDs from the desktop task menu and reports success', async () => {
    enableInboxRowActions();
    const writeText = vi.fn().mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    toastStore.clear();
    const item = workItem({
      kind: 'task',
      id: 'task-id',
      taskSessionId: 'task-session',
    });
    try {
      render(
        <ToastProvider>
          <InboxTaskRow
            isSnoozed={false}
            item={item}
            now={NOW}
            onActivate={vi.fn()}
          />
        </ToastProvider>,
      );
      const row = () =>
        screen.getByRole('button', { name: /^Open task Shared row title/ });
      const select = (name: string) =>
        fireEvent.click(screen.getByRole('menuitem', { name }));
      fireEvent.contextMenu(row());
      select('Copy task ID');
      await waitFor(() =>
        expect(toastStore.getSnapshot().at(-1)?.message).toBe(
          'Copied to clipboard',
        ),
      );
      fireEvent.keyDown(row(), { key: 'F10', shiftKey: true });
      select('Copy session ID');
      await waitFor(() =>
        expect(writeText.mock.calls).toEqual([['task-id'], ['task-session']]),
      );
      fireEvent.keyDown(row(), { key: 'ContextMenu' });
      select('Pin to top');
      expect(
        screen.getByRole('button', {
          name: /^Open task Shared row title.*, Pinned$/,
        }),
      ).toBe(row());
      fireEvent.contextMenu(row());
      select('Unpin');
      expect(
        screen.queryByRole('button', { name: /^Open task .*Pinned$/ }),
      ).toBeNull();
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
      toastStore.clear();
    }
  });

  it.each([
    ['Harbor Helper is working', 'Running', 'Working'],
    ['Harbor Helper needs your approval', 'Needs attention', 'Needs approval'],
    ['In progress · nobody working', 'Ready', 'In progress'],
    ['To do', 'Ready', 'To do'],
  ] as const)(
    'a Task’s narrow status column says "%s" briefly',
    (state, lifecycleLabel, short) => {
      renderSheetHost(
        workItem({
          id: 'task-id',
          kind: 'task',
          kindLabel: `Task · ${state}`,
          lifecycleLabel,
          chatSessionId: undefined,
          // A Task joins the list of chats with its first one.
          taskSessionId: 'task-session',
        }),
      );
      const row = screen.getByRole('button', {
        name: /^Open task Shared row title/,
      });
      expect(row.querySelector('.inbox-row__word')?.textContent).toBe(short);
      // The whole sentence, with who it is, is one hover away.
      expect(
        row.querySelector('.inbox-row__status')?.getAttribute('title'),
      ).toBe(state);
    },
  );

  it('keeps Task identity actions separate from chat commands in mobile Details', async () => {
    enableInboxRowActions();
    renderSheetHost(
      workItem({
        id: 'task-id',
        kind: 'task',
        chatSessionId: undefined,
        taskSessionId: 'task-session',
      }),
    );
    const row = screen.getByRole('button', {
      name: /^Open task Shared row title/,
    });
    fireEvent.keyDown(row, { key: 'ContextMenu' });
    chooseMore('Details');
    const sheet = within(
      await screen.findByRole('dialog', {
        name: 'Details for Shared row title',
      }),
    );
    expect(sheet.getByRole('button', { name: 'Copy task ID' })).toBeTruthy();
    expect(sheet.getByRole('button', { name: 'Copy session ID' })).toBeTruthy();
    expect(sheet.queryByRole('button', { name: 'Open chat' })).toBeNull();
    fireEvent.click(sheet.getByRole('button', { name: 'Pin to top' }));
    const pinned = await screen.findByRole('region', {
      name: /^Pinned(?: · 1)?$/,
    });
    expect(
      within(pinned).getByRole('button', {
        name: /^Open task Shared row title/,
      }),
    ).toBeTruthy();
  });

  it('offers Pin and identity actions in mobile selection and Details', async () => {
    enableInboxRowActions();
    renderSheetHost(
      workItem({
        conversationId: 'mobile-chat',
        orchestrationThreadId: 'mobile-session',
      }),
    );
    const selectRow = () => {
      const row = screen.getByRole('button', { name: /^Shared row title/ });
      vi.useFakeTimers();
      try {
        fireEvent.pointerDown(row, { pointerType: 'touch', button: 0 });
        act(() => vi.advanceTimersByTime(500));
        fireEvent.pointerUp(row, { pointerType: 'touch' });
        fireEvent.click(row);
      } finally {
        vi.useRealTimers();
      }
    };
    selectRow();
    openMore();
    expect(screen.getByRole('menuitem', { name: 'Copy chat ID' })).toBeTruthy();
    expect(
      screen.getByRole('menuitem', { name: 'Copy session ID' }),
    ).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'Escape',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Pin' }));
    expect(
      await screen.findByRole('region', { name: /^Pinned(?: · 1)?$/ }),
    ).toBeTruthy();
    selectRow();
    expect(screen.getByRole('button', { name: 'Unpin' })).toBeTruthy();
    chooseMore('Details');
    const sheet = await screen.findByRole('dialog', {
      name: 'Details for Shared row title',
    });
    expect(within(sheet).getByText('mobile-chat')).toBeTruthy();
    expect(within(sheet).getByText('mobile-session')).toBeTruthy();
    expect(
      within(sheet).getByRole('button', { name: 'Copy chat ID' }),
    ).toBeTruthy();
    expect(
      within(sheet).getByRole('button', { name: 'Copy session ID' }),
    ).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Unpin' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: /^Pinned(?: · 1)?$/ }),
      ).toBeNull(),
    );
  });

  it('places Pinned above a saved section order and wakes a row when pinning it', () => {
    enableInboxRowActions();
    deviceSettingsStore.set('inboxSections', {
      snoozed: true,
      earlier: false,
      order: ['running', 'snoozed'],
    });
    writeSnooze('chat:shared', Date.now() + 60_000, NOW);
    renderPanelHost(workItem(), undefined, undefined, [
      workItem({
        id: 'other-running',
        chatSessionId: 'other',
        title: 'Other running chat',
      }),
    ]);
    const snoozed = screen.getByRole('region', { name: /^Snoozed/ });
    fireEvent.contextMenu(
      within(snoozed).getByRole('button', { name: /^Shared row title/ }),
    );
    expect(screen.getByRole('menuitem', { name: 'Wake now' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pin to top' }));
    expect(
      screen
        .getAllByRole('region')
        .find((region) => region.classList.contains('chat-dock-inbox__group')),
    ).toBe(screen.getByRole('region', { name: /^Pinned(?: · 1)?$/ }));
    expect(screen.getByRole('region', { name: /^Working/ })).toBeTruthy();
    expect(screen.queryByRole('region', { name: /^Snoozed/ })).toBeNull();
  });

  it('a selected phone row snoozes from its Details sheet', async () => {
    renderSheetHost(workItem());
    expect(
      screen.queryByRole('button', { name: 'Snooze Shared row title' }),
    ).toBeNull();
    fireEvent.contextMenu(
      screen.getByRole('button', { name: /^Shared row title/ }),
    );
    chooseMore('Details');
    expect(
      await screen.findByRole('button', { name: /^Tomorrow morning,/ }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mark done' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Tomorrow morning,/ }));
    const snoozed = screen.getByRole('region', { name: 'Snoozed · 1' });
    fireEvent.click(
      within(snoozed).getByRole('button', { name: 'Snoozed · 1' }),
    );
    expect(
      within(snoozed).getByRole('button', {
        name: /^Shared row title.*Shared project/,
      }),
    ).toBeTruthy();
  });

  it('the desktop panel’s snooze is in the one row menu, which opens the duration choice (D7)', () => {
    renderPanelHost(workItem());
    const snooze = screen.getByRole('button', {
      name: 'Actions for Shared row title',
    });
    expect(snooze.getAttribute('aria-haspopup')).toBe('menu');
    expect(
      screen.queryByRole('button', {
        name: 'Choose snooze duration for Shared row title',
      }),
    ).toBeNull();
    // Pressing it opens the choice and snoozes nothing: a one-tap default
    // would hide the row before the user said for how long.
    fireEvent.click(snooze);
    const menu = screen.getByRole('menu', {
      name: 'Actions for Shared row title',
    });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((option) => option.firstChild?.textContent),
    ).toEqual([
      'Open chat',
      'Mark done',
      ...snoozeChoices(NOW).map((choice) => choice.label),
    ]);
    expect(screen.queryByRole('button', { name: 'Snoozed · 1' })).toBeNull();
    fireEvent.click(
      within(menu).getByRole('menuitem', { name: /^In 1 hour,/ }),
    );
    expect(screen.getByRole('button', { name: 'Snoozed · 1' })).not.toBeNull();
  });

  it('sheet host renders the answerability observation through the shared row', () => {
    renderSheetHost(
      workItem({
        lifecycleLabel: 'Unanswerable',
        unanswerableNotice:
          'Unanswerable by the serving Station — observed by station-1 at 2026-08-18T00:00:00.000Z.',
      }),
    );
    expect(screen.getByTestId('inbox-row-answerability').textContent).toContain(
      'observed by station-1',
    );
  });

  it('both hosts keep the full title and failure reason on ellipsized rows', () => {
    const title = 'What can you help me with? List your capabilities.';
    const failureNotice =
      'The engine reported an error: Claude model "claude-opus-5" failed: stream ended early.';
    for (const renderHost of [renderPanelHost, renderSheetHost]) {
      const { unmount } = renderHost(
        workItem({ title, failureNotice, lifecycleLabel: 'Failed' }),
      );
      const row = screen.getByTestId('inbox-row');
      expect(
        row.querySelector('.chat-dock-inbox__title')?.getAttribute('title'),
      ).toBe(title);
      expect(
        screen.getByTestId('inbox-row-failure-reason').getAttribute('title'),
      ).toBe(failureNotice);
      unmount();
    }
  });

  it('a snooze written in one host is read by the other (same store, same key)', async () => {
    const item = workItem();
    const sheet = renderSheetHost(item);
    fireEvent.contextMenu(
      screen.getByRole('button', { name: /^Shared row title/ }),
    );
    chooseMore('Details');
    fireEvent.click(await screen.findByRole('button', { name: /^In 1 hour,/ }));
    sheet.unmount();

    renderPanelHost(item);
    const snoozedToggle = screen.getByRole('button', { name: 'Snoozed · 1' });
    fireEvent.click(snoozedToggle);
    fireEvent.click(
      screen.getByRole('button', { name: 'Actions for Shared row title' }),
    );
    expect(screen.getByRole('menuitem', { name: 'Wake now' })).not.toBeNull();
  });
});

/**
 * archive#2802 — the agent icon on an inbox row.
 *
 * The rule these pin is not "an icon appears" but WHICH rows get one: only a
 * row whose own committed `agentSlug` resolves in the live catalog. A row
 * that names no agent, and a row naming an agent this build cannot resolve,
 * both render NO icon — never a generic mark that would imply an engine
 * executed the work (the misattribution `home-view-model.ts`'s
 * `safeAgentLabel` docblock records).
 */
describe('inbox rows show the agent they belong to (station#2802)', () => {
  it('renders the restored handoff current child identity', () => {
    renderPanelHost(
      workItem({
        agentSlug: 'claude',
        agentLabel: 'Claude Code',
        model: 'claude-opus-5',
        modelLabel: 'Opus 5',
        lifecycleLabel: 'Completed',
      }),
      vi.fn(),
      [{ slug: 'claude', name: 'Claude Code' }] as any,
    );
    const row = screen.getByTestId('inbox-row');
    // A hover row draws the agent as its mark, named in the mark's tooltip.
    const marks = row.querySelector('[data-testid="identity-marks"]');
    expect(marks?.getAttribute('title')).toBe('Claude Code');
    expect(row.textContent).not.toContain('Codex');
  });
  beforeEach(() => {
    localStorage.clear();
    deviceSettingsStore.reloadFromStorage();
  });

  const sessionItem = (overrides: Partial<HomeWorkItem> = {}) =>
    workItem({
      id: 'thread-1',
      kind: 'orchestration',
      kindLabel: 'Session',
      chatSessionId: undefined,
      orchestrationThreadId: 'thread-1',
      agentLabel: 'Codex',
      ...overrides,
    });

  function avatarOf(root: ParentNode) {
    return root.querySelector('.chat-dock-inbox__avatar');
  }

  it('renders the row agent’s own icon when its slug resolves in the catalog', () => {
    const { container } = renderPanelHost(
      sessionItem({ agentSlug: 'codex' }),
      vi.fn(),
      AGENTS,
    );
    const avatar = avatarOf(container);
    expect(avatar).not.toBeNull();
    // Not merely "some icon": the mark resolved for THIS row's agent.
    expect(avatar?.getAttribute('data-brand-key')).toBe('codex');
  });

  it('renders no icon for a row that names no agent', () => {
    const { container } = renderPanelHost(
      sessionItem({ agentSlug: undefined }),
      vi.fn(),
      AGENTS,
    );
    expect(avatarOf(container)).toBeNull();
    // The row is otherwise whole — this is an absent icon, not a broken row.
    expect(
      container.querySelector('.chat-dock-inbox__title')?.textContent,
    ).toBe('Shared row title');
  });

  it('renders no icon for a row whose agent does not resolve, rather than a stand-in', () => {
    const { container } = renderPanelHost(
      // A slug the catalog has never heard of — a deleted agent, or one from
      // a plugin this build does not carry.
      sessionItem({ agentSlug: 'agent-that-is-gone' }),
      vi.fn(),
      AGENTS,
    );
    expect(avatarOf(container)).toBeNull();
    expect(container.querySelector('.identity-marks .brand-icon')).toBeNull();
  });

  it('an unresolved row keeps its whole meta line, in words', () => {
    renderPanelHost(
      sessionItem({ agentSlug: 'agent-that-is-gone' }),
      vi.fn(),
      AGENTS,
    );
    // No mark to stand for it, so the agent stays in words after the project.
    const row = screen.getByRole('button', {
      name: /^Shared row title.*Shared project.*Codex/,
    });
    expect(within(row).getByText('Codex')).toBeTruthy();
  });

  it('adds no icon column at all for a host that supplies no catalog', () => {
    // Compact inbox callers render these rows with no catalog;
    // its layout must be untouched by this feature.
    const { container } = renderPanelHost(sessionItem({ agentSlug: 'codex' }));
    expect(avatarOf(container)).toBeNull();
    expect(container.querySelector('.chat-dock-inbox__item')).not.toBeNull();
  });

  it('draws the icon decoratively: no new name, no new tab stop', () => {
    const withIcon = renderPanelHost(
      sessionItem({ agentSlug: 'codex' }),
      vi.fn(),
      AGENTS,
    );
    const avatar = avatarOf(withIcon.container);
    // Decorative by construction: `BrandIcon` only takes `role="img"` when a
    // caller passes an accessible label, and this call site deliberately does
    // not — the agent is already stated in words on the meta line.
    expect(avatar?.getAttribute('aria-hidden')).toBe('true');
    expect(avatar?.getAttribute('role')).toBeNull();
    expect(avatar?.hasAttribute('tabindex')).toBe(false);
    // The row's accessible name is unchanged by the icon.
    expect(
      screen.getByRole('button', { name: /^Shared row title.*Shared project/ }),
    ).not.toBeNull();
    const focusableWithIcon = withIcon.container.querySelectorAll(
      '.chat-dock-inbox__row button',
    ).length;
    withIcon.unmount();

    const withoutIcon = renderPanelHost(sessionItem({ agentSlug: 'codex' }));
    expect(
      withoutIcon.container.querySelectorAll('.chat-dock-inbox__row button')
        .length,
    ).toBe(focusableWithIcon);
  });

  it('renders the same icon through the mobile sheet chrome', () => {
    renderSheetHost(sessionItem({ agentSlug: 'codex' }), vi.fn(), AGENTS);
    const dialog = screen.getByRole('region', { name: 'Chats' });
    expect(avatarOf(dialog)?.getAttribute('data-brand-key')).toBe('codex');
  });
});

/**
 * #3355: the catalog resolved the row's agent but could not report its
 * engine (the server's attribution read failed). The row's own recorded
 * `provider` then supplies the mark — gated so it never names an engine for
 * an unresolved agent, an ACP agent, or an agent with no engine binding.
 */
describe('inbox row engine fallback for a resolved agent without engineId (#3355)', () => {
  beforeEach(() => {
    localStorage.clear();
    deviceSettingsStore.reloadFromStorage();
  });

  const reviewer = {
    slug: 'reviewer',
    name: 'Reviewer',
    execution: { agentConnectionId: 'codex' },
  };

  function rowFor(overrides: Partial<HomeWorkItem>) {
    return workItem({
      kind: 'orchestration',
      kindLabel: 'Session',
      chatSessionId: undefined,
      orchestrationThreadId: 'thread-1',
      agentLabel: 'Reviewer',
      agentSlug: 'reviewer',
      ...overrides,
    });
  }

  function avatar(agents: unknown[], item: HomeWorkItem) {
    const { container } = renderPanelHost(item, vi.fn(), agents as any);
    return container.querySelector('.chat-dock-inbox__avatar');
  }

  it('draws the recorded engine mark, not initials, for an engine-bound agent', () => {
    expect(
      avatar([reviewer], rowFor({ provider: 'codex' as never }))?.getAttribute(
        'data-brand-key',
      ),
    ).toBe('codex');
  });

  it('keeps the agent’s own identicon when the row recorded no engine', () => {
    const icon = avatar([reviewer], rowFor({}));
    expect(icon?.getAttribute('data-brand-key')).toBeNull();
    expect(icon?.textContent).toBe('RE');
  });

  // #4266: a row draws the engine(s) that RAN it first, so the gates below
  // are the agent fallback's (`inboxRowIconAgent`), reached only when no
  // markable engine is on record.
  it('never stands an engine in for an agent the catalog does not resolve', () => {
    expect(
      inboxRowIconAgent(
        rowFor({ agentSlug: 'gone', provider: 'codex' as never }),
        [reviewer],
      ),
    ).toBeNull();
    expect(
      avatar([reviewer], rowFor({ agentSlug: 'gone', provider: undefined })),
    ).toBeNull();
  });

  it('an ACP-bound agent keeps its own identity even beside a branded provider', () => {
    const acpAgent = {
      slug: 'reviewer',
      name: 'Reviewer',
      execution: { agentConnectionId: 'kiro' },
      engineConnectionType: 'acp',
    };
    expect(
      inboxRowIconAgent(rowFor({ provider: 'codex' as never }), [acpAgent]),
    ).toBe(acpAgent);
  });

  it('an agent reporting acp yields to its own identity, not initials of an engine', () => {
    const resolved = inboxRowIconAgent(rowFor({ provider: 'codex' as never }), [
      { ...reviewer, engineId: 'acp' },
    ]);
    expect(resolved?.engineId).toBeUndefined();
    expect(resolved?.slug).toBe('reviewer');
  });

  it('an agent with no engine binding is not given the Station mark', () => {
    const unbound = { slug: 'reviewer', name: 'Reviewer' };
    expect(
      inboxRowIconAgent(rowFor({ provider: 'station-agent' as never }), [
        unbound,
      ]),
    ).toBe(unbound);
  });

  it('the Station agent on an engine with no mark draws Station’s own mark, not "ST"', () => {
    // The owner's server: Station bound to an ACP OpenCode connection, so the
    // catalog reports engineId `acp`. The row recorded no engine.
    const station = {
      slug: 'station',
      name: 'Station',
      engineId: 'acp',
      engineConnectionType: 'acp',
      execution: { agentConnectionId: 'opencode' },
    };
    const icon = avatar(
      [station],
      rowFor({
        agentSlug: 'station',
        agentLabel: 'Station',
        provider: undefined,
      }),
    );
    expect(icon?.getAttribute('data-brand-key')).toBe('station');
    expect(icon?.textContent).not.toBe('ST');
  });

  it('draws every engine the thread ran on, in order, with +N past three', () => {
    const { container } = renderPanelHost(
      rowFor({
        agentSlug: 'station',
        agentLabel: 'Station',
        provider: 'codex' as never,
        executionProviders: ['claude', 'codex'] as never,
      }),
      vi.fn(),
      [] as any,
    );
    const marks = [
      ...container.querySelectorAll(
        '[data-testid="identity-marks"] .brand-icon',
      ),
    ].map((mark) => mark.getAttribute('data-brand-key'));
    expect(marks).toEqual(['claude', 'codex']);
    expect(
      container
        .querySelector('[data-testid="identity-marks"]')
        ?.getAttribute('title'),
    ).toBe('Station — Ran on Claude Code, Codex');
    // The marks stand for the names, so a screen reader hears them.
    expect(
      screen.getByRole('img', { name: 'Station, Claude Code, Codex' }),
    ).toBeTruthy();

    const many = renderPanelHost(
      rowFor({
        executionProviders: ['claude', 'codex', 'opencode', 'kiro'] as never,
      }),
      vi.fn(),
      [] as any,
    );
    expect(
      many.container.querySelectorAll(
        '[data-testid="identity-marks"] .brand-icon',
      ),
    ).toHaveLength(3);
    expect(
      many.container.querySelector('.identity-marks__more')?.textContent,
    ).toBe('+1');
  });

  it('a recorded engine with no bundled mark adds nothing', () => {
    const icon = avatar([reviewer], rowFor({ provider: 'acp' as never }));
    expect(icon?.getAttribute('data-brand-key')).toBeNull();
    expect(icon?.textContent).toBe('RE');
  });

  it('returns the catalog entry by reference when no fallback applies', () => {
    const agents = [{ ...reviewer, engineId: 'codex' as never }];
    expect(
      inboxRowIconAgent(rowFor({ provider: 'claude' as never }), agents),
    ).toBe(agents[0]);
  });
});

it.each([0, 1, 2])(
  'an in-progress Task with %i running work chats counts actual chats and keeps one Task entry',
  (count) => {
    const task: TaskListRecord = {
      id: 'outcome',
      projectId: 'alpha',
      title: 'One outcome',
      description: '',
      status: 'in_progress',
      priority: 'normal',
      createdBy: 'user',
      createdAt: '2026-08-18T11:00:00Z',
      updatedAt: '2026-08-18T11:59:00Z',
      workChatConversationIds: Array.from(
        { length: count },
        (_, i) => `conversation-${i}`,
      ),
    };
    const chats = Array.from({ length: count }, (_, i) =>
      workItem({
        id: `chat-${i}`,
        chatSessionId: `chat-${i}`,
        conversationId: `conversation-${i}`,
        title: `Working chat ${i}`,
        lifecycleLabel: 'Running',
      }),
    );
    const items = buildHomeWorkItems({
      chats: {},
      sessions: [],
      agents: [],
      tasks: [task],
      chatItems: chats,
      retainTaskChildren: true,
    });
    const facts = buildWorkFacts({ items, tasks: [task] });
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <WorkingChatCount items={items} facts={facts} />
        <ChatDockInboxPanel
          items={items}
          workFacts={facts}
          activeChatSessionId={null}
          openChatSessionIds={[]}
          onFocusChat={vi.fn()}
          onOpenConversation={vi.fn()}
          onOpenSession={vi.fn()}
          onCloseChat={vi.fn()}
          now={NOW}
        />
      </QueryClientProvider>,
    );
    expect(
      screen.getByRole('status', { name: 'Working chats' }).textContent,
    ).toBe(String(count));
    if (!count) {
      // Without a chat it is no part of a list of chats, until it is searched.
      expect(screen.queryByText('One outcome')).toBeNull();
      fireEvent.change(
        screen.getByRole('searchbox', { name: 'Search chats' }),
        {
          target: { value: 'One outcome' },
        },
      );
    }
    const lane = screen.getByRole('region', {
      name: count ? /^Working/ : /^Not started/,
    });
    expect(
      within(lane).getAllByRole('button', { name: /^Open task One outcome\b/ }),
    ).toHaveLength(1);
    // The chats are not in the session list here, so nobody is named.
    expect(within(lane).getByText('In progress')).toBeTruthy();
    if (count)
      expect(
        within(lane).getByRole('button', {
          name: `${count} work chat${count === 1 ? '' : 's'}`,
        }),
      ).toBeTruthy();
  },
);

it('orders visible pins by timestamp and recency without duplicating folded members', () => {
  const root = workItem({ id: 'root' });
  const child = workItem({ id: 'child', updatedAt: NOW });
  const newest = workItem({ id: 'newest', updatedAt: NOW - 1 });
  const snoozed = workItem({ id: 'snoozed' });
  const items = [root, child, newest, snoozed];
  const facts = new Map([['child', { runRootId: 'root' }]]);
  const grouped = (pins: ReturnType<typeof readInboxPins>) =>
    groupMobileActivity(
      items,
      NOW,
      { snoozed: NOW + 1 },
      facts,
      undefined,
      pins,
    );
  const withChild = grouped({
    child: { pinnedAt: 20 },
    newest: { pinnedAt: 20 },
    snoozed: { pinnedAt: 30 },
  });
  expect(withChild[0].id).toBe('pinned');
  expect(withChild[0].items).toEqual([child, newest]);
  expect(withChild.find((group) => group.id === 'running')?.items).toEqual([
    root,
  ]);
  expect(withChild[0].childrenById?.has('root')).toBe(false);
  expect(withChild.find((group) => group.id === 'snoozed')?.items).toEqual([
    snoozed,
  ]);

  const withRoot = grouped({
    root: { pinnedAt: 30 },
    child: { pinnedAt: 20 },
    newest: { pinnedAt: 25 },
  });
  expect(withRoot[0].items).toEqual([root, newest]);
  expect(withRoot[0].childrenById?.get('root')).toEqual([child]);
  expect(withRoot.flatMap((group) => group.items)).not.toContain(child);
});
