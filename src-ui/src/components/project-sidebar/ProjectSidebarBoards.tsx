import {
  useAddProjectLayoutFromPluginMutation,
  useDeletePersonalLayoutMutation,
  usePersonalAppOrderCapability,
  usePersonalLayoutsQuery,
  usePluginsQuery,
  usePromotePersonalLayoutMutation,
  useReorderPersonalLayoutsMutation,
  useUpdatePersonalLayoutMutation,
} from '@kontourai/station-sdk';
import type { PointerEvent, ReactNode, RefObject } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { boardPath } from '../../app-shell/board-route';
import { resolveViewFromPath } from '../../app-shell/routing';
import { useProjects } from '../../contexts/ProjectsContext';
import { useToast } from '../../contexts/ToastContext';
import { useMenuFocus } from '../../hooks/useMenuFocus';
import { useOnline, useOnReconnect } from '../../hooks/useOnline';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { regionLabel } from '../../regions/region-model';
import type { DockMode } from '../../types';
import { describeStationFailure } from '../../utils/stationFailure';
import { Button } from '../Button';
import { DashboardGlyph } from '../icons/Glyph';
import { LayoutIcon } from '../icons/LayoutIcon';
import { LazyBoundary } from '../LazyBoundary';
import { HideableHeldReadNote } from '../notifications/HideableHeldReadNote';
import {
  HeldReadNote,
  ReadFailure,
  SkeletonBlock,
  SkeletonList,
  useRetainedReadFailure,
} from '../state';
import {
  offerUndoableAction,
  usePendingUndoKeys,
} from '../undo/undoable-actions';
import { useSidebarPillRegions } from './pill-region-open';
import { sidebarLayoutPaneId } from './pill-region-placement';
import './ProjectSidebarBoards.css';

const loadAppsLibrary = () =>
  import('../../views/apps/AppsLibrary').then((module) => ({
    default: module.AppsLibrary,
  }));

/**
 * The panel's **Boards** section (#2062; design record D3 in
 * `docs/design/shell-ownership-and-boards.md`).
 *
 * A Board is a Layout owned by a principal rather than a project — the
 * project-less place the workspace map lists after Projects. This is NOT a
 * destination-registry entry, and that is the registry's own rule rather than
 * a shortcut: `sidebar: { order }` registers a fixed PLACE (Activity is the
 * only one), while a list of records the user creates and deletes at runtime
 * is rendered here the way Projects are —
 * a `sidebar__section-label` header with a `+`, then a row per record.
 *
 * D3's section is the viewer's personal Boards first, then instance-shared
 * ones. Only the personal half exists: slice #2061 shipped `/api/me/layouts`
 * and nothing lists instance-owned Layouts — there is a `{kind:'instance'}`
 * owner in the contract and a `layouts/instance/` directory in storage, but
 * no route, no client and no caller. So this section renders the personal
 * list, and "the instance shares none" is true by construction rather than by
 * a check. No placeholder marks a shared Board: a "Shared" label on a list
 * that cannot contain one would be a label nothing derives. When the
 * instance-sharing route lands, the marking lands with it.
 */
interface ProjectSidebarBoardsProps {
  collapsed: boolean;
  isMobile: boolean;
  navigate: (path: string) => void;
  /** Current route path; drives the active highlight. */
  activePath: string;
  onAfterNavigate?: () => void;
}

/** A tooltip only while the row's name is cut off. */
const titleIfClipped =
  (name: string) => (event: PointerEvent<HTMLButtonElement>) => {
    const label = event.currentTarget.querySelector('.sidebar__project-name');
    event.currentTarget.title =
      label && label.scrollWidth > label.clientWidth ? name : '';
  };

/** Where the Discover row goes: Apps › Discover. */
const DISCOVER_PATH = '/apps/discover';

/** What a row can be doing instead of resting. */
type RowMode =
  | { kind: 'rest' }
  | { kind: 'rename'; slug: string }
  | { kind: 'menu'; slug: string }
  | { kind: 'confirm-delete'; slug: string }
  | { kind: 'pick-project'; slug: string }
  | { kind: 'pick-view'; slug: string };

/**
 * #5463: where "Open beside chat" puts an app. The right edge where there is
 * one, beside the chat in the main area; on a phone the only region offered.
 */
function besideChatRegion(regions: readonly DockMode[]): DockMode {
  return regions.includes('right') ? 'right' : regions[0]!;
}

/** The General Undo identity of one of the viewer's Boards (#4688). */
const boardUndoKey = (slug: string) => `personal-board:${slug}`;

/** Where deleting the open Board leaves the viewer (#4458). */
const HOME_PATH = '/';

