import type { WorkspacePaneAvailabilityAction } from '@kontourai/station-contracts/workspace-pane-availability';
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { PlugGlyph } from '../components/icons/Glyph';
import { PaneChooserRow } from '../components/NavRow';
import { useStationExtensionsAccess } from '../components/registry/StationExtensionsAccess';
import { requestTroubleshoot } from '../lib/troubleshootEvents';
import { TurnedOffReason, TurnOnLayout } from './TurnOnLayout';
import {
  presentWorkspacePaneCatalogEntry,
  type WorkspacePaneAvailabilityCatalogEntry,
} from './workspacePaneAvailabilityPresentation';
import { builtinWorkspacePaneGlyph } from './workspacePaneGlyphs';
import './RegionEmptyChooser.css';
import './WorkspacePaneAvailabilityList.css';

export interface WorkspacePaneAvailabilityListProps {
  /** Every known catalog entry, including entries which cannot currently open. */
  entries: readonly WorkspacePaneAvailabilityCatalogEntry[];
  /** Opens an available pane; unavailable cards instead expose their explanation. */
  onSelect: (entry: WorkspacePaneAvailabilityCatalogEntry) => void;
  /** Receives only actions this surface can actually execute. */
  onAction?: (
    entry: WorkspacePaneAvailabilityCatalogEntry,
    action: WorkspacePaneAvailabilityAction,
  ) => string;
  /** Non-executable resolver actions remain explanatory guidance, not buttons. */
  canExecuteAction?: (
    entry: WorkspacePaneAvailabilityCatalogEntry,
    action: WorkspacePaneAvailabilityAction,
  ) => boolean;
  /** In-flight is the sole state in which a card or its actions are disabled. */
  isPending?: (entry: WorkspacePaneAvailabilityCatalogEntry) => boolean;
  /** A host can report that one exact catalog occurrence is already open. */
  isOpen?: (entry: WorkspacePaneAvailabilityCatalogEntry) => boolean;
  isInRail?: (entry: WorkspacePaneAvailabilityCatalogEntry) => boolean;
  onReviewExtensions?: () => void;
  'aria-label'?: string;
}

