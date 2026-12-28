// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { inboxRowMenuItems } from '../../chat-dock/ChatDockInboxRows';
import { contextMenuActions } from '../../ItemContextMenu';
import { inboxRowActions } from '../inbox-row-actions';

test.each([
  [false, 'Snooze until'],
  [true, 'Snooze on this device until'],
])(
  'every menu says what is snoozed, and where only this device knows (%s)',
  (onlyHere, heading) => {
    const actions = inboxRowActions({
      title: 'Export',
      now: Date.parse('2026-12-23T10:00:00Z'),
      open: vi.fn(),
      snooze: { isSnoozed: false, onlyHere, choose: vi.fn() },
    });
    const snoozes = inboxRowMenuItems(actions).filter(({ group }) => group);
    expect(new Set(snoozes.map(({ group }) => group))).toEqual(
      new Set([heading]),
    );
    // The right-click menu has the same heading over the same choices.
    expect(
      contextMenuActions(inboxRowMenuItems(actions), () => null).filter(
        ({ group }) => group === heading,
      ),
    ).toHaveLength(snoozes.length);
  },
);
