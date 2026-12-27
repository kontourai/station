// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import {
  inboxContextActions,
  inboxRowMenuItems,
} from '../../chat-dock/ChatDockInboxRows';
import { inboxRowActions } from '../inbox-row-actions';

test.each([
  [false, 'Snooze until', 'Snooze: In 1 hour'],
  [true, 'Snooze on this device until', 'Snooze on this device: In 1 hour'],
])(
  'every menu says what is snoozed, and where only this device knows (%s)',
  (onlyHere, heading, choice) => {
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
    // A right-click menu has no headings, so each choice says it itself.
    expect(
      inboxContextActions(actions, document.createElement('button')).map(
        ({ label }) => label,
      ),
    ).toContain(choice);
  },
);
