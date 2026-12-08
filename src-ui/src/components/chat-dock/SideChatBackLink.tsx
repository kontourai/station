import '../InlineLink.css';

/**
 * A side chat's way back to the chat it was asked from (#5865, the Side
 * chats preview), whole: the link in the chat header, and its row in the
 * phone's Chat actions sheet, where the header has no room for it. Each host
 * renders one of these when the dock passes a parent, and nothing otherwise.
 */
export interface SideChatParentLink {
  /** The parent chat's title, as the header and the lists name it. */
  title: string;
  onOpen: () => void;
}

/** The header's link. It takes the shared link look and adds no style. */
export function SideChatBackLink({ parent }: { parent: SideChatParentLink }) {
  return (
    // An item of the header's context line, ahead of the agent and engine, so
    // they step aside before the way back does.
    <span className="chat-dock__active-identity-agent">
      <button type="button" className="inline-link" onClick={parent.onOpen}>
        Back to {parent.title}
      </button>
    </span>
  );
}

/** The same way back as a row of the phone's Chat actions sheet. */
export function SideChatBackMenuRow({
  parent,
  run,
}: {
  parent: SideChatParentLink;
  /** The sheet's own wrapper: closes the sheet, then runs the action. */
  run: (action: () => void) => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className="composer-actions-menu__item"
      onClick={() => run(parent.onOpen)}
    >
      Back to parent chat
      <span className="composer-actions-menu__item-hint">{parent.title}</span>
    </button>
  );
}
