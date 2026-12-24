import { withShortcutHint } from '../../contexts/KeyboardShortcutsContext';
import { useShortcutDisplay } from '../../hooks/useKeyboardShortcut';
import { NewChatAction } from '../NewChatAction';
import type { ChatDockWorkspaceControls as Controls } from './ChatDockHeader';

/**
 * The bar's ONE labelled action (#3239): New. "Open"
 * sat beside it as a second labelled button for the same noun; it is a row
 * of the ⋯ menu now ("Open chat…", with its chord), where the rest of the
 * dock's commands already live.
 */
export function ChatDockWorkspaceActions({
  onNewChat,
  iconOnly = false,
}: Pick<Controls, 'onNewChat'> & {
  /**
   * Icon-only, named and tipped (#3046): in a bar that names the pane (the
   * Coding workbench), New keeps its glyph and gives up its word, so the
   * title keeps the width. There is no Open here either: the inbox sits
   * beside Chat and lists the chats to open.
   */
  iconOnly?: boolean;
}) {
  const newShortcut = useShortcutDisplay('dock.newChat');
  return (
    <div
      className={`chat-dock__tab-actions${iconOnly ? ' chat-dock__tab-actions--icons' : ''}`}
    >
      <NewChatAction
        className={`chat-dock__new${iconOnly ? ' chat-dock__new--icon' : ''}`}
        iconOnly={iconOnly}
        onClick={onNewChat}
        title={withShortcutHint('New chat', 'dock.newChat', () => newShortcut)}
      >
        New
      </NewChatAction>
    </div>
  );
}
