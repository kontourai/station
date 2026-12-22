/** @vitest-environment jsdom */

/**
 * Right-clicking the chat's name in the wide Chat bar opens the bar's own More
 * menu. A phone's bar has no such gesture.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { NavigationProvider } from '../../../contexts/NavigationContext';
import type { DockShellChrome } from '../../../hooks/useDockShellChrome';

vi.mock('../../../hooks/useKeyboardShortcut', () => ({
  useShortcutDisplay: () => '',
  useShortcutDisplayLookup: () => () => '',
}));

import { ChatWorkspaceHeader } from '../ChatWorkspaceHeader';

afterEach(cleanup);

function mount(isMobile: boolean) {
  const onHeaderDragPointerDown = vi.fn();
  render(
    <NavigationProvider>
      <ChatWorkspaceHeader
        chrome={
          {
            isDockOpen: true,
            isDockMaximized: false,
            canMaximize: false,
            effectiveDockSlotPlacement: 'right',
            onHeaderDragPointerDown,
            onHeaderDragClickCapture: vi.fn(),
          } as unknown as DockShellChrome
        }
        title="Fix the dock"
        isMobile={isMobile}
        fullscreen={!isMobile}
        paletteAnchor={createRef<HTMLDivElement>()}
        actions={[{ key: 'rename', label: 'Rename', onSelect: vi.fn() }]}
      />
    </NavigationProvider>,
  );
  return screen.getByText('Fix the dock');
}

test('the title opens the More menu at the pointer', () => {
  const title = mount(false);
  expect(
    fireEvent.contextMenu(title, { button: 2, clientX: 30, clientY: 20 }),
  ).toBe(false);
  const menu = screen.getByRole('menu', { name: 'More' });
  expect(menu.style.left).toBe('30px');
  expect(screen.getByRole('menuitem', { name: 'Rename' })).toBeTruthy();
});

test('a phone’s title keeps the platform’s own press', () => {
  const title = mount(true);
  vi.useFakeTimers();
  fireEvent.pointerDown(title, { pointerType: 'touch', button: 0 });
  vi.advanceTimersByTime(900);
  vi.useRealTimers();
  expect(
    fireEvent.contextMenu(title, { button: 0, clientX: 30, clientY: 20 }),
  ).toBe(true);
  expect(screen.queryByRole('menu')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
});
