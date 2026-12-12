/**
 * @vitest-environment jsdom
 *
 * Escape goes to the innermost open surface. A menu opened inside a dialog
 * closes first and the dialog stays, whichever parent it is (the shell's
 * `ResponsiveDialogSurface` or the SDK's `useDialogFocusTrap`), and whichever
 * of the two listens first: the shell parent listens on React's tree, the SDK
 * parent on `document`, the menu on `document`.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { type ReactNode, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { useDialogFocusTrap } from '../../../packages/sdk/src/components/useDialogFocusTrap';
import { ResponsiveDialogSurface } from '../components/ResponsiveDialogSurface';
import { useMenuFocus } from '../hooks/useMenuFocus';

afterEach(cleanup);

function PortalMenu({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useMenuFocus(true, onClose, ref);
  return createPortal(
    <div ref={ref} tabIndex={-1} role="menu" aria-label="Row menu">
      <button type="button" role="menuitem">
        Rename
      </button>
    </div>,
    document.body,
  );
}

function ShellParent({
  onClose,
  initialMenu = false,
}: {
  onClose: () => void;
  initialMenu?: boolean;
}) {
  const [menu, setMenu] = useState(initialMenu);
  return (
    <ResponsiveDialogSurface
      layer="dialog"
      onClose={onClose}
      ariaLabel="Parent"
    >
      <button type="button" onClick={() => setMenu(true)}>
        Open menu
      </button>
      {menu ? <PortalMenu onClose={() => setMenu(false)} /> : null}
    </ResponsiveDialogSurface>
  );
}

function SdkParent({
  onClose,
  initialMenu = false,
}: {
  onClose: () => void;
  initialMenu?: boolean;
}) {
  const ref = useDialogFocusTrap<HTMLDivElement>({
    active: true,
    onEscape: onClose,
  });
  const [menu, setMenu] = useState(initialMenu);
  return (
    <div ref={ref} role="dialog" aria-label="Parent" aria-modal="true">
      <button type="button" onClick={() => setMenu(true)}>
        Open menu
      </button>
      {menu ? <PortalMenu onClose={() => setMenu(false)} /> : null}
    </div>
  );
}

const parents: Array<
  [string, (props: { onClose: () => void; initialMenu?: boolean }) => ReactNode]
> = [
  ['shell ResponsiveDialogSurface', (props) => <ShellParent {...props} />],
  ['SDK useDialogFocusTrap', (props) => <SdkParent {...props} />],
];

describe.each(parents)(
  'Escape with a menu open inside the %s',
  (_name, make) => {
    test('the first Escape closes the menu and keeps the dialog, the second closes the dialog', () => {
      const onClose = vi.fn();
      render(make({ onClose }));
      fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
      const item = screen.getByRole('menuitem', { name: 'Rename' });
      expect(document.activeElement).toBe(item);

      fireEvent.keyDown(item, { key: 'Escape' });
      expect(screen.queryByRole('menu')).toBeNull();
      expect(onClose).not.toHaveBeenCalled();

      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: 'Escape',
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    test('with no menu open, one Escape closes the dialog once', () => {
      const onClose = vi.fn();
      render(make({ onClose }));
      fireEvent.keyDown(screen.getByRole('button', { name: 'Open menu' }), {
        key: 'Escape',
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  },
);

describe.each(parents)(
  'Escape with a menu that mounts open in the same commit as the %s',
  (_name, make) => {
    test('the first Escape closes the menu and keeps the dialog', () => {
      const onClose = vi.fn();
      render(make({ onClose, initialMenu: true }));
      // The menu took focus as it mounted; its parent registered first.
      // `hidden`: the SDK trap hides what sits outside it from assistive
      // technology, and a menu that mounted before the trap's effect is such a
      // sibling; the layering is what is measured here.
      const item = screen.getByRole('menuitem', {
        name: 'Rename',
        hidden: true,
      });
      expect(document.activeElement).toBe(item);

      fireEvent.keyDown(item, { key: 'Escape' });
      expect(screen.queryByRole('menu')).toBeNull();
      expect(onClose).not.toHaveBeenCalled();

      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: 'Escape',
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  },
);
