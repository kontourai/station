/**
 * @vitest-environment jsdom
 *
 * #928 step 3b: the region model is the authority for chat placement and
 * visibility; navigation is an outbound mirror plus an inbound seed. While
 * the two agree, an end-to-end "click the control, the dock collapses" test
 * passes whether the chrome reads the model or navigation — it cannot tell
 * them apart.
 *
 * The discriminating case is a DIVERGENCE: write region state directly, leave
 * navigation alone, and assert the chrome follows the region model — for open
 * state and for placement alike.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { type ReactNode, useEffect } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  settings: {
    chatDockHeight: 320,
    chatDockWidth: 400,
    dockSlotPlacement: 'bottom' as const,
    regionArrangement: undefined as unknown,
  },
  isDockOpen: true,
  dockMode: 'bottom' as 'left' | 'bottom' | 'right',
  setDeviceSetting: vi.fn(),
  setDockState: vi.fn(),
  collapseMaximizedDock: vi.fn(),
}));

// This fragment has no active connection; scoped Project reads stay disabled.
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => undefined,
}));

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({
    isDockOpen: harness.isDockOpen,
    // Navigation's flag is pinned FALSE for the whole file: any shell that
    // renders maximized below did so from its region, never from here.
    isDockMaximized: false,
    dockMode: harness.dockMode,
    pathname: '/',
    setDockState: harness.setDockState,
    setDockMode: vi.fn(),
    collapseMaximizedDock: harness.collapseMaximizedDock,
  }),
  NavigationProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../hooks/useKeyboardShortcut', () => ({
  useKeyboardShortcut: () => {},
}));
vi.mock('../contexts/DeviceSettingsContext', () => ({
  useDeviceSettings: () => harness.settings,
  useDeviceSettingsActions: () => ({
    setDeviceSetting: harness.setDeviceSetting,
  }),
}));
// `useDockShellChrome` reads the canonical Project list for Chat's stale
// project-binding cleanup. This region-model suite does not exercise request
// authority, so supply the same empty host scope the app shell owns before a
// connection is selected.
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => undefined,
}));

const { RegionModelProvider, useRegionModel } = await import(
  '../contexts/RegionModelContext'
);
const { useDockShellChrome } = await import('../hooks/useDockShellChrome');
const { dockSnapPixels } = await import('../components/chat-dock/dockSnap');

describe('useDockShellChrome reads its open state from the region model', () => {
  beforeEach(() => {
    harness.isDockOpen = true;
    harness.dockMode = 'bottom';
    harness.settings.chatDockWidth = 400;
    harness.settings.regionArrangement = undefined;
    harness.setDeviceSetting.mockReset();
    harness.setDockState.mockReset();
    harness.collapseMaximizedDock.mockReset();
  });

  // #928 slice iii / #1385: maximize is the region's attribute.
  describe('maximize is read from and written to the shell’s region', () => {
    function mount(regionId?: 'left' | 'right' | 'bottom') {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>
          <RegionModelProvider>{children}</RegionModelProvider>
        </QueryClientProvider>
      );
      return renderHook(
        () => ({
          chrome: useDockShellChrome({
            publishesDockSlotClearance: false,
            registersDockShortcuts: false,
            regionId,
          }),
          model: useRegionModel(),
        }),
        { wrapper },
      );
    }

    test('a Chat shell renders its region’s maximize while navigation’s flag says false', () => {
      const { result } = mount('bottom');
      expect(result.current.chrome.isDockMaximized).toBe(false);

      act(() => result.current.model.setRegion('bottom', { maximized: true }));

      // The mock's `isDockMaximized` is still false; only the region changed.
      expect(result.current.model.regions.bottom.maximized).toBe(true);
      expect(result.current.chrome.isDockMaximized).toBe(true);
    });

    test('an Agents shell maximizes its own region and never reaches navigation’s setter', () => {
      const { result } = mount('right');
      act(() => result.current.model.placeSurface('workspace-agents', 'right'));
      expect(result.current.chrome.canMaximize).toBe(true);

      act(() => result.current.chrome.applyDockSnap('full'));

      expect(result.current.model.regions.right.maximized).toBe(true);
      expect(result.current.chrome.isDockMaximized).toBe(true);
      expect(result.current.model.regions.bottom.maximized).toBe(false);
      // Chat's mirror only: no `maximize` param, no `lastDockMaximized`.
      expect(harness.setDockState).not.toHaveBeenCalled();

      act(() => result.current.chrome.restoreDockToDocked());
      expect(result.current.model.regions.right.maximized).toBe(false);
      expect(result.current.chrome.isDockMaximized).toBe(false);
      // `collapseMaximizedDock` is Chat's memory-preserving seam.
      expect(harness.collapseMaximizedDock).not.toHaveBeenCalled();
    });

    // A caller at a navigation seam this hook cannot see (an inbox row that
    // reveals Activity) restores explicitly, and must find the dock at the
    // size it left: the height it was dragged to and the level it rested on.
    test('an explicit restore returns the region to the height and level it was maximized from', () => {
      const { result } = mount('right');
      act(() => result.current.model.placeSurface('workspace-agents', 'right'));
      act(() => result.current.chrome.applyDockSnap('tall'));
      const tallHeight = result.current.chrome.dockHeight;

      act(() => result.current.chrome.applyDockSnap('full'));
      act(() => result.current.chrome.restoreDockToDocked());

      expect(result.current.chrome.dockSnap).toBe('tall');
      expect(result.current.chrome.dockHeight).toBe(tallHeight);
      expect(result.current.model.regions.right.maximized).toBe(false);
    });

    test('a shell that does not register dock.maximize does not own the chord', () => {
      const { result } = mount('right');
      expect(result.current.chrome.ownsMaximizeShortcut).toBe(false);
    });
  });

  // #928 D, closes #1380: a persisted region size renders. The record says
  // 517 and the legacy key says 400; the shell for that region must show 517.
  test('an Agents shell seeds its width from the persisted region size, not the legacy chatDockWidth', () => {
    harness.settings.regionArrangement = {
      version: 1,
      regions: {
        main: {
          visible: true,
          size: 0,
          occupant: { kind: 'surface', id: 'home' },
        },
        left: { visible: false, size: 400, occupant: null },
        right: {
          visible: true,
          size: 517,
          occupant: { kind: 'surface', id: 'workspace-agents' },
        },
        bottom: {
          visible: false,
          size: 320,
          occupant: { kind: 'surface', id: 'chat' },
        },
      },
    };
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <RegionModelProvider>{children}</RegionModelProvider>
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        chrome: useDockShellChrome({
          publishesDockSlotClearance: false,
          registersDockShortcuts: false,
          regionId: 'right',
        }),
        model: useRegionModel(),
      }),
      { wrapper },
    );
    expect(result.current.model.regions.right.size).toBe(517);
    expect(result.current.chrome.dockWidth).toBe(517);
    // Reading the record never wrote the legacy key.
    expect(harness.setDeviceSetting).not.toHaveBeenCalledWith(
      'chatDockWidth',
      expect.anything(),
    );
  });

  test('without a region model the shell still seeds from the legacy keys', () => {
    harness.settings.chatDockWidth = 444;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () =>
        useDockShellChrome({
          publishesDockSlotClearance: false,
          registersDockShortcuts: false,
        }),
      { wrapper },
    );
    expect(result.current.dockWidth).toBe(444);
    expect(result.current.dockHeight).toBe(320);
  });

  test('follows the region model when it diverges from navigation', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <RegionModelProvider>{children}</RegionModelProvider>
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        chrome: useDockShellChrome({
          publishesDockSlotClearance: false,
          registersDockShortcuts: false,
        }),
        model: useRegionModel(),
      }),
      { wrapper },
    );

    // Navigation says open, and the seeded model agrees.
    expect(harness.isDockOpen).toBe(true);
    expect(result.current.chrome.isDockOpen).toBe(true);

    // Diverge: hide the region WITHOUT touching navigation.
    act(() => {
      result.current.model.setRegion('bottom', { visible: false });
    });

    expect(harness.isDockOpen).toBe(true);
    expect(result.current.chrome.isDockOpen).toBe(false);
  });

  test('an inbound navigation update preserves a second occupied region', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <RegionModelProvider>{children}</RegionModelProvider>
      </QueryClientProvider>
    );
    const { result, rerender } = renderHook(() => useRegionModel(), {
      wrapper,
    });

    act(() =>
      result.current.setRegion('right', {
        panes: ['fixture'],
        occupant: 'fixture',
        visible: true,
      }),
    );
    harness.isDockOpen = false;
    rerender();

    expect(result.current.regions.right.occupant).toBe('fixture');
    expect(result.current.regions.right.visible).toBe(true);
    expect(result.current.regions.bottom.visible).toBe(false);
  });

  test('an inbound dockMode naming Agents does not evict it or move Chat over it', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <RegionModelProvider>{children}</RegionModelProvider>
      </QueryClientProvider>
    );
    const { result, rerender } = renderHook(() => useRegionModel(), {
      wrapper,
    });
    act(() => result.current.placeSurface('workspace-agents', 'right'));
    harness.dockMode = 'right';
    rerender();

    expect(result.current.regions.right.occupant).toBe('workspace-agents');
    expect(result.current.regions.bottom.occupant).toBe('chat');
  });

  // Step 3b makes the region model authoritative; navigation is its durable
  // mirror, so a disagreement is resolved by the model's occupant.
  test('keeps the model as the placement authority when the two disagree', () => {
    harness.dockMode = 'right';
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <RegionModelProvider>{children}</RegionModelProvider>
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        chrome: useDockShellChrome({
          publishesDockSlotClearance: false,
          registersDockShortcuts: false,
        }),
        model: useRegionModel(),
      }),
      { wrapper },
    );

    // Seeding uses navigation's resolved placement, so the old device versus
    // navigation split from before #1265 no longer exists. A later model write
    // is authoritative and chrome follows it before the mirror runs.
    expect(result.current.model.regions.right.occupant).toBe('chat');
    act(() => result.current.model.placeSurface('chat', 'left'));
    expect(result.current.chrome.dockMode).toBe('left');
    // Open state still comes from the region that holds chat, not from
    // `regions[dockMode]` — 'right' is unoccupied and seeds `visible: false`.
    expect(result.current.chrome.isDockOpen).toBe(true);
  });

  // The settings-panel choice, drag-to-edge and the "Open chats" route all
  // arrive here with a mode; the model must receive THAT mode, not a fixed
  // one. No DOM path exercises this argument, so it is pinned at the hook.
  test('commitDockPlacement places chat in the region it was given', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <RegionModelProvider>{children}</RegionModelProvider>
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        chrome: useDockShellChrome({
          publishesDockSlotClearance: false,
          registersDockShortcuts: false,
        }),
        model: useRegionModel(),
      }),
      { wrapper },
    );
    expect(result.current.model.regions.bottom.occupant).toBe('chat');

    act(() => {
      result.current.chrome.commitDockPlacement('right');
    });

    expect(result.current.model.regions.right.occupant).toBe('chat');
    expect(result.current.model.regions.bottom.occupant).toBeNull();
    expect(result.current.chrome.dockMode).toBe('right');
  });

  test('an explicit regionId reads that region even when chat is elsewhere', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <RegionModelProvider>{children}</RegionModelProvider>
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        chrome: useDockShellChrome({
          publishesDockSlotClearance: false,
          registersDockShortcuts: false,
          regionId: 'right',
        }),
        model: useRegionModel(),
      }),
      { wrapper },
    );
    act(() => result.current.model.setRegion('right', { visible: true }));
    expect(result.current.model.regions.bottom.occupant).toBe('chat');
    expect(result.current.chrome.dockMode).toBe('right');
    expect(result.current.chrome.isDockOpen).toBe(true);
  });

  // A shell places ITS occupant; a fixture surface's drag-to-edge must move
  // the fixture and leave chat where it is.
  test('a non-chat shell places its own occupant', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <RegionModelProvider>{children}</RegionModelProvider>
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        chrome: useDockShellChrome({
          publishesDockSlotClearance: false,
          registersDockShortcuts: false,
          regionId: 'right',
        }),
        model: useRegionModel(),
      }),
      { wrapper },
    );
    act(() =>
      result.current.model.setRegion('right', {
        panes: ['fixture'],
        occupant: 'fixture',
        visible: true,
      }),
    );
    act(() => result.current.chrome.commitDockPlacement('left'));
    expect(result.current.model.regions.left.occupant).toBe('fixture');
    expect(result.current.model.regions.right.occupant).toBeNull();
    expect(result.current.model.regions.bottom.occupant).toBe('chat');
  });

  test('a desktop side shell persists its drag as its own width', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <RegionModelProvider>{children}</RegionModelProvider>
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        chrome: useDockShellChrome({
          publishesDockSlotClearance: false,
          registersDockShortcuts: false,
          regionId: 'right',
        }),
        model: useRegionModel(),
      }),
      { wrapper },
    );
    act(() => result.current.model.placeSurface('chat', 'right'));
    expect(result.current.chrome.effectiveDockSlotPlacement).toBe('right');
    act(() => {
      result.current.chrome.setIsDragging(true);
      result.current.chrome.setDockWidth(410);
    });
    act(() => result.current.chrome.setIsDragging(false));
    expect(result.current.model.regions.right.size).toBe(410);
    expect(result.current.model.regions.left.size).toBe(400);
    expect(result.current.model.regions.bottom.size).toBe(320);
  });

  test('dragging an Agents region never mirrors its width into Chat settings', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <RegionModelProvider>{children}</RegionModelProvider>
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        chrome: useDockShellChrome({
          publishesDockSlotClearance: false,
          registersDockShortcuts: false,
          regionId: 'right',
        }),
        model: useRegionModel(),
      }),
      { wrapper },
    );
    act(() => result.current.model.placeSurface('workspace-agents', 'right'));
    harness.setDeviceSetting.mockClear();
    act(() => {
      result.current.chrome.setIsDragging(true);
      result.current.chrome.setDockWidth(517);
    });
    act(() => result.current.chrome.setIsDragging(false));

    expect(result.current.model.regions.right.size).toBe(517);
    expect(harness.setDeviceSetting).not.toHaveBeenCalledWith(
      'chatDockWidth',
      517,
    );
  });

  test("Agents collapse and expand never rewrite Chat's persisted snap", () => {
    localStorage.setItem('station.chatDock.snap', 'half');
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <RegionModelProvider>{children}</RegionModelProvider>
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        chrome: useDockShellChrome({
          publishesDockSlotClearance: true,
          registersDockShortcuts: false,
          regionId: 'right',
        }),
        model: useRegionModel(),
      }),
      { wrapper },
    );
    act(() => result.current.model.placeSurface('workspace-agents', 'right'));
    // #928 slice iii: any dock occupant may maximize its own region.
    expect(result.current.chrome.canMaximize).toBe(true);

    act(() => result.current.chrome.applyDockSnap('collapsed'));
    expect(result.current.chrome.dockSnap).toBe('collapsed');
    expect(localStorage.getItem('station.chatDock.snap')).toBe('half');
    act(() => result.current.chrome.applyDockSnap('half'));
    expect(localStorage.getItem('station.chatDock.snap')).toBe('half');
  });

  test("an Agents shell mounts from the default snap, not Chat's persisted one", () => {
    localStorage.setItem('station.chatDock.snap', 'collapsed');
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    // The shell mounts only once Agents holds the region, as RegionShells
    // renders a shell per occupied region.
    function AgentsInRight({ children }: { children: ReactNode }) {
      const model = useRegionModel();
      useEffect(() => {
        if (model.regions.right.occupant !== 'workspace-agents')
          model.placeSurface('workspace-agents', 'right');
      }, [model]);
      return model.regions.right.occupant === 'workspace-agents'
        ? children
        : null;
    }
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <RegionModelProvider>
          <AgentsInRight>{children}</AgentsInRight>
        </RegionModelProvider>
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () =>
        useDockShellChrome({
          publishesDockSlotClearance: true,
          registersDockShortcuts: false,
          regionId: 'right',
        }),
      { wrapper },
    );
    expect(result.current.canMaximize).toBe(true);
    expect(result.current.dockSnap).toBe('half');
    expect(localStorage.getItem('station.chatDock.snap')).toBe('collapsed');
  });

  test('a Chat shell folded to bottom persists no drag size: the height belongs to neither region', () => {
    // ≤768px folds every placement to bottom (useIsMobile.ts
    // `availablePlacements`); the dragged value is a height, so it must not
    // land in Agents's bottom region nor in Chat's side region, whose
    // `size` is a width that mirrors to `chatDockWidth`.
    const innerWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 390,
    });
    try {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>
          <RegionModelProvider>{children}</RegionModelProvider>
        </QueryClientProvider>
      );
      const { result } = renderHook(
        () => ({
          chrome: useDockShellChrome({
            publishesDockSlotClearance: false,
            registersDockShortcuts: false,
            regionId: 'right',
          }),
          model: useRegionModel(),
        }),
        { wrapper },
      );
      // Chat to `right`, Agents to the vacated `bottom` — two moves, since
      // a placement into an occupied dock region joins it rather than
      // swapping (#2046 2a).
      act(() => result.current.model.placeSurface('chat', 'right'));
      act(() =>
        result.current.model.placeSurface('workspace-agents', 'bottom'),
      );
      expect(result.current.model.regions.bottom.occupant).toBe(
        'workspace-agents',
      );
      expect(result.current.model.regions.right.occupant).toBe('chat');
      expect(result.current.chrome.effectiveDockSlotPlacement).toBe('bottom');
      const rightWidthBefore = result.current.model.regions.right.size;
      expect(rightWidthBefore).not.toBe(410);
      act(() => {
        result.current.chrome.setIsDragging(true);
        result.current.chrome.setDockHeight(410);
      });
      act(() => result.current.chrome.setIsDragging(false));
      expect(result.current.model.regions.bottom.size).toBe(320);
      expect(result.current.model.regions.right.size).toBe(rightWidthBefore);
    } finally {
      if (innerWidth) Object.defineProperty(window, 'innerWidth', innerWidth);
    }
  });
});

/**
 * #2155 D3: `setRegionOpen` is the ONE derivation the region bar's chevron
 * and the toolbar's toggle both press. What it decides is the snap a show
 * reopens at, and that decision has two conjuncts — the shell's own
 * `dockSnap`, and whether the region has an occupant to maximize.
 *
 * #2155 review M5 is why this file carries it. `RegionChromeBar.test.tsx`
 * used to pin the Half/Full choice through the chevron; retargeting that test
 * onto `setRegionOpen` left the choice itself measured nowhere, because
 * `RegionShellParity`'s end-to-end sequence always HIDES first, which writes
 * `dockSnap: 'collapsed'` — so its every show takes the Half arm and
 * collapsing this expression to a bare `'half'` passed the whole suite.
 * Reaching `dockSnap: 'full'` at a show needs a hide that did NOT go through
 * the snap (a model-level write, a cross-tab sync) or Chat's persisted key on
 * a fresh mount, which is what these three build.
 */
