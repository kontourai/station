// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { ActionOverflowMenu } from '../components/ActionOverflowMenu';
import { AnchoredMenuActions } from '../components/AnchoredMenuActions';
import { ContextMenu } from '../components/ContextMenu';
import TurnActionsMenu, {
  UserMessageActionsMenu,
} from '../components/chat/TurnActionsMenu';
import { Dialog } from '../components/Dialog';
import { SessionDetailMoreMenu } from '../components/session-detail/SessionDetailMoreMenu';

afterEach(cleanup);

const noop = () => {};
const fork = { turnId: 'turn-1', agentSlug: 'agent-1' };
const actions = [
  { key: 'first', label: 'First action', onSelect: noop },
  { key: 'last', label: 'Last action', onSelect: noop },
];

test.each([
  {
    name: 'action overflow',
    triggerName: 'More actions — 2 tasks running',
    first: 'First action',
    next: 'Last action',
    backdrop: 'Close more actions',
    count: '2',
    component: (
      <ActionOverflowMenu
        label="More actions"
        actions={actions}
        badgeCount={2}
        badgeLabel="2 tasks running"
      />
    ),
  },
  {
    name: 'row actions',
    triggerName: 'More actions',
    first: 'First action',
    next: 'Last action',
    component: (
      <AnchoredMenuActions
        items={actions.map(({ key, ...item }) => ({ id: key, ...item }))}
      />
    ),
  },
  {
    name: 'session detail',
    triggerName: 'More session actions',
    first: 'First action',
    next: 'Last action',
    backdrop: 'Close more session actions',
    component: <SessionDetailMoreMenu actions={actions} />,
  },
  {
    name: 'answer actions',
    triggerName: 'More answer actions',
    first: 'Regenerate',
    next: 'Fork from here…',
    component: (
      <TurnActionsMenu
        onRegenerate={noop}
        forkSource={fork}
        onForkFromTurn={noop}
      />
    ),
  },
  {
    name: 'message actions',
    triggerName: 'More message actions',
    first: 'Fork from here…',
    next: 'Discard unsent message',
    component: (
      <UserMessageActionsMenu
        forkSource={fork}
        onForkFromTurn={noop}
        onDiscardUnsent={noop}
      />
    ),
  },
])(
  '$name supports keyboard entry, navigation, and focus return',
  async ({ component, triggerName, first, next, backdrop, count }) => {
    const user = userEvent.setup();
    render(
      <>
        {component}
        <button type="button">Outside the menu</button>
      </>,
    );
    const trigger = screen.getByRole('button', { name: triggerName });
    trigger.focus();
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(
      screen.getByRole('menuitem', { name: first }),
    );
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(
      screen.getByRole('menuitem', { name: next }),
    );
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await user.keyboard('{Enter}');
    const outside = screen.getByRole('button', {
      name: backdrop ?? 'Outside the menu',
    });
    await user.click(outside);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(backdrop ? trigger : outside);
    if (count) expect(within(trigger).getByText(count)).toBeTruthy();
  },
);

function Target() {
  const [origin, setOrigin] = useState<HTMLElement | null>(null);
  return (
    <>
      <button
        type="button"
        onContextMenu={(event) => {
          event.preventDefault();
          setOrigin(event.currentTarget);
        }}
      >
        Resource
      </button>
      {origin && (
        <ContextMenu
          at={{ x: 20, y: 20 }}
          origin={origin}
          label="Resource actions"
          actions={actions}
          onClose={() => setOrigin(null)}
        />
      )}
    </>
  );
}

test('point-anchored actions navigate with arrows and return focus on dismissal', async () => {
  const user = userEvent.setup();
  render(<Target />);
  const trigger = screen.getByRole('button', { name: 'Resource' });
  trigger.focus();
  fireEvent.contextMenu(trigger);
  expect(document.activeElement).toBe(
    screen.getByRole('menuitem', { name: 'First action' }),
  );
  await user.keyboard('{ArrowDown}');
  expect(document.activeElement).toBe(
    screen.getByRole('menuitem', { name: 'Last action' }),
  );
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.contextMenu(trigger);
  const backdrop = screen.getByRole('button', { name: 'Close menu' });
  // The press that opened the menu was on the item; only its release lands
  // here. A NEW right press closes the menu, so the next item can open its own.
  fireEvent.pointerUp(backdrop, { button: 2, pointerId: 1 });
  expect(screen.getByRole('menu', { name: 'Resource actions' })).toBeTruthy();
  fireEvent.pointerDown(backdrop, { button: 2, pointerId: 2 });
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.contextMenu(trigger);
  await user.click(screen.getByRole('button', { name: 'Close menu' }));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test('pressing a row action stays inside its pointer-dismiss boundary', async () => {
  const user = userEvent.setup();
  const picked = vi.fn();
  const outsideTray = vi.fn();
  const tray = document.createElement('div');
  document.body.append(tray);
  const documentDismiss = (event: MouseEvent) => {
    if (event.target instanceof Node && !tray.contains(event.target))
      outsideTray();
  };
  document.addEventListener('mousedown', documentDismiss);
  try {
    render(
      <AnchoredMenuActions
        items={[{ id: 'snooze', label: 'Snooze', onSelect: picked }]}
      />,
      { container: tray },
    );
    const trigger = screen.getByRole('button', { name: 'More actions' });
    await user.click(trigger);
    await user.click(screen.getByRole('menuitem', { name: 'Snooze' }));
    expect(picked).toHaveBeenCalledWith(trigger);
    expect(outsideTray).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  } finally {
    document.removeEventListener('mousedown', documentDismiss);
    cleanup();
  }
});

function SessionActions() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <SessionDetailMoreMenu
        actions={[
          {
            key: 'delegate',
            label: 'Delegate subtask',
            onSelect: () => setOpen(true),
          },
        ]}
      />
      {open && (
        <Dialog
          title="Delegate subtask"
          closeLabel="Close delegate subtask"
          onClose={() => setOpen(false)}
        >
          <button type="button" onClick={() => setOpen(false)}>
            Cancel
          </button>
        </Dialog>
      )}
    </>
  );
}

test('closing a dialog opened from a session action returns focus to its menu trigger', async () => {
  const user = userEvent.setup();
  render(<SessionActions />);
  const trigger = screen.getByRole('button', { name: 'More session actions' });
  await user.click(trigger);
  await user.keyboard('{Enter}');
  expect(screen.queryByRole('menu')).toBeNull();
  const dialog = screen.getByRole('dialog', { name: 'Delegate subtask' });
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});
