import {
  ChildChatPresentationContext,
  type ChildChatTarget,
} from '../components/chat-dock/ChildChatNavigationContext';
/**
 * @vitest-environment jsdom
 */

import { fireEvent, screen, within } from '@testing-library/react';
import { createRef } from 'react';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { DockMoreAction } from '../components/chat-dock/ChatDockHeaderMoreMenu';
import {
  type ChatDockMobileDockToggle,
  type ChatDockMobileExtentToggle,
  ChatDockMobileHeader,
} from '../components/chat-dock/ChatDockMobileHeader';
import { orbitChatCommands } from '../components/chat-dock/orbitChatCommands';
import { NavigationProvider } from '../contexts/NavigationContext';
import { renderWithIsolatedConnections } from './renderWithIsolatedConnections';

// The switcher paints each project with the sidebar's colour
// (`useProjectAccents`), which reads the Project list; this harness mounts
// no query client for it.
// The Conversation stats row reads the share through the stats query; this
// harness mounts no query client, and the row's own derivation is under test,
// not the query.
const statsRead = vi.hoisted(() => ({
  contextWindowPercentage: undefined as number | undefined,
}));
vi.mock('../contexts/StatsContext', () => ({
  useStats: () => ({
    stats:
      statsRead.contextWindowPercentage === undefined
        ? null
        : { contextWindowPercentage: statsRead.contextWindowPercentage },
    refetch: () => {},
  }),
}));

vi.mock('../contexts/ProjectsContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ProjectsContext')>()),
  useProjects: () => ({
    projects: [],
    isLoading: false,
    isConfirmedLoaded: true,
  }),
}));

// The sheet's project picker and connection control mount inside this bar's
// tree; `useIsMobile`/`useNavigation` are mocked so neither needs a real
// `matchMedia` breakpoint or router.
const actionSheetFailure = vi.hoisted(() => ({ active: false }));
vi.mock(
  '../components/chat-dock/ChatDockMobileOverflowSheet',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../components/chat-dock/ChatDockMobileOverflowSheet')
      >();
    return {
      ...actual,
      ChatDockMobileOverflowSheet: (
        props: React.ComponentProps<typeof actual.ChatDockMobileOverflowSheet>,
      ) => {
        if (actionSheetFailure.active)
          throw new Error('Action sheet fixture render failure');
        return <actual.ChatDockMobileOverflowSheet {...props} />;
      },
    };
  },
);

const mobileFlag = vi.hoisted(() => ({ isMobile: false }));
vi.mock('../hooks/useIsMobile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useIsMobile')>();
  return { ...actual, useIsMobile: () => mobileFlag.isMobile };
});
const pathnameFlag = vi.hoisted(() => ({ pathname: '/' }));
vi.mock('../contexts/NavigationContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/NavigationContext')>()),
  useNavigation: () => ({
    get pathname() {
      return pathnameFlag.pathname;
    },
  }),
}));

// archive#3297 put a live connection indicator in this bar, so the header now
// mounts through the same connection boundary the app uses. Nothing here
// asserts on probe results; the stub only keeps the shared health coordinator
// from reaching the network.
beforeEach(() => {
  mobileFlag.isMobile = false;
  actionSheetFailure.active = false;
  pathnameFlag.pathname = '/';
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 200 })),
  );
});

