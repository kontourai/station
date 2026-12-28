// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { useRef, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { phoneObservation } from '../../../tests/helpers/waiting-device';
import { ChatDockInboxPanel } from '../components/chat-dock/ChatDockInboxPanel';
import { ChatWorkspaceLists } from '../components/chat-dock/ChatWorkspaceLists';
import { MobileInboxPanel } from '../components/chat-dock/MobileInboxPanel';
import { useChatWorkspaceStatus } from '../components/chat-dock/useChatWorkspaceStatus';
import type { InboxPanelControllerOptions } from '../components/chat-dock/useInboxPanelController';
import type { WorkspaceSideChatInventory } from '../components/chat-dock/WorkspaceChatRows';
import { useListRefresh } from '../components/refresh/ListRefresh';
import { conversationStateKey } from '../connections/station-state';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { NavigationProvider } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import { toastStore } from '../contexts/ToastContext';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { readSnoozes } from '../utils/activity-snooze-store';
import { readInboxDismissals } from '../utils/inbox-dismissal-store';
import type { HomeWorkItem } from '../views/home/home-view-model';
import type { WorkFacts } from '../views/home/work-facts';
import { chooseOverflow } from './helpers/overflow-menu';
import { renderWithIsolatedConnections } from './renderWithIsolatedConnections';

vi.mock('../contexts/KeyboardShortcutsContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../contexts/KeyboardShortcutsContext')
  >()),
  useOptionalShortcutRegistry: () => ({
    getDisplay: (id: string) =>
      id === 'dock.openConversation' ? 'Ctrl+O' : '',
  }),
}));

const InApp = ({ children }: { children: ReactNode }) => (
  <NavigationProvider>
    <KeyboardShortcutsProvider>{children}</KeyboardShortcutsProvider>
  </NavigationProvider>
);

const NOW = Date.parse('2026-11-05T00:00:00Z');
const item = (id: string, title: string): HomeWorkItem => ({
  id,
  conversationId: id,
  kind: 'orchestration',
  kindLabel: 'Session',
  title,
  projectLabel: 'Workshop',
  projectSlug: 'workshop',
  agentLabel: 'Reviewer',
  agentSlug: 'reviewer',
  modelLabel: 'Automatic',
  updatedAt: NOW - 60000,
  lifecycleLabel: 'Ready',
  orchestrationThreadId: id,
});
const items = [
  item('first', 'First selection'),
  item('second', 'Second selection'),
];
const clients: QueryClient[] = [];
beforeEach(() => {
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  window.history.replaceState(null, '', '/');
  navigationStore.navigate('/');
});
afterEach(() => {
  clients.splice(0).forEach((client) => client.clear());
  vi.restoreAllMocks();
});

type Open = InboxPanelControllerOptions['onOpenConversation'];
type PaletteActions = Pick<
  React.ComponentProps<typeof ChatWorkspaceLists>,
  'onNewChat' | 'onSearchMessages'
