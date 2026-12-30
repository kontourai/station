import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import { INBOX_PATH } from '@kontourai/station-contracts/surface-deep-link';
import { useMemo } from 'react';
import { useAttentionInbox } from '../../hooks/useAttentionInbox';
import { activateNotification } from '../../lib/notification-activation';
import { navigateToAttentionTarget } from '../../utils/attentionOpen';
import {
  attentionKindLabel,
  notificationCategoryLabel,
} from '../../utils/notificationLabels';
import {
  notificationBody,
  notificationSessionTitle,
} from '../../utils/notifications';
import type { PaletteCommand } from '../command-palette-utils';

const INBOX_GROUP = 'Inbox';
const NONE: PaletteCommand[] = [];

/** The page address that shows one request, where it is answered. */
function requestHref(item: AttentionItem): string {
  switch (item.kind) {
    case 'approval':
      return `${INBOX_PATH}?approval=${encodeURIComponent(item.source.notificationId)}`;
    case 'device-pairing':
      return `${INBOX_PATH}?pairing=${encodeURIComponent(item.source.requestId)}`;
    case 'tool-request':
      return `${INBOX_PATH}?toolRequest=${encodeURIComponent(item.source.requestId)}`;
    default:
      return ('openHref' in item && item.openHref) || INBOX_PATH;
  }
}

/**
 * The Inbox's entries for the top bar's search, which stands in for a search
 * box of its own. They match on their title, text and Project. A snoozed entry
 * is found too, and says that it is snoozed.
 */
export function inboxSearchCommands(
  items: readonly AttentionItem[],
  notifications: readonly Notification[],
  open: (href: string) => void,
  activate: (notification: Notification) => void,
): PaletteCommand[] {
  return [
    ...items
      .filter((item) => !item.acknowledgedAt)
      .map((item) => ({
        id: `inbox:${item.id}`,
        label: item.title,
        group: INBOX_GROUP,
        kind: item.snoozedUntil ? 'Snoozed' : attentionKindLabel(item),
        matchContiguous: true,
        keywords: [item.body, item.projectSlug].filter((word): word is string =>
          Boolean(word),
        ),
        run: () => open(requestHref(item)),
      })),
    ...notifications.map((notification) => {
      const slug = notification.metadata?.projectSlug;
      return {
        id: `inbox:notification:${notification.id}`,
        label: notificationSessionTitle(notification) ?? notification.title,
        group: INBOX_GROUP,
        kind: notificationCategoryLabel(notification.category),
        matchContiguous: true,
        keywords: [
          notificationBody(notification),
          typeof slug === 'string' ? slug : undefined,
        ].filter((word): word is string => Boolean(word)),
        run: () => activate(notification),
      };
    }),
  ];
}

/** Read only while the search is open; the palette loads on demand. */
export function useInboxSearchCommands(): PaletteCommand[] {
  const { items, notifications, authority } = useAttentionInbox();
  return useMemo(() => {
    if (!authority?.isCurrent()) return NONE;
    return inboxSearchCommands(
      items,
      notifications,
      navigateToAttentionTarget,
      (notification) => {
        void activateNotification(notification, undefined, authority).then(
          (opened) => {
            // An older record names no target of its own.
            if (!opened) navigateToAttentionTarget(INBOX_PATH);
          },
        );
      },
    );
  }, [items, notifications, authority]);
}
