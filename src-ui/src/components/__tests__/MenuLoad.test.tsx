// @vitest-environment jsdom
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ActionRow } from '../ActionRow';
import { InboxRow } from '../chat-dock/ChatDockInboxRows';
import * as loader from '../menu-loader';
import * as realPanels from '../RowMenuCommands';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function coldStart() {
  let resolve!: (panels: typeof realPanels) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<typeof realPanels>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  vi.spyOn(loader, 'loadedMenus').mockReturnValue(undefined);
  vi.spyOn(loader, 'warmMenus').mockImplementation(() => {});
  const load = vi.spyOn(loader, 'loadMenus').mockReturnValue(promise);
  return { resolve, reject, load };
}

function rightClick() {
  const target = screen.getByText('Harbor notes');
  const press = createEvent.contextMenu(target, {
    button: 2,
    clientX: 104,
    clientY: 92,
  });
  fireEvent(target, press);
  expect(press.defaultPrevented).toBe(true);
}

function expectPendingMenu() {
  const menu = screen.getByRole('menu', { name: 'Actions' });
  const status = within(menu).getByRole('status', { name: 'Loading actions' });
  expect(status.getAttribute('aria-busy')).toBe('true');
  expect(screen.queryByRole('menuitem')).toBeNull();
}

function Row({ select, hold }: { select: () => void; hold?: () => void }) {
  return (
    <InboxRow
      item={{
        id: 'harbor',
        kind: 'chat',
        kindLabel: 'Direct chat',
        title: 'Harbor notes',
        projectLabel: 'Sketchbook',
        agentLabel: 'Editor',
        modelLabel: 'Default',
        updatedAt: 1000,
        lifecycleLabel: 'Recent',
      }}
      isCurrent={false}
      isSnoozed={false}
      now={2000}
      chrome={hold ? 'touch' : 'hover'}
      hoverCard={false}
      onHoldRow={hold}
      onActivate={select}
      done={{ done: false, onSelect: vi.fn() }}
    />
  );
}

test('the first right-click claims the gesture immediately and keeps its point on a slow connection', async () => {
  const request = coldStart();
  const select = vi.fn();
  render(<Row select={select} />);
  rightClick();
  expectPendingMenu();
  await act(async () => request.resolve(realPanels));
  const menu = screen.getByRole('menu', { name: 'Actions for Harbor notes' });
  expect(menu.style.left).toBe('104px');
  expect(menu.style.top).toBe('92px');
  const open = screen.getByRole('menuitem', { name: 'Open chat' });
  expect(document.activeElement).toBe(open);
  expect(select).not.toHaveBeenCalled();
  fireEvent.click(open);
  expect(select).toHaveBeenCalledTimes(1);
});

test('Escape during a slow load prevents the late menu from opening', async () => {
  const request = coldStart();
  const select = vi.fn();
  render(<Row select={select} />);
  rightClick();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  await act(async () => request.resolve(realPanels));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(select).not.toHaveBeenCalled();
});

test('a failed load offers Retry at the same row without executing the command', async () => {
  const request = coldStart();
  const select = vi.fn();
  render(<Row select={select} />);
  rightClick();
  await act(async () => request.reject(new Error('Offline')));
  const retry = screen.getByRole('menuitem', { name: /load actions.*Retry/ });
  expect(screen.getByRole('menu').style.left).toBe('104px');
  request.load.mockResolvedValue(realPanels);
  await act(async () => {
    fireEvent.click(retry);
  });
  expect(request.load).toHaveBeenCalledTimes(2);
  const open = screen.getByRole('menuitem', { name: 'Open chat' });
  expect(document.activeElement).toBe(open);
  expect(screen.getByRole('menu').style.top).toBe('92px');
  expect(select).not.toHaveBeenCalled();
  fireEvent.keyDown(open, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(select).not.toHaveBeenCalled();
});

test('the first Shift+F10 opens under the focused row and returns focus on Escape', async () => {
  const request = coldStart();
  const select = vi.fn();
  render(<Row select={select} />);
  const row = screen.getByRole('button', { name: /^Harbor notes/ });
  row.focus();
  vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(52, 76, 240, 48),
  );
  expect(fireEvent.keyDown(row, { key: 'F10', shiftKey: true })).toBe(false);
  await act(async () => request.resolve(realPanels));
  const menu = screen.getByRole('menu');
  expect(menu.style.left).toBe('52px');
  expect(menu.style.top).toBe('124px');
  fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Open chat' }), {
    key: 'Escape',
  });
  expect(document.activeElement).toBe(row);
  expect(select).not.toHaveBeenCalled();
});

