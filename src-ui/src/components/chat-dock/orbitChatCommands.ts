import type { DockMoreAction } from './ChatDockHeaderMoreMenu';

export function canPutInOrbit(chat: {
  flags: ReadonlySet<string>;
  /** The chat belongs to the Station this browser is signed in to. */
  hostConversation: boolean;
  canMutate: boolean;
  replay?: boolean;
  imported?: boolean;
  conversationId?: string;
}): boolean {
  return (
    chat.flags.has('standing-agents') &&
    chat.hostConversation &&
    chat.canMutate &&
    !chat.replay &&
    !chat.imported &&
    // An Orbit home chat is already in Orbit.
    !chat.conversationId?.startsWith('standing-agent:')
  );
}

/** Shared by the dock, its phone sheet and the Chat workspace menu. */
export function orbitChatCommands(
  onSelect?: () => void,
  /**
   * #5869: a held chat (one an automation rule started) keeps its messages,
   * so the row is listed disabled with this reason.
   */
  heldReason?: string,
): DockMoreAction[] {
  if (heldReason)
    return [
      {
        key: 'put-in-orbit',
        label: 'Put in Orbit…',
        disabled: true,
        disabledReason: heldReason,
        onSelect: () => {},
      },
    ];
  return onSelect
    ? [{ key: 'put-in-orbit', label: 'Put in Orbit…', onSelect }]
    : [];
}
