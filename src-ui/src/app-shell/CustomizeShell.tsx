import type { MouseEvent, ReactNode } from 'react';
import { LazyBoundary } from '../components/LazyBoundary';
import { navigationStore } from '../contexts/navigation-store';
import { useIsMobile } from '../hooks/useIsMobile';
import { useLocale } from '../i18n/LocaleContext';
import type { StationSection } from '../types';
import './customize-shell.css';

// Lazy: the list reads every item's data, which first paint of any other
// route does not need.
export const loadCustomizeNav = () =>
  import('../views/customize/CustomizeNav').then((module) => ({
    default: module.CustomizeNav,
  }));

const loadStationNav = () =>
  import('../views/station/StationNav').then((module) => ({
    default: module.StationNav,
  }));

const CUSTOMIZE_NAV_SURFACE = { id: 'customize-nav', label: 'Customize' };
const STATION_NAV_SURFACE = { id: 'station-nav', label: 'Station' };

/**
 * The Customize page: its left list beside the routed page. The list
 * stays mounted while moving between items, so it does not reload or lose
 * its scroll on each click.
 *
 * The Station page borrows the same frame: its own left list (the Station's
 * two scopes) beside the routed section, with the same phone rule.
 *
 * Every route renders inside it, at the same place in the tree, so moving
 * between a Customize item and any other page keeps the departing page
 * mounted (held by the route's Suspense) while the arriving one loads. Off a
 * Customize item (`activeId` null) it draws no list and takes no box of its
 * own (`display: contents`), so the page lays out as if it were not there.
 */
export function CustomizeShell({
  activeId,
  stationSection = null,
  fill,
  children,
}: {
  /** The Customize item the routed page belongs to, or null for any other page. */
  activeId: string | null;
  /** The Station page's section, or null off the Station page. */
  stationSection?: StationSection | null;
  /** The routed page fills the height and scrolls inside itself. */
  fill: boolean;
  children: ReactNode;
}) {
  // On a phone the landing's list is the way in, so the left list is not
  // rendered (or loaded) there at all.
  const isMobile = useIsMobile();
  const className = [
    'customize-shell',
    activeId === null && stationSection === null
      ? 'customize-shell--off'
      : null,
    fill ? 'customize-shell--fill' : null,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div className={className}>
      {isMobile ? null : activeId !== null ? (
        <div className="customize-shell__nav">
          <LazyBoundary
            load={loadCustomizeNav}
            componentProps={{ activeId }}
            surface={CUSTOMIZE_NAV_SURFACE}
            pending={null}
            shareAcrossMounts
          />
        </div>
      ) : stationSection !== null ? (
        <div className="customize-shell__nav">
          <LazyBoundary
            load={loadStationNav}
            componentProps={{ section: stationSection }}
            surface={STATION_NAV_SURFACE}
            pending={null}
            shareAcrossMounts
          />
        </div>
      ) : null}
      <div className="customize-shell__main">{children}</div>
    </div>
  );
}

/**
 * The way back to the Customize landing from an item. On a phone the list is
 * hidden, so this eyebrow is the only way back from an item without the
 * drawer. A view that publishes its own eyebrow replaces it.
 */
function CustomizeEyebrow() {
  const locale = useLocale();
  return (
    <a
      href="/customize"
      {...locale.textProps}
      className="page__label-link"
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return;
        event.preventDefault();
        navigationStore.navigate('/customize');
      }}
    >
      {locale.ui('Customize')}
    </a>
  );
}

/** Every Customize item's page frame names this eyebrow (`page-frame-registry`). */
export const CUSTOMIZE_EYEBROW = <CustomizeEyebrow />;
