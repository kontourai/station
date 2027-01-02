/** @vitest-environment jsdom */

/**
 * #917: the coarse device's region commands live in the `⋯` overflow menu,
 * because the toolbar row cannot afford a 44px region control and still keep
 * the Settings gear on a 402px viewport. These assertions are about what the
 * menu offers and what selecting a row does to the region model — the toolbar
 * side (that it renders nothing at those widths) is
 * `RegionToolbarControls.test.tsx`.
 */

import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  preview: false,
  navigate: vi.fn(),
  regions: {
    main: {
      visible: true,
      size: 0,
      panes: [],
      occupant: null as string | null,
    },
    left: { visible: false, size: 400, panes: [], occupant: null },
    right: { visible: false, size: 400, panes: [], occupant: null },
    bottom: {
      visible: true,
      size: 320,
      panes: ['chat'],
      occupant: 'chat' as string | null,
    },
  },
  setRegion: vi.fn(),
  placeSurface: vi.fn(),
  showSurface: vi.fn(),
  toggleSurface: vi.fn(),
  bottomOnly: true,
  isMobile: true,
  hasRegionModel: true,
  sessions: {
    data: [] as unknown[] | undefined,
    isError: false,
  },
  showLiveWork: vi.fn(),
}));

// Live work's phone row reads the same session inventory the footer's tray
// reads and opens Activity through `useShowSurface`.
vi.mock('@kontourai/station-sdk', () => ({
  // Applies a reader's `select` as the real hook does.
  useOrchestrationSessionsQuery: (config?: {
    select?: (rows: NonNullable<typeof harness.sessions.data>) => unknown;
  }) =>
    config?.select && harness.sessions.data
      ? { ...harness.sessions, data: config.select(harness.sessions.data) }
      : harness.sessions,
}));
vi.mock('../../../contexts/useShowSurface', () => ({
  useShowSurface: () => harness.showLiveWork,
}));

vi.mock('../../../contexts/RegionModelContext', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../contexts/RegionModelContext')
    >();
  const { REGION_SURFACE_REGISTRY } = await import(
    '../../../regions/region-model'
  );
  const model = () => ({
    regions: harness.regions,
    lastShownRegion: null,
    surfaces: REGION_SURFACE_REGISTRY,
    setRegion: harness.setRegion,
    placeSurface: harness.placeSurface,
    showSurface: harness.showSurface,
    toggleSurface: harness.toggleSurface,
  });
  return {
    ...actual,
    useRegionModelOptional: () => (harness.hasRegionModel ? model() : null),
    useRegionModel: () => model(),
  };
});

vi.mock('../../../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../hooks/useIsMobile')>()),
  useIsMobile: () => harness.isMobile,
  useDockSlotDevice: () => ({
    viewportWidth: harness.bottomOnly ? 402 : 1440,
    coarsePointer: harness.bottomOnly,
  }),
  availablePlacements: () =>
    harness.bottomOnly ? ['bottom'] : ['left', 'right', 'bottom'],
}));

vi.mock('../../../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ isDesktop: false }),
}));

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  ConnectionStatusDot: () => <span data-testid="connection-status" />,
}));

vi.mock('../../../hooks/useAccountPreview', () => ({
  useAccountPreview: () => harness.preview,
}));
vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { alias: 'tester' } }),
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: harness.navigate }),
}));
vi.mock('../../../views/agent-editor/ToolLibraryContext', () => ({
  StationToolLibraryProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));
vi.mock('../../profile/MyAccessPanel', () => ({ MyAccessPanel: () => null }));

import OverflowMenu, { WorkspaceControls } from '../OverflowMenu';
import { warmFoldedRegionMenu } from './warmFoldedRegionMenu';

const onClose = vi.fn();

function InteractiveOverflowMenu() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        More actions
      </button>
      <OverflowMenu
        isOpen={open}
        connStatus="connected"
        userInitials="ST"
        onClose={() => setOpen(false)}
        onOpenConnections={vi.fn()}
        onOpenHelp={vi.fn()}
        onOpenProfile={vi.fn()}
      />
    </>
  );
}

function renderMenu() {
  return render(
    <OverflowMenu
      isOpen
      connStatus="connected"
      userInitials="ST"
      onClose={onClose}
      onOpenConnections={vi.fn()}
      onOpenHelp={vi.fn()}
      onOpenProfile={vi.fn()}
    />,
  );
}

