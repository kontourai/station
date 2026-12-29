import { linkedPullRequestDescription } from '@kontourai/station-contracts/conversation-pull-request-links';
import type { GitReadLocation } from '@kontourai/station-sdk';
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { getPathForView } from '../../app-shell/routing';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { chatDraftsStore } from '../../contexts/chat-drafts-store';
import { useConversationOnScreen } from '../../contexts/conversation-on-screen-store';
import { useSessionWorkClaims } from '../../contexts/WorkClaimsContext';
import { useTranscriptWindowPrefetch } from '../../hooks/orchestration/useSessionEventWindow';
import {
  type ContextMenuPoint,
  useContextMenuGesture,
} from '../../hooks/useContextMenuGesture';
import { useDocumentFocused } from '../../hooks/useDocumentFocused';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useSwipeActions } from '../../hooks/useSwipeActions';
import { wantsNativeContextMenu } from '../../lib/native-context-menu';
import { agentMark, workIdentityMarks } from '../../utils/identity-marks';
import { clockTime, relativeTime } from '../../utils/relativeTime';
import type { SessionIconAgent } from '../../utils/sessionDisplay';
import { rowLinkUrl } from '../../utils/shareUiOrigin';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import {
  rowReadStateUnknown,
  rowReadsUnread,
} from '../../views/home/conversation-read-state';
import {
  draftDiscardThreadId,
  draftSessionIds,
} from '../../views/home/draft-lane';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import { useObservedWorkStatus } from '../../views/home/useObservedWorkStatus';
import type { WorkFacts } from '../../views/home/work-facts';
import { resolveWorkItemOpenAction } from '../../views/home/work-item-open-policy';
import {
  shortWorkWord,
  type WorkStatus,
  workStatusText,
} from '../../views/home/work-status';
import {
  type AnchoredMenuAction,
  AnchoredMenuActions,
} from '../AnchoredMenuActions';
import { Button } from '../Button';
import { contextMenuAnchor } from '../ContextMenu';
import { LAST_MESSAGE_UNCONFIRMED_LABEL } from '../chat/deliveryLabels';
import {
  comparisonModelEffort,
  comparisonModelLabel,
  ModelComparisonPreview,
} from '../chat-start/startChatSelection';
import { DiscardDraftButton } from '../drafts/DiscardDraftButton';
import {
  CheckGlyph,
  EditGlyph,
  FolderGlyph,
  MoreGlyph,
  PinGlyph,
  RefreshGlyph,
  ReturnGlyph,
  TimeGlyph,
  WarningGlyph,
} from '../icons/Glyph';
import { ProjectIcon } from '../icons/ProjectIcon';
import { IdentityMarks } from '../inbox-row/IdentityMarks';
import {
  CompactStatusExplanation,
  InboxRowChips,
  InboxRowDuration,
  InboxRowStatusGlyph,
  InboxRowStatusLine,
} from '../inbox-row/InboxRowStatus';
import {
  type InboxRowAction,
  type InboxRowSnoozeAction,
  inboxRowActions,
} from '../inbox-row/inbox-row-actions';
import { inboxRowChips } from '../inbox-row/inbox-row-chips';
import { useRowArrival } from '../inbox-row/RowArrival';
import { useInboxRowIdentityActions } from '../inbox-row/useInboxRowIdentityActions';
import { WorkRunDuration } from '../inbox-row/WorkRunDuration';
import { LazyBoundary, LazyBoundaryError } from '../LazyBoundary';
import { MenuLoad } from '../MenuLoad';
import { warmMenus } from '../menu-loader';
import { LinkedPullRequestMark } from '../pull-requests/LinkedPullRequestMark';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { pairedStationName, StationRunLabel } from '../StationRunLabel';
import { AutomationOwnerTag, useOwningAutomation } from './AutomationOwnerTag';
import { discardUnsentDraft } from './inbox-dismissals';
import { LazyInboxLinkedPullRequest } from './LazyInboxLinkedPullRequest';
import { pressChooses } from './mobile-inbox-selection';
import { useSnoozeOnlyHere } from './useWorkSnoozes';
import './ChatDockInboxPanel.css';
import {
  endConversationReferenceDrag,
  startConversationReferenceDrag,
  useReferenceableConversations,
} from '../chat/conversationReferenceDrag';
import '../inbox-row/InboxRow.css';
// The danger row treatment the sheet's Discard shares with every overflow.
import '../ActionOverflowMenu.css';
import {
  ChatRowAgent,
  ChatRowCorners,
  ChatRowFacts,
} from '../inbox-row/ChatRowCorners';
import { useChatRowDetails } from '../inbox-row/ChatRowDetails';

/**
 * kontourai/station#3312 — the one inbox, two chromes split.
 *
 * Row and group anatomy is defined here once and consumed by every inbox
 * surface: the desktop dock panel (`ChatDockInboxPanel`), the mobile
 * embedded Inbox (`MobileInboxPanel`) and the chat list of a Project. Scroll,
 * header and responsive layout
 * stay host-owned; work grouping and status remain shared.
 *
 * THE ROW (#3043) has a fixed line budget: a metadata line (project, then agent), the title, ONE status line chosen by the status ladder
 * (`workStatus`), and a chip line that exists only when a chip does. The
 * budget yields in one place: a failure or unanswerable REASON may wrap to
 * a second line, because the user needs to read it. Time and the hover/focus
 * actions share one slot at the end of the meta line; the actions are
 * positioned over it rather than laid out beside it, so a row's height and
 * its text never move on hover. Settled and snoozed rows use the one-line
 * `slim` size.
 *
 * Everything the budget leaves off the row (model, kind, folder, last
 * progress, the whole reason) is on the metadata card: a tooltip on hover or
 * keyboard focus, and a Details sheet on a touch chrome.
 *
 * The row's metadata hover card (`ChatInboxHoverCard`) is part of the shared
 * anatomy: hover or visible keyboard focus opens it on a hover chrome.
 *
 * `chrome="touch"` (the sheet, and Home, which is used on phones) lays the
 * actions out as an always-visible ≥44px column instead: there is no hover
 * to reveal them with.
 */

/** Moves focus off a row that is about to be removed (#1054). */
export function moveFocusBeforeRemovingInboxRow(
  root: HTMLElement | null,
  action: HTMLButtonElement,
) {
  const row = action.closest<HTMLElement>('.chat-dock-inbox__row');
  if (!root || !row) return;
  const rows = Array.from(
    root.querySelectorAll<HTMLElement>('.chat-dock-inbox__row'),
  );
  const index = rows.indexOf(row);
  const adjacent = rows[index + 1] ?? rows[index - 1];
  const adjacentItem = adjacent?.querySelector<HTMLButtonElement>(
    '.chat-dock-inbox__item',
  );
  if (adjacentItem) {
    adjacentItem.focus();
    return;
  }
  root.focus();
}

/**
 * The agent an inbox row is attributed to, as a mark — or `null`, which
 * draws no agent mark at all. The row's own committed `agentSlug` looked up
 * in the live catalog, never its display `agentLabel`, and never an engine
 * standing in for an unresolved agent (the row names an agent in text).
 *
 * Kept as the inbox's name for `agentMark` (`utils/identity-marks.ts`), the
 * one resolver every row surface shares. A row draws the engines that ran it
 * first (`workIdentityMarks`) and falls back to this.
 */
