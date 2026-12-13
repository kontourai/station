/** @vitest-environment jsdom */
import type { AttentionItem } from '@kontourai/station-sdk';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, test } from 'vitest';
import { attentionDoneKey } from '../components/attention/markAttentionDone';
import {
  offerUndoableAction,
  resetUndoableActionsForTest,
  undoPendingAction,
} from '../components/undo/undoable-actions';
import { useAttentionPendingTotal } from '../hooks/useAttentionPendingTotal';
import { pendingAttentionTotal } from '../utils/attention';

/**
 * One number says how many items still need the person: the bell badge, the
 * bell list's heading and the Inbox page's heading all read it. A row marked
 * done waits behind its Undo; for that window it is gone from all three, and
 * Undo brings it back to all three.
 */
const item = (id: string, acknowledgedAt?: string) =>
  ({ id, kind: 'session-failed', acknowledgedAt }) as unknown as AttentionItem;

const holdMarkedDone = (id: string) =>
  offerUndoableAction({
    key: attentionDoneKey(id),
    message: 'Marked done',
    restoredMessage: 'Reopened',
    failureMessage: "Couldn't mark it done.",
    isCurrent: () => true,
    commit: async () => undefined,
  });

describe('pendingAttentionTotal', () => {
  const items = [item('a'), item('b'), item('c')];

  test('with nothing held it is the projection’s own count', () => {
    expect(pendingAttentionTotal(items, 3, () => false)).toBe(3);
  });

  test('rows held behind an Undo leave the count', () => {
    expect(pendingAttentionTotal(items, 3, (row) => row.id !== 'c')).toBe(1);
  });

  test('an acknowledged row is not pending, so holding it changes nothing', () => {
    const withDone = [item('a'), item('b', '2026-12-06T00:00:00Z')];
    expect(pendingAttentionTotal(withDone, 1, (row) => row.id === 'b')).toBe(1);
  });

  test('it never goes below zero', () => {
    expect(pendingAttentionTotal(items, 1, () => true)).toBe(0);
  });
});

describe('useAttentionPendingTotal', () => {
  beforeEach(() => resetUndoableActionsForTest());

  test('follows Mark done and Undo at every moment', () => {
    const attention = { items: [item('a'), item('b')], pendingCount: 2 };
    const { result } = renderHook(() => useAttentionPendingTotal(attention));
    expect(result.current).toBe(2);

    act(() => holdMarkedDone('a'));
    expect(result.current, 'during the Undo window').toBe(1);

    act(() => undoPendingAction(attentionDoneKey('a')));
    expect(result.current, 'after Undo').toBe(2);
  });

  test('before the projection has loaded it is zero', () => {
    const { result } = renderHook(() => useAttentionPendingTotal(undefined));
    expect(result.current).toBe(0);
  });
});
