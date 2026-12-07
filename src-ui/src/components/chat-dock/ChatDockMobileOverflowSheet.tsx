import './ChatDockMobileOverflowSheet.css';
import { useContextPercentage } from '../conversation-stats/ContextPercentage';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { groupDockMoreActions } from './ChatDockHeaderMoreMenu';
import { ChatDockMobileConnection } from './ChatDockMobileConnection';
import type { ChatDockMobileOverflowActions } from './ChatDockMobileHeader';

function ConversationStatsItem({
  stats,
  onSelect,
}: {
  stats: NonNullable<ChatDockMobileOverflowActions['conversationStats']>;
  onSelect: () => void;
}) {
  const percentage = useContextPercentage(stats);
  const share =
    percentage === null ? null : `Context ${Math.round(percentage)}% used`;
  return (
    <button
      type="button"
      role="menuitem"
      className="composer-actions-menu__item"
      aria-haspopup="dialog"
      // Named explicitly: an inline hint's text joins the label's with no
      // separator in the computed name.
      aria-label={share ? `Conversation stats — ${share}` : undefined}
      onClick={onSelect}
    >
      Conversation stats
      {share && (
        <span className="composer-actions-menu__item-hint" aria-hidden="true">
          {share}
        </span>
      )}
    </button>
  );
}

/**
 * The mobile header's overflow sheet.
 *
 * Split out of `ChatDockMobileHeader` and lazy-loaded purely so it stays out of
 * the entry chunk: it only renders behind a tap, and `origin/main` was already
 * within ~200 gzip bytes of the budget in `scripts/ui-bundle-budget.mjs`. Same
 * reasoning as App.tsx's lazy overlays.
 *
 * Its rows are the shared chat action list (`buildChatActions`), grouped and
 * headed by the same `groupDockMoreActions` the desktop ⋯ menu uses; this
 * component adds none of its own.
 */
export function ChatDockMobileOverflowSheet({
  overflow,
  showConnection,
  returnFocusTarget,
  onClose,
}: {
  overflow: ChatDockMobileOverflowActions;
  showConnection?: boolean;
  returnFocusTarget?: HTMLElement | null;
  onClose: () => void;
}) {
  const run = (action: () => void) => {
    onClose();
    action();
  };
  const rows = groupDockMoreActions(overflow.actions);

  return (
    <ResponsiveDialogSurface
      layer="popover"
      ariaLabel="Chat actions"
      onClose={onClose}
      historyMode="entry"
      returnFocusTarget={returnFocusTarget}
      overlayClassName="composer-popover-overlay composer-popover-overlay--end"
      panelClassName="composer-popover-panel chat-dock__mobile-overflow-panel"
    >
      <ResponsiveDialogHeader
        title="Actions"
        closeLabel="Close actions menu"
        onClose={onClose}
      />
      <div
        className="composer-actions-menu__list"
        role="menu"
        aria-label="Chat actions"
      >
        {rows.map((action) => {
          const separator = action.separatorBefore ? (
            <hr className="chat-dock__mobile-overflow-rule" />
          ) : null;
          const heading = action.heading ? (
            <div
              className="chat-dock__mobile-overflow-heading"
              role="presentation"
            >
              {action.heading}
            </div>
          ) : null;
          if (action.key === 'input-origin')
            return (
              <div key={action.key}>
                {separator}
                {heading}
                <div className="composer-actions-menu__item" role="note">
                  {action.label}
                </div>
              </div>
            );
          if (
            action.key === 'conversation-stats' &&
            !overflow.conversationStats
          )
            return null;
          return (
            <div key={action.key}>
              {separator}
              {heading}
              {action.key === 'conversation-stats' &&
              overflow.conversationStats ? (
                <ConversationStatsItem
                  stats={overflow.conversationStats}
                  onSelect={() =>
                    run(() => action.onSelect(returnFocusTarget as HTMLElement))
                  }
                />
              ) : (
                <button
                  type="button"
                  role={
                    action.checked === undefined
                      ? 'menuitem'
                      : 'menuitemcheckbox'
                  }
                  {...(action.checked === undefined
                    ? {}
                    : { 'aria-checked': action.checked })}
                  aria-haspopup={action.haspopup}
                  aria-expanded={
                    action.expanded ?? (action.haspopup ? false : undefined)
                  }
                  aria-label={action.ariaLabel}
                  className="composer-actions-menu__item"
                  disabled={action.disabled}
                  onClick={(event) => {
                    const trigger = returnFocusTarget ?? event.currentTarget;
                    run(() => action.onSelect(trigger));
                  }}
                >
                  {action.label}
                  {action.hint && (
                    <span
                      className="composer-actions-menu__item-hint"
                      aria-hidden={action.ariaLabel ? true : undefined}
                    >
                      {action.hint}
                    </span>
                  )}
                </button>
              )}
            </div>
          );
        })}
        {showConnection && <ChatDockMobileConnection showLabel />}
      </div>
    </ResponsiveDialogSurface>
  );
}
