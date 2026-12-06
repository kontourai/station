import { type ReactNode, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMenuFocus } from '../../hooks/useMenuFocus';
import { takeHelpMenuOpener } from './helpMenuRequest';
import './HeaderMenu.css';

export function HelpMenuSurface({
  children,
  onClose,
}: {
  children: ReactNode;
  onClose: () => void;
}) {
  const [opener] = useState(takeHelpMenuOpener);
  const menuRef = useMenuFocus<HTMLDivElement>(true, onClose, undefined, {
    returnFocusTarget: opener,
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
