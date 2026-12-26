import { DEVICE_SETTINGS_REGISTRY } from '@kontourai/station-contracts/device-settings';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  MAX_SIDE_DOCK_WIDTH_FRACTION,
  MIN_SIDE_DOCK_WIDTH,
  useChatWorkspacePreview,
} from '../app-shell/chat-workspace-preview';
import {
  CHAT_WORKSPACE_DOCK_MIN_HEIGHT,
  DEFAULT_DOCK_SNAP,
  DOCK_COLLAPSED_HEIGHT,
  DOCK_MIN_HEIGHT,
  type DockSnap,
  dockSnapPixels,
  readDockSnap,
  type SnapMetrics,
  shouldCollapseDockOnMobileNavigation,
  shouldRestoreDockOnNavigation,
  snapAfterNavigationRestore,
  writeDockSnap,
} from '../components/chat-dock/dockSnap';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../contexts/DeviceSettingsContext';
import { useNavigation } from '../contexts/NavigationContext';
import { useProjects } from '../contexts/ProjectsContext';
import { useRegionModelOptional } from '../contexts/RegionModelContext';
import { readToolbarHeight } from '../lib/toolbarGeometry';
import {
  chatRegion,
  regionHoldsChat,
  regionLabel,
  resolveRegionSurface,
} from '../regions/region-model';
import { registerRegionVisibilityApplier } from '../regions/region-visibility-appliers';
import type { DockMode } from '../types';
import {
  type DockSlotGeometry,
  deriveDockSlotGeometry,
} from './dock-slot-geometry';
import { useChatDockVerticalDrag } from './useChatDockVerticalDrag';
import { useCoarsePointer } from './useCoarsePointer';
import { useDragResize } from './useDragResize';
import { useDockSlotPlacement, useIsMobile } from './useIsMobile';
import { useKeyboardShortcut } from './useKeyboardShortcut';
import { useMobileVisualViewport } from './useMobileVisualViewport';

const MAX_DOCK_HEIGHT_OFFSET = 150;
const DEFAULT_DEVICE_DOCK_HEIGHT = DEVICE_SETTINGS_REGISTRY.find(
  (setting) => setting.key === 'chatDockHeight',
)?.defaultValue;
const DEFAULT_DOCK_WIDTH = DEVICE_SETTINGS_REGISTRY.find(
  (setting) => setting.key === 'chatDockWidth',
)?.defaultValue as number;
const DOCK_WHEN = { not: 'composerFocused' } as const;

function clampDockHeight(value: number): number {
  return Math.max(
    DOCK_MIN_HEIGHT,
    Math.min(value, window.innerHeight - MAX_DOCK_HEIGHT_OFFSET),
  );
}

function clampDockWidth(value: number): number {
  return Math.max(
    MIN_SIDE_DOCK_WIDTH,
    Math.min(value, window.innerWidth * MAX_SIDE_DOCK_WIDTH_FRACTION),
  );
}

/** One pane of the shell's region, as the chrome reports it to a renderer. */
export interface DockShellRegionPane {
  id: string;
  /** The surface's registered title. */
  title: string;
  /** Whether this is the pane the region shows. */
  selected: boolean;
}

/**
 * The side panel's width resize, in the shape `ResizeEdge` takes. The live
 * width is `onResize`; `onCommit` is the one call that persists it, whether a
 * drag, a key press or a double-click made it.
 */
export interface DockSidePanelResize {
  min: number;
  max: () => number;
  defaultSize: number;
  /** The pointer's position is the width (the panel is pinned to a viewport edge). */
  pointerToSize: (
    clientX: number,
    bounds?: Pick<DOMRect, 'left' | 'right'>,
  ) => number;
  onResize: (px: number) => void;
  onCommit: (px: number) => void;
  /** Expands a collapsed dock the instant a drag begins. */
  onDragStart: () => void;
  onDragStateChange: (dragging: boolean) => void;
}

