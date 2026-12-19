import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import type { Notification } from '@kontourai/station-contracts/notification';
import type { AttentionItem } from '@kontourai/station-sdk';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import type {
  InboxContextPart,
  useInboxContext,
} from '../components/notifications/inboxContext';
import type { SplitPaneItem } from '../components/SplitPaneLayout';
import {
  attentionKindLabel,
  notificationCategoryLabel,
} from '../utils/notificationLabels';
import {
  formatNotificationTime,
  notificationSessionTitle,
} from '../utils/notifications';

export type NotificationRow = {
  key: string;
  context: InboxContextPart[];
} & (
  | { kind: 'attention'; item: AttentionItem }
  | { kind: 'activity' | 'mentions'; item: Notification }
);

export function notificationRows(
  attention: AttentionItem[],
  activity: Notification[],
  mentions: Notification[],
  context: ReturnType<typeof useInboxContext>,
): NotificationRow[] {
  const stored = (items: Notification[], kind: 'activity' | 'mentions') =>
    items.map((item) => ({
      key: `${kind}:${item.id}`,
      kind,
      item,
      context: context.forNotification(item),
    }));
  return [
    ...attention.map((item) => ({
      key: `attention:${requestInstanceKey(item)}`,
      kind: 'attention' as const,
      item,
      context: context.forAttention(item),
    })),
    ...[...stored(activity, 'activity'), ...stored(mentions, 'mentions')].sort(
      (a, b) => Date.parse(b.item.updatedAt) - Date.parse(a.item.updatedAt),
    ),
  ];
}

export function notificationList(
  rows: NotificationRow[],
  grouped: boolean,
  icon: (row: NotificationRow) => SplitPaneItem['icon'],
): SplitPaneItem[] {
  const groups = new Map<string, SplitPaneItem[]>();
  for (const row of rows) {
    const project = row.context.find((part) => part.kind === 'project');
    const station = row.context.find((part) => part.remote)?.value;
    const label =
      [station, project?.value].filter(Boolean).join(' · ') || 'No project';
    const group = grouped
      ? {
          id: JSON.stringify([station, project?.projectSlug ?? project?.value]),
          label,
        }
      : undefined;
    const kind =
      row.kind === 'attention'
        ? attentionKindLabel(row.item.kind)
        : row.kind === 'mentions'
          ? readNotificationEnvelope(row.item)?.readAt
            ? 'Mention'
            : 'Unread mention'
          : notificationCategoryLabel(row.item.category);
    const list = groups.get(group?.id ?? '') ?? [];
    list.push({
      id: row.key,
      name:
        row.kind === 'attention'
          ? row.item.title
          : (notificationSessionTitle(row.item) ?? row.item.title),
      subtitle: [
        kind,
        !grouped && (station || project) && label,
        formatNotificationTime(row.item.updatedAt),
      ]
        .filter(Boolean)
        .join(' · '),
      group,
      icon: icon(row),
    });
    groups.set(group?.id ?? '', list);
  }
  return [...groups.values()].flat();
}
