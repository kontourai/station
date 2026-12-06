/**
 * @vitest-environment jsdom
 *
 * SH-07: Escape closes the Help menu and the bell wherever focus sits, and
 * returns focus to the opener. Both go through `useMenuFocus`, the one hook
 * every portalled menu already uses for focus entry and return.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { HelpMenu } from '../components/header/HelpMenu';
import { useMenuFocus } from '../hooks/useMenuFocus';

afterEach(cleanup);

function HelpWithOpener() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Help
      </button>
      <HelpMenu
        isOpen={open}
        prompts={[{ label: 'What can you do?', prompt: 'capabilities' }]}
        onClose={() => setOpen(false)}
        onSelectPrompt={vi.fn()}
      />
    </>
  );
}

function Menu({ onClose, label }: { onClose: () => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useMenuFocus(true, onClose, ref);
  return (
    <section ref={ref} tabIndex={-1} aria-label={label}>
      <button type="button">{label} item</button>
    </section>
  );
}

function Stack({ onCloseOuter }: { onCloseOuter: () => void }) {
  const [innerOpen, setInnerOpen] = useState(true);
  return (
    <>
      <Menu label="Outer" onClose={onCloseOuter} />
      {innerOpen ? (
        <Menu label="Inner" onClose={() => setInnerOpen(false)} />
      ) : null}
    </>
  );
}

function SelfClosing({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useMenuFocus(true, onClose, ref);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="menu"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onClose();
      }}
    >
      <button type="button">item</button>
    </div>
  );
}

describe('Escape dismissal', () => {
  test('Escape closes the Help menu from its first row and returns focus to the Help button', () => {
    render(<HelpWithOpener />);
    const opener = screen.getByRole('button', { name: 'Help' });
    opener.focus();
    fireEvent.click(opener);
    const row = screen.getByRole('button', { name: /What can you do/ });
    expect(document.activeElement).toBe(row);

    fireEvent.keyDown(row, { key: 'Escape' });

    expect(
      screen.queryByRole('button', { name: /What can you do/ }),
    ).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  test('Escape closes the Help menu even when focus is outside it', () => {
    render(<HelpWithOpener />);
    const opener = screen.getByRole('button', { name: 'Help' });
    fireEvent.click(opener);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(
      screen.queryByRole('button', { name: /What can you do/ }),
    ).toBeNull();
  });

  test('with two menus open Escape closes only the newest, then the next press the older', () => {
    const closeOuter = vi.fn();
    render(<Stack onCloseOuter={closeOuter} />);
    // Opening the inner menu moved focus out of the outer one; that is the
    // focusout path, not Escape.
    closeOuter.mockClear();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByLabelText('Inner')).toBeNull();
    expect(closeOuter).not.toHaveBeenCalled();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(closeOuter).toHaveBeenCalledTimes(1);
  });

  test('a key something nearer already handled does not close the menu', () => {
    const onClose = vi.fn();
    render(<Menu label="Bell" onClose={onClose} />);
    const handled = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    handled.preventDefault();
    document.body.dispatchEvent(handled);
    expect(onClose).not.toHaveBeenCalled();
  });

  test('a menu that closes itself on Escape is closed once, not twice', () => {
    const onClose = vi.fn();
    render(<SelfClosing onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'item' }), {
      key: 'Escape',
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
