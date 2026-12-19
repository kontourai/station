/**
 * What a dock bar offers beside the chat's title, and in what order. One rule
 * for every bar that heads Chat: the classic dock header, the phone's bar
 * (which is also the minimised bar) and the Chat workspace header. They used
 * to decide separately and disagreed: an open chat on a phone had New chat
 * only inside its menu, a collapsed bar offered it only with no chat, and the
 * size control and the menu swapped places between two phone bars.
 *
 * | Dock      | Showing                  | Menu           | New chat | Size |
 * | --------- | ------------------------ | -------------- | -------- | ---- |
 * | collapsed | anything                 | a computer's   | yes      | yes  |
 * | open      | a chat                   | if it has rows | yes      | yes  |
 * | open      | a chat, inbox beside it  | if it has rows | no       | yes  |
 * | open      | the inbox list           | the list's own | no       | yes  |
 * | open      | the start composer       | if it has rows | no       | yes  |
 * | open      | nothing                  | if it has rows | yes      | yes  |
 *
 * Where the bar lacks New chat, the inbox on screen has its own or a start
 * composer is already open.
 *
 * The menu shows wherever it has a row to list, counted without the rows the
 * bar already draws (New chat, the size control), and nowhere else: a menu
 * button that opens nothing is never drawn. A draft therefore keeps the menu
 * for what does not need a chat: Chat settings, the region's other panes. The
 * inbox list has a menu of its own (search, filter, select), so the chat's
 * stands down there. A phone's collapsed bar offers only what starts a chat
 * or opens the dock.
 *
 * On a phone the controls run by use toward the trailing edge, where a thumb
 * rests: the menu, then New chat, then the size control in the corner. The
 * corner is the size control in every state (expand, full screen, restore),
 * so it never changes meaning, and neither it nor New chat beside it moves
 * when the menu comes or goes. A computer's bar keeps reading order: New
 * chat, the size control, the menu.
 */

/** What the dock's pane holds. */
export type DockChromeShowing =
  /** A conversation, a subagent of one, or an imported one. */
  | 'chat'
  /** The Chats list in place of a conversation (a phone, or a narrow dock). */
  | 'inbox'
  /** The blank New chat composer. */
  | 'start'
  /** No chat selected. */
  | 'none';

export interface DockChromeState {
  dock: 'collapsed' | 'open';
  showing: DockChromeShowing;
  maximized: boolean;
  /** False where there is no dock to size: the Chats page, a Chat layout. */
  canMaximize: boolean;
  /** The phone bar, as opposed to a computer's dock bar. */
  phone: boolean;
  /**
   * Whether the bar's menu lists at least one row in this state, once the rows
   * the bar already draws are left out.
   */
  menuHasRows: boolean;
  /**
   * The Chats list is open beside the conversation (a wide dock's inbox
   * column). It has New chat at its head, so the bar does not repeat it.
   */
  inboxBeside?: boolean;
}

export type DockChromeControl = 'menu' | 'newChat' | 'size';

export interface DockChromeActions {
  newChat: boolean;
  /** `expand` opens a collapsed dock at full size. */
  size: 'expand' | 'maximize' | 'restore' | null;
  menu: boolean;
  /**
   * The controls above that the bar draws, in the order it draws them. That
   * is also their order in the document, so focus and a screen reader meet
   * them as the eye does.
   */
  order: readonly DockChromeControl[];
}

export function dockChromeActions({
  dock,
  showing,
  maximized,
  canMaximize,
  phone,
  menuHasRows,
  inboxBeside = false,
}: DockChromeState): DockChromeActions {
  const open = dock === 'open';
  const offered = {
    menu: menuHasRows && showing !== 'inbox' && (open || !phone),
    newChat: open
      ? !inboxBeside && (showing === 'chat' || showing === 'none')
      : true,
    size: !canMaximize
      ? null
      : !open
        ? ('expand' as const)
        : maximized
          ? ('restore' as const)
          : ('maximize' as const),
  };
  const order: readonly DockChromeControl[] = phone
    ? ['menu', 'newChat', 'size']
    : ['newChat', 'size', 'menu'];
  return { ...offered, order: order.filter((control) => offered[control]) };
}

/** The size control's one name in every bar that draws it. */
export function dockSizeLabel(
  size: NonNullable<DockChromeActions['size']>,
): string {
  return size === 'restore' ? 'Restore chat size' : 'Full screen chat';
}