export function inboxRowIconAgent(
  item: HomeWorkItem,
  agents: readonly SessionIconAgent[] | undefined,
): SessionIconAgent | null {
  return agentMark(item.agentSlug, item.provider, agents);
}

/** Pencil on the project line for a row with an unsent composer draft. */
export function DraftMarker() {
  return (
    <span
      className="inbox-row__draft-marker"
      data-testid="inbox-row-draft-marker"
      title="Unsent draft"
      aria-hidden="true"
    >
      <EditGlyph />
    </span>
  );
}

/**
 * The project's mark before its name: its icon when it has one, else its
 * colour as a dot. Decorative (`aria-hidden`): the name beside it is what
 * says which project, and the colour is never applied to text.
 */
function ProjectAccentSwatch({
  accent,
  icon,
  name,
  size = 12,
  fallback = 'dot',
}: {
  accent: string | undefined;
  icon: string | undefined;
  name: string;
  size?: number;
  fallback?: 'dot' | 'initials';
}) {
  return (
    <ProjectIcon
      project={{ name, icon }}
      accent={accent}
      size={size}
      fallback={fallback}
      className="inbox-row__project-accent"
    />
  );
}

/**
 * The row's metadata hover card (`ChatInboxHoverCard`), lazily chunk-loaded
 * on first open so the dock's eager bundle never carries the card's data
 * imports. Hover opens it after the same delay `GitTooltip` uses; visible
 * keyboard focus opens it immediately. Touch/pen pointers
 * never open it — the sheet's touch chrome has no hover to be honest about.
 *
 * Hover is the pointer's own movement. A list that opens or scrolls under a
 * resting pointer enters it into a row too, and the card would then cover the
 * chat somebody just opened: the browser sends no move for that.
 *
 * State is per-row on purpose: only the hovered row mounts a card, so two
 * cards can never be open at once without a coordinator.
 */
const INBOX_HOVER_OPEN_DELAY_MS = 300;
const INBOX_HOVER_CLOSE_DELAY_MS = 180;

function useInboxRowHoverCard() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** The pointer has moved in this row since it came in. */
  const moved = useRef(false);
  const cancelHoverTimer = useCallback(() => clearTimeout(timeout.current), []);
  useEffect(() => cancelHoverTimer, [cancelHoverTimer]);
  const close = useCallback(() => {
    cancelHoverTimer();
    setAnchor(null);
  }, [cancelHoverTimer]);
  return {
    anchor,
    close,
    cancelHoverTimer,
    onPointerMove(event: React.PointerEvent<HTMLElement>) {
      if (event.pointerType === 'touch' || event.pointerType === 'pen') return;
      if (moved.current) return;
      moved.current = true;
      cancelHoverTimer();
      if (anchor) return;
      const target = event.currentTarget;
      timeout.current = setTimeout(
        () => setAnchor(target),
        INBOX_HOVER_OPEN_DELAY_MS,
      );
    },
    // Keep the card open while the pointer crosses the gap beside the row.
    onPointerLeave() {
      moved.current = false;
      cancelHoverTimer();
      if (anchor)
        timeout.current = setTimeout(close, INBOX_HOVER_CLOSE_DELAY_MS);
    },
    onFocus(event: React.FocusEvent<HTMLElement>) {
      cancelHoverTimer();
      setAnchor(event.currentTarget);
    },
    onBlur(event: React.FocusEvent<HTMLElement>) {
      if (!event.currentTarget.contains(event.relatedTarget)) close();
    },
  };
}

const loadInboxRowApproval = () => import('./InboxRowApproval');
const loadUnconfirmedDeliveryFlag = () =>
  import('../inbox-row/UnconfirmedDeliveryFlag');

/** The flag before its Check is here. An unseen one holds its place, so
 *  nothing moves when it comes. */
const unconfirmedInWords = (id: string, checkable: boolean) => (
  <div className="inbox-row__flag">
    <WarningGlyph className="inbox-row__flag-glyph" />
    <span id={id} className="inbox-row__flag-text">
      {LAST_MESSAGE_UNCONFIRMED_LABEL}
    </span>
    {checkable && (
      <Button
        variant="ghost"
        tone="link"
        className="inbox-row__flag-action"
        style={{ visibility: 'hidden' }}
        tabIndex={-1}
      >
        Check
      </Button>
    )}
  </div>
);

const loadChatInboxHoverCard = () =>
  import('./ChatInboxHoverCard').then((module) => ({
    default: module.ChatInboxHoverCard,
  }));

export const loadChatInboxDetailsSheet = () =>
  import('./ChatInboxHoverCard').then((module) => ({
    default: module.ChatInboxDetailsSheet,
  }));

/**
 * The row's snooze control (D7): ONE button that opens the duration choice,
 * never a one-tap default. A snoozed row shows Wake now instead.
 */
export function SnoozeActions({
  action,
  showLabel = false,
}: {
  showLabel?: boolean;
  action: InboxRowSnoozeAction;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const choose = (wakeAt: number) => {
    if (triggerRef.current) action.choose(wakeAt, triggerRef.current);
    setMenuOpen(false);
  };
  if (action.isSnoozed) {
    return (
      <button
        type="button"
        className="chat-dock-inbox__row-action inbox-row__action"
        title={action.label}
        aria-label={action.accessibleLabel}
        onClick={(event) => action.choose(null, event.currentTarget)}
      >
        <ReturnGlyph />
        {showLabel && <span>{action.label}</span>}
      </button>
    );
  }
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="chat-dock-inbox__row-action inbox-row__action"
        title={action.label}
        aria-label={action.accessibleLabel}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((open) => !open)}
      >
        <TimeGlyph />
        {showLabel && <span>{action.label}</span>}
      </button>
      {menuOpen && (
        <ResponsiveDialogSurface
          layer={showLabel ? 'dialog' : 'popover'}
          ariaLabel={action.accessibleLabel}
          onClose={() => setMenuOpen(false)}
          returnFocusTarget={triggerRef.current}
          anchorRef={triggerRef}
          overlayClassName="composer-popover-overlay composer-popover-overlay--start"
          panelClassName="composer-popover-panel chat-dock-inbox__snooze-menu"
        >
          <ResponsiveDialogHeader
            title="Snooze"
            closeLabel="Close snooze menu"
            onClose={() => setMenuOpen(false)}
          />
          <div role="menu" aria-label={action.accessibleLabel}>
            {action.choices().map((option) => (
              <button
                key={option.label}
                type="button"
                role="menuitem"
                onClick={() => choose(option.wakeAt)}
              >
                <span>{option.label}</span>
                <span className="row-menu__hint">
                  <span className="sr-only">, </span>
                  {option.hint}
                </span>
              </button>
            ))}
          </div>
        </ResponsiveDialogSurface>
      )}
    </>
  );
}

/**
 * The row's actions as its ⋯ menu: Open chat and Mark done, then the snooze
 * list (each choice with the time it ends), then Discard draft. A Draft's
 * server discard keeps its own in-place button beside the menu.
 */
