import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { withShortcutHint } from '../../contexts/KeyboardShortcutsContext';
import { useShortcutDisplay } from '../../hooks/useKeyboardShortcut';
import { useMenuFocus } from '../../hooks/useMenuFocus';
import { Button } from '../Button';
import { MessageGlyph, RefreshGlyph } from '../icons/Glyph';
import './ChatSwitcher.css';

/**
 * The chat switcher: the popover the header's title button opens. Its body is
 * the dock's own Chats list (search, working, needs you, recent), so a row
 * here is the row the Chats column shows, and "All chats" is the same picker
 * the "Open chat…" command opens. The popover owns placement, dismissal and
 * focus; the caller owns the list and what choosing a row does.
 */
export function ChatSwitcher({
  open,
  anchor,
  switcherId,
  onClose,
  onAllChats,
  onRefresh,
  children,
}: {
  open: boolean;
  anchor: HTMLElement | null;
  switcherId?: string;
  onClose: () => void;
  /** Opens the full chat picker; the switcher closes first. */
  onAllChats: () => void;
  /** Refreshes the chat list; offered only while there is a list to refresh. */
  onRefresh?: () => void;
  children: ReactNode;
}) {
  const generatedId = useId();
  const id = switcherId ?? generatedId;
  const isTrigger = useCallback(
    (target: Node) =>
      Boolean(anchor?.contains(target)) ||
      (target instanceof Element &&
        target.closest('[aria-controls]')?.getAttribute('aria-controls') ===
          id),
    [anchor, id],
  );
  const popupRef = useMenuFocus<HTMLElement>(open, onClose, undefined, {
    retainFocus: isTrigger,
  });
  const [position, setPosition] = useState<{ left: number; top: number }>({
    left: 0,
    top: 0,
  });
  const openShortcut = useShortcutDisplay('dock.openConversation');
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    if (!open || !anchor) return;
    const place = () => {
      const popup = popupRef.current;
      const rect = anchor.getBoundingClientRect();
      const width = popup?.offsetWidth ?? 0;
      const height = popup?.offsetHeight ?? 0;
      const below = rect.bottom + 6;
      setPosition({
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
        // Opens upward from a bar at the bottom of the window.
        top:
          below + height > window.innerHeight - 8
            ? Math.max(8, rect.top - 6 - height)
            : below,
      });
    };
    place();
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    if (popupRef.current) observer?.observe(popupRef.current);
    window.addEventListener('resize', place);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [open, anchor, popupRef]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        (popupRef.current?.contains(target) || isTrigger(target))
      )
        return;
      onCloseRef.current();
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [open, isTrigger, popupRef]);

  if (!open) return null;

  return createPortal(
    <section
      ref={popupRef}
      className="chat-switcher"
      id={id}
      aria-label="Switch chat"
      tabIndex={-1}
      style={position}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="chat-switcher__list">{children}</div>
      <div className="chat-switcher__footer">
        <Button
          variant="ghost"
          className="chat-switcher__all"
          onClick={() => {
            onClose();
            onAllChats();
          }}
        >
          <MessageGlyph />
          {withShortcutHint(
            'All chats…',
            'dock.openConversation',
            () => openShortcut,
          )}
        </Button>
        {onRefresh && (
          <Button
            variant="ghost"
            className="chat-switcher__all"
            onClick={() => {
              onClose();
              onRefresh();
            }}
          >
            <RefreshGlyph />
            Refresh chats
          </Button>
        )}
      </div>
    </section>,
    document.body,
  );
}
