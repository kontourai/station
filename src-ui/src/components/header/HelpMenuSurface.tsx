import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMenuFocus } from '../../hooks/useMenuFocus';
import './HeaderMenu.css';

export function HelpMenuSurface({
  children,
  onClose,
  returnFocusTarget,
}: {
  children: ReactNode;
  onClose: () => void;
  /** Where focus goes on close, when the control that opened Help is gone. */
  returnFocusTarget?: HTMLElement | null;
}) {
  const menuRef = useMenuFocus<HTMLDivElement>(true, onClose, undefined, {
    returnFocusTarget,
  });
  return createPortal(
    <>
      <button
        type="button"
        className="header-menu__dismiss-backdrop"
        aria-label="Close help menu"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 'calc(var(--layer-navigation) - 1)',
        }}
        onClick={onClose}
      />
      <div
        ref={menuRef}
        className="menu-surface app-toolbar__help-menu"
        tabIndex={-1}
      >
        {children}
      </div>
    </>,
    document.body,
  );
}
