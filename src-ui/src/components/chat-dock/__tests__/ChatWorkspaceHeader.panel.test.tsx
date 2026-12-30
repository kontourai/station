// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import type { DockShellChrome } from '../../../hooks/useDockShellChrome';
import { messageFormatter, UiMessages } from '../../../i18n/UiMessages';
import { usePanelChat } from '../../../regions/panel-marks';
import { reportPanelRows } from '../../../regions/panel-rows';
import { RegionChromeSlotsContext } from '../../../workspace-panes/RegionChromeSlots';
import { ClosedChatsFacts } from '../ClosedChatsSummary';

vi.mock('../../../hooks/useKeyboardShortcut', () => ({
  useShortcutDisplay: () => '',
  useShortcutDisplayLookup: () => () => '',
}));

import { ChatWorkspaceHeader } from '../ChatWorkspaceHeader';

const PANEL = 'panel-header';

/** The chat's own toolbar is only as wide as its buttons; the row is not. */
function showInPanel(rowWidth: number, props: object = {}, open = true) {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(
    function (this: Element) {
      return this.classList.contains(PANEL) ? rowWidth : 140;
    },
  );
  const row = document.createElement('div');
  row.className = PANEL;
  const start = document.createElement('span');
  row.append(start);
  document.body.append(row);
  const { unmount } = render(
    <RegionChromeSlotsContext.Provider
      value={{
        start,
        leading: row,
        trailing: null,
        panel: true,
      }}
    >
      <ChatWorkspaceHeader
        chrome={
          {
            canMaximize: true,
            isDockMaximized: false,
            isDockOpen: open,
            effectiveDockSlotPlacement: 'bottom',
            onHeaderDragPointerDown: vi.fn(),
            onHeaderDragClickCapture: vi.fn(),
          } as unknown as DockShellChrome
        }
        title="A chat"
        isMobile={false}
        fullscreen={false}
        paletteAnchor={createRef()}
        changes={{ count: 2, open: false, onOpen: vi.fn() }}
        actions={[]}
        {...props}
      />
    </RegionChromeSlotsContext.Provider>,
  );
  return { start, unmount };
}

/** What the chat has told its panel. */
const said = () => renderHook(() => usePanelChat()).result.current;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

test('the closed list reads each translated count with its number intact', () => {
  const labels: Record<string, string> = {
    Chats: 'Conversaciones',
    '{0} needs you': 'Te necesita {0}',
    '{0} need you': 'Te necesitan {0}',
    '{0} working': '{0} en curso',
    '{0} unread': '{0} sin leer',
  };
  const show = (count: number) => (
    <UiMessages.Provider
      value={messageFormatter((key) => labels[key] ?? key, false)}
    >
      <ClosedChatsFacts needsYou={count} working={3} unread={4} />
    </UiMessages.Provider>
  );
  const { rerender } = render(show(1));
  expect(
    screen.getByText('Conversaciones, Te necesita 1, 3 en curso, 4 sin leer'),
  ).toBeTruthy();
  rerender(show(2));
  expect(
    screen.getByText('Conversaciones, Te necesitan 2, 3 en curso, 4 sin leer'),
  ).toBeTruthy();
});

test('a wide panel keeps the changed-file count in its header', () => {
  const { unmount } = showInPanel(1200);
  expect(
    screen.getByRole('button', { name: 'Changes: 2 files' }).textContent,
  ).toBe('2 files');
  // The tab carries the chat's name, and gives it up with the chat.
  expect(said()).toMatchObject({
    region: 'bottom',
    title: 'A chat',
  });
  expect(screen.queryByText('A chat')).toBeNull();
  unmount();
  expect(said()).toEqual({});
});

test('a side panel shortens the count, and only the narrowest folds it away', () => {
  showInPanel(400);
  expect(
    screen.getByRole('button', { name: 'Changes: 2 files' }).textContent,
  ).toBe('2');
  cleanup();
  document.body.replaceChildren();
  showInPanel(320);
  expect(screen.queryByRole('button', { name: /^Changes/ })).toBeNull();
});

const inbox = (props: object = {}) => ({
  column: true,
  open: false,
  needsYou: 0,
  working: 2,
  unread: 0,
  trigger: createRef<HTMLButtonElement>(),
  onToggle: vi.fn(),
  ...props,
});

