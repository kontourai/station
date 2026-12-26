/** "3 chats are working", the one way every bar and button says it. */
export const chatsWorking = (count: number, other = '') =>
  `${count} ${other}${count === 1 ? 'chat is' : 'chats are'} working`;

/** "3 unread chats": what the number beside a phone's way back counts. */
const chatsUnread = (count: number) =>
  `${count} unread ${count === 1 ? 'chat' : 'chats'}`;

/**
 * The inbox toggle's name, the one control that shows and hides the inbox
 * for a keyboard or a screen reader. It carries what the inbox is holding —
 * chats working, chats that need you, unread replies — so the badge it wears
 * and a fold never hide that something is waiting. The Coding layout's folded
 * edge is a pointer-only shortcut with the same words as its tooltip.
 *
 * "Need you" is named only while the inbox is hidden: open, the rows say it.
 * Working and unread are named in both states. How many work is said here and
 * nowhere drawn as a number: the one number on a screen is the bell's.
 */
export function inboxToggleLabel(
  isInboxOpen: boolean,
  needsYou = 0,
  working = 0,
  unread = 0,
): string {
  const facts = [
    working > 0 ? chatsWorking(working) : null,
    !isInboxOpen && needsYou > 0
      ? `${needsYou} need${needsYou === 1 ? 's' : ''} you`
      : null,
    unread > 0 ? chatsUnread(unread) : null,
  ].filter(Boolean);
  const verb = isInboxOpen ? 'Hide chats' : 'Show chats';
  return facts.length > 0 ? `${verb}, ${facts.join(', ')}` : verb;
}

/**
 * What a phone's Back to Chats arrow says about the chats behind the one on
 * screen (`ChatsBackMark`): how many of them are working, and the replies not
 * read yet. `working` counts every working chat, so the one on screen is taken
 * out when it is among them (`frontWorking`): its own status is in front of
 * the person already, and a mark that lit for it said nothing about the rest.
 */
export function chatsBehind(
  working: number,
  frontWorking: boolean,
  unread: number,
): { working: number; label: string | undefined } {
  const behind = Math.max(0, working - (frontWorking ? 1 : 0));
  const facts = [
    behind > 0 ? chatsWorking(behind, 'other ') : '',
    unread > 0 ? chatsUnread(unread) : '',
  ].filter(Boolean);
  return {
    working: behind,
    label: facts.length > 0 ? facts.join(', ') : undefined,
  };
}

/**
 * The same facts for a control with no inbox toggle beside it: the dock's
 * More trigger on a side dock or a collapsed bar. `undefined` when there is
 * nothing to say.
 */
export function workingChatsLabel(
  working: number,
  unread: number,
): string | undefined {
  const facts = [
    working > 0 ? chatsWorking(working) : '',
    unread > 0 ? chatsUnread(unread) : '',
  ].filter(Boolean);
  return facts.length > 0 ? facts.join(', ') : undefined;
}
