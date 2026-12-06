import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMenuFocus } from '../../hooks/useMenuFocus';
import './HeaderMenu.css';

export function HelpMenuSurface({
  children,
  onClose,
}: {
  children: ReactNode;
  onClose: () => void;
}) {
  const menuRef = useMenuFocus<HTMLDivElement>(true, onClose);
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
