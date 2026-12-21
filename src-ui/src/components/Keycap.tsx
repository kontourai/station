import type { ReactNode } from 'react';
import './Keycap.css';

/**
 * The one keycap (#5899): every keyboard shortcut the app prints, in the
 * palette, menus, the Keyboard shortcuts guide and inline hints. A surface
 * places it; it never restyles it, so a row with a chord is the height of a
 * row without one everywhere.
 */
export function Keycap({
  children,
  className,
}: {
  children: ReactNode;
  /** Placement only (hiding, margins); never type, padding or border. */
  className?: string;
}) {
  return (
    <kbd
      dir="ltr"
      translate="no"
      className={className ? `keycap ${className}` : 'keycap'}
    >
      {children}
    </kbd>
  );
}