describe('setRegionOpen reopens at the shell’s own snap (#2155 D3)', () => {
  const SNAP_KEY = 'station.chatDock.snap';

  function mountShell(regionId: 'left' | 'right' | 'bottom') {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <RegionModelProvider>{children}</RegionModelProvider>
      </QueryClientProvider>
    );
    return renderHook(
      () => ({
        chrome: useDockShellChrome({
          publishesDockSlotClearance: false,
          registersDockShortcuts: false,
          regionId,
        }),
        model: useRegionModel(),
      }),
      { wrapper },
    );
  }

  beforeEach(() => {
    window.localStorage.removeItem(SNAP_KEY);
  });

  /**
   * archive#795: Chat's region seeds its snap from the persisted key, so a
   * region collapsed at full height comes back full. The hide here is a model
   * write rather than a collapse, which is exactly the state a cross-tab
   * arrangement sync produces: hidden, with the shell still holding `full`.
   */
  test('a Chat shell holding Full reopens Full', () => {
    window.localStorage.setItem(SNAP_KEY, 'full');
    const { result } = mountShell('bottom');
    expect(result.current.chrome.dockSnap).toBe('full');

    act(() => result.current.model.setRegion('bottom', { visible: false }));
    act(() => result.current.chrome.setRegionOpen(true));

    expect(result.current.model.regions.bottom).toMatchObject({
      visible: true,
      maximized: true,
    });
  });

  /**
   * #1385, the converse and the reason the snap is the SHELL's: Chat's
   * persisted key says Full, and the Agents shell reopens Half — it keeps
   * its own snap in memory and never reads that key. Its own Full, reached
   * through its own maximize, does reopen Full.
   */
  test('an Agents shell ignores Chat’s persisted Full, and honours its own', () => {
    window.localStorage.setItem(SNAP_KEY, 'full');
    const { result } = mountShell('right');
    act(() => result.current.model.placeSurface('workspace-agents', 'right'));
    expect(result.current.chrome.dockSnap).toBe('half');

    act(() => result.current.model.setRegion('right', { visible: false }));
    act(() => result.current.chrome.setRegionOpen(true));
    expect(result.current.model.regions.right).toMatchObject({
      visible: true,
      maximized: false,
    });

    act(() => result.current.chrome.applyDockSnap('full'));
    expect(result.current.model.regions.right.maximized).toBe(true);
    act(() => result.current.model.setRegion('right', { visible: false }));
    act(() => result.current.chrome.setRegionOpen(true));
    expect(result.current.model.regions.right).toMatchObject({
      visible: true,
      maximized: true,
    });
  });

  /**
   * The second conjunct. An EMPTY region has nothing to maximize
   * (`canMaximize` reads its occupant), so a shell holding Full reopens it
   * Half — otherwise showing an empty region would hand the whole workspace
   * to a chooser. `left` is empty in the default arrangement; the Full comes
   * from Chat's persisted key, which an empty region's shell seeds from only
   * because it holds no surface of its own.
   */
  test('an EMPTY region reopens Half even from a Full snap', () => {
    window.localStorage.setItem(SNAP_KEY, 'full');
    const { result } = mountShell('left');
    expect(result.current.model.regions.left.panes).toEqual([]);
    expect(result.current.chrome.canMaximize).toBe(false);

    act(() => result.current.chrome.setRegionOpen(true));

    expect(result.current.model.regions.left).toMatchObject({
      visible: true,
      maximized: false,
    });
  });

  test('a hide collapses, clearing the maximize whatever the snap was', () => {
    const { result } = mountShell('bottom');
    act(() => result.current.chrome.applyDockSnap('full'));
    expect(result.current.model.regions.bottom.maximized).toBe(true);

    act(() => result.current.chrome.setRegionOpen(false));

    expect(result.current.model.regions.bottom).toMatchObject({
      visible: false,
      maximized: false,
    });
    expect(result.current.chrome.dockSnap).toBe('collapsed');
  });
});

