/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

vi.mock('../../../hooks/useKeyboardShortcut', () => ({
  useShortcutDisplay: () => 'Ctrl+O',
  useShortcutDisplayLookup: () => () => 'Ctrl+O',
}));

import { ChatSwitcher } from '../ChatSwitcher';

function renderSwitcher(
  props: Partial<React.ComponentProps<typeof ChatSwitcher>> = {},
) {
  const anchor = document.createElement('button');
  document.body.append(anchor);
  const onClose = vi.fn();
  const onAllChats = vi.fn();
  const view = render(
    <ChatSwitcher
      open
      anchor={anchor}
      onClose={onClose}
      onAllChats={onAllChats}
      {...props}
    >
      <div data-testid="list">Recent chats</div>
    </ChatSwitcher>,
  );
  return { ...view, anchor, onClose, onAllChats };
}

describe('ChatSwitcher', () => {
  test('is a named popover holding the list, with its footer rows after it', () => {
    renderSwitcher({ onRefresh: vi.fn() });
    const popover = screen.getByLabelText('Switch chat');
    expect(popover.contains(screen.getByTestId('list'))).toBe(true);
    expect(screen.getByRole('button', { name: /^All chats…/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Refresh chats' })).toBeTruthy();
  });

  test('renders nothing while closed', () => {
    renderSwitcher({ open: false });
    expect(screen.queryByLabelText('Switch chat')).toBeNull();
  });

  test('All chats… closes the switcher, then opens the full picker', () => {
    const calls: string[] = [];
    const { onClose, onAllChats } = renderSwitcher({
      onClose: () => calls.push('close'),
      onAllChats: () => calls.push('all'),
    });
    fireEvent.click(screen.getByRole('button', { name: /^All chats…/ }));
    expect(calls).toEqual(['close', 'all']);
    expect(onClose).not.toHaveBeenCalled();
    expect(onAllChats).not.toHaveBeenCalled();
  });

  test('Refresh chats is offered only with a list to refresh, and closes first', () => {
    const { unmount } = renderSwitcher();
    expect(screen.queryByRole('button', { name: 'Refresh chats' })).toBeNull();
    unmount();

    const calls: string[] = [];
    renderSwitcher({
      onClose: () => calls.push('close'),
      onRefresh: () => calls.push('refresh'),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh chats' }));
    expect(calls).toEqual(['close', 'refresh']);
  });

  test('Escape closes it, and so does a press outside, but not a press on the title that opened it', () => {
    const { onClose, anchor } = renderSwitcher();

    fireEvent.pointerDown(anchor);
    fireEvent.pointerDown(screen.getByTestId('list'));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(screen.getByLabelText('Switch chat'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
