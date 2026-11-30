// @vitest-environment jsdom
/**
 * A start held for a sign-in is reported accepted by the dock's own overlay
 * state, as the draft closes as started: before the close callback runs, so the
 * sender never sees "closed" for a start that was accepted.
 */
import { act, renderHook } from '@testing-library/react';
import { createRef } from 'react';
import { expect, test, vi } from 'vitest';
import { readNewChatIntent } from '../../../lib/newChatIntent';
import { useChatDockOverlays } from '../useChatDockOverlays';

vi.mock('../../../contexts/RegionModelContext', () => ({
  useRegionModelOptional: () => undefined,
}));
vi.mock('../../../contexts/DeviceSettingsContext', () => ({
  useDeviceSettings: () => ({ inboxOpen: false }),
}));

const BINDING = {
  stationKey: '["http://station.test","k"]',
  station: 'current',
  connectionId: 'claude',
  agentSlug: 'claude',
  account: 'default' as const,
};

function mount() {
  const args = {
    isMobile: false,
    composerMenuTriggerRef: createRef<HTMLButtonElement>(),
    setDeviceSetting: vi.fn(),
    setShowNewChatModalState: vi.fn(),
    hasConversationIntent: true,
    onReaderIntent: vi.fn(),
  };
  return renderHook(() => useChatDockOverlays(args));
}

function bound(order: string[]) {
  return readNewChatIntent(
    new CustomEvent('station:open-new-chat', {
      detail: {
        startWithDefault: true,
        initialPrompt: 'hello',
        selection: { context: '__global__', agentSlug: 'claude' },
        binding: BINDING,
        onBoundStart: (result: string) => order.push(`bound:${result}`),
        onClosed: (outcome: string) => order.push(`closed:${outcome}`),
      },
    }),
  );
}

test('closing the draft as started reports the start accepted first, then closes', () => {
  const order: string[] = [];
  const { result } = mount();
  act(() => result.current.setShowNewChatModal(true, bound(order)));
  act(() => result.current.setShowNewChatModal(false, undefined, 'started'));
  expect(order).toEqual(['bound:verified', 'closed:started']);
});

test('dismissing the draft reports no acceptance', () => {
  const order: string[] = [];
  const { result } = mount();
  act(() => result.current.setShowNewChatModal(true, bound(order)));
  act(() => result.current.setShowNewChatModal(false, undefined, 'dismissed'));
  expect(order).toEqual(['closed:dismissed']);
});

test('the verdict is delivered once: a refusal after the acceptance changes nothing', () => {
  const order: string[] = [];
  const intent = bound(order);
  const { result } = mount();
  act(() => result.current.setShowNewChatModal(true, intent));
  act(() => result.current.setShowNewChatModal(false, undefined, 'started'));
  intent.onBoundStart?.('refused');
  expect(order).toEqual(['bound:verified', 'closed:started']);
});
