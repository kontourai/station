/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { dockChromeActions } from '../components/chat-dock/dockChromeActions';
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

test('shows the project without offering a dialog that would close when the bar loads', () => {
  render(
    <PendingMobileHeader
      sessionTitle="Harbour tides"
      scope={{ project: 'Coast' }}
      dockToggle={open}
    />,
  );
  expect(screen.getByText('Coast')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Chats' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Chat scope/ })).toBeNull();
});

test('names where a chat runs with the label the full bar uses', () => {
  const { rerender } = render(
    <PendingMobileHeader
      sessionTitle="Harbour tides"
      stationName="Receiver"
      agentIdentity={agent}
      dockToggle={open}
    />,
  );
  // Its icon takes room: without it the name would move when the bar arrives.
  const station = screen.getByTitle('Station: Receiver');
  expect(station.querySelector('svg')).not.toBeNull();
  expect(station.parentElement?.textContent).toBe(
    'Station: Receiver · Claude Code',
  );
  rerender(
    <PendingMobileHeader
      sessionTitle="Harbour tides"
      taskStation="Receiver"
      agentIdentity={agent}
      dockToggle={{ ...open, state: 'collapsed' }}
    />,
  );
  expect(
    screen.getByTitle('Delegated task on Receiver').parentElement?.textContent,
  ).not.toContain('Claude Code');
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
  for (const collapsed of [false, true])
    for (const extentToggle of [
      null,
      { maximized: false, onToggle: vi.fn() },
      { maximized: true, onToggle: vi.fn() },
    ])
      for (const showing of ['inbox', 'start', 'chat', 'none'] as const) {
        // A collapsed bar without a chat draws nothing but its own label.
        if (collapsed && (showing === 'inbox' || showing === 'none')) continue;
        const { order } = dockChromeActions({
          dock: collapsed ? 'collapsed' : 'open',
          showing,
          maximized: Boolean(extentToggle?.maximized),
          canMaximize: Boolean(extentToggle),
          phone: true,
          menuHasRows: true,
        });
        expect(
          room({
            dockToggle: { ...open, state: collapsed ? 'collapsed' : 'open' },
            extentToggle,
            inboxActive: showing === 'inbox',
            draftOpen: showing === 'start',
            hasConversation: showing !== 'none',
          }),
          JSON.stringify({ collapsed, showing, extentToggle }),
        ).toBe(`calc(${order.length} * var(--touch-target-min))`);
      }
});
