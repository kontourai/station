import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import { INBOX_PATH } from '@kontourai/station-contracts/surface-deep-link';
import { useNotificationPreferencesQuery } from '@kontourai/station-sdk';
import {
  captureReturnFocus,
  restoreReturnFocus,
} from '@kontourai/station-shared/return-focus';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useActiveChatIds } from '../../contexts/ActiveChatsContext';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useProjects } from '../../contexts/ProjectsContext';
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
import { useSurfaceVisibility } from '../../hooks/useSurfaceVisibilityFlags';
import { useSwipeToDismiss } from '../../hooks/useSwipeToDismiss';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { notificationOpenTarget } from '../../lib/notificationStationOpen';
import { prefersReducedMotion } from '../../lib/reduced-motion';
import { requestTroubleshoot } from '../../lib/troubleshootEvents';
import { relativeTime } from '../../utils/relativeTime';
import { ActionOverflowMenu, type OverflowAction } from '../ActionOverflowMenu';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { CheckGlyph, CloseGlyph, WarningGlyph } from '../icons/Glyph';
import { ProviderAmbiguityRecovery } from '../ProviderAmbiguityRecovery';
import {
  focusRenderedApprovalCard,
  getApprovalClaims,
  subscribeApprovalClaims,
} from '../status/approvalReveal';
import { LiveStatusGlyph } from '../status/LiveStatusGlyph';
import notificationStyles from './NotificationContainer.css?inline';
import { useStackClearance, useToastActivity } from './ToastActivity';
import stackStyles from './ToastStack.css?inline';
import { ToastSummary } from './ToastSummary';
import { planToasts, type ToastPreferences, toastTarget } from './toast-plan';
import { useTurnNoticesHeld } from './useTurnNoticesHeld';

// Recover styles with the lazy module. Vite can remember a failed CSS
// preload and otherwise leave a retried stack unstyled below the workspace.
const styles = notificationStyles + stackStyles;

type Notification = ReturnType<typeof useNotificationHistory>[number];

function notificationKey(item: Notification) {
  return item.id;
}

function belongsToApprovalQueue(item: Notification) {
  return item.type === 'tool-approval';
}

