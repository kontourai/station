/** @vitest-environment jsdom */

import { renderHook } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

const read = vi.hoisted(() => ({
  items: [] as Array<Record<string, unknown>>,
  enabled: undefined as boolean | undefined,
}));
vi.mock('../hooks/useScopedAttention', () => ({
  useScopedAttention: (_scope: unknown, enabled: boolean) => {
    read.enabled = enabled;
    return { attention: { items: read.items } };
  },
}));

import { useWaitingChats } from '../hooks/useWaitingChats';

beforeEach(() => {
  read.items = [
    { kind: 'approval', sessionId: 'asks-to-allow' },
    { kind: 'needs_input', sessionId: 'asks-a-question' },
    { kind: 'approval' },
    { kind: 'session-failed', sessionId: 'failed' },
  ];
});

test('chats with an open approval or question wait; a failed one does not', () => {
  const { result } = renderHook(() => useWaitingChats(undefined, true));
  expect([...result.current]).toEqual(['asks-to-allow', 'asks-a-question']);
});

test('nothing is asked while no run is going', () => {
  const { result } = renderHook(() => useWaitingChats(undefined, false));
  expect(read.enabled).toBe(false);
  expect(result.current.size).toBe(0);
});
