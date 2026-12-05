/**
 * The composer menu's side chat row (#5865, the Side chats preview), whole.
 * A chat offers one of two actions, never both: from an ordinary chat, start
 * a side chat of it; inside a side chat, add it to the chat it was asked
 * from. `ComposerActionsMenu` renders this one row when its host passes an
 * action, and nothing while the preview is off.
 */
export type SideChatMenuAction = {
  /**
   * `start` opens a side chat of this conversation. `add-to-parent` puts a
   * reference to this side chat into the parent chat's draft and returns
   * there; it never sends.
   */
  kind: 'start' | 'add-to-parent';
  onSelect: () => void;
  /** Why it cannot run now; shown under the label in place of the hint. */
  disabledReason?: string;
};

const ROWS = {
  // The hint is the cost: a side chat's first message re-reads this chat.
  start: { label: 'Ask in a side chat', hint: 'Re-reads this chat' },
  'add-to-parent': { label: 'Add to chat', hint: 'As a reference' },
} as const;

export function SideChatMenuRow({
  action,
  run,
}: {
  action: SideChatMenuAction;
  /** The menu's own wrapper: closes the menu, then runs the action. */
  run: (action: () => void) => () => void;
}) {
  const row = ROWS[action.kind];
  return (
    <button
      type="button"
      role="menuitem"
      className="composer-actions-menu__item"
      disabled={Boolean(action.disabledReason)}
      onClick={run(action.onSelect)}
    >
      {row.label}
      <span className="composer-actions-menu__item-hint">
        {action.disabledReason ?? row.hint}
      </span>
    </button>
  );
}
