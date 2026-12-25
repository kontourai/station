/**
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

// archive#3313: the nav derives surface visibility from live flags (enabled
// feature previews + the developer-tools device setting). The derivation has
// its own test (useSurfaceVisibilityFlags.test.ts); here it is a controllable
// set so these tests pin what the nav DOES with the flags it is given.
const flagsState = vi.hoisted(() => ({ flags: new Set<string>() }));
const regionState = vi.hoisted(() => ({
  showSurfacePage: vi.fn(),
  toggleSurface: vi.fn(),
  activityVisible: false,
  mainOccupant: null as string | null,
}));
const { preloadRoute } = vi.hoisted(() => ({
  preloadRoute: vi.fn(async (_path: string) => {}),
}));
const openDockChats = vi.fn();
vi.mock('../app-shell/route-preload', () => ({ preloadRoute }));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => flagsState.flags,
}));
vi.mock('../contexts/RegionModelContext', () => ({
  useRegionModelOptional: () => ({
    toggleSurface: regionState.toggleSurface,
    regions: {
      main: {
        visible: true,
        size: 0,
        panes: regionState.mainOccupant ? [regionState.mainOccupant] : [],
        occupant: regionState.mainOccupant,
      },
      left: { visible: false, size: 400, panes: [], occupant: null },
      right: {
        visible: regionState.activityVisible,
        size: 400,
        panes: ['activity'],
        occupant: 'activity',
      },
      bottom: { visible: true, size: 320, panes: ['chat'], occupant: 'chat' },
    },
  }),
}));
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurfacePage: () => regionState.showSurfacePage,
}));

import { APP_DESTINATION_REGISTRY } from '../app-shell/destination-registry';
import { ProjectSidebarNav } from '../components/project-sidebar/ProjectSidebarNav';

describe('sidebar places after Activity retirement', () => {
  test('does not advertise Activity or configuration pages', () => {
    render(
      <ProjectSidebarNav
        collapsed={false}
        isMobile={false}
        navigate={vi.fn()}
        onOpenDockChats={openDockChats}
        chatsNeedYou={0}
        dockChats="list in the dock"
      />,
    );
    expect(screen.queryByRole('button', { name: 'Activity' })).toBeNull();
    for (const name of ['Agents', 'Connections', 'Settings', 'Developer'])
      expect(screen.queryByRole('button', { name })).toBeNull();
  });

  // The rest of the icon set loads on demand, so a new row's icon has to be
  // added to `SIDEBAR_ICONS` or the row would be drawn without one.
  test('every destination that can have a row draws its icon', () => {
    const rows = APP_DESTINATION_REGISTRY.getRegistered().filter(
      ({ sidebar, hiddenFromNav }) => sidebar && !hiddenFromNav,
    );
    expect(rows.length).toBeGreaterThan(0);
    flagsState.flags = new Set([
      'chat-workspace',
      ...rows.flatMap(({ previewFlag }) => previewFlag ?? []),
    ]);
    try {
      render(
        <ProjectSidebarNav
          collapsed={false}
          isMobile={false}
          navigate={vi.fn()}
          onOpenDockChats={openDockChats}
          chatsNeedYou={0}
          dockChats="list in the dock"
        />,
      );
      for (const { label } of rows)
        expect(
          screen.getByRole('button', { name: label() }).querySelector('svg'),
          label(),
        ).not.toBeNull();
    } finally {
      flagsState.flags = new Set();
    }
  });
});

describe('sidebar place order', () => {
  afterEach(() => {
    flagsState.flags = new Set();
  });
  const rows = (collapsed = false) => {
    const { unmount } = render(
      <ProjectSidebarNav
        collapsed={collapsed}
        isMobile={false}
        navigate={vi.fn()}
        onOpenDockChats={openDockChats}
        chatsNeedYou={0}
        dockChats="list in the dock"
        activePath="/"
      />,
    );
    const names = screen
      .getAllByRole('button')
      .map((row) => row.getAttribute('aria-label'));
    unmount();
    return names;
  };

  test('Chats is above Automations, expanded and in the rail', () => {
    flagsState.flags = new Set(['chat-workspace']);
    expect(rows()).toEqual(['Chats', 'Automations']);
    expect(rows(true)).toEqual(['Chats', 'Automations']);
  });

  test('without Chat workspace, Chats keeps its place and says it opens the list', () => {
    expect(rows()).toEqual([
      'Chats, opens the list in the dock',
      'Automations',
    ]);
    expect(rows(true)).toEqual([
      'Chats, opens the list in the dock',
      'Automations',
    ]);
  });

  test.each([
    { flags: ['chat-workspace'], opened: 0, path: '/chats' },
    { flags: [], opened: 1, path: undefined },
  ])(
    'Chats opens its page only with Chat workspace: $flags',
    ({ flags, opened, path }) => {
      flagsState.flags = new Set(flags);
      openDockChats.mockClear();
      const navigate = vi.fn();
      render(
        <ProjectSidebarNav
          collapsed={false}
          isMobile={false}
          navigate={navigate}
          onOpenDockChats={openDockChats}
          chatsNeedYou={0}
          dockChats="list in the dock"
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /^Chats/ }));
      expect(openDockChats).toHaveBeenCalledTimes(opened);
      expect(navigate.mock.calls).toEqual(path ? [[path]] : []);
    },
  );

  test('Chats counts the chats that need the person, and the rail marks them', () => {
    const row = (collapsed: boolean, chatsNeedYou: number) => {
      const { unmount } = render(
        <ProjectSidebarNav
          collapsed={collapsed}
          isMobile={false}
          navigate={vi.fn()}
          chatsNeedYou={chatsNeedYou}
          onOpenDockChats={openDockChats}
          dockChats="list in the dock"
        />,
      );
      const button = screen.getByRole('button', { name: /^Chats/ });
      const found = {
        name: button.getAttribute('aria-label'),
        count: button.querySelector('.nav-row__count')?.textContent,
        dot: button.querySelector('.nav-row__dot') !== null,
      };
      unmount();
      return found;
    };
    expect(row(false, 1)).toEqual({
      name: 'Chats, 1 needs you, opens the list in the dock',
      count: '1',
      dot: false,
    });
    expect(row(true, 3)).toEqual({
      name: 'Chats, 3 need you, opens the list in the dock',
      count: undefined,
      dot: true,
    });
    expect(row(false, 0).count).toBeUndefined();
  });

  test('a pointer or focus on a row starts that page', async () => {
    render(
      <ProjectSidebarNav
        collapsed={false}
        isMobile={false}
        navigate={vi.fn()}
        onOpenDockChats={openDockChats}
        chatsNeedYou={0}
        dockChats="list in the dock"
        activePath="/"
      />,
    );
    const row = screen.getByRole('button', { name: 'Automations' });
    fireEvent.pointerEnter(row);
    await vi.waitFor(() =>
      expect(preloadRoute).toHaveBeenCalledWith('/automations'),
    );
    preloadRoute.mockClear();
    fireEvent.focus(row);
    await vi.waitFor(() =>
      expect(preloadRoute).toHaveBeenCalledWith('/automations'),
    );
  });
});