/**
 * #4399: on a phone, Chat actions › Full screen is `applyDockSnap('full')`,
 * and the drawer's Agents row opens the page AT `/` — no pathname change,
 * so the restore is the region model's (`restoreMaximizedDocks`), which
 * clears `maximized` and nothing else. The publishing shell must not then
 * re-derive Full from its own snap and keep the page covered.
 */
describe('a page open at / shows the page past a full-screen phone dock (#4399)', () => {
  const SNAP_KEY = 'station.chatDock.snap';

  function stubPhone() {
    const innerWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 412,
    });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
    return () => {
      vi.unstubAllGlobals();
      if (innerWidth) Object.defineProperty(window, 'innerWidth', innerWidth);
    };
  }

  beforeEach(() => {
    window.localStorage.removeItem(SNAP_KEY);
  });

  // The dock comes back to the level it was maximized from. For Tall that
  // matters twice: the mobile snap-sync re-derives the height from the snap,
  // so a snap reconciled to Half would shrink a dock the person set to Tall.
  test.each(['half', 'tall'] as const)(
    'the drawer’s Agents row returns a full-screen Chat to %s, the level it was maximized from',
    (level) => {
      const restore = stubPhone();
      try {
        const client = new QueryClient({
          defaultOptions: { queries: { retry: false } },
        });
        const wrapper = ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>
            <RegionModelProvider>{children}</RegionModelProvider>
          </QueryClientProvider>
        );
        const { result } = renderHook(
          () => ({
            chrome: useDockShellChrome({
              publishesDockSlotClearance: true,
              registersDockShortcuts: false,
              regionId: 'bottom',
            }),
            model: useRegionModel(),
          }),
          { wrapper },
        );
        expect(result.current.chrome.isMobile).toBe(true);
        const metrics = {
          viewportHeight: result.current.chrome.visualViewport.height,
          toolbarHeight: result.current.chrome.toolbarHeight,
          collapsedHeight: result.current.chrome.collapsedHeight,
          phone: result.current.chrome.isMobile,
        };

        act(() => result.current.chrome.applyDockSnap(level));
        act(() => result.current.chrome.applyDockSnap('full'));
        expect(result.current.model.regions.bottom.maximized).toBe(true);
        expect(result.current.chrome.dockHeight).toBe(
          dockSnapPixels('full', metrics),
        );

        act(() => {
          result.current.model.openSurfaceInRegion('home', {
            region: 'main',
          });
        });

        expect(result.current.model.regions.main.occupant).toBe('home');
        expect(result.current.model.regions.bottom.maximized).toBe(false);
        expect(result.current.chrome.dockSnap).toBe(level);
        expect(result.current.chrome.dockHeight).toBe(
          dockSnapPixels(level, metrics),
        );
        expect(window.localStorage.getItem(SNAP_KEY)).toBe(level);
      } finally {
        restore();
      }
    },
  );
});

