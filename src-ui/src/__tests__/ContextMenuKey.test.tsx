/** @vitest-environment jsdom */

/** The menu key and Shift+F10 on macOS, which raises no `contextmenu`. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ContextMenuKey } from '../components/ContextMenuKey';

const platform = Object.getOwnPropertyDescriptor(navigator, 'platform');
afterEach(() => {
  cleanup();
  if (platform) Object.defineProperty(navigator, 'platform', platform);
  else Reflect.deleteProperty(navigator, 'platform');
});

function mount(on: string) {
  Object.defineProperty(navigator, 'platform', {
    configurable: true,
    value: on,
  });
  const onContextMenu = vi.fn();
  render(
    <>
      <ContextMenuKey />
      <button type="button" onContextMenu={onContextMenu}>
        Row
      </button>
      <button
        type="button"
        onContextMenu={onContextMenu}
        onKeyDown={(event) => event.preventDefault()}
      >
        Handled
      </button>
      <textarea aria-label="Message" onContextMenu={onContextMenu} />
    </>,
  );
  return onContextMenu;
}
const press = (name: string, init: KeyboardEventInit) =>
  fireEvent.keyDown(screen.getByRole('button', { name }), init);

test.each([
  ['the menu key', { key: 'ContextMenu' }],
  ['Shift+F10', { key: 'F10', shiftKey: true }],
])('%s asks the focused item for its menu, once', (_name, init) => {
  const onContextMenu = mount('MacIntel');
  press('Row', init);
  expect(onContextMenu).toHaveBeenCalledTimes(1);
});

test('F10 alone, a field, and a control that took the key ask for nothing', () => {
  const onContextMenu = mount('MacIntel');
  press('Row', { key: 'F10' });
  press('Handled', { key: 'ContextMenu' });
  fireEvent.keyDown(screen.getByRole('textbox'), {
    key: 'F10',
    shiftKey: true,
  });
  expect(onContextMenu).not.toHaveBeenCalled();
});

test('Windows and Linux raise their own, so nothing is added', () => {
  const onContextMenu = mount('Win32');
  press('Row', { key: 'ContextMenu' });
  expect(onContextMenu).not.toHaveBeenCalled();
});
