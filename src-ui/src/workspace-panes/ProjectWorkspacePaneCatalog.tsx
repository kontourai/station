import { WORKSPACE_BASIS_PANE_DESCRIPTOR_ID } from '@kontourai/station-basis-pane/workspace-basis-pane';
import { WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-browser-preview';
import { WORKSPACE_CHAT_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-chat-pane';
import {
  WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR_ID,
  WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID,
  WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR_ID,
} from '@kontourai/station-contracts/workspace-coding-panels';
import {
  WORKSPACE_PLAN_PANE_DESCRIPTOR_ID,
  WORKSPACE_READINESS_PANE_DESCRIPTOR_ID,
  WORKSPACE_TRUST_PANE_DESCRIPTOR_ID,
} from '@kontourai/station-contracts/workspace-evidence-panels';
import { WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-file-preview';
import type { WorkspacePaneAvailabilityAction } from '@kontourai/station-contracts/workspace-pane-availability';
import { WORKSPACE_PLUGIN_DRAFT_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-plugin-draft-pane';
import { WORKSPACE_SPATIAL_BOARD_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-spatial-board';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { PageCallout } from '../components/PageCallout';
import { Empty, ErrorState, SkeletonList } from '../components/state';
import { useDeviceSettings } from '../contexts/DeviceSettingsContext';
import { useRegionModelOptional } from '../contexts/RegionModelContext';
import { useIsMobile } from '../hooks/useIsMobile';
import { occupiedRegion } from '../regions/region-model';
import { regionSurfaceOfDescriptor } from '../regions/region-surface-panes';
import type { ResolvedWorkspacePaneCatalogEntry } from './resolvedWorkspacePaneCatalog';
import { WorkspacePaneAvailabilityList } from './WorkspacePaneAvailabilityList';
import { WorkspacePaneCatalogRefreshNotice } from './WorkspacePaneCatalogRefreshNotice';
import type { WorkspacePaneAvailabilityCatalogEntry } from './workspacePaneAvailabilityPresentation';
import { isProjectPlaceableWorkspacePane } from './workspacePaneHostAdmission';

const paneOrder = [
  WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID,
  WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR_ID,
  WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR_ID,
  WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR_ID,
  WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR_ID,
  WORKSPACE_CHAT_PANE_DESCRIPTOR_ID,
  WORKSPACE_PLAN_PANE_DESCRIPTOR_ID,
  WORKSPACE_SPATIAL_BOARD_PANE_DESCRIPTOR_ID,
];

const developerPaneIds = new Set([
  WORKSPACE_BASIS_PANE_DESCRIPTOR_ID,
  WORKSPACE_TRUST_PANE_DESCRIPTOR_ID,
  WORKSPACE_READINESS_PANE_DESCRIPTOR_ID,
]);

interface CatalogProps {
  entries: readonly ResolvedWorkspacePaneCatalogEntry[];
  loading: boolean;
  error: boolean;
  /**
   * The catalog holds an answer (fresh or cached). With `error`, it means a
   * background refresh failed rather than the first load. Defaults to
   * `entries.length > 0` for hosts that do not pass it.
   */
  hasData?: boolean;
  /** A refetch is in flight. */
  retrying?: boolean;
  onRetry: () => void;
  onSelect: (entry: WorkspacePaneAvailabilityCatalogEntry) => void;
  onAction: (
    entry: WorkspacePaneAvailabilityCatalogEntry,
    action: WorkspacePaneAvailabilityAction,
  ) => string;
  canExecuteAction: (
    entry: WorkspacePaneAvailabilityCatalogEntry,
    action: WorkspacePaneAvailabilityAction,
  ) => boolean;
  isOpen?: (entry: WorkspacePaneAvailabilityCatalogEntry) => boolean;
  onReviewExtensions?: () => void;
}

function CatalogContents({
  entries,
  loading,
  error,
  hasData = entries.length > 0,
  retrying = false,
  onRetry,
  onSelect,
  onAction,
  canExecuteAction,
  isOpen,
  onReviewExtensions,
}: CatalogProps) {
  const phone = useIsMobile();
  const { developerToolsEnabled } = useDeviceSettings();
  const regionModel = useRegionModelOptional();
  function placement(entry: WorkspacePaneAvailabilityCatalogEntry) {
    if (isOpen?.(entry)) return 'showing';
    if (!regionModel || !entry.instance) return 'available';
    const surface = regionSurfaceOfDescriptor(entry.descriptor.id);
    const region = surface
      ? occupiedRegion(regionModel.regions, surface)
      : undefined;
    if (!region) return 'available';
    const current = regionModel.regions[region];
    return current.visible && current.occupant === surface ? 'showing' : 'rail';
  }
  const defaultPanes: ResolvedWorkspacePaneCatalogEntry[] = [];
  const developerPanes: ResolvedWorkspacePaneCatalogEntry[] = [];
  for (const entry of entries) {
    if (phone && placement(entry) === 'showing') continue;
    const id = entry.descriptor.id;
    if (
      id === WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR_ID &&
      entry.availability.state === 'unsupported'
    )
      continue;
    if (
      developerPaneIds.has(id) ||
      (id === WORKSPACE_PLUGIN_DRAFT_PANE_DESCRIPTOR_ID &&
        entry.pluginManifestPresent !== true)
    ) {
      if (developerToolsEnabled) developerPanes.push(entry);
    } else {
      defaultPanes.push(entry);
    }
  }
  const order = (id: string) =>
    paneOrder.indexOf(id) + 1 || paneOrder.length + 1;
  defaultPanes.sort((a, b) => order(a.descriptor.id) - order(b.descriptor.id));

  if (loading && entries.length === 0) {
    return <SkeletonList count={2} label="Loading workspace panes" />;
  }
  // Only a catalog that never loaded is an error screen. A cached EMPTY list
  // whose refresh failed is still an answer: it gets the marker below.
  if (error && entries.length === 0 && !hasData) {
    return (
      <ErrorState
        title="Couldn't load panes"
        action={
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        }
      />
    );
  }
  // The picker's own title already names the noun ("Add workspace pane"), so
  // the label collapses to the family's shared phrasing (#192 ratchet) and the
  // description carries the only information the old "No workspace panes are
  // known…" label added.
  if (defaultPanes.length === 0 && developerPanes.length === 0) {
    return (
      <>
        {error ? (
          <WorkspacePaneCatalogRefreshNotice
            onRetry={onRetry}
            retrying={retrying}
          />
        ) : null}
        <Empty
          variant="compact"
          label="Nothing here yet"
          description="Station has not discovered any panes for this Project."
        />
      </>
    );
  }
  return (
    <>
      {/* #2345: `error` with a list on screen is a failed background
          refresh over a cached answer (#2319 keeps it). The list stays
          usable; this says it may be out of date. */}
      {error ? (
        <WorkspacePaneCatalogRefreshNotice
          onRetry={onRetry}
          retrying={retrying}
        />
      ) : null}
      {[
        { title: 'Workspace panes', panes: defaultPanes },
        { title: 'Developer panes', panes: developerPanes },
      ].map(
        ({ title, panes }) =>
          panes.length > 0 && (
            <div key={title}>
              {title === 'Developer panes' && <h3>{title}</h3>}
              <WorkspacePaneAvailabilityList
                entries={panes}
                aria-label={title}
                onSelect={onSelect}
                onAction={onAction}
                canExecuteAction={canExecuteAction}
                isOpen={(entry) => placement(entry) === 'showing'}
                isInRail={(entry) => placement(entry) === 'rail'}
                onReviewExtensions={onReviewExtensions}
              />
            </div>
          ),
      )}
    </>
  );
}

/**
 * The pane picker, mounted from BOTH `views/ProjectPage.tsx` and
 * `app-shell/ProjectLayoutRenderer.tsx` — two separately lazy-loaded routes.
 * The dock no longer mounts it: a region's "+" and an empty region's body
 * are `RegionEmptyChooser` (#2154), a registry-driven list rather than a
 * catalog dialog.
 *
 * #1616: it used to hand `ResponsiveDialogSurface` the project page's own
 * `project-page__modal-overlay`/`project-page__modal` classes, which are
 * defined in `views/ProjectPage.css` — a stylesheet only `ProjectPage.tsx`
 * imports, so Vite emits it in the project-page chunk. On
 * `/projects/:slug/layouts/:layout` that chunk never loads, and the overlay
 * fell back to `.responsive-surface-overlay` alone, which sets no `position`:
 * measured `position: static`, `display: block`, transparent background, laid
 * out at x=240 inside the pane instead of covering the 1440x900 viewport. The
 * catalog rendered inline and unstyled, shoving the layout down the page.
 *
 * `scripts/dialog-surface-class-guard.mjs` could not see it: that gate proves
 * a class is DEFINED in some stylesheet under `src-ui/src`, which says nothing
 * about whether the defining chunk is LOADED where the component renders.
 *
 * So this composes `Dialog` instead. Its `station-dialog__*` chrome lives in
 * the eagerly loaded `index.css` precisely so a dialog cannot depend on a
 * lazily imported stylesheet reaching it first — the reason given verbatim in
 * `Dialog`'s own docblock and in `ResponsiveDialogHeader`'s. Every route that
 * mounts this picker gets the overlay geometry by construction, and no rule
 * is duplicated to achieve it.
 */
export function ProjectWorkspacePaneModal({
  show,
  onClose,
  notice,
  title = 'Add a pane',
  subtitle,
  ...catalog
}: CatalogProps & {
  show: boolean;
  onClose: () => void;
  /**
   * One sentence about the last selection this picker could not complete
   * (#1596). The list stays interactive underneath it: a refusal is
   * information, not the end of the task, and one of the reasons
   * (`no-lease`) can resolve while the picker is still on screen.
   */
  notice?: string | null;
  /**
   * The dialog's name and the sentence under it. The defaults are the
   * layout picker's, which lists every known pane; a host that lists fewer
   * (as #2047's dock catalog did, until #2154) must say so here rather than
   * inherit a claim its list does not keep.
   */
  title?: string;
  subtitle?: string;
}) {
  if (!show) return null;
  return (
    <Dialog
      title={title}
      subtitle={subtitle}
      closeLabel="Close"
      size="lg"
      onClose={onClose}
      footer={<Button onClick={onClose}>Cancel</Button>}
    >
      {notice ? (
        <PageCallout
          calloutId="workspace-pane-open-refused"
          tone="warning"
          // `alert`, not `status`: this callout is MOUNTED by the click it
          // answers, and a polite region inserted already holding its text is
          // not reliably announced — which would leave a screen-reader user
          // with the "nothing happened" #1596 exists to close. The Browser
          // Preview launcher's refusal already uses `alert` for the same
          // reason.
          role="alert"
          ariaLabel="Workspace pane could not open"
        >
          {notice}
        </PageCallout>
      ) : null}
      <CatalogContents
        {...catalog}
        entries={catalog.entries.filter((entry) =>
          isProjectPlaceableWorkspacePane(entry.descriptor),
        )}
      />
    </Dialog>
  );
}