export function inboxRowMenuItems(
  actions: readonly InboxRowAction[],
): AnchoredMenuAction[] {
  return actions.flatMap((action): AnchoredMenuAction[] => {
    if (action.kind === 'discard') return [];
    if (action.kind === 'snooze')
      return action.isSnoozed
        ? [
            {
              id: action.id,
              label: action.label,
              onSelect: (trigger) => action.choose(null, trigger),
            },
          ]
        : action.choices().map((choice) => ({
            id: `snooze-${choice.label}`,
            group: action.heading,
            label: choice.label,
            hint: choice.hint,
            onSelect: (trigger) => action.choose(choice.wakeAt, trigger),
          }));
    return [
      {
        id: action.id,
        label: action.label,
        disabled: action.pending,
        danger: action.danger,
        onSelect: action.select,
      },
    ];
  });
}

// Resolve the route only when a menu is requested. A tab key, a peer's
// conversation and an Activity fallback are not local conversation URLs.
export function workItemPath(item: HomeWorkItem, facts?: WorkFacts) {
  if (
    item.kind === 'remote-session' ||
    item.environmentId ||
    item.delegationEnvironmentKind === 'peer' ||
    facts?.station ||
    facts?.hostDetails === false
  )
    return null;
  if (item.kind === 'task') {
    return item.id ? getPathForView({ type: 'task', taskId: item.id }) : null;
  }
  const action = resolveWorkItemOpenAction(item);
  const chatId =
    action.kind === 'rehydrate'
      ? action.conversationId
      : action.kind === 'focus'
        ? item.conversationId
        : undefined;
  return chatId ? getPathForView({ type: 'chats', chatId }) : null;
}

export function isContextMenuKey(event: React.KeyboardEvent) {
  return (
    (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) &&
    !wantsNativeContextMenu({
      target: event.target,
      button: 0,
      shiftKey: event.shiftKey,
      clientX: 0,
      clientY: 0,
    })
  );
}

function InboxPinIndicator() {
  return (
    <span className="inbox-row__pin" aria-hidden="true">
      <PinGlyph />
    </span>
  );
}

export interface InboxRowProps {
  rowDetails?: ReturnType<typeof useChatRowDetails>;
  inlineApproval?: boolean;
  item: HomeWorkItem;
  chatList?: {
    sideChatParent?: string;
    option?: {
      id: string;
      selected: boolean;
      match: string;
      onHover: () => void;
    };
  };
  isCurrent: boolean;
  isSnoozed: boolean;
  now: number;
  onActivate: (item: HomeWorkItem) => void;
  mapNode?: { content: ReactNode; inspect?: () => void };
  onCloseChat?: (item: HomeWorkItem, trigger: HTMLButtonElement) => void;
  /** Title and project on the left, with status and one time on the right. */
  compact?: boolean;
  actionsOnHold?: boolean;
  onSelectRow?: (item: HomeWorkItem) => void;
  onHoldRow?: (item: HomeWorkItem) => void;
  selectedIds?: ReadonlySet<string> | null;
  /**
   * Absent hides the snooze actions — the compact sidebar host (#3314) lists
   * open chats from a store snoozing does not filter, so offering a snooze
   * there would be a control whose effect is invisible where it is offered.
   */
  onSnoozeWake?: (
    item: HomeWorkItem,
    wakeAt: number | null,
    action: HTMLButtonElement,
  ) => void;
  /**
   * Mark done, or Reopen once done. The host decides what it does (settle,
   * hide on the host, or dismiss on this device); the row only says it.
   * Absent offers neither.
   */
  done?: {
    done: boolean;
    pending?: boolean;
    onSelect: (action: HTMLButtonElement) => void;
  };
  swipeActions?: boolean;
  swipeOpen?: boolean;
  onSwipeOpenChange?: (open: boolean) => void;
  /**
   * #2312: offers server-side Discard on Draft rows, independently of inbox
   * dismissal. Runs after the command succeeds for focus and tab teardown.
   */
  onDraftDiscarded?: (item: HomeWorkItem, action: HTMLButtonElement) => void;
  /** Rename and Delete, each only where it works for this chat. */
  onRename?: (item: HomeWorkItem, trigger: HTMLButtonElement) => void;
  onDelete?: (item: HomeWorkItem, trigger: HTMLButtonElement) => void;
  /**
   * The live agent catalog, for the row's leading agent icon. Absent (or
   * empty) renders no icons and no icon column — the compact sidebar host
   * keeps compact callers on the shared row anatomy.
   *
   * Must be referentially stable across renders: it is what
   * `inboxRowIconAgent` returns entries OF (a copy only for its #3355
   * engine fallback), and `ChatDockInboxPanel`'s
   * `memo()` wrap compares it shallowly.
   */
  agents?: readonly SessionIconAgent[];
  /**
   * The row's local session working directory and its Project (#2412: git
   * reads name the Project), resolved by the host from its session records
   * for the row's `orchestrationThreadId`. Absent (chat-only rows, unbound
   * chats, hosts without session data, remote rows) renders no git section
   * in the hover card — never a guess. Deliberately NOT a `HomeWorkItem`
   * field: that type is the workspace-home projection surface, and widening
   * it invalidates every existing grant.
   */
  gitLocation?: GitReadLocation;
  /**
   * The row's project colour (`useProjectAccents`, the sidebar's own
   * allocation), drawn as a decorative swatch before the project name.
   * Never a text colour: the name stays as text in the row's own
   * foreground. Absent (no project, or a host without the project list)
   * draws no swatch.
   */
  projectAccent?: string;
  /**
   * The row's project icon (`useProjectIcons`), drawn in place of the colour
   * swatch when the project has one. Absent draws the swatch.
   */
  projectIcon?: string;
  projectName?: string;
  /**
   * `card` (the default) is the full row for work that needs you, is
   * running or is idle. `slim` is the one-line row for snoozed and settled
   * work: status icon, title, status word, time.
   */
  size?: 'card' | 'slim';
  /**
   * The heading this row stands under, where it is read with the row. A state
   * the heading already names is not written again: its mark stays, and a
   * screen reader still says it.
   */
  heading?: string;
  /** What this chat and the chats folded into it ask the person. */
  questions?: number;
  /** Put off until then, on the snoozed shelf. */
  snoozedUntil?: number;
  /**
   * `hover` reveals the actions over the time slot on hover or keyboard
   * focus. `touch` shows them always, as ≥44px targets beside the row.
   */
  chrome?: 'hover' | 'touch';
  /** The picker keeps one overflow action; its sheet holds the other actions. */
  actionsInDetails?: boolean;
  /** Home: the row's snooze lapsed recently. */
  isWoken?: boolean;
  /**
   * The metadata card: a tooltip on hover/focus under the `hover` chrome, a
   * Details action that opens the same card as a sheet under `touch`. False
   * only for a caller that renders the bare row.
   */
  hoverCard?: boolean;
  /**
   * The row's status facts (`WorkFacts`), derived beside the item by the
   * host from its session and chat records. Absent, the row says only what
   * its lifecycle label says. Deliberately NOT `HomeWorkItem` fields, for
   * the reason `gitLocation` is not.
   */
  facts?: WorkFacts;
  /**
   * What the row leads with in place of its title, where the host lists
   * rows that share one (Home's folded Tasks lead with when each was
   * created). The title stays in the row's name, ahead of it. `coversTime`
   * drops the row's own time, for a headline that already says that day.
   */
  headline?: { text: string; coversTime?: boolean };
  /** The focus-preservation key; defaults to the item id. */
  rowKey?: string;
  /**
   * Whether this row's Details sheet is open, owned by the LIST (keyed by
   * item id) so a row that changes lane, and so remounts, keeps its sheet
   * and hands focus back to its new position. A bare row keeps its own.
   */
  detailsOpen?: boolean;
  onDetailsOpenChange?: (open: boolean) => void;
}

