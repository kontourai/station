import { projectViewLabel } from '@kontourai/station-contracts/layout';
import {
  useBoardAvailabilityQuery,
  useProjectLayoutsQuery,
} from '@kontourai/station-sdk';
import { useCallback, useEffect, useRef, useState } from 'react';
import { resolveViewFromPath } from '../../app-shell/routing';
import {
  useNavigation,
  useNavigationActions,
} from '../../contexts/NavigationContext';
import type { ProjectMetadata } from '../../contexts/ProjectsContext';
import type { ContextMenuPoint } from '../../hooks/useContextMenuGesture';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useLongPress } from '../../hooks/useLongPress';
import { useMenuFocus } from '../../hooks/useMenuFocus';
import {
  isTouchContextMenu,
  requestsContextMenu,
  rowMenuPoint,
} from '../../lib/native-context-menu';
import {
  projectViewPreferences,
  sessionBoardPosition,
  visibleProjectViews,
} from '../../lib/project-views';
import { getInitials } from '../../utils/layout';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { AnchoredMenu } from '../AnchoredMenu';
import { Count } from '../Count';
import { ArrowDownGlyph, ArrowRightGlyph } from '../icons/Glyph';
import { displayableProjectIcon, ProjectIcon } from '../icons/ProjectIcon';
import { LazyBoundary } from '../LazyBoundary';
import { ErrorState, SkeletonList } from '../state';
import type { ProjectSidebarView } from './ProjectSidebarViewRows';
import { sidebarLayoutPaneId } from './pill-region-placement';
import type { ProjectRowReorderProps } from './useProjectListReorder';

/**
 * The synthesized Board entry's chip key. The colon is load-bearing: chip keys
 * are React keys and the chip row's focus-ref map key, and every other key in
 * the list is a layout slug, which goes in a URL path segment. A key a layout
 * could legitimately carry would collide with it.
 */
const BOARD_SHORTCUT_KEY = 'shortcut:board';

const loadProjectRowMenu = () =>
  import('./ProjectRowMenu').then(({ ProjectRowMenu }) => ({
    default: ProjectRowMenu,
  }));

const loadProjectSidebarViewRows = () =>
  import('./ProjectSidebarViewRows').then((module) => ({
    default: module.ProjectSidebarViewRows,
  }));

/** The Project's channels load on demand. */
const loadProjectSidebarConversations = () =>
  import('./ProjectSidebarConversations').then((module) => ({
    default: module.ProjectSidebarConversations,
  }));

// Dismiss only the pending request. Once loaded, the menu owns its layer.
function PendingActions({
  cancel,
  label,
  className,
}: {
  cancel: () => void;
  label: string;
  className: string;
}) {
  const ref = useMenuFocus<HTMLButtonElement>(true, cancel, undefined, {
    focusOnOpen: false,
    dismissOnOutsidePress: true,
  });
  return (
    <button
      ref={ref}
      type="button"
      className={className}
      aria-label={label}
      disabled
    >
      ⋯
    </button>
  );
}

