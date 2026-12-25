import {
  NOTIFICATION_STATUSES,
  type Notification,
} from '@kontourai/station-contracts/notification';
import { LIVE_NOTIFICATION_STATUSES } from '@kontourai/station-sdk';
import { expect, test } from 'vitest';
import { inboxNotices } from '../inbox-requests';

const categories = [
  { category: 'approval-request', source: 'approval-inbox', owned: true },
  { category: 'approval-request', source: 'any-source', owned: true },
  { category: 'pairing-request', source: 'device-pairing', owned: true },
  { category: 'approval', source: 'legacy', owned: false },
  { category: 'pairing-request', source: 'legacy', owned: false },
  { category: 'device-pairing', source: 'legacy', owned: false },
  { category: 'tool-request', source: 'legacy', owned: false },
  { category: 'needs_input', source: 'legacy', owned: false },
];

test.each(categories)(
  '$source $category follows its classification for every status',
  ({ category, source, owned }) => {
    for (const status of NOTIFICATION_STATUSES) {
      const notice: Notification = {
        id: 'fixture',
        title: 'Fixture notice',
        createdAt: '2026-11-16T09:00:00Z',
        updatedAt: '2026-11-16T09:00:00Z',
        category,
        source,
        status,
        priority: 'normal',
        actions: [{ id: 'accept', label: 'Allow' }],
        metadata: { link: '/?chat=fixture' },
      };
      const actual = inboxNotices([notice]);
      if (owned || !LIVE_NOTIFICATION_STATUSES.includes(status)) {
        expect(actual, status).toEqual([]);
      } else {
        expect(actual, status).toEqual([{ ...notice, actions: undefined }]);
      }
    }
  },
);

test('a turn stopped by an expired sign-in has no row of its own', () => {
  const notice: Notification = {
    id: 'failed',
    title: 'Your agent needs a new sign-in',
    createdAt: '2026-12-24T09:00:00Z',
    updatedAt: '2026-12-24T09:00:00Z',
    category: 'turn-failed',
    source: 'turn-completion',
    status: 'delivered',
    priority: 'high',
    metadata: { failureCode: 'engine-sign-in-required' },
  };
  expect(inboxNotices([notice])).toEqual([]);
  expect(inboxNotices([{ ...notice, metadata: {} }])).toHaveLength(1);
});
