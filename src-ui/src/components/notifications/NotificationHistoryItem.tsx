import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import {
  type Notification,
  TURN_COMPLETION_NOTIFICATION_SOURCE,
} from '@kontourai/station-contracts/notification';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import type { ReactNode } from 'react';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import { agentAttributionLabel } from '../../lib/notification-activation';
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
import {
  MuteOutcome,
  useNotificationMuteActions,
} from './NotificationEnvelopeControls';
import { NotificationHistoryRow } from './NotificationHistoryRow';
import { useNotificationOpen } from './useNotificationOpen';

type Scope = NonNullable<AttentionInboxController['authority']>;

export function UpdateLink({
  icon,
  href,
  label,
  authority,
  onOpen,
}: {
  icon?: ReactNode;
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
      {icon}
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
  const envelope = readNotificationEnvelope(notification);
  const mute = useNotificationMuteActions(envelope, authority);
  const sessionTitle = notificationSessionTitle(notification);
  const title = sessionTitle ?? notification.title;
  const body = sessionTitle ? undefined : notificationBody(notification);
  const detail = notificationDetail(notification);
  const providerRefusal =
    notification.source === TURN_COMPLETION_NOTIFICATION_SOURCE &&
    notification.metadata?.failureCode === MODEL_PROVIDER_AMBIGUOUS_CODE;
  const showProviderRecovery =
    providerRefusal && !!body && envelope?.audience.kind === 'session-readers';
  const { href, open, label, pending, error } = useNotificationOpen(
    notification,
    authority,
    onOpen,
  );
  const openLabel =
    label === 'Open chat' && envelope && context.some((part) => part.remote)
      ? 'Open task'
      : label;
  let next: ReactNode;
  if (href)
    next = (
      <a
        className="notification-history__action"
        href={href}
        onClick={(event) => {
          if (!isPlainLeftClick(event)) return;
          event.preventDefault();
          open?.();
        }}
      >
        {openLabel}
      </a>
    );
  else if (open)
    next = (
      <NoticeAction
        className="notification-history__action"
        onClick={open}
        disabled={pending}
      >
        {openLabel}
      </NoticeAction>
    );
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
      <MuteOutcome outcome={mute.outcome} />
      {error ? <DecisionError error={error} /> : null}
    </NotificationHistoryRow>
  );
}