>;
function Harness({
  layout,
  loadError,
  openConversation,
  failures,
  acknowledge,
  closeDuringOpen = false,
  bindDuringOpen = false,
  paletteActions,
}: {
  layout: 'desktop' | 'mobile' | 'palette' | 'shared';
  loadError: boolean;
  openConversation: Open;
  failures: (message: string) => void;
  acknowledge: (item: HomeWorkItem) => void;
  closeDuringOpen?: boolean;
  /** Opening binds a dock chat to the row, as the dock does (#4814). */
  bindDuringOpen?: boolean;
  paletteActions?: PaletteActions;
}) {
  const [rows, setRows] = useState(items);
  const [phone, setPhone] = useState(false);
  const workspaceStatus = useChatWorkspaceStatus();
  const [open, setOpen] = useState(true),
    [station, setStation] = useState('station-a'),
    [failed, setFailed] = useState(loadError);
  const refresh = useListRefresh({
    scope: station,
    refresh: async () => setFailed(false),
  });
  const authority = {
    apiBase: 'http://' + station,
    authorityKey: station,
    isCurrent: () => true,
  };
  const common = {
    authority,
    activeChatSessionId: null,
    openChatSessionIds: [],
    // Focusing a chat sets ?chat= on the current page, as useChatDockActions does.
    onFocusChat: (id: string) =>
      navigationStore.navigate(window.location.pathname, { chat: id }),
    onOpenConversation: (...args: Parameters<Open>) => {
      if (bindDuringOpen)
        setRows((current) =>
          current.map((row) =>
            row.id === args[0] ? { ...row, chatSessionId: 'dock-chat' } : row,
          ),
        );
      const outcome = openConversation(...args);
      if (closeDuringOpen) setOpen(false);
      return outcome;
    },
    onOpenSession: (id: string) =>
      navigationStore.navigate('/', { surface: 'activity', session: id }),
    onOpenFailed: failures,
    workFacts: new Map<string, WorkFacts>([
      ['first', { station: { id: 'receiver', label: 'Receiver Station' } }],
      [
        'second',
        {
          pullRequests: [
            {
              provider: 'github',
              host: 'github.com',
              repository: { owner: 'kontourai', name: 'station' },
              ref: '42',
              source: 'explicit',
              observedAt: '2026-12-01T00:00:00Z',
              status: {
                state: 'current',
                title: 'Earlier change',
                pullRequestState: 'MERGED',
              },
            },
            {
              provider: 'github',
              host: 'github.com',
              repository: { owner: 'kontourai', name: 'station' },
              ref: '5593',
              source: 'explicit',
              observedAt: '2026-12-01T00:00:00Z',
              status: {
                state: 'current',
                title: 'Dependabot Actions pins',
                pullRequestState: 'OPEN',
              },
            },
          ],
        },
      ],
    ]),
    onAcknowledgeConversation: acknowledge,
    now: NOW,
  };
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={triggerRef} type="button" onClick={() => setOpen(true)}>
        Chats
      </button>
      <button
        type="button"
        onClick={() => {
          const toast = toastStore
            .getSnapshot()
            .find((value) =>
              value.actions?.some((action) => action.label === 'Undo'),
            );
          if (toast) toastStore.runAction(toast.id, 0);
        }}
      >
        Undo dismissal
      </button>
      <button type="button" onClick={() => setOpen((value) => !value)}>
        Toggle panel
      </button>
      <button type="button" onClick={() => setStation('station-b')}>
        Switch Station
      </button>
      {layout === 'shared' && (
        <button type="button" onClick={() => setPhone(true)}>
          Phone view
        </button>
      )}
      {layout === 'palette' ? (
        <ChatWorkspaceLists
          {...common}
          items={rows}
          paletteId="test-chat-palette"
          paletteOpen={open}
          anchor={() => triggerRef.current}
          isMobile={false}
          pending={false}
          loadError={failed}
          project={undefined}
          onClosePalette={() => setOpen(false)}
          onSelectChat={() => {}}
          onOpenInDock={() => navigationStore.setDockState(true)}
          onNewChat={paletteActions?.onNewChat ?? (() => {})}
          onSearchMessages={paletteActions?.onSearchMessages ?? (() => {})}
        />
      ) : layout === 'desktop' || (layout === 'shared' && !phone) ? (
        <ChatDockInboxPanel
          {...common}
          items={rows}
          status={layout === 'shared' ? workspaceStatus : undefined}
          exiting={!open}
          onCloseChat={() => {}}
          sync={{ failed, pending: false, updating: false, refresh }}
        />
      ) : (
        <MobileInboxPanel
          {...common}
          tasks={rows}
          status={layout === 'shared' ? workspaceStatus : undefined}
          open={open}
          triggerRef={triggerRef}
          onClose={() => setOpen(false)}
          loadError={failed}
          refresh={refresh}
        />
      )}
    </>
  );
}

function mount(
  layout: 'desktop' | 'mobile' | 'palette' | 'shared',
  openConversation: Open,
  namespace = 'principal-a',
  loadError = false,
  closeDuringOpen = false,
  bindDuringOpen = false,
  paletteActions?: PaletteActions,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  const failures = vi.fn(),
    acknowledge = vi.fn();
  const rendered = renderWithIsolatedConnections(
    <QueryClientProvider client={client}>
      <AuthorityPersistenceContext.Provider
        value={{ status: 'verified', namespace, observation: null }}
      >
        <Harness
          layout={layout}
          loadError={loadError}
          openConversation={openConversation}
          failures={failures}
          acknowledge={acknowledge}
          closeDuringOpen={closeDuringOpen}
          bindDuringOpen={bindDuringOpen}
          paletteActions={paletteActions}
        />
      </AuthorityPersistenceContext.Provider>
    </QueryClientProvider>,
    { wrapper: InApp },
  );
  return { failures, acknowledge, unmount: rendered.unmount };
}

