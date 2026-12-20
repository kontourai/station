import { useOrchestrationSessionsQuery } from '@kontourai/station-sdk';
import { useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { Button } from '../Button';
import { LazyBoundary } from '../LazyBoundary';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import type { ChildChatTarget } from './ChildChatNavigationContext';
import { MobileSheetPending } from './MobileSheetPending';

const loadDetails = () =>
  import('./SessionContextSheet').then((module) => ({
    default: module.SessionContextSheet,
  }));
const loadWork = () =>
  import('./ChatDetailsWork').then((module) => ({
    default: module.ChatDetailsWork,
  }));

export function ChildChatActionsSheet({
  entry,
  trigger,
  onInbox,
  onClose,
}: {
  entry: ChildChatTarget;
  trigger: HTMLElement | null;
  onInbox(): void;
  onClose(): void;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const anchorRef = useRef<HTMLElement | null>(trigger);
  const host = useHostRequestAuthorityScope();
  const { connection, threadId } = entry;
  const local =
    host &&
    connection.requestScope?.authorityKey === host.authorityKey &&
    connection.apiBase === host.apiBase &&
    host.isCurrent() &&
    connection.requestScope.isCurrent() &&
    (!connection.station || connection.station.routeKind === 'host');
  const sessions = useOrchestrationSessionsQuery(
    {
      readTarget: connection.station,
      enabled: !!local && !entry.childId,
      retry: false,
    },
    connection.requestScope,
  );
  const canReadInventory =
    local &&
    !entry.childId &&
    sessions.isSuccess &&
    sessions.data.some((session) => session.threadId === threadId);
  if (detailsOpen && canReadInventory)
    return (
      <LazyBoundary
        load={loadDetails}
        pending={
          <MobileSheetPending
            label="Details"
            onClose={onClose}
            returnFocusTarget={trigger}
          />
        }
        componentProps={{
          anchorRef,
          returnFocusTarget: trigger,
          workspace: null,
          gitStatus: undefined,
          status: null,
          backgroundTasksRunning: 0,
          pendingMessages: 0,
          conversationId: null,
          details: {
            target: { intent: { section: 'work' }, revision: 0 },
            work: (
              <LazyBoundary
                load={loadWork}
                componentProps={{
                  sessionId: threadId,
                  messages: [],
                  hostInventory: true,
                  conversationCanMutate: false,
                  onCloseDetails: onClose,
                }}
                pending={null}
              />
            ),
          },
          onClose,
        }}
      />
    );
  return (
    <ResponsiveDialogSurface
      layer="popover"
      ariaLabel="Chat actions"
      onClose={onClose}
      historyMode="entry"
      returnFocusTarget={trigger}
      overlayClassName="composer-popover-overlay composer-popover-overlay--end"
      panelClassName="composer-popover-panel chat-dock__mobile-overflow-panel"
    >
      <ResponsiveDialogHeader
        title="Chat actions"
        onClose={onClose}
        closeLabel="Close actions menu"
      />
      <div
        role="menu"
        aria-label="Chat actions"
        className="composer-actions-menu__list"
      >
        <Button
          variant="ghost"
          role="menuitem"
          className="composer-actions-menu__item"
          disabled={!canReadInventory}
          onClick={() => setDetailsOpen(true)}
        >
          Details
        </Button>
        {!canReadInventory && (
          <small>
            {entry.childId
              ? 'This subagent reports a transcript only.'
              : sessions.isFetching
                ? 'Checking this session…'
                : 'Details are unavailable for this chat.'}
          </small>
        )}
        <Button
          variant="ghost"
          role="menuitem"
          className="composer-actions-menu__item"
          onClick={() => {
            onClose();
            onInbox();
          }}
        >
          Chats
        </Button>
        {/* New chat is on the bar beside this sheet's trigger
            (`dockChromeActions`), so it is not a row here too. */}
      </div>
    </ResponsiveDialogSurface>
  );
}
