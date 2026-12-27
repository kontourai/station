// @vitest-environment jsdom
/**
 * A start held for a sign-in is reported accepted by the dock only once its
 * first send is admitted. The overlay state hands that callback to the dock
 * when it starts the chat; a callback nobody took was not accepted by anyone.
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

test('a start the dock took reports nothing at close: its first send answers for it', () => {
  const order: string[] = [];
  const { result } = mount();
  act(() => result.current.setShowNewChatModal(true, bound(order)));
  const taken = result.current.takeNewChatBoundStart();
  expect(taken).toBeTypeOf('function');
  act(() => result.current.setShowNewChatModal(false, undefined, 'started'));
  expect(order).toEqual(['closed:started']);
  taken?.('verified');
  expect(order).toEqual(['closed:started', 'bound:verified']);
});

test('a draft that closes as started with nobody having taken the start reports it refused, before the close', () => {
  const order: string[] = [];
  const { result } = mount();
  act(() => result.current.setShowNewChatModal(true, bound(order)));
  act(() => result.current.setShowNewChatModal(false, undefined, 'started'));
  expect(order).toEqual(['bound:refused', 'closed:started']);
});

test('dismissing the draft reports no acceptance', () => {
  const order: string[] = [];
  const { result } = mount();
  act(() => result.current.setShowNewChatModal(true, bound(order)));
  act(() => result.current.setShowNewChatModal(false, undefined, 'dismissed'));
  expect(order).toEqual(['closed:dismissed']);
});

test('the verdict is delivered once: a refusal after the first send was admitted changes nothing', () => {
  const order: string[] = [];
  const intent = bound(order);
  const { result } = mount();
  act(() => result.current.setShowNewChatModal(true, intent));
  const taken = result.current.takeNewChatBoundStart();
  act(() => result.current.setShowNewChatModal(false, undefined, 'started'));
  taken?.('verified');
  intent.onBoundStart?.('refused');
  expect(order).toEqual(['closed:started', 'bound:verified']);
});

test('an ordinary draft hears whether its own first message is in, once the dock took it', () => {
  const { result } = mount();
  act(() => result.current.setShowNewChatModal(true));
  const report = vi.fn();
  result.current.onDraftFirstSend(report);
  const taken = result.current.takeNewChatBoundStart();
  act(() => result.current.setShowNewChatModal(false, undefined, 'started'));
  expect(report).not.toHaveBeenCalled();
  taken?.('verified');
  expect(report).toHaveBeenCalledExactlyOnceWith('verified');
});