function renderHeader(
  overrides: {
    onClear?: ReturnType<typeof vi.fn<() => void>>;
    onTurnIntoTask?: () => void;
    onNewChat?: ReturnType<typeof vi.fn<() => void>>;
    onOpenInventory?: (trigger: HTMLElement) => void;
    sessionInventory?: { sessionId: string; chatStoreId: string };
    onToggleInbox?: ReturnType<typeof vi.fn<() => void>>;
    sessionProjectMismatchLabel?: string | null;
    dockToggle?: ChatDockMobileDockToggle | null;
    projectScope?: { name: string; onClear: () => void } | null;
    agentIdentity?: { name: string; slug: string; icon?: string } | null;
    onOpenProject?: (() => void) | null;
    openInCoding?: { label: string; onSelect: () => void };
    openProjectName?: string | null;
    showConnection?: boolean;
    regionPanes?: { id: string; title: string; selected: boolean }[];
    onSelectRegionPane?: ReturnType<typeof vi.fn<(id: string) => void>>;
    onOpenBackgroundTasks?: ReturnType<typeof vi.fn<() => void>>;
    backgroundTasksRunningCount?: number;
    copyActions?: DockMoreAction[];
    panelActions?: DockMoreAction[];
    conversationStats?: {
      liveUsage?: { contextTokens?: number; contextWindowTokens?: number };
      onOpen: () => void;
    };
    activeCount?: number;
    activeChatWorking?: boolean;
    unreadCount?: number;
    onOpenChatSettings?: ReturnType<typeof vi.fn<() => void>>;
    identityLine?: string;
    extentToggle?: ChatDockMobileExtentToggle | null;
    hasConversation?: boolean;
    draftOpen?: boolean;
    taskStation?: string;
    inboxActive?: boolean;
    childTrail?: string;
    /** The subagent on screen under the trail, as `ChildChatNavigation` sets it. */
    childTitle?: string;
    reportedStart?: string;
    /** Side chats preview: the chat this side chat was asked from. */
    sideChatParent?: { title: string; onOpen: () => void };
    sentFromApp?: string;
    automationLabel?: string;
    automationHeldReason?: string;
  } = {},
) {
  const onClear = overrides.onClear ?? vi.fn<() => void>();
  renderWithIsolatedConnections(
    <ChildChatPresentationContext.Provider
      value={
        overrides.childTrail
          ? {
              trail: overrides.childTrail,
              pane: null,
              currentChild: overrides.childTitle
                ? ({
                    title: overrides.childTitle,
                    threadId: 'child-thread',
                  } as ChildChatTarget)
                : undefined,
            }
          : null
      }
    >
      <ChatDockMobileHeader
        taskStation={overrides.taskStation}
        sentFromApp={overrides.sentFromApp}
        automationLabel={overrides.automationLabel}
        automationHeldReason={overrides.automationHeldReason}
        inboxActive={overrides.inboxActive}
        hasConversation={overrides.hasConversation}
        draftOpen={overrides.draftOpen}
        extentToggle={overrides.extentToggle}
        showDrawerToggle={false}
        showConnection={overrides.showConnection ?? true}
        sessionTitle="New chat"
        reportedStart={overrides.reportedStart}
        sessionProjectMismatchLabel={overrides.sessionProjectMismatchLabel}
        projectScope={
          overrides.projectScope === null
            ? undefined
            : (overrides.projectScope ?? { name: 'Kontour AI', onClear })
        }
        dockToggle={
          overrides.dockToggle !== undefined
            ? overrides.dockToggle
            : {
                state: 'open',
                onExpand: vi.fn(),
                onCollapse: vi.fn(),
              }
        }
        agentIdentity={
          overrides.agentIdentity !== undefined
            ? overrides.agentIdentity
            : { name: 'Codex', slug: 'codex' }
        }
        activeCount={overrides.activeCount ?? 0}
        activeChatWorking={overrides.activeChatWorking}
        unreadCount={overrides.unreadCount ?? 0}
        identityLine={overrides.identityLine}
        inboxTriggerRef={createRef<HTMLButtonElement>()}
        onToggleInbox={overrides.onToggleInbox ?? vi.fn()}
        onToggleSidebar={vi.fn()}
        onDragPointerDown={vi.fn()}
        onDragClickCapture={vi.fn()}
        onNewChat={overrides.onNewChat ?? vi.fn()}
        overflow={{
          onTurnIntoTask: overrides.onTurnIntoTask,
          onOpenInventory: overrides.onOpenInventory,
          sessionInventory: overrides.sessionInventory,
          onOpenConversation: vi.fn(),
          onOpenInbox: vi.fn(),
          onOpenChatSettings: overrides.onOpenChatSettings ?? vi.fn(),
          openInCoding: overrides.openInCoding,
          onOpenProject: overrides.onOpenProject ?? null,
          openProjectName: overrides.openProjectName ?? null,
          sideChatParent: overrides.sideChatParent,
          onOpenProfile: vi.fn(),
          onOpenAppSettings: vi.fn(),
          onCollapseDock: vi.fn(),
          onExpandDock: vi.fn(),
          onRestoreDock: vi.fn(),
          isDockMaximized: false,
          regionPanes: overrides.regionPanes,
          onSelectRegionPane: overrides.onSelectRegionPane,
          onOpenBackgroundTasks: overrides.onOpenBackgroundTasks,
          backgroundTasksRunningCount: overrides.backgroundTasksRunningCount,
          copyActions: overrides.copyActions,
          panelActions: overrides.panelActions,
          conversationStats: overrides.conversationStats && {
            agentSlug: 'codex',
            conversationId: 'c-1',
            apiBase: 'http://station.test',
            ...overrides.conversationStats,
          },
        }}
      />
    </ChildChatPresentationContext.Provider>,
    { wrapper: NavigationProvider },
  );
  return onClear;
}

// Component tests own action wiring; browser smoke owns lazy-chunk loading.
// Resolve the large lazy modules before assertion timeouts start.
beforeAll(async () => {
  await Promise.all([
    import('../components/chat-dock/ChatDockMobileOverflowSheet'),
  ]);
});

/** The text an element's `aria-describedby` points at. */
function describedBy(element: HTMLElement) {
  const id = element.getAttribute('aria-describedby');
  return id ? document.getElementById(id)?.textContent : undefined;
}

async function openActions() {
  fireEvent.click(screen.getByRole('button', { name: 'Chat actions' }));
  await screen.findByRole('menu');
  return screen.getByRole('dialog', { name: 'Chat actions' });
}

test.each([
  [undefined, true],
  ['Child conversation', false],
] as const)(
  'reports the working chat origin only on its own mobile title (%s)',
  (childTrail, visible) => {
    renderHeader({
      agentIdentity: { name: 'Lifecycle Probe', slug: 'lifecycle-probe' },
      reportedStart: 'CLI (reported) · ',
      childTrail,
    });
    expect(Boolean(screen.queryByText(/CLI \(reported\)/))).toBe(visible);
  },
);

