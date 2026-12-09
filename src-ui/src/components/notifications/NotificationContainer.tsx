import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import { INBOX_PATH } from '@kontourai/station-contracts/surface-deep-link';
import {
  captureReturnFocus,
  restoreReturnFocus,
} from '@kontourai/station-shared/return-focus';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useActiveChatIds } from '../../contexts/ActiveChatsContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import {
  toastStore,
  useNotificationHistory,
  useToast,
} from '../../contexts/ToastContext';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import { useIsMobile } from '../../hooks/useIsMobile';
import {
  PRESENCE_FALLBACK_MS,
  usePresenceList,
} from '../../hooks/usePresenceList';
import { useSwipeToDismiss } from '../../hooks/useSwipeToDismiss';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { requestTroubleshoot } from '../../lib/troubleshootEvents';
import { relativeTime } from '../../utils/relativeTime';
import { ActionOverflowMenu, type OverflowAction } from '../ActionOverflowMenu';
import { Button } from '../Button';
import { CheckGlyph, WarningGlyph } from '../icons/Glyph';
import { ProviderAmbiguityRecovery } from '../ProviderAmbiguityRecovery';
import {
  focusRenderedApprovalCard,
  getApprovalClaims,
  OPEN_APPROVAL_QUEUE_EVENT,
  subscribeApprovalClaims,
} from '../status/approvalReveal';
import './NotificationContainer.css';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { selectToastStackItems } from './toast-stack-layout';

type Notification = ReturnType<typeof useNotificationHistory>[number];

function notificationKey(item: Notification) {
  return item.id;
}

function belongsToApprovalQueue(item: Notification) {
  return item.type === 'tool-approval' || item.type === 'pairing-request';
}