test.each([
  ['the owner’s device with full access', false, true],
  ['a device of the owner’s paired for less', true, false],
])(
  '%s: Delete is offered only where Station would do it',
  async (_name, limited, offered) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.push(client);
    function Panel() {
      const refresh = useListRefresh({
        scope: 'station-a',
        refresh: async () => {},
      });
      return (
        <ChatDockInboxPanel
          authority={{
            apiBase: 'http://station-a',
            authorityKey: 'station-a',
            isCurrent: () => true,
          }}
          items={[{ ...items[0]!, controlMode: 'read-only-attached' }]}
          activeChatSessionId={null}
          openChatSessionIds={[]}
          onFocusChat={() => {}}
          onOpenConversation={async () => true}
          onOpenSession={() => {}}
          onOpenFailed={() => {}}
          onAcknowledgeConversation={() => {}}
          now={NOW}
          exiting={false}
          onCloseChat={() => {}}
          sync={{ failed: false, pending: false, updating: false, refresh }}
        />
      );
    }
    renderWithIsolatedConnections(
      <QueryClientProvider client={client}>
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: 'principal-a',
            observation: phoneObservation('human:local:operator', { limited }),
          }}
        >
          <Panel />
        </AuthorityPersistenceContext.Provider>
      </QueryClientProvider>,
      { wrapper: InApp },
    );
    const title = await screen.findByText('First selection');
    fireEvent.contextMenu(title.closest('.inbox-row__open')!);
    expect(
      await screen.findByRole('menuitem', { name: 'Open chat' }),
    ).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /^Delete/ }) !== null).toBe(
      offered,
    );
  },
);

test('the palette keeps a stored chat open request alive through Ctrl+Enter', async () => {
  const user = userEvent.setup();
  let finishOpen: (() => void) | undefined;
  const open: Open = (
    id,
    _agent,
    _project,
    _name,
    _model,
    _updated,
    _accepted,
    activation,
  ) =>
    new Promise((resolve) => {
      finishOpen = () => {
        if (!activation?.beforeFocus?.()) {
          resolve('cancelled');
          return;
        }
        navigationStore.setActiveChat(id);
        resolve(true);
      };
    });
  mount('palette', open);
  const search = await screen.findByRole('combobox', { name: 'Search chats' });
  await user.type(search, 'Second');
  expect(screen.queryByRole('option', { name: /first selection/i })).toBeNull();
  await user.keyboard('{Control>}{Enter}{/Control}');
  expect(finishOpen).toBeDefined();
  expect(screen.getByRole('dialog', { name: 'Open chat' })).toBeTruthy();
  expect(navigationStore.getSnapshot().activeChat).toBeNull();
  await act(async () => finishOpen?.());
  expect(navigationStore.getSnapshot().activeChat).toBe('second');
  expect(navigationStore.getSnapshot().isDockOpen).toBe(true);
  expect(screen.queryByRole('dialog', { name: 'Open chat' })).toBeNull();
});

test('Escape cancels a chat activation that has not claimed focus', async () => {
  const user = userEvent.setup();
  let finishOpen: (() => void) | undefined;
  mount(
    'palette',
    (id, _agent, _project, _name, _model, _updated, _accepted, activation) =>
      new Promise((resolve) => {
        finishOpen = () => {
          if (!activation?.beforeFocus?.()) {
            resolve('cancelled');
            return;
          }
          navigationStore.setActiveChat(id);
          resolve(true);
        };
      }),
  );
  const search = await screen.findByRole('combobox', { name: 'Search chats' });
  await user.type(search, 'Second');
  await user.keyboard('{Enter}');
  expect(finishOpen).toBeDefined();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: 'Open chat' })).toBeNull();
  await act(async () => finishOpen?.());
  expect(navigationStore.getSnapshot().activeChat).toBeNull();
});

test('palette arrows wrap to actions and forward the message query', async () => {
  const user = userEvent.setup();
  const onNewChat = vi.fn();
  const onSearchMessages = vi.fn();
  mount('palette', async () => true, undefined, false, false, false, {
    onNewChat,
    onSearchMessages,
  });
  const search = await screen.findByRole('combobox', { name: 'Search chats' });
  await user.type(search, 'No title matches');
  await user.keyboard('{Enter}');
  expect(onNewChat).not.toHaveBeenCalled();
  expect(onSearchMessages).not.toHaveBeenCalled();
  await user.keyboard('{ArrowUp}');
  expect(
    screen.getByRole('option', { name: 'Search messages', selected: true }),
  ).toBeTruthy();
  await user.keyboard('{Enter}');
  expect(onSearchMessages).toHaveBeenCalledWith('No title matches');
  expect(screen.queryByRole('dialog', { name: 'Open chat' })).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Chats' }));
  await screen.findByRole('combobox', { name: 'Search chats' });
  await user.keyboard('{ArrowUp}{ArrowUp}{Enter}');
  expect(onNewChat).toHaveBeenCalledWith({ slug: null, name: 'No project' });
});