/**
 * #4392: a dock opened in a short desktop-classified window (a phone held
 * sideways under a fine pointer) carries the desktop clamp
 * (`innerHeight - 150`); turning the device to portrait crosses into the
 * phone breakpoint, and the open dock must re-derive its height from its
 * snap against the NEW viewport instead of keeping the landscape pixels.
 */
describe('an open dock re-derives its snap height when the viewport turns (#4392)', () => {
  test.each(['bottom', 'right'] as const)(
    'a Chat dock in %s: the landscape desktop clamp becomes Half of the portrait phone viewport',
    async (region) => {
      const saved = {
        innerWidth: Object.getOwnPropertyDescriptor(window, 'innerWidth'),
        innerHeight: Object.getOwnPropertyDescriptor(window, 'innerHeight'),
      };
      const listeners = new Set<(event: MediaQueryListEvent) => void>();
      let phone = false;
      const resize = (width: number, height: number) => {
        Object.defineProperty(window, 'innerWidth', {
          configurable: true,
          value: width,
        });
        Object.defineProperty(window, 'innerHeight', {
          configurable: true,
          value: height,
        });
      };
      resize(915, 412);
      vi.stubGlobal('matchMedia', (query: string) => ({
        get matches() {
          return phone;
        },
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: (
          _type: string,
          listener: (event: MediaQueryListEvent) => void,
        ) => listeners.add(listener),
        removeEventListener: (
          _type: string,
          listener: (event: MediaQueryListEvent) => void,
        ) => listeners.delete(listener),
        dispatchEvent: () => false,
      }));
      try {
        const client = new QueryClient({
          defaultOptions: { queries: { retry: false } },
        });
        const wrapper = ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>
            <RegionModelProvider>{children}</RegionModelProvider>
          </QueryClientProvider>
        );
        const { result } = renderHook(
          () => ({
            chrome: useDockShellChrome({
              publishesDockSlotClearance: true,
              registersDockShortcuts: false,
              regionId: region,
            }),
            model: useRegionModel(),
          }),
          { wrapper },
        );
        if (region !== 'bottom')
          act(() => result.current.model.placeSurface('chat', region));
        expect(result.current.model.regions[region].occupant).toBe('chat');
        expect(result.current.chrome.isMobile).toBe(false);
        expect(result.current.chrome.isDockOpen).toBe(true);
        expect(result.current.chrome.dockHeight).toBe(412 - 150);

        await act(async () => {
          resize(430, 932);
          phone = true;
          window.dispatchEvent(new Event('resize'));
          for (const listener of [...listeners])
            listener({ matches: true } as MediaQueryListEvent);
          await new Promise((resolve) => requestAnimationFrame(resolve));
        });

        expect(result.current.chrome.isMobile).toBe(true);
        expect(result.current.chrome.visualViewport.height).toBe(932);
        expect(result.current.chrome.dockHeight).toBe(
          dockSnapPixels(result.current.chrome.dockSnap, {
            viewportHeight: 932,
            toolbarHeight: result.current.chrome.toolbarHeight,
            collapsedHeight: result.current.chrome.collapsedHeight,
          }),
        );
        expect(result.current.chrome.dockHeight).toBeGreaterThan(262);
      } finally {
        vi.unstubAllGlobals();
        if (saved.innerWidth)
          Object.defineProperty(window, 'innerWidth', saved.innerWidth);
        if (saved.innerHeight)
          Object.defineProperty(window, 'innerHeight', saved.innerHeight);
      }
    },
  );
});

