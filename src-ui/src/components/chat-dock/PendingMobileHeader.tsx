import { useContext } from 'react';
import { ArrowLeftGlyph } from '../icons/Glyph';
import type { ChatDockMobileHeaderProps } from './ChatDockMobileHeader';
import { MobileDockHeaderLeadingContext } from './MobileDockHeaderLeading';

/**
 * The phone bar while its own file loads, the first time a chat opens: the
 * chat's name and the way back, in the places `ChatDockMobileHeader` draws
 * them, so nothing moves when it arrives. The bar's menu and controls come
 * with it. The Chats list's bar names itself and has no way back to draw.
 */
export function PendingMobileHeader({
  inboxActive = false,
  hasConversation = true,
  sessionTitle,
  identityLine,
  stationName,
  agentIdentity,
  dockToggle,
  extentToggle,
  onToggleInbox,
}: Partial<ChatDockMobileHeaderProps>) {
  const leading = useContext(MobileDockHeaderLeadingContext);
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
  const under = [
    stationName,
    agentIdentity && (identityLine || agentIdentity.name),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="chat-dock__header chat-dock__mobile-header">
      <div className="chat-dock__mobile-leading">
        {leading}
        {inChat && (!collapsed || extentToggle) && (
          <button
            type="button"
            className="app-toolbar__icon-btn chat-dock__mobile-header-icon chats-back"
            aria-label="Chats"
            title="Back to chats"
            onClick={onToggleInbox}
          >
            <span className="chats-back__glyph">
              <ArrowLeftGlyph />
            </span>
          </button>
        )}
      </div>
      <div className="chat-dock__mobile-identity">
        <span className="chat-dock__mobile-identity-lines">
          <span className="chat-dock__mobile-title chat-dock__mobile-title-text">
            {inboxActive ? 'Chats' : sessionTitle}
          </span>
          {inChat && under && (
            <span className="chat-dock__mobile-eyebrow">{under}</span>
          )}
        </span>
      </div>
    </div>
  );
}
