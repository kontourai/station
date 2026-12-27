import type {
  Notification,
  NotificationStatus,
} from '@kontourai/station-contracts/notification';
import { useQueryClient } from '@tanstack/react-query';
import { _getApiBase } from '../api';
import { apiErrorMessage } from '../api-core';
import {
  type ApiRequestScope,
  authenticatedFetch,
  type ClientRequestOptions,
  readEnvelopeOrThrow,
} from '../client/http';
import { type QueryConfig, useApiMutation, useApiQuery } from '../query-core';

/**
 * Statuses a user still has to deal with. The other three — `dismissed`,
 * `expired`, `actioned` — are terminal: the user handled them somewhere, and
 * resurfacing them would be noise. `delivered` is live, not done; it only means
 * the server handed the notification to a client.
 *
 * Typed against the contract so adding a status to `NotificationStatus` without
 * classifying it here is a type error rather than a silent omission.
 */
export const LIVE_NOTIFICATION_STATUSES: NotificationStatus[] = [
  'pending',
  'delivered',
];

/**
 * The one place the notifications list URL is built. The native shell polls the
 * same endpoint from outside the webview, so this must not be a literal that
 * exists in two languages.
 */
export function notificationsUrl(
  apiBase: string,
  input?: NotificationListFilter,
): string {
  const params = new URLSearchParams();
  input?.status?.forEach((status) => params.append('status', status));
  input?.category?.forEach((category) => params.append('category', category));
  if (input?.inbox) params.set('inbox', '1');
  const query = params.toString();
  return `${apiBase}/notifications${query ? `?${query}` : ''}`;
}

type NotificationListFilter = {
  category?: string[];
  status?: string[];
  inbox?: boolean;
};

export async function fetchNotifications(
  input?: NotificationListFilter,
  options?: ClientRequestOptions,
): Promise<Notification[]> {
  const apiBase = options?.requestScope?.apiBase ?? (await _getApiBase());
  const response = await authenticatedFetch(
    notificationsUrl(apiBase, input),
    options,
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: Notification[];
    error?: string;
  };
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to fetch notifications'));
  }
  return result.data ?? [];
}

export async function dismissNotification(id: string): Promise<void> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(`${apiBase}/notifications/${id}`, {
    method: 'DELETE',
  });
  const result = (await response.json()) as {
    success: boolean;
    error?: string;
  };
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to dismiss notification'));
  }
}

export async function clearNotifications(): Promise<void> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(`${apiBase}/notifications`, {
    method: 'DELETE',
  });
  const result = (await response.json()) as {
    success: boolean;
    error?: string;
  };
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to clear notifications'));
  }
}

export async function clearNotificationActivity(): Promise<void> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/notifications/activity`,
    {
      method: 'DELETE',
    },
  );
  const result = (await response.json()) as {
    success: boolean;
    error?: string;
  };
  if (!result.success) {
    throw new Error(
      apiErrorMessage(result, 'Failed to clear notification activity'),
    );
  }
}

export async function actOnNotification(input: {
  actionId: string;
  id: string;
  requestScope?: ApiRequestScope;
}): Promise<void> {
  const apiBase = input.requestScope?.apiBase ?? (await _getApiBase());
  const response = await authenticatedFetch(
    `${apiBase}/notifications/${encodeURIComponent(input.id)}/action/${encodeURIComponent(input.actionId)}`,
    {
      method: 'POST',
      requestScope: input.requestScope,
    },
  );
  const result = (await response.json()) as {
    success: boolean;
    error?: string;
  };
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to act on notification'));
  }
}

export async function completeInboxUpdate(
  item:
    | { kind: 'attention'; id: string; version: string }
    | { kind: 'notification'; id: string; revision: number },
  requestScope: ApiRequestScope,
  options?: { keepalive?: boolean },
): Promise<boolean> {
  const id = encodeURIComponent(item.id);
  const attention = item.kind === 'attention';
  const path = attention
    ? `/api/attention/${id}/ack-version?version=${encodeURIComponent(item.version)}`
    : `/notifications/activity/${id}?revision=${item.revision}`;
  const response = await authenticatedFetch(`${requestScope.apiBase}${path}`, {
    requestScope,
    method: attention ? 'POST' : 'DELETE',
    ...(options?.keepalive ? { keepalive: true } : {}),
  });
  if (response.status === 404)
    throw new Error('This Station needs an update to mark Inbox rows done.');
  const data = await readEnvelopeOrThrow<{ saved: boolean }>(response);
  if (typeof data?.saved !== 'boolean')
    throw new Error('The inbox did not return a completion result.');
  return data.saved;
}

export function useNotificationsQuery(
  input?: NotificationListFilter,
  config?: QueryConfig<Notification[]>,
  requestScope?: ApiRequestScope,
) {
  return useApiQuery(
    requestScope
      ? [
          'notifications',
          requestScope.apiBase,
          requestScope.authorityKey,
          input ?? {},
        ]
      : ['notifications', input ?? {}],
    (signal) => fetchNotifications(input, { signal, requestScope }),
    config,
  );
}

export function useDismissNotificationMutation() {
  return useApiMutation(dismissNotification, {
    invalidateKeys: [['notifications'], ['attention']],
  });
}

export function useNotificationActionMutation() {
  return useApiMutation(actOnNotification, {
    invalidateKeys: [['notifications'], ['attention']],
  });
}

export function useClearNotificationsMutation() {
  return useApiMutation(clearNotifications, {
    invalidateKeys: [['notifications'], ['attention']],
  });
}

export function useClearNotificationActivityMutation() {
  return useApiMutation(clearNotificationActivity, {
    invalidateKeys: [['notifications'], ['attention']],
  });
}

export function useInvalidateNotifications() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ['notifications'] });
}

/** Uses the existing stored-notification snooze endpoint. */
export async function snoozeNotification(
  id: string,
  until: string,
): Promise<void> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/notifications/${encodeURIComponent(id)}/snooze`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ until }),
    },
  );
  const result = (await response.json()) as {
    success: boolean;
    error?: string;
  };
  if (!response.ok || !result.success) {
    throw new Error(apiErrorMessage(result, `HTTP ${response.status}`));
  }
}

export function useSnoozeNotificationMutation() {
  return useApiMutation(
    (input: { id: string; until: string }) =>
      snoozeNotification(input.id, input.until),
    {
      invalidateKeys: [['notifications'], ['attention']],
    },
  );
}
