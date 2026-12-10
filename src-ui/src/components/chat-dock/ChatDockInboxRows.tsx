import {
  INBOX_SECTION_IDS,
  type InboxSectionId,
} from '@kontourai/station-contracts/device-settings';
import type { TurnDeliveryOutcome } from '@kontourai/station-contracts/orchestration';
import type { GitReadLocation } from '@kontourai/station-sdk';
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { chatDraftsStore } from '../../contexts/chat-drafts-store';
import { useConversationOnScreen } from '../../contexts/conversation-on-screen-store';
import { toastStore } from '../../contexts/ToastContext';
import { useSessionWorkClaims } from '../../contexts/WorkClaimsContext';
import { useTranscriptWindowPrefetch } from '../../hooks/orchestration/useSessionEventWindow';
import { useBackgroundStatusReconciliation } from '../../hooks/useBackgroundStatusReconciliation';
import {
  type ContextMenuPoint,
  useContextMenuGesture,
} from '../../hooks/useContextMenuGesture';
import { useDocumentFocused } from '../../hooks/useDocumentFocused';
import { recheckChatMessageDelivery } from '../../hooks/useMessageDeliveryState';
import { useSwipeActions } from '../../hooks/useSwipeActions';
import { agentMark, workIdentityMarks } from '../../utils/identity-marks';
import { clockTime, relativeTime } from '../../utils/relativeTime';
import type { SessionIconAgent } from '../../utils/sessionDisplay';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  isCurrentInboxItem,
  rowReadStateUnknown,
  rowReadsUnread,
} from '../../views/home/conversation-read-state';
import {
  draftDiscardThreadId,
  draftSessionIds,
} from '../../views/home/draft-lane';
import { workAttentionCount } from '../../views/home/home-lane-model';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import { useObservedWorkStatus } from '../../views/home/useObservedWorkStatus';
import type { WorkFacts, WorkFactsById } from '../../views/home/work-facts';
import { type WorkStatus, workStatusText } from '../../views/home/work-status';
import { ActionOverflowMenu } from '../ActionOverflowMenu';
import { Button } from '../Button';
import {
  ContextMenu,
  type ContextMenuAction,
  contextMenuAnchor,
} from '../ContextMenu';
import {
  inboxCheckResult,
  LAST_MESSAGE_UNCONFIRMED_LABEL,
} from '../chat/deliveryLabels';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import { DisclosureToggle } from '../DisclosureToggle';
import { DiscardDraftButton } from '../drafts/DiscardDraftButton';
import {
  CheckGlyph,
  CopyGlyph,
  DiscardGlyph,
  EditGlyph,
  FolderGlyph,
  MessageGlyph,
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
  type InboxRowCommand,
  type InboxRowSnoozeAction,
  inboxRowActions,
} from '../inbox-row/inbox-row-actions';
import { inboxRowChips } from '../inbox-row/inbox-row-chips';
import { rowProjectMarks } from '../inbox-row/row-project-marks';
import { useInboxRowIdentityActions } from '../inbox-row/useInboxRowIdentityActions';
import { WorkGroupLabel } from '../inbox-row/WorkGroupLabel';
import { WorkItemFamily } from '../inbox-row/WorkItemFamily';
import { LazyBoundary } from '../LazyBoundary';
import { RowMenu, type RowMenuItem } from '../notifications/RowMenu';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { ErrorState } from '../state';
import { InboxLinkedPullRequest } from './InboxLinkedPullRequest';
import { discardUnsentDraft } from './inbox-dismissals';
import type { MobileActivityGroup } from './mobile-activity-groups';
import { inboxResolutionId } from './mobile-inbox-selection';
import { useConversationWorkState } from './useConversationWorkState';
import './ChatDockInboxPanel.css';
import {
  endConversationReferenceDrag,
  startConversationReferenceDrag,
  useReferenceableConversations,
} from '../chat/conversationReferenceDrag';
import '../inbox-row/InboxRow.css';
// The danger row treatment the sheet's Discard shares with every overflow.
import '../ActionOverflowMenu.css';

const OPEN_TO_CHECK = 'Open the chat to check it.';

/** One press asks about at most this many messages, the newest ones. */
const CHECK_LIMIT = 5;

/** How long after a settling Check its answer is still news. */
const RESULT_FRESH_MS = 15_000;

/** Answers that settle a message: the outbox stops holding it unconfirmed. */
function settles(outcome: TurnDeliveryOutcome | undefined): boolean {
  return outcome === 'started' || outcome === 'not-received';
}

/**
 * #5398: the inbox row's flag for a conversation that holds a message this
 * device sent whose delivery nothing can confirm. The row keeps the status
 * its ladder gives it (Done, Failed, Idle…) and its lane; this line says the
 * rest. Check asks Station once about the newest unconfirmed messages the
 * row lists (at most `CHECK_LIMIT`), each through the chat that holds it
 * (two chats can hold one conversation), and reports the most serious
 * answer (`inboxCheckResult`); it never resends. The message's own delivery
 * note in the chat has the same Check and the other recovery actions.
 *
 * A Check whose every answer settles its message removes the flag, and with
 * it this line. That answer is then said once more through the shared
 * notifications, which are announced. Only that: a flag that leaves the
 * screen for any other reason (navigation, a filter, a closed dock) says
 * nothing, and neither does an answer that leaves the flag in place.
 *
 * `checkable` is false for a row this Station cannot check from here (a
 * conversation on another Station): the flag says to open the chat instead.
 */
