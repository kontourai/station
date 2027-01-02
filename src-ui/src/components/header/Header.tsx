import { AfterFirstView } from '../../app-shell/AfterFirstView';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
import { useProjects } from '../../contexts/ProjectsContext';
import { MOBILE_NAVIGATION_RETURN_KEY } from '../../hooks/sectionFocusIntent';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useUiLabels } from '../../i18n/UiMessages';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import type { NavigationView } from '../../types';
import { activatable } from '../../utils/activatable';
import { MenuGlyph, SidebarGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import { useShowsTrail } from '../page-frame/top-bar-trail';
import { CommandPaletteEntry } from './CommandPaletteEntry';
import { HeaderActions } from './HeaderActions';
import { RegionToolbarControls } from './RegionToolbarControls';
import { useHeaderViewModel } from './useHeaderViewModel';
import '../control-surfaces.css';
import './Header.css';

const loadNavigationHistoryControls = () =>
  import('./NavigationHistoryControls');

/** Back and Forward's place before they load: two toolbar buttons wide. */
function HistoryPlace() {
  return (
    <span
      aria-hidden="true"
      style={{ display: 'flex', gap: 'var(--k-space-1)', visibility: 'hidden' }}
    >
      <span className="app-toolbar__icon-btn" />
      <span className="app-toolbar__icon-btn" />
    </span>
  );
}

const loadHeaderBreadcrumb = () => import('./HeaderBreadcrumb');

interface HeaderProps {
  currentView?: NavigationView;
  onNavigate: (view: NavigationView) => void;
}

export function Header({ currentView, onNavigate }: HeaderProps) {
  const isMobile = useIsMobile();
  const { projectSidebarCollapsed } = useDeviceSettings();
  const { foldSidebar } = useChatWorkspacePreview();
  const { projects, isConfirmedLoaded } = useProjects();
  const { productName: configuredProductName, isMobile: isMobileShell } =
    usePlatformProfile();
  const productName = configuredProductName ?? 'Station';
  const {
    breadcrumb,
    closeHelp,
    closeNotifications,
    closeOverflow,
    goHome,
    openConnectionModal,
    openProfile,
    openStation,
    showHelp,
    helpOpener,
    showNotifications,
    showOverflow,
    openHelp,
    openNotifications,
    toggleOverflow,
    userInitials,
  } = useHeaderViewModel({ currentView, onNavigate });
  const projectSlug = breadcrumb?.projectSlug;
  const projectName = projectSlug
    ? projects.find((project) => project.slug === projectSlug)?.name
    : undefined;
  // A Project's slug is no name. Until the list answers, the trail keeps its
  // place unseen; a Project that isn't in it has no part in the trail.
  const awaitingName =
    projectSlug !== undefined && !projectName && !isConfirmedLoaded;
  const showsTrail =
    !!breadcrumb &&
    (!projectSlug ||
      !!projectName ||
      awaitingName ||
      !!breadcrumb.paneDescriptorId);
  useShowsTrail(showsTrail);

  const trailName = projectName ?? (awaitingName ? projectSlug : undefined);
  const text = useUiLabels();
  const section = breadcrumb?.section && text(breadcrumb.section);
  const breadcrumbName = trailName ?? section;

  return (
    <header className="app-toolbar" data-tauri-drag-region>
      {/* The same control opens the mobile drawer and toggles the desktop rail. */}
      <button
        type="button"
        className="app-toolbar__sidebar-toggle"
        aria-disabled={!isMobile && foldSidebar ? true : undefined}
        title={
          !isMobile && foldSidebar
            ? 'Make more room to expand the workspace map'
            : undefined
        }
        onClick={(event) =>
          window.dispatchEvent(
            new CustomEvent('toggle-sidebar', {
              detail: { trigger: event.currentTarget },
            }),
          )
        }
        aria-label={
          isMobile
            ? 'Toggle menu'
            : projectSidebarCollapsed || foldSidebar
              ? 'Expand workspace map'
              : 'Collapse workspace map'
        }
        aria-expanded={
          isMobile ? undefined : !projectSidebarCollapsed && !foldSidebar
        }
        aria-controls="mobile-navigation"
        // The phone drawer's launchers (New project) leave with the drawer, so
        // they name this control as the one focus comes back to.
        data-return-key={isMobile ? MOBILE_NAVIGATION_RETURN_KEY : undefined}
      >
        {isMobile ? <MenuGlyph /> : <SidebarGlyph />}
      </button>
      {/* The lockup owns the "full name or no name" rule: it is a one-line
          wrapping box, so a wordmark that cannot fit beside the logo wraps
          out of view as a whole instead of truncating to "S…". */}
      <div className="app-toolbar__lockup">
        {/* The LOGO is the home link: the one tab stop and the one link in the
            accessibility tree. The wordmark beside it is a visual repeat that
            wraps out of view when the row is too narrow to show it whole (see
            `.app-toolbar__lockup`), and a link that can vanish must not be the
            only one - it would leave an invisible tab stop. The global
            focus-visible rule rings the logo. */}
        <img
          src="/favicon.png"
          alt=""
          className="app-toolbar__logo"
          {...activatable(goHome, {
            role: 'link',
            label: `${productName} home`,
          })}
        />
        {/* Aria-hidden and click-only: a mouse convenience repeating the logo link. */}
        <span
          className="app-toolbar__brand"
          aria-hidden="true"
          onClick={goHome}
        >
          {isMobile && breadcrumb?.namesPage ? section : productName}
        </span>
      </div>

      {!isMobile && !isMobileShell && (
        <AfterFirstView before={<HistoryPlace />}>
          <LazyBoundary
            load={loadNavigationHistoryControls}
            pending={<HistoryPlace />}
            quiet
            componentProps={{}}
          />
        </AfterFirstView>
      )}

      {/* Breadcrumb — always show where you are: project/layout for project
          views, the section name (clickable up to its root) for standalone
          views. */}
      {breadcrumb && showsTrail && (
        <div
          style={awaitingName ? { visibility: 'hidden' } : undefined}
          className={
            breadcrumb.paneDescriptorId
              ? 'app-toolbar__breadcrumb app-toolbar__breadcrumb--pane'
              : breadcrumb.projectSlug
                ? 'app-toolbar__breadcrumb app-toolbar__breadcrumb--project'
                : 'app-toolbar__breadcrumb'
          }
        >
          <LazyBoundary
            load={loadHeaderBreadcrumb}
            componentProps={{
              breadcrumb,
              projectName: trailName,
              onNavigate,
            }}
            pending={
              <span className="app-toolbar__breadcrumb-current">
                {breadcrumbName}
              </span>
            }
            // The name stays; its links come back by themselves.
            unavailable={() => (
              <span className="app-toolbar__breadcrumb-current">
                {breadcrumbName}
              </span>
            )}
            shareAcrossMounts
          />
        </div>
      )}

      <div className="app-toolbar__spacer" />

      <HeaderActions
        search={<CommandPaletteEntry />}
        currentView={currentView}
        showHelp={showHelp}
        helpOpener={helpOpener}
        showNotifications={showNotifications}
        showOverflow={showOverflow}
        userInitials={userInitials}
        onCloseHelp={closeHelp}
        onCloseNotifications={closeNotifications}
        onCloseOverflow={closeOverflow}
        onOpenConnections={openConnectionModal}
        onOpenStation={openStation}
        onOpenProfile={openProfile}
        onOpenHelp={openHelp}
        onOpenNotifications={openNotifications}
        onToggleOverflow={toggleOverflow}
        onViewAllNotifications={() => onNavigate({ type: 'notifications' })}
      />
      {/* Last in the row: the Tools and Related glyphs sit at the far right,
          where the account menu was before it moved to the sidebar footer. */}
      <RegionToolbarControls />
    </header>
  );
}
