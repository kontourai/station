import { attentionProjectCounts } from '@kontourai/station-contracts/attention';
import {
  type OrchestrationSessionSummary,
  useOrchestrationSessionsQuery,
  useReorderProjectsMutation,
} from '@kontourai/station-sdk';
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
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import { buildInfo } from '../../build-info';
import { useAgents } from '../../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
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
import { useOnline, useOnReconnect } from '../../hooks/useOnline';
import { usePanelWidthSetting } from '../../hooks/usePanelWidthSetting';
import { useProjectAccents } from '../../hooks/useProjectAccents';
import { useScopedAttention } from '../../hooks/useScopedAttention';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { FOCUSABLE_SELECTOR, wrapTabFocus } from '../../utils/focusable';
import { useSidebarPins } from '../../views/customize/useSidebarPins';
import {
  projectLiveCount,
  projectLiveLabel,
  projectLiveLanesBySlug,
} from '../../views/project-page/project-live-work-model';
import { useProjectOverviewPreview } from '../../views/project-page/projectOverviewPreview';
import { useWaitingOnYouCounts } from '../../views/project-page/waitingOnYouStore';
import { Button } from '../Button';
import { DisclosureToggle } from '../DisclosureToggle';
import { HomeGlyph, PlusGlyph, WarningGlyph } from '../icons/Glyph';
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
import { ChatSidebarSlot } from './chat-sidebar-slots';
import { ProjectSidebarHeader } from './ProjectSidebarHeader';
import { ProjectSidebarNav } from './ProjectSidebarNav';
import { ProjectSidebarRow } from './ProjectSidebarRow';
import { PinAnnouncer } from './pinAnnouncer';
import { useProjectListReorder } from './useProjectListReorder';
import { useProjectSidebarState } from './useProjectSidebarState';
import { buildSidebarClassName } from './utils';
import './ProjectSidebar.css';

// The expanded sidebar's default width is `calc(var(--k-space-5) * 9)`
// (ProjectSidebar.css) at the kit's 24px unit. A width dragged on this device
// replaces it (`projectSidebarWidth`); the bounds keep the labels readable and
// the page usable.
const SIDEBAR_DEFAULT_WIDTH = 216;
const SIDEBAR_MIN_WIDTH = 180;
const sidebarMaxWidth = () => Math.min(480, window.innerWidth * 0.4);

// #5064: the Waiting on you count runs in its own chunk, only while the
// project-overview preview is on, so the sidebar's first paint reads no
// Tasks and carries no Overview rule.
const loadWaitingOnYouSource = () =>
  import('../../views/project-page/ProjectWaitingOnYouSource').then(
    (module) => ({ default: module.ProjectWaitingOnYouSource }),
  );

// The quiet sidebar's rows (New chat, Automations, Apps and the footer) load
// in their own chunk, after the frame, the Home row and the Projects list.
const loadQuietSidebar = () => import('./QuietSidebar');

// The Customize items a person pinned load only once they have one.
const loadPinnedRows = () => import('./PinnedRows');
const loadSections = () => import('./SidebarSections');

