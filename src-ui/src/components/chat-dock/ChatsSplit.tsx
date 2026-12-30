import { useEffect, useRef, useState } from 'react';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import { withShortcutHint } from '../../contexts/KeyboardShortcutsContext';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import {
  useKeyboardShortcut,
  useShortcutDisplay,
} from '../../hooks/useKeyboardShortcut';
import { CHATS_PAGE_SHORTCUTS } from '../../settings/chats-page-shortcuts';
import { Button } from '../Button';
import { SidebarGlyph } from '../icons/Glyph';
import {
  ChatDockInboxPanel,
  type ChatDockInboxPanelProps,
} from './ChatDockInboxPanel';
import './ChatsSplit.css';
import { Keycap } from '../Keycap';
import { useOpenChatInView } from './useOpenChatInView';

/** The list at its width and a chat whose message box shows every control. */
const LIST_AND_CHAT = 700;

/** The list stays hidden on this device until somebody shows it again. */
const HIDDEN_KEY = 'station:chats-list-hidden:v1';
function readHidden(): boolean {
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}
function writeHidden(hidden: boolean) {
  try {
    if (hidden) localStorage.setItem(HIDDEN_KEY, '1');
    else localStorage.removeItem(HIDDEN_KEY);
  } catch {
    /* Storage is optional presentation state. */
  }
}

function useChatsPageShortcut(
  name: keyof typeof CHATS_PAGE_SHORTCUTS,
  handler: () => void | boolean,
) {
  const { id, key, modifiers, description } = CHATS_PAGE_SHORTCUTS[name];
  useKeyboardShortcut(id, key, modifiers, description, handler);
}

export function ChatsSplit(props: ChatDockInboxPanelProps) {
  // Beside a side panel in a small window the list gives way to the chat. Asked
  // for, it takes the chat's place until one is picked.
  const { workspaceWidth } = useChatWorkspacePreview();
  const narrow = workspaceWidth > 0 && workspaceWidth < LIST_AND_CHAT;
  const [choice, setChoice] = useState<{ narrow: boolean; open: boolean }>();
  const open =
    choice?.narrow === narrow ? choice.open : !narrow && !readHidden();
  const active = props.activeChatSessionId;
  const shownFor = useRef(active);
  useEffect(() => {
    if (shownFor.current === active) return;
    shownFor.current = active;
    if (narrow) setChoice(undefined);
  }, [active, narrow]);
  const listRef = useRef<HTMLDivElement>(null);
  useOpenChatInView(listRef, active, open);
  const toggleRef = useRef<HTMLButtonElement>(null);

  const toggle = () => {
    const restoreFocus = listRef.current?.contains(document.activeElement);
    setChoice({ narrow, open: !open });
    if (!narrow) writeHidden(open);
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
  const strip = narrow && !open;

  return (
    <div
      ref={listRef}
      className="chats-split"
      data-open={open || undefined}
      data-narrow={narrow || undefined}
    >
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
          {...(strip
            ? {
                'aria-label': 'Show chats',
                title: withShortcutHint(
                  'Show chats',
                  CHATS_PAGE_SHORTCUTS.toggleList.id,
                  () => shortcut,
                ),
              }
            : {})}
        >
          {strip ? (
            <SidebarGlyph />
          ) : (
            <>
              {showKeys && shortcut && shortcut !== 'Not set' && (
                <>
                  <Keycap>{shortcut}</Keycap>{' '}
                </>
              )}
              {open ? 'Hide chats' : 'Show chats'}
            </>
          )}
        </Button>
      </div>
    </div>
  );
}
