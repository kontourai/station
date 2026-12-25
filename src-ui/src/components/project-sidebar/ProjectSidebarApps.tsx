import { usePersonalLayoutsQuery } from '@kontourai/station-sdk';
import { useState } from 'react';
import { boardPath } from '../../app-shell/board-route';
import { resolveViewFromPath } from '../../app-shell/routing';
import { useOnline, useOnReconnect } from '../../hooks/useOnline';
import { useOwnFailure } from '../../hooks/useOwnFailure';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { Button } from '../Button';
import { LazyBoundary } from '../LazyBoundary';
import { HideableHeldReadNote } from '../notifications/HideableHeldReadNote';
import {
  HeldReadNote,
  ReadFailure,
  SkeletonBlock,
  SkeletonList,
  useRetainedReadFailure,
} from '../state';
import { usePendingUndoKeys } from '../undo/undoable-actions';
import { SIDEBAR_ICONS } from './nav-items';
import './ProjectSidebarBoards.css';

// Empty sidebars need Discover and the list read, but no row menus or mutations.
const loadBoards = () => import('./ProjectSidebarBoards');

const loadAppsLibrary = () =>
  import('../../views/apps/AppsLibrary').then((module) => ({
    default: module.AppsLibrary,
  }));

interface ProjectSidebarAppsProps {
  hideHeading?: boolean;
  collapsed: boolean;
  isMobile: boolean;
  navigate: (path: string) => void;
  /** Current route path; drives the active highlight. */
  activePath: string;
  onAfterNavigate?: () => void;
}

/** Where the Discover row goes: Apps › Discover. */
const DISCOVER_PATH = '/apps/discover';

/** The General Undo identity of one of the viewer's Boards (#4688). */
export const boardUndoKey = (slug: string) => `personal-board:${slug}`;

export function ProjectSidebarApps({
  hideHeading,
  collapsed,
  isMobile,
  navigate,
  activePath,
  onAfterNavigate,
}: ProjectSidebarAppsProps) {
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
  const ownFailure = useOwnFailure(Boolean(failure));
  // Offline with nothing held is neither empty nor loading: one "Offline" row
  // that asks again when the connection returns.
  const online = useOnline();
  const [libraryTrigger, setLibraryTrigger] =
    useState<HTMLButtonElement | null>(null);
  const appsEnabled = useSurfaceVisibilityFlags().has('apps-library');
  // Clear the trigger so re-enabling the preview leaves the library closed.
  if (!appsEnabled && libraryTrigger) setLibraryTrigger(null);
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

  const openBoard = (slug: string) => {
    navigate(boardPath(slug));
    if (isMobile) onAfterNavigate?.();
  };

  // The Discover row stands for the whole Apps page, Library included.
  const discoverCurrent = resolveViewFromPath(activePath).type === 'apps';

  const library = appsEnabled && libraryTrigger && (
    <LazyBoundary
      load={loadAppsLibrary}
      pending={<SkeletonBlock label="Opening your apps" />}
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

  return (
    <>
      {!hideHeading && (
        <div className="sidebar__section-label sidebar__section-label--boards">
          <span className="sidebar__section-label-text">Apps</span>
        </div>
      )}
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
      {/* One row at a row's height: the list answers with rows of that
          height or a one-line hint, so what follows it barely moves. */}
      {online &&
        boards === undefined &&
        (failure ? !ownFailure : isPending) && (
          <SkeletonList
            count={1}
            compact
            iconOnly={collapsed}
            label="Loading apps"
          />
        )}
      {online && failure && ownFailure && visibleRows.length === 0 && (
        <ReadFailure
          thing="apps"
          mark={collapsed ? 'rail' : 'glyph'}
          failure={failure}
          onRetry={() => void refetch()}
        />
      )}
      {!collapsed &&
        online &&
        Array.isArray(boards) &&
        !ownFailure &&
        visibleRows.length === 0 && (
          <p className="sidebar__boards-description">
            Apps you add get their own screen here.
          </p>
        )}

      {visibleRows.length > 0 && (
        <LazyBoundary
          load={loadBoards}
          shareAcrossMounts
          surface={{ id: 'sidebar-app-rows', label: 'apps' }}
          pending={
            <SkeletonList
              count={Math.min(visibleRows.length, 3)}
              iconOnly={collapsed}
              label="Loading apps"
            />
          }
          componentProps={{
            collapsed,
            isMobile,
            navigate,
            activePath,
            onAfterNavigate,
            rows,
            visibleRows,
            refetch,
          }}
        />
      )}
      {boards !== undefined && !collapsed && (
        <HideableHeldReadNote
          since={dataUpdatedAt}
          failed={ownFailure && Boolean(failure?.held && visibleRows.length)}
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
          {/* Without its name a second plus would read as New Project. */}
          {collapsed ? (
            SIDEBAR_ICONS.plugins
          ) : (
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
          )}
        </span>
        <span className="sidebar__project-name">Discover</span>
      </button>
      {library}
    </>
  );
}
