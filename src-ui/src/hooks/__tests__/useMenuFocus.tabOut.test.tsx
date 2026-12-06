/**
 * @vitest-environment jsdom
 *
 * A desktop popover (the bell, Help) is non-modal: Tab out of it closes it and
 * focus moves to the next control in page order after the button that opened
 * it. It never falls to `body`, and it never lands on the portal at the end of
 * the document. Shift+Tab goes back to the opener.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { afterEach, describe, expect, test } from 'vitest';
import { useMenuFocus } from '../useMenuFocus';

afterEach(cleanup);

function Popover({ role, onClose }: { role?: 'menu'; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useMenuFocus(true, onClose, ref);
  return createPortal(
    <div ref={ref} tabIndex={-1} role={role ?? 'group'} aria-label="Popover">
      <button type="button">First action</button>
      <button type="button">Last action</button>
    </div>,
    document.body,
  );
}

function Page({ role }: { role?: 'menu' }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Opener
      </button>
      <button type="button">Next in page</button>
      {open ? <Popover role={role} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

function openPopover() {
  const opener = screen.getByRole('button', { name: 'Opener' });
  opener.focus();
  fireEvent.click(opener);
  return opener;
}

describe('Tab out of a non-modal popover', () => {
  test('Tab past the last control closes it and focuses the next control after the opener', () => {
    render(<Page />);
    openPopover();
    const last = screen.getByRole('button', { name: 'Last action' });
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(screen.queryByRole('button', { name: 'Last action' })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Next in page' }),
    );
    expect(document.activeElement).not.toBe(document.body);
  });

  test('Shift+Tab from the first control closes it and returns to the opener', () => {
    render(<Page />);
    const opener = openPopover();
    const first = screen.getByRole('button', { name: 'First action' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(screen.queryByRole('button', { name: 'First action' })).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  test('Tab between the controls inside it leaves the popover open', () => {
    render(<Page />);
    openPopover();
    const first = screen.getByRole('button', { name: 'First action' });
    fireEvent.keyDown(first, { key: 'Tab' });
    expect(screen.getByRole('button', { name: 'Last action' })).toBeTruthy();
  });

  test('a role="menu" popover is one tab stop, so Tab leaves it for the next control', () => {
    render(<Page role="menu" />);
    openPopover();
    const first = screen.getByRole('button', { name: 'First action' });
    fireEvent.keyDown(first, { key: 'Tab' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Next in page' }),
    );
  });
});
