import type { ReactNode } from 'react';
import {
  APP_DESTINATION_REGISTRY,
  type DestinationDefinition,
  type DestinationIconId,
} from '../../app-shell/destination-registry';
import { resolveViewFromPath } from '../../app-shell/routing';
import { usePendingRouteSurfaceId } from '../../app-shell/useRoutePending';
import { useRegionModelOptional } from '../../contexts/RegionModelContext';
import { useShowSurfacePage } from '../../contexts/useShowSurface';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useUiLabels } from '../../i18n/UiMessages';
import { NavRow } from '../NavRow';
import { SIDEBAR_ICONS } from './nav-items';

const icons: Partial<Record<DestinationIconId, ReactNode>> = SIDEBAR_ICONS;

interface ProjectSidebarNavProps {
  collapsed: boolean;
  isMobile: boolean;
  navigate: (path: string) => void;
  /** Current route path; drives the active highlight. Defaults to the live URL
   *  so callers that don't track navigation state still work. */
  activePath?: string;
  currentPin?: boolean;
  onAfterNavigate?: () => void;
  /** Chats with something waiting on the person; 0 while that is not known. */
  chatsNeedYou: number;
  /** Without the Chats page, the Chats row opens the dock, by this. */
  onOpenDockChats: () => void;
  /** What that opens, in words. A side dock has no list. */
  dockChats: 'list in the dock' | 'dock';
}

/** A pointer or focus arriving on a row starts its page before the press. */
const warmRoute = (route: string) =>
  void import('../../app-shell/route-preload').then(
    (module) => module.preloadRoute(route),
    () => {},
  );

export function ProjectSidebarNav({
  collapsed,
  isMobile,
  navigate,
  activePath,
  currentPin,
  onAfterNavigate,
  chatsNeedYou,
  onOpenDockChats,
  dockChats,
}: ProjectSidebarNavProps) {
  const text = useUiLabels();
  const regionModel = useRegionModelOptional();
  const showSurfacePage = useShowSurfacePage();
  const activeDestination = APP_DESTINATION_REGISTRY.getDestinationForView(
    resolveViewFromPath(activePath ?? window.location.pathname),
  );
  // archive#3313: pass the live flags through — calling getSidebar with no
  // flags meant a previewFlag-gated destination could never appear here, even
  // after its preview (or the developer-tools setting) was enabled.
  const flags = useSurfaceVisibilityFlags();
  const sidebarDestinations = APP_DESTINATION_REGISTRY.getSidebar(flags);
  const pendingSurfaceId = usePendingRouteSurfaceId();

  const renderRow = (destination: DestinationDefinition) => {
    const label = text(destination.label());
    const isChats = destination.id === 'chats';
    const needYou = isChats ? chatsNeedYou : 0;
    // Chats keeps its row without its page: it opens the dock instead, and
    // says so, because every other row here opens a page.
    const opensDock = isChats && !flags.has('chat-workspace');
    const accessibleLabel = [
      label,
      needYou > 0 &&
        (needYou === 1
          ? text`${needYou} needs you`
          : text`${needYou} need you`),
      opensDock &&
        (dockChats === 'dock'
          ? text('opens the dock')
          : text('opens the list in the dock')),
    ]
      .filter(Boolean)
      .join(', ');
    const warm = opensDock ? undefined : () => warmRoute(destination.route);
    // A row backed by a `regionSurface` is a PLACE, like Home: pressing it
    // opens the surface as the page (`useShowSurfacePage` puts it in `main`
    // and the model navigates to `/`), so it is current exactly when `/` is
    // showing it. That is the same derivation `ProjectSidebar`'s Home row
    // reads (`main`'s occupant at `/`), so the two can never both be current:
    // `main` holds one surface. #1582 D4 made this row a pressed toggle
    // because it placed the surface in a DOCK beside whatever page was
    // current and never navigated; it now navigates, so it takes the
    // current-page state and no longer reports `aria-pressed`.
    const isCurrent = destination.regionSurface
      ? (activePath ?? window.location.pathname) === '/' &&
        regionModel?.regions.main.occupant === destination.regionSurface
      : activeDestination?.id === destination.id && !currentPin;
    // SHELL-05: the route chunk takes ~1.4 s to arrive on a cold destination, and
    // the row the user clicked said nothing for all of it. `pendingSurfaceId`
    // is the suspended route outlet itself, not a timer started at click, and
    // it is resolved through the same `getDestinationForView` that decides which
    // row is active — so a deep route marks its owning row rather than
    // nothing at all.
    const isPending = pendingSurfaceId === destination.id;
    return (
      <NavRow
        key={destination.id}
        className={`sidebar__nav-btn${isPending ? ' sidebar__nav-btn--pending' : ''}`}
        icon={destination.icon ? icons[destination.icon] : null}
        label={label}
        current={isCurrent}
        aria-busy={isPending || undefined}
        attention={collapsed && needYou > 0}
        count={(!collapsed && needYou) || null}
        onPointerEnter={warm}
        onFocus={warm}
        onClick={() => {
          if (opensDock) {
            onOpenDockChats();
            return;
          }
          // Pressing the current page again is a no-op placement: the model
          // re-selects the surface already in `main` and `/` is already the
          // route. From any other route it goes back to `/`, where the page is.
          if (destination.regionSurface)
            showSurfacePage(destination.regionSurface);
          else navigate(destination.route);
          if (isMobile) onAfterNavigate?.();
        }}
        title={collapsed ? label : undefined}
        aria-label={accessibleLabel}
        trailing={
          isPending ? (
            <span className="sidebar__nav-spinner" aria-hidden="true" />
          ) : null
        }
      />
    );
  };

  return (
    <div className="sidebar__nav">{sidebarDestinations.map(renderRow)}</div>
  );
}
