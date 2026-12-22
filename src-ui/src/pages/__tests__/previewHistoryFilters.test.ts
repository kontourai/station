import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import { describe, expect, test } from 'vitest';
import {
  EMPTY_NOTIFICATION_HISTORY_FILTERS,
  filterNotificationHistory,
  readNotificationHistoryFilters,
  writeNotificationHistoryFilters,
} from '../previewHistoryFilters';

const attention: AttentionItem = {
  id: 'session-failed:one',
  kind: 'session-failed',
  title: 'Build failed',
  body: 'Compiler exited',
  createdAt: '2026-08-09T12:00:00.000Z',
  updatedAt: '2026-08-10T12:00:00.000Z',
  source: { threadId: 'one' },
  openHref: '/?surface=activity&session=one',
};

const notification: Notification = {
  id: 'pairing-one',
  source: 'device-pairing',
  category: 'pairing-request',
  title: 'Pixel pairing expired',
  body: 'Request another code',
  priority: 'normal',
  status: 'expired',
  createdAt: '2026-08-11T12:00:00.000Z',
  updatedAt: '2026-08-11T12:00:00.000Z',
};

describe('notification history filters', () => {
  test('writes filters without discarding Inbox navigation state', () => {
    const params = writeNotificationHistoryFilters(
      new URLSearchParams('approval=recorded&openedNotification=notice'),
      {
        ...EMPTY_NOTIFICATION_HISTORY_FILTERS,
        project: 'alpha',
        query: '  pixel  ',
      },
    );
    expect(params.get('approval')).toBe('recorded');
    expect(params.get('openedNotification')).toBe('notice');
    expect(readNotificationHistoryFilters(params)).toEqual({
      ...EMPTY_NOTIFICATION_HISTORY_FILTERS,
      project: 'alpha',
      query: 'pixel',
    });
  });

  test('matches all query terms across copy and source', () => {
    const result = filterNotificationHistory([attention], [notification], {
      ...EMPTY_NOTIFICATION_HISTORY_FILTERS,
      query: '  PIXEL \t device  ',
    });

    expect(result.items).toEqual([]);
    expect(result.notifications).toEqual([notification]);
  });

  test('project matching uses declared slugs and keeps unassigned rows distinct', () => {
    const assigned = { ...notification, metadata: { projectSlug: 'alpha' } };
    const project = { ...EMPTY_NOTIFICATION_HISTORY_FILTERS, project: 'alpha' };
    expect(filterNotificationHistory([attention], [assigned], project)).toEqual(
      {
        items: [],
        notifications: [assigned],
      },
    );
    expect(
      filterNotificationHistory([attention], [assigned], {
        ...project,
        project: 'none',
      }),
    ).toEqual({
      items: [attention],
      notifications: [],
    });
  });
});
