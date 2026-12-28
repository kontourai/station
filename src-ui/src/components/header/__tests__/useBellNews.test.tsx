/** @vitest-environment jsdom */
import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useBellNews } from '../useBellNews';

const front = vi.hoisted(() => ({ chat: '' }));
vi.mock('../../../hooks/orchestration/chatForeground', () => ({
  isChatInForeground: ({ threadId }: { threadId: string }) =>
    threadId === front.chat,
}));
afterEach(() => {
  front.chat = '';
});

const asks = (id: string, extra: Partial<AttentionItem> = {}) =>
  ({
    id: `approval:${id}`,
    kind: 'approval',
    title: 'Run a command',
    createdAt: '2026-12-27T08:00:00.000Z',
    updatedAt: '2026-12-27T08:00:00.000Z',
    sessionId: id,
    source: { notificationId: id, notificationSource: 'approval-inbox' },
    actions: [],
    ...extra,
  }) as AttentionItem;

type Props = { station?: string; items?: AttentionItem[] };
const mount = (first: Props) =>
  renderHook(
    ({ station, items }: Props) =>
      useBellNews(station, items, items?.length ?? 0),
    { initialProps: first },
  );

test('what already waited says nothing; one more pulses once and is said once', () => {
  const a = asks('a');
  const view = mount({ station: 's', items: [a] });
  expect(view.result.current).toEqual({ beat: 0, said: '' });

  view.rerender({ station: 's', items: [a, asks('b')] });
  expect(view.result.current).toEqual({ beat: 1, said: '2 need you' });
  // The same list read again, a failed read, and one that leaves.
  view.rerender({ station: 's', items: [asks('a'), asks('b')] });
  view.rerender({ station: 's', items: undefined });
  view.rerender({ station: 's', items: [asks('b')] });
  expect(view.result.current.beat).toBe(1);
});

test('the first one says "1 needs you"', () => {
  const view = mount({ station: 's', items: [] });
  view.rerender({ station: 's', items: [asks('a')] });
  expect(view.result.current).toEqual({ beat: 1, said: '1 needs you' });
});

test('not for the chat on screen, for a snoozed or dismissed one, or for another Station', () => {
  front.chat = 'here';
  const view = mount({ station: 's', items: [] });
  const quiet = [
    asks('here'),
    asks('later', { snoozedUntil: '2099-01-01T00:00:00.000Z' }),
    asks('seen', { acknowledgedAt: '2026-12-27T08:00:00.000Z' }),
  ];
  view.rerender({ station: 's', items: quiet });
  view.rerender({ station: 'other', items: [asks('x'), asks('y')] });
  expect(view.result.current).toEqual({ beat: 0, said: '' });
});
