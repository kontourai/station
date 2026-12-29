/** @vitest-environment jsdom */
import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { useInboxSnooze } from '../../../components/notifications/snooze';
import { SnoozedEntries } from '../InboxExtras';

afterEach(cleanup);

test('a snoozed entry says what it is and when it is back, and can be woken', () => {
  const unsnooze = vi.fn();
  const item = {
    id: 'session-failed:chat',
    kind: 'session-failed',
    title: 'Compare the drafts',
    createdAt: '2026-12-23T10:00:00.000Z',
    updatedAt: '2026-12-23T10:00:00.000Z',
    snoozedUntil: '2026-12-24T10:00:00.000Z',
    source: { threadId: 'chat' },
  } as AttentionItem;
  render(
    <SnoozedEntries
      items={[item]}
      notifications={[]}
      receiptFor={() => undefined}
      snooze={
        { unsnooze } as Partial<
          ReturnType<typeof useInboxSnooze>
        > as ReturnType<typeof useInboxSnooze>
      }
    />,
  );
  fireEvent.click(screen.getByText('1 snoozed'));
  expect(screen.getByText('Compare the drafts')).toBeTruthy();
  expect(screen.getByText(/^Failed · back /)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Wake now' }));
  expect(unsnooze).toHaveBeenCalledExactlyOnceWith(item);
});