/**
 * One of the row's three `role="menu"` surfaces (#2083).
 *
 * WHAT THIS DOES NOT DO is the point. #2083 found this menu declaring
 * `role="menu"` without a single behaviour the role promises, and the fix
 * named in the issue is to adopt the repo's shared menu primitive rather than
 * grow five hand-rolled behaviours here. That primitive exists in two halves
 * and neither is a component:
 *
 * - `useMenuFocus` (`src-ui/src/hooks/useMenuFocus.ts`) owns focus entry on
 *   open, ArrowUp/ArrowDown/Home/End roving focus — gated on the container
 *   DECLARING `role="menu"`, which is why the attribute below is load-bearing
 *   rather than decorative — dismissal when focus leaves, and focus return to
 *   whatever opened the menu. `ProjectSidebarBoards` calls it; this component
 *   only receives the ref.
 * - `.menu-surface` / `.menu-row` (`src-ui/src/index.css`, with the
 *   coarse-pointer 44px row floor in `src-ui/src/components/chat/chat.css`)
 *   own the visual spec. Adopting them is what answers #2083's target-size
 *   half: the rows were `padding: 6px 8px` at `--text-sm`, about 26px, and the
 *   floor now comes from the shared rule every other menu in the app already
 *   uses instead of a fourth page-local coarse block.
 *
 * So all this wrapper adds is Escape, which every consumer of the primitive
 * still hand-rolls — `TurnActionsMenu` on its container, `ProfileMenu` and
 * `ChatDockHeaderMoreMenu` on a capturing document listener. The container
 * form is used here because this menu is IN FLOW inside the rail rather than
 * portalled, so there is no case where a key aimed at it is delivered
 * anywhere else first. Closing is all Escape does: the focus return is
 * `useMenuFocus`'s teardown, which is why nothing here touches the trigger.
 *
 * NO `.menu-row__glyph` SLOT on the rows below. The shared slot exists so
 * menus a reader compares in sequence start their labels on one x
 * (#1552 D4); every row here is a bare command, this surface sits in a 240px
 * rail rather than beside the header and dock menus that share that x, and
 * reserving 24px of a narrow menu to align with a menu that is never on
 * screen with it would cost width to align nothing.
 */
function BoardRowMenu({
  containerRef,
  label,
  onDismiss,
  children,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  label: string;
  onDismiss: () => void;
  children: ReactNode;
}) {
  return (
    <div
      ref={containerRef}
      className="menu-surface sidebar__board-menu"
      role="menu"
      aria-label={label}
      // Required by `useMenuFocus`: a menu whose items have not arrived — the
      // project picker with no projects — has nothing focusable, and the
      // container is where focus lands instead.
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        // The shell carries document-level Escape handlers; dismissing a menu
        // is not also a request to close whatever is behind it.
        event.stopPropagation();
        onDismiss();
      }}
    >
      {children}
    </div>
  );
}

