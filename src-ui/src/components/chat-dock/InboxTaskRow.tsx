import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import {
  type ContextMenuPoint,
  useContextMenuGesture,
} from '../../hooks/useContextMenuGesture';
import { rowLinkUrl } from '../../utils/shareUiOrigin';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import { useObservedWorkStatus } from '../../views/home/useObservedWorkStatus';
import { AnchoredMenuActions } from '../AnchoredMenuActions';
import { Button } from '../Button';
import { contextMenuAnchor } from '../ContextMenu';
import { CheckGlyph } from '../icons/Glyph';
import { inboxRowActions } from '../inbox-row/inbox-row-actions';
import { useInboxRowIdentityActions } from '../inbox-row/useInboxRowIdentityActions';
import { LazyBoundary } from '../LazyBoundary';
import { MenuLoad } from '../MenuLoad';
import { warmMenus } from '../menu-loader';
import { Tag } from '../Tag';
import {
  InboxRowProjectLine,
  type InboxRowProps,
  InboxRowSummary,
  inboxRowMenuItems,
  isContextMenuKey,
  loadChatInboxDetailsSheet,
  workItemPath,
} from './ChatDockInboxRows';

// Home's open chats share the row primitives. Only the Inbox and its
// storyboard need the Task controls, so keep them with those consumers.
export function InboxTaskRow({
  item,
  projectName,
  projectAccent,
  projectIcon,
  chrome = 'hover',
  now,
  facts,
  onActivate,
  onOpenTaskQuestions,
  preview = false,
  onSnoozeWake,
  done,
  isSnoozed,
  attention,
  onHoldRow,
  selectedIds,
  onSelectRow,
  detailsOpen,
  onDetailsOpenChange,
}: Pick<
  InboxRowProps,
  | 'onHoldRow'
  | 'selectedIds'
  | 'onSelectRow'
  | 'detailsOpen'
  | 'onDetailsOpenChange'
  | 'projectName'
  | 'projectAccent'
  | 'projectIcon'
  | 'chrome'
  | 'item'
  | 'now'
  | 'facts'
  | 'onActivate'
  | 'onSnoozeWake'
  | 'done'
  | 'isSnoozed'
> & {
  onOpenTaskQuestions?: (item: HomeWorkItem) => void;
  preview?: boolean;
  attention?: { reason: string; actions: ReactNode };
}) {
  const id = useId();
  const rowButtonRef = useRef<HTMLButtonElement>(null);
  const [context, setContext] = useState<ContextMenuPoint | null>(null);
  const closeContext = useCallback(() => setContext(null), []);
  const {
    enabled: rowActionsEnabled,
    pinned,
    pinAction,
    copyActions,
  } = useInboxRowIdentityActions(item, facts);
  const openContext = (
    element: HTMLElement,
    point: ContextMenuPoint | null,
  ) => {
    if (
      detailsOpen ||
      !rowButtonRef.current ||
      (!rowActionsEnabled &&
        (!menu || attention) &&
        !rowLinkUrl(workItemPath(item, facts)))
    )
      return false;
    rowButtonRef.current.focus();
    setContext(contextMenuAnchor(element, point));
    return true;
  };
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const gesture = useContextMenuGesture({
    enabled: chrome === 'hover' || (rowActionsEnabled && Boolean(onHoldRow)),
    touchHold: chrome !== 'hover',
    onOpen: (element, point) => {
      if (chrome === 'hover') return openContext(element, point);
      onHoldRow?.(item);
      return true;
    },
  });
  const status = useObservedWorkStatus(item, now, facts);
  const actions = inboxRowActions({
    title: item.title,
    now,
    task: true,
    open: () => onActivate(item),
    done: done
      ? { done: done.done, pending: done.pending, select: done.onSelect }
      : undefined,
    snooze: onSnoozeWake
      ? {
          isSnoozed: Boolean(isSnoozed),
          choose: (wakeAt, trigger) => onSnoozeWake(item, wakeAt, trigger),
        }
      : undefined,
  });
  const menu = actions.length > 1;
  const questionCount = facts?.taskOpenQuestionCount ?? 0;
  return (
    <div
      className={`chat-dock-inbox__row inbox-row inbox-row--card inbox-row--${chrome}${menu && !attention ? ' inbox-row--has-actions' : ''}${preview || attention ? ' inbox-row--task-preview' : ''}${attention ? ' inbox-row--task-attention' : ''}`}
      data-row-key={item.id}
      {...gesture}
      onPointerMove={(event) => {
        if (chrome === 'hover' && event.pointerType === 'mouse') warmMenus();
        gesture.onPointerMove(event);
      }}
    >
      {/* The visible row supplies its name in reading order after "Open task",
          as a chat row's does; only the attention reason outside it is a
          description. */}
      <button
        type="button"
        className="chat-dock-inbox__item inbox-row__open"
        ref={rowButtonRef}
        aria-pressed={selectedIds ? selectedIds.has(item.id) : undefined}
        onKeyDown={(event) => {
          if (
            !isContextMenuKey(event) ||
            (chrome !== 'hover' && (!rowActionsEnabled || !onHoldRow))
          )
            return;
          if (chrome === 'hover') {
            if (!openContext(event.currentTarget, null)) return;
          } else onHoldRow?.(item);
          event.preventDefault();
          event.stopPropagation();
        }}
        aria-describedby={attention ? `${id}-reason` : undefined}
        onClick={() =>
          selectedIds && onSelectRow ? onSelectRow(item) : onActivate(item)
        }
      >
        {selectedIds && (
          <span aria-hidden="true" className="inbox-row__selection-mark">
            {selectedIds.has(item.id) ? <CheckGlyph /> : null}
          </span>
        )}
        <span className="sr-only">Open task</span>{' '}
        <InboxRowSummary
          item={item}
          now={now}
          status={status}
          statusId={id}
          pinned={pinned}
        >
          <InboxRowProjectLine
            item={item}
            statusId={id}
            contextLabel={projectName ?? item.projectLabel}
            projectAccent={projectAccent}
            projectIcon={projectIcon}
            stationLabel={facts?.station?.label ?? item.environmentLabel}
          />
        </InboxRowSummary>
        {(preview || attention) && (
          <Tag className="inbox-row__task-kind">Task</Tag>
        )}
        {pinned && <span className="sr-only">, Pinned</span>}
      </button>
      {chrome === 'hover' && context && rowButtonRef.current && (
        <MenuLoad
          at={context}
          origin={rowButtonRef.current}
          item={item}
          path={workItemPath(item, facts)}
          items={inboxRowMenuItems(
            attention
              ? actions.filter((action) => action.id === 'open')
              : actions,
          )}
          identity={rowActionsEnabled ? [pinAction, ...copyActions] : []}
          onClose={closeContext}
        />
      )}
      {rowActionsEnabled && detailsOpen && mounted && onDetailsOpenChange && (
        <LazyBoundary
          load={loadChatInboxDetailsSheet}
          opens={{ title: item.title, closeLabel: 'Close details' }}
          componentProps={{
            item,
            now,
            facts,
            projectAccent,
            projectIcon,
            triggerRef: rowButtonRef,
            onClose: () => onDetailsOpenChange(false),
            menu: { identity: [pinAction, ...copyActions] },
          }}
        />
      )}
      {onOpenTaskQuestions && questionCount > 0 && (
        <div className="inbox-row__question-link">
          <Button variant="secondary" onClick={() => onOpenTaskQuestions(item)}>
            {questionCount === 1
              ? 'Open question'
              : `${questionCount} open questions`}
          </Button>
        </div>
      )}
      {attention ? (
        <div className="inbox-row__task-attention-details">
          <p id={`${id}-reason`}>{attention.reason}</p>
          <div className="inbox-row__task-attention-actions">
            {attention.actions}
          </div>
        </div>
      ) : (
        menu && (
          <div className="inbox-row__actions">
            <AnchoredMenuActions
              items={() => inboxRowMenuItems(actions)}
              label={`Actions for task ${item.title}`}
              triggerClassName="chat-dock-inbox__row-action inbox-row__action"
            />
          </div>
        )
      )}
    </div>
  );
}
