import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import { attentionKindLabel } from '../utils/notificationLabels';

export interface NotificationHistoryFilters {
  tab: 'all' | 'needs-you' | 'snoozed';
  project: string;
  query: string;
}

export const EMPTY_NOTIFICATION_HISTORY_FILTERS: NotificationHistoryFilters = {
  tab: 'all',
  project: '',
  query: '',
};

export function readNotificationHistoryFilters(
  params: URLSearchParams,
): NotificationHistoryFilters {
  const tab = params.get('tab');
  return {
    tab: tab === 'needs-you' || tab === 'snoozed' ? tab : 'all',
    project: params.get('project') ?? '',
    query: params.get('q') ?? '',
  };
}

export function writeNotificationHistoryFilters(
  params: URLSearchParams,
  filters: NotificationHistoryFilters,
): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const key of ['tab', 'project', 'q']) next.delete(key);
  if (filters.tab !== 'all') next.set('tab', filters.tab);
  if (filters.project) next.set('project', filters.project);
  if (filters.query.trim()) next.set('q', filters.query.trim());
  return next;
}

export function notificationProjectSlug(
  notification: Notification,
): string | undefined {
  const slug = notification.metadata?.projectSlug;
  return typeof slug === 'string' && slug ? slug : undefined;
}

export function filterNotificationHistory(
  items: readonly AttentionItem[],
  notifications: readonly Notification[],
  filters: NotificationHistoryFilters,
) {
  const terms = filters.query
    .trim()
    .toLocaleLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const projectMatches = (slug?: string) =>
    !filters.project || (slug ?? 'none') === filters.project;
  const searchMatches = (fields: (string | undefined)[]) => {
    if (!terms.length) return true;
    const text = fields.join(' ').toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  };
  return {
    items: items.filter(
      (item) =>
        projectMatches(item.projectSlug) &&
        searchMatches([
          attentionKindLabel(item.kind),
          item.kind,
          item.title,
          item.body,
          'requestType' in item ? item.requestType : undefined,
        ]),
    ),
    notifications: notifications.filter(
      (notification) =>
        projectMatches(notificationProjectSlug(notification)) &&
        searchMatches([
          notification.category,
          notification.source,
          notification.title,
          notification.body,
        ]),
    ),
  };
}
