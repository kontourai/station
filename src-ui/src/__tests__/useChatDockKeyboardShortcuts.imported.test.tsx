/** @vitest-environment jsdom */
import type { BrowserSessionView } from '@kontourai/station-contracts/workspace-browser-pane';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeEach, expect, test, vi } from 'vitest';
import { findShortcutConflicts } from '../components/shortcuts-cheatsheet-utils';
import {
  formatShortcutChord,
  KeyboardShortcutsProvider,
  setShortcutContext,
  useShortcutRegistry,
} from '../contexts/KeyboardShortcutsContext';
import { useChatDockKeyboardShortcuts } from '../hooks/useChatDockKeyboardShortcuts';
import { useKeyboardShortcut } from '../hooks/useKeyboardShortcut';
import { writeShortcutOverrides } from '../settings/shortcutPreferences';
import { BrowserTabs } from '../workspace-panes/browser-pane/BrowserTabs';
import { browserPaneApi } from '../workspace-panes/browser-pane/browserPaneApi';

const platform = vi.hoisted(() => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'platform');
  Object.defineProperty(navigator, 'platform', {
    value: 'MacIntel',
    configurable: true,
  });
  return original;
});
afterAll(() => {
  if (platform) Object.defineProperty(navigator, 'platform', platform);
  else Reflect.deleteProperty(navigator, 'platform');
});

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
  setShortcutContext('browserFocused', false);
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

let registry: ReturnType<typeof useShortcutRegistry>;
function RegistryProbe() {
  registry = useShortcutRegistry();
  return null;
}

function OtherShortcut({ handler }: { handler: () => void }) {
  useKeyboardShortcut('example.close', 'w', ['cmd'], 'Example close', handler);
  return null;
}

