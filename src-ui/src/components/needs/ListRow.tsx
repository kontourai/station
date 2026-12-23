import { type ReactNode, useLayoutEffect, useRef } from 'react';
import type { ContextMenuGestureHandlers } from '../../hooks/useContextMenuGesture';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useSheetGesturesPreview } from '../../hooks/useSheetGesturesPreview';
import { useSwipeActions } from '../../hooks/useSwipeActions';
import { keepFocusAfterRemoval } from '../../lib/focusAfterRemoval';
import { SNOOZE_ACTION_LABEL } from '../inbox-row/snooze-presets';
import { NoticeAction } from '../notifications/NoticeAction';
import type { RowMenuItem } from '../notifications/RowMenu';
import './ListRow.css';

/** Room for one button, and for two beside each other. */
const ONE_ACTION_PX = 88;
const TWO_ACTIONS_PX = 152;

/**
 * The frame of a row that waits, or is finished. On a phone a sideways swipe
 * uncovers Snooze and Mark done, the same as in the row's menu. When the row
 * leaves while the keyboard is on it, the next row takes the keyboard.
 */
export function ListRow({
  className,
  selected,
  member,
  menuItems,
  onSnoozeMenu,
  gesture,
  children,
}: {
  className: 'need-row' | 'finished-row';
  selected?: boolean;
  /** Unfolded from the row above it. */
  member?: boolean;
  menuItems: readonly RowMenuItem[];
  /** Opens the row's menu, where the times to snooze until are. */
  onSnoozeMenu: () => void;
  /** Right-click, hold and menu key, from `useContextMenuGesture`. */
  gesture: ContextMenuGestureHandlers;
  children: ReactNode;
}) {
  const mobile = useIsMobile();
  const gestures = useSheetGesturesPreview();
  const canSnooze = menuItems.some(({ id }) => id.startsWith('snooze-'));
  const dismiss = menuItems.find(({ id }) => id === 'dismiss');
  const enabled = mobile && gestures && (canSnooze || dismiss !== undefined);
  const swipe = useSwipeActions(enabled, {
    actionWidth: canSnooze && dismiss ? TWO_ACTIONS_PX : ONE_ACTION_PX,
    triggerSelector: '.need-row__text, .finished-row__open',
  });
  const row = useRef<HTMLDivElement & HTMLLIElement>(null);
  useLayoutEffect(() => {
    const element = row.current;
    return () => keepFocusAfterRemoval(element);
  }, []);
  if (!enabled)
    return (
      <li
        ref={row}
        className={className}
        data-selected={selected || undefined}
        data-member={member || undefined}
        {...gesture}
      >
        {children}
      </li>
    );
  return (
    <li
      ref={swipe.ref}
      className="swipe-row"
      style={swipe.style}
      onPointerDown={swipe.onPointerDown}
      onPointerMove={swipe.onPointerMove}
      onPointerUp={swipe.onPointerUp}
      onPointerCancel={swipe.onPointerCancel}
      onLostPointerCapture={swipe.onLostPointerCapture}
      onClickCapture={swipe.onClickCapture}
    >
      <div
        className="swipe-row__actions"
        hidden={!swipe.actionsVisible}
        inert={!swipe.open}
      >
        {canSnooze && (
          <NoticeAction
            type="button"
            onClick={() => {
              swipe.close();
              onSnoozeMenu();
            }}
          >
            {SNOOZE_ACTION_LABEL}
          </NoticeAction>
        )}
        {dismiss && (
          <NoticeAction
            type="button"
            disabled={dismiss.disabled}
            onClick={(event) => {
              swipe.close();
              dismiss.onSelect(event.currentTarget);
            }}
          >
            {dismiss.label}
          </NoticeAction>
        )}
      </div>
      <div
        ref={row}
        className={`swipe-row__content ${className}`}
        data-dragging={swipe.dragging || undefined}
        data-selected={selected || undefined}
        data-member={member || undefined}
        {...gesture}
      >
        {children}
      </div>
    </li>
  );
}