test('the palette exposes the saved Station scope and its filtered results', async () => {
  deviceSettingsStore.set('inboxScope', 'station:local');
  mount('palette', async () => true);
  const palette = within(
    await screen.findByRole('dialog', { name: 'Open chat' }),
  );
  expect(
    palette.getByRole('button', { name: 'This Station', pressed: true }),
  ).toBeTruthy();
  expect(
    palette.getByRole('option', { name: /second selection/i }),
  ).toBeTruthy();
  expect(
    palette.queryByRole('option', { name: /first selection/i }),
  ).toBeNull();
});

test('the Chats page status filter persists into the phone Chats panel', async () => {
  const user = userEvent.setup();
  mount('shared', async () => true);
  const list = within(screen.getByRole('complementary', { name: 'Chats' }));
  expect(
    await list.findByRole('button', { name: /^Second selection\b/ }),
  ).toBeTruthy();
  await user.click(list.getByRole('button', { name: 'Filter chats' }));
  await user.click(screen.getByRole('menuitemradio', { name: 'Working' }));
  expect(
    list.getByRole('button', { name: 'Filter chats: Working' }),
  ).toBeTruthy();
  expect(
    list.queryByRole('button', { name: /^Second selection\b/ }),
  ).toBeNull();
  act(() => deviceSettingsStore.reloadFromStorage());
  await user.click(screen.getByRole('button', { name: 'Phone view' }));
  const phone = within(screen.getByRole('region', { name: 'Chats' }));
  expect(phone.getByText('Working')).toBeTruthy();
  expect(phone.queryByRole('button', { name: /second selection/i })).toBeNull();
  await user.click(phone.getByRole('button', { name: 'Clear filters' }));
  expect(phone.getByRole('button', { name: /second selection/i })).toBeTruthy();
});

test('a resolved side chat follows its parent in the palette', async () => {
  const user = userEvent.setup();
  const client = new QueryClient();
  clients.push(client);
  const parent = item('parent', 'Main question');
  const child = {
    ...item('child', 'Side question'),
    updatedAt: parent.updatedAt + 1_000,
  };
  const inventory: WorkspaceSideChatInventory = new Map([
    [
      child.id,
      {
        forkProvenance: {
          forkedFrom: {
            sourceConversationId: parent.id,
            targetConversationId: child.id,
            targetAgent: 'reviewer',
            forkedAt: new Date(child.updatedAt).toISOString(),
            relation: 'side-chat' as const,
          },
          forkedTo: [],
        },
      },
    ],
  ]);
  const view = (provenance?: WorkspaceSideChatInventory) => (
    <QueryClientProvider client={client}>
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'principal-a',
          observation: null,
        }}
      >
        <ChatWorkspaceLists
          items={[
            child,
            parent,
            {
              ...item('archived', 'Finish archived work'),
              updatedAt: NOW - 120000,
              projectSlug: 'archive',
              projectLabel: 'Archived workshop',
            },
          ]}
          paletteId="test-chat-palette"
          paletteOpen
          anchor={() => null}
          isMobile={false}
          pending={false}
          loadError={false}
          project={undefined}
          activeChatSessionId={null}
          sideChatInventory={provenance}
          now={NOW}
          onFocusChat={() => {}}
          onOpenConversation={async () => true}
          onOpenSession={() => {}}
          onClosePalette={() => {}}
          onSelectChat={() => {}}
          onNewChat={() => {}}
          onSearchMessages={() => {}}
        />
      </AuthorityPersistenceContext.Provider>
    </QueryClientProvider>
  );
  const rendered = renderWithIsolatedConnections(view(new Map()), {
    wrapper: InApp,
  });
  const palette = within(
    await screen.findByRole('dialog', { name: 'Open chat' }),
  );
  expect(palette.getAllByRole('option')[0]).toBe(
    palette.getByRole('option', { name: /Side question/i }),
  );
  await user.keyboard('{ArrowDown}');
  expect(
    palette.getByRole('option', { name: /^Main question/i, selected: true }),
  ).toBeTruthy();

  rendered.rerender(view(inventory));

  expect(palette.getAllByRole('option').slice(0, 2)).toEqual([
    palette.getByRole('option', { name: /^Main question/i, selected: true }),
    palette.getByRole('option', {
      name: /Side question.*side chat of Main question/i,
    }),
  ]);

  // With side chats off nothing says whose it is: a chat like any other.
  rendered.rerender(view(undefined));

  expect(palette.getAllByRole('option')[0]).toBe(
    palette.getByRole('option', { name: /Side question/i }),
  );
  expect(palette.queryByRole('option', { name: /side chat of/i })).toBeNull();
});

