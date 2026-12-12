import { useProjectWorkspacePanesQuery } from '@kontourai/station-sdk/workspace-pane';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
import { useProjects } from '../../contexts/ProjectsContext';
import { MOBILE_NAVIGATION_RETURN_KEY } from '../../hooks/sectionFocusIntent';
import { useIsMobile } from '../../hooks/useIsMobile';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import type { NavigationView } from '../../types';
import { activatable } from '../../utils/activatable';
import { MenuGlyph, SidebarGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import { CommandPaletteEntry } from './CommandPaletteEntry';
import { HeaderActions } from './HeaderActions';
import { RegionToolbarControls } from './RegionToolbarControls';
import { useHeaderViewModel } from './useHeaderViewModel';
import '../control-surfaces.css';
import './Header.css';

const loadNavigationHistoryControls = () =>
  import('./NavigationHistoryControls');

const loadLayoutSwitcher = () =>
  import('./LayoutSwitcher').then(({ LayoutSwitcher }) => ({
    default: LayoutSwitcher,
  }));

/**
 * A direct pane route's name, from the same pane-catalog query the route view
 * reads (one shared cache entry). Nothing until the catalog names it.
 */
function PaneCrumb({
  projectSlug,
  descriptorId,
}: {
  projectSlug: string;
  descriptorId: string;
}) {
  const { data } = useProjectWorkspacePanesQuery(projectSlug);
  const name = data?.descriptors.find(
    (descriptor) => descriptor.id === descriptorId,
  )?.name;
  if (!name) return null;
  return (
    <>
      <span className="app-toolbar__breadcrumb-sep" aria-hidden="true">
        ›
      </span>
      <span aria-current="page" className="app-toolbar__breadcrumb-current">
        {name}
      </span>
    </>
  );
}

interface HeaderProps {
  currentView?: NavigationView;
  onNavigate: (view: NavigationView) => void;
  showNavigationHistory?: boolean;
}

export function Header({
  currentView,
  onNavigate,
  showNavigationHistory,
}: HeaderProps) {
  const isMobile = useIsMobile();
  const { projectSidebarCollapsed } = useDeviceSettings();
  const { foldSidebar } = useChatWorkspacePreview();
  const { projects } = useProjects();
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
          {productName}
        </span>
      </div>

      {showNavigationHistory && !isMobile && !isMobileShell && (
        <LazyBoundary
          load={loadNavigationHistoryControls}
          pending={null}
          componentProps={{}}
        />
      )}

      {/* Breadcrumb — always show where you are: project/layout for project
          views, the section name (clickable up to its root) for standalone
          views. */}
      {breadcrumb && (
        <div
          className={
            breadcrumb.paneDescriptorId
              ? 'app-toolbar__breadcrumb app-toolbar__breadcrumb--pane'
              : 'app-toolbar__breadcrumb'
          }
        >
          {breadcrumb.projectSlug ? (
            <>
              <span
                className="app-toolbar__breadcrumb-link"
                {...activatable(
                  () =>
                    onNavigate({
                      type: 'project',
                      slug: breadcrumb.projectSlug as string,
                    }),
                  { role: 'link' },
                )}
              >
                {projects.find(
                  (project) => project.slug === breadcrumb.projectSlug,
                )?.name ?? breadcrumb.projectSlug}
              </span>
              {breadcrumb.layoutSlug && (
                <>
                  <span
                    className="app-toolbar__breadcrumb-sep"
                    aria-hidden="true"
                  >
                    ›
                  </span>
                  <LazyBoundary
                    load={loadLayoutSwitcher}
                    componentProps={{
                      projectSlug: breadcrumb.projectSlug,
                      layoutSlug: breadcrumb.layoutSlug,
                    }}
                    surface={{ id: 'layout-switcher', label: 'layouts' }}
                    pending={
                      <span className="app-toolbar__breadcrumb-current">
                        {breadcrumb.layoutSlug}
                      </span>
                    }
                    shareAcrossMounts
                  />
                </>
              )}
              {breadcrumb.paneDescriptorId && (
                <PaneCrumb
                  projectSlug={breadcrumb.projectSlug}
                  descriptorId={breadcrumb.paneDescriptorId}
                />
              )}
            </>
          ) : breadcrumb.section ? (
            <>
              <span
                className="app-toolbar__breadcrumb-link"
                // Inert without a route behind it — no role, no tab stop. The
                // old handler was already a no-op in that case; this stops it
                // also being an empty promise to a keyboard user.
                {...activatable(
                  breadcrumb.sectionRoot
                    ? () => onNavigate(breadcrumb.sectionRoot as NavigationView)
                    : undefined,
                  { role: 'link' },
                )}
              >
                {breadcrumb.section}
              </span>
              {breadcrumb.item && (
                <>
                  <span
                    className="app-toolbar__breadcrumb-sep"
                    aria-hidden="true"
                  >
                    ›
                  </span>
                  {breadcrumb.item.view ? (
                    <span
                      className="app-toolbar__breadcrumb-link"
                      {...activatable(
                        () =>
                          onNavigate(breadcrumb.item?.view as NavigationView),
                        { role: 'link' },
                      )}
                    >
                      {breadcrumb.item.label}
                    </span>
                  ) : (
                    <span
                      aria-current="page"
                      className="app-toolbar__breadcrumb-current"
                    >
                      {breadcrumb.item.label}
                    </span>
                  )}
                </>
              )}
              {breadcrumb.leaf && (
                <>
                  <span
                    className="app-toolbar__breadcrumb-sep"
                    aria-hidden="true"
                  >
                    ›
                  </span>
                  <span
                    aria-current="page"
                    className="app-toolbar__breadcrumb-current"
                  >
                    {breadcrumb.leaf}
                  </span>
                </>
              )}
            </>
          ) : null}
        </div>
      )}

      <div className="app-toolbar__spacer" />

      <CommandPaletteEntry />

      <HeaderActions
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
