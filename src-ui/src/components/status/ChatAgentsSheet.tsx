// The Agents pane on a device with no side dock region: the same pane the
// desktop dock shows beside the chat, in the shared phone sheet. One list,
// one row component, wherever the chat is read.

import { useEffect, useId } from 'react';
import type { StationConnection } from '../../connections/station-connection';
import { useIsChildChatCovered } from '../chat-dock/ChildChatNavigationContext';
import { inItsPlace, latePart } from '../LazyBoundary';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import './ChatAgentsSheet.css';

const AgentsWorkspacePane = latePart(
  () =>
    import('../../workspace-panes/AgentsWorkspacePane').then((module) => ({
      default: module.AgentsWorkspacePane,
    })),
  inItsPlace('Agents'),
);

export function ChatAgentsSheet({
  chatId,
  station,
  returnFocusTarget,
  onClose,
}: {
  /** The chat's Station: a peer chat lists, and controls, the peer's work. */
  chatId?: string;
  station?: StationConnection;
  returnFocusTarget?: HTMLElement | null;
  onClose(): void;
}) {
  const titleId = useId();
  // Opening a subagent covers the chat with it; the sheet has done its job.
  const covered = useIsChildChatCovered();
  useEffect(() => {
    if (covered) onClose();
  }, [covered, onClose]);
  return (
    <ResponsiveDialogSurface
      layer="dialog"
      onClose={onClose}
      ariaLabelledBy={titleId}
      overlayClassName="chat-agents-sheet__overlay"
      panelClassName="chat-agents-sheet__panel"
      returnFocusTarget={returnFocusTarget}
    >
      <ResponsiveDialogHeader
        title="Agents"
        titleId={titleId}
        closeLabel="Close agents"
        onClose={onClose}
      />
      <div className="chat-agents-sheet__body">
        <AgentsWorkspacePane
          chatId={chatId}
          station={station}
          onNavigate={onClose}
        />
      </div>
    </ResponsiveDialogSurface>
  );
}