beforeAll(warmFoldedRegionMenu, 90_000);
describe('OverflowMenu region section (#917)', () => {
  beforeEach(() => {
    Object.assign(harness.regions.main, {
      visible: true,
      size: 0,
      panes: [],
      occupant: null,
    });
    Object.assign(harness.regions.left, {
      visible: false,
      size: 400,
      panes: [],
      occupant: null,
    });
    Object.assign(harness.regions.right, {
      visible: false,
      size: 400,
      panes: [],
      occupant: null,
    });
    Object.assign(harness.regions.bottom, {
      visible: true,
      size: 320,
      panes: ['chat'],
      occupant: 'chat',
    });
    harness.setRegion.mockReset();
    harness.placeSurface.mockReset();
    harness.showSurface.mockReset();
    harness.toggleSurface.mockReset();
    harness.bottomOnly = true;
    harness.isMobile = true;
    harness.hasRegionModel = true;
    harness.sessions = { data: [], isError: false };
    harness.showLiveWork.mockReset();
    onClose.mockReset();
  });

  test('Escape closes the offered menu and returns focus to its trigger', async () => {
    const user = userEvent.setup();
    render(<InteractiveOverflowMenu />);
    const trigger = screen.getByRole('button', { name: 'More actions' });
    await user.click(trigger);
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Connections' }),
    );

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('button', { name: 'Connections' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  test.each(['backdrop', 'selection', 'Shift+Tab'] as const)(
    '%s still dismisses the offered menu without trapping focus',
    async (action) => {
      const user = userEvent.setup();
      render(<InteractiveOverflowMenu />);
      const trigger = screen.getByRole('button', { name: 'More actions' });
      await user.click(trigger);

      if (action === 'backdrop') {
        await user.click(
          screen.getByRole('button', { name: 'Close more actions menu' }),
        );
      } else if (action === 'selection') {
        await user.click(screen.getByRole('button', { name: 'Help' }));
      } else {
        await user.tab({ shift: true });
      }

      expect(screen.queryByRole('button', { name: 'Connections' })).toBeNull();
      expect(document.activeElement).toBe(trigger);
    },
  );

  test('a coarse device gets one row per surface, checked to match what is visible', () => {
    renderMenu();

    const group = screen.getByRole('group', { name: 'Regions' });
    // The verb is the only state a sighted user sees; `aria-pressed` is what
    // an assistive technology reads, and it must agree with the model rather
    // than with the word in the label.
    const hideChat = screen.getByRole('button', {
      name: 'Hide Chat from the dock',
    });
    expect(hideChat.getAttribute('aria-pressed')).toBe('true');
    expect(group.contains(hideChat)).toBe(true);
    expect(
      screen.queryByRole('button', { name: 'Show Activity in the dock' }),
    ).toBeNull();
    expect(within(group).getAllByRole('button')).toHaveLength(1);
  });

  test('the region rows follow the menu it already had, never displacing it', () => {
    renderMenu();

    // The existing rows keep their documented order — Connections first,
    // Profile demoted below the tray row, Help after it — because pushing one
    // of them down into a notice band is what archive#3311 was about.
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>(
        '.app-toolbar__overflow-menu button',
      ),
    ).map((button) => button.getAttribute('aria-label') ?? button.textContent);
    expect(rows).toEqual([
      'Connections',
      'Profile',
      'Help',
      'Live work, nothing active',
      'Hide Chat from the dock',
    ]);
  });

  /**
   * With the drawer closed this row is Live work's route: it states the
   * inventory's active count (`activeLiveWorkSessions`) and opens Activity.
   */
  test('Live work names the active sessions and opens Activity', () => {
    harness.sessions = {
      data: [
        {
          threadId: 'running',
          lifecycleState: 'running',
          hasActiveTurn: true,
          controlMode: 'station-owned',
        },
        {
          threadId: 'attached',
          lifecycleState: 'running',
          hasActiveTurn: true,
          controlMode: 'read-only-attached',
        },
        {
          threadId: 'done',
          lifecycleState: 'completed',
          hasActiveTurn: false,
          controlMode: 'station-owned',
        },
      ],
      isError: false,
    };
    renderMenu();

    const row = screen.getByRole('button', { name: 'Live work, 1 active' });
    fireEvent.click(row);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(harness.showLiveWork).toHaveBeenCalledWith('activity');
  });

  test('Live work says when the inventory has not answered', () => {
    harness.sessions = { data: undefined, isError: false };
    const { unmount } = renderMenu();
    expect(
      screen.getByRole('button', { name: 'Live work, not read yet' }),
    ).toBeTruthy();
    unmount();
    harness.sessions = { data: [], isError: true };
    renderMenu();
    expect(
      screen.getByRole('button', { name: 'Live work, unavailable' }),
    ).toBeTruthy();
  });

  test('a fine pointer gets no region rows, because the toolbar still has them', () => {
    harness.bottomOnly = false;
    harness.isMobile = false;
    renderMenu();

    expect(screen.queryByRole('group', { name: 'Regions' })).toBeNull();
    expect(
      document.querySelectorAll('.app-toolbar__overflow-regions button'),
    ).toHaveLength(0);
    // The rest of the menu is untouched.
    expect(screen.getByRole('button', { name: 'Connections' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Profile' })).toBeTruthy();
  });

  test('a coarse device too wide to be mobile gets no region rows either', () => {
    // control-surfaces.css only displays `.app-toolbar__overflow-btn` under the mobile
    // media query, so a landscape tablet never opens this menu. Its region
    // commands stay in the toolbar; putting them here as well would be a
    // second, unreachable copy.
    harness.isMobile = false;
    renderMenu();

    expect(screen.queryByRole('group', { name: 'Regions' })).toBeNull();
    expect(
      document.querySelectorAll('.app-toolbar__overflow-regions button'),
    ).toHaveLength(0);
  });

  test('rendered outside a region model it offers no region rows and does not throw', () => {
    harness.hasRegionModel = false;
    renderMenu();

    expect(
      document.querySelectorAll('.app-toolbar__overflow-regions button'),
    ).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Connections' })).toBeTruthy();
  });

  /** The row issued the model's toggle for `surfaceId`, and nothing else. */
  const expectOnlyToggle = (surfaceId: string) => {
    expect(harness.toggleSurface).toHaveBeenCalledTimes(1);
    expect(harness.toggleSurface).toHaveBeenCalledWith(surfaceId);
    expect(harness.placeSurface).not.toHaveBeenCalled();
    expect(harness.setRegion).not.toHaveBeenCalled();
    expect(harness.showSurface).not.toHaveBeenCalled();
  };

  test('selecting a visible surface issues the model toggle and closes the menu', () => {
    renderMenu();

    fireEvent.click(
      screen.getByRole('button', { name: 'Hide Chat from the dock' }),
    );

    // Hiding the folded region is the model's decision (`toggleSurface` in
    // region-model.ts); the row issues the command.
    expectOnlyToggle('chat');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('selecting an unplaced surface issues the model toggle; the coarse fold rule is the model’s', () => {
    Object.assign(harness.regions.bottom, {
      panes: [],
      occupant: null,
      visible: false,
    });
    renderMenu();

    fireEvent.click(
      screen.getByRole('button', { name: 'Show Chat in the dock' }),
    );

    // Placing it in its default region and closing every other region — a
    // coarse device shows exactly one dock surface at a time — is the model's
    // (`toggleSurface` → `showSurface` → `showSurfaceAlone`, region-model.ts).
    // The row issues that one command and places nothing itself (#1420).
    expectOnlyToggle('chat');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('a hidden surface reads as unchecked and its row issues the same toggle', () => {
    harness.regions.bottom.visible = false;
    renderMenu();

    const showChat = screen.getByRole('button', {
      name: 'Show Chat in the dock',
    });
    expect(showChat.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(showChat);
    expectOnlyToggle('chat');
  });

  /**
   * #1523: a surface occupying `main` is neither shown nor hidden by a dock
   * toggle, so its row says what the toggle does — return it to the dock — and
   * claims no pressed state. `Show Activity` here would reveal it where it
   * already is, and the tap would read as nothing happening.
   */
  test('a retired Activity placement cannot advertise a Move row', () => {
    Object.assign(harness.regions.main, {
      panes: ['activity'],
      occupant: 'activity',
    });
    renderMenu();
    expect(
      screen.queryByRole('button', { name: 'Move Activity to the dock' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Show Activity in the dock' }),
    ).toBeNull();
    expect(harness.toggleSurface).not.toHaveBeenCalled();
  });
});

test('account preview separates navigation from workspace commands and recovers Chat', () => {
  harness.preview = true;
  try {
    harness.regions.bottom.panes = [];
    harness.regions.bottom.occupant = null;
    renderMenu();
    for (const label of ['Connections', 'Live work', 'Show Chat in the dock'])
      expect(screen.queryByText(label)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Usage & insights' }));
    expect(harness.navigate).toHaveBeenCalledWith('/profile?section=usage');
    fireEvent.click(
      screen.getByRole('button', { name: 'Access & permissions' }),
    );
    expect(harness.navigate).toHaveBeenCalledWith('/profile?section=access');
    render(<WorkspaceControls />);
    expect(screen.queryByRole('button', { name: 'Dock' })).toBeNull();
    onClose.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Panels' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Show Chat in the dock' }),
    );
    expect(onClose).toHaveBeenCalledOnce();
    expect(harness.toggleSurface).toHaveBeenCalledWith('chat');
  } finally {
    harness.preview = false;
  }
});