function ToastCard({
  notification,
  dismissToast,
  getSessionShortcut,
  handleNavigateTo,
  handleAction,
  onActivate,
  clickable,
  swipeToDismiss = false,
  queueKey,
  onMenuOpenChange,
}: {
  notification: Notification;
  dismissToast: (id: string) => void;
  getSessionShortcut: (sessionId: string | undefined) => string | null;
  handleNavigateTo: (
    metadata: Record<string, unknown>,
    toastId: string,
  ) => void;
  /**
   * Optional: only the approval-queue call site (tool-approval/pairing-request
   * items) ever needs this — the transient toast-stack call site filters
   * those types out entirely (see `transientNotifications` below), so it has
   * no real `handleAction` to pass and shouldn't need to invent one just to
   * satisfy a prop this component structurally never exercises there.
   */
  handleAction?: (notificationId: string, actionId: string) => void;
  onActivate?: () => void;
  clickable: boolean;
  /** Transient toasts only: a touch swipe sideways dismisses the card. */
  swipeToDismiss?: boolean;
  /**
   * Approval queue only: the requests in the queue. A change closes an open
   * session-grant menu, so its fixed-position list never sits over a card that
   * arrived or moved under it.
   */
  queueKey?: string;
  /** Approval queue only: whether this card's session-grant menu is open. */
  onMenuOpenChange?: (open: boolean) => void;
}) {
  const isApproval = notification.type === 'tool-approval';
  const isActivity = notification.type === 'tool-activity';
  const isTurn = notification.type === 'turn-activity';
  const isPairing = notification.type === 'pairing-request';
  const eyebrow = isApproval
    ? 'Approval request'
    : isActivity
      ? 'Tool activity'
      : isTurn
        ? 'Agent turn'
        : isPairing
          ? 'Access request'
          : null;
  // Any notification that carries actions can be a decision (a tool approval,
  // a pairing request, or a decision a newer server sends), so all of them
  // hold custom CSS off while shown.
  useDecisionSurface(
    'approval-toast',
    isApproval || isPairing || (notification.actions?.length ?? 0) > 0,
  );
  const cardRef = useRef<HTMLElement>(null);
  const swipe = useSwipeToDismiss(swipeToDismiss, () =>
    dismissToast(notification.id),
  );
  useEffect(() => {
    if (isApproval || isPairing) return;
    const element = cardRef.current;
    if (!element) return;
    const visible = () => {
      const rect = element.getBoundingClientRect();
      toastStore.setVisible(
        notification.id,
        rect.width > 0 &&
          rect.height > 0 &&
          rect.top >= 0 &&
          rect.bottom <= window.innerHeight,
      );
    };
    visible();
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver(
            ([entry]) => {
              toastStore.setVisible(
                notification.id,
                Boolean(
                  entry?.isIntersecting && entry.intersectionRatio >= 0.95,
                ),
              );
            },
            { threshold: [0, 0.95, 1] },
          );
    observer?.observe(element);
    window.addEventListener('resize', visible);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', visible);
      toastStore.setVisible(notification.id, false);
      for (const reason of ['hover', 'focus', 'details']) {
        toastStore.pause(notification.id, reason, false);
      }
    };
  }, [notification.id, isApproval, isPairing]);
  const shortcut = getSessionShortcut(notification.sessionId);
  // #4470: error toasts offer Troubleshoot here, at the one renderer, rather
  // than at each of the call sites that raise one. Not when the toast already
  // has two actions (#3045), and not on the flow's own failure toasts, or
  // troubleshooting would offer itself.
  // A transient toast offers ONE visible link action: the explicit actions,
  // then navigation (Open chat, View), then Troubleshoot, in that order, and
  // every one after the first goes in the card's menu. An approval or pairing
  // card in the queue keeps its decision buttons.
  const linkOnly = !isApproval && !isPairing;
  const ownActions = notification.actions ?? [];
  const canTroubleshoot =
    notification.type === 'error' &&
    !notification.dedupeKey?.startsWith('troubleshoot-') &&
    // A toast that already has two actions of its own does not get a third
    // (#3045).
    ownActions.length < 2;
  // One handler for a labelled button and a menu item, so the two cannot
  // answer differently.
  const runToastAction = (index: number) => {
    const action = notification.actions?.[index];
    if (!action || !toastStore.isCurrentScope(notification.stationScope))
      return;
    if (isApproval || isPairing) {
      action.onClick();
      dismissToast(notification.id);
    } else toastStore.runAction(notification.id, index);
  };
  const navigate = () => {
    if (!toastStore.isCurrentScope(notification.stationScope)) return;
    if (notification.onNavigate) {
      notification.onNavigate();
      dismissToast(notification.id);
    } else if (notification.metadata?.navigateTo != null)
      handleNavigateTo(notification.metadata, notification.id);
  };
  type ToastItem = {
    key: string;
    label: string;
    inMenu: boolean;
    index?: number;
    run: () => void;
  };
  const items: ToastItem[] = [];
  if (linkOnly) {
    ownActions.forEach((action, index) => {
      items.push({
        key: `${action.label}-${index}`,
        label: action.label,
        inMenu: Boolean(action.inMenu),
        index,
        run: () => runToastAction(index),
      });
    });
    if (notification.onNavigate && ownActions.length === 0)
      items.push({
        key: 'open-chat',
        label: 'Open chat',
        inMenu: false,
        run: navigate,
      });
    if (notification.metadata?.navigateTo != null)
      items.push({ key: 'view', label: 'View', inMenu: false, run: navigate });
    if (canTroubleshoot)
      items.push({
        key: 'troubleshoot',
        label: 'Troubleshoot',
        inMenu: false,
        run: () => {
          requestTroubleshoot({ message: notification.message });
          dismissToast(notification.id);
        },
      });
  }
  const firstVisible = items.findIndex((item) => !item.inMenu);
  const menuActions: OverflowAction[] = linkOnly
    ? items.flatMap((item, position) =>
        item.inMenu || position !== firstVisible
          ? [
              {
                key: item.key,
                label: item.label,
                disabled: notification.pendingAction !== undefined,
                onSelect: item.run,
              },
            ]
          : [],
      )
    : ownActions.flatMap((action, index) =>
        action.inMenu
          ? [
              {
                key: `${action.label}-${index}`,
                label: action.label,
                disabled: notification.pendingAction !== undefined,
                onSelect: () => runToastAction(index),
              },
            ]
          : [],
      );
  // Severity is the icon, in the tone's colour; there is no word before the
  // message. The icon is named for assistive technology.
  const toneIcon =
    notification.type === 'success' ? (
      <span className="toast-card__icon" role="img" aria-label="Success">
        <CheckGlyph />
      </span>
    ) : notification.type === 'warning' || notification.type === 'error' ? (
      <span
        className="toast-card__icon"
        role="img"
        aria-label={notification.type === 'error' ? 'Error' : 'Warning'}
      >
        <WarningGlyph />
      </span>
    ) : null;
  const message = notification.message.trim();
  const firstLine = message.split(/\r?\n/, 1)[0] ?? message;
  const providerRefusal =
    notification.metadata?.failureCode === MODEL_PROVIDER_AMBIGUOUS_CODE
      ? notification.metadata
      : undefined;
  const headline =
    !providerRefusal && firstLine.length > 160
      ? `${firstLine.slice(0, 157)}…`
      : firstLine;
  const attribution =
    typeof notification.metadata?.attribution === 'string'
      ? notification.metadata.attribution
      : undefined;
  const details = [
    headline !== message ? message : undefined,
    notification.metadata?.detail
      ? String(notification.metadata.detail)
      : undefined,
  ]
    .filter(Boolean)
    .join('\n\n');

  const activate = (event?: ReactMouseEvent | ReactKeyboardEvent) => {
    if (
      !clickable ||
      !onActivate ||
      !toastStore.isCurrentScope(notification.stationScope)
    )
      return;
    event?.stopPropagation?.();
    onActivate();
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (!clickable || event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activate(event);
    }
  };

  return (
    <article
      className={[
        'toast-card',
        ['success', 'warning', 'error'].includes(notification.type ?? '')
          ? `toast-card--${notification.type}`
          : '',
        isApproval ? 'toast-card--approval' : '',
        isPairing ? 'toast-card--pairing' : '',
        isTurn ? 'toast-card--turn' : '',
        providerRefusal ? 'toast-card--provider-refusal' : '',
        clickable ? 'toast-card--clickable' : '',
        swipeToDismiss ? 'toast-card--swipe' : '',
        swipe.dragging ? 'toast-card--dragging' : '',
        swipe.leaving ? 'toast-card--leaving' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-testid="toast-card"
      ref={cardRef}
      style={swipeToDismiss ? swipe.style : undefined}
      onPointerDown={swipe.onPointerDown}
      onPointerMove={swipe.onPointerMove}
      onPointerUp={swipe.onPointerUp}
      onPointerCancel={swipe.onPointerCancel}
      onLostPointerCapture={swipe.onLostPointerCapture}
      onClickCapture={swipe.onClickCapture}
      onMouseEnter={() => toastStore.pause(notification.id, 'hover', true)}
      onMouseLeave={() => toastStore.pause(notification.id, 'hover', false)}
      onFocusCapture={() => toastStore.pause(notification.id, 'focus', true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          toastStore.pause(notification.id, 'focus', false);
      }}
      {...(clickable
        ? {
            role: 'button',
            tabIndex: 0,
            onClick: () => activate(),
            onKeyDown,
          }
        : {})}
    >
      <div className="toast-card__header">
        <div className="toast-card__content">
          {eyebrow && (
            <div className="toast-card__meta">
              <span className="toast-card__eyebrow">{eyebrow}</span>
              <time className="toast-card__time">
                {relativeTime(notification.timestamp, Date.now())}
              </time>
            </div>
          )}
          <div className="toast-card__message">
            {toneIcon}
            {headline}
            {(notification.occurrences ?? 1) > 1 && (
              <span
                className="toast-card__repeat"
                role="img"
                aria-label={`repeated ${notification.occurrences} times`}
              >
                {' '}
                ×{notification.occurrences}
              </span>
            )}
          </div>
          {/*
            #1545: which command, or which file, the call will touch — so the
            operator is deciding about that rather than about the word "Bash".
            Already bounded, single-line and redacted by `toolRequestPreview`
            — render it as text, never re-truncate or re-format it here, and
            never present it as the complete tool input.
          */}
          {notification.toolPreview ? (
            <div className="toast-card__detail toast-card__detail--tool">
              {notification.toolPreview}
            </div>
          ) : null}
          {attribution && (
            <div className="toast-card__conversation">{attribution}</div>
          )}
          {providerRefusal && (
            <ProviderAmbiguityRecovery
              target={{
                environmentId:
                  typeof providerRefusal.environmentId === 'string'
                    ? providerRefusal.environmentId
                    : null,
              }}
            />
          )}
          {details ? (
            <details
              className="toast-card__diagnostics"
              onToggle={(event) =>
                toastStore.pause(
                  notification.id,
                  'details',
                  event.currentTarget.open,
                )
              }
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <summary>Details</summary>
              <div className="toast-card__detail">{details}</div>
            </details>
          ) : null}
          {notification.conversationTitle && notification.onNavigate && (
            <div className="toast-card__conversation">
              <span>{notification.conversationTitle}</span>
              {shortcut && (
                <kbd className="toast-card__shortcut">{shortcut}</kbd>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          className="toast-card__dismiss"
          aria-label={
            isApproval
              ? 'Dismiss approval alert'
              : isPairing
                ? 'Dismiss pairing request'
                : 'Dismiss notification'
          }
          onClick={(event) => {
            event.stopPropagation();
            dismissToast(notification.id);
          }}
        >
          ×
        </button>
      </div>

      {linkOnly && items.length > 0 && (
        <div className="toast-card__actions">
          {firstVisible >= 0 && (
            <Button
              variant="ghost"
              tone="link"
              size="sm"
              className="toast-card__action toast-card__action--link"
              disabled={notification.pendingAction !== undefined}
              aria-busy={
                (items[firstVisible]?.index !== undefined &&
                  notification.pendingAction === items[firstVisible]?.index) ||
                undefined
              }
              onClick={(event) => {
                event.stopPropagation();
                items[firstVisible]?.run();
              }}
            >
              {items[firstVisible]?.index !== undefined &&
              notification.pendingAction === items[firstVisible]?.index
                ? 'Working…'
                : items[firstVisible]?.label}
            </Button>
          )}
          {menuActions.length > 0 && (
            <ActionOverflowMenu
              closeWhen={queueKey}
              onOpenChange={onMenuOpenChange}
              label={notification.actionsMenuLabel ?? 'More actions'}
              actions={menuActions}
              triggerClassName="action-overflow__trigger toast-card__more"
            />
          )}
        </div>
      )}

      {!linkOnly && notification.actions && notification.actions.length > 0 && (
        <div className="toast-card__actions">
          {ownActions.map((action, index) =>
            action.inMenu ? null : (
              <Button
                key={`${action.label}-${index}`}
                variant={action.variant || 'secondary'}
                size="sm"
                className={`toast-card__action toast-card__action--${action.variant || 'secondary'}`}
                disabled={notification.pendingAction !== undefined}
                aria-busy={notification.pendingAction === index || undefined}
                onClick={(event) => {
                  event.stopPropagation();
                  runToastAction(index);
                }}
              >
                {notification.pendingAction === index
                  ? 'Working…'
                  : action.label}
              </Button>
            ),
          )}
          {menuActions.length > 0 && (
            <ActionOverflowMenu
              closeWhen={queueKey}
              onOpenChange={onMenuOpenChange}
              label={notification.actionsMenuLabel ?? 'More actions'}
              actions={menuActions}
            />
          )}
        </div>
      )}

      {notification.actionError && (
        <p className="toast-card__action-error" role="alert">
          {notification.actionError}
        </p>
      )}

      {isPairing && !notification.actions && (
        <div className="toast-card__actions">
          <button
            type="button"
            className="toast-card__action toast-card__action--primary"
            onClick={(event) => {
              event.stopPropagation();
              if (!toastStore.isCurrentScope(notification.stationScope)) return;
              handleAction?.(notification.id, 'allow');
              dismissToast(notification.id);
            }}
          >
            Allow
          </button>
          <button
            type="button"
            className="toast-card__action toast-card__action--danger"
            onClick={(event) => {
              event.stopPropagation();
              if (!toastStore.isCurrentScope(notification.stationScope)) return;
              handleAction?.(notification.id, 'deny');
              dismissToast(notification.id);
            }}
          >
            Deny
          </button>
        </div>
      )}

      {!linkOnly && notification.metadata?.navigateTo != null && !isPairing && (
        <div className="toast-card__actions">
          <button
            type="button"
            className="toast-card__action toast-card__action--primary"
            onClick={(event) => {
              event.stopPropagation();
              if (!toastStore.isCurrentScope(notification.stationScope)) return;
              handleNavigateTo(notification.metadata!, notification.id);
            }}
          >
            View
          </button>
        </div>
      )}
    </article>
  );
}

export function NotificationContainer() {
  const history = useNotificationHistory();
  const { dismissToast } = useToast();
  const activeChatIds = useActiveChatIds();
  // A finger has no keyboard chord to press: the card's ⌘1/Ctrl+1 hint is
  // withheld on a coarse primary pointer rather than shown as dead text.
  const coarsePointer = useCoarsePointer();
  const phone = useIsMobile();
  const { navigate } = useNavigationActions();
  const measureStack = useCallback((container: HTMLDivElement | null) => {
    if (!container) return;
    const { style } = container.ownerDocument.documentElement;
    const property = '--notification-stack-clearance';
    const update = () =>
      style.setProperty(
        property,
        `calc(${container.offsetHeight}px + var(--k-space-2))`,
      );
    update();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(update);
    observer?.observe(container);
    return () => {
      observer?.disconnect();
      style.removeProperty(property);
    };
  }, []);
  const approvalQueueRef = useRef<HTMLDivElement>(null);
  const approvalQueueTriggerRef = useRef<HTMLButtonElement>(null);
  const [approvalQueueOpen, setApprovalQueueOpen] = useState(false);
  /**
   * archive#1259. This popover is the one surface in the app whose own action
   * removes the control it has to hand focus back to: approving or denying the
   * last request empties `approvals`, the queue element unmounts with the
   * trigger inside it, and — when nothing transient is left — the whole
   * container returns `null`. So the live-ref restore other menus get is not
   * available here; the trigger has to be captured while it is still attached,
   * together with the ancestors focus can fall back to.
   */
  const returnFocusRef = useRef<HTMLElement[]>([]);

  /**
   * Every close path, not just Escape. The outside-pointerdown path used to
   * leave focus wherever the pointer put it — on `<body>` for a tap on
   * non-focusable chrome (archive#1126's outcome) — and the auto-close effect
   * below restored nothing at all. `applyReturnFocus` declines when another
   * actor already holds focus, which is what makes it safe to call on the
   * pointer path: a tap on a real control keeps that control.
   */
  const closeApprovalQueue = useCallback(() => {
    setApprovalQueueOpen(false);
    restoreReturnFocus(returnFocusRef.current, approvalQueueRef.current);
  }, []);

  const activeNotifications = history.filter((item) => !item.dismissed);
  const allApprovals = activeNotifications.filter(belongsToApprovalQueue);
  // A chat pane presenting its own approval in its status pill claims its
  // threads; the queue does not float a second copy of those over the pane.
  // Asked to open from that pill (its card could not be brought on screen),
  // the queue lists everything.
  const claimedThreads = useSyncExternalStore(
    subscribeApprovalClaims,
    getApprovalClaims,
    getApprovalClaims,
  );
  const [showAllApprovals, setShowAllApprovals] = useState(false);
  const unclaimedApprovals = allApprovals.filter(
    (item) => !item.sessionId || !claimedThreads.has(item.sessionId),
  );
  const approvals =
    showAllApprovals && approvalQueueOpen ? allApprovals : unclaimedApprovals;
  const approvalQueueKey = approvals.map(notificationKey).join(' ');
  // How many approval cards have their session-grant menu open. A ref, not
  // state: the queue's document listeners read it in the same event the
  // menu's own listener handles, whichever runs first.
  const openToastMenus = useRef(0);
  const trackToastMenu = useCallback((open: boolean) => {
    openToastMenus.current = Math.max(
      0,
      openToastMenus.current + (open ? 1 : -1),
    );
  }, []);
  useEffect(() => {
    const open = () => {
      returnFocusRef.current = captureReturnFocus(
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null,
      );
      setShowAllApprovals(true);
      setApprovalQueueOpen(true);
    };
    window.addEventListener(OPEN_APPROVAL_QUEUE_EVENT, open);
    return () => window.removeEventListener(OPEN_APPROVAL_QUEUE_EVENT, open);
  }, []);
  useEffect(() => {
    if (!approvalQueueOpen) setShowAllApprovals(false);
  }, [approvalQueueOpen]);
  const transientNotifications = activeNotifications.filter(
    (item) => !belongsToApprovalQueue(item),
  );
  const stackedTransients = selectToastStackItems(
    transientNotifications,
    phone,
  );
  const toastPresence = usePresenceList(
    stackedTransients,
    notificationKey,
    PRESENCE_FALLBACK_MS,
  );
  const activeToastIds = new Set(transientNotifications.map(notificationKey));
  const renderedToasts = toastPresence.list.filter(
    ({ key, phase }) => phase !== 'exiting' || !activeToastIds.has(key),
  );
  useEffect(() => {
    if (!approvalQueueOpen) return;

    // A card's open session-grant menu owns Escape and outside presses
    // first: it closes itself and returns focus to its trigger. The queue
    // closes on the next one.
    const handlePointerDown = (event: PointerEvent) => {
      if (openToastMenus.current > 0) return;
      if (!approvalQueueRef.current?.contains(event.target as Node)) {
        closeApprovalQueue();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      // An open menu handles this Escape: it marks it handled, and the count
      // covers the moment before its listener has run.
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        openToastMenus.current > 0
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      closeApprovalQueue();
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [approvalQueueOpen, closeApprovalQueue]);

  useEffect(() => {
    if (approvals.length > 0 || !approvalQueueOpen) return;
    closeApprovalQueue();
  }, [approvals.length, approvalQueueOpen, closeApprovalQueue]);

  const handleNavigateTo = (
    metadata: Record<string, unknown>,
    toastId: string,
  ) => {
    // Pairing requests: open Connections in pair-device mode (host approve).
    if (
      metadata.surface === 'connections:pairing' ||
      (metadata.navigateTo as { mode?: string } | undefined)?.mode ===
        'pair-device'
    ) {
      openConnectionsModal({ mode: 'pair-device' });
      dismissToast(toastId);
      return;
    }
    const nav = metadata.navigateTo as
      | { project?: string; layout?: string; path?: string }
      | undefined;
    if (!nav) return;
    if (nav.path === '/connections') {
      openConnectionsModal({
        mode:
          (nav as { mode?: 'list' | 'pair-device' }).mode === 'pair-device'
            ? 'pair-device'
            : 'list',
      });
      dismissToast(toastId);
      return;
    }
    // Use navigate for project/layout navigation
    if (nav.project && nav.layout) {
      navigate(`/projects/${nav.project}/layouts/${nav.layout}`);
    } else if (nav.project) {
      navigate(`/projects/${nav.project}`);
    } else if (nav.path) {
      navigate(nav.path);
    }
    dismissToast(toastId);
  };

  const activateNotification = (notification: Notification) => {
    if (!toastStore.isCurrentScope(notification.stationScope)) return;
    if (notification.onNavigate) {
      notification.onNavigate();
      dismissToast(notification.id);
      return;
    }
    if (notification.metadata?.navigateTo != null) {
      handleNavigateTo(notification.metadata, notification.id);
    }
  };

  const handleAction = useCallback(
    (notificationId: string, actionId: string) => {
      fetch(`/api/notifications/${notificationId}/action/${actionId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      }).catch(() => undefined);
    },
    [],
  );

  const getSessionShortcut = (sessionId: string | undefined): string | null => {
    if (!sessionId || coarsePointer) return null;
    const sessionIndex = activeChatIds.indexOf(sessionId);
    if (sessionIndex < 0 || sessionIndex >= 9) return null;
    const isMac = navigator.platform.toUpperCase().includes('MAC');
    return `${isMac ? '⌘' : 'Ctrl+'}${sessionIndex + 1}`;
  };

  /**
   * archive#872 (archive#1971) put an empty state here and it was the wrong
   * surface. This container is mounted unconditionally in `main.tsx` as the
   * fixed-position toast overlay (z-index 1900) — it has no open/closed state,
   * so "render something when empty" means a card pinned over the top-right of
   * every page forever, with `pointer-events: auto` swallowing clicks on the
   * chrome underneath it. The issue asked for an empty state on the surfaces a
   * user *navigates to*, and both already have one: the header popover
   * (`NotificationHistory`) renders its zero-notifications `Empty` card, and
   * `/inbox` is a routed destination reachable at zero notifications.
   * An overlay with nothing to show must render nothing.
   */
  if (activeNotifications.length === 0 && renderedToasts.length === 0)
    return null;

  const approvalCountLabel = `${approvals.length} pending approval${approvals.length === 1 ? '' : 's'}`;

  return (
    <div
      ref={
        approvals.length || stackedTransients.length ? measureStack : undefined
      }
      className="notification-container"
      aria-live="polite"
    >
      {approvals.length > 0 && (
        <div className="notification-approval-queue" ref={approvalQueueRef}>
          <button
            type="button"
            ref={approvalQueueTriggerRef}
            className="notification-approval-queue__trigger"
            aria-label={approvalCountLabel}
            aria-expanded={approvalQueueOpen}
            aria-controls="notification-approval-panel"
            onClick={() => {
              if (approvalQueueOpen) {
                closeApprovalQueue();
                return;
              }
              // One request whose own card is on screen: go there rather than
              // open a second copy of the same decision. More than one, or a
              // card that is not actually rendered: the queue lists them all.
              const only = approvals.length === 1 ? approvals[0] : undefined;
              if (
                only?.approvalRequestId &&
                focusRenderedApprovalCard({
                  requestId: only.approvalRequestId,
                  threadId: only.sessionId,
                })
              )
                return;
              returnFocusRef.current = captureReturnFocus(
                approvalQueueTriggerRef.current,
              );
              setApprovalQueueOpen(true);
            }}
          >
            <span
              className="notification-approval-queue__pulse"
              aria-hidden="true"
            />
            <span>Approval needed</span>
            <span className="notification-approval-queue__count">
              {approvals.length}
            </span>
          </button>
          <section
            id="notification-approval-panel"
            data-testid="approval-queue-panel"
            className={`notification-approval-queue__panel${approvalQueueOpen ? ' is-open' : ''}`}
            aria-label="Pending approvals"
          >
            {approvals.map((notification) => (
              <ToastCard
                key={notification.id}
                notification={notification}
                dismissToast={dismissToast}
                getSessionShortcut={getSessionShortcut}
                handleNavigateTo={handleNavigateTo}
                handleAction={handleAction}
                clickable={false}
                queueKey={approvalQueueKey}
                onMenuOpenChange={trackToastMenu}
              />
            ))}
          </section>
        </div>
      )}

      {transientNotifications.length > stackedTransients.length && (
        <div
          className="notification-container__overflow"
          data-testid="toast-overflow"
        >
          <Button
            variant="ghost"
            tone="link"
            size="sm"
            onClick={() => navigate(INBOX_PATH)}
          >
            {`${transientNotifications.length - stackedTransients.length} more `}
            <span className="sr-only">
              {transientNotifications.length - stackedTransients.length === 1
                ? 'notification'
                : 'notifications'}
            </span>
            {' · View all'}
          </Button>
          {/* In the row at every threshold: wherever the row shows, the
              person can clear the lot from it (two toasts on a phone: one
              card and this row). */}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              for (const notification of transientNotifications) {
                dismissToast(notification.id);
              }
            }}
          >
            Dismiss all
          </Button>
        </div>
      )}

      {renderedToasts.length > 0 && (
        <div
          className="toast-stack"
          data-testid="toast-stack"
          data-count={stackedTransients.length}
          data-exit-only={stackedTransients.length === 0 || undefined}
        >
          {renderedToasts.map(({ key, item: notification, phase }) => {
            const exiting = phase === 'exiting';
            const canNavigate =
              Boolean(notification.onNavigate) ||
              notification.metadata?.navigateTo != null;
            return (
              <div
                key={key}
                className={
                  exiting ? 'toast-stack__item is-exiting' : 'toast-stack__item'
                }
                inert={exiting}
                onAnimationEnd={(event) => {
                  if (exiting && event.target === event.currentTarget)
                    toastPresence.settle(key);
                }}
              >
                <ToastCard
                  notification={notification}
                  dismissToast={dismissToast}
                  getSessionShortcut={getSessionShortcut}
                  handleNavigateTo={handleNavigateTo}
                  clickable={canNavigate}
                  swipeToDismiss
                  onActivate={
                    canNavigate
                      ? () => activateNotification(notification)
                      : undefined
                  }
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
