import type { ReactNode } from 'react';
import { AnchoredMenu } from '../AnchoredMenu';
import './HeaderMenu.css';

export function HelpMenuSurface({
  children,
  onClose,
  returnFocusTarget,
}: {
  children: ReactNode;
  onClose?: () => void;
  /** Where focus goes on close, when the control that opened Help is gone. */
  returnFocusTarget?: HTMLElement | null;
}) {
  return (
    <AnchoredMenu
      role="presentation"
      layer="--layer-toolbar-menu"
      className="menu-surface app-toolbar__help-menu"
      onClose={onClose}
      backdropLabel={onClose ? 'Close help menu' : undefined}
      returnFocusTarget={returnFocusTarget}
    >
      {children}
    </AnchoredMenu>
  );
}
