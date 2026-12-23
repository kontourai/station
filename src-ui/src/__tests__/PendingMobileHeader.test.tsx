/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { PendingMobileHeader } from '../components/chat-dock/PendingMobileHeader';

const agent = { name: 'Claude Code', slug: 'claude' };
const open = { state: 'open' as const, onExpand: vi.fn(), onCollapse: vi.fn() };

test('names the chat and goes back before the bar has loaded', () => {
  const back = vi.fn();
  render(
    <PendingMobileHeader
      sessionTitle="Harbour tides"
      identityLine="Claude Code · Sonnet 5.6"
      agentIdentity={agent}
      dockToggle={open}
      onToggleInbox={back}
    />,
  );
  expect(screen.getByText('Harbour tides')).toBeTruthy();
  expect(screen.getByText('Claude Code · Sonnet 5.6')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Chats' }));
  expect(back).toHaveBeenCalledOnce();
});

test('the Chats list has no way back to offer, and an empty collapsed bar claims nothing', () => {
  const { rerender, container } = render(
    <PendingMobileHeader inboxActive sessionTitle="Harbour tides" />,
  );
  expect(screen.getByText('Chats')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
  rerender(
    <PendingMobileHeader
      hasConversation={false}
      sessionTitle="Chat"
      dockToggle={{ ...open, state: 'collapsed' }}
    />,
  );
  expect(container.textContent).toBe('');
});

test('keeps room for the controls the bar will bring', () => {
  const room = (props: Partial<Parameters<typeof PendingMobileHeader>[0]>) => {
    const { container, unmount } = render(
      <PendingMobileHeader sessionTitle="Harbour tides" {...props} />,
    );
    const { width } = (
      container.firstElementChild!.lastElementChild as HTMLElement
    ).style;
    unmount();
    return width;
  };
  const extentToggle = { maximized: false, onToggle: vi.fn() };
  const three = 'calc(3 * var(--touch-target-min))';
  const two = 'calc(2 * var(--touch-target-min))';
  expect(room({ dockToggle: open, extentToggle })).toBe(three);
  expect(room({ dockToggle: open })).toBe(two);
  // The New chat composer is already open, so the bar does not offer it.
  expect(room({ dockToggle: open, extentToggle, draftOpen: true })).toBe(two);
});