function mountShortcuts(
  onCloseCurrent?: () => void,
  closeTabVisible = true,
  children?: ReactNode,
) {
  const onNewChat = vi.fn();
  const isMac = navigator.platform.toUpperCase().includes('MAC');

  render(
    <KeyboardShortcutsProvider>
      <RegistryProbe />
      <Dock
        onCloseCurrent={onCloseCurrent}
        closeTabVisible={closeTabVisible}
        onNewChat={onNewChat}
      />
      {children}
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

test.each(['keydown', 'station:desktop-close-tab'])(
  '%s asks before ending the focused Browser tab and closes Chat after focus moves',
  async (eventType) => {
    const closeChat = vi.fn();
    const forwardPageKey = vi.fn();
    const selected: BrowserSessionView = {
      browserSessionId: 'selected',
      projectId: 'project-station',
      projectSlug: 'station',
      principalKey: 'operator',
      reach: 'operator',
      url: 'https://example.com/',
      viewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
      generation: 1,
      state: 'live',
      createdAt: '2026-12-12T00:00:00.000Z',
      updatedAt: '2026-12-12T00:00:00.000Z',
      history: { entries: [], total: 0 },
      activity: { agentDriven: false },
    };
    const requests = vi.fn((_input: URL | RequestInfo, init?: RequestInit) =>
      Promise.resolve(
        Response.json({
          success: true,
          data:
            init?.method === 'DELETE'
              ? { ...selected, state: 'closed' }
              : [selected],
        }),
      ),
    );
    const changeTabs = vi.fn();
    const apiBase = 'https://station.test';
    const client = new QueryClient();
    const { press } = mountShortcuts(
      closeChat,
      true,
      <QueryClientProvider client={client}>
        <BrowserTabs
          apiBase={apiBase}
          api={browserPaneApi(apiBase, requests)}
          projectSlug="station"
          ids={['selected', 'remaining']}
          selected="selected"
          onSelect={vi.fn()}
          onChange={changeTabs}
          browserFocused
          experienceEnabled
        />
        <textarea
          aria-label="Browser page"
          data-live-surface-keyboard=""
          onFocus={() => setShortcutContext('browserFocused', true)}
          onBlur={() => setShortcutContext('browserFocused', false)}
          onKeyDown={(event) => {
            if (event.defaultPrevented) return;
            forwardPageKey(event.key);
            event.preventDefault();
          }}
        />
      </QueryClientProvider>,
    );
    const page = screen.getByRole('textbox', { name: 'Browser page' });
    const transcript = screen.getByRole('button', { name: 'Transcript' });
    act(() => page.focus());

    expect(
      findShortcutConflicts(registry.getAllShortcuts()).find(
        ({ chord }) => chord === 'cmd+w',
      ),
    ).toMatchObject({
      ambiguous: false,
      shortcuts: [{ id: 'dock.closeTab' }, { id: 'browser.closeTab' }],
    });
    const deletedUrls = () =>
      requests.mock.calls
        .filter(([, init]) => init?.method === 'DELETE')
        .map(([url]) => url);
    const requestClose = async () => {
      expect(press(page, 'w', eventType)).toBe(false);
      const dialog = await screen.findByRole('alertdialog', {
        name: 'End this session for everyone?',
      });
      expect(deletedUrls()).toEqual([]);
      expect(changeTabs).not.toHaveBeenCalled();
      return within(dialog);
    };

    const first = await requestClose();
    fireEvent.click(first.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(page));
    const second = await requestClose();
    fireEvent.click(second.getByRole('button', { name: 'End session' }));
    await waitFor(() =>
      expect(changeTabs).toHaveBeenCalledWith(['remaining'], 'remaining'),
    );
    expect(deletedUrls()).toEqual([`${apiBase}/api/browser/sessions/selected`]);
    expect(closeChat).not.toHaveBeenCalled();
    expect(forwardPageKey).not.toHaveBeenCalled();

    act(() => transcript.focus());
    expect(press(transcript, 'w', eventType)).toBe(false);
    expect(closeChat).toHaveBeenCalledOnce();
  },
);

test('native close yields to AppKit with a hidden dock and an unrelated matching action', () => {
  const closeChat = vi.fn();
  const otherAction = vi.fn();
  writeShortcutOverrides({ 'dock.closeTab': { key: 'w', modifiers: ['cmd'] } });
  const { press } = mountShortcuts(
    closeChat,
    false,
    <OtherShortcut handler={otherAction} />,
  );
  expect(registry.getDefaultBinding('dock.closeTab')).toEqual({
    key: 'w',
    modifiers: ['cmd'],
  });
  expect(registry.getDisplay('dock.closeTab')).toBe(
    formatShortcutChord(['cmd'], 'w'),
  );
  expect(
    findShortcutConflicts(registry.getAllShortcuts())
      .find(({ chord }) => chord === 'cmd+w')
      ?.shortcuts.map(({ id }) => id),
  ).toEqual(expect.arrayContaining(['dock.closeTab', 'example.close']));
  const transcript = screen.getByRole('button', { name: 'Transcript' });
  expect(press(transcript, 'w', 'station:desktop-close-tab')).toBe(true);
  expect(closeChat).not.toHaveBeenCalled();
  expect(otherAction).not.toHaveBeenCalled();
  expect(press(transcript, 'w')).toBe(false);
  expect(otherAction).toHaveBeenCalledOnce();
});

test('a hidden dock mounting after visible Chat leaves the tab shortcut available', () => {
  const closeChat = vi.fn();
  const closeHidden = vi.fn();
  const { press } = mountShortcuts(
    closeChat,
    true,
    <Dock
      onCloseCurrent={closeHidden}
      closeTabVisible={false}
      onNewChat={vi.fn()}
    />,
  );
  expect(
    press(screen.getAllByRole('button', { name: 'Transcript' })[0], 'w'),
  ).toBe(false);
  expect(closeChat).toHaveBeenCalledOnce();
  expect(closeHidden).not.toHaveBeenCalled();
});
