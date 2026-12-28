// @vitest-environment jsdom
/**
 * Text that lives on in memory when its field is gone. A reload would lose it
 * without a word, as no field on the page shows it.
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { useChatDockOverlays } from '../components/chat-dock/useChatDockOverlays';
import {
  forgetCommitChoices,
  useCommitChoices,
} from '../components/coding-layout/commit-choices';
import { hasUnsentWork } from '../lib/startup-wait';

vi.mock('../contexts/RegionModelContext', () => ({
  useRegionModelOptional: () => ({
    surfaceIntents: {},
    consumeSurfaceIntent: vi.fn(),
  }),
}));
vi.mock('../contexts/DeviceSettingsContext', () => ({
  useDeviceSettings: () => ({ inboxOpen: false }),
}));

afterEach(() => {
  cleanup();
  forgetCommitChoices();
});

test('the message in a New chat window that was closed', () => {
  const args = {
    isMobile: false,
    composerMenuTriggerRef: createRef<HTMLButtonElement>(),
    setDeviceSetting: vi.fn(),
    setShowNewChatModalState: vi.fn(),
    hasConversationIntent: false,
    onReaderIntent: vi.fn(),
    hostSessionRef: { current: null },
  };
  const { result, unmount } = renderHook(() => useChatDockOverlays(args));
  act(() => result.current.setShowNewChatModal(true));
  act(() => result.current.reportNewChatDraft('Plan the harbor tour'));
  act(() => result.current.setShowNewChatModal(false));
  expect(hasUnsentWork()).toBe(true);
  unmount();
  expect(hasUnsentWork()).toBe(false);
});

test('a commit message whose pane was left', () => {
  const { result, unmount } = renderHook(() =>
    useCommitChoices('http://station.test', {
      projectSlug: 'harbor',
      workingDir: '/harbor',
    }),
  );
  act(() => result.current.setMessage('Show both timetables until January'));
  unmount();
  expect(hasUnsentWork()).toBe(true);
  forgetCommitChoices();
  expect(hasUnsentWork()).toBe(false);
});
