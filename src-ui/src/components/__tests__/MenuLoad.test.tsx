// @vitest-environment jsdom
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ActionOverflowMenu } from '../ActionOverflowMenu';
import { useItemContextMenu } from '../ContextMenu';
import * as realPanels from '../MenuPanels';
import * as loader from '../menu-loader';

afterEach(() => {
  cleanup();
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

function Row({ select }: { select: () => void }) {
  const { gesture, menu } = useItemContextMenu({
    label: 'Chat actions',
    actions: [{ key: 'open', label: 'Open chat', onSelect: select }],
  });
  return (
    <div {...gesture}>
      <button type="button">Harbor notes</button>
      {menu}
    </div>
  );
}

test('the first right-click claims the gesture immediately and keeps its point on a slow connection', async () => {
  const request = coldStart();
  const select = vi.fn();
  render(<Row select={select} />);
  rightClick();
  expect(screen.getByRole('status').textContent).toMatch(/Loading actions/);
  expect(screen.queryByRole('menuitem')).toBeNull();
  await act(async () => request.resolve(realPanels));
  const menu = screen.getByRole('menu', { name: 'Chat actions' });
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
  render(
    <div data-row-menu="">
      <span>Harbor notes</span>
      <ActionOverflowMenu
        label="Chat actions"
        actions={[{ key: 'rename', label: 'Rename', onSelect: select }]}
      />
    </div>,
  );
  rightClick();
  await act(async () => request.reject(new Error('Offline')));
  const retry = screen.getByRole('menuitem', { name: /load actions.*Retry/ });
  expect(screen.getByRole('menu').style.left).toBe('104px');
  request.load.mockResolvedValue(realPanels);
  await act(async () => {
    fireEvent.click(retry);
  });
  expect(request.load).toHaveBeenCalledTimes(2);
  const rename = screen.getByRole('menuitem', { name: 'Rename' });
  expect(document.activeElement).toBe(rename);
  expect(screen.getByRole('menu').style.top).toBe('92px');
  expect(select).not.toHaveBeenCalled();
  fireEvent.keyDown(rename, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(select).not.toHaveBeenCalled();
});
