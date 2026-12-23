import type { ReactNode, RefObject } from 'react';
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
  ...props
}: {
  anchorRef: RefObject<HTMLElement | null>;
  returnFocusTarget?: HTMLElement | null;
  onClose: () => void;
} & (
  | { task: ReactNode }
  | (SessionContextCardProps & {
      runningWork?: { sessionId: string; station?: StationConnection };
    })
)) {
  const runningWork = 'runningWork' in props ? props.runningWork : undefined;
  return (
    <ResponsiveDialogSurface
      layer="popover"
      ariaLabel="This chat"
      onClose={onClose}
      historyMode="entry"
      anchorRef={anchorRef}
      returnFocusTarget={returnFocusTarget}
      overlayClassName="session-context-sheet-overlay responsive-sheet"
      panelClassName="session-context-sheet-panel"
    >
      <ResponsiveDialogHeader
        title="This chat"
        closeLabel={
          'task' in props || props.details
            ? 'Close details'
            : 'Close chat context'
        }
        onClose={onClose}
      />
      <div className="session-context-card session-context-card--sheet">
        {'task' in props ? (
          props.task
        ) : (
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
            inventoryTrigger={returnFocusTarget}
            wrap={(action) => {
              onClose();
              action();
            }}
          />
        )}
      </div>
    </ResponsiveDialogSurface>
  );
}