function WorkspacePaneAvailabilityCard({
  entry,
  onSelect,
  onAction,
  canExecuteAction,
  pending,
  open,
  inRail,
  onReviewExtensions,
}: {
  entry: WorkspacePaneAvailabilityCatalogEntry;
  onSelect: (entry: WorkspacePaneAvailabilityCatalogEntry) => void;
  onAction?: (
    entry: WorkspacePaneAvailabilityCatalogEntry,
    action: WorkspacePaneAvailabilityAction,
  ) => string;
  canExecuteAction?: (
    entry: WorkspacePaneAvailabilityCatalogEntry,
    action: WorkspacePaneAvailabilityAction,
  ) => boolean;
  pending: boolean;
  open: boolean;
  inRail: boolean;
  onReviewExtensions?: () => void;
}) {
  const ids = useId();
  const [expanded, setExpanded] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const PaneGlyph = builtinWorkspacePaneGlyph(entry.descriptor.renderer);
  const presentation = presentWorkspacePaneCatalogEntry(entry);
  const reviewActionAvailable = presentation.reviewExtensions;
  const isAvailable =
    presentation.state === 'available' && entry.instance !== undefined;
  const stateLabel = presentation.stateLabel;
  const reasonLabel = presentation.reasonLabel;
  const descriptionId = `${ids}-availability`;
  const nameId = `${ids}-name`;
  const stateId = `${ids}-state`;
  const explanationId = `${ids}-explanation`;
  const hasDescription =
    presentation.state !== 'available' && Boolean(entry.descriptor.description);

  const activateAction = () => {
    if (!presentation.action || !onAction) return;
    setActionNotice(onAction(entry, presentation.action));
  };

  const executableAction =
    !reviewActionAvailable &&
    presentation.action !== undefined &&
    presentation.actionLabel !== undefined &&
    canExecuteAction?.(entry, presentation.action) === true;
  // #4470: an outage, not a setup or permission state, can be diagnosed.
  // Extension access is a known cause with its own remedy above. Offered
  // beside the reason in the explanation, not in the action row, which holds
  // at most two actions (#3045).
  const troubleshootable =
    !isAvailable &&
    !open &&
    !reviewActionAvailable &&
    !presentation.pending &&
    presentation.state === 'temporarily-unavailable';

  if (isAvailable || open) {
    return (
      <li>
        <PaneChooserRow
          name={entry.descriptor.name}
          icon={PaneGlyph ? <PaneGlyph /> : <PlugGlyph />}
          state={open ? 'Showing' : inRail ? 'In rail' : 'Add'}
          disabled={open || pending}
          onSelect={() => onSelect(entry)}
        />
      </li>
    );
  }

  if (presentation.turnedOff) {
    const reason = (
      <span className="workspace-pane-availability-list__summary">
        <TurnedOffReason
          reasonLabel={reasonLabel}
          turnedOff={presentation.turnedOff}
        />
      </span>
    );
    return (
      <li className="workspace-pane-availability-list__card">
        <div className="workspace-pane-availability-list__body">
          <div className="workspace-pane-availability-list__heading">
            <span className="workspace-pane-availability-list__name">
              {entry.descriptor.name}
            </span>
            <span className="workspace-pane-availability-list__separator">
              {': '}
            </span>
            <span className="workspace-pane-availability-list__state">
              {stateLabel}
            </span>
          </div>
          {presentation.turnedOff.layout ? (
            <TurnOnLayout layout={presentation.turnedOff.layout}>
              {reason}
            </TurnOnLayout>
          ) : (
            reason
          )}
        </div>
      </li>
    );
  }

  return (
    <li className="workspace-pane-availability-list__card">
      <div className="workspace-pane-availability-list__body">
        <div className="workspace-pane-availability-list__heading">
          <span id={nameId} className="workspace-pane-availability-list__name">
            {entry.descriptor.name}
          </span>
          {/*
            station#1868. Two distinct problems lived here, and they need two
            different mechanisms — which is why this looks like belt and braces.

            1. Accessible names here are never hand-written `aria-label`
               compositions (a name ASSERTING a composition the DOM does not
               derive). Every named control uses `aria-labelledby` pointing at
               spans actually rendered, so the name cannot drift from what is
               on screen. (Name-from-content alone is not enough: the
               accessible-name algorithm joins adjacent inline elements with no
               separator, yielding "FilesAvailable".)

            2. The VISIBLE text still concatenated, because the name and state
               spans are adjacent with no text between them. That is what text
               selection, find-in-page, and any CSS-less render actually get.
               This separator is real text in the DOM to fix that, clipped from
               view by the same technique as `.background-tasks-banner__sr-status`
               because the layout already separates the two for sighted users.

            Do not "simplify" by deleting either one: without `aria-labelledby`
            the state toggle's name collapses; without the separator the
            textContent does.
          */}
          <span className="workspace-pane-availability-list__separator">
            {': '}
          </span>
          <button
            type="button"
            className="workspace-pane-availability-list__state-toggle"
            onClick={() => setExpanded((current) => !current)}
            disabled={pending}
            aria-busy={pending || undefined}
            aria-labelledby={`${nameId} ${stateId}`}
            aria-describedby={hasDescription ? descriptionId : undefined}
            aria-expanded={expanded}
            aria-controls={explanationId}
          >
            <span
              id={stateId}
              className="workspace-pane-availability-list__state"
            >
              {stateLabel}
            </span>
          </button>
        </div>
        {hasDescription && (
          <span
            id={descriptionId}
            className="workspace-pane-availability-list__summary"
          >
            {entry.descriptor.description}
          </span>
        )}
        {(reviewActionAvailable || executableAction) && (
          <div className="workspace-pane-availability-list__actions">
            {!isAvailable && reviewActionAvailable && onReviewExtensions && (
              <button
                type="button"
                className="workspace-pane-availability-list__remedy"
                onClick={() => onReviewExtensions()}
                disabled={pending}
              >
                Review and enable
              </button>
            )}
            {!isAvailable && executableAction && (
              <button
                type="button"
                className="workspace-pane-availability-list__remedy"
                onClick={activateAction}
                disabled={pending}
              >
                {presentation.actionLabel}
              </button>
            )}
          </div>
        )}
        {!isAvailable && (
          <div
            id={explanationId}
            className="workspace-pane-availability-list__explanation"
            hidden={!expanded}
          >
            <p>{reasonLabel}</p>
            {!reviewActionAvailable &&
              presentation.action &&
              presentation.actionLabel &&
              !executableAction && (
                <p>
                  {presentation.actionLabel} is not available from this screen.
                </p>
              )}
            {actionNotice && <p role="status">{actionNotice}</p>}
            {troubleshootable && (
              <button
                type="button"
                className="workspace-pane-availability-list__remedy workspace-pane-availability-list__troubleshoot"
                onClick={() =>
                  requestTroubleshoot({
                    code: `pane-${presentation.reasonCode}`,
                    message: `${entry.descriptor.name}: ${presentation.reasonLabel}`,
                  })
                }
                disabled={pending}
              >
                Troubleshoot
              </button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * Available panes use the same compact row as the dock chooser. Setup and
 * failure rows retain their explanation and any supported remedy.
 */
function PaneAvailabilityCards({
  entries,
  onSelect,
  onAction,
  canExecuteAction,
  isPending,
  isOpen,
  isInRail,
  onReviewExtensions,
  'aria-label': ariaLabel = 'Workspace panes',
}: WorkspacePaneAvailabilityListProps) {
  return (
    <ul className="workspace-pane-availability-list" aria-label={ariaLabel}>
      {entries.map((entry) => (
        <WorkspacePaneAvailabilityCard
          key={entry.instance?.instanceId ?? entry.descriptor.id}
          entry={entry}
          onSelect={onSelect}
          onAction={onAction}
          canExecuteAction={canExecuteAction}
          pending={isPending?.(entry) ?? false}
          open={isOpen?.(entry) ?? false}
          inRail={isInRail?.(entry) ?? false}
          onReviewExtensions={onReviewExtensions}
        />
      ))}
    </ul>
  );
}

function ExtensionReviewHost({
  registerReview,
}: {
  registerReview: (review: () => void) => () => void;
}) {
  const access = useStationExtensionsAccess();
  useLayoutEffect(
    () => registerReview(access.review),
    [registerReview, access.review],
  );
  return access.dialog;
}

export function WorkspacePaneAvailabilityList(
  props: WorkspacePaneAvailabilityListProps,
) {
  const review = useRef<(() => void) | null>(null);
  const registerReview = useCallback((callback: () => void) => {
    review.current = callback;
    return () => {
      if (review.current === callback) review.current = null;
    };
  }, []);
  const openReview = useCallback(() => review.current?.(), []);
  const needsReview =
    !props.onReviewExtensions &&
    props.entries.some(
      (entry) => presentWorkspacePaneCatalogEntry(entry).reviewExtensions,
    );
  return (
    <>
      <PaneAvailabilityCards
        {...props}
        onReviewExtensions={
          props.onReviewExtensions ?? (needsReview ? openReview : undefined)
        }
      />
      {needsReview && <ExtensionReviewHost registerReview={registerReview} />}
    </>
  );
}
