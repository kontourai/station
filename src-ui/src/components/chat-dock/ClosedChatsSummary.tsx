import { useUiLabels } from '../../i18n/UiMessages';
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
export function closedChatsLabel(
  props: ChatFacts,
  text: ReturnType<typeof useUiLabels>,
) {
  const { needsYou = 0, working = 0, unread = 0 } = props;
  const said = [
    needsYou > 0 &&
      (needsYou === 1
        ? text`${needsYou} needs you`
        : text`${needsYou} need you`),
    working > 0 && text`${working} working`,
    unread > 0 && text`${unread} unread`,
  ].filter(Boolean);
  return [text('Chats'), ...said].join(', ');
}

export function ClosedChatsFacts(props: ChatFacts) {
  const text = useUiLabels();
  return (
    <span className="closed-chats">
      <MessageGlyph />
      <span aria-hidden="true">Chats</span>
      <span className="sr-only">{closedChatsLabel(props, text)}</span>
      <ChatsMark mark={chatsMark(props)} />
    </span>
  );
}
