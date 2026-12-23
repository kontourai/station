import { type ReactNode, useCallback, useRef, useState } from 'react';
import {
  type ContextMenuPoint,
  useContextMenuGesture,
} from '../../hooks/useContextMenuGesture';
import type { HomeLaneItem } from '../../views/home/home-lane-model';
import type { WorkFacts } from '../../views/home/work-facts';
import { ContextMenu, contextMenuAnchor } from '../ContextMenu';
import {
  inboxContextActions,
  isContextMenuKey,
} from '../chat-dock/ChatDockInboxRows';
import { inboxRowActions } from '../inbox-row/inbox-row-actions';
import { useInboxRowIdentityActions } from '../inbox-row/useInboxRowIdentityActions';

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
        <ContextMenu
          at={menu}
          origin={button.current}
          label={`Actions for ${item.title}`}
          actions={[
            {
              key: 'open',
              label: item.kind === 'task' ? 'Open task' : 'Open chat',
              onSelect: onOpen,
            },
            ...(enabled ? [pinAction] : []),
            ...copyActions,
            ...inboxContextActions(actions, button.current),
          ]}
          onClose={close}
        />
      )}
    </>
  );
}
