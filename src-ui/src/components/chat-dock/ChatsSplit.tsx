import { useRef, useState } from 'react';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import {
  useKeyboardShortcut,
  useShortcutDisplay,
} from '../../hooks/useKeyboardShortcut';
import { CHATS_PAGE_SHORTCUTS } from '../../settings/chats-page-shortcuts';
import { Button } from '../Button';
import {
  ChatDockInboxPanel,
  type ChatDockInboxPanelProps,
} from './ChatDockInboxPanel';
import './ChatsSplit.css';
import { Keycap } from '../Keycap';

function useChatsPageShortcut(
  name: keyof typeof CHATS_PAGE_SHORTCUTS,
  handler: () => void | boolean,
) {
  const { id, key, modifiers, description } = CHATS_PAGE_SHORTCUTS[name];
  useKeyboardShortcut(id, key, modifiers, description, handler);
}

export function ChatsSplit(props: ChatDockInboxPanelProps) {
  const [open, setOpen] = useState(true);
  const listRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  const toggle = () => {
    const restoreFocus = listRef.current?.contains(document.activeElement);
    setOpen(!open);
    if (restoreFocus) requestAnimationFrame(() => toggleRef.current?.focus());
  };

  // Use the rendered order, including reordered sections and expanded families.
  // Only chat rows carry a lane. Activate their existing primary action. The
  // keys are listed with all others under Keyboard shortcuts.
  const move = (direction: -1 | 1, needsYou = false) => {
    if (!open) return false;
    const buttons = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>(
        '[data-lane] > .inbox-row__open',
      ) ?? [],
    );
    const current = buttons.findIndex((row) =>
      row.hasAttribute('aria-current'),
    );
    const target = needsYou
      ? [
          ...buttons.slice(current + 1),
          ...buttons.slice(0, Math.max(current, 0)),
        ].find(
          (row) =>
            row.parentElement?.dataset.lane === 'needsYou' &&
            !row.closest(
              '[aria-labelledby$="-snoozed"], [aria-labelledby$="-dismissed"]',
            ),
        )
      : buttons[
          current < 0
            ? direction === 1
              ? 0
              : buttons.length - 1
            : current + direction
        ];
    if (!target) return false;
    if (listRef.current?.contains(document.activeElement)) target.focus();
    target.click();
    return true;
  };

  useChatsPageShortcut('previous', () => move(-1));
  useChatsPageShortcut('next', () => move(1));
  useChatsPageShortcut('nextNeedsYou', () => move(1, true));
  useChatsPageShortcut('toggleList', toggle);
  const showKeys = !useCoarsePointer();
  const shortcut = useShortcutDisplay(CHATS_PAGE_SHORTCUTS.toggleList.id);

  return (
    <div ref={listRef} className="chats-split" data-open={open || undefined}>
      <div className="chats-split__list" hidden={!open}>
        <ChatDockInboxPanel
          {...props}
          onMapCovered={open ? props.onMapCovered : undefined}
        />
      </div>
      <div className="chats-split__footer">
        <Button
          ref={toggleRef}
          variant="ghost"
          size="sm"
          aria-expanded={open}
          onClick={toggle}
        >
          {showKeys && shortcut && shortcut !== 'Not set' && (
            <>
              <Keycap>{shortcut}</Keycap>{' '}
            </>
          )}
          {open ? 'Hide chats' : 'Show chats'}
        </Button>
      </div>
    </div>
  );
}
