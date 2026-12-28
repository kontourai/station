/** A sentence for the panel button's tooltip. The inbox toggle uses a shorter count. */
export const chatsWorking = (count: number) =>
  `${count} ${count === 1 ? 'chat is' : 'chats are'} working`;

/**
 * The inbox toggle's name, the one control that shows and hides the inbox
 * for a keyboard or a screen reader. It carries what the inbox is holding —
 * chats working, chats that need you, unread replies — so its one mark
 * (`chatsMark`) and a fold never hide that something is waiting. The Coding
 * layout's folded edge is a pointer-only shortcut with the same words as its
 * tooltip.
 *
 * "Need you" is named only while the inbox is hidden: open, the rows say it.
 * Working and unread are named in both states.
 */
export function inboxToggleLabel(
  isInboxOpen: boolean,
  needsYou = 0,
  working = 0,
  unread = 0,
): string {
  const facts = [
    working > 0 ? `${working} working` : null,
    !isInboxOpen && needsYou > 0
      ? `${needsYou} need${needsYou === 1 ? 's' : ''} you`
      : null,
    unread > 0 ? `${unread} unread` : null,
  ].filter(Boolean);
  const verb = isInboxOpen ? 'Hide chats' : 'Show chats';
  return facts.length > 0 ? `${verb}, ${facts.join(', ')}` : verb;
}

/** What the one mark on a button that opens the chats stands for. */
export type ChatsMarkKind = 'needs-you' | 'working' | 'unread';

/**
 * One rule for every such button (the closed list's, the closed dock's, a
 * phone's Back): what matters most is drawn, by `ChatsMark`, and nothing else.
 */
export function chatsMark({
  needsYou = 0,
  working = 0,
  unread = 0,
}: {
  needsYou?: number;
  working?: number;
  unread?: number;
}): ChatsMarkKind | undefined {
  if (needsYou > 0) return 'needs-you';
  if (working > 0) return 'working';
  return unread > 0 ? 'unread' : undefined;
}

/**
 * What a phone's Back to Chats arrow says about the chats behind the one on
 * screen (`ChatsBackMark`): one mark for what matters most, and all of it in
 * words. The chat on screen is in none of the numbers: `working` counts every
 * working chat, so it is taken out when it is among them (`frontWorking`).
 */
export function chatsBehind({
  needsYou,
  working,
  frontWorking,
  unread,
}: {
  needsYou: number;
  working: number;
  frontWorking: boolean;
  unread: number;
}): { mark: ChatsMarkKind | undefined; label: string | undefined } {
  const busy = Math.max(0, working - (frontWorking ? 1 : 0));
  const facts = [
    { count: needsYou, one: 'needs you', more: 'need you' },
    { count: busy, one: 'working', more: 'working' },
    { count: unread, one: 'has new replies', more: 'have new replies' },
  ]
    .filter(({ count }) => count > 0)
    .map(({ count, one, more }, index) =>
      [
        count,
        ...(index === 0 ? ['other', count === 1 ? 'chat' : 'chats'] : []),
        count === 1 ? one : more,
      ].join(' '),
    );
  return {
    mark: chatsMark({ needsYou, working: busy, unread }),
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
    working > 0 ? `${working} ${working === 1 ? 'chat' : 'chats'} working` : '',
    unread > 0 ? `${unread} unread` : '',
  ].filter(Boolean);
  return facts.length > 0 ? facts.join(', ') : undefined;
}
