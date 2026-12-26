import { useEffect, useRef, useState } from 'react';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import { withShortcutHint } from '../../contexts/KeyboardShortcutsContext';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import {
  useKeyboardShortcut,
  useShortcutDisplay,
} from '../../hooks/useKeyboardShortcut';
import { Button } from '../Button';
import { SidebarGlyph } from '../icons/Glyph';
import {
  ChatDockInboxPanel,
  type ChatDockInboxPanelProps,
} from './ChatDockInboxPanel';
import './ChatsSplit.css';
import { Keycap } from '../Keycap';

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
  const toggleRef = useRef<HTMLButtonElement>(null);

  const toggle = () => {
    const restoreFocus = listRef.current?.contains(document.activeElement);
    setChoice({ narrow, open: !open });
    if (!narrow) writeHidden(open);
    if (restoreFocus) requestAnimationFrame(() => toggleRef.current?.focus());
  };

  // Use the rendered order, including reordered sections and expanded families.
  // Only chat rows carry a lane. Activate their existing primary action.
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

  useKeyboardShortcut(
    'chats.previous',
    'ArrowUp',
    ['alt'],
    'Previous chat',
    () => move(-1),
  );
  useKeyboardShortcut('chats.next', 'ArrowDown', ['alt'], 'Next chat', () =>
    move(1),
  );
  useKeyboardShortcut(
    'chats.nextNeedsYou',
    'j',
    ['cmd'],
    'Next chat that needs you',
    () => move(1, true),
  );
  useKeyboardShortcut(
    'chats.toggleList',
    '\\',
    ['cmd'],
    'Show or hide Chats',
    toggle,
  );
  const showKeys = !useCoarsePointer();
  const previous = useShortcutDisplay('chats.previous');
  const next = useShortcutDisplay('chats.next');
  const needsYou = useShortcutDisplay('chats.nextNeedsYou');
  const shortcut = useShortcutDisplay('chats.toggleList');
  // Every pixel is the chat's then: one icon, no words.
  const strip = narrow && !open;

  return (
    <div
      ref={listRef}
      className="chats-split"
      data-open={open || undefined}
      data-narrow={narrow || undefined}
    >
      <div className="chats-split__list" hidden={!open}>
        <ChatDockInboxPanel {...props} />
      </div>
      <div className="chats-split__footer">
        {showKeys && open && (
          <>
            {previous && previous !== 'Not set' && (
              <span>
                <Keycap>{previous}</Keycap> Previous chat
              </span>
            )}
            {next && next !== 'Not set' && (
              <span>
                <Keycap>{next}</Keycap> Next chat
              </span>
            )}
            {needsYou && needsYou !== 'Not set' && (
              <span>
                <Keycap>{needsYou}</Keycap> Next that needs you
              </span>
            )}
          </>
        )}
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
                  'chats.toggleList',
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
