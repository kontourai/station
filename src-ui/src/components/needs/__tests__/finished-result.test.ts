import type { Notification } from '@kontourai/station-contracts/notification';
import { expect, test } from 'vitest';
import { finishedResult, isUnreadUpdate } from '../finished-result';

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
  [0, 'answered'],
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
  ).toBe('stopped');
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

test('only a record that keeps a read state can be new', () => {
  expect(isUnreadUpdate(finished())).toBe(false);
  expect(isUnreadUpdate(finished({ metadata: { envelope } }))).toBe(true);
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