function ToastCard({
  notification,
  dismissToast,
  getSessionShortcut,
  handleNavigateTo,
  onReview,
  onLeaveReview,
  compact = false,
  project,
  swipeToDismiss = false,
  queueKey,
  onMenuOpenChange,
  onOpenedChat,
}: {
  notification: Notification;
  dismissToast: (id: string) => void;
  getSessionShortcut: (sessionId: string | undefined) => string | null;
  handleNavigateTo: (
    metadata: Record<string, unknown>,
    toastId: string,
  ) => void;
  onReview?: () => void;
  onLeaveReview?: () => void;
  compact?: boolean;
  project?: string;
  /**
   * A touch swipe sideways dismisses the card: transient toasts, and approval
   * cards in the queue (the alert goes; the request stays open in its chat).
   */
  swipeToDismiss?: boolean;
  /**
   * Approval queue only: the requests in the queue. A change closes an open
   * session-grant menu, so its fixed-position list never sits over a card that
   * arrived or moved under it.
   */
  queueKey?: string;
  /** Approval queue only: whether this card's session-grant menu is open. */
  onMenuOpenChange?: (open: boolean) => void;
  /** Approval queue only: the card took the person to its chat. */
  onOpenedChat?: () => void;
}) {
  const reviewing = Boolean(onLeaveReview);
  const isApproval = notification.type === 'tool-approval';
  const isActivity = notification.type === 'tool-activity';
  const isTurn = notification.type === 'turn-activity';
  const eyebrow = isApproval
    ? 'Approval request'
    : isActivity
      ? 'Tool activity'
      : null;
  // A notification that carries a command, and a pairing request, hold custom
  // CSS off while shown. An action that only opens a destination ("Open" on a
  // finished turn) grants nothing, so it does not pause a person's appearance
  // or its preview; the destination registers its own decision.
  useDecisionSurface(
    'approval-toast',
    isApproval ||
      notification.metadata?.surface === 'connections:pairing' ||
      (notification.actions ?? []).some(
        (action) =>
          !action.opensDestination &&
          action.onClick !== notification.onNavigate,
      ),
  );
  const cardRef = useRef<HTMLElement>(null);
  // Where the keyboard was before it came to this card. Closing the card
  // removes the control that holds focus, so it goes back there.
  const cameFrom = useRef<HTMLElement[]>([]);
  useLayoutEffect(() => {
    const card = cardRef.current;
    return () => {
      if (card?.contains(document.activeElement))
        restoreReturnFocus(cameFrom.current, card);
    };
  }, []);
  // Chats join and leave this card while it is read: it never gets shorter.
  const said = notification.turns ? notification.message : undefined;
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (said === undefined || !card || card.querySelector('details[open]'))
      return;
    card.style.minHeight = `${card.offsetHeight}px`;
    const release = () => {
      card.style.minHeight = '';
    };
    window.addEventListener('resize', release);
    return () => window.removeEventListener('resize', release);
  }, [said]);
  const swipe = useSwipeToDismiss(swipeToDismiss, () =>
    dismissToast(notification.id),
  );
  useEffect(() => {
    if (isApproval || reviewing) return;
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
  }, [notification.id, isApproval, reviewing]);
  const shortcut = getSessionShortcut(notification.sessionId);
  // #4470: error toasts offer Troubleshoot here, at the one renderer, rather
  // than at each of the call sites that raise one. Not when the toast already
  // has two actions (#3045), and not on the flow's own failure toasts, or
  // troubleshooting would offer itself.
  // A transient toast offers ONE visible link action: the explicit actions,
  // then navigation (Open chat, View), then Troubleshoot, in that order, and
  // every one after the first goes in the card's menu. An approval card in
  // the queue keeps its decision buttons.
  const linkOnly = !isApproval;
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
    if (isApproval) {
      // A decision answers in place; only an action that opens the chat
      // (Review) leaves the queue.
      action.onClick();
      dismissToast(notification.id);
      if (action.opensDestination) onOpenedChat?.();
    } else {
      if (action.opensDestination || action.onClick === notification.onNavigate)
        onLeaveReview?.();
      toastStore.runAction(notification.id, index);
    }
  };
  const target =
    onReview || reviewing
      ? toastTarget(notification)
      : notification.metadata?.navigateTo;
  const destination = ownActions.findIndex(
    (action) =>
      action.opensDestination || action.onClick === notification.onNavigate,
  );
  const navigate = () => {
    if (notification.pendingAction !== undefined) return;
    if ((onReview || reviewing) && destination >= 0)
      return runToastAction(destination);
    if (!toastStore.isCurrentScope(notification.stationScope)) return;
    onLeaveReview?.();
    if (notification.onNavigate) {
      notification.onNavigate();
      dismissToast(notification.id);
    } else if (target != null)
      handleNavigateTo(
        { ...notification.metadata, navigateTo: target },
        notification.id,
      );
  };
  type ToastItem = {
    key: string;
    label: string;
    inMenu: boolean;
    index?: number;
    touchTarget?: boolean;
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
        touchTarget: action.touchTarget,
        run: () => runToastAction(index),
      });
    });
    if (
      notification.onNavigate &&
      !ownActions.some((action) => action.onClick === notification.onNavigate)
    )
      items.push({
        key: 'open-chat',
        label: 'Open chat',
        inMenu: ownActions.length > 0,
        run: navigate,
      });
    else if (!notification.onNavigate && target != null)
      items.push({ key: 'view', label: 'View', inMenu: false, run: navigate });
    if (canTroubleshoot)
      items.push({
        key: 'troubleshoot',
        label: 'Troubleshoot',
        inMenu: false,
        run: () => {
          onLeaveReview?.();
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

  const hasDestination =
    !isApproval &&
    (((onReview || reviewing) && destination >= 0) ||
      Boolean(notification.onNavigate) ||
      target != null);

  const clickable = !isApproval && (Boolean(onReview) || hasDestination);
  const activate = hasDestination ? navigate : onReview;
  // An approval card's body opens the chat that asked. Its decision buttons
  // and menu answer in place, and the alert stays until it is answered or
  // dismissed: the request is still open in that chat.
  const approvalDestination =
    isApproval && !reviewing
      ? (notification.onNavigate ??
        (notification.metadata?.navigateTo != null
          ? () =>
              handleNavigateTo(
                notification.metadata as Record<string, unknown>,
                notification.id,
              )
          : undefined))
      : undefined;
  const openApprovalChat = () => {
    if (
      !approvalDestination ||
      notification.pendingAction !== undefined ||
      !toastStore.isCurrentScope(notification.stationScope)
    )
      return;
    approvalDestination();
    onOpenedChat?.();
  };
  return (
    <article
      className={[
        'toast-card',
        compact ? 'toast-card--compact' : '',
        ['success', 'warning', 'error'].includes(notification.type ?? '')
          ? `toast-card--${notification.type}`
          : '',
        isApproval ? 'toast-card--approval' : '',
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
      onMouseEnter={() =>
        !reviewing && toastStore.pause(notification.id, 'hover', true)
      }
      onMouseLeave={() =>
        !reviewing && toastStore.pause(notification.id, 'hover', false)
      }
      onFocusCapture={(event) => {
        const from = event.relatedTarget;
        if (from instanceof HTMLElement && !event.currentTarget.contains(from))
          cameFrom.current = captureReturnFocus(from);
        if (!reviewing) toastStore.pause(notification.id, 'focus', true);
      }}
      onBlurCapture={(event) => {
        if (!reviewing && !event.currentTarget.contains(event.relatedTarget))
          toastStore.pause(notification.id, 'focus', false);
      }}
      {...(clickable && !onReview && !reviewing ? { onClick: navigate } : {})}
    >
      {clickable && (onReview || reviewing) && (
        <button
          type="button"
          className="toast-card__body"
          disabled={notification.pendingAction !== undefined}
          aria-label={`${hasDestination ? 'Open' : 'Details for'} ${headline}`}
          onClick={activate}
        />
      )}
      {approvalDestination && (
        <button
          type="button"
          className="toast-card__body"
          disabled={notification.pendingAction !== undefined}
          aria-label={`Open chat: ${headline}`}
          onClick={openApprovalChat}
        />
      )}
      <div className="toast-card__header">
        <div className="toast-card__content">
          {!isTurn && (eyebrow || project || reviewing) && (
            <div className="toast-card__meta">
              <span className="toast-card__eyebrow">
                {[project, eyebrow].filter(Boolean).join(' · ') ||
                  'App message'}
              </span>
              <time className="toast-card__time">
                {relativeTime(notification.timestamp, Date.now())}
              </time>
            </div>
          )}
          <div className="toast-card__message">
            {toneIcon}
            {isTurn && notification.needsAttention && (
              <span className="toast-card__failed" aria-hidden="true">
                <LiveStatusGlyph kind="failed" />
              </span>
            )}
            {headline}
            {(notification.occurrences ?? 1) > 1 && (
              <span
                key={notification.occurrences}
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
          {isTurn ? null : details && reviewing ? (
            <div className="toast-card__detail">{details}</div>
          ) : details ? (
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
              <span>
                {notification.conversationTitle}
                {isTurn && details && <span>{` · ${details}`}</span>}
              </span>
              {shortcut && (
                <kbd className="toast-card__shortcut">{shortcut}</kbd>
              )}
            </div>
          )}
        </div>
        {!compact &&
          !(reviewing && notification.undo && !notification.actionError) && (
            <button
              type="button"
              className="toast-card__dismiss"
              disabled={notification.pendingAction !== undefined}
              aria-label={
                isApproval
                  ? 'Dismiss approval alert'
                  : notification.undo && !notification.actionError && onReview
                    ? 'Minimize undo notice'
                    : 'Dismiss notification'
              }
              onClick={(event) => {
                event.stopPropagation();
                dismissToast(notification.id);
              }}
            >
              <CloseGlyph />
            </button>
          )}
      </div>

      {linkOnly && items.length > 0 && (
        <div className="toast-card__actions">
          {firstVisible >= 0 && (
            <Button
              variant="ghost"
              tone="link"
              size="sm"
              className="toast-card__action toast-card__action--link"
              data-touch-target={items[firstVisible]?.touchTarget || undefined}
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

      {!linkOnly && notification.metadata?.navigateTo != null && (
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

export default function ConnectedNotificationContainer({
  openRequest,
}: {
  openRequest: number;
}) {
  const { flags, previewsLoading } = useSurfaceVisibility();
  return flags.has('notification-inbox') ? (
    <PreviewContainer openRequest={openRequest} />
  ) : (
    <NotificationContainer
      openRequest={openRequest}
      deferAlerts={previewsLoading}
    />
  );
}

function PreviewContainer({ openRequest }: { openRequest: number }) {
  const { featureSettings } = useDeviceSettings();
  const preferences = useNotificationPreferencesQuery(undefined, {
    refetchOnMount: true,
  });
  const { projects, isLoading } = useProjects();
  return (
    <NotificationContainer
      openRequest={openRequest}
      preview={{
        mode: featureSettings.toastMode ?? 'all',
        projects,
        perProject: preferences.data?.perProject ?? {},
        perAgent: preferences.data?.perAgent,
        agentNotifications: preferences.data?.agentNotifications,
        loading: isLoading || preferences.isLoading,
      }}
    />
  );
}

export function NotificationContainer({
  openRequest = 0,
  preview,
  deferAlerts,
}: {
  openRequest?: number;
  deferAlerts?: boolean;
  preview?: ToastPreferences;
}) {
  const history = useNotificationHistory();
  const { dismissToast } = useToast();
  const activeChatIds = useActiveChatIds();
  // A finger has no keyboard chord to press: the card's ⌘1/Ctrl+1 hint is
  // withheld on a coarse primary pointer rather than shown as dead text.
  const coarsePointer = useCoarsePointer();
  const phone = useIsMobile();
  const { navigate } = useNavigationActions();
  const measureStack = useStackClearance();
  const approvalQueueRef = useRef<HTMLDivElement>(null);
  const approvalQueueTriggerRef = useRef<HTMLButtonElement>(null);
  const [queue, setQueue] = useState<'closed' | 'unclaimed' | 'all'>('closed');
  const approvalQueueOpen = queue !== 'closed';
  const revealingApproval = useRef<AbortController>(undefined);
  useEffect(() => () => revealingApproval.current?.abort(), []);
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
    setQueue('closed');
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
  const unclaimedApprovals = allApprovals.filter(
    (item) => !item.sessionId || !claimedThreads.has(item.sessionId),
  );
  const approvals = queue === 'all' ? allApprovals : unclaimedApprovals;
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
    if (!openRequest) return;
    returnFocusRef.current = captureReturnFocus(
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null,
    );
    setQueue('all');
  }, [openRequest]);
  const turnsHeld = useTurnNoticesHeld(
    activeNotifications.some((item) => item.turns),
  );
  // While it leaves the screen its time stands still already.
  const heldTurns = activeNotifications
    .flatMap((item) => (item.turns ? [item.id] : []))
    .join(' ');
  useLayoutEffect(() => {
    if (!turnsHeld) return;
    const ids = heldTurns.split(' ');
    for (const id of ids) toastStore.pause(id, 'held', true);
    return () => {
      for (const id of ids) toastStore.pause(id, 'held', false);
    };
  }, [turnsHeld, heldTurns]);
  const transientNotifications = activeNotifications.filter(
    (item) =>
      !belongsToApprovalQueue(item) &&
      (!deferAlerts || item.undo) &&
      !(turnsHeld && item.turns),
  );
  const {
    cards: stackedTransients,
    group,
    quiet,
    compact,
    projects,
    importantCount,
  } = planToasts(transientNotifications, phone, preview);
  const { selection, setSelection, reviewing, hide } = useToastActivity(
    transientNotifications,
    group,
    quiet,
    compact,
    Boolean(preview),
    dismissToast,
  );
  const toastPresence = usePresenceList(
    [...compact, ...stackedTransients],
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
      if (preview) {
        const target = notificationOpenTarget(nav.path);
        if (target) navigate(target.pathname, target.params);
      } else navigate(nav.path);
    }
    dismissToast(toastId);
  };

  const getSessionShortcut = (sessionId: string | undefined): string | null => {
    if (!sessionId || coarsePointer) return null;
    const sessionIndex = activeChatIds.indexOf(sessionId);
    if (sessionIndex < 0 || sessionIndex >= 9) return null;
    const isMac = navigator.platform.toUpperCase().includes('MAC');
    return `${isMac ? '⌘' : 'Ctrl+'}${sessionIndex + 1}`;
  };

  // Empty notification chrome must never intercept clicks (archive#872).
  if (
    !approvals.length &&
    !renderedToasts.length &&
    !reviewing.length &&
    !group.length
  )
    return null;

  const approvalCountLabel = `${approvals.length} pending approval${approvals.length === 1 ? '' : 's'}`;

  return (
    <div
      ref={
        approvals.length ||
        stackedTransients.length ||
        group.length ||
        compact.length
          ? measureStack
          : undefined
      }
      className="notification-container"
      data-toast-motion={(preview && !prefersReducedMotion()) || undefined}
      aria-live="polite"
    >
      <style>{styles}</style>
      {approvals.length > 0 && (
        <div className="notification-approval-queue" ref={approvalQueueRef}>
          <button
            type="button"
            ref={approvalQueueTriggerRef}
            className="notification-approval-queue__trigger"
            aria-label={approvalCountLabel}
            aria-expanded={approvalQueueOpen}
            aria-controls="notification-approval-panel"
            onClick={async (event) => {
              if (approvalQueueOpen) {
                closeApprovalQueue();
                return;
              }
              if (revealingApproval.current) return;
              const trigger = event.currentTarget;
              const only = approvals.length === 1 ? approvals[0] : undefined;
              if (only?.approvalRequestId) {
                const controller = new AbortController();
                revealingApproval.current = controller;
                try {
                  const reveal = focusRenderedApprovalCard(
                    {
                      requestId: only.approvalRequestId,
                      threadId: only.sessionId,
                    },
                    document,
                    controller.signal,
                  );
                  if (reveal && (await reveal) !== false) return;
                } catch {
                  // A failed card reveal falls back to the approval queue.
                } finally {
                  revealingApproval.current = undefined;
                }
                if (controller.signal.aborted || !trigger.isConnected) return;
              }
              returnFocusRef.current = captureReturnFocus(
                approvalQueueTriggerRef.current,
              );
              setQueue('unclaimed');
            }}
          >
            <span
              className="notification-approval-queue__pulse"
              aria-hidden="true"
            />
            <span>Needs approval</span>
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
                queueKey={approvalQueueKey}
                onMenuOpenChange={trackToastMenu}
                onOpenedChat={closeApprovalQueue}
                swipeToDismiss={notification.pendingAction === undefined}
              />
            ))}
          </section>
        </div>
      )}

      {group.length > 0 && (
        <ToastSummary
          items={group}
          importantCount={importantCount}
          reviewing={reviewing.length > 0}
          onReview={() => setSelection(group)}
        />
      )}
      {reviewing.length > 0 && (
        <Dialog
          title={selection.length === 1 ? 'Notification details' : 'Updates'}
          closeLabel="Close updates"
          onClose={() => setSelection([])}
        >
          <div className="toast-review">
            {reviewing.map((item) => (
              <ToastCard
                key={item.id}
                notification={item}
                onLeaveReview={() => setSelection([])}
                project={projects.get(item.id)}
                dismissToast={hide}
                getSessionShortcut={getSessionShortcut}
                handleNavigateTo={handleNavigateTo}
              />
            ))}
          </div>
        </Dialog>
      )}
      {!preview && transientNotifications.length > stackedTransients.length && (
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
              person can clear the lot from it, even when the phone shows one toast. */}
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
          data-exit-only={
            stackedTransients.length + compact.length === 0 || undefined
          }
        >
          {renderedToasts.map(({ key, item: notification, phase }) => {
            const small = compact.some((item) => item.id === key);
            const exiting = phase === 'exiting';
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
                  key={small ? 'compact' : 'full'}
                  notification={notification}
                  compact={small}
                  project={projects.get(key)}
                  onReview={
                    preview ? () => setSelection([notification]) : undefined
                  }
                  dismissToast={hide}
                  getSessionShortcut={getSessionShortcut}
                  handleNavigateTo={handleNavigateTo}
                  swipeToDismiss={
                    !small && notification.pendingAction === undefined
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
