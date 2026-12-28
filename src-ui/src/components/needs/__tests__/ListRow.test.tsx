/** @vitest-environment jsdom */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from '../../../app-shell/chat-workspace-preview';
import type { ContextMenuGestureHandlers } from '../../../hooks/useContextMenuGesture';
import type { AnchoredMenuAction } from '../../AnchoredMenuActions';
import { ListRow } from '../ListRow';

const device = vi.hoisted(() => ({ mobile: true, gestures: true }));
vi.mock('../../../hooks/useIsMobile', () => ({
  useIsMobile: () => device.mobile,
}));
vi.mock('../../../hooks/useSheetGesturesPreview', () => ({
  useSheetGesturesPreview: () => device.gestures,
}));

const gesture = {} as ContextMenuGestureHandlers;
const done = vi.fn();
const snooze = vi.fn();
const items: AnchoredMenuAction[] = [
  { id: 'dismiss', label: 'Mark done', onSelect: done },
  { id: 'snooze-1h', label: 'In 1 hour', onSelect: vi.fn() },
];

function row(name: string, menuItems: readonly AnchoredMenuAction[] = items) {
  return (
    <ListRow
      key={name}
      className="finished-row"
      menuItems={menuItems}
      onSnoozeMenu={snooze}
      gesture={gesture}
    >
      <button type="button" className="finished-row__open">
        {name}
      </button>
    </ListRow>
  );
}

function swipe(target: HTMLElement, by: number) {
  const at = { pointerId: 1, isPrimary: true, button: 0, pointerType: 'touch' };
  fireEvent.pointerDown(target, { ...at, clientX: 300, clientY: 20 });
  fireEvent.pointerMove(target, { ...at, clientX: 300 + by, clientY: 21 });
  fireEvent.pointerUp(target, { ...at, clientX: 300 + by, clientY: 21 });
}

beforeEach(() => {
  device.mobile = true;
  device.gestures = true;
  vi.clearAllMocks();
});
afterEach(cleanup);

test('a swipe uncovers Snooze and Mark done, and each does what the menu does', () => {
  render(<ul>{row('Group the settings page')}</ul>);
  expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();
  swipe(screen.getByRole('button', { name: 'Group the settings page' }), -80);
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  expect(done).toHaveBeenCalledOnce();

  swipe(screen.getByRole('button', { name: 'Group the settings page' }), -80);
  fireEvent.click(screen.getByRole('button', { name: 'Snooze' }));
  expect(snooze).toHaveBeenCalledOnce();
});

test('with the Chat workspace preview on, a row swipes as the chat rows do', () => {
  device.gestures = false;
  const list = (enabled: boolean) => (
    <ChatWorkspacePreviewContext.Provider
      value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled }}
    >
      <ul>{row('Group the settings page')}</ul>
    </ChatWorkspacePreviewContext.Provider>
  );
  const { rerender } = render(list(false));
  swipe(screen.getByRole('button', { name: 'Group the settings page' }), -80);
  expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();

  rerender(list(true));
  swipe(screen.getByRole('button', { name: 'Group the settings page' }), -80);
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  expect(done).toHaveBeenCalledOnce();
});

test('a short or upward movement uncovers nothing', () => {
  render(<ul>{row('Group the settings page')}</ul>);
  swipe(screen.getByRole('button', { name: 'Group the settings page' }), -20);
  expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();
});

test.each([
  ['on a computer', { mobile: false, gestures: true }, items],
  ['with swipes turned off', { mobile: true, gestures: false }, items],
  ['with nothing to uncover', { mobile: true, gestures: true }, []],
] as const)('a row %s does not swipe', (_, setting, menuItems) => {
  Object.assign(device, setting);
  const { container } = render(<ul>{row('Weekly draft', menuItems)}</ul>);
  expect(container.querySelector('.swipe-row')).toBeNull();
});

test('the next row takes the keyboard when the one it was on leaves', async () => {
  device.mobile = false;
  const { rerender } = render(<ul>{[row('first'), row('second')]}</ul>);
  screen.getByRole('button', { name: 'first' }).focus();
  rerender(<ul>{[row('second')]}</ul>);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'second' }),
    ),
  );
});
