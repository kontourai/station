import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import {
  type Notification,
  notificationSessionHref,
  publishedNotificationActions,
  TURN_COMPLETION_NOTIFICATION_SOURCE,
} from '@kontourai/station-contracts/notification';
import { useNotificationActionMutation } from '@kontourai/station-sdk';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import type { ReactNode } from 'react';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import {
  activateNotification,
  agentAttributionLabel,
  notificationOpenTarget,
} from '../../lib/notification-activation';
import { notificationOpenTarget as parseOpenTarget } from '../../lib/notificationStationOpen';
import {
  isPlainLeftClick,
  navigateToAttentionTarget,
} from '../../utils/attentionOpen';
import { notificationCategoryLabel } from '../../utils/notificationLabels';
import {
  notificationBody,
  notificationDetail,
  notificationSessionTitle,
} from '../../utils/notifications';
import type { AnchoredMenuAction } from '../AnchoredMenuActions';
import { ProviderAmbiguityRecovery } from '../ProviderAmbiguityRecovery';
import { DecisionError } from './DecisionError';
import { InboxContextLine, type InboxContextPart } from './inboxContext';
import { notificationMark } from './inboxPresentation';
import { NoticeAction } from './NoticeAction';
import { useNotificationMuteActions } from './NotificationEnvelopeControls';
import { NotificationHistoryRow } from './NotificationHistoryRow';

type Scope = NonNullable<AttentionInboxController['authority']>;

export function UpdateLink({
  href,
  label,
  authority,
  onOpen,
}: {
  href: string;
  label: string;
  authority: Scope;
  onOpen?: () => void;
}) {
  return (
    <a
      href={href}
      className="notification-history__action"
      onClick={(event) => {
        if (!isPlainLeftClick(event)) return;
        event.preventDefault();
        if (!authority.isCurrent()) return;
        navigateToAttentionTarget(href);
        onOpen?.();
      }}
    >
      {label}
    </a>
  );
}

export function NotificationHistoryItem({
  notification,
  authority,
  menuItems,
  onManagementStart,
  onOpen,
  context,
  deliveryFlag,
}: {
  notification: Notification;
  authority: Scope;
  menuItems: readonly AnchoredMenuAction[];
  onManagementStart?: () => void;
  onOpen?: () => void;
  context: readonly InboxContextPart[];
  deliveryFlag?: ReactNode;
}) {
  const action = useNotificationActionMutation();
  const envelope = readNotificationEnvelope(notification);
  const mute = useNotificationMuteActions(envelope, authority);
  const target = envelope && notificationOpenTarget(envelope);
  const threadId =
    notification.metadata?.sessionId ?? notification.metadata?.threadId;
  const rawLink = notification.metadata?.link;
  const link =
    typeof rawLink === 'string' && parseOpenTarget(rawLink)
      ? rawLink
      : undefined;
  const declaredAction = publishedNotificationActions(notification)[0];
  const scheduler =
    notification.source === 'scheduler' &&
    ['job-failure', 'external-monitor', 'scheduler-unhealthy'].includes(
      notification.category,
    ) &&
    declaredAction?.id === 'view-scheduler';
  const blocking = notification.source === 'approval-inbox';
  const sessionTitle = notificationSessionTitle(notification);
  const title = sessionTitle ?? notification.title;
  const body = sessionTitle ? undefined : notificationBody(notification);
  const detail = notificationDetail(notification);
  const providerRefusal =
    notification.source === TURN_COMPLETION_NOTIFICATION_SOURCE &&
    notification.metadata?.failureCode === MODEL_PROVIDER_AMBIGUOUS_CODE;
  const showProviderRecovery =
    providerRefusal && !!body && envelope?.audience.kind === 'session-readers';
  const execute = () => {
    if (
      !declaredAction ||
      blocking ||
      !authority.isCurrent() ||
      action.isPending
    )
      return;
    action.mutate(
      {
        id: notification.id,
        actionId: declaredAction.id,
        requestScope: authority,
      },
      {
        onSuccess: () => {
          if (!scheduler || !authority.isCurrent()) return;
          navigateToAttentionTarget('/automations');
          onOpen?.();
        },
      },
    );
  };
  // Named only for a reader who may open it, with the link to that run.
  const automation = scheduler && rawLink !== '/automations' ? link : undefined;
  let next: ReactNode;
  if (automation) {
    next = (
      <UpdateLink
        href={automation}
        label="View automation"
        authority={authority}
        onOpen={onOpen}
      />
    );
  } else if (scheduler) {
    next =
      notification.status !== 'pending' &&
      notification.status !== 'delivered' ? (
        <UpdateLink
          href="/automations"
          label="View automations"
          authority={authority}
          onOpen={onOpen}
        />
      ) : (
        <NoticeAction
          className="notification-history__action"
          onClick={execute}
          disabled={action.isPending}
        >
          View automations
        </NoticeAction>
      );
  } else if (target) {
    const query = new URLSearchParams(target.params).toString();
    next = (
      <a
        className="notification-history__action"
        href={query ? `${target.path}?${query}` : target.path}
        onClick={(event) => {
          if (!isPlainLeftClick(event)) return;
          event.preventDefault();
          if (!authority.isCurrent()) return;
          void activateNotification(notification, undefined, authority);
          onOpen?.();
        }}
      >
        {target.params?.session && context.some((part) => part.remote)
          ? 'Open task'
          : target.params?.chat || target.params?.session
            ? 'Open chat'
            : 'Open'}
      </a>
    );
  } else if (typeof threadId === 'string' && threadId) {
    next = (
      <UpdateLink
        href={notificationSessionHref({ sessionId: threadId })}
        label="Open chat"
        authority={authority}
        onOpen={onOpen}
      />
    );
  } else if (declaredAction && !blocking) {
    next = (
      <NoticeAction
        className="notification-history__action"
        onClick={execute}
        disabled={action.isPending}
      >
        {declaredAction.label}
      </NoticeAction>
    );
  } else if (link) {
    next = (
      <UpdateLink
        href={link}
        label="Open"
        authority={authority}
        onOpen={onOpen}
      />
    );
  }
  return (
    <NotificationHistoryRow
      items={[...menuItems, ...mute.items]}
      title={title}
      label={notificationCategoryLabel(notification.category)}
      mark={notificationMark(notification)}
      updatedAt={notification.updatedAt}
      onManagementStart={onManagementStart}
      openAction={next}
    >
      {body && <div className="notification-history__detail">{body}</div>}
      {showProviderRecovery && (
        <ProviderAmbiguityRecovery
          target="active-station"
          className="notification-history__action"
          onOpen={(href) => {
            if (!authority.isCurrent()) return;
            navigateToAttentionTarget(href);
            onOpen?.();
          }}
        />
      )}
      {detail &&
        (providerRefusal ? (
          body && (
            <details className="notification-history__raw">
              <summary>Details</summary>
              <p>{detail}</p>
            </details>
          )
        ) : (
          <div className="notification-history__detail">{detail}</div>
        ))}
      {envelope?.source.kind === 'agent' &&
        !context.some((part) => part.kind === 'agent') && (
          <div className="notification-history__detail">
            {agentAttributionLabel(envelope.source)}
          </div>
        )}
      <InboxContextLine parts={context} compact />
      {deliveryFlag}
      {mute.status && <span role="status">{mute.status}</span>}
      {action.error && <DecisionError error={action.error} />}
    </NotificationHistoryRow>
  );
}
