import './ChatDockMobileOverflowSheet.css';
import { Button } from '../Button';
import { requestTurnBrowser } from '../chat/transcript-turn-browser-events';
import { useContextPercentage } from '../conversation-stats/ContextPercentage';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { ChatDockMobileConnection } from './ChatDockMobileConnection';
import type { ChatDockMobileOverflowActions } from './ChatDockMobileHeader';
import { SideChatBackMenuRow } from './SideChatBackLink';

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
      // Named explicitly, like Clear project scope: an inline hint's text
      // joins the label's with no separator in the computed name.
      aria-label={share ? `Usage — ${share}` : undefined}
      onClick={onSelect}
    >
      Usage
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
 */
export function ChatDockMobileOverflowSheet({
  overflow,
  projectScope,
  showConnection,
  onNewChat,
  returnFocusTarget,
  onClose,
}: {
  overflow: ChatDockMobileOverflowActions;
  showConnection?: boolean;
  onNewChat?: () => void;
  /** Folded out of the bar at #3309 review SF-2 — see ChatDockMobileHeader. */
  projectScope?: { name: string; onClear: () => void };
  returnFocusTarget?: HTMLElement | null;
  onClose: () => void;
}) {
  const { onOpenInbox, onBrowseConversations } = overflow;
  const run = (action: () => void) => {
    onClose();
    action();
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
        {overflow.sideChatParent && (
          <SideChatBackMenuRow parent={overflow.sideChatParent} run={run} />
        )}
        {onNewChat && (
          <button
            type="button"
            role="menuitem"
            className="composer-actions-menu__item"
            onClick={() => run(onNewChat)}
          >
            New chat
          </button>
        )}
        {overflow.onOpenSessionContext && (
          <button
            type="button"
            role="menuitem"
            className="composer-actions-menu__item"
            aria-haspopup="dialog"
            onClick={() =>
              run(() =>
                overflow.onOpenSessionContext?.(returnFocusTarget ?? null),
              )
            }
          >
            {overflow.sessionContextStatus
              ? `This chat — ${overflow.sessionContextStatus}`
              : 'This chat'}
          </button>
        )}
        {overflow.sessionInventory && (
          <Button
            variant="ghost"
            role="menuitem"
            className="composer-actions-menu__item"
            aria-haspopup="dialog"
            onClick={() =>
              run(() =>
                requestTurnBrowser(overflow.sessionInventory!.chatStoreId),
              )
            }
          >
            Browse turns
          </Button>
        )}
        {overflow.onOpenInventory && (
          <button
            type="button"
            role="menuitem"
            className="composer-actions-menu__item"
            aria-haspopup="dialog"
            onClick={(event) => {
              const trigger = returnFocusTarget ?? event.currentTarget;
              run(() => overflow.onOpenInventory?.(trigger));
            }}
          >
            Chat inventory
          </button>
        )}
        {overflow.conversationStats && (
          <ConversationStatsItem
            stats={overflow.conversationStats}
            onSelect={() => run(overflow.conversationStats!.onOpen)}
          />
        )}
        {(overflow.panelActions ?? []).map((action) => (
          <button
            key={action.key}
            type="button"
            role="menuitemcheckbox"
            aria-checked={Boolean(action.checked)}
            className="composer-actions-menu__item"
            onClick={(event) => {
              const trigger = returnFocusTarget ?? event.currentTarget;
              run(() => action.onSelect(trigger));
            }}
          >
            {action.label}
          </button>
        ))}
        {showConnection && <ChatDockMobileConnection showLabel />}
        {/* Desktop More-menu parity first, like the desktop menu's own order:
            identities are occasionally needed for paste, never read
            continuously, and a coarse device has no tooltip to carry them. */}
        {(overflow.copyActions ?? []).map((action) => (
          <button
            key={action.key}
            type="button"
            role="menuitem"
            className="composer-actions-menu__item"
            disabled={action.disabled}
            aria-haspopup={action.haspopup}
            onClick={(event) => {
              const trigger = returnFocusTarget ?? event.currentTarget;
              run(() => action.onSelect(trigger));
            }}
          >
            {action.label}
          </button>
        ))}
        {onOpenInbox && (
          <button
            type="button"
            role="menuitem"
            className="composer-actions-menu__item"
            onClick={() => run(onOpenInbox)}
          >
            Chats
          </button>
        )}
        {onBrowseConversations && (
          <button
            type="button"
            role="menuitem"
            className="composer-actions-menu__item"
            onClick={() => run(onBrowseConversations)}
          >
            Browse all conversations
          </button>
        )}
        {overflow.onTurnIntoTask && (
          <button
            type="button"
            role="menuitem"
            className="composer-actions-menu__item"
            onClick={() => run(overflow.onTurnIntoTask!)}
          >
            {overflow.turnIntoTaskLabel ?? 'New Task from this'}
          </button>
        )}
        {overflow.onOpenConversationHistory && (
          <button
            type="button"
            role="menuitem"
            className="composer-actions-menu__item"
            onClick={() => run(overflow.onOpenConversationHistory!)}
          >
            History
          </button>
        )}
        {overflow.onOpenBackgroundTasks && (
          <button
            type="button"
            role="menuitem"
            className="composer-actions-menu__item"
            aria-haspopup="dialog"
            onClick={() => run(overflow.onOpenBackgroundTasks!)}
          >
            {(overflow.backgroundTasksRunningCount ?? 0) > 0
              ? `Background tasks — ${overflow.backgroundTasksRunningCount} running${overflow.backgroundTasksLimited ? ' shown' : ''}`
              : 'Background tasks'}
          </button>
        )}
        {overflow.onOpenProject && (
          <button
            type="button"
            role="menuitem"
            className="composer-actions-menu__item"
            onClick={() =>
              run(
                overflow.onOpenProject as NonNullable<
                  typeof overflow.onOpenProject
                >,
              )
            }
          >
            Open project
            {overflow.openProjectName && (
              /* NOT aria-hidden, unlike the Clear-project-scope hint below:
                 that item has an explicit `aria-label` this would fight, while
                 this one takes its accessible name from its text, so the
                 project reaches a screen reader and the eye through the same
                 node. This is the channel the phone bar's narrow-width label
                 drop points at (station#3309). */
              <span className="composer-actions-menu__item-hint">
                {overflow.openProjectName}
              </span>
            )}
          </button>
        )}
        {overflow.inputOriginLabel && (
          <div className="composer-actions-menu__item" role="note">
            {overflow.inputOriginLabel}
          </div>
        )}
        {overflow.openInCoding && (
          <button
            type="button"
            role="menuitem"
            className="composer-actions-menu__item"
            onClick={() => {
              const open = overflow.openInCoding?.onSelect;
              run(() => open?.());
            }}
          >
            {overflow.openInCoding.label}
          </button>
        )}
        {/* Collapse/expand lives on the header; full screen keeps a named,
            reversible action so the gesture is optional. */}
        {overflow.dockControls !== false && overflow.isDockMaximized ? (
          <button
            type="button"
            role="menuitem"
            className="composer-actions-menu__item"
            onClick={() => run(overflow.onRestoreDock)}
          >
            Exit full screen
          </button>
        ) : overflow.dockControls !== false ? (
          <button
            type="button"
            role="menuitem"
            className="composer-actions-menu__item"
            onClick={() => run(overflow.onExpandDock)}
          >
            Full screen
          </button>
        ) : null}
        {/* #2046 2b: the region's other panes. No tab strip on a coarse
            device, so this row is how a pane sharing Chat's region is
            switched to from Chat; the toolbar's `⋯` region rows are the
            way back. */}
        {overflow.onSelectRegionPane
          ? (overflow.regionPanes ?? [])
              .filter((pane) => !pane.selected)
              .map((pane) => (
                <button
                  key={pane.id}
                  type="button"
                  role="menuitem"
                  className="composer-actions-menu__item"
                  onClick={() => {
                    const select = overflow.onSelectRegionPane;
                    run(() => select?.(pane.id));
                  }}
                >
                  Switch to {pane.title}
                </button>
              ))
          : null}
        {projectScope && (
          <button
            type="button"
            role="menuitem"
            className="composer-actions-menu__item"
            aria-label="Clear project chat scope"
            onClick={() => run(projectScope.onClear)}
          >
            Clear project scope
            <span
              className="composer-actions-menu__item-hint"
              aria-hidden="true"
            >
              {projectScope.name}
            </span>
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          className="composer-actions-menu__item"
          onClick={() => run(overflow.onOpenChatSettings)}
        >
          Chat settings
        </button>
      </div>
    </ResponsiveDialogSurface>
  );
}