export function UnconfirmedDeliveryFlag({
  turns,
  checkable,
  title,
  id,
  checkTabIndex,
}: {
  turns: NonNullable<WorkFacts['unconfirmedDelivery']>;
  checkable: boolean;
  /** The row's title, so each row's Check has its own accessible name. */
  title: string;
  /** The flag text's id, which the row's open button is described by. */
  id: string;
  checkTabIndex?: number;
}) {
  const connection = useOptionalConversationConnection()?.station;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const titleRef = useRef(title);
  titleRef.current = title;
  /** The last Check's answer, when every message it asked about settled. */
  const settled = useRef<{ text: string; at: number } | null>(null);
  const flagRef = useRef<HTMLDivElement>(null);
  const checkRef = useRef<HTMLButtonElement>(null);
  /** A press while a Check runs is ignored, so one press is one lookup each. */
  const running = useRef(false);
  /** Check held keyboard focus when its answer settled the message. */
  const focusedAtSettle = useRef(false);
  useEffect(() => {
    // The row outlives its flag; it takes focus back when the flag goes.
    const row = flagRef.current?.closest('.inbox-row');
    return () => {
      const answer = settled.current;
      if (!answer || Date.now() - answer.at >= RESULT_FRESH_MS) return;
      toastStore.show(
        `${titleRef.current.replace(/[.!?]+$/, '')}: ${answer.text}`,
      );
      if (
        focusedAtSettle.current &&
        row?.isConnected &&
        (!document.activeElement || document.activeElement === document.body)
      )
        row.querySelector<HTMLButtonElement>('.inbox-row__open')?.focus();
    };
  }, []);
  useBackgroundStatusReconciliation({
    active: checkable && turns.length > 0,
    resetKey: turns.map((turn) => turn.clientTurnId).join(','),
    initialDelayMs: 2_500,
    intervalsMs: [4_000, 8_000],
    check: async () => {
      if (running.current) return 'pending';
      running.current = true;
      const asked = turns.slice(-CHECK_LIMIT);
      const remaining = turns.length - asked.length;
      try {
        const outcomes: (TurnDeliveryOutcome | undefined)[] = [];
        for (const turn of asked) {
          outcomes.push(
            await recheckChatMessageDelivery(
              turn.chatSessionId,
              turn.clientTurnId,
              connection,
            ),
          );
        }
        return remaining === 0 && outcomes.every(settles)
          ? 'settled'
          : 'pending';
      } finally {
        running.current = false;
      }
    },
  });
  const run = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setResult(null);
    settled.current = null;
    const asked = turns.slice(-CHECK_LIMIT);
    const remaining = turns.length - asked.length;
    try {
      const outcomes: (TurnDeliveryOutcome | undefined)[] = [];
      for (const turn of asked) {
        outcomes.push(
          await recheckChatMessageDelivery(
            turn.chatSessionId,
            turn.clientTurnId,
            connection,
          ),
        );
      }
      const text = inboxCheckResult(outcomes, remaining);
      setResult(text);
      if (text && remaining === 0 && outcomes.every(settles)) {
        settled.current = { text, at: Date.now() };
        focusedAtSettle.current = document.activeElement === checkRef.current;
      }
    } catch (error) {
      // The same translation the message's own Check uses.
      setResult(describeStationFailure(error).body);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return (
    <div
      ref={flagRef}
      className="inbox-row__flag"
      data-testid="inbox-row-unconfirmed-flag"
    >
      <WarningGlyph className="inbox-row__flag-glyph" />
      <span id={id} className="inbox-row__flag-text">
        {LAST_MESSAGE_UNCONFIRMED_LABEL}
        {checkable ? '' : `. ${OPEN_TO_CHECK}`}
      </span>
      {checkable && (
        // Never `disabled` while it runs: a disabled button drops keyboard
        // focus to the page, and the next Tab would start from the top.
        <Button
          ref={checkRef}
          variant="ghost"
          tone="link"
          className="inbox-row__flag-action"
          tabIndex={checkTabIndex}
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          aria-label={`Check delivery in ${title}`}
          onClick={() => void run()}
        >
          Check
        </Button>
      )}
      <span className="inbox-row__flag-result" role="status">
        {result}
      </span>
    </div>
  );
}

const SETTLED_PAGE_SIZE = 20;

/**
 * kontourai/station#3312 — the one inbox, two chromes split.
 *
 * Row and group anatomy is defined here once and consumed by every inbox
 * surface: the desktop dock panel (`ChatDockInboxPanel`), the mobile
 * embedded Inbox (`MobileInboxPanel`), Home's work lanes (`HomeWorkRow`)
 * and the project sidebar's open chats. Scroll, header and responsive layout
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
function DraftMarker() {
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
 * State is per-row on purpose: only the hovered row mounts a card, so two
 * cards can never be open at once without a coordinator.
 */
const INBOX_HOVER_OPEN_DELAY_MS = 300;
const INBOX_HOVER_CLOSE_DELAY_MS = 180;

function useInboxRowHoverCard() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timeout.current);
    },
    [],
  );
  const open = useCallback((node: HTMLElement) => {
    clearTimeout(timeout.current);
    setAnchor(node);
  }, []);
  const close = useCallback(() => {
    clearTimeout(timeout.current);
    setAnchor(null);
  }, []);
  const cancelHoverTimer = useCallback(() => {
    clearTimeout(timeout.current);
  }, []);
  const onPointerEnter = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (event.pointerType === 'touch' || event.pointerType === 'pen') return;
      clearTimeout(timeout.current);
      if (anchor) return;
      const target = event.currentTarget;
      timeout.current = setTimeout(
        () => setAnchor(target),
        INBOX_HOVER_OPEN_DELAY_MS,
      );
    },
    [anchor],
  );
  // Keep the card open while the pointer crosses the gap beside the row.
  const onPointerLeave = useCallback(() => {
    clearTimeout(timeout.current);
    if (anchor) timeout.current = setTimeout(close, INBOX_HOVER_CLOSE_DELAY_MS);
  }, [anchor, close]);
  // focusin/focusout bubble, so a focus move BETWEEN the row's own controls
  // (open button → snooze) must not close the card: only a focus leaving the
  // row entirely does.
  const onFocus = useCallback(
    (event: React.FocusEvent<HTMLElement>) => {
      open(event.currentTarget);
    },
    [open],
  );
  const onBlur = useCallback(
    (event: React.FocusEvent<HTMLElement>) => {
      if (event.currentTarget.contains(event.relatedTarget as Node)) return;
      close();
    },
    [close],
  );
  return {
    anchor,
    open,
    close,
    onPointerEnter,
    onPointerLeave,
    cancelHoverTimer,
    onFocus,
    onBlur,
  };
}

const loadInboxRowApproval = () => import('./InboxRowApproval');

const loadChatInboxHoverCard = () =>
  import('./ChatInboxHoverCard').then((module) => ({
    default: module.ChatInboxHoverCard,
  }));

const loadChatInboxDetailsSheet = () =>
  import('./ChatInboxHoverCard').then((module) => ({
    default: module.ChatInboxDetailsSheet,
  }));

/**
 * The row's snooze control (D7): ONE button that opens the duration choice,
 * never a one-tap default. A snoozed row shows Wake now instead.
 */
