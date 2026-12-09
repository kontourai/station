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
import { useIsMobile } from '../../hooks/useIsMobile';
import { useLongPress } from '../../hooks/useLongPress';
import { visibleProjectViews } from '../../lib/project-views';
import { getInitials } from '../../utils/layout';
import { Count } from '../Count';
import { ArrowDownGlyph, ArrowRightGlyph } from '../icons/Glyph';
import { displayableProjectIcon, ProjectIcon } from '../icons/ProjectIcon';
import { LazyBoundary } from '../LazyBoundary';
import { ErrorState, SkeletonList } from '../state';
import type { ProjectSidebarView } from './ProjectSidebarViewRows';
import { sidebarLayoutPaneId } from './pill-region-placement';
import { SidebarPopover } from './SidebarPopover';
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

/** The Project's channels and Task rooms load on demand. */
const loadProjectSidebarConversations = () =>
  import('./ProjectSidebarConversations').then((module) => ({
    default: module.ProjectSidebarConversations,
  }));

export function ProjectSidebarRow({
  project,
  isActive,
  activeLayout,
  collapsed,
  onNavigate,
  accent,
  liveCount = 0,
  liveLabel = '',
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
  /**
   * Sessions in this project's live lanes — Needs you, Running and Idle, the
   * Sessions list's own populations scoped to this project (archive#3202).
   */
  liveCount?: number;
  /**
   * What that number means, in the lanes' own words ("Needs you: 2 · Running:
   * 1"). Supplied by the same derivation that produced `liveCount`, never
   * composed here, so the number and its explanation cannot drift.
   */
  liveLabel?: string;
  attentionCount?: number;
  /**
   * #5064: Tasks in this Project's Overview group "Waiting on you". Drawn as
   * a dot, with the count in its accessible name.
   */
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
  const [menuRequest, setMenuRequest] = useState(0);
  const phone = useIsMobile();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Navigation and presentation changes dismiss transient row state.
  useEffect(() => {
    setMenuOpen(false);
    setExpanded(undefined);
    setMenuRequest(0);
  }, [collapsed, pathname]);
  const showChips = collapsed ? menuOpen : (expanded ?? isActive);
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
  const preferences =
    'views' in project
      ? (project.views as Parameters<typeof visibleProjectViews>[1])
      : undefined;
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
    chips.splice(layoutList[0]?.slug === 'tasks' ? 2 : 1, 0, {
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
  const openActions = () => setMenuRequest((value) => value + 1);
  const holdActions = useLongPress({
    onLongPress: openActions,
    onClick: handleClick,
  });
  const actionsLabel = `${project.name} actions`;
  const actionsClass = `sidebar__project-actions${phone ? ' sidebar__project-actions--touch' : ''}`;

  const nestedDestinationCurrent = activeLayout !== null || onSessionBoard;
  const btnClass = `sidebar__project-btn${
    isActive ? ' sidebar__project-btn--active' : ''
  }`;

  const attentionLabel = attentionCount
    ? `Needs attention: ${attentionCount}`
    : '';
  const projectViewsLabel = `${project.name} views`;
  const projectIcon = displayableProjectIcon(
    project.icon ?? (project.iconDisabled ? undefined : project.derivedIcon),
  );
  const railLabel = [
    projectViewsLabel,
    !projectIcon && getInitials(project.name),
    liveLabel,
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
  const badges = (
    <>
      {liveCount > 0 && (
        <>
          {/* The hover label and accessible name describe the same live work. */}
          <span
            className="sidebar__project-live-count"
            aria-hidden="true"
            title={liveLabel}
          >
            {liveCount}
          </span>
          <span className="sidebar__project-live-label">{liveLabel}</span>
        </>
      )}
      {attentionCount > 0 &&
        (!showChips || !chips.some(({ key }) => key === 'tasks')) && (
          <>
            <span
              className="sidebar__project-live-count sidebar__project-attention-count"
              aria-hidden="true"
              title={attentionLabel}
            >
              <Count quiet value={attentionCount} />
            </span>
            <span className="sidebar__project-live-label">
              {attentionLabel}
            </span>
          </>
        )}
    </>
  );
  const showReorderHandle =
    !collapsed && !phone && !member && reorder && reorder.count > 1;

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
      <div className="sidebar__project-row-main">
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
          onPointerDown={(event) => {
            if (collapsed && menuOpen) event.preventDefault();
          }}
          onClick={handleClick}
          {...(!member && !collapsed
            ? phone
              ? holdActions
              : {
                  onContextMenu: (event: React.MouseEvent) => {
                    event.preventDefault();
                    openActions();
                  },
                }
            : {})}
          title={collapsed ? railLabel : `Open ${project.name} workspace`}
        >
          {collapsed ? (
            <ProjectIcon
              project={project}
              size={28}
              fallback="initials"
              className="sidebar__project-icon"
            />
          ) : (
            <span
              className="sidebar__project-icon-slot"
              style={{ color: accent }}
              aria-hidden="true"
            >
              <ProjectIcon
                project={project}
                size={22}
                fallback="initials"
                className="sidebar__project-icon"
              />
            </span>
          )}
          <span className="sidebar__project-name">{project.name}</span>
          {!collapsed && badges}
          {/* #5064 (the #2064 D4 seam): Tasks Waiting on you, from the
              Overview's own rule (`useProjectsWaitingOnYou`). */}
          {waitingOnYou > 0 && (
            <span className="sidebar__project-waiting">
              <span
                className="sidebar__project-waiting-dot"
                aria-hidden="true"
              />
              <span className="sidebar__project-live-label">
                {`Waiting on you: ${waitingOnYou}`}
              </span>
            </span>
          )}
          {/* SEAM — member avatars (#2066, design record D5). The record
              draws "[J][M]" here, but presence is what it draws: the avatars
              of members PRESENT. No per-project presence authority exists in
              the UI today — the live-activity read is a host-wide
              projection (connected clients, not people, and not per project),
              and task-room presence is scoped to a task room. The only
              per-project membership read, `useProjectAccess`, is an
              ADMINISTRATION view that requires `manage-members` and throws for
              everyone else — and a membership list is not presence anyway.
              Rendering stand-in avatars would claim people are here, so this
              renders nothing at all until #2066 ships the authority. */}
        </button>
        {collapsed && (liveCount > 0 || attentionCount > 0) && (
          <span className="sidebar__rail-project-badges" aria-hidden="true">
            {badges}
          </span>
        )}
        {!collapsed && (
          <button
            type="button"
            className="sidebar__project-disclosure"
            aria-label={`${showChips ? 'Hide' : 'Show'} ${project.name} views`}
            aria-expanded={showChips}
            onClick={() => setExpanded(!showChips)}
          >
            {!showChips ? (
              <ArrowRightGlyph className="sidebar__project-disclosure-icon" />
            ) : (
              <ArrowDownGlyph className="sidebar__project-disclosure-icon" />
            )}
          </button>
        )}
        {!member &&
          !collapsed &&
          (menuRequest ? (
            <LazyBoundary
              load={loadProjectRowMenu}
              pending={
                <button
                  type="button"
                  className={actionsClass}
                  aria-label={actionsLabel}
                  disabled
                >
                  ⋯
                </button>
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

      {showChips && !collapsed && (
        <>
          <ProjectSidebarViews
            projectName={project.name}
            chips={chips}
            isPending={isPending && !member}
            isError={isError && !member}
            retry={() => void refetch()}
          />
          {conversations}
        </>
      )}
      <SidebarPopover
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
      </SidebarPopover>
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