test('the way to the chats stands before the tabs', () => {
  const { start } = showInPanel(1200, { inbox: inbox() });
  expect(start.querySelectorAll('.chat-dock__inbox-toggle')).toHaveLength(1);
  expect(document.querySelectorAll('.chat-dock__inbox-toggle')).toHaveLength(1);
});

test('the list button shows one mark and names all the activity', () => {
  showInPanel(1200, { inbox: inbox({ unread: 12 }) });
  const button = screen.getByRole('button', {
    name: 'Show chats, 2 working, 12 unread',
  });
  expect(button.querySelectorAll('.chats-mark')).toHaveLength(1);
  expect(button.querySelector('.chats-mark')?.getAttribute('data-mark')).toBe(
    'working',
  );
  expect(button.textContent).toBe('');
});

test('that sign and its words leave out the chat on screen, which is seen working', () => {
  const ring = () =>
    document.querySelector('.chat-dock__inbox-toggle [data-kind="working"]');
  showInPanel(1200, { inbox: inbox({ working: 1, workingHere: true }) });
  expect(ring()).toBeNull();
  expect(screen.getByRole('button', { name: 'Show chats' })).toBeTruthy();
  cleanup();
  showInPanel(1200, { inbox: inbox({ working: 2, workingHere: true }) });
  expect(ring()).toBeTruthy();
  expect(
    screen.getByRole('button', { name: 'Show chats, 1 working' }),
  ).toBeTruthy();
  cleanup();
  // Closed, the panel shows no chat, so that one counts as well.
  showInPanel(1200, { inbox: inbox({ working: 1, workingHere: true }) }, false);
  expect(screen.getByRole('img', { name: 'Chats, 1 working' })).toBeTruthy();
  expect(said()).toMatchObject({ working: 1 });
});

test('the list in place of a chat has its own menu, so the row keeps the tab’s', () => {
  showInPanel(420, {
    inbox: inbox({ column: false, open: true }),
  });
  expect(said()).toMatchObject({ title: 'Chats', menu: false });
});

test('a hidden panel says how many chats work and offers New chat, once', () => {
  showInPanel(
    1200,
    { inbox: inbox(), showing: 'start', onNewChat: vi.fn(), title: 'New chat' },
    false,
  );
  // Drawn without a number, and its place is kept while none works.
  expect(screen.getByRole('img', { name: 'Chats, 2 working' }).title).toBe(
    'Chats, 2 working',
  );
  expect(
    screen.getAllByRole('button').map((button) => button.ariaLabel),
  ).toEqual(['New chat']);
  // No chat yet, so its tab is plain Chat.
  expect(said().title).toBeNull();
  cleanup();
  showInPanel(1200, { inbox: inbox({ working: 0 }) }, false);
  expect(screen.queryByRole('img')).toBeNull();
  expect(document.querySelectorAll('.working-mark')).toHaveLength(1);
});

test('what leaves this chat is in the menu, once each, and still works', () => {
  const onNewChat = vi.fn();
  const onSelect = vi.fn();
  showInPanel(1200, {
    onNewChat,
    codingLayout: { label: 'Open in Coding', onSelect },
  });
  expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Open in Coding' })).toBeNull();
  for (const [name, action] of [
    ['New chat', onNewChat],
    ['Open in Coding', onSelect],
  ] as const) {
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('menuitem', { name }));
    expect(action).toHaveBeenCalledTimes(1);
  }
});

test('a closed panel says what its button has to say without a bar', () => {
  const { unmount } = showInPanel(
    1200,
    { inbox: inbox({ needsYou: 1 }) },
    false,
  );
  // Another chat needs the person, so its tab says that too.
  expect(said()).toMatchObject({ needsYou: true, working: 2 });
  unmount();
  expect(said()).toEqual({});
});

test('an open panel speaks only for the chat it shows', () => {
  showInPanel(1200, { inbox: inbox({ needsYou: 1 }) });
  expect(said()).toMatchObject({ needsYou: false, working: 0 });
  cleanup();
  showInPanel(1200, { inbox: inbox(), needsYou: true });
  expect(said()).toMatchObject({ needsYou: true, working: 0 });
});

test('the rows about the panel are in the chat’s own menu there', () => {
  const onSelect = vi.fn();
  reportPanelRows([{ key: 'move-right', label: 'Move it', onSelect }]);
  showInPanel(1200);
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Move it' }));
  expect(onSelect).toHaveBeenCalledOnce();
  reportPanelRows([]);
});
