import type { RefObject } from 'react';
import type { StationConnection } from '../../connections/station-connection';
import { AgentsWorkspacePane } from '../../workspace-panes/AgentsWorkspacePane';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import {
  type SessionContextCardProps,
  SessionContextRows,
} from './SessionContextCard';

/**
 * The session context card's rows behind its entry point: an anchored popover
 * under the header chip on a desktop dock too narrow for the card, a bottom
 * sheet (opened from the Chat actions sheet) on a phone. Back, Escape and the
 * backdrop close it through `ResponsiveDialogSurface`.
 */
export function SessionContextSheet({
  anchorRef,
  returnFocusTarget,
  onClose,
  runningWork,
  ...props
}: SessionContextCardProps & {
  anchorRef: RefObject<HTMLElement | null>;
  returnFocusTarget?: HTMLElement | null;
  runningWork?: { sessionId: string; station?: StationConnection };
  onClose: () => void;
}) {
  return (
    <ResponsiveDialogSurface
      layer="popover"
      ariaLabel="Details"
      onClose={onClose}
      historyMode="entry"
      anchorRef={anchorRef}
      returnFocusTarget={returnFocusTarget}
      overlayClassName="session-context-sheet-overlay"
      panelClassName="session-context-sheet-panel chat-details-sheet"
    >
      <ResponsiveDialogHeader
        title="Details"
        closeLabel="Close details"
        onClose={onClose}
      />
      <div className="session-context-card session-context-card--sheet">
        <SessionContextRows
          {...props}
          details={
            props.details && {
              ...props.details,
              runningWork: runningWork && (
                <AgentsWorkspacePane
                  station={runningWork.station}
                  runningFor={runningWork.sessionId}
                  onNavigate={onClose}
                />
              ),
            }
          }
          returnFocusTarget={returnFocusTarget}
          wrap={(action) => {
            onClose();
            action();
          }}
        />
      </div>
    </ResponsiveDialogSurface>
  );
}
