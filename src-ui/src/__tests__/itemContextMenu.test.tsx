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
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { loadMenus } from '../components/menu-loader';

beforeAll(async () => {
  await loadMenus();
});

import {
  ActionOverflowMenu,
  type OverflowMenuHandle,
} from '../components/ActionOverflowMenu';
import { ActionRow } from '../components/ActionRow';
import { type ContextMenuAction } from '../components/ContextMenu';
import { useItemContextMenu } from '../components/ItemContextMenu';
import { useContextMenuGesture } from '../hooks/useContextMenuGesture';
import { selectTextAt } from './selection-stub';

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
});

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

/** A row drawn in a list's own loop: marked, with no hook of its own. */
function MarkedRow({
  rows = ['Pin'],
  children,
}: {
  rows?: string[];
  children?: React.ReactNode;
}) {
  return (
    <div data-row-menu="">
      {children}
      <p>Tide tables</p>
      <a href="/elsewhere">Elsewhere</a>
      <input aria-label="Name" />
      <ActionRow
        primary={<button type="button">Open</button>}
        overflow={rows.map((label) => ({ key: label, label, onSelect: pin }))}
        overflowLabel="Row actions"
      />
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

  // The link that opens the item is the item; any other link is itself.
  test('a link inside the item, but not the item’s own link', () => {
    render(
      <OverflowItem name="Row">
        <a href="/elsewhere">Elsewhere</a>
        <a href="/row" data-item-link="">
          Open row
        </a>
      </OverflowItem>,
    );
    expect(rightClick(screen.getByRole('link', { name: 'Elsewhere' }))).toBe(
      false,
    );
    expect(screen.queryByRole('menu')).toBeNull();
    expect(rightClick(screen.getByRole('link', { name: 'Open row' }))).toBe(
      true,
    );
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

  test('Escape only closes the menu and never selects the focused command', () => {
    const action = vi.fn();
    const parentKey = vi.fn();
    render(
      <dialog open onKeyDown={parentKey}>
        <ButtonsItem
          actions={[{ key: 'run', label: 'Run', onSelect: action }]}
        />
      </dialog>,
    );
    const card = screen.getByRole('button', { name: 'Card' });
    rightClick(card);
    const run = screen.getByRole('menuitem', { name: 'Run' });
    expect(document.activeElement).toBe(run);
    fireEvent.keyDown(run, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(card);
    expect(parentKey).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
  });

  test('with none, the platform keeps its menu', () => {
    render(<ButtonsItem actions={[]} />);
    expect(rightClick(screen.getByTestId('card'))).toBe(false);
  });
});

describe('a row marked for its ⋯', () => {
  test('opens that menu at the pointer, and by the menu key at the ⋯', () => {
    render(<MarkedRow />);
    expect(rightClick(screen.getByText('Tide tables'))).toBe(true);
    const menu = screen.getByRole('menu', { name: 'Row actions' });
    expect([menu.style.left, menu.style.top]).toEqual(['40px', '50px']);
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((row) => row.textContent),
    ).toEqual(['Open', 'Pin']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pin' }));
    expect(pin).toHaveBeenCalled();
    const open = screen.getByRole('button', { name: 'Open' });
    expect(rightClick(open, { button: 0, clientX: 0, clientY: 0 })).toBe(true);
    expect(screen.getByRole('menu').style.left).not.toBe('40px');
  });

  test('leaves links, fields, Shift, selected text and a finger to the platform', () => {
    render(<MarkedRow />);
    const text = screen.getByText('Tide tables');
    expect(rightClick(screen.getByRole('link'))).toBe(false);
    expect(rightClick(screen.getByRole('textbox'))).toBe(false);
    expect(rightClick(text, { shiftKey: true })).toBe(false);
    const finger = createEvent.contextMenu(text, { clientX: 40, clientY: 50 });
    Object.defineProperty(finger, 'pointerType', { value: 'touch' });
    fireEvent(text, finger);
    expect(finger.defaultPrevented).toBe(false);
    selectTextAt(text, { left: 0, top: 0, right: 99, bottom: 99 });
    expect(rightClick(text)).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('only the secondary button on a pen opens the desktop menu', () => {
    render(<MarkedRow />);
    const text = screen.getByText('Tide tables');
    for (const button of [0, 2]) {
      const pen = createEvent.contextMenu(text, { button });
      Object.defineProperty(pen, 'pointerType', { value: 'pen' });
      fireEvent(text, pen);
      expect(pen.defaultPrevented).toBe(button === 2);
    }
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  test('stays where it was opened when its rows change', () => {
    const { rerender } = render(<MarkedRow />);
    rightClick(screen.getByText('Tide tables'));
    rerender(<MarkedRow rows={['Pin', 'Copy']} />);
    const menu = screen.getByRole('menu');
    expect([menu.style.left, menu.style.top]).toEqual(['40px', '50px']);
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(3);
  });

  test('starts with the row’s own buttons and ends with what removes it', () => {
    const preview = vi.fn();
    const remove = vi.fn();
    render(
      <div data-row-menu="">
        <p>tide-tables.md</p>
        <ActionRow
          secondary={
            <button type="button" data-danger="" onClick={remove}>
              Remove
            </button>
          }
          primary={
            <button type="button" aria-label="Preview file" onClick={preview}>
              Preview
            </button>
          }
          overflow={[{ key: 'copy', label: 'Copy', onSelect: pin }]}
          overflowLabel="More actions"
        />
      </div>,
    );
    const listed = () =>
      screen.getAllByRole('menuitem').map((row) => row.textContent);
    rightClick(screen.getByText('tide-tables.md'));
    expect(listed()).toEqual(['Preview', 'Copy', 'Remove']);
    expect(document.querySelectorAll('[role=menu] hr')).toHaveLength(1);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Preview' }));
    expect(preview).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
    // The ⋯ itself keeps to what is folded behind it.
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(listed()).toEqual(['Copy']);
  });

  test('a disabled button keeps its explanation and pressing it leaves the menu open', () => {
    const start = vi.fn();
    render(
      <div data-row-menu="">
        <p id="blocked">A run is already active</p>
        <ActionRow
          primary={
            <button
              type="button"
              aria-disabled="true"
              aria-describedby="blocked"
              data-disabled-reason="A run is already active"
              onClick={start}
            >
              Start
            </button>
          }
          overflow={[{ key: 'edit', label: 'Edit', onSelect: pin }]}
          overflowLabel="More"
        />
      </div>,
    );
    rightClick(screen.getByText('A run is already active'));
    const item = screen.getByRole('menuitem', {
      name: 'Start',
      description: 'A run is already active',
    });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(item);
    expect(start).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  test('a disabled control does not repeat its label, tooltip or row description', () => {
    render(
      <div data-row-menu="">
        <p id="description">Morning digest</p>
        <ActionRow
          primary={
            <button
              type="button"
              disabled
              title="run-123"
              aria-describedby="description"
              data-disabled-reason="Start"
            >
              Start
            </button>
          }
          overflow={[{ key: 'edit', label: 'Edit', onSelect: pin }]}
          overflowLabel="More"
        />
      </div>,
    );
    rightClick(screen.getByText('Morning digest'));
    expect(
      screen.getByRole('menuitem', { name: 'Start', description: '' })
        .textContent,
    ).toBe('Start');
  });

  test('a switch beside the ⋯ is listed with its state', () => {
    const turn = vi.fn();
    render(
      <div data-row-menu="">
        <p>Morning digest</p>
        <ActionRow
          secondary={
            <label>
              <input type="checkbox" checked onChange={turn} /> Scheduled
            </label>
          }
          overflow={[
            { key: 'remove', label: 'Remove', tone: 'danger', onSelect: pin },
          ]}
          overflowLabel="Routine actions"
        />
      </div>,
    );
    rightClick(screen.getByText('Morning digest'));
    const scheduled = screen.getByRole('menuitemcheckbox', {
      name: 'Scheduled',
    });
    expect(scheduled.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(scheduled);
    expect(turn).toHaveBeenCalledTimes(1);
  });

  // A review thread holds its lead's note, which has a ⋯ of its own.
  test('a marked item inside another answers only for itself', () => {
    render(
      <MarkedRow>
        <div data-row-menu="">
          <p>Lead’s note</p>
          <ActionRow
            overflow={[{ key: 'retry', label: 'Retry', onSelect: pin }]}
            overflowLabel="Note actions"
          />
        </div>
      </MarkedRow>,
    );
    const open = () => screen.getByRole('menu').getAttribute('aria-label');
    rightClick(screen.getByText('Tide tables'));
    expect(open()).toBe('Row actions');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    rightClick(screen.getByText('Lead’s note'));
    expect(open()).toBe('Note actions');
  });

  test('with nothing behind the ⋯, the platform keeps its menu', () => {
    render(<MarkedRow rows={[]} />);
    expect(rightClick(screen.getByText('Tide tables'))).toBe(false);
  });
});
