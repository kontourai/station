/**
 * The composer menu's side chat row (#5865, the Side chats preview), whole: one
 * row, **Open a side chat**, that opens a side chat of this chat. Whether it is
 * offered is decided in one place (`sideChatMenuRow` in `sideChat.ts`);
 * `ComposerActionsMenu` renders it when its host passes an action, and nothing
 * while the preview is off.
 */
export type SideChatMenuAction = {
  onSelect: () => void;
  /** Why it cannot run now; shown under the label in place of the hint. */
  disabledReason?: string;
};

export function SideChatMenuRow({
  action,
  run,
}: {
  action: SideChatMenuAction;
  /** The menu's own wrapper: closes the menu, then runs the action. */
  run: (action: () => void) => () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className="composer-actions-menu__item"
      disabled={Boolean(action.disabledReason)}
      onClick={run(action.onSelect)}
    >
      Open a side chat
      <span className="composer-actions-menu__item-hint">
        {/* The cost: a side chat's first message re-reads this chat. */}
        {action.disabledReason ?? 'Re-reads this chat'}
      </span>
    </button>
  );
}
