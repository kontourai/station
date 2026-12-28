import {
  attentionProjectCounts,
  isNeedsYouAttentionItem,
} from '@kontourai/station-contracts/attention';
import { useReorderProjectsMutation } from '@kontourai/station-sdk';
import { formatArtifactBuildTimestamp } from '@kontourai/station-shared/build-provenance';
import {
  applyReturnFocus,
  captureReturnFocus,
  restoreReturnFocus,
} from '@kontourai/station-shared/return-focus';
import {
  Component,
  type CSSProperties,
  memo,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { buildInfo } from '../../build-info';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import {
  useNavigation,
  useNavigationActions,
} from '../../contexts/NavigationContext';
import { useProjects, useProjectsRead } from '../../contexts/ProjectsContext';
import { useRegionModelOptional } from '../../contexts/RegionModelContext';
import { useShowSurface } from '../../contexts/useShowSurface';
import {
  MOBILE_NAVIGATION_RETURN_KEY,
  rememberOpener,
} from '../../hooks/sectionFocusIntent';
import { useBranding } from '../../hooks/useBranding';
import {
  availablePlacements,
  dockFoldsToOneRegion,
  useDockSlotDevice,
} from '../../hooks/useIsMobile';
import { useOnline, useOnReconnect } from '../../hooks/useOnline';
import { useOwnFailure } from '../../hooks/useOwnFailure';
import { usePanelWidthSetting } from '../../hooks/usePanelWidthSetting';
import { useProjectAccents } from '../../hooks/useProjectAccents';
import { useScopedAttention } from '../../hooks/useScopedAttention';
import {
  useDeviceWaitsForOwner,
  useIsStationMember,
} from '../../hooks/useStationPolicyReadOnly';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { tabStops, wrapTabFocus } from '../../utils/focusable';
import { useSidebarPins } from '../../views/customize/useSidebarPins';
import { useWaitingOnYouCounts } from '../../views/project-page/waitingOnYouStore';
import { DisclosureToggle } from '../DisclosureToggle';
import { HomeGlyph, PlusGlyph } from '../icons/Glyph';
import {
  LazyBoundary,
  LazyBoundaryError,
  LazyBoundaryPlacementProvider,
} from '../LazyBoundary';
import { NavRow } from '../NavRow';
import { HideableHeldReadNote } from '../notifications/HideableHeldReadNote';
import { ResizeEdge } from '../ResizeEdge';
import {
  Empty,
  HeldReadNote,
  ReadFailure,
  SkeletonList,
  useRetainedReadFailure,
} from '../state';
import { ProjectSidebarHeader } from './ProjectSidebarHeader';
import { ProjectSidebarNav } from './ProjectSidebarNav';
import { ProjectSidebarRow } from './ProjectSidebarRow';
import { PinAnnouncer } from './pinAnnouncer';
import { SidebarFixedPlaces } from './SidebarFixedPlaces';
import { useProjectListReorder } from './useProjectListReorder';
import { useProjectSidebarState } from './useProjectSidebarState';
import { buildSidebarClassName } from './utils';
import './ProjectSidebar.css';
import './ProjectSidebarFooter.css';

// The expanded sidebar's default width is `calc(var(--k-space-5) * 9)`
// (ProjectSidebar.css) at the kit's 24px unit. A width dragged on this device
// replaces it (`projectSidebarWidth`); the bounds keep the labels readable and
// the page usable.
const SIDEBAR_DEFAULT_WIDTH = 216;
const SIDEBAR_MIN_WIDTH = 180;
const sidebarMaxWidth = () => Math.min(480, window.innerWidth * 0.4);

// The quiet sidebar's rows (New chat, Apps and the footer) load in their own
// chunk, after the frame, the place rows and the Projects list.
const loadQuietSidebar = () => import('./QuietSidebar');

// The Customize items a person pinned load only once they have one.
const loadPinnedRows = () => import('./PinnedRows');
const loadSections = () => import('./SidebarSections');
const loadWaitingDeviceRow = () =>
  import('../../views/home/HomeWaitingDeviceNotice');

// Capture before React removes breakpoint-keyed rows during the commit.
class NavigationFocusSnapshot extends Component<{
  closed: boolean;
  lastFocus: RefObject<Element | null>;
  children: ReactNode;
}> {
  getSnapshotBeforeUpdate() {
    const { closed, lastFocus } = this.props;
    // Do not reclaim focus that moved elsewhere before the drawer closed.
    if (closed && lastFocus.current !== document.activeElement)
      lastFocus.current = null;
    return null;
  }

  componentDidUpdate() {}

  render() {
    return this.props.children;
  }
}

function ProjectSidebarImpl() {
  const { projects, isLoading } = useProjects();
  // A list that failed to load is not an empty list: `projects` is `[]` for
  // both, so the read's own outcome decides what the Projects section says.
  const projectsRead = useProjectsRead();
  const projectsFailure = useRetainedReadFailure(projectsRead, { held: true });
  const ownProjectsFailure = useOwnFailure(Boolean(projectsFailure));
  // Offline with nothing held is neither empty nor loading: one "Offline" row,
  // which asks again as soon as the connection is back.
  const online = useOnline();
  const offlineNothingHeld = !online && projects.length === 0;
  useOnReconnect(() => void projectsRead.refetch(), offlineNothingHeld);
  const projectsConfirmedEmpty =
    online &&
    projects.length === 0 &&
    projectsRead.data !== undefined &&
    !ownProjectsFailure;
  // The rows under this component are not memoized, so this subscription is
  // what decides whether they re-render: a whole-snapshot read re-rendered
  // every mounted row on every dock toggle, font-size write and
  // workspace-pane change. These three fields are all the sidebar reads.
  const { selectedProject, selectedProjectLayout, pathname } = useNavigation(
    (state) => ({
      selectedProject: state.selectedProject,
      selectedProjectLayout: state.selectedProjectLayout,
      pathname: state.pathname,
    }),
  );
  const { navigate, setActiveChat } = useNavigationActions();
  // #928 C2a: Home is a region surface whose only placement is `main`, so
  // "go Home" REVEALS it — `showSurface('home')` places it in `main` and the
  // model navigates to `/` — rather than navigating to `/` and showing
  // whatever surface currently occupies `main`. Same seam the palette and
  // `ProjectSidebarNav` use for a `regionSurface` destination.
  const showSurface = useShowSurface();
  const goHome = () => {
    showSurface('home');
    if (isMobile) closeMobile();
  };
  const regions = useRegionModelOptional()?.regions;
  // Only a bottom dock draws the chat list beside a chat. A side dock keeps
  // its place, and its More menu is where it switches chats.
  const oneDock = dockFoldsToOneRegion(
    availablePlacements(useDockSlotDevice()),
  );
  const chatInSideDock =
    !oneDock &&
    (regions?.left.panes.includes('chat') ||
      regions?.right.panes.includes('chat'));
  const openDockChats = () => {
    if (isMobile) flushSync(closeMobileForChat);
    void import('./open-dock-chats').then(
      (module) =>
        module.openDockChats({
          isMobile,
          chatInSideDock,
          showSurface,
          setActiveChat,
        }),
      () => showSurface('chat'),
    );
  };
  const mainOccupant = regions?.main.occupant;
  // Active when `/` is showing Home, not merely when the route is `/`: with
  // another surface in `main`, `/` is not Home.
  const isHomeActive =
    pathname === '/' &&
    (mainOccupant === undefined ||
      mainOccupant === null ||
      mainOccupant === 'home');
  const branding = useBranding();
  const platformProfile = usePlatformProfile();
  // The sidebar is the primary installed-app chrome. Native package identity
  // must win here so a selected remote Station cannot rename Beta/Nightly.
  const releaseChannelBadge =
    platformProfile.isTauri && platformProfile.channel !== 'stable'
      ? platformProfile.channel
      : undefined;
  // Do not parse a channel out of productName: it is package metadata, not
  // presentation authority. Native chrome derives its visible and accessible
  // identity from the same trusted channel report and build metadata.
  const appName = platformProfile.isTauri ? 'Station' : branding.appName;
  const clientBuild = formatArtifactBuildTimestamp(
    platformProfile.clientBuild?.builtAt,
    { development: platformProfile.isDevBuild },
  );
  const homeLabel = platformProfile.isTauri
    ? [
        appName,
        releaseChannelBadge,
        `v${buildInfo.version}`,
        clientBuild.description,
      ]
        .filter(Boolean)
        .join(' ')
    : appName;
  // The one project-colour allocation every surface shares.
  const accentBySlug = useProjectAccents();
  const projectSlugs = useMemo(
    () => projects.map((project) => project.slug),
    [projects],
  );
  const archivedCount = projects.filter(
    (project) => project.lifecycle?.state === 'archived',
  ).length;
  const [showArchived, setShowArchived] = useState(false);
  // archive#3315: server-owned order. The list arrives pre-sorted by the
  // persisted positions; a commit sends the full desired slug order back.
  // #481: the reorder captures the host authority at call time, so the
  // optimistic write/rollback/settle target THIS authority's list cache and
  // never another home's.
  const hostRequestAuthority = useHostRequestAuthorityScope();
  const { attention } = useScopedAttention(
    hostRequestAuthority,
    projects.length > 0,
  );
  const attentionByProject = useMemo(
    () =>
      attention?.needsYouCountByProject
        ? new Map(Object.entries(attention.needsYouCountByProject))
        : attentionProjectCounts(attention?.items ?? []),
    [attention],
  );
  const chatsNeedYou = useMemo(
    () =>
      new Set(
        (attention?.items ?? [])
          .filter(isNeedsYouAttentionItem)
          .flatMap(({ sessionId }) => sessionId ?? []),
      ).size,
    [attention],
  );
  const { namespace: durableAuthorityNamespace } = useAuthorityPersistence();
  const awaitingOwner = useDeviceWaitsForOwner();
  const member = useIsStationMember();
  const reorderProjectsMutation = useReorderProjectsMutation();
  const { rowReorderProps, announcement: reorderAnnouncement } =
    useProjectListReorder(
      projectSlugs,
      (order) =>
        reorderProjectsMutation.mutate({
          order,
          requestScope: hostRequestAuthority,
          requireRequestScope: true,
          // MUST equal the list reader's durable id for this authority, or
          // the optimistic write lands in an entry no reader watches.
          ...(durableAuthorityNamespace
            ? { durableAuthorityId: durableAuthorityNamespace }
            : {}),
        }),
      {
        labelFor: (slug) =>
          projects.find((project) => project.slug === slug)?.name ?? slug,
      },
    );
  const { pinned, orbitEnabled: arrangeSections } = useSidebarPins();
  const hasPins = pinned.length > 0;
  const emptyOrbitProjects =
    !awaitingOwner &&
    projectsConfirmedEmpty &&
    (pathname === '/standing-agents' ||
      pathname?.startsWith('/standing-agents/'));
  // Once a person has had pins the announcer stays, so the words for removing
  // the last one are said. A sidebar that never had pins draws nothing extra.
  const hadPins = useRef(false);
  if (hasPins) hadPins.current = true;
  const waitingOnYouBySlug = useWaitingOnYouCounts();
  const {
    effectiveCollapsed,
    chatWorkspace,
    sidebarSections,
    isMobile,
    mobileOpener,
    closeMobile,
  } = useProjectSidebarState();
  const mobileOpen = mobileOpener !== null;
  const closed = isMobile && !mobileOpen;
  const sidebarWidth = usePanelWidthSetting(SIDEBAR_DEFAULT_WIDTH);
  const [resizing, setResizing] = useState(false);
  // The resize edge belongs to the expanded desktop sidebar: the collapsed
  // rail has a fixed width and the phone drawer is not a column.
  const resizable = chatWorkspace && !isMobile && !effectiveCollapsed;
  const newProject = () => {
    // The phone drawer leaves before the form returns focus.
    if (isMobile) rememberOpener(MOBILE_NAVIGATION_RETURN_KEY);
    navigate('/projects/new');
    if (isMobile) closeMobile();
  };
  // New chat and Chats close the drawer for the chat dock, which takes focus
  // itself, so the drawer does not hand it back to its trigger.
  const keepFocusForChat = useRef(false);
  const closeMobileForChat = () => {
    keepFocusForChat.current = true;
    closeMobile();
  };
  // One set of props for every part the quiet chunk draws.
  const quietProps = {
    collapsed: effectiveCollapsed,
    isMobile,
    navigate,
    activePath: pathname,
    onAfterNavigate: closeMobile,
    onCloseForChat: closeMobileForChat,
  } as const;
  const navigationRef = useRef<HTMLElement>(null);
  const returnFocusRef = useRef<HTMLElement[] | null>(null);
  const lastNavigationFocus = useRef<Element | null>(null);
  const [navigationHidden, setNavigationHidden] = useState(false);

  // The open phone drawer is modal: a backdrop covers the page and Tab wraps
  // inside it, so the page behind it is `inert` too, and its controls are not
  // targets under the drawer's own rows. Declared before the focus return
  // below: closing clears it first, so the control focus returns to can take it.
  useLayoutEffect(() => {
    if (!isMobile || !mobileOpen) return;
    const shell = document.querySelector('.app__main');
    shell?.setAttribute('inert', '');
    return () => shell?.removeAttribute('inert');
  }, [isMobile, mobileOpen]);

  useLayoutEffect(() => {
    setNavigationHidden(closed);
    const opener = returnFocusRef.current;
    returnFocusRef.current = isMobile ? mobileOpener : null;
    if (!isMobile) return;
    const nav = navigationRef.current;
    if (mobileOpener) {
      const frame = requestAnimationFrame(() =>
        nav?.querySelector<HTMLElement>('.sidebar__mobile-close')?.focus(),
      );
      return () => cancelAnimationFrame(frame);
    }
    if (keepFocusForChat.current) {
      keepFocusForChat.current = false;
      const active = document.activeElement;
      if (active instanceof HTMLElement && nav?.contains(active)) active.blur();
      return;
    }
    if (opener) {
      // Move focus out before hiding the drawer. Recheck on the next frame
      // in case navigation replaced the opener or claimed focus itself.
      if (nav?.contains(document.activeElement)) applyReturnFocus(opener, nav);
      const frame = restoreReturnFocus(opener, nav);
      return () => cancelAnimationFrame(frame);
    }
    // Desktop became a closed phone drawer. Try every visible toggle before
    // their ancestors, then let the shared helper fall back to main.
    if (!lastNavigationFocus.current) return;
    const triggers = Array.from(
      document.querySelectorAll<HTMLElement>(
        'button[aria-controls="mobile-navigation"]',
      ),
    );
    applyReturnFocus(
      [
        ...triggers,
        ...triggers.flatMap((trigger) => captureReturnFocus(trigger).slice(1)),
      ],
      nav,
    );
  }, [closed, isMobile, mobileOpener]);

  const handleNavigationKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!isMobile || !mobileOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeMobile();
      return;
    }
    if (event.key !== 'Tab') return;

    wrapTabFocus(
      event,
      tabStops(navigationRef.current, { requireLayout: true }),
    );
  };

  const pins = (orbitOnly: boolean) =>
    pinned.some((pin) => Boolean(pin.orbitId) === orbitOnly) ? (
      <LazyBoundary
        key={`pinned:${durableAuthorityNamespace ?? ''}:${orbitOnly}`}
        load={loadPinnedRows}
        pending={null}
        surface={{ id: 'sidebar-pinned', label: 'pinned items' }}
        componentProps={{
          ...quietProps,
          orbitOnly,
          orbitScope: orbitOnly ? hostRequestAuthority : undefined,
        }}
      />
    ) : null;
  const addProject = member ? null : (
    <button
      type="button"
      className="sidebar__section-add"
      data-new-project-trigger
      aria-label="New Project"
      title="New Project"
      onClick={newProject}
    >
      <PlusGlyph />
    </button>
  );
  const emptyProjectAction = emptyOrbitProjects ? (
    <NavRow
      className="sidebar__nav-btn"
      label="New Project"
      aria-label="New Project"
      title="New Project"
      data-new-project-trigger
      icon={<PlusGlyph />}
      onClick={newProject}
    />
  ) : null;
  const fixedPlaces = <SidebarFixedPlaces {...quietProps} />;
  const projectRows = awaitingOwner ? (
    !effectiveCollapsed && (
      <div className="sidebar__waiting-device">
        <LazyBoundary
          load={loadWaitingDeviceRow}
          pending={null}
          quiet
          componentProps={{}}
        />
      </div>
    )
  ) : (
    <>
      {offlineNothingHeld &&
      projectsRead.data === undefined &&
      !effectiveCollapsed ? (
        <HeldReadNote since={0} />
      ) : null}
      {online &&
      projects.length === 0 &&
      (projectsFailure
        ? !ownProjectsFailure && projectsRead.data === undefined
        : isLoading) ? (
        // Cold start: hold the list shape with pulsing rows instead of a
        // blank gap until projects resolve.
        <SkeletonList
          count={3}
          compact
          iconOnly={effectiveCollapsed}
          label="Loading projects"
        />
      ) : null}
      {projectsConfirmedEmpty && !effectiveCollapsed && !emptyOrbitProjects ? (
        <Empty variant="compact" mark="glyph" label="No projects yet" />
      ) : null}
      {online &&
      projectsFailure &&
      ownProjectsFailure &&
      projects.length === 0 ? (
        // One compact row, never a card: a 216px sidebar has no room
        // for one, and an empty-looking list would say there are none.
        <ReadFailure
          thing="projects"
          mark={effectiveCollapsed ? 'rail' : 'glyph'}
          failure={projectsFailure}
          onRetry={() => void projectsRead.refetch()}
        />
      ) : null}
      {projects.map((project, index) => {
        const isActive = selectedProject === project.slug;
        // #5069: an archived Project leaves the list unless it is open
        // or the person shows archived ones. The row keeps its index,
        // so a reorder still sends the whole order.
        if (
          project.lifecycle?.state === 'archived' &&
          !isActive &&
          !showArchived
        )
          return null;
        return (
          <ProjectSidebarRow
            key={`${durableAuthorityNamespace ?? ''}:${isMobile}:${project.slug}`}
            reorder={rowReorderProps(index)}
            project={project}
            isActive={isActive}
            activeLayout={
              isActive
                ? ((selectedProjectLayout as string | null) ?? null)
                : null
            }
            collapsed={effectiveCollapsed}
            onNavigate={isMobile ? closeMobile : undefined}
            accent={accentBySlug.get(project.slug)}
            attentionCount={attentionByProject.get(project.slug) ?? 0}
            waitingOnYou={waitingOnYouBySlug.get(project.slug) ?? 0}
          />
        );
      })}
      {projectsRead.data !== undefined && !effectiveCollapsed && (
        <HideableHeldReadNote
          since={projectsRead.dataUpdatedAt}
          failed={
            ownProjectsFailure &&
            Boolean(projectsFailure?.held && projects.length)
          }
          warning={{
            id: 'sidebar-projects',
            label: 'Projects could not be refreshed',
            facts: [projectsFailure?.detail],
          }}
          retrying={projectsFailure?.retrying}
          onRefresh={
            projectsFailure?.retryable
              ? () => void projectsRead.refetch()
              : undefined
          }
        />
      )}
      {archivedCount > 0 && !effectiveCollapsed && (
        <DisclosureToggle
          className="sidebar__archived-toggle"
          expanded={showArchived}
          onToggle={() => setShowArchived((shown) => !shown)}
        >
          Archived ({archivedCount})
        </DisclosureToggle>
      )}
    </>
  );
  const apps = (hideHeading: boolean) => (
    <LazyBoundary
      key={durableAuthorityNamespace ?? ''}
      load={loadQuietSidebar}
      pending={null}
      surface={{ id: 'sidebar-apps', label: 'apps' }}
      componentProps={{
        part: 'apps' as const,
        hideHeading,
        ...quietProps,
      }}
    />
  );
  const shortcuts = pins(false);
  const standardSections = (
    <>
      {shortcuts}
      {emptyProjectAction ?? (
        <div className="sidebar__section-label sidebar__section-label--projects">
          <span className="sidebar__section-label-text">Projects</span>
          {addProject}
        </div>
      )}
      {projectRows}
      {apps(false)}
    </>
  );

  return (
    <>
      {isMobile && mobileOpen && (
        <div
          className="sidebar-backdrop"
          aria-hidden="true"
          onClick={closeMobile}
        />
      )}
      <NavigationFocusSnapshot closed={closed} lastFocus={lastNavigationFocus}>
        {/* A chunk that fails to load inside the sidebar is one compact row
          (the icon rail's mark when collapsed), never a bordered card. */}
        <LazyBoundaryPlacementProvider
          value={effectiveCollapsed ? 'rail' : 'row'}
        >
          <nav
            id="mobile-navigation"
            data-surface="sidebar"
            data-escape-owner={isMobile && mobileOpen ? '' : undefined}
            ref={navigationRef}
            className={buildSidebarClassName({
              isMobile,
              mobileOpen,
              collapsed: effectiveCollapsed,
            })}
            aria-label={isMobile ? 'Mobile navigation' : 'Primary navigation'}
            aria-hidden={navigationHidden ? true : undefined}
            inert={navigationHidden}
            onFocusCapture={(event) => {
              // React also captures focus in a row's portalled dialogs.
              lastNavigationFocus.current = event.target;
            }}
            onKeyDown={handleNavigationKeyDown}
            data-resizing={resizing || undefined}
            style={
              resizable && sidebarWidth.width !== null
                ? ({
                    '--sidebar-width': `${Math.max(SIDEBAR_MIN_WIDTH, Math.min(sidebarWidth.width, sidebarMaxWidth()))}px`,
                  } as CSSProperties)
                : undefined
            }
          >
            <ProjectSidebarHeader
              appName={appName}
              homeLabel={homeLabel}
              channelBadge={releaseChannelBadge}
              isMobile={isMobile}
              onCloseMobile={closeMobile}
              onGoHome={goHome}
            />

            <div className="sidebar__body">
              <LazyBoundary
                load={loadQuietSidebar}
                pending={
                  <span
                    className="sidebar__row-placeholder sidebar__row-placeholder--new-chat"
                    aria-hidden="true"
                  >
                    <span className="sidebar__nav-icon" />
                  </span>
                }
                surface={{ id: 'sidebar-new-chat', label: 'new chat' }}
                componentProps={{ part: 'new-chat' as const, ...quietProps }}
              />
              <button
                type="button"
                className={`sidebar__project-btn${isHomeActive ? ' sidebar__project-btn--active' : ''}`}
                aria-label="Home"
                // #1582 D4: exactly one sidebar row may claim to be the current
                // location. `isHomeActive` already derives that from `main`'s
                // occupant rather than the route alone, so it is the honest place
                // to say it. The Activity row reads the same fact for its own
                // surface (`ProjectSidebarNav`), and `main` holds one surface, so
                // at most one of the two is ever current.
                aria-current={isHomeActive ? 'page' : undefined}
                onClick={goHome}
              >
                <span className="sidebar__nav-icon" aria-hidden="true">
                  <HomeGlyph />
                </span>
                <span className="sidebar__project-name">Home</span>
              </button>
              {/* The other places sit directly under Home, in the
              destination registry's sidebar order: Chats, then Automations. */}
              <ProjectSidebarNav
                currentPin={
                  (effectiveCollapsed || !sidebarSections?.orbit) &&
                  pinned.some((pin) => pin.orbitId && pin.route === pathname)
                }
                collapsed={effectiveCollapsed}
                isMobile={isMobile}
                navigate={navigate}
                activePath={pathname}
                onAfterNavigate={closeMobile}
                chatsNeedYou={chatsNeedYou}
                dockChats={chatInSideDock ? 'dock' : 'list in the dock'}
                onOpenDockChats={openDockChats}
              />
              {arrangeSections ? (
                <LazyBoundary
                  load={loadSections}
                  pending={standardSections}
                  unavailable={(onRetry) => (
                    <>
                      <LazyBoundaryError
                        onRetry={onRetry}
                        surface={{
                          id: 'sidebar-sections',
                          label: 'sidebar sections',
                        }}
                      />
                      {standardSections}
                    </>
                  )}
                  componentProps={{
                    collapsed: effectiveCollapsed,
                    isMobile,
                    sections: {
                      shortcuts,
                      orbit: pins(true),
                      projects: projectRows,
                      apps: apps(true),
                    },
                    addProject,
                    emptyProjectAction,
                  }}
                />
              ) : (
                standardSections
              )}
              {/* A keyboard reorder is otherwise silent: the rows swap with no
              announcement and no visible change a screen reader can report.
              Keyboard-only — a pointer drag already shows what it did. */}
              <span
                role="status"
                aria-live="polite"
                className="sidebar__reorder-status"
              >
                {reorderAnnouncement}
              </span>
              {/* Stays mounted once there were pins, so a pin's words are said even
              when the pinned list that made them is gone. */}
              {hadPins.current && <PinAnnouncer />}
            </div>

            <LazyBoundary
              key={`${durableAuthorityNamespace ?? ''}:${isMobile}`}
              load={loadQuietSidebar}
              componentProps={{
                part: 'footer',
                ...quietProps,
                shortcutsFolded:
                  arrangeSections &&
                  !effectiveCollapsed &&
                  sidebarSections?.shortcuts,
              }}
              // Fixed places: only their extras wait for this code.
              pending={fixedPlaces}
              unavailable={(onRetry) => (
                <>
                  <LazyBoundaryError
                    onRetry={onRetry}
                    surface={{ id: 'sidebar-account', label: 'account' }}
                  />
                  {fixedPlaces}
                </>
              )}
              surface={{ id: 'sidebar-account', label: 'account' }}
            />
            {resizable && (
              <ResizeEdge
                label="Resize sidebar"
                edge="end"
                size={sidebarWidth.size}
                min={SIDEBAR_MIN_WIDTH}
                max={sidebarMaxWidth}
                defaultSize={SIDEBAR_DEFAULT_WIDTH}
                onResize={sidebarWidth.onResize}
                onCommit={sidebarWidth.onCommit}
                onDragStateChange={setResizing}
              />
            )}
          </nav>
        </LazyBoundaryPlacementProvider>
      </NavigationFocusSnapshot>
    </>
  );
}

/**
 * The sidebar takes no props, so this boundary is total: it re-renders for
 * its own subscriptions (navigation selector, projects, device
 * settings — context and store reads reach a memoized component unchanged)
 * and for nothing its parent does. `App` reads the whole navigation snapshot,
 * including the `lastProject` memory a selector cannot see, so without this
 * every mounted row still re-rendered on every dock toggle through App's
 * re-render, whatever this component subscribed to.
 */
export const ProjectSidebar = memo(ProjectSidebarImpl);
