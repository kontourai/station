import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react';
import { useInboxSwipes } from '../../hooks/useInboxSwipes';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useSwipeActions } from '../../hooks/useSwipeActions';
import { keepFocusAfterRemoval } from '../../lib/focusAfterRemoval';
import { formatNotificationTime } from '../../utils/notifications';
import {
  type AnchoredMenuAction,
  AnchoredMenuActions,
} from '../AnchoredMenuActions';
import { contextMenuActions, useItemContextMenu } from '../ItemContextMenu';
import { SNOOZE_ACTION_LABEL } from '../inbox-row/snooze-presets';
import { type InboxMark, InboxMarkTile } from './inboxPresentation';
import { NoticeAction } from './NoticeAction';

export function NotificationHistoryRow({
  items,
  title,
  label,
  mark,
  updatedAt,
  primaryAction,
  openAction,
  onManagementStart,
  focused = false,
  children,
}: {
  items: readonly AnchoredMenuAction[];
  title: ReactNode;
  label: string;
  mark: InboxMark;
  updatedAt: string;
  primaryAction?: AnchoredMenuAction;
  openAction?: ReactNode;
  onManagementStart?: () => void;
  focused?: boolean;
  children: ReactNode;
}) {
  const mobile = useIsMobile();
  const menuHost = useRef<HTMLSpanElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) content.current?.focus();
  }, [focused]);
  useLayoutEffect(() => {
    const row = content.current?.closest<HTMLElement>(
      '.notification-history__row',
    );
    return () => keepFocusAfterRemoval(row ?? null);
  }, []);
  const exit = useRef<Animation | null>(null);
  const snooze = items.find((item) => item.id.startsWith('snooze-'));
  const dismiss = items.find((item) => item.id === 'dismiss');
  const gestures = useInboxSwipes();
  const enabled = mobile && gestures && Boolean(snooze || dismiss);
  const swipe = useSwipeActions(enabled, {
    actionWidth: snooze && dismiss ? 152 : 88,
    triggerSelector:
      '.notification-history__item-title, .notification-history__detail, .notification-history__meta',
  });
  const select = (item: AnchoredMenuAction, trigger: HTMLButtonElement) => {
    if (exit.current) return;
    onManagementStart?.();
    swipe.close();
    const row = content.current;
    if (
      !row?.animate ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      item.onSelect(trigger);
      return;
    }
    const animation = row.animate(
      [
        { opacity: 1, clipPath: 'inset(0)', height: `${row.offsetHeight}px` },
        { opacity: 0, clipPath: 'inset(0 25% 100% 0)', height: '0px' },
      ],
      { duration: 180, easing: 'ease-in', fill: 'forwards' },
    );
    exit.current = animation;
    const reset = () => {
      animation.cancel();
      exit.current = null;
    };
    void animation.finished
      .then(() => {
        if (row.isConnected) return item.onSelect(trigger);
      })
      .then(reset, reset);
  };
  const menuItems = items.map((item) =>
    item.id === 'dismiss' || item.id.startsWith('snooze-')
      ? {
          ...item,
          onSelect: (trigger: HTMLButtonElement) => select(item, trigger),
        }
      : item,
  );
  // A held finger here selects the message's text, so only a right-click and
  // the menu key open this.
  const { menu, gesture } = useItemContextMenu({
    label: 'Message actions',
    actions: contextMenuActions(menuItems, () =>
      menuHost.current?.querySelector('button'),
    ),
  });
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the row's `⋯` is the keyboard's way to the same menu.
    <div
      ref={swipe.ref}
      className="notification-history__row"
      data-swipe={enabled || undefined}
      style={swipe.style}
      onContextMenu={gesture.onContextMenu}
      onPointerDown={(event) => {
        gesture.onPointerDown(event);
        swipe.onPointerDown(event);
      }}
      onPointerMove={swipe.onPointerMove}
      onPointerUp={(event) => {
        gesture.onPointerUp(event);
        swipe.onPointerUp(event);
      }}
      onPointerCancel={(event) => {
        gesture.onPointerCancel(event);
        swipe.onPointerCancel();
      }}
      onLostPointerCapture={swipe.onLostPointerCapture}
      onClickCapture={swipe.onClickCapture}
    >
      {enabled && (
        <div
          className="notification-history__swipe-actions"
          hidden={!swipe.actionsVisible}
          inert={!swipe.open}
        >
          {snooze && (
            <NoticeAction
              type="button"
              className="notification-history__action"
              disabled={snooze.disabled}
              onClick={() => {
                swipe.close();
                menuHost.current?.querySelector('button')?.click();
              }}
            >
              {SNOOZE_ACTION_LABEL}
            </NoticeAction>
          )}
          {dismiss && (
            <NoticeAction
              type="button"
              className="notification-history__action"
              disabled={dismiss.disabled}
              onClick={(event) => select(dismiss, event.currentTarget)}
            >
              {dismiss.label}
            </NoticeAction>
          )}
        </div>
      )}
      <div
        className="notification-history__row-content"
        data-dragging={swipe.dragging || undefined}
        ref={content}
        tabIndex={focused ? -1 : undefined}
      >
        <div className="notification-history__item">
          <InboxMarkTile mark={mark} />
          <div className="notification-history__item-content">
            <div className="notification-history__meta">
              <span className="notification-history__eyebrow">{label}</span>
              <span className="notification-history__corner" ref={menuHost}>
                <time
                  className="notification-history__time"
                  dateTime={updatedAt}
                >
                  {formatNotificationTime(updatedAt)}
                </time>
                <AnchoredMenuActions items={menuItems} />
              </span>
            </div>
            <div className="notification-history__item-title">{title}</div>
            {children}
            {(primaryAction || openAction) && (
              <div
                className="notification-history__footer-row"
                data-row-buttons=""
              >
                {openAction}
                {primaryAction && (
                  <NoticeAction
                    type="button"
                    className="notification-history__action"
                    disabled={primaryAction.disabled}
                    onClick={(event) =>
                      select(primaryAction, event.currentTarget)
                    }
                  >
                    {primaryAction.label}
                  </NoticeAction>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      {menu}
    </div>
  );
}