export interface DockShellChrome {
  isDockOpen: boolean;
  isDockMaximized: boolean;
  dockMode: DockMode;
  dockHeight: number;
  previewDefaultHeight?: number;
  dockWidth: number;
  setDockHeight: (value: number) => void;
  setDockWidth: (value: number) => void;
  isDragging: boolean;
  setIsDragging: (value: boolean) => void;
  dockSnap: DockSnap;
  liveDragHeight: number | null;
  setLiveDragHeight: (value: number | null) => void;
  /**
   * A drag that starts from Collapsed previews the real body at the live
   * pointer height without committing the open/half navigation state — the
   * release snap is the only owner of that transition. Derived once here
   * (archive#4460) so `DockShell` and a docked occupant's own
   * rendering (file-drop enablement, its `resetKey`) read the SAME value
   * instead of two independent `!isDockOpen && liveDragHeight !== null`
   * computations that could disagree mid-render.
   */
  isCollapsedDragPreview: boolean;
  /** Closed, and the person chose no bar for it (`closedPanelBar`). */
  isClosedWithoutBar: boolean;
  toolbarHeight: number;
  collapsedHeight: number;
  isMobile: boolean;
  visualViewport: ReturnType<typeof useMobileVisualViewport>;
  availableDockSlotPlacements: readonly DockMode[];
  effectiveDockSlotPlacement: DockMode;
  /**
   * The chord that toggles this shell's surface, for the chevron's tooltip.
   * EMPTY STRING for an empty region (#2153): nothing toggles a region that
   * holds no surface, and the registry answers nothing for an unknown id, so
   * `withShortcutHint` leaves the label unadorned.
   */
  surfaceShortcutId: string;
  /**
   * The registered title of the surface this shell holds, which is what its
   * visibility control is named after: "Hide Chat", "Show Activity". Derived
   * from the region's occupant exactly as `surfaceShortcutId` above is, so a
   * shell never reads a registry to learn which surface it is — and so
   * `ChatDock`, which IS Chat's registered renderer, can be named without
   * importing the region model (`region-surface-boundary.test.ts`).
   *
   * An EMPTY region has no surface to be named after and names itself
   * instead — "Right region", so its chevron reads "Hide Right region"
   * (#2153). Only under a region model: the model-less ambient dock is
   * Chat's and keeps "Chat".
   */
  surfaceTitle: string;
  /** Any dock occupant may maximize its region (#928 slice iii). */
  canMaximize: boolean;
  /**
   * The panes of the shell's region, in tab order, with the selected one
   * marked (#2046 2b). Derived from `RegionState.panes` and `occupant` so a
   * renderer that may not read the region model (Chat's mobile overflow
   * sheet lists the region's other panes; `region-surface-boundary.test.ts`)
   * still knows what shares its region. Empty without a region model.
   */
  regionPanes: readonly DockShellRegionPane[];
  /** Select one of `regionPanes` — the model's `selectPane` for this region. */
  selectRegionPane: (surfaceId: string) => void;
  /**
   * Whether this instance registers `dock.maximize`. The chord acts on the
   * registering shell's region only (the registry is last-register-wins and
   * `DockShell` registers from the shell whose region HOLDS Chat, selected or
   * not — #2046 2b, D3), so a shell that does not own it must not advertise
   * ⌘M beside its maximize control.
   */
  ownsMaximizeShortcut: boolean;
  applyDockSnap: (next: DockSnap) => void;
  /**
   * The maximize control and the `dock.maximize` chord, one implementation:
   * Full while the dock is docked, otherwise back to the open level it last
   * rested on — a dragged height or a snap level. It never closes the dock:
   * hiding is the chevron's job, so a dock maximized from its collapsed bar
   * restores open rather than seeming to collapse.
   */
  toggleDockMaximize: () => void;
  /**
   * The restoring half of `toggleDockMaximize`, for a caller that offers the
   * action only while maximized: it restores unconditionally, so a stale flag
   * cannot turn the press into a second maximize.
   */
  restoreDockFromMaximized: () => void;
  /**
   * Show or hide this shell's region — what the region bar's chevron presses,
   * and, since #2155, what the toolbar's toggle for the same region presses
   * too. ONE derivation with two callers rather than a copy each: hiding is
   * `applyDockSnap('collapsed')` (which records the snap and clears
   * `maximized`), and showing reopens at the shell's OWN snap, so a region
   * collapsed from Full comes back Full and one collapsed from Half comes
   * back Half, whichever control was pressed.
   *
   * The toolbar reaches it through `region-visibility-appliers.ts`, which
   * this hook publishes into for the region it renders.
   */
  setRegionOpen: (open: boolean) => void;
  commitDesktopBottomHeight: (height: number) => void;
  commitDockPlacement: (mode: DockMode) => void;
  /**
   * Restores a maximized dock to its docked size — the archive#869 navigation
   * escape hatch. Exposed so a caller can invoke it explicitly at a
   * navigation seam this hook's own pathname-watching effect cannot see
   * (e.g. a route change with no pathname delta, only a query change).
   */
  restoreDockToDocked: () => void;
  /** Side-panel (left/right) width: what the shell's `ResizeEdge` drives. */
  sidePanelResize: DockSidePanelResize;
  onSidePanelResizePointerDown?: (
    event: React.PointerEvent<HTMLElement>,
  ) => void;
  /**
   * The dock header's one drag-to-resize surface (`useChatDockVerticalDrag`):
   * the gesture `ChatDockMobileHeader` puts on its whole bar, and that a
   * region bar (`RegionChromeBar`) puts on its own bare surface. The mode
   * follows the same device fact the resize handle keys on (`isMobile`):
   * coarse/narrow releases snap, fine releases commit the exact height.
   */
  onHeaderDragPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
  onHeaderDragClickCapture: (event: React.MouseEvent<HTMLElement>) => void;
  /**
   * archive#4525: the dock's own remembered project binding — the single
   * source of truth an occupant (Chat, and anything else project-specific)
   * CONSUMES rather than derives from its own, remounting, local state. See
   * `setActiveProjectSlug`'s doc for the update contract.
   */
  activeProjectSlug: string | null;
  /**
   * Binds (or clears, via `null`) the dock's remembered project. Persisted
   * (`chatDockProjectSlug`, mirroring `chatDockHeight`/`chatDockWidth`) so it
   * survives a reload, and owned by this hook's one ambient instance
   * (`DockShell`) so it survives an occupant switch — the exact remount that
   * used to reset a session-derived badge to "No project" (archive#4525
   * Phase 1). Intended callers: an explicit project-switcher pick (archive#4524),
   * a new chat that carries its own explicit project, a committed workspace
   * selection through the navigator, and this hook's own
   * project-deletion cleanup below. Never call this merely because the
   * active session is momentarily unknown (a remount, a reconnect race) —
   * that is exactly the reset this binding exists to stop.
   */
  setActiveProjectSlug: (slug: string | null) => void;
}

