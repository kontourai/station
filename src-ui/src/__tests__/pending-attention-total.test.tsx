import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { describe, expect, test } from 'vitest';
import { needsYouAttentionTotal } from '../utils/attention';

const time = '2026-12-06T00:00:00Z';
const approval = {
  id: 'approval:build',
  kind: 'approval',
  title: 'Build approval',
  source: {
    notificationId: 'build',
    notificationSource: 'approval-inbox',
  },
  actions: [],
  createdAt: time,
  updatedAt: time,
} satisfies AttentionItem;

const update = {
  id: 'session-failed:build',
  kind: 'session-failed',
  title: 'Build failed',
  source: { threadId: 'build' },
  openHref: '/?chat=build',
  createdAt: time,
  updatedAt: time,
} satisfies AttentionItem;

describe('the shared Needs you count', () => {
  test('uses the Station count when the projection omits rows', () => {
    expect(
      needsYouAttentionTotal({ items: [approval], needsYouCount: 3 }),
    ).toBe(3);
  });

  test('counts open decisions and failures itself on older Stations', () => {
    expect(
      needsYouAttentionTotal({
        items: [
          approval,
          update,
          { ...approval, id: 'done', acknowledgedAt: time },
          { ...approval, id: 'snoozed', snoozedUntil: '2026-12-07T00:00:00Z' },
        ],
      }),
    ).toBe(2);
  });

  test('shows zero before a current projection loads', () => {
    expect(needsYouAttentionTotal(undefined)).toBe(0);
  });
});