test('moving a mouse over a row preloads commands without opening anything', () => {
  coldStart();
  render(<Row select={vi.fn()} />);
  fireEvent.pointerMove(screen.getByText('Harbor notes'), {
    pointerType: 'mouse',
  });
  expect(loader.warmMenus).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('menu')).toBeNull();
});

test('the ordinary More button opens immediately without the right-click module', () => {
  const request = coldStart();
  render(<Row select={vi.fn()} />);
  fireEvent.click(
    screen.getByRole('button', { name: 'Actions for Harbor notes' }),
  );
  expect(screen.getByRole('menuitem', { name: 'Mark done' })).toBeTruthy();
  expect(request.load).not.toHaveBeenCalled();
});

test('a touch hold still selects the row without loading desktop commands', () => {
  vi.useFakeTimers();
  const request = coldStart();
  const hold = vi.fn();
  const select = vi.fn();
  render(<Row select={select} hold={hold} />);
  const row = screen.getByRole('button', { name: /^Harbor notes/ });
  fireEvent.pointerDown(row, {
    pointerType: 'touch',
    button: 0,
    isPrimary: true,
  });
  act(() => {
    vi.advanceTimersByTime(500);
  });
  // Complete the hold. Its document guard must swallow the click on lift
  // and leave the next gesture alone, even if the row later unmounts.
  fireEvent.pointerUp(row, { pointerType: 'touch', isPrimary: true });
  expect(fireEvent.click(row)).toBe(false);
  expect(hold).toHaveBeenCalledTimes(1);
  expect(select).not.toHaveBeenCalled();
  expect(request.load).not.toHaveBeenCalled();
  expect(loader.warmMenus).not.toHaveBeenCalled();
  expect(screen.queryByRole('menu')).toBeNull();
});

function MarkedRow({ select }: { select: () => void }) {
  return (
    <div data-row-menu="">
      <span>Harbor notes</span>
      <ActionRow
        primary={
          <button type="button" onClick={select}>
            Read notes
          </button>
        }
        overflow={[{ key: 'copy', label: 'Copy', onSelect: select }]}
        overflowLabel="More notes actions"
      />
    </div>
  );
}

test('a cold row scan opens at the original point with the visible action first', async () => {
  const request = coldStart();
  const select = vi.fn();
  render(<MarkedRow select={select} />);
  rightClick();
  expectPendingMenu();
  await act(async () => request.resolve(realPanels));
  const menu = screen.getByRole('menu', { name: 'More notes actions' });
  expect([menu.style.left, menu.style.top]).toEqual(['104px', '92px']);
  const read = screen.getByRole('menuitem', { name: 'Read notes' });
  expect(document.activeElement).toBe(read);
  expect(select).not.toHaveBeenCalled();
  fireEvent.click(read);
  expect(select).toHaveBeenCalledTimes(1);
});

test('Escape abandons a pending row scan and More opens without it', async () => {
  const request = coldStart();
  const select = vi.fn();
  render(<MarkedRow select={select} />);
  rightClick();
  expectPendingMenu();
  fireEvent.keyDown(document, { key: 'Escape' });
  const more = screen.getByRole('button', { name: 'More notes actions' });
  expect(document.activeElement).toBe(more);
  fireEvent.click(more);
  expect(screen.getByRole('menuitem', { name: 'Copy' })).toBeTruthy();
  await act(async () => request.resolve(realPanels));
  expect(screen.getAllByRole('menuitem')).toHaveLength(1);
  expect(select).not.toHaveBeenCalled();
});
