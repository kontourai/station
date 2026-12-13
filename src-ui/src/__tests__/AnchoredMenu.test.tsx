// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, expect, test } from 'vitest';
import { AnchoredMenu } from '../components/AnchoredMenu';

afterEach(cleanup);

function MenuFixture({ nested = false }: { nested?: boolean }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        onClick={() => setOpen((wasOpen) => !wasOpen)}
        aria-expanded={open}
        aria-haspopup="menu"
      >
        {nested ? 'Nested actions' : 'Actions'}
      </button>
      {!nested && <button type="button">Outside</button>}
      <AnchoredMenu
        open={open}
        anchorRef={anchor}
        label={nested ? 'Nested actions' : 'Actions'}
        onClose={() => setOpen(false)}
        placement="end"
      >
        <button type="button" role="menuitem">
          First
        </button>
        <button type="button" role="menuitem" disabled>
          Unavailable
        </button>
        <button type="button" role="menuitem">
          Last
        </button>
        {!nested && <MenuFixture nested />}
      </AnchoredMenu>
    </>
  );
}

test('arrows skip a disabled action and Escape closes with focus on the opener', () => {
  render(<MenuFixture />);
  const trigger = screen.getByRole('button', { name: 'Actions' });
  fireEvent.click(trigger);
  const first = screen.getByRole('menuitem', { name: 'First' });
  const last = screen.getByRole('menuitem', { name: 'Last' });
  expect(document.activeElement).toBe(first);

  fireEvent.keyDown(first, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: 'ArrowUp' });
  expect(document.activeElement).toBe(first);

  fireEvent.keyDown(first, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(trigger);
});

test('Escape dismisses a nested menu and leaves the parent open', () => {
  render(<MenuFixture />);
  fireEvent.click(screen.getByRole('button', { name: 'Actions' }));
  const trigger = screen.getByRole('button', { name: 'Nested actions' });
  fireEvent.click(trigger);
  expect(screen.getByRole('menu', { name: 'Actions' })).toBeTruthy();
  const current = screen.getByRole('menu', { name: 'Nested actions' });
  fireEvent.keyDown(current, { key: 'Escape' });
  expect(screen.queryByRole('menu', { name: 'Nested actions' })).toBeNull();
  expect(screen.getByRole('menu', { name: 'Actions' })).toBeTruthy();
  expect(document.activeElement).toBe(trigger);
});

function Drawer() {
  const [open, setOpen] = useState(true);
  return open ? (
    <nav
      aria-label="Drawer"
      onKeyDown={(event) => {
        if (event.key === 'Escape') setOpen(false);
      }}
    >
      <MenuFixture />
    </nav>
  ) : null;
}

test('Escape dismisses a portalled menu before its drawer handles the key', () => {
  render(<Drawer />);
  const trigger = screen.getByRole('button', { name: 'Actions' });
  fireEvent.click(trigger);
  const item = screen.getByRole('menuitem', { name: 'First' });
  expect(document.activeElement).toBe(item);
  fireEvent.keyDown(item, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(screen.getByRole('navigation', { name: 'Drawer' })).toBeTruthy();
  expect(document.activeElement).toBe(trigger);
  fireEvent.keyDown(trigger, { key: 'Escape' });
  expect(screen.queryByRole('navigation')).toBeNull();
});

test('outside press dismisses only the top menu', () => {
  render(<MenuFixture />);
  fireEvent.click(screen.getByRole('button', { name: 'Actions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Nested actions' }));
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Outside' }));
  expect(screen.queryByRole('menu', { name: 'Nested actions' })).toBeNull();
  expect(screen.getByRole('menu', { name: 'Actions' })).toBeTruthy();
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Outside' }));
  expect(screen.queryByRole('menu')).toBeNull();
});