describe('mobile conversation focus', () => {
  test('the dock phone sheet opens Orbit once and closes the menu', async () => {
    const putInOrbit = vi.fn();
    renderHeader({ copyActions: orbitChatCommands(putInOrbit) });
    const sheet = await openActions();
    fireEvent.click(
      within(sheet).getByRole('menuitem', { name: 'Put in Orbit…' }),
    );
    expect(putInOrbit).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu', { name: 'Chat actions' })).toBeNull();
  });

  test('the preview-off sheet keeps the main ordering and coordinator row', async () => {
    const coordinate = vi.fn();
    renderHeader({
      showConnection: false,
      projectScope: null,
      onTurnIntoTask: vi.fn(),
      onOpenBackgroundTasks: vi.fn(),
      backgroundTasksRunningCount: 2,
      panelActions: [
        {
          key: 'panel-files',
          label: 'Changed files (2)',
          checked: false,
          onSelect: vi.fn(),
        },
      ],
      copyActions: [
        {
          key: 'coordinator-designate',
          label: 'Make project coordinator',
          onSelect: coordinate,
        },
        { key: 'copy-thread-id', label: 'Copy chat ID', onSelect: vi.fn() },
      ],
    });
    const sheet = await openActions();
    const rows = Array.from(sheet.querySelectorAll('[role^="menuitem"]')).map(
      (item) => item.textContent?.trim(),
    );
    // New chat is on the bar beside the sheet's trigger, not a row of it.
    expect(rows).toEqual([
      'Changed files (2)',
      'Make project coordinator',
      'Copy chat ID',
      'Chats',
      'New Task from this',
      'Background tasks — 2 running',
      'Full screen',
      'Chat settings',
    ]);
    fireEvent.click(
      within(sheet).getByRole('menuitem', { name: 'Make project coordinator' }),
    );
    expect(coordinate).toHaveBeenCalledOnce();
  });

  test('keeps project choice out of the unresolved header', () => {
    renderHeader({ agentIdentity: null });
    expect(
      screen.queryByRole('button', { name: /^Switch project/ }),
    ).toBeNull();
  });
  test.each([
    { hasConversation: false },
    { inboxActive: true },
    { agentIdentity: null },
    {},
  ])('leaves project choice to the start composer: %j', (state) => {
    renderHeader(state);
    expect(
      screen.queryByRole('button', {
        name: /Switch project|New chats:|Choose a project/,
      }),
    ).toBeNull();
    expect(
      screen.getByText(state.inboxActive ? 'Chats' : 'New chat', {
        selector: '.chat-dock__mobile-title-text',
      }),
    ).toBeTruthy();
  });
  test('puts extent and overflow together after the title', () => {
    renderHeader({ extentToggle: { maximized: false, onToggle: vi.fn() } });
    const actions = screen.getByRole('button', { name: 'Chat actions' });
    const extent = screen.getByRole('button', { name: 'Full screen chat' });
    expect(actions.closest('.chat-dock__mobile-actions')).not.toBeNull();
    expect(extent.closest('.chat-dock__mobile-actions')).not.toBeNull();
    fireEvent.click(extent);
  });

  test('keeps conversation switching direct and leaves future-project choice out of the active chat', () => {
    const onToggleInbox = vi.fn();
    renderHeader({
      onToggleInbox,
    });
    const inbox = screen.getByRole('button', { name: 'Chats' });
    const identity = inbox
      .closest('.chat-dock__mobile-header')!
      .querySelector('.chat-dock__mobile-identity')!;
    expect(identity.textContent).toContain('New chat');
    expect(identity.textContent).toContain('Codex');
    // The visible title ellipsizes on narrow widths; the full text rides
    // along for hover, long-press, and assistive tech.
    expect(
      identity
        .querySelector('.chat-dock__mobile-title-text')
        ?.getAttribute('title'),
    ).toBe('New chat');
    fireEvent.click(inbox);
    expect(onToggleInbox).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole('button', { name: /^Switch project/ }),
    ).toBeNull();
    expect(screen.getByRole('button', { name: 'Chat actions' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Chats' })).toBeTruthy();
  });
  test('Back to Chats carries the one mark about the chats behind this one, said in words', () => {
    renderHeader({ activeCount: 2, unreadCount: 3 });
    const back = screen.getByRole('button', { name: 'Chats' });
    // The name is unchanged; what the mark means is the description, for a
    // screen reader, and the tooltip, for a pointer.
    expect(describedBy(back)).toBe('2 other chats are working, 3 unread chats');
    expect(back.getAttribute('title')).toBe(
      'Back to chats, 2 other chats are working, 3 unread chats',
    );
    // One mark, drawn for the eye only: the working dot, then the count.
    const marks = back.querySelectorAll('.chats-back__behind');
    expect(marks).toHaveLength(1);
    expect(marks[0].getAttribute('aria-hidden')).toBe('true');
    expect(
      Array.from(marks[0].children).map((child) => child.className),
    ).toEqual(['working-mark', 'chats-back__unread']);
    expect(back.querySelector('.count-pill')?.textContent).toBe('3');
    expect(back.querySelector('.count-pill--attention')).toBeNull();
    // Chat actions no longer wears a mark of its own.
    const actions = screen.getByRole('button', { name: 'Chat actions' });
    expect(actions.getAttribute('aria-describedby')).toBeNull();
    expect(actions.getAttribute('title')).toBeNull();
    expect(actions.textContent).toBe('⋯');
  });

  test('a chat working behind this one draws the working dot alone', () => {
    renderHeader({ activeCount: 1 });
    const back = screen.getByRole('button', { name: 'Chats' });
    expect(back.querySelector('[data-kind="working"]')).not.toBeNull();
    expect(back.querySelector('.count-pill')).toBeNull();
    expect(describedBy(back)).toBe('1 other chat is working');
  });

  test('the chat on screen working is not one of the chats behind it', () => {
    renderHeader({ activeCount: 1, activeChatWorking: true });
    const back = screen.getByRole('button', { name: 'Chats' });
    // Its place is kept, so the title doesn't move when another starts.
    expect(back.querySelector('.working-mark')?.childElementCount).toBe(0);
    expect(back.getAttribute('aria-describedby')).toBeNull();
    expect(back.getAttribute('title')).toBe('Back to chats');
  });

  test('this chat and another both working: the dot speaks for the other', () => {
    renderHeader({ activeCount: 2, activeChatWorking: true });
    const back = screen.getByRole('button', { name: 'Chats' });
    expect(back.querySelector('[data-kind="working"]')).not.toBeNull();
    expect(describedBy(back)).toBe('1 other chat is working');
  });

  test('a long unread count is capped in the mark and exact in words', () => {
    renderHeader({ unreadCount: 12 });
    const back = screen.getByRole('button', { name: 'Chats' });
    expect(back.querySelector('.count-pill')?.textContent).toBe('9+');
    expect(describedBy(back)).toBe('12 unread chats');
  });

  test('nothing waiting means an empty place and no description', () => {
    renderHeader();
    const back = screen.getByRole('button', { name: 'Chats' });
    expect(back.getAttribute('aria-describedby')).toBeNull();
    expect(back.getAttribute('title')).toBe('Back to chats');
    // Kept, so the title does not move when a mark arrives.
    expect(back.querySelector('.chats-back__behind')?.textContent).toBe('');
    expect(back.querySelector('[data-kind="working"]')).toBeNull();
  });

  test('the line under the title is the one the open chat shows', () => {
    renderHeader({ identityLine: 'Codex · GPT 6.3 Astra' });
    expect(
      document.querySelector('.chat-dock__mobile-eyebrow')?.textContent,
    ).toBe('Codex · GPT 6.3 Astra');
  });

  test('reports and retries the failure of the actual Chat actions surface', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    try {
      actionSheetFailure.active = true;
      renderHeader();
      fireEvent.click(screen.getByRole('button', { name: 'Chat actions' }));
      const failure = await screen.findByRole('alert');
      expect(failure.getAttribute('data-lazy-surface')).toBe('chat-actions');
      expect(failure.textContent).toContain("Couldn't load Chat actions.");
      actionSheetFailure.active = false;
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(
        await screen.findByRole('menu', { name: 'Chat actions' }),
      ).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      consoleError.mockRestore();
    }
  });

  test('the sheet passes its persistent opener to active work panels', async () => {
    const onFiles = vi.fn();
    renderHeader({
      panelActions: [
        {
          key: 'panel-files',
          label: 'Changed files',
          checked: true,
          onSelect: onFiles,
        },
        {
          key: 'panel-context',
          label: 'Task context',
          checked: false,
          onSelect: vi.fn(),
        },
      ],
    });
    await openActions();
    const files = screen.getByRole('menuitemcheckbox', {
      name: 'Changed files',
    });
    expect(files.getAttribute('aria-checked')).toBe('true');
    expect(
      screen
        .getByRole('menuitemcheckbox', { name: 'Task context' })
        .getAttribute('aria-checked'),
    ).toBe('false');
    const opener = screen.getByRole('button', { name: 'Chat actions' });
    fireEvent.click(files);
    expect(onFiles).toHaveBeenCalledOnce();
    expect(onFiles).toHaveBeenCalledWith(opener);
  });

  test('New chat is one tap on an open chat’s bar, and not also a row of its sheet', async () => {
    const onNewChat = vi.fn();
    renderHeader({ onNewChat });
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(onNewChat).toHaveBeenCalledOnce();
    await openActions();
    expect(screen.queryByRole('menuitem', { name: 'New chat' })).toBeNull();
  });
  test('chat overflow is chats and dock chrome, not Profile or a second conversation list', async () => {
    renderHeader();
    await openActions();
    expect(screen.getByRole('menuitem', { name: 'Chats' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Profile' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Settings' })).toBeNull();
    expect(
      screen.queryByRole('menuitem', { name: 'Open conversation' }),
    ).toBeNull();
    expect(
      screen.queryByRole('menuitem', { name: 'Session inventory' }),
    ).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Activity' })).toBeNull();
  });
  // The branch moved to the session context sheet's labelled Branch row
  // (SessionContextCard.test.tsx); the actions sheet printed it as a bare,
  // unlabelled line inside its menu.
  test('keeps project scope in the sheet', async () => {
    const onClear = renderHeader();
    await openActions();
    fireEvent.click(
      screen.getByRole('menuitem', { name: 'Clear project chat scope' }),
    );
    expect(onClear).toHaveBeenCalledOnce();
  });

  test('Open in Coding is a row of the sheet, since the bar has no button for it', async () => {
    const onSelect = vi.fn();
    renderHeader({ openInCoding: { label: 'Open in Coding', onSelect } });
    // The bar's three trailing slots are the menu, New chat and the size
    // control: no Coding button beside them.
    expect(screen.queryByRole('button', { name: 'Open in Coding' })).toBeNull();
    await openActions();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in Coding' }));
    expect(onSelect).toHaveBeenCalledOnce();
  });
  test('Browse turns is a row of the sheet like the one under it, not a centred button among them', async () => {
    renderHeader({
      sessionInventory: { sessionId: 'session-1', chatStoreId: 'chat-1' },
      onOpenInventory: vi.fn(),
    });
    await openActions();
    const turns = screen.getByRole('menuitem', { name: 'Browse turns' });
    const inventory = screen.getByRole('menuitem', { name: 'Chat inventory' });
    // The sheet's row class alone styles a row: the shared button's own
    // classes centred this one and gave it the ghost button's muted ink.
    expect(turns.className).toBe(inventory.className);
    expect(turns.tagName).toBe('BUTTON');
    expect(turns.getAttribute('type')).toBe('button');
    expect(turns.getAttribute('aria-haspopup')).toBe('dialog');
  });
  test('the sheet has no Coding row for a chat with no Coding layout to open', async () => {
    renderHeader({});
    await openActions();
    expect(
      screen.queryByRole('menuitem', { name: 'Open in Coding' }),
    ).toBeNull();
  });
  test('the sheet keeps chat settings without the connection row', async () => {
    renderHeader({ showConnection: false });
    await openActions();
    expect(screen.queryByTestId('chat-dock-mobile-connection')).toBeNull();
    expect(
      screen.getByRole('menuitem', { name: 'Chat settings' }),
    ).toBeTruthy();
  });
  test('does not duplicate connection management while the app toolbar owns it', async () => {
    renderHeader({ showConnection: false });
    await openActions();
    expect(screen.queryByTestId('chat-dock-mobile-connection')).toBeNull();
  });
  test('collapsed dock can expand without a gesture', () => {
    const onExpand = vi.fn();
    renderHeader({
      dockToggle: { state: 'collapsed', onExpand, onCollapse: vi.fn() },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Expand chat' }));
    expect(onExpand).toHaveBeenCalledOnce();
  });
});

/** #928 C2b retires occupant switching; primary context actions remain direct. */
describe('a chat sent from an app (#5463)', () => {
  test('the phone header says which app sent it', () => {
    renderHeader({ sentFromApp: 'Enterprise' });
    expect(
      document.querySelector('.chat-dock__mobile-eyebrow')?.textContent,
    ).toContain('Sent from Enterprise');
  });
  test('a chat started anywhere else carries no such label', () => {
    renderHeader();
    expect(screen.queryByText(/Sent from/)).toBeNull();
  });
});

describe('a chat an Automation owns', () => {
  test('the phone header names it an Automation chat before the agent', () => {
    renderHeader({
      automationLabel: 'Stale pull requests',
      agentIdentity: { name: 'Station Assistant', slug: 'station-assistant' },
    });
    const eyebrow = document.querySelector('.chat-dock__mobile-eyebrow');
    expect(eyebrow?.textContent).toContain(
      'Automation: Stale pull requests · Station Assistant',
    );
    expect(
      screen.getByTitle('Automation: Stale pull requests').textContent,
    ).toContain('Automation');
  });
  test('a chat an automation rule holds says so before the agent, where a narrow header keeps it', () => {
    renderHeader({
      automationHeldReason: 'Its work stays here.',
      agentIdentity: { name: 'Station Assistant', slug: 'station-assistant' },
    });
    const eyebrow = document.querySelector('.chat-dock__mobile-eyebrow');
    expect(eyebrow?.textContent).toContain(
      'Automation chat: Its work stays here. · Station Assistant',
    );
  });
  test('a chat no Automation owns says nothing about one', () => {
    renderHeader({
      agentIdentity: { name: 'Station Assistant', slug: 'station-assistant' },
    });
    expect(screen.queryByTitle(/^Automation:/)).toBeNull();
  });
});

describe('the mobile dock bar control set (#928 C2b)', () => {
  test('an open bar exposes navigation, primary context actions, and secondary actions', () => {
    renderHeader();
    for (const name of ['Chats', 'Chat actions']) {
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
  });

  test('the ⋯ sheet offers no occupant switch item', async () => {
    renderHeader();
    await openActions();
    await screen.findByRole('menuitem', { name: 'Chat settings' });
    expect(screen.queryByRole('menuitem', { name: /^Switch to/ })).toBeNull();
  });

  /**
   * #2046 2b: a coarse device has no tab strip, so the sheet is where a pane
   * sharing Chat's region is switched to — one row per OTHER pane, from the
   * chrome's `regionPanes` (D2). The selected pane (Chat, here) gets no row:
   * a "switch to" the pane on screen would be a control that does nothing.
   * Reverting the rows fails the first assertion; listing every pane fails
   * the second.
   */
  test('the ⋯ sheet lists the region’s other panes as switch rows', async () => {
    const onSelectRegionPane = vi.fn<(id: string) => void>();
    renderHeader({
      regionPanes: [
        { id: 'chat', title: 'Chat', selected: true },
        { id: 'activity', title: 'Activity', selected: false },
      ],
      onSelectRegionPane,
    });
    await openActions();
    const row = await screen.findByRole('menuitem', {
      name: 'Switch to Activity',
    });
    expect(
      screen.queryByRole('menuitem', { name: 'Switch to Chat' }),
    ).toBeNull();
    fireEvent.click(row);
    expect(onSelectRegionPane).toHaveBeenCalledWith('activity');
    // The sheet closes with the switch, as every row does.
    expect(screen.queryByRole('dialog', { name: 'Chat actions' })).toBeNull();
  });
});

/**
 * #2510: on a phone the dock's desktop "Background tasks" row does not
 * render, so the ⋯ sheet carries it. The row calls the handler ChatDock
 * routes through `showBackgroundTasks` (the sheet on a bottom-only device)
 * and carries the desktop row's label shape. Removing the row fails the
 * first two tests; rendering it with no handler fails the third.
 */
describe('the ⋯ sheet’s Background tasks row (#2510)', () => {
  test('names the running count and opens background tasks', async () => {
    const onOpenBackgroundTasks = vi.fn<() => void>();
    renderHeader({ onOpenBackgroundTasks, backgroundTasksRunningCount: 2 });
    await openActions();
    const row = await screen.findByRole('menuitem', {
      name: 'Background tasks — 2 running',
    });
    expect(row.getAttribute('aria-haspopup')).toBe('dialog');
    fireEvent.click(row);
    expect(onOpenBackgroundTasks).toHaveBeenCalledOnce();
    // The sheet dismisses itself so the Background tasks sheet is on top.
    expect(screen.queryByRole('dialog', { name: 'Chat actions' })).toBeNull();
  });
  test('reads plainly when nothing is running', async () => {
    renderHeader({
      onOpenBackgroundTasks: vi.fn<() => void>(),
      backgroundTasksRunningCount: 0,
    });
    await openActions();
    expect(
      await screen.findByRole('menuitem', { name: 'Background tasks' }),
    ).toBeTruthy();
  });
  test('offers no row without a handler to open the surface', async () => {
    renderHeader();
    await openActions();
    await screen.findByRole('menuitem', { name: 'Chat settings' });
    expect(
      screen.queryByRole('menuitem', { name: /^Background tasks/ }),
    ).toBeNull();
  });
});

/**
 * The composer's context meter is easy never to see on a phone (the last chip
 * of a sideways-scrolling row with no scrollbar, hidden while typing on a
 * short screen), so the ⋯ sheet names it too and opens the same stats panel.
 * Removing the row fails the first test; dropping the live observation's
 * precedence or the stats fallback fails the second.
 */
describe('the ⋯ sheet’s Conversation stats row', () => {
  beforeEach(() => {
    statsRead.contextWindowPercentage = undefined;
  });
  test('names the context share and opens Usage', async () => {
    const onOpen = vi.fn<() => void>();
    renderHeader({
      conversationStats: {
        liveUsage: { contextTokens: 191_400, contextWindowTokens: 1_000_000 },
        onOpen,
      },
    });
    await openActions();
    const row = await screen.findByRole('menuitem', {
      name: 'Usage — Context 19% used',
    });
    expect(row.getAttribute('aria-haspopup')).toBe('dialog');
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog', { name: 'Chat actions' })).toBeNull();
  });
  test('falls back to the stats read without a live observation', async () => {
    statsRead.contextWindowPercentage = 42.4;
    renderHeader({ conversationStats: { onOpen: vi.fn() } });
    await openActions();
    expect(
      await screen.findByRole('menuitem', {
        name: 'Usage — Context 42% used',
      }),
    ).toBeTruthy();
  });
  test('reads plainly while the share is unknown', async () => {
    renderHeader({ conversationStats: { onOpen: vi.fn() } });
    await openActions();
    expect(await screen.findByRole('menuitem', { name: 'Usage' })).toBeTruthy();
  });
  test('offers no row where the composer shows no meter', async () => {
    renderHeader();
    await openActions();
    await screen.findByRole('menuitem', { name: 'Chat settings' });
    expect(screen.queryByRole('menuitem', { name: /^Usage/ })).toBeNull();
  });
});

/**
 * Side chats preview (#5865), difference 5: inside a side chat the phone's ⋯ sheet
 * lists the way back to the chat it was asked from. Without the row a phone has
 * no link at all (the desktop header link is not drawn there).
 */
describe('the ⋯ sheet’s Back to parent chat row (Side chats preview)', () => {
  test('names the way back, runs it and dismisses the sheet', async () => {
    const onOpen = vi.fn<() => void>();
    renderHeader({ sideChatParent: { title: 'Pulse chat', onOpen } });
    await openActions();
    const row = await screen.findByRole('menuitem', {
      name: /Back to parent chat/,
    });
    expect(row.textContent).toContain('Pulse chat');
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog', { name: 'Chat actions' })).toBeNull();
  });
  test('an ordinary chat has no such row', async () => {
    renderHeader();
    await openActions();
    await screen.findByRole('menuitem', { name: 'Chat settings' });
    expect(
      screen.queryByRole('menuitem', { name: /Back to parent chat/ }),
    ).toBeNull();
  });
});

/**
 * Desktop More-menu parity: the dock header's clipboard rows (Copy thread ID,
 * Copy session ID once diverged) live in the desktop ⋯ menu via
 * `useDockCopyActions`, and a coarse device has no tooltip to carry these
 * identities — the ⋯ sheet is their only home. Omitting the rows fails the
 * first two tests; rendering them with no actions fails the third.
 */
describe('the ⋯ sheet’s copy rows (mobile parity)', () => {
  test('renders clipboard rows and runs them through sheet dismissal', async () => {
    const onSelectThread = vi.fn<(trigger: HTMLElement) => void>();
    const onSelectSession = vi.fn<(trigger: HTMLElement) => void>();
    renderHeader({
      copyActions: [
        {
          key: 'copy-thread-id',
          label: 'Copy thread ID',
          onSelect: onSelectThread,
        },
        {
          key: 'copy-session-id',
          label: 'Copy session ID',
          onSelect: onSelectSession,
        },
      ],
    });
    await openActions();
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Copy thread ID' }),
    );
    expect(onSelectThread).toHaveBeenCalledOnce();
    // The sheet dismisses itself like every other row.
    expect(screen.queryByRole('dialog', { name: 'Chat actions' })).toBeNull();
    await openActions();
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Copy session ID' }),
    );
    expect(onSelectSession).toHaveBeenCalledOnce();
  });
  test('offers no copy rows before the conversation binds', async () => {
    renderHeader();
    await openActions();
    await screen.findByRole('menuitem', { name: 'Chat settings' });
    expect(
      screen.queryByRole('menuitem', { name: 'Copy thread ID' }),
    ).toBeNull();
    expect(
      screen.queryByRole('menuitem', { name: 'Copy session ID' }),
    ).toBeNull();
  });
});

test('the phone chat actions offer New Task from this and dismiss the sheet before shaping', async () => {
  const turnIntoTask = vi.fn();
  renderHeader({ onTurnIntoTask: turnIntoTask });
  await openActions();
  fireEvent.click(
    await screen.findByRole('menuitem', { name: 'New Task from this' }),
  );
  expect(turnIntoTask).toHaveBeenCalledTimes(1);
  expect(
    screen.queryByRole('menuitem', { name: 'New Task from this' }),
  ).toBeNull();
});

test('opens Chat inventory from the actions sheet, not a third bar control', async () => {
  const open = vi.fn();
  renderHeader({ onOpenInventory: open });
  // #4192: a third trailing control wrapped the bar onto a second line.
  expect(screen.queryByRole('button', { name: 'Chat inventory' })).toBeNull();
  await openActions();
  fireEvent.click(
    await screen.findByRole('menuitem', { name: 'Chat inventory' }),
  );
  // Focus returns to ⋯, the control the reader started from.
  expect(open).toHaveBeenCalledWith(
    screen.getByRole('button', { name: 'Chat actions' }),
  );
  expect(screen.queryByRole('menuitem', { name: 'Chat inventory' })).toBeNull();
});

describe('full-screen and peek control (#4391)', () => {
  test('a collapsed task names its Station and reopens the reader', () => {
    const onExpand = vi.fn();
    renderHeader({
      taskStation: 'Studio',
      hasConversation: true,
      dockToggle: { state: 'collapsed', onExpand, onCollapse: vi.fn() },
    });
    fireEvent.click(
      screen.getByRole('button', { name: /Open task on Studio/ }),
    );
    expect(screen.getByText('Studio')).toBeTruthy();
    expect(onExpand).toHaveBeenCalledOnce();
  });

  test('a collapsed conversation keeps its title, which resumes it', () => {
    const onExpand = vi.fn();
    const onToggleInbox = vi.fn();
    renderHeader({
      hasConversation: true,
      inboxActive: false,
      onToggleInbox,
      dockToggle: { state: 'collapsed', onExpand, onCollapse: vi.fn() },
      extentToggle: { maximized: false, onToggle: vi.fn() },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Open chat: New chat' }),
    );
    expect(onExpand).toHaveBeenCalledOnce();
    expect(onToggleInbox).not.toHaveBeenCalled();
  });

  test('a collapsed bar opens full screen with one size control', () => {
    const onToggle = vi.fn();
    renderHeader({
      dockToggle: {
        state: 'collapsed',
        onExpand: vi.fn(),
        onCollapse: vi.fn(),
      },
      extentToggle: { maximized: false, onToggle },
    });
    expect(
      screen.getAllByRole('button', { name: 'Full screen chat' }),
    ).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Expand chat' })).toBeNull();
    expect(
      screen
        .getByRole('button', { name: 'Full screen chat' })
        .closest('.chat-dock__mobile-actions'),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Full screen chat' }));
    expect(onToggle).toHaveBeenCalledOnce();
  });

  test('an open dock shows a full-screen control that grows it', () => {
    const onToggle = vi.fn();
    renderHeader({ extentToggle: { maximized: false, onToggle } });
    const control = screen.getByRole('button', { name: 'Full screen chat' });
    expect(control.classList).toContain('chat-dock__mobile-header-icon');
    fireEvent.click(control);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  test('a full-screen chat offers Restore chat size instead', () => {
    renderHeader({ extentToggle: { maximized: true, onToggle: vi.fn() } });
    expect(
      screen.getByRole('button', { name: 'Restore chat size' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Full screen chat' })).toBe(
      null,
    );
  });

  test('no control without an open dock to resize', () => {
    renderHeader({ extentToggle: null });
    expect(screen.queryByRole('button', { name: 'Full screen chat' })).toBe(
      null,
    );
  });
});

// Every state of the rule (`dockChromeActions`), as this bar draws it: the
// controls beside the title, by name, in the order they stand.
describe('the bar’s actions in each state of the dock', () => {
  const collapsed = {
    state: 'collapsed' as const,
    onExpand: vi.fn(),
    onCollapse: vi.fn(),
  };
  const half = { maximized: false, onToggle: vi.fn() };
  const full = { maximized: true, onToggle: vi.fn() };
  test.each([
    [
      'collapsed, nothing selected',
      { dockToggle: collapsed, extentToggle: half, hasConversation: false },
      ['New chat', 'Full screen chat'],
    ],
    [
      'collapsed on the inbox',
      { dockToggle: collapsed, extentToggle: half, inboxActive: true },
      ['New chat', 'Full screen chat'],
    ],
    [
      'collapsed on a chat',
      { dockToggle: collapsed, extentToggle: half },
      ['New chat', 'Full screen chat'],
    ],
    [
      'open at half on a chat',
      { extentToggle: half },
      ['Chat actions', 'New chat', 'Full screen chat'],
    ],
    [
      'open at full on a chat',
      { extentToggle: full },
      ['Chat actions', 'New chat', 'Restore chat size'],
    ],
    [
      'open on a subagent of a chat',
      { extentToggle: full, childTrail: 'Parent / Child', childTitle: 'Child' },
      ['Chat actions', 'New chat', 'Restore chat size'],
    ],
    [
      'open on the inbox list',
      { extentToggle: full, inboxActive: true },
      ['Restore chat size'],
    ],
    [
      'open on the start composer',
      { extentToggle: full, draftOpen: true },
      ['Chat actions', 'Restore chat size'],
    ],
    [
      'open with no chat',
      { extentToggle: full, hasConversation: false },
      ['Chat actions', 'New chat', 'Restore chat size'],
    ],
  ])('%s', (_state, overrides, expected) => {
    renderHeader(overrides);
    const actions = document.querySelector('.chat-dock__mobile-actions')!;
    expect(
      Array.from(actions.querySelectorAll('button')).map((button) =>
        button.getAttribute('aria-label'),
      ),
    ).toEqual(expected);
    // Open in Coding is a row of the menu, never a fourth control here.
    expect(screen.queryByRole('button', { name: /^Open in / })).toBeNull();
  });

  test('the Chats list’s own tools stand before the size control, which keeps the corner', () => {
    renderHeader({ extentToggle: full, inboxActive: true });
    const actions = document.querySelector('.chat-dock__mobile-actions')!;
    expect(
      Array.from(actions.children).map((child) => child.className),
    ).toEqual([
      'chat-dock__mobile-inbox-tools',
      expect.stringContaining('chat-dock__mobile-extent'),
    ]);
  });

  test('from a draft the sheet still reaches Chat settings and the region’s other pane', async () => {
    const onOpenChatSettings = vi.fn<() => void>();
    const onSelectRegionPane = vi.fn<(id: string) => void>();
    const draft = {
      extentToggle: full,
      draftOpen: true,
      onOpenChatSettings,
      onSelectRegionPane,
      regionPanes: [
        { id: 'chat', title: 'Chat', selected: true },
        { id: 'activity', title: 'Activity', selected: false },
      ],
    };
    renderHeader(draft);
    await openActions();
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Chat settings' }),
    );
    expect(onOpenChatSettings).toHaveBeenCalledOnce();
    await openActions();
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Switch to Activity' }),
    );
    expect(onSelectRegionPane).toHaveBeenCalledWith('activity');
  });
});

describe('first-run bar without a chat (#4404 A44)', () => {
  test.each([false, true])(
    'gives Inbox its shared tool slot with existing chat = %s',
    (hasConversation) => {
      renderHeader({
        hasConversation,
        inboxActive: true,
        showConnection: false,
        agentIdentity: null,
      });
      expect(
        screen.getByText('Chats', { selector: '.chat-dock__mobile-title' }),
      ).toBeTruthy();
      expect(
        screen.getByRole('button', { name: 'Collapse chat' }),
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Chat actions' })).toBeNull();
      expect(
        document.querySelector('.chat-dock__mobile-inbox-tools'),
      ).not.toBeNull();
    },
  );
});

test('Inbox title takes precedence over an open child breadcrumb', () => {
  renderHeader({ inboxActive: true, childTrail: 'Parent / Child' });
  expect(
    screen.getByText('Chats', { selector: '.chat-dock__mobile-title' }),
  ).toBeTruthy();
  expect(screen.queryByText('Parent / Child')).toBeNull();
});

test('a subagent on screen says whose it is under its title, in place of the agent line', () => {
  renderHeader({
    agentIdentity: { name: 'Codex', slug: 'codex' },
    childTrail: 'Survey the repo',
    childTitle: 'Survey the repo',
  });
  expect(
    document.querySelector('.chat-dock__mobile-child-origin')?.textContent,
  ).toBe('Subagent of New chat');
  // The parent's agent line would name the wrong chat's agent here.
  expect(document.querySelector('.chat-dock__mobile-eyebrow')).toBeNull();
});

test('without a subagent on screen there is no origin line', () => {
  renderHeader({ agentIdentity: { name: 'Codex', slug: 'codex' } });
  expect(document.querySelector('.chat-dock__mobile-child-origin')).toBeNull();
  expect(
    document.querySelector('.chat-dock__mobile-eyebrow')?.textContent,
  ).toContain('Codex');
});