/**
 * Whether this row's chat holds unsent composer text on THIS device.
 *
 * Read from the store the composer itself writes (`chatDraftsStore`, keyed
 * by the chat store key the composer uses — `item.chatSessionId`), never a
 * copy, so the cue appears and clears with the text. Rows with no local chat
 * (orchestration-only, remote, attached) have no composer here and so no
 * cue: the text is per device and per open chat, not server state.
 *
 * Suppressed on a `Draft`-lifecycle row, whose "Draft" chip already says
 * nothing has been sent — two draft words on one row would read as two
 * different facts.
 */
export function useHasUnsentComposerDraft(item: HomeWorkItem): boolean {
  const key = item.lifecycleLabel === 'Draft' ? undefined : item.chatSessionId;
  return useSyncExternalStore(
    chatDraftsStore.subscribe,
    () => (key ? chatDraftsStore.hasDraft(key) : false),
    () => false,
  );
}

function ComparedChatModel({ item }: { item: HomeWorkItem }) {
  const enabled = useContext(ModelComparisonPreview);
  if (!enabled || !item.chatSessionId) return null;
  return (
    <ComparedChatLabelForChat
      sessionId={item.chatSessionId}
      model={item.modelLabel}
    />
  );
}

function ComparedChatLabelForChat({
  sessionId,
  model,
}: {
  sessionId: string;
  model: string;
}) {
  const comparison = useSyncExternalStore(
    activeChatsStore.subscribe,
    () => {
      const chat = activeChatsStore.getSnapshot()[sessionId];
      return comparisonModelEffort(chat);
    },
    () => undefined,
  );
  return (
    comparison !== undefined && (
      <ComparedChatModelLabel model={model} effort={comparison} />
    )
  );
}

function ComparedChatModelLabel({
  model,
  effort,
}: {
  model: string;
  effort?: string;
}) {
  const previews = useSurfaceVisibilityFlags();
  const label = comparisonModelLabel(model, effort);
  return previews.has('several-model-start') && label ? (
    <span className="inbox-row__comparison-model">{label}</span>
  ) : null;
}

/**
 * The row title. Unread sets it bold (#3075), and a weight change must not
 * move anything: a bolder title is wider, so it could re-wrap a two-line
 * phone title or shift an ellipsis. A one-line title therefore takes the size
 * of its bold rendering (an invisible copy, `data-title`, laid in the same
 * grid cell by CSS), whichever weight is showing. One that may wrap is sized
 * as it is drawn: the bold copy would leave an empty line under a read name.
 */
export function InboxRowTitle({
  title,
  pinned,
  match,
}: {
  title: string;
  pinned: boolean;
  match?: string;
}) {
  const start = match
    ? title.toLocaleLowerCase().indexOf(match.toLocaleLowerCase())
    : -1;
  const end = start + (match?.length ?? 0);
  return (
    <strong
      className="chat-dock-inbox__title inbox-row__title"
      title={title}
      data-title={title}
    >
      <span className="inbox-row__title-text">
        {start < 0 ? (
          title
        ) : (
          <>
            {title.slice(0, start)}
            <mark>{title.slice(start, end)}</mark>
            {title.slice(end)}
          </>
        )}
      </span>
      {pinned && <InboxPinIndicator />}
    </strong>
  );
}

/** A chat without a Project or a chosen folder says nothing about it. */
export const hasPlace = (
  item: Pick<HomeWorkItem, 'projectSlug'>,
  contextLabel: string,
): boolean => Boolean(item.projectSlug) || contextLabel !== 'No project';

export function InboxRowProjectLine({
  item,
  statusId,
  contextLabel,
  projectAccent,
  projectIcon,
  stationLabel,
  peerTask,
  hasUnsentDraft,
  compact = true,
  remoteProject = false,
  folder = false,
  children,
}: Pick<InboxRowProps, 'item' | 'projectIcon' | 'projectAccent' | 'compact'> & {
  statusId: string;
  contextLabel: string;
  /** The label names the folder the chat runs in, not a project. */
  folder?: boolean;
  stationLabel?: string;
  peerTask?: boolean;
  hasUnsentDraft?: boolean;
  remoteProject?: boolean;
  children?: ReactNode;
}) {
  const owningAutomation = useOwningAutomation(item.conversationId);
  return (
    <span
      id={`${statusId}-project`}
      className={compact ? 'inbox-row__project-line' : 'inbox-row__context'}
      style={
        compact && projectAccent
          ? ({ '--inbox-project-accent': projectAccent } as CSSProperties)
          : undefined
      }
    >
      {(!compact || item.projectSlug || item.projectLabel !== 'No project') && (
        <ProjectAccentSwatch
          size={compact ? 16 : 12}
          accent={projectAccent}
          icon={projectIcon}
          name={contextLabel}
          fallback={compact || remoteProject ? 'initials' : 'dot'}
        />
      )}
      {folder && (
        <FolderGlyph className="inbox-row__folder-glyph" aria-hidden="true" />
      )}
      {hasPlace(item, contextLabel) && (
        <span className="inbox-row__project">{contextLabel}</span>
      )}
      {stationLabel && (
        <StationRunLabel
          peerTask={peerTask}
          className="inbox-row__station"
          label={stationLabel}
        />
      )}
      {hasUnsentDraft && <DraftMarker />}{' '}
      {owningAutomation && <AutomationOwnerTag automation={owningAutomation} />}{' '}
      {children}
    </span>
  );
}

function InboxRowSummary({
  item,
  now,
  status,
  statusId,
  pinned,
  headline,
  children,
}: {
  item: HomeWorkItem;
  now: number;
  pinned: boolean;
  status: WorkStatus;
  statusId: string;
  headline?: InboxRowProps['headline'];
  children: ReactNode;
}) {
  const quietSince = status.rung === 'quiet' ? status.since : undefined;
  return (
    <>
      {headline && <span className="sr-only">{item.title}, </span>}
      <InboxRowTitle title={headline?.text ?? item.title} pinned={pinned} />{' '}
      {children}{' '}
      <span className="inbox-row__status-column">
        <span
          className="inbox-row__status"
          id={statusId}
          data-tone={status.tone}
          data-idle={status.word === WORK_STATUS_WORDS.idle || undefined}
          data-testid="inbox-row-status"
        >
          <InboxRowStatusGlyph
            status={status}
            animate={status.tone === 'active'}
          />
          <span
            className="inbox-row__word"
            title={item.kind === 'task' ? status.word : undefined}
          >
            {shortWorkWord(item, status)}
          </span>
        </span>{' '}
        {status.turnStartedAt !== undefined || quietSince !== undefined ? (
          <WorkRunDuration
            startedAt={status.turnStartedAt}
            quietSince={quietSince}
            className="inbox-row__elapsed"
            descriptionId={`${statusId}-duration`}
            afterWord
          />
        ) : status.since !== undefined ? (
          <InboxRowDuration
            since={status.since}
            now={now}
            durationId={`${statusId}-duration`}
            standalone
          />
        ) : status.rung === 'scheduled' && item.nextWakeUpAt ? (
          <span className="inbox-row__time">
            Check at {clockTime(Date.parse(item.nextWakeUpAt), now)}
          </span>
        ) : status.rung !== 'running' &&
          !headline?.coversTime &&
          item.updatedAt > 0 ? (
          // Sub-agent work with no open turn shows its recency here, in the
          // desktop row's compact form (`3m`, never "ago") (#6137).
          <span className="inbox-row__time">
            {relativeTime(
              status.rung === 'done' || status.rung === 'cutOff'
                ? (item.terminalAt ?? item.updatedAt)
                : item.updatedAt,
              now,
            )}
          </span>
        ) : null}
      </span>
      <CompactStatusExplanation
        status={status}
        reasonId={`${statusId}-reason`}
      />
    </>
  );
}