function SnoozeActions({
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
function inboxRowMenuItems(actions: readonly InboxRowAction[]): RowMenuItem[] {
  return actions.flatMap((action): RowMenuItem[] => {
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
            group: 'Snooze until',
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

function inboxContextActions(
  actions: readonly InboxRowAction[],
  trigger: HTMLButtonElement,
): ContextMenuAction[] {
  return inboxRowMenuItems(actions).flatMap((action) => {
    if (action.id === 'open' || action.disabled) return [];
    return [
      {
        key: action.id,
        label: action.label,
        tone: action.danger ? 'danger' : undefined,
        onSelect: () => action.onSelect(trigger),
      },
    ];
  });
}

function isContextMenuKey(event: React.KeyboardEvent) {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
}

function InboxIdentityCommands({
  actions,
}: {
  actions: readonly ContextMenuAction[];
}) {
  return (
    <div className="menu-group">
      {actions.map((action) => (
        <Button
          key={action.key}
          variant="ghost"
          className="menu-row"
          onClick={action.onSelect}
        >
          <span className="menu-row__glyph" aria-hidden="true">
            {action.key === 'pin' ? <PinGlyph /> : <CopyGlyph />}
          </span>
          {action.label}
        </Button>
      ))}
    </div>
  );
}

function InboxPinIndicator() {
  return (
    <span className="inbox-row__pin" aria-hidden="true">
      <PinGlyph />
    </span>
  );
}

function InboxCommandButton({
  action,
  placement,
  onSelect = action.select,
}: {
  action: InboxRowCommand;
  placement: 'row' | 'sheet' | 'swipe';
  onSelect?: (trigger: HTMLButtonElement) => void;
}) {
  const icons = {
    open: MessageGlyph,
    done: CheckGlyph,
    reopen: RefreshGlyph,
    discard: DiscardGlyph,
  };
  const Glyph = icons[action.icon];
  return (
    <Button
      variant="ghost"
      className={[
        placement === 'sheet'
          ? 'menu-row'
          : placement === 'row'
            ? 'chat-dock-inbox__row-action inbox-row__action'
            : `inbox-row__swipe-${action.id}`,
        action.danger ? 'action-overflow__row--danger' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      disabled={action.pending}
      title={action.label}
      aria-label={
        placement !== 'sheet' || action.id === 'discard-unsent'
          ? action.accessibleLabel
          : undefined
      }
      onClick={(event) => onSelect(event.currentTarget)}
    >
      <span
        className={placement === 'sheet' ? 'menu-row__glyph' : undefined}
        aria-hidden="true"
      >
        <Glyph />
      </span>
      {placement !== 'row' && <span>{action.label}</span>}
    </Button>
  );
}

interface InboxRowProps {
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
function useHasUnsentComposerDraft(item: HomeWorkItem): boolean {
  const key = item.lifecycleLabel === 'Draft' ? undefined : item.chatSessionId;
  return useSyncExternalStore(
    chatDraftsStore.subscribe,
    () => (key ? chatDraftsStore.hasDraft(key) : false),
    () => false,
  );
}

/**
 * The row title. Unread sets it bold (#3075), and a weight change must not
 * move anything: a bolder title is wider, so it could re-wrap a two-line
 * phone title or shift an ellipsis. The title therefore always takes the
 * size of its bold rendering (an invisible bold copy, `data-title`, laid in
 * the same grid cell by CSS), whichever weight is showing.
 */
function InboxRowTitle({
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

function InboxRowProjectLine({
  item,
  statusId,
  contextLabel,
  projectAccent,
  projectIcon,
  stationLabel,
  hasUnsentDraft,
  compact = true,
  remoteProject = false,
  folder = false,
  children,
  showTaskPrefix = true,
}: Pick<InboxRowProps, 'item' | 'projectIcon' | 'projectAccent' | 'compact'> & {
  statusId: string;
  contextLabel: string;
  /** The label names the folder the chat runs in, not a project. */
  folder?: boolean;
  stationLabel?: string;
  hasUnsentDraft?: boolean;
  remoteProject?: boolean;
  children?: ReactNode;
  showTaskPrefix?: boolean;
}) {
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
      {showTaskPrefix && item.kind === 'task' && 'Task · '}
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
      <span className="inbox-row__project">{contextLabel}</span>
      {stationLabel && (
        <span className="inbox-row__station">
          {' · '}
          <span className="sr-only">Station:</span> {stationLabel}
        </span>
      )}
      {hasUnsentDraft && <DraftMarker />} {children}
    </span>
  );
}

function InboxRowSummary({
  item,
  now,
  status,
  statusId,
  pinned,
  children,
}: {
  item: HomeWorkItem;
  now: number;
  pinned: boolean;
  status: WorkStatus;
  statusId: string;
  children: ReactNode;
}) {
  return (
    <>
      <InboxRowTitle title={item.title} pinned={pinned} /> {children}{' '}
      <span className="inbox-row__status-column">
        <span
          className="inbox-row__status"
          id={statusId}
          data-tone={status.tone}
          data-testid="inbox-row-status"
        >
          <InboxRowStatusGlyph rung={status.rung} />
          <span className="inbox-row__word">
            {item.kind === 'task'
              ? status.word.replace(/^Task · /, '')
              : status.word}
          </span>
        </span>{' '}
        {status.since !== undefined ? (
          <InboxRowDuration
            since={status.since}
            now={now}
            durationId={`${statusId}-duration`}
            standalone
          />
        ) : status.rung === 'scheduled' && item.nextWakeUpAt ? (
          <span>Check at {clockTime(Date.parse(item.nextWakeUpAt), now)}</span>
        ) : item.updatedAt > 0 ? (
          <span className="inbox-row__time">
            {relativeTime(
              status.rung === 'done' || status.rung === 'cutOff'
                ? (item.terminalAt ?? item.updatedAt)
                : item.updatedAt,
              now,
              'explicit',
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
  onCloseChat,
  item,
  chatList,
  inlineApproval,
  isCurrent,
  isSnoozed,
  now,
  onActivate,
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
  agents,
  gitLocation,
  projectAccent: suppliedProjectAccent,
  projectIcon: suppliedProjectIcon,
  projectName,
  size = 'card',
  chrome = 'hover',
  actionsOnHold = compact && chrome === 'touch',
  actionsInDetails = false,
  isWoken = false,
  hoverCard = true,
  facts,
  rowKey,
  detailsOpen: controlledDetailsOpen,
  onDetailsOpenChange,
}: InboxRowProps) {
  // The slug maps belong to the host; peer facts must not borrow its artwork.
  const projectIcon = facts?.station ? undefined : suppliedProjectIcon;
  const projectAccent = facts?.station ? undefined : suppliedProjectAccent;
  const identity = workIdentityMarks(item, agents);
  // #3159: a row whose conversation a message may reference is a drag source.
  const referenceable = useReferenceableConversations();
  const discardThreadId = onDraftDiscarded ? draftDiscardThreadId(item) : null;
  const hover = useInboxRowHoverCard();
  // Only this Station's own conversations: a remote row reads elsewhere.
  const prefetch = useTranscriptWindowPrefetch(
    item.environmentId || facts?.station ? undefined : item.conversationId,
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
  } = useInboxRowIdentityActions(item);
  // A sheet that stays open across shelf changes needs the new row’s anchor.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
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
  const claims = useSessionWorkClaims(facts?.hostDetails === false ? {} : item);
  const remoteProject = Boolean(item.environmentId || facts?.station);
  const stationLabel = facts?.station?.label ?? item.environmentLabel;
  const chips = inboxRowChips(item, {
    isWoken,
    claims,
    stationLabel,
    unread,
  });
  // Provider identity does not establish which app originated a transcript.
  const agentText = item.agentLabel;
  const directoryContext =
    !item.projectSlug && item.projectLabel === 'No project' && item.cwdLabel;
  const contextLabel = directoryContext
    ? directoryContext
    : compact &&
        !remoteProject &&
        facts?.hostDetails !== false &&
        item.delegationEnvironmentKind !== 'peer'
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
    if (chatList || !rowActionsEnabled || detailsOpen || !rowButtonRef.current)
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
  const actions = inboxRowActions({
    title: item.title,
    now,
    open: () => onActivate(item),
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
          choose: (wakeAt, trigger) => onSnoozeWake(item, wakeAt, trigger),
        }
      : undefined,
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
  const sheetMenu =
    hoverCard &&
    detailsOpen &&
    mounted &&
    (rowActionsEnabled || actions.some((action) => action.id !== 'open')) ? (
      <div
        className="menu-surface chat-dock-inbox-details__menu"
        data-testid="inbox-row-details-actions"
      >
        {rowActionsEnabled && (
          <InboxIdentityCommands actions={[pinAction, ...copyActions]} />
        )}
        {actions.map((action) =>
          action.kind === 'snooze' && !action.isSnoozed ? (
            <fieldset key={action.id} className="menu-group">
              <legend className="menu-group__label">Snooze until</legend>
              {action.choices().map((choice) => (
                <Button
                  key={choice.label}
                  variant="ghost"
                  className="menu-row"
                  onClick={() =>
                    fromSheet((trigger) =>
                      action.choose(choice.wakeAt, trigger),
                    )
                  }
                >
                  <span className="menu-row__glyph" aria-hidden="true">
                    <TimeGlyph />
                  </span>
                  <span>{choice.label}</span>
                  <span className="row-menu__hint">
                    <span className="sr-only">, </span>
                    {choice.hint}
                  </span>
                </Button>
              ))}
            </fieldset>
          ) : (
            <div key={action.id} className="menu-group">
              {action.kind === 'snooze' ? (
                <Button
                  variant="ghost"
                  className="menu-row"
                  onClick={() =>
                    fromSheet((trigger) => action.choose(null, trigger))
                  }
                >
                  <span className="menu-row__glyph" aria-hidden="true">
                    <ReturnGlyph />
                  </span>
                  {action.label}
                </Button>
              ) : action.kind === 'discard' ? (
                renderDiscard(action, true)
              ) : (
                <InboxCommandButton
                  action={action}
                  placement="sheet"
                  onSelect={() => fromSheet(action.select)}
                />
              )}
            </div>
          ),
        )}
      </div>
    ) : undefined;
  const gesture = useContextMenuGesture({
    enabled: chrome === 'hover' ? rowActionsEnabled : details || !!onHoldRow,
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
  const projectLine = (
    <InboxRowProjectLine
      item={item}
      statusId={statusId}
      contextLabel={contextLabel}
      folder={Boolean(directoryContext)}
      compact={summary}
      projectAccent={projectAccent}
      projectIcon={projectIcon}
      remoteProject={remoteProject}
      stationLabel={summary ? stationLabel : undefined}
      hasUnsentDraft={hasUnsentDraft}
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
    size === 'slim' && agentText,
    item.controlMode === 'read-only-attached' && 'third-party session',
    unread ? 'unread' : readUnknown ? 'read status unknown' : '',
    hasUnsentDraft && 'unsent draft',
  ]
    .filter(Boolean)
    .join(', ');
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover/focus host for the metadata card; the keyboard paths are the row button (focus opens the card) and Escape (the card closes itself).
    <div
      className={[
        'chat-dock-inbox__row',
        'inbox-row',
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
      data-status-rung={status.rung}
      data-lane={status.lane}
      onPointerMoveCapture={chatList?.option?.onHover}
      {...gesture}
      onPointerDown={(event) => {
        gesture.onPointerDown(event);
        swipe.onPointerDown(event);
      }}
      onPointerMove={(event) => {
        gesture.onPointerMove(event);
        swipe.onPointerMove(event);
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
      onClickCapture={(event) => {
        swipe.onClickCapture(event);
        if (!event.isPropagationStopped()) gesture.onClickCapture(event);
      }}
      onKeyDown={(event) => {
        if (
          ((chrome === 'hover' && rowActionsEnabled) || actionsOnHold) &&
          event.target === rowButtonRef.current &&
          isContextMenuKey(event)
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (chrome === 'hover') openContext(rowButtonRef.current, null);
          else if (onHoldRow) onHoldRow(item);
          else openDetails();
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
        if (tooltip && !context && !detailsOpen && !hoverQuiet.current)
          hover.onPointerEnter(event);
      }}
      onPointerLeave={() => {
        prefetch.onPointerLeave();
        if (!menuOpen.current) hoverQuiet.current = false;
        if (tooltip) hover.onPointerLeave();
      }}
      onFocus={(event) => {
        prefetch.onFocus();
        if (
          tooltip &&
          !context &&
          !detailsOpen &&
          !hoverQuiet.current &&
          event.target.matches(':focus-visible')
        )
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
              <InboxCommandButton
                key={action.id}
                action={action}
                placement="swipe"
              />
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
        aria-describedby={describedBy}
        aria-pressed={selectedIds ? selectedIds.has(item.id) : undefined}
        aria-current={isCurrent ? 'true' : undefined}
        onClick={() =>
          selectedIds && onSelectRow ? onSelectRow(item) : onActivate(item)
        }
        {...(!chatList?.option && referenceable?.ids.has(item.id)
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
        {summary && size !== 'slim' ? (
          <>
            <InboxRowSummary
              item={item}
              now={now}
              status={status}
              statusId={statusId}
              pinned={pinned}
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
              {chatList && status.rung === 'running' ? (
                <span className="button__spinner" aria-hidden="true" />
              ) : (
                <InboxRowStatusGlyph rung={status.rung} />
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
            {stationLabel && !chatList && (
              <span className="inbox-row__slim-remote">
                <bdi>{stationLabel}</bdi>
              </span>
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
            {hasTime && (
              <span className="inbox-row__time">
                {relativeTime(item.updatedAt, now)}
              </span>
            )}
          </>
        ) : (
          <>
            {/* What, then its state, then who and where:
                the title leads, with the time beside it in the slot the
                hover actions take over. */}
            <span className="inbox-row__headline">
              <InboxRowTitle title={item.title} pinned={pinned} />{' '}
              {/* Never a fabricated duration: an item with no real
                  timestamp shows no time. */}
              {hasTime && (
                <span className="inbox-row__time">
                  {relativeTime(item.updatedAt, now)}
                </span>
              )}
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
        {spokenContext && (
          <>
            {' '}
            <span className="sr-only">{spokenContext}</span>
          </>
        )}
      </button>
      {!chatList && !actionsOnHold && facts?.pullRequests?.length ? (
        <InboxLinkedPullRequest
          links={facts?.pullRequests}
          projectSlug={item.projectSlug}
        />
      ) : null}
      {!chatList && facts?.observedWorkspace?.diffStat && (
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
            <RowMenu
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
      {!chatList && facts?.unconfirmedDelivery && (
        <UnconfirmedDeliveryFlag
          turns={facts.unconfirmedDelivery}
          checkable={!remoteProject && facts.hostDetails !== false}
          title={item.title}
          id={flagId}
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
            pending={null}
            componentProps={{ threadId: item.orchestrationThreadId }}
          />
        )}
      {rowActionsEnabled && context && rowButtonRef.current && (
        <ContextMenu
          at={context}
          origin={rowButtonRef.current}
          label={`Actions for ${item.title}`}
          actions={[
            pinAction,
            ...(hoverCard
              ? [
                  {
                    key: 'details',
                    label: 'View details',
                    onSelect: openDetails,
                  },
                ]
              : []),
            ...copyActions,
            ...inboxContextActions(actions, rowButtonRef.current),
            ...(onCloseChat
              ? [
                  {
                    key: 'close-chat',
                    label: 'Close chat',
                    onSelect: () => {
                      if (rowButtonRef.current)
                        onCloseChat(item, rowButtonRef.current);
                    },
                  },
                ]
              : []),
            ...(serverDiscard
              ? [
                  {
                    key: 'discard-draft',
                    label: serverDiscard.label,
                    tone: 'danger' as const,
                    onSelect: () => discardButtonRef.current?.click(),
                  },
                ]
              : []),
          ]}
          onClose={closeContext}
        />
      )}
      {tooltip && !context && !detailsOpen && hover.anchor && (
        <LazyBoundary
          load={loadChatInboxHoverCard}
          pending={null}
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
            pending={null}
            componentProps={{
              item,
              now,
              facts,
              gitLocation,
              projectAccent,
              projectIcon,
              triggerRef: sheetTriggerRef,
              onClose: () => setDetailsOpen(false),
              actions: sheetMenu,
            }}
          />
        )}
    </div>
  );
}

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
  } = useInboxRowIdentityActions(item);
  const openContext = (
    element: HTMLElement,
    point: ContextMenuPoint | null,
  ) => {
    rowButtonRef.current?.focus();
    setContext(contextMenuAnchor(element, point));
    return true;
  };
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const gesture = useContextMenuGesture({
    enabled: rowActionsEnabled && (chrome === 'hover' || Boolean(onHoldRow)),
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
      className={`chat-dock-inbox__row inbox-row inbox-row--card inbox-row--${chrome}${menu && !attention ? ' inbox-row--has-actions' : ''}${attention ? ' inbox-row--task-attention' : ''}`}
      data-row-key={item.id}
      {...gesture}
    >
      <button
        type="button"
        className="chat-dock-inbox__item inbox-row__open"
        ref={rowButtonRef}
        aria-label={`Open task ${item.title}${pinned ? ', Pinned' : ''}`}
        aria-pressed={selectedIds ? selectedIds.has(item.id) : undefined}
        onKeyDown={(event) => {
          if (
            !rowActionsEnabled ||
            !isContextMenuKey(event) ||
            (chrome !== 'hover' && !onHoldRow)
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          if (chrome === 'hover') openContext(event.currentTarget, null);
          else onHoldRow?.(item);
        }}
        aria-describedby={`${id}-project ${id}`}
        onClick={() =>
          selectedIds && onSelectRow ? onSelectRow(item) : onActivate(item)
        }
      >
        {selectedIds && (
          <span aria-hidden="true" className="inbox-row__selection-mark">
            {selectedIds.has(item.id) ? <CheckGlyph /> : null}
          </span>
        )}
        <InboxRowSummary
          item={item}
          now={now}
          status={status}
          statusId={id}
          pinned={pinned}
        >
          <InboxRowProjectLine
            showTaskPrefix={!attention}
            item={item}
            statusId={id}
            contextLabel={projectName ?? item.projectLabel}
            projectAccent={projectAccent}
            projectIcon={projectIcon}
            stationLabel={facts?.station?.label ?? item.environmentLabel}
          />
          {attention && <span className="inbox-row__task-kind">Task</span>}
        </InboxRowSummary>
      </button>
      {rowActionsEnabled && context && rowButtonRef.current && (
        <ContextMenu
          at={context}
          origin={rowButtonRef.current}
          label={`Actions for task ${item.title}`}
          actions={[
            pinAction,
            ...copyActions,
            ...inboxContextActions(actions, rowButtonRef.current),
          ]}
          onClose={closeContext}
        />
      )}
      {rowActionsEnabled && detailsOpen && mounted && onDetailsOpenChange && (
        <LazyBoundary
          load={loadChatInboxDetailsSheet}
          pending={null}
          componentProps={{
            item,
            now,
            facts,
            projectAccent,
            projectIcon,
            triggerRef: rowButtonRef,
            onClose: () => onDetailsOpenChange(false),
            actions: (
              <div className="menu-surface chat-dock-inbox-details__menu">
                <InboxIdentityCommands actions={[pinAction, ...copyActions]} />
              </div>
            ),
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
          <p>{attention.reason}</p>
          <div className="inbox-row__task-attention-actions">
            {attention.actions}
          </div>
        </div>
      ) : (
        menu && (
          <div className="inbox-row__actions">
            <RowMenu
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

/**
 * What a row's Mark done does, decided once: the person's settlement where
 * it reaches the row (synced across their devices), otherwise this device's
 * dismissal (or, for a third-party Session, hiding it on the host). A row
 * already done offers Reopen, which undoes whichever it was.
 */
function inboxRowDone(
  groupId: MobileActivityGroup['id'],
  item: HomeWorkItem,
  conversationId: string | undefined,
  {
    settled,
    pending,
    onSettle,
    onDismiss,
    onRestore,
  }: {
    settled: Readonly<Record<string, string>>;
    pending: boolean;
    onSettle: NonNullable<InboxGroupListProps['onSettle']>;
    onDismiss?: InboxGroupListProps['onDismiss'];
    onRestore?: InboxGroupListProps['onRestore'];
  },
): InboxRowProps['done'] {
  if (groupId === 'dismissed')
    return onRestore
      ? {
          done: true,
          onSelect: (action) => onRestore(item, action),
        }
      : undefined;
  if (conversationId) {
    const isSettled = Object.hasOwn(settled, conversationId);
    return {
      done: isSettled,
      pending,
      onSelect: (action) => onSettle(conversationId, !isSettled, action),
    };
  }
  return onDismiss
    ? {
        done: false,
        onSelect: (action) => onDismiss(item, action),
      }
    : undefined;
}

export type CollapsibleInboxSectionId = InboxSectionId;

export interface InboxGroupListProps {
  requestedDetails?: string | null;
  onConsumeDetails?: () => void;
  groups: MobileActivityGroup[];
  /** Namespace for the group-label element ids (two hosts, one document). */
  idPrefix: string;
  activeChatSessionId: string | null;
  now: number;
  /**
   * Desktop chrome: the snoozed/earlier sections toggle collapsed, persisted
   * by the host. Absent (sheet chrome) renders plain labeled groups.
   */
  collapsible?: {
    sections: Partial<Record<CollapsibleInboxSectionId, boolean>>;
    onToggle: (id: CollapsibleInboxSectionId) => void;
    order?: readonly InboxSectionId[];
    onReorder?: (order: InboxSectionId[]) => void;
  };
  /** Sheet chrome: each group label says how many ("Needs you · 2"). */
  showGroupCounts?: boolean;
  onCloseChat?: InboxRowProps['onCloseChat'];
  canCloseChat?: (item: HomeWorkItem) => boolean;
  onActivate: (item: HomeWorkItem) => void;
  onOpenTaskQuestions?: (item: HomeWorkItem) => void;
  actionsOnHold?: boolean;
  onSelectRow?: (item: HomeWorkItem) => void;
  onHoldRow?: (item: HomeWorkItem) => void;
  selectedIds?: ReadonlySet<string> | null;
  onSnoozeWake: InboxRowProps['onSnoozeWake'];
  /**
   * Mark done on this device (a dismissal, or hiding a third-party Session
   * on the host): the row's Mark done where the person's settlement does not
   * reach it. Absent, such rows offer no Mark done.
   */
  onDismiss?: (item: HomeWorkItem, action: HTMLButtonElement) => void;
  /** Reopen a row marked done that way. */
  onRestore?: (item: HomeWorkItem, action: HTMLButtonElement) => void;
  /** Mark done (or Reopen) through the person's settlement. */
  onSettle?: (
    conversationId: string,
    settled: boolean,
    action: HTMLButtonElement,
  ) => void;
  swipeActions?: boolean;
  onDraftDiscarded?: InboxRowProps['onDraftDiscarded'];
  /** Live agent catalog for the rows' leading icons — see `InboxRowProps`. */
  agents?: InboxRowProps['agents'];
  /**
   * Local session git locations by thread id — the host's session
   * records, passed once. Rows resolve their own `gitLocation` from their
   * `orchestrationThreadId`; a row that resolves nothing gets no git
   * section (see `InboxRowProps.gitLocation`). Must be referentially stable
   * across renders for the same reason `agents` is.
   */
  gitLocationByThreadId?: ReadonlyMap<string, GitReadLocation>;
  /**
   * Project accents by slug (`useProjectAccents`). Rows resolve their own
   * `projectAccent` through `rowProjectMarks`. Referentially stable, like
   * the other shared props.
   */
  projectNames?: ReadonlyMap<string, string>;
  projectAccentBySlug?: ReadonlyMap<string, string>;
  /** Project icons by slug (`useProjectIcons`), resolved like the accents. */
  projectIconBySlug?: ReadonlyMap<string, string>;
  /** See `InboxRowProps.chrome`. */
  chrome?: InboxRowProps['chrome'];
  actionsInDetails?: InboxRowProps['actionsInDetails'];
  /**
   * Status facts by item id (`buildWorkFacts`), the host's session and chat
   * records read once. Referentially stable, like the other shared props.
   */
  workFacts?: WorkFactsById;
}

/** Snoozed and settled ("Earlier") work renders as the slim one-line row. */
const SLIM_GROUPS: ReadonlySet<MobileActivityGroup['id']> = new Set([
  'snoozed',
  'earlier',
]);

export function InboxGroupList({
  groups,
  idPrefix,
  activeChatSessionId,
  now,
  collapsible,
  showGroupCounts = false,
  onActivate,
  onOpenTaskQuestions,
  actionsOnHold = false,
  onSelectRow,
  onHoldRow,
  selectedIds,
  requestedDetails,
  onConsumeDetails,
  onSnoozeWake,
  onDismiss,
  onRestore,
  onSettle,
  onCloseChat,
  canCloseChat,
  swipeActions,
  onDraftDiscarded,
  agents,
  gitLocationByThreadId,
  projectNames,
  projectAccentBySlug,
  projectIconBySlug,
  chrome,
  actionsInDetails,
  workFacts,
}: InboxGroupListProps) {
  const [expandedFamilies, setExpandedFamilies] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const resolutionState = useConversationWorkState();
  const [settledVisibleCount, setSettledVisibleCount] =
    useState(SETTLED_PAGE_SIZE);
  // Shelves whose rows past the recency window the person asked to see.
  const [olderShown, setOlderShown] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // Owned here, by item id, so the sheet outlives the row's remount when
  // the item moves to another lane.
  const [detailsFor, setDetailsFor] = useState<string | null>(null);
  useEffect(() => {
    if (requestedDetails) {
      setDetailsFor(requestedDetails);
      onConsumeDetails?.();
    }
  }, [requestedDetails, onConsumeDetails]);
  const [swipedFor, setSwipedFor] = useState<string | null>(null);
  const isCurrent = (item: HomeWorkItem) =>
    isCurrentInboxItem(item, activeChatSessionId);
  /** The row holds the open chat itself or, folded under it, as a member. */
  const holdsCurrent = (group: MobileActivityGroup, item: HomeWorkItem) =>
    isCurrent(item) ||
    Boolean(group.childrenById?.get(item.id)?.some(isCurrent));
  /**
   * The rows a group actually renders, including the current row beyond page
   * one. A collapsed section still shows the open chat's row under its
   * header, so the chat on screen is never hidden from the list.
   */
  /** The shelf's rows within reach: its window, then older ones once asked. */
  const reachableItems = (group: MobileActivityGroup): HomeWorkItem[] =>
    group.older?.length
      ? olderShown.has(group.id)
        ? [...group.items, ...group.older]
        : [
            ...group.items,
            ...group.older.filter((item) => holdsCurrent(group, item)),
          ]
      : group.items;
  const renderedItems = (group: MobileActivityGroup): HomeWorkItem[] => {
    const collapsed =
      collapsible &&
      group.id !== 'dismissed' &&
      collapsible.sections[group.id] === false;
    const reachable = reachableItems(group);
    if (collapsed) return reachable.filter((item) => holdsCurrent(group, item));
    if (group.id === 'earlier' || group.id === 'settled')
      return reachable.filter(
        (item, index) =>
          index < settledVisibleCount || holdsCurrent(group, item),
      );
    return reachable;
  };
  // A sheet belongs to a row that is on screen. Once its row is gone
  // (collapsed, folded away, discarded, snoozed) the open state is cleared,
  // so the sheet cannot reopen unprompted when the row comes back.
  const rowRendered = (rowId: string | null) =>
    rowId !== null &&
    groups.some((group) =>
      renderedItems(group).some(
        (item) =>
          item.id === rowId ||
          group.childrenById?.get(item.id)?.some((child) => child.id === rowId),
      ),
    );
  const detailsRowRendered = rowRendered(detailsFor);
  const swipedRowRendered = rowRendered(swipedFor);
  useEffect(() => {
    if (detailsFor !== null && !detailsRowRendered) setDetailsFor(null);
  }, [detailsFor, detailsRowRendered]);
  useEffect(() => {
    if (swipedFor !== null && !swipedRowRendered) setSwipedFor(null);
  }, [swipedFor, swipedRowRendered]);
  const renderItem = (group: MobileActivityGroup, item: HomeWorkItem) => {
    const facts = workFacts?.get(item.id);
    const conversationId = inboxResolutionId(
      item,
      facts,
      resolutionState.supported,
    );
    const done = inboxRowDone(group.id, item, conversationId, {
      settled: resolutionState.settled,
      pending: resolutionState.change.isPending,
      // A host without its own (and its Undo) settles directly.
      onSettle:
        onSettle ??
        ((id, settledNow) =>
          resolutionState.change.mutate({
            conversationId: id,
            settled: settledNow,
          })),
      onDismiss,
      onRestore,
    });
    const project =
      facts?.hostDetails === false ||
      facts?.station ||
      item.environmentId ||
      item.delegationEnvironmentKind === 'peer'
        ? {}
        : {
            ...rowProjectMarks(item, projectAccentBySlug, projectIconBySlug),
            projectName: item.projectSlug
              ? projectNames?.get(item.projectSlug)
              : undefined,
          };
    return item.kind === 'task' ? (
      <InboxTaskRow
        {...project}
        chrome={chrome}
        onHoldRow={onHoldRow}
        onSelectRow={onSelectRow}
        selectedIds={selectedIds}
        detailsOpen={detailsFor === item.id}
        onDetailsOpenChange={(open) => setDetailsFor(open ? item.id : null)}
        item={item}
        now={now}
        facts={facts}
        onActivate={onActivate}
        onOpenTaskQuestions={
          (group.id === 'needsYou' || group.id === 'pinned') &&
          !item.environmentId &&
          facts?.hostDetails !== false
            ? onOpenTaskQuestions
            : undefined
        }
        onSnoozeWake={group.id === 'dismissed' ? undefined : onSnoozeWake}
        isSnoozed={group.id === 'snoozed'}
        done={done}
      />
    ) : (
      <InboxRow
        key={item.id}
        {...project}
        compact
        onCloseChat={canCloseChat?.(item) ? onCloseChat : undefined}
        actionsOnHold={actionsOnHold}
        onSelectRow={onSelectRow}
        onHoldRow={onHoldRow}
        selectedIds={selectedIds}
        inlineApproval={group.id === 'needsYou' || group.id === 'pinned'}
        item={item}
        isCurrent={isCurrent(item)}
        isSnoozed={group.id === 'snoozed'}
        now={now}
        onActivate={onActivate}
        onSnoozeWake={group.id === 'dismissed' ? undefined : onSnoozeWake}
        done={done}
        swipeActions={swipeActions}
        swipeOpen={swipedFor === item.id}
        onSwipeOpenChange={(open) =>
          setSwipedFor((current) =>
            open ? item.id : current === item.id ? null : current,
          )
        }
        onDraftDiscarded={onDraftDiscarded}
        agents={agents}
        chrome={chrome}
        actionsInDetails={actionsInDetails}
        facts={facts}
        detailsOpen={detailsFor === item.id}
        onDetailsOpenChange={(open) => setDetailsFor(open ? item.id : null)}
        size={!actionsOnHold && SLIM_GROUPS.has(group.id) ? 'slim' : 'card'}
        gitLocation={
          gitLocationByThreadId?.get(
            item.orchestrationThreadId ?? item.chatSessionId ?? '',
          ) ?? undefined
        }
      />
    );
  };
  const renderRow = (group: MobileActivityGroup, item: HomeWorkItem) => (
    <WorkItemFamily
      key={item.id}
      root={item}
      members={group.childrenById?.get(item.id)}
      now={now}
      forceExpanded={group.childrenById?.get(item.id)?.some(isCurrent)}
      expanded={expandedFamilies.has(item.id)}
      onExpandedChange={(open) =>
        setExpandedFamilies((previous) => {
          const next = new Set(previous);
          if (open) next.add(item.id);
          else next.delete(item.id);
          return next;
        })
      }
      onMembersHidden={() => {
        if (
          group.childrenById
            ?.get(item.id)
            ?.some((child) => child.id === detailsFor)
        )
          setDetailsFor(null);
      }}
      renderRow={(member) => renderItem(group, member)}
    />
  );
  const isGroupExpanded = (group: MobileActivityGroup) =>
    group.id === 'dismissed' ||
    !collapsible ||
    collapsible.sections[group.id] !== false;
  const savedOrder = collapsible?.order ?? [];
  const orderWithPin: readonly InboxSectionId[] = savedOrder.includes('pinned')
    ? savedOrder
    : ['pinned', ...savedOrder];
  const sectionOrder = [
    ...new Set([
      ...orderWithPin,
      ...groups.flatMap((group) =>
        group.id === 'dismissed' ? [] : [group.id],
      ),
      ...INBOX_SECTION_IDS,
    ]),
  ];
  const shelfRank = (group: MobileActivityGroup) =>
    group.id === 'pinned'
      ? -1
      : !collapsible?.order?.length &&
          (group.id === 'earlier' ||
            (group.id === 'settled' && resolutionState.supported))
        ? 2
        : isGroupExpanded(group)
          ? 0
          : 1;
  const visibleGroups = groups
    .filter((group) => group.items.length > 0 || Boolean(group.older?.length))
    .sort(
      (left, right) =>
        shelfRank(left) - shelfRank(right) ||
        (left.id === 'dismissed'
          ? sectionOrder.length
          : sectionOrder.indexOf(left.id)) -
          (right.id === 'dismissed'
            ? sectionOrder.length
            : sectionOrder.indexOf(right.id)),
    );
  const peersOf = (group: MobileActivityGroup) =>
    visibleGroups.filter(
      (peer) =>
        peer.id !== 'dismissed' &&
        peer.id !== 'pinned' &&
        isGroupExpanded(peer) === isGroupExpanded(group),
    );
  const moveSection = (group: MobileActivityGroup, offset: -1 | 1) => {
    if (group.id === 'dismissed') return;
    const peers = peersOf(group);
    const adjacent = peers[peers.indexOf(group) + offset];
    if (!adjacent || adjacent.id === 'dismissed') return;
    const order = [...sectionOrder];
    const from = order.indexOf(group.id);
    const to = order.indexOf(adjacent.id);
    [order[from], order[to]] = [order[to], order[from]];
    collapsible?.onReorder?.(order);
  };
  // Collapsed shelves dock at the bottom below expanded work. With nothing
  // expanded there is nothing to dock below, so they stack from the top
  // rather than leaving the list empty above them.
  const firstCollapsed = visibleGroups.some(isGroupExpanded)
    ? visibleGroups.find((group) => !isGroupExpanded(group))
    : undefined;
  return (
    <>
      {resolutionState.query.isError && (
        <ErrorState
          variant="compact"
          title="Conversation resolution unavailable"
          action={
            <Button
              variant="secondary"
              onClick={() => void resolutionState.query.refetch()}
            >
              Retry
            </Button>
          }
        />
      )}
      {visibleGroups.map((group) => {
        const collapsibleId: CollapsibleInboxSectionId | null =
          collapsible && group.id !== 'dismissed' ? group.id : null;
        const isExpanded = isGroupExpanded(group);
        // Whether a count shows is this host's choice (`showGroupCounts`, and
        // a collapsed Snoozed always says how many it hides); how it reads is
        // the shared label's: "Snoozed · 2", visible text, never a badge.
        const count =
          !isExpanded ||
          group.id === 'dismissed' ||
          resolutionState.supported ||
          (collapsible && group.id === 'snoozed') ||
          showGroupCounts
            ? group.id === 'needsYou'
              ? workAttentionCount(
                  group.items,
                  now,
                  group.childrenById,
                  workFacts,
                )
              : group.items.length + (group.older?.length ?? 0)
            : undefined;
        const label = <WorkGroupLabel label={group.label} count={count} />;
        const labelId = `${idPrefix}-${group.id}`;

        return (
          <section
            key={group.id}
            className={`chat-dock-inbox__group${!isExpanded ? ' chat-dock-inbox__group--collapsed' : ''}${group === firstCollapsed ? ' chat-dock-inbox__group--shelf-start' : ''}`}
            aria-labelledby={labelId}
          >
            {collapsibleId ? (
              <div className="chat-dock-inbox__section-header">
                <DisclosureToggle
                  id={labelId}
                  className="chat-dock-inbox__section-toggle"
                  expanded={isExpanded}
                  onToggle={() => collapsible!.onToggle(collapsibleId)}
                >
                  {label}
                </DisclosureToggle>
                {group.id !== 'pinned' &&
                  collapsible?.onReorder &&
                  peersOf(group).length > 1 && (
                    <ActionOverflowMenu
                      label={`Arrange ${group.label} section`}
                      actions={[
                        {
                          key: 'up',
                          label: 'Move up',
                          disabled: peersOf(group).indexOf(group) === 0,
                          onSelect: () => moveSection(group, -1),
                        },
                        {
                          key: 'down',
                          label: 'Move down',
                          disabled: peersOf(group).at(-1) === group,
                          onSelect: () => moveSection(group, 1),
                        },
                      ]}
                    />
                  )}
              </div>
            ) : (
              <h3 id={labelId} className="chat-dock-inbox__group-label">
                {label}
              </h3>
            )}

            {renderedItems(group).map((item) => renderRow(group, item))}
            {isExpanded &&
              (group.id === 'earlier' || group.id === 'settled') &&
              settledVisibleCount < reachableItems(group).length && (
                <Button
                  variant="ghost"
                  className="chat-dock-inbox__show-more"
                  aria-label="Show more earlier chats and tasks"
                  onClick={(event) => {
                    const container = event.currentTarget.closest('section');
                    const previous = new Set(
                      container?.querySelectorAll('.chat-dock-inbox__item'),
                    );
                    const lastPage =
                      settledVisibleCount + SETTLED_PAGE_SIZE >=
                      group.items.length;
                    const restoreFocus =
                      document.activeElement === event.currentTarget;
                    setSettledVisibleCount(
                      (count) => count + SETTLED_PAGE_SIZE,
                    );
                    if (lastPage && restoreFocus)
                      requestAnimationFrame(() => {
                        Array.from(
                          container?.querySelectorAll<HTMLButtonElement>(
                            '.chat-dock-inbox__item',
                          ) ?? [],
                        )
                          .find((row) => !previous.has(row))
                          ?.focus();
                      });
                  }}
                >
                  Show more
                </Button>
              )}
            {isExpanded &&
              Boolean(group.older?.length) &&
              !olderShown.has(group.id) &&
              (group.id !== 'settled' ||
                settledVisibleCount >= group.items.length) && (
                <Button
                  variant="ghost"
                  className="chat-dock-inbox__show-more"
                  aria-label={`Show ${group.older!.length} older ${group.label} ${group.older!.length === 1 ? 'item' : 'items'}`}
                  onClick={(event) => {
                    const container = event.currentTarget.closest('section');
                    const previous = new Set(
                      container?.querySelectorAll('.chat-dock-inbox__item'),
                    );
                    const restoreFocus =
                      document.activeElement === event.currentTarget;
                    setOlderShown((shown) => new Set(shown).add(group.id));
                    // The first page of older rows shows at once.
                    if (group.id === 'settled')
                      setSettledVisibleCount((count) =>
                        Math.max(count, group.items.length + SETTLED_PAGE_SIZE),
                      );
                    if (restoreFocus)
                      requestAnimationFrame(() => {
                        Array.from(
                          container?.querySelectorAll<HTMLButtonElement>(
                            '.chat-dock-inbox__item',
                          ) ?? [],
                        )
                          .find((row) => !previous.has(row))
                          ?.focus();
                      });
                  }}
                >
                  Show older
                </Button>
              )}
          </section>
        );
      })}
    </>
  );
}