test('mobile search focuses when mounted and never steals a later keyboard selection', async () => {
  const open = vi.fn<Open>(async () => true);
  mount('mobile', open);
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
  const search = screen.getByRole('searchbox');
  expect(document.activeElement).toBe(search);
  const row = screen.getByRole('button', {
    name: /^First selection(?=.*Workshop)(?=.*Receiver Station)/,
  });
  row.focus();
  act(() =>
    frames.splice(0).forEach((callback) => callback(performance.now())),
  );
  expect(document.activeElement).toBe(row);
  await userEvent.setup().keyboard('{Enter}');
  expect(open).toHaveBeenCalledTimes(1);
  expect(open.mock.calls[0]?.[0]).toBe('first');
});

test("following the project page keeps another Station's same-slug project out", () => {
  // A peer slug names that Station's project, not the one on screen.
  navigationStore.navigate('/projects/workshop');
  mount(
    'desktop',
    vi.fn<Open>(async () => true),
  );
  expect(
    screen.getByRole('button', { name: /^Second selection\b/ }),
  ).toBeTruthy();
  expect(
    screen.queryByRole('button', {
      name: /^First selection\b/,
    }),
  ).toBeNull();
});

test('mobile restores focus when the host closes Chats while opening its reader', async () => {
  mount(
    'mobile',
    vi.fn<Open>(async () => true),
    'principal-a',
    false,
    true,
  );
  const trigger = screen.getByRole('button', { name: 'Chats' });
  trigger.focus();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /^Second selection\b/ }));
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(screen.queryByRole('region', { name: 'Chats' })).toBeNull();
});

test('a chat found by searching still opens when the search is cleared meanwhile, and not when another is typed', async () => {
  const user = userEvent.setup();
  const answers: (() => void)[] = [];
  const open = vi.fn<Open>(
    (_id, _agent, _project, _name, _model, _updated, _accepted, activation) =>
      new Promise<Awaited<ReturnType<Open>>>((resolve) => {
        answers.push(() =>
          resolve(activation?.beforeFocus?.() ? true : 'cancelled'),
        );
      }),
  );
  const { acknowledge } = mount('desktop', open);
  const search = screen.getByRole('searchbox');
  const press = async () => {
    await user.clear(search);
    await user.type(search, 'First');
    await user.click(
      screen.getByRole('button', { name: /^First selection\b/ }),
    );
  };

  await press();
  await user.clear(search);
  await act(async () => answers[0]!());
  expect(acknowledge).toHaveBeenCalledWith(items[0]);

  acknowledge.mockClear();
  await press();
  await user.type(search, ' and more');
  await act(async () => answers[1]!());
  expect(acknowledge).not.toHaveBeenCalled();
});

