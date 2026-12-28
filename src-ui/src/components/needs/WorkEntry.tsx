import { type ReactNode, useCallback, useRef, useState } from 'react';
import {
  type ContextMenuPoint,
  useContextMenuGesture,
} from '../../hooks/useContextMenuGesture';
import type { HomeLaneItem } from '../../views/home/home-lane-model';
import type { WorkFacts } from '../../views/home/work-facts';
import { contextMenuAnchor } from '../ContextMenu';
import {
  inboxRowMenuItems,
  isContextMenuKey,
  workItemPath,
} from '../chat-dock/ChatDockInboxRows';
import { inboxRowActions } from '../inbox-row/inbox-row-actions';
import { useInboxRowIdentityActions } from '../inbox-row/useInboxRowIdentityActions';
import { MenuLoad } from '../MenuLoad';
import { warmMenus } from '../menu-loader';

/**
 * A piece of work in a row, as the control that opens it. A
 * right-click, a hold or the menu key opens the menu the same work has in the
 * chat list.
 */
export function WorkEntry({
  item,
  facts,
  now,
  onOpen,
  onSnooze,
  className,
  children,
}: {
  item: HomeLaneItem;
  facts?: WorkFacts;
  now: number;
  onOpen: () => void;
  /** Absent where work can't be put off: the list it leaves is not here. */
  onSnooze?: (wakeAt: number) => void;
  className: string;
  children: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<ContextMenuPoint | null>(null);
  const close = useCallback(() => setMenu(null), []);
  const { enabled, pinAction, copyActions } = useInboxRowIdentityActions(
    item,
    facts,
  );
  const openAt = (element: HTMLElement, point: ContextMenuPoint | null) => {
    button.current?.focus();
    setMenu(contextMenuAnchor(element, point));
    return true;
  };
  const gesture = useContextMenuGesture({ onOpen: openAt });
  const actions = inboxRowActions({
    title: item.title,
    now,
    task: item.kind === 'task',
    open: onOpen,
    snooze: onSnooze && {
      isSnoozed: false,
      choose: (wakeAt) => {
        if (wakeAt !== null) onSnooze(wakeAt);
      },
    },
  });
  return (
    <>
      <button
        ref={button}
        type="button"
        className={className}
        {...gesture}
        onPointerMove={(event) => {
          if (event.pointerType === 'mouse') warmMenus();
          gesture.onPointerMove(event);
        }}
        onKeyDown={(event) => {
          if (!isContextMenuKey(event)) return;
          event.preventDefault();
          openAt(event.currentTarget, null);
        }}
        onClick={onOpen}
      >
        {children}
      </button>
      {menu && button.current && (
        <MenuLoad
          at={menu}
          origin={button.current}
          item={item}
          path={workItemPath(item, facts)}
          items={inboxRowMenuItems(actions)}
          identity={enabled ? [pinAction, ...copyActions] : copyActions}
          onClose={close}
        />
      )}
    </>
  );
}