/**
 * The single owner of dock CHROME — geometry, snap state, placement,
 * drag/resize wiring and the dock.maximize shortcut. Every
 * occupant of the legacy ambient dock (Chat or Home) and every region pane
 * (Chat and Activity, through `RegionPaneHost`, #2045) reads the SAME
 * instance through `DockShell`; a
 * full-screen Chat placement (`ChatWorkspacePane`
 * outside the ambient dock) gets its own independent instance so cmd+D /
 * cmd+M keep working there too.
 *
 * This absorbs what `useChatDockState` used to own for geometry/dragging —
 * moved here so it survives an ambient OCCUPANT SWITCH (Chat unmounting in
 * favor of Home does not reset this hook, because it is called by the
 * persistent `DockShell`, not by the occupant). `useChatDockState` keeps only
 * occupant-owned display preferences (font size, reasoning/tool-details,
 * auto-hide) that have no meaning outside a Chat pane.
 *
 * `publishesDockSlotClearance` mirrors the flag `useChatDockState` used to
 * take: true for an ambient shell that reserves route space via
 * `onRenderedRegionGeometryChange`, false for the fullscreen placement
 * (which lives inside its own route layout and has nothing to clear).
 *
 * `registersDockShortcuts` (archive#4460): a DOCKED
 * `ChatWorkspacePane` STILL calls this hook once locally (rules of hooks
 * forbid calling it conditionally), even though `DockShell` already owns the
 * real registration for that render — that local call must NOT also register
 * `dock.maximize`, or the shortcut registry (last-register-wins,
 * mount-order-only `useLayoutEffect`s) can end up dispatching through the
 * dead local closure after an occupant switch away and back, silently
 * desyncing from `DockShell`'s actual state. The ambient dock and a
 * full-screen `ChatWorkspacePane` are NOT mutually exclusive — a
 * `workspace-pane` route can render its own full-screen Chat pane while the
 * ambient dock (docked to any occupant) stays mounted alongside it — so both
 * a `DockShell` instance and a full-screen instance can legitimately want to
 * register at once. What matters is that a DOCKED Chat's OWN local instance
 * never does.
 */