/**
 * The side region's width resize is `ResizeEdge`'s: a drag, a key press and a
 * double-click all end in `sidePanelResize.onCommit`, which must write the
 * region's size (the persistence the old drag hook did on release), and a
 * drag's release must write it once.
 */
describe('a side shell persists its resized width into its region', () => {
  function mountSide(regionId: 'left' | 'right') {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <RegionModelProvider>{children}</RegionModelProvider>
      </QueryClientProvider>
    );
    return renderHook(
      () => ({
        chrome: useDockShellChrome({
          publishesDockSlotClearance: false,
          registersDockShortcuts: false,
          regionId,
        }),
        model: useRegionModel(),
      }),
      { wrapper },
    );
  }

  beforeEach(() => {
    harness.dockMode = 'right';
    harness.settings.regionArrangement = undefined;
    Object.defineProperty(window, 'innerWidth', {
      value: 1600,
      configurable: true,
    });
  });

  test('a committed width (key press or double-click) is the region’s saved size', () => {
    const { result } = mountSide('right');
    act(() => result.current.model.placeSurface('workspace-agents', 'right'));

    act(() => result.current.chrome.sidePanelResize.onCommit(520));

    expect(result.current.chrome.dockWidth).toBe(520);
    expect(result.current.model.regions.right.size).toBe(520);
  });

  test('a drag shows the live width and saves it once, at release', () => {
    const { result } = mountSide('right');
    act(() => result.current.model.placeSurface('workspace-agents', 'right'));
    const before = result.current.model.regions.right.size;

    act(() => result.current.chrome.sidePanelResize.onDragStateChange(true));
    act(() => result.current.chrome.sidePanelResize.onResize(610));
    expect(result.current.chrome.dockWidth).toBe(610);
    expect(result.current.model.regions.right.size).toBe(before);

    act(() => result.current.chrome.sidePanelResize.onCommit(610));
    act(() => result.current.chrome.sidePanelResize.onDragStateChange(false));
    expect(result.current.model.regions.right.size).toBe(610);
  });

  test('the bounds and default are the dock’s own, and the pointer is the width from the shell’s edge', () => {
    const right = mountSide('right').result.current.chrome.sidePanelResize;
    expect(right.min).toBe(280);
    expect(right.max()).toBe(1600 * 0.6);
    expect(right.defaultSize).toBe(400);
    expect(right.pointerToSize(1200)).toBe(400);
  });
});
