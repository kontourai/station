/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  KeyboardShortcutsProvider,
  setShortcutContext,
} from '../contexts/KeyboardShortcutsContext';
import { useChatDockKeyboardShortcuts } from '../hooks/useChatDockKeyboardShortcuts';
import { writeShortcutOverrides } from '../settings/shortcutPreferences';

const state = vi.hoisted(() => ({ cancel: vi.fn() }));

vi.mock('../contexts/ActiveChatsContext', () => ({
  useActiveChatActions: () => ({ addEphemeralMessage: vi.fn() }),
}));
vi.mock('../hooks/useActiveChatSessions', () => ({
  useCancelMessage: () => state.cancel,
}));
vi.mock('../hooks/useActiveChatSessionMessaging', () => ({
  describeStopTurnOutcome: () => '',
}));

beforeEach(() => {
  state.cancel.mockClear();
});

afterEach(() => {
  writeShortcutOverrides({});
  setShortcutContext('composerFocused', false);
});

function Dock({
  onCloseCurrent,
  closeTabVisible,
  onNewChat,
}: {
  onCloseCurrent?: () => void;
  closeTabVisible: boolean;
  onNewChat: () => void;
}) {
  useChatDockKeyboardShortcuts({
    sessions: [{ id: 'background-chat' }, { id: 'other-chat' }],
    activeSession: null,
    closeTabVisible,
    onCloseCurrent,
    onNewChat,
    setShowSessionPicker: vi.fn(),
    focusSession: vi.fn(),
  });
  return (
    <>
      <button type="button">Transcript</button>
      <textarea
        aria-label="Composer"
        defaultValue="Draft text"
        onFocus={() => setShortcutContext('composerFocused', true)}
        onBlur={() => setShortcutContext('composerFocused', false)}
      />
    </>
  );
}

function mountShortcuts(onCloseCurrent?: () => void, closeTabVisible = true) {
  const onNewChat = vi.fn();
  const isMac = navigator.platform.toUpperCase().includes('MAC');

  render(
    <KeyboardShortcutsProvider>
      <Dock
        onCloseCurrent={onCloseCurrent}
        closeTabVisible={closeTabVisible}
        onNewChat={onNewChat}
      />
    </KeyboardShortcutsProvider>,
  );
  return {
    onNewChat,
    press: (target: HTMLElement, key: string, type = 'keydown') =>
      fireEvent(
        target,
        new KeyboardEvent(type, {
          key,
          metaKey: isMac,
          ctrlKey: !isMac,
          bubbles: true,
          cancelable: true,
        }),
      ),
  };
}

test('Cut yields in the composer and transcript while Close tab uses the primary W chord', () => {
  const close = vi.fn();
  const { press } = mountShortcuts(close);
  const composer = screen.getByRole<HTMLTextAreaElement>('textbox');
  const transcript = screen.getByRole('button', { name: 'Transcript' });

  composer.focus();
  composer.select();
  expect(press(composer, 'x')).toBe(true);
  expect(close).not.toHaveBeenCalled();

  transcript.focus();
  expect(press(transcript, 'x')).toBe(true);
  expect(close).not.toHaveBeenCalled();

  composer.focus();
  expect(press(composer, 'w')).toBe(false);
  expect(close).toHaveBeenCalledOnce();
});

test('a saved Close tab binding cannot take Cut from the transcript', () => {
  writeShortcutOverrides({ 'dock.closeTab': { key: 'x', modifiers: ['cmd'] } });
  const close = vi.fn();
  const { press } = mountShortcuts(close);
  const transcript = screen.getByRole('button', { name: 'Transcript' });

  transcript.focus();
  expect(press(transcript, 'x')).toBe(true);
  expect(close).not.toHaveBeenCalled();
});

test('the native close request is consumed by the visible reader and leaves background work running', () => {
  const close = vi.fn();
  const { onNewChat, press } = mountShortcuts(close);
  const transcript = screen.getByRole('button', { name: 'Transcript' });

  expect(press(transcript, 'w', 'station:desktop-close-tab')).toBe(false);
  expect(close).toHaveBeenCalledOnce();
  press(transcript, 'c');
  expect(state.cancel).not.toHaveBeenCalled();
  press(transcript, 't');
  expect(onNewChat).toHaveBeenCalledOnce();
});

test.each([
  { case: 'no open chat', visible: true, close: undefined },
  { case: 'a hidden chat', visible: false, close: vi.fn() },
])(
  'the native close request falls through with $case',
  ({ visible, close }) => {
    const { press } = mountShortcuts(close, visible);
    const transcript = screen.getByRole('button', { name: 'Transcript' });

    expect(press(transcript, 'w', 'station:desktop-close-tab')).toBe(true);
    if (close) expect(close).not.toHaveBeenCalled();
  },
);