export function ProjectSidebarBoards({
  collapsed,
  isMobile,
  navigate,
  activePath,
  onAfterNavigate,
}: ProjectSidebarBoardsProps) {
  const {
    data: boards,
    isPending,
    refetch,
    error,
    errorUpdatedAt,
    dataUpdatedAt,
    fetchStatus,
  } = usePersonalLayoutsQuery();
  // A failed read keeps its own state until Station confirms the list: the
  // "Apps you add…" hint is for a list that answered empty, never for one
  // that could not be read (SH-04).
  const failure = useRetainedReadFailure(
    { data: boards, error, errorUpdatedAt, fetchStatus },
    { held: true },
  );
  // Offline with nothing held is neither empty nor loading: one "Offline" row
  // that asks again when the connection returns.
  const online = useOnline();
  const { projects } = useProjects();
  const [mode, setMode] = useState<RowMode>({ kind: 'rest' });
  const [libraryTrigger, setLibraryTrigger] =
    useState<HTMLButtonElement | null>(null);
  const surfaceFlags = useSurfaceVisibilityFlags();
  const appsEnabled = surfaceFlags.has('apps-library');
  /**
   * #5463: with Plugin apps on, a row's menu is an app's menu (`apps-02`
   * change 3): Open, Open beside chat, Add to a project as a view…, Move up,
   * Move down, About and Remove…. Off, it is the Board menu it always was.
   */
  const appMenus = surfaceFlags.has('pane-apps');
  const orderCapability = usePersonalAppOrderCapability(appMenus);
  const canReorder = appMenus && orderCapability.data === true;
  const toast = useToast(true);
  const reorderApps = useReorderPersonalLayoutsMutation({
    onError: (error) =>
      toast?.showToast(
        `Could not move the app: ${describeStationFailure(error).body}`,
        undefined,
        undefined,
        undefined,
        'error',
      ),
  });
  const addAsView = useAddProjectLayoutFromPluginMutation();
  // Which installed plugins bring a layout, read only once an app's menu is
  // open: only those can be added to a project as a view.
  const plugins = usePluginsQuery({
    enabled: appMenus && mode.kind !== 'rest' && mode.kind !== 'rename',
  });
  const pluginWithLayout = (name: string | undefined) =>
    !!name &&
    (plugins.data ?? []).some(
      (plugin) =>
        plugin.name === name && 'layout' in plugin && !!plugin.layout?.slug,
    );
  /**
   * Where a Board may be opened, on this device (#2158). Read ONCE for the
   * section rather than per row: the answer is the viewport's and the
   * pointer's, identical for every Board, and `useDockSlotDevice` subscribes
   * to a resize and a media query — one subscription for a list of forty.
   */
  const pillRegions = useSidebarPillRegions();

  /**
   * The menu-bearing half of `RowMode`. Three kinds render a `role="menu"`;
   * `rest` and `rename` do not.
   */
  const menuOpen =
    mode.kind === 'menu' ||
    mode.kind === 'confirm-delete' ||
    mode.kind === 'pick-project' ||
    mode.kind === 'pick-view';

  /**
   * The open row's `⋯` button, so the outside-pointer dismissal below can tell
   * "the user pressed somewhere else" from "the user pressed the control whose
   * whole job is toggling this menu".
   *
   * Without the distinction the trigger stops closing the menu: the dismissal
   * runs on `pointerdown` and sets `rest`, React re-renders, and the `click`
   * that follows reaches a handler that now reads `open === false` and opens
   * the menu straight back up.
   */
  const openTriggerRef = useRef<HTMLButtonElement | null>(null);

  /**
   * Returns to `rest` only from the kind that asked.
   *
   * Every one of these is handed to `useMenuFocus` as its `onClose`, and its
   * focusout dismissal fires while the NEXT mode is already set: choosing
   * Rename mounts and focuses an input, choosing Delete mounts the confirm.
   * An unguarded `setMode({kind:'rest'})` there would close the surface the
   * user just opened — on a phone that is the rename this menu exists to
   * provide — so the close is conditional on the mode that owns it still being
   * the current one. The same shape `TurnActionsMenu` uses.
   *
   * UNPROVEN HERE, deliberately recorded rather than left for the next reader
   * to discover: replacing this with an unconditional reset leaves the whole
   * of `ProjectSidebarBoards.test.tsx` green. The guard's REJECTION path needs
   * a focusout that arrives while the mode has already moved on, and jsdom
   * reaches neither half of that — it delivers no focusout when React removes
   * a focused node, and by the time a test could dispatch one by hand the
   * container's listener is gone with the effect that added it. The CLOSING
   * path is covered (Escape routes through these callbacks). Proving the
   * rejection needs a real engine: the mobile rename journey under
   * `tests/`, where a live browser fires the blur this guard answers.
   */
  const closeKind = useCallback((kind: RowMode['kind']) => {
    setMode((current) => (current.kind === kind ? { kind: 'rest' } : current));
  }, []);
  const closeMenu = useCallback(() => closeKind('menu'), [closeKind]);
  const closeConfirm = useCallback(
    () => closeKind('confirm-delete'),
    [closeKind],
  );
  const closePicker = useCallback(() => closeKind('pick-project'), [closeKind]);
  const closeViewPicker = useCallback(
    () => closeKind('pick-view'),
    [closeKind],
  );

  /**
   * One `useMenuFocus` per menu kind rather than one for "a menu is open".
   *
   * The hook keys its effects on the open flag, so a single call shared by all
   * three would not re-run when the user moves from the actions menu to the
   * confirm: the flag stays true, focus never enters the surface that just
   * mounted, and the roving-key listener stays bound to the container React
   * has already removed. Three flags flip correctly across exactly those
   * transitions. Only one row can be non-`rest` at a time — `mode` holds a
   * single slug — so three refs are enough for a list of any length, which is
   * also why these can be top-level hooks at all rather than one per row.
   */
  const menuRef = useMenuFocus<HTMLDivElement>(mode.kind === 'menu', closeMenu);
  const confirmRef = useMenuFocus<HTMLDivElement>(
    mode.kind === 'confirm-delete',
    closeConfirm,
  );
  const pickerRef = useMenuFocus<HTMLDivElement>(
    mode.kind === 'pick-project',
    closePicker,
  );
  const viewPickerRef = useMenuFocus<HTMLDivElement>(
    mode.kind === 'pick-view',
    closeViewPicker,
  );

  /**
   * Outside-pointer dismissal.
   *
   * `useMenuFocus`'s focusout covers leaving by keyboard, and in a browser it
   * covers a press on a focusable element elsewhere. It does NOT cover a press
   * on ordinary page furniture — the rail's own background, a section label —
   * because that moves focus to `<body>` in some engines and nowhere at all in
   * others. A menu that only closes when focus happens to move is a menu that
   * stays open over the app.
   *
   * `pointerdown` in the capture phase, following `InfoTip` and
   * `DockPlacementControl`: the portalled header menus dismiss with a
   * full-viewport `.header-menu__dismiss-backdrop` button, which is not
   * available to a menu that renders in flow inside a scrolling rail.
   */
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (openTriggerRef.current?.contains(target)) return;
      for (const ref of [menuRef, confirmRef, pickerRef, viewPickerRef]) {
        if (ref.current?.contains(target)) return;
      }
      setMode({ kind: 'rest' });
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () =>
      document.removeEventListener('pointerdown', onPointerDown, true);
  }, [menuOpen, menuRef, confirmRef, pickerRef, viewPickerRef]);

  /**
   * Collapsing the rail closes any open menu (#2083).
   *
   * `.sidebar--collapsed .sidebar__board-menu` hides the menu and the trigger
   * stops rendering, while `mode` stayed set — so the section kept a mode
   * whose only exits were inside a surface nobody could see, and re-expanding
   * reopened a menu the user had not asked for. Closing on the transition is
   * what makes the collapsed rail a state with no unreachable modes in it.
   *
   * Scoped to the menu kinds. `rename` is deliberately left alone: its input
   * commits on blur, and clearing the mode here would unmount that input
   * instead, turning a commit into a discard — a behaviour change this issue
   * did not ask for.
   */
  useEffect(() => {
    if (!collapsed) return;
    setMode((current) =>
      current.kind === 'menu' ||
      current.kind === 'confirm-delete' ||
      current.kind === 'pick-project' ||
      current.kind === 'pick-view'
        ? { kind: 'rest' }
        : current,
    );
  }, [collapsed]);

  /**
   * Focuses the rename input WHEN IT MOUNTS.
   *
   * Not an effect keyed on `mode`, which is what this was and which never
   * fired for the `+` gesture: the create mutation's `onSuccess` runs in the
   * same commit as `invalidateQueries`, which only SCHEDULES a refetch
   * (`packages/sdk/src/query-domains/personalLayouts.ts`), so the new Board is
   * not in `rows` yet, no row renders, there is no input to focus — and the
   * effect does not run again when the row arrives, because `mode` has not
   * changed. A callback ref is called by React at the moment the node enters
   * the tree, whenever that turns out to be, which is the only event that
   * actually answers "the input exists now".
   *
   * Stable identity on purpose: a ref recreated each render would be detached
   * and reattached on every keystroke, re-selecting the text the user is
   * trying to edit.
   */
  const focusRenameInput = useCallback((node: HTMLInputElement | null) => {
    if (!node) return;
    node.focus();
    node.select();
  }, []);

  const renameBoard = useUpdatePersonalLayoutMutation();
  const deleteBoard = useDeletePersonalLayoutMutation();
  const promoteBoard = usePromotePersonalLayoutMutation();

  const rows = Array.isArray(boards) ? boards : [];
  // #4688: a Board deleted or moved with Undo still pending is gone from
  // here, while the server keeps it until the Undo window closes. Slugs are
  // still derived from `rows`: the server still holds those addresses.
  const pendingUndo = usePendingUndoKeys();
  const visibleRows = rows.filter(
    (row) => !pendingUndo.has(boardUndoKey(row.slug)),
  );
  // An empty list on screen is nothing held, whether it never loaded or the
  // last answer was `[]`: offline, the section says "Offline", not the online
  // hint, and asks again when the connection returns.
  const offlineNothingHeld = !online && visibleRows.length === 0;
  useOnReconnect(() => void refetch(), offlineNothingHeld);

  /**
   * Delete and Move to project are deferred behind Undo. The write runs when
   * the notice closes, so Undo cancels it rather than recreating the Board.
   * The list is re-read before the row is released, so it does not flash
   * back between the write and the refetch. The notice is scoped to the
   * connected Station, so switching Station drops the write unsent.
   *
   * Leaving the open Board when it is deleted or moved (#4458): its address
   * is about to stop naming a personal Board. Undo returns to it only if the
   * viewer is still where this left them.
   */
  const leaveIfOpen = (slug: string) => {
    const path = boardPath(slug);
    if (activePath !== path) return undefined;
    navigate(HOME_PATH);
    return () => {
      if (window.location.pathname === HOME_PATH) navigate(path);
    };
  };
  /** Moves one app a place up or down and stores the new order (#5463). */
  const moveApp = (slug: string, by: -1 | 1) => {
    const order = rows.map((row) => row.slug);
    const from = order.indexOf(slug);
    const to = from + by;
    if (from < 0 || to < 0 || to >= order.length) return;
    [order[from], order[to]] = [order[to]!, order[from]!];
    reorderApps.mutate(order);
  };

  const deleteWithUndo = (board: { slug: string; name: string }) => {
    offerUndoableAction({
      key: boardUndoKey(board.slug),
      message: `Deleted ${board.name}`,
      restoredMessage: `Restored ${board.name}`,
      failureMessage: `Could not delete ${board.name}.`,
      commit: async () => {
        await deleteBoard.mutateAsync(board.slug);
        await refetch();
      },
      onUndo: leaveIfOpen(board.slug),
    });
  };
  const moveWithUndo = (
    board: { slug: string; name: string },
    project: { slug: string; name: string },
  ) => {
    offerUndoableAction({
      key: boardUndoKey(board.slug),
      message: `Moved ${board.name} to ${project.name}`,
      restoredMessage: `Kept ${board.name} in Apps`,
      failureMessage: `Could not move ${board.name} to ${project.name}.`,
      commit: async () => {
        await promoteBoard.mutateAsync({
          layoutSlug: board.slug,
          projectSlug: project.slug,
        });
        await refetch();
      },
      onUndo: leaveIfOpen(board.slug),
    });
  };

  const openBoard = (slug: string) => {
    navigate(boardPath(slug));
    if (isMobile) onAfterNavigate?.();
  };

  const commitRename = (slug: string, name: string) => {
    setMode({ kind: 'rest' });
    const trimmed = name.trim();
    const current = rows.find((row) => row.slug === slug)?.name;
    if (!trimmed || trimmed === current) return;
    renameBoard.mutate({ layoutSlug: slug, update: { name: trimmed } });
  };

  // The Discover row stands for the whole Apps page, Library included.
  const discoverCurrent = resolveViewFromPath(activePath).type === 'apps';

  const library = appsEnabled && libraryTrigger && (
    <LazyBoundary
      load={loadAppsLibrary}
      pending={<SkeletonBlock label="Opening Apps" />}
      componentProps={{
        returnFocusTarget: libraryTrigger,
        onClose: () => setLibraryTrigger(null),
        onOpen: (slug) => {
          setLibraryTrigger(null);
          openBoard(slug);
        },
      }}
    />
  );

  const content = (
    <>
      <div className="sidebar__section-label sidebar__section-label--boards">
        <span className="sidebar__section-label-text">Apps</span>
      </div>
      {/* Discover is how apps are added. The Apps library preview keeps its one
          entry until the Apps destination replaces it; the rail has no room
          for a labelled button. */}
      {appsEnabled && !collapsed && (
        <Button
          className="apps-library-entry"
          onClick={(event) => setLibraryTrigger(event.currentTarget)}
        >
          Your apps
        </Button>
      )}
      {offlineNothingHeld && boards === undefined && !collapsed && (
        <HeldReadNote since={0} />
      )}
      {online && isPending && !failure && (
        <SkeletonList count={2} iconOnly={collapsed} label="Loading apps" />
      )}
      {online && failure && visibleRows.length === 0 && (
        <ReadFailure
          thing="apps"
          mark="glyph"
          failure={failure}
          onRetry={() => void refetch()}
        />
      )}
      {!collapsed &&
        online &&
        Array.isArray(boards) &&
        !failure &&
        visibleRows.length === 0 && (
          <p className="sidebar__boards-description">
            Apps you add get their own screen here.
          </p>
        )}
      {visibleRows.map((board, rowIndex) => {
        const path = boardPath(board.slug);
        const isActive = activePath === path;
        const renaming = mode.kind === 'rename' && mode.slug === board.slug;
        const open = mode.kind !== 'rest' && mode.slug === board.slug;
        /**
         * This Board as a dock pane (#2157's `board:<layoutId>`), or null when
         * its `id` is not the lowercase UUID the server mints. Null renders NO
         * placement rows — see `sidebarLayoutPaneId`; the rest of the menu is
         * untouched, because renaming and deleting a legacy record still work.
         */
        const paneId = sidebarLayoutPaneId({
          kind: 'board',
          layoutId: board.id,
        });
        return (
          <div className="sidebar__board-row" key={board.slug}>
            <div className="sidebar__board-row-main">
              {renaming ? (
                <input
                  ref={focusRenameInput}
                  className="sidebar__board-rename"
                  type="text"
                  aria-label={`Rename ${board.name}`}
                  defaultValue={board.name}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      commitRename(board.slug, event.currentTarget.value);
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      // Discards the edit. Clearing the mode UNMOUNTS this
                      // input, and neither React nor a browser delivers a blur
                      // to a node that has been removed — so the discard is
                      // what makes the commit below unreachable afterwards.
                      // There is deliberately no guard in `onBlur` re-checking
                      // the mode: this element only exists while `renaming` is
                      // true, which is that exact condition, so such a guard's
                      // rejection path could never execute.
                      event.stopPropagation();
                      setMode({ kind: 'rest' });
                    }
                  }}
                  onBlur={(event) => {
                    commitRename(board.slug, event.currentTarget.value);
                  }}
                />
              ) : (
                <button
                  type="button"
                  className={`sidebar__project-btn${
                    isActive ? ' sidebar__project-btn--active' : ''
                  }`}
                  aria-current={isActive ? 'page' : undefined}
                  title={collapsed ? board.name : undefined}
                  // A row names a clipped app in a tooltip.
                  onPointerEnter={
                    collapsed ? undefined : titleIfClipped(board.name)
                  }
                  onClick={() => {
                    navigate(path);
                    if (isMobile) onAfterNavigate?.();
                  }}
                  // The row's menu from the pill itself (#2158) — a
                  // right-click, or the keyboard's context-menu gesture. On
                  // the BUTTON, never on the row's wrapping `<div>`: a
                  // handler on a static element is what the a11y ratchet's
                  // `noStaticElementInteractions` rule refuses, and the
                  // button is the control the gesture is aimed at anyway.
                  //
                  // Collapsed is refused, which is the `⋯` trigger's own
                  // gate minus the half that cannot apply here (this button
                  // does not exist while the row is renaming — the input
                  // replaces it). A collapsed rail renders no trigger and
                  // hides the menu
                  // (`.sidebar--collapsed .sidebar__board-menu`), so opening
                  // one here would set a mode whose only exits are inside a
                  // surface nobody can see — the unreachable state #2083
                  // closed for the collapse transition.
                  //
                  // It does NOT navigate, and `preventDefault` is not what
                  // makes that true: a context menu is not a click, so the
                  // handler above never runs for this gesture. What
                  // `preventDefault` stops is the PLATFORM menu opening over
                  // this one.
                  onContextMenu={(event) => {
                    if (collapsed) return;
                    event.preventDefault();
                    // Focus the pill first so the menu's return focus
                    // (`useMenuFocus`, which captures whatever is focused
                    // when it opens) lands back on the control the user
                    // aimed at. Engines disagree about whether a right-click
                    // focuses a button at all, so this is what makes Escape
                    // land in the same place on every one of them.
                    event.currentTarget.focus();
                    setMode({ kind: 'menu', slug: board.slug });
                  }}
                >
                  <span aria-hidden="true" className="sidebar__board-glyph">
                    {board.plugin || board.icon ? (
                      <LayoutIcon layout={board} size={20} />
                    ) : (
                      <DashboardGlyph />
                    )}
                  </span>
                  <span className="sidebar__project-name">{board.name}</span>
                </button>
              )}
              {!collapsed && !renaming && (
                <button
                  type="button"
                  // Only the OPEN row's trigger is recorded, which is all the
                  // outside-pointer dismissal needs and is what keeps a list of
                  // forty Boards from leaving thirty-nine stale nodes behind:
                  // the row whose menu is open is the only one whose press must
                  // not be read as "somewhere else".
                  ref={open ? openTriggerRef : undefined}
                  className="sidebar__board-menu-trigger"
                  aria-label={`${board.name} actions`}
                  aria-haspopup="menu"
                  aria-expanded={open}
                  onClick={() =>
                    setMode(
                      open
                        ? { kind: 'rest' }
                        : { kind: 'menu', slug: board.slug },
                    )
                  }
                >
                  <span aria-hidden="true">⋯</span>
                </button>
              )}
            </div>
            {open && mode.kind === 'menu' && appMenus && (
              <BoardRowMenu
                containerRef={menuRef}
                label={`${board.name} actions`}
                onDismiss={closeMenu}
              >
                {/* #5463 (`apps-02` change 3): an app's menu. Turn off is
                    not here: an app turned off returns from Library's "Off"
                    list (`apps-11`), which does not exist yet. */}
                <button
                  type="button"
                  className="menu-row"
                  role="menuitem"
                  onClick={() => {
                    setMode({ kind: 'rest' });
                    navigate(path);
                    if (isMobile) onAfterNavigate?.();
                  }}
                >
                  Open
                </button>
                {paneId !== null && pillRegions.regions.length > 0 && (
                  <button
                    type="button"
                    className="menu-row"
                    role="menuitem"
                    onClick={() => {
                      setMode({ kind: 'rest' });
                      pillRegions.openInRegion(
                        paneId,
                        besideChatRegion(pillRegions.regions),
                      );
                    }}
                  >
                    Open beside chat
                  </button>
                )}
                {pluginWithLayout(board.plugin) && (
                  <button
                    type="button"
                    className="menu-row"
                    role="menuitem"
                    onClick={() =>
                      setMode({ kind: 'pick-view', slug: board.slug })
                    }
                  >
                    Add to a project as a view…
                  </button>
                )}
                {!board.plugin && (
                  <button
                    type="button"
                    className="menu-row"
                    role="menuitem"
                    onClick={() =>
                      setMode({ kind: 'pick-project', slug: board.slug })
                    }
                  >
                    Move to project…
                  </button>
                )}
                {canReorder && rowIndex > 0 && (
                  <button
                    type="button"
                    className="menu-row"
                    role="menuitem"
                    onClick={() => {
                      setMode({ kind: 'rest' });
                      moveApp(board.slug, -1);
                    }}
                  >
                    Move up
                  </button>
                )}
                {canReorder && rowIndex < visibleRows.length - 1 && (
                  <button
                    type="button"
                    className="menu-row"
                    role="menuitem"
                    onClick={() => {
                      setMode({ kind: 'rest' });
                      moveApp(board.slug, 1);
                    }}
                  >
                    Move down
                  </button>
                )}
                <button
                  type="button"
                  className="menu-row"
                  role="menuitem"
                  onClick={() => setMode({ kind: 'rename', slug: board.slug })}
                >
                  Rename
                </button>
                {board.plugin && (
                  <button
                    type="button"
                    className="menu-row"
                    role="menuitem"
                    onClick={() => {
                      setMode({ kind: 'rest' });
                      navigate(
                        `/apps/library/${encodeURIComponent(board.plugin!)}`,
                      );
                      if (isMobile) onAfterNavigate?.();
                    }}
                  >
                    About
                  </button>
                )}
                <button
                  type="button"
                  className="menu-row"
                  role="menuitem"
                  onClick={() =>
                    setMode({ kind: 'confirm-delete', slug: board.slug })
                  }
                >
                  Remove…
                </button>
              </BoardRowMenu>
            )}
            {open && mode.kind === 'menu' && !appMenus && (
              <BoardRowMenu
                containerRef={menuRef}
                label={`${board.name} actions`}
                onDismiss={closeMenu}
              >
                <button
                  type="button"
                  className="menu-row"
                  role="menuitem"
                  onClick={() => setMode({ kind: 'rename', slug: board.slug })}
                >
                  Rename
                </button>
                <button
                  type="button"
                  className="menu-row"
                  role="menuitem"
                  onClick={() =>
                    setMode({ kind: 'pick-project', slug: board.slug })
                  }
                >
                  Move to project…
                </button>
                {/* WHERE this Board can go: after the row that already
                    answers "where does this live" and BEFORE the destructive
                    one, which stays last.

                    This menu shipped in #2062 with Rename / Move to project… /
                    Delete, and #2158 adds to it rather than re-ordering it —
                    every row a reader already knows keeps its neighbours, and
                    Rename keeps the first position and the focus it takes on
                    open. That matters most exactly where the placement rows
                    are fewest: on a phone this menu is the ONLY rename
                    affordance the section has (#2062 review M1), and it is
                    reached from a permanently-visible `⋯` at the 44px floor.

                    The convention these rows would otherwise follow — a file
                    manager or an editor opens with Open — was weighed and
                    lost to that: the Open-first shape is for a menu designed
                    around opening, and this one is a record's actions that
                    opening has joined. */}
                {paneId !== null &&
                  pillRegions.regions.map((region) => (
                    <button
                      key={region}
                      type="button"
                      className="menu-row"
                      role="menuitem"
                      onClick={() => {
                        setMode({ kind: 'rest' });
                        pillRegions.openInRegion(paneId, region);
                      }}
                    >
                      {/* Bare, with the subject in the menu's own
                          `aria-label` ("<name> actions") — the shape Rename
                          and Delete beside it already use. */}
                      Open in {regionLabel(region)}
                    </button>
                  ))}
                <button
                  type="button"
                  className="menu-row"
                  role="menuitem"
                  onClick={() =>
                    setMode({ kind: 'confirm-delete', slug: board.slug })
                  }
                >
                  Delete
                </button>
              </BoardRowMenu>
            )}
            {open && mode.kind === 'confirm-delete' && (
              // Deleting is the most destructive row action, and a Board can
              // hold a whole arrangement, so it is confirmed here and then
              // offered with Undo (#4688). The confirm lives in the same menu
              // rather than a Dialog so the panel stays free of dialog chrome
              // it would otherwise load eagerly.
              <BoardRowMenu
                containerRef={confirmRef}
                label={
                  appMenus ? `Remove ${board.name}` : `Delete ${board.name}`
                }
                onDismiss={closeConfirm}
              >
                <p className="sidebar__board-confirm">
                  {appMenus
                    ? `Remove ${board.name} from your apps?`
                    : `Delete ${board.name}?`}
                </p>
                <button
                  type="button"
                  className="menu-row"
                  role="menuitem"
                  onClick={() => {
                    setMode({ kind: 'rest' });
                    deleteWithUndo(board);
                  }}
                >
                  {appMenus ? 'Remove' : 'Delete'}
                </button>
                <button
                  type="button"
                  className="menu-row"
                  role="menuitem"
                  onClick={() => setMode({ kind: 'rest' })}
                >
                  Cancel
                </button>
              </BoardRowMenu>
            )}
            {open && mode.kind === 'pick-view' && board.plugin && (
              <BoardRowMenu
                containerRef={viewPickerRef}
                label={`Add ${board.name} to a project`}
                onDismiss={closeViewPicker}
              >
                {projects.length === 0 ? (
                  <p className="sidebar__board-confirm">
                    Create a project to add this app to one.
                  </p>
                ) : (
                  projects.map((project) => (
                    <button
                      key={project.slug}
                      type="button"
                      className="menu-row"
                      role="menuitem"
                      onClick={() => {
                        setMode({ kind: 'rest' });
                        addAsView.mutate(
                          { projectSlug: project.slug, plugin: board.plugin! },
                          {
                            onSuccess: () =>
                              toast?.showToast(
                                `Added ${board.name} to ${project.name}`,
                              ),
                            onError: (error) =>
                              toast?.showToast(
                                `Could not add ${board.name} to ${project.name}: ${describeStationFailure(error as Error).body}`,
                                undefined,
                                undefined,
                                undefined,
                                'error',
                              ),
                          },
                        );
                      }}
                    >
                      {project.name}
                    </button>
                  ))
                )}
              </BoardRowMenu>
            )}
            {open && mode.kind === 'pick-project' && (
              <BoardRowMenu
                containerRef={pickerRef}
                label={`Move ${board.name} to a project`}
                onDismiss={closePicker}
              >
                {/* Every project this Station holds. Station has no
                    per-project write authorization today — `GET /api/projects`
                    is the raw project listing and no project layout handler
                    applies a membership predicate — so a list claiming to be
                    "projects you can write" would be asserting a distinction
                    nothing computes. It offers what the server will accept.
                    `docs/design/project-membership.md` owns the contract that
                    would change this. */}
                {projects.length === 0 ? (
                  // Names the remedy rather than restating the noun. A picker
                  // with nothing to pick has already SHOWN that there are no
                  // projects; what the reader does not know is that creating
                  // one is what unblocks the move. Not the `Empty` primitive:
                  // that is a region-sized block with an icon and a title, and
                  // this is one line inside a row menu — rendering it here
                  // would pull the primitive into the panel's eager bundle to
                  // say less.
                  <p className="sidebar__board-confirm">
                    Create a project to move this Board into one.
                  </p>
                ) : (
                  projects.map((project) => (
                    <button
                      key={project.slug}
                      type="button"
                      className="menu-row"
                      role="menuitem"
                      onClick={() => {
                        setMode({ kind: 'rest' });
                        moveWithUndo(board, project);
                      }}
                    >
                      {project.name}
                    </button>
                  ))
                )}
              </BoardRowMenu>
            )}
          </div>
        );
      })}
      {boards !== undefined && !collapsed && (
        <HideableHeldReadNote
          since={dataUpdatedAt}
          failed={Boolean(failure?.held && visibleRows.length)}
          warning={{
            id: 'sidebar-apps',
            label: 'Apps could not be refreshed',
            facts: [failure?.detail],
          }}
          retrying={failure?.retrying}
          onRefresh={failure?.retryable ? () => void refetch() : undefined}
        />
      )}
      <button
        type="button"
        className={`sidebar__project-btn${
          discoverCurrent ? ' sidebar__project-btn--active' : ''
        }`}
        aria-current={discoverCurrent ? 'page' : undefined}
        aria-label="Discover"
        title={collapsed ? 'Discover' : undefined}
        onClick={() => {
          navigate(DISCOVER_PATH);
          if (isMobile) onAfterNavigate?.();
        }}
      >
        <span aria-hidden="true" className="sidebar__board-glyph">
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
        </span>
        <span className="sidebar__project-name">Discover</span>
      </button>
    </>
  );
  // The rail shows each app's icon and Discover in place.
  return (
    <>
      {content}
      {library}
    </>
  );
}
