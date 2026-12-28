import { type ReactNode, useEffect, useState } from 'react';
import type { ContextMenuPoint } from '../hooks/useContextMenuGesture';
import { AnchoredMenu } from './AnchoredMenu';
import { Button } from './Button';
import './ContextMenu.css';
import { loadedMenus, loadMenus } from './menu-loader';

type Panels = typeof import('./MenuPanels');

/** The gesture is already claimed. Preserve its point and dismiss even while
 * the first request is in flight. Unmounting abandons just this opening. */
export function MenuLoad({
  origin,
  at,
  onClose,
  children,
}: {
  origin: HTMLElement;
  at?: ContextMenuPoint;
  onClose: () => void;
  children: (panels: Panels) => ReactNode;
}) {
  const [panels, setPanels] = useState(loadedMenus);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (panels || failed) return;
    let active = true;
    void loadMenus().then(
      (module) => {
        if (active) setPanels(module);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [panels, failed]);
  if (panels) return children(panels);
  return (
    <AnchoredMenu
      anchor={origin}
      at={at}
      placement={at ? undefined : 'start'}
      label="Actions"
      onClose={onClose}
      className="menu-surface context-menu"
      backdropLabel="Close menu"
      backdropClassName="context-menu__backdrop"
    >
      {failed ? (
        <Button
          variant="ghost"
          role="menuitem"
          onClick={(event) => {
            event.stopPropagation();
            setFailed(false);
          }}
        >
          Couldn't load actions. Retry
        </Button>
      ) : (
        <span role="status">Loading actions…</span>
      )}
    </AnchoredMenu>
  );
}