for (const layout of ['desktop', 'mobile'] as const) {
  test(
    layout + ' retires an out-of-order open before focus and route commit',
    async () => {
      const resolves = new Map<string, () => void>();
      const open = vi.fn<Open>(
        (
          id,
          _agent,
          _project,
          _name,
          _model,
          _updated,
          _accepted,
          activation,
        ) =>
          new Promise<Awaited<ReturnType<Open>>>((resolve) => {
            resolves.set(id, () => {
              if (activation?.isCurrent?.() && activation.beforeFocus?.()) {
                navigationStore.navigate(window.location.pathname, {
                  chat: id,
                });
                resolve(true);
              } else resolve('cancelled');
            });
          }),
      );
      const { acknowledge } = mount(layout, open);
      fireEvent.click(
        screen.getByRole('button', {
          name: /^First selection\b/,
        }),
      );
      fireEvent.click(
        screen.getByRole('button', { name: /^Second selection\b/ }),
      );
      const firstActivation = open.mock.calls[0]?.[7];
      expect(firstActivation?.isCurrent?.()).toBe(true);
      expect(firstActivation?.beforeFocus?.()).toBe(false);
      await act(async () => resolves.get('second')!());
      expect(new URL(window.location.href).searchParams.get('chat')).toBe(
        'second',
      );
      await act(async () => resolves.get('first')!());
      expect(new URL(window.location.href).searchParams.get('chat')).toBe(
        'second',
      );
      expect(acknowledge).toHaveBeenCalledTimes(1);
      expect(acknowledge).toHaveBeenCalledWith(items[1]);
      fireEvent.click(screen.getByRole('button', { name: 'Switch Station' }));
      expect(firstActivation?.isCurrent?.()).toBe(false);
    },
  );

  test(
    layout +
      ' cancels closed and old-Station activation leases, including fallback navigation',
    async () => {
      const resolves: Array<(value: boolean) => void> = [];
      const open = vi.fn<Open>(
        () => new Promise<boolean>((resolve) => resolves.push(resolve)),
      );
      const { failures, acknowledge } = mount(layout, open);
      fireEvent.click(
        screen.getByRole('button', {
          name: /^First selection\b/,
        }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Toggle panel' }));
      fireEvent.click(screen.getByRole('button', { name: 'Toggle panel' }));
      await act(async () => resolves[0]!(false));
      expect(window.location.search).toBe('');
      fireEvent.click(
        screen.getByRole('button', {
          name: /^First selection\b/,
        }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Switch Station' }));
      await act(async () => resolves[1]!(false));
      expect(window.location.search).toBe('');
      expect(acknowledge).not.toHaveBeenCalled();
      expect(failures).not.toHaveBeenCalled();
    },
  );

  test(
    layout + ' can widen a Project search without clearing the query',
    async () => {
      deviceSettingsStore.set(
        'inboxScope',
        'project:["station:local","workshop"]',
      );
      mount(layout, async () => true);
      const user = userEvent.setup();
      if (layout === 'mobile')
        await user.click(screen.getByRole('button', { name: 'Search chats' }));
      const search = screen.getByRole<HTMLInputElement>('searchbox');
      // The search inside messages has answered: nothing there.
      clients
        .at(-1)!
        .setQueryData(['message-search', 'First selection'], { matches: [] });
      await user.type(search, 'First selection');
      expect(
        await screen.findByText('No chats match “First selection” in Workshop'),
      ).toBeTruthy();
      await user.click(
        screen.getByRole('button', {
          name:
            layout === 'mobile'
              ? 'Search all projects'
              : 'Show 1 in other Projects',
        }),
      );
      expect(search.value).toBe('First selection');
      expect(
        screen.getByRole('button', { name: /^First selection\b/ }),
      ).toBeTruthy();
    },
  );

  test(
    layout +
      ' searches title, Project, agent and Station through the real shell',
    async () => {
      mount(layout, async () => true);
      const user = userEvent.setup();
      if (layout === 'mobile')
        await user.click(screen.getByRole('button', { name: 'Search chats' }));
      await user.type(screen.getByRole('searchbox'), 'second');
      expect(
        screen.queryByRole('button', {
          name: /^First selection\b/,
        }),
      ).toBeNull();
      expect(
        screen.getByRole('button', { name: /^Second selection\b/ }),
      ).toBeTruthy();
      await user.clear(screen.getByRole('searchbox'));
      await user.type(screen.getByRole('searchbox'), 'reviewer');
      expect(
        screen.getByRole('button', {
          name: /^First selection\b/,
        }),
      ).toBeTruthy();
      await user.clear(screen.getByRole('searchbox'));
      await user.type(screen.getByRole('searchbox'), 'Workshop');
      expect(
        screen.getByRole('button', {
          name: /^First selection\b/,
        }),
      ).toBeTruthy();
      await user.clear(screen.getByRole('searchbox'));
      await user.type(screen.getByRole('searchbox'), 'Receiver Station');
      expect(
        screen.getByRole('button', {
          name: /^First selection\b/,
        }),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: /^Second selection\b/ }),
      ).toBeNull();
      await user.clear(screen.getByRole('searchbox'));
      await user.type(screen.getByRole('searchbox'), 'missing');
      expect(
        screen.getByRole('button', {
          name: 'Clear search',
        }),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', {
          name: /^First selection\b/,
        }),
      ).toBeNull();
    },
  );

  test(
    layout +
      ' finds a chat by its linked pull request only with the Linked pull requests preview',
    async () => {
      mount(layout, async () => true);
      const user = userEvent.setup();
      if (layout === 'mobile')
        await user.click(screen.getByRole('button', { name: 'Search chats' }));
      const second = () =>
        screen.queryByRole('button', { name: /^Second selection\b/ });
      const first = () =>
        screen.queryByRole('button', { name: /^First selection\b/ });
      await user.type(screen.getByRole('searchbox'), '#5593');
      expect(second()).toBeNull();
      act(() =>
        deviceSettingsStore.merge({
          developerToolsEnabled: true,
          experimentalLinkedPullRequestsEnabled: true,
        }),
      );
      for (const query of [
        '#5593',
        '5593',
        'kontourai/station#5593',
        'https://github.com/kontourai/station/pull/5593',
        'actions pins',
      ]) {
        await user.clear(screen.getByRole('searchbox'));
        await user.type(screen.getByRole('searchbox'), query);
        expect(second()).toBeTruthy();
        expect(first()).toBeNull();
        const row = second()!.closest('.inbox-row')!;
        expect(row.querySelector('.linked-pr-mark')?.textContent).toBe(
          '#5593+1',
        );
        expect(
          row.querySelector('.linked-pr-mark')?.getAttribute('data-state'),
        ).toBe('open');
      }
      await user.clear(screen.getByRole('searchbox'));
      await user.type(screen.getByRole('searchbox'), 'kontourai/website#5593');
      expect(second()).toBeNull();
    },
  );

  test(
    layout +
      ' keeps the selection current when the open binds a chat to its row (#4814)',
    async () => {
      // The dock binds its new chat to the row before focusing it; the
      // row's chatSessionId changes under the selection.
      const open = vi.fn<Open>(async (...args) => {
        // Let the bind re-render the panel before the dock focuses.
        await new Promise((settle) => setTimeout(settle, 20));
        return args[7]?.beforeFocus?.() === false ? 'unavailable' : true;
      });
      const { failures, acknowledge } = mount(
        layout,
        open,
        'principal-a',
        false,
        false,
        true,
      );
      fireEvent.click(
        screen.getByRole('button', {
          name: /^First selection\b/,
        }),
      );
      await waitFor(() => expect(acknowledge).toHaveBeenCalledOnce());
      expect(acknowledge.mock.calls[0]?.[0]).toMatchObject({ id: 'first' });
      expect(failures).not.toHaveBeenCalled();
    },
  );

  test(
    layout + ' reports an open that ends unavailable while still current',
    async () => {
      const { failures, acknowledge } = mount(
        layout,
        async () => 'unavailable' as const,
      );
      fireEvent.click(
        screen.getByRole('button', {
          name: /^First selection\b/,
        }),
      );
      await waitFor(() => expect(failures).toHaveBeenCalledOnce());
      expect(failures.mock.calls[0]?.[0]).toEqual(expect.any(String));
      expect(acknowledge).not.toHaveBeenCalled();
    },
  );

  test(
    layout +
      ' translates unknown activation failures without raw transport copy',
    async () => {
      const { failures } = mount(layout, async () => {
        throw new Error('unsafe-secret-machine-diagnostic');
      });
      fireEvent.click(
        screen.getByRole('button', {
          name: /^First selection\b/,
        }),
      );
      await waitFor(() => expect(failures).toHaveBeenCalledOnce());
      expect(failures.mock.calls[0]?.[0]).not.toContain('unsafe-secret');
    },
  );
}

