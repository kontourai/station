/** @vitest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from '@testing-library/react';
import { createRef } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { DockShellChrome } from '../../hooks/useDockShellChrome';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { reportPanelChat } from '../../regions/panel-marks';
import { usePanelRows } from '../../regions/panel-rows';
import { PanelHeader } from '../PanelHeader';
import { setPageChat, setTerminalProject } from '../page-chat';
import { panelTabActions } from '../panelTabActions';
import type { RegionChromeTab } from '../RegionChromeBar';

vi.mock('../../hooks/useKeyboardShortcut', () => ({
  useShortcutDisplay: () => '',
}));

vi.mock('../../contexts/ProjectsContext', () => ({
  useProject: (slug: string) => ({
    project: slug
      ? { id: `${slug}-id`, slug, name: slug === 'alpha' ? 'Alpha' : 'Beta' }
      : undefined,
    isLoading: false,
  }),
}));
vi.mock('../../hooks/useActiveProject', () => ({
  useActiveProject: () => ({ projectSlug: null }),
}));

const TABS: readonly RegionChromeTab[] = [
  { surfaceId: 'chat', instanceId: 'chat', title: 'Chat', icon: 'chat' },
  {
    surfaceId: 'coding:terminal',
    instanceId: 'terminal',
    title: 'Terminal',
    icon: 'terminal',
  },
  {
    surfaceId: 'coding:diff',
    instanceId: 'diff',
    title: 'Changes',
    icon: 'diff',
  },
];
const chrome = {
  isDockOpen: true,
  isDockMaximized: false,
  isDragging: false,
  availableDockSlotPlacements: ['left', 'bottom', 'right'],
  effectiveDockSlotPlacement: 'bottom',
  surfaceShortcutId: '',
  surfaceTitle: 'Terminal',
  canMaximize: true,
  ownsMaximizeShortcut: true,
  toggleDockMaximize: vi.fn(),
  setRegionOpen: vi.fn(),
  onHeaderDragClickCapture: vi.fn(),
};
const on = {
  select: vi.fn(),
  close: vi.fn(),
  reorder: vi.fn(),
  move: vi.fn(),
  add: vi.fn(),
};

function show({
  selected = 'coding:terminal',
  tabs = TABS,
  overrides = {},
  needsYou = false,
  chatTitle = null,
  chatHasMenu = selected === 'chat',
}: {
  selected?: string;
  tabs?: readonly RegionChromeTab[];
  overrides?: Partial<typeof chrome>;
  needsYou?: boolean;
  chatTitle?: string | null;
  chatHasMenu?: boolean;
} = {}) {
  reportPanelChat({
    region: 'bottom',
    title: chatTitle,
    menu: chatHasMenu,
    needsYou,
  });
  render(
    <PanelHeader
      barRef={createRef()}
      chrome={{ ...chrome, ...overrides } as unknown as DockShellChrome}
      groupId="region:bottom"
      tabs={tabs}
      selectedSurfaceId={selected}
      onSelect={on.select}
      onClose={on.close}
      onReorder={on.reorder}
      onMove={on.move}
      moveTargets={() => ['right']}
      onAdd={on.add}
      addOpen={false}
      toolbarSlotRef={() => {}}
      onDragPointerDown={() => {}}
    />,
  );
}

beforeEach(() => vi.clearAllMocks());

describe('PanelHeader', () => {
  test('Chat selected still offers a way to add a tab', () => {
    show({ selected: 'chat' });
    fireEvent.click(
      screen.getByRole('button', { name: 'Add to bottom panel' }),
    );
    expect(on.add).toHaveBeenCalledOnce();
  });

  test('the selected Chat tab is named after the chat, and only then', () => {
    show({ selected: 'chat', chatTitle: 'Keep the retry button' });
    expect(
      screen.getByRole('tab', { name: 'Keep the retry button' }).title,
    ).toBe('Keep the retry button');
    cleanup();
    for (const props of [
      { selected: 'chat', chatTitle: null },
      { selected: 'coding:terminal', chatTitle: 'Keep the retry button' },
    ]) {
      show(props);
      expect(screen.getByRole('tab', { name: 'Chat' })).toBeTruthy();
      cleanup();
    }
  });

  test('a lone tab is shown, named, and can be closed', () => {
    show({ tabs: TABS.slice(1, 2) });
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal' }));
    expect(on.close).toHaveBeenCalledWith('coding:terminal');
  });

  test('Tab passes the open tab and its close, not the close of every other tab', () => {
    show();
    const stops = [
      ...document.querySelectorAll<HTMLElement>('.panel-header__tabs button'),
    ].filter((button) => button.tabIndex >= 0);
    expect(stops.map((button) => button.ariaLabel)).toEqual([
      'Terminal',
      'Close Terminal',
    ]);
    // The keyboard closes any other tab from the tab itself.
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Changes' }), {
      key: 'Delete',
    });
    expect(on.close).toHaveBeenCalledWith('coding:diff');
  });

  test('a tab says when its work needs the person', () => {
    show({ needsYou: true });
    const chat = screen.getByRole('tab', { name: 'Chat' });
    expect(within(chat).getByRole('img', { name: 'Needs you' })).toBeTruthy();
    expect(screen.queryAllByRole('img')).toHaveLength(1);
  });

  test('tabs that do not fit are one press away, and only then', () => {
    show();
    expect(screen.queryByRole('button', { name: /^All \d+ tabs$/ })).toBeNull();
    cleanup();
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(60);
    show({ needsYou: true });
    // A tab only the list still shows can be the one that is waiting.
    fireEvent.click(
      screen.getByRole('button', {
        name: `All ${TABS.length} tabs, Needs you`,
      }),
    );
    expect(
      screen.getAllByRole('menuitem').map((row) => row.textContent?.trim()),
    ).toEqual(TABS.map((tab) => tab.title));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Changes' }));
    expect(on.select).toHaveBeenCalledWith('coding:diff');
    vi.restoreAllMocks();
  });

  test('every tool ends its row with the same two: its menu, then full size', () => {
    for (const { surfaceId, title } of TABS.slice(1)) {
      show({ selected: surfaceId });
      expect(
        screen.getAllByRole('button').map((button) => button.ariaLabel),
      ).toEqual([
        ...TABS.map((tab) => `Close ${tab.title}`),
        'Add to bottom panel',
        `More for ${title}`,
        'Maximize',
      ]);
      cleanup();
    }
  });

  test('Chat without a menu of its own still ends with the tab’s', () => {
    show({ selected: 'chat', chatHasMenu: false });
    expect(screen.getByRole('button', { name: 'More for Chat' })).toBeTruthy();
    cleanup();
    show({ selected: 'chat', chatHasMenu: true });
    expect(screen.queryByRole('button', { name: 'More for Chat' })).toBeNull();
  });

  test('hiding is not in the row: a hidden panel shows its tabs alone', () => {
    show({ overrides: { isDockOpen: false } });
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(screen.getAllByRole('tab')).toHaveLength(TABS.length);
  });

  test('choosing a tab of a hidden panel opens it on that tab', () => {
    show({ overrides: { isDockOpen: false } });
    fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));
    expect(on.select).toHaveBeenCalledWith('coding:diff');
    expect(chrome.setRegionOpen).toHaveBeenCalledWith(true);
  });

  test('the tab menu and "…" offer the same commands', () => {
    show();
    const names = () =>
      screen.getAllByRole('menuitem').map((row) => row.textContent?.trim());
    fireEvent.contextMenu(screen.getByRole('tab', { name: 'Terminal' }));
    const fromTab = names();
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'Escape',
    });
    fireEvent.click(screen.getByRole('button', { name: /^More for Terminal/ }));
    expect(names()).toEqual(fromTab);
    expect(fromTab).toEqual([
      'Move to the right panel',
      'Close tab',
      'Close others',
      'Close to the right',
      'Hide this bar when the panel is closed',
    ]);
  });
});

test('closing others keeps the tab it was asked from', () => {
  const closed: string[] = [];
  const actions = panelTabActions({
    tab: TABS[1]!,
    tabs: TABS,
    moveTargets: [],
    onClose: (id) => closed.push(id),
  });
  actions.find((action) => action.key === 'close-others')?.onSelect();
  expect(closed).toEqual(['chat', 'coding:diff']);
});

test('the row itself, a tab and the menu all offer to hide the closed bar', () => {
  const name = 'Hide this bar when the panel is closed';
  show();
  const row = document.querySelector('.panel-header__space')!;
  for (const open of [
    () => fireEvent.contextMenu(row),
    () => fireEvent.contextMenu(screen.getByRole('tab', { name: 'Changes' })),
    () =>
      fireEvent.click(
        screen.getByRole('button', { name: 'More for Terminal' }),
      ),
  ]) {
    deviceSettingsStore.set('closedPanelBar', true);
    open();
    fireEvent.click(screen.getByRole('menuitem', { name }));
    expect(deviceSettingsStore.get('closedPanelBar')).toBe(false);
  }
});

test('the same place brings the bar back, and other panels have no such choice', () => {
  deviceSettingsStore.set('closedPanelBar', false);
  show();
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'Terminal' }));
  fireEvent.click(
    screen.getByRole('menuitem', {
      name: 'Show this bar when the panel is closed',
    }),
  );
  expect(deviceSettingsStore.get('closedPanelBar')).toBe(true);
  cleanup();
  show({ overrides: { effectiveDockSlotPlacement: 'right' } });
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'Terminal' }));
  expect(screen.queryByRole('menuitem', { name: /this bar/ })).toBeNull();
});

test('Chat’s menu is handed the rows about the panel, and no tab’s', () => {
  const rows = () => renderHook(() => usePanelRows()).result.current;
  show();
  expect(rows()).toEqual([]);
  cleanup();
  show({ selected: 'chat' });
  expect(rows().map(({ label }) => label)).toEqual([
    'Move to the right panel',
    'Hide this bar when the panel is closed',
  ]);
  rows()[0]?.onSelect();
  expect(on.move).toHaveBeenCalledWith('chat', 'right');
  cleanup();
  expect(rows()).toEqual([]);
});

test('a terminal of another Project than the open chat’s names its own', () => {
  setTerminalProject({ projectId: 'alpha-id', projectSlug: 'alpha' });
  setPageChat({ id: 'one', projectSlug: 'beta' });
  show();
  expect(screen.getByRole('tab', { name: 'Terminal · Alpha' })).toBeTruthy();
  cleanup();
  setPageChat({ id: 'two', projectSlug: 'alpha' });
  show();
  expect(screen.getByRole('tab', { name: 'Terminal' })).toBeTruthy();
  setTerminalProject(null);
  setPageChat(null);
});
