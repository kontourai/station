import './ChatDockMobileOverflowSheet.css';
import { useContextPercentage } from '../conversation-stats/ContextPercentage';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import type { DockMoreAction } from './ChatDockHeaderMoreMenu';
import { ChatDockMobileConnection } from './ChatDockMobileConnection';
import type { ChatDockMobileOverflowActions } from './ChatDockMobileHeader';

const LEADING_ACTIONS = [
  'new-chat',
  'session-context',
  'browse-turns',
  'session-inventory',
  'conversation-stats',
  'panel-files',
  'panel-context',
];
const TRAILING_ACTIONS = [
  'open-chats',
  'browse-conversations',
  'turn-into-task',
  'conversation-history',
  'background-tasks',
  'open-project',
  'input-origin',
  'full-screen',
];

function orderedActions(
  actions: readonly DockMoreAction[],
  keys: readonly string[],
) {
  return keys.flatMap((key) => actions.filter((action) => action.key === key));
}

function ConversationStatsItem({
  stats,
  onSelect,
}: {
  stats: NonNullable<ChatDockMobileOverflowActions['conversationStats']>;
  onSelect: (trigger: HTMLButtonElement) => void;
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
      onClick={(event) => onSelect(event.currentTarget)}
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
 * The preview-off sheet keeps the original phone order while using the
 * actions shared with the desktop menu.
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
  const actions = overflow.actions;
  const renderAction = (action: DockMoreAction) => {
    if (action.key === 'input-origin') {
      return (
        <div
          key={action.key}
          className="composer-actions-menu__item"
          role="note"
        >
          {action.label}
        </div>
      );
    }
    if (action.key === 'conversation-stats') {
      return (
        overflow.conversationStats && (
          <ConversationStatsItem
            key={action.key}
            stats={overflow.conversationStats}
            onSelect={(trigger) =>
              run(() => action.onSelect(returnFocusTarget ?? trigger))
            }
          />
        )
      );
    }
    return (
      <button
        key={action.key}
        type="button"
        role={action.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
        {...(action.checked === undefined
          ? {}
          : { 'aria-checked': action.checked })}
        aria-haspopup={action.haspopup}
        aria-expanded={action.expanded ?? (action.haspopup ? false : undefined)}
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
    );
  };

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
        {orderedActions(actions, LEADING_ACTIONS).map(renderAction)}
        {showConnection && <ChatDockMobileConnection showLabel />}
        {actions.filter((action) => action.group === 'copy').map(renderAction)}
        {orderedActions(actions, TRAILING_ACTIONS).map(renderAction)}
        {actions
          .filter((action) => action.key.startsWith('switch-pane-'))
          .map(renderAction)}
        {orderedActions(actions, ['clear-project-scope', 'chat-settings']).map(
          renderAction,
        )}
      </div>
    </ResponsiveDialogSurface>
  );
}
