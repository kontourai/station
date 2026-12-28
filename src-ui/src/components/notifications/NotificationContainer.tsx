import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import { INBOX_PATH } from '@kontourai/station-contracts/surface-deep-link';
import { useNotificationPreferencesQuery } from '@kontourai/station-sdk';
import {
  captureReturnFocus,
  restoreReturnFocus,
} from '@kontourai/station-shared/return-focus';
import { useEffect, useLayoutEffect, useRef } from 'react';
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
import {
  CheckGlyph,
  CloseGlyph,
  InfoGlyph,
  WarningGlyph,
} from '../icons/Glyph';
import { Keycap } from '../Keycap';
import { ProviderAmbiguityRecovery } from '../ProviderAmbiguityRecovery';
import notificationStyles from './NotificationContainer.css?inline';
import { useStackClearance, useToastActivity } from './ToastActivity';
import stackStyles from './ToastStack.css?inline';
import { ToastSummary } from './ToastSummary';
import { splitHeadline } from './toast-headline';
import { planToasts, type ToastPreferences, toastTarget } from './toast-plan';
import { useTurnNoticesHeld } from './useTurnNoticesHeld';

// Recover styles with the lazy module. Vite can remember a failed CSS
// preload and otherwise leave a retried stack unstyled below the workspace.
const styles = notificationStyles + stackStyles;

type Notification = ReturnType<typeof useNotificationHistory>[number];

function notificationKey(item: Notification) {
  return item.id;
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
  /** A touch swipe sideways dismisses the card. */
  swipeToDismiss?: boolean;
}) {
  const reviewing = Boolean(onLeaveReview);
  const isActivity = notification.type === 'tool-activity';
  const isTurn = notification.type === 'turn-activity';
  const eyebrow = isActivity ? 'Tool activity' : null;
  // A notification that carries a command, and a pairing request, hold custom
  // CSS off while shown. An action that only opens a destination ("Open" on a
  // finished turn) grants nothing, so it does not pause a person's appearance
  // or its preview; the destination registers its own decision.
  useDecisionSurface(
    'approval-toast',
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
    if (reviewing) return;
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
  }, [notification.id, reviewing]);
  const shortcut = getSessionShortcut(notification.sessionId);
  // #4470: error toasts offer Troubleshoot here, at the one renderer, rather
  // than at each of the call sites that raise one. Not when the toast already
  // has two actions (#3045), and not on the flow's own failure toasts, or
  // troubleshooting would offer itself.
  // A transient toast offers ONE visible link action: the explicit actions,
  // then navigation (Open chat, View), then Troubleshoot, in that order, and
  // every one after the first goes in the card's menu.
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
    if (action.opensDestination || action.onClick === notification.onNavigate)
      onLeaveReview?.();
    toastStore.runAction(notification.id, index);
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
  const firstVisible = items.findIndex((item) => !item.inMenu);
  const menuActions: OverflowAction[] = items.flatMap((item, position) =>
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
  );
  // One look for every kind: the edge and the icon carry the tone. A failed
  // turn or tool call has no tone of its own, only `needsAttention`. The icon
  // is named for assistive technology where the message may not say the kind.
  const tone =
    notification.type === 'success' ||
    notification.type === 'warning' ||
    notification.type === 'error'
      ? notification.type
      : notification.needsAttention
        ? 'error'
        : 'info';
  const ToneGlyph =
    tone === 'success'
      ? CheckGlyph
      : tone === 'info'
        ? InfoGlyph
        : WarningGlyph;
  // Only a kind the sender named: a failed turn's message says so itself.
  const toneName =
    tone !== 'info' && tone === notification.type
      ? { success: 'Success', warning: 'Warning', error: 'Error' }[tone]
      : undefined;
  const toneIcon = (
    <span
      className="toast-card__icon"
      {...(toneName
        ? { role: 'img', 'aria-label': toneName }
        : { 'aria-hidden': true })}
    >
      <ToneGlyph />
    </span>
  );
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

  // The first sentence is the headline once anything follows it.
  const [lead, rest] = splitHeadline(headline);
  const leads = Boolean(
    rest || details || attribution || notification.conversationTitle,
  );

  const hasDestination =
    ((onReview || reviewing) && destination >= 0) ||
    Boolean(notification.onNavigate) ||
    target != null;

  const clickable = Boolean(onReview) || hasDestination;
  const activate = hasDestination ? navigate : onReview;
  return (
    <article
      className={[
        'toast-card',
        compact ? 'toast-card--compact' : '',
        `toast-card--${tone}`,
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
      data-row-menu=""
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
            <span className="toast-card__text">
              {leads ? (
                <strong className="toast-card__lead">{lead}</strong>
              ) : (
                lead
              )}
              {rest}
            </span>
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
                <Keycap className="toast-card__shortcut">{shortcut}</Keycap>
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
                notification.undo && !notification.actionError && onReview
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

      {items.length > 0 && (
        // Allow and Deny are pressed on the card, never from a menu.
        <div
          className="toast-card__actions"
          data-row-buttons={isApproval ? undefined : ''}
        >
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
              label={notification.actionsMenuLabel ?? 'More actions'}
              actions={menuActions}
              triggerClassName="action-overflow__trigger toast-card__more"
            />
          )}
        </div>
      )}

      {notification.actionError && (
        <p className="toast-card__action-error" role="alert">
          {notification.actionError}
        </p>
      )}
    </article>
  );
}

export default function ConnectedNotificationContainer() {
  const { flags, previewsLoading } = useSurfaceVisibility();
  return flags.has('notification-inbox') ? (
    <PreviewContainer />
  ) : (
    <NotificationContainer deferAlerts={previewsLoading} />
  );
}

function PreviewContainer() {
  const { featureSettings } = useDeviceSettings();
  const preferences = useNotificationPreferencesQuery(undefined, {
    refetchOnMount: true,
  });
  const { projects, isLoading } = useProjects();
  return (
    <NotificationContainer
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
  preview,
  deferAlerts,
}: {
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
  // A request that waits for the person is counted at the bell and listed in
  // the Inbox; it is never drawn over the page.
  const activeNotifications = history.filter(
    (item) => !item.dismissed && item.type !== 'tool-approval',
  );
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
    (item) => (!deferAlerts || item.undo) && !(turnsHeld && item.turns),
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
  if (!renderedToasts.length && !reviewing.length && !group.length) return null;

  return (
    <div
      ref={
        stackedTransients.length || group.length || compact.length
          ? measureStack
          : undefined
      }
      className="notification-container"
      data-toast-motion={(preview && !prefersReducedMotion()) || undefined}
      aria-live="polite"
    >
      <style>{styles}</style>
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