export function useDockShellChrome({
  publishesDockSlotClearance,
  registersDockShortcuts,
  regionId,
  onRenderedRegionGeometryChange,
}: {
  /**
   * Whether this instance reserves route space by reporting its geometry
   * to the clearance reducer (regions/region-clearance.ts) through
   * `onRenderedRegionGeometryChange`, keyed by the RENDERED region.
   *
   * Required, and deliberately not optional (archive#3972). Only the ambient
   * shells (`DockShell`, one per occupied region — #928) publish it. A
   * full-screen Chat placement is INSIDE the layout, so it has nothing to
   * clear — and when it published anyway, `/projects/<p>/layouts/chat`
   * reserved 320px for a dock that was not there. A default here would
   * decide that for a caller that never thought about it, and the safe
   * answer is not the common one; every mount states it explicitly.
   */
  publishesDockSlotClearance: boolean;
  /** See the `registersDockShortcuts` paragraph above. */
  registersDockShortcuts: boolean;
  regionId?: DockMode;
  /**
   * Always keyed by the RENDERED region, including on the legacy
   * single-shell mount (`regionId` unset, no `RegionModelProvider` above —
   * `RegionShells.tsx`'s no-model branch). That mount knows which region it
   * renders, and reporting it is what let the single-side width alias be
   * retired: that pre-#928 alias SURVIVED only because this call used to
   * discard the placement, leaving the reducer nothing to name but "the
   * side" (#1374).
   */
  onRenderedRegionGeometryChange?: (
    regionId: DockMode,
    geometry: DockSlotGeometry | null,
  ) => void;
}): DockShellChrome {
  const settings = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  const {
    isDockOpen,
    isDockMaximized,
    pathname,
    setDockState,
    collapseMaximizedDock,
  } = useNavigation();
  const regionModel = useRegionModelOptional();
  const preview = useChatWorkspacePreview();
  const isMobile = useIsMobile();
  const visualViewport = useMobileVisualViewport();
  // The region holding chat IS the placement (#928 step 3b). The model seeds
  // from navigation's resolved `dockMode` (URL param, else the device
  // setting — navigation-store.ts), so a deep link still wins on load.
  // A shell given its own region reads that region (one shell per occupied
  // region); without one it follows chat, as the fullscreen pane does.
  const readerRegion =
    regionId ?? (regionModel ? chatRegion(regionModel.regions) : undefined);
  const readerDockMode = readerRegion ?? 'bottom';
  // Visibility comes from the region the shell reads, and the model is
  // authoritative — navigation's `isDockOpen` is its mirror, so the two can
  // legitimately disagree for a render.
  const readerIsDockOpen =
    regionModel && readerRegion
      ? regionModel.regions[readerRegion].visible
      : isDockOpen;
  const shellOccupant =
    regionId && regionModel ? regionModel.regions[regionId].occupant : 'chat';
  // Whether the shell's region HOLDS Chat — selected or behind another
  // pane's tab (#2046 2b, ownership decision D3). Everything that is Chat's
  // rather than the selected pane's keys on this: `#chat-dock`, the
  // `dock.maximize` registration, the persisted snap key, the project
  // binding's cleanup, the collapse-on-navigate mirror. The model-less mount
  // and the fullscreen pane's local instance are Chat's by construction.
  const shellHoldsChat =
    regionId && regionModel
      ? regionHoldsChat(regionModel.regions, regionId)
      : true;
  const shellPanes =
    regionId && regionModel ? regionModel.regions[regionId].panes : undefined;
  // Maximize is the REGION's attribute (#928 slice iii, #1385): every shell
  // reads its own region, whatever it holds. Navigation's `isDockMaximized`
  // is Chat's mirror of it (the provider writes it from Chat's region), read
  // only by the model-less mount, where it is all there is.
  const effectiveIsDockMaximized =
    regionModel && readerRegion
      ? regionModel.regions[readerRegion].maximized
      : isDockMaximized;
  const {
    available: availableDockSlotPlacements,
    effective: effectiveDockSlotPlacement,
  } = useDockSlotPlacement(readerDockMode);

  // archive#4525: the dock's remembered project binding. Read LIVE every
  // render (the same pattern `chatDockAutoHide` uses
  // in `useChatDockState` — no one-time seed into local state) so a
  // cross-tab or Settings-import change is reflected immediately, and this
  // is what makes the binding survive a docked Chat occupant's remount: the
  // occupant reads it fresh from here instead of owning a local copy that
  // resets on mount.
  const activeProjectSlug = settings.chatDockProjectSlug;
  const setActiveProjectSlug = useCallback(
    (slug: string | null) => {
      setDeviceSetting('chatDockProjectSlug', slug);
    },
    [setDeviceSetting],
  );
  // Project-deletion cleanup still requires a positively loaded list.
  // Explicit workspace navigation now also updates this binding. The Chat
  // shell is the one derived owner of this Chat setting. Other region shells
  // also publish clearance, so that geometry fact cannot identify the writer.
  //
  // (archive#4525): the original guard was `!isLoading`,
  // which is ALSO true the instant the query settles into an ERROR — and
  // `ProjectsContext` folds a missing `data` (the error shape) to the same
  // `[]` a confirmed-empty list produces. A cold boot before the server
  // durably listens, or any broken-network window, would have read as
  // "the bound project is gone" and wiped a perfectly valid binding
  // (cross-tab, since the setting is shared). `isConfirmedLoaded` requires
  // POSITIVE evidence — a successful, error-free load with real data —
  // before this may ever clear anything.
  const {
    projects: projectsForBindingCleanup,
    isConfirmedLoaded: projectsConfirmedLoaded,
  } = useProjects();
  useEffect(() => {
    if (!publishesDockSlotClearance || !shellHoldsChat) return;
    if (!activeProjectSlug || !projectsConfirmedLoaded) return;
    const boundProjectStillExists = projectsForBindingCleanup.some(
      (project) => project.slug === activeProjectSlug,
    );
    if (!boundProjectStillExists) setActiveProjectSlug(null);
  }, [
    shellHoldsChat,
    publishesDockSlotClearance,
    activeProjectSlug,
    projectsConfirmedLoaded,
    projectsForBindingCleanup,
    setActiveProjectSlug,
  ]);

  // A region's persisted size renders (#928 D, closes #1380): with a region
  // model, the shell's own region seeds the dimension measured along its
  // edge — height for `bottom`, width for a side — and the legacy keys seed
  // only the other dimension and the model-less mount. Drag release still
  // writes the region's size (`setIsDragging` below), and the provider's
  // mirror keeps Chat's legacy keys in step.
  const seededRegion =
    regionModel && readerRegion ? regionModel.regions[readerRegion] : null;
  const [dockHeight, setDockHeightState] = useState(() =>
    clampDockHeight(
      seededRegion && readerRegion === 'bottom'
        ? seededRegion.size
        : settings.chatDockHeight,
    ),
  );
  const [dockWidth, setDockWidthState] = useState(() =>
    clampDockWidth(
      seededRegion && readerRegion !== 'bottom'
        ? seededRegion.size
        : settings.chatDockWidth,
    ),
  );
  const dockHeightRef = useRef(dockHeight);
  const dockWidthRef = useRef(dockWidth);
  const draggingRef = useRef(false);
  const setDockHeight = useCallback((value: number) => {
    dockHeightRef.current = value;
    setDockHeightState(value);
  }, []);
  const setDockWidth = useCallback((value: number) => {
    dockWidthRef.current = value;
    setDockWidthState(value);
  }, []);
  // A region's size is measured along its own edge and persists into that
  // region (`dockMirrorDiff` mirrors only Chat's into the legacy dock state).
  // A shell folded to the bottom of a coarse device drags a height that belongs
  // to no side region, so it persists only when the rendered edge is the
  // shell's region (#928).
  const persistRegionSize = useCallback(() => {
    const persistedRegion = regionId ?? effectiveDockSlotPlacement;
    if (persistedRegion === effectiveDockSlotPlacement) {
      regionModel?.setRegion(persistedRegion, {
        size:
          persistedRegion === 'bottom'
            ? Math.round(clampDockHeight(dockHeightRef.current))
            : Math.round(clampDockWidth(dockWidthRef.current)),
      });
    }
  }, [effectiveDockSlotPlacement, regionId, regionModel]);
  const setIsDragging = useCallback(
    (value: boolean) => {
      if (
        draggingRef.current &&
        !value &&
        (!preview.enabled ||
          isMobile ||
          (effectiveDockSlotPlacement === 'bottom' && !shellHoldsChat))
      )
        persistRegionSize();
      draggingRef.current = value;
      setIsDraggingState(value);
    },
    [
      effectiveDockSlotPlacement,
      isMobile,
      persistRegionSize,
      preview.enabled,
      shellHoldsChat,
    ],
  );
  const [isDragging, setIsDraggingState] = useState(false);
  // `station.chatDock.snap` is Chat's key; other shells start from the default
  // and keep their snap in memory (see `applyDockSnap`).
  const [dockSnap, setDockSnap] = useState<DockSnap>(() =>
    shellHoldsChat ? readDockSnap() : DEFAULT_DOCK_SNAP,
  );
  // A shell that BECOMES Chat's — Chat joins a region that was Activity's
  // alone (#2046 2a joins rather than displaces) — adopts Chat's persisted
  // snap the way a mount holding Chat does, so its next `applyDockSnap`
  // does not overwrite the key with the default it started from.
  const [seededForChat, setSeededForChat] = useState(shellHoldsChat);
  if (shellHoldsChat !== seededForChat) {
    setSeededForChat(shellHoldsChat);
    if (shellHoldsChat) setDockSnap(readDockSnap());
  }
  /**
   * Where the dock last rested while NOT maximized, which navigation restores
   * return to, and the last level it rested on while OPEN, which Restore size
   * returns to. Kept from every docked commit rather than recorded by the
   * controls that maximize, because a maximize also reaches this hook from
   * paths that never call `applyDockSnap` — a phone `focusSession` opens the
   * dock maximized through navigation, and the region model restores a
   * maximized Chat.
   */
  const dockedRef = useRef<{
    snap: DockSnap;
    height: number;
    open: boolean;
    openSnap: DockSnap;
  }>({
    snap: DEFAULT_DOCK_SNAP,
    height: dockHeight,
    open: readerIsDockOpen,
    openSnap: DEFAULT_DOCK_SNAP,
  });
  useEffect(() => {
    // A Full snap without the flag is a maximize ending from outside the
    // shell (reconciled below), not a place the dock rested.
    if (effectiveIsDockMaximized || dockSnap === 'full') return;
    const docked = dockedRef.current;
    const openSnap =
      readerIsDockOpen && dockSnap !== 'collapsed' ? dockSnap : docked.openSnap;
    if (
      docked.snap === (readerIsDockOpen ? dockSnap : 'collapsed') &&
      docked.height === dockHeight &&
      docked.open === readerIsDockOpen &&
      docked.openSnap === openSnap
    )
      return;
    // A closed dock rests on Collapsed whatever snap value it still holds.
    dockedRef.current = {
      snap: readerIsDockOpen ? dockSnap : 'collapsed',
      height: dockHeight,
      open: readerIsDockOpen,
      openSnap,
    };
  });
  const [liveDragHeight, setLiveDragHeight] = useState<number | null>(null);
  const isCollapsedDragPreview = !readerIsDockOpen && liveDragHeight !== null;
  // Only where the toolbar has a button to open it: a phone, a tablet and a
  // window with one panel always keep the bar.
  const coarse = useCoarsePointer();
  const isClosedWithoutBar =
    settings.closedPanelBar === false &&
    preview.enabled &&
    !coarse &&
    !isMobile &&
    availableDockSlotPlacements.length > 1 &&
    effectiveDockSlotPlacement === 'bottom' &&
    !readerIsDockOpen &&
    !isCollapsedDragPreview;

  // The toolbar's height is not a mount-time constant: it can be hidden or not
  // yet laid out when the dock mounts (a full-screen mobile chat, a route that
  // shows it later), and a non-maximized full dock sized from that early read
  // then sits on top of it. Follow the element's own size instead.
  const [toolbarHeight, setToolbarHeight] = useState(() => readToolbarHeight());
  const previewDefaultHeight =
    preview.enabled &&
    shellHoldsChat &&
    !isMobile &&
    effectiveDockSlotPlacement === 'bottom'
      ? Math.max(
          CHAT_WORKSPACE_DOCK_MIN_HEIGHT,
          Math.round((visualViewport.height - toolbarHeight) / 2),
        )
      : undefined;
  const renderedDockHeight =
    previewDefaultHeight === undefined
      ? dockHeight
      : Math.max(
          CHAT_WORKSPACE_DOCK_MIN_HEIGHT,
          dockHeight === DEFAULT_DEVICE_DOCK_HEIGHT
            ? previewDefaultHeight
            : dockHeight,
        );
  const sideWidthLimit =
    effectiveDockSlotPlacement === 'left'
      ? preview.leftWidthLimit
      : preview.rightWidthLimit;
  const renderedDockWidth = Math.min(dockWidth, sideWidthLimit ?? dockWidth);
  useEffect(() => {
    const toolbar = document.querySelector('.app-toolbar');
    if (!toolbar || typeof ResizeObserver === 'undefined') return;
    const sync = () => {
      const next = readToolbarHeight();
      setToolbarHeight((current) => (current === next ? current : next));
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, []);
  // The styles choose it by width and by pointer (`--dock-closed-size`).
  const collapsedHeight = useMemo(() => {
    void isMobile;
    void coarse;
    if (typeof window === 'undefined') return DOCK_COLLAPSED_HEIGHT;
    const raw = getComputedStyle(document.documentElement).getPropertyValue(
      '--dock-closed-size',
    );
    return parseInt(raw, 10) || DOCK_COLLAPSED_HEIGHT;
  }, [coarse, isMobile]);
  // One set of metrics for every height this hook resolves, so a control's
  // level and the level a drag lands on are always the same pixels.
  const snapMetrics = useMemo<SnapMetrics>(
    () => ({
      viewportHeight: visualViewport.height,
      toolbarHeight,
      collapsedHeight,
      phone: isMobile,
    }),
    [collapsedHeight, isMobile, toolbarHeight, visualViewport.height],
  );

  // Open and maximize are written to the shell's region; the provider's
  // mirror carries Chat's into navigation. Only the model-less mount writes
  // navigation directly.
  const setShellDockState = useCallback(
    (open: boolean, maximized: boolean) => {
      if (regionModel && readerRegion) {
        regionModel.setRegion(readerRegion, { visible: open, maximized });
        return;
      }
      setDockState(open, maximized);
    },
    [readerRegion, regionModel, setDockState],
  );

  const applyDockSnap = useCallback(
    (next: DockSnap) => {
      setDockSnap(next);
      if (shellHoldsChat) writeDockSnap(next);
      const px =
        next === 'half' && previewDefaultHeight !== undefined
          ? previewDefaultHeight
          : dockSnapPixels(next, snapMetrics);
      if (next === 'collapsed') {
        setShellDockState(false, false);
      } else if (next === 'full') {
        setDockHeight(px);
        setShellDockState(true, true);
      } else {
        setDockHeight(px);
        setShellDockState(true, false);
      }
    },
    [
      previewDefaultHeight,
      snapMetrics,
      setDockHeight,
      setShellDockState,
      shellHoldsChat,
    ],
  );

  // Restore size undoes the maximize only: it returns the dock to the open
  // level it last rested on, never to Collapsed. Hiding the dock is the
  // chevron's job, so a dock maximized while closed (a phone `focusSession`,
  // the maximize control on a collapsed bar) restores to an open dock rather
  // than appearing to collapse — which read as Maximize toggling between
  // collapsed and maximized.
  const restoreDockFromMaximized = useCallback(() => {
    const docked = dockedRef.current;
    const snap = docked.openSnap;
    setDockSnap(snap);
    if (shellHoldsChat) writeDockSnap(snap);
    // A phone dock rests on levels, so its height is read from the level for
    // the viewport it returns to; desktop keeps the exact height it was
    // dragged to.
    setDockHeight(isMobile ? dockSnapPixels(snap, snapMetrics) : docked.height);
    setShellDockState(true, false);
  }, [isMobile, snapMetrics, setDockHeight, setShellDockState, shellHoldsChat]);

  const toggleDockMaximize = useCallback(() => {
    if (effectiveIsDockMaximized) restoreDockFromMaximized();
    else applyDockSnap('full');
  }, [applyDockSnap, effectiveIsDockMaximized, restoreDockFromMaximized]);

  // The chevron's own expression, named (#2155). `canMaximize` is inlined as
  // `shellOccupant !== null` because the returned `canMaximize` is derived at
  // the return statement below; both read the one fact.
  const setRegionOpen = useCallback(
    (open: boolean) => {
      applyDockSnap(
        !open
          ? 'collapsed'
          : shellOccupant !== null && dockSnap === 'full'
            ? 'full'
            : 'half',
      );
    },
    [applyDockSnap, dockSnap, shellOccupant],
  );

  // Published for the toolbar's toggle (#2155), for the region this shell
  // RENDERS, and only from the ambient per-region host: a fullscreen Chat
  // pane's local chrome instance reads Chat's region without rendering it
  // (`publishesDockSlotClearance: false`), and letting it publish would give
  // one region two appliers whose unmount order decides which survives.
  const publishesRegionVisibility =
    publishesDockSlotClearance &&
    regionModel !== null &&
    regionId !== undefined;
  useEffect(() => {
    if (!publishesRegionVisibility || !regionId) return;
    return registerRegionVisibilityApplier(regionId, setRegionOpen);
  }, [publishesRegionVisibility, regionId, setRegionOpen]);

  const commitDesktopBottomHeight = useCallback(
    (height: number) => {
      setDockHeight(height);
      setShellDockState(true, false);
      if (previewDefaultHeight !== undefined) {
        regionModel?.setRegion('bottom', { size: Math.round(height) });
      }
    },
    [previewDefaultHeight, regionModel, setDockHeight, setShellDockState],
  );

  // The region bar's placement control moves the REGION (#2046 2b): every
  // pane the shell's region holds, in order, with its selection — not the
  // one pane it happens to show. The model-less mount has no region to move.
  const commitDockPlacement = useCallback(
    (mode: DockMode) => {
      if (regionModel && readerRegion)
        regionModel.moveRegionPanes(readerRegion, mode);
    },
    [readerRegion, regionModel],
  );

  const regionPanes = useMemo<readonly DockShellRegionPane[]>(
    () =>
      regionModel && shellPanes
        ? shellPanes.map((id) => ({
            id,
            title: resolveRegionSurface(id)?.title ?? id,
            selected: id === shellOccupant,
          }))
        : [],
    [regionModel, shellOccupant, shellPanes],
  );
  const selectRegionPane = useCallback(
    (surfaceId: string) => {
      if (regionModel && regionId) regionModel.selectPane(regionId, surfaceId);
    },
    [regionId, regionModel],
  );

  // archive#869 / archive#1298: a maximized dock is opaque and full-height, so navigating
  // to another part of the app changed the view *underneath* it and nothing
  // moved — from the user's side the click did nothing.
  //
  // Restore it to its docked size so the transition is legible. The dock's
  // own `transition: height` (200ms, and disabled under
  // `prefers-reduced-motion`) does the animating — an instant disappearance
  // would leave the same "what just happened" gap in the other direction.
  //
  // Uses `collapseMaximizedDock`, NOT `setDockState(isDockOpen, false)`:
  // the dock stays open the whole time (no close-then-reopen round trip), so
  // `setDockState`'s "the caller's `maximized` argument overwrites
  // `lastDockMaximized`" behavior — correct for an explicit non-maximized
  // open or the archive#945 mobile close — would instead permanently wipe the
  // maximize preference on every one of archive#1298's collapse-on-navigate seams.
  // Review finding (archive#1312): this collapse now fires far more often
  // than the original archive#869 effect alone did, so that clobber stopped being a
  // rare edge case. `focusSession`'s `setDockState(true, lastDockMaximized)`
  // is what actually restores Full later — this is the one caller that must
  // leave `lastDockMaximized` alone.
  //
  // With a region model the region's `maximized` is what renders, so it is
  // restored here too. THE PAIRING IS LOAD-BEARING: for Chat, the region
  // restore must be accompanied by `collapseMaximizedDock`. The provider's
  // mirror writes a maximize change only when navigation disagrees with it
  // (RegionModelContext.tsx); with the URL param already cleared here, the
  // region's clear is not re-written, and `lastDockMaximized` is left alone.
  // A region-only restore would reach `setDockState(true, false)` through
  // the mirror and clobber the memory this method exists to keep (the order
  // of the two calls within this handler is not what protects it — React
  // commits both before the mirror effect runs). A non-chat region has no
  // navigation mirror and only its region to restore.
  const restoreDockToDocked = useCallback(() => {
    const docked = dockedRef.current;
    const reconciled = snapAfterNavigationRestore(dockSnap, docked.snap);
    if (reconciled) {
      setDockSnap(reconciled);
      if (shellHoldsChat) writeDockSnap(reconciled);
    }
    setDockHeight(docked.height);
    if (shellHoldsChat) collapseMaximizedDock();
    if (regionModel && readerRegion)
      regionModel.setRegion(readerRegion, { maximized: false });
  }, [
    dockSnap,
    setDockHeight,
    collapseMaximizedDock,
    readerRegion,
    regionModel,
    shellHoldsChat,
  ]);

  const previousPathnameRef = useRef(pathname);
  useEffect(() => {
    if (!publishesDockSlotClearance) return;
    const previousPathname = previousPathnameRef.current;
    previousPathnameRef.current = pathname;
    if (
      shouldCollapseDockOnMobileNavigation({
        previousPathname,
        pathname,
        isMobile,
        isDockOpen: readerIsDockOpen,
      })
    ) {
      applyDockSnap('collapsed');
      return;
    }
    const restore = shouldRestoreDockOnNavigation({
      previousPathname,
      pathname,
      isDockMaximized: effectiveIsDockMaximized,
    });
    if (!restore) return;
    restoreDockToDocked();
  }, [
    applyDockSnap,
    pathname,
    effectiveIsDockMaximized,
    isMobile,
    publishesDockSlotClearance,
    readerIsDockOpen,
    restoreDockToDocked,
  ]);

  // A maximize ended from OUTSIDE the shell leaves the snap incoherent. The
  // region model restores a maximized dock when a page opens in `main`
  // (`restoreMaximizedDocks`, #2982/#2988) — the drawer's Activity or Home
  // row at `/`, where no pathname changes and the restore above never runs.
  // That clears the region's `maximized` and nothing else, so a dock that
  // reached Full through `applyDockSnap('full')` still holds `dockSnap ===
  // 'full'`, and the mobile lockstep below re-derives the full height from it:
  // the page opened behind a dock that stayed `viewport - toolbar` tall
  // (#4399). The shell's own exits set the snap before the flag clears, so
  // this sees a coherent snap for them and does nothing.
  const wasDockMaximizedRef = useRef(effectiveIsDockMaximized);
  useEffect(() => {
    const wasMaximized = wasDockMaximizedRef.current;
    wasDockMaximizedRef.current = effectiveIsDockMaximized;
    if (!publishesDockSlotClearance) return;
    if (!wasMaximized || effectiveIsDockMaximized) return;
    const reconciled = snapAfterNavigationRestore(
      dockSnap,
      dockedRef.current.snap,
    );
    if (!reconciled) return;
    setDockSnap(reconciled);
    if (shellHoldsChat) writeDockSnap(reconciled);
  }, [
    dockSnap,
    effectiveIsDockMaximized,
    publishesDockSlotClearance,
    shellHoldsChat,
  ]);

  // Mobile keeps the dock's committed height in lockstep with the persisted
  // snap (Half/Full) whenever open — desktop's continuous drag owns its own
  // height directly.
  useEffect(() => {
    if (!publishesDockSlotClearance || !isMobile || !readerIsDockOpen) return;
    const next = effectiveIsDockMaximized ? 'full' : dockSnap;
    if (next === 'collapsed') return;
    setDockHeight(dockSnapPixels(next, snapMetrics));
  }, [
    snapMetrics,
    dockSnap,
    effectiveIsDockMaximized,
    readerIsDockOpen,
    isMobile,
    publishesDockSlotClearance,
    setDockHeight,
  ]);

  // Single geometry authority: whoever renders this hook (the ambient
  // DockShell, or a full-screen Chat placement) is the one source of truth
  // for the dock's live size — no occupant derives or reports a second copy.
  //
  // useLayoutEffect, not useEffect: this writes the shell's clearance, and a
  // write that lands after paint shows one frame of the wrong geometry. The
  // frame is invisible on an idle machine and wide under load, which is
  // exactly the shape of a defect that passes alone and fails in a full E2E
  // bucket (archive#3929).
  //
  // WITH cleanup, unlike the pre-archive#4460 `useAmbientDockSlotGeometry`
  // this replaced (which deliberately had none — "removing these properties
  // cleared the shell's clearance for a window on every settings, placement
  // or occupant change"). That earlier code was reconciling TWO independent
  // sources on every run — Chat's own live report versus a settings-derived
  // fallback for every other occupant — so a cleanup-then-recompute could
  // observably land on the WRONG source mid-transition. This hook has only
  // ONE source: its own local state, read and rewritten by this exact same
  // synchronous effect. Cleanup and re-run happen in the same
  // `useLayoutEffect` pass, before paint, from the same closure — there is no
  // second effect and no intermediate value for anything to observe, so the
  // failure mode the old comment warned about does not apply here (review-
  // verified, archive#4460).
  useLayoutEffect(() => {
    if (!publishesDockSlotClearance) return;
    const geometry = deriveDockSlotGeometry({
      placement: effectiveDockSlotPlacement,
      isOpen: readerIsDockOpen,
      closedSize: isClosedWithoutBar ? 0 : collapsedHeight,
      height: renderedDockHeight,
      width: renderedDockWidth,
      liveDragHeight,
    });
    onRenderedRegionGeometryChange?.(effectiveDockSlotPlacement, geometry);
    return () => {
      onRenderedRegionGeometryChange?.(effectiveDockSlotPlacement, null);
    };
  }, [
    collapsedHeight,
    effectiveDockSlotPlacement,
    renderedDockWidth,
    readerIsDockOpen,
    isClosedWithoutBar,
    renderedDockHeight,
    liveDragHeight,
    publishesDockSlotClearance,
    onRenderedRegionGeometryChange,
  ]);

  const fromLeft = effectiveDockSlotPlacement === 'left';
  const { onPointerDown: onSidePanelResizePointerDown } = useDragResize({
    setIsDragging,
    setHeight: setDockHeight,
    setWidth: setDockWidth,
    direction: 'horizontal',
    fromLeft,
    onDragStart: () => {
      if (!readerIsDockOpen) setShellDockState(true, false);
    },
  });
  const sidePanelResize: DockSidePanelResize = {
    min: MIN_SIDE_DOCK_WIDTH,
    max: () =>
      sideWidthLimit ?? window.innerWidth * MAX_SIDE_DOCK_WIDTH_FRACTION,
    defaultSize: DEFAULT_DOCK_WIDTH,
    pointerToSize: (clientX, bounds) =>
      fromLeft
        ? clientX - (bounds?.left ?? 0)
        : (bounds?.right ?? window.innerWidth) - clientX,
    onResize: setDockWidth,
    onCommit: (px) => {
      setDockWidth(px);
      if (!readerIsDockOpen) setShellDockState(true, false);
      persistRegionSize();
    },
    onDragStart: () => {
      if (!readerIsDockOpen) setShellDockState(true, false);
    },
    onDragStateChange: setIsDragging,
  };

  const {
    onPointerDown: onHeaderDragPointerDown,
    onClickCapture: onHeaderDragClickCapture,
  } = useChatDockVerticalDrag({
    // The same split `DockShell` hands the resize handle: a coarse or narrow
    // device resolves a release to Collapsed/Half/Full, a fine one commits the
    // exact clamped height. One gesture, whichever header surface starts it —
    // the mobile header's whole bar here, a region bar's bare surface there.
    mode: isMobile ? 'mobile-snap' : 'desktop-free',
    toolbarHeight,
    collapsedHeight,
    ignoreInteractiveTargets: true,
    dragInteractiveTargets: true,
    onSnap: applyDockSnap,
    onCommitHeight: commitDesktopBottomHeight,
    onLiveHeight: setLiveDragHeight,
    onDragStateChange: setIsDragging,
  });

  // Maximize remains region chrome. The visibility shortcut is registered by
  // `RegionToolbarControls` from the surface registry's metadata, outside all
  // surface renderers. The chord acts on the region of the shell that
  // registered it (`DockShell`: the one holding Chat, since the registry is
  // last-register-wins); with one region maximized at a time, maximizing it
  // restores any other (`updateRegion`).
  useKeyboardShortcut(
    'dock.maximize',
    'm',
    ['cmd'],
    'Maximize/restore dock',
    toggleDockMaximize,
    registersDockShortcuts,
    0,
    DOCK_WHEN,
  );

  return {
    isDockOpen: readerIsDockOpen,
    isDockMaximized: effectiveIsDockMaximized,
    dockMode: readerDockMode,
    dockHeight: renderedDockHeight,
    dockWidth: renderedDockWidth,
    previewDefaultHeight,
    setDockHeight,
    setDockWidth,
    isDragging,
    setIsDragging,
    dockSnap,
    liveDragHeight,
    setLiveDragHeight,
    isCollapsedDragPreview,
    isClosedWithoutBar,
    toolbarHeight,
    collapsedHeight,
    isMobile,
    visualViewport,
    availableDockSlotPlacements,
    effectiveDockSlotPlacement,
    surfaceShortcutId: shellOccupant
      ? (resolveRegionSurface(shellOccupant)?.shortcut?.id ?? 'dock.toggle')
      : // An EMPTY region under a model advertises NO chord (#2153). The
        // `dock.toggle` fallback is Chat's, and it is right for the two
        // mounts that ARE Chat's — the model-less ambient dock and the
        // fullscreen pane, whose `shellOccupant` is the literal `'chat'`.
        // An empty region is neither: nothing toggles IT, and a chevron
        // reading "Hide Right region (⌘D)" would name a key that toggles
        // Chat wherever Chat is. `withShortcutHint` leaves the bare label
        // for an id the registry does not know.
        regionModel && regionId
        ? ''
        : 'dock.toggle',
    // Three cases reach a fallback, and TWO of them are Chat's, because
    // neither has an occupant to name: the model-less ambient dock (Chat's
    // and nothing else's, the same mount `dock.toggle` above falls back for
    // — `shellOccupant` is the literal `'chat'` there, NOT null, so the model
    // is what this branches on) and an empty region. The third, an occupant
    // nothing resolves, takes the occupant's own id: a non-Chat shell reading
    // "Hide Chat" would be #1386's defect relocated. That third case is
    // unreachable today — `RegionShells` mounts a host only for an occupant
    // `resolveRegionSurface` answers for (the registry, or an instance
    // family since #2049), and a resolved occupant always has a title. That a
    // registered dock occupant also has a pane rests on two guards upstream of
    // the shell — the record parser empties a region whose stored surface does
    // not declare it (`region-arrangement-record.ts`, `parseOccupant`) and
    // `placeSurface` refuses an undeclared region (`surfaceMayOccupy`), so
    // `home` never reaches a dock region — plus `region-surface-panes.test.ts`,
    // which pins every dock-declaring surface to an entry in
    // `REGION_SURFACE_PANES`. An INSTANCE-keyed occupant is an id read back
    // from storage, so those two guards say nothing about it; what holds there
    // is that `resolveRegionSurface` admits only the full shape its family
    // mints (`InstanceSurfacePrefix.matches`), which is the same shape
    // `regionSurfacePane` mints an occurrence from.
    surfaceTitle:
      regionModel && shellOccupant
        ? (resolveRegionSurface(shellOccupant)?.title ?? shellOccupant)
        : // An empty region under a model names ITSELF (#2153): its chevron
          // reads "Hide Right region", the same name its landmark
          // (`DockShell`), its placeholder and its toolbar toggle use. Falling
          // through to 'Chat' here was sound only while an empty region
          // mounted no shell; now that one does, it would put "Hide Chat" on a
          // region holding no Chat — #1386's defect, relocated.
          regionModel && regionId
          ? `${regionLabel(regionId)} region`
          : 'Chat',
    canMaximize: shellOccupant !== null,
    regionPanes,
    selectRegionPane,
    ownsMaximizeShortcut: registersDockShortcuts,
    applyDockSnap,
    toggleDockMaximize,
    restoreDockFromMaximized,
    setRegionOpen,
    commitDesktopBottomHeight,
    commitDockPlacement,
    restoreDockToDocked,
    sidePanelResize,
    onSidePanelResizePointerDown,
    onHeaderDragPointerDown,
    onHeaderDragClickCapture,
    activeProjectSlug,
    setActiveProjectSlug,
  };
}
