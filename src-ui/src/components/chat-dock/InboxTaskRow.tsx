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
import { workIdentityMarks } from '../../utils/identity-marks';
import { rowLinkUrl } from '../../utils/shareUiOrigin';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import { useObservedWorkStatus } from '../../views/home/useObservedWorkStatus';
import { AnchoredMenuActions } from '../AnchoredMenuActions';
import { Button } from '../Button';
import { contextMenuAnchor } from '../ContextMenu';
import { CheckGlyph } from '../icons/Glyph';
import { ChatRowAgent, ChatRowCorners } from '../inbox-row/ChatRowCorners';
import { useChatRowDetails } from '../inbox-row/ChatRowDetails';
import { inboxRowActions } from '../inbox-row/inbox-row-actions';
import { useInboxRowIdentityActions } from '../inbox-row/useInboxRowIdentityActions';
import { LazyBoundary } from '../LazyBoundary';
import { MenuLoad } from '../MenuLoad';
import { warmMenus } from '../menu-loader';
import {
  hasPlace,
  InboxRowProjectLine,
  type InboxRowProps,
  InboxRowTitle,
  inboxRowMenuItems,
  isContextMenuKey,
  loadChatInboxDetailsSheet,
  workItemPath,
} from './ChatDockInboxRows';
import { pressChooses } from './mobile-inbox-selection';
import { useSnoozeOnlyHere } from './useWorkSnoozes';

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
  mapNode,
  onOpenTaskQuestions,
  onSnoozeWake,
  done,
  isSnoozed,
  attention,
  onHoldRow,
  selectedIds,
  onSelectRow,
  detailsOpen,
  onDetailsOpenChange,
  agents,
  heading,
  questions,
  snoozedUntil,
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
  | 'mapNode'
  | 'onSnoozeWake'
  | 'done'
  | 'isSnoozed'
  | 'agents'
  | 'heading'
  | 'questions'
  | 'snoozedUntil'
> & {
  onOpenTaskQuestions?: (item: HomeWorkItem) => void;
  attention?: { reason: string; actions: ReactNode };
}) {
  const id = useId();
  const { engine } = useChatRowDetails();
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
  const status = useObservedWorkStatus(item, now, facts);
  const snoozeOnlyHere = useSnoozeOnlyHere(item, facts);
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
          onlyHere: snoozeOnlyHere,
          choose: (wakeAt, trigger) => onSnoozeWake(item, wakeAt, trigger),
        }
      : undefined,
  });
  const menu = actions.length > 1;
  // A pointer's right-click and the menu key, or a finger's hold.
  const gesture = useContextMenuGesture({
    enabled: chrome === 'hover' || Boolean(onHoldRow),
    touchHold: chrome !== 'hover',
    onOpen: (element, point) => {
      if (chrome === 'hover') return openContext(element, point);
      onHoldRow?.(item);
      return true;
    },
  });
  const questionCount = facts?.taskOpenQuestionCount ?? 0;
  // On a phone a chat's actions come with holding its row, and so do these.
  const showsMenu =
    menu && !attention && !selectedIds && !(chrome === 'touch' && onHoldRow);
  const resting = Boolean(selectedIds);
  const identity = workIdentityMarks(item, agents);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a press beside the row's button, on what rests while choosing, chooses the row as the button does.
    // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard has the button.
    <div
      className={[
        'chat-dock-inbox__row inbox-row inbox-row--card chat-row',
        `inbox-row--${chrome}`,
        chrome === 'touch' && 'chat-row--phone',
        showsMenu && 'inbox-row--has-actions',
        attention && 'inbox-row--task-attention',
      ]
        .filter(Boolean)
        .join(' ')}
      data-row-key={item.id}
      data-no-place={
        !hasPlace(item, projectName ?? item.projectLabel) || undefined
      }
      {...gesture}
      onClick={pressChooses(
        selectedIds && onSelectRow ? () => onSelectRow(item) : undefined,
      )}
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
          if (!isContextMenuKey(event) || (chrome !== 'hover' && !onHoldRow))
            return;
          if (chrome === 'hover') {
            if (!openContext(event.currentTarget, null)) return;
          } else onHoldRow?.(item);
          event.preventDefault();
          event.stopPropagation();
        }}
        aria-describedby={attention ? `${id}-reason` : undefined}
        onClick={() =>
          selectedIds && onSelectRow
            ? onSelectRow(item)
            : mapNode?.inspect
              ? mapNode.inspect()
              : onActivate(item)
        }
      >
        {selectedIds && (
          <span aria-hidden="true" className="inbox-row__selection-mark">
            {selectedIds.has(item.id) ? <CheckGlyph /> : null}
          </span>
        )}
        {mapNode ? (
          mapNode.content
        ) : (
          <>
            <span className="sr-only">Open task</span>{' '}
            <ChatRowCorners
              item={item}
              now={now}
              status={status}
              statusId={id}
              reasonId={`${id}-why`}
              durationId={`${id}-duration`}
              facts={facts}
              chips={[]}
              peerTask={false}
              heading={heading}
              questions={questions}
              snoozedUntil={snoozedUntil}
              station={facts?.station?.label ?? item.environmentLabel}
              title={<InboxRowTitle title={item.title} pinned={pinned} />}
              agent={
                engine &&
                item.agentLabel !== 'Task' &&
                identity.marks.length > 0 ? (
                  <ChatRowAgent item={item} identity={identity} />
                ) : undefined
              }
              project={
                <InboxRowProjectLine
                  item={item}
                  statusId={id}
                  contextLabel={projectName ?? item.projectLabel}
                  projectAccent={projectAccent}
                  projectIcon={projectIcon}
                />
              }
            />
            {pinned && <span className="sr-only">, Pinned</span>}
          </>
        )}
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
        <div className="inbox-row__question-link" inert={resting}>
          <Button variant="secondary" onClick={() => onOpenTaskQuestions(item)}>
            {questionCount === 1
              ? 'Open question'
              : `${questionCount} open questions`}
          </Button>
        </div>
      )}
      {attention ? (
        <div className="inbox-row__task-attention-details" inert={resting}>
          <p id={`${id}-reason`}>{attention.reason}</p>
          <div className="inbox-row__task-attention-actions">
            {attention.actions}
          </div>
        </div>
      ) : (
        showsMenu && (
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
