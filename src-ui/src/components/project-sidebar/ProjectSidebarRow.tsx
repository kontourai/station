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
import { getInitials } from '../../utils/layout';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { ArrowDownGlyph, ArrowRightGlyph } from '../icons/Glyph';
import { displayableProjectIcon, ProjectIcon } from '../icons/ProjectIcon';
import { LazyBoundary } from '../LazyBoundary';
import { ErrorState, SkeletonList } from '../state';
import { ChatSidebarSlot } from './chat-sidebar-slots';
import type { ProjectLayoutChip } from './ProjectLayoutChips';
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

const loadProjectLayoutChips = () =>
  import('./ProjectLayoutChips').then((module) => ({
    default: module.ProjectLayoutChips,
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
  showProjectChats = false,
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
  showProjectChats?: boolean;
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
  const [folded, setFolded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Navigation and presentation changes dismiss transient row state.
  useEffect(() => {
    setMenuOpen(false);
    setFolded(false);
  }, [collapsed, pathname]);
  const showProjectViews = isActive && !collapsed && !folded;
  const showChips = showProjectViews || (collapsed && menuOpen);
  const {
    data: layouts,
    isPending,
    isError,
    refetch,
  } = useProjectLayoutsQuery(project.slug, {
    enabled: showChips,
  });
  // Same gate, same reason: the server answers this by scanning the project's
  // workflow sidecar directory, and the entry it decides only exists inside
  // the chip row.
  const { data: boardAvailability } = useBoardAvailabilityQuery(project.slug, {
    enabled: showChips,
  });
  const layoutList = Array.isArray(layouts) ? layouts : [];
  const hasSessionBoardLayout = layoutList.some(
    (layout: { type?: string }) => layout.type === 'session-board',
  );

  const chips: ProjectLayoutChip[] = [];
  if (layoutList.length > 0) {
    if (!hasSessionBoardLayout && boardAvailability?.hasBuilderRun) {
      chips.push({
        key: BOARD_SHORTCUT_KEY,
        name: 'Board',
        type: 'session-board',
        current: isActive && onSessionBoard,
        activate: () => {
          closeMenu();
          navigate(`/projects/${project.slug}/session-board`);
          onNavigate?.();
        },
      });
    }
    for (const layout of layoutList as Array<{
      id: string;
      slug: string;
      name: string;
      type?: string;
      icon?: string;
    }>) {
      chips.push({
        key: layout.slug,
        name: layout.name,
        type: layout.type,
        icon: layout.icon,
        current: isActive && activeLayout === layout.slug,
        /**
         * #2158: this Layout as a dock pane. The project id comes from the
         * row's own `project` — `ProjectMetadata.id` is already here, so the
         * `layout:<projectId>/<layoutId>` grammar needs no second query — and
         * `sidebarLayoutPaneId` answers null for a record whose ids are not
         * the lowercase UUIDs the server mints, which leaves the chip with no
         * placement rows rather than rows that would refuse.
         *
         * The synthesized Board chip above deliberately gets none: it is the
         * project's SESSION board, which is a route, and #2157 declares panes
         * for Boards and project Layouts only.
         */
        dockSurfaceId: sidebarLayoutPaneId({
          kind: 'project',
          projectId: project.id,
          layoutId: layout.id,
        }),
        // The same call the nested layout row made. A layout of kind `chat`
        // is one chip like any other, and this is why: it routes to the same
        // `/projects/<slug>/layouts/<layout>` the tree routed to, so App's
        // `rendersChatWorkspaceLayout` derivation — the only thing that
        // suspends the ambient regions — sees exactly what it saw before.
        activate: () => {
          closeMenu();
          setLayout(project.slug, layout.slug);
          onNavigate?.();
        },
      });
    }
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
  const nestedDestinationCurrent = activeLayout !== null || onSessionBoard;
  const btnClass = `sidebar__project-btn${
    isActive ? ' sidebar__project-btn--active' : ''
  }`;

  const attentionLabel = attentionCount
    ? `${WORK_STATUS_WORDS.needsYou}: ${attentionCount}`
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
        project: { slug: project.slug, id: project.id, name: project.name },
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
      {attentionCount > 0 && (
        <>
          <span
            className="sidebar__project-live-count sidebar__project-attention-count"
            aria-hidden="true"
            title={attentionLabel}
          >
            {attentionCount}
          </span>
          <span className="sidebar__project-live-label">{attentionLabel}</span>
        </>
      )}
    </>
  );
  const showReorderHandle = !collapsed && reorder && reorder.count > 1;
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
          title={collapsed ? railLabel : `Open ${project.name} workspace`}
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
                {`${WORK_STATUS_WORDS.needsYou}: ${waitingOnYou}`}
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
        {(isActive || showProjectChats) && !collapsed && (
          <button
            type="button"
            className="sidebar__project-disclosure"
            aria-label={`${folded ? 'Expand' : 'Collapse'} ${project.name} ${showProjectChats ? 'contents' : 'views'}`}
            aria-expanded={!folded}
            onClick={() => setFolded((value) => !value)}
          >
            {showProjectChats ? (
              <ArrowDownGlyph className="disclosure-toggle__caret" />
            ) : folded ? (
              <ArrowRightGlyph className="sidebar__project-disclosure-icon" />
            ) : (
              <ArrowDownGlyph className="sidebar__project-disclosure-icon" />
            )}
          </button>
        )}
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
        {showProjectChats && <ChatSidebarSlot name={`start:${project.slug}`} />}
      </div>

      {showProjectViews && (
        <ProjectSidebarViews
          projectName={project.name}
          chips={chips}
          isPending={isPending}
          isError={isError}
          retry={() => void refetch()}
        />
      )}
      {showProjectChats && (
        <ChatSidebarSlot name={`project:${project.slug}`} hidden={folded} />
      )}
      {showProjectViews && conversations}
      <SidebarPopover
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
          isPending={isPending}
          isError={isError}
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
  chips: ProjectLayoutChip[];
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
      load={loadProjectLayoutChips}
      componentProps={{ projectName, chips }}
      pending={
        <SkeletonList count={2} withIcon={false} label="Loading views" />
      }
      shareAcrossMounts
    />
  );
}
