import { MessageGlyph, SidebarGlyph } from '../icons/Glyph';
import { ChatsMark } from './ChatsMark';
import { chatsMark } from './inbox-toggle-label';

interface ChatFacts {
  needsYou?: number;
  working?: number;
  unread?: number;
}

/**
 * What the closed chat list says on the button that opens it. The button's own
 * name (`inboxToggleLabel`) says more, so this is hidden from a reader.
 */
export function ClosedChatsSummary(props: ChatFacts) {
  return (
    <span className="closed-chats" aria-hidden="true">
      <SidebarGlyph />
      Chats
      <ChatsMark mark={chatsMark(props)} />
    </span>
  );
}

/** The closed dock's own words. A reader hears all that the mark sums up. */
export function closedChatsLabel(props: ChatFacts) {
  const { needsYou = 0, working = 0, unread = 0 } = props;
  const said = [
    needsYou > 0 && `${needsYou} need${needsYou === 1 ? 's' : ''} you`,
    working > 0 && `${working} working`,
    unread > 0 && `${unread} unread`,
  ].filter(Boolean);
  return ['Chats', ...said].join(', ');
}

export function ClosedChatsFacts(props: ChatFacts) {
  return (
    <span className="closed-chats">
      <MessageGlyph />
      <span aria-hidden="true">Chats</span>
      <span className="sr-only">{closedChatsLabel(props)}</span>
      <ChatsMark mark={chatsMark(props)} />
    </span>
  );
}