export function InboxRow({
  rowDetails,
  onCloseChat,
  item,
  chatList,
  inlineApproval,
  isCurrent,
  isSnoozed,
  now,
  onActivate,
  mapNode,
  compact = false,
  onSelectRow,
  onHoldRow,
  selectedIds,
  onSnoozeWake,
  done,
  swipeActions = false,
  swipeOpen,
  onSwipeOpenChange,
  onDraftDiscarded,
  onRename,
  onDelete,
  agents,
  gitLocation,
  projectAccent: suppliedProjectAccent,
  projectIcon: suppliedProjectIcon,
  projectName,
  size = 'card',
  heading,
  questions,
  snoozedUntil,
  chrome = 'hover',
  actionsOnHold = compact && chrome === 'touch',
  actionsInDetails = false,
  isWoken = false,
  hoverCard = true,
  facts,
  headline,
  rowKey,
  detailsOpen: controlledDetailsOpen,
  onDetailsOpenChange,
}: InboxRowProps) {
  // The slug maps belong to the host; peer facts must not borrow its artwork.
  const peer = item.delegationEnvironmentKind === 'peer';
  const remoteProject = Boolean(peer || item.environmentId || facts?.station);
  const projectIcon = remoteProject ? undefined : suppliedProjectIcon;
  const projectAccent = remoteProject ? undefined : suppliedProjectAccent;
  const snoozeOnlyHere = useSnoozeOnlyHere(item, facts);
  const identity = workIdentityMarks(item, agents);
  // #3159: a row whose conversation a message may reference is a drag source.
  const referenceable = useReferenceableConversations();
  const discardThreadId = onDraftDiscarded ? draftDiscardThreadId(item) : null;
  const hover = useInboxRowHoverCard();
  // Only this Station's own conversations: a remote row reads elsewhere.
  const prefetch = useTranscriptWindowPrefetch(
    remoteProject ? undefined : item.conversationId,
  );
  const hoverCardId = useId();
  const statusId = useId();
  const [ownDetailsOpen, setOwnDetailsOpen] = useState(false);
  const detailsOpen = controlledDetailsOpen ?? ownDetailsOpen;
  const setDetailsOpen = onDetailsOpenChange ?? setOwnDetailsOpen;
  const detailsTriggerRef = useRef<HTMLButtonElement>(null);
  const rowButtonRef = useRef<HTMLButtonElement>(null);
  const discardButtonRef = useRef<HTMLButtonElement>(null);
  const [context, setContext] = useState<ContextMenuPoint | null>(null);
  const closeContext = useCallback(() => setContext(null), []);
  const {
    enabled: rowActionsEnabled,
    pinned,
    pinAction,
    copyActions,
  } = useInboxRowIdentityActions(item, facts);
  // A sheet that stays open across shelf changes needs the new row’s anchor.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const arriving = useRowArrival();
  const hasUnsentDraft = useHasUnsentComposerDraft(item);
  // #3075: the server's read state. The current chat in a focused window is
  // being read as its output lands, so it never reads as unread here (the
  // dock is telling the server the same thing).
  const documentFocused = useDocumentFocused();
  const onScreen = useConversationOnScreen(item);
  const unread = rowReadsUnread(item, onScreen && documentFocused);
  const readUnknown = rowReadStateUnknown(item, onScreen && documentFocused);
  // The ONE status read (#3042): the line here and the lane this row was
  // filed under come from the same function.
  const status = useObservedWorkStatus(item, now, facts);
  const claims = useSessionWorkClaims(
    peer || facts?.hostDetails === false ? {} : item,
  );
  const station = facts?.station?.label ?? item.environmentLabel;
  const stationLabel = peer ? pairedStationName(station) : station;
  const peerTask = peer && resolveWorkItemOpenAction(item).kind === 'navigate';
  const chips = inboxRowChips(item, {
    peerTask,
    isWoken,
    claims,
    stationLabel,
    unread,
  });
  // Provider identity does not establish which app originated a transcript.
  // A Task no agent is assigned to carries the word "Task" as its agent label,
  // which is the kind again, not an agent: the status line already says it.
  const agentText =
    item.kind === 'task' && item.agentLabel === 'Task'
      ? undefined
      : item.agentLabel;
  const directoryContext =
    !item.projectSlug && item.projectLabel === 'No project' && item.cwdLabel;
  const contextLabel = directoryContext
    ? directoryContext
    : compact && !remoteProject && facts?.hostDetails !== false
      ? (projectName ?? item.projectLabel)
      : item.projectLabel;
  const hasTime = item.updatedAt > 0;
  const { close: closeHover } = hover;
  const tooltip = hoverCard && chrome === 'hover';
  // The metadata card stays shut while the row's menu is open and after an
  // action from it, until the pointer leaves the row: it would otherwise
  // cover the menu and the composer and catch their clicks.
  const hoverQuiet = useRef(false);
  const menuOpen = useRef(false);
  const canPreview = () =>
    !mapNode && tooltip && !context && !detailsOpen && !hoverQuiet.current;
  const onMenuOpenChange = (open: boolean) => {
    menuOpen.current = open;
    if (open) {
      hoverQuiet.current = true;
      hover.close();
    }
  };
  const details = hoverCard && chrome === 'touch';
  const sheetTriggerRef =
    details && !actionsOnHold ? detailsTriggerRef : rowButtonRef;
  useEffect(() => {
    if (detailsOpen) closeHover();
  }, [detailsOpen, closeHover]);
  const openContext = (
    element: HTMLElement,
    point: ContextMenuPoint | null,
  ) => {
    if (
      chatList?.option ||
      detailsOpen ||
      !rowButtonRef.current ||
      (!rowActionsEnabled &&
        !onCloseChat &&
        !serverDiscard &&
        actions.every((action) => action.id === 'open') &&
        !rowLinkUrl(workItemPath(item, facts)))
    )
      return false;
    rowButtonRef.current.focus();
    hoverQuiet.current = true;
    hover.close();
    setContext(contextMenuAnchor(element, point));
    return true;
  };
  const detailsOpenRef = useRef(detailsOpen);
  detailsOpenRef.current = detailsOpen;
  const fromSheet = (action: (trigger: HTMLButtonElement) => void) => {
    setDetailsOpen(false);
    if (sheetTriggerRef.current) {
      sheetTriggerRef.current.focus();
      action(sheetTriggerRef.current);
    }
  };
  const composerDraftSessionId =
    hasUnsentDraft && item.chatSessionId ? item.chatSessionId : undefined;
  const activate = () => {
    hover.close();
    onActivate(item);
  };
  const actions = inboxRowActions({
    task: peerTask,
    title: item.title,
    now,
    open: activate,
    done: done
      ? {
          done: done.done,
          pending: done.pending,
          select: (trigger) => {
            trigger
              .closest('.inbox-row')
              ?.querySelector<HTMLButtonElement>('.inbox-row__open')
              ?.focus();
            done.onSelect(trigger);
          },
        }
      : undefined,
    snooze: onSnoozeWake
      ? {
          isSnoozed,
          onlyHere: snoozeOnlyHere,
          choose: (wakeAt, trigger) => onSnoozeWake(item, wakeAt, trigger),
        }
      : undefined,
    rename: onRename ? (trigger) => onRename(item, trigger) : undefined,
    remove: onDelete ? (trigger) => onDelete(item, trigger) : undefined,
    discardUnsent: composerDraftSessionId
      ? () => discardUnsentDraft(composerDraftSessionId)
      : undefined,
    discard:
      discardThreadId && onDraftDiscarded
        ? {
            threadId: discardThreadId,
            onDiscarded: (trigger) => onDraftDiscarded(item, trigger),
          }
        : undefined,
  });
  // Open chat alone is the row itself: no menu for it.
  const hasActions =
    !chatList && (details || actions.some((action) => action.id !== 'open'));
  const serverDiscard = actions.find(
    (action): action is Extract<InboxRowAction, { kind: 'discard' }> =>
      action.kind === 'discard',
  );
  // Touch rows keep one action beside the ⋯ (the rest are in its sheet);
  // a Draft's Discard keeps its in-place Undo there on every chrome.
  const besideId: InboxRowAction['id'] | null =
    details && (actionsInDetails || size === 'slim')
      ? null
      : serverDiscard
        ? 'discard'
        : details && actions.some((action) => action.id === 'snooze')
          ? 'snooze'
          : null;
  // Swipe: Snooze, then Mark done at the edge the swipe reveals first.
  const trayActions = ['snooze', 'done'].flatMap((id) =>
    actions.filter((action) => action.id === id),
  );
  const canSwipe = Boolean(
    !selectedIds && details && swipeActions && trayActions.length,
  );
  const swipe = useSwipeActions(canSwipe, {
    triggerSelector: '.inbox-row__open',
    open: swipeOpen,
    onOpenChange: onSwipeOpenChange,
    actionWidth: trayActions.length * 72,
  });
  const openDetails = () => {
    swipe.close();
    setDetailsOpen(true);
    return true;
  };
  const renderDiscard = (
    action: Extract<InboxRowAction, { kind: 'discard' }>,
    inSheet: boolean,
  ) => (
    <DiscardDraftButton
      buttonRef={inSheet ? undefined : discardButtonRef}
      threadId={action.threadId}
      title={item.title}
      label={inSheet ? action.label : undefined}
      className={
        inSheet
          ? 'menu-row action-overflow__row--danger'
          : 'chat-dock-inbox__row-action inbox-row__action'
      }
      closeSessionIds={draftSessionIds(item)}
      onDiscarded={(trigger) => {
        if (!inSheet) action.onDiscarded(trigger);
        else if (detailsOpenRef.current) fromSheet(action.onDiscarded);
        else action.onDiscarded(trigger);
      }}
    />
  );
  const gesture = useContextMenuGesture({
    enabled: chrome === 'hover' ? !chatList?.option : details || !!onHoldRow,
    touchHold: chrome !== 'hover',
    onOpen: (element, point) => {
      if (chrome === 'hover') return openContext(element, point);
      if (onHoldRow) {
        onHoldRow(item);
        return true;
      }
      return openDetails();
    },
  });
  const reasonId = `${statusId}-reason`;
  const durationId = `${statusId}-duration`;
  const flagId = `${statusId}-flag`;
  const flagCheckable = !remoteProject && facts?.hostDetails !== false;
  const explanation =
    size === 'slim'
      ? (status.detail ?? status.reason)
      : status.reason === status.detail
        ? undefined
        : status.reason;
  const describedBy =
    [
      explanation && reasonId,
      size !== 'slim' && status.since !== undefined && durationId,
      // #5398: the flag sits outside the button; the row's name carries it.
      facts?.unconfirmedDelivery && flagId,
    ]
      .filter(Boolean)
      .join(' ') || undefined;
  const summary = compact || actionsInDetails;
  const projectProps = {
    item,
    statusId,
    contextLabel,
    folder: Boolean(directoryContext),
    projectAccent,
    projectIcon,
    hasUnsentDraft,
  };
  const projectLine = (
    <InboxRowProjectLine
      {...projectProps}
      compact={summary}
      remoteProject={remoteProject}
      peerTask={peerTask}
      stationLabel={summary ? stationLabel : undefined}
    >
      <IdentityMarks identity={identity} size={16} fallbackTitle={agentText} />
      {chrome === 'hover' && identity.marks.length > 0 ? (
        <span className="sr-only">{agentText}</span>
      ) : agentText &&
        (agentText !== contextLabel || identity.marks.length === 0) ? (
        <span className="inbox-row__agent">{agentText}</span>
      ) : null}
    </InboxRowProjectLine>
  );
  const spokenContext = [
    pinned && 'Pinned',
    chatList?.sideChatParent && `side chat of ${chatList.sideChatParent}`,
    size === 'slim' && contextLabel,
    (size === 'slim' || (rowDetails?.engine && identity.marks.length === 0)) &&
      agentText,
    item.controlMode === 'read-only-attached' && 'third-party session',
    unread ? 'unread' : readUnknown ? 'read status unknown' : '',
    hasUnsentDraft && 'unsent draft',
  ]
    .filter(Boolean)
    .join(', ');
  const quietSince = status.rung === 'quiet' ? status.since : undefined;
  const hasRunDuration =
    status.turnStartedAt !== undefined || quietSince !== undefined;
  const showRelativeTime =
    hasTime && status.rung !== 'running' && status.rung !== 'quiet';
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover/focus host for the metadata card, and room to choose the row by (`pressChooses`); the keyboard paths are the row button (focus opens the card) and Escape (the card closes itself).
    <div
      className={[
        'chat-dock-inbox__row',
        'inbox-row',
        !mapNode && arriving && 'inbox-row--arriving',
        rowDetails && !mapNode && 'chat-row',
        rowDetails && !mapNode && actionsOnHold && 'chat-row--phone',
        `inbox-row--${size}`,
        chatList && 'inbox-row--chat-list',
        `inbox-row--${chrome}`,
        hasActions && !actionsOnHold ? 'inbox-row--has-actions' : '',
        isCurrent ? 'is-current' : '',
        canSwipe ? 'inbox-row--swipe' : '',
        swipe.open ? 'inbox-row--swiped' : '',
        swipe.dragging ? 'inbox-row--dragging' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      ref={swipe.ref}
      style={swipe.style}
      data-testid="inbox-row"
      data-unread={unread ? '' : undefined}
      data-read-unknown={readUnknown ? '' : undefined}
      data-side-chat={chatList?.sideChatParent ? '' : undefined}
      data-row-key={rowKey ?? item.id}
      data-no-place={!hasPlace(item, contextLabel) || undefined}
      data-status-rung={status.rung}
      data-lane={status.lane}
      onPointerMoveCapture={chatList?.option?.onHover}
      {...gesture}
      onPointerDown={(event) => {
        gesture.onPointerDown(event);
        swipe.onPointerDown(event);
      }}
      onPointerMove={(event) => {
        if (
          chrome === 'hover' &&
          !chatList?.option &&
          event.pointerType === 'mouse'
        )
          warmMenus();
        gesture.onPointerMove(event);
        swipe.onPointerMove(event);
        if (canPreview()) hover.onPointerMove(event);
      }}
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
      onClick={pressChooses(
        selectedIds && onSelectRow ? () => onSelectRow(item) : undefined,
      )}
      onKeyDown={(event) => {
        if (
          ((chrome === 'hover' && !chatList?.option) || actionsOnHold) &&
          event.target === rowButtonRef.current &&
          isContextMenuKey(event)
        ) {
          if (chrome === 'hover') {
            if (!openContext(rowButtonRef.current, null)) return;
          } else if (onHoldRow) onHoldRow(item);
          else openDetails();
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (
          event.key === 'Escape' &&
          swipe.open &&
          event.target instanceof Node &&
          event.currentTarget.contains(event.target)
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (
            event.target instanceof Element &&
            event.target.closest('.inbox-row__swipe-actions')
          ) {
            event.currentTarget
              .querySelector<HTMLButtonElement>('.inbox-row__open')
              ?.focus();
          }
          swipe.close();
        }
      }}
      onPointerEnter={(event) => {
        prefetch.onPointerEnter(event);
      }}
      onPointerLeave={() => {
        prefetch.onPointerLeave();
        if (!menuOpen.current) hoverQuiet.current = false;
        if (tooltip) hover.onPointerLeave();
      }}
      onFocus={(event) => {
        prefetch.onFocus();
        if (canPreview() && event.target.matches(':focus-visible'))
          hover.onFocus(event);
      }}
      onBlur={(event) => {
        prefetch.onBlur();
        if (tooltip) hover.onBlur(event);
      }}
    >
      {canSwipe && (
        <div
          className="inbox-row__swipe-actions"
          hidden={!swipe.actionsVisible}
          aria-hidden={!swipe.open}
          inert={!swipe.open}
        >
          {trayActions.map((action) =>
            action.kind === 'snooze' ? (
              <SnoozeActions key={action.id} action={action} showLabel />
            ) : action.kind === 'command' ? (
              <Button
                key={action.id}
                variant="ghost"
                className={`inbox-row__swipe-${action.id}`}
                disabled={action.pending}
                title={action.label}
                aria-label={action.accessibleLabel}
                onClick={(event) => action.select(event.currentTarget)}
              >
                <span aria-hidden="true">
                  {action.icon === 'reopen' ? <RefreshGlyph /> : <CheckGlyph />}
                </span>
                <span>{action.label}</span>
              </Button>
            ) : null,
          )}
        </div>
      )}
      <button
        type="button"
        className="chat-dock-inbox__item inbox-row__open"
        // The visible row supplies its name in reading order. Only the
        // off-screen reason and coarse duration belong in its description.
        ref={rowButtonRef}
        id={chatList?.option?.id}
        role={chatList?.option ? 'option' : undefined}
        {...(chatList?.option && { 'aria-selected': chatList.option.selected })}
        tabIndex={chatList?.option ? -1 : undefined}
        onMouseDown={
          chatList?.option ? (event) => event.preventDefault() : undefined
        }
        data-working-chat-origin={chatList && !chatList.option ? '' : undefined}
        aria-describedby={
          mapNode
            ? undefined
            : rowDetails
              ? [
                  explanation && reasonId,
                  (hasRunDuration || status.since !== undefined) && durationId,
                  facts?.unconfirmedDelivery && flagId,
                ]
                  .filter(Boolean)
                  .join(' ') || undefined
              : size === 'slim' && hasRunDuration
                ? [describedBy, durationId].filter(Boolean).join(' ')
                : describedBy
        }
        aria-pressed={selectedIds ? selectedIds.has(item.id) : undefined}
        aria-current={isCurrent ? 'true' : undefined}
        onClick={() =>
          selectedIds && onSelectRow
            ? onSelectRow(item)
            : mapNode?.inspect
              ? mapNode.inspect()
              : activate()
        }
        {...(!peer && !chatList?.option && referenceable?.ids.has(item.id)
          ? {
              draggable: true,
              onDragStart: (event: React.DragEvent<HTMLElement>) =>
                startConversationReferenceDrag(event, {
                  id: item.id,
                  title: item.title,
                  apiBase: referenceable.apiBase,
                }),
              onDragEnd: endConversationReferenceDrag,
            }
          : {})}
      >
        {selectedIds && compact && (
          <span aria-hidden="true" className="inbox-row__selection-mark">
            {selectedIds.has(item.id) ? <CheckGlyph /> : null}
          </span>
        )}
        {mapNode ? (
          mapNode.content
        ) : rowDetails ? (
          <ChatRowCorners
            item={item}
            now={now}
            status={status}
            statusId={statusId}
            reasonId={reasonId}
            durationId={durationId}
            facts={facts}
            chips={chips}
            peerTask={peerTask}
            heading={heading}
            questions={questions}
            snoozedUntil={snoozedUntil}
            station={stationLabel ?? facts?.chatBinding?.stationName}
            title={<InboxRowTitle title={item.title} pinned={pinned} />}
            agent={
              rowDetails.engine && identity.marks.length > 0 ? (
                <ChatRowAgent item={item} identity={identity} />
              ) : undefined
            }
            project={<InboxRowProjectLine {...projectProps} />}
          />
        ) : summary && size !== 'slim' ? (
          <>
            <InboxRowSummary
              item={item}
              now={now}
              status={status}
              statusId={statusId}
              pinned={pinned}
              headline={headline}
            >
              {projectLine}
            </InboxRowSummary>
            <InboxRowChips
              chips={chips.filter((chip) => chip.kind !== 'remote')}
            />
          </>
        ) : size === 'slim' ? (
          <>
            <span
              className="inbox-row__slim-status"
              data-tone={status.tone}
              title={
                chatList && !chatList.option
                  ? workStatusText(status)
                  : undefined
              }
            >
              {chatList &&
              status.rung === 'running' &&
              status.tone === 'active' ? (
                <span className="button__spinner" aria-hidden="true" />
              ) : (
                <InboxRowStatusGlyph
                  status={status}
                  animate={status.tone === 'active'}
                />
              )}
            </span>
            {!chatList && (
              <ProjectAccentSwatch
                accent={projectAccent}
                icon={projectIcon}
                fallback={remoteProject ? 'initials' : 'dot'}
                name={contextLabel}
              />
            )}
            <InboxRowTitle
              title={item.title}
              pinned={pinned}
              match={chatList?.option?.match}
            />{' '}
            {hasUnsentDraft && <DraftMarker />}
            {/* Provenance survives the one-line size: a remote row must
                never read as local work. */}
            {stationLabel && (
              <StationRunLabel
                peerTask={peerTask}
                className="inbox-row__slim-remote"
                label={stationLabel}
              />
            )}{' '}
            <span
              id={statusId}
              className={
                chatList &&
                (!chatList.option ||
                  (status.lane !== 'needsYou' && status.rung !== 'failed'))
                  ? 'sr-only'
                  : 'inbox-row__slim-word'
              }
              data-testid="inbox-row-status"
              // No duration in the tooltip: it would be frozen at the
              // list's coarse clock beside a ticking number.
              title={workStatusText(status)}
            >
              {status.word}
              {/* One line shows only the word; the detail and reason
                  behind it are still the row's description for a screen
                  reader. */}
              {explanation && (
                <span id={reasonId} className="sr-only" aria-hidden="true">
                  {explanation}
                </span>
              )}
            </span>{' '}
            {hasRunDuration ? (
              <WorkRunDuration
                startedAt={status.turnStartedAt}
                quietSince={quietSince}
                className="inbox-row__time"
                descriptionId={durationId}
              />
            ) : showRelativeTime ? (
              <span className="inbox-row__time">
                {relativeTime(item.updatedAt, now)}
              </span>
            ) : null}
          </>
        ) : (
          <>
            {/* What, then its state, then who and where:
                the title leads, with the time beside it in the slot the
                hover actions take over. */}
            <span className="inbox-row__headline">
              {headline && <span className="sr-only">{item.title}, </span>}
              <InboxRowTitle
                title={headline?.text ?? item.title}
                pinned={pinned}
              />{' '}
              {hasRunDuration ? (
                <WorkRunDuration
                  startedAt={status.turnStartedAt}
                  quietSince={quietSince}
                  className="inbox-row__time"
                  descriptionId={durationId}
                />
              ) : showRelativeTime && !headline?.coversTime ? (
                <span className="inbox-row__time">
                  {relativeTime(item.updatedAt, now)}
                </span>
              ) : null}
            </span>{' '}
            <span className="inbox-row__state">
              <InboxRowStatusLine
                id={statusId}
                reasonId={reasonId}
                durationId={durationId}
                status={status}
                now={now}
              />{' '}
              {projectLine}
            </span>{' '}
            <InboxRowChips chips={chips} />
          </>
        )}
        {chatList?.option && facts?.matchedPullRequest && (
          <span title={linkedPullRequestDescription(facts.matchedPullRequest)}>
            <LinkedPullRequestMark
              link={facts.matchedPullRequest}
              extra={(facts.pullRequests?.length ?? 1) - 1}
            />
            <span className="sr-only">
              {linkedPullRequestDescription(facts.matchedPullRequest)}
            </span>
          </span>
        )}
        {!mapNode && <ComparedChatModel item={item} />}
        {spokenContext && (
          <>
            {' '}
            <span className="sr-only">{spokenContext}</span>
          </>
        )}
      </button>
      {!rowDetails &&
      !chatList &&
      !actionsOnHold &&
      facts?.pullRequests?.length ? (
        <LazyInboxLinkedPullRequest
          links={facts?.pullRequests}
          projectSlug={item.projectSlug}
        />
      ) : null}
      {/* A chat row's end is its state, which this chip would cover. */}
      {!chatList && !rowDetails && facts?.observedWorkspace?.diffStat && (
        <span
          className="inbox-row__diff-stat inbox-row__chip"
          role="img"
          aria-label={`${facts?.observedWorkspace.diffStat.insertions} insertions, ${facts?.observedWorkspace.diffStat.deletions} deletions`}
        >
          +{facts?.observedWorkspace.diffStat.insertions} −
          {facts?.observedWorkspace.diffStat.deletions}
        </span>
      )}
      {hasActions && !actionsOnHold && (
        <div className="chat-dock-inbox__row-actions inbox-row__actions">
          {/* One ⋯: a menu on a hover chrome, the Details sheet on touch. */}
          {details ? (
            <button
              ref={detailsTriggerRef}
              type="button"
              className="chat-dock-inbox__row-action inbox-row__action"
              title="Chat actions and details"
              aria-label={`Details for ${item.title}`}
              aria-haspopup="dialog"
              aria-expanded={detailsOpen}
              onClick={() => {
                if (detailsOpen) setDetailsOpen(false);
                else openDetails();
              }}
            >
              <MoreGlyph />
            </button>
          ) : (
            <AnchoredMenuActions
              items={() => inboxRowMenuItems(actions)}
              label={`Actions for ${item.title}`}
              onOpenChange={onMenuOpenChange}
              triggerClassName="chat-dock-inbox__row-action inbox-row__action"
            />
          )}
          {besideId === 'snooze'
            ? actions.map((action) =>
                action.kind === 'snooze' ? (
                  <SnoozeActions key={action.id} action={action} />
                ) : null,
              )
            : besideId === 'discard' && serverDiscard
              ? renderDiscard(serverDiscard, false)
              : null}
        </div>
      )}
      {chatList && facts?.unconfirmedDelivery && (
        <span className="sr-only" id={flagId}>
          {LAST_MESSAGE_UNCONFIRMED_LABEL}
        </span>
      )}
      {!chatList && facts?.unconfirmedDelivery && (
        <LazyBoundary
          load={loadUnconfirmedDeliveryFlag}
          shareAcrossMounts
          pending={unconfirmedInWords(flagId, flagCheckable)}
          // The words are the message here; only Check needs the file.
          unavailable={(action, broken) =>
            broken ? (
              <>
                {unconfirmedInWords(flagId, false)}
                <LazyBoundaryError action={action} />
              </>
            ) : (
              unconfirmedInWords(flagId, flagCheckable)
            )
          }
          componentProps={{
            turns: facts.unconfirmedDelivery,
            checkable: flagCheckable,
            title: item.title,
            id: flagId,
          }}
        />
      )}
      {inlineApproval &&
        status.rung === 'approval' &&
        !remoteProject &&
        facts?.hostDetails !== false &&
        item.controlMode !== 'read-only-attached' &&
        item.orchestrationThreadId && (
          <LazyBoundary
            load={loadInboxRowApproval}
            quiet
            componentProps={{
              threadId: item.orchestrationThreadId,
              resting: Boolean(selectedIds),
            }}
          />
        )}
      {chrome === 'hover' && context && rowButtonRef.current && (
        <MenuLoad
          at={context}
          origin={rowButtonRef.current}
          item={item}
          path={workItemPath(item, facts)}
          items={inboxRowMenuItems(actions)}
          identity={rowActionsEnabled ? [pinAction, ...copyActions] : []}
          openDetails={rowActionsEnabled && hoverCard ? openDetails : undefined}
          closeChat={onCloseChat}
          discard={serverDiscard ? discardButtonRef.current : null}
          onClose={closeContext}
        />
      )}
      {tooltip && !context && !detailsOpen && hover.anchor && (
        <LazyBoundary
          load={loadChatInboxHoverCard}
          quiet
          componentProps={{
            item,
            now,
            facts,
            gitLocation,
            projectAccent,
            projectIcon,
            anchor: hover.anchor,
            onClose: hover.close,
            onPointerEnter: hover.cancelHoverTimer,
            onPointerLeave: hover.onPointerLeave,
            id: hoverCardId,
          }}
        />
      )}
      {hoverCard &&
        (details || rowActionsEnabled) &&
        detailsOpen &&
        mounted && (
          <LazyBoundary
            load={loadChatInboxDetailsSheet}
            opens={{ title: item.title, closeLabel: 'Close details' }}
            componentProps={{
              item,
              now,
              facts,
              gitLocation,
              projectAccent,
              projectIcon,
              triggerRef: sheetTriggerRef,
              onClose: () => setDetailsOpen(false),
              menu: {
                identity: rowActionsEnabled ? [pinAction, ...copyActions] : [],
                chat: { actions, fromSheet, renderDiscard },
              },
            }}
          />
        )}
      {rowDetails && !mapNode && (
        <ChatRowFacts
          details={rowDetails}
          item={item}
          facts={facts}
          status={status}
          canOpenPullRequest={!chatList && !actionsOnHold}
        />
      )}
    </div>
  );
}
