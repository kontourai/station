import { useContext, useId } from 'react';
import { StationRunLabel } from '../StationRunLabel';
import type { ChatDockMobileHeaderProps } from './ChatDockMobileHeader';
import { ChatScopeLine } from './ChatScopeLine';
import { ChatsBackMark } from './ChatsBackMark';
import { chatsBehind } from './inbox-toggle-label';
import { MobileDockHeaderLeadingContext } from './MobileDockHeaderLeading';

/**
 * The phone bar while its own file loads, the first time a chat opens: the
 * chat's name and the way back, in the places `ChatDockMobileHeader` draws
 * them, so nothing moves when it arrives. The bar's menu and controls come
 * with it, and their room is kept so a long line is cut the same way. The Chats list's bar names itself and has no way back to draw.
 */
export function PendingMobileHeader({
  inboxActive = false,
  hasConversation = true,
  draftOpen = false,
  sessionTitle,
  identityLine,
  stationName,
  taskStation,
  agentIdentity,
  automationLabel,
  automationHeldReason,
  scope,
  sentFromApp,
  dockToggle,
  extentToggle,
  activeCount = 0,
  activeChatWorking = false,
  othersNeedYou = 0,
  unreadCount = 0,
  onToggleInbox,
}: Partial<ChatDockMobileHeaderProps>) {
  const leading = useContext(MobileDockHeaderLeadingContext);
  const chatsStatusId = useId();
  const behind = chatsBehind({
    needsYou: othersNeedYou,
    working: activeCount,
    frontWorking: activeChatWorking,
    unread: unreadCount,
  });
  const collapsed = dockToggle?.state === 'collapsed';
  const inChat = !inboxActive && hasConversation;
  // A collapsed bar without a chat is the list's own label, centred.
  if (collapsed && !inChat)
    return (
      <div
        className="chat-dock__header chat-dock__mobile-header"
        aria-hidden="true"
      />
    );
  // A minimised Task names only where it runs, as the full bar does.
  const task = collapsed && taskStation;
  const under = [
    automationLabel && 'Automation',
    automationHeldReason && 'Automation chat',
    agentIdentity && (identityLine || agentIdentity.name),
    sentFromApp && `Sent from ${sentFromApp}`,
  ]
    .filter(Boolean)
    .join(' · ');
  const eyebrow =
    task || stationName || under ? (
      <span className="chat-dock__mobile-eyebrow">
        {task ? (
          <StationRunLabel peerTask label={task} />
        ) : (
          <>
            {stationName && <StationRunLabel label={stationName} />}
            {stationName && under && ' · '}
            {under}
          </>
        )}
      </span>
    ) : null;
  // How many controls `dockChromeActions` gives this bar. Counted here because
  // this file loads with the page and that rule loads with the bar.
  const controls =
    (extentToggle ? 1 : 0) + (inboxActive ? 0 : collapsed || draftOpen ? 1 : 2);
  return (
    <div className="chat-dock__header chat-dock__mobile-header">
      <div className="chat-dock__mobile-leading">
        {leading}
        {inChat && (!collapsed || extentToggle) && (
          <button
            type="button"
            className="app-toolbar__icon-btn chat-dock__mobile-header-icon chats-back"
            aria-label="Chats"
            aria-describedby={behind.label ? chatsStatusId : undefined}
            title={
              behind.label ? `Back to chats, ${behind.label}` : 'Back to chats'
            }
            onClick={onToggleInbox}
          >
            <ChatsBackMark
              mark={behind.mark}
              status={behind.label}
              statusId={chatsStatusId}
            />
          </button>
        )}
      </div>
      <div className="chat-dock__mobile-identity">
        <span className="chat-dock__mobile-identity-lines">
          <span className="chat-dock__mobile-title chat-dock__mobile-title-text">
            {inboxActive ? 'Chats' : sessionTitle}
          </span>
          {inChat &&
            (scope ? (
              <ChatScopeLine scope={scope} labelOnly>
                {eyebrow}
              </ChatScopeLine>
            ) : (
              eyebrow
            ))}
        </span>
      </div>
      <div
        aria-hidden="true"
        style={{
          flex: 'none',
          width: `calc(${controls} * var(--touch-target-min))`,
        }}
      />
    </div>
  );
}