for (const layout of ['desktop', 'mobile'] as const) {
  test(
    layout +
      ' snoozes, wakes, dismisses and undoes without affecting another principal',
    async () => {
      let view = mount(layout, async () => true);
      const user = userEvent.setup();
      if (layout === 'mobile') {
        fireEvent.contextMenu(
          screen.getByRole('button', { name: /^First selection\b/ }),
        );
        chooseOverflow('More for selected conversations', 'Details');
        await user.click(
          await screen.findByRole('button', { name: /^In 1 hour,/ }),
        );
      } else {
        await user.click(
          screen.getByRole('button', { name: 'Actions for First selection' }),
        );
        await user.click(screen.getByRole('menuitem', { name: /^In 1 hour,/ }));
      }
      expect(readSnoozes(NOW, 'principal-a').first).toBe(NOW + 3600000);
      expect(readSnoozes(NOW, 'principal-b')).toEqual({});
      await user.click(screen.getByRole('button', { name: 'Snoozed · 1' }));
      if (layout === 'mobile') {
        fireEvent.contextMenu(
          screen.getByRole('button', { name: /^First selection\b/ }),
        );
        chooseOverflow('More for selected conversations', 'Details');
        await user.click(
          await screen.findByRole('button', { name: 'Wake now' }),
        );
      } else {
        await user.click(
          screen.getByRole('button', { name: 'Actions for First selection' }),
        );
        await user.click(screen.getByRole('menuitem', { name: 'Wake now' }));
      }
      expect(readSnoozes(NOW, 'principal-a')).toEqual({});
      if (layout === 'mobile') {
        fireEvent.contextMenu(
          screen.getByRole('button', { name: /^First selection\b/ }),
        );
        chooseOverflow('More for selected conversations', 'Details');
        await user.click(
          await screen.findByRole('button', { name: 'Mark done' }),
        );
      } else {
        await user.click(
          screen.getByRole('button', { name: 'Actions for First selection' }),
        );
        await user.click(screen.getByRole('menuitem', { name: 'Mark done' }));
      }
      expect(Object.keys(readInboxDismissals('principal-a'))).toHaveLength(1);
      expect(readInboxDismissals('principal-b')).toEqual({});
      await user.click(screen.getByRole('button', { name: 'Undo dismissal' }));
      expect(readInboxDismissals('principal-a')).toEqual({});
      expect(
        screen.getByRole('button', {
          name: /^First selection\b/,
        }),
      ).toBeTruthy();
      view.unmount();
      view = mount(layout, async () => true, 'principal-b');
      expect(
        screen.getByRole('button', {
          name: /^First selection\b/,
        }),
      ).toBeTruthy();
    },
  );
}