// Capture before React removes breakpoint-keyed rows during the commit.
class NavigationFocusSnapshot extends Component<{
  isMobile: boolean;
  mobileOpen: boolean;
  navigationRef: RefObject<HTMLElement | null>;
  focusedRef: RefObject<Element | null>;
  children: ReactNode;
}> {
  getSnapshotBeforeUpdate(previous: Readonly<typeof this.props>) {
    const active = document.activeElement;
    this.props.focusedRef.current =
      !previous.isMobile &&
      this.props.isMobile &&
      !this.props.mobileOpen &&
      active &&
      this.props.navigationRef.current?.contains(active)
        ? active
        : null;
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
  // Offline with nothing held is neither empty nor loading: one "Offline" row,
  // which asks again as soon as the connection is back.
  const online = useOnline();
  const offlineNothingHeld = !online && projects.length === 0;
  useOnReconnect(() => void projectsRead.refetch(), offlineNothingHeld);
  const projectsConfirmedEmpty =
    online &&
    projects.length === 0 &&
    projectsRead.data !== undefined &&
    !projectsFailure;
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
  const { navigate } = useNavigationActions();
  // #928 C2a: Home is a region surface whose only placement is `main`, so
  // "go Home" REVEALS it — `showSurface('home')` places it in `main` and the
  // model navigates to `/` — rather than navigating to `/` and showing
  // whatever surface currently occupies `main`. Same seam the palette and
  // `ProjectSidebarNav` use for a `regionSurface` destination.
  const showSurface = useShowSurface();
  const goHome = () => {
    showSurface('home');
    if (isMobile) setMobileOpen(false);
  };
  const mainOccupant = useRegionModelOptional()?.regions.main.occupant;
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
  const agents = useAgents();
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
  const { namespace: durableAuthorityNamespace } = useAuthorityPersistence();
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
  // archive#3202: the badge's number is now the Sessions list's own live lanes
  // scoped to one project (`project-live-work-model.ts`) — the same function
  // the project page's Live work section renders from, so the count and the
  // list it sends the reader to cannot disagree. The badge previously folded
  // the conversation inventory here inline; see that module for what changed
  // and why.
  const projectOverviewOn = useProjectOverviewPreview();
  const { pinned, orbitEnabled: arrangeSections } = useSidebarPins();
  const hasPins = pinned.length > 0;
  const { sidebarSections } = useDeviceSettings();
  const emptyOrbitProjects =
    projectsConfirmedEmpty &&
    (pathname === '/standing-agents' ||
      pathname?.startsWith('/standing-agents/'));
  // Once a person has had pins the announcer stays, so the words for removing
  // the last one are said. A sidebar that never had pins draws nothing extra.
  const hadPins = useRef(false);
  if (hasPins) hadPins.current = true;
  const waitingOnYouBySlug = useWaitingOnYouCounts();
  // Selected as each row's badge, not the session list: that list is read
  // again on every turn-progress tick, and the rows are not memoized.
  const selectLiveBadges = useCallback(
    (sessions: OrchestrationSessionSummary[]) => {
      const badges: Record<string, { count: number; label: string }> = {};
      for (const [slug, allLanes] of projectLiveLanesBySlug({
        sessions,
        agents,
        projectSlugs,
        now: Date.now(),
      })) {
        // Needs you is counted by the attention badge, never as live work.
        const lanes = allLanes.filter((lane) => lane.id !== 'needsYou');
        badges[slug] = {
          count: projectLiveCount(lanes),
          label: projectLiveLabel(lanes),
        };
      }
      return badges;
    },
    [agents, projectSlugs],
  );
  const { data: liveBadges } = useOrchestrationSessionsQuery({
    select: selectLiveBadges,
  });
  const {
    effectiveCollapsed: sidebarCollapsed,
    isMobile,
    mobileOpen,
    mobileTriggerRef,
    setMobileOpen,
  } = useProjectSidebarState();
  const { enabled: chatWorkspace, foldSidebar } = useChatWorkspacePreview();
  const effectiveCollapsed = sidebarCollapsed || foldSidebar;
  const sidebarWidth = usePanelWidthSetting(SIDEBAR_DEFAULT_WIDTH);
  const [resizing, setResizing] = useState(false);
  // The resize edge belongs to the expanded desktop sidebar: the collapsed
  // rail has a fixed width and the phone drawer is not a column.
  const showProjectChats = chatWorkspace && !isMobile && !effectiveCollapsed;
  const newProject = () => {
    // The phone drawer leaves before the form returns focus.
    if (isMobile) rememberOpener(MOBILE_NAVIGATION_RETURN_KEY);
    navigate('/projects/new');
    if (isMobile) setMobileOpen(false);
  };
  // One set of props for every part the quiet chunk draws.
  const quietProps = {
    collapsed: effectiveCollapsed,
    isMobile,
    navigate,
    activePath: pathname,
    onAfterNavigate: () => setMobileOpen(false),
    // The quiet New chat closes the drawer for the chat dock, which takes
    // focus itself, so the drawer does not hand it back to its trigger.
    onCloseForChat: () => {
      keepFocusForChat.current = true;
      setMobileOpen(false);
    },
  } as const;
  const keepFocusForChat = useRef(false);
  const navigationRef = useRef<HTMLElement>(null);
  const wasMobileOpen = useRef(false);
  const returnFocusRef = useRef<HTMLElement[]>([]);
  const breakpointFocusRef = useRef<Element | null>(null);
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
    const closed = isMobile && !mobileOpen;
    const removedFocus = breakpointFocusRef.current;
    breakpointFocusRef.current = null;
    if (
      closed &&
      (navigationRef.current?.contains(document.activeElement) ||
        (removedFocus && !removedFocus.isConnected))
    ) {
      const triggers = Array.from(
        document.querySelectorAll<HTMLElement>(
          'button[aria-controls="mobile-navigation"]',
        ),
      );
      const main = document.querySelector<HTMLElement>('main');
      if (keepFocusForChat.current) {
        // Out of the closing drawer, and nowhere else: the dock focuses.
        (document.activeElement as HTMLElement | null)?.blur();
        setNavigationHidden(closed);
        return;
      }
      const chain = wasMobileOpen.current
        ? returnFocusRef.current
        : [
            ...triggers,
            ...triggers.flatMap((trigger) =>
              captureReturnFocus(trigger).slice(1),
            ),
            ...(main ? [main] : []),
          ];
      applyReturnFocus(chain, navigationRef.current);
    }
    setNavigationHidden(closed);
  }, [isMobile, mobileOpen]);

  // The mobile drawer's return focus goes through the shared module
  // (archive#1245). Its own copy was `if (trigger?.isConnected) trigger.focus`
  // the exact archive#1126 shape: `isConnected` answers "is it in the document", not
  // "can it take focus", and there was no fallback when the trigger did not
  // survive. The drawer navigates, so the header button that opened it can be
  // replaced by the destination's own header, and a hamburger inside a
  // collapsed section is connected but unfocusable.
  useEffect(() => {
    if (!isMobile) {
      wasMobileOpen.current = false;
      return;
    }
    if (mobileOpen) {
      wasMobileOpen.current = true;
      // Captured while the trigger and its ancestors are all still attached:
      // React detaches a removed row on its own, which nulls `parentElement`
      // and leaves nothing to walk at restore time.
      returnFocusRef.current = captureReturnFocus(mobileTriggerRef.current);
      const frame = requestAnimationFrame(() => {
        navigationRef.current
          ?.querySelector<HTMLElement>('.sidebar__mobile-close')
          ?.focus();
      });
      return () => cancelAnimationFrame(frame);
    }
    if (!wasMobileOpen.current) return;
    wasMobileOpen.current = false;
    const chain = returnFocusRef.current;
    returnFocusRef.current = [];
    if (keepFocusForChat.current) {
      keepFocusForChat.current = false;
      return;
    }
    const frame = restoreReturnFocus(chain, navigationRef.current);
    return () => cancelAnimationFrame(frame);
  }, [isMobile, mobileOpen, mobileTriggerRef]);

  const handleNavigationKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!isMobile || !mobileOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setMobileOpen(false);
      return;
    }
    if (event.key !== 'Tab') return;

    wrapTabFocus(
      event,
      Array.from(
        navigationRef.current?.querySelectorAll<HTMLElement>(
          FOCUSABLE_SELECTOR,
        ) ?? [],
      ).filter((element) => element.getClientRects().length > 0),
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
  const addProject = (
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
  const projectRows = (
    <>
      {showProjectChats && <ChatSidebarSlot name="tools" />}
      {offlineNothingHeld &&
      projectsRead.data === undefined &&
      !effectiveCollapsed ? (
        <HeldReadNote since={0} />
      ) : null}
      {online && isLoading && projects.length === 0 && !projectsFailure ? (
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
      {online && projectsFailure && projects.length === 0 ? (
        // One compact row, never a card: a 216px sidebar has no room
        // for one, and an empty-looking list would say there are none.
        effectiveCollapsed ? (
          // The rail takes its Retry from the same decision as the row:
          // a refusal Retry cannot fix shows the mark and no button.
          projectsFailure.retryable ? (
            <Button
              variant="ghost"
              size="sm"
              className="sidebar__projects-failed-rail"
              aria-label="Couldn't load projects. Retry"
              title="Couldn't load projects · Retry"
              pending={projectsFailure.retrying}
              onClick={() => void projectsRead.refetch()}
            >
              <WarningGlyph />
            </Button>
          ) : (
            <span
              role="img"
              className="sidebar__projects-failed-rail"
              aria-label="Couldn't load projects"
              title="Couldn't load projects"
            >
              <WarningGlyph />
            </span>
          )
        ) : (
          <ReadFailure
            thing="projects"
            mark="glyph"
            failure={projectsFailure}
            onRetry={() => void projectsRead.refetch()}
          />
        )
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
        const liveBadge = liveBadges?.[project.slug];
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
            showProjectChats={showProjectChats}
            onNavigate={isMobile ? () => setMobileOpen(false) : undefined}
            accent={accentBySlug.get(project.slug)}
            liveCount={liveBadge?.count ?? 0}
            liveLabel={liveBadge?.label ?? ''}
            attentionCount={attentionByProject.get(project.slug) ?? 0}
            waitingOnYou={waitingOnYouBySlug.get(project.slug) ?? 0}
          />
        );
      })}
      {projectsRead.data !== undefined && !effectiveCollapsed && (
        <HideableHeldReadNote
          since={projectsRead.dataUpdatedAt}
          failed={Boolean(projectsFailure?.held && projects.length)}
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
      {showProjectChats && <ChatSidebarSlot name="ungrouped" />}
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
          onClick={() => setMobileOpen(false)}
        />
      )}
      <NavigationFocusSnapshot
        isMobile={isMobile}
        mobileOpen={mobileOpen}
        navigationRef={navigationRef}
        focusedRef={breakpointFocusRef}
      >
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
            onKeyDown={handleNavigationKeyDown}
            data-resizing={resizing || undefined}
            style={
              showProjectChats && sidebarWidth.width !== null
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
              onCloseMobile={() => setMobileOpen(false)}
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
              <LazyBoundary
                load={loadQuietSidebar}
                pending={
                  <span className="sidebar__row-placeholder" aria-hidden="true">
                    <span className="sidebar__nav-icon" />
                  </span>
                }
                surface={{ id: 'sidebar-places', label: 'places' }}
                componentProps={{ part: 'places' as const, ...quietProps }}
              />
              {/* #2059 (D3): Activity sits directly under Home as the panel's
              other place. The destination rows used to be a band at the
              BOTTOM of the panel, below the projects, because that band was
              mostly configuration; with the configuration gone the one row
              left belongs beside the place it is a peer of. */}
              <ProjectSidebarNav
                currentPin={
                  (effectiveCollapsed || !sidebarSections?.orbit) &&
                  pinned.some((pin) => pin.orbitId && pin.route === pathname)
                }
                collapsed={effectiveCollapsed}
                isMobile={isMobile}
                navigate={navigate}
                activePath={pathname}
                onAfterNavigate={() => setMobileOpen(false)}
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
              {projectOverviewOn && (
                <LazyBoundary
                  key={`waiting-on-you:${durableAuthorityNamespace ?? ''}`}
                  load={loadWaitingOnYouSource}
                  pending={null}
                  unavailable={() => null}
                  componentProps={{}}
                />
              )}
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
              pending={null}
              surface={{ id: 'sidebar-account', label: 'account' }}
            />
            {showProjectChats && (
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
