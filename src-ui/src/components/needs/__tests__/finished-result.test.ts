import type { Notification } from '@kontourai/station-contracts/notification';
import { expect, test } from 'vitest';
import {
  finishedAt,
  finishedOutcome,
  finishedResult,
  isUnreadUpdate,
} from '../finished-result';

const finished = (overrides: Partial<Notification> = {}): Notification => ({
  id: 'n1',
  source: 'turn-completion',
  category: 'turn-completed',
  title: 'Your agent finished',
  body: 'Open “Group the settings page” to see the result.',
  priority: 'normal',
  status: 'delivered',
  createdAt: '2026-12-23T10:00:00.000Z',
  updatedAt: '2026-12-23T10:00:00.000Z',
  ...overrides,
});

test.each([
  [6, '6 files changed'],
  [1, '1 file changed'],
  [0, 'Answered'],
])('%i changed files reads "%s"', (filesChanged, expected) => {
  expect(finishedResult(finished({ metadata: { filesChanged } }))).toBe(
    expected,
  );
});

test.each([undefined, -1, 2.5, '6'])(
  'a turn whose count is %j claims nothing',
  (filesChanged) => {
    expect(
      finishedResult(finished({ metadata: { filesChanged } })),
    ).toBeUndefined();
  },
);

test('a stopped turn says so, whatever it changed', () => {
  expect(
    finishedResult(
      finished({ category: 'turn-stopped', metadata: { filesChanged: 3 } }),
    ),
  ).toBe('Stopped');
});

test('a failure among finished work says so, with its reason and its sign', () => {
  const broke = finished({
    category: 'turn-failed',
    body: 'The engine is overloaded.',
  });
  expect(finishedResult(broke)).toBe('Failed: The engine is overloaded.');
  expect(finishedOutcome(broke)).toBe('failed');
  expect(finishedOutcome(finished({ category: 'turn-stopped' }))).toBe(
    'stopped',
  );
  expect(finishedOutcome(finished())).toBe('done');
});

test("another writer's update keeps its own words", () => {
  expect(
    finishedResult(
      finished({
        source: 'scheduler',
        category: 'external-monitor',
        body: 'Nothing to update',
      }),
    ),
  ).toBe('Nothing to update');
});

const envelope = {
  v: 1,
  source: { kind: 'system', subsystem: 'turn-completion' },
  audience: { kind: 'session-readers', sessionId: 't1' },
  urgency: 'done',
  interrupt: 'default',
};

const enveloped = (extra: Partial<Notification> = {}) =>
  finished({ metadata: { envelope, threadId: 't1' }, ...extra });

test("the chat's own read state decides, however old the notice is", () => {
  const expired = enveloped({ status: 'expired' });
  expect(isUnreadUpdate(expired, new Map([['t1', true]]))).toBe(true);
  expect(isUnreadUpdate(expired, new Map([['t1', false]]))).toBe(false);
  expect(isUnreadUpdate(enveloped(), new Map([['t1', false]]))).toBe(false);
});

test('a notice alone is new only while it can still be marked read', () => {
  expect(isUnreadUpdate(finished())).toBe(false);
  expect(isUnreadUpdate(enveloped())).toBe(true);
  expect(isUnreadUpdate(enveloped({ status: 'expired' }))).toBe(false);
  expect(
    isUnreadUpdate(
      finished({
        metadata: {
          envelope: { ...envelope, readAt: '2026-12-23T10:05:00.000Z' },
        },
      }),
    ),
  ).toBe(false);
});

test('reading a notice does not change when its work finished', () => {
  expect(finishedAt(finished({ updatedAt: '2026-12-23T18:00:00.000Z' }))).toBe(
    '2026-12-23T10:00:00.000Z',
  );
});