for (const layout of ['desktop', 'mobile'] as const) {
  test(
    layout +
      ' keeps the last list visible while Retry recovers a failed refresh',
    async () => {
      mount(layout, async () => true, 'principal-a', true);
      expect(
        screen.getByRole('button', {
          name: /^First selection\b/,
        }),
      ).toBeTruthy();
      // The phone dock keeps its rows under the shared held note, whose
      // action is Refresh; the desktop dock keeps its pinned Retry row.
      const action = layout === 'mobile' ? 'Refresh' : 'Retry';
      fireEvent.click(screen.getByRole('button', { name: action }));
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: action })).toBeNull(),
      );
      expect(
        screen.getByRole('button', {
          name: /^First selection\b/,
        }),
      ).toBeTruthy();
    },
  );
}

for (const remote of [false, true]) {
  test(
    'principal-scoped preferences survive ' +
      (remote ? 'receiver' : 'host') +
      ' conversation promotion through the mounted parent',
    async () => {
      const binding = remote
        ? {
            version: 1 as const,
            environmentId: 'receiver',
            stationName: 'Receiver',
            affinity: {
              kind: 'device' as const,
              connectionId: 'receiver-device',
              principalNamespace: 'paired-person',
            },
          }
        : undefined;
      const draft: HomeWorkItem = {
        ...item('draft', 'Promoted chat'),
        id: conversationStateKey(binding, 'draft'),
        kind: 'chat',
        kindLabel: 'Direct chat',
        chatSessionId: 'draft',
        conversationId: undefined,
        orchestrationThreadId: undefined,
      };
      const props = {
        activeChatSessionId: null,
        openChatSessionIds: ['draft'],
        onFocusChat: () => {},
        onOpenConversation: async () => true,
        onOpenSession: () => {},
        onCloseChat: () => {},
        now: NOW,
      };
      const client = new QueryClient();
      clients.push(client);
      const view = (row: HomeWorkItem) => (
        <QueryClientProvider client={client}>
          <AuthorityPersistenceContext.Provider
            value={{
              status: 'verified',
              namespace: 'principal-a',
              observation: null,
            }}
          >
            <ChatDockInboxPanel
              {...props}
              items={[row]}
              workFacts={
                new Map([
                  [row.id, { chatBinding: binding, hostDetails: !remote }],
                ])
              }
            />
          </AuthorityPersistenceContext.Provider>
        </QueryClientProvider>
      );
      const mounted = renderWithIsolatedConnections(view(draft));
      fireEvent.click(
        screen.getByRole('button', { name: 'Actions for Promoted chat' }),
      );
      fireEvent.click(screen.getByRole('menuitem', { name: /^In 1 hour,/ }));
      expect(readSnoozes(NOW, 'principal-a')[draft.id]).toBe(NOW + 3600000);
      const durable = {
        ...draft,
        id: conversationStateKey(binding, 'durable'),
        conversationId: 'durable',
      };
      mounted.rerender(view(durable));
      await waitFor(() =>
        expect(readSnoozes(NOW, 'principal-a')[durable.id]).toBe(NOW + 3600000),
      );
      expect(readSnoozes(NOW, 'principal-a')[draft.id]).toBeUndefined();
      expect(readSnoozes(NOW, 'principal-b')).toEqual({});
    },
  );
}

test('the chat palette shows the matching pull request and preserves the other links', async () => {
  deviceSettingsStore.merge({
    developerToolsEnabled: true,
    experimentalLinkedPullRequestsEnabled: true,
  });
  mount('palette', async () => true);
  const input = await screen.findByRole('combobox', { name: 'Search chats' });
  fireEvent.change(input, { target: { value: 'pins actions' } });
  const row = await screen.findByRole('option', {
    name: /Second selection.*#5593.*Dependabot Actions pins/i,
  });
  expect(row.querySelector('.linked-pr-mark')?.textContent).toBe('#5593+1');
  expect(screen.queryByRole('option', { name: /First selection/ })).toBeNull();
});
