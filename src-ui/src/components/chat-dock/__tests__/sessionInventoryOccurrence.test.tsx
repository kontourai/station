/** @vitest-environment jsdom */

import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import {
  closeSessionInventoryOccurrence,
  openSessionInventoryOccurrence,
  useSessionInventoryHostRegistration,
  useSessionInventoryOccurrence,
} from '../sessionInventoryOccurrence';

afterEach(() => closeSessionInventoryOccurrence());

test('an exact answer survives current-execution refresh but closes for another chat or unmount', () => {
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const input = {
    hostId: 'refresh-host',
    chatStoreId: 'chat-a',
    executionId: 'execution-a',
    mountRef: { current: mount },
    executionRead: 'present',
    dockMode: 'bottom' as const,
    fullscreen: false,
  };
  const view = renderHook(
    ({ chatStoreId, executionId }) =>
      useSessionInventoryHostRegistration(
        'refresh-host',
        'handoff-test',
        chatStoreId,
        executionId,
      ),
    { initialProps: input },
  );
  const occurrence = renderHook(() =>
    useSessionInventoryOccurrence('refresh-host'),
  );
  act(() => {
    expect(
      openSessionInventoryOccurrence({
        hostId: 'refresh-host',
        authorityKey: 'handoff-test',
        activeSessionId: 'chat-a',
        executionSessionId: 'execution-a',
        executionRead: 'present',
        trigger: null,
        requestedScope: {
          kind: 'current-answer',
          sessionId: 'execution-a',
          turnId: 'turn-a',
        },
      }),
    ).toBe(true);
  });
  view.rerender({ ...input, executionId: 'execution-b' });
  expect(occurrence.result.current?.requestedScope).toEqual({
    kind: 'current-answer',
    sessionId: 'execution-a',
    turnId: 'turn-a',
  });
  expect(
    openSessionInventoryOccurrence({
      authorityKey: 'handoff-test',
      activeSessionId: 'chat-a',
      executionSessionId: 'execution-a',
      executionRead: 'present',
      trigger: null,
    }),
  ).toBe(false);
  view.rerender({ ...input, chatStoreId: 'another-chat' });
  expect(occurrence.result.current).toBeNull();
  view.unmount();
  expect(
    openSessionInventoryOccurrence({
      authorityKey: 'handoff-test',
      activeSessionId: 'another-chat',
      executionSessionId: 'execution-b',
      executionRead: 'present',
      trigger: null,
    }),
  ).toBe(false);
  mount.remove();
});