export function ProjectSidebarRow({
  project,
  isActive,
  activeLayout,
  collapsed,
  onNavigate,
  accent,
  attentionCount = 0,
  waitingOnYou = 0,
  reorder,
}: {
  project: ProjectMetadata;
  isActive: boolean;
  activeLayout: string | null;
  collapsed: boolean;
  onNavigate?: () => void;
  /** The set-aware color `projectAccents` allocates over the sidebar's projects. */
  accent?: string;
  attentionCount?: number;
  /** Tasks in the project's Waiting on you group. */
  waitingOnYou?: number;
  /** archive#3315: drag/keyboard reorder wiring from `useProjectListReorder`. */
  reorder?: ProjectRowReorderProps;
}) {
  const { navigate, setProject, setLayout } = useNavigationActions();
  // The Session Board entry's active styling is keyed to the route, so this
  // row reads exactly one navigation field and re-renders for that alone.
  // The store is the pathname authority (`parseUrl` canonicalizes legacy
  // paths before any consumer sees them); reading `window.location` here
  // instead meant depending on a whole-store subscription to refresh it.
  const pathname = useNavigation((state) => state.pathname);
  // Which page the path names comes from the route parser, never from the
  // path's text: a project whose slug is `session-board` has its own page at
  // `/projects/session-board`, and that is not the Session Board.
  const routeView = resolveViewFromPath(pathname);
  const onSessionBoard =
    routeView.type === 'project-session-board' &&
    routeView.slug === project.slug;
  // Layout and sidecar reads are demand-driven, including rail popups.
  const [expanded, setExpanded] = useState<boolean>();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuRequest, setMenuRequest] = useState<{
    point?: ContextMenuPoint | null;
  }>();
  const phone = useIsMobile();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Navigation and presentation changes dismiss transient row state.
  useEffect(() => {
    setMenuOpen(false);
    setExpanded(undefined);
    setMenuRequest(undefined);
  }, [collapsed, pathname]);
  const viewsExpanded = expanded ?? isActive;
  const showProjectViews = !collapsed && viewsExpanded;
  const showChips = collapsed ? menuOpen : showProjectViews;
  const member = 'kind' in project && project.kind === 'member-project';
  const {
    data: layouts,
    isPending,
    isError,
    refetch,
  } = useProjectLayoutsQuery(project.slug, {
    enabled: showChips && !member,
  });
  // Same gate, same reason: the server answers this by scanning the project's
  // workflow sidecar directory, and the entry it decides only exists inside
  // the chip row.
  const { data: boardAvailability } = useBoardAvailabilityQuery(project.slug, {
    enabled: showChips && !member,
  });
  const preferences = projectViewPreferences(project);
  const layoutList = visibleProjectViews(
    Array.isArray(layouts) ? layouts : [],
    preferences,
  );
  const activate = (open: () => void) => () => {
    closeMenu();
    open();
    onNavigate?.();
  };
  const chips: ProjectSidebarView[] = [
    {
      key: 'shortcut:overview',
      name: 'Overview',
      current:
        isActive &&
        routeView.type === 'project' &&
        !window.location.search.includes('section=room'),
      activate: activate(() => setProject(project.slug)),
    },
    ...(member
      ? [
          {
            key: 'tasks',
            name: 'Tasks',
            type: 'tasks',
            current: isActive && activeLayout === 'tasks',
            activate: activate(() => setLayout(project.slug, 'tasks')),
          },
        ]
      : layoutList.map((layout) => ({
          key: layout.slug,
          name: projectViewLabel(layout),
          type: layout.type,
          icon: layout.icon,
          count:
            layout.slug === 'tasks' && waitingOnYou > 0
              ? waitingOnYou
              : undefined,
          current: isActive && activeLayout === layout.slug,
          dockSurfaceId: sidebarLayoutPaneId({
            kind: 'project',
            projectId: project.id,
            layoutId: layout.id,
          }),
          activate: activate(() => setLayout(project.slug, layout.slug)),
        }))),
  ];
  if (!member && boardAvailability?.hasBuilderRun) {
    chips.splice(sessionBoardPosition(layoutList[0]?.slug), 0, {
      key: BOARD_SHORTCUT_KEY,
      name: 'Session board',
      type: 'session-board',
      current: isActive && onSessionBoard,
      activate: activate(() =>
        navigate(`/projects/${encodeURIComponent(project.slug)}/session-board`),
      ),
    });
  }

  const handleClick = () => {
    if (collapsed) {
      setMenuOpen((open) => !open);
      return;
    }
    setProject(project.slug);
    onNavigate?.();
  };

  // The page is this project's own when no view or Board inside it is the
  // current one; then that chip carries `aria-current` instead, as it does for
  // every other destination in the rail.
  const openActions = () => setMenuRequest({});
  const holdActions = useLongPress({
    onLongPress: openActions,
    onClick: handleClick,
  });
  // Capture the request now. The menu and the app-wide Mac keyboard
  // listener can both still be downloading on the first gesture.
  const hasActions = !member && !collapsed;
  const touchDown = useRef(false);
  const endTouch = () => {
    touchDown.current = false;
  };
  // Delegate to the row's buttons, including the lazy actions trigger.
  // Native events from a portalled menu never pass through this row.
  const bindMenu = useCallback(
    (row: HTMLDivElement | null) => {
      if (!row || !hasActions) return;
      const requestMenu = (event: MouseEvent | KeyboardEvent) => {
        let point: ContextMenuPoint | null;
        if ('key' in event) {
          if (!requestsContextMenu(event)) return;
          point = null;
        } else {
          if (phone || touchDown.current) return;
          const at = rowMenuPoint(event, row);
          if (at === undefined) return;
          point = at;
        }
        event.preventDefault();
        event.stopPropagation();
        setMenuRequest({ point });
      };
      row.addEventListener('contextmenu', requestMenu);
      row.addEventListener('keydown', requestMenu);
      return () => {
        row.removeEventListener('contextmenu', requestMenu);
        row.removeEventListener('keydown', requestMenu);
      };
    },
    [hasActions, phone],
  );
  const actionsLabel = `${project.name} actions`;
  const actionsClass = `sidebar__project-actions${phone ? ' sidebar__project-actions--touch' : ''}`;

  const nestedDestinationCurrent =
    !collapsed && showChips && chips.some(({ current }) => current);
  const btnClass = `sidebar__project-btn${
    isActive ? ' sidebar__project-btn--active' : ''
  }`;

  const rowCount =
    showChips && chips.some(({ key }) => key === 'tasks') ? 0 : attentionCount;
  const attentionLabel = rowCount
    ? `${WORK_STATUS_WORDS.needsYou}: ${rowCount}`
    : '';
  const projectViewsLabel = `${project.name} views`;
  const projectIcon = displayableProjectIcon(
    project.icon ?? (project.iconDisabled ? undefined : project.derivedIcon),
  );
  const railLabel = [
    projectViewsLabel,
    !projectIcon && getInitials(project.name),
    attentionLabel,
  ]
    .filter(Boolean)
    .join(', ');
  const conversations = (
    <LazyBoundary
      load={loadProjectSidebarConversations}
      pending={null}
      componentProps={{
        project,
        onNavigate: collapsed
          ? () => {
              closeMenu();
              onNavigate?.();
            }
          : onNavigate,
      }}
    />
  );
  const badge = rowCount > 0 && (
    <>
      {collapsed ? (
        <span className="nav-row__dot" aria-hidden="true" />
      ) : (
        <span className="sidebar__project-attention-count" aria-hidden="true">
          <Count quiet value={rowCount} />
        </span>
      )}
      <span className="sidebar__project-live-label">{attentionLabel}</span>
    </>
  );
  const showReorderHandle =
    !collapsed && !phone && !member && reorder && reorder.count > 1;
  const icon = (
    <ProjectIcon
      project={project}
      size={collapsed ? 28 : 22}
      fallback="initials"
      className="sidebar__project-icon"
    />
  );

  return (
    <div
      className={`sidebar__project-row${
        reorder?.dragging ? ' sidebar__project-row--dragging' : ''
      }${
        reorder?.dropEdge === 'top'
          ? ' sidebar__project-row--drop-before'
          : reorder?.dropEdge === 'bottom'
            ? ' sidebar__project-row--drop-after'
            : ''
      }`}
      ref={reorder?.registerRow}
    >
      <div
        className="sidebar__project-row-main"
        ref={bindMenu}
        onPointerDown={(event) => {
          touchDown.current = event.pointerType === 'touch';
        }}
        onPointerUp={endTouch}
        onPointerCancel={endTouch}
      >
        <button
          type="button"
          className={btnClass}
          ref={triggerRef}
          aria-label={collapsed ? railLabel : undefined}
          aria-current={
            isActive && !nestedDestinationCurrent ? 'page' : undefined
          }
          aria-haspopup={collapsed ? 'dialog' : undefined}
          aria-expanded={collapsed ? menuOpen : undefined}
          onClick={handleClick}
          {...(hasActions ? holdActions : {})}
          onContextMenu={(event) => {
            // Android may raise its own menu before the timer and cancel the touch.
            if (
              hasActions &&
              (phone ||
                touchDown.current ||
                isTouchContextMenu(event.nativeEvent))
            )
              holdActions.onContextMenu(event);
          }}
          onPointerDown={(event) => {
            if (collapsed && menuOpen) event.preventDefault();
            if (
              hasActions &&
              (phone ||
                event.pointerType === 'touch' ||
                event.pointerType === 'pen')
            )
              holdActions.onPointerDown(event);
          }}
          title={collapsed ? railLabel : `Open ${project.name}`}
        >
          {collapsed ? (
            icon
          ) : (
            <span
              className="sidebar__project-icon-slot"
              style={{ color: accent }}
              aria-hidden="true"
            >
              {icon}
            </span>
          )}
          <span className="sidebar__project-name">{project.name}</span>
          {!collapsed && badge}
        </button>
        {collapsed && rowCount > 0 && (
          <span className="sidebar__rail-project-badges" aria-hidden="true">
            {badge}
          </span>
        )}
        {!collapsed && (
          <button
            type="button"
            className="sidebar__project-disclosure"
            aria-label={`${viewsExpanded ? 'Hide' : 'Show'} ${project.name} views`}
            aria-expanded={viewsExpanded}
            onClick={() => setExpanded(!viewsExpanded)}
          >
            {viewsExpanded ? (
              <ArrowDownGlyph className="sidebar__project-disclosure-icon" />
            ) : (
              <ArrowRightGlyph className="sidebar__project-disclosure-icon" />
            )}
          </button>
        )}
        {!member &&
          !collapsed &&
          (menuRequest ? (
            <LazyBoundary
              load={loadProjectRowMenu}
              pending={
                <PendingActions
                  className={actionsClass}
                  label={actionsLabel}
                  cancel={() => setMenuRequest(undefined)}
                />
              }
              componentProps={{
                project,
                reorder,
                request: menuRequest,
                phone,
                onNavigate,
              }}
              shareAcrossMounts
            />
          ) : (
            <button
              type="button"
              className={actionsClass}
              aria-label={actionsLabel}
              onClick={openActions}
            >
              ⋯
            </button>
          ))}
        {showReorderHandle && (
          <button
            type="button"
            className="sidebar__reorder-handle"
            aria-label={`Reorder ${project.name}`}
            aria-keyshortcuts="ArrowUp ArrowDown"
            title="Drag to reorder; Arrow keys move"
            {...reorder.handleProps}
          >
            <svg
              aria-hidden="true"
              width="10"
              height="12"
              viewBox="0 0 10 12"
              fill="currentColor"
            >
              <circle cx="3" cy="2" r="1" />
              <circle cx="7" cy="2" r="1" />
              <circle cx="3" cy="6" r="1" />
              <circle cx="7" cy="6" r="1" />
              <circle cx="3" cy="10" r="1" />
              <circle cx="7" cy="10" r="1" />
            </svg>
          </button>
        )}
      </div>

      {showProjectViews && (
        <ProjectSidebarViews
          projectName={project.name}
          chips={chips}
          isPending={isPending && !member}
          isError={isError && !member}
          retry={() => void refetch()}
        />
      )}
      {showProjectViews && conversations}
      <AnchoredMenu
        className="sidebar__popover"
        role="dialog"
        placement="beside"
        open={collapsed && menuOpen}
        anchorRef={triggerRef}
        label={projectViewsLabel}
        onClose={closeMenu}
      >
        <div className="sidebar__popover-heading">{project.name}</div>
        <ProjectSidebarViews
          projectName={project.name}
          chips={chips}
          isPending={isPending && !member}
          isError={isError && !member}
          retry={() => void refetch()}
        />
        {conversations}
        <button
          type="button"
          className="menu-row sidebar__popover-project-action"
          onClick={() => {
            closeMenu();
            setProject(project.slug);
            onNavigate?.();
          }}
        >
          Open project
        </button>
      </AnchoredMenu>
    </div>
  );
}

function ProjectSidebarViews({
  projectName,
  chips,
  isPending,
  isError,
  retry,
}: {
  projectName: string;
  chips: ProjectSidebarView[];
  isPending: boolean;
  isError: boolean;
  retry: () => void;
}) {
  if (isPending)
    return <SkeletonList count={2} withIcon={false} label="Loading views" />;
  if (isError)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load views"
        onRetry={retry}
      />
    );
  if (chips.length === 0) return null;
  return (
    <LazyBoundary
      load={loadProjectSidebarViewRows}
      componentProps={{ projectName, chips }}
      pending={
        <SkeletonList count={2} withIcon={false} label="Loading views" />
      }
      shareAcrossMounts
    />
  );
}
