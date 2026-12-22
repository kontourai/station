/** @vitest-environment jsdom */

/**
 * The two ways an item opens its menu: its own `⋯` through the menu's handle,
 * and the item's visible buttons collected into a `ContextMenu`. Both are
 * driven through the real menu components.
 */
import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  ActionOverflowMenu,
  type OverflowMenuHandle,
} from '../components/ActionOverflowMenu';
import {
  type ContextMenuAction,
  useItemContextMenu,
} from '../components/ContextMenu';
import { useContextMenuGesture } from '../hooks/useContextMenuGesture';

afterEach(cleanup);

const pin = vi.fn();

function OverflowItem({
  name,
  rows = true,
  children,
}: {
  name: string;
  rows?: boolean;
  children?: React.ReactNode;
}) {
  const menu = useRef<OverflowMenuHandle>(null);
  const gesture = useContextMenuGesture({
    enabled: rows,
    onOpen: (_item, point) => menu.current?.open(point) ?? false,
  });
  return (
    <div data-testid={name} {...gesture}>
      <button type="button">{name}</button>
      <input aria-label={`${name} field`} />
      <ActionOverflowMenu
        label={`${name} actions`}
        handleRef={menu}
        actions={rows ? [{ key: 'pin', label: 'Pin', onSelect: pin }] : []}
      />
      {children}
    </div>
  );
}

function ButtonsItem({ actions }: { actions: readonly ContextMenuAction[] }) {
  const { menu, gesture } = useItemContextMenu({
    label: 'Card actions',
    actions,
  });
  return (
    <div data-testid="card" {...gesture}>
      <button type="button">Card</button>
      {menu}
    </div>
  );
}

function rightClick(target: Element, init: MouseEventInit = {}): boolean {
  const event = createEvent.contextMenu(target, {
    button: 2,
    clientX: 40,
    clientY: 50,
    ...init,
  });
  fireEvent(target, event);
  return event.defaultPrevented;
}

describe('an item with a ⋯', () => {
  test('opens that menu at the pointer', () => {
    render(<OverflowItem name="Row" />);
    expect(rightClick(screen.getByTestId('Row'))).toBe(true);
    const menu = screen.getByRole('menu', { name: 'Row actions' });
    expect(menu.style.left).toBe('40px');
    expect(menu.style.top).toBe('50px');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((row) => row.textContent),
    ).toEqual(['Pin']);
  });

  test('its ⋯ still opens it at the ⋯ after a right-click used the pointer', () => {
    render(<OverflowItem name="Row" />);
    rightClick(screen.getByTestId('Row'));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Row actions' }));
    expect(screen.getByRole('menu').style.left).not.toBe('40px');
  });

  test('returns focus to the item’s ⋯, as the ⋯ itself does', () => {
    render(<OverflowItem name="Row" />);
    const row = screen.getByRole('button', { name: 'Row' });
    row.focus();
    rightClick(row);
    expect(document.activeElement?.textContent).toBe('Pin');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Row actions' }),
    );
  });

  // The keyboard's request has no pointer: engines report (0, 0).
  test('the keyboard opens it at the ⋯, not in the corner', () => {
    render(<OverflowItem name="Row" />);
    const dots = screen.getByRole('button', { name: 'Row actions' });
    dots.getBoundingClientRect = () => new DOMRect(300, 100, 30, 30);
    const row = screen.getByRole('button', { name: 'Row' });
    expect(rightClick(row, { button: 0, clientX: 0, clientY: 0 })).toBe(true);
    const { style } = screen.getByRole('menu', { name: 'Row actions' });
    expect([style.top, style.right]).toEqual([
      '136px',
      `${window.innerWidth - 330}px`,
    ]);
  });

  test('a new right press outside closes it; the opening press’s release does not', () => {
    render(<OverflowItem name="Row" />);
    rightClick(screen.getByTestId('Row'));
    const backdrop = screen.getByRole('button', { name: /^Close/ });
    fireEvent.pointerUp(backdrop, { button: 2 });
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.pointerDown(backdrop, { button: 2 });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('scrolling closes a menu opened at the pointer', () => {
    render(<OverflowItem name="Row" />);
    rightClick(screen.getByTestId('Row'));
    fireEvent.wheel(screen.getByRole('button', { name: /^Close/ }));
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('what stays the platform’s', () => {
  test('Shift+right-click, and a field inside the item', () => {
    render(<OverflowItem name="Row" />);
    expect(rightClick(screen.getByTestId('Row'), { shiftKey: true })).toBe(
      false,
    );
    expect(rightClick(screen.getByRole('textbox'))).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('an item with no rows', () => {
    render(<OverflowItem name="Row" rows={false} />);
    const row = screen.getByRole('button', { name: 'Row' });
    expect(rightClick(row)).toBe(false);
  });
});

test('a nested item opens its own menu and not its parent’s', () => {
  render(
    <OverflowItem name="Outer">
      <OverflowItem name="Inner" />
    </OverflowItem>,
  );
  const inner = screen.getByRole('button', { name: 'Inner' });
  rightClick(inner);
  expect(
    screen.getAllByRole('menu').map((menu) => menu.getAttribute('aria-label')),
  ).toEqual(['Inner actions']);
});

describe('an item with only buttons', () => {
  const run = vi.fn();
  test('lists them, names a run, and refuses a disabled one', () => {
    render(
      <ButtonsItem
        actions={[
          { key: 'open', label: 'Open', onSelect: run },
          { key: 'wait', label: 'Start', disabled: true, onSelect: run },
          { key: 'bin', label: 'Delete', tone: 'danger', onSelect: run },
          {
            key: 'later',
            label: 'Tomorrow',
            group: 'Snooze until',
            hint: '9:00',
            onSelect: run,
          },
        ]}
      />,
    );
    rightClick(screen.getByTestId('card'));
    const menu = screen.getByRole('menu', { name: 'Card actions' });
    // Destructive last, wherever it was listed.
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((row) => row.firstChild?.textContent),
    ).toEqual(['Open', 'Start', 'Tomorrow', 'Delete']);
    // The name is drawn once and describes each of its rows.
    const later = within(menu).getByRole('menuitem', { name: /^Tomorrow/ });
    expect(later.getAttribute('aria-describedby')).toBe(
      within(menu).getByText('Snooze until').id,
    );
    expect(
      within(menu)
        .getByRole('menuitem', { name: 'Open' })
        .getAttribute('aria-describedby'),
    ).toBeNull();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Start' }));
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Open' }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('the keyboard opens it under what is focused, and Escape returns there', () => {
    render(
      <ButtonsItem actions={[{ key: 'open', label: 'Open', onSelect: run }]} />,
    );
    const card = screen.getByRole('button', { name: 'Card' });
    card.getBoundingClientRect = () => new DOMRect(60, 100, 200, 30);
    card.focus();
    rightClick(card, { button: 0, clientX: 0, clientY: 0 });
    const { style } = screen.getByRole('menu', { name: 'Card actions' });
    expect([style.left, style.top]).toEqual(['60px', '130px']);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(document.activeElement).toBe(card);
  });

  test('with none, the platform keeps its menu', () => {
    render(<ButtonsItem actions={[]} />);
    expect(rightClick(screen.getByTestId('card'))).toBe(false);
  });
});
