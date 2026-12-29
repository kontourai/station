import {
  type Notification,
  notificationSessionHref,
  publishedNotificationActions,
} from '@kontourai/station-contracts/notification';
import { useNotificationActionMutation } from '@kontourai/station-sdk';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import {
  activateNotification,
  notificationOpenTarget,
} from '../../lib/notification-activation';
import { notificationOpenTarget as parseOpenTarget } from '../../lib/notificationStationOpen';
import { navigateToAttentionTarget } from '../../utils/attentionOpen';

type Scope = NonNullable<AttentionInboxController['authority']>;

const SCHEDULER_CATEGORIES = [
  'job-failure',
  'job-interrupted',
  'external-monitor',
  'scheduler-unhealthy',
];

/**
 * Where a stored notification leads, and how it gets there: its own target,
 * its chat, the action its writer declared, or a link it carries. A request's
 * notification offers none of its actions here; the request is answered on
 * its own card. `open` is absent when it leads nowhere.
 */
export function useNotificationOpen(
  notification: Notification,
  authority: Scope,
  onOpen?: () => void,
): {
  label: string;
  href?: string;
  open?: () => void;
  pending: boolean;
  error: unknown;
} {
  const action = useNotificationActionMutation();
  const envelope = readNotificationEnvelope(notification);
  const declared = publishedNotificationActions(notification)[0];
  const state = { pending: action.isPending, error: action.error };
  const guarded = (go: () => void) => () => {
    if (!authority.isCurrent()) return;
    go();
    onOpen?.();
  };
  const link = (href: string, label: string) => ({
    ...state,
    label,
    href,
    open: guarded(() => navigateToAttentionTarget(href)),
  });
  const run = (label: string, onSuccess?: () => void) => ({
    ...state,
    label,
    open: () => {
      if (!declared || !authority.isCurrent() || action.isPending) return;
      action.mutate(
        {
          id: notification.id,
          actionId: declared.id,
          requestScope: authority,
        },
        { onSuccess },
      );
    },
  });

  if (
    notification.source === 'scheduler' &&
    SCHEDULER_CATEGORIES.includes(notification.category) &&
    declared?.id === 'view-scheduler'
  ) {
    // Named only for a reader who may open it, with the link to that run.
    const automation = notification.metadata?.link;
    if (
      typeof automation === 'string' &&
      automation !== '/automations' &&
      parseOpenTarget(automation)
    )
      return link(automation, 'View automation');
    const live =
      notification.status === 'pending' || notification.status === 'delivered';
    return live
      ? run(
          'View automations',
          guarded(() => navigateToAttentionTarget('/automations')),
        )
      : link('/automations', 'View automations');
  }

  const target = envelope && notificationOpenTarget(envelope);
  if (target) {
    const query = new URLSearchParams(target.params).toString();
    return {
      ...state,
      label:
        target.params?.chat || target.params?.session ? 'Open chat' : 'Open',
      href: query ? `${target.path}?${query}` : target.path,
      open: guarded(
        () => void activateNotification(notification, undefined, authority),
      ),
    };
  }

  const threadId =
    notification.metadata?.sessionId ?? notification.metadata?.threadId;
  if (typeof threadId === 'string' && threadId)
    return link(notificationSessionHref({ sessionId: threadId }), 'Open chat');

  if (declared && notification.source !== 'approval-inbox')
    return run(declared.label);

  const rawLink = notification.metadata?.link;
  if (typeof rawLink === 'string' && parseOpenTarget(rawLink))
    return link(rawLink, 'Open');
  return { ...state, label: 'Open' };
}
