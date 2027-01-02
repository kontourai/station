/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from '../../../app-shell/chat-workspace-preview';
import { attentionKindMark } from '../inboxPresentation';
import { NotificationHistoryRow } from '../NotificationHistoryRow';

const device = vi.hoisted(() => ({ gestures: false }));
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => true }));
vi.mock('../../../hooks/useSheetGesturesPreview', () => ({
  useSheetGesturesPreview: () => device.gestures,
}));

const done = vi.fn();
beforeEach(() => {
  device.gestures = false;
  done.mockClear();
});
afterEach(cleanup);

function swipeBellRow(preview: boolean) {
  render(
    <ChatWorkspacePreviewContext.Provider
      value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: preview }}
    >
      <NotificationHistoryRow
        items={[{ id: 'dismiss', label: 'Mark done', onSelect: done }]}
        title="Sign in to Codex"
        label="Failed"
        mark={attentionKindMark({ kind: 'session-failed' })}
        updatedAt="2026-12-24T10:00:00.000Z"
      >
        {null}
      </NotificationHistoryRow>
    </ChatWorkspacePreviewContext.Provider>,
  );
  const title = screen.getByText('Sign in to Codex');
  const at = { pointerId: 1, isPrimary: true, button: 0, pointerType: 'touch' };
  fireEvent.pointerDown(title, { ...at, clientX: 300, clientY: 20 });
  fireEvent.pointerMove(title, { ...at, clientX: 200, clientY: 21 });
  fireEvent.pointerUp(title, { ...at, clientX: 200, clientY: 21 });
}

test.each([
  ['the Chat workspace preview', false, true],
  ['the Swipe actions setting', true, false],
])('a row of the bell swipes with %s on', (_, gestures, preview) => {
  device.gestures = gestures;
  swipeBellRow(preview);
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  expect(done).toHaveBeenCalledOnce();
});

test('a row of the bell does not swipe with both off', () => {
  swipeBellRow(false);
  expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();
});
