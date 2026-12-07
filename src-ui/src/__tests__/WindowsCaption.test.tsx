/** @vitest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  KeyboardShortcutsProvider,
  useShortcutRegistry,
} from '../contexts/KeyboardShortcutsContext';
import { DesktopWindowShortcuts } from '../platform/native/DesktopWindowShortcuts';
import { WindowsDesktopCaption } from '../platform/native/WindowsCaption';

const host = vi.hoisted(() => ({
  profile: { target: 'windows', isDesktop: true, isTauri: true },
  maximized: false,
  fullscreen: false,
  resize: () => {},
  scaleChanged: (_event: { payload: { scaleFactor: number } }) => {},
  onHitTarget: (_event: { payload: string }) => {},
  invoke: vi.fn(async () => undefined),
  reserve: vi.fn(),
  minimize: vi.fn(async () => undefined),
  toggleMaximize: vi.fn(async () => undefined),
  close: vi.fn(async () => undefined),
}));

vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => host.profile,
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke }));
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({
    listen: async (_event: string, callback: typeof host.onHitTarget) => {
      host.onHitTarget = callback;
      return () => {};
    },
  }),
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => host.maximized,
    isFullscreen: async () => host.fullscreen,
    onResized: async (callback: () => void) => {
      host.resize = callback;
      return () => {};
    },
    onScaleChanged: async (callback: typeof host.scaleChanged) => {
      host.scaleChanged = callback;
      return () => {};
    },
    minimize: host.minimize,
    toggleMaximize: host.toggleMaximize,
    close: host.close,
  }),
}));

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  host.profile = { target: 'windows', isDesktop: true, isTauri: true };
  host.maximized = false;
  host.fullscreen = false;
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test.each([
  ['web', false, false],
  ['macos', true, true],
  ['linux', true, true],
  ['android', false, true],
])(
  'does not show desktop caption buttons on %s',
  (target, isDesktop, isTauri) => {
    host.profile = { target, isDesktop, isTauri };
    render(<WindowsDesktopCaption />);
    expect(screen.queryByRole('button', { name: 'Minimize' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Maximize' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  },
);

test('uses native actions and swaps the glyph after a maximize or restore resize', async () => {
  render(<WindowsDesktopCaption />);
  await waitFor(() =>
    expect(host.invoke).toHaveBeenCalledWith(
      'station_windows_maximize_hit_target',
      expect.anything(),
    ),
  );
  const maximize = screen.getByRole('button', { name: 'Maximize' });
  const originalGlyph = maximize.querySelector('path')?.getAttribute('d');
  expect(originalGlyph).toBeTruthy();
  fireEvent.click(maximize);
  expect(host.toggleMaximize).toHaveBeenCalledOnce();

  host.maximized = true;
  await act(() => host.resize());
  const restore = screen.getByRole('button', { name: 'Restore' });
  const restoreGlyph = restore.querySelector('path')?.getAttribute('d');
  expect(restoreGlyph).toBeTruthy();
  expect(restoreGlyph).not.toBe(originalGlyph);
  fireEvent.click(restore);
  expect(host.toggleMaximize).toHaveBeenCalledTimes(2);

  fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(host.minimize).toHaveBeenCalledOnce();
  expect(host.close).toHaveBeenCalledOnce();
});

test('the native maximize hit target toggles the window on activation', async () => {
  render(<WindowsDesktopCaption />);
  await waitFor(() =>
    expect(host.invoke).toHaveBeenCalledWith(
      'station_windows_maximize_hit_target',
      expect.objectContaining({ bounds: expect.anything() }),
    ),
  );
  act(() => host.onHitTarget({ payload: 'hover' }));
  act(() => host.onHitTarget({ payload: 'pressed' }));
  expect(host.toggleMaximize).not.toHaveBeenCalled();
  act(() => host.onHitTarget({ payload: 'activate' }));
  expect(host.toggleMaximize).toHaveBeenCalledOnce();
});

test('publishes physical maximize bounds when the native scale changes without DOM resize', async () => {
  render(<WindowsDesktopCaption />);
  await waitFor(() =>
    expect(host.invoke).toHaveBeenCalledWith(
      'station_windows_maximize_hit_target',
      expect.objectContaining({ bounds: expect.anything() }),
    ),
  );
  vi.spyOn(
    screen.getByRole('button', { name: 'Maximize' }),
    'getBoundingClientRect',
  ).mockReturnValue(new DOMRect(-92, 0, 46, 38));
  await act(() => host.scaleChanged({ payload: { scaleFactor: 1.5 } }));
  expect(host.invoke).toHaveBeenLastCalledWith(
    'station_windows_maximize_hit_target',
    {
      bounds: { right: 69, top: 0, width: 69, height: 57 },
    },
  );
});

test('removes the buttons and native hit target when the window goes fullscreen', async () => {
  render(<WindowsDesktopCaption />);
  await waitFor(() =>
    expect(host.invoke).toHaveBeenCalledWith(
      'station_windows_maximize_hit_target',
      expect.objectContaining({ bounds: expect.anything() }),
    ),
  );
  host.fullscreen = true;
  await act(() => host.resize());
  expect(
    screen.queryByRole('button', { name: /minimize|maximize|close/i }),
  ).toBeNull();
  expect(host.invoke).toHaveBeenLastCalledWith(
    'station_windows_maximize_hit_target',
    { bounds: null },
  );

  host.fullscreen = false;
  await act(() => host.resize());
  expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
});

test.each(['windows', 'linux'])(
  'Ctrl+Q in a focused text field requests native quit on %s',
  async (target) => {
    host.profile = { target, isDesktop: true, isTauri: true };
    render(
      <KeyboardShortcutsProvider>
        <DesktopWindowShortcuts />
        <input aria-label="Draft" />
      </KeyboardShortcutsProvider>,
    );
    const input = screen.getByRole('textbox', { name: 'Draft' });
    input.focus();
    fireEvent.keyDown(input, { ctrlKey: true, key: 'q' });
    await waitFor(() =>
      expect(host.invoke).toHaveBeenCalledWith('station_desktop_quit'),
    );
    fireEvent.keyDown(input, { ctrlKey: true, key: 'q', repeat: true });
    expect(host.invoke).toHaveBeenCalledOnce();
  },
);

function QuitReservationProbe() {
  const { findReservedConflict } = useShortcutRegistry();
  return (
    <button
      type="button"
      onClick={() => {
        const result = findReservedConflict({ key: 'q', modifiers: ['ctrl'] });
        if (result) host.reserve(result.id);
      }}
    >
      Check Ctrl+Q reservation
    </button>
  );
}

test.each([
  ['windows', true, true, true],
  ['linux', true, true, true],
  ['macos', true, true, false],
  ['web', false, false, false],
])(
  'reserves Ctrl+Q only where the native Quit shortcut is registered on %s',
  (target, isDesktop, isTauri, reserved) => {
    host.profile = { target, isDesktop, isTauri };
    render(
      <KeyboardShortcutsProvider>
        <DesktopWindowShortcuts />
        <QuitReservationProbe />
      </KeyboardShortcutsProvider>,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Check Ctrl+Q reservation' }),
    );
    if (reserved) expect(host.reserve).toHaveBeenCalledWith('app.quit');
    else expect(host.reserve).not.toHaveBeenCalled();
  },
);
